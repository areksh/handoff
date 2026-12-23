import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { beforeEach, test } from "node:test"
import {
  conversationPath,
  createDraft,
  estimateTokens,
  loadRequest,
  readableFiles,
  saveConversation,
  savePrompt,
} from "../src/store.ts"
import type { Entry } from "../src/text.ts"

let root: string
let project: string
const entries: Entry[] = [{ kind: "user", text: "hello there" }]
const mode = async (file: string) => ((await fs.stat(file)).mode & 0o777).toString(8)

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "handoff-"))
  process.env.XDG_CONFIG_HOME = path.join(root, "config")
  process.env.XDG_DATA_HOME = path.join(root, "data")
  project = path.join(root, "project")
  await fs.mkdir(path.join(project, "src"), { recursive: true })
  await fs.writeFile(path.join(project, "src/a.ts"), "a".repeat(400))
})

const instructions = () => path.join(root, "config/handoff/prompt.md")
const draft = (o: object = {}) =>
  createDraft({
    tool: "claude",
    directory: project,
    sessionID: "abc",
    summary: "Go on.",
    files: [],
    entries: async () => entries,
    ...o,
  })

test("a file outside the project is loaded with a notice", async () => {
  await fs.writeFile(path.join(root, "notes.md"), "notes")
  await fs.symlink(path.join(root, "notes.md"), path.join(project, "link.md"))
  const result = await draft({
    files: [
      { path: "../notes.md", description: "d", read: true },
      { path: "link.md", description: "d", read: true },
      { path: "src/a.ts", description: "d", read: true },
    ],
  })
  assert.deepEqual(result.notices, [
    `${path.join(root, "notes.md")} is outside the project and will be loaded.`,
    "link.md is outside the project and will be loaded.",
  ])
  assert.match(result.prompt, /@.*notes\.md/)
})

test("a file that may hold secrets is only mentioned", async () => {
  const names = [".env", ".env.local", "server.pem", "keystore.properties", "secrets/token.txt", "plain.txt"]
  await fs.mkdir(path.join(project, "secrets"))
  for (const name of names.slice(0, 5)) await fs.writeFile(path.join(project, name), "x")
  await fs.symlink(path.join(project, ".env"), path.join(project, "plain.txt"))
  const result = await draft({ files: names.map((name) => ({ path: name, description: "d", read: true })) })
  assert.deepEqual(
    result.notices,
    names.map((name) => `${name} may hold secrets, so it is only mentioned. Put @ in front of it to load it.`),
  )
  assert.doesNotMatch(result.prompt, /@/)
})

test("an example environment file is loaded without a notice", async () => {
  await fs.writeFile(path.join(project, ".env.example"), "x")
  const result = await draft({ files: [{ path: ".env.example", description: "d", read: true }] })
  assert.deepEqual(result.notices, [])
  assert.match(result.prompt, /@\.env\.example/)
})

test("the instructions file is created quietly on first use", async () => {
  const request = await loadRequest("ship it")
  assert.equal(request.notice, undefined)
  assert.match(request.text, /ship it/)
  assert.match(await fs.readFile(instructions(), "utf8"), /\{\{goal\}\}/)
})

test("an edit to the instructions is used next time and kept", async () => {
  await loadRequest("x")
  await fs.writeFile(instructions(), "Only say {{goal}}.")
  assert.match((await loadRequest("boo")).text, /Only say boo\./)
  assert.equal(await fs.readFile(instructions(), "utf8"), "Only say {{goal}}.")
})

test("empty or unreadable instructions fall back to the default with a notice", async () => {
  await loadRequest("x")
  await fs.writeFile(instructions(), " \n")
  const empty = await loadRequest("goal one")
  assert.match(empty.notice ?? "", /prompt\.md is empty/)
  assert.match(empty.text, /goal one[\s\S]*Summary/)
  await fs.rm(instructions())
  await fs.mkdir(instructions())
  const unreadable = await loadRequest("goal two")
  assert.match(unreadable.notice ?? "", /Could not read/)
  assert.match(unreadable.text, /goal two/)
})

test("saved conversations are private, also when replacing an open file", async () => {
  const file = conversationPath("claude", "abc")
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o755 })
  await fs.writeFile(file, "old", { mode: 0o644 })
  assert.equal(await saveConversation({ tool: "claude", directory: project, sessionID: "abc", entries }), file)
  assert.match(await fs.readFile(file, "utf8"), /hello there/)
  assert.equal(await mode(file), "600")
  assert.equal(await mode(path.dirname(file)), "700")
  assert.equal(await mode(await savePrompt("p")), "600")
  assert.deepEqual(await fs.readdir(path.dirname(file)), ["claude-abc.md"])
})

test("only our own conversations older than 30 days are deleted", async () => {
  const folder = path.dirname(conversationPath("claude", "x"))
  await fs.mkdir(folder, { recursive: true })
  const age = async (name: string, days: number) => {
    await fs.writeFile(path.join(folder, name), "x")
    const time = new Date(Date.now() - days * 86_400_000)
    await fs.utimes(path.join(folder, name), time, time)
  }
  await age("claude-old.md", 31)
  await age("opencode-ses_old.md", 31)
  await age("claude-recent.md", 29)
  await age("notes.md", 90)
  await saveConversation({ tool: "claude", directory: project, sessionID: "new", entries })
  assert.deepEqual((await fs.readdir(folder)).sort(), ["claude-new.md", "claude-recent.md", "notes.md"])
})

test("a session id cannot leave the folder", () => {
  for (const id of ["../x", "a/b", "", "a.b"]) assert.throws(() => conversationPath("claude", id))
})

test("a draft holds the prompt, saves it and saves the conversation", async () => {
  const result = await draft({ files: [{ path: "src/a.ts", description: "main", read: true }] })
  assert.match(result.prompt, /- @src\/a\.ts: main/)
  assert.ok(result.prompt.includes(conversationPath("claude", "abc")))
  assert.match(await fs.readFile(conversationPath("claude", "abc"), "utf8"), /hello there/)
  assert.equal(await fs.readFile(result.promptPath!, "utf8"), result.prompt)
  assert.equal(result.files, 1)
  assert.equal(result.tokens, Math.ceil(result.prompt.length / 4) + 100)
  assert.deepEqual(result.notices, [])
})

test("a conversation that cannot be saved does not stop the draft", async () => {
  const result = await draft({
    entries: async () => {
      throw new Error("no transcript")
    },
  })
  assert.doesNotMatch(result.prompt, /Earlier conversation/)
  assert.match(result.notices.join(), /conversation could not be saved: no transcript/)
})

test("files that cannot be read as text are only mentioned", async () => {
  await fs.writeFile(path.join(project, "bin.dat"), Buffer.from([1, 0, 2]))
  const files = ["src/a.ts", "bin.dat", "gone.ts", "src"].map((path) => ({ path, description: "d", read: true }))
  const { prompt } = await draft({ files })
  assert.match(prompt, /Read first:\n- @src\/a\.ts: d\n\nFor reference:\n- bin\.dat: d\n- gone\.ts: d\n- src: d/)
})

test("readable files are resolved against the project", async () => {
  assert.deepEqual(await readableFiles(project, ["src/a.ts", "gone.ts"]), [
    { path: "src/a.ts", absolute: path.join(project, "src/a.ts"), size: 400 },
  ])
})

test("the estimate follows edits to the prompt", async () => {
  assert.equal(await estimateTokens(project, "Read first:\n- @src/a.ts"), Math.ceil(23 / 4) + 100)
  assert.equal(await estimateTokens(project, "Read first:\n- src/a.ts"), Math.ceil(22 / 4))
})
