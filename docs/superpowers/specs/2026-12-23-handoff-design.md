# Handoff plugin: design

One plugin, in this repo, for Claude Code and OpenCode. It replaces `opencode-handoff` 0.7.0 in Arek's OpenCode setup.

Items marked **(call)** are choices made while writing this, not things Arek asked for.

## Why

- Arek uses both tools and wants to customise the handoff instructions in one place.
- He moves tasks between the tools, so he needs to be able to get just the prompt, without starting a session.
- He wants to review the prompt before anything runs. The current plugin has a review dialog, but starts without it when the dialog doesn't open within 3 seconds.
- The new agent should be able to look things up in the old conversation, and find Arek's own messages quickly.

## Goals

1. `/handoff [goal]` works in both tools and drafts a handoff prompt from the current conversation.
2. Both tools read the same instructions file, on every use.
3. When the draft is ready: start a new session, copy the prompt, or cancel.
4. Nothing starts without approval, in any situation.
5. The old conversation is saved as a searchable file that either tool can read.

## Non-goals

- Starting a session in the other tool directly. Copy and paste covers this.
- `read_session`. The saved conversation replaces it.
- Different instructions per tool or per project.
- Publishing to npm or a public marketplace.

It has failed if a draft can be lost, a session can start unreviewed, or an edit to the instructions can break the plugin.

## Approaches

1. **Custom review screen in both tools.** Most alike, most code, and Claude Code's pane text fields are awkward for a long prompt.
2. **Each tool's best editor. Picked by Arek.** A dialog in OpenCode; the normal prompt box in Claude Code. Slightly different feel, much less to build.
3. **Review in a Markdown file.** Simplest and identical in both, but an extra step every time.

## How it works

1. Arek types `/handoff <goal>`. The goal is optional; without one, the draft continues the current work.
2. The plugin sends the agent the instructions. The agent writes a summary, picks files, and passes both to the tool `handoff_draft`.
3. The plugin builds the final prompt and shows the choices. The tool returns at once, telling the agent the draft is with the user and to stop there.
4. Arek chooses.

The agent may also call `handoff_draft` when Arek asks for a handoff in his own words. **(call)** This is safe because it only produces a draft.

### Claude Code

```
Handoff ready · 5 files · ~1,200 tokens
[ New session ]  [ Copy prompt ]  [ Cancel ]
```

- **New session** clears the conversation and puts the prompt in the prompt box, unsent. Arek edits it and presses Enter.
- **Copy prompt** puts it on the clipboard. The conversation stays as it is.
- **Cancel** closes the choices.

The choices have to work with and without fullscreen rendering, and from the keyboard. If a turn is still running when he presses New session, wait for it to end.

### OpenCode

A dialog holding the whole prompt in one editable text box, with the token estimate and the same three choices.

- **New session** creates a session with the same agent and model, sends the edited prompt, and switches to it.
- **Copy prompt** copies the edited text.
- **Cancel**, or Esc, closes it.

There is no separate file table as in the current plugin; files are edited in the text. **(call)**

### When the choices can't be shown

No session starts in any of these. **(call)**

- **Claude Code's desktop app and VS Code** can draw the choices but can't clear the conversation from a plugin. Show Copy prompt and Cancel only.
- **`claude -p`, `opencode run`, OpenCode's desktop app, or a user who has switched to another session:** the prompt is returned as text in the conversation.

## The prompt

The same text is used for a new session and for copying:

```
Continuing work from a Claude Code session in /home/arek/Code/example.

<the agent's summary>

## Files
Read first:
- @src/foo.ts: what it holds and why it matters

For reference:
- README.md: setup notes

## Earlier conversation
Saved at /home/arek/.local/share/handoff/conversations/claude-<session id>.md.
Don't read it all. If something is missing, start with the index of user messages at the top,
or search for lines matching "^=== USER MESSAGE", and read only the part you need.
```

- `@` before a path means "load this file's contents". Deleting the `@` leaves it as a path only. This is the same in both tools. **(call)**
- In OpenCode the plugin attaches the `@` files listed under "Read first" when it creates the session. An `@` elsewhere in the text does nothing. Missing, binary or unreadable files are left as plain paths.
- In Claude Code, pressing Enter is expected to load them as it does for a typed prompt. If it doesn't, the agent reads them itself, which is acceptable.
- Paths are relative to the project directory, or absolute when outside it.
- The token estimate is about 4 characters per token, prompt plus `@` files.

## The instructions file

- `~/.config/handoff/prompt.md`, respecting `XDG_CONFIG_HOME`. Created with default text if missing, never overwritten.
- The default is adapted from the current plugin: pick 3 to 5 files to read first, list the rest, keep decisions, constraints and preferences, leave out dead ends and chatter.
- `{{goal}}` marks where the goal goes. If it isn't there, the goal is added at the end.
- The file covers only what a good handoff contains. How to call `handoff_draft` is added by the plugin, so an edit can't break it. **(call)**
- An empty or unreadable file falls back to the default, with a notice.

## The saved conversation

Saved to `~/.local/share/handoff/conversations/<tool>-<session id>.md`, respecting `XDG_DATA_HOME`. It is written when the draft is made, so the path in the prompt always exists. A second handoff from the same session replaces it.

```
Conversation from Claude Code
Project: /home/arek/Code/example
Session: <id>
Saved: 2026-12-23 10:15

=== INDEX OF USER MESSAGES ===
line 14: #1 in opencode i have a plugin called handoff. i'd like you make me a...
line 97: #2 I'd like to be able to customise the prompt across different tools...

=== USER MESSAGE 1 ===
...

=== ASSISTANT MESSAGE ===
...

=== TOOL CALL: Read ===
...
```

- Every message starts with a marker line. A line in the content that starts with `=== ` is indented by one space, so a search finds only real markers.
- The index gives real line numbers and the first 100 characters of each message.
- **USER MESSAGE** is only what Arek wrote, including his answers to an agent's questions, marked `=== USER MESSAGE 4 (answer) ===` with the question above the answer.
- Text the tools insert (reminders, background results, loaded skills, compaction summaries) is marked `=== SYSTEM MESSAGE ===` wherever the tool's data tells them apart. For a slash command, the user message is what he typed, not what it expanded to, where the tool records that. OpenCode's stored messages appear to hold only the expanded text; there, that text is accepted as the user message.
- Plugins can also put text in front of what Arek typed (superpowers does this to the first message in OpenCode). If it is stored as part of the message, a leading block wrapped in a tag such as `<EXTREMELY_IMPORTANT>` goes under `SYSTEM MESSAGE`, so the index shows his words.
- Tool calls show the name, the input, and the output, with input and output each cut at 2,000 characters and marked as cut. **(call)** Thinking is left out.
- Messages from before a compaction are included where the tool still has them. Messages undone by a rewind are left out.
- Subagent conversations are not included, only their results.
- The current `/handoff` request is left out.

**Privacy.** These files can hold anything seen in a session, including secrets. The folder is readable only by Arek (0700, files 0600). Files not updated for 30 days are deleted whenever a new one is saved. Only files in that folder matching the plugin's own naming are ever deleted.

**Permission prompts.** The folder is outside the project, so either tool may ask before reading it. The README gives the rule that allows reading it in each tool. Adding those to Arek's settings is part of installation, after showing him the change.

## When something goes wrong

- The final prompt is also saved as `~/.local/share/handoff/last-prompt.md` (0600), so it can't be lost.
- Claude Code refuses to clear: nothing changes, the choices stay, and the reason is shown.
- The prompt box can't be filled after clearing: copy the prompt instead and say so, with the path of the saved prompt.
- Copying fails: say so and show the path of the saved prompt.
- OpenCode can't create the session: the dialog stays open with the edits intact.
- The conversation can't be saved: carry on without the "Earlier conversation" section and show a notice.

## Constraints

- Target versions: Claude Code 2.1.355 (mods), OpenCode 2.4.1 (V2 plugin API, server and TUI parts).
- Claude Code mods reach files, clipboard and session only through the API they are given. The shared code must therefore be plain functions (text and data in, text out) with no Node imports. Each tool's side does its own reading and writing.
- Follow `~/Code/ai-diary`: plain TypeScript, no build step, loaded live from the checkout, a local marketplace in `.claude-plugin/`, `node --test`.
- The OpenCode tool name must start with `handoff`: `~/.config/opencode/agents/local*.md` deny `handoff*`.
- Both plugins use `/handoff`, so the old one is removed from `~/.config/opencode/opencode.jsonc` when the new one is added.
- `opencode-handoff` is MIT licensed (Josh Thomas). Keep its notice for anything adapted.

## Check first

The Claude Code flow is confirmed only from the docs and type declarations. Before building the rest, test in a live 2.1.355 session:

1. A button press can clear the conversation (`$.session.load({ messages: [] })`) and then fill the prompt box (`$.prompt.fill`).
2. `@path` in a filled prompt loads the file on Enter.
3. `/resume` brings the old conversation back.
4. The choices are usable outside fullscreen.

If 1 fails, New session becomes "copy the prompt and tell Arek to run `/clear` and paste". If 3 or 4 fails, stop and ask him.

## Done when

- `/handoff` works in both tools with all three choices, tried live.
- A prompt copied from each tool works when pasted into the other, and the agent there can find a named user message in the saved conversation without reading the whole file.
- An edit to `prompt.md` shows up in the next handoff in both tools without a restart.
- Switching session while the draft is being written never starts a session.
- Tests cover the prompt, the conversation format (markers, index line numbers, content that looks like a marker), the instructions fallback, and the 30-day clean-up.
- `opencode-handoff` is removed and the README covers installing, customising and permissions.

## Left to the builder

Code layout, how each tool's messages are read, wording of notices, key bindings, and the look of the pane and dialog within the descriptions above.
