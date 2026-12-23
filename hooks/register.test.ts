// Run with: claude plugin test
import { expect, mock, test } from 'claude-code/testing'

const BAND: any = {
  plugin: 'handoff',
  component: 'AbovePrompt',
  requestId: 'handoff',
  viewport: { columns: 100, rows: 30 },
  props: {},
}

const DRAFT = { prompt: 'the prompt', promptPath: '/data/last-prompt.md', files: 2, tokens: 1200, notices: [] }

function engine(on: any, answers: Record<string, any> = {}) {
  const seen = { copied: [] as string[], filled: [] as string[], logs: [] as string[], loads: 0, id: 'old' }
  const clock = mock.clock(on)
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(DRAFT), stderr: '' } }))
  on('session.id', () => ({ value: seen.id }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.info', () => ({ value: { transcriptPath: '/t.jsonl', state: { status: answers.status ?? 'idle' } } }))
  on('session.surfaces', () => ({ value: answers.surfaces ?? ['terminal'] }))
  on('session.load', ($: any, e: any, next: any) => {
    seen.loads += 1
    const refused = answers.load?.(seen.loads)
    if (refused) return refused
    if (answers.deny) throw new Error('a turn is running')
    return next(e)
  })
  on('prompt.fill', ($: any, e: any) => {
    seen.filled.push(e.text)
    return { isFilled: true }
  })
  on('ui.copy', ($: any, e: any) => {
    seen.copied.push(e.text)
    return { value: answers.isCopied === false ? { isCopied: false, reason: 'no-clipboard' } : { isCopied: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', ($: any, e: any) => {
    seen.logs.push(e.text)
    return { value: undefined }
  })
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', ($: any, e: any) => ({ text: e.text }))
  return { seen, clock }
}

const call = ($: any, extra = {}) => $.tool.call({ tool: 'mcp__handoff__handoff_draft', summary: 's', files: [], ...extra })

// The test kit cannot answer a successful session.load, so what follows one is checked by hand.
test('nothing is cleared until New session is pressed', async ($, on) => {
  const { seen } = engine(on)
  await call($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /2 files · ~1,200 tokens/ })).toBeDefined()
  expect(seen.loads).toBe(0)
  await ui.press({ key: '1' })
  expect(seen.loads).toBe(1)
})

test('new session waits for a running turn, then tries once more', async ($, on) => {
  const { seen, clock } = engine(on, { status: 'busy', deny: true })
  await call($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: '1' })
  expect(await ui.find({ type: 'Text', text: /Waiting for the current turn/ })).toBeDefined()
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: '', durationMs: 0, isAborted: false })
  await clock.advance(1000)
  expect(seen.loads).toBe(2)
  expect(await ui.find({ type: 'Text', text: /was not cleared/ })).toBeDefined()
  expect(await ui.find({ key: '1' })).toBeDefined()
})

test('a refused clear keeps the choices and says why', async ($, on) => {
  const { seen } = engine(on, { load: () => ({ skip: 'on hold' }) })
  await call($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: '1' })
  expect(await ui.find({ type: 'Text', text: /not cleared: on hold/ })).toBeDefined()
  expect(await ui.find({ key: '1' })).toBeDefined()
  expect(seen.filled).toEqual([])
})

test('a failed copy keeps the choices and names the saved prompt', async ($, on) => {
  engine(on, { isCopied: false })
  await call($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: '2' })
  expect(await ui.find({ type: 'Text', text: /last-prompt\.md/ })).toBeDefined()
  expect(await ui.find({ key: '2' })).toBeDefined()
})

test('apps that cannot clear offer copy and cancel only', async ($, on) => {
  engine(on, { surfaces: ['vscode'] })
  await call($)
  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  expect(await ui.find({ key: '1' })).toBeUndefined()
  expect(await ui.find({ key: '2' })).toBeDefined()
  expect(await ui.find({ key: '3' })).toBeDefined()
})

test('with nothing to draw on, the prompt is in the tool result', async ($, on) => {
  const { seen } = engine(on, { surfaces: [] })
  const { result } = await call($)
  expect(result).toMatch(/the prompt$/)
  expect(seen.loads).toBe(0)
})

test('a subagent cannot draft a handoff', async ($, on) => {
  engine(on)
  expect((await call($, { agentId: 'a1' })).deny).toMatch(/main conversation/)
})

test('the choices close when the user carries on with something else', async ($, on) => {
  const { seen } = engine(on)
  await call($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await $.prompt.submit({ text: 'done', origin: { kind: 'task-notification' }, wait: false } as any)
  expect(await ui.find({ key: '1' })).toBeDefined()
  await $.prompt.submit({ text: '1. also do this', origin: { kind: 'composer' }, wait: false } as any)
  expect(await ui.find({ key: '1' })).toBeUndefined()
  expect(seen.logs[0]).toMatch(/last-prompt\.md/)
})

test('a waiting new session is not tried in another conversation', async ($, on) => {
  const { seen, clock } = engine(on, { status: 'busy', deny: true })
  await call($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: '1' })
  seen.id = 'other'
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: '', durationMs: 0, isAborted: false })
  await clock.advance(1000)
  expect(seen.loads).toBe(1)
})
