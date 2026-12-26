import type { Prisma } from '@prisma/client'
import { REPLACE_CUT_WHO } from '@ld-erp/shared'
import { AppError } from '../../middleware/errorHandler'
import { writeLinks } from './traceLinks.service'

type Tx = Prisma.TransactionClient

/*
 * Replace (Step 6 of the after-cutting work, 24 Dec 2026; the owner's decision 1): a bundle's rejected pieces are cut
 * again through the normal cutting issue and Receive cut. The new bundles get their own numbers and a link to the
 * original, whose pieces stay rejected. A replacement cut is more than the order plans, so it is for the production
 * manager, Operations, the Store Manager or an admin (the owner, 24 Dec 2026), and never more than the bundle's
 * rejected pieces not already being replaced.
 */

/** What a bundle has rejected now, and what is already being (or was) cut again for it. */
export async function replaceable(tx: Tx, bundleId: string) {
  const [rej, cuts] = await Promise.all([
    tx.wipEntry.aggregate({ where: { bundleId, bucket: 'REJECTED' }, _sum: { qty: true } }),
    tx.cuttingOrder.aggregate({ where: { replacesBundleId: bundleId, receiptOfId: null, status: { not: 'CANCELLED' } }, _sum: { replacesQty: true } }),
  ])
  const rejected = rej._sum.qty ?? 0
  const replacing = cuts._sum.replacesQty ?? 0
  return { rejected, replacing, left: Math.max(0, rejected - replacing) }
}

/** A cutting issue that replaces a bundle's rejected pieces: checked, and what to keep on the issue. */
export async function replacementFor(
  tx: Tx,
  moId: string,
  line: { id: string; style: { code: string }; color: string },
  d: { replaces?: { bundleId: string; qty: number } | null; planned?: Array<{ sizeId: string; qty: number }>; pieces?: number },
  mayReplace: boolean,
) {
  if (!d.replaces) return null
  if (!mayReplace) throw new AppError(`Replacing rejected pieces cuts more than the order plans, so it is for ${REPLACE_CUT_WHO}.`, 403, 'NEEDS_APPROVAL')
  const b = await tx.productionBundle.findUnique({ where: { id: d.replaces.bundleId }, select: { id: true, code: true, moId: true, moLineId: true, sizeId: true, size: { select: { code: true } } } })
  if (!b || b.moId !== moId || b.moLineId !== line.id) throw new AppError(`That bundle is not ${line.style.code} ${line.color} on this order.`, 400, 'BAD_REPLACE')
  const sizes = (d.planned ?? []).filter((z) => z.qty > 0)
  const only = b.sizeId ? sizes.length === 1 && sizes[0].sizeId === b.sizeId && sizes[0].qty === d.replaces.qty : !sizes.length && d.pieces === d.replaces.qty
  if (!only) throw new AppError(`A replacement cut is ${d.replaces.qty} pcs of ${b.code}'s size${b.size ? ` (${b.size.code})` : ''} only.`, 400, 'REPLACE_SIZES')
  const r = await replaceable(tx, b.id)
  if (d.replaces.qty > r.left) {
    throw new AppError(`${b.code} has ${r.rejected} rejected ${r.rejected === 1 ? 'piece' : 'pieces'}${r.replacing ? `, ${r.replacing} already being cut again` : ''}: ${r.left} can be replaced, not ${d.replaces.qty}.`, 409, 'MORE_THAN_REJECTED')
  }
  return { replacesBundleId: b.id, replacesQty: d.replaces.qty }
}

/** Receive cut on a replacement issue: its new bundles are linked to the bundle they replace (both ways on the bundle pages). */
export async function linkReplacement(tx: Tx, issue: { replacesBundleId: string | null; cutOrderNumber: string }, bundles: Array<{ id: string; code: string; qty: number }>) {
  if (!issue.replacesBundleId || !bundles.length) return
  const original = await tx.productionBundle.findUniqueOrThrow({ where: { id: issue.replacesBundleId }, select: { code: true } })
  await tx.productionBundle.updateMany({ where: { id: { in: bundles.map((b) => b.id) } }, data: { replacesId: issue.replacesBundleId } })
  await writeLinks(
    tx,
    bundles.map((b) => ({ parentKind: 'BUNDLE' as const, parentCode: original.code, childKind: 'BUNDLE' as const, childCode: b.code, qty: b.qty, uom: 'pcs', eventType: 'REPLACE', eventId: b.id })),
  )
}
