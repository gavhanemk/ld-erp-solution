import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requireAnyPermission, requirePermission, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { createOnce, requestIdOf } from '../lib/onceFor'
import { closeCarton, closeCartonSchema, closedCarton, intoStock, packRefusal, positionInOrder, undoCarton } from '../services/fgCartonPack.service'
import { packableBundles, readyToPack, sendsFromHand } from '../services/floor.service'
import { isLastStep } from '../services/route.service'
import { getPrintHeader } from '../lib/printData'
import { assertPackCartonsOn, stickerAddress } from '../services/sticker/site'
import { draftPackingList, packingListDoc } from '../services/packingList.service'
import { scanOntoChallan } from '../services/garmentMove.service'
import { looseOnChallan } from '../services/fgCartonHooks.service'
import { editCarton, mergeCartons, repackChallan, repackView, splitCarton } from '../services/fgCartonEdit.service'
import { ownBrandOrder } from '../services/garment.service'
import {
  cartonCodeCandidates,
  cartonCounts,
  cartonListWhere,
  cartonsFreeFor,
  cartonInclude,
  dispatchCartons,
  cartonContents,
  moveCarton,
  openCarton,
  OURS,
  takeOut,
  packCarton,
  packedBySpot,
  removeCartonFromChallan,
  type CartonFull,
  type CartonOwner,
} from '../services/fgCarton.service'

/*
 * Inventory → Finished Goods → Cartons: garments packed in the store into
 * cartons with their own sticker, and those cartons scanned or picked onto a
 * delivery challan for their order.
 */

const router = Router()
const MODULE = 'inventory'
const OPEN = ['CONFIRMED', 'IN_PRODUCTION', 'PARTIALLY_DISPATCHED'] as const

/** A carton as the screens show it: its pieces by item and size, and in all. */
function shape(c: CartonFull) {
  const pieces = c.lines.reduce((t, l) => t + l.qty, 0)
  // Each item once, its sizes in run order: "LD-SH-2601 · SHI-007 White · 38×5 40×10".
  const items = new Map<string, { itemId: string; code: string; name: string; description: string | null; colour: string | null; style: string | null; styleName: string | null; grade: string; sizes: Array<{ sizeId: string; code: string; qty: number; out: number; inside: number }>; pieces: number }>()
  for (const l of c.lines) {
    const k = `${l.itemId}|${l.grade}`
    const it = items.get(k) ?? {
      itemId: l.itemId,
      code: l.item.code,
      name: l.item.name,
      description: l.item.description,
      colour: l.item.color,
      style: l.item.style?.code ?? null,
      styleName: l.item.style?.name ?? null,
      grade: l.grade,
      sizes: [],
      pieces: 0,
    }
    it.sizes.push({ sizeId: l.sizeId, code: l.size.code, qty: l.qty, out: l.outQty, inside: l.qty - l.outQty })
    it.pieces += l.qty
    items.set(k, it)
  }
  return {
    id: c.id,
    code: c.code,
    status: c.status,
    store: c.warehouse,
    order: c.so ? { id: c.so.id, soNumber: c.so.soNumber, poRef: c.so.customerPORef, customer: c.so.customer?.name ?? null } : null,
    challan: c.dc,
    notes: c.notes,
    printCount: c.printCount,
    /** Printed once, then its contents changed: the sticker on it is out of date (28 Dec 2026). */
    reprint: c.printCount === 0 && !!c.lastPrintedAt,
    lastPrintedAt: c.lastPrintedAt,
    dispatchedAt: c.dispatchedAt,
    openedAt: c.openedAt,
    openReason: c.openReason,
    packedBy: c.createdBy?.name ?? null,
    createdAt: c.createdAt,
    pieces,
    // Taken out since it was packed, and what is still inside (barcodes Phase 3).
    out: c.lines.reduce((t, l) => t + l.outQty, 0),
    inside: c.lines.reduce((t, l) => t + l.qty - l.outQty, 0),
    grossKg: c.grossKg == null ? null : Number(c.grossKg),
    netKg: c.netKg == null ? null : Number(c.netKg),
    packedAtStep: c.packedAtStep,
    items: [...items.values()],
  }
}

/** The cartons: in the store by default, or dispatched, opened, or all. */
router.get('/', requirePermission(MODULE, 'view'), async (req, res) => {
  const str = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim() : '')
  const where = await cartonListWhere(prisma, { status: str('status') || 'PACKED', q: str('q'), warehouseId: str('warehouseId') || undefined, soId: str('soId') || undefined })
  const [rows, counts] = await Promise.all([
    prisma.fgCarton.findMany({ where, include: cartonInclude, orderBy: { createdAt: 'desc' }, take: 300 }),
    // Beside each status, how many the search finds there (barcodes Phase 5).
    cartonCounts(prisma, { q: str('q'), warehouseId: str('warehouseId') || undefined, soId: str('soId') || undefined }),
  ])
  res.json({ success: true, data: rows.map(shape), counts })
})

/**
 * A store's finished pieces, by style, item, size and grade: how many there
 * are, how many are already sealed in cartons, and how many are free to pack.
 */
router.get('/stock', requirePermission(MODULE, 'view'), async (req, res) => {
  const warehouseId = typeof req.query.warehouseId === 'string' ? req.query.warehouseId : ''
  if (!warehouseId) throw new AppError('Pick the store.', 400, 'NO_STORE')
  // For a job-work order, the customer's own goods (23 Dec 2026); otherwise ours.
  const soId = typeof req.query.soId === 'string' ? req.query.soId : ''
  const jobWork = soId ? await prisma.salesOrder.findUnique({ where: { id: soId }, select: { isJobWork: true, customerId: true } }) : null
  const owner: CartonOwner = jobWork?.isJobWork ? { ownership: 'CUSTOMER_OWNED', ownerCustomerId: jobWork.customerId } : OURS
  const rows = await prisma.$queryRaw<Array<{ itemId: string; sizeId: string; grade: string; qty: number }>>`
    SELECT l."itemId", l."sizeId", l.grade, SUM(l."inQty" - l."outQty")::float8 AS qty
    FROM ld_erp.stock_ledger l JOIN ld_erp.items i ON i.id = l."itemId"
    WHERE l."warehouseId" = ${warehouseId} AND l.ownership::text = ${owner.ownership} AND l."ownerCustomerId" IS NOT DISTINCT FROM ${owner.ownerCustomerId}::text
      AND l."sizeId" IS NOT NULL AND i.type::text = 'FINISHED_GOOD'
    GROUP BY 1, 2, 3
    HAVING SUM(l."inQty" - l."outQty") > 0`
  const itemIds = [...new Set(rows.map((r) => r.itemId))]
  const [items, sizes, packed] = await Promise.all([
    prisma.item.findMany({
      where: { id: { in: itemIds } },
      select: { id: true, code: true, name: true, description: true, color: true, style: { select: { id: true, code: true, name: true } } },
    }),
    prisma.size.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.sizeId))] } }, select: { id: true, code: true, sequence: true } }),
    packedBySpot(prisma, itemIds, undefined, owner),
  ])
  const sizeOf = new Map(sizes.map((z) => [z.id, z]))
  const out = items
    .map((it) => ({
      id: it.id,
      code: it.code,
      name: it.name,
      description: it.description,
      colour: it.color,
      style: it.style ? { id: it.style.id, code: it.style.code, name: it.style.name } : null,
      sizes: rows
        .filter((r) => r.itemId === it.id)
        .map((r) => {
          const inStock = Number(r.qty)
          const sealed = packed.get(`${r.itemId}|${warehouseId}|${r.sizeId}|${r.grade}`) ?? 0
          return { sizeId: r.sizeId, code: sizeOf.get(r.sizeId)?.code ?? '', sequence: sizeOf.get(r.sizeId)?.sequence ?? 0, grade: r.grade, inStock, packed: sealed, free: Math.max(0, inStock - sealed) }
        })
        .sort((a, b) => a.sequence - b.sequence || a.grade.localeCompare(b.grade)),
    }))
    .sort((a, b) => (a.style?.code ?? '').localeCompare(b.style?.code ?? '') || a.code.localeCompare(b.code))
  res.json({ success: true, data: out })
})

const packSchema = z.object({
  warehouseId: z.string().min(1, 'Pick the store'),
  soId: z.string().min(1).nullable().optional(),
  notes: z.string().trim().max(200).nullable().optional(),
  lines: z
    .array(z.object({ itemId: z.string().min(1), sizeId: z.string().min(1), grade: z.enum(['A', 'B']).optional(), qty: z.number().int().positive() }))
    .min(1, 'Put at least one piece in the carton')
    .max(500),
})
router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = packSchema.parse(req.body)
  const { carton, soNumber } = await prisma.$transaction((tx) => packCarton(tx, data, req.user?.id ?? null), { timeout: 60_000, maxWait: 20_000 })
  const out = shape(carton)
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'FgCarton', entityId: carton.id, after: { code: carton.code, store: carton.warehouse.name, order: soNumber, pieces: out.pieces } })
  res.status(201).json({ success: true, message: `${carton.code} packed: ${out.pieces} pcs${soNumber ? ` for ${soNumber}` : ''}, ready to print its sticker.`, data: out })
})

/** Pack cartons at the Packing step (barcodes Phase 3): what the order has ready to pack, and its cartons so far. */
router.get('/ready/:moId', requirePermission(MODULE, 'view'), async (req, res) => {
  assertPackCartonsOn()
  const mo = await prisma.manufacturingOrder.findUnique({
    where: { id: req.params.moId },
    select: {
      id: true,
      moNumber: true,
      isJobWork: true,
      outsideBrandId: true,
      tagGarments: true,
      brand: { select: { name: true } },
      outsideBrand: { select: { name: true } },
      customer: { select: { name: true } },
      so: { select: { id: true, soNumber: true, customerPORef: true, customer: { select: { name: true } } } },
    },
  })
  if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
  const [lines, bundles, packed, steps] = await Promise.all([
    prisma.$transaction((tx) => readyToPack(tx, mo.id), { timeout: 30_000 }),
    prisma.$transaction((tx) => packableBundles(tx, mo.id), { timeout: 30_000 }),
    prisma.fgCarton.findMany({
      where: { moId: mo.id },
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, status: true, packedAtStep: true, dcId: true, createdAt: true, warehouseId: true, lines: { select: { qty: true, outQty: true, grade: true } }, _count: { select: { garments: true, moves: true } } },
    }),
    prisma.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, name: true, kind: true, isQcStep: true, execution: true, skippedAt: true } }),
  ])
  // The last steps, for "Packed by" and for counting a scanned bundle's pieces the way the server does.
  const last = steps.filter((s) => isLastStep(steps, s.id))
  // Each carton's place in the order (positionInOrder's rule), from one read: the order's cartons, oldest first.
  const inOrder = await prisma.fgCarton.findMany({
    where: mo.so ? { soId: mo.so.id } : { moId: mo.id },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    select: { id: true },
  })
  const placeOf = new Map(inOrder.map((c, i) => [c.id, i + 1]))
  const cartons = packed.map((c) => ({
      id: c.id,
      code: c.code,
      status: c.status,
      packedAtStep: c.packedAtStep,
      grade: c.lines[0]?.grade ?? 'A',
      pieces: c.lines.reduce((s, l) => s + l.qty, 0),
      tags: c._count.garments,
      // Undo only while nothing in it has moved on.
      canUndo: c.packedAtStep && c.status === 'PACKED' && !c.dcId && !c._count.moves && c.lines.every((l) => l.outQty === 0),
      position: placeOf.get(c.id) ?? 1,
      warehouseId: c.warehouseId,
      createdAt: c.createdAt,
    }))
  res.json({
    success: true,
    data: {
      mo: {
        id: mo.id,
        moNumber: mo.moNumber,
        soId: mo.so?.id ?? null,
        soNumber: mo.so?.soNumber ?? null,
        poRef: mo.so?.customerPORef ?? null,
        customer: mo.so?.customer.name ?? mo.customer?.name ?? null,
        brand: mo.outsideBrand?.name ?? mo.brand.name,
        // Our tags only on our own goods with tags on; customers' goods get nothing (spec §16).
        ownBrand: ownBrandOrder(mo),
        tags: ownBrandOrder(mo) && mo.tagGarments,
        isJobWork: mo.isJobWork,
      },
      lines,
      // The picker's rows (24 Dec 2026): each bundle with what it has ready by grade, and why it cannot go in a
      // carton of each grade when it cannot.
      bundles: bundles.map((b) => ({
        id: b.bundleId,
        code: b.code,
        moLineId: b.moLineId,
        colour: b.colour,
        style: b.style,
        size: b.size,
        // A bundle holding two sizes names both in that grade's list ("S + M").
        sizes: b.sizes,
        a: b.a,
        b: b.b,
        why: { A: packRefusal(b, 'A'), B: packRefusal(b, 'B') },
      })),
      cartons,
      lastStepIds: last.map((s) => s.id),
      handStepIds: last.filter(sendsFromHand).map((s) => s.id),
    },
  })
})

/** A carton closed at the Packing step: its pieces into finished goods, tagged (own brand), sealed. Sent once. */
router.post('/close', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  assertPackCartonsOn()
  const data = closeCartonSchema.parse(req.body)
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'FG_CARTON_CLOSE',
    userId: req.user!.id,
    make: async (tx) => {
      const out = await closeCarton(tx, data, req.user!.id)
      return { id: out.cartonId, ...out }
    },
    load: async (id) => ({ id, ...(await closedCarton(prisma, id)) }),
    timeout: 60_000,
  })
  const pieces = data.bundles.reduce((s, l) => s + l.qty, 0)
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'FgCarton', entityId: doc.id, after: { ...doc, grade: data.grade, bundles: data.bundles } })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${doc.code} closed: carton ${doc.position} of the order, ${pieces} pcs into finished goods (${doc.fgrNumber})${doc.tagIds.length ? `, ${doc.tagIds.length} tags made` : ''}.${repeat ? ' (That was the same request again: nothing more was saved.)' : ''}`,
    data: doc,
    repeat,
  })
})

/**
 * POST /api/fg-cartons/into-stock — Put into stock without a carton (24 Dec 2026, the owner: "every packed piece must
 * come from a named bundle, also in Put into stock without a carton"): the bundles picked go into finished goods on
 * today's receipt, with no carton. Once per request, so a double click books them once.
 */
router.post('/into-stock', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  assertPackCartonsOn()
  const data = closeCartonSchema.parse(req.body)
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'FG_INTO_STOCK',
    userId: req.user!.id,
    make: async (tx) => {
      const out = await intoStock(tx, data, req.user!.id)
      return { id: out.receiptId, ...out }
    },
    load: async (id) => {
      const r = await prisma.finishedGoodsReceipt.findUniqueOrThrow({ where: { id }, select: { fgrNumber: true, lines: { select: { qty: true } } } })
      return { id, receiptId: id, fgrNumber: r.fgrNumber, pieces: r.lines.reduce((t, l) => t + Number(l.qty), 0) }
    },
    timeout: 60_000,
  })
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'FinishedGoodsReceipt', entityId: doc.id, after: { ...doc, grade: data.grade, bundles: data.bundles } })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${doc.pieces} pcs into finished goods without a carton (${doc.fgrNumber}).${repeat ? ' (Already saved.)' : ''}`,
    data: doc,
    repeat,
  })
})

/** Pieces taken out of a carton, loose in its store: by their tags, or how many of each for a carton without tags. */
router.post('/:id/take-out', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = z
    .object({
      garmentCodes: z.array(z.string().trim().min(1).max(80)).max(2000).optional().nullable(),
      lines: z.array(z.object({ itemId: z.string().min(1), sizeId: z.string().min(1), grade: z.enum(['A', 'B']), qty: z.number().int().min(0) })).max(500).optional().nullable(),
      note: z.string().trim().max(300).optional().nullable(),
    })
    .parse(req.body)
  const out = await prisma.$transaction((tx) => takeOut(tx, req.params.id, data, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'FgCarton', entityId: req.params.id, after: { takeOut: data, ...out } })
  res.json({ success: true, message: `${out.out} pcs taken out of ${out.code}; ${out.inside ? `${out.inside} still inside` : 'it is empty now'}.`, data: out })
})

// ─── Cartons stay flexible until the invoice (28 Dec 2026, the owner) ─────────
const cartonLines = z
  .array(z.object({ itemId: z.string().min(1), sizeId: z.string().min(1), grade: z.enum(['A', 'B']).default('A'), qty: z.number().int().min(0) }))
  .max(500)
const note = z.string().trim().max(300).optional().nullable()

/** A carton's contents changed: each item and size to how many there should be, in the store or on a draft challan. */
router.post('/:id/edit', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = z.object({ lines: cartonLines, note }).parse(req.body)
  const out = await prisma.$transaction((tx) => editCarton(tx, req.params.id, data, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'FgCarton', entityId: req.params.id, after: { edit: data, ...out } })
  const said = [out.putIn ? `${out.putIn} pcs put in` : '', out.takenOut ? `${out.takenOut} pcs back in the store` : '', out.challan ? `${out.challan} updated` : ''].filter(Boolean).join(' · ')
  res.json({ success: true, message: out.inside ? `${out.code} now holds ${out.inside} pcs${said ? ` · ${said}` : ''}. Print its new sticker.` : `${out.code} is empty now${said ? ` · ${said}` : ''}.`, data: out })
})

/** Part of a carton moved into a new carton, with its own number and sticker. */
router.post('/:id/split', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = z.object({ lines: cartonLines.min(1, 'Say which pieces go into the new carton'), note }).parse(req.body)
  const out = await prisma.$transaction((tx) => splitCarton(tx, req.params.id, data, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'FgCarton', entityId: out.toId, after: { split: data, ...out } })
  res.json({ success: true, message: `${out.moved} pcs moved from ${out.from} into a new carton, ${out.to}. Print new stickers for both.`, data: out })
})

/** Everything in a carton moved into another one. */
router.post('/:id/merge', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = z.object({ intoId: z.string().min(1, 'Pick the carton it goes into'), note }).parse(req.body)
  const out = await prisma.$transaction((tx) => mergeCartons(tx, req.params.id, data.intoId, data, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'FgCarton', entityId: req.params.id, after: { merge: data, ...out } })
  res.json({ success: true, message: `${out.from} merged into ${out.into}: ${out.into} now holds ${out.inside} pcs and ${out.from} is empty. Print ${out.into}'s new sticker.`, data: out })
})

/** A dispatched challan's cartons, for re-packing before its invoice. */
router.get('/repack/:dcId', requirePermission('sales', 'view'), async (req, res) => {
  res.json({ success: true, data: await repackView(prisma, req.params.dcId) })
})

/** A dispatched challan's cartons re-packed before its invoice: each size's total as dispatched. */
router.post('/repack/:dcId', requirePermission('sales', 'edit'), async (req: AuthRequest, res) => {
  const data = z.object({ cartons: z.array(z.object({ id: z.string().min(1).nullable(), lines: cartonLines })).min(1).max(500), note }).parse(req.body)
  const out = await prisma.$transaction((tx) => repackChallan(tx, req.params.dcId, data, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, { module: 'sales', action: 'UPDATE', entityType: 'DeliveryChallan', entityId: req.params.dcId, after: { repack: data, ...out } })
  res.json({
    success: true,
    message: `${out.dcNumber} re-packed: ${out.cartons} ${out.cartons === 1 ? 'carton' : 'cartons'}${out.made.length ? `, new ${out.made.join(', ')}` : ''}${out.packingList ? `; packing list ${out.packingList} drawn again` : ''}.`,
    data: out,
  })
})

/** A carton moved whole to another store, without opening it. */
router.post('/:id/move', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = z.object({ toWarehouseId: z.string().min(1, 'Pick the store it goes to'), note: z.string().trim().max(300).optional().nullable() }).parse(req.body)
  const out = await prisma.$transaction((tx) => moveCarton(tx, req.params.id, data, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'FgCarton', entityId: req.params.id, after: { move: data, ...out } })
  res.json({ success: true, message: `${out.code} moved from ${out.from} to ${out.to} with its ${out.pieces} pcs.`, data: out })
})

/** A carton closed by mistake, undone while nothing in it has moved on. */
router.post('/:id/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Say why, in a few words').max(300) }).parse(req.body)
  const out = await prisma.$transaction((tx) => undoCarton(tx, req.params.id, reason, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'FgCarton', entityId: req.params.id, before: { ...out, reason } })
  res.json({ success: true, message: `${out.code} undone: ${out.fgrNumber} cancelled, its tags withdrawn and its pieces back at the Packing step.`, data: out })
})

router.post('/:id/open', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Say why the carton is opened') }).parse(req.body)
  const carton = await prisma.$transaction((tx) => openCarton(tx, req.params.id, reason, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'FgCarton', entityId: carton.id, after: { code: carton.code, opened: reason } })
  res.json({ success: true, message: `${carton.code} opened: its pieces are loose in ${carton.warehouse.name} again.`, data: shape(carton) })
})

/** A carton by its scanned or typed sticker code. */
router.get('/scan/:code', requirePermission(MODULE, 'view'), async (req, res) => {
  const raw = decodeURIComponent(req.params.code)
  const c = await prisma.fgCarton.findFirst({ where: { code: { in: cartonCodeCandidates(raw) } }, include: cartonInclude })
  if (!c) throw new AppError(`No carton with the code ${raw.trim().toUpperCase()}. Check the sticker.`, 404, 'NOT_FOUND')
  // Packed, taken out and inside, and what happened to it (barcodes Phase 3, §8.6).
  const [contents, tags] = await Promise.all([cartonContents(prisma, c.id), prisma.garment.count({ where: { cartonId: c.id, status: 'PACKED' } })])
  res.json({ success: true, data: { ...shape(c), contents, tags } })
})

/** Carton stickers to print: the company, and each carton's buyer, order and contents. */
router.get('/labels', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = String(req.query.ids ?? '').split(',').filter(Boolean).slice(0, 300)
  if (!ids.length) throw new AppError('Choose the cartons to print', 400, 'NO_IDS')
  const [company, rows] = await Promise.all([
    prisma.company.findFirst({ select: { name: true, logoUrl: true, stickerLinkAddress: true } }),
    prisma.fgCarton.findMany({ where: { id: { in: ids }, status: { in: ['PACKED', 'OPEN'] } }, include: cartonInclude, orderBy: { code: 'asc' } }),
  ])
  const cartons = await Promise.all(rows.map(async (c) => ({ ...shape(c), position: await positionInOrder(prisma, c.id) })))
  res.json({ success: true, data: { company: company?.name ?? '', logo: company?.logoUrl ?? null, linkAddress: stickerAddress(company?.stickerLinkAddress), cartons } })
})

router.post('/printed', requirePermission(MODULE, 'view'), async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.string().min(1)).min(1).max(300) }).parse(req.body)
  await prisma.fgCarton.updateMany({ where: { id: { in: ids } }, data: { printCount: { increment: 1 }, lastPrintedAt: new Date() } })
  res.json({ success: true })
})

// ── The packing list (barcodes Phase 4) ─────────────────────────────────

/** Who may read a packing list: the store that packs and sends it, and Sales, whose register links to it (Phase 5). */
export const packingListReaders = requireAnyPermission([
  [MODULE, 'view'],
  ['sales', 'view'],
])

/** The draft for an order, for an inspector before dispatch: its cartons not yet dispatched. */
router.get('/packing-list', packingListReaders, async (req, res) => {
  const where = z.object({ soId: z.string().min(1).optional(), moId: z.string().min(1).optional() }).parse(req.query)
  const [header, list] = await Promise.all([getPrintHeader('PL'), draftPackingList(prisma, where)])
  res.json({ success: true, data: { ...header, list: { ...list, id: null, invoiceNumbers: [], cancelReason: null } } })
})

/** An issued packing list, as it was at dispatch. */
router.get('/packing-lists/:id', packingListReaders, async (req, res) => {
  const [header, list] = await Promise.all([getPrintHeader('PL'), packingListDoc(prisma, req.params.id)])
  res.json({ success: true, data: { ...header, list } })
})

// ── Loading cartons onto a delivery challan ──────────────────────────────

/** Open orders to load cartons for: what is packed for each, and drafts being loaded. */
router.get('/dispatch/orders', requirePermission('sales', 'view'), async (_req, res) => {
  const [orders, packedFor, drafts] = await Promise.all([
    prisma.salesOrder.findMany({
      where: { status: { in: [...OPEN] } },
      select: { id: true, soNumber: true, customerPORef: true, customer: { select: { name: true } }, lines: { select: { itemId: true } } },
      orderBy: { soNumber: 'desc' },
      take: 500,
    }),
    prisma.fgCarton.groupBy({ by: ['soId'], where: { status: { in: ['PACKED', 'OPEN'] }, dcId: null, soId: { not: null } }, _count: { _all: true } }),
    prisma.deliveryChallan.findMany({
      where: { status: 'DRAFT', OR: [{ fgCartons: { some: {} } }, { garments: { some: {} } }] },
      select: { id: true, dcNumber: true, soId: true, warehouse: { select: { name: true } }, _count: { select: { fgCartons: true, garments: true } } },
    }),
  ])
  res.json({
    success: true,
    data: orders.map((o) => ({
      soId: o.id,
      soNumber: o.soNumber,
      poRef: o.customerPORef,
      customer: o.customer?.name ?? '',
      // Its items, so a carton packed for it offers only them.
      itemIds: [...new Set(o.lines.map((l) => l.itemId).filter(Boolean))],
      packed: packedFor.find((p) => p.soId === o.id)?._count._all ?? 0,
      drafts: drafts.filter((d) => d.soId === o.id).map((d) => ({ dcId: d.id, dcNumber: d.dcNumber, store: d.warehouse?.name ?? '', cartons: d._count.fgCartons, loose: d._count.garments })),
    })),
  })
})

/** Cartons free to load for an order: packed for it, or for no order, holding only its items. */
router.get('/dispatch/available', requirePermission('sales', 'view'), async (req, res) => {
  const soId = typeof req.query.soId === 'string' ? req.query.soId : ''
  if (!soId) throw new AppError('Pick the order.', 400, 'NO_ORDER')
  res.json({ success: true, data: (await cartonsFreeFor(prisma, soId)).map(shape) })
})

/** What is loaded on a challan: its cartons in loading order (1, 2, …) with what is inside, its loose pieces, and pieces by size. */
async function loading(dcId: string) {
  const dc = await prisma.deliveryChallan.findUnique({
    where: { id: dcId },
    select: { id: true, dcNumber: true, status: true, soId: true, warehouse: { select: { id: true, name: true } } },
  })
  if (!dc) return null
  const [cartons, pieces] = await Promise.all([
    prisma.fgCarton.findMany({ where: { dcId }, include: cartonInclude, orderBy: [{ loadedAt: { sort: 'asc', nulls: 'last' } }, { code: 'asc' }] }),
    prisma.garment.findMany({
      where: looseOnChallan(dcId),
      select: { id: true, code: true, grade: true, size: { select: { code: true } }, item: { select: { code: true, name: true, color: true, style: { select: { code: true } } } } },
      orderBy: { code: 'asc' },
    }),
  ])
  const shaped = cartons.map((c, i) => ({ ...shape(c), n: i + 1 }))
  const loose = pieces.map((g) => ({ id: g.id, code: g.code, grade: g.grade, size: g.size?.code ?? '', what: `${g.item.style?.code ?? g.item.name} · ${g.item.code} ${g.item.color ?? ''}`.trim() }))
  const bySize = new Map<string, number>()
  for (const c of shaped) for (const it of c.items) for (const s of it.sizes) if (s.inside > 0) bySize.set(s.code, (bySize.get(s.code) ?? 0) + s.inside)
  for (const g of loose) bySize.set(g.size, (bySize.get(g.size) ?? 0) + 1)
  return {
    dcId: dc.id,
    dcNumber: dc.dcNumber,
    status: dc.status,
    soId: dc.soId,
    store: dc.warehouse,
    cartons: shaped,
    loose,
    pieces: shaped.reduce((t, c) => t + c.inside, 0) + loose.length,
    bySize: [...bySize].map(([code, qty]) => ({ code, qty })),
  }
}

router.get('/dispatch/:dcId', requirePermission('sales', 'view'), async (req, res) => {
  const out = await loading(req.params.dcId)
  if (!out) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
  res.json({ success: true, data: out })
})

/** A scan onto the challan: a carton's code, or a piece's tag (loose, not sealed in a carton). */
router.post('/dispatch/scan', requirePermission('sales', 'create'), async (req: AuthRequest, res) => {
  const data = z.object({ soId: z.string().min(1, 'Pick the order'), dcId: z.string().nullable().optional(), code: z.string().trim().min(1) }).parse(req.body)
  const r = await prisma.$transaction((tx) => scanOntoChallan(tx, data, req.user!.id), { timeout: 60_000, maxWait: 20_000 })
  res.json({ success: true, message: `${r.code} on the challan.`, data: await loading(r.dcId) })
})

router.delete('/dispatch/:dcId/cartons/:cartonId', requirePermission('sales', 'create'), async (req: AuthRequest, res) => {
  const r = await prisma.$transaction((tx) => removeCartonFromChallan(tx, req.params.dcId, req.params.cartonId, req.user!.id), { timeout: 60_000, maxWait: 20_000 })
  res.json({
    success: true,
    message: r.emptied ? `${r.code} taken off; ${r.dcNumber} had nothing left, so it is cancelled.` : `${r.code} taken off ${r.dcNumber}.`,
    data: r.emptied ? null : await loading(req.params.dcId),
  })
})

router.post('/dispatch/:dcId/dispatch', requirePermission('sales', 'create'), async (req: AuthRequest, res) => {
  const data = z
    .object({ vehicleNumber: z.string().trim().max(20).nullable().optional(), transporter: z.string().trim().max(100).nullable().optional(), lrNumber: z.string().trim().max(50).nullable().optional() })
    .parse(req.body ?? {})
  const r = await prisma.$transaction((tx) => dispatchCartons(tx, req.params.dcId, data, req.user!.id), { timeout: 120_000, maxWait: 20_000 })
  await writeAuditLog(req, { module: 'sales', action: 'UPDATE', entityType: 'DeliveryChallan', entityId: req.params.dcId, after: { dispatched: true, cartons: r.cartons, pieces: r.pieces } })
  // Its packing list, issued with the dispatch.
  const packingList = await prisma.packingList.findUnique({ where: { dcId: req.params.dcId }, select: { id: true, plNumber: true } })
  res.json({
    success: true,
    message: `${r.dcNumber} dispatched: ${r.cartons} ${r.cartons === 1 ? 'carton' : 'cartons'}, ${r.pieces} pcs${packingList ? `; packing list ${packingList.plNumber}` : ''}.`,
    data: { dcId: req.params.dcId, dcNumber: r.dcNumber, packingList },
  })
})

export default router
