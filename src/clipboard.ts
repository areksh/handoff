import { spawn } from "node:child_process"

const COMMANDS = [["wl-copy"], ["xclip", "-selection", "clipboard"], ["pbcopy"]]

function pipe([command, ...args]: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] })
    child.on("error", () => resolve(false))
    child.on("exit", (code) => resolve(code === 0))
    child.stdin.on("error", () => {})
    child.stdin.end(text)
  })
}

export async function copyText(text: string): Promise<boolean> {
  for (const command of COMMANDS) if (await pipe(command, text)) return true
  return false
}
