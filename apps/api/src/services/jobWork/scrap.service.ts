import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { lockRow } from '../../lib/lockRow'
import { balanceOf, recordMovement } from '../stock.service'
import { ensureScrapStore } from './stores'

/**
 * What became of a receipt's process loss (docs/15 §18, Phase 7; R51, section
 * 143(5)):
 *
 *  - back as scrap: into a scrap store, as a scrap item (fabric waste, say) at
 *    nothing — the loss was already counted, so it carries no value;
 *  - sold at the unit by the job worker: only a registered one, who pays the tax
 *    on their own invoice;
 *  - sold from the unit on our own invoice: "supplied from the premises of the
 *    job worker", ITC-04 Table 5C.
 *
 * Never more than the line's process loss. A customer's material is theirs:
 * its scrap is settled with them, not here.
 */

type Tx = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000

export const recordScrapSchema = z
  .object({
    returnLineId: z.string().min(1, 'Pick the receipt line'),
    disposal: z.enum(['SCRAP_BACK', 'SOLD_BY_JOB_WORKER', 'SOLD_BY_US']),
    qty: z.number({ invalid_type_error: 'The quantity has to be a number' }).positive('More than nothing').max(9_999_999),
    scrapItemId: z.string().min(1).optional().nullable(),
    scrapQty: z.number().positive('More than nothing').max(9_999_999).optional().nullable(),
    warehouseId: z.string().min(1).optional().nullable(),
    invoiceNo: z.string().trim().max(50).optional().nullable(),
    invoiceDate: z.coerce.date().optional().nullable(),
    value: z.number().min(0).max(99_999_999).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .superRefine((d, ctx) => {
    if (d.disposal === 'SCRAP_BACK' && (!d.scrapItemId || !d.scrapQty)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['scrapItemId'], message: 'Say what came back as scrap, and how much of it' })
    if (d.disposal === 'SOLD_BY_US' && (!d.invoiceNo?.trim() || !d.invoiceDate || d.value == null)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['invoiceNo'], message: 'Our invoice: its number, date and taxable value' })
  })

const lineSelect = {
  id: true,
  wastedQty: true,
  jobWorkReturn: { select: { returnNumber: true, cancelledAt: true } },
  challanLine: {
    select: {
      ownership: true,
      item: { select: { name: true, uom: { select: { symbol: true } } } },
      challan: { select: { jobWorker: { select: { name: true, gstin: true } } } },
    },
  },
  scraps: { where: { cancelledAt: null }, select: { qty: true } },
} satisfies Prisma.JobWorkReturnLineSelect

export async function recordScrap(tx: Tx, d: z.infer<typeof recordScrapSchema>, userId: string) {
  await lockRow(tx, 'jobWorkReturnLine', d.returnLineId)
  const l = await tx.jobWorkReturnLine.findUnique({ where: { id: d.returnLineId }, select: lineSelect })
  if (!l) throw new AppError('That receipt line does not exist', 404, 'NOT_FOUND')
  if (l.jobWorkReturn.cancelledAt) throw new AppError(`${l.jobWorkReturn.returnNumber} is cancelled.`, 409, 'CANCELLED')
  if (l.challanLine.ownership === 'CUSTOMER_OWNED') throw new AppError("A customer's material: its scrap is theirs, settled with them, not recorded here.", 400, 'CUSTOMER_MATERIAL')
  const unit = l.challanLine.item.uom?.symbol ?? ''
  const left = round3(Number(l.wastedQty) - l.scraps.reduce((t, s) => t + Number(s.qty), 0))
  if (d.qty > left + 0.0005) {
    throw new AppError(
      left > 0 ? `Only ${left} ${unit} of ${l.jobWorkReturn.returnNumber}'s process loss is not yet accounted for.` : `All of ${l.jobWorkReturn.returnNumber}'s process loss is already accounted for.`,
      400,
      'OVER_LOSS',
    )
  }
  const worker = l.challanLine.challan.jobWorker
  if (d.disposal === 'SOLD_BY_JOB_WORKER' && !worker.gstin?.trim()) {
    throw new AppError(`${worker.name} is not registered for GST, so they cannot sell it at the unit: it is sold on our own invoice (section 143(5)).`, 400, 'NOT_REGISTERED')
  }
  let warehouseId: string | null = null
  if (d.disposal === 'SCRAP_BACK') {
    // None picked: our scrap store, made now when there is none yet (owner, 14 Dec 2026).
    const store = d.warehouseId
      ? await tx.warehouse.findFirst({ where: { id: d.warehouseId, kind: 'SCRAP', isActive: true, jobWorkerId: null }, select: { id: true } })
      : await ensureScrapStore(tx, { userId, why: 'the first scrap back from a job worker' })
    if (!store) throw new AppError('That is not one of our scrap stores: pick another, or leave it empty for the usual one.', 400, 'NO_SCRAP_STORE')
    const item = await tx.item.findUnique({ where: { id: d.scrapItemId! }, select: { isActive: true, name: true, _count: { select: { variants: true } } } })
    if (!item?.isActive) throw new AppError('That scrap item is not active.', 400, 'BAD_ITEM')
    if (item._count.variants) throw new AppError(`${item.name} has colours or sizes: pick the one the scrap is.`, 400, 'HAS_VARIANTS')
    warehouseId = store.id
  }
  const scrap = await tx.jobWorkScrap.create({
    data: {
      returnLineId: l.id,
      disposal: d.disposal,
      qty: round3(d.qty),
      scrapItemId: d.disposal === 'SCRAP_BACK' ? d.scrapItemId! : null,
      scrapQty: d.disposal === 'SCRAP_BACK' ? round3(d.scrapQty!) : null,
      warehouseId,
      invoiceNo: d.disposal === 'SCRAP_BACK' ? null : (d.invoiceNo?.trim() || null),
      invoiceDate: d.disposal === 'SCRAP_BACK' ? null : (d.invoiceDate ?? null),
      value: d.disposal === 'SCRAP_BACK' ? null : (d.value ?? null),
      notes: d.notes ?? null,
      createdById: userId,
    },
  })
  if (d.disposal === 'SCRAP_BACK') {
    // At nothing: the loss is already counted; what comes back is scrap, not the goods.
    await recordMovement(tx, {
      itemId: d.scrapItemId!,
      warehouseId: warehouseId!,
      ownership: 'OWNED',
      grade: 'A',
      transactionType: 'ADJUSTMENT',
      direction: 'IN',
      qty: round3(d.scrapQty!),
      unitRate: 0,
      referenceType: 'JOB_WORK_SCRAP',
      referenceId: scrap.id,
      notes: `Scrap back from ${worker.name}: process loss on ${l.jobWorkReturn.returnNumber}`,
    })
  }
  return scrap
}

/** Takes a scrap entry back: scrap that came in goes out again, while it is still there. */
export async function cancelScrap(tx: Tx, id: string, reason: string, userId: string) {
  await lockRow(tx, 'jobWorkScrap', id)
  const s = await tx.jobWorkScrap.findUnique({ where: { id }, select: { id: true, disposal: true, cancelledAt: true, scrapItemId: true, scrapQty: true, warehouseId: true, scrapItem: { select: { name: true } } } })
  if (!s) throw new AppError('That scrap entry does not exist', 404, 'NOT_FOUND')
  if (s.cancelledAt) throw new AppError('It is already cancelled.', 409, 'ALREADY_CANCELLED')
  if (s.disposal === 'SCRAP_BACK' && s.scrapItemId && s.warehouseId && s.scrapQty) {
    const key = { itemId: s.scrapItemId, warehouseId: s.warehouseId, ownership: 'OWNED' as const, sizeId: null, grade: 'A' }
    const here = await balanceOf(tx, key)
    if (here.qty < Number(s.scrapQty) - 0.0005) throw new AppError(`Only ${here.qty} of ${s.scrapItem?.name ?? 'the scrap'} is still in the scrap store: it has been used or sold. Cancel that first.`, 409, 'SCRAP_GONE')
    await recordMovement(tx, { ...key, transactionType: 'ADJUSTMENT', direction: 'OUT', qty: Number(s.scrapQty), referenceType: 'JOB_WORK_SCRAP', referenceId: s.id, notes: `Scrap entry cancelled: ${reason}` })
  }
  return tx.jobWorkScrap.update({ where: { id }, data: { cancelledAt: new Date(), cancelledById: userId, cancelReason: reason } })
}

/** An order's receipt lines with process loss, and what has been recorded of each. */
export async function scrapView(db: Tx, orderId: string) {
  const lines = await db.jobWorkReturnLine.findMany({
    where: { wastedQty: { gt: 0 }, jobWorkReturn: { cancelledAt: null }, OR: [{ orderLine: { orderId } }, { challanLine: { challan: { orderId } } }] },
    orderBy: { jobWorkReturn: { returnDate: 'asc' } },
    select: {
      id: true,
      wastedQty: true,
      jobWorkReturn: { select: { returnNumber: true, returnDate: true } },
      challanLine: { select: { ownership: true, item: { select: { name: true, uom: { select: { symbol: true } } } }, challan: { select: { challanNumber: true, jobWorker: { select: { name: true, gstin: true } } } } } },
      scraps: {
        orderBy: { createdAt: 'asc' },
        select: { id: true, disposal: true, qty: true, scrapQty: true, invoiceNo: true, invoiceDate: true, value: true, notes: true, cancelledAt: true, cancelReason: true, createdAt: true, scrapItem: { select: { name: true, uom: { select: { symbol: true } } } }, warehouse: { select: { name: true } } },
      },
    },
  })
  return lines.map((l) => {
    const live = l.scraps.filter((s) => !s.cancelledAt)
    return {
      returnLineId: l.id,
      receipt: l.jobWorkReturn.returnNumber,
      date: l.jobWorkReturn.returnDate,
      challan: l.challanLine.challan.challanNumber,
      item: l.challanLine.item.name,
      unit: l.challanLine.item.uom?.symbol ?? '',
      customers: l.challanLine.ownership === 'CUSTOMER_OWNED',
      jobWorker: { name: l.challanLine.challan.jobWorker.name, registered: !!l.challanLine.challan.jobWorker.gstin?.trim() },
      processLoss: Number(l.wastedQty),
      left: round3(Number(l.wastedQty) - live.reduce((t, s) => t + Number(s.qty), 0)),
      entries: l.scraps.map((s) => ({
        id: s.id,
        disposal: s.disposal,
        qty: Number(s.qty),
        scrapItem: s.scrapItem?.name ?? null,
        scrapQty: s.scrapQty == null ? null : Number(s.scrapQty),
        scrapUnit: s.scrapItem?.uom?.symbol ?? '',
        store: s.warehouse?.name ?? null,
        invoiceNo: s.invoiceNo,
        invoiceDate: s.invoiceDate,
        value: s.value == null ? null : Number(s.value),
        notes: s.notes,
        cancelled: !!s.cancelledAt,
        cancelReason: s.cancelReason,
        createdAt: s.createdAt,
      })),
    }
  })
}
