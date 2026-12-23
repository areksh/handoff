import * as path from "node:path"

export type Tool = "claude" | "opencode"
export type DraftFile = { path: string; description?: string; read: boolean }
export type Entry =
  | { kind: "user"; text: string; answer?: boolean }
  | { kind: "assistant" | "system"; text: string }
  | { kind: "tool"; name: string; input: string; output: string }

const TOOL_CUT = 2000
const INDEX_CUT = 100

export const REQUEST_MARK = "[handoff request]"

export const DEFAULT_INSTRUCTIONS = `Write a handoff that lets a new session continue this work without exploring the project again.

The next session should focus on this:
{{goal}}

Summary
- Say what we are working on, where it stands and what comes next.
- Keep decisions and their reasons, constraints, my preferences, and technical patterns to follow.
- If I said something matters, include it.
- Leave out dead ends, back-and-forth and commentary about the conversation.
- Use whatever structure fits: tasks, findings, steps or a short paragraph.

Files
- Pick files for the next task, not everything this conversation touched.
- Mark the ones the next session must read to begin, usually the code being changed and its closest tests. Aim for 3 to 5, most important first, and remember that large files use a lot of context.
- List other files that may be useful later without marking them.
- For each file, say what it holds and why it matters.

Use what you already know. Don't search or investigate for this.
`

export const DRAFT_TOOL = {
  name: "handoff_draft",
  description:
    "Save a draft handoff prompt for continuing this work in a new session. The user reviews it and decides what to do with it; nothing starts on its own. Use it only when the user asks for a handoff.",
  input: {
    type: "object",
    properties: {
      summary: {
        type: "string",
        description: "The handoff text: context, decisions and what to do next. Do not list the files here.",
      },
      files: {
        type: "array",
        description: "Files for the next session, most important first",
        items: {
          type: "object",
          properties: {
            path: { type: "string", description: "Path relative to the project, or absolute" },
            description: { type: "string", description: "What the file holds and why it matters" },
            read: {
              type: "boolean",
              description: "true to load the file's contents at the start, false to only mention it",
            },
          },
          required: ["path", "description", "read"],
          additionalProperties: false,
        },
      },
    },
    required: ["summary"],
    additionalProperties: false,
  },
}

const TOOL_NAMES = { claude: "a Claude Code", opencode: "an OpenCode" }

export function buildRequest(instructions: string, goal: string): string {
  const wanted = goal.trim() || "Continue the current work."
  const body = instructions.includes("{{goal}}")
    ? instructions.replaceAll("{{goal}}", () => wanted)
    : `${instructions.trim()}\n\nThe next session should focus on this:\n${wanted}`
  return `${REQUEST_MARK}

${body.trim()}

When the handoff is written, call the handoff_draft tool: put the text in \`summary\` and the files in \`files\`. Set \`read\` to true only for files the next session must read to begin. Do not repeat the file list in the summary. The user reviews the draft before anything happens, so stop after the call.`
}

export function relativePath(directory: string, file: string): string {
  const relative = path.relative(directory, path.resolve(directory, file.trim()))
  return relative.startsWith("..") || path.isAbsolute(relative) ? path.resolve(directory, file.trim()) : relative || "."
}

export function buildPrompt(o: {
  tool: Tool
  directory: string
  summary: string
  files: DraftFile[]
  conversation?: string
}): string {
  const files = new Map<string, DraftFile>()
  for (const file of o.files) {
    const name = relativePath(o.directory, file.path)
    const previous = files.get(name)
    files.set(name, {
      path: name,
      description: previous?.description || (file.description ?? "").replace(/\s+/g, " ").trim(),
      read: file.read || previous?.read === true,
    })
  }
  const list = (read: boolean) =>
    [...files.values()]
      .filter((file) => file.read === read)
      .map((file) => {
        const name = read ? `@${/\s/.test(file.path) ? `"${file.path}"` : file.path}` : file.path
        return `- ${name}${file.description ? `: ${file.description}` : ""}`
      })
      .join("\n")
  const lists = [
    ["Read first:", list(true)],
    ["For reference:", list(false)],
  ].flatMap(([title, lines]) => (lines ? [`${title}\n${lines}`] : []))

  return [
    `Continuing work from ${TOOL_NAMES[o.tool]} session in ${o.directory}.`,
    o.summary.trim(),
    lists.length ? `## Files\n${lists.join("\n\n")}` : "",
    o.conversation
      ? `## Earlier conversation
Saved at ${o.conversation}.
Don't read it all. If something is missing, start with the index of user messages at the top,
or search for "=== USER MESSAGE", and read only the part you need.`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function filesToRead(prompt: string): string[] {
  const lines = prompt.split("\n")
  const start = lines.lastIndexOf("Read first:")
  if (start < 0) return []
  const paths: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("- ")) break
    const match = line.match(/^- @(?:"([^"]+)"|(\S+))/)
    if (match) paths.push(match[1] ?? match[2].replace(/:$/, ""))
  }
  return paths
}

export function splitInjected(text: string): { injected: string; text: string } {
  const match = text.match(/^(?:\s*<(EXTREMELY_IMPORTANT|system-reminder)>[\s\S]*?<\/\1>)+/)
  if (!match) return { injected: "", text }
  return { injected: match[0].trim(), text: text.slice(match[0].length).trim() }
}

export function dropRequest(entries: Entry[]): Entry[] {
  const isRequest = (entry: Entry) => entry.kind === "system" && entry.text.split("\n").includes(REQUEST_MARK)
  const last = entries.findLastIndex(isRequest)
  if (last < 0 || entries.slice(last).some((entry) => entry.kind === "user")) return entries
  return entries.slice(0, last)
}

function cut(text: string): string {
  return text.length > TOOL_CUT ? `${text.slice(0, TOOL_CUT)}\n[cut: ${text.length - TOOL_CUT} more characters]` : text
}

function timestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatConversation(o: {
  tool: Tool
  directory: string
  sessionID: string
  savedAt: Date
  entries: Entry[]
}): string {
  const body: string[] = []
  const users: { offset: number; text: string }[] = []
  const add = (marker: string, text: string) =>
    body.push(`=== ${marker} ===`, ...text.trimEnd().replace(/^=== /gm, " === ").split("\n"), "")

  for (const entry of o.entries) {
    if (entry.kind === "user") {
      users.push({ offset: body.length, text: entry.text })
      add(`USER MESSAGE ${users.length}${entry.answer ? " (answer)" : ""}`, entry.text)
    } else if (entry.kind === "tool") {
      add(`TOOL CALL: ${entry.name.replace(/\s+/g, " ")}`, `Input:\n${cut(entry.input)}\nOutput:\n${cut(entry.output)}`)
    } else {
      add(entry.kind === "assistant" ? "ASSISTANT MESSAGE" : "SYSTEM MESSAGE", entry.text)
    }
  }

  const head = [
    `Conversation from ${o.tool === "claude" ? "Claude Code" : "OpenCode"}`,
    `Project: ${o.directory}`,
    `Session: ${o.sessionID}`,
    `Saved: ${timestamp(o.savedAt)}`,
    "",
    "=== INDEX OF USER MESSAGES ===",
  ]
  const bodyStart = head.length + users.length + 2
  const index = users.map((user, i) => {
    const line = user.text.replace(/\s+/g, " ").trim()
    return `line ${bodyStart + user.offset}: #${i + 1} ${line.length > INDEX_CUT ? `${line.slice(0, INDEX_CUT)}...` : line}`
  })
  return [...head, ...index, "", ...body].join("\n")
}
