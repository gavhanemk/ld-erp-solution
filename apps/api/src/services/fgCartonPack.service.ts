import type { Prisma } from '@ld-erp/database'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { cancelFgReceipt, createFgReceipt, createSchema as fgReceiptSchema } from '../routes/finishedGoods.routes'
import { nextCartonCode } from './fgCarton.service'
import { packableBundles, readyToPack } from './floor.service'
import { generateGarments, lockOrder, ownBrandOrder } from './garment.service'
import { captureFields } from './sticker/floorCapture'
import { reverseLinks, writeLinks } from './sticker/traceLinks.service'

/*
 * Pack cartons at the Packing step (barcodes Phase 3, 23 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-
 * labelling-packing-design.md §8.2, §16). Closing a carton is one save: its pieces are booked into finished goods
 * through today's receipt (and floor packing), our tags are made for exactly those pieces on an own-brand order, and
 * the carton is sealed with them. One receipt a carton, so undoing a carton cancels its receipt. Customers' goods get
 * no stickers and nothing is asked about them.
 */

export const closeCartonSchema = z.object({
  moId: z.string().min(1, 'Pick the manufacturing order'),
  warehouseId: z.string().min(1, 'Pick the finished-goods store'),
  receiptDate: z.coerce.date().optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  grossKg: z.number().positive().max(9999).optional().nullable(),
  netKg: z.number().positive().max(9999).optional().nullable(),
  /** One grade a carton. */
  grade: z.enum(['A', 'B'], { errorMap: () => ({ message: 'Pick the grade of this carton' }) }),
  /** Every piece from a named bundle (24 Dec 2026, the owner), so many of each; part of a bundle is fine. */
  bundles: z
    .array(z.object({ bundleId: z.string().min(1), qty: z.number().int().positive('Pieces must be more than zero') }))
    .min(1, 'Pick at least one bundle')
    .max(500),
  /** Who packed it, from Masters → Employees. */
  packedById: z.string().min(1).optional().nullable(),
  ...captureFields,
})
export type CloseCarton = z.infer<typeof closeCartonSchema>

/** Carton 3 of the order: 1 + the cartons of the same sales order (or MO, with no order) made before it. */
export async function positionInOrder(db: Prisma.TransactionClient, cartonId: string): Promise<number> {
  const c = await db.fgCarton.findUniqueOrThrow({ where: { id: cartonId }, select: { soId: true, moId: true, createdAt: true, code: true } })
  if (!c.soId && !c.moId) return 1
  const earlier = await db.fgCarton.count({
    where: {
      ...(c.soId ? { soId: c.soId } : { moId: c.moId }),
      OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, code: { lt: c.code } }],
    },
  })
  return earlier + 1
}

/** What a carton closed at the Packing step reads as, again (a repeated request is answered with it). */
export async function closedCarton(db: Prisma.TransactionClient, cartonId: string) {
  const c = await db.fgCarton.findUniqueOrThrow({ where: { id: cartonId }, select: { id: true, code: true, fgReceipt: { select: { fgrNumber: true } }, garments: { select: { id: true } } } })
  return { cartonId: c.id, code: c.code, fgrNumber: c.fgReceipt?.fgrNumber ?? '', tagIds: c.garments.map((g) => g.id), position: await positionInOrder(db, c.id) }
}

/** Why a bundle cannot go in a carton of this grade, as the picker says it; null when it can. */
export function packRefusal(
  b: { a: number; b: number; floor: number; floorAt: string | null; floorBucket?: string | null; packedIn: string[]; packedLoose?: string[]; cancelled: boolean },
  grade: 'A' | 'B',
): string | null {
  if (b.cancelled) return 'Cancelled: its cut receipt was undone'
  if ((grade === 'B' ? b.b : b.a) > 0) return null
  if (grade === 'A' && b.b > 0) return `Only B-grade pieces are ready in it (${b.b} pcs): switch the carton to Grade B`
  if (grade === 'B' && b.a > 0) return `No B-grade pieces in it: its ${b.a} pcs are grade A`
  if (b.floor > 0) {
    const at = b.floorAt ?? 'an earlier stage'
    if (b.floorBucket === 'TRANSIT') return `On the way to ${at}: ${b.floor} pcs not counted in yet`
    if (b.floorBucket === 'DAMAGED' || b.floorBucket === 'REJECTED') return `Waiting for a decision at ${at}: ${b.floor} pcs ${b.floorBucket === 'DAMAGED' ? 'damaged' : 'rejected'}`
    if (b.floorBucket === 'REWORK') return `Being put right at ${at}: ${b.floor} pcs`
    if (b.floorBucket === 'SHORT') return `${b.floor} pcs short on the way to ${at}, waiting to be settled`
    return `Not finished: ${b.floor} pcs still at ${at}`
  }
  const where = [b.packedIn.length ? `in ${b.packedIn.join(', ')}` : null, b.packedLoose?.length ? `into stock without a carton (${b.packedLoose.join(', ')})` : null].filter(Boolean)
  if (where.length) return `Fully packed, ${where.join('; ')}`
  return 'Nothing in it is ready to pack'
}

/**
 * The named bundles' pieces into finished goods: today's receipt, and the floor's packing of exactly those bundles
 * (24 Dec 2026, the owner: "every packed piece must come from a named bundle"). Each bundle's pieces go by the size
 * they are now; the same bundle twice is added up. Refused, before anything is written, for a bundle of another
 * order, more than a bundle has ready in the carton's grade, or a colour with no finished item.
 */
async function bookBundles(tx: Prisma.TransactionClient, input: CloseCarton, userId: string) {
  await lockOrder(tx, input.moId)
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id: input.moId },
    select: { id: true, moNumber: true, soId: true, isJobWork: true, outsideBrandId: true, tagGarments: true },
  })
  if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
  const grade = input.grade
  const packer = input.packedById ? await tx.employee.findUnique({ where: { id: input.packedById }, select: { name: true } }) : null
  if (input.packedById && !packer) throw new AppError('Pick who packed it from Masters → Employees.', 400, 'NO_EMPLOYEE')

  const want = new Map<string, number>()
  for (const b of input.bundles) want.set(b.bundleId, (want.get(b.bundleId) ?? 0) + b.qty)
  const [bundles, ready] = await Promise.all([packableBundles(tx, mo.id), readyToPack(tx, mo.id)])
  const byId = new Map(bundles.map((b) => [b.bundleId, b]))
  const itemOf = new Map(ready.map((l) => [l.moLineId, l.itemId]))
  const lines = new Map<string, { itemId: string; sizeId: string; qty: number }>()
  const fromBundles: Array<{ bundleId: string; sizeId: string; qty: number }> = []
  for (const [bundleId, qty] of want) {
    const b = byId.get(bundleId)
    if (!b) {
      const other = await tx.productionBundle.findUnique({ where: { id: bundleId }, select: { code: true, moId: true } })
      const on = other ? (await tx.manufacturingOrder.findUnique({ where: { id: other.moId }, select: { moNumber: true } }))?.moNumber : null
      throw new AppError(other ? `${other.code} is from ${on ?? 'another order'}, not ${mo.moNumber}: it cannot go in this order's carton.` : 'That bundle does not exist.', 400, 'NOT_ON_ORDER')
    }
    const have = grade === 'B' ? b.b : b.a
    if (qty > have) {
      throw new AppError(
        have > 0 ? `Only ${have} pcs of ${b.code} are ready to pack (grade ${grade}); ${qty} can't go in this carton.` : `${b.code} cannot go in: ${packRefusal(b, grade) ?? 'nothing in it is ready to pack'}.`,
        400,
        'NOT_READY',
      )
    }
    const itemId = itemOf.get(b.moLineId)
    if (!itemId) throw new AppError(`${b.style} ${b.colour} has no finished item in Masters → Items. Add it first.`, 400, 'NO_ITEM')
    let need = qty
    for (const p of b.parts[grade]) {
      if (need <= 0) break
      const take = Math.min(need, p.qty)
      const k = `${itemId}|${p.sizeId}`
      lines.set(k, { itemId, sizeId: p.sizeId, qty: (lines.get(k)?.qty ?? 0) + take })
      fromBundles.push({ bundleId, sizeId: p.sizeId, qty: take })
      need -= take
    }
  }

  const capture = Object.fromEntries(Object.keys(captureFields).map((k) => [k, (input as Record<string, unknown>)[k]]).filter(([, v]) => v !== undefined))
  const receipt = await createFgReceipt(
    tx,
    fgReceiptSchema.parse({
      ...capture,
      receiptDate: input.receiptDate,
      warehouseId: input.warehouseId,
      soId: mo.soId,
      moId: mo.id,
      notes: input.notes ?? null,
      lines: [...lines.values()].map((l) => ({ ...l, grade })),
      bundleIds: [...want.keys()],
    }),
    userId,
    { fromBundles },
  )
  // Who packed it, on the bundles' history.
  if (packer) await tx.wipEvent.updateMany({ where: { fgReceiptId: receipt.id, type: 'PACK' }, data: { personName: packer.name } })
  return { mo, receipt, grade, lines: [...lines.values()] }
}

/** Put into stock without a carton (24 Dec 2026): the same named bundles into finished goods, and no carton. */
export async function intoStock(tx: Prisma.TransactionClient, input: CloseCarton, userId: string) {
  const { receipt, lines } = await bookBundles(tx, input, userId)
  return { receiptId: receipt.id, fgrNumber: receipt.fgrNumber, pieces: lines.reduce((t, l) => t + l.qty, 0) }
}

/** A carton closed at the Packing step: into finished goods, tagged (own brand), sealed. */
export async function closeCarton(tx: Prisma.TransactionClient, input: CloseCarton, userId: string) {
  const { mo, receipt, grade, lines } = await bookBundles(tx, input, userId)
  // Whose goods they came in as: ours, or the customer's on job work.
  const ledger = await tx.stockLedger.findFirst({ where: { referenceType: 'FG_RECEIPT', referenceId: receipt.id }, select: { ownership: true, ownerCustomerId: true } })

  // 2. The carton, sealed with its pieces.
  const code = await nextCartonCode(tx)
  const carton = await tx.fgCarton.create({
    data: {
      code,
      warehouseId: input.warehouseId,
      soId: mo.soId,
      moId: mo.id,
      fgReceiptId: receipt.id,
      packedAtStep: true,
      brandId: receipt.brandId ?? null,
      ownership: ledger?.ownership ?? 'OWNED',
      ownerCustomerId: ledger?.ownerCustomerId ?? null,
      grossKg: input.grossKg ?? null,
      netKg: input.netKg ?? null,
      notes: input.notes?.trim() || null,
      createdById: userId,
      lines: { create: lines.map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade, qty: l.qty })) },
    },
    select: { id: true, code: true },
  })

  // 3. Our tags for exactly these pieces, on an own-brand order with tags on; sealed in the carton.
  let tagIds: string[] = []
  if (ownBrandOrder(mo) && mo.tagGarments) {
    await generateGarments(tx, mo.id, { receiptId: receipt.id }, userId)
    const tags = await tx.garment.findMany({ where: { fgReceiptId: receipt.id, status: 'IN_STOCK' }, select: { id: true, code: true } })
    tagIds = tags.map((t) => t.id)
    if (tags.length) {
      await tx.garment.updateMany({ where: { id: { in: tagIds } }, data: { cartonId: carton.id, status: 'PACKED' } })
      await tx.garmentEvent.createMany({
        data: tags.map((t) => ({ garmentId: t.id, type: 'PACKED' as const, referenceType: 'FG_CARTON', referenceId: carton.id, referenceNumber: carton.code, createdById: userId })),
      })
      await writeLinks(tx, tags.map((t) => ({ parentKind: 'GARMENT' as const, parentCode: t.code, childKind: 'CARTON' as const, childCode: carton.code, qty: 1, uom: 'pcs', eventType: 'PACK', eventId: carton.id })))
    }
  }
  // The bundles its pieces came from, for Track & Trace.
  const fromBundles = await tx.wipEntry.findMany({
    where: { event: { fgReceiptId: receipt.id, type: 'PACK' }, bucket: { in: ['PACKED', 'PACKED_B'] }, qty: { gt: 0 } },
    select: { qty: true, bundle: { select: { code: true } } },
  })
  const perBundle = new Map<string, number>()
  for (const e of fromBundles) perBundle.set(e.bundle.code, (perBundle.get(e.bundle.code) ?? 0) + e.qty)
  await writeLinks(tx, [...perBundle].map(([b, q]) => ({ parentKind: 'BUNDLE' as const, parentCode: b, childKind: 'CARTON' as const, childCode: carton.code, qty: q, uom: 'pcs', eventType: 'PACK', eventId: carton.id })))

  return { cartonId: carton.id, code: carton.code, fgrNumber: receipt.fgrNumber, tagIds, position: await positionInOrder(tx, carton.id) }
}

/**
 * A carton closed by mistake, undone while nothing in it has moved on: its tags withdrawn (their numbers are not
 * used again), its receipt cancelled (the pieces go back to the Packing step) and the carton gone.
 */
export async function undoCarton(tx: Prisma.TransactionClient, cartonId: string, reason: string, userId: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.fg_cartons WHERE id = ${cartonId} FOR UPDATE`
  const c = await tx.fgCarton.findUnique({
    where: { id: cartonId },
    select: { id: true, code: true, status: true, dcId: true, fgReceiptId: true, fgReceipt: { select: { fgrNumber: true } }, lines: { select: { outQty: true } }, _count: { select: { moves: true } } },
  })
  if (!c) throw new AppError('That carton does not exist.', 404, 'NOT_FOUND')
  if (!c.fgReceiptId || !c.fgReceipt) throw new AppError(`${c.code} was packed in the store; take its pieces out instead.`, 400, 'NOT_FROM_STEP')
  if (c.status === 'DISPATCHED') throw new AppError(`${c.code} has been dispatched, so it can't be undone.`, 409, 'CARTON_MOVED_ON')
  if (c.dcId) throw new AppError(`${c.code} is on a challan: take it off the challan first.`, 409, 'ON_CHALLAN')
  // Out on a challan since cancelled: its packing list and Track & Trace name it, so it stays (barcodes Phase 4).
  if (await tx.traceLink.count({ where: { parentKind: 'CARTON', parentCode: c.code, eventType: 'DISPATCH' } })) {
    throw new AppError(`${c.code} went out on a challan that was later cancelled, and its packing list names it, so it can't be undone: take its pieces out instead.`, 409, 'WAS_DISPATCHED')
  }
  if (c.status !== 'PACKED' || c._count.moves > 0 || c.lines.some((l) => l.outQty > 0)) {
    throw new AppError(`Pieces of ${c.code} have been taken out or moved, so it can't be undone: take the rest of its pieces out instead.`, 409, 'CARTON_MOVED_ON')
  }
  // Its tags loose again first, so the receipt's cancel can withdraw them; the carton gone, so its pieces are free.
  await tx.garment.updateMany({ where: { cartonId: c.id, status: 'PACKED' }, data: { cartonId: null, status: 'IN_STOCK' } })
  await reverseLinks(tx, 'PACK', [c.id])
  await tx.fgCarton.delete({ where: { id: c.id } })
  await cancelFgReceipt(tx, c.fgReceiptId, `Carton ${c.code} undone: ${reason}`, userId)
  return { code: c.code, fgrNumber: c.fgReceipt.fgrNumber }
}
