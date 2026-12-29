import type { EngineInterface } from 'claude-code'

import type { Chat } from '../types'
import { run } from './run'
import { count, running } from './track'

/**
 * Ends the Claude Code process of each chat named, as the app itself does when memory
 * runs short. The chat stays in the sidebar and starts again at its next message.
 *
 * Each is looked at again first: the list on screen is a few seconds old. An interrupt
 * lets it exit cleanly; the app reports any other signal as a crash.
 */
export const STOP_SCRIPT = `
cd "$1" || exit 1
shift
for pair in "$@"; do
  pid=\${pair%%:*}
  id=\${pair#*:}
  case $pid in ''|0|1|*[!0-9]*) continue;; esac
  j=$(cat "sessions/$pid.json" 2>/dev/null) || continue
  j=\${j// /}
  case $j in *"\\"sessionId\\":\\"$id\\""*) ;; *) continue;; esac
  case $(ps -o command= -p "$pid") in *claude*) ;; *) continue;; esac
  case $j in *'"status":"idle"'*) ;; *) echo busy; continue;; esac
  if pgrep -P "$pid" -f shell-snapshots >/dev/null; then echo busy; continue; fi
  kill -INT "$pid" && echo stopped
done
`

/** Idle, not this chat, and the app's own: one in a terminal would not come back by itself. */
export const canStop = (c: Chat, here: string | undefined) =>
  c.id !== here && c.host !== undefined && c.pid !== undefined && !c.isWorking && !c.isWaiting && running(c).length === 0

/** What came of it, in one line. */
export function outcome(out: string, asked: number): string {
  const lines = out.split('\n')
  const stopped = lines.filter(l => l === 'stopped').length
  const busy = lines.filter(l => l === 'busy').length
  const left = busy === 0 ? '' : `${count(busy, 'chat')} still had work running, so left alone.`
  if (stopped === 0) return left || (asked === 1 ? 'That chat had already stopped.' : 'Those chats had already stopped.')

  return `Stopped ${count(stopped, 'idle chat')}. ${stopped === 1 ? 'It starts' : 'They start'} again when you send a message.${left === '' ? '' : ` ${left}`}`
}

export async function stopChats($: EngineInterface, chats: Chat[]) {
  const home = (await $.session.info()).transcriptPath.split('/projects/')[0] ?? ''
  const ran = await run($, ['/bin/bash', '-c', STOP_SCRIPT, 'bash', home, ...chats.map(c => `${c.pid}:${c.id}`)], 20_000)
  $.ui.toast(ran.exitCode === 0 ? outcome(ran.stdout, chats.length) : 'Could not stop that.')
}
