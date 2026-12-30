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

function world(on: On, agents: () => AgentInfo[] = () => [], chats = CHATS) {
  const clock = mock.clock(on, { now: 10_000 })
  const store = new Map<string, unknown>()
  const ran: string[][] = []
  const did: string[] = []
  const panes = new Set<string>()
  on('process.run', (_, e) => {
    const argv = [...(e as unknown as { argv: string[] }).argv]
    ran.push(argv)
    return { value: { exitCode: 0, stderr: '', stdout: argv[2]?.includes('kill -INT') ? 'stopped\nstopped\n' : argv[2]?.includes('subagents/*.meta') ? chats : '' } } as never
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
  on('ui.status', () => ({ value: undefined }))
  on('mcp.call', () => ({ value: { content: [] } }) as never)
  on('ui.toast', (_, e) => (did.push(e.text), { value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [...panes].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })) }))
  on('ui.open', (_, e) => (panes.add(e.id), did.push(`open ${e.id} ${e.placement}`), { value: { isPlaced: true } }))
  on('ui.close', (_, e) => (panes.delete(e.id), { value: undefined }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
  on('ui.focus', () => ({}))

  return { clock, store, ran, did, panes }
}

const sampled = (store: Map<string, unknown>) => {
  store.set('claimedAt-3', 10_000)
  store.set('sample-3', {
    at: 10_000, cores: 8, cpu: 10, cpuReadings: [10], load1: 1, load5: 1, memTotal: 100, swapUsed: 0, memUsed: 50, pressure: 1, heat: 0, batteryC: 30,
    diskTotal: 100, diskFree: 50, byCpu: [], byMem: [], stuck: [], sims: [], dormant: [],
  })
}
const view = { scroll: { offset: 0, bodyRows: 40 }, view: {} }
const BAND = {
  plugin: 'vitals', surface: 'desktop', component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, ...view },
} as const
const FOCUSED = { ...BAND, props: { ...BAND.props, isFocused: true } }
const tick = { answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId: 'none', reason: 'answer' } as const

test('a card closes once the app says the keyboard went elsewhere, and not before', async ($, on) => {
  const { clock } = world(on)
  await $.turn.complete(tick)
  const draw = async (site: typeof BAND | typeof FOCUSED) => {
    const band = await $.ui.mount(site)
    const text = JSON.stringify(await band.drawn())
    await clock.advance(1)
    await band.unmount()
    return text.includes('list-chats')
  }
  const press = async () => {
    const band = await $.ui.mount(BAND)
    await band.press({ key: 'meter-chats' })
    await band.unmount()
  }
  // The press comes before the app says the row has the keyboard.
  await press()
  expect([await draw(BAND), await draw(BAND), await draw(FOCUSED), await draw(FOCUSED)]).toEqual([true, true, true, true])
  // A click anywhere else.
  await draw(BAND)
  expect(await draw(BAND)).toBe(false)
  // Sending a message closes it as well.
  await press()
  expect(await draw(BAND)).toBe(true)
  await $.prompt.submit({ text: 'hi' } as never)
  expect(await draw(BAND)).toBe(false)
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

test('one button, one panel: made small it shows only the subagents, and it comes back as it was', async ($, on) => {
  const agent = (status: AgentInfo['status']) => ({ id: 'a', type: 'Explore', description: 'Look around', status, kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1000, cwd: '/', tokenCount: 0, tokenSamples: [], hasRow: true, usage: [] }) as unknown as AgentInfo
  let agents = [agent('running')]
  const { clock, store, did, panes } = world(on, () => agents)
  const pass = async (ms: number) => { for (let i = 0; i < ms; i += 50) await clock.advance(50) }
  const mountPane = (placement: 'dock' | 'widget') => $.ui.mount({
    plugin: 'vitals', surface: 'desktop', component: 'Pane', requestId: 'vitals',
    props: { title: 'Vitals', isFocused: false, bodyColumns: 40, placement, ...view },
  })
  sampled(store)
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  await pass(100)
  await $.turn.complete(tick)
  const band = await $.ui.mount(BAND)
  const buttons = (await band.findAll({ type: 'Button' })).map(b => String(b.key)).filter(k => !k.startsWith('meter-'))
  expect(buttons).toEqual(['why', 'unfold'])
  await band.press({ key: 'why' })
  await pass(1000)
  expect([did.filter(d => d.startsWith('open')), store.get('panel:here')]).toEqual([['open vitals undefined'], 'dock'])

  // At full size the subagents come first, the rest under them.
  const dock = await mountPane('dock')
  const full = JSON.stringify(await dock.drawn())
  expect(full.indexOf('1 running') > 0 && full.indexOf('1 running') < full.indexOf('Storage free')).toBe(true)
  await dock.unmount()
  const small = await mountPane('widget')
  const text = async () => JSON.stringify(await small.drawn())
  for (const words of ['1 running', 'Look around']) expect(await text()).toContain(words)
  expect(await text()).not.toContain('Storage')
  await pass(50)
  expect(store.get('panel:here')).toBe('widget')
  agents = [agent('completed')]
  await $.turn.complete(tick)
  await $.prompt.submit({ text: 'next' } as never)
  for (const words of ['Finished', 'Done']) expect(await text()).toContain(words)

  // A chat that was stopped has lost its panes; the app attaching brings this one back.
  panes.clear()
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  await pass(50)
  expect(did.filter(d => d.startsWith('open')).at(-1)).toBe('open vitals widget')
  // A press while it is on screen closes it for good.
  await band.press({ key: 'why' })
  for (let i = 0; i < 20; i += 1) {
    await small.drawn()
    await clock.advance(50)
  }
  expect([panes.size, store.has('panel:here')]).toEqual([0, false])
  await small.unmount()
  await band.unmount()
})

test('a long list turns pages, so that the row stays under it and a panel stays light', async ($, on) => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `a${i}`, type: 'Explore', description: `job ${i}.`, status: 'completed', kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1000 - i, cwd: '/', tokenCount: 0, tokenSamples: [], hasRow: true, usage: [] }) as unknown as AgentInfo)
  const { store, clock } = world(on, () => many)
  sampled(store)
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  await clock.advance(100)
  await $.turn.complete(tick)
  const jobs = (text: string) => [...new Set([...text.matchAll(/job (\d+)\./g)].map(m => Number(m[1])))].sort((a, b) => a - b)
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const band = await $.ui.mount(BAND)
  const card = async () => {
    const text = JSON.stringify(await band.drawn())
    // The row is always the first child of a column drawn from its foot.
    expect(text).toContain('"flexDirection":"column-reverse"')
    return jobs(text.slice(text.indexOf('list-agents')))
  }
  await band.press({ key: 'meter-agents' })
  expect(await card()).toEqual(range(0, 6))
  await band.press({ key: 'agents-prev' })
  expect(await card()).toEqual(range(0, 6))
  await band.press({ key: 'agents-next' })
  expect(await card()).toEqual(range(7, 13))
  await band.press({ key: 'agents-next' })
  expect(await card()).toEqual(range(13, 19))
  expect(JSON.stringify(await band.drawn())).toContain('14–20 of 20')
  // At the end both arrows are still there: a press on one that went would close the card.
  await band.press({ key: 'agents-next' })
  expect(await card()).toEqual(range(13, 19))
  // Opened again it starts over.
  await band.press({ key: 'meter-agents' })
  await band.press({ key: 'meter-agents' })
  expect(await card()).toEqual(range(0, 6))
  // The view of everything has no arrows: it says what it leaves out, and leads there.
  await band.press({ key: 'unfold' })
  await band.press({ key: 'unfold' })
  const all = JSON.stringify(await band.drawn())
  expect([all.includes('and 18 more'), all.includes('agents-next')]).toEqual([true, false])
  await band.press({ key: 'more-agents' })
  expect(await card()).toEqual(range(0, 6))
  await band.unmount()

  const pane = await $.ui.mount({
    plugin: 'vitals', surface: 'desktop', component: 'Pane', requestId: 'vitals',
    props: { title: 'Vitals', isFocused: false, bodyColumns: 40, placement: 'dock', ...view },
  })
  const list = async () => { const text = JSON.stringify(await pane.drawn()); return jobs(text.slice(text.indexOf('list-agents'))) }
  expect(await list()).toEqual(range(0, 9))
  // In the panel the arrows stand over the list, where a taller or shorter page cannot move them.
  const drawn = JSON.stringify(await pane.drawn())
  const at = drawn.indexOf('list-agents')
  expect(drawn.indexOf('pager-agents', at) < drawn.indexOf('line-a0', at)).toBe(true)
  // The newest twenty are cut to twelve, until the rest is asked for.
  const top = async () => { const text = JSON.stringify(await pane.drawn()); return jobs(text.slice(0, text.indexOf('list-agents'))).length }
  expect(await top()).toBe(12)
  await pane.press({ key: 'more-glance' })
  expect(await top()).toBe(20)
  await pane.press({ key: 'more-glance' })
  expect(await top()).toBe(12)
  await pane.press({ key: 'agents-next' })
  expect(await list()).toEqual(range(10, 19))
  await pane.unmount()
})

test('a low window gets a shorter page', async ($, on) => {
  const chat = (i: number) => `C\t${JSON.stringify({ sessionId: `m${i}`, name: `Project ${i}`, status: 'idle', hostSessionId: `local_${i}`, pid: 20 })}\n`
  world(on, () => [], Array.from({ length: 12 }, (_, i) => chat(i)).join(''))
  await $.turn.complete(tick)
  const count = async (bodyRows: number) => {
    const band = await $.ui.mount({ ...BAND, props: { ...BAND.props, scroll: { offset: 0, bodyRows } } })
    if (!JSON.stringify(await band.drawn()).includes('list-chats')) await band.press({ key: 'meter-chats' })
    const n = (await band.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('go-')).length
    await band.unmount()
    return n
  }
  expect([await count(16), await count(12), await count(5), await count(1)]).toEqual([7, 3, 2, 7])
})

test('side chats stand apart from main ones', async ($, on) => {
  const chat = (id: string, name: string) => `C\t${JSON.stringify({ sessionId: id, name, status: 'idle', hostSessionId: `local_${id}`, pid: 20 })}\n`
  const some = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('')
  world(on, () => [], chat('here', 'Mine') + some(5, i => chat(`s${i}`, `btw: question ${i}`)) + some(6, i => chat(`m${i}`, `Project ${i}`)))
  await $.turn.complete(tick)
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'meter-chats' })
  const text = async () => JSON.stringify(await band.drawn())
  const keys = async () => (await band.findAll({ type: 'Button' })).map(b => String(b.key)).filter(k => /^go-/.test(k)).map(k => k.slice(3))
  await band.press({ key: 'chats-next' })
  const drawn = await text()
  await band.press({ key: 'chats-prev' })
  const [main, side] = [drawn.indexOf('Main chats · 7'), drawn.indexOf('Side chats (/btw) · 5')]
  expect(main > 0 && side > main && drawn.indexOf('Project 5') < side && drawn.indexOf('question 0') > side).toBe(true)
  // The heading says it, so the names need not.
  expect(drawn).not.toContain('btw: ')
  // This chat has no press of its own; the page ends where the side chats begin.
  expect(await keys()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5'])
  await band.press({ key: 'chats-next' })
  expect(await keys()).toEqual(['m4', 'm5', 's0', 's1', 's2', 's3', 's4'])
  await band.unmount()
})

test('with no side chats the list has no headings', async ($, on) => {
  world(on)
  await $.turn.complete(tick)
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'meter-chats' })
  expect(JSON.stringify(await band.drawn())).not.toContain('Main chats')
  await band.unmount()
})

test('the panel keeps its height while subagents work and end, and "and N more" opens the rest', async ($, on) => {
  const agent = (id: string, status: AgentInfo['status']) => ({ id, type: 'Explore', description: `job ${id}.`, status, kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1000, cwd: '/', tokenCount: 0, tokenSamples: [], hasRow: true, usage: [] }) as unknown as AgentInfo
  let agents = [agent('x', 'running'), agent('y', 'running')]
  const { store, clock } = world(on, () => agents)
  sampled(store)
  const old = Array.from({ length: 9 }, (_, i) => ({ id: `d${i}`, name: `Old chat ${i}.`, mem: 1, seconds: 90_000 }))
  store.set('sample-3', { ...(store.get('sample-3') as object), dormant: old })
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  await clock.advance(100)
  await $.turn.complete(tick)
  const pane = await $.ui.mount({
    plugin: 'vitals', surface: 'desktop', component: 'Pane', requestId: 'vitals',
    props: { title: 'Vitals', isFocused: false, bodyColumns: 40, placement: 'dock', ...view },
  })
  const text = async () => JSON.stringify(await pane.drawn())
  const captions = (drawn: string) => {
    const from = drawn.indexOf('list-agents')
    return drawn.slice(from).split('"line-').slice(1, 3).map(line => line.split('"size":"caption"').length > 1)
  }
  const working = await text()
  expect(captions(working)).toEqual([true, true])
  agents = [agent('x', 'completed'), agent('y', 'completed')]
  await $.turn.complete(tick)
  const ended = await text()
  expect(ended).toContain('All 2 finished')
  expect(captions(ended)).toEqual([true, true])

  const olds = async () => new Set((await text()).match(/Old chat \d\./g)).size
  expect([await olds(), (await text()).includes('and 3 more')]).toEqual([6, true])
  await pane.press({ key: 'more-Dormant Claude chats' })
  expect([await olds(), (await text()).includes('Show fewer')]).toEqual([9, true])
  await pane.press({ key: 'more-Dormant Claude chats' })
  expect(await olds()).toBe(6)
  await pane.unmount()
})

test('a panel that only scrolls is given the very same drawing, buttons and all', async ($, on) => {
  const agent = (id: string, status: AgentInfo['status']) => ({ id, type: 'Explore', description: `job ${id}.`, status, kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1000, cwd: '/', tokenCount: 0, tokenSamples: [], hasRow: true, usage: [] }) as unknown as AgentInfo
  const many = Array.from({ length: 14 }, (_, n) => agent(`x${n}`, 'completed'))
  let agents = many
  const { store, clock } = world(on, () => agents)
  sampled(store)
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  await clock.advance(100)
  await $.turn.complete(tick)
  const props = (offset: number, isFocused: boolean) =>
    ({ title: 'Vitals', isFocused, bodyColumns: 40, placement: 'dock' as const, scroll: { offset, bodyRows: 40 }, view: {} })
  const pane = await $.ui.mount({ plugin: 'vitals', surface: 'desktop', component: 'Pane', requestId: 'vitals', props: props(0, false) })
  const text = async () => JSON.stringify(await pane.drawn())
  const first = await text()
  expect(first).toContain('"handle"')
  for (const offset of [6, 30]) {
    await pane.redraw(props(offset, true))
    expect((await text()) === first).toBe(true)
  }
  // Its buttons still work, and what they change is drawn.
  await pane.press({ key: 'more-glance' })
  expect(await text()).toContain('Show fewer')
  await pane.press({ key: 'more-glance' })
  agents = [...many, agent('y', 'running')]
  await $.turn.complete(tick)
  expect(await text()).toContain('1 running')
  await pane.unmount()
})
