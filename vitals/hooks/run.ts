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
export const VERSION = '0.21.2'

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

/**
 * A write that is refused is tried again. Nothing can be written while the app has something
 * drawn, and a timer may come due right then; and all chats share one store, which only one
 * can write to at a time.
 */
export async function patiently<T>($: EngineInterface, write: () => Promise<T>): Promise<T> {
  for (const wait of [30, 100, 300, 1000]) {
    try {
      return await write()
    } catch (error) {
      $.ui.log(`vitals, trying again: ${String(error)}`, { to: 'debug' })
      // Not all chats at the same moment again.
      await $.clock.sleep(wait + Math.floor(Math.random() * wait))
    }
  }

  return write()
}

/** A Mac too busy to answer is asked less and less often, and only this many failures in a row, some four minutes, are worth telling. */
const TELL_AFTER = 5
const FIRST_WAIT_MS = 15_000
const LONGEST_WAIT_MS = 120_000
/** No command here may run this long: the Mac was asleep, and nothing is wrong. */
const ASLEEP_MS = 180_000
const missed = new Map<string, { times: number; until: number }>()

export async function attempt($: EngineInterface, what: string, work: () => Promise<void>) {
  const began = await $.clock.now()
  const before = missed.get(what)
  // Should the clock be set back, the wait must not last for good.
  if (before !== undefined && began < before.until && before.until - began <= LONGEST_WAIT_MS) return
  try {
    await work()
    missed.delete(what)
    if (before !== undefined) await record($, `${what}: working again after ${before.times} failed`)
  } catch (error) {
    const now = await $.clock.now()
    const took = now - began
    if (took > ASLEEP_MS) {
      await record($, `${what}: cut off by sleep, after ${Math.round(took / 1000)} s`)
      return
    }
    const times = (before?.times ?? 0) + 1
    missed.set(what, { times, until: now + Math.min(FIRST_WAIT_MS * 2 ** (times - 1), LONGEST_WAIT_MS) })
    await record($, `${what}: failure ${times} in a row, after ${took} ms: ${String(error)}`, true)
    if (times >= TELL_AFTER) complain($, `${what} (details in ~/.claude/vitals.log)`, error)
    else $.ui.log(`${what}: ${String(error)}`, { to: 'debug' })
  }
}
