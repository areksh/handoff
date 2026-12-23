import { DRAFT_TOOL } from "../src/draft-tool.ts"

type Ready = {
  sessionID: string
  prompt: string
  promptPath?: string
  files: number
  tokens: number
  notices: string[]
  waiting?: boolean
}

const USER_ORIGINS = ["composer", "bridge", "sdk", "unclassified"]

let ready: Ready | undefined
let starting = false

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const saved = (draft: Ready) => (draft.promptPath ? ` The prompt is saved at ${draft.promptPath}.` : "")

async function runCli($: any, command: string, input: object): Promise<any> {
  const result = await $.process.run(["node", `${$.plugin.root}/claude/cli.ts`, command], {
    stdin: JSON.stringify(input),
  })
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `exit code ${result.exitCode}`)
  return JSON.parse(result.stdout)
}

function show($: any, draft: Ready | undefined) {
  ready = draft
  $.ui.invalidate("ui.render")
}

async function copyPrompt($: any, draft: Ready, surface: string) {
  const { isCopied } = await $.ui.copy({ text: draft.prompt, surface })
  if (isCopied) {
    $.ui.toast("Handoff prompt copied")
    show($, undefined)
  } else {
    show($, { ...draft, notices: [`Could not copy.${saved(draft)}`] })
  }
}

async function newSession($: any, draft: Ready) {
  if (starting) return
  starting = true
  try {
    try {
      const { skip } = await $.session.load({ messages: [] })
      if (skip) return show($, { ...draft, waiting: false, notices: [`The conversation was not cleared: ${skip}`] })
    } catch (error) {
      const info = await $.session.info().catch(() => undefined)
      const waiting = info?.state?.status === "busy" && !draft.waiting
      return show($, {
        ...draft,
        waiting,
        notices: [
          waiting ? "Waiting for the current turn to finish." : `The conversation was not cleared: ${message(error)}`,
        ],
      })
    }
    show($, undefined)
    const filled = await $.prompt.fill({ text: draft.prompt }).catch(() => undefined)
    if (filled?.isFilled) return
    const copied = await $.ui.copy({ text: draft.prompt }).catch(() => undefined)
    $.ui.log(
      copied?.isCopied
        ? `The prompt box could not be filled, so the handoff prompt was copied. Paste it to continue.${saved(draft)}`
        : `The prompt box could not be filled.${saved(draft)}`,
    )
  } finally {
    starting = false
  }
}

export function register(on: any) {
  on("session.start", async ($: any, e: any, next: any) => {
    await $.tool.register({
      name: DRAFT_TOOL.name,
      description: DRAFT_TOOL.description,
      inputSchema: DRAFT_TOOL.input,
      isDeferred: false,
      title: "Handoff draft",
    })
    await $.command.register({
      name: "handoff",
      description: "Draft a prompt for continuing this work in a new session",
      argumentHint: "[what to do next]",
    })
    return next(e)
  })

  on("command.run", { command: "handoff" }, async ($: any, e: any) => {
    // Claude Code refuses to start a turn from a command in a headless run.
    if ((await $.session.surfaces()).length === 0)
      return { text: 'With "claude -p", ask for a handoff in your own words instead of using /handoff.' }
    try {
      const { text, notice } = await runCli($, "request", { goal: e.args ?? "" })
      if (notice) $.ui.log(notice)
      const { drop } = await $.prompt.submit({ text, consent: "Typed /handoff" })
      return drop ? { text: `The handoff was not started: ${drop}` } : {}
    } catch (error) {
      return { text: `The handoff was not started: ${message(error)}` }
    }
  })

  on("tool.call", { tool: "mcp__handoff__handoff_draft" }, async ($: any, e: any) => {
    if (e.agentId) return { deny: "Only the main conversation can draft a handoff." }
    try {
      const sessionID = await $.session.id()
      const { transcriptPath } = await $.session.info()
      const draft = await runCli($, "draft", {
        directory: await $.session.cwd(),
        sessionID,
        transcriptPath,
        summary: e.summary,
        files: e.files,
      })
      const surfaces = await $.session.surfaces()
      if (surfaces.length === 0)
        return {
          result: `Nothing can show the draft here, so give it to the user.${saved(draft)} Reply with exactly this text and nothing else:\n\n${draft.prompt}`,
        }
      show($, { ...draft, sessionID })
      return { result: "The draft is ready and the user is choosing what to do with it. Stop here." }
    } catch (error) {
      return { deny: `The draft could not be made: ${message(error)}` }
    }
  })

  on("turn.complete", async ($: any, e: any, next: any) => {
    const result = await next(e)
    if (!e.agentId && ready?.waiting)
      $.clock.after(300, async () => {
        if (ready?.waiting && ready.sessionID === (await $.session.id())) await newSession($, ready)
      })
    return result
  })

  // A digit typed into an empty prompt box presses a choice, so an old draft must not stay on screen.
  on("prompt.submit", async ($: any, e: any, next: any) => {
    if (ready && USER_ORIGINS.includes(e.origin?.kind)) {
      $.ui.log(`Handoff draft closed because the conversation moved on.${saved(ready)}`)
      show($, undefined)
    }
    return next(e)
  })

  on("ui.render", { component: "AbovePrompt" }, async ($: any, e: any, next: any) => {
    const draft = ready
    if (!draft || draft.sessionID !== (await $.session.id())) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const button = (key: string, label: string, onPress: (press: any) => unknown) =>
      Button({ key, label, hotkey: key, plain: true, onPress })
    const files = `${draft.files} ${draft.files === 1 ? "file" : "files"}`
    return Box({
      flexDirection: "column",
      children: [
        Text({ bold: true, children: [`Handoff ready · ${files} · ~${draft.tokens.toLocaleString("en")} tokens`] }),
        ...draft.notices.map((notice) => Text({ children: [notice] })),
        Box({
          flexDirection: "row",
          columnGap: 2,
          children: [
            ...(e.surface === "terminal" && !draft.waiting
              ? [button("1", "New session", () => newSession($, draft))]
              : []),
            button("2", "Copy prompt", (press) => copyPrompt($, draft, press.surface)),
            button("3", "Cancel", () => show($, undefined)),
          ],
        }),
      ],
    })
  })
}
