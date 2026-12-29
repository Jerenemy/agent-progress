import type { ElementTable, RenderElement } from 'claude-code'

import type { AgentRow, Chat, From, List, View } from '../types'
import { chatState, how } from './agents'
import { isSide, plainTitle } from './chats'
import { FILL_WIDTH, SHADES, dotSvg, iconSvg, lineSvg, markSvg, stackSvg } from './meter'
import type { Mark } from './meter'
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
export type Place = { isPane?: boolean }

/** `most`: how many lines each list shows at once; all of them where it says nothing. */
type Listing = { most?: From; from?: From; move?: (list: List, by: number) => Promise<void>; isDetailed?: boolean }
const LISTS: Record<List, string> = { agents: 'subagents', main: 'main chats', side: 'side chats' }

/** Where a window of `most` rows starts, kept within the list. */
export const firstRow = (from: number, length: number, most: number) => Math.max(0, Math.min(from, length - most))

/** Every list in the mod is these same lines: a sign, a name, a bar and a figure. */
export function graphs({ Box, Button, Svg, Text }: Pick<ElementTable<'desktop'>, 'Box' | 'Button' | 'Svg' | 'Text'>, go: Go, { isPane = false }: Place = {}) {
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
    const pressable = onPress === undefined ? line : <Button key={`go-${key}`} plain label={name} onPress={onPress}>{line}</Button>
    const hover = isPane && more.length > 0 ? { hover: speaks(key) } : {}
    if (end === undefined) return <Box key={`line-${key}`} flexDirection="column" {...hover}>{pressable}</Box>

    return (
      <Box key={`line-${key}`} alignItems="center" gap="xs" {...hover}>
        <Box flexDirection="column" flexGrow={1} width={1}>{pressable}</Box>
        <Box flexShrink={0} width="8%" justifyContent="flex-end">{end}</Box>
      </Box>
    )
  }

  const head = (mark: Mark, title: string, figure: string): RenderElement => (
    <Box key={`head-${title}`} alignItems="center" gap="xs">
      <Box flexShrink={0}><Svg source={iconSvg(mark)} alt="" width={18} height={18} /></Box>
      <Box flexGrow={1} width={1}><Text bold wrap="truncate-end">{title}</Text></Box>
      <Box flexShrink={0}><Text bold tabular>{figure}</Text></Box>
    </Box>
  )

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
          <Svg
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
          </Box>
        </Box>
      </Box>
    )
  }

  /** Which lines of a longer list are on screen, and the arrows that move it. */
  const mover = (list: List, start: number, most: number, length: number, move: Listing['move']): RenderElement | null =>
    length <= most || move === undefined ? null : (
      <Box key={`scroll-${list}`} alignItems="center" gap="md">
        <Box flexGrow={1} width={1}><Text dimColor size="caption" tabular>{`${start + 1}–${start + most} of ${length}`}</Text></Box>
        {([['up', 'expand', -most, start > 0], ['down', 'collapse', most, start + most < length]] as const).map(([way, icon, by, canMove]) => (
          <Button key={`${list}-${way}`} plain label={`Scroll ${LISTS[list]} ${way}`} onPress={() => move(list, by)}>
            <Svg source={iconSvg(icon, 'ok', canMove ? 1 : 0.3)} alt="" width={18} height={18} />
          </Button>
        ))}
      </Box>
    )

  /** One bar a chat, the busy ones first; side chats (/btw) under a heading of their own. */
  const chats = (v: View, { most = {}, from = {}, move }: Listing): RenderElement => {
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
      const rows = all.filter(x => isSide(x.c) === (list === 'side'))
      const size = most[list] ?? Infinity
      const start = firstRow(from[list] ?? 0, rows.length, size)

      return { list, rows, size, start, shown: rows.slice(start, start + size) }
    })
    const hasSide = groups.some(g => g.list === 'side' && g.rows.length > 0)
    const idle = v.chats.filter(c => canStop(c, v.mine?.id))
    const stop = (key: string, label: string, words: string, which: Chat[]) => (
      <Button key={key} plain label={label} onPress={() => go.stop(which)}>
        <Box><Text dimColor size="caption">{words}</Text></Box>
      </Button>
    )
    return (
      <Box key="list-chats" flexDirection="column" gap="xs">
        {head('chat', 'Chats', both(all.reduce((n, x) => n + x.total, 0), all.reduce((n, x) => n + x.usd, 0)))}
        {hint(groups.flatMap(g => g.shown).map(({ c, agents }) => ({ key: c.id, more: about(c, agents) })))}
        {groups.map(({ list, rows, size, start, shown }) =>
          rows.length === 0 ? null : (
            <Box key={`chats-${list}`} flexDirection="column" gap="xs" {...(list === 'side' ? { marginTop: 'sm' as const } : {})}>
              {hasSide ? <Text bold dimColor size="caption">{`${list === 'main' ? 'Main chats' : 'Side chats (/btw)'} · ${rows.length}`}</Text> : null}
              {shown.map(({ c, total, usd, agents }) =>
                bar({
                  key: c.id, sign: markSvg(c.isWaiting ? 'waiting' : isActive(c) ? 'running' : 'idle'), name: name(c),
                  share: (total / top) * 100, color: INK, figure: amount(total), cost: money(usd),
                  ...(c.host === undefined || c.id === v.mine?.id ? {} : { onPress: () => go.chat(c.host ?? '') }),
                  more: about(c, agents),
                  ...(idle.length === 0 ? {} : { end: idle.includes(c) ? stop(`stop-${c.id}`, `Stop ${name(c)}`, 'Stop', [c]) : null }),
                }),
              )}
              {mover(list, start, size, rows.length, move)}
            </Box>
          ),
        )}
        {idle.length > 1 ? (
          <Box justifyContent="flex-end">{stop('stop-idle', `Stop all ${idle.length} idle chats`, `Stop all ${idle.length} idle`, idle)}</Box>
        ) : null}
      </Box>
    )
  }

  /** One bar for each of this chat's subagents, the running ones first. With `most`, a window over all of them. */
  const agents = (v: View, { most = {}, from = {}, move, isDetailed = false }: Listing): RenderElement => {
    const rows = [...(v.mine?.agents ?? [])].sort(
      (a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt,
    )
    const size = most.agents ?? Infinity
    const start = firstRow(from.agents ?? 0, rows.length, size)
    const window = rows.slice(start, start + size)
    const top = Math.max(1, ...rows.map(a => tokens(spendOf(a))))
    const time = (a: AgentRow) => span((a.endedAt ?? v.now) - a.startedAt)
    const about = (a: AgentRow) => [a.task, `${said[a.status]} · ${time(a)}`, ...(a.status === 'running' ? [how(a)] : [])]
    return (
      <Box key="list-agents" flexDirection="column" gap="xs">
        {head('agents', 'Subagents', both(rows.reduce((n, a) => n + tokens(spendOf(a)), 0), rows.reduce((n, a) => n + spendOf(a).usd, 0)))}
        {rows.length === 0 ? <Text dimColor size="caption">None yet</Text> : null}
        {rows.length === 0 ? null : hint(window.map(a => ({ key: a.id, more: about(a) })))}
        {window.map(a =>
          bar({
            key: a.id, sign: markSvg(a.status), name: a.task, share: (tokens(spendOf(a)) / top) * 100, color: INK, figure: amount(tokens(spendOf(a))), cost: money(spendOf(a).usd), onPress: go.agents,
            more: about(a),
            ...(isDetailed && a.status === 'running' ? { under: how(a) } : {}),
          }),
        )}
        {mover('agents', start, size, rows.length, move)}
      </Box>
    )
  }

  return { bar, head, kindsOf, chats, agents }
}
