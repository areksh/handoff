import assert from "node:assert/strict"
import { test } from "node:test"
import { opencodeEntries } from "../src/opencode-messages.ts"
import { REQUEST_MARK } from "../src/text.ts"

const say = (text: string) => ({ type: "text", text })
const tool = (name: string, state: object) => ({ type: "tool", id: "t", name, state })

test("messages, tools and errors come out in order", () => {
  const entries = opencodeEntries([
    { type: "user", text: "fix it" },
    {
      type: "assistant",
      content: [
        { type: "reasoning", text: "hmm" },
        say("On it"),
        tool("read", { status: "completed", input: { path: "a" }, content: [say("one"), say("two")] }),
        tool("shell", { status: "error", input: { command: "x" }, error: { type: "unknown", message: "failed" } }),
        tool("write", { status: "running", input: { path: "b" } }),
      ],
    },
    { type: "idle" },
  ])
  assert.deepEqual(entries, [
    { kind: "user", text: "fix it" },
    { kind: "assistant", text: "On it" },
    { kind: "tool", name: "read", input: '{"path":"a"}', output: "one\ntwo" },
    { kind: "tool", name: "shell", input: '{"command":"x"}', output: "failed" },
    { kind: "tool", name: "write", input: '{"path":"b"}', output: "" },
  ])
})

test("text the tool adds is not the user's", () => {
  const entries = opencodeEntries([
    { type: "synthetic", text: "background result" },
    { type: "system", text: "instructions" },
    { type: "skill", name: "x", text: "skill text" },
    { type: "compaction", status: "completed", summary: "so far" },
    { type: "compaction", status: "failed", error: {} },
    { type: "user", text: "<EXTREMELY_IMPORTANT>rules</EXTREMELY_IMPORTANT>\n\nhello" },
  ])
  assert.deepEqual(
    entries.map((entry) => entry.kind),
    ["system", "system", "system", "system", "system", "user"],
  )
  assert.deepEqual(entries.at(-1), { kind: "user", text: "hello" })
})

test("attached files are named", () => {
  const [entry] = opencodeEntries([{ type: "user", text: "see", files: [{ name: "a.png" }, { source: {} }] }])
  assert.deepEqual(entry, { kind: "user", text: "see\n[attached: a.png]\n[attached: file]" })
})

test("answers to questions are the user's", () => {
  const state = {
    status: "completed",
    input: { questions: [{ question: "Colour?" }, { question: "Sizes?" }, { question: "Skipped?" }] },
    content: [say("answered")],
    metadata: { answers: [["Blue"], ["S", "M"], []] },
  }
  const entries = opencodeEntries([{ type: "assistant", content: [tool("question", state)] }])
  assert.deepEqual(entries.slice(1), [
    { kind: "user", text: "Colour?\n\nBlue", answer: true },
    { kind: "user", text: "Sizes?\n\nS, M", answer: true },
  ])
})

test("handoff requests are never the user's, and the current one is dropped", () => {
  const request = { type: "user", text: `${REQUEST_MARK}\n\nwrite it` }
  assert.deepEqual(opencodeEntries([{ type: "user", text: "work" }, request, { type: "assistant", content: [say("ok")] }]), [
    { kind: "user", text: "work" },
  ])
  assert.deepEqual(
    opencodeEntries([request, { type: "user", text: "more" }]).map((entry) => entry.kind),
    ["system", "user"],
  )
  assert.deepEqual(opencodeEntries([]), [])
})
