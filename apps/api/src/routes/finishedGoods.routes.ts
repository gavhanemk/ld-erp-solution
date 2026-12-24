import { Router } from 'express'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AuthRequest, requirePermission } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { assertNotCancelling } from '../services/orderCancel.service'
import { writeAuditLog } from '../lib/audit'
import { createOnce, requestIdOf } from '../lib/onceFor'
import { nextDocumentNumber } from '../lib/docNumber'
import { assertStylesInProduction } from '../lib/styleStage'
import { assertStockUnused, recordMovement } from '../services/stock.service'
import { lockRow } from '../lib/lockRow'
import { syncMoPacked } from '../services/manufacturing.service'
import { packForReceipt, unpackForReceipt } from '../services/floor.service'
import { captureFields, captureOf } from '../services/sticker/floorCapture'
import { voidForCancelledReceipt } from '../services/garment.service'
import { ownShare } from '../services/brandStock.service'
import { bomColourless, bomCovers, bomFiguresFor, COLOUR_FIGURES } from '../lib/bomColours'

/**
 * Finished goods in: packed garments going into the finished-goods store.
 *
 * Until this existed nothing put a finished garment into stock except an
 * opening balance, so nothing could ever be dispatched against an order. Each
 * receipt brings pieces in by style, colour and size — a size is its own
 * balance (see stock.service) because a challan sends sizes, not shirts.
 *
 * A piece goes in at the style's approved BOM cost per piece — material,
 * labour and overhead — or, with no approved costing, the item's standard
 * rate. Nothing is typed: the business chose this on 9 Oct 2026, so the
 * stock value follows the costing rather than whoever is at the store.
 *
 * A store document, so it answers to Inventory's permissions. It lives in a
 * file of its own rather than inside inventory.routes.ts.
 */

const router = Router()
const MODULE = 'inventory'

const lineSchema = z.object({
  itemId: z.string().min(1, 'Pick an item'),
  sizeId: z.string().optional().nullable(),
  qty: z.number().positive('Pieces must be more than zero'),
  /** "B" for B-grade pieces: made, but not first quality. Counted apart from good ones. */
  grade: z.enum(['A', 'B']).optional(),
})

export const createSchema = z
  .object({
    receiptDate: z.coerce.date().optional(),
    warehouseId: z.string().min(1, 'Pick the finished-goods store'),
    soId: z.string().optional().nullable(),
    /** The manufacturing order these were packed for; their pieces count as its packed. */
    moId: z.string().optional().nullable(),
    notes: z.string().max(500).optional().nullable(),
    lines: z.array(lineSchema).min(1, 'Add at least one item'),
    // Who packed, whether the bundles were scanned, the phone's clock: on the floor's PACK entry (docs/16 R23).
    ...captureFields,
    /** Bundles scanned in (R20): their pieces are packed first. */
    bundleIds: z.array(z.string().min(1)).max(500).optional().nullable(),
    /** Pack cartons (24 Dec 2026): exactly which bundles the pieces come from, so many of each size. */
    fromBundles: z.array(z.object({ bundleId: z.string().min(1), sizeId: z.string().min(1).nullable(), qty: z.number().int().positive() })).max(1000).optional().nullable(),
  })
  .superRefine((r, ctx) => {
    const seen = new Set<string>()
    r.lines.forEach((l, i) => {
      const key = `${l.itemId}|${l.sizeId ?? ''}|${l.grade ?? 'A'}`
      if (seen.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i], message: 'The same item, size and grade appear twice' })
      }
      seen.add(key)
    })
  })

const reasonSchema = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words').max(500) })

const round2 = (n: number) => Math.round(n * 100) / 100

type Rate = { rate: number; source: 'BOM' | 'STANDARD'; bomVersion: string | null }

/**
 * What one piece of each item goes into stock at. Made on an MO: the costing
 * of the BOM version that MO's line for its style and colour was released with
 * (12 Dec 2026, the owner), even if a newer version is approved since. Else
 * the approved BOM costing for its style in its colour, else the style's
 * costing for any colour, else the item's standard rate. Null when there is
 * none of these.
 */
export async function fgRates(
  db: Prisma.TransactionClient | typeof prisma,
  items: Array<{ id: string; styleId: string | null; color: string | null; standardRate: Prisma.Decimal | null }>,
  moId?: string | null,
): Promise<Map<string, Rate | null>> {
  const moLines = moId
    ? await db.mOLine.findMany({
        where: { moId, bomId: { not: null } },
        select: { styleId: true, color: true, bom: { select: { costPerPiece: true, version: true, colourCosts: COLOUR_FIGURES } } },
      })
    : []
  const colourKey = (c: string | null | undefined) => (c ?? '').trim().toLowerCase()
  const styleIds = [...new Set(items.map((i) => i.styleId).filter((x): x is string => !!x))]
  const boms = styleIds.length
    ? await db.bOM.findMany({
        where: { styleId: { in: styleIds }, status: 'APPROVED', costPerPiece: { not: null } },
        select: { styleId: true, color: true, colors: true, costPerPiece: true, version: true, colourCosts: COLOUR_FIGURES },
        orderBy: [{ approvedAt: 'desc' }, { createdAt: 'desc' }],
      })
    : []

  const out = new Map<string, Rate | null>()
  for (const item of items) {
    // The MO's own version for this style and colour, when it has one with a cost.
    const fromMo = item.styleId
      ? moLines.find((l) => l.styleId === item.styleId && colourKey(l.color) === colourKey(item.color) && l.bom?.costPerPiece != null)
      : undefined
    // The item's colour's own cost on a colour-wise BOM (21 Dec 2026), else the BOM's.
    const fromMoCost = fromMo?.bom ? bomFiguresFor(fromMo.bom, item.color).cost : null
    if (fromMo?.bom && fromMoCost != null) {
      out.set(item.id, { rate: fromMoCost, source: 'BOM', bomVersion: fromMo.bom.version })
      continue
    }
    const forStyle = boms.filter((b) => b.styleId === item.styleId)
    // A BOM may cover several colours (8 Dec 2026): any of them is that colour's.
    const bom =
      (item.color?.trim() && forStyle.find((b) => bomCovers(b, item.color))) ||
      forStyle.find((b) => bomColourless(b))
    const bomCost = bom ? bomFiguresFor(bom, item.color).cost : null
    if (bom && bomCost != null) {
      out.set(item.id, { rate: bomCost, source: 'BOM', bomVersion: bom.version })
    } else if (item.standardRate != null && Number(item.standardRate) > 0) {
      out.set(item.id, { rate: Number(item.standardRate), source: 'STANDARD', bomVersion: null })
    } else {
      out.set(item.id, null)
    }
  }
  return out
}

const itemSelect = {
  id: true,
  code: true,
  name: true,
  type: true,
  isActive: true,
  color: true,
  styleId: true,
  standardRate: true,
  style: { select: { code: true, sizeGroupId: true } },
} satisfies Prisma.ItemSelect

/**
 * GET /api/finished-goods/rates?itemIds=a,b&moId=
 *
 * The value per piece each item would go in at, and where it comes from, for
 * the form to show before anything is saved.
 */
router.get('/rates', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = String(req.query.itemIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200)
  const items = ids.length ? await prisma.item.findMany({ where: { id: { in: ids } }, select: itemSelect }) : []
  // With the MO the pieces come from, its own BOM versions, as the receipt will value them.
  const moId = typeof req.query.moId === 'string' && req.query.moId ? req.query.moId : null
  const rates = await fgRates(prisma, items, moId)
  res.json({ success: true, data: Object.fromEntries(rates) })
})

/**
 * GET /api/finished-goods/stock?itemIds=a,b&warehouseId=&ownerCustomerId=
 *
 * Finished goods on hand, by item, size, grade and store — our own stock, or
 * with ownerCustomerId the garments made from that customer's fabric on a
 * job-work order. What the dispatch screens check "packed in stock" against.
 */
router.get('/stock', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = String(req.query.itemIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200)
  const warehouseId = typeof req.query.warehouseId === 'string' && req.query.warehouseId ? req.query.warehouseId : null
  const ownerCustomerId = typeof req.query.ownerCustomerId === 'string' && req.query.ownerCustomerId ? req.query.ownerCustomerId : null

  const rows = await prisma.stockLedger.groupBy({
    by: ['itemId', 'sizeId', 'warehouseId', 'grade'],
    where: {
      ...(ownerCustomerId ? { ownership: 'CUSTOMER_OWNED', ownerCustomerId } : { ownership: 'OWNED' }),
      item: { type: 'FINISHED_GOOD' },
      ...(ids.length ? { itemId: { in: ids } } : {}),
      // A process's floor holds pieces still being made, not packed stock.
      ...(warehouseId ? { warehouseId } : { warehouse: { departmentId: null } }),
    },
    _sum: { inQty: true, outQty: true },
  })
  const data = rows
    .map((r) => ({
      itemId: r.itemId,
      sizeId: r.sizeId,
      warehouseId: r.warehouseId,
      grade: r.grade,
      qty: Math.round((Number(r._sum.inQty ?? 0) - Number(r._sum.outQty ?? 0)) * 1000) / 1000,
    }))
    .filter((r) => r.qty > 0)
  res.json({ success: true, data })
})

const receiptInclude = {
  warehouse: { select: { id: true, name: true } },
  so: { select: { id: true, soNumber: true, customer: { select: { name: true } } } },
  mo: { select: { id: true, moNumber: true } },
  createdBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  lines: {
    include: {
      item: { select: { id: true, code: true, name: true, color: true } },
      size: { select: { id: true, code: true, sequence: true } },
    },
  },
} satisfies Prisma.FinishedGoodsReceiptInclude

/** GET /api/finished-goods — receipts, newest first. Filters: q, from, to, warehouseId, page, limit. */
router.get('/', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

  const and: Prisma.FinishedGoodsReceiptWhereInput[] = []
  const q = text(req.query.q)
  if (q) {
    and.push({
      OR: [
        { fgrNumber: { contains: q, mode: 'insensitive' } },
        { so: { soNumber: { contains: q, mode: 'insensitive' } } },
        { lines: { some: { item: { OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } } } },
      ],
    })
  }
  const warehouseId = text(req.query.warehouseId)
  if (warehouseId) and.push({ warehouseId })
  const from = text(req.query.from)
  const to = text(req.query.to)
  if (from || to) {
    const end = to ? new Date(to) : null
    if (end) end.setDate(end.getDate() + 1)
    and.push({ receiptDate: { ...(from && { gte: new Date(from) }), ...(end && { lt: end }) } })
  }
  const where: Prisma.FinishedGoodsReceiptWhereInput = and.length ? { AND: and } : {}

  const [rows, total] = await Promise.all([
    prisma.finishedGoodsReceipt.findMany({
      where,
      include: receiptInclude,
      orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.finishedGoodsReceipt.count({ where }),
  ])

  const data = rows.map((r) => ({
    ...r,
    pieces: r.lines.reduce((s, l) => s + Number(l.qty), 0),
    value: round2(r.lines.reduce((s, l) => s + Number(l.qty) * Number(l.unitRate), 0)),
  }))
  res.json({ success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } })
})

// GET /api/finished-goods/:id
router.get('/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const receipt = await prisma.finishedGoodsReceipt.findUnique({ where: { id: req.params.id }, include: receiptInclude })
  if (!receipt) throw new AppError('Finished goods receipt not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: receipt })
})

/** The database half of the route below, so it can run inside any transaction (and a rolled-back test). */
export async function createFgReceipt(tx: Prisma.TransactionClient, data: z.infer<typeof createSchema>, userId: string) {
  const receiptDate = data.receiptDate ?? new Date()

  const warehouse = await tx.warehouse.findUnique({ where: { id: data.warehouseId }, select: { name: true, isActive: true } })
  if (!warehouse) throw new AppError('That store does not exist', 400, 'BAD_WAREHOUSE')
  if (!warehouse.isActive) throw new AppError(`${warehouse.name} is switched off`, 400, 'INACTIVE')

  const items = await tx.item.findMany({
    where: { id: { in: [...new Set(data.lines.map((l) => l.itemId))] } },
    select: itemSelect,
  })
  const itemById = new Map(items.map((i) => [i.id, i]))
  const sizeIds = [...new Set(data.lines.map((l) => l.sizeId).filter((x): x is string => !!x))]
  const sizes = sizeIds.length
    ? await tx.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true, sizeGroupId: true } })
    : []
  const sizeById = new Map(sizes.map((s) => [s.id, s]))

  // Packed for a manufacturing order: it has to be released and not
  // finished, and its sales order is the one these are for.
  // A direct job-work MO (no sales order) says itself whose the garments are.
  let directJobWorkFor: string | null = null
  if (data.moId) {
    const mo = await tx.manufacturingOrder.findUnique({
      where: { id: data.moId },
      select: { moNumber: true, status: true, soId: true, isJobWork: true, customerId: true, lines: { select: { styleId: true, color: true } } },
    })
    if (!mo) throw new AppError('That manufacturing order does not exist', 400, 'BAD_MO')
    // A direct order (stock or samples) has no sales order to check against:
    // every garment has to be one of the styles and colours it makes.
    if (!mo.soId) {
      const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
      for (const l of data.lines) {
        const it = itemById.get(l.itemId)
        if (it && !mo.lines.some((m) => m.styleId === it.styleId && same(m.color, it.color))) {
          throw new AppError(`${it.code} is not made on ${mo.moNumber}`, 400, 'NOT_ON_MO')
        }
      }
    }
    if (mo.status === 'DRAFT' || mo.status === 'CLOSED') {
      throw new AppError(`${mo.moNumber} is ${mo.status === 'DRAFT' ? 'still a draft' : 'closed'}, so nothing is packed for it`, 400, 'MO_NOT_OPEN')
    }
    if (data.soId && mo.soId && data.soId !== mo.soId) {
      throw new AppError(`${mo.moNumber} is for another sales order`, 400, 'WRONG_ORDER')
    }
    if (!mo.soId && mo.isJobWork) directJobWorkFor = mo.customerId
    data.soId = data.soId ?? mo.soId
  } else if (data.soId) {
    // An order made step by step packs only what its last step has passed, so
    // the receipt has to say which manufacturing order the pieces came off.
    const routed = await tx.manufacturingOrder.findFirst({
      where: { soId: data.soId, status: { notIn: ['DRAFT', 'CLOSED'] }, steps: { some: {} } },
      select: { moNumber: true },
    })
    if (routed) {
      throw new AppError(`${routed.moNumber} makes this order step by step: pick it as the manufacturing order these were packed for.`, 400, 'PICK_MO')
    }
  }

  // Packed for an order: it has to be one still being made, and every
  // garment on the receipt has to be on it. On a job-work order the
  // garments are made from the customer's fabric, so they are the
  // customer's stock at no value of ours — counted, tagged as theirs.
  // Its order's cancellation is waiting: nothing more is packed for it.
  await assertNotCancelling(tx, data.soId, 'nothing more is packed for it')
  let jobWorkFor: string | null = directJobWorkFor
  if (data.soId) {
    const so = await tx.salesOrder.findUnique({
      where: { id: data.soId },
      select: { soNumber: true, status: true, isJobWork: true, customerId: true, lines: { select: { itemId: true } } },
    })
    if (so?.isJobWork) jobWorkFor = so.customerId
    if (!so) throw new AppError('That sales order does not exist', 400, 'BAD_ORDER')
    if (!['CONFIRMED', 'IN_PRODUCTION', 'PARTIALLY_DISPATCHED'].includes(so.status)) {
      throw new AppError(`${so.soNumber} is ${so.status.toLowerCase().replace(/_/g, ' ')}, so nothing is being packed for it`, 400, 'ORDER_NOT_OPEN')
    }
    const onOrder = new Set(so.lines.map((l) => l.itemId))
    for (const l of data.lines) {
      if (!onOrder.has(l.itemId)) {
        throw new AppError(`${itemById.get(l.itemId)?.code ?? 'An item'} is not on ${so.soNumber}`, 400, 'NOT_ON_ORDER')
      }
    }
  }

  data.lines.forEach((l, i) => {
    const item = itemById.get(l.itemId)
    if (!item) throw new AppError(`Line ${i + 1}: that item does not exist`, 400, 'BAD_ITEM')
    if (!item.isActive) throw new AppError(`Line ${i + 1}: ${item.code} is switched off`, 400, 'INACTIVE')
    if (item.type !== 'FINISHED_GOOD') {
      throw new AppError(`Line ${i + 1}: ${item.code} is not a finished good`, 400, 'NOT_FINISHED_GOOD')
    }
    const run = item.style?.sizeGroupId
    if (run && !l.sizeId) {
      throw new AppError(`Line ${i + 1}: ${item.code} is cut in sizes, so say which size`, 400, 'NEEDS_SIZE')
    }
    if (l.sizeId) {
      const size = sizeById.get(l.sizeId)
      if (!size) throw new AppError(`Line ${i + 1}: that size does not exist`, 400, 'BAD_SIZE')
      if (!run) throw new AppError(`Line ${i + 1}: ${item.code} has no size run, so it takes no size`, 400, 'BAD_SIZE')
      if (size.sizeGroupId !== run) {
        throw new AppError(`Line ${i + 1}: size ${size.code} is not in ${item.code}'s size run`, 400, 'BAD_SIZE')
      }
    }
  })

  // A style still in sampling has no saleable stock; its pieces are samples.
  await assertStylesInProduction(tx, items.map((i) => i.styleId))

  const rates = await fgRates(tx, items, data.moId ?? null)
  for (const item of items) {
    if (!jobWorkFor && !rates.get(item.id)) {
      throw new AppError(
        `${item.code} has no approved BOM cost and no standard rate, so it cannot be valued. Approve its BOM costing, or set a standard rate on the item in Masters.`,
        400,
        'NO_RATE',
      )
    }
  }

  // Multi-brand phase 5: the pieces come in on the MO's brand (its order's
  // when packed without an MO). A customer's pieces are never a brand's.
  let shareId: string | null = null
  if (!jobWorkFor) {
    const mo = data.moId ? await tx.manufacturingOrder.findUnique({ where: { id: data.moId }, select: { brandId: true } }) : null
    const so = !mo && data.soId ? await tx.salesOrder.findUnique({ where: { id: data.soId }, select: { brandId: true } }) : null
    shareId = await ownShare(tx, mo?.brandId ?? so?.brandId ?? null)
  }

  // Checked first, so a refused receipt never takes a number.
  const fgrNumber = await nextDocumentNumber(tx, 'FGR', receiptDate)
  const created = await tx.finishedGoodsReceipt.create({
    data: {
      fgrNumber,
      receiptDate,
      warehouseId: data.warehouseId,
      soId: data.soId ?? null,
      moId: data.moId ?? null,
      brandId: shareId,
      notes: data.notes ?? null,
      createdById: userId,
      lines: {
        create: data.lines.map((l) => {
          const rate = rates.get(l.itemId)
          return {
            itemId: l.itemId,
            sizeId: l.sizeId ?? null,
            qty: l.qty,
            grade: l.grade ?? 'A',
            unitRate: jobWorkFor ? 0 : rate!.rate,
            rateSource: jobWorkFor ? 'JOB_WORK' : rate!.source,
          }
        }),
      },
    },
    include: receiptInclude,
  })

  for (const line of created.lines) {
    await recordMovement(tx, {
      brandId: shareId,
      itemId: line.itemId,
      warehouseId: created.warehouseId,
      sizeId: line.sizeId,
      grade: line.grade,
      ...(jobWorkFor ? { ownership: 'CUSTOMER_OWNED' as const, ownerCustomerId: jobWorkFor } : {}),
      transactionType: 'PRODUCTION',
      direction: 'IN',
      qty: Number(line.qty),
      unitRate: Number(line.unitRate),
      referenceType: 'FG_RECEIPT',
      referenceId: created.id,
      transactionDate: receiptDate,
      notes: `Finished goods in, ${fgrNumber}`,
    })
  }
  // On an order with a route, the pieces come off its last step: first
  // quality only once that step has passed them, B-grade only from pieces set
  // aside as B-grade. Refused, with the count, if the floor is not there yet.
  if (created.moId && (await tx.mOStep.count({ where: { moId: created.moId } }))) {
    await packForReceipt(tx, {
      moId: created.moId,
      fgReceiptId: created.id,
      lines: created.lines.map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, qty: Number(l.qty), grade: l.grade })),
      userId,
      date: receiptDate,
      capture: captureOf(data),
      bundleIds: data.bundleIds ?? null,
      fromBundles: data.fromBundles ?? null,
    })
  }
  if (created.moId) await syncMoPacked(tx, created.moId)
  return created
}

/**
 * POST /api/finished-goods
 *
 * Packed pieces into the store, by item and size, in one go: the receipt and
 * every stock movement are written together or not at all.
 */
router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createSchema.parse(req.body)
  // A double click or a retry receives it once: the form sends one request id until it saves.
  const { doc: receipt, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'FG_RECEIPT',
    userId: req.user!.id,
    make: (tx) => createFgReceipt(tx, data, req.user!.id),
    load: (id) => prisma.finishedGoodsReceipt.findUniqueOrThrow({ where: { id }, include: receiptInclude }),
    timeout: 30_000,
  })

  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'FinishedGoodsReceipt', entityId: receipt.id, after: receipt })
  const pieces = receipt.lines.reduce((s, l) => s + Number(l.qty), 0)
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${receipt.fgrNumber}: ${pieces.toLocaleString('en-IN')} pcs into ${receipt.warehouse.name}${repeat ? '. (That was the same request again: nothing more was saved.)' : ''}`,
    data: receipt,
    repeat,
  })
})

/**
 * POST /api/finished-goods/:id/cancel
 *
 * Takes the pieces back out of stock and marks the receipt cancelled. Refused
 * by the stock service, naming the size, once any of them have been sent out.
 */
router.post('/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const { before, after } = await prisma.$transaction((tx) => cancelFgReceipt(tx, req.params.id, reason, req.user!.id), { timeout: 30_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'FinishedGoodsReceipt', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.fgrNumber} cancelled; its pieces are out of stock again`, data: after })
})

/** A receipt cancelled: its pieces out of stock, its tags withdrawn, back to the floor's step. Also Undo carton's. */
export async function cancelFgReceipt(tx: Prisma.TransactionClient, id: string, reason: string, userId: string) {
  // Two clicks at once would both find it open and take its pieces out twice.
  await lockRow(tx, 'fgReceipt', id)
  const before = await tx.finishedGoodsReceipt.findUnique({ where: { id }, include: receiptInclude })
  if (!before) throw new AppError('Finished goods receipt not found', 404, 'NOT_FOUND')
  if (before.cancelledAt) throw new AppError(`${before.fgrNumber} is already cancelled`, 409, 'ALREADY_CANCELLED')
  // Packed as a carton at the Packing step (barcodes Phase 3): undone with its carton, or once its pieces are out of it.
  const sealedIn = await tx.fgCarton.findUnique({ where: { fgReceiptId: id }, select: { code: true, lines: { select: { qty: true, outQty: true } } } })
  if (sealedIn && sealedIn.lines.some((l) => l.qty > l.outQty)) {
    throw new AppError(`${before.fgrNumber} was packed as carton ${sealedIn.code}: undo the carton in Pack cartons, or take its pieces out of it first.`, 409, 'IN_A_CARTON')
  }
  // Pieces already sent out cannot be taken back a second time.
  await assertStockUnused(tx, { referenceId: before.id, label: before.fgrNumber, suggestion: 'Bring the pieces back first, or correct the stock with a stock adjustment.' })

  // What came in is what goes out: the same owner, size and grade.
  const ins = await tx.stockLedger.findMany({ where: { referenceType: 'FG_RECEIPT', referenceId: before.id, inQty: { gt: 0 } } })
  for (const row of ins) {
    await recordMovement(tx, {
      // Out of the share they came in on.
      brandId: row.brandId,
      itemId: row.itemId,
      warehouseId: row.warehouseId,
      sizeId: row.sizeId,
      grade: row.grade,
      ownership: row.ownership,
      ownerCustomerId: row.ownerCustomerId,
      transactionType: 'ADJUSTMENT',
      direction: 'OUT',
      qty: Number(row.inQty),
      referenceType: 'FG_RECEIPT_CANCEL',
      referenceId: before.id,
      notes: `Cancelled ${before.fgrNumber}: ${reason}`,
      earlierDate: 'move-up',
    })
  }
  const after = await tx.finishedGoodsReceipt.update({
    where: { id: before.id },
    data: { cancelledAt: new Date(), cancelledById: userId, cancelReason: reason },
    include: receiptInclude,
  })
  // Its pieces' garment tags go with them; refused if any are packed or sent.
  await voidForCancelledReceipt(tx, before.id, `Cancelled ${before.fgrNumber}: ${reason}`, userId)
  // On an order with a route, the pieces go back to the step they were packed from.
  await unpackForReceipt(tx, before.id, `Cancelled ${before.fgrNumber}: ${reason}`, userId)
  // Its pieces come off the manufacturing order's packed again.
  if (after.moId) await syncMoPacked(tx, after.moId)
  return { before, after }
}

export default router
