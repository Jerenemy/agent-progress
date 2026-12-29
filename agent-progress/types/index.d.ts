export type Spend = { input: number; output: number; cacheRead: number; cacheWrite: number; usd: number }

export type AgentRow = {
  id: string
  type: string
  task: string
  model?: string
  /** `stopped`: it was running when its chat closed or restarted, so it never reported an end. */
  status: 'running' | 'done' | 'failed' | 'stopped'
  /** How its last run ended, as its own end-of-turn event told it. */
  outcome?: 'done' | 'failed'
  startedAt: number
  endedAt?: number
  /** Which group of agents it belongs to: a new group starts once nothing is running. */
  batch: number
  /** The engine's latest reading, which restarts from zero on a resume. */
  raw: Spend
  /** What earlier readings came to before such a restart. */
  base: Spend
}

/** One chat's record. Each chat writes only its own, so chats never overwrite each other. */
export type Chat = {
  id: string
  title: string
  beatAt: number
  batch: number
  /** The newest finished group the person has moved on from. */
  dismissed: number
  agents: AgentRow[]
}

export type View = { here: string; now: number; chats: Chat[] }

declare module 'claude-code' {
  interface PluginState {
    'agent-progress': { view: Shaped<View> }
  }
}
