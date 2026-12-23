import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { beforeEach, test } from "node:test"

const cli = path.join(import.meta.dirname, "../claude/cli.ts")
let root: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "handoff-"))
})

const run = (command: string, input: string) =>
  spawnSync("node", [cli, command], {
    input,
    encoding: "utf8",
    env: { ...process.env, XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data") },
  })

test("request returns the instructions with the goal", () => {
  const { status, stdout } = run("request", JSON.stringify({ goal: 'say "hi"\nthere' }))
  assert.equal(status, 0)
  assert.match(JSON.parse(stdout).text, /say "hi"\nthere/)
})

test("draft returns the prompt and saves the transcript", async () => {
  const transcriptPath = path.join(root, "session.jsonl")
  await fs.writeFile(
    transcriptPath,
    JSON.stringify({ type: "user", uuid: "1", origin: { kind: "human" }, message: { content: "my words" } }),
  )
  const { status, stdout } = run(
    "draft",
    JSON.stringify({ directory: root, sessionID: "abc", transcriptPath, summary: 'It is "quoted"\nand long' }),
  )
  assert.equal(status, 0)
  const draft = JSON.parse(stdout)
  assert.match(draft.prompt, /It is "quoted"\nand long/)
  assert.deepEqual(draft.notices, [])
  const saved = await fs.readFile(path.join(root, "data/handoff/conversations/claude-abc.md"), "utf8")
  assert.match(saved, /=== USER MESSAGE 1 ===\nmy words/)
})

test("a session without a transcript still gets a draft", () => {
  const { status, stdout } = run("draft", JSON.stringify({ directory: root, sessionID: "abc", transcriptPath: "", summary: "x" }))
  assert.equal(status, 0)
  assert.match(JSON.parse(stdout).notices[0], /could not be saved/)
})

test("bad input fails with a message", () => {
  for (const [command, input] of [["request", "{"], ["nonsense", "{}"], ["draft", "{}"]]) {
    const { status, stdout, stderr } = run(command, input)
    assert.equal(status, 1, command)
    assert.equal(stdout, "")
    assert.ok(stderr.trim())
  }
})
