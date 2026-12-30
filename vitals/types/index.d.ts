export type Level = 'ok' | 'warn' | 'bad'

/** Everything one app has running, added up. */
export type App = { name: string; cpu: number; mem: number; top: string }

/** A background service that has kept a core busy for most of its life. */
export type Stuck = { pid: number; name: string; cpu: number; seconds: number }

/** A running simulator, or an open Claude chat with everything it started. */
export type Group = { id: string; name: string; cpu: number; mem: number; seconds: number }

export type Sample = {
  at: number
  cores: number
  /** Percent of the whole processor in use, 0 to 100. */
  cpu: number
  /** The last few direct readings, which `cpu` is the middle one of. */
  cpuReadings: number[]
  /** Work wanting a core, per core, over 1 and 5 minutes. */
  load1: number
  load5: number
  /** Bytes. */
  memTotal: number
  swapUsed: number
  /** What apps and macOS hold in memory right now, as Activity Monitor's Memory Used counts it. */
  memUsed: number
  /** macOS's own verdict: 1 normal, 2 warning, 4 critical. */
  pressure: number
  /** macOS's own heat level: 0 normal, 1 warm, 2 and up hot enough to be held back; null if it would not say. */
  heat: number | null
  /** Battery temperature in Celsius, the one inside sensor open to any app; null without a battery. */
  batteryC: number | null
  diskTotal: number
  diskFree: number
  byCpu: App[]
  byMem: App[]
  stuck: Stuck[]
  sims: Group[]
  /** Open chats that have sat idle for half an hour or more; `seconds` is how long. */
  dormant: Group[]
}

export type Check = { level: Level; word: string; detail: string; used: number }
export type Capacity = 'spare' | 'used' | 'full' | 'over'
export type Verdict = { capacity: Capacity; word: string; detail: string }
export type Health = { cpu: Check; memory: Check; storage: Check; heat: Check }

/** `isStale`: the reading is too old to go by. `isAlerting`: trouble has lasted two readings. */
export type Shown = { sample: Sample | null; isAlerting: boolean; isStale: boolean }

/** How much the usual large folders hold, in bytes, largest first. */
export type Disk = { at: number; parts: { name: string; bytes: number }[] }

/** One simulator, on or off; `bytes` is what its apps and data hold. */
export type Phone = { id: string; name: string; system: string; isOn: boolean; bytes: number }

/** Which meter is open above the row, and the reading it was opened on. */
export type Open = { kind: 'cpu' | 'memory' | 'heat' | 'disk' | 'agents' | 'chats' | 'all' | null; at: number; /** The button pressed last: it keeps the focus, and the app would show its tooltip again at every redraw. */ last?: string }

/** The first line shown of each list that is longer than its page, by place and list; `more-<list>` is 1 where the rest was asked for, `ask-<simulator>` where its deletion waits for a yes, `busy-<simulator>` while it is worked on. */
export type Pages = Record<string, number>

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
  /** Its newest step in a few words, and how many it has taken. */
  doing?: string
  steps?: number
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
  isWorking: boolean
  /** The app's own id for it, which opens it; a chat in a terminal has none. */
  host?: string
  /** Its Claude Code process. */
  pid?: number
  /** Stopped until the person answers something. */
  isWaiting: boolean
}

/** Tokens a chat used itself, and its subagents'. */
export type Counted = { own: Spend; agents: Spend }

/** `mine`: this chat with its agents' history. `chats`: every open chat, this one too, as Claude Code records them. */
export type View = { now: number; mine: Chat | null; chats: Chat[]; tokens: Record<string, Counted> }


declare module 'claude-code' {
  interface PluginState {
    'vitals': {
      shown: Shaped<Shown>
      /** Counted up to see whether the pane is on screen: one that is draws again at once. */
      probe: Shaped<number>
      expanded: Shaped<Open>
      pages: Shaped<Pages>
      disk: Shaped<Disk | null>
      phones: Shaped<Phone[] | null>
      agents: Shaped<View>
    }
  }
}
