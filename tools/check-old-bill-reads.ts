// Supplier Old Bills (Part B), Tasks 1 and 2: reading old bills, the advance
// test, and posting old-bill payments and set-offs into the books.
//
// An old bill is a supplier's bill still unpaid from the old books — an
// Accounts bill reference with no voucher line (`lineId` null, `NEW_REF`),
// stored the way Accounts → Opening (`runBills` in opening.service.ts) brings
// it in: the amount signed, so negative for a supplier's bill, and the
// ledger's opening balance set to the total. What is owed on one is read
// exactly as Accounts reads it (`openBills` in books.service.ts): the sum of
// every reference on that ledger and bill number, the old one plus those on
// POSTED vouchers.
//
// Inside one transaction that always throws (nothing is kept), two non-VHAGAR
// test suppliers are given old bills, vouchers against them and a few
// purchase bills, and this checks:
//
//   - `openOldBills` lists the old bills with what is owed, India-day dates,
//     oldest first, for one supplier or all of them;
//   - a posted payment against one leaves it owed less; a cancelled one does
//     not count; one settled in full drops out;
//   - an old advance and a bill raised by a document are not old bills;
//   - `sameAsBill` names a purchase bill of the same supplier whose number
//     matches ignoring case and surrounding spaces — never a cancelled bill,
//     never another supplier's;
//   - an old bill whose number a posted purchase bill also carries exactly:
//     what is owed is the books' sum of both, as Accounts shows it;
//   - `oldBillOwed` gives the one bill (a settled one with nothing owed), or
//     OLD_BILL_NOT_FOUND;
//   - both reads take the same number of queries however many bills there
//     are;
//   - `isAdvance` / `advanceWhere`: an advance is a payment with neither a
//     purchase bill nor an old bill number, and the advance reads
//     (`openAdvances`, `advanceLeft`, `writeSetOffs`) never take an old-bill
//     payment for one.
//
// Task 2, posting (`postDocument` for SUPPLIER_PAYMENT) and the TDS register:
//
//   - a payment of an old bill posts one AGAINST_REF of amount + TDS on the
//     old bill's number, dated as the old bill, "Paid to … against old bill
//     …", its TDS under its own section, else the supplier's; the old bill is
//     then owed less, and reversing the payment makes it owed again;
//   - an advance set off against a purchase bill and an old bill posts an
//     AGAINST_REF for each and an ADVANCE for the rest, and its narration
//     names both; one set off against purchase bills only reads as before;
//   - posting refuses (and writes nothing for) an old-bill payment or set-off
//     whose number is not an old bill on the supplier's own ledger;
//   - the TDS register's row for an old-bill payment names the old bill, on
//     a base of amount + TDS, under its own section.
//
// Refuses any database not named lderp_restore_…_test. From apps/api:
//
//   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_oldbills_test?schema=ld_erp" \
//   npx tsx ../../tools/check-old-bill-reads.ts
import { prisma, type Prisma } from '../packages/database/src/index'
import { openOldBills, oldBillOwed, type OldBill } from '../apps/api/src/services/oldBills.service'
import { postDocument } from '../apps/api/src/services/accounts/posting.service'
import { tdsRegister } from '../apps/api/src/reports/definitions/tds-register'
import {
  advanceLeft,
  advanceWhere,
  isAdvance,
  openAdvances,
  writeSetOffs,
} from '../apps/api/src/services/supplierAdvance.service'

type Tx = Prisma.TransactionClient

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const dayValue = (ymd: string) => new Date(`${ymd}T00:00:00Z`)
const fyOf = (ymd: string) => {
  const y = Number(ymd.slice(0, 4)) - (Number(ymd.slice(5, 7)) >= 4 ? 0 : 1)
  return `${String(y).slice(2)}${String(y + 1).slice(2)}`
}
const TODAY = istToday()
/** A stored day as India reads it. */
const ist = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)
const TAG = `OBR${Date.now().toString(36).toUpperCase()}`

/** The bill numbers this check uses. INV-15 is the brief's own example. */
const NO = {
  b1: `${TAG}-1101`,
  b2: `${TAG}-1102`,
  inv15: 'INV-15',
  same: `${TAG}-77`,
  adv: `${TAG}-ADV`,
  doc: `${TAG}-DOC1`,
  s2: `${TAG}-S2-9`,
  // Task 2: two old bills to pay and set off, a purchase bill, and a number that is no old bill.
  p1: `${TAG}-2201`,
  p2: `${TAG}-0012`,
  pb: `${TAG}-98545`,
  ghost: `${TAG}-GHOST`,
}
const norm = (s: string) => s.trim().toLowerCase()

/** What an AppError-shaped failure says, or null when the call did not fail. */
async function failure(p: Promise<unknown>): Promise<{ code?: string; statusCode?: number; message: string } | null> {
  try {
    await p
    return null
  } catch (e) {
    const x = e as { code?: string; statusCode?: number; message: string }
    return { code: x.code, statusCode: x.statusCode, message: x.message }
  }
}

/**
 * A transaction client that counts every call made through it — model calls
 * (`tx.billRef.findMany`) and top-level ones (`tx.$queryRaw`) alike — so the
 * reads can be shown to take a fixed number of queries.
 */
function counting(tx: Tx): { tx: Tx; calls: () => number } {
  let calls = 0
  const wrap = (fn: (...a: unknown[]) => unknown, self: unknown) => (...a: unknown[]) => {
    calls++
    return fn.apply(self, a)
  }
  const proxy = new Proxy(tx as object, {
    get(target, key) {
      const v = (target as Record<string | symbol, unknown>)[key]
      if (typeof v === 'function') return wrap(v as (...a: unknown[]) => unknown, target)
      if (v && typeof v === 'object') {
        return new Proxy(v as object, {
          get(model, method) {
            const m = (model as Record<string | symbol, unknown>)[method]
            return typeof m === 'function' ? wrap(m as (...a: unknown[]) => unknown, model) : m
          },
        })
      }
      return v
    },
  })
  return { tx: proxy as Tx, calls: () => calls }
}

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
      { timeout: 300_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

async function run(tx: Tx) {
  // ── Two test suppliers: never VHAGAR, never the owner's own Test Supplier,
  // and with nothing already on their ledgers under this check's numbers ──
  const ledgers = await tx.ledger.findMany({
    where: { supplierId: { not: null }, billWise: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, supplierId: true, supplier: { select: { id: true, name: true } } },
  })
  const numbers = Object.values(NO)
  const usable: { ledgerId: string; supplierId: string; name: string }[] = []
  for (const l of ledgers) {
    if (!l.supplier || /vhagar/i.test(l.name) || /vhagar/i.test(l.supplier.name) || l.supplier.name === 'Test Supplier') continue
    const refs = await tx.billRef.count({ where: { ledgerId: l.id, OR: [{ lineId: null }, { billNo: { in: numbers } }] } })
    const bills = await tx.purchaseInvoice.findMany({ where: { supplierId: l.supplier.id }, select: { billNumber: true, supplierInvoiceNo: true } })
    const clash = bills.some((b) => numbers.map(norm).includes(norm(b.supplierInvoiceNo?.trim() || b.billNumber)))
    if (refs === 0 && !clash) usable.push({ ledgerId: l.id, supplierId: l.supplier.id, name: l.supplier.name })
    if (usable.length === 2) break
  }
  if (usable.length < 2) throw new Error('Need two non-VHAGAR test suppliers with a ledger and no old bills.')
  const [S, S2] = usable
  console.log(`test suppliers: ${S.name}, ${S2.name}`)

  // ── A supplier with no old bills (S2, before it is given one): none, in one query ──
  const noneRead = counting(tx)
  const noneList = await openOldBills(noneRead.tx, S2.supplierId)
  check(
    'a supplier with no old bills has none, read in one query',
    Array.isArray(noneList) && noneList.length === 0 && noneRead.calls() === 1,
    `${noneList.length} bills, ${noneRead.calls()} queries`,
  )

  const user = await tx.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } })
  const cash = await tx.ledger.findFirst({ where: { systemKey: 'CASH' }, select: { id: true } })
  if (!user || !cash) throw new Error('Need a user and the CASH ledger.')

  /** An old bill or old advance, written the way `runBills` writes it. */
  const oldRef = (ledgerId: string, kind: 'NEW_REF' | 'ADVANCE', billNo: string, day: string, signed: number, due?: string) =>
    tx.billRef.create({
      data: { ledgerId, lineId: null, kind, billNo, billDate: dayValue(day), dueDate: due ? dayValue(due) : null, amount: signed },
    })

  /** A voucher with one line on the supplier's ledger carrying one bill reference, and cash on the other side. */
  let vno = 0
  const voucher = async (o: {
    kind: 'PAYMENT' | 'PURCHASE'
    status?: 'POSTED' | 'CANCELLED'
    sourceType?: string | null
    sourceId?: string | null
    ledgerId: string
    ref: { kind: 'NEW_REF' | 'AGAINST_REF'; billNo: string; billDay: string; amount: number }
  }) => {
    const amt = Math.abs(o.ref.amount)
    const partyDebit = o.ref.amount > 0
    return tx.voucher.create({
      data: {
        kind: o.kind,
        voucherNo: `${TAG}-V${++vno}`,
        financialYear: fyOf(TODAY),
        date: dayValue(TODAY),
        narration: `TEST ${TAG}`,
        amount: amt,
        status: o.status ?? 'POSTED',
        sourceType: o.sourceType ?? null,
        sourceId: o.sourceId ?? null,
        lines: {
          create: [
            {
              ledgerId: o.ledgerId,
              debit: partyDebit ? amt : 0,
              credit: partyDebit ? 0 : amt,
              sortOrder: 0,
              billRefs: { create: [{ ledgerId: o.ledgerId, kind: o.ref.kind, billNo: o.ref.billNo, billDate: dayValue(o.ref.billDay), amount: o.ref.amount }] },
            },
            { ledgerId: cash.id, debit: partyDebit ? 0 : amt, credit: partyDebit ? amt : 0, sortOrder: 1 },
          ],
        },
      },
      select: { id: true },
    })
  }

  let pb = 0
  const purchaseBill = (supplierId: string, supplierInvoiceNo: string | null, status: 'UNPAID' | 'CANCELLED' = 'UNPAID') =>
    tx.purchaseInvoice.create({
      data: {
        billNumber: `${TAG}-PB${++pb}`,
        supplierInvoiceNo,
        supplierId,
        billDate: dayValue(TODAY),
        subtotal: 1000,
        taxableAmount: 1000,
        totalAmount: 1000,
        balanceAmount: status === 'CANCELLED' ? 0 : 1000,
        status,
        notes: `TEST ${TAG}`,
        createdById: user.id,
      },
      select: { id: true, billNumber: true },
    })

  const mine = (list: OldBill[], ledgerIds = [S.ledgerId]) => list.filter((b) => ledgerIds.includes(b.ledgerId))
  const find = (list: OldBill[], billNo: string) => list.find((b) => b.billNo === billNo)

  // ── Two old bills, as Accounts → Opening brings them in ──
  await oldRef(S.ledgerId, 'NEW_REF', NO.b1, '2025-01-15', -5000, '2025-02-14')
  await oldRef(S.ledgerId, 'NEW_REF', NO.b2, '2025-02-20', -1200)
  await oldRef(S.ledgerId, 'ADVANCE', NO.adv, '2025-03-25', 300)
  await tx.ledger.update({ where: { id: S.ledgerId }, data: { openingBalance: -5000 - 1200 + 300 } })

  let list = mine(await openOldBills(tx, S.supplierId))
  check(
    'openOldBills lists both old bills, oldest first',
    list.map((b) => b.billNo).join(',') === [NO.b1, NO.b2].join(','),
    list.map((b) => b.billNo).join(','),
  )
  const b1 = find(list, NO.b1)
  const b2 = find(list, NO.b2)
  check('owed 5000 and 1200', b1?.owed === 5000 && b2?.owed === 1200, `${b1?.owed} / ${b2?.owed}`)
  check('bill amounts 5000 and 1200', b1?.billAmount === 5000 && b2?.billAmount === 1200, `${b1?.billAmount} / ${b2?.billAmount}`)
  check(
    'dates are India days',
    b1?.billDate === '2025-01-15' && b1?.dueDate === '2025-02-14' && b2?.billDate === '2025-02-20' && b2?.dueDate === null,
    `${b1?.billDate} due ${b1?.dueDate}; ${b2?.billDate} due ${b2?.dueDate}`,
  )
  check(
    'each carries its supplier and ledger, and no same-number bill',
    !!b1 && b1.supplierId === S.supplierId && b1.supplierName === S.name && b1.ledgerId === S.ledgerId && b1.sameAsBill === null && b2?.sameAsBill === null,
  )
  check('an old advance is not an old bill', !find(list, NO.adv))

  // ── A posted payment of 2000 against the first ──
  await voucher({ kind: 'PAYMENT', ledgerId: S.ledgerId, ref: { kind: 'AGAINST_REF', billNo: NO.b1, billDay: '2025-01-15', amount: 2000 } })
  list = mine(await openOldBills(tx, S.supplierId))
  check('a posted payment of 2000 leaves 3000 owed', find(list, NO.b1)?.owed === 3000, `${find(list, NO.b1)?.owed}`)
  check('the bill amount stays 5000', find(list, NO.b1)?.billAmount === 5000)

  // ── A cancelled voucher does not count ──
  await voucher({ kind: 'PAYMENT', status: 'CANCELLED', ledgerId: S.ledgerId, ref: { kind: 'AGAINST_REF', billNo: NO.b1, billDay: '2025-01-15', amount: 1000 } })
  list = mine(await openOldBills(tx, S.supplierId))
  check('a cancelled voucher against it changes nothing', find(list, NO.b1)?.owed === 3000, `${find(list, NO.b1)?.owed}`)

  // ── The second settled in full (typed in Accounts: no source) ──
  await voucher({ kind: 'PAYMENT', ledgerId: S.ledgerId, ref: { kind: 'AGAINST_REF', billNo: NO.b2, billDay: '2025-02-20', amount: 1200 } })
  list = mine(await openOldBills(tx, S.supplierId))
  check('one settled in full drops out', !find(list, NO.b2) && !!find(list, NO.b1), list.map((b) => b.billNo).join(','))
  const settled = await oldBillOwed(tx, S.supplierId, NO.b2).catch((e: Error) => e)
  check(
    'oldBillOwed still finds a settled old bill, with nothing owed',
    !(settled instanceof Error) && settled.billNo === NO.b2 && settled.owed === 0 && settled.billAmount === 1200,
    settled instanceof Error ? settled.message : `owed ${settled.owed}`,
  )

  // ── A bill raised by a document on the same ledger is not an old bill ──
  const docBill = await purchaseBill(S.supplierId, NO.doc)
  await voucher({
    kind: 'PURCHASE',
    sourceType: 'PURCHASE_BILL',
    sourceId: docBill.id,
    ledgerId: S.ledgerId,
    ref: { kind: 'NEW_REF', billNo: NO.doc, billDay: TODAY, amount: -700 },
  })
  list = mine(await openOldBills(tx, S.supplierId))
  check('a purchase bill in the books is not an old bill', !find(list, NO.doc), list.map((b) => b.billNo).join(','))

  // ── Same number as a purchase bill, ignoring case and spaces ──
  await oldRef(S.ledgerId, 'NEW_REF', NO.inv15, '2025-03-05', -800)
  const inv = await purchaseBill(S.supplierId, ' inv-15 ')
  // The purchase bill in the books, as posting writes it: a NEW_REF on its
  // number trimmed, "inv-15" — so the books really do hold both numbers.
  await voucher({
    kind: 'PURCHASE',
    sourceType: 'PURCHASE_BILL',
    sourceId: inv.id,
    ledgerId: S.ledgerId,
    ref: { kind: 'NEW_REF', billNo: 'inv-15', billDay: TODAY, amount: -1000 },
  })
  list = mine(await openOldBills(tx, S.supplierId))
  check('the purchase bill\'s own "inv-15" in the books is not an old bill', !find(list, 'inv-15'), list.map((b) => b.billNo).join(','))
  const i15 = find(list, NO.inv15)
  check(
    'purchase bill " inv-15 " marks old bill INV-15 as the same number',
    i15?.sameAsBill?.id === inv.id && i15?.sameAsBill?.billNumber === inv.billNumber,
    JSON.stringify(i15?.sameAsBill),
  )
  check('INV-15 is still owed its own 800 (the books keep "inv-15" apart)', i15?.owed === 800, `${i15?.owed}`)

  // ── Never a cancelled bill, never another supplier's ──
  await purchaseBill(S.supplierId, NO.b1.toLowerCase(), 'CANCELLED')
  await purchaseBill(S2.supplierId, NO.b1)
  list = mine(await openOldBills(tx, S.supplierId))
  check(
    'a cancelled purchase bill, or another supplier\'s, with the number does not count',
    find(list, NO.b1)?.sameAsBill === null,
    JSON.stringify(find(list, NO.b1)?.sameAsBill),
  )

  // ── Exactly the same number as a purchase bill in the books: the books add them ──
  await oldRef(S.ledgerId, 'NEW_REF', NO.same, '2025-03-20', -400)
  const sameBill = await purchaseBill(S.supplierId, NO.same)
  await voucher({
    kind: 'PURCHASE',
    sourceType: 'PURCHASE_BILL',
    sourceId: sameBill.id,
    ledgerId: S.ledgerId,
    ref: { kind: 'NEW_REF', billNo: NO.same, billDay: TODAY, amount: -3000 },
  })
  list = mine(await openOldBills(tx, S.supplierId))
  const same = find(list, NO.same)
  check(
    'an old bill sharing a posted purchase bill\'s exact number is marked, its own amount 400, owed the books\' sum 3400',
    same?.sameAsBill?.id === sameBill.id && same?.billAmount === 400 && same?.owed === 3400 && same?.billDate === '2025-03-20',
    same ? `billAmount ${same.billAmount}, owed ${same.owed}, date ${same.billDate}` : 'not listed',
  )
  check(
    'oldest first across them all',
    list.map((b) => b.billNo).join(',') === [NO.b1, NO.inv15, NO.same].join(','),
    list.map((b) => b.billNo).join(','),
  )

  // ── Another supplier's old bill ──
  await oldRef(S2.ledgerId, 'NEW_REF', NO.s2, '2024-12-01', -2500)
  await tx.ledger.update({ where: { id: S2.ledgerId }, data: { openingBalance: -2500 } })
  const forS = await openOldBills(tx, S.supplierId)
  check('one supplier\'s list leaves out another\'s old bills', !forS.some((b) => b.ledgerId === S2.ledgerId))
  const all = await openOldBills(tx)
  const both = mine(all, [S.ledgerId, S2.ledgerId])
  check(
    'every supplier\'s old bills together, oldest first',
    both.map((b) => b.billNo).join(',') === [NO.s2, NO.b1, NO.inv15, NO.same].join(','),
    both.map((b) => b.billNo).join(','),
  )
  check(
    'the whole list is oldest first',
    all.every((b, i) => i === 0 || all[i - 1].billDate <= b.billDate),
  )
  check('the other supplier\'s old bill carries its own name', find(all, NO.s2)?.supplierName === S2.name && find(all, NO.s2)?.owed === 2500)

  // ── oldBillOwed ──
  const one = await oldBillOwed(tx, S.supplierId, NO.b1)
  check('oldBillOwed gives the one bill', one.billNo === NO.b1 && one.owed === 3000 && one.billDate === '2025-01-15', `owed ${one.owed}`)
  const spaced = await oldBillOwed(tx, S.supplierId, `  ${NO.b1}  `)
  check('oldBillOwed ignores spaces around the number asked for', spaced.billNo === NO.b1 && spaced.owed === 3000)
  const unknown = await failure(oldBillOwed(tx, S.supplierId, `${TAG}-NOPE`))
  check(
    'oldBillOwed on an unknown number: OLD_BILL_NOT_FOUND',
    unknown?.code === 'OLD_BILL_NOT_FOUND' && unknown.statusCode === 404 && unknown.message === `There is no old bill ${TAG}-NOPE for ${S.name}.`,
    JSON.stringify(unknown),
  )
  const otherSupplier = await failure(oldBillOwed(tx, S.supplierId, NO.s2))
  check('oldBillOwed never finds another supplier\'s old bill', otherSupplier?.code === 'OLD_BILL_NOT_FOUND', JSON.stringify(otherSupplier))
  const raised = await failure(oldBillOwed(tx, S.supplierId, NO.doc))
  check('oldBillOwed never finds a bill a document raised', raised?.code === 'OLD_BILL_NOT_FOUND', JSON.stringify(raised))

  // ── A fixed number of queries, however many bills ──
  const c1 = counting(tx)
  await openOldBills(c1.tx, S2.supplierId) // one bill
  const c2 = counting(tx)
  await openOldBills(c2.tx, S.supplierId) // several bills, several purchase bills
  const c3 = counting(tx)
  await openOldBills(c3.tx) // every supplier
  const c4 = counting(tx)
  await oldBillOwed(c4.tx, S.supplierId, NO.b1)
  check(
    'openOldBills takes the same few queries for one bill, several, or every supplier',
    c1.calls() === c2.calls() && c2.calls() === c3.calls() && c3.calls() <= 5,
    `${c1.calls()} / ${c2.calls()} / ${c3.calls()}`,
  )
  check('oldBillOwed takes no more queries than that', c4.calls() <= c3.calls(), `${c4.calls()}`)

  // ── The advance test ──
  check('advanceWhere is "no purchase bill and no old bill"', JSON.stringify(advanceWhere) === JSON.stringify({ invoiceId: null, openingBillNo: null }))
  check(
    'isAdvance true only when both are empty',
    isAdvance({ invoiceId: null, openingBillNo: null }) === true &&
      isAdvance({ invoiceId: 'x', openingBillNo: null }) === false &&
      isAdvance({ invoiceId: null, openingBillNo: NO.b1 }) === false &&
      isAdvance({ invoiceId: 'x', openingBillNo: NO.b1 }) === false,
  )

  const pay = (no: string, openingBillNo: string | null) =>
    tx.supplierPayment.create({
      data: {
        paymentNumber: `${TAG}-${no}`,
        supplierId: S.supplierId,
        paymentDate: dayValue(TODAY),
        amount: 500,
        mode: 'CASH',
        status: 'POSTED',
        openingBillNo,
        notes: `TEST ${TAG}`,
        createdById: user.id,
      },
      select: { id: true, paymentNumber: true },
    })
  const advance = await pay('ADV', null)
  const oldBillPayment = await pay('OBP', NO.b1)
  const advances = await openAdvances(tx, S.supplierId)
  check('an advance (no bill, no old bill) is an open advance', advances.some((a) => a.id === advance.id))
  check('an old-bill payment is never an open advance', !advances.some((a) => a.id === oldBillPayment.id))
  const left = await failure(advanceLeft(tx, oldBillPayment.id))
  check('advanceLeft refuses an old-bill payment: NOT_AN_ADVANCE', left?.code === 'NOT_AN_ADVANCE', JSON.stringify(left))
  const okLeft = await advanceLeft(tx, advance.id)
  check('advanceLeft still reads an advance', okLeft.left === 500, `${okLeft.left}`)
  const setOff = await failure(writeSetOffs(tx, oldBillPayment.id, { bills: [{ billId: inv.id, amount: 1 }] }, user.id))
  check('writeSetOffs refuses an old-bill payment: NOT_AN_ADVANCE', setOff?.code === 'NOT_AN_ADVANCE', JSON.stringify(setOff))

  await posting(tx, { S, user, oldRef })
}

/**
 * Task 2: old-bill payments and set-offs into the books (`postDocument`), and
 * the TDS register's row for an old-bill payment. Runs inside the same
 * rolled-back transaction, on supplier S.
 */
async function posting(
  tx: Tx,
  ctx: {
    S: { ledgerId: string; supplierId: string; name: string }
    user: { id: string }
    oldRef: (ledgerId: string, kind: 'NEW_REF' | 'ADVANCE', billNo: string, day: string, signed: number, due?: string) => Promise<unknown>
  },
) {
  const { S, user, oldRef } = ctx
  const company = await tx.company.findFirstOrThrow({ select: { id: true } })
  // The books start before today and are open, so today's payments post.
  await tx.company.update({ where: { id: company.id }, data: { booksStartDate: dayValue('2026-04-01'), booksLockedUpTo: null } })

  // Two TDS sections: one picked on the payment, one the supplier's own.
  const section = (code: string) =>
    tx.tdsSection.create({ data: { companyId: company.id, section: code, label: `TEST ${TAG} ${code}`, rate: 10 }, select: { id: true, section: true, label: true } })
  const ownSection = await section(`${TAG}-A`)
  const supplierSection = await section(`${TAG}-B`)
  await tx.supplier.update({ where: { id: S.supplierId }, data: { tdsSectionId: supplierSection.id } })

  // Two more old bills, as Accounts → Opening brings them in.
  await oldRef(S.ledgerId, 'NEW_REF', NO.p1, '2025-06-10', -4000, '2025-07-10')
  await oldRef(S.ledgerId, 'NEW_REF', NO.p2, '2025-08-05', -1500)
  await tx.ledger.update({ where: { id: S.ledgerId }, data: { openingBalance: { decrement: 5500 } } })

  let spn = 0
  const payment = (o: { amount: number; tds?: number; openingBillNo?: string | null; tdsSectionId?: string | null }) =>
    tx.supplierPayment.create({
      data: {
        paymentNumber: `${TAG}-SP${++spn}`,
        supplierId: S.supplierId,
        paymentDate: dayValue(TODAY),
        amount: o.amount,
        tdsAmount: o.tds ?? 0,
        tdsSectionId: o.tdsSectionId ?? null,
        mode: 'CASH',
        status: 'POSTED',
        openingBillNo: o.openingBillNo ?? null,
        notes: `TEST ${TAG}`,
        createdById: user.id,
      },
      select: { id: true, paymentNumber: true },
    })
  const setOffRow = (paymentId: string, o: { invoiceId?: string; openingBillNo?: string; amount: number }) =>
    tx.supplierAdvanceSetOff.create({
      data: { paymentId, invoiceId: o.invoiceId ?? null, openingBillNo: o.openingBillNo ?? null, amount: o.amount, setOffDate: dayValue(TODAY), note: `TEST ${TAG}`, createdById: user.id },
    })
  const voucherOf = (id: string) =>
    tx.voucher.findUnique({
      where: { sourceType_sourceId: { sourceType: 'SUPPLIER_PAYMENT', sourceId: id } },
      include: { lines: { orderBy: { sortOrder: 'asc' }, include: { ledger: { select: { systemKey: true } }, billRefs: true } } },
    })
  type V = Awaited<ReturnType<typeof voucherOf>>
  const refsOf = (v: V) =>
    (v?.lines ?? [])
      .flatMap((l) => l.billRefs.map((r) => `${r.kind} ${r.billNo} ${ist(r.billDate)}${r.dueDate ? ` due ${ist(r.dueDate)}` : ''} ${Number(r.amount).toFixed(2)}`))
      .sort()
  const lineOn = (v: V, systemKey: string) => v?.lines.find((l) => l.ledger.systemKey === systemKey)
  const owedOn = async (billNo: string) => (await openOldBills(tx, S.supplierId)).find((b) => b.billNo === billNo)?.owed

  // ── A payment of an old bill, with TDS under its own section ──
  const op1 = await payment({ amount: 900, tds: 100, openingBillNo: NO.p1, tdsSectionId: ownSection.id })
  const r1 = await failure(postDocument(tx, 'SUPPLIER_PAYMENT', op1.id).then((r) => { if (r !== 'created') throw new Error(`posted: ${r}`) }))
  const v1 = await voucherOf(op1.id)
  check(
    'an old-bill payment posts a payment voucher of its own',
    r1 === null && v1?.status === 'POSTED' && v1.kind === 'PAYMENT' && v1.voucherNo === op1.paymentNumber && ist(v1.date) === TODAY,
    r1 ? r1.message : `${v1?.kind} ${v1?.status}`,
  )
  const party1 = v1?.lines.find((l) => l.ledgerId === S.ledgerId)
  check(
    'one AGAINST_REF of amount + TDS (1000) on the old bill\'s number, dated as the old bill',
    JSON.stringify(refsOf(v1)) === JSON.stringify([`AGAINST_REF ${NO.p1} 2025-06-10 1000.00`]) && Number(party1?.debit) === 1000,
    JSON.stringify(refsOf(v1)),
  )
  check('its narration: "Paid to … against old bill …"', v1?.narration === `Paid to ${S.name} against old bill ${NO.p1}`, `${v1?.narration}`)
  check(
    'cash 900 out, TDS 100 under the payment\'s own section',
    Number(lineOn(v1, 'CASH')?.credit) === 900 && Number(lineOn(v1, `TDS_PAYABLE:${ownSection.id}`)?.credit) === 100 && v1?.lines.length === 3,
    (v1?.lines ?? []).map((l) => `${l.ledger.systemKey ?? 'party'} ${l.debit}/${l.credit}`).join('; '),
  )
  check('the old bill is then owed 1000 less', (await owedOn(NO.p1)) === 3000, `${await owedOn(NO.p1)}`)
  check('oldBillOwed agrees', (await oldBillOwed(tx, S.supplierId, NO.p1)).owed === 3000)
  check('posting it again changes nothing', (await postDocument(tx, 'SUPPLIER_PAYMENT', op1.id)) === 'unchanged')

  // ── Another, with TDS and no section of its own: the supplier's ──
  const op2 = await payment({ amount: 450, tds: 50, openingBillNo: NO.p1 })
  await postDocument(tx, 'SUPPLIER_PAYMENT', op2.id)
  const v2 = await voucherOf(op2.id)
  check(
    'with no section of its own, its TDS goes under the supplier\'s section',
    JSON.stringify(refsOf(v2)) === JSON.stringify([`AGAINST_REF ${NO.p1} 2025-06-10 500.00`]) && Number(lineOn(v2, `TDS_PAYABLE:${supplierSection.id}`)?.credit) === 50,
    (v2?.lines ?? []).map((l) => `${l.ledger.systemKey ?? 'party'} ${l.debit}/${l.credit}`).join('; '),
  )
  check('the old bill is owed 2500 after both', (await owedOn(NO.p1)) === 2500, `${await owedOn(NO.p1)}`)

  // ── The TDS register's rows for them ──
  const report = await tdsRegister.run({ prisma: prisma as never, tx, params: { supplierId: S.supplierId }, rowCap: 5000 })
  const row = (paymentNumber: string) => report.rows.find((r) => r.document === paymentNumber) as Record<string, unknown> | undefined
  const t1 = row(op1.paymentNumber)
  const t2 = row(op2.paymentNumber)
  check(
    'TDS register: the old-bill payment\'s row names the old bill, on a base of amount + TDS, under its own section',
    t1?.billNumber === `Old bill ${NO.p1}` && t1?.theirBillNo === '' && t1?.amount === 1000 && t1?.tds === 100 && t1?.rate === 0.1 && t1?.section === ownSection.section && t1?.source === 'At payment',
    JSON.stringify(t1),
  )
  check(
    'TDS register: with no section of its own, the supplier\'s',
    t2?.billNumber === `Old bill ${NO.p1}` && t2?.amount === 500 && t2?.tds === 50 && t2?.section === supplierSection.section,
    JSON.stringify(t2),
  )
  const searched = await tdsRegister.run({ prisma: prisma as never, tx, params: { supplierId: S.supplierId, q: NO.p1 }, rowCap: 5000 })
  check(
    'TDS register: searching the old bill\'s number finds its payments',
    [op1.paymentNumber, op2.paymentNumber].every((no) => searched.rows.some((r) => r.document === no)),
    searched.rows.map((r) => r.document).join(','),
  )

  // ── An advance set off against a purchase bill and an old bill ──
  const bill98545 = await tx.purchaseInvoice.create({
    data: {
      billNumber: `${TAG}-PB98545`,
      supplierInvoiceNo: NO.pb,
      supplierInvoiceDate: dayValue('2026-11-02'),
      supplierId: S.supplierId,
      billDate: dayValue(TODAY),
      subtotal: 1000,
      taxableAmount: 1000,
      totalAmount: 1000,
      balanceAmount: 1000,
      status: 'UNPAID',
      notes: `TEST ${TAG}`,
      createdById: user.id,
    },
    select: { id: true },
  })
  const adv = await payment({ amount: 1000 })
  await setOffRow(adv.id, { invoiceId: bill98545.id, amount: 300 })
  await setOffRow(adv.id, { openingBillNo: NO.p2, amount: 200 })
  await postDocument(tx, 'SUPPLIER_PAYMENT', adv.id)
  const va = await voucherOf(adv.id)
  check(
    'an advance set off against a purchase bill and an old bill: an AGAINST_REF for each, each dated as its bill, and an ADVANCE for the rest',
    JSON.stringify(refsOf(va)) ===
      JSON.stringify([`AGAINST_REF ${NO.pb} 2026-11-02 300.00`, `AGAINST_REF ${NO.p2} 2025-08-05 200.00`, `ADVANCE ${adv.paymentNumber} ${TODAY} 500.00`].sort()),
    JSON.stringify(refsOf(va)),
  )
  check(
    'its narration names the bill and the old bill',
    va?.narration === `Paid to ${S.name} on account, set off against bill ${NO.pb} and old bill ${NO.p2}`,
    `${va?.narration}`,
  )
  check('the old bill set off against is owed 200 less', (await owedOn(NO.p2)) === 1300, `${await owedOn(NO.p2)}`)

  // ── Set off against an old bill only, in full ──
  const advOld = await payment({ amount: 250 })
  await setOffRow(advOld.id, { openingBillNo: NO.p2, amount: 250 })
  await postDocument(tx, 'SUPPLIER_PAYMENT', advOld.id)
  const vo = await voucherOf(advOld.id)
  check(
    'an advance used up on an old bill: one AGAINST_REF, no ADVANCE, "set off against old bill …"',
    JSON.stringify(refsOf(vo)) === JSON.stringify([`AGAINST_REF ${NO.p2} 2025-08-05 250.00`]) && vo?.narration === `Paid to ${S.name} on account, set off against old bill ${NO.p2}`,
    `${JSON.stringify(refsOf(vo))} ${vo?.narration}`,
  )
  check('the old bill is owed 1050 after both set-offs', (await owedOn(NO.p2)) === 1050, `${await owedOn(NO.p2)}`)

  // ── As before: set off against purchase bills only, and not set off at all ──
  const advBill = await payment({ amount: 600 })
  await setOffRow(advBill.id, { invoiceId: bill98545.id, amount: 100 })
  await postDocument(tx, 'SUPPLIER_PAYMENT', advBill.id)
  const vb = await voucherOf(advBill.id)
  check(
    'an advance set off against a purchase bill only reads exactly as before',
    JSON.stringify(refsOf(vb)) === JSON.stringify([`ADVANCE ${advBill.paymentNumber} ${TODAY} 500.00`, `AGAINST_REF ${NO.pb} 2026-11-02 100.00`].sort()) &&
      vb?.narration === `Paid to ${S.name} on account, set off against bill ${NO.pb}`,
    `${JSON.stringify(refsOf(vb))} ${vb?.narration}`,
  )
  const advNone = await payment({ amount: 100 })
  await postDocument(tx, 'SUPPLIER_PAYMENT', advNone.id)
  const vn = await voucherOf(advNone.id)
  check(
    'an advance not set off: one ADVANCE, "on account", as before',
    JSON.stringify(refsOf(vn)) === JSON.stringify([`ADVANCE ${advNone.paymentNumber} ${TODAY} 100.00`]) && vn?.narration === `Paid to ${S.name} on account`,
    `${JSON.stringify(refsOf(vn))} ${vn?.narration}`,
  )

  // ── Reversing the first old-bill payment ──
  await tx.supplierPayment.update({ where: { id: op1.id }, data: { status: 'REVERSED', reversedAt: new Date(), reversedById: user.id, reversalReason: `TEST ${TAG}` } })
  const rr = await postDocument(tx, 'SUPPLIER_PAYMENT', op1.id)
  const vr = await voucherOf(op1.id)
  check('reversing an old-bill payment cancels its voucher', rr === 'cancelled' && vr?.status === 'CANCELLED', `${rr} ${vr?.status}`)
  check('and the old bill is owed again what it settled (2500 → 3500)', (await owedOn(NO.p1)) === 3500, `${await owedOn(NO.p1)}`)

  // ── Never a wrong date: a number that is no old bill of this supplier is refused, and nothing is written ──
  const notOld: Array<[string, string]> = [
    ['a number with no old bill', NO.ghost],
    ['another supplier\'s old bill', NO.s2],
    ['a bill a document raised', NO.doc],
    ['an old advance', NO.adv],
  ]
  for (const [what, no] of notOld) {
    const gp = await payment({ amount: 10, openingBillNo: no })
    const err = await failure(postDocument(tx, 'SUPPLIER_PAYMENT', gp.id))
    const none = await voucherOf(gp.id)
    check(`posting refuses an old-bill payment of ${what}: OLD_BILL_NOT_IN_BOOKS, nothing written`, err?.code === 'OLD_BILL_NOT_IN_BOOKS' && !none, JSON.stringify(err))
  }
  const advGhost = await payment({ amount: 100 })
  await setOffRow(advGhost.id, { openingBillNo: NO.ghost, amount: 40 })
  const errGhost = await failure(postDocument(tx, 'SUPPLIER_PAYMENT', advGhost.id))
  check(
    'posting refuses an advance set off against a number with no old bill, and writes nothing',
    errGhost?.code === 'OLD_BILL_NOT_IN_BOOKS' && !(await voucherOf(advGhost.id)),
    JSON.stringify(errGhost),
  )
  // A reversed payment's voucher is only cancelled, never written, so a gone old bill does not hold it up.
  const gone = await payment({ amount: 10, openingBillNo: NO.ghost })
  await tx.supplierPayment.update({ where: { id: gone.id }, data: { status: 'REVERSED', reversedAt: new Date(), reversedById: user.id, reversalReason: `TEST ${TAG}` } })
  const goneErr = await failure(postDocument(tx, 'SUPPLIER_PAYMENT', gone.id).then((r) => { if (r !== 'none') throw new Error(`posted: ${r}`) }))
  check('a reversed payment of an old bill that is gone posts nothing and does not fail', goneErr === null, JSON.stringify(goneErr))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
