import type { App, Check, Disk, Health, Sample } from '../types'
import { ago, gb, label } from './health'
import { REST, SHADES } from './meter'
import type { Kind } from './meter'

export type Part = { name: string; figure: string; share: number; color: string }
export type Usage = {
  title: string
  figure: string
  check: Check
  /** A plain sentence, where there is something worth saying. */
  note: string
  parts: Part[]
  /** Percents for the bar, fitted to what is in use; empty where a bar would say nothing. */
  bar: { share: number; color: string }[]
}

const DISK_MAX_AGE = 12 * 3600_000
export const isOld = (disk: Disk | null, now: number) => disk === null || Math.abs(now - disk.at) > DISK_MAX_AGE

/** Folders that tend to be large. None is one macOS would ask permission for. */
export const DISK_SCRIPT = `size() { name=$1; shift; kb=$(/usr/bin/perl -e 'alarm 240; exec @ARGV' /usr/bin/nice -n 19 /usr/bin/du -skxc "$@" 2>/dev/null | /usr/bin/tail -1 | /usr/bin/cut -f1); echo "$name|\${kb:-0}"; }
( size "Xcode and simulators" "$HOME/Library/Developer" /Library/Developer; size "Homebrew" /opt/homebrew /usr/local ) &
( size "Your Developer folder" "$HOME/Developer"; size "Apps" /Applications; size "Caches" "$HOME/Library/Caches" "$HOME/.cache" "$HOME/.npm"; size "Ollama models" "$HOME/.ollama" ) &
wait`

export const parseDisk = (out: string, at: number): Disk => ({
  at,
  parts: out
    .split('\n')
    .map(l => l.split('|'))
    .map(([name = '', kb = '0']) => ({ name, bytes: Number(kb) * 1024 }))
    .filter(p => p.bytes >= 1024 ** 3)
    .sort((a, b) => b.bytes - a.bytes),
})

type Item = { name: string; figure: string; share: number }

function fitted(items: Item[], hue: keyof typeof SHADES, used: number, rest: (share: number) => string) {
  const parts: Part[] = items
    .filter(i => i.share >= 0.5)
    .slice(0, 4)
    .map((i, n) => ({ ...i, color: SHADES[hue][n] ?? REST }))
  const sum = parts.reduce((n, p) => n + p.share, 0)
  // Apps are counted apart from the total, and memory moved to disk still counts as
  // theirs, so they can come to more than is in use: the bar is fitted to it.
  const fit = sum > used ? used / sum : 1
  const over = used - sum
  const bar = [...parts.map(p => ({ share: p.share * fit, color: p.color })), { share: Math.max(0, over), color: REST }]
  if (over > 1) parts.push({ name: 'Everything else', figure: rest(over), share: over, color: REST })

  return { parts, bar: bar.filter(b => b.share > 0.2) }
}

// A process named like com.apple.Thing says nothing to a person.
const named = (a: App) => (/^com\./.test(a.top) ? a.name : label(a))

/** What is behind one of the four meters, ready to draw. */
export function usage(kind: Kind, s: Sample, h: Health, disk: Disk | null, now: number): Usage {
  const percent = (n: number) => `${Math.round(n)}%`
  const busy = s.byCpu.map(a => ({ name: named(a), figure: percent(a.cpu / s.cores), share: a.cpu / s.cores }))
  if (kind === 'cpu') {
    return { title: 'CPU', figure: `${percent(s.cpu)} in use`, check: h.cpu, note: h.cpu.detail, ...fitted(busy, 'cpu', h.cpu.used, percent) }
  }
  if (kind === 'heat') {
    const { parts } = fitted(busy, 'cpu', 0, percent)
    const cause = parts.length > 0 ? ' Working hardest right now:' : ''
    return {
      title: 'Heat',
      figure: s.batteryC === null ? '' : `battery ${Math.round(s.batteryC)}°C`,
      check: h.heat,
      note: `${s.heat === null ? 'macOS gave no heat reading.' : h.heat.detail || 'Cool enough to run at full speed.'}${cause}`,
      parts,
      bar: [],
    }
  }
  if (kind === 'memory') {
    const items = s.byMem.map(a => ({ name: named(a), figure: gb(a.mem), share: (a.mem / s.memTotal) * 100 }))
    return {
      title: 'Memory', figure: `${gb(s.memUsed)} of ${gb(s.memTotal)}`, check: h.memory, note: h.memory.detail,
      ...fitted(items, 'memory', h.memory.used, n => gb((n / 100) * s.memTotal)),
    }
  }
  const items = (disk?.parts ?? []).map(p => ({ name: p.name, figure: gb(p.bytes), share: (p.bytes / s.diskTotal) * 100 }))
  return {
    title: 'Storage',
    figure: `${gb(s.diskFree)} free of ${gb(s.diskTotal)}`,
    check: h.storage,
    note:
      disk === null
        ? 'Measuring your largest folders. The first time takes a minute or two.'
        : isOld(disk, now) ? `Folder sizes are from ${ago(Math.abs(now - disk.at) / 1000)} ago. Measuring again.` : '',
    ...(disk === null ? { parts: [], bar: [{ share: h.storage.used, color: REST }] } : fitted(items, 'disk', h.storage.used, n => gb((n / 100) * s.diskTotal))),
  }
}
