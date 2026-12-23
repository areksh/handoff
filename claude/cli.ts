import { readFileSync } from "node:fs"
import { claudeEntries } from "../src/claude-transcript.ts"
import { createDraft, loadRequest } from "../src/store.ts"

// The Claude Code mod has no Node APIs, so it runs this script: JSON on stdin, JSON on stdout.
async function run(command: string, input: any): Promise<unknown> {
  if (command === "request") return loadRequest(input.goal ?? "")
  if (command !== "draft") throw new Error(`unknown command "${command}"`)
  if (!input.directory || !input.summary) throw new Error("directory and summary are required")
  return createDraft({
    tool: "claude",
    directory: input.directory,
    sessionID: input.sessionID,
    summary: input.summary,
    files: input.files ?? [],
    entries: async () => {
      if (!input.transcriptPath) throw new Error("this session has no transcript")
      return claudeEntries(readFileSync(input.transcriptPath, "utf8"))
    },
  })
}

try {
  const result = await run(process.argv[2], JSON.parse(readFileSync(0, "utf8")))
  process.stdout.write(JSON.stringify(result))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
