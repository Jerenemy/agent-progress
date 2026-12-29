import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, RenderElement } from 'claude-code'

import { how, notice, othersText } from '../hooks/agents'
import { doing, modelName, parseChats } from '../hooks/chats'
import { piecesSvg } from '../hooks/meter'
import { priceOf } from '../hooks/prices'
import { DAY, compact, finish, merge, money, newChat, running, span, spendOf, tokens, total } from '../hooks/track'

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

test('figures read well', () => {
  expect([999, 1200, 41234, 999_600, 12_400_000].map(compact)).toEqual(['999', '1.2k', '41k', '1.0M', '12M'])
  expect([5000, 65_000, 3_900_000].map(span)).toEqual(['5s', '1m 5s', '1h 5m'])
})

for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
  test(`shows this chat and another chat's agents on ${surface}`, async ($, on) => {
    let agents: AgentInfo[] = [agent('a', 'running', 1000), agent('b', 'completed', 500)]
    let now = 10_000
    const store = new Map<string, unknown>()
    const ran: string[] = []
    on('process.run', (_, e) => (ran.push(JSON.stringify(e)), {
      value: {
        exitCode: 0, stderr: '',
        stdout: JSON.stringify(e).includes('perl')
          ? '/c/projects/p/here.jsonl\t9\tmsg_1\tclaude-opus-5-6|| 1 2 3 4 0 0\tclaude-opus-5-6|| 10 20 300000 0 40 0\n/c/projects/p/other.jsonl\t9\tmsg_1\tclaude-opus-5-6|| 0 500000 0 0 0 0\tclaude-fable-5-2|| 0 0 1500000 0 0 0\n/c/projects/p/other/subagents/agent-z.jsonl\t9\tmsg_1\tclaude-haiku-5-5|| 0 0 700000 0 0 0\n'
          : 'C\t{"sessionId":"here","name":"My chat","status":"busy"}\nC\t{"sessionId":"other","name":"Other chat","status":"busy","hostSessionId":"local_ab-1"}\nA\tz\t9 10\t{"agentType":"Explore","description":"Look elsewhere"}\nC\t{"sessionId":"quiet","name":"Quiet chat","status":"idle"}\n',
      },
    }) as never)
    on('ui.panes', () => ({ value: [{ id: 'vitals', title: 'Vitals', isShown: true, isFocused: false, isPlaced: true }] }))
    on('tool.call', () => ({ result: '' }) as never)
    on('agent.list', () => ({ value: agents }))
    const clock = mock.clock(on, { now })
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
    const said: string[] = []
    on('ui.toast', (_, e) => {
      said.push(e.text)
      return { value: undefined }
    })
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('ui.render', { component: 'AbovePrompt' }, ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)

    const step = (agentId: string) =>
      $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId, reason: 'answer' })
    const view = { scroll: { offset: 0, bodyRows: 40 }, view: {} }
    const band = async () => {
      const ui = await $.ui.mount({
        plugin: 'vitals', surface, component: 'AbovePrompt',
        props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns: 80, ...view },
      })
      const text = JSON.stringify(await ui.drawn())
      await ui.unmount()
      return text
    }

    await $.tool.call({ tool: 'Read', file_path: '/x/checkout.ts', agentId: 'a' } as never)
    await step('unrelated')
    let text = await band()
    for (const words of surface === 'terminal' ? ['1 subagent running', '1 other chat working', 'Details'] : ['1 subagent running', 'task a: Reading checkout.ts', '2 of 3 chats running', 'Other chat: 1 subagent running']) expect(text).toContain(words)

    if (surface !== 'terminal') {
      const row = await $.ui.mount({
        plugin: 'vitals', surface, component: 'AbovePrompt',
        props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns: 80, ...view },
      })
      // The arrow opens the tokens of everything, each press on a meter its own list.
      for (const [key, has, not] of [
        ['unfold', ['Written 500k', 'New 55', 'Reread 2.5M', 'This chat', '300k', '2.7M', '$10', 'Quiet chat', 'task b'], ['by its subagents']],
        ['unfold', [], ['Written']],
        ['meter-agents', ['task a', 'task b', '1.5k', '$1'], ['Quiet chat', '1 step · Explore']],
        ['meter-chats', ['Other chat', '2.7M'], ['task b', 'Look elsewhere']],
      ] as const) {
        await row.press({ key })
        text = JSON.stringify(await row.drawn())
        for (const words of has) expect(text).toContain(words)
        for (const words of not) expect(text).not.toContain(words)
      }
      // A press on another chat's line shows that chat.
      await row.press({ key: 'go-other' })
      const hasOpened = () => ran.some(r => r.includes('claude://code/continue?session=local_ab-1'))
      await clock.advance(1)
      expect(hasOpened()).toBe(true)
      await row.press({ key: 'meter-chats' })
      await row.unmount()
    }

    now += 3000
    await clock.advance(3000)
    agents = [agent('a', 'completed', 2000)]
    await step('a')
    text = await band()
    expect(text).toContain('All 2 subagents finished')
    expect(said).toEqual(['✓ All 2 subagents finished · 2.5k tokens'])
    expect(JSON.stringify(store.get('chat:here'))).toContain('"done"')
  })
}

test('each end is announced, and the last one says all is done', () => {
  const usage = { input_tokens: 900, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const start = merge(newChat('x'), [agent('a', 'running'), agent('b', 'running')], 1000)
  const one = finish(start, 'a', true, usage, 6000)
  expect(notice(start, start, 6000)).toBe(undefined)
  expect(notice(start, one, 6000)).toBe('✓ Subagent finished: task a · 1.0k tokens · 5s · 1 still running')
  expect(notice(one, finish(one, 'b', true, usage, 7000), 7000)).toBe('✓ All 2 subagents finished · 2.0k tokens')
  expect(notice(one, finish(one, 'b', false, usage, 7000), 7000)).toBe('✕ 1 of 2 subagents finished, 1 did not · 2.0k tokens')
})

test('other chats come from what Claude Code writes itself', () => {
  const out = [
    'C\t{"sessionId":"a","name":"Busy one","status":"busy"}',
    'C\t{"sessionId":"b","name":"Asking","status":"waiting"}',
    'C\t{"sessionId":"c","name":"Idle","status":"idle"}',
    'C\t{"sessionId":"d","cwd":"/x/proj","status":"idle"}',
    'A\tq\t1000 1990\t{"agentType":"Explore","description":"Dig","pickedEffortModel":"claude-haiku-5-5"}',
    'A\told\t10 20\t{"description":"Died long ago"}',
    'C\t{"sessionId":"half',
  ].join('\n')
  const chats = parseChats(out, 2_000_000)
  expect(chats.map(c => [c.title, c.isWorking, c.isWaiting, c.agents.map(a => a.task).join()])).toEqual([
    ['Busy one', true, false, ''],
    ['Asking', false, true, ''],
    ['Idle', false, false, ''],
    ['proj', false, false, 'Dig'],
  ])
  expect(chats[3]?.agents[0]?.startedAt).toBe(1_000_000)
})

test('a chat that waits for an answer is not called working', () => {
  const chat = (isWaiting: boolean) => ({ ...newChat('x'), isWorking: !isWaiting, isWaiting })
  expect([[], [chat(false)], [chat(true)], [chat(false), chat(false), chat(true)]].map(othersText)).toEqual([
    'No other chats working', '1 other chat working', '1 other chat needs your answer', '2 other chats working, 1 needs your answer',
  ])
  const row = merge(newChat('x'), [agent('a', 'running')], 1).agents[0]!
  expect([how(row), how({ ...row, type: 'general-purpose' })]).toEqual(['Explore', 'Working'])
})

test('steps are told in plain words', () => {
  expect(doing('Bash', { command: 'x', description: 'Run the tests' })).toBe('Run the tests')
  expect(doing('WebFetch', { url: 'https://www.example.com/a?b' })).toBe('Reading example.com')
  expect(doing('mcp__linear__list_issues', {})).toBe('Using list issues')
  expect(doing('Grep', { pattern: 'x'.repeat(200) }).length).toBe(70)
  expect([modelName('claude-haiku-5-5'), modelName(undefined)]).toEqual(['Haiku', ''])
})

test('each chat and subagent is one piece of its bar', () => {
  const count = (source: string) => (source.match(/<rect x=/g) ?? []).length
  expect([[], ['running'], ['done', 'failed', 'running']].map(signs => count(piecesSvg(signs as never)))).toEqual([0, 1, 3])
})

test('prices are the published ones, and an unknown model has none', () => {
  const use = { model: 'claude-haiku-5-5', isFast: false, isLong: false, input: 6, output: 373, read: 64637, write5: 35593, write60: 0, searches: 0 }
  // What Claude Code itself charged for this very subagent.
  expect(priceOf(use).toFixed(9)).toBe('0.005282595')
  expect((priceOf({ ...use, isLong: true }) / priceOf(use)).toFixed(6)).toBe('5.000000')
  expect(priceOf({ ...use, model: 'claude-next-9' })).toBeNaN()
  expect([NaN, 0, 0.01, 12.4, 1180.97].map(money)).toEqual(['', '', '<$1', '$12', '$1,181'])
})
