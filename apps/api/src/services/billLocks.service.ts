import type { Prisma } from '@prisma/client'
import { lockRow, lockRowNoKey } from '../lib/lockRow'

/**
 * Locks what a bill draws on — its receipts, then its supplier, then its POs,
 * each in id order — before anything is counted (owner, 11 Dec 2026: no
 * duplicate bill, ever).
 *
 * Without it two bills saved at the same moment for the same receipt both
 * counted "nothing billed yet" and both saved: the supplier paid twice and the
 * input credit claimed twice. With it the second waits for the first, then
 * finds the receipt billed and is refused, naming the bill. Receipts and POs
 * are locked in the same order everywhere, so two bills never wait on each other.
 *
 * The supplier comes before the POs (14 Dec 2026), as a receipt takes them
 * (receipt → supplier → PO): a bill's pending TDS locks its supplier later
 * on, and taking it only then, after the POs, deadlocked against a receipt on
 * the same PO that already held the supplier.
 */
export async function lockBillSources(
  tx: Prisma.TransactionClient,
  args: { supplierId: string; grnLineIds: string[]; poLineIds: string[] },
): Promise<void> {
  const grnLines = args.grnLineIds.length
    ? await tx.gRNLine.findMany({ where: { id: { in: [...new Set(args.grnLineIds)] } }, select: { grnId: true, poLine: { select: { poId: true } } } })
    : []
  const poLines = args.poLineIds.length
    ? await tx.purchaseOrderLine.findMany({ where: { id: { in: [...new Set(args.poLineIds)] } }, select: { poId: true } })
    : []
  const grnIds = [...new Set(grnLines.map((l) => l.grnId))].sort()
  const poIds = [...new Set([...grnLines.map((l) => l.poLine?.poId), ...poLines.map((l) => l.poId)].filter((id): id is string => !!id))].sort()
  for (const id of grnIds) await lockRow(tx, 'grn', id)
  await lockRowNoKey(tx, 'supplier', args.supplierId)
  for (const id of poIds) await lockRowNoKey(tx, 'purchaseOrder', id)
}
