// A check of a sales order's profit sums on their own (no database): `npx tsx tools/check-order-profit.ts`. Exits 1 on a wrong figure.
import { orderProfit } from '../apps/api/src/lib/orderProfit'

let failed = 0
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

// Two MOs: estimate 6,000 + 3,500.25, actual 6,420.10 + 3,100; order ₹12,000, invoiced ₹10,000 less a ₹500 credit note.
const p = orderProfit(12000, 10000 - 500, [
  { moNumber: 'MO-1', status: 'Completed', estimate: 6000, actual: 6420.1 },
  { moNumber: 'MO-2', status: 'In Production', estimate: 3500.25, actual: 3100 },
])
eq('estimate is the MOs added up', p.estimate, 9500.25)
eq('actual is the MOs added up', p.actual, 9520.1)
eq('expected profit = order value − estimate', p.expectedProfit, 2499.75)
eq('profit so far = invoiced − actual', p.profitSoFar, -20.1)
eq('two MOs listed', p.mos.length, 2)

const none = orderProfit(5000, 0, [])
eq('no MO: no expected profit', none.expectedProfit, null)
eq('no MO: no profit so far', none.profitSoFar, null)

const notBilled = orderProfit(5000, 0, [{ moNumber: 'MO-3', status: 'Released', estimate: 4000, actual: 1200 }])
eq('nothing invoiced: expected profit shows', notBilled.expectedProfit, 1000)
eq('nothing invoiced: no profit so far yet', notBilled.profitSoFar, null)

const blanks = orderProfit(1000, 1000, [{ moNumber: 'MO-4', status: 'Planned', estimate: null, actual: undefined }])
eq('blank MO figures count as nothing', [blanks.estimate, blanks.actual, blanks.profitSoFar], [0, 0, 1000])

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
