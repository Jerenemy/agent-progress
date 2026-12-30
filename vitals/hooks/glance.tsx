import type { ElementTable, RenderElement } from 'claude-code'

import type { AgentRow, Chat, View } from '../types'
import { markSvg } from './meter'
import { stillOf } from './still'
import { count, span } from './track'

const INK = { done: 'success', failed: 'error', stopped: 'inactive' } as const
const ENDED = { done: 'Done', failed: 'Failed', stopped: 'Stopped' } as const

/** The running ones come first, so what is left out has ended or is one of very many. */
const MOST = 12

/** The newest group of this chat's subagents. It stays after it has finished, until the next one starts. */
export const newest = (c: Chat | null): AgentRow[] => {
  const rank = (a: AgentRow) => (a.status === 'running' ? 0 : 1)
  return (c?.agents ?? [])
    .filter(a => a.batch === c?.batch)
    .sort((a, b) => rank(a) - rank(b) || (b.endedAt ?? 0) - (a.endedAt ?? 0) || a.startedAt - b.startedAt)
}

export function summary(rows: AgentRow[]): { state: AgentRow['status'] | 'none'; title: string; aside: string } {
  if (rows.length === 0) return { state: 'none', title: 'No subagents running', aside: '' }
  const live = rows.filter(a => a.status === 'running').length
  const missed = rows.filter(a => a.status === 'failed' || a.status === 'stopped').length
  if (live > 0) return { state: 'running', title: `${live} running`, aside: rows.length === live ? '' : `${rows.length - live} of ${rows.length} ended` }
  const took = span(Math.max(...rows.map(a => a.endedAt ?? a.startedAt)) - Math.min(...rows.map(a => a.startedAt)))
  if (missed > 0) return { state: 'failed', title: `${missed} of ${count(rows.length, 'subagent')} did not finish`, aside: took }

  return { state: 'done', title: rows.length === 1 ? 'Finished' : `All ${rows.length} finished`, aside: took }
}

/** `isSteady`: one line for each, whatever it does, so that what stands below never shifts. */
export type Glance = { isOpen: boolean; flip: () => Promise<void>; isSteady?: boolean; isDesktop?: boolean }

/** This chat's subagents and nothing else: the head of the panel, and all there is of it once made small. */
export function glance({ Box, Button, Svg, Text }: Pick<ElementTable<'desktop'>, 'Box' | 'Button' | 'Svg' | 'Text'>, v: View, { isOpen, flip, isSteady = false, isDesktop = false }: Glance): RenderElement {
  const still = stillOf({ Button }, isDesktop)
  const rows = newest(v.mine)
  const { state, title, aside } = summary(rows)
  const mark = (status: AgentRow['status']) => (
    <Box flexShrink={0}><Svg source={markSvg(status)} alt={status} width={14} height={14} /></Box>
  )

  return (
    <Box flexDirection="column" gap="xs" width="100%">
      {still('glance', <Box alignItems="center" gap="xs" width="100%">
        {state === 'none' || state === 'running' ? null : mark(state)}
        <Box flexGrow={1} width={1}>
          {state === 'none' ? <Text dimColor>{title}</Text>
            : state === 'running' ? <Text bold wrap="truncate-end">{title}</Text>
              : <Text bold wrap="truncate-end" color={INK[state === 'stopped' ? 'failed' : state]}>{title}</Text>}
        </Box>
        {aside === '' ? null : <Box flexShrink={0}><Text dimColor tabular>{aside}</Text></Box>}
      </Box>)}
      {rows.slice(0, isOpen ? rows.length : MOST).map(a => still(`glance-${a.id}`,
        <Box flexDirection="column" width="100%">
          <Box alignItems="center" gap="xs" width="100%">
            {mark(a.status)}
            <Box flexGrow={1} width={1}><Text wrap="truncate-end" dimColor={a.status !== 'running'}>{a.task}</Text></Box>
            <Box flexShrink={0}>
              <Text dimColor tabular>{a.status === 'running' ? span(v.now - a.startedAt) : ENDED[a.status]}</Text>
            </Box>
          </Box>
          {a.status === 'running' && !isSteady ? (
            <Box paddingLeft={2}><Text dimColor size="caption" wrap="truncate-end">{a.doing ?? 'Working'}</Text></Box>
          ) : null}
        </Box>,
      ))}
      {rows.length > MOST ? (
        <Button key="more-glance" plain label={isOpen ? 'Show fewer' : `Show all ${rows.length}`} onPress={flip}>
          <Box><Text dimColor size="caption">{isOpen ? 'Show fewer' : `and ${rows.length - MOST} more`}</Text></Box>
        </Button>
      ) : null}
    </Box>
  )
}
