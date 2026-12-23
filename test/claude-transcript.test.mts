import assert from "node:assert/strict"
import { test } from "node:test"
import { claudeEntries } from "../src/claude-transcript.ts"
import { REQUEST_MARK } from "../src/text.ts"

const human = { origin: { kind: "human" }, promptSource: "typed" }
const jsonl = (rows: object[]) => rows.map((row) => JSON.stringify(row)).join("\n")

function user(uuid: string, parentUuid: string | null, content: unknown, extra: object = human) {
  return { type: "user", uuid, parentUuid, isSidechain: false, message: { role: "user", content }, ...extra }
}
function assistant(uuid: string, parentUuid: string | null, id: string, ...content: object[]) {
  return { type: "assistant", uuid, parentUuid, isSidechain: false, message: { role: "assistant", id, content } }
}
const say = (text: string) => ({ type: "text", text })
const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input })
const result = (uuid: string, parent: string, id: string, content: unknown, extra: object = {}) =>
  user(uuid, parent, [{ type: "tool_result", tool_use_id: id, content }], extra)

test("messages come out in order, without thinking", () => {
  const entries = claudeEntries(
    jsonl([
      { type: "mode" },
      user("1", null, "fix the bug"),
      assistant("2", "1", "m1", { type: "thinking", thinking: "hmm" }),
      assistant("3", "2", "m1", say("On it")),
      user("4", "3", [say("look"), { type: "image", source: {} }]),
    ]),
  )
  assert.deepEqual(entries, [
    { kind: "user", text: "fix the bug" },
    { kind: "assistant", text: "On it" },
    { kind: "user", text: "look\n[image]" },
  ])
})

test("parallel tool calls on side branches keep their outputs", () => {
  const entries = claudeEntries(
    jsonl([
      user("1", null, "go"),
      assistant("2", "1", "m1", use("t1", "Read", { file: "a" })),
      assistant("3", "2", "m1", use("t2", "Bash", { command: "ls" })),
      result("4", "2", "t1", "text a"),
      result("5", "3", "t2", [say("b"), say("c")]),
      assistant("6", "5", "m2", say("done")),
    ]),
  )
  assert.deepEqual(entries.slice(1, 3), [
    { kind: "tool", name: "Read", input: '{"file":"a"}', output: "text a" },
    { kind: "tool", name: "Bash", input: '{"command":"ls"}', output: "b\nc" },
  ])
  const sibling = claudeEntries(
    jsonl([
      user("1", null, "go"),
      assistant("2", "1", "m1", use("t1", "Read", {})),
      assistant("3", "1", "m1", use("t2", "Bash", {})),
      result("4", "2", "t1", "one"),
      result("5", "3", "t2", "two"),
      assistant("6", "4", "m2", say("done")),
    ]),
  )
  assert.deepEqual(
    sibling.flatMap((entry) => (entry.kind === "tool" ? [entry.output] : [])),
    ["one", "two"],
  )
})

test("a rewound branch and subagent messages are left out", () => {
  const entries = claudeEntries(
    jsonl([
      user("1", null, "start"),
      user("2", "1", "wrong way"),
      assistant("3", "2", "m1", say("wrong answer")),
      user("4", "1", "right way"),
      { ...user("5", "4", "inner"), isSidechain: true },
    ]),
  )
  assert.deepEqual(entries, [
    { kind: "user", text: "start" },
    { kind: "user", text: "right way" },
  ])
})

test("messages before a compaction are kept", () => {
  const entries = claudeEntries(
    jsonl([
      user("1", null, "early"),
      { type: "system", subtype: "compact_boundary", uuid: "2", parentUuid: null, logicalParentUuid: "1" },
      user("3", "2", "summary text", { isCompactSummary: true }),
      user("4", "3", "late"),
    ]),
  )
  assert.deepEqual(entries, [
    { kind: "user", text: "early" },
    { kind: "system", text: "summary text" },
    { kind: "user", text: "late" },
  ])
})

test("only what the user wrote counts as a user message", () => {
  const system: [unknown, object][] = [
    ["reminder", { isMeta: true }],
    ["from a peer", { origin: { kind: "peer" } }],
    ["<task-notification>x", { origin: { kind: "task-notification" } }],
    ["<local-command-stdout>x</local-command-stdout>", {}],
    [[say("[Request interrupted by user]")], {}],
  ]
  for (const [content, extra] of system)
    assert.equal(claudeEntries(jsonl([user("1", null, content, extra)]))[0].kind, "system", JSON.stringify(content))
  for (const extra of [human, { promptSource: "sdk" }])
    assert.equal(claudeEntries(jsonl([user("1", null, "mine", extra)]))[0].kind, "user")
})

test("a slash command shows what was typed", () => {
  const command = (args: string) =>
    `<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>${args}</command-args>`
  assert.deepEqual(claudeEntries(jsonl([user("1", null, command("the api"), {})])), [
    { kind: "user", text: "/review the api" },
  ])
  assert.deepEqual(claudeEntries(jsonl([user("1", null, command(""), {})])), [{ kind: "user", text: "/review" }])
})

test("answers to questions are the user's", () => {
  const entries = claudeEntries(
    jsonl([
      user("1", null, "go"),
      assistant("2", "1", "m1", use("q", "AskUserQuestion", {})),
      result("3", "2", "q", "answered", { toolUseResult: { questions: [], answers: { "Which one?": "The blue one" } } }),
    ]),
  )
  assert.deepEqual(entries.at(-1), { kind: "user", text: "Which one?\n\nThe blue one", answer: true })
})

test("the handoff request and a half-written last line are left out", () => {
  const text = jsonl([
    user("1", null, "work"),
    user("2", "1", `The handoff plugin sent a message:\n${REQUEST_MARK}\nwrite`, { origin: { kind: "plugin" } }),
    assistant("3", "2", "m1", use("t", "mcp__handoff__handoff_draft", {})),
  ])
  assert.deepEqual(claudeEntries(`${text}\n{"type":"user","uu`), [{ kind: "user", text: "work" }])
  assert.deepEqual(claudeEntries(""), [])
})

test("history before a compaction is found when its parent row is missing", () => {
  const rows = (boundary: object) =>
    jsonl([
      user("1", null, "early"),
      user("2", "1", "undone"),
      user("3", "1", "kept"),
      { type: "system", uuid: "4", parentUuid: "2", subtype: "informational" },
      { type: "system", subtype: "compact_boundary", uuid: "5", parentUuid: null, logicalParentUuid: "gone", ...boundary },
      user("6", "5", "late"),
    ])
  const texts = (text: string) => claudeEntries(text).map((entry) => (entry.kind === "tool" ? "" : entry.text))
  assert.deepEqual(texts(rows({ compactMetadata: { preservedSegment: { tailUuid: "3" } } })), ["early", "kept", "late"])
  assert.deepEqual(texts(rows({})), ["early", "undone", "late"])
})

test("messages typed while Claude was working are the user's", () => {
  const queued = (uuid: string, parentUuid: string, attachment: object) => ({
    type: "attachment",
    uuid,
    parentUuid,
    attachment: { type: "queued_command", ...attachment },
  })
  const entries = claudeEntries(
    jsonl([
      user("1", null, "go"),
      queued("2", "1", { commandMode: "prompt", origin: { kind: "human" }, prompt: "stop, not the API" }),
      queued("3", "2", { commandMode: "prompt", origin: { kind: "human" }, prompt: [say("see"), { type: "image" }] }),
      queued("4", "3", { commandMode: "prompt", origin: { kind: "peer" }, isMeta: true, prompt: "peer" }),
      queued("5", "4", { commandMode: "task-notification", prompt: "done" }),
      { type: "attachment", uuid: "6", parentUuid: "5", attachment: { type: "date", date: "today" } },
    ]),
  )
  assert.deepEqual(entries, [
    { kind: "user", text: "go" },
    { kind: "user", text: "stop, not the API" },
    { kind: "user", text: "see\n[image]" },
    { kind: "system", text: "peer" },
    { kind: "system", text: "done" },
  ])
})

test("an answer on a side branch is still the user's", () => {
  const entries = claudeEntries(
    jsonl([
      user("1", null, "go"),
      assistant("2", "1", "m1", use("q", "AskUserQuestion", {})),
      assistant("3", "2", "m1", use("t", "Read", {})),
      result("4", "2", "q", "answered", { toolUseResult: { answers: { "Which?": "Blue" } } }),
      result("5", "3", "t", "text"),
      assistant("6", "5", "m2", say("done")),
    ]),
  )
  assert.deepEqual(
    entries.filter((entry) => entry.kind === "user"),
    [
      { kind: "user", text: "go" },
      { kind: "user", text: "Which?\n\nBlue", answer: true },
    ],
  )
})
