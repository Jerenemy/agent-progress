import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement } from 'claude-code'

import type { App, Chat, Check, Disk, Group, Level, Open, Pages, Phone, Sample, Shown, View } from '../types'
import { SCRIPT, ago, assess, gb, label, nameOf, parse, request, verdict, worst } from './health'
import { activity, chatState, figures, headline, how, othersText, refresh, reread, startAgents, trackAgents } from './agents'
import { isSide, plainTitle } from './chats'
import { glance } from './glance'
import { firstOf, graphs } from './graphs'
import type { Go, Listing } from './graphs'
import { BAR, FILL_WIDTH, agentsIconSvg, badgeSvg, barSvg, dotSvg, iconSvg, piecesSvg, ringSvg, stackSvg } from './meter'
import type { Kind, Mark } from './meter'
import { noteDrawing, trackPanel } from './panel'
import { handlePhone, listPhones } from './phones'
import { compact, running, spendOf, tokens } from './track'
import { attempt, complain, patiently, run } from './run'
import { stopChats } from './stop'
import { DISK_SCRIPT, isOld, parseDisk, usage } from './usage'
import type { Part } from './usage'

const PANE = 'vitals'
type Seat = 'dock' | 'widget'
const shown = atom(
  { plugin: 'vitals', key: 'shown' } as const,
  { sample: null, isAlerting: false, isStale: false } as Shown,
  { shape: 'shown-2' },
)
const probe = atom({ plugin: 'vitals', key: 'probe' } as const, 0 as number, { shape: 'probe-1' })
const expanded = atom({ plugin: 'vitals', key: 'expanded' } as const, { kind: null, at: 0 } as Open, { shape: 'expanded-2' })
const pages = atom({ plugin: 'vitals', key: 'pages' } as const, {} as Pages, { shape: 'pages-1' })
const disk = atom({ plugin: 'vitals', key: 'disk' } as const, null as Disk | null, { shape: 'disk-1' })
const phones = atom({ plugin: 'vitals', key: 'phones' } as const, null as Phone[] | null, { shape: 'phones-1' })
const agentsView = atom({ plugin: 'vitals', key: 'agents' } as const, { now: 0, mine: null, chats: [], tokens: {} } as View, { shape: 'agents-3' })

/**
 * How many lines of a list a card shows. A card that fits is never scrolled by the app, which would scroll the row
 * under it too; the heading, the captions, the arrows and the row itself take the other lines.
 */
const cardSize = (bodyRows: number) => (bodyRows <= 1 ? 7 : Math.max(2, Math.min(7, bodyRows - 9)))
/** The same in the side panel, all of which the app has drawn again at each line it scrolls. */

/**
 * The panel is cut into tabs, each short enough for the window. The app has a panel with more than fits drawn again
 * at every line it scrolls, and once such a panel has been clicked, it is pulled back toward its top while it does.
 * One that fits has nothing to scroll.
 */
const TABS = ['Overview', 'Chats', 'Mac', 'Idle', 'Simulators'] as const
type Tab = (typeof TABS)[number]
/** A row of the window, in pixels, taken a little small. */
const ROW_PX = 18
/** How many lines of `each` pixels fit beside the `rest` of a tab. */
const fits = (rows: number, rest: number, each: number, most: number) => Math.max(2, Math.min(most, Math.floor((rows * ROW_PX - rest) / each)))
const LOOK_MS = 10_000
const SAMPLE_MS = 30_000
/** Past this a reading is shown as missing, never as current. */
const STALE_MS = 150_000
const DISK_WAIT_MS = 480_000
const VERDICT = { spare: 'success', used: 'success', full: 'warning', over: 'error' } as const
const BADGE = { spare: 'ok', used: 'ok', full: 'warn', over: 'bad' } as const
const COLOR = { ok: 'success', warn: 'warning', bad: 'error' } as const

/** How often an open card is checked for a click elsewhere; only in memory. */
const MIND_MS = 200

const LOOK = {
  terminal: { track: 'userMessageBackground', bar: 1, thick: 1, gap: 0 },
} as const
const width = (used: number) => `${Math.max(2, Math.min(100, Math.round(used)))}%`

let isWatching = false
let isLooking = false
let troubled = 0
let lastAt = 0
/** The newest probe the pane has drawn with. */
let drawnProbe = 0
/** Where the app has the pane: beside the chat, or made small. */
let seat: Seat | undefined
/** Whether the row or the card over it had the keyboard when last drawn, and the app's name for the place. */
let wasFocused = false
/** A click elsewhere was seen, and the open card is still to close. */
let isLeaving = false
let isMinding = false
let bandId = 'above-prompt'

/** The newest reading, taken by whichever chat gets there first and shared with the rest. */
async function latest($: EngineInterface): Promise<Sample | undefined> {
  const now = await $.clock.now()
  // The names carry a version: chats still on older code must not feed or starve this one.
  const claim = await $.store.get('claimedAt-3', { isVersioned: true })
  const age = now - Number(claim.value ?? 0)
  // A claim far in the future means the clock was set back; it would block for good.
  if (age >= SAMPLE_MS || age < -SAMPLE_MS * 4) {
    const { isSet } = await patiently($, () => $.store.set('claimedAt-3', now, { ifVersion: claim.version }))
    if (isSet) {
      const before = (await $.store.get('sample-3')) as Sample | undefined
      const isRecent = before !== undefined && now - before.at < STALE_MS && now >= before.at
      const ran = await run($, ['/bin/sh', '-c', SCRIPT], 90_000)
      const sample = parse(ran.stdout, now, isRecent ? before.cpuReadings : [])
      // A Mac that took long to answer is asked a little less often.
      const took = (await $.clock.now()) - now
      if (took > 5000) await patiently($, () => $.store.set('claimedAt-3', now + Math.min(took * 2, 60_000)))
      await patiently($, () => $.store.set('sample-3', sample))

      return sample
    }
  }

  return (await $.store.get('sample-3')) as Sample | undefined
}

async function look($: EngineInterface) {
  if (isLooking) return
  isLooking = true
  let sample: Sample | undefined
  // The last good reading stands until it is stale, and is then shown as such.
  await attempt($, 'vitals reading', async () => { sample = await latest($) })
  try {
    const now = await $.clock.now()
    if (sample !== undefined && sample.at !== lastAt) {
      lastAt = sample.at
      // Two readings in a row, so a passing spike says nothing.
      troubled = worst(assess(sample)) === 'ok' ? 0 : troubled + 1
    }
    const isAlerting = troubled >= 2
    await patiently($, () => update($, shown, was => {
      const latestSample = sample ?? was.sample
      const isStale = latestSample !== null && Math.abs(now - latestSample.at) > STALE_MS
      return was.sample?.at === latestSample?.at && was.isAlerting === isAlerting && was.isStale === isStale
        ? was
        : { sample: latestSample, isAlerting, isStale }
    }))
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
  $.clock.every(LOOK_MS, () => void readPhones($).catch(error => complain($, 'vitals simulators', error)))
}

const battery = (s: Sample) => (s.batteryC === null ? 'no temperature' : `battery ${Math.round(s.batteryC)}°C`)

/** Remembered per chat, so that the pane is back, where it was, when the chat is opened again. */
const keepKey = async ($: EngineInterface) => `panel:${await $.session.id()}`
const kept = async ($: EngineInterface) => (await $.store.get(await keepKey($))) as Seat | undefined
async function keep($: EngineInterface, at: Seat | undefined) {
  try {
    const key = await keepKey($)
    await patiently($, async () => { await (at === undefined ? $.store.delete(key) : $.store.set(key, at)) })
  } catch (error) {
    complain($, 'vitals', error)
  }
}

/** Opening a pane that is already open only retitles it, and one whose side panel
 * was hidden stays hidden. So it is closed first, and always comes up fresh. */
async function open($: EngineInterface, at: Seat = 'dock') {
  try {
    await $.ui.close({ id: PANE })
  } catch (error) {
    complain($, 'vitals', error)
  }
  await $.ui.open({ id: PANE, title: 'Vitals', ...(at === 'widget' ? { placement: at } : {}) })
  await keep($, at)
  $.clock.after(0, () => void measureDisk($))
}

/** The engine still lists a pane whose side panel is hidden, so the pane itself is asked. */
async function isOnScreen($: EngineInterface): Promise<boolean> {
  if (!(await $.ui.panes()).some(p => p.id === PANE)) return false
  let asked = 0
  await update($, probe, n => (asked = n + 1))
  for (let tries = 0; tries < 12; tries += 1) {
    if (drawnProbe >= asked) return true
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
    const { isSet } = await patiently($, () => $.store.set('diskClaimedAt-1', now, { ifVersion: claim.version }))
    if (!isSet) return
    const ran = await run($, ['/bin/sh', '-c', DISK_SCRIPT], DISK_WAIT_MS)
    const measured = parseDisk(ran.stdout, await $.clock.now())
    if (measured.parts.length === 0) return
    await patiently($, () => $.store.set('disk-1', measured))
    await update($, disk, () => measured)
  } catch (error) {
    complain($, 'vitals', error)
  }
}

const PHONES_MS = 60_000
let phonesAt = 0

/** The simulators, read only while the panel shows them. */
async function readPhones($: EngineInterface, isNow = false) {
  const now = await $.clock.now()
  if (!isNow && (Math.abs(now - phonesAt) < PHONES_MS || !(await $.ui.panes()).some(p => p.id === PANE && p.isShown))) return
  phonesAt = now
  const all = await listPhones($)
  await update($, phones, () => all)
}

/** One flag of one simulator; asking about one takes the question off any other. */
async function mark($: EngineInterface, key: string, isSet: boolean) {
  await update($, pages, was => {
    const rest = Object.entries(was).filter(([k]) => k !== key && !k.startsWith('ask-'))
    return { ...Object.fromEntries(rest), ...(isSet ? { [key]: 1 } : {}) }
  })
}

async function phone($: EngineInterface, what: 'off' | 'delete', which: Phone) {
  await mark($, `busy-${which.id}`, true)
  soon($, async () => {
    try {
      await handlePhone($, what, which)
      await readPhones($, true)
    } finally {
      await mark($, `busy-${which.id}`, false)
    }
  })
}

/** Opens one meter's card above the row; a second press on it closes it. */
async function expand($: EngineInterface, kind: Kind | 'agents' | 'chats' | 'all') {
  isLeaving = false
  const { sample } = await read($, shown)
  const now = await update($, expanded, was => ({ ...was, kind: was.kind === kind ? null : kind, at: sample?.at ?? 0 }))
  if (now.kind !== null) mind($)
  // A card opens at its start.
  await update($, pages, was => ({ ...was, 'card-chats': 0, 'card-agents': 0 }))
  if (now.kind === 'disk') $.clock.after(0, () => void measureDisk($))
  if (now.kind === 'chats' || now.kind === 'all') $.clock.after(0, () => void refresh($))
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
  if (!(await isOnScreen($))) return open($)
  // The side bar goes first, by the app's own tool, other tabs kept for next time: closing the tab alone leaves it standing empty.
  if (seat !== 'widget' && (await $.session.surfaces()).includes('desktop')) {
    await $.mcp.call('ccd_view', 'close_pane', { pane: 'all' }).catch(error => complain($, 'vitals', error))
  }
  await $.ui.close({ id: PANE })
  await keep($, undefined)
}

/**
 * Closes the open card once a click elsewhere was seen. The drawing hook sees it but cannot
 * write, so this runs on a timer of its own, from the press that opened the card.
 */
function mind($: EngineInterface) {
  if (isMinding) return
  isMinding = true
  const step = async () => {
    try {
      if (isLeaving) await leave($)
      isMinding = (await read($, expanded)).kind !== null
    } catch (error) {
      $.ui.log(`vitals card: ${String(error)}`, { to: 'debug' })
    }
    if (isMinding) $.clock.after(MIND_MS, () => void step())
  }
  $.clock.after(MIND_MS, () => void step())
}

async function leave($: EngineInterface) {
  await patiently($, async () => { if (isLeaving) await collapse($) })
  isLeaving = false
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
  // The button pressed is about to go with its line; the keyboard must not, or the list would close.
  await $.ui.focus({ requestId: bandId, key: 'meter-chats' }).catch(() => undefined)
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

/** The lists of one place, a card or the panel, each at the page it was turned to. */
async function listing($: EngineInterface, place: 'card' | 'pane', size: number): Promise<Listing> {
  const at = await read($, pages)

  return {
    size,
    from: { chats: at[`${place}-chats`] ?? 0, agents: at[`${place}-agents`] ?? 0 },
    turn: async (list, first) => { await update($, pages, was => ({ ...was, [`${place}-${list}`]: first })) },
  }
}

/** From the view of everything to one whole list. The button pressed goes with that view, so the keyboard moves first. */
async function showAll($: EngineInterface, list: 'chats' | 'agents') {
  await $.ui.focus({ requestId: bandId, key: `meter-${list}` }).catch(() => undefined)
  await expand($, list)
}

const FEW = 6

async function ask($: EngineInterface) {
  const { sample } = await read($, shown)
  if (sample !== null) await $.prompt.submit({ text: request(sample, assess(sample)), asUser: true })
}

export const register: Register = (on, options) => {
  trackAgents(on, options)
  trackPanel(on, PANE)

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'vitals', description: 'Show how this Mac, this chat and your subagents are doing' })
    // A reload forgets who had the keyboard, so a card left open would no longer close by itself.
    await collapse($).catch(() => undefined)
    // Versions 0.12 and 0.13 had a pane of its own for subagents.
    await $.ui.close({ id: 'subagents' }).catch(() => undefined)
    await startAgents($)
    // A scripted run has nobody to show it to. A desktop chat starts out looking
    // the same, and is told apart when the app attaches, below.
    if (e.isInteractive || e.surface !== null || (await $.session.surfaces()).length > 0) watch($)

    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    watch($)
    soon($, async () => {
      const at = await kept($)
      if (at !== undefined && !(await $.ui.panes()).some(p => p.id === PANE)) await open($, at)
    })

    return next(e)
  })

  on('command.run', { command: 'vitals' }, async $ => {
    watch($)
    await open($)

    return { text: 'Opened in the side panel.' }
  })

  // Closed by hand, it stays closed.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await keep($, undefined)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Being asked to draw is proof of somebody there, however the app attached.
    watch($)
    // The app says when the keyboard has left this place, which any click elsewhere makes it do.
    if (e.surface === 'desktop' && e.requestId !== 'above-prompt-draft') {
      bandId = e.requestId
      const isFocused = e.props.isFocused === true
      if (isFocused) isLeaving = false
      if (wasFocused && !isFocused) {
        isLeaving = true
        soon($, () => leave($))
      }
      wasFocused = isFocused
    }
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
      const lists = await listing($, 'card', cardSize(e.props.scroll.bodyRows))
      const overview = () => (
        <Box key="overview" flexDirection="column" gap="md" width="100%">
          {draw.kindsOf(view)}
          {draw.chats(view, { ...lists, size: 3, isBrief: true, showAll: list => showAll($, list) })}
          {view.mine === null || view.mine.agents.length === 0 ? null : draw.agents(view, { ...lists, size: 2, isBrief: true, showAll: list => showAll($, list) })}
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
          {opened.kind === null || isNewChat ? null : opened.kind === 'all' ? overview() : opened.kind === 'agents' ? draw.agents(view, lists) : opened.kind === 'chats' ? draw.chats(view, lists) : card(opened.kind)}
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
    drawnProbe = await read($, probe)
    const rows = e.props.scroll.bodyRows
    const now: Seat = e.props.placement === 'widget' ? 'widget' : 'dock'
    if (seat !== now) {
      const isMoved = seat !== undefined
      seat = now
      if (isMoved) soon($, async () => { if ((await kept($)) !== undefined) await keep($, now) })
    }
    const { sample, isStale } = await read($, shown)
    const tracked = await read($, agentsView)
    const turned = await read($, pages)
    noteDrawing($, e.props, TABS[turned['pane-tab'] ?? 0] ?? 'Overview')
    const isOpen = (list: string) => turned[`more-${list}`] === 1
    const flip = async (list: string) => { await update($, pages, was => ({ ...was, [`more-${list}`]: was[`more-${list}`] === 1 ? 0 : 1 })) }
    const newestOf = { isOpen: isOpen('glance'), flip: () => flip('glance') }
    if (now === 'widget' && e.surface !== 'terminal') {
      const { Box, Button, Svg, Text } = $.ui.resolve(e)
      return glance({ Box, Button, Svg, Text }, tracked, newestOf)
    }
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
      const lists = await listing($, 'pane', fits(rows, 410, 66, 10))
      const agentsSection = () =>
        tracked.mine === null ? null : (
          <Box key="Agents" flexDirection="column" gap="md" borderStyle="round">
            {draw.kindsOf(tracked)}
            {draw.chats(tracked, lists)}
            {draw.agents(tracked, lists, true)}
          </Box>
        )
      const list = (mark: Mark, title: string, all: Group[]) =>
        all.length === 0 ? null : (
          <Box key={title} flexDirection="column" gap="sm" borderStyle="round">
            {head(mark, title, String(all.length))}
            <Box flexDirection="column" gap="xs">
              {all.slice(0, isOpen(title) ? all.length : FEW).map(g => row(g.id, null, g.name, `${gb(g.mem)} · ${ago(g.seconds)}`))}
              {all.length > FEW ? (
                <Button key={`more-${title}`} plain label={isOpen(title) ? 'Show fewer' : `Show all ${all.length}`} onPress={() => flip(title)}>
                  <Box><Text dimColor>{isOpen(title) ? 'Show fewer' : `and ${all.length - FEW} more`}</Text></Box>
                </Button>
              ) : null}
            </Box>
          </Box>
        )

      const all = await read($, phones)
      const simulators = () => {
        if (all === null) return list('phone', 'Simulators on', sample.sims)
        if (all.length === 0) return null
        const size = fits(rows, 170, 46, 12)
        const first = firstOf(turned['pane-phones'] ?? 0, all.length, size)
        const button = (key: string, label: string, words: string, color: 'error' | null, onPress: () => Promise<void>) => (
          <Button key={key} plain label={label} onPress={onPress}>
            <Box>{color === null ? <Text dimColor size="caption">{words}</Text> : <Text color={color} size="caption">{words}</Text>}</Box>
          </Button>
        )
        const line = (p: Phone) => {
          const isAsked = turned[`ask-${p.id}`] === 1
          const isBusy = turned[`busy-${p.id}`] === 1
          const live = sample.sims.find(g => g.id === p.id)
          const about = [p.system, gb(p.bytes), ...(p.isOn ? ['on'] : []), ...(live === undefined ? [] : [`${gb(live.mem)} memory`])].join(' · ')
          return (
            <Box key={`sim-${p.id}`} alignItems="center" gap="sm">
              <Box flexDirection="column" flexGrow={1} width={1}>
                <Text wrap="truncate-end">{p.name}</Text>
                <Text dimColor size="caption" wrap="truncate-end">{isAsked ? 'Delete its apps and data for good?' : about}</Text>
              </Box>
              <Box flexShrink={0} gap="sm">
                {/* The yes stands beside where the first press was, so that a double click cannot delete. */}
                {isAsked ? button(`sure-${p.id}`, `Delete ${p.name} for good`, 'Delete', 'error', () => phone($, 'delete', p)) : null}
                {isBusy ? <Text dimColor size="caption">Working…</Text>
                  : isAsked ? button(`sim-act-${p.id}`, `Keep ${p.name}`, 'Keep', null, () => mark($, `ask-${p.id}`, false))
                  : p.isOn ? button(`sim-act-${p.id}`, `Turn off ${p.name}`, 'Turn off', null, () => phone($, 'off', p))
                  : button(`sim-act-${p.id}`, `Delete ${p.name}`, 'Delete', null, () => mark($, `ask-${p.id}`, true))}
              </Box>
            </Box>
          )
        }
        return (
          <Box key="Simulators" flexDirection="column" gap="sm" borderStyle="round">
            {head('phone', 'Simulators', `${all.filter(p => p.isOn).length} on · ${gb(all.reduce((n, p) => n + p.bytes, 0))}`)}
            {all.length > size ? draw.pager('phones', first, all.length, { ...lists, size }) : null}
            <Box flexDirection="column" gap="xs">{all.slice(first, first + size).map(line)}</Box>
          </Box>
        )
      }

      const tab = TABS[turned['pane-tab'] ?? 0] ?? 'Overview'
      const go = async (to: Tab) => { await update($, pages, was => ({ ...was, 'pane-tab': TABS.indexOf(to) })) }
      const hasPhones = all === null ? sample.sims.length > 0 : all.length > 0
      const tabs = TABS.filter(t => t === tab || (t === 'Idle' ? sample.dormant.length > 0 : t !== 'Simulators' || hasPhones))
      const overview = () => [
        <Box key="glance" flexDirection="column" borderStyle="round">{glance({ Box, Button, Svg, Text }, tracked, { isOpen: false, flip: () => go('Chats'), isSteady: true, most: fits(rows, 534, 24, 12) })}</Box>,
        <Box key="verdict" alignItems="center" gap="sm">
          <Box flexShrink={0}><Svg source={badgeSvg(isStale ? null : BADGE[overall.capacity])} alt="" width={40} height={40} /></Box>
          <Box flexDirection="column" flexGrow={1} width={1}>
            <Text bold size="title">{isStale ? 'No recent reading' : overall.word}</Text>
            <Text dimColor>{isStale ? 'These figures are old. Trying again every few seconds.' : overall.detail}</Text>
          </Box>
        </Box>,
        <Box key="rings" flexDirection="column" gap="sm" borderStyle="round">
          <Box gap="xs">
            {ring('cpu', 'CPU', health.cpu, `${Math.round(sample.cpu)}%`)}
            {ring('memory', 'Memory', health.memory, gb(sample.memUsed))}
            {ring('heat', 'Heat', health.heat, health.heat.word, sample.heat !== null)}
            {ring('disk', 'Storage free', health.storage, gb(sample.diskFree))}
          </Box>
          {health.heat.detail === '' ? null : <Text dimColor>{health.heat.detail}</Text>}
        </Box>,
        sample.stuck.length === 0 ? null : (
          <Box key="stuck" flexDirection="column" gap="sm" borderStyle="round">
            {head('alert', 'Possibly stuck', String(sample.stuck.length), 'warn')}
            {sample.stuck.map(p => row(String(p.pid), null, nameOf(p.name), `busy for ${ago(p.seconds)}`))}
          </Box>
        ),
        <Button key="ask" variant="primary" label="Ask Claude to look into it" onPress={() => ask($)} />,
        sample.batteryC === null ? null : <Text key="battery" dimColor size="caption">{`Battery ${Math.round(sample.batteryC)}°C · updates every 30 seconds`}</Text>,
      ]
      const idle = () => {
        const size = fits(rows, 170, 28, 20)
        const first = firstOf(turned['pane-idle'] ?? 0, sample.dormant.length, size)
        return (
          <Box key="Dormant" flexDirection="column" gap="sm" borderStyle="round">
            {head('chat', 'Dormant Claude chats', String(sample.dormant.length))}
            {sample.dormant.length > size ? draw.pager('idle', first, sample.dormant.length, { ...lists, size }) : null}
            <Box flexDirection="column" gap="xs">
              {sample.dormant.slice(first, first + size).map(g => row(g.id, null, g.name, `${gb(g.mem)} · ${ago(g.seconds)}`))}
            </Box>
          </Box>
        )
      }

      return (
        <Box flexDirection="column" gap="md">
          <Box key="tabs" gap="md" flexWrap="wrap">
            {tabs.map(t => (
              <Button key={`tab-${t}`} plain label={`Show ${t}`} onPress={() => go(t)}>
                <Box><Text bold={t === tab} dimColor={t !== tab}>{t}</Text></Box>
              </Button>
            ))}
          </Box>
          {tab === 'Overview' ? overview() : tab === 'Chats' ? agentsSection() : tab === 'Mac' ? [split('cpu'), split('memory'), split('disk')] : tab === 'Idle' ? idle() : simulators()}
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
          {all.slice(0, isOpen(title) ? all.length : FEW).map(g => line(g.id, g.name, `${gb(g.mem)} · ${ago(g.seconds)}`))}
          {all.length > FEW ? <Button key={`more-${title}`} plain label={isOpen(title) ? 'Show fewer' : `and ${all.length - FEW} more`} onPress={() => flip(title)} /> : null}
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
