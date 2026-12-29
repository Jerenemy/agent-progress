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

/** A busy Mac can stall one reading, and the next look puts it right: only this many failures in a row are worth telling. */
const TELL_AFTER = 3
const missed = new Map<string, number>()

export async function attempt($: EngineInterface, what: string, work: () => Promise<void>) {
  try {
    await work()
    missed.delete(what)
  } catch (error) {
    const times = (missed.get(what) ?? 0) + 1
    missed.set(what, times)
    if (times >= TELL_AFTER) complain($, what, error)
    else $.ui.log(`${what}: ${String(error)}`, { to: 'debug' })
  }
}
