import type { EngineInterface } from 'claude-code'

/**
 * Runs a command from the root folder. Left out, the folder is the chat's own,
 * and once that is renamed or deleted nothing can start in it: every reading
 * would fail with a misleading "no such file" about the command itself.
 */
export function run($: EngineInterface, argv: readonly string[], timeoutMs: number) {
  return $.process.run(argv, { cwd: '/', timeoutMs })
}

const told = new Set<string>()

/** Says what went wrong in the chat once; the readings repeat every few seconds, so the rest goes to the debug log. */
export function complain($: EngineInterface, what: string, error: unknown) {
  const line = `${what}: ${String(error)}`
  if (told.has(line)) return $.ui.log(line, { to: 'debug' })
  told.add(line)

  return $.ui.log(line)
}

/** The version this code is, not the one on disk: a chat keeps what it loaded until it is reloaded. Raise it with plugin.json. */
export const VERSION = '0.21.1'

/**
 * Adds a line to ~/.claude/vitals.log. For a failure it adds how far the look at
 * the chats got, and what the Mac was busy with. A long log loses its older half.
 */
export const LOG_SCRIPT = `
log="$1/vitals.log"
line="$(date '+%Y-%m-%d %H:%M:%S')  $3  chat \${2%%-*}  $4"
if [ "$5" = failed ]; then
  look=$(cat "\${TMPDIR:-/tmp}/vitals-look-$2" 2>/dev/null)
  busy=$(ps -Aco pcpu=,comm= -r | head -4 | awk '{ p = $1; $1 = ""; printf "%s%s %s%%", (NR > 1 ? "," : ""), $0, p }')
  line="$line | script: \${look:-left no trace} | load:$(uptime | sed 's/.*averages*://') | busiest:$busy"
fi
printf '%s\\n' "$line" >>"$log"
if [ "$(wc -l <"$log")" -gt 2000 ]; then tail -n 1000 "$log" >"$log.$$" && mv "$log.$$" "$log"; fi
`

/** Never fails itself: a log that cannot be written must not stop a reading. */
export async function record($: EngineInterface, text: string, isFailure = false) {
  try {
    const home = (await $.session.info()).transcriptPath.split('/projects/')[0] ?? ''
    const line = text.replace(/\s+/g, ' ').slice(0, 20_000)
    await run($, ['/bin/bash', '-c', LOG_SCRIPT, 'bash', home, await $.session.id(), VERSION, line, isFailure ? 'failed' : ''], 5000)
  } catch (error) {
    $.ui.log(`vitals log: ${String(error)}`, { to: 'debug' })
  }
}

/** Nothing can be written while the app has something drawn, and a timer may come due right then: such a write is tried again. */
export async function patiently<T>($: EngineInterface, write: () => Promise<T>): Promise<T> {
  for (const wait of [30, 100, 300, 1000]) {
    try {
      return await write()
    } catch (error) {
      $.ui.log(`vitals, trying again: ${String(error)}`, { to: 'debug' })
      await $.clock.sleep(wait)
    }
  }

  return write()
}

/** A busy Mac can stall one reading, and the next look puts it right: only this many failures in a row are worth telling. */
const TELL_AFTER = 3
const missed = new Map<string, number>()

export async function attempt($: EngineInterface, what: string, work: () => Promise<void>) {
  const began = await $.clock.now()
  try {
    await work()
    const times = missed.get(what)
    missed.delete(what)
    if (times !== undefined) await record($, `${what}: working again after ${times} failed`)
  } catch (error) {
    const times = (missed.get(what) ?? 0) + 1
    missed.set(what, times)
    const took = (await $.clock.now()) - began
    await record($, `${what}: failure ${times} in a row, after ${took} ms: ${String(error)}`, true)
    if (times >= TELL_AFTER) complain($, `${what} (details in ~/.claude/vitals.log)`, error)
    else $.ui.log(`${what}: ${String(error)}`, { to: 'debug' })
  }
}
