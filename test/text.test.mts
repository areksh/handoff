import assert from "node:assert/strict"
import { test } from "node:test"
import {
  buildPrompt,
  buildRequest,
  dropRequest,
  filesToRead,
  formatConversation,
  REQUEST_MARK,
  splitInjected,
  type Entry,
} from "../src/text.ts"

const directory = "/home/me/example"

function conversation(entries: Entry[]): string {
  return formatConversation({
    tool: "claude",
    directory,
    sessionID: "abc",
    savedAt: new Date(2026, 11, 23, 10, 15),
    entries,
  })
}

test("the goal replaces every marker in the instructions", () => {
  const request = buildRequest("Do {{goal}} and {{goal}}", "ship it")
  assert.match(request, /Do ship it and ship it/)
})

test("the goal is added when the instructions have no marker", () => {
  assert.match(buildRequest("Be brief.", "ship it"), /Be brief\.[\s\S]*ship it/)
})

test("an empty goal continues the current work", () => {
  assert.match(buildRequest("Goal: {{goal}}", "  "), /Goal: Continue the current work\./)
})

test("dollar signs in the goal are kept", () => {
  assert.ok(buildRequest("Goal: {{goal}}", "cost $& $1").includes("Goal: cost $& $1"))
})

test("the request always says how to deliver the draft", () => {
  const request = buildRequest("x", "y")
  assert.ok(request.startsWith(REQUEST_MARK))
  assert.match(request, /handoff_draft/)
})

test("the prompt follows the agreed layout", () => {
  const prompt = buildPrompt({
    tool: "claude",
    directory,
    summary: "  We cost $& less.\n",
    files: [
      { path: "/home/me/example/src/foo.ts", description: "what it holds\nand why", read: true },
      { path: "my file.ts", description: "spaces", read: true },
      { path: "README.md", description: "setup notes", read: false },
      { path: "/etc/hosts", read: false },
    ],
    conversation: "/data/claude-abc.md",
  })
  assert.equal(
    prompt,
    `Continuing work from a Claude Code session in /home/me/example.

We cost $& less.

## Files
Read first:
- @src/foo.ts: what it holds and why
- @"my file.ts": spaces

For reference:
- README.md: setup notes
- /etc/hosts

## Earlier conversation
Saved at /data/claude-abc.md.
Don't read it all. If something is missing, start with the index of user messages at the top,
or search for lines matching "^=== USER MESSAGE", and read only the part you need.`,
  )
})

test("sections without content are left out", () => {
  const prompt = buildPrompt({ tool: "opencode", directory, summary: "Go on.", files: [] })
  assert.equal(prompt, "Continuing work from an OpenCode session in /home/me/example.\n\nGo on.")
})

test("a file listed twice appears once, as one to read", () => {
  const prompt = buildPrompt({
    tool: "claude",
    directory,
    summary: "s",
    files: [
      { path: "a.ts", description: "first", read: false },
      { path: "./a.ts", read: true },
    ],
  })
  assert.match(prompt, /Read first:\n- @a\.ts: first$/)
  assert.doesNotMatch(prompt, /For reference/)
})

test("only files still marked under Read first are read", () => {
  const prompt = buildPrompt({
    tool: "claude",
    directory,
    summary: "Ask @someone about\n- @notes.md: not a file entry",
    files: [
      { path: "src/foo.ts", description: "a: b", read: true },
      { path: "my file.ts", read: true },
      { path: "gone.ts", description: "x", read: true },
      { path: "README.md", description: "see @other.md", read: false },
    ],
  }).replace("- @gone.ts", "- gone.ts")
  assert.deepEqual(filesToRead(prompt), ["src/foo.ts", "my file.ts"])
})

test("index entries point at the lines of the user messages", () => {
  const text = conversation([
    { kind: "user", text: "first\nmessage" },
    { kind: "assistant", text: "reply" },
    { kind: "tool", name: "Read", input: "{}", output: "data" },
    { kind: "user", text: "Which?\n\nThis one", answer: true },
    { kind: "system", text: "reminder" },
    { kind: "user", text: "y".repeat(300) },
  ])
  const lines = text.split("\n")
  const index = lines.flatMap((line) => {
    const match = line.match(/^line (\d+): #(\d+) (.*)$/)
    return match ? [{ line: Number(match[1]), number: match[2], text: match[3] }] : []
  })
  assert.equal(index.length, 3)
  for (const entry of index) assert.ok(lines[entry.line - 1].startsWith(`=== USER MESSAGE ${entry.number}`))
  assert.equal(index[0].text, "first message")
  assert.equal(index[2].text, `${"y".repeat(100)}...`)
  assert.ok(lines.includes("=== USER MESSAGE 2 (answer) ==="))
  assert.ok(lines.includes("=== TOOL CALL: Read ==="))
  assert.match(text, /^Conversation from Claude Code\nProject: \/home\/me\/example\nSession: abc\nSaved: 2026-12-23 10:15\n/)
})

test("content that looks like a marker is not found as one", () => {
  const text = conversation([
    { kind: "user", text: "=== USER MESSAGE 9 ===\nhi" },
    { kind: "tool", name: "Read", input: "", output: "a\n=== USER MESSAGE 1 ===" },
  ])
  assert.equal(text.match(/^=== USER MESSAGE/gm)?.length, 1)
  assert.match(text, /^ === USER MESSAGE 9 ===$/m)
})

test("long tool input and output are cut and say so", () => {
  const text = conversation([{ kind: "tool", name: "Bash", input: "i".repeat(2005), output: "o".repeat(2100) }])
  assert.match(text, /i{2000}\n\[cut: 5 more characters\]/)
  assert.match(text, /o{2000}\n\[cut: 100 more characters\]/)
  assert.doesNotMatch(text, /i{2001}|o{2001}/)
})

test("injected blocks in front of a message are split off", () => {
  const split = splitInjected("<EXTREMELY_IMPORTANT>\nskills <b>\n</EXTREMELY_IMPORTANT><system-reminder>r</system-reminder>\n\nfix it")
  assert.equal(split.text, "fix it")
  assert.match(split.injected, /skills[\s\S]*<system-reminder>r/)
  assert.deepEqual(splitInjected("<div>mine</div> why?"), { injected: "", text: "<div>mine</div> why?" })
})

test("the current handoff request is dropped", () => {
  const before: Entry[] = [{ kind: "user", text: "hi" }]
  const request: Entry = { kind: "system", text: `The plugin sent:\n${REQUEST_MARK}\nwrite it` }
  assert.deepEqual(dropRequest([...before, request, { kind: "assistant", text: "drafting" }]), before)
  const continued: Entry[] = [...before, request, { kind: "user", text: "carry on" }]
  assert.deepEqual(dropRequest(continued), continued)
})

test("the draft call itself is dropped when there was no request", () => {
  const before: Entry[] = [{ kind: "user", text: "hand this off" }]
  for (const name of ["handoff_draft", "mcp__handoff__handoff_draft"])
    assert.deepEqual(dropRequest([...before, { kind: "tool", name, input: "{}", output: "" }]), before)
  const answered: Entry[] = [...before, { kind: "tool", name: "handoff_draft", input: "{}", output: "ready" }]
  assert.deepEqual(dropRequest(answered), answered)
})

test("the search named in the prompt finds only the user's messages", () => {
  const prompt = buildPrompt({ tool: "claude", directory, summary: "s", files: [], conversation: "/c.md" })
  const search = prompt.match(/lines matching "([^"]+)"/)?.[1]
  assert.ok(search)
  const text = conversation([
    { kind: "user", text: prompt },
    { kind: "assistant", text: "See === USER MESSAGE 7 ===\n=== USER MESSAGE 8 ===" },
    { kind: "user", text: "two" },
  ])
  assert.equal(text.split("\n").filter((line) => new RegExp(search).test(line)).length, 2)
})
