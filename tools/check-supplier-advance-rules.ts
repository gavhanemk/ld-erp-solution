/**
 * Checks the pure rules behind supplier advances (Part A, 23 Dec 2026), without a
 * database or an API. From apps/api:
 *
 *   npx tsx ../../tools/check-supplier-advance-rules.ts
 *
 * 1. advanceRefs: how an advance's voucher is rewritten after a set-off — one
 *    AGAINST_REF per bill it cleared, then an ADVANCE for what is left (same
 *    idea as Sales applying a receipt).
 * 2. leftOnAdvance: how much of an advance is left, rounded to the paisa,
 *    never below zero and never above the gross less its set-offs.
 * 3. advancePaymentSchema / setOffSchema: the new forms' own rules, built on
 *    the same private helpers createPaymentSchema already uses.
 */
import { advancePaymentSchema, removeSetOffSchema, setOffSchema } from '../apps/api/src/schemas/payment.schemas'
import { advanceRefs, leftOnAdvance } from '../apps/api/src/services/supplierAdvanceMath'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)}` : ''}`)
}

// ── advanceRefs ─────────────────────────────────────────────────────────
// billDate is an India day as a plain 'YYYY-MM-DD' string — what istDay(...)
// in posting.service.ts hands in for real, and what PlanRef itself declares
// (never a Date; see supplierAdvanceMath.ts's own comment on AdvanceRef).
const paymentDate = '2026-12-20'

const noSetOffs = advanceRefs({ paymentNumber: 'SP-2627-0007', date: paymentDate, gross: 10000 }, [])
check(
  'advanceRefs, no set-offs: one ADVANCE for the whole amount, dated like the advance',
  noSetOffs.length === 1 &&
    noSetOffs[0].kind === 'ADVANCE' &&
    noSetOffs[0].billNo === 'SP-2627-0007' &&
    noSetOffs[0].amount === 10000 &&
    noSetOffs[0].billDate === paymentDate &&
    noSetOffs[0].dueDate === null,
  noSetOffs
)

const fullyCleared = advanceRefs({ paymentNumber: 'SP-2627-0007', date: paymentDate, gross: 10000 }, [
  { billNo: 'INV-15', billDate: '2026-12-01', amount: 4000 },
  { billNo: 'INV-16', billDate: '2026-12-05', amount: 6000 },
])
check(
  'advanceRefs, fully cleared: two AGAINST_REF rows, each dated like its own bill, no ADVANCE row',
  fullyCleared.length === 2 &&
    fullyCleared.every((r) => r.kind === 'AGAINST_REF') &&
    fullyCleared[0].billNo === 'INV-15' && fullyCleared[0].amount === 4000 && fullyCleared[0].billDate === '2026-12-01' &&
    fullyCleared[1].billNo === 'INV-16' && fullyCleared[1].amount === 6000 && fullyCleared[1].billDate === '2026-12-05',
  fullyCleared
)

const partlyCleared = advanceRefs({ paymentNumber: 'SP-2627-0007', date: paymentDate, gross: 10000 }, [
  { billNo: 'INV-15', billDate: '2026-12-01', amount: 2500 },
])
check(
  'advanceRefs, partly cleared: AGAINST_REF 2500 (bill\'s own date) then ADVANCE 7500 (advance\'s own date)',
  partlyCleared.length === 2 &&
    partlyCleared[0].kind === 'AGAINST_REF' && partlyCleared[0].billNo === 'INV-15' && partlyCleared[0].amount === 2500 &&
    partlyCleared[0].billDate === '2026-12-01' &&
    partlyCleared[1].kind === 'ADVANCE' && partlyCleared[1].billNo === 'SP-2627-0007' && partlyCleared[1].amount === 7500 &&
    partlyCleared[1].billDate === paymentDate,
  partlyCleared
)

// ── leftOnAdvance ───────────────────────────────────────────────────────
check('leftOnAdvance(10000, 2500, 0) = 7500', leftOnAdvance(10000, 2500, 0) === 7500)
check('leftOnAdvance(10000, 2500, 1000) = 6500', leftOnAdvance(10000, 2500, 1000) === 6500)
check('leftOnAdvance(100, 100.004, 0) = 0, never negative', leftOnAdvance(100, 100.004, 0) === 0)
// Final review (24 Dec 2026): never more than the gross less the set-offs, even
// when the books push the other way (settled elsewhere below zero).
check('leftOnAdvance(10000, 2500, -1000) = 7500, capped at gross less set-offs', leftOnAdvance(10000, 2500, -1000) === 7500)
check('leftOnAdvance(100, 100, -50) = 0, a used-up advance stays used up', leftOnAdvance(100, 100, -50) === 0)

// ── advancePaymentSchema ────────────────────────────────────────────────
const advanceOk = advancePaymentSchema.safeParse({ supplierId: 's', amount: 5000, mode: 'CASH' })
check('advancePaymentSchema accepts a plain cash advance', advanceOk.success, !advanceOk.success ? advanceOk.error.issues : undefined)

const noSupplier = advancePaymentSchema.safeParse({ amount: 5000, mode: 'CASH' })
const noSupplierMsg = !noSupplier.success ? noSupplier.error.issues.map((i) => i.message).join(' | ') : ''
check('advancePaymentSchema refuses a missing supplier', !noSupplier.success && /Pick the supplier/.test(noSupplierMsg), noSupplierMsg)

const threeDecimals = advancePaymentSchema.safeParse({ supplierId: 's', amount: 1.005, mode: 'CASH' })
check('advancePaymentSchema refuses three decimals', !threeDecimals.success)

// ── setOffSchema ────────────────────────────────────────────────────────
const emptyBills = setOffSchema.safeParse({ bills: [] })
check('setOffSchema refuses an empty list of bills', !emptyBills.success)

const sameBillTwice = setOffSchema.safeParse({
  bills: [
    { billId: 'b1', amount: 100 },
    { billId: 'b1', amount: 200 },
  ],
})
check('setOffSchema refuses the same bill twice', !sameBillTwice.success)

const tomorrow = new Date(Date.now() + 2 * 24 * 3_600_000)
const datedTomorrow = setOffSchema.safeParse({ setOffDate: tomorrow, bills: [{ billId: 'b1', amount: 100 }] })
check('setOffSchema refuses a set-off date in the future', !datedTomorrow.success)

const validSetOff = setOffSchema.safeParse({ bills: [{ billId: 'b1', amount: 100 }], note: 'Cleared against the fabric bill' })
check('setOffSchema accepts one bill with a note', validSetOff.success, !validSetOff.success ? validSetOff.error.issues : undefined)

// ── removeSetOffSchema ──────────────────────────────────────────────────
check('removeSetOffSchema refuses a reason under 3 characters', !removeSetOffSchema.safeParse({ reason: 'no' }).success)
check('removeSetOffSchema accepts a real reason', removeSetOffSchema.safeParse({ reason: 'Entered against the wrong bill' }).success)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
