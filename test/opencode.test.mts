import assert from "node:assert/strict"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { beforeEach, test, type TestContext } from "node:test"
import { pathToFileURL } from "node:url"
import plugin from "../index.ts"

let project: string

beforeEach(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "handoff-"))
  process.env.XDG_CONFIG_HOME = path.join(root, "config")
  process.env.XDG_DATA_HOME = path.join(root, "data")
  project = path.join(root, "project")
  await fs.mkdir(project)
  await fs.writeFile(path.join(project, "a.ts"), "code")
  await fs.writeFile(path.join(project, "b.ts"), "code")
})

async function load(o: { messages?: any[]; parentID?: string } = {}) {
  const calls = { created: [] as any[], prompts: [] as any[], drafts: [] as any[] }
  const failures = { prompt: false }
  let command: any
  let tool: any
  let methods: any
  let announce: (draft: any) => void
  const drafted = new Promise<any>((resolve) => (announce = resolve))
  await plugin.setup({
    location: { directory: project },
    options: {},
    command: { transform: async (edit: any) => edit({ add: (item: any) => (command = item) }) },
    tool: { transform: async (edit: any) => edit({ add: (item: any) => (tool = item) }) },
    rpc: {
      register: async (_definition: any, handlers: any) => {
        methods = handlers
        return {
          events: {
            emit: async (name: string, data: any) => {
              assert.equal(name, "draft")
              calls.drafts.push(data)
              announce(data)
            },
          },
        }
      },
    },
    session: {
      get: async () => ({ model: { id: "m", providerID: "p" }, parentID: o.parentID }),
      context: async () => o.messages ?? [{ type: "user", text: "my words" }],
      create: async (input: any) => {
        calls.created.push(input)
        return { id: "ses_new" }
      },
      prompt: async (input: any) => {
        if (failures.prompt) throw new Error("offline")
        calls.prompts.push(input)
      },
    },
  })
  const rpc = (name: string, input: object) =>
    methods[name](input, { error: (type: string) => ({ failed: type }) })
  const draft = (input: object = {}) =>
    tool.execute({ summary: "Go on.", files: [], ...input }, { sessionID: "ses_old", agent: "build" })
  return { calls, failures, rpc, draft, drafted, command, tool }
}

async function claimed(o?: Parameters<typeof load>[0], input?: object) {
  const loaded = await load(o)
  const result = loaded.draft(input)
  const { draftID, text } = await loaded.drafted
  assert.deepEqual(await loaded.rpc("claim", { draftID }), { claimed: true })
  return { ...loaded, draftID, text, result: await result }
}

test("the command sends the instructions with the goal", async () => {
  const { command, calls } = await load()
  await command.execute({ sessionID: "ses_old", prompt: { text: "cost $& $1" }, delivery: "queue" })
  assert.match(calls.prompts[0].text, /cost \$& \$1/)
  assert.equal(calls.prompts[0].sessionID, "ses_old")
  assert.equal(calls.prompts[0].delivery, "queue")
})

test("a draft nobody shows is returned as text and never starts", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { draft, drafted, calls, rpc } = await load()
  const result = draft()
  const { draftID } = await drafted
  t.mock.timers.tick(3000)
  assert.match((await result).content, /Continuing work from an OpenCode session[\s\S]*Go on\./)
  assert.deepEqual(await rpc("claim", { draftID }), { claimed: false })
  assert.deepEqual(await rpc("start", { draftID, text: "x" }), { failed: "not_found" })
  assert.equal(calls.created.length, 0)
})

test("a shown draft ends the call without starting anything", async () => {
  const { result, calls } = await claimed()
  assert.match(result.content, /user is choosing/)
  assert.equal(calls.created.length, 0)
})

test("the new session gets the edited text and only the files still marked", async () => {
  const files = ["a.ts", "b.ts"].map((path) => ({ path, description: "d", read: true }))
  const { rpc, draftID, text, calls } = await claimed({}, { files })
  const edited = `${text.replace("- @b.ts", "- b.ts")}\n\nAlso this.`
  assert.deepEqual(await rpc("start", { draftID, text: edited }), { sessionID: "ses_new" })
  assert.deepEqual(calls.created, [{ agent: "build", model: { id: "m", providerID: "p" } }])
  assert.equal(calls.prompts[0].text, edited)
  assert.equal(calls.prompts[0].sessionID, "ses_new")
  assert.deepEqual(calls.prompts[0].files, [{ uri: pathToFileURL(path.join(project, "a.ts")).href, name: "a.ts" }])
})

test("a failed start can be tried again in the same session", async () => {
  const { rpc, draftID, text, calls, failures } = await claimed()
  failures.prompt = true
  await assert.rejects(rpc("start", { draftID, text }), /offline/)
  failures.prompt = false
  assert.deepEqual(await rpc("start", { draftID, text }), { sessionID: "ses_new" })
  assert.equal(calls.created.length, 1)
})

test("pressing twice starts one session", async () => {
  const { rpc, draftID, text, calls } = await claimed()
  const results = await Promise.all([rpc("start", { draftID, text }), rpc("start", { draftID, text })])
  assert.deepEqual(results, [{ sessionID: "ses_new" }, { failed: "not_found" }])
  assert.equal(calls.created.length, 1)
})

test("a closed draft cannot be started", async () => {
  const { rpc, draftID, text, calls } = await claimed()
  await rpc("close", { draftID })
  assert.deepEqual(await rpc("start", { draftID, text }), { failed: "not_found" })
  assert.equal(calls.created.length, 0)
})

test("the estimate follows the edited text", async () => {
  const { rpc, draftID } = await claimed()
  assert.deepEqual(await rpc("estimate", { draftID, text: "x".repeat(40) }), { tokens: 10 })
})

test("the draft says when earlier history has to be fetched", async () => {
  const compaction = { type: "compaction", status: "completed", summary: "so far" }
  const { calls } = await claimed({ messages: [compaction, { type: "user", text: "hi" }] })
  assert.equal(calls.drafts[0].compacted, true)
  assert.equal((await claimed()).calls.drafts[0].compacted, false)
})

test("a problem with the instructions file is shown with the draft", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const file = path.join(process.env.XDG_CONFIG_HOME!, "handoff/prompt.md")
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, "")
  const { command, draft, drafted } = await load()
  await command.execute({ sessionID: "ses_old", prompt: { text: "x" }, delivery: "queue" })
  void draft()
  const event = await drafted
  assert.match(event.notices[0] ?? "", /prompt\.md is empty/)
  assert.match(event.promptPath, /last-prompt\.md$/)
})

test("a subagent cannot draft a handoff", async () => {
  const { draft, calls } = await load({ parentID: "ses_parent" })
  await assert.rejects(draft(), /main conversation/)
  assert.equal(calls.drafts.length, 0)
})
