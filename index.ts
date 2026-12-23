import { randomUUID } from "node:crypto"
import { pathToFileURL } from "node:url"
import { DRAFT_TOOL } from "./src/draft-tool.ts"
import { opencodeEntries } from "./src/opencode-messages.ts"
import { Handoff } from "./src/rpc.ts"
import { createDraft, estimateTokens, loadRequest, readableFiles } from "./src/store.ts"
import { filesToRead } from "./src/text.ts"

type Pending = { sourceSessionID: string; agent: string; claim?: () => void; starting?: boolean; sessionID?: string }

const CLAIM_MS = 3000

export default {
  id: "handoff",
  async setup(ctx: any) {
    const directory: string = ctx.location.directory
    const drafts = new Map<string, Pending>()
    const requestNotices = new Map<string, string>()
    const claimed = (draftID: string) => {
      const pending = drafts.get(draftID)
      return pending && !pending.claim ? pending : undefined
    }

    const rpc = await ctx.rpc.register(Handoff, {
      async claim({ draftID }: any) {
        const pending = drafts.get(draftID)
        if (!pending?.claim) return { claimed: false }
        pending.claim()
        pending.claim = undefined
        return { claimed: true }
      },
      async estimate({ draftID, text }: any, context: any) {
        if (!claimed(draftID)) return context.error("not_found", "The draft is gone", { draftID })
        return { tokens: await estimateTokens(directory, text) }
      },
      async start({ draftID, text }: any, context: any) {
        const pending = claimed(draftID)
        if (!pending || pending.starting) return context.error("not_found", "The draft is gone", { draftID })
        pending.starting = true
        try {
          const files = (await readableFiles(directory, filesToRead(text))).map((file) => ({
            uri: pathToFileURL(file.absolute).href,
            name: file.path,
          }))
          if (!pending.sessionID) {
            const source = await ctx.session.get({ sessionID: pending.sourceSessionID })
            pending.sessionID = (await ctx.session.create({ agent: pending.agent, model: source.model })).id as string
          }
          await ctx.session.prompt({ sessionID: pending.sessionID, text, files })
          drafts.delete(draftID)
          return { sessionID: pending.sessionID }
        } finally {
          pending.starting = false
        }
      },
      async close({ draftID }: any) {
        drafts.delete(draftID)
        return {}
      },
    })

    await ctx.command.transform((editor: any) => {
      editor.add({
        name: "handoff",
        description: "Draft a prompt for continuing this work in a new session",
        async execute({ sessionID, prompt, delivery }: any) {
          const { text, notice } = await loadRequest(prompt.text ?? "")
          if (notice) requestNotices.set(sessionID, notice)
          await ctx.session.prompt({ ...prompt, sessionID, delivery, text })
        },
      })
    })

    await ctx.tool.transform((editor: any) => {
      editor.add({
        ...DRAFT_TOOL,
        options: { codemode: false },
        async execute(input: any, context: any) {
          const sourceSessionID: string = context.sessionID
          if ((await ctx.session.get({ sessionID: sourceSessionID })).parentID)
            throw new Error("Only the main conversation can draft a handoff.")

          let compacted = false
          const draft = await createDraft({
            tool: "opencode",
            directory,
            sessionID: sourceSessionID,
            summary: input.summary,
            files: input.files ?? [],
            entries: async () => {
              const messages = await ctx.session.context({ sessionID: sourceSessionID })
              compacted = messages.some((message: any) => message.type === "compaction")
              return opencodeEntries(messages)
            },
          })

          const requestNotice = requestNotices.get(sourceSessionID)
          requestNotices.delete(sourceSessionID)

          const draftID = randomUUID()
          const shown = await new Promise<boolean>((resolve, reject) => {
            const timer = setTimeout(() => {
              drafts.delete(draftID)
              resolve(false)
            }, CLAIM_MS)
            drafts.set(draftID, {
              sourceSessionID,
              agent: context.agent,
              claim: () => {
                clearTimeout(timer)
                resolve(true)
              },
            })
            rpc.events
              .emit("draft", {
                draftID,
                sourceSessionID,
                text: draft.prompt,
                tokens: draft.tokens,
                files: draft.files,
                notices: requestNotice ? [requestNotice, ...draft.notices] : draft.notices,
                promptPath: draft.promptPath ?? "",
                compacted,
              })
              .catch(reject)
          })
          if (shown) return { content: "The draft is ready and the user is choosing what to do with it. Stop here." }
          const saved = draft.promptPath ? ` The prompt is saved at ${draft.promptPath}.` : ""
          return {
            content: `Nothing could show the draft, so give it to the user.${saved} Reply with exactly this text and nothing else:\n\n${draft.prompt}`,
          }
        },
      })
    })
  },
}
