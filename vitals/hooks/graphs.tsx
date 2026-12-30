import type { ElementTable, RenderElement } from 'claude-code'

import type { AgentRow, Chat, Pages, View } from '../types'
import { chatState, how } from './agents'
import { isSide, plainTitle } from './chats'
import { FILL_WIDTH, SHADES, dotSvg, iconSvg, lineSvg, markSvg, stackSvg } from './meter'
import type { Mark } from './meter'
import { stillOf } from './still'
import { canStop } from './stop'
import { everything, kinds } from './tokens'
import { add, compact, money, running, span, spendOf, tokens } from './track'

type Row = {
  key: string
  /** The small picture in front. */
  sign: string
  name: string
  /** Percent of the longest bar in the list. */
  share: number
  color: string
  figure: string
  /** Dollars; absent where the list has none. */
  cost?: string
  /** Where a press leads. */
  onPress?: () => Promise<void>
  /** Shown when pointed at. */
  more?: string[]
  /** One quiet line under the name. */
  under?: string
  /** What stands after the figures, a control of its own; null keeps its room, so that lists stay lined up. */
  end?: RenderElement | null
}

const said = { running: 'Running', done: 'Finished', failed: 'Failed', stopped: 'Stopped' } as const
const INK = SHADES.tokens[1]
const amount = (n: number) => (n === 0 ? '' : compact(n))
const both = (n: number, usd: number) => [amount(n), money(usd)].filter(part => part !== '').join(' · ')

/** What a press does: the first two take the person there, the last ends idle chats. */
export type Go = { chat: (host: string) => Promise<void>; agents: () => Promise<void>; stop: (chats: Chat[]) => Promise<void> }

/**
 * A list opened above the message box says enough by itself. In the side panel each list
 * keeps one quiet line under its heading, and the line pointed at speaks in it: the app
 * prints a floating tooltip there over the lines above, with nothing behind it.
 */
export type Place = { isPane?: boolean; isDesktop?: boolean }

/**
 * Which lines of a long list to draw. The app has all of a panel drawn again at each line it scrolls, so a long
 * list there would drag; and a card that scrolled would take the row under it along.
 */
export type Listing = {
  size: number
  from: Pages
  turn: (list: string, first: number) => Promise<void>
  /** The first lines alone, for the view that shows everything at once. */
  isBrief?: boolean
  /** From there to the whole list. */
  showAll?: (list: 'chats' | 'agents') => Promise<void>
}

/** Where a page starts: the last one is kept full. */
export const firstOf = (from: number, total: number, size: number) => Math.max(0, Math.min(from, total - size))

/** Every list in the mod is these same lines: a sign, a name, a bar and a figure. */
export function graphs({ Box, Button, Svg, Text }: Pick<ElementTable<'desktop'>, 'Box' | 'Button' | 'Svg' | 'Text'>, go: Go, { isPane = false, isDesktop = false }: Place = {}) {
  const still = stillOf({ Button }, isPane && isDesktop)
  const speaks = (key: string) => ({ scope: `line-${key}`.slice(0, 64), backgroundColor: 'userMessageBackground' as const })
  /** The quiet line of the side panel, kept at one height so that nothing moves. */
  const hint = (lines: { key: string; more: string[] }[]): RenderElement | null =>
    !isPane ? null : (
      <Box height={1} width="100%">
        {lines.map(l => (
          <Box key={`hint-${l.key}`} width="100%" display="none" hover={{ scope: speaks(l.key).scope, display: 'flex' }}>
            <Text dimColor size="caption" wrap="truncate-end">{l.more.join(' · ')}</Text>
          </Box>
        ))}
      </Box>
    )

  const bar = ({ key, sign, name, share, color, figure, cost, onPress, more = [], under, end }: Row): RenderElement => {
    const line = (
      <Box alignItems="center" gap="xs" width="100%">
        <Box flexShrink={0}><Svg source={sign} alt="" width={14} height={14} /></Box>
        <Box flexGrow={5} width={1} flexDirection="column">
          <Text wrap="truncate-end">{name}</Text>
          {under === undefined ? null : <Text dimColor size="caption" wrap="truncate-end">{under}</Text>}
        </Box>
        <Box flexGrow={cost === undefined ? 6 : 5} width={1}>
          <Svg source={lineSvg(share, color)} alt={`${name}: ${figure}`} width={FILL_WIDTH} height={8} />
        </Box>
        <Box flexShrink={0} width="13%" justifyContent="flex-end"><Text dimColor tabular>{figure}</Text></Box>
        {cost === undefined ? null : <Box flexShrink={0} width="11%" justifyContent="flex-end"><Text tabular>{cost}</Text></Box>}
      </Box>
    )
    const pressable = onPress === undefined ? still(`line-${key}`, line) : <Button key={`go-${key}`} plain label={name} onPress={onPress}>{line}</Button>
    const hover = isPane && more.length > 0 ? { hover: speaks(key) } : {}
    if (end === undefined) return <Box key={`line-${key}`} flexDirection="column" {...hover}>{pressable}</Box>

    return (
      <Box key={`line-${key}`} alignItems="center" gap="xs" {...hover}>
        <Box flexDirection="column" flexGrow={1} width={1}>{pressable}</Box>
        <Box flexShrink={0} width="8%" justifyContent="flex-end">{end}</Box>
      </Box>
    )
  }

  /** "8–14 of 23" and its two arrows: at the foot of a card, which grows upward, at the head of a list in the panel, which grows down. Both always stay: were the one pressed to go, the keyboard would go with it. */
  const pager = (list: string, first: number, total: number, { size, turn }: Listing): RenderElement => {
    const arrow = (way: 'prev' | 'next') => {
      const to = firstOf(first + (way === 'next' ? size : -size), total, size)
      const label = way === 'next' ? 'Show the next' : 'Show the ones before'
      return (
        <Button key={`${list}-${way}`} plain label={label} onPress={async () => { if (to !== first) await turn(list, to) }}>
          <Box paddingX="sm"><Text bold dimColor={to === first}>{way === 'next' ? '▼' : '▲'}</Text></Box>
        </Button>
      )
    }
    return (
      <Box key={`pager-${list}`} alignItems="center" gap="xs">
        {still(`count-${list}`, <Box><Text dimColor size="caption" tabular>{`${first + 1}–${Math.min(total, first + size)} of ${total}`}</Text></Box>)}
        {arrow('prev')}
        {arrow('next')}
      </Box>
    )
  }

  /** What a brief list leaves out, and the way to it. */
  const rest = (list: 'chats' | 'agents', total: number, { size, isBrief = false, showAll }: Listing): RenderElement | null =>
    !isBrief || total <= size || showAll === undefined ? null : (
      <Button key={`more-${list}`} plain label={`Show all ${total}`} onPress={() => showAll(list)}>
        <Box><Text dimColor size="caption">{`and ${total - size} more`}</Text></Box>
      </Button>
    )

  const head = (mark: Mark, title: string, figure: string, more: RenderElement | null = null): RenderElement => {
    const line = (
    <Box key={`head-${title}`} alignItems="center" gap="xs">
      <Box flexShrink={0}><Svg source={iconSvg(mark)} alt="" width={18} height={18} /></Box>
      <Box flexGrow={1} width={1}><Text bold wrap="truncate-end">{title}</Text></Box>
      {more === null ? null : <Box flexShrink={0}>{more}</Box>}
      <Box flexShrink={0}><Text bold tabular>{figure}</Text></Box>
    </Box>
    )

    return more === null ? still(`head-${title}`, line) : line
  }

  /** All tokens of all open chats, split by kind. */
  const kindsOf = (v: View): RenderElement => {
    const all = everything(v.chats, v.tokens)
    const parts = kinds(all)
    const sum = parts.reduce((n, p) => n + p.count, 0)
    const shares = parts.map(p => {
      const share = sum === 0 ? 0 : (p.count / sum) * 100
      return `${p.name} ${share > 0 && share < 1 ? '<1' : Math.round(share)}%`
    })
    return (
      <Box key="list-kinds" flexDirection="column" gap="xs">
        {head('tokens', 'Tokens', both(sum, all.usd))}
        {hint([{ key: 'kinds', more: shares }])}
        <Box key="line-kinds" flexDirection="column" gap="xs" {...(isPane ? { hover: speaks('kinds') } : {})}>
          {still('kinds', <Box flexDirection="column" gap="xs"><Svg
            source={stackSvg(parts.map((p, i) => ({ share: sum === 0 ? 0 : (p.count / sum) * 100, color: SHADES.tokens[i] ?? INK })))}
            alt={parts.map(p => `${p.name} ${compact(p.count)}`).join(', ')} width={FILL_WIDTH} height={14}
          />
          <Box gap="md">
            {parts.map((p, i) => (
              <Box alignItems="center" gap="xs">
                <Box flexShrink={0}><Svg source={dotSvg(SHADES.tokens[i] ?? INK)} alt="" width={10} height={10} /></Box>
                <Text dimColor size="caption" tabular>{`${p.name} ${compact(p.count)}`}</Text>
              </Box>
            ))}
          </Box></Box>)}
        </Box>
      </Box>
    )
  }

  /** One bar a chat, the busy ones first; side chats (/btw) under a heading of their own. */
  const chats = (v: View, listing: Listing): RenderElement => {
    const all = v.chats.map(c => {
      const n = v.tokens[c.id]
      const all = n === undefined ? undefined : add(n.own, n.agents)
      return { c, total: all === undefined ? 0 : tokens(all), usd: all?.usd ?? 0, agents: n === undefined ? 0 : tokens(n.agents) }
    })
    const isActive = (c: Chat) => c.isWorking || c.isWaiting || running(c).length > 0
    all.sort((a, b) => Number(isActive(b.c)) - Number(isActive(a.c)) || b.total - a.total)
    const top = Math.max(1, ...all.map(x => x.total))
    const name = (c: Chat) => (c.id === v.mine?.id ? 'This chat' : plainTitle(c))
    const about = (c: Chat, byAgents: number) => [
      name(c),
      chatState(c),
      ...(byAgents === 0 ? [] : [`${compact(byAgents)} by its subagents`]),
      ...running(c).slice(0, 4).map(a => a.task),
    ]
    const groups = (['main', 'side'] as const).map(list => {
      return { list, rows: all.filter(x => isSide(x.c) === (list === 'side')) }
    })
    const { size, from, isBrief = false } = listing
    const first = isBrief ? 0 : firstOf(from.chats ?? 0, all.length, size)
    const page = new Set((isBrief ? all : groups.flatMap(g => g.rows)).slice(first, first + size))
    const isPaged = !isBrief && all.length > size
    const hasSide = !isBrief && groups.some(g => g.list === 'side' && g.rows.length > 0)
    const idle = isBrief ? [] : v.chats.filter(c => canStop(c, v.mine?.id))
    const stop = (key: string, label: string, words: string, which: Chat[]) => (
      <Button key={key} plain label={label} onPress={() => go.stop(which)}>
        <Box><Text dimColor size="caption">{words}</Text></Box>
      </Button>
    )
    return (
      <Box key="list-chats" flexDirection="column" gap="xs">
        {head('chat', 'Chats', both(all.reduce((n, x) => n + x.total, 0), all.reduce((n, x) => n + x.usd, 0)), rest('chats', all.length, listing))}
        {isPaged && isPane ? pager('chats', first, all.length, listing) : null}
        {hint([...page].map(({ c, agents }) => ({ key: c.id, more: about(c, agents) })))}
        {groups.map(({ list, rows }) =>
          // Where pages turn, both headings stay on every page, so that each page is as tall as the last.
          rows.length === 0 || (!isPaged && !rows.some(x => page.has(x))) ? null : (
            <Box key={`chats-${list}`} flexDirection="column" gap="xs" {...(list === 'side' && isPane ? { marginTop: 'sm' as const } : {})}>
              {hasSide ? still(`group-${list}`, <Box><Text bold dimColor size="caption">{`${list === 'main' ? 'Main chats' : 'Side chats (/btw)'} · ${rows.length}`}</Text></Box>) : null}
              {rows.filter(x => page.has(x)).map(({ c, total, usd, agents }) =>
                bar({
                  key: c.id, sign: markSvg(c.isWaiting ? 'waiting' : isActive(c) ? 'running' : 'idle'), name: name(c),
                  share: (total / top) * 100, color: INK, figure: amount(total), cost: money(usd),
                  ...(c.host === undefined || c.id === v.mine?.id ? {} : { onPress: () => go.chat(c.host ?? '') }),
                  more: about(c, agents),
                  ...(idle.length === 0 ? {} : { end: idle.includes(c) ? stop(`stop-${c.id}`, `Stop ${name(c)}`, 'Stop', [c]) : null }),
                }),
              )}
            </Box>
          ),
        )}
        {(isPaged && !isPane) || idle.length > 1 ? (
          <Box key="chats-foot" alignItems="center" width="100%">
            <Box flexGrow={1}>{isPaged && !isPane ? pager('chats', first, all.length, listing) : null}</Box>
            {idle.length > 1 ? stop('stop-idle', `Stop all ${idle.length} idle chats`, `Stop all ${idle.length} idle`, idle) : null}
          </Box>
        ) : null}
      </Box>
    )
  }

  /** One bar for each of this chat's subagents, the running ones first. */
  const agents = (v: View, listing: Listing, isDetailed = false): RenderElement => {
    const rows = [...(v.mine?.agents ?? [])].sort(
      (a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt,
    )
    const { size, from, isBrief = false } = listing
    const first = isBrief ? 0 : firstOf(from.agents ?? 0, rows.length, size)
    const shown = rows.slice(first, first + size)
    const isPaged = !isBrief && rows.length > size
    const top = Math.max(1, ...rows.map(a => tokens(spendOf(a))))
    const time = (a: AgentRow) => span((a.endedAt ?? v.now) - a.startedAt)
    const about = (a: AgentRow) => [a.task, `${said[a.status]} · ${time(a)}`, ...(a.status === 'running' ? [how(a)] : [])]
    return (
      <Box key="list-agents" flexDirection="column" gap="xs">
        {head('agents', 'Subagents', both(rows.reduce((n, a) => n + tokens(spendOf(a)), 0), rows.reduce((n, a) => n + spendOf(a).usd, 0)), rest('agents', rows.length, listing))}
        {isPaged && isPane ? pager('agents', first, rows.length, listing) : null}
        {rows.length === 0 ? still('none', <Box><Text dimColor size="caption">None yet</Text></Box>) : null}
        {rows.length === 0 ? null : hint(shown.map(a => ({ key: a.id, more: about(a) })))}
        {shown.map(a =>
          bar({
            key: a.id, sign: markSvg(a.status), name: a.task, share: (tokens(spendOf(a)) / top) * 100, color: INK, figure: amount(tokens(spendOf(a))), cost: money(spendOf(a).usd), onPress: go.agents,
            more: about(a),
            // Every line has one, or the panel would shift whenever a subagent ends.
            ...(isDetailed ? { under: a.status === 'running' ? how(a) : `${said[a.status]} · ${time(a)}` } : {}),
          }),
        )}
        {isPaged && !isPane ? pager('agents', first, rows.length, listing) : null}
      </Box>
    )
  }

  return { bar, head, pager, kindsOf, chats, agents }
}
