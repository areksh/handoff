import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import {
  buildPrompt,
  buildRequest,
  DEFAULT_INSTRUCTIONS,
  filesToRead,
  formatConversation,
  relativePath,
  type DraftFile,
  type Entry,
  type Tool,
} from "./text.ts"

export type Draft = { prompt: string; promptPath?: string; files: number; tokens: number; notices: string[] }

const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const CONVERSATION_NAME = /^(claude|opencode)-[A-Za-z0-9_-]+\.md$/

const configFolder = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "handoff")
const dataFolder = () => path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"), "handoff")
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function conversationPath(tool: Tool, sessionID: string): string {
  const name = `${tool}-${sessionID}.md`
  if (!CONVERSATION_NAME.test(name)) throw new Error(`unexpected session id "${sessionID}"`)
  return path.join(dataFolder(), "conversations", name)
}

async function writePrivate(file: string, text: string): Promise<void> {
  const folder = path.dirname(file)
  await fs.mkdir(folder, { recursive: true, mode: 0o700 })
  await fs.chmod(folder, 0o700)
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    await fs.writeFile(temporary, text, { mode: 0o600 })
    await fs.rename(temporary, file)
  } catch (error) {
    await fs.rm(temporary, { force: true })
    throw error
  }
}

export async function loadRequest(goal: string): Promise<{ text: string; notice?: string }> {
  const file = path.join(configFolder(), "prompt.md")
  let instructions = DEFAULT_INSTRUCTIONS
  let notice: string | undefined
  try {
    const text = await fs.readFile(file, "utf8")
    if (text.trim()) instructions = text
    else notice = `${file} is empty, so the default instructions were used.`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, DEFAULT_INSTRUCTIONS, { flag: "wx" })
      } catch (error) {
        notice = `Could not create ${file}: ${reason(error)}`
      }
    } else {
      notice = `Could not read ${file}, so the default instructions were used: ${reason(error)}`
    }
  }
  return { text: buildRequest(instructions, goal), notice }
}

async function deleteOld(folder: string): Promise<void> {
  for (const name of await fs.readdir(folder)) {
    if (!CONVERSATION_NAME.test(name)) continue
    const file = path.join(folder, name)
    const stats = await fs.lstat(file).catch(() => undefined)
    if (stats?.isFile() && Date.now() - stats.mtimeMs > KEEP_MS) await fs.rm(file, { force: true })
  }
}

export async function saveConversation(o: {
  tool: Tool
  directory: string
  sessionID: string
  entries: Entry[]
}): Promise<string> {
  const file = conversationPath(o.tool, o.sessionID)
  await writePrivate(file, formatConversation({ ...o, savedAt: new Date() }))
  await deleteOld(path.dirname(file)).catch(() => {})
  return file
}

export async function savePrompt(prompt: string): Promise<string> {
  const file = path.join(dataFolder(), "last-prompt.md")
  await writePrivate(file, prompt)
  return file
}

async function isText(file: string): Promise<boolean> {
  const handle = await fs.open(file)
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0)
    return !buffer.subarray(0, bytesRead).includes(0)
  } finally {
    await handle.close()
  }
}

export async function readableFiles(
  directory: string,
  paths: string[],
): Promise<{ path: string; absolute: string; size: number }[]> {
  const found = await Promise.all(
    paths.map(async (name) => {
      const absolute = path.resolve(directory, name)
      try {
        const stats = await fs.stat(absolute)
        return stats.isFile() && (await isText(absolute)) ? [{ path: name, absolute, size: stats.size }] : []
      } catch {
        return []
      }
    }),
  )
  return found.flat()
}

export async function estimateTokens(directory: string, prompt: string): Promise<number> {
  const files = await readableFiles(directory, filesToRead(prompt))
  return Math.ceil(prompt.length / 4) + files.reduce((sum, file) => sum + Math.ceil(file.size / 4), 0)
}

const EXAMPLE = /\.(example|sample|template)$/i
const SECRET_NAME =
  /^(\.env(\..*)?|\.netrc|\.npmrc|\.credentials\.json|keystore\.properties|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|jks|keystore))$/i
const SECRET_FOLDER = /(^|\/)(secrets|\.ssh|\.gnupg|\.aws)\//i

/** Follows links, so a harmless name cannot hide where a file really is. */
async function checkFile(directory: string, name: string): Promise<{ outside: boolean; secret: boolean }> {
  const real = path.relative(await fs.realpath(directory), await fs.realpath(path.resolve(directory, name)))
  const secret = [name, real].some(
    (file) => SECRET_FOLDER.test(file) || (SECRET_NAME.test(path.basename(file)) && !EXAMPLE.test(file)),
  )
  return { outside: real === ".." || real.startsWith(`..${path.sep}`) || path.isAbsolute(real), secret }
}

export async function createDraft(o: {
  tool: Tool
  directory: string
  sessionID: string
  summary: string
  files: DraftFile[]
  entries: () => Promise<Entry[]>
}): Promise<Draft> {
  const notices: string[] = []
  const wanted = o.files.map((file) => ({ ...file, path: relativePath(o.directory, file.path) }))
  const readable = new Set(
    (await readableFiles(o.directory, wanted.filter((file) => file.read).map((file) => file.path))).map((f) => f.path),
  )
  for (const name of [...readable]) {
    const { outside, secret } = await checkFile(o.directory, name)
    if (secret) {
      readable.delete(name)
      notices.push(`${name} may hold secrets, so it is only mentioned. Put @ in front of it to load it.`)
    } else if (outside) notices.push(`${name} is outside the project and will be loaded.`)
  }
  const files = wanted.map((file) => ({ ...file, read: file.read && readable.has(file.path) }))

  let conversation: string | undefined
  try {
    conversation = await saveConversation({ ...o, entries: await o.entries() })
  } catch (error) {
    notices.push(`The conversation could not be saved: ${reason(error)}`)
  }

  const prompt = buildPrompt({ ...o, files, conversation })
  let promptPath: string | undefined
  try {
    promptPath = await savePrompt(prompt)
  } catch (error) {
    notices.push(`A copy of the prompt could not be saved: ${reason(error)}`)
  }
  return {
    prompt,
    promptPath,
    files: new Set(files.map((file) => file.path)).size,
    tokens: await estimateTokens(o.directory, prompt),
    notices,
  }
}
