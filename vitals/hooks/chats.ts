import type { AgentRow, Chat } from '../types'
import { newChat } from './track'

/**
 * Claude Code's own record of every live chat, and of each subagent that has not
 * finished. Nothing here depends on what the other chats have loaded: a chat in
 * the middle of a long turn may be running an old version of this mod, or none.
 *
 * It notes when it began and ended, and where it was if it is stopped, in a
 * small file of this chat's: the log of a stalled look tells it.
 */
export const CHATS_SCRIPT = `
trace="\${TMPDIR:-/tmp}/vitals-look-$2"
step='opening the folder'
printf 'began' >"$trace"
trap 'printf ", stopped after %ss while %s" "$SECONDS" "$step" >>"$trace"; exit 1' TERM
cd "$1" || exit 1
for f in sessions/*.json; do
  step="reading $f"
  [ -f "$f" ] || continue
  pid=\${f##*/}
  kill -0 "\${pid%.json}" 2>/dev/null || continue
  j=$(<"$f")
  j=\${j//[$'\\n\\t']/ }
  id=\${j#*'"sessionId"'}
  id=\${id#*'"'}
  id=\${id%%'"'*}
  [ -n "$id" ] || continue
  printf 'C\\t%s\\n' "$j"
  step="looking for subagents of $f"
  for m in projects/*/"$id"/subagents/*.meta.json; do
    [ -f "$m" ] || continue
    k=$(<"$m")
    case $k in *'"finished":true'*|*'"finished": true'*) continue;; esac
    log="\${m%.meta.json}.jsonl"
    [ -f "$log" ] || continue
    a=\${m##*/}
    printf 'A\\t%s\\t%s\\t%s\\n' "\${a%.meta.json}" "$(stat -f '%B %m' "$log")" "\${k//[$'\\n\\t']/ }"
  done
done
printf ', ended after %ss' "$SECONDS" >>"$trace"
`

/** A subagent silent for this long ended without saying so. */
const SILENT_MS = 15 * 60_000

const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 }

/** Every open chat, with the subagents it has at work. */
export function parseChats(out: string, now: number): Chat[] {
  const chats: Chat[] = []
  for (const line of out.split('\n')) {
    const [kind, ...rest] = line.split('\t')
    try {
      if (kind === 'C') {
        const c = JSON.parse(rest[0] ?? '') as { sessionId: string; name?: string; cwd?: string; status?: string; hostSessionId?: string; pid?: number }
        chats.push({
          ...newChat(c.sessionId),
          title: c.name ?? c.cwd?.split('/').pop() ?? '',
          isWorking: c.status === 'busy',
          isWaiting: c.status === 'waiting',
          ...(/^local_[A-Za-z0-9-]{1,64}$/.test(c.hostSessionId ?? '') ? { host: c.hostSessionId } : {}),
          ...(typeof c.pid === 'number' ? { pid: c.pid } : {}),
        })
      } else if (kind === 'A') {
        const [id = '', times = '', json = ''] = rest
        const [born = 0, wrote = 0] = times.split(' ').map(t => Number(t) * 1000)
        if (now - wrote > SILENT_MS) continue
        const a = JSON.parse(json) as { agentType?: string; description?: string; pickedEffortModel?: string }
        const row: AgentRow = {
          id, type: a.agentType ?? '', task: a.description ?? 'Subagent', status: 'running', startedAt: born, batch: 1, base: ZERO, raw: ZERO,
          ...(a.pickedEffortModel === undefined ? {} : { model: a.pickedEffortModel }),
        }
        chats.at(-1)?.agents.push(row)
      }
    } catch {
      // A file caught half written is whole again at the next look.
    }
  }

  return chats
}

/** A side chat, opened with /btw: the app names each one so. Its own mark for them sits in files too large to read at every look. */
export const isSide = (c: Chat) => /^btw:/i.test(c.title)
/** Its name without the mark, for where a heading already says what it is. */
export const plainTitle = (c: Chat) => c.title.replace(/^btw:\s*/i, '') || 'Untitled chat'

const base = (path: unknown) => String(path ?? '').split('/').pop() ?? ''
const short = (text: string) => (text.length > 70 ? `${text.slice(0, 69)}…` : text)

/** What a tool call amounts to, in a few plain words. */
export function doing(tool: string, input: Record<string, unknown>): string {
  const said = (words: string) => short(words.replace(/\s+/g, ' ').trim())
  switch (tool) {
    case 'Read': return said(`Reading ${base(input.file_path)}`)
    case 'Edit': case 'Write': return said(`Editing ${base(input.file_path)}`)
    case 'NotebookEdit': return said(`Editing ${base(input.notebook_path)}`)
    case 'Bash': return said(typeof input.description === 'string' ? input.description : 'Running a command')
    case 'Grep': return said(`Searching for "${String(input.pattern)}"`)
    case 'Glob': return said(`Finding files like ${String(input.pattern)}`)
    case 'WebSearch': return said(`Searching the web for "${String(input.query)}"`)
    case 'WebFetch': return said(`Reading ${String(input.url).replace(/^https?:\/\/(www\.)?/, '').split(/[/?#]/)[0]}`)
    case 'Agent': return 'Starting a subagent'
    default: return said(`Using ${(tool.split('__').pop() ?? tool).replaceAll('_', ' ')}`)
  }
}

/** "claude-haiku-5-5" as people say it: "Haiku". */
export function modelName(model: string | undefined): string {
  const name = /(opus|sonnet|haiku|fable)/.exec(model ?? '')?.[1]

  return name === undefined ? '' : `${name[0]?.toUpperCase()}${name.slice(1)}`
}
