import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'

/**
 * TDS still to deduct from a supplier (owner, 12 Dec 2026).
 *
 * When a job worker's bill takes the year past their section's yearly limit,
 * its TDS also covers the year's earlier bills that went without (the
 * catch-up). What that bill cannot carry — a bill never carries more TDS than
 * it comes to — is not left as a note: it is carried on the supplier as
 * pending TDS. Their next bill, or a payment that leaves room on its bill,
 * takes it automatically, and the TDS register lists it until it is deducted.
 *
 * Kept as entries, not one figure: + carried (by the bill it arose on), −
 * taken (by the bill or payment that deducted it). What is pending is their
 * sum. Cancelling a bill or reversing a payment removes its entries.
 */

type Tx = Prisma.TransactionClient
const round2 = (n: number) => Math.round(n * 100) / 100

/** What is still to deduct from a supplier, and the section it was carried under (the latest). */
export async function pendingTdsOf(db: Tx, supplierId: string) {
  const [sum, last] = await Promise.all([
    db.pendingTds.aggregate({ where: { supplierId }, _sum: { amount: true } }),
    db.pendingTds.findFirst({ where: { supplierId, amount: { gt: 0 } }, orderBy: { createdAt: 'desc' }, select: { tdsSectionId: true, tdsSection: { select: { section: true } } } }),
  ])
  return { amount: round2(Number(sum._sum.amount ?? 0)), sectionId: last?.tdsSectionId ?? null, section: last?.tdsSection?.section ?? null }
}

/** One supplier's pending TDS at a time: two bills booked together must not both take it. */
async function lockSupplier(tx: Tx, supplierId: string) {
  await tx.$queryRaw`SELECT 1 FROM ld_erp.suppliers WHERE id = ${supplierId} FOR UPDATE`
}

/** Carry TDS a bill could not take. */
export async function carryTds(tx: Tx, a: { supplierId: string; tdsSectionId: string | null; amount: number; billId: string; note: string }) {
  if (!(a.amount > 0.005)) return null
  await lockSupplier(tx, a.supplierId)
  return tx.pendingTds.create({ data: { supplierId: a.supplierId, tdsSectionId: a.tdsSectionId, amount: round2(a.amount), billId: a.billId, note: a.note } })
}

/**
 * How much of a supplier's pending TDS a bill or payment can take, given the
 * room it has, with the supplier locked so the figure holds until it is taken.
 */
export async function pendingTdsToTake(tx: Tx, supplierId: string, room: number) {
  await lockSupplier(tx, supplierId)
  const p = await pendingTdsOf(tx, supplierId)
  return { ...p, take: p.amount > 0.005 ? round2(Math.max(0, Math.min(p.amount, room))) : 0 }
}

/** Record what a bill or payment took. */
export async function takeTds(tx: Tx, a: { supplierId: string; tdsSectionId: string | null; amount: number; billId?: string | null; paymentId?: string | null; note: string }) {
  if (!(a.amount > 0.005)) return null
  return tx.pendingTds.create({ data: { supplierId: a.supplierId, tdsSectionId: a.tdsSectionId, amount: -round2(a.amount), billId: a.billId ?? null, paymentId: a.paymentId ?? null, note: a.note } })
}

/**
 * A bill cancelled or a payment reversed: its entries go. Refused when TDS it
 * carried has already been deducted elsewhere — that deduction stands.
 */
export async function undoPendingTds(tx: Tx, where: { billId?: string; paymentId?: string }, label: string) {
  const mine = await tx.pendingTds.findMany({ where, select: { id: true, supplierId: true } })
  if (!mine.length) return
  await lockSupplier(tx, mine[0].supplierId)
  await tx.pendingTds.deleteMany({ where })
  const left = await pendingTdsOf(tx, mine[0].supplierId)
  if (left.amount < -0.005) {
    throw new AppError(
      `${label} carried pending TDS that has since been deducted on a later bill or payment (₹${(-left.amount).toFixed(2)}). Cancel that one first, so the deduction is not lost.`,
      409,
      'PENDING_TDS_TAKEN',
    )
  }
}
