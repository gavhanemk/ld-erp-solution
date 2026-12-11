/**
 * Checks two payment rules (11 Dec 2026), without a database or an API. From apps/api:
 *
 *   npx tsx ../../tools/check-payment-rules.ts
 *
 * 1. "A payment cannot be dated in the future" counts days in India. The live server runs in UTC, and
 *    a plain `> new Date()` refused today's date from midnight to 5:30 am IST.
 * 2. Amounts go to the paisa: 0.004 used to pass as "more than zero" and save a ₹0.00 payment.
 */
import { afterTodayInIndia, bulkPaymentSchema, createPaymentSchema } from '../apps/api/src/schemas/payment.schemas'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)}` : ''}`)
}

// 00:30 on 11 Dec in India is still 10 Dec in UTC.
const halfPastMidnightIST = new Date('2026-12-10T19:00:00Z')
const middayIST = new Date('2026-12-11T06:30:00Z')
check('00:30 IST: today (11 Dec) is not in the future', !afterTodayInIndia(new Date('2026-12-11'), halfPastMidnightIST))
check('00:30 IST: tomorrow (12 Dec) is', afterTodayInIndia(new Date('2026-12-12'), halfPastMidnightIST))
check('midday IST: today is not in the future', !afterTodayInIndia(new Date('2026-12-11'), middayIST))
check('midday IST: yesterday is not either', !afterTodayInIndia(new Date('2026-12-10'), middayIST))
check('23:59 IST on 11 Dec: 12 Dec still in the future', afterTodayInIndia(new Date('2026-12-12'), new Date('2026-12-11T18:29:00Z')))

const one = (amount: number) => createPaymentSchema.safeParse({ billId: 'b', amount, mode: 'CASH' })
const msg = (r: ReturnType<typeof one>) => (r.success ? '' : r.error.issues.map((i) => i.message).join(' | '))
check('0.004 refused (would save ₹0.00)', !one(0.004).success && /paisa|2 decimals/i.test(msg(one(0.004))), msg(one(0.004)))
check('1.005 refused (three decimals)', !one(1.005).success, msg(one(1.005)))
check('1.5 accepted', one(1.5).success, msg(one(1.5)))
check('0.1 + 0.2 accepted (no floating-point false alarm)', one(0.1 + 0.2).success, msg(one(0.1 + 0.2)))
check('12345.67 accepted', one(12345.67).success, msg(one(12345.67)))
const bulk = bulkPaymentSchema.safeParse({ mode: 'CASH', bills: [{ billId: 'a', amount: 2.333 }] })
check('Book Payment: 2.333 on a bill refused', !bulk.success)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
