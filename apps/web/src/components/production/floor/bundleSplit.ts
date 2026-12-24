/*
 * A size's bundles as the cutter tied them (24 Dec 2026, the owner: "pieces per bundle is not fixed"): typed as
 * "12+13", "10, 10, 5" or "10 10 5". Left empty, all of the size's good pieces are one bundle.
 */
export function bundlesOf(text: string, good: number): { qtys: number[]; error: string | null } {
  const t = text.trim()
  if (!t) return { qtys: good > 0 ? [good] : [], error: null }
  const parts = t.split(/[\s+,]+/).filter(Boolean)
  if (parts.some((p) => !/^\d+$/.test(p) || Number(p) <= 0)) return { qtys: [], error: 'Type each bundle as a number, e.g. 12+13' }
  const qtys = parts.map(Number)
  const sum = qtys.reduce((s, q) => s + q, 0)
  if (good <= 0) return { qtys: [], error: 'No good pieces to bundle' }
  if (sum !== good) return { qtys, error: `${sum} in bundles, but ${good} good pieces` }
  return { qtys, error: null }
}
