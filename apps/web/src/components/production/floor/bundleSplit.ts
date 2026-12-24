/*
 * Cut pieces tied into bundles (24 Dec 2026, the owner: "as standard garment practice"): each size's good pieces
 * go into bundles of the standard quantity, the last one smaller (25 at 10 is 10 + 10 + 5). Where the cutter tied
 * them differently, a size's bundles are typed by hand as "12+13", "10, 10, 5" or "10 10 5".
 */

/** Good pieces in bundles of `per`, the last one smaller: 25 at 10 → 10, 10, 5. */
export function standardSplit(good: number, per: number): number[] {
  if (good <= 0) return []
  if (!(per > 0)) return [good]
  const out: number[] = []
  for (let left = good; left > 0; left -= per) out.push(Math.min(per, left))
  return out
}

/** "10 + 10 + 5". */
export const splitText = (qtys: number[]) => qtys.join(' + ')

/** Bundles typed by hand: the pieces in each, or why they do not add up to the good pieces. */
export function bundlesOf(text: string, good: number): { qtys: number[]; error: string | null } {
  const parts = text.trim().split(/[\s+,]+/).filter(Boolean)
  if (!parts.length || parts.some((p) => !/^\d+$/.test(p) || Number(p) <= 0)) return { qtys: [], error: 'Type each bundle as a number, e.g. 12+13' }
  const qtys = parts.map(Number)
  const sum = qtys.reduce((s, q) => s + q, 0)
  if (good <= 0) return { qtys: [], error: 'No good pieces to bundle' }
  if (sum !== good) return { qtys, error: `${sum} in bundles, but ${good} good pieces` }
  return { qtys, error: null }
}

/** A size's bundles: as changed by hand when they were (`typed`), else the standard split. */
export function sizeBundles(good: number, per: number, typed: string | undefined): { qtys: number[]; error: string | null; changed: boolean } {
  if (typed === undefined || good <= 0) return { qtys: standardSplit(good, per), error: null, changed: false }
  return { ...bundlesOf(typed, good), changed: true }
}
