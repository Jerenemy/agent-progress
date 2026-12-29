// Dollars for a million tokens, from platform.claude.com/docs/en/about-claude/pricing
// on 27 December 2026: input, output, and a cache read as a share of input. Writing to
// the cache costs 1.25 times input for five minutes and twice input for an hour.
const PRICES: [RegExp, number, number, number][] = [
  [/^claude-(fable|mythos)-5-2/, 8, 40, 0.025],
  [/^claude-(fable|mythos)-5-1/, 10, 50, 0.025],
  [/^claude-(fable|mythos)-5(-2\d{7})?$/, 10, 50, 0.1],
  [/^claude-opus-5-[56]/, 4, 20, 0.05],
  [/^claude-opus-(5(-2\d{7})?$|4-[5678])/, 5, 25, 0.1],
  [/^claude-opus-4/, 15, 75, 0.1],
  [/^claude-sonnet-5-[56]/, 2, 10, 0.05],
  [/^claude-sonnet-5(-2\d{7})?$/, 2, 10, 0.1],
  [/^claude-sonnet-4/, 3, 15, 0.1],
  [/^claude-haiku-5-5/, 0.1, 0.5, 0.1],
  [/^claude-haiku-4-5/, 1, 5, 0.1],
]
const SEARCH = 0.01

export type Use = { model: string; isFast: boolean; isLong: boolean; input: number; output: number; read: number; write5: number; write60: number; searches: number }

/** What it costs at API prices; NaN for a model this list does not know, never a guess. */
export function priceOf(u: Use): number {
  const all = u.input + u.output + u.read + u.write5 + u.write60
  if (all === 0) return 0
  const found = PRICES.find(([model]) => model.test(u.model))
  if (found === undefined) return NaN
  const [, input, output, read] = found
  // Haiku 5.5 alone asks five times as much for a prompt over 100,000 tokens.
  const times = (u.isFast ? 2 : 1) * (u.isLong && u.model.startsWith('claude-haiku-5-5') ? 5 : 1)
  const tokens = (u.input + u.read * read + u.write5 * 1.25 + u.write60 * 2) * input + u.output * output

  return (tokens * times) / 1e6 + u.searches * SEARCH
}
