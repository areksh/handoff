import { dropRequest, splitInjected, type Entry } from "./text.ts"

function parse(jsonl: string): any[] {
  return jsonl.split("\n").flatMap((line) => {
    if (!line.trim()) return []
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .flatMap((block) => (block?.type === "text" ? [block.text] : block?.type === "image" ? ["[image]"] : []))
    .join("\n")
}

/** The file also holds messages undone by a rewind, so follow the parents of the last row. */
function activeRows(rows: any[]): Set<any> {
  const byID = new Map(rows.map((row) => [row.uuid, row]))
  const active = new Set<any>()
  let row = rows.at(-1)
  while (row && !active.has(row)) {
    active.add(row)
    const parent = row.parentUuid ?? row.logicalParentUuid
    // After a compaction the parent can be a row that was never written.
    row = parent
      ? (byID.get(parent) ??
        byID.get(row.compactMetadata?.preservedSegment?.tailUuid) ??
        rows[rows.indexOf(row) - 1])
      : undefined
  }
  // Parallel tool calls are stored as branches that share one message id.
  const messages = new Set([...active].flatMap((row) => (row.type === "assistant" ? [row.message?.id] : [])))
  for (const row of rows) if (row.type === "assistant" && messages.has(row.message?.id)) active.add(row)
  return active
}

function userEntries(row: any): Entry[] {
  const answers = row.toolUseResult?.answers
  if (answers && typeof answers === "object")
    return Object.entries(answers).map(([question, answer]) => ({
      kind: "user",
      text: `${question}\n\n${Array.isArray(answer) ? answer.join(", ") : answer}`,
      answer: true,
    }))

  const text = contentText(row.message?.content)
  if (!text.trim()) return []
  const command = text.match(/^\s*<command-(?:name|message)>/) && text.match(/<command-name>([\s\S]*?)<\/command-name>/)
  if (command) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1].trim()
    return [{ kind: "user", text: args ? `${command[1]} ${args}` : command[1] }]
  }
  const origin = row.origin?.kind
  if (
    row.isMeta ||
    row.isCompactSummary ||
    (origin && origin !== "human") ||
    /^\s*(<local-command|\[Request interrupted)/.test(text)
  )
    return [{ kind: "system", text }]

  const split = splitInjected(text)
  return [
    ...(split.injected ? [{ kind: "system" as const, text: split.injected }] : []),
    ...(split.text ? [{ kind: "user" as const, text: split.text }] : []),
  ]
}

export function claudeEntries(jsonl: string): Entry[] {
  const rows = parse(jsonl).filter((row) => row?.uuid && !row.isSidechain)
  const active = activeRows(rows)
  const outputs = new Map<string, string>()
  for (const row of rows) {
    if (row.type !== "user" || !Array.isArray(row.message?.content)) continue
    for (const block of row.message.content)
      if (block?.type === "tool_result") outputs.set(block.tool_use_id, contentText(block.content))
  }

  const entries: Entry[] = []
  for (const row of rows) {
    if (!active.has(row)) continue
    if (row.type === "user") entries.push(...userEntries(row))
    if (row.type !== "assistant" || !Array.isArray(row.message?.content)) continue
    for (const block of row.message.content) {
      if (block?.type === "text" && block.text.trim()) entries.push({ kind: "assistant", text: block.text })
      if (block?.type === "tool_use")
        entries.push({
          kind: "tool",
          name: block.name,
          input: JSON.stringify(block.input ?? {}),
          output: outputs.get(block.id) ?? "",
        })
    }
  }
  return dropRequest(entries)
}
