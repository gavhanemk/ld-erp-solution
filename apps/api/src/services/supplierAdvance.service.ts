import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { lockRow, lockRowNoKey } from '../lib/lockRow'
import { istDay } from '../lib/cheques'
import { leftOnAdvance } from './supplierAdvanceMath'
import { booksSettings, dayText } from './accounts/books.service'
import { oldBillOwed, refuseSameNumber } from './oldBills.service'
import type { SetOffInput } from '../schemas/payment.schemas'

export type { SetOffInput }

/**
 * An advance's own reads, and the write that sets it off against a
 * supplier's bills (Supplier Advances Part A, 23 Dec 2026).
 *
 * An advance is a `SupplierPayment` with no purchase bill (`invoiceId` null)
 * and no old bill number (`openingBillNo` null, Part B) — `advanceWhere` and
 * `isAdvance` below; every advance rule asks one of them, never "no bill"
 * alone, since a payment of an old bill has no purchase bill either. What is
 * left of one is never stored: it is always its gross amount, less its own
 * `SupplierAdvanceSetOff` rows, less whatever the books already show settled
 * some other way (a refund entered in Accounts as a Receipt against it) —
 * see `leftOnAdvance` in `supplierAdvanceMath.ts`, which stays free of
 * Prisma so this file is the only place that reads the database for it.
 *
 * This file writes `supplier_advance_set_offs` rows only. It does not sync a
 * bill's own totals and does not rewrite the advance's voucher — the route
 * (Task 5) does both, in the same transaction, once these checks have
 * passed.
 */

type Tx = Prisma.TransactionClient

/** Two decimal places, the way money is kept everywhere else in the books. */
const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100

/** "₹7,500.00" — how every figure in a set-off message is written. */
const inr = (n: number): string => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * The advance test, as a query: a payment with no purchase bill and no old
 * bill number (Supplier Old Bills Part B, 24 Dec 2026). A payment of an old
 * bill has no purchase bill either, so "`invoiceId` null" alone would take it
 * for an advance. Both are plain `IS NULL` tests — nothing here is a `NOT` on
 * a nullable column.
 */
export const advanceWhere = { invoiceId: null, openingBillNo: null } satisfies Prisma.SupplierPaymentWhereInput

/** The advance test, on a payment already read: `advanceWhere` in code. */
export function isAdvance(p: { invoiceId: string | null; openingBillNo: string | null }): boolean {
  return p.invoiceId == null && p.openingBillNo == null
}

/**
 * The refusal for a payment that is not an advance. A purchase-bill payment
 * keeps Part A's words exactly; a payment of an old bill names that bill.
 */
function notAnAdvance(p: { paymentNumber: string; openingBillNo: string | null }): AppError {
  const what = p.openingBillNo ? `old bill ${p.openingBillNo}` : 'a bill'
  return new AppError(`${p.paymentNumber} already settles ${what} — it is not an advance.`, 409, 'NOT_AN_ADVANCE')
}

/**
 * Σ `amount` of a bill's set-off rows — the same figure every place that
 * sums a bill's payments now has to add in, so an advance set off against a
 * bill counts exactly like a payment against it. Zero for every bill that
 * has never had one. `asOfEnd` lets a historical read (a snapshot, a report
 * as of a day) leave out set-offs written after that day.
 */
export async function billSetOffTotal(tx: Tx, billId: string, asOfEnd?: Date): Promise<number> {
  const agg = await tx.supplierAdvanceSetOff.aggregate({
    where: { invoiceId: billId, ...(asOfEnd ? { setOffDate: { lte: asOfEnd } } : {}) },
    _sum: { amount: true },
  })
  return round2(Number(agg._sum.amount ?? 0))
}

/** Who an advance is, as far as the books are concerned. */
type AdvanceKey = { id: string; supplierId: string; paymentNumber: string }

/** What the books show settled on one advance some other way, and by which entries. */
export type SettledElsewhere = { amount: number; voucherNos: string[] }

/**
 * How much of each advance the books already show settled some other way —
 * money refunded and entered in Accounts as a Receipt against it, say — so
 * that `leftOnAdvance` never lets the same money be set off twice. With the
 * voucher numbers of those entries, for a refusal that has to name them.
 *
 * The advance's own voucher carries the party's bill-wise reference for it
 * (an `ADVANCE` or `AGAINST_REF` line keyed on its own `paymentNumber`, as
 * `advanceRefs` in `supplierAdvanceMath.ts` writes it); any OTHER posted
 * voucher that settles against that same reference, on that supplier's
 * ledger, is what counts here. A payment's own refs are positive (debit,
 * money advanced); a settlement against it is negative — hence the sign flip.
 *
 * The advance's own voucher is left out by its id, never by
 * `sourceType`/`sourceId` in a `NOT`: Prisma turns
 * `NOT: { sourceType: 'SUPPLIER_PAYMENT', sourceId: p.id }` into
 * `NOT (sourceType = $1 AND sourceId = $2)`, which is `NULL` — not `TRUE` —
 * for a voucher typed straight in Accounts, where both columns are `NULL`.
 * Postgres drops a row whose test is `NULL` instead of keeping it, so a
 * refund entered there as a Receipt against an advance was silently left
 * out of the sum, and the same money could be set off a second time. A
 * voucher's own id is never `NULL`.
 *
 * Any number of advances in a fixed handful of queries (final review, 24 Dec
 * 2026) — the suppliers' ledgers, the advances' own vouchers, then every
 * bill reference against their numbers at once — instead of three for each
 * advance, since the Outstanding and Payments made lists read every open
 * advance on every load. One advance is simply a list of one, so
 * `settledElsewhere` and `advanceLeft` give exactly what `openAdvances` does.
 * Each advance's own voucher is left out for that advance alone, as the
 * one-at-a-time read did.
 */
async function settledElsewhereOf(tx: Tx, advances: AdvanceKey[]): Promise<Map<string, SettledElsewhere>> {
  const out = new Map<string, SettledElsewhere>(advances.map((a) => [a.id, { amount: 0, voucherNos: [] }]))
  if (!advances.length) return out

  const ledgers = await tx.ledger.findMany({
    where: { supplierId: { in: [...new Set(advances.map((a) => a.supplierId))] } },
    select: { id: true, supplierId: true },
  })
  const ledgerOf = new Map(ledgers.map((l) => [l.supplierId as string, l.id]))
  // A supplier with no ledger yet has nothing in the books to settle against.
  const inBooks = advances.filter((a) => ledgerOf.has(a.supplierId))
  if (!inBooks.length) return out

  const own = await tx.voucher.findMany({
    where: { sourceType: 'SUPPLIER_PAYMENT', sourceId: { in: inBooks.map((a) => a.id) } },
    select: { id: true, sourceId: true },
  })
  const ownVoucherOf = new Map(own.map((v) => [v.sourceId as string, v.id]))

  const refs = await tx.billRef.findMany({
    where: {
      kind: 'AGAINST_REF',
      billNo: { in: [...new Set(inBooks.map((a) => a.paymentNumber))] },
      ledgerId: { in: [...new Set(inBooks.map((a) => ledgerOf.get(a.supplierId) as string))] },
      line: { voucher: { status: 'POSTED' } },
    },
    select: { ledgerId: true, billNo: true, amount: true, line: { select: { voucher: { select: { id: true, voucherNo: true } } } } },
  })

  // A reference counts for the advance whose number it carries on that
  // advance's own supplier's ledger — never another supplier's.
  const advanceAt = new Map(inBooks.map((a) => [`${ledgerOf.get(a.supplierId)}|${a.paymentNumber}`, a]))
  const totals = new Map<string, number>()
  for (const r of refs) {
    const a = advanceAt.get(`${r.ledgerId}|${r.billNo}`)
    const voucher = r.line?.voucher
    if (!a || !voucher || voucher.id === ownVoucherOf.get(a.id)) continue
    totals.set(a.id, (totals.get(a.id) ?? 0) + Number(r.amount))
    const row = out.get(a.id) as SettledElsewhere
    if (!row.voucherNos.includes(voucher.voucherNo)) row.voucherNos.push(voucher.voucherNo)
  }
  for (const [id, total] of totals) {
    const row = out.get(id) as SettledElsewhere
    row.amount = round2(-total)
    row.voucherNos.sort()
  }
  return out
}

/** `settledElsewhereOf` for one advance: the amount only. */
export async function settledElsewhere(tx: Tx, p: AdvanceKey): Promise<number> {
  return ((await settledElsewhereOf(tx, [p])).get(p.id) as SettledElsewhere).amount
}

/**
 * `settledElsewhereOf` for one advance, with the voucher numbers that settled
 * it — what the reverse and delete guards need to tell the clerk which
 * Accounts entry to cancel first.
 */
export async function settledElsewhereDetail(tx: Tx, p: AdvanceKey): Promise<SettledElsewhere> {
  return (await settledElsewhereOf(tx, [p])).get(p.id) as SettledElsewhere
}

/**
 * What is left of one advance: its gross amount (what it was paid, tax
 * deducted on it counted in — the same way `recordPayment` treats a
 * payment's own TDS as money that left the bill), less its set-offs, less
 * what is settled elsewhere. Refuses a bill payment or an old-bill payment
 * passed in by mistake (`isAdvance`).
 */
export async function advanceLeft(
  tx: Tx,
  paymentId: string
): Promise<{ gross: number; setOff: number; elsewhere: number; left: number }> {
  const payment = await tx.supplierPayment.findUnique({
    where: { id: paymentId },
    select: { id: true, paymentNumber: true, supplierId: true, invoiceId: true, openingBillNo: true, amount: true, tdsAmount: true },
  })
  if (!payment) throw new AppError('That advance no longer exists.', 404, 'NOT_FOUND')
  if (!isAdvance(payment)) throw notAnAdvance(payment)

  const gross = round2(Number(payment.amount) + Number(payment.tdsAmount))
  const setOffAgg = await tx.supplierAdvanceSetOff.aggregate({ where: { paymentId }, _sum: { amount: true } })
  const setOff = round2(Number(setOffAgg._sum.amount ?? 0))
  const elsewhere = await settledElsewhere(tx, payment)
  const left = leftOnAdvance(gross, setOff, elsewhere)

  return { gross, setOff, elsewhere, left }
}

/** One advance still carrying money, as `openAdvances` lists it. */
export type OpenAdvance = {
  id: string
  paymentNumber: string
  paymentDate: Date
  supplier: { id: string; name: string }
  purchaseOrder: { id: string; poNumber: string } | null
  amount: number
  tdsAmount: number
  setOff: number
  elsewhere: number
  left: number
}

/**
 * Every advance still carrying money: posted payments on account
 * (`advanceWhere` — no purchase bill, no old bill), oldest first, with what
 * is left of each. `supplierId` narrows it to one supplier's advances, for
 * the set-off screen's bill picker.
 *
 * The same few queries however many advances there are (final review, 24
 * Dec 2026): the advances, their set-offs summed together (grouped by
 * payment), then what the books show settled elsewhere on all of them at
 * once (`settledElsewhereOf`). An advance its set-offs have already used up
 * is left out before that last read: nothing the books say can bring it back
 * (`leftOnAdvance` never gives more than the gross less the set-offs), so
 * the figures are exactly what `advanceLeft` gives one at a time.
 */
export async function openAdvances(tx: Tx, supplierId?: string): Promise<OpenAdvance[]> {
  const advances = await tx.supplierPayment.findMany({
    where: { status: 'POSTED', ...advanceWhere, ...(supplierId ? { supplierId } : {}) },
    orderBy: [{ paymentDate: 'asc' }, { paymentNumber: 'asc' }],
    select: {
      id: true,
      paymentNumber: true,
      paymentDate: true,
      supplierId: true,
      amount: true,
      tdsAmount: true,
      supplier: { select: { id: true, name: true } },
      purchaseOrder: { select: { id: true, poNumber: true } },
    },
  })
  if (!advances.length) return []

  const sums = await tx.supplierAdvanceSetOff.groupBy({
    by: ['paymentId'],
    where: { paymentId: { in: advances.map((a) => a.id) } },
    _sum: { amount: true },
  })
  const setOffByPayment = new Map(sums.map((s) => [s.paymentId, round2(Number(s._sum.amount ?? 0))]))

  const figures = advances.map((a) => ({
    a,
    gross: round2(Number(a.amount) + Number(a.tdsAmount)),
    setOff: setOffByPayment.get(a.id) ?? 0,
  }))
  const stillOpen = figures.filter((f) => round2(f.gross - f.setOff) > 0)
  if (!stillOpen.length) return []

  const elsewhereOf = await settledElsewhereOf(
    tx,
    stillOpen.map(({ a }) => ({ id: a.id, supplierId: a.supplierId, paymentNumber: a.paymentNumber }))
  )

  const open: OpenAdvance[] = []
  for (const { a, gross, setOff } of stillOpen) {
    const elsewhere = (elsewhereOf.get(a.id) as SettledElsewhere).amount
    const left = leftOnAdvance(gross, setOff, elsewhere)
    if (left > 0) {
      open.push({
        id: a.id,
        paymentNumber: a.paymentNumber,
        paymentDate: a.paymentDate,
        supplier: a.supplier,
        purchaseOrder: a.purchaseOrder,
        amount: Number(a.amount),
        tdsAmount: Number(a.tdsAmount),
        setOff,
        elsewhere,
        left,
      })
    }
  }
  return open
}

/**
 * Sets one advance off against one or more of its supplier's bills: every
 * check, then the rows. Does not sync the bills it clears or rewrite the
 * advance's voucher — the route (Task 5) does both next, now that the
 * amounts are known to be good.
 *
 * Locks the advance, then every bill named, in sorted id order, before
 * reading anything — so two clerks setting off the same advance (or the same
 * bill, from two advances) at the same moment queue up instead of both
 * reading the figures before either writes and between them clearing more
 * than either bill or advance actually has (Review Focus 1).
 *
 * Old bills too (Supplier Old Bills Part B, 24 Dec 2026): `oldBills` names
 * bills still unpaid from the old books by number. What each owes is read
 * from the books (`oldBillOwed`), so the supplier is locked before they are
 * read — after the advance and the bills, since every old-bill write takes
 * the supplier last — and only when the call names an old bill. A call
 * without `oldBills` reads, checks and writes exactly as before. Returns the
 * old bill numbers as the books spell them, in the order sent.
 */
export async function writeSetOffs(
  tx: Tx,
  advanceId: string,
  input: SetOffInput,
  userId: string
): Promise<{ billIds: string[]; oldBillNos: string[] }> {
  await lockRow(tx, 'supplierPayment', advanceId)
  const sortedBillIds = [...new Set(input.bills.map((b) => b.billId))].sort()
  for (const id of sortedBillIds) await lockRow(tx, 'purchaseBill', id)
  const oldLines = input.oldBills ?? []

  const advance = await tx.supplierPayment.findUnique({
    where: { id: advanceId },
    select: {
      id: true,
      paymentNumber: true,
      supplierId: true,
      invoiceId: true,
      openingBillNo: true,
      paymentDate: true,
      amount: true,
      tdsAmount: true,
      status: true,
    },
  })
  if (!advance) throw new AppError('That advance no longer exists.', 404, 'NOT_FOUND')
  if (!isAdvance(advance)) throw notAnAdvance(advance)
  if (advance.status === 'REVERSED') {
    throw new AppError(`${advance.paymentNumber} has been reversed. It cannot be set off.`, 409, 'REVERSED')
  }
  // An advance dated before the books start never reached them (posting
  // leaves out everything before that day), so clearing a bill that is in
  // the books with it would put the bill and the books out of step. Pay
  // advance refuses such a date; this catches one the books start was moved
  // past after it was paid (final review, 24 Dec 2026).
  const books = await booksSettings(tx)
  if (books.booksStart && istDay(advance.paymentDate) < books.booksStart) {
    throw new AppError(
      `${advance.paymentNumber} is dated before the books start on ${dayText(books.booksStart)}. Money paid ahead before then belongs in Accounts → Opening, so it cannot be set off here.`,
      400,
      'BEFORE_BOOKS_START'
    )
  }

  const setOffDate = input.setOffDate ?? new Date()
  const setOffDay = istDay(setOffDate)
  const advanceTds = Number(advance.tdsAmount)

  for (const line of input.bills) {
    const bill = await tx.purchaseInvoice.findUnique({
      where: { id: line.billId },
      select: {
        id: true,
        billNumber: true,
        supplierId: true,
        status: true,
        billDate: true,
        totalAmount: true,
        tdsAmount: true,
        noteAdjustment: true,
      },
    })
    if (!bill) throw new AppError('That bill no longer exists.', 404, 'NOT_FOUND')

    if (bill.supplierId !== advance.supplierId) {
      throw new AppError(
        `${bill.billNumber} is not this supplier's bill — it cannot be set off against ${advance.paymentNumber}.`,
        400,
        'OTHER_SUPPLIER'
      )
    }
    if (bill.status === 'CANCELLED') {
      throw new AppError(`${bill.billNumber} is cancelled. Nothing is owed on it.`, 409, 'BILL_CANCELLED')
    }
    if (setOffDay < istDay(bill.billDate)) {
      throw new AppError(`${bill.billNumber} is dated after this set-off. Check the date.`, 400, 'SET_OFF_BEFORE_BILL')
    }
    if (advanceTds > 0 && Number(bill.tdsAmount) > 0) {
      throw new AppError(
        `${advance.paymentNumber} already has tax deducted on it, and ${bill.billNumber} already has ${inr(Number(bill.tdsAmount))} deducted too — tax cannot come off twice on the same money.`,
        400,
        'TDS_ALREADY_ON_BILL'
      )
    }

    // The same ceiling `recordPayment` checks before accepting a payment —
    // what earlier posted payments already settled, plus every posted note,
    // plus (new here) every earlier set-off against this bill.
    const paidAgg = await tx.supplierPayment.aggregate({
      where: { invoiceId: bill.id, status: 'POSTED' },
      _sum: { amount: true, tdsAmount: true },
    })
    const alreadyPaid = round2(Number(paidAgg._sum.amount ?? 0) + Number(paidAgg._sum.tdsAmount ?? 0))
    const settleable = round2(Number(bill.totalAmount) - Number(bill.tdsAmount) - Number(bill.noteAdjustment))
    const setOffSoFar = await billSetOffTotal(tx, bill.id)
    const owed = round2(settleable - alreadyPaid - setOffSoFar)

    if (line.amount > owed) {
      throw new AppError(
        `Only ${inr(owed)} is owed on ${bill.billNumber}; ${inr(round2(line.amount))} was asked to be set off.`,
        400,
        'OVER_BILL'
      )
    }
  }

  // Old bills (Part B), after the purchase bills: none in a call made the way
  // Part A makes it, so nothing here runs for one.
  const oldBillNos: string[] = []
  if (oldLines.length) {
    // An old bill goes down only in the books, so a set-off that cannot reach
    // them would leave it owed in full and let it be cleared again.
    if (!books.booksStart) {
      throw new AppError('Set the books start date in Accounts first.', 400, 'BOOKS_NOT_STARTED')
    }
    await lockRowNoKey(tx, 'supplier', advance.supplierId)
    for (const line of oldLines) {
      const bill = await oldBillOwed(tx, advance.supplierId, line.billNo)
      refuseSameNumber(bill)
      if (setOffDay < bill.billDate) {
        throw new AppError(`Old bill ${bill.billNo} is dated after this set-off. Check the date.`, 400, 'SET_OFF_BEFORE_BILL')
      }
      if (line.amount > bill.owed) {
        throw new AppError(
          `Only ${inr(bill.owed)} is owed on old bill ${bill.billNo}; ${inr(round2(line.amount))} was asked to be set off.`,
          400,
          'OVER_BILL'
        )
      }
      oldBillNos.push(bill.billNo)
    }
  }

  if (setOffDay < istDay(advance.paymentDate)) {
    throw new AppError(`${advance.paymentNumber} is dated after this set-off. Check the date.`, 400, 'SET_OFF_BEFORE_ADVANCE')
  }

  const { left } = await advanceLeft(tx, advanceId)
  // Purchase bills and old bills together come out of what is left.
  const askedTotal = round2(
    input.bills.reduce((sum, b) => sum + b.amount, 0) + oldLines.reduce((sum, b) => sum + b.amount, 0)
  )
  if (askedTotal > left) {
    throw new AppError(
      `Only ${inr(left)} of ${advance.paymentNumber}'s balance can be set off; ${inr(askedTotal)} was asked for.`,
      400,
      'MORE_THAN_LEFT'
    )
  }

  // Setting the same advance off against the same bill a second time (T3a)
  // adds to the row already there — its first setOffDate stands, and so
  // does its first note unless this call gives a new one.
  const note = input.note?.trim() || null
  for (const line of input.bills) {
    await tx.supplierAdvanceSetOff.upsert({
      where: { paymentId_invoiceId: { paymentId: advanceId, invoiceId: line.billId } },
      create: {
        paymentId: advanceId,
        invoiceId: line.billId,
        amount: round2(line.amount),
        setOffDate,
        note,
        createdById: userId,
      },
      update: {
        amount: { increment: round2(line.amount) },
        ...(note ? { note } : {}),
      },
    })
  }
  // An old bill the same way, by its number as the books spell it.
  for (const [i, line] of oldLines.entries()) {
    const openingBillNo = oldBillNos[i]
    await tx.supplierAdvanceSetOff.upsert({
      where: { paymentId_openingBillNo: { paymentId: advanceId, openingBillNo } },
      create: {
        paymentId: advanceId,
        invoiceId: null,
        openingBillNo,
        amount: round2(line.amount),
        setOffDate,
        note,
        createdById: userId,
      },
      update: {
        amount: { increment: round2(line.amount) },
        ...(note ? { note } : {}),
      },
    })
  }

  return { billIds: input.bills.map((b) => b.billId), oldBillNos }
}

/**
 * Undoes one set-off row. Locks the advance first, in the same order
 * `writeSetOffs` does, then the bill it cleared when it cleared one, before
 * reading or deleting anything — so a `writeSetOffs` or another
 * `deleteSetOff` on the same advance queues up instead of racing the sync
 * and voucher rewrite the route does next (Task 5), and two deletes of the
 * same row never both reach the database at once.
 *
 * `NOT_FOUND` both when the row is simply gone — including a second,
 * concurrent delete of the very same row, which waits on the advance lock
 * and then finds nothing, never a raw Prisma "record not found" — and when
 * the row belongs to a different advance.
 */
export async function deleteSetOff(
  tx: Tx,
  advanceId: string,
  setOffId: string
): Promise<{ billId: string | null; amount: number }> {
  await lockRow(tx, 'supplierPayment', advanceId)

  const row = await tx.supplierAdvanceSetOff.findUnique({
    where: { id: setOffId },
    select: { id: true, paymentId: true, invoiceId: true, amount: true },
  })
  if (!row || row.paymentId !== advanceId) {
    throw new AppError('That set-off no longer exists.', 404, 'NOT_FOUND')
  }

  if (row.invoiceId) await lockRow(tx, 'purchaseBill', row.invoiceId)

  await tx.supplierAdvanceSetOff.delete({ where: { id: setOffId } })
  return { billId: row.invoiceId, amount: round2(Number(row.amount)) }
}

/**
 * Whether an advance has ever been set off — the delete-the-advance guard
 * asks this. Assumes the caller already holds the advance's lock
 * (`lockRow(tx, 'supplierPayment', paymentId)`), the same as `writeSetOffs`
 * and `deleteSetOff` take before touching its set-offs.
 */
export async function hasSetOffs(tx: Tx, paymentId: string): Promise<boolean> {
  const row = await tx.supplierAdvanceSetOff.findFirst({ where: { paymentId }, select: { id: true } })
  return row !== null
}
