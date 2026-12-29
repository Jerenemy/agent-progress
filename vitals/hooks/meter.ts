import type { Level } from '../types'

export type Kind = 'cpu' | 'memory' | 'heat' | 'disk'
export type Mark = Kind | 'phone' | 'chat' | 'alert' | 'panel' | 'float' | 'agents' | 'tokens' | 'expand' | 'collapse'

/** Wider than any slot: the app cuts a picture to its slot, so this one always fills it. */
export const FILL_WIDTH = 4096
export const BAR = 10

// Drawn as an image, which cannot read the app's theme: these grays and status
// colors are picked to hold up on both a light and a dark background.
const GRAY = '#8b8b90'
const FILL: Record<Level, [string, string]> = {
  ok: ['#3fb984', '#2f9e6e'],
  warn: ['#f7b84b', '#e8912d'],
  bad: ['#f2696d', '#dc3d43'],
}

// One 16 by 16 grid, one stroke weight.
const ICON: Record<Mark, string> = {
  cpu: '<rect x="4" y="4" width="8" height="8" rx="1.6"/><rect x="6.6" y="6.6" width="2.8" height="2.8" rx=".5"/><path d="M6.2 4V1.8M9.8 4V1.8M6.2 14.2V12M9.8 14.2V12M4 6.2H1.8M4 9.8H1.8M14.2 6.2H12M14.2 9.8H12"/>',
  memory: '<path d="M2.7 4.2h10.6a1 1 0 0 1 1 1v5.6H1.7V5.2a1 1 0 0 1 1-1z"/><path d="M4.9 6.4v2.2M8 6.4v2.2M11.1 6.4v2.2M3.6 10.8v1.7M6.5 10.8v1.7M9.5 10.8v1.7M12.4 10.8v1.7"/>',
  heat: '<path d="M9.8 9.2V3.4a1.8 1.8 0 0 0-3.6 0v5.8a3.1 3.1 0 1 0 3.6 0z"/><path d="M8 6v4.6"/><circle cx="8" cy="11.6" r=".9"/>',
  disk: '<ellipse cx="8" cy="3.9" rx="5.4" ry="2.1"/><path d="M2.6 3.9v8.2c0 1.16 2.42 2.1 5.4 2.1s5.4-.94 5.4-2.1V3.9M2.6 8c0 1.16 2.42 2.1 5.4 2.1s5.4-.94 5.4-2.1"/>',
  phone: '<rect x="4.4" y="1.8" width="7.2" height="12.4" rx="1.7"/><path d="M7.2 12.1h1.6"/>',
  chat: '<path d="M3.6 3h8.8a1.3 1.3 0 0 1 1.3 1.3v5.6a1.3 1.3 0 0 1-1.3 1.3H7.6L4.7 13.6v-2.4H3.6a1.3 1.3 0 0 1-1.3-1.3V4.3A1.3 1.3 0 0 1 3.6 3z"/>',
  agents: '<circle cx="8" cy="3.7" r="1.9"/><circle cx="3.7" cy="12.2" r="1.9"/><circle cx="12.3" cy="12.2" r="1.9"/><path d="M7.1 5.4 4.6 10.5M8.9 5.4l2.5 5.1M5.6 12.2h4.8"/>',
  tokens: '<path d="M3.2 13V8.6M8 13V3M12.8 13V6.4"/>',
  expand: '<path d="M4 9.8l4-4 4 4"/>',
  collapse: '<path d="M4 6.2l4 4 4-4"/>',
  panel: '<rect x="1.8" y="3" width="12.4" height="10" rx="1.8"/><path d="M10 3v10"/>',
  float: '<rect x="1.8" y="3" width="12.4" height="10" rx="1.8"/><rect x="7.6" y="7.4" width="4.4" height="3.4" rx=".8"/>',
  alert: '<path d="M8 2.4 14.2 13.2H1.8z"/><path d="M8 6.6v3M8 11.3v.1"/>',
}

const line = (width: number) => `fill="none" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"`
const svg = (width: number | string, height: number, inside: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${inside}</svg>`
const gradient = (level: Level) =>
  `<defs><linearGradient id="g"><stop stop-color="${FILL[level][0]}"/><stop offset="1" stop-color="${FILL[level][1]}"/></linearGradient></defs>`
const within = (used: number) => Math.min(100, Math.max(0, used))

/** Trouble colors the icon as well, so it does not hang on the bar alone. */
export const iconSvg = (mark: Mark, level: Level = 'ok', opacity = 1, size = 18) =>
  svg(size, size, `<g opacity="${opacity}" transform="scale(${size / 16})" ${line(1.2)} stroke="${level === 'ok' ? GRAY : FILL[level][1]}">${ICON[mark]}</g>`)

/** A bar as wide as its slot. Sized in percent, not stretched, so its ends stay round. */
export function barSvg(used: number | null, level: Level, opacity = 1): string {
  const rect = `height="${BAR}" rx="${BAR / 2}"`
  // Never shorter than its own rounded ends.
  const fill = used === null ? '' : `<rect width="${within(used)}%" style="width:max(${BAR}px,${within(used).toFixed(1)}%)" ${rect} fill="url(#g)"/>`

  return svg('100%', BAR, `${gradient(level)}<g opacity="${opacity}"><rect width="100%" ${rect} fill="${GRAY}" fill-opacity=".24"/>${fill}</g>`)
}

export type AgentState = 'running' | 'done' | 'failed' | 'stopped'
const AGENT: Record<AgentState, string> = { running: '#5b86f0', done: FILL.ok[1], failed: FILL.bad[1], stopped: GRAY }

/**
 * One piece for each chat or subagent, so the pieces are the count and their colors
 * the state. A running one breathes; past 14 they close up into one bar.
 */
export function piecesSvg(signs: Sign[], opacity = 1): string {
  const each = 100 / Math.max(1, signs.length)
  const gap = signs.length > 14 ? 0 : 3
  const pieces = signs.map((sign, i) => {
    const x = `${(i * each).toFixed(2)}%`
    const fill = sign === 'idle' ? `fill="${GRAY}" fill-opacity=".3"` : `fill="${SIGN[sign]}"`
    return `<rect x="${x}" width="${each.toFixed(2)}%" style="width:calc(${each.toFixed(2)}% - ${i === signs.length - 1 ? 0 : gap}px)" height="${BAR}" ${fill}${sign === 'running' ? ' class="r"' : ''}/>`
  })
  const breathe = signs.includes('running')
    ? '<style>@media (prefers-reduced-motion:no-preference){.r{animation:r 1.1s ease-in-out infinite alternate}@keyframes r{from{opacity:1}to{opacity:.5}}}</style>'
    : ''
  const track = signs.length === 0 ? `<rect width="100%" height="${BAR}" fill="${GRAY}" fill-opacity=".24"/>` : ''

  return svg('100%', BAR, `${breathe}<defs><clipPath id="c"><rect width="100%" height="${BAR}" rx="${BAR / 2}"/></clipPath></defs><g opacity="${opacity}" clip-path="url(#c)">${track}${pieces.join('')}</g>`)
}

/** A thin bar in a list. `share` is percent of the longest one. */
export function lineSvg(share: number, color: string): string {
  const fill = share <= 0 ? '' : `<rect width="${within(share).toFixed(1)}%" style="width:max(8px,${within(share).toFixed(1)}%)" height="8" rx="4" fill="${color}"/>`

  return svg('100%', 8, `<rect width="100%" height="8" rx="4" fill="${GRAY}" fill-opacity=".16"/>${fill}`)
}

/** Once a group has ended the icon gives way to a solid tick or cross, hard to miss. */
export function agentsIconSvg(state: AgentState, hasEnded: boolean, opacity = 1): string {
  const inside = hasEnded
    ? `<circle cx="9" cy="9" r="9" fill="${AGENT[state]}"/><path d="${state === 'done' ? 'M5 9.4l2.8 2.8 5.2-6' : 'M6 6l6 6M12 6l-6 6'}" ${line(2)} stroke="#fff"/>`
    : `<g transform="scale(1.125)" ${line(1.2)} stroke="${GRAY}">${ICON.agents}</g>`

  return svg(18, 18, `<g opacity="${opacity}">${inside}</g>`)
}

type Sign = AgentState | 'waiting' | 'idle'
const SIGN: Record<Sign, string> = { ...AGENT, waiting: FILL.warn[1], idle: GRAY }
const MARK: Record<Sign, string> = {
  waiting: '<path d="M7 3v4.6M7 10.9v.1"/>',
  idle: '<circle cx="7" cy="7" r="2.6" stroke-width="1.4"/>',
  running: '<circle cx="7" cy="7" r="3.2" fill="currentColor"/>',
  done: '<path d="M3 7.4l2.8 2.8L11 4.6"/>',
  failed: '<path d="M4 4l6 6M10 4l-6 6"/>',
  stopped: '<path d="M3.6 7h6.8"/>',
}
export const markSvg = (sign: Sign) =>
  svg(14, 14, `<g ${line(1.8)} stroke="${SIGN[sign]}">${MARK[sign].replace('currentColor', SIGN[sign])}</g>`)

/** A ring gauge with its icon in the middle. */
export function ringSvg(kind: Kind, used: number | null, level: Level): string {
  const circle = `cx="32" cy="32" r="28" fill="none" stroke-width="6"`
  const arc =
    used === null
      ? ''
      : `<circle ${circle} stroke="url(#g)" stroke-linecap="round" pathLength="100" stroke-dasharray="${Math.max(1, within(used)).toFixed(1)} 200" transform="rotate(-90 32 32)"/>`
  const ink = used === null || level === 'ok' ? GRAY : FILL[level][1]

  return svg(64, 64, `${gradient(level)}<circle ${circle} stroke="${GRAY}" stroke-opacity=".2"/>${arc}<g transform="translate(20.8 20.8) scale(1.4)" ${line(1.2)} stroke="${ink}">${ICON[kind]}</g>`)
}

/** The verdict's badge: a tick, or an exclamation mark. */
export function badgeSvg(level: Level | null): string {
  const ink = level === null ? GRAY : FILL[level][1]
  const mark = level === 'ok' ? 'M12.5 20.5l5 5 10-11' : level === null ? 'M13 20h14' : 'M20 12v10M20 27.4v.1'

  return svg(40, 40, `<circle cx="20" cy="20" r="20" fill="${ink}" fill-opacity=".16"/><path d="${mark}" ${line(2.8)} stroke="${ink}"/>`)
}

// One hue a list, darkest for the largest, so a color never claims to be an app:
// the apps trade places from one reading to the next.
export const SHADES = {
  cpu: ['#2558c4', '#3f78e8', '#6698f0', '#8db3f6'],
  disk: ['#0f766e', '#149488', '#2bb3a3', '#55c0b2'],
  tokens: ['#2558c4', '#5b86f0', '#a9c2f7'],
  memory: ['#6a43c8', '#8662dc', '#a184ea', '#bba4f3'],
} as const
export const REST = GRAY

/** A square of color; `size` leaves room around it, to line up with the marks. */
export const dotSvg = (color: string, size = 10) => svg(size, size, `<rect x="${(size - 10) / 2}" y="${(size - 10) / 2}" width="10" height="10" rx="3" fill="${color}"/>`)

// Grows in from the left, once, for a card that has just opened.
const GROW =
  '<style>@media (prefers-reduced-motion:no-preference){.p{transform-origin:0 0;animation:g .45s cubic-bezier(.2,.8,.2,1)}@keyframes g{from{transform:scaleX(0)}}}</style>'

/** Parts of a whole, side by side, over an empty track. `parts` are percents of the whole. */
export function stackSvg(parts: { share: number; color: string }[], isFresh = false): string {
  let x = 0
  const rects = parts.map(({ share, color }) => {
    const rect = `<rect x="${x.toFixed(2)}%" width="${share.toFixed(2)}%" style="width:max(1px,calc(${share.toFixed(2)}% - 2px))" height="14" fill="${color}"/>`
    x += share
    return rect
  })

  return svg('100%', 14, `${isFresh ? GROW : ''}<defs><clipPath id="c"><rect width="100%" height="14" rx="5"/></clipPath></defs><g clip-path="url(#c)"><rect width="100%" height="14" fill="${GRAY}" fill-opacity=".2"/><g class="p">${rects.join('')}</g></g>`)
}
