// Supplier Advances Part A, Task 4: teaching the existing sums about set-offs
// changes nothing for an existing bill or payment. Every term added to those
// sums is the total of a bill's set-off rows, and no existing bill has one, so
// against the documents already in the database —
//
//   - every purchase bill re-syncs (`syncBillFromPayments`) to exactly the
//     paid, balance and status it has stored;
//   - every purchase bill, supplier payment and posted purchase note posts
//     again with no change to its voucher — judged the way
//     check-accounts-posting.ts judges "posting again changes nothing".
//
// A document the books never had a voucher for (posting it would make one —
// a gap from before this change, not something it caused) is posted once
// first and named; the check is then that posting it again changes nothing.
//
// Runs inside one transaction that always throws: nothing is kept. Refuses any
// database not named lderp_restore_…_test. From apps/api:
//
//   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_advances_test?schema=ld_erp" \
//   npx tsx ../../tools/check-advances-no-change.ts
import { prisma } from '../packages/database/src/index'
import type { Prisma } from '@prisma/client'
import { postDocument, type SourceType } from '../apps/api/src/services/accounts/posting.service'
import { syncBillFromPayments } from '../apps/api/src/routes/purchase.routes'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const r2 = (n: number) => Math.round(n * 100) / 100
const n = (v: unknown) => Number(v ?? 0)

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!/^lderp_restore_.*_test$/.test(db)) {
    console.error(`Refusing to run against "${db}": only a lderp_restore_…_test database.`)
    process.exit(1)
  }
  console.log(`database: ${db}`)
  try {
    await prisma.$transaction(
      async (tx) => {
        await run(tx)
        throw ROLLBACK
      },
      { timeout: 600_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

async function run(tx: Prisma.TransactionClient) {
  // ── Every bill re-syncs to the figures it has stored ──
  const bills = await tx.purchaseInvoice.findMany({
    orderBy: { id: 'asc' },
    select: { id: true, billNumber: true, status: true, paidAmount: true, balanceAmount: true },
  })
  const drifted: string[] = []
  for (const b of bills) {
    const after = await syncBillFromPayments(tx, b.id)
    // Cancelling writes a bill's balance as 0, and a re-sync has never kept
    // that (it works the balance out afresh) — so for a cancelled bill only
    // paid and status say anything here. Paid is where a set-off would land.
    const balance = (v: unknown) => (b.status === 'CANCELLED' ? '-' : r2(n(v)).toFixed(2))
    const was = `${r2(n(b.paidAmount)).toFixed(2)}/${balance(b.balanceAmount)}/${b.status}`
    const now = `${r2(n(after.paidAmount)).toFixed(2)}/${balance(after.balanceAmount)}/${after.status}`
    if (was !== now) drifted.push(`${b.billNumber} paid/balance/status ${was} → ${now}`)
  }
  check(`every bill re-syncs to the same figures (${bills.length} bills)`, drifted.length === 0, drifted.slice(0, 5).join(' | '))

  // ── Every document posts again with no change ──
  const docs: Array<[SourceType, string, string]> = [
    ...bills.map((b) => ['PURCHASE_BILL', b.id, b.billNumber] as [SourceType, string, string]),
    ...(await tx.supplierPayment.findMany({ orderBy: { id: 'asc' }, select: { id: true, paymentNumber: true } })).map(
      (p) => ['SUPPLIER_PAYMENT', p.id, p.paymentNumber] as [SourceType, string, string],
    ),
    ...(await tx.purchaseNote.findMany({ where: { status: 'POSTED' }, orderBy: { id: 'asc' }, select: { id: true, noteNumber: true } })).map(
      (x) => ['PURCHASE_NOTE', x.id, x.noteNumber] as [SourceType, string, string],
    ),
  ]
  const changed: string[] = []
  const noVoucherYet: string[] = []
  for (const [type, id, number] of docs) {
    try {
      let r = await postDocument(tx, type, id)
      if (r === 'created') {
        // No voucher stored to compare against: post it once, then judge the second post.
        noVoucherYet.push(number)
        r = await postDocument(tx, type, id)
      }
      if (r !== 'unchanged' && r !== 'none') changed.push(`${number}: ${r}`)
    } catch (e) {
      changed.push(`${number}: ${(e as Error).message}`)
    }
  }
  if (noVoucherYet.length) console.log(`had no voucher yet (posted once first): ${noVoucherYet.join(', ')}`)
  check(`every document re-posts with no change (${docs.length} documents)`, changed.length === 0, changed.slice(0, 5).join(' | '))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
