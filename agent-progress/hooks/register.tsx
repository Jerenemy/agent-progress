import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, Chat, View } from '../types'
import { DAY, compact, count, finish, merge, money, newChat, running, settle, span, spendOf, tokens, total } from './track'

const PANE = 'agents'
const EMPTY: View = { here: '', now: 0, chats: [] }
const view = atom({ plugin: 'agent-progress', key: 'view' } as const, EMPTY, { shape: 'view-2' })

const POLL_MS = 2000
const OTHERS_MS = 6000
const WRITE_MS = 5000
const BEAT_MS = 15_000
const BAND_ROWS = 3
const PANE_ROWS = 8

let mine: Chat | undefined
let others: Chat[] = []
let othersAt = 0
let wroteAt = 0
let wrote = ''
let drawn = ''
let polling: Promise<void> | undefined

const statuses = (c: Chat) => c.agents.map(a => a.id + a.status).join() + c.dismissed

async function titleOf($: EngineInterface, id: string): Promise<string> {
  const folder = (await $.session.cwd()).split('/').pop() ?? ''
  try {
    // Claude Code keeps one small file a running chat, with the name shown in the sidebar.
    const { transcriptPath } = await $.session.info()
    const dir = `${transcriptPath.split('/projects/')[0]}/sessions`
    for (const f of await $.fs.list(dir)) {
      if (!f.name.endsWith('.json')) continue
      const s = JSON.parse(await $.fs.read(`${dir}/${f.name}`))
      if (s.sessionId === id && s.name) return String(s.name)
    }
  } catch {
    // The folder's name will do.
  }

  return folder
}

async function load($: EngineInterface, id: string): Promise<Chat> {
  const saved = (await $.store.get(`chat:${id}`)) as Chat | undefined
  const chat = saved?.agents === undefined ? newChat(id) : saved
  // After /clear the chat has a new id, and agents still running go on under it.
  const carried = mine === undefined ? [] : running(mine)

  return carried.length === 0
    ? chat
    : { ...chat, batch: Math.max(chat.batch, mine?.batch ?? 0), agents: [...chat.agents, ...carried] }
}

async function readOthers($: EngineInterface, id: string, now: number) {
  const found: Chat[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith('chat:') || key === `chat:${id}`) continue
    const chat = (await $.store.get(key)) as Chat | undefined
    if (chat?.agents === undefined) continue
    if (now - chat.beatAt > DAY) await $.store.delete(key)
    else found.push(settle(chat, now))
  }
  others = found
  othersAt = now
}

type Ending = { id: string; isOk: boolean; usage: Parameters<typeof finish>[3] }

async function tick($: EngineInterface, isFinal: boolean, ending?: Ending) {
  const now = await $.clock.now()
  const id = await $.session.id()
  if (mine?.id !== id) mine = await load($, id)

  const before = mine
  // At exit the session may be gone already; what is recorded still gets written.
  const agents = isFinal ? await $.agent.list().catch(() => []) : await $.agent.list()
  // An agent already gone from the list is ended first, or the merge would call it stopped.
  const end = (c: Chat) => (ending === undefined ? c : finish(c, ending.id, ending.isOk, ending.usage, now))
  const isListed = agents.some(a => a.id === ending?.id)
  const next = isListed ? end(merge(before, agents, now)) : merge(end(before), agents, now)
  mine = next

  const live = running(next)
  if (running(before).length > 0 && live.length === 0) {
    const batch = next.agents.filter(a => a.batch === next.batch)
    const failed = batch.filter(a => a.status !== 'done').length
    const outcome = failed > 0 ? `, ${failed} did not finish` : ''
    $.ui.toast(`${count(batch.length, 'agent')} done${outcome} · ${compact(tokens(total(batch)))} tokens`)
  }

  if (next.agents.length > 0) {
    const body = JSON.stringify([next.agents, next.dismissed])
    const age = now - wroteAt
    const isDue =
      isFinal ||
      statuses(before) !== statuses(next) ||
      wroteAt === 0 ||
      (body !== wrote && age >= WRITE_MS) ||
      (live.length > 0 && age >= BEAT_MS)
    if (isDue) {
      mine = { ...next, beatAt: now, title: await titleOf($, id) }
      wrote = body
      wroteAt = now
      await $.store.set(`chat:${id}`, mine)
    }
  }

  if (now - othersAt >= OTHERS_MS) await readOthers($, id, now)

  const chats = [mine, ...others].filter(c => c.agents.length > 0)
  // The clock is part of what is drawn only while something runs.
  const isLive = chats.some(c => running(c).length > 0)
  const key = JSON.stringify([id, chats.map(c => [c.id, c.title, c.dismissed, c.agents]), isLive ? now : 0])
  if (key !== drawn) {
    drawn = key
    await update($, view, () => ({ here: id, now, chats }))
  }
}

// One at a time: a slow reading must not land on top of a newer one.
async function poll($: EngineInterface, isFinal = false, ending?: Ending) {
  while (polling !== undefined) await polling
  polling = tick($, isFinal, ending)
    .catch(error => $.ui.log(`agent-progress: ${String(error)}`))
    .finally(() => {
      polling = undefined
    })
  await polling
}

const DOT = {
  running: { mark: '●', color: 'claude' },
  done: { mark: '✓', color: 'success' },
  failed: { mark: '✕', color: 'error' },
  stopped: { mark: '–', color: 'inactive' },
} as const

const figures = (rows: AgentRow[]) => {
  const spend = total(rows)

  return `${compact(tokens(spend))} tokens · ${money(spend.usd)}`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'agent-progress', description: 'Show subagents and tokens across all your chats' })
    await poll($)
    $.clock.every(POLL_MS, () => {
      if (polling === undefined) void poll($)
    })

    return next(e)
  })

  on('command.run', { command: 'agent-progress' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Agents' })

    return { text: 'Agents pane opened.' }
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    await poll($)

    return started
  })

  // The last moment the engine still lists an agent the chat waits for, and so its full cost.
  on('classic.SubagentStop', async ($, e, next) => {
    await poll($)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) return next(e)
    // Before `next`, while the engine may still list the agent with its cost.
    await poll($, false, { id: e.agentId, isOk: e.reason === 'answer', usage: e.usage })

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await poll($, true)

    return next(e)
  })

  // A finished group stays up until the next prompt.
  on('prompt.submit', async ($, e, next) => {
    if (mine !== undefined && running(mine).length === 0 && mine.dismissed !== mine.batch) {
      mine = { ...mine, dismissed: mine.batch }
      await poll($)
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await read($, view)
    const here = v.chats.find(c => c.id === v.here)
    const batch = here === undefined || here.dismissed === here.batch ? [] : here.agents.filter(a => a.batch === here.batch)
    const elsewhere = v.chats.filter(c => c.id !== v.here && running(c).length > 0)
    if (e.props.hasSurvey || (batch.length === 0 && elsewhere.length === 0)) return next(e)

    const { Box, Button, Progress, Text } = $.ui.resolve(e)
    const live = batch.filter(a => a.status === 'running')
    const missed = batch.filter(a => a.status === 'failed' || a.status === 'stopped').length
    const away = elsewhere.reduce((n, c) => n + running(c).length, 0)
    const awayText = away > 0 ? `${away} running in ${count(elsewhere.length, 'other chat')}` : ''
    const all = <Button key="all" plain label="All chats" onPress={() => $.ui.open({ id: PANE, title: 'Agents' })} />

    if (live.length === 0) {
      return (
        <Box justifyContent="space-between" gap="md">
          <Text wrap="truncate-end">
            {batch.length > 0 ? (
              <Text>
                <Text color={missed > 0 ? 'warning' : 'success'}>{missed > 0 ? '! ' : '✓ '}</Text>
                <Text bold>{`${count(batch.length, 'agent')} finished`}</Text>
                <Text dimColor>{`${missed > 0 ? ` · ${missed} did not finish` : ''} · ${figures(batch)}`}</Text>
              </Text>
            ) : null}
            {awayText !== '' ? <Text dimColor>{`${batch.length > 0 ? ' · ' : 'Agents: '}${awayText}`}</Text> : null}
          </Text>
          {all}
        </Box>
      )
    }

    const ended = batch.length - live.length

    return (
      <Box flexDirection="column" gap="xs">
        <Box justifyContent="space-between" gap="md">
          <Text wrap="truncate-end">
            <Text bold>{`${count(live.length, 'agent')} running`}</Text>
            <Text dimColor>{` · ${figures(batch)}${awayText !== '' ? ` · ${awayText}` : ''}`}</Text>
          </Text>
          {all}
        </Box>
        {batch.length > 1 ? (
          <Progress
            label="Finished"
            value={ended}
            max={batch.length}
            valueText={`${ended} of ${batch.length}${missed > 0 ? `, ${missed} did not finish` : ''}`}
            color="claude"
          />
        ) : null}
        {live.slice(0, BAND_ROWS).map(a => (
          <Box key={a.id} justifyContent="space-between" gap="md">
            <Text wrap="truncate-end">
              <Text color="claude">{'● '}</Text>
              {a.task}
              <Text dimColor>{`  ${a.type}`}</Text>
            </Text>
            <Text dimColor tabular>{`${compact(tokens(spendOf(a)))} · ${span(v.now - a.startedAt)}`}</Text>
          </Box>
        ))}
        {live.length > BAND_ROWS ? <Text dimColor>{`and ${live.length - BAND_ROWS} more`}</Text> : null}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const v = await read($, view)
    const every = v.chats.flatMap(c => c.agents)
    if (every.length === 0) {
      return <Text dimColor>No agents in the last 24 hours. They show up here as soon as any chat starts one.</Text>
    }

    const spend = total(every)
    const live = every.filter(a => a.status === 'running').length
    const chats = [...v.chats].sort(
      (a, b) =>
        Number(running(b).length > 0) - Number(running(a).length > 0) ||
        Number(b.id === v.here) - Number(a.id === v.here) ||
        b.beatAt - a.beatAt,
    )

    return (
      <Box flexDirection="column" gap="lg">
        <Box flexDirection="column">
          <Text bold size="heading">{live > 0 ? `${count(live, 'agent')} running` : 'Nothing running'}</Text>
          <Text dimColor>{`Last 24 hours: ${count(every.length, 'agent')} · ${figures(every)}`}</Text>
          <Text dimColor>
            {`${compact(spend.output)} written · ${compact(spend.input + spend.cacheWrite)} new input · ${compact(spend.cacheRead)} reread from cache (cheap)`}
          </Text>
        </Box>
        {chats.map(c => {
          const rows = [...c.agents].sort(
            (a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt,
          )

          return (
            <Box key={c.id} flexDirection="column" gap="xs">
              <Box justifyContent="space-between" gap="md">
                <Text bold wrap="truncate-end">
                  {c.title || 'Untitled chat'}
                  {c.id === v.here ? <Text dimColor>{'  this chat'}</Text> : null}
                </Text>
                <Text dimColor tabular>{figures(c.agents)}</Text>
              </Box>
              {rows.slice(0, PANE_ROWS).map(a => (
                <Box key={a.id} justifyContent="space-between" gap="md">
                  <Text wrap="truncate-end">
                    <Text color={DOT[a.status].color}>{`${DOT[a.status].mark} `}</Text>
                    {a.task}
                    <Text dimColor>{`  ${a.type}`}</Text>
                  </Text>
                  <Text dimColor tabular>
                    {`${compact(tokens(spendOf(a)))} · ${money(spendOf(a).usd)} · ${span((a.endedAt ?? v.now) - a.startedAt)}`}
                  </Text>
                </Box>
              ))}
              {rows.length > PANE_ROWS ? <Text dimColor>{`and ${rows.length - PANE_ROWS} earlier`}</Text> : null}
            </Box>
          )
        })}
        <Text dimColor>Cost is an estimate at API prices. On a subscription you are not billed this.</Text>
      </Box>
    )
  })
}
