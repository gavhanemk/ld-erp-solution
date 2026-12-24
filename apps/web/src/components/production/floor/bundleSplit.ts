/*
 * Cut pieces tied into bundles (24 Dec 2026, the owner: "as standard garment practice"): each size's good pieces
 * go into bundles of the standard quantity, the last one smaller (25 at 10 is 10 + 10 + 5). A last bundle of a few
 * pieces joins the one before it (23 at 10 is 10 + 13), the limit a setting. Where the cutter tied them
 * differently, a size's bundles are typed by hand as whole numbers with + between them: "12 + 13".
 */

/**
 * Good pieces in bundles of `per`, the last one smaller: 25 at 10 → 10, 10, 5. A last bundle of `small` pieces or
 * fewer is added to the one before it (23 at 10 → 10, 13), unless `small` is half a bundle or more — then it
 * would make one bundle too big. The server splits the same way (cutting.service bundleSplit).
 */
export function standardSplit(good: number, per: number, small = 0): number[] {
  if (good <= 0) return []
  if (!(per > 0)) return [good]
  const out: number[] = []
  for (let left = good; left > 0; left -= per) out.push(Math.min(per, left))
  if (out.length > 1 && small > 0 && small < per / 2 && out[out.length - 1] <= small) {
    const last = out.pop()!
    out[out.length - 1] += last
  }
  return out
}

/** "10 + 10 + 5". */
export const splitText = (qtys: number[]) => qtys.join(' + ')

/** Bundles typed by hand: the pieces in each, or why they cannot be saved. */
export function bundlesOf(text: string, good: number): { qtys: number[]; error: string | null } {
  // Whole numbers above nought, with + between them (spaces are fine).
  if (!/^\s*\d+(\s*\+\s*\d+)*\s*$/.test(text)) return { qtys: [], error: 'Use whole numbers with + between them, e.g. 10 + 10 + 5.' }
  const qtys = text.split('+').map((p) => Number(p.trim()))
  if (qtys.some((q) => q <= 0)) return { qtys: [], error: 'Each bundle needs at least 1 piece.' }
  const sum = qtys.reduce((s, q) => s + q, 0)
  if (good <= 0) return { qtys: [], error: 'No good pieces to bundle.' }
  if (sum !== good) return { qtys, error: `Bundles add up to ${sum}, good pieces are ${good}.` }
  return { qtys, error: null }
}

/**
 * A size's bundles: as changed by hand when they were (`typed`), else split by the pieces per bundle. With no pieces
 * per bundle entered (the owner, 24 Dec 2026: "keep it empty") there are none until one is, or the size is typed.
 */
export function sizeBundles(good: number, per: number, typed: string | undefined, small = 0): { qtys: number[]; error: string | null; changed: boolean } {
  if (typed === undefined || good <= 0) return { qtys: per > 0 ? standardSplit(good, per, small) : [], error: null, changed: false }
  return { ...bundlesOf(typed, good), changed: true }
}
