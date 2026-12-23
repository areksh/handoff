# handoff

A plugin for Claude Code and OpenCode that hands your work to a fresh session. `/handoff` has the agent write a prompt from the current conversation, and you decide what happens to it. Nothing starts until you say so.

## Use

```
/handoff finish the import screen
```

The text after `/handoff` says what the next session should focus on. Leave it out to continue the current work. You can also ask for a handoff in your own words.

When the draft is ready you get three choices:

| | Claude Code (terminal) | OpenCode (terminal) |
| :- | :- | :- |
| **New session** | `1`: clears the conversation and puts the prompt in the prompt box. Edit it, then press Enter. | `ctrl+s`: starts a new session with the text as you edited it |
| **Copy prompt** | `2` | `ctrl+y` |
| **Cancel** | `3` | `esc` |

- In Claude Code the number keys work while the prompt box is empty. Sending another message closes the choices. To get the old conversation back after New session, use `/resume`.
- Claude Code's desktop app and VS Code offer Copy and Cancel only, because plugins can't clear the conversation there.
- Where the choices can't be shown, such as `claude -p`, `opencode run`, or after switching to another OpenCode session, the prompt is given as text in the conversation. In `claude -p`, ask in your own words instead of using `/handoff`.

To move a task to the other tool, choose Copy prompt and paste it there.

**Files.** Under "Read first", `@src/foo.ts` loads the file's contents into the new session. Delete the `@` to only mention the file. The draft warns about files outside the project, and only mentions files that look like they hold secrets; add the `@` yourself to load one.

## Change the instructions

Edit `~/.config/handoff/prompt.md`. Both tools read it every time, so there is nothing to restart. It is created the first time you use `/handoff`; delete it to get the default back.

`{{goal}}` marks where the text after `/handoff` goes. The plugin adds how to deliver the draft by itself, so the file only needs to say what makes a good handoff.

## Saved conversations

Each draft saves the conversation to `~/.local/share/handoff/conversations/`, and the prompt tells the new session where it is. An index at the top lists your messages with their line numbers, and every message starts with a marker line, such as `=== USER MESSAGE 3 ===`, that can be searched for with `^=== USER MESSAGE`.

These files can contain anything seen in the session, including secrets. Only your user account can read them, and files not updated for 30 days are deleted the next time a conversation is saved. The latest prompt is kept in `~/.local/share/handoff/last-prompt.md`.

`XDG_CONFIG_HOME` and `XDG_DATA_HOME` are respected.

## Install

Needs Node 22.18 or later, Claude Code 2.1.355 or later, OpenCode 2.4.1 or later.

**Claude Code**

```sh
claude plugin marketplace add ~/Code/handoff
claude plugin install handoff@handoff
```

To let it read saved conversations without asking, add this to `permissions.allow` in `~/.claude/settings.json`:

```json
"Read(~/.local/share/handoff/**)"
```

**OpenCode**

Remove `opencode-handoff` if you have it, since both use `/handoff`. Then add this to `plugins` in `~/.config/opencode/opencode.jsonc`:

```json
{ "package": "~/Code/handoff/" }
```

OpenCode reads files outside the project without asking by default. If you have an `external_directory` rule that asks or denies, add this after it in `permissions`:

```json
{ "action": "external_directory", "resource": "~/.local/share/handoff/*", "effect": "allow" }
```

## Development

`npm test` runs everything. See `CLAUDE.md`.

Parts are adapted from [opencode-handoff](https://github.com/joshuadavidthomas/opencode-handoff) by Josh Thomas (MIT).
