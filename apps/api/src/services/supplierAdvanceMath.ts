/**
 * The pure arithmetic behind a supplier advance (Supplier Advances Part A,
 * 23 Dec 2026) — no database, no Prisma client, no import from a service.
 *
 * `posting.service.ts` will use `advanceRefs` to rewrite an advance's voucher
 * after a set-off (Task 4); the advance service will use `leftOnAdvance` to
 * refuse a set-off that would clear more than is left. Both need this file to
 * stay free of a service import, or `posting.service.ts` importing it would
 * be a circular import the moment the advance service also imports posting.
 */

/** Two decimal places, the way money is kept everywhere else in the books. */
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

/**
 * One line of an advance's rewritten voucher — the same shape as posting's
 * own `PlanRef` in `accounts/posting.service.ts`: `billDate` is an India day
 * as a `'YYYY-MM-DD'` string (what `istDay(...)` returns there), not a
 * `Date`, because every real `PlanRef` is built that way and a `Date` is not
 * assignable where `PlanLine.refs: PlanRef[]` expects one. This file stays
 * import-free, so callers (the advance service, then `posting.service.ts` in
 * Task 4) are the ones who call `istDay` before passing dates in here.
 */
export type AdvanceRef = {
  kind: 'AGAINST_REF' | 'ADVANCE'
  billNo: string
  /** An India day, 'YYYY-MM-DD' — already converted by the caller. */
  billDate: string
  dueDate: null
  /** Signed like a voucher line: debit positive. */
  amount: number
}

/**
 * How an advance's voucher reads after its set-offs: one `AGAINST_REF` line
 * per bill it cleared (in the order given), then — only if anything is left
 * — one `ADVANCE` line for the rest, exactly as Sales rewrites a receipt that
 * has been applied against invoices.
 *
 * The leftover is dropped below ₹0.005 (half a paisa) rather than compared to
 * zero outright, so a set-off that exactly clears the advance never leaves a
 * stray ADVANCE line from floating-point noise.
 */
export function advanceRefs(
  a: { paymentNumber: string; date: string; gross: number },
  setOffs: Array<{ billNo: string; billDate: string; amount: number }>
): AdvanceRef[] {
  const refs: AdvanceRef[] = setOffs.map((s) => ({
    kind: 'AGAINST_REF',
    billNo: s.billNo,
    billDate: s.billDate,
    dueDate: null,
    amount: round2(s.amount),
  }))

  const setOffTotal = round2(setOffs.reduce((total, s) => total + s.amount, 0))
  const advance = round2(a.gross - setOffTotal)
  if (advance >= 0.005) {
    refs.push({ kind: 'ADVANCE', billNo: a.paymentNumber, billDate: a.date, dueDate: null, amount: advance })
  }

  return refs
}

/**
 * How much of an advance is left: its gross amount, less what has been set
 * off against bills, less what the books already show settled some other
 * way (a refund entered in Accounts as a Receipt against the advance) — so
 * that money can never be set off a second time. Rounded to the paisa and
 * never reported below zero.
 *
 * Never more than the gross less the set-offs, either (final review, 24 Dec
 * 2026): an entry in the books that pushes the other way — `settledElsewhere`
 * below zero — cannot make an advance worth more than was paid. For a
 * `settledElsewhere` of zero or more the cap changes nothing.
 */
export function leftOnAdvance(gross: number, setOffTotal: number, settledElsewhere: number): number {
  return Math.max(0, Math.min(round2(gross - setOffTotal), round2(gross - setOffTotal - settledElsewhere)))
}
