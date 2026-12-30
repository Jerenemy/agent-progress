import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, Chat, Counted, Open, View } from '../types'
import { CHATS_SCRIPT, doing, modelName, parseChats } from './chats'
import { attempt, complain, patiently, record, run } from './run'
import { TOKENS_SCRIPT, parseTokens } from './tokens'
import { DAY, compact, count, finish, merge, newChat, running, span, spendOf, tokens, total } from './track'

const EMPTY: View = { now: 0, mine: null, chats: [], tokens: {} }
// Declared again in register.tsx: the engine reads each file for its own.
const agentsView = atom({ plugin: 'vitals', key: 'agents' } as const, EMPTY, { shape: 'agents-3' })
const expanded = atom({ plugin: 'vitals', key: 'expanded' } as const, { kind: null, at: 0 } as Open, { shape: 'expanded-2' })

const POLL_MS = 2000
const OTHERS_MS = 6000
const COUNT_MS = 5000
const WRITE_MS = 5000

let mine: Chat | undefined
let open: Chat[] = []
let openAt = 0
/** What the last count answered, as it stands: the next one goes on from there. */
let counted = ''
let perChat: Record<string, Counted> = {}
let countedAt = 0
let wroteAt = 0
let wrote = ''
let drawn = ''
let polling: Promise<void> | undefined

const statuses = (c: Chat) => c.agents.map(a => a.id + a.status).join() + c.dismissed

/** What each agent of this chat is at, told by its own tool calls. */
const steps = new Map<string, { doing: string; steps: number }>()
const withSteps = (c: Chat): Chat => ({
  ...c,
  agents: c.agents.map(a => (a.status === 'running' ? { ...a, ...steps.get(a.id) } : a)),
})

/** One notice for what ended since the last look, plain about whether all is done. */
export function notice(before: Chat, next: Chat, now: number): string | undefined {
  const was = new Set(running(before).map(a => a.id))
  const ended = next.agents.filter(a => was.has(a.id) && a.status !== 'running')
  const [only] = ended
  if (only === undefined) return undefined
  const left = running(next).length
  const group = left > 0 ? ended : next.agents.filter(a => a.batch === next.batch)
  const missed = group.filter(a => a.status !== 'done').length
  const cost = `${compact(tokens(total(group)))} tokens`
  const more = left > 0 ? ` · ${left} still running` : ''
  if (group.length === 1) {
    return `${missed > 0 ? '✕ Subagent did not finish' : '✓ Subagent finished'}: ${only.task} · ${cost} · ${span(now - only.startedAt)}${more}`
  }
  if (missed > 0) return `✕ ${group.length - missed} of ${group.length} subagents finished, ${missed} did not · ${cost}${more}`

  return `✓ ${left > 0 ? '' : 'All '}${group.length} subagents finished · ${cost}${more}`
}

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
  const chat = saved?.agents === undefined ? newChat(id) : { ...newChat(id), ...saved }
  for (const key of await $.store.keys()) {
    if (!key.startsWith('chat:') || key === `chat:${id}`) continue
    const old = (await $.store.get(key)) as Chat | undefined
    if (old !== undefined && (await $.clock.now()) - old.beatAt > DAY) await patiently($, () => $.store.delete(key))
  }
  // After /clear the chat has a new id, and agents still running go on under it.
  const carried = mine === undefined ? [] : running(mine)

  return carried.length === 0
    ? chat
    : { ...chat, batch: Math.max(chat.batch, mine?.batch ?? 0), agents: [...chat.agents, ...carried] }
}

const home = async ($: EngineInterface) => (await $.session.info()).transcriptPath.split('/projects/')[0] ?? ''

async function readChats($: EngineInterface, now: number) {
  openAt = now
  const ran = await run($, ['/bin/bash', '-c', CHATS_SCRIPT, 'bash', await home($), await $.session.id()], 10_000)
  open = parseChats(ran.stdout, now)
}

/** Whether tokens are on screen: they are counted only then. */
async function isCounting($: EngineInterface): Promise<boolean> {
  const { kind } = await read($, expanded)
  if (kind === 'chats' || kind === 'all') return true

  return (await $.ui.panes()).some(p => p.id === 'vitals' && p.isShown)
}

async function countTokens($: EngineInterface, now: number) {
  countedAt = now
  const ran = await run(
    $,
    ['/usr/bin/perl', '-e', TOKENS_SCRIPT, await home($), counted, ...open.map(c => c.id)],
    60_000,
  )
  if (ran.stdout === '') return
  counted = ran.stdout
  perChat = parseTokens(counted)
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
  const next = withSteps(isListed ? end(merge(before, agents, now)) : merge(end(before), agents, now))
  mine = next

  const said = notice(before, next, now)
  if (said !== undefined) $.ui.toast(said, { timeoutMs: 10_000 })

  if (next.agents.length > 0) {
    const body = JSON.stringify([next.agents, next.dismissed])
    const age = now - wroteAt
    const isDue =
      isFinal ||
      statuses(before) !== statuses(next) ||
      wroteAt === 0 ||
      (body !== wrote && age >= WRITE_MS)
    if (isDue) {
      mine = { ...next, beatAt: now, title: await titleOf($, id) }
      wrote = body
      wroteAt = now
      const saved = mine
      await patiently($, () => $.store.set(`chat:${id}`, saved))
    }
  }

  if (!isFinal) {
    if (now - openAt >= OTHERS_MS) await attempt($, 'vitals chats', () => readChats($, now))
    if (now - countedAt >= COUNT_MS) {
      await attempt($, 'vitals tokens', async () => {
        if (await isCounting($)) await countTokens($, now)
      })
    }
  }

  // The clock is part of what is drawn only while something runs.
  const isLive = [mine, ...open].some(c => running(c).length > 0)
  const key = JSON.stringify([id, mine.dismissed, mine.agents, open, perChat, isLive ? now : 0])
  if (key !== drawn) {
    drawn = key
    await update($, agentsView, () => ({ now, mine: mine ?? null, chats: open, tokens: perChat }))
  }
}

// One at a time: a slow reading must not land on top of a newer one.
async function poll($: EngineInterface, isFinal = false, ending?: Ending) {
  while (polling !== undefined) await polling
  polling = tick($, isFinal, ending)
    .catch(error => complain($, 'vitals agents', error))
    .finally(() => {
      polling = undefined
    })
  await polling
}

export const figures = (rows: AgentRow[]) => `${compact(tokens(total(rows)))} tokens`

export async function startAgents($: EngineInterface) {
  await record($, 'started')
  await poll($)
  $.clock.every(POLL_MS, () => {
    if (polling === undefined) void poll($)
  })
}

/** For a card that has just opened: counts at once instead of at the next turn. */
export async function refresh($: EngineInterface) {
  await poll($)
}

/** After a chat was stopped: looks at the open chats again now. */
export async function reread($: EngineInterface) {
  openAt = 0
  await poll($)
}

/** Follows this chat's agents, each step of theirs included. */
export const trackAgents: Register = on => {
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

  // Only looked at: every call goes on as it came.
  on('tool.call', ($, e, next) => {
    if (e.agentId !== undefined) {
      const { tool, ...input } = e
      steps.set(e.agentId, { doing: doing(tool, input), steps: (steps.get(e.agentId)?.steps ?? 0) + 1 })
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const answered = await next(e)
      await poll($)
      return answered
    }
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
    // The person has moved on to the message box: what was open closes, and every tooltip may show again.
    const opened = await read($, expanded)
    if (opened.kind !== null || opened.last !== undefined) await update($, expanded, was => ({ kind: null, at: was.at }))

    return next(e)
  })
}

export type Activity = {
  batch: AgentRow[]
  live: AgentRow[]
  missed: number
  /** Other chats at work, waiting for an answer, or with subagents at work. */
  busy: Chat[]
  /** Every open chat, this one too. */
  chats: Chat[]
  now: number
}

/** This chat's newest group of agents, and the other chats at work. */
export function activity(v: View): Activity | undefined {
  if (v.mine === null) return undefined
  const { mine: here } = v
  const batch = here.dismissed === here.batch ? [] : here.agents.filter(a => a.batch === here.batch)

  return {
    batch,
    live: batch.filter(a => a.status === 'running'),
    missed: batch.filter(a => a.status === 'failed' || a.status === 'stopped').length,
    busy: v.chats.filter(c => c.id !== here.id && (c.isWorking || c.isWaiting || running(c).length > 0)),
    chats: v.chats,
    now: v.now,
  }
}

export function headline(a: Activity): string {
  if (a.live.length > 0) return `${count(a.live.length, 'subagent')} running`
  if (a.missed > 0) return `${a.batch.length - a.missed} of ${count(a.batch.length, 'subagent')} finished`
  if (a.batch.length > 0) return a.batch.length === 1 ? 'Subagent finished' : `All ${a.batch.length} subagents finished`

  return 'No subagents running'
}

export const othersText = (busy: Chat[]) => {
  const asking = busy.filter(c => c.isWaiting).length
  const working = busy.length - asking
  if (asking === 0) return working === 0 ? 'No other chats working' : `${count(working, 'other chat')} working`
  const needs = `${asking} ${asking === 1 ? 'needs' : 'need'} your answer`

  return working === 0 ? `${count(asking, 'other chat')} ${asking === 1 ? 'needs' : 'need'} your answer` : `${count(working, 'other chat')} working, ${needs}`
}

/** What an agent is doing and how: "Reading checkout.ts · 14 steps · Haiku · Explore". */
export const how = (a: AgentRow) =>
  [a.doing ?? '', a.steps === undefined ? '' : count(a.steps, 'step'), modelName(a.model), a.type === 'general-purpose' ? '' : a.type]
    .filter(part => part !== '')
    .join(' · ') || 'Working'

export const chatState = (c: Chat) => {
  const n = running(c).length

  return c.isWaiting ? 'Needs your answer' : n > 0 ? `${count(n, 'subagent')} running` : c.isWorking ? 'Working' : 'Idle'
}
