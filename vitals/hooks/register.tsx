import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement } from 'claude-code'

import type { App, Chat, Check, Disk, From, Group, Level, List, Open, Sample, Shown, View } from '../types'
import { SCRIPT, ago, assess, gb, label, nameOf, parse, request, verdict, worst } from './health'
import { activity, chatState, figures, headline, how, othersText, refresh, reread, startAgents, trackAgents } from './agents'
import { isSide, plainTitle } from './chats'
import { glance } from './glance'
import { firstRow, graphs } from './graphs'
import type { Go } from './graphs'
import { BAR, FILL_WIDTH, agentsIconSvg, badgeSvg, barSvg, dotSvg, iconSvg, piecesSvg, ringSvg, stackSvg } from './meter'
import type { Kind, Mark } from './meter'
import { compact, running, spendOf, tokens } from './track'
import { complain, run } from './run'
import { stopChats } from './stop'
import { DISK_SCRIPT, isOld, parseDisk, usage } from './usage'
import type { Part } from './usage'

const PANE = 'vitals'
/** The small view of this chat's subagents. */
const GLANCE = 'subagents'
const shown = atom(
  { plugin: 'vitals', key: 'shown' } as const,
  { sample: null, isAlerting: false, isStale: false } as Shown,
  { shape: 'shown-2' },
)
const probe = atom({ plugin: 'vitals', key: 'probe' } as const, 0 as number, { shape: 'probe-1' })
const expanded = atom({ plugin: 'vitals', key: 'expanded' } as const, { kind: null, at: 0 } as Open, { shape: 'expanded-2' })
const disk = atom({ plugin: 'vitals', key: 'disk' } as const, null as Disk | null, { shape: 'disk-1' })
const agentsView = atom({ plugin: 'vitals', key: 'agents' } as const, { now: 0, mine: null, chats: [], tokens: {} } as View, { shape: 'agents-3' })

const LOOK_MS = 10_000
const SAMPLE_MS = 30_000
/** Past this a reading is shown as missing, never as current. */
const STALE_MS = 150_000
const DISK_WAIT_MS = 480_000
const VERDICT = { spare: 'success', used: 'success', full: 'warning', over: 'error' } as const
const BADGE = { spare: 'ok', used: 'ok', full: 'warn', over: 'bad' } as const
const COLOR = { ok: 'success', warn: 'warning', bad: 'error' } as const

const LOOK = {
  terminal: { track: 'userMessageBackground', bar: 1, thick: 1, gap: 0 },
} as const
const width = (used: number) => `${Math.max(2, Math.min(100, Math.round(used)))}%`

let isWatching = false
let isLooking = false
let troubled = 0
let lastAt = 0
/** The newest probe each pane has drawn with. */
const drawnProbe: Record<string, number> = {}

/** The newest reading, taken by whichever chat gets there first and shared with the rest. */
async function latest($: EngineInterface): Promise<Sample | undefined> {
  const now = await $.clock.now()
  // The names carry a version: chats still on older code must not feed or starve this one.
  const claim = await $.store.get('claimedAt-3', { isVersioned: true })
  const age = now - Number(claim.value ?? 0)
  // A claim far in the future means the clock was set back; it would block for good.
  if (age >= SAMPLE_MS || age < -SAMPLE_MS * 4) {
    const { isSet } = await $.store.set('claimedAt-3', now, { ifVersion: claim.version })
    if (isSet) {
      const before = (await $.store.get('sample-3')) as Sample | undefined
      const isRecent = before !== undefined && now - before.at < STALE_MS && now >= before.at
      const ran = await run($, ['/bin/sh', '-c', SCRIPT], 90_000)
      const sample = parse(ran.stdout, now, isRecent ? before.cpuReadings : [])
      // A Mac that took long to answer is asked a little less often.
      const took = (await $.clock.now()) - now
      if (took > 5000) await $.store.set('claimedAt-3', now + Math.min(took * 2, 60_000))
      await $.store.set('sample-3', sample)

      return sample
    }
  }

  return (await $.store.get('sample-3')) as Sample | undefined
}

async function look($: EngineInterface) {
  if (isLooking) return
  isLooking = true
  let sample: Sample | undefined
  try {
    sample = await latest($)
  } catch (error) {
    // The last good reading stands until it is stale, and is then shown as such.
    complain($, 'vitals', error)
  }
  try {
    const now = await $.clock.now()
    if (sample !== undefined && sample.at !== lastAt) {
      lastAt = sample.at
      // Two readings in a row, so a passing spike says nothing.
      troubled = worst(assess(sample)) === 'ok' ? 0 : troubled + 1
    }
    const isAlerting = troubled >= 2
    await update($, shown, was => {
      const latestSample = sample ?? was.sample
      const isStale = latestSample !== null && Math.abs(now - latestSample.at) > STALE_MS
      return was.sample?.at === latestSample?.at && was.isAlerting === isAlerting && was.isStale === isStale
        ? was
        : { sample: latestSample, isAlerting, isStale }
    })
    // The app has its meters above the prompt; the terminal, a word under it.
    if (sample !== undefined && (await $.session.surfaces()).includes('terminal')) {
      const isStale = Math.abs(now - sample.at) > STALE_MS
      $.ui.status(`Mac: ${isStale ? 'no recent reading' : verdict(sample, assess(sample)).word.toLowerCase()}`)
    }
  } catch (error) {
    complain($, 'vitals', error)
  } finally {
    isLooking = false
  }
}

function watch($: EngineInterface) {
  if (isWatching) return
  isWatching = true
  // On a timer, since a drawing hook, which may be what starts this, cannot write.
  $.clock.after(0, () => void look($))
  $.clock.every(LOOK_MS, () => void look($))
}

const battery = (s: Sample) => (s.batteryC === null ? 'no temperature' : `battery ${Math.round(s.batteryC)}°C`)

/** Opening a pane that is already open only retitles it, and one whose side panel
 * was hidden stays hidden. So it is closed first, and always comes up fresh. */
async function open($: EngineInterface) {
  try {
    await $.ui.close({ id: PANE })
  } catch (error) {
    complain($, 'vitals', error)
  }
  await $.ui.open({ id: PANE, title: 'Vitals' })
  $.clock.after(0, () => void measureDisk($))
}

/** The engine still lists a pane whose side panel is hidden, so the pane itself is asked. */
async function isOnScreen($: EngineInterface, id: string): Promise<boolean> {
  if (!(await $.ui.panes()).some(p => p.id === id)) return false
  let asked = 0
  await update($, probe, n => (asked = n + 1))
  for (let tries = 0; tries < 12; tries += 1) {
    if ((drawnProbe[id] ?? 0) >= asked) return true
    await $.clock.sleep(50)
  }

  return false
}

/** Folder sizes take a minute, so they are measured only when asked for, by one chat for all. */
async function measureDisk($: EngineInterface) {
  try {
    const now = await $.clock.now()
    const stored = ((await $.store.get('disk-1')) as Disk | undefined) ?? null
    if (stored !== null) await update($, disk, () => stored)
    if (!isOld(stored, now)) return
    const claim = await $.store.get('diskClaimedAt-1', { isVersioned: true })
    const age = now - Number(claim.value ?? 0)
    if (age >= 0 && age < DISK_WAIT_MS) {
      // Another chat is at it: look for its answer.
      $.clock.after(LOOK_MS, () => void measureDisk($))
      return
    }
    const { isSet } = await $.store.set('diskClaimedAt-1', now, { ifVersion: claim.version })
    if (!isSet) return
    const ran = await run($, ['/bin/sh', '-c', DISK_SCRIPT], DISK_WAIT_MS)
    const measured = parseDisk(ran.stdout, await $.clock.now())
    if (measured.parts.length === 0) return
    await $.store.set('disk-1', measured)
    await update($, disk, () => measured)
  } catch (error) {
    complain($, 'vitals', error)
  }
}

/** Opens one meter's card above the row; a second press on it closes it. */
async function expand($: EngineInterface, kind: Kind | 'agents' | 'chats' | 'all') {
  const { sample } = await read($, shown)
  const now = await update($, expanded, was => ({ ...was, kind: was.kind === kind ? null : kind, at: sample?.at ?? 0, from: {} }))
  if (now.kind === 'disk') $.clock.after(0, () => void measureDisk($))
  if (now.kind === 'chats' || now.kind === 'all') $.clock.after(0, () => void refresh($))
}

/** How many lines of each list the open card shows at once. */
const windowsOf = (kind: Open['kind']): From =>
  kind === 'agents' ? { agents: 6 } : kind === 'chats' ? { main: 5, side: 3 } : kind === 'all' ? { main: 4, side: 2, agents: 4 } : {}

/** Moves one of the open lists; answers whether it had anywhere to go. */
async function scrollList($: EngineInterface, list: List, by: number): Promise<boolean> {
  const { kind, from = {} } = await read($, expanded)
  const most = windowsOf(kind)[list]
  if (most === undefined) return false
  const { mine, chats } = await read($, agentsView)
  const length = list === 'agents' ? (mine?.agents.length ?? 0) : chats.filter(c => isSide(c) === (list === 'side')).length
  const at = firstRow(from[list] ?? 0, length, most)
  const to = firstRow(at + by, length, most)
  if (to === at) return false
  await update($, expanded, was => ({ ...was, from: { ...was.from, [list]: to } }))

  return true
}

/** The wheel does not say which list it is over: they move in the order they stand, as one long list would. */
async function scrollOpen($: EngineInterface, by: number): Promise<boolean> {
  const lists: List[] = by > 0 ? ['main', 'side', 'agents'] : ['agents', 'side', 'main']
  for (const list of lists) if (await scrollList($, list, by)) return true

  return false
}

/** The arrow: closes whatever is open, or opens the overview. */
async function unfold($: EngineInterface) {
  const { kind } = await read($, expanded)
  await expand($, kind ?? 'all')
}

/** The app draws a turning circle on a button until its press has ended, so longer work starts once it has. */
function soon($: EngineInterface, work: () => Promise<void>) {
  $.clock.after(0, () => void work().catch(error => complain($, 'vitals', error)))
}

async function remember($: EngineInterface, key: string) {
  await update($, expanded, was => ({ ...was, last: key }))
}

async function toggle($: EngineInterface) {
  if (!(await isOnScreen($, PANE))) return open($)
  const isKept = await isPinned($).catch(() => false)
  // The side bar goes first, by the app's own tool, other tabs kept for next time: closing the tab alone leaves it standing empty.
  if ((await $.session.surfaces()).includes('desktop')) {
    await $.mcp.call('ccd_view', 'close_pane', { pane: 'all' }).catch(error => complain($, 'vitals', error))
  }
  await $.ui.close({ id: PANE })
  // Closing the whole side bar may have taken the small view with it.
  if (isKept) await pin($)
}

/** Kept per chat, so that the small view is back when the chat is opened again. */
const pinKey = async ($: EngineInterface) => `pinned:${await $.session.id()}`
const isPinned = async ($: EngineInterface) => (await $.store.get(await pinKey($))) === true

async function pin($: EngineInterface) {
  await $.ui.open({ id: GLANCE, title: 'Subagents', placement: 'widget' })
  await $.store.set(await pinKey($), true)
}

async function togglePin($: EngineInterface) {
  const isShown = await isOnScreen($, GLANCE)
  await $.ui.close({ id: GLANCE })
  if (isShown) await $.store.delete(await pinKey($))
  else await pin($)
}

async function collapse($: EngineInterface) {
  if ((await read($, expanded)).kind !== null) await update($, expanded, was => ({ kind: null, at: was.at }))
}

/** Shows another chat in the app, by the app's own link to it. */
async function goToChat($: EngineInterface, host: string) {
  await collapse($)
  const ran = await run($, ['/usr/bin/open', `claude://code/continue?session=${host}`], 10_000)
  if (ran.exitCode !== 0) $.ui.toast('Could not open that chat.')
}

/** This chat's subagents are in this chat: the app lists them, with their work, among its background tasks. */
async function goToAgents($: EngineInterface) {
  await $.mcp.call('ccd_view', 'show_pane', { pane: 'tasks' }).catch(error => complain($, 'vitals', error))
}

async function stop($: EngineInterface, chats: Chat[]) {
  await stopChats($, chats)
  // They take a moment to go.
  await $.clock.sleep(1000)
  await reread($)
}

const going = ($: EngineInterface): Go => ({
  chat: async host => soon($, () => goToChat($, host)),
  agents: async () => soon($, () => goToAgents($)),
  stop: async chats => soon($, () => stop($, chats)),
})

async function ask($: EngineInterface) {
  const { sample } = await read($, shown)
  if (sample !== null) await $.prompt.submit({ text: request(sample, assess(sample)), asUser: true })
}

export const register: Register = (on, options) => {
  trackAgents(on, options)

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'vitals', description: 'Show how this Mac, this chat and your subagents are doing' })
    await $.command.register({ name: 'subagents', description: 'Keep a small view of this chat\'s subagents open, or close it' })
    await startAgents($)
    // A scripted run has nobody to show it to. A desktop chat starts out looking
    // the same, and is told apart when the app attaches, below.
    if (e.isInteractive || e.surface !== null || (await $.session.surfaces()).length > 0) watch($)

    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    watch($)
    soon($, async () => {
      if ((await isPinned($)) && !(await $.ui.panes()).some(p => p.id === GLANCE)) await pin($)
    })

    return next(e)
  })

  on('command.run', { command: 'vitals' }, async $ => {
    watch($)
    await open($)

    return { text: 'Opened in the side panel.' }
  })

  on('command.run', { command: 'subagents' }, async $ => {
    const wasShown = await isOnScreen($, GLANCE)
    await togglePin($)

    return { text: wasShown ? 'Closed the subagents view.' : 'The subagents view stays open until you close it.' }
  })

  // Closed by hand, it stays closed.
  on('ui.close', { id: GLANCE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await $.store.delete(await pinKey($))

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: GLANCE }, async ($, e) => {
    drawnProbe[GLANCE] = await read($, probe)
    const view = await read($, agentsView)
    if (e.surface === 'terminal') return glance($.ui.resolve(e), undefined, view)
    const { Box, Svg, Text } = $.ui.resolve(e)

    return glance({ Box, Text }, Svg, view)
  })

  // While a card is open, a clear sheet over the conversation hears the click outside it.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || (await read($, expanded)).kind === null) return next(e)
    const { Box, Client } = $.ui.resolve(e)
    const { floatColumns, floatRows } = e.props

    // Wider than the chat on both sides, since where the message box ends in it is not told; the app cuts the rest.
    return (
      <Box width={0}>
        <Box position="absolute" anchor="above" right={-floatColumns} width={floatColumns * 2} height={floatRows}>
          <Client key="cover" module="./cover.tsx" width="100%" height="100%" />
        </Box>
      </Box>
    )
  })

  on('ui.message', { element: 'cover' }, async ($, e, next) => {
    await collapse($)

    return next(e)
  })

  // The wheel moves the list first, and only at its end whatever is around it.
  on('ui.scroll', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.origin.kind !== 'person') return next(e)

    return (await scrollOpen($, e.by)) ? {} : next(e)
  })

  on('prompt.edit', ($, e, next) => {
    soon($, () => collapse($))

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Being asked to draw is proof of somebody there, however the app attached.
    watch($)
    const { sample, isAlerting, isStale } = await read($, shown)
    const view = await read($, agentsView)
    const tracked = activity(view)
    if (e.props.hasSurvey) return next(e)
    // On the new-chat screen the app takes every picture out of a Button and shows its words instead.
    const isNewChat = e.requestId === 'above-prompt-draft'
    // The terminal has less room, so a quiet chat gets no line there.
    const isBusy = tracked !== undefined && (tracked.batch.length > 0 || tracked.busy.length > 0)
    const agents = e.surface === 'terminal' && !isBusy ? undefined : tracked
    if (agents === undefined && (sample === null || (e.surface === 'terminal' && !isAlerting))) return next(e)

    const health = sample === null ? null : assess(sample)
    const known = (check: Check, isKnown = true) => (isStale || !isKnown ? null : check.used)

    if (e.surface !== 'terminal') {
      const { Box, Button, Svg, Text } = $.ui.resolve(e)
      const opened = await read($, expanded)
      const sizes = await read($, disk)
      const draw = graphs({ Box, Button, Svg, Text }, going($))
      const press = async (key: string, onPress: () => Promise<void>) => {
        await remember($, key)
        await onPress()
      }
      const pressable = (key: string, label: string, onPress: () => Promise<void>, inside: RenderElement) =>
        isNewChat ? inside : <Button key={key} plain label={label} onPress={() => press(key, onPress)}>{inside}</Button>
      const meter = (kind: Kind, name: string, check: Check, figure: string, isKnown = true) => {
        const used = known(check, isKnown)
        const level = used === null ? 'ok' : check.level
        const says = used === null ? 'No recent reading' : `${check.word} · ${figure}`
        // The open one stays bright, the others step back.
        const opacity = opened.kind === null || opened.kind === 'all' || opened.kind === kind ? 1 : 0.4

        return (
          <Box key={kind} flexDirection="column" width={1} flexGrow={1}>
            {pressable(`meter-${kind}`, `${name}: ${says}`, () => expand($, kind),
              <Box alignItems="center" gap="xs">
                <Box flexShrink={0}>
                  <Svg source={iconSvg(kind, level, opacity)} alt={name} width={18} height={18} />
                </Box>
                <Box flexGrow={1}>
                  <Svg source={barSvg(used, level, opacity)} alt={says} width={FILL_WIDTH} height={BAR} />
                </Box>
              </Box>
            )}
            {opened.kind === kind || opened.kind === 'all' || opened.last === `meter-${kind}` ? null : (
              <Box position="absolute" bottom={1.4} left={0} display="none" hover={{ display: 'flex' }} flexDirection="column">
                <Text bold>{name}</Text>
                <Text dimColor>{says}</Text>
              </Box>
            )}
          </Box>
        )
      }
      const card = (kind: Kind) => {
        if (sample === null || health === null) return null
        const u = usage(kind, sample, health, sizes, sample.at)
        const top = Math.max(1, ...u.parts.map(p => p.share))
        const isMeasuring = kind === 'disk' && sizes === null
        return (
          <Box key="card" flexDirection="column" gap="xs" width="100%">
            {draw.head(kind, u.title, isStale ? 'No recent reading' : u.figure)}
            {u.check.level === 'ok' || isStale ? null : <Text color={COLOR[u.check.level]}>{u.check.detail || u.check.word}</Text>}
            {isMeasuring ? <Text dimColor size="caption">Measuring folders…</Text> : null}
            {u.parts.map(p => draw.bar({ key: p.name, sign: dotSvg(p.color, 14), name: p.name, share: (p.share / top) * 100, color: p.color, figure: p.figure }))}
          </Box>
        )
      }

      const isLit = (kind: 'agents' | 'chats') => opened.kind === null || opened.kind === 'all' || opened.kind === kind
      const pieces = (kind: 'agents' | 'chats', icon: string, signs: Parameters<typeof piecesSvg>[0], title: string, lines: string[]) => (
        <Box key={kind} flexDirection="column" width={1} flexGrow={1}>
          {pressable(`meter-${kind}`, title, () => expand($, kind),
            <Box alignItems="center" gap="xs">
              <Box flexShrink={0}><Svg source={icon} alt={title} width={18} height={18} /></Box>
              <Box flexGrow={1}>
                <Svg source={piecesSvg(signs, isLit(kind) ? 1 : 0.4)} alt={title} width={FILL_WIDTH} height={BAR} />
              </Box>
            </Box>
          )}
          {opened.kind === kind || opened.kind === 'all' || opened.last === `meter-${kind}` ? null : (
            <Box position="absolute" bottom={1.4} right={0} display="none" hover={{ display: 'flex' }} flexDirection="column">
              <Text bold>{title}</Text>
              {lines.slice(0, 5).map((line, i) => <Text key={String(i)} dimColor>{line}</Text>)}
            </Box>
          )}
        </Box>
      )
      const chatsMeter = () => {
        if (agents === undefined || agents.chats.length === 0) return null
        const sign = (c: Chat) => (c.isWaiting ? 'waiting' : c.isWorking || running(c).length > 0 ? 'running' : 'idle')
        const order = { waiting: 0, running: 1, idle: 2 }
        const all = [...agents.chats].sort((a, b) => order[sign(a)] - order[sign(b)])
        const busy = all.filter(c => sign(c) !== 'idle')
        return pieces(
          'chats', iconSvg('chat', 'ok', isLit('chats') ? 1 : 0.4), all.map(sign), `${busy.length} of ${all.length} chats running`,
          busy.map(c => `${c.id === view.mine?.id ? 'This chat' : c.title || 'Untitled chat'}: ${chatState(c).toLowerCase()}`),
        )
      }
      const agentsMeter = () => {
        if (agents === undefined || (isNewChat && agents.batch.length === 0)) return null
        const { batch, live, missed } = agents
        const hasEnded = batch.length > 0 && live.length === 0
        const order = { failed: 0, stopped: 0, done: 1, running: 2 }
        return pieces(
          'agents', agentsIconSvg(hasEnded ? (missed > 0 ? 'failed' : 'done') : 'running', hasEnded, isLit('agents') ? 1 : 0.4),
          [...batch].sort((a, b) => order[a.status] - order[b.status]).map(a => a.status), headline(agents),
          live.map(a => `${a.task}: ${a.doing ?? 'Working'}`),
        )
      }

      type Reading = Parameters<typeof meter>
      const readings: Reading[] = sample === null || health === null ? [] : [
        ['cpu', 'CPU', health.cpu, `${Math.round(sample.cpu)}% in use`],
        ['memory', 'Memory', health.memory, `${gb(sample.memUsed)} of ${gb(sample.memTotal)}`],
        ['heat', 'Heat', health.heat, battery(sample), sample.heat !== null],
        ['disk', 'Storage', health.storage, `${gb(sample.diskFree)} free`],
      ]
      const listing = { most: windowsOf(opened.kind), from: opened.from ?? {}, move: async (list: List, by: number) => { await scrollList($, list, by) } }
      const overview = () => (
        <Box key="overview" flexDirection="column" gap="md" width="100%">
          {draw.kindsOf(view)}
          {draw.chats(view, listing)}
          {view.mine === null || view.mine.agents.length === 0 ? null : draw.agents(view, listing)}
        </Box>
      )

      return (
        // The app numbers tooltips from the top and, at a redraw, opens again the number that was open. The row comes
        // first, drawn last, so that its numbers stay the same whatever opens above it.
        <Box flexDirection="column-reverse" gap="md" width="100%">
          <Box key="row" alignItems="center" gap="md" width="100%">
          {readings.map(p => meter(...p))}
          {chatsMeter()}
          {agentsMeter()}
          {isNewChat ? null : (
          <Box key="float" flexShrink={0} alignItems="center">
            <Button key="pin" plain label="Keep subagents in view" onPress={() => press('pin', async () => soon($, () => togglePin($)))}>
              <Svg source={iconSvg('float')} alt="" width={18} height={18} />
            </Button>
          </Box>
          )}
          {isNewChat ? null : (
          <Box key="panel" flexShrink={0} alignItems="center">
            <Button key="why" plain label="Show or hide details" onPress={() => press('why', async () => soon($, () => toggle($)))}>
              <Svg source={iconSvg('panel')} alt="" width={18} height={18} />
            </Button>
          </Box>
          )}
          {isNewChat ? null : (
          <Box key="fold" flexShrink={0} alignItems="center">
            <Button key="unfold" plain label={opened.kind === null ? 'Expand' : 'Collapse'} onPress={() => press('unfold', () => unfold($))}>
              <Svg source={iconSvg(opened.kind === null ? 'expand' : 'collapse')} alt="" width={18} height={18} />
            </Button>
          </Box>
          )}
          </Box>
          {opened.kind === null || isNewChat ? null : opened.kind === 'all' ? overview() : opened.kind === 'agents' ? draw.agents(view, listing) : opened.kind === 'chats' ? draw.chats(view, listing) : card(opened.kind)}
        </Box>
      )
    }

    // A terminal draws no pictures, so words and blocks stand in.
    const { Box, Button, Text } = $.ui.resolve(e)
    const look = LOOK.terminal
    const meter = (name: string, check: Check, isKnown = true) => (
      <Box key={name} alignItems="center" flexGrow={1} width="20%" gap="xs">
        <Text dimColor size="caption">{name}</Text>
        <Box backgroundColor={look.track} height={look.bar} flexGrow={1}>
          {known(check, isKnown) === null ? null : (
            <Box backgroundColor={COLOR[check.level]} height={look.bar} width={width(check.used)} />
          )}
        </Box>
      </Box>
    )

    const line = agents === undefined ? null : (
      <Text wrap="truncate-end">
        <Text bold>{headline(agents)}</Text>
        <Text dimColor>{`${agents.live.length > 0 ? ` · ${agents.live.map(a => a.task).join(', ')}` : agents.batch.length > 0 ? ` · ${figures(agents.batch)}` : ''} · ${othersText(agents.busy)}`}</Text>
      </Text>
    )
    const details = <Button key="why" plain dimColor label="Details" onPress={async () => soon($, () => toggle($))} />
    if (sample === null || health === null || !isAlerting) {
      return <Box justifyContent="space-between" gap="md">{line}{details}</Box>
    }

    const meters = (
      <Box alignItems="center" gap="md">
        {meter('CPU', health.cpu)}
        {meter('Memory', health.memory)}
        {meter('Heat', health.heat, sample.heat !== null)}
        {meter('Disk', health.storage)}
        {details}
      </Box>
    )

    return line === null ? meters : <Box flexDirection="column">{line}{meters}</Box>
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    drawnProbe[PANE] = await read($, probe)
    const { sample, isStale } = await read($, shown)
    const tracked = await read($, agentsView)
    if (sample === null) {
      const { Text } = $.ui.resolve(e)
      return <Text dimColor>Taking the first reading…</Text>
    }

    const health = assess(sample)
    const overall = verdict(sample, health)

    if (e.surface !== 'terminal') {
      const { Box, Button, Svg, Text } = $.ui.resolve(e)
      const ring = (kind: Kind, name: string, check: Check, figure: string, isKnown = true) => {
        const used = isStale || !isKnown ? null : check.used
        return (
          <Box key={kind} flexDirection="column" alignItems="center" gap="xs" width={1} flexGrow={1}>
            <Svg source={ringSvg(kind, used, check.level)} alt={`${name}: ${used === null ? 'no reading' : check.word}`} width={64} height={64} />
            <Box flexDirection="column" alignItems="center">
              <Text bold tabular>{figure}</Text>
              <Text dimColor size="caption">{name}</Text>
            </Box>
          </Box>
        )
      }
      const row = (key: string, color: string | null, name: string, figure: string) => (
        <Box key={key} alignItems="center" gap="xs">
          {color === null ? null : (
            <Box flexShrink={0}><Svg source={dotSvg(color)} alt="" width={10} height={10} /></Box>
          )}
          <Box flexGrow={1} width={1}><Text wrap="truncate-end">{name}</Text></Box>
          <Box flexShrink={0}><Text dimColor tabular>{figure}</Text></Box>
        </Box>
      )
      const head = (mark: Mark, title: string, figure: string, level: Level = 'ok') => (
        <Box alignItems="center" gap="xs">
          <Box flexShrink={0}><Svg source={iconSvg(mark, level)} alt="" width={18} height={18} /></Box>
          <Box flexGrow={1} width={1}><Text bold size="heading" wrap="truncate-end">{title}</Text></Box>
          <Box flexShrink={0}><Text dimColor tabular>{figure}</Text></Box>
        </Box>
      )
      const sizes = await read($, disk)
      const split = (kind: 'cpu' | 'memory' | 'disk') => {
        const u = usage(kind, sample, health, sizes, sample.at)
        return (
          <Box key={u.title} flexDirection="column" gap="sm" borderStyle="round">
            {head(kind, u.title, u.figure, u.check.level)}
            <Svg source={stackSvg(u.bar)} alt={`${u.title}: ${u.figure}`} width={FILL_WIDTH} height={14} />
            {u.note === '' ? null : <Text dimColor>{u.note}</Text>}
            <Box flexDirection="column" gap="xs">{u.parts.map(p => row(p.name, p.color, p.name, p.figure))}</Box>
          </Box>
        )
      }
      const draw = graphs({ Box, Button, Svg, Text }, going($), { isPane: true })
      const agentsSection = () =>
        tracked.mine === null ? null : (
          <Box key="Agents" flexDirection="column" gap="md" borderStyle="round">
            {draw.kindsOf(tracked)}
            {draw.chats(tracked, {})}
            {draw.agents(tracked, { isDetailed: true })}
          </Box>
        )
      const list = (mark: Mark, title: string, all: Group[]) =>
        all.length === 0 ? null : (
          <Box key={title} flexDirection="column" gap="sm" borderStyle="round">
            {head(mark, title, String(all.length))}
            <Box flexDirection="column" gap="xs">
              {all.slice(0, 6).map(g => row(g.id, null, g.name, `${gb(g.mem)} · ${ago(g.seconds)}`))}
              {all.length > 6 ? <Text dimColor>{`and ${all.length - 6} more`}</Text> : null}
            </Box>
          </Box>
        )

      return (
        <Box flexDirection="column" gap="md">
          <Box alignItems="center" gap="sm">
            <Box flexShrink={0}><Svg source={badgeSvg(isStale ? null : BADGE[overall.capacity])} alt="" width={40} height={40} /></Box>
            <Box flexDirection="column" flexGrow={1} width={1}>
              <Text bold size="title">{isStale ? 'No recent reading' : overall.word}</Text>
              <Text dimColor>{isStale ? 'These figures are old. Trying again every few seconds.' : overall.detail}</Text>
            </Box>
          </Box>
          <Box flexDirection="column" gap="sm" borderStyle="round">
            <Box gap="xs">
              {ring('cpu', 'CPU', health.cpu, `${Math.round(sample.cpu)}%`)}
              {ring('memory', 'Memory', health.memory, gb(sample.memUsed))}
              {ring('heat', 'Heat', health.heat, health.heat.word, sample.heat !== null)}
              {ring('disk', 'Storage free', health.storage, gb(sample.diskFree))}
            </Box>
            {health.heat.detail === '' ? null : <Text dimColor>{health.heat.detail}</Text>}
          </Box>
          {agentsSection()}
          {split('cpu')}
          {split('memory')}
          {split('disk')}
          {sample.stuck.length === 0 ? null : (
            <Box flexDirection="column" gap="sm" borderStyle="round">
              {head('alert', 'Possibly stuck', String(sample.stuck.length), 'warn')}
              {sample.stuck.map(p => row(String(p.pid), null, nameOf(p.name), `busy for ${ago(p.seconds)}`))}
            </Box>
          )}
          {list('phone', 'Simulators on', sample.sims)}
          {list('chat', 'Dormant Claude chats', sample.dormant)}
          <Button key="ask" variant="primary" label="Ask Claude to look into it" onPress={() => ask($)} />
          {sample.batteryC === null ? null : <Text dimColor size="caption">{`Battery ${Math.round(sample.batteryC)}°C · updates every 30 seconds`}</Text>}
        </Box>
      )
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const look = LOOK.terminal
    const bar = (used: number, color: string, height: number) => (
      <Box backgroundColor={look.track} height={height} width="100%">
        <Box backgroundColor={color} height={height} width={width(used)} />
      </Box>
    )
    const line = (key: string, name: string, figure: string) => (
      <Box key={key} flexDirection="column">
        <Box justifyContent="space-between" gap="md">
          <Text wrap="truncate-end">{name}</Text>
          <Text dimColor tabular>{figure}</Text>
        </Box>
      </Box>
    )
    const section = (title: string, check: Check, figure: string, apps: App[], show: (a: App) => string) => (
      <Box key={title} flexDirection="column" gap="sm">
        <Box flexDirection="column" gap={look.gap}>
          <Box justifyContent="space-between" gap="md">
            <Text bold>{title}</Text>
            <Text bold tabular color={COLOR[check.level]}>{figure}</Text>
          </Box>
          {bar(check.used, COLOR[check.level], look.thick)}
          {check.detail === '' ? null : <Text dimColor>{check.detail}</Text>}
        </Box>
        {apps.slice(0, 4).map(a => line(a.name, label(a), show(a)))}
      </Box>
    )
    const groups = (title: string, all: Group[]) =>
      all.length === 0 ? null : (
        <Box key={title} flexDirection="column" gap="sm">
          <Text bold>{`${title} (${all.length})`}</Text>
          {all.slice(0, 6).map(g => line(g.id, g.name, `${gb(g.mem)} · ${ago(g.seconds)}`))}
          {all.length > 6 ? <Text dimColor>{`and ${all.length - 6} more`}</Text> : null}
        </Box>
      )

    return (
      <Box flexDirection="column" gap="lg">
        <Box flexDirection="column">
          <Text bold size="title" color={isStale ? 'inactive' : VERDICT[overall.capacity]}>
            {isStale ? 'No recent reading' : overall.word}
          </Text>
          <Text dimColor>{isStale ? 'These figures are old. Trying again every few seconds.' : overall.detail}</Text>
        </Box>
        {section('CPU', health.cpu, `${Math.round(sample.cpu)}%`, sample.byCpu, a => `${Math.round(a.cpu / sample.cores)}%`)}
        {section('Memory', health.memory, `${gb(sample.memUsed)} of ${gb(sample.memTotal)}`, sample.byMem, a => gb(a.mem))}
        {section(
          'Heat',
          health.heat,
          `${health.heat.word}${sample.batteryC === null ? '' : ` · battery ${Math.round(sample.batteryC)}°C`}`,
          [],
          () => '',
        )}
        {section('Disk', health.storage, `${gb(sample.diskFree)} free`, [], () => '')}
        {groups('Simulators on', sample.sims)}
        {groups('Dormant Claude chats', sample.dormant)}
        {sample.stuck.length > 0 ? (
          <Box flexDirection="column" gap="sm">
            <Text bold color="warning">Possibly stuck</Text>
            {sample.stuck.map(p => line(String(p.pid), nameOf(p.name), `${ago(p.seconds)}`))}
          </Box>
        ) : null}
        {tracked.mine === null ? null : (
          <Box flexDirection="column">
            <Text bold>Subagents</Text>
            {tracked.mine.agents.slice(-8).map(a =>
              line(a.id, `${a.task} (${a.status === 'running' ? how(a) : a.status})`, `${compact(tokens(spendOf(a)))} tokens`),
            )}
            <Text bold>Main chats</Text>
            {tracked.chats.filter(c => !isSide(c)).map(c => line(c.id, plainTitle(c), chatState(c)))}
            {tracked.chats.some(isSide) ? <Text bold>Side chats (/btw)</Text> : null}
            {tracked.chats.filter(isSide).map(c => line(c.id, plainTitle(c), chatState(c)))}
          </Box>
        )}
        <Button key="ask" variant="primary" label="Ask Claude to look into it" onPress={() => ask($)} />
      </Box>
    )
  })
}
