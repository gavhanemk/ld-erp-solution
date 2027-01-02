/**
 * The lots and keys a Job Work In receipt will be given, worked out before it
 * is saved so the window can show them (owner, 2 Jan 2027). It follows the
 * server's own rules (apps/api inventory.routes.ts `withLots`):
 *
 * - the receipt's lot is its own once given, else the next JWLOT number;
 * - a material the receipt already has keeps its lot; each other material, in
 *   the order the lines are saved, takes the next number under the receipt's
 *   lot (JWLOT-2627-00012-01, -02 …), counting on from the receipt's lotSeq;
 * - a package keeps the key it was given; a new one takes its lot's next roll
 *   number (JWLOT-2627-00012-01-01 …).
 *
 * A preview only: the numbers are still given on save, so a receipt saved in
 * between takes these and this one the next. No imports, so a tools check can
 * load it.
 */

/** One line that will be saved, in save order. */
export type PreviewLine = {
  key: string
  /** Its lot when the receipt already gave it one; '' when it has none (new, or its colour changed). */
  lotNumber: string
  /** The kept lot's next roll number (from the saved receipt). */
  nextRollNo?: number
  rolls: Array<{ rollNo: number | null; rollKey: string }>
}

export type LotPreview = {
  /** The receipt's lot: its own, or the one it would take; null when none is known. */
  receiptLot: string | null
  /** True when receiptLot is the receipt's own, given on an earlier save. */
  given: boolean
  /** Each line's lot, by line key. */
  lotOf: Record<string, string>
  /** Each line's package keys, in order, by line key. */
  keysOf: Record<string, string[]>
}

/** A number under another: JWLOT-2627-00001 and 2 → JWLOT-2627-00001-02. */
const under = (parent: string, n: number) => `${parent}-${String(n).padStart(2, '0')}`

export function lotsPreview(lines: PreviewLine[], receipt: { lotNo: string | null; lotSeq: number }, nextLot: string | null): LotPreview {
  const receiptLot = receipt.lotNo || nextLot || null
  const out: LotPreview = { receiptLot, given: Boolean(receipt.lotNo), lotOf: {}, keysOf: {} }
  if (!receiptLot) return out
  let seq = receipt.lotSeq || 0
  for (const l of lines) {
    if (l.lotNumber) {
      // A kept lot: a number it gave, once; anything else is a new package.
      const nextRollNo = l.nextRollNo ?? l.rolls.reduce((m, r) => Math.max(m, r.rollNo ?? 0), 0) + 1
      let next = nextRollNo
      const used = new Set<number>()
      out.lotOf[l.key] = l.lotNumber
      out.keysOf[l.key] = l.rolls.map((r) => {
        const rollNo = r.rollNo && r.rollNo < nextRollNo && !used.has(r.rollNo) ? r.rollNo : next++
        used.add(rollNo)
        return under(l.lotNumber, rollNo)
      })
      continue
    }
    seq += 1
    const lot = under(receiptLot, seq)
    out.lotOf[l.key] = lot
    out.keysOf[l.key] = l.rolls.map((_, i) => under(lot, i + 1))
  }
  return out
}
