# handoff

Plugin for Claude Code and OpenCode. `src/` is shared. `hooks/register.ts` is the Claude Code mod, which runs `claude/cli.ts` for anything needing Node. `index.ts` is the OpenCode server part and `tui.tsx` its dialog.

## Tests
- Targeted: `node --test test/text.test.mts`; one test: add `--test-name-pattern "<text>"`
- Claude Code mod: `claude plugin test` (runs `hooks/register.test.ts`)
- Full: `npm test` (a few seconds)
- Node tests are named `.test.mts` because `claude plugin test` runs every `.test.ts` it finds.
- `tui.tsx` has no automated tests: try it with `opencode --standalone` and a temporary `XDG_CONFIG_HOME`.
- There is no build step, and nothing type-checks the code.

## Rules
- Both tools load this checkout live, so a broken edit breaks `/handoff` in running sessions. Run the tests after each change.
- No session may start without the user choosing it.
- `hooks/register.ts` can only import files that use no Node modules.
- Claude Code's transcript format is undocumented. After changing `src/claude-transcript.ts`, compare counts against long real transcripts, including ones with compactions.
