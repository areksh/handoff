import { dropRequest, REQUEST_MARK, splitInjected, type Entry } from "./text.ts"

function userEntries(message: any): Entry[] {
  const text: string = message.text ?? ""
  if (text.startsWith(REQUEST_MARK)) return [{ kind: "system", text }]
  const split = splitInjected(text)
  const files = (message.files ?? []).map((file: any) => `[attached: ${file.name ?? "file"}]`)
  const own = [split.text, ...files].filter(Boolean).join("\n")
  return [
    ...(split.injected ? [{ kind: "system" as const, text: split.injected }] : []),
    ...(own ? [{ kind: "user" as const, text: own }] : []),
  ]
}

function toolEntries(part: any): Entry[] {
  const state = part.state ?? {}
  const text = (state.content ?? []).flatMap((item: any) => (item?.type === "text" ? [item.text] : [])).join("\n")
  const entries: Entry[] = [
    {
      kind: "tool",
      name: part.name,
      input: typeof state.input === "string" ? state.input : JSON.stringify(state.input ?? {}),
      output: text || state.error?.message || "",
    },
  ]
  if (part.name === "question" && Array.isArray(state.metadata?.answers))
    state.metadata.answers.forEach((answer: string[], i: number) => {
      const question = state.input?.questions?.[i]?.question
      if (question && answer?.length)
        entries.push({ kind: "user", text: `${question}\n\n${answer.join(", ")}`, answer: true })
    })
  return entries
}

export function opencodeEntries(messages: any[]): Entry[] {
  const entries = messages.flatMap((message): Entry[] => {
    switch (message.type) {
      case "user":
        return userEntries(message)
      case "synthetic":
      case "system":
      case "skill":
        return message.text ? [{ kind: "system", text: message.text }] : []
      case "compaction":
        return message.summary ? [{ kind: "system", text: message.summary }] : []
      case "assistant":
        return (message.content ?? []).flatMap((part: any): Entry[] => {
          if (part.type === "text" && part.text.trim()) return [{ kind: "assistant", text: part.text }]
          return part.type === "tool" ? toolEntries(part) : []
        })
      default:
        return []
    }
  })
  return dropRequest(entries)
}
