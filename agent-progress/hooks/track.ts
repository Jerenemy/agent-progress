import type { AgentInfo, TurnUsage } from 'claude-code'

import type { AgentRow, Chat, Spend } from '../types'

export const DAY = 24 * 60 * 60 * 1000
/** A chat that has not written for this long is closed. */
export const STALE = 45_000

const ACTIVE = ['pending', 'running', 'waiting']
const FAILED = ['failed', 'killed']
const ZERO: Spend = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 }

export const add = (a: Spend, b: Spend): Spend => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  usd: a.usd + b.usd,
})
export const tokens = (s: Spend) => s.input + s.output + s.cacheRead + s.cacheWrite
export const spendOf = (a: AgentRow) => add(a.base, a.raw)
export const total = (rows: AgentRow[]) => rows.reduce((sum, a) => add(sum, spendOf(a)), ZERO)

const reading = (a: AgentInfo): Spend =>
  (a.usage ?? []).reduce(
    (s, u) =>
      add(s, {
        input: u.input_tokens,
        output: u.output_tokens,
        cacheRead: u.cache_read_input_tokens,
        cacheWrite: u.cache_creation_input_tokens,
        usd: 0,
      }),
    { ...ZERO, usd: a.cost?.usd ?? 0 },
  )

export const newChat = (id: string): Chat => ({
  id,
  title: '',
  beatAt: 0,
  batch: 0,
  dismissed: 0,
  agents: [],
})

export const running = (c: Chat) => c.agents.filter(a => a.status === 'running')

/** Folds the engine's current list into the chat's record, which outlives that list. */
export function merge(chat: Chat, agents: AgentInfo[], now: number): Chat {
  const listed = new Map(agents.map(a => [a.id, a]))
  const known = new Set(chat.agents.map(a => a.id))

  const rows = chat.agents.map((row): AgentRow => {
    const a = listed.get(row.id)
    if (a === undefined) {
      return row.status === 'running' ? { ...row, status: row.outcome ?? 'stopped', endedAt: now } : row
    }
    const status = ACTIVE.includes(a.status) ? 'running' : FAILED.includes(a.status) ? 'failed' : 'done'
    const raw = reading(a)
    // The list can lag an end already told; new tokens mean it really went on.
    if (status === 'running' && row.outcome !== undefined && tokens(raw) <= tokens(row.raw)) return row
    // A restart begins near zero; a reading a little lower is only a late one.
    const isRestarted = tokens(raw) < tokens(row.raw) / 2
    const { endedAt, outcome, ...rest } = row

    return {
      ...rest,
      status,
      model: a.model ?? row.model,
      base: isRestarted ? add(row.base, row.raw) : row.base,
      raw: isRestarted || tokens(raw) >= tokens(row.raw) ? raw : { ...row.raw, usd: Math.max(raw.usd, row.raw.usd) },
      ...(status === 'running' || outcome === undefined ? {} : { outcome }),
      ...(status === 'running' ? {} : { endedAt: endedAt ?? now }),
    }
  })

  let batch = chat.batch
  let isBusy = rows.some(a => a.status === 'running')
  for (const a of agents) {
    if (known.has(a.id)) continue
    const isActive = ACTIVE.includes(a.status)
    if (!isBusy) batch += 1
    isBusy = true
    rows.push({
      id: a.id,
      type: a.type,
      task: a.description,
      ...(a.model === undefined ? {} : { model: a.model }),
      status: isActive ? 'running' : FAILED.includes(a.status) ? 'failed' : 'done',
      startedAt: a.startTime ?? now,
      ...(isActive ? {} : { endedAt: now }),
      batch,
      base: ZERO,
      raw: reading(a),
    })
  }

  const kept = rows.filter(a => a.status === 'running' || (a.endedAt ?? now) > now - DAY)

  return { ...chat, batch, agents: kept.slice(-200) }
}

type Counts = Pick<
  TurnUsage,
  'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'
>

/**
 * Records an agent's end as its own last turn told it. The engine drops an agent
 * the main chat waited for from its list the moment it ends, so the list alone
 * would show it vanishing mid-run with its last tokens uncounted.
 */
export function finish(chat: Chat, id: string, isOk: boolean, usage: Counts | undefined, now: number): Chat {
  return {
    ...chat,
    agents: chat.agents.map(row => {
      if (row.id !== id || row.status !== 'running') return row
      const last: Spend = {
        input: usage?.input_tokens ?? 0,
        output: usage?.output_tokens ?? 0,
        cacheRead: usage?.cache_read_input_tokens ?? 0,
        cacheWrite: usage?.cache_creation_input_tokens ?? 0,
        usd: row.raw.usd,
      }

      return {
        ...row,
        status: isOk ? ('done' as const) : ('failed' as const),
        outcome: isOk ? ('done' as const) : ('failed' as const),
        endedAt: now,
        raw: tokens(last) > tokens(row.raw) ? last : row.raw,
      }
    }),
  }
}

/** Another chat as it stands now: one that went quiet has no running agents. */
export const settle = (c: Chat, now: number): Chat =>
  now - c.beatAt < STALE
    ? c
    : {
        ...c,
        agents: c.agents.map(a =>
          a.status === 'running' ? { ...a, status: 'stopped' as const, endedAt: c.beatAt } : a,
        ),
      }

export const compact = (n: number) =>
  n < 1000
    ? String(n)
    : n < 999_500
      ? `${(n / 1000).toFixed(n < 9950 ? 1 : 0)}k`
      : `${(n / 1e6).toFixed(n < 9.95e6 ? 1 : 0)}M`

export const money = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : `~$${usd.toFixed(2)}`)

export const span = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)

  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

export const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
