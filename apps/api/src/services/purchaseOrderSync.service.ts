/**
 * An order's received and billed figures, and its status, read off the
 * receipts and bills underneath it. Moved here from purchase.routes.ts
 * unchanged so the debit-note routes can bring an order up to date too.
 */
import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'

const round3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * How much of each order line has actually arrived, counted from the
 * receipts themselves rather than from a running total on the order.
 *
 * Summed from `receivedQty` — the whole delivery, rejects included — not
 * from `acceptedQty`. A reject is still a dispute over goods that turned up,
 * not goods the supplier still owes: the order does not stay open waiting
 * for a replacement that was never promised, and the line's own "still due"
 * is worked out against what showed up at the gate, the same figure the
 * bill it is settled against is capped by. What was actually taken into
 * stock is a different question, answered by `acceptedQty` on the receipt
 * line itself wherever stock is the thing being moved.
 *
 * The stored `receivedQty` is a convenience for the order screen; this is the
 * figure every decision is made against, for the same reason a stock balance is
 * summed from its movements — a total somebody keeps updating is a total that
 * can drift away from the documents underneath it.
 *
 * A cancelled receipt is left out, which is what lets a cancellation give the
 * quantity back to the order.
 */
export async function receivedByPoLine(
  tx: Prisma.TransactionClient,
  poLineIds: string[]
): Promise<Map<string, number>> {
  if (poLineIds.length === 0) return new Map()

  const sums = await tx.gRNLine.groupBy({
    by: ['poLineId'],
    where: { poLineId: { in: poLineIds }, grn: { status: { not: 'CANCELLED' } } },
    _sum: { receivedQty: true },
  })

  return new Map(sums.map((s) => [s.poLineId as string, Number(s._sum.receivedQty ?? 0)]))
}

/**
 * How much of each service order line has been billed, on bills that are not
 * cancelled. A service is never received at the gate, so this is the measure
 * of work done against the order.
 */
export async function billedByPoLine(
  tx: Prisma.TransactionClient,
  poLineIds: string[],
  excludeBillId?: string
): Promise<Map<string, number>> {
  if (poLineIds.length === 0) return new Map()

  const sums = await tx.purchaseInvoiceLine.groupBy({
    by: ['poLineId'],
    where: {
      poLineId: { in: poLineIds },
      bill: { status: { not: 'CANCELLED' } },
      ...(excludeBillId ? { billId: { not: excludeBillId } } : {}),
    },
    _sum: { qty: true },
  })

  return new Map(sums.map((s) => [s.poLineId as string, Number(s._sum.qty ?? 0)]))
}

/**
 * Puts the order back in step with what has been received.
 *
 * Called after every receipt, every cancellation, and every short-close, so
 * the order's status and its pending quantities are a reading of the receipts
 * rather than a guess made at the time. Rejected goods still count as
 * received: the supplier sent them, and a receipt with a rejection on it is
 * a quality dispute settled with a debit note, not a shortfall the order
 * keeps waiting on. A line ordered at 10 and delivered at 10 — 2 of them
 * refused — is not owed another 2; it is done, and the 2 are the debit
 * note's problem now.
 *
 * A line closed short counts as done here without counting as received: its
 * `pendingQty` is pinned at 0 regardless of the ordered-versus-received
 * arithmetic that decides every other line, and it does not hold the order
 * back from COMPLETED the way an ordinary shortfall would.
 */
export async function syncOrderFromReceipts(tx: Prisma.TransactionClient, poId: string) {
  const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: true } })
  if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')

  // A service has no goods receipt: what it has billed is what is done.
  const received =
    po.isService
      ? await billedByPoLine(
          tx,
          po.lines.map((l) => l.id)
        )
      : await receivedByPoLine(
          tx,
          po.lines.map((l) => l.id)
        )

  let anyReceived = false
  let allComplete = true

  for (const line of po.lines) {
    const got = received.get(line.id) ?? 0
    const ordered = Number(line.qty)

    if (got > 0) anyReceived = true
    if (!line.shortClosed && got < ordered) allComplete = false

    await tx.purchaseOrderLine.update({
      where: { id: line.id },
      data: {
        receivedQty: got,
        pendingQty: line.shortClosed ? 0 : round3(Math.max(0, ordered - got)),
      },
    })
  }

  // A cancelled order stays cancelled. Receiving against one is refused long
  // before this runs, so the only way to be here is the cancellation of an old
  // receipt — and that must not quietly reopen the order.
  const status =
    po.status === 'CANCELLED'
      ? 'CANCELLED'
      : anyReceived
        ? allComplete
          ? 'COMPLETED'
          : 'PARTIALLY_RECEIVED'
        : 'SENT'

  return tx.purchaseOrder.update({ where: { id: po.id }, data: { status } })
}
