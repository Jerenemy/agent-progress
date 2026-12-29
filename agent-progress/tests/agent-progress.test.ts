import { expect, test } from 'claude-code/testing'
import type { AgentInfo, RenderElement } from 'claude-code'

import { DAY, STALE, compact, finish, merge, newChat, running, settle, span, spendOf, tokens, total } from '../hooks/track'

const agent = (id: string, status: AgentInfo['status'], used = 0): AgentInfo => ({
  id,
  type: 'Explore',
  description: `task ${id}`,
  status,
  kind: 'local_agent',
  taskStatus: 'running',
  label: '',
  startTime: 1000,
  cwd: '/',
  tokenCount: used,
  tokenSamples: [],
  hasRow: true,
  usage: [{ model: 'm', input_tokens: used, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }],
  cost: { usd: used / 1000 },
})

test('a finished agent the engine drops stays counted, with its tokens', () => {
  let c = merge(newChat('x'), [agent('a', 'running', 100), agent('b', 'running', 50)], 2000)
  c = merge(c, [agent('a', 'completed', 200), agent('b', 'running', 60)], 3000)
  c = merge(c, [agent('b', 'failed', 70)], 4000)
  expect(c.agents.map(a => a.status)).toEqual(['done', 'failed'])
  expect(tokens(total(c.agents))).toBe(290)
  expect(c.agents[0]?.endedAt).toBe(3000)
})

test('a new group starts only once nothing is running', () => {
  let c = merge(newChat('x'), [agent('a', 'running')], 2000)
  c = merge(c, [agent('a', 'running'), agent('b', 'running')], 3000)
  c = merge(c, [agent('a', 'completed'), agent('b', 'completed')], 4000)
  c = merge(c, [agent('a', 'completed'), agent('b', 'completed'), agent('c', 'running')], 5000)
  expect(c.agents.map(a => a.batch)).toEqual([1, 1, 2])
})

test('tokens survive the engine starting its count over', () => {
  let c = merge(newChat('x'), [agent('a', 'running', 500)], 2000)
  c = merge(c, [agent('a', 'running', 20)], 3000)
  c = merge(c, [agent('a', 'running', 40)], 4000)
  expect(tokens(spendOf(c.agents[0]!))).toBe(560)
})

test('an agent that vanished mid-run is stopped, not done, and old ones age out', () => {
  let c = merge(newChat('x'), [agent('a', 'running')], 2000)
  c = merge(c, [], 3000)
  expect(c.agents[0]?.status).toBe('stopped')
  expect(merge(c, [], 3001 + DAY).agents).toEqual([])
})

test('an agent dropped as it ends keeps its outcome and last tokens', () => {
  const usage = { input_tokens: 900, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const c = merge(newChat('x'), [agent('a', 'running', 50), agent('b', 'running', 5000)], 2000)
  const ok = merge(finish(c, 'a', true, usage, 3000), [agent('b', 'running', 5000)], 3000)
  expect(ok.agents.map(a => a.status)).toEqual(['done', 'running'])
  expect(tokens(spendOf(ok.agents[0]!))).toBe(1000)
  // The larger reading stands.
  expect(tokens(spendOf(finish(c, 'b', false, usage, 3000).agents[1]!))).toBe(5010)
})

test('a late "running" does not undo an end, but new tokens do', () => {
  const usage = { input_tokens: 90, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const c = finish(merge(newChat('x'), [agent('a', 'running', 90)], 2000), 'a', true, usage, 3000)
  const late = merge(c, [agent('a', 'running', 90)], 4000)
  expect(late.agents[0]?.status).toBe('done')
  expect(tokens(spendOf(late.agents[0]!))).toBe(110)
  const on = merge(late, [agent('a', 'running', 200)], 5000)
  expect(on.agents[0]?.status).toBe('running')
  expect(tokens(spendOf(on.agents[0]!))).toBe(210)
})

test('a closed chat has nothing running', () => {
  const c = { ...merge(newChat('x'), [agent('a', 'running')], 2000), beatAt: 2000 }
  expect(running(settle(c, 2000 + STALE - 1)).length).toBe(1)
  expect(running(settle(c, 2000 + STALE)).length).toBe(0)
})

test('figures read well', () => {
  expect([999, 1200, 41234, 999_600, 12_400_000].map(compact)).toEqual(['999', '1.2k', '41k', '1.0M', '12M'])
  expect([5000, 65_000, 3_900_000].map(span)).toEqual(['5s', '1m 5s', '1h 5m'])
})

for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
  test(`shows this chat and another chat's agents on ${surface}`, async ($, on) => {
    let agents: AgentInfo[] = [agent('a', 'running', 1000), agent('b', 'completed', 500)]
    let now = 10_000
    const other = { ...merge(newChat('other'), [agent('z', 'running', 9000)], now), title: 'Other chat', beatAt: now }
    const store = new Map<string, unknown>([['chat:other', other]])
    on('agent.list', () => ({ value: agents }))
    on('clock.now', () => ({ value: now }))
    on('session.id', () => ({ value: 'here' }))
    on('session.cwd', () => ({ value: '/work/folder' }))
    on('session.info', () => ({ value: { transcriptPath: '/c/projects/p/here.jsonl' } }))
    on('fs.list', () => ({ value: [{ name: '1.json', kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false }] }))
    on('fs.read', () => ({ value: '{"sessionId":"here","name":"My chat"}' }))
    on('store.get', (_, e) => ({ value: store.get(e.key) }))
    on('store.keys', () => ({ value: [...store.keys()] }))
    on('store.set', (_, e) => {
      store.set(e.key, e.value)
      return { value: undefined }
    })
    on('ui.toast', () => ({ value: undefined }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('ui.render', { component: 'AbovePrompt' }, ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)

    const step = (agentId: string) =>
      $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId, reason: 'answer' })
    const view = { scroll: { offset: 0, bodyRows: 40 }, view: {} }
    const band = async () => {
      const ui = await $.ui.mount({
        plugin: 'agent-progress', surface, component: 'AbovePrompt',
        props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns: 80, ...view },
      })
      const text = JSON.stringify(await ui.drawn())
      await ui.unmount()
      return text
    }

    await step('unrelated')
    let text = await band()
    for (const words of ['1 agent running', '1 of 2', 'task a', '1.5k tokens', '1 running in 1 other chat']) expect(text).toContain(words)

    const pane = await $.ui.mount({
      plugin: 'agent-progress', surface, component: 'Pane', requestId: 'agents',
      props: { title: 'Agents', isFocused: false, bodyColumns: 60, placement: 'dock', ...view },
    })
    text = JSON.stringify(await pane.drawn())
    for (const words of ['2 agents running', 'My chat', 'Other chat', 'task z', 'this chat']) expect(text).toContain(words)
    await pane.unmount()

    now += 3000
    agents = [agent('a', 'completed', 2000)]
    await step('a')
    text = await band()
    expect(text).toContain('2 agents finished')
    expect(text).toContain('2.5k tokens')
    expect(JSON.stringify(store.get('chat:here'))).toContain('"done"')
  })
}
