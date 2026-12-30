import type { EngineInterface, Register } from 'claude-code'

import { record } from './run'

/**
 * What happened in the panel around a click, for ~/.claude/vitals.log: presses, moves of
 * the keyboard, scrolling and who asked for it, and redraws. Only a click starts a line,
 * a window that keeps turning back on itself, or a tab too tall for the window: each is
 * meant to fit, for a panel that scrolls is one the app can pull about.
 */
const QUIET_MS = 1500
const MOST = 500

let events: string[] = []
let began = 0
let last = 0
let isWorth = false
let way = 0
let turns = 0
let isTooTall = false
let wasFocused: boolean | undefined

async function note($: EngineInterface, text: string, starts: 'line' | 'burst' | 'nothing') {
  if (events.length === 0 && starts === 'nothing') return
  const now = await $.clock.now()
  if (events.length === 0) {
    began = now
    $.clock.after(QUIET_MS, () => void flush($))
  }
  last = now
  if (starts === 'line') isWorth = true
  if (events.length < MOST) events.push(`+${now - began} ${text}`)
}

async function flush($: EngineInterface) {
  const now = await $.clock.now()
  // A panel that never comes to rest is written down all the same.
  if (now - last < QUIET_MS - 100 && now - began < QUIET_MS * 20 && events.length < MOST) {
    $.clock.after(QUIET_MS, () => void flush($))
    return
  }
  const line = events.join('; ')
  const isTold = isWorth || turns >= 3 || isTooTall
  events = []
  isWorth = false
  way = 0
  turns = 0
  isTooTall = false
  if (isTold) await record($, `panel: ${line}`)
}

/** Told by the panel's drawing hook, which must not wait for it. */
export function noteDrawing($: EngineInterface, props: { isFocused: boolean; scroll: { offset: number; bodyRows: number } }, tab: string) {
  const isMoved = wasFocused !== undefined && wasFocused !== props.isFocused
  wasFocused = props.isFocused
  const { offset, bodyRows } = props.scroll
  void note($, `draw ${tab} at ${offset}, ${bodyRows} rows${isMoved ? (props.isFocused ? ', got the keyboard' : ', lost the keyboard') : ''}`, isMoved ? 'line' : 'nothing').catch(() => undefined)
}

export function trackPanel(on: Parameters<Register>[0], requestId: string) {
  on('ui.press', { component: 'Pane', requestId }, async ($, e, next) => {
    await note($, `press ${e.element}`, 'line')
    return next(e)
  })
  on('ui.focus', { component: 'Pane', requestId }, async ($, e, next) => {
    const result = await next(e)
    await note($, `focus ${e.element ?? 'none'} by ${e.origin.kind}${result.deny === undefined ? '' : ` refused: ${result.deny}`}`, 'line')
    return result
  })
  on('ui.scroll', { component: 'Pane', requestId }, async ($, e, next) => {
    const result = await next(e)
    if (e.contentRows > e.bodyRows) isTooTall = true
    const now = Math.sign(e.by)
    if (way !== 0 && now !== 0 && now !== way) turns += 1
    if (now !== 0) way = now
    await note($, `scroll ${e.by} to ${e.offset} of ${e.contentRows}/${e.bodyRows} by ${e.origin.kind}${result.deny === undefined ? '' : ` refused: ${result.deny}`}`, 'burst')
    return result
  })
}
