/** @jsxImportSource @opentui/solid */
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, For, onCleanup, Show } from "solid-js"
import { copyText } from "./src/clipboard.ts"
import { opencodeEntries } from "./src/opencode-messages.ts"
import { Handoff } from "./src/rpc.ts"
import { saveConversation } from "./src/store.ts"

const PAGE = 100

export default {
  id: "handoff-tui",
  setup(context: any) {
    const handoff = context.client.rpc(Handoff)

    // The server only sees messages since the last compaction, so fetch the rest from here.
    async function saveFullConversation(sessionID: string, directory: string) {
      const messages: any[] = []
      let cursor: string | undefined
      do {
        const page = await context.client.message.list({ sessionID, limit: PAGE, ...(cursor ? { cursor } : { order: "asc" }) })
        messages.push(...page.data)
        cursor = page.data.length === PAGE ? (page.cursor?.next ?? undefined) : undefined
      } while (cursor)
      await saveConversation({ tool: "opencode", directory, sessionID, entries: opencodeEntries(messages) })
    }

    const stop = handoff.events.on("draft", async (event: any) => {
      const draft = event.data
      const options = { location: event.location }
      // Needed even when another session is showing, so do it before deciding whether to open the dialog.
      const saved = draft.compacted ? saveFullConversation(draft.sourceSessionID, event.location.directory) : undefined
      saved?.catch(() => {})
      const route = context.ui.router.current()
      if (route.type !== "session" || route.sessionID !== draft.sourceSessionID) return
      const { claimed } = await handoff.claim({ draftID: draft.draftID }, options)
      if (!claimed) return

      let done = false
      const [notices, setNotices] = createSignal<string[]>(draft.notices)
      saved?.catch(() =>
        setNotices((all) => [...all, "The saved conversation only goes back to the last compaction."]),
      )

      const Review = () => {
        const theme = context.theme.surface("dialog")
        const dimensions = useTerminalDimensions()
        const [tokens, setTokens] = createSignal<number>(draft.tokens)
        const [status, setStatus] = createSignal("")
        let editor: any
        let timer: ReturnType<typeof setTimeout> | undefined
        let busy = false
        const text = (): string => editor?.plainText ?? draft.text
        onCleanup(() => clearTimeout(timer))

        const estimate = () => {
          clearTimeout(timer)
          timer = setTimeout(async () => {
            const result = await handoff.estimate({ draftID: draft.draftID, text: text() }, options).catch(() => undefined)
            if (result) setTokens(result.tokens)
          }, 300)
        }
        const start = async () => {
          if (busy || !text().trim()) return
          busy = true
          setStatus("Starting...")
          try {
            const { sessionID } = await handoff.start({ draftID: draft.draftID, text: text() }, options)
            if (!done) {
              done = true
              context.ui.dialog.clear()
            }
            context.ui.router.navigate({ type: "session", sessionID })
          } catch (error) {
            setStatus(`Could not start: ${error instanceof Error ? error.message : String(error)}`)
          } finally {
            busy = false
          }
        }
        const copy = async () => {
          if (busy) return
          if ((await copyText(text())) || context.renderer.copyToClipboardOSC52(text())) {
            context.ui.dialog.clear()
            context.ui.toast.show({ message: "Handoff prompt copied", variant: "success" })
          } else {
            setStatus(`Could not copy.${draft.promptPath ? ` The original draft is saved at ${draft.promptPath}.` : ""}`)
          }
        }
        context.keymap.layer(() => ({
          mode: "global",
          priority: 100,
          commands: [
            { bind: "ctrl+s", run: () => void start() },
            { bind: "ctrl+y", run: () => void copy() },
          ],
        }))

        const action = (title: string, key: string, run: () => void) => (
          <text onMouseUp={run}>
            <span style={{ fg: theme.text.base }}>{title}</span>
            <span style={{ fg: theme.text.muted }}> {key}</span>
          </text>
        )
        return (
          <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
            <text fg={theme.text.base}>
              Handoff ready · {draft.files} {draft.files === 1 ? "file" : "files"} · ~{tokens().toLocaleString("en")} tokens
            </text>
            <For each={notices()}>{(notice) => <text fg={theme.text.muted}>{notice}</text>}</For>
            <textarea
              ref={(value: any) => (editor = value)}
              initialValue={draft.text}
              focused
              wrapMode="word"
              height={Math.max(6, dimensions().height - 14 - notices().length)}
              textColor={theme.text.base}
              focusedTextColor={theme.text.base}
              cursorColor={theme.text.base}
              backgroundColor={theme.background.raised.high}
              focusedBackgroundColor={theme.background.raised.high}
              onContentChange={estimate}
            />
            <Show when={status()}>
              <text fg={theme.text.base}>{status()}</text>
            </Show>
            <box flexDirection="row" gap={3}>
              {action("New session", "ctrl+s", () => void start())}
              {action("Copy prompt", "ctrl+y", () => void copy())}
              {action("Cancel", "esc", () => context.ui.dialog.clear())}
            </box>
          </box>
        )
      }

      context.ui.dialog.show(
        () => <Review />,
        () => {
          if (done) return
          done = true
          handoff.close({ draftID: draft.draftID }, options).catch(() => {})
        },
      )
      context.ui.dialog.set({ size: "xlarge", centered: true })
    })
    return () => stop()
  },
}
