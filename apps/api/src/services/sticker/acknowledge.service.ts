import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { bundleTail } from '@ld-erp/shared'
import { AppError } from '../../middleware/errorHandler'
import { notifyProductionManagers } from './flagPm.service'

/*
 * An outside contractor's acknowledgement of a challan (Step 2 of the after-cutting work, 24 Dec 2026; the owner's
 * decision 3): at handover the contractor counts and signs the printed challan; operations staff scan the
 * challan's QR on a phone, enter the count of each bundle and who signed, optionally a photo of the signed
 * challan, and save. The printed challan stays the signed proof. What was sent never changes: a different count
 * is kept beside it and flagged to the production manager.
 *
 * Recorded as STAFF_SCAN, so a later "confirmed by the contractor's own link" fits beside it without changes.
 */

const pcs = z.coerce.number().int('Whole pieces only').min(0, 'Not less than nothing').max(1_000_000)

export const acknowledgeSchema = z.object({
  lines: z.array(z.object({ lineId: z.string().min(1), qty: pcs })).min(1, 'Count the bundles on the challan'),
  signedBy: z.string().trim().min(1, 'Say who signed the challan').max(120),
  /** The photo of the signed challan, uploaded first (POST /transfers/:id/ack-photo-url). Optional. */
  photoPath: z.string().trim().max(400).nullish(),
})

export const ackPhotoFolder = (transferId: string) => `challan-acks/${transferId}/`

export async function acknowledgeTransfer(tx: Prisma.TransactionClient, transferId: string, d: z.infer<typeof acknowledgeSchema>, userId: string) {
  const t = await tx.processTransfer.findUnique({
    where: { id: transferId },
    select: {
      id: true,
      transferNumber: true,
      status: true,
      vendorId: true,
      acknowledgedAt: true,
      vendor: { select: { name: true } },
      lines: { select: { id: true, dispatchedQty: true, bundle: { select: { code: true } } } },
    },
  })
  if (!t) throw new AppError('That challan was not found.', 404, 'NOT_FOUND')
  if (!t.vendorId) throw new AppError(`${t.transferNumber} is a card on our own floor: it is counted in at the next stage, not acknowledged.`, 409, 'NOT_OUTSIDE')
  if (t.status === 'CANCELLED') throw new AppError(`${t.transferNumber} was cancelled: there is nothing to acknowledge.`, 409, 'CANCELLED')
  if (t.acknowledgedAt) throw new AppError(`${t.transferNumber} was acknowledged already.`, 409, 'ALREADY_ACKNOWLEDGED')
  const counted = new Map(d.lines.map((l) => [l.lineId, l.qty]))
  const stray = d.lines.find((l) => !t.lines.some((x) => x.id === l.lineId))
  if (stray) throw new AppError('One of those bundles is not on this challan.', 400, 'BAD_LINE')
  const missing = t.lines.find((l) => !counted.has(l.id))
  if (missing) throw new AppError(`Count ${bundleTail(missing.bundle.code)} too: every bundle on the challan is counted.`, 400, 'NOT_ALL_COUNTED')
  if (d.photoPath && !d.photoPath.startsWith(ackPhotoFolder(t.id))) throw new AppError('That photo is not this challan’s.', 400, 'BAD_PHOTO')

  for (const l of t.lines) await tx.processTransferLine.update({ where: { id: l.id }, data: { acknowledgedQty: counted.get(l.id)! } })
  const at = new Date()
  await tx.processTransfer.update({
    where: { id: t.id },
    data: { acknowledgedAt: at, acknowledgedById: userId, acknowledgedName: d.signedBy, acknowledgedHow: 'STAFF_SCAN', acknowledgedPhoto: d.photoPath || null },
  })

  const sent = t.lines.reduce((s, l) => s + l.dispatchedQty, 0)
  const theirs = t.lines.reduce((s, l) => s + counted.get(l.id)!, 0)
  const off = t.lines.filter((l) => counted.get(l.id) !== l.dispatchedQty)
  let flagged = 0
  if (off.length) {
    flagged = await notifyProductionManagers(tx, {
      type: 'CHALLAN_COUNT_DIFFERS',
      title: `${t.transferNumber}: ${t.vendor?.name ?? 'the unit'} counted ${theirs} of ${sent} pcs`,
      message: `At handover ${t.vendor?.name ?? 'the unit'} counted ${off.map((l) => `${bundleTail(l.bundle.code)} ${counted.get(l.id)} of ${l.dispatchedQty}`).join(', ')}. Signed by ${d.signedBy}. What was sent stays ${sent} pcs.`,
      href: `/s/${encodeURIComponent(t.transferNumber)}`,
    })
  }
  return { transferNumber: t.transferNumber, sent, counted: theirs, differs: off.length > 0, flagged }
}
