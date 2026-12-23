import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { lockRow } from '../lib/lockRow'
import { istDay } from '../lib/cheques'
import { leftOnAdvance } from './supplierAdvanceMath'
import type { SetOffInput } from '../schemas/payment.schemas'

export type { SetOffInput }

/**
 * An advance's own reads, and the write that sets it off against a
 * supplier's bills (Supplier Advances Part A, 23 Dec 2026).
 *
 * An advance is a `SupplierPayment` with no bill (`invoiceId` null) — the
 * model and the books already allow it. What is left of one is never stored:
 * it is always its gross amount, less its own `SupplierAdvanceSetOff` rows,
 * less whatever the books already show settled some other way (a refund
 * entered in Accounts as a Receipt against it) — see `leftOnAdvance` in
 * `supplierAdvanceMath.ts`, which stays free of Prisma so this file is the
 * only place that reads the database for it.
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

/**
 * How much of an advance the books already show settled some other way —
 * money refunded and entered in Accounts as a Receipt against it, say — so
 * that `leftOnAdvance` never lets the same money be set off twice.
 *
 * The advance's own voucher carries the party's bill-wise reference for it
 * (an `ADVANCE` or `AGAINST_REF` line keyed on its own `paymentNumber`, as
 * `advanceRefs` in `supplierAdvanceMath.ts` writes it); any OTHER posted
 * voucher that settles against that same reference is what counts here. A
 * payment's own refs are positive (debit, money advanced); a settlement
 * against it is negative — hence the sign flip.
 *
 * The advance's own voucher is excluded by its id, found with one lookup,
 * never by `sourceType`/`sourceId` in the main query's `NOT`: Prisma turns
 * `NOT: { sourceType: 'SUPPLIER_PAYMENT', sourceId: p.id }` into
 * `NOT (sourceType = $1 AND sourceId = $2)`, which is `NULL` — not `TRUE` —
 * for a voucher typed straight in Accounts, where both columns are `NULL`.
 * Postgres drops a row whose test is `NULL` instead of keeping it, so a
 * refund entered there as a Receipt against this advance was silently left
 * out of the sum, and the same money could be set off a second time. A
 * voucher's own id is never `NULL`.
 */
export async function settledElsewhere(
  tx: Tx,
  p: { id: string; supplierId: string; paymentNumber: string }
): Promise<number> {
  const ledger = await tx.ledger.findUnique({ where: { supplierId: p.supplierId }, select: { id: true } })
  if (!ledger) return 0

  const own = await tx.voucher.findFirst({
    where: { sourceType: 'SUPPLIER_PAYMENT', sourceId: p.id },
    select: { id: true },
  })

  const refs = await tx.billRef.findMany({
    where: {
      kind: 'AGAINST_REF',
      billNo: p.paymentNumber,
      ledgerId: ledger.id,
      line: { voucher: { status: 'POSTED', ...(own ? { id: { not: own.id } } : {}) } },
    },
    select: { amount: true },
  })

  const total = refs.reduce((sum, r) => sum + Number(r.amount), 0)
  return round2(-total)
}

/**
 * What is left of one advance: its gross amount (what it was paid, tax
 * deducted on it counted in — the same way `recordPayment` treats a
 * payment's own TDS as money that left the bill), less its set-offs, less
 * what is settled elsewhere. Refuses an ordinary bill payment passed in by
 * mistake.
 */
export async function advanceLeft(
  tx: Tx,
  paymentId: string
): Promise<{ gross: number; setOff: number; elsewhere: number; left: number }> {
  const payment = await tx.supplierPayment.findUnique({
    where: { id: paymentId },
    select: { id: true, paymentNumber: true, supplierId: true, invoiceId: true, amount: true, tdsAmount: true },
  })
  if (!payment) throw new AppError('That advance no longer exists.', 404, 'NOT_FOUND')
  if (payment.invoiceId) {
    throw new AppError(`${payment.paymentNumber} already settles a bill — it is not an advance.`, 409, 'NOT_AN_ADVANCE')
  }

  const gross = round2(Number(payment.amount) + Number(payment.tdsAmount))
  const setOffAgg = await tx.supplierAdvanceSetOff.aggregate({ where: { paymentId }, _sum: { amount: true } })
  const setOff = round2(Number(setOffAgg._sum.amount ?? 0))
  const elsewhere = await settledElsewhere(tx, payment)
  const left = leftOnAdvance(gross, setOff, elsewhere)

  return { gross, setOff, elsewhere, left }
}

/**
 * Every advance still carrying money: posted payments on account, oldest
 * first, with what is left of each. `supplierId` narrows it to one
 * supplier's advances, for the set-off screen's bill picker.
 *
 * One query sums every advance's set-offs together (grouped by payment) to
 * avoid asking once per row; `settledElsewhere` still asks once per advance
 * — there are usually few open advances, and getting the figure right
 * matters more here than saving that one query.
 */
export async function openAdvances(
  tx: Tx,
  supplierId?: string
): Promise<
  Array<{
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
  }>
> {
  const advances = await tx.supplierPayment.findMany({
    where: { status: 'POSTED', invoiceId: null, ...(supplierId ? { supplierId } : {}) },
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

  const open: Array<{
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
  }> = []

  for (const a of advances) {
    const gross = round2(Number(a.amount) + Number(a.tdsAmount))
    const setOff = setOffByPayment.get(a.id) ?? 0
    const elsewhere = await settledElsewhere(tx, { id: a.id, supplierId: a.supplierId, paymentNumber: a.paymentNumber })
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
 */
export async function writeSetOffs(
  tx: Tx,
  advanceId: string,
  input: SetOffInput,
  userId: string
): Promise<{ billIds: string[] }> {
  await lockRow(tx, 'supplierPayment', advanceId)
  const sortedBillIds = [...new Set(input.bills.map((b) => b.billId))].sort()
  for (const id of sortedBillIds) await lockRow(tx, 'purchaseBill', id)

  const advance = await tx.supplierPayment.findUnique({
    where: { id: advanceId },
    select: {
      id: true,
      paymentNumber: true,
      supplierId: true,
      invoiceId: true,
      paymentDate: true,
      amount: true,
      tdsAmount: true,
      status: true,
    },
  })
  if (!advance) throw new AppError('That advance no longer exists.', 404, 'NOT_FOUND')
  if (advance.invoiceId) {
    throw new AppError(`${advance.paymentNumber} already settles a bill — it is not an advance.`, 409, 'NOT_AN_ADVANCE')
  }
  if (advance.status === 'REVERSED') {
    throw new AppError(`${advance.paymentNumber} has been reversed. It cannot be set off.`, 409, 'REVERSED')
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

  if (setOffDay < istDay(advance.paymentDate)) {
    throw new AppError(`${advance.paymentNumber} is dated after this set-off. Check the date.`, 400, 'SET_OFF_BEFORE_ADVANCE')
  }

  const { left } = await advanceLeft(tx, advanceId)
  const askedTotal = round2(input.bills.reduce((sum, b) => sum + b.amount, 0))
  if (askedTotal > left) {
    throw new AppError(
      `Only ${inr(left)} of ${advance.paymentNumber} is left to set off; ${inr(askedTotal)} was asked for.`,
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

  return { billIds: input.bills.map((b) => b.billId) }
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
