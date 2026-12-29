import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, On, RenderElement } from 'claude-code'

import { newest, summary } from '../hooks/glance'
import { canStop, outcome } from '../hooks/stop'
import { newChat } from '../hooks/track'
import type { AgentRow } from '../types'

const spend = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 }
const row = (id: string, status: AgentRow['status'], batch = 1, endedAt?: number): AgentRow => ({
  id, type: 'Explore', task: `task ${id}`, status, startedAt: 1000, batch, base: spend, raw: spend, ...(endedAt === undefined ? {} : { endedAt }),
})

const CHATS = [
  { sessionId: 'here', name: 'Mine', status: 'idle', hostSessionId: 'local_h', pid: 10 },
  { sessionId: 'quiet', name: 'Quiet', status: 'idle', hostSessionId: 'local_q', pid: 11 },
  { sessionId: 'calm', name: 'Calm', status: 'idle', hostSessionId: 'local_c', pid: 12 },
  { sessionId: 'busy', name: 'Busy', status: 'busy', hostSessionId: 'local_b', pid: 13 },
  { sessionId: 'term', name: 'In a terminal', status: 'idle', pid: 14 },
].map(c => `C\t${JSON.stringify(c)}\n`).join('')

function world(on: On, agents: () => AgentInfo[] = () => []) {
  const clock = mock.clock(on, { now: 10_000 })
  const store = new Map<string, unknown>()
  const ran: string[][] = []
  const did: string[] = []
  const panes = new Set<string>()
  on('process.run', (_, e) => {
    const argv = [...(e as unknown as { argv: string[] }).argv]
    ran.push(argv)
    return { value: { exitCode: 0, stderr: '', stdout: argv[2]?.includes('kill -INT') ? 'stopped\nstopped\n' : argv[2]?.includes('subagents/*.meta') ? CHATS : '' } } as never
  })
  on('agent.list', () => ({ value: agents() }))
  on('session.id', () => ({ value: 'here' }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('session.info', () => ({ value: { transcriptPath: '/c/projects/p/here.jsonl' } }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('fs.list', () => ({ value: [] }))
  on('store.get', (_, e) => (e.isVersioned ? { value: store.get(e.key), version: 1 } : { value: store.get(e.key) }) as never)
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.set', (_, e) => (store.set(e.key, e.value), { value: { isSet: true, version: 2 } }) as never)
  on('store.delete', (_, e) => (store.delete(e.key), { value: undefined }) as never)
  on('ui.toast', (_, e) => (did.push(e.text), { value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [...panes].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })) }))
  on('ui.open', (_, e) => (panes.add(e.id), did.push(`open ${e.id} ${e.placement}`), { value: { isPlaced: true } }))
  on('ui.close', (_, e) => (panes.delete(e.id), { value: undefined }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('prompt.edit', (_, e) => ({ text: e.text, cursor: e.cursor }) as never)
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
  on('ui.render', { component: 'BesidePrompt' }, ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)

  return { clock, store, ran, did, panes }
}

const view = { scroll: { offset: 0, bodyRows: 40 }, view: {} }
const BAND = {
  plugin: 'vitals', surface: 'desktop', component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, ...view },
} as const
const BESIDE = {
  plugin: 'vitals', surface: 'desktop', component: 'BesidePrompt',
  props: { maxColumns: 0, floatRows: 40, floatColumns: 100, isWorking: false, view: {} },
} as const
const tick = { answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId: 'none', reason: 'answer' } as const

test('a click on the conversation closes what is open, and nothing lies over it otherwise', async ($, on) => {
  const { clock } = world(on)
  await $.turn.complete(tick)
  const band = await $.ui.mount(BAND)
  const beside = await $.ui.mount(BESIDE)
  const isOpen = async () => JSON.stringify(await band.drawn()).includes('list-chats')
  const isCovered = async () => (await beside.find({ type: 'Client' })) !== undefined
  expect([await isOpen(), await isCovered()]).toEqual([false, false])
  await band.press({ key: 'meter-chats' })
  expect([await isOpen(), await isCovered()]).toEqual([true, true])
  await beside.pointer({ type: 'move', x: 3, y: 3 })
  expect(await isOpen()).toBe(true)
  await beside.pointer({ type: 'down', x: 3, y: 3, button: 'left' })
  await clock.advance(1)
  expect([await isOpen(), await isCovered()]).toEqual([false, false])
  // Sending a message closes it as well.
  await band.press({ key: 'meter-chats' })
  await $.prompt.submit({ text: 'hi' } as never)
  expect(await isOpen()).toBe(false)
  await beside.unmount()
  await band.unmount()
})

test('going to another chat closes the list', async ($, on) => {
  const { clock, ran } = world(on)
  await $.turn.complete(tick)
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'meter-chats' })
  await band.press({ key: 'go-quiet' })
  await clock.advance(1)
  expect(ran.some(argv => argv[1] === 'claude://code/continue?session=local_q')).toBe(true)
  expect(JSON.stringify(await band.drawn())).not.toContain('list-chats')
  await band.unmount()
})

test('only idle chats of the app can be stopped, one or all, and the list stays open', async ($, on) => {
  const { clock, ran, did } = world(on)
  await $.turn.complete(tick)
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'meter-chats' })
  const keys = (await band.findAll({ type: 'Button' })).map(b => b.key).filter(k => String(k).startsWith('stop-'))
  expect(keys.sort()).toEqual(['stop-calm', 'stop-idle', 'stop-quiet'])
  const stops = () => ran.filter(argv => argv[2]?.includes('kill -INT')).map(argv => argv.slice(4))
  await band.press({ key: 'stop-quiet' })
  await clock.advance(1)
  expect(stops()).toEqual([['/c', '11:quiet']])
  await clock.advance(1500)
  await band.press({ key: 'stop-idle' })
  await clock.advance(1)
  expect(stops()[1]).toEqual(['/c', '11:quiet', '12:calm'])
  expect(did.at(-1)).toContain('Stopped 2 idle chats.')
  expect(JSON.stringify(await band.drawn())).toContain('list-chats')
  await band.unmount()
})

test('what may be stopped, and what is said of it', () => {
  const idle = { ...newChat('x'), host: 'local_x', pid: 5 }
  expect(canStop(idle, 'y')).toBe(true)
  for (const c of [{ ...idle, isWorking: true }, { ...idle, isWaiting: true }, { ...idle, agents: [row('a', 'running')] }]) expect(canStop(c, 'y')).toBe(false)
  expect(canStop(idle, 'x')).toBe(false)
  expect(outcome('stopped\n', 1)).toBe('Stopped 1 idle chat. It starts again when you send a message.')
  expect(outcome('stopped\nbusy\n', 2)).toContain('1 chat still had work running')
  expect(outcome('', 1)).toBe('That chat had already stopped.')
})

test('the small view: only the newest group, plain about the end', () => {
  const chat = (agents: AgentRow[], batch = 1) => ({ ...newChat('x'), batch, agents })
  const said = (agents: AgentRow[], batch = 1) => { const { state, title, aside } = summary(newest(chat(agents, batch))); return [state, title, aside] }
  expect(said([])).toEqual(['none', 'No subagents running', ''])
  expect(said([row('a', 'done', 1, 4000), row('b', 'running')])).toEqual(['running', '1 running', '1 of 2 ended'])
  expect(newest(chat([row('a', 'done', 1, 4000), row('b', 'running')])).map(a => a.id)).toEqual(['b', 'a'])
  expect(said([row('a', 'done', 1, 4000), row('b', 'done', 1, 66_000)])).toEqual(['done', 'All 2 finished', '1m 5s'])
  expect(said([row('a', 'done', 1, 4000), row('b', 'failed', 1, 5000)])).toEqual(['failed', '1 of 2 subagents did not finish', '4s'])
  expect(said([row('a', 'failed', 1, 4000), row('b', 'running', 2)], 2)).toEqual(['running', '1 running', ''])
})

for (const surface of ['desktop', 'terminal'] as const) test(`the small view stays open, outlives the next prompt and comes back with its chat, on ${surface}`, async ($, on) => {
  const agent = (status: AgentInfo['status']) => ({ id: 'a', type: 'Explore', description: 'Look around', status, kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1000, cwd: '/', tokenCount: 0, tokenSamples: [], hasRow: true, usage: [] }) as unknown as AgentInfo
  let agents = [agent('running')]
  const { clock, store, did, panes } = world(on, () => agents)
  await $.turn.complete(tick)
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'pin' })
  for (let i = 0; i < 20; i += 1) await clock.advance(50)
  expect(did).toEqual(['open subagents widget'])
  expect(store.get('pinned:here')).toBe(true)

  const pane = await $.ui.mount({
    plugin: 'vitals', surface, component: 'Pane', requestId: 'subagents',
    props: { title: 'Subagents', isFocused: false, bodyColumns: 40, placement: surface === 'desktop' ? 'widget' : 'dock', ...view },
  })
  const text = async () => JSON.stringify(await pane.drawn())
  for (const words of ['1 running', 'Look around']) expect(await text()).toContain(words)
  agents = [agent('completed')]
  await $.turn.complete(tick)
  await $.prompt.submit({ text: 'next' } as never)
  for (const words of ['Finished', 'Done']) expect(await text()).toContain(words)

  // A chat that was stopped has lost its panes; the app attaching brings this one back.
  panes.clear()
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  await clock.advance(1)
  expect(did.filter(d => d === 'open subagents widget').length).toBe(2)
  // A press while it is on screen closes it for good.
  await band.press({ key: 'pin' })
  for (let i = 0; i < 20; i += 1) {
    await pane.drawn()
    await clock.advance(50)
  }
  expect([panes.size, store.has('pinned:here')]).toEqual([0, false])
  await pane.unmount()
  await band.unmount()
})
