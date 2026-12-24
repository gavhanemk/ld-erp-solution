import type { Prisma } from '@ld-erp/database'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { cancelFgReceipt, createFgReceipt, createSchema as fgReceiptSchema } from '../routes/finishedGoods.routes'
import { nextCartonCode } from './fgCarton.service'
import { readyToPack } from './floor.service'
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
  lines: z
    .array(z.object({ itemId: z.string().min(1), sizeId: z.string().min(1), grade: z.enum(['A', 'B']), qty: z.number().int().positive('Pieces must be more than zero') }))
    .min(1, 'Put at least one piece in the carton')
    .max(500),
  bundleIds: z.array(z.string().min(1)).max(500).optional().nullable(),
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

/** A carton closed at the Packing step: into finished goods, tagged (own brand), sealed. */
export async function closeCarton(tx: Prisma.TransactionClient, input: CloseCarton, userId: string) {
  await lockOrder(tx, input.moId)
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id: input.moId },
    select: { id: true, moNumber: true, soId: true, isJobWork: true, outsideBrandId: true, tagGarments: true },
  })
  if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')

  const grades = new Set(input.lines.map((l) => l.grade))
  if (grades.size > 1) throw new AppError('A carton holds one grade: pack the B-grade pieces in a carton of their own.', 400, 'MIXED_GRADES')
  const grade = input.lines[0].grade
  // The same item and size typed twice is added up.
  const merged = new Map<string, { itemId: string; sizeId: string; qty: number }>()
  for (const l of input.lines) {
    const k = `${l.itemId}|${l.sizeId}`
    merged.set(k, { itemId: l.itemId, sizeId: l.sizeId, qty: (merged.get(k)?.qty ?? 0) + l.qty })
  }
  const lines = [...merged.values()]

  // Not more than the floor has ready: said before anything is written.
  const ready = await readyToPack(tx, mo.id)
  for (const l of lines) {
    const line = ready.find((r) => r.itemId === l.itemId)
    const size = line?.sizes.find((z) => z.sizeId === l.sizeId)
    const have = size ? (grade === 'B' ? size.b : size.a) : 0
    if (l.qty > have) {
      const code = line?.itemCode ?? (await tx.item.findUnique({ where: { id: l.itemId }, select: { code: true } }))?.code ?? 'that item'
      const sizeCode = size?.code ?? (await tx.size.findUnique({ where: { id: l.sizeId }, select: { code: true } }))?.code ?? ''
      throw new AppError(
        `Only ${have} pcs of ${code} size ${sizeCode} are ready to pack (grade ${grade}); ${l.qty} can't go in this carton.`,
        400,
        'NOT_READY',
      )
    }
  }

  // 1. Into finished goods: today's receipt, and the floor's packing of those pieces.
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
      lines: lines.map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, qty: l.qty, grade })),
      bundleIds: input.bundleIds ?? null,
    }),
    userId,
  )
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
