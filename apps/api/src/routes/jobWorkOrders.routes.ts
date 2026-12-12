import { Router } from 'express'
import type { JobWorkOrderStatus, Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { writeAuditLog } from '../lib/audit'
import { createOnce, requestIdOf } from '../lib/onceFor'
import { getPrintHeader } from '../lib/printData'
import {
  amendJobWorkOrderSchema,
  amendOrder,
  cancelJobWorkOrderSchema,
  cancelOrder,
  createJobWorkOrderSchema,
  createOrder,
  editDraft,
  editJobWorkOrderSchema,
  loadOrder,
  orderInclude,
  rateFor,
  releaseOrder,
  sentByLine,
  shapeOrder,
  STATUS_WORDS,
  type LoadedOrder,
} from '../services/jobWork/order.service'

/**
 * Job work orders made from a store (docs/15): /api/inventory/job-work/orders.
 * Mounted ahead of the inventory router, so "orders" is never read as a
 * challan's id. Rates go only to those who may see purchase money.
 */
const router = Router()
const MODULE = 'inventory'
const seesMoney = (req: AuthRequest) => userCan(req.user, 'purchase', 'view')
const run = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn, { timeout: 60_000, maxWait: 20_000 })

const STATUSES: JobWorkOrderStatus[] = ['DRAFT', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'SHORT_CLOSED', 'CLOSED', 'CANCELLED', 'OPEN']

/** An order as the screens get it, with what has gone out on each line. */
const shaped = async (o: LoadedOrder, req: AuthRequest) => shapeOrder(o, seesMoney(req), await sentByLine(prisma, [o.id]))

/** GET / — the orders, newest first. ?source=STORE (default) | FLOOR | ALL; status, jobWorkerId, operationId, q. */
router.get('/', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const and: Prisma.JobWorkOrderWhereInput[] = []
  const source = text(req.query.source) ?? 'STORE'
  if (source !== 'ALL') {
    if (source !== 'STORE' && source !== 'FLOOR') throw new AppError(`Unknown source '${source}'`, 400, 'BAD_SOURCE')
    and.push({ source })
  }
  const status = text(req.query.status)
  if (status) {
    if (!STATUSES.includes(status as JobWorkOrderStatus)) throw new AppError(`Unknown status '${status}'`, 400, 'BAD_STATUS')
    and.push({ status: status as JobWorkOrderStatus })
  }
  const jobWorkerId = text(req.query.jobWorkerId)
  if (jobWorkerId) and.push({ vendorId: jobWorkerId })
  const operationId = text(req.query.operationId)
  if (operationId) and.push({ operationId })
  const q = text(req.query.q)
  if (q) {
    and.push({
      OR: [
        { orderNumber: { contains: q, mode: 'insensitive' } },
        { vendor: { name: { contains: q, mode: 'insensitive' } } },
        { operation: { name: { contains: q, mode: 'insensitive' } } },
        { mo: { moNumber: { contains: q, mode: 'insensitive' } } },
        { so: { soNumber: { contains: q, mode: 'insensitive' } } },
        { lines: { some: { inputItem: { name: { contains: q, mode: 'insensitive' } } } } },
      ],
    })
  }
  const where: Prisma.JobWorkOrderWhereInput = and.length ? { AND: and } : {}
  const [rows, total] = await Promise.all([
    prisma.jobWorkOrder.findMany({ where, include: orderInclude, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.jobWorkOrder.count({ where }),
  ])
  const money = seesMoney(req as AuthRequest)
  const sent = await sentByLine(prisma, rows.map((o) => o.id))
  res.json({
    success: true,
    data: rows.map((o) => shapeOrder(o, money, sent)),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  })
})

/**
 * GET /rate-preview — what a new order would start with, for the form as the
 * job worker, process, MO and items are picked: rate and where it comes from,
 * loss norm, inspection, mode and due back.
 */
router.get('/rate-preview', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const q = z
    .object({
      jobWorkerId: z.string().min(1, 'Pick the job worker'),
      operationId: z.string().min(1, 'Pick the process'),
      moId: z.string().optional(),
      itemIds: z.string().optional(),
      on: z.coerce.date().optional(),
    })
    .parse(req.query)
  const on = q.on ?? new Date()
  const styleIds = q.moId ? [...new Set((await prisma.mOLine.findMany({ where: { moId: q.moId }, select: { styleId: true } })).map((l) => l.styleId))] : []
  const { process, resolved, lossNormPct } = await run((tx) =>
    rateFor(tx, {
      jobWorkerId: q.jobWorkerId,
      operationId: q.operationId,
      styleId: styleIds.length === 1 ? styleIds[0] : null,
      itemIds: (q.itemIds ?? '').split(',').filter(Boolean),
      on,
    }),
  )
  const money = seesMoney(req)
  res.json({
    success: true,
    data: {
      rate: money ? resolved.rate : null,
      basis: resolved.basis,
      rateSource: money ? resolved.source : null,
      needsRate: resolved.rate == null,
      level: resolved.level,
      lossNormPct: Number(lossNormPct),
      inspectionRequired: process.inspectionRequired,
      mode: process.jobWorkMode,
      dueBack: resolved.turnaroundDays != null ? new Date(on.getTime() + resolved.turnaroundDays * 86_400_000) : null,
    },
  })
})

/**
 * GET /sending?jobWorkerId= — what Send out needs once a job worker is picked:
 * their store (where their goods go, R8), their open orders with what each
 * line still has to send, and what they already hold — by unit, never one
 * mixed total — with how long the oldest has been out.
 */
router.get('/sending', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const jobWorkerId = z.string().min(1, 'Pick the job worker').parse(req.query.jobWorkerId)
  // The order the window was opened from, or picked: always on the list, even past the newest 100 (§16.5 #4).
  const wanted = typeof req.query.orderId === 'string' && req.query.orderId ? req.query.orderId : null
  const [stores, newest, held, oldest] = await Promise.all([
    prisma.warehouse.findMany({ where: { jobWorkerId, kind: 'JOB_WORK', isActive: true }, orderBy: { code: 'asc' }, select: { id: true, name: true, distanceKm: true } }),
    prisma.jobWorkOrder.findMany({ where: { vendorId: jobWorkerId, source: 'STORE', status: { in: ['RELEASED', 'IN_PROGRESS'] } }, include: orderInclude, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.$queryRaw<Array<{ unit: string | null; qty: number }>>`
      SELECT u.symbol AS unit, SUM(s."inQty" - s."outQty")::float8 AS qty
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      JOIN ld_erp.items i ON i.id = s."itemId"
      LEFT JOIN ld_erp.uom u ON u.id = i."uomId"
      WHERE w."jobWorkerId" = ${jobWorkerId} AND w.kind::text = 'JOB_WORK'
      GROUP BY u.symbol
      HAVING SUM(s."inQty" - s."outQty") > 0.0005`,
    prisma.jobWorkChallan.findFirst({ where: { jobWorkerId, status: { in: ['SENT', 'PARTLY_BACK'] } }, orderBy: { challanDate: 'asc' }, select: { challanDate: true } }),
  ])
  const extra =
    wanted && !newest.some((o) => o.id === wanted)
      ? await prisma.jobWorkOrder.findFirst({ where: { id: wanted, vendorId: jobWorkerId, source: 'STORE', status: { in: ['RELEASED', 'IN_PROGRESS'] } }, include: orderInclude })
      : null
  const open = extra ? [...newest, extra] : newest
  const sent = await sentByLine(prisma, open.map((o) => o.id))
  const money = seesMoney(req)
  res.json({
    success: true,
    data: {
      stores: stores.map((s) => ({ ...s, distanceKm: s.distanceKm == null ? null : Number(s.distanceKm) })),
      orders: open.map((o) => shapeOrder(o, money, sent)),
      pending: {
        perUnit: held.map((h) => ({ unit: h.unit ?? '', qty: Math.round(h.qty * 1000) / 1000 })),
        oldestDays: oldest ? Math.floor((Date.now() - oldest.challanDate.getTime()) / 86_400_000) : null,
      },
    },
  })
})

/** GET /:id/print — the order for the job worker, on the letterhead. */
router.get('/:id/print', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const o = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, include: orderInclude })
  if (!o) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  const jobWorker = await prisma.supplier.findUniqueOrThrow({
    where: { id: o.vendorId },
    select: { name: true, code: true, gstin: true, phone: true, address: true, city: true, state: true, stateCode: true, pincode: true },
  })
  const header = await getPrintHeader('JWO')
  res.json({ success: true, data: { ...header, order: await shaped(o, req), jobWorker } })
})

/**
 * GET /:id/history — what was done to the order and by whom, newest first,
 * in words: made, released, amended (what changed), cancelled.
 */
router.get('/:id/history', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const logs = await prisma.auditLog.findMany({
    where: { entityType: 'JobWorkOrder', entityId: req.params.id },
    orderBy: { createdAt: 'desc' },
    select: { id: true, action: true, before: true, after: true, createdAt: true, user: { select: { name: true } } },
  })
  const money = seesMoney(req)
  const said = (action: string, before: any, after: any): string => {
    if (action === 'CREATE') return after?.status === 'RELEASED' ? 'Made and released' : 'Saved as a draft'
    if (action === 'APPROVE') return 'Released: goods can go out on it'
    if (after?.status === 'CANCELLED') return `Cancelled: ${after.cancelReason ?? ''}`.trim()
    const changes: string[] = []
    if (before && after) {
      if (String(before.rate ?? '') !== String(after.rate ?? '')) changes.push(money ? `rate ${after.rateSource ?? ''}` : 'rate changed')
      if (String(before.expectedBy ?? '') !== String(after.expectedBy ?? '')) changes.push('due back moved')
      const qty = (o: any) => (o?.lines ?? []).map((l: any) => `${l.id}:${Number(l.plannedQty)}`).join('|')
      if (qty(before) !== qty(after)) changes.push('quantities changed')
      if (String(before.lossNormPct ?? '') !== String(after.lossNormPct ?? '') || before.inspectionRequired !== after.inspectionRequired) changes.push('loss norm / inspection changed')
      if (before.vendorId !== after.vendorId || before.operationId !== after.operationId) changes.push('job worker / process changed')
    }
    return changes.length ? `Changed: ${changes.join('; ')}` : 'Changed'
  }
  res.json({ success: true, data: logs.map((l) => ({ id: l.id, at: l.createdAt, by: l.user?.name ?? null, what: said(l.action, l.before, l.after) })) })
})

/** GET /:id — one order with its lines, and the challans that went out on it. */
router.get('/:id', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const o = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, include: orderInclude })
  if (!o) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  const challans = await prisma.jobWorkChallan.findMany({
    where: { orderId: o.id },
    orderBy: { challanDate: 'desc' },
    select: {
      id: true,
      challanNumber: true,
      challanDate: true,
      status: true,
      purpose: true,
      eWayRequired: true,
      eWayBillNo: true,
      fromWarehouse: { select: { name: true } },
      lines: { select: { qty: true, item: { select: { name: true, uom: { select: { symbol: true } } } } } },
    },
  })
  // What came back on it, receipt by receipt, and each receipt's inspections (Phase 3).
  const receipts = await prisma.jobWorkReturn.findMany({
    where: { lines: { some: { orderLine: { orderId: o.id } } } },
    orderBy: { returnDate: 'desc' },
    select: {
      id: true,
      returnNumber: true,
      receiveNumber: true,
      returnDate: true,
      theirChallanNo: true,
      cancelledAt: true,
      challan: { select: { challanNumber: true } },
      lines: { where: { orderLine: { orderId: o.id } }, select: { receivedQty: true, wastedQty: true, excessLossQty: true, excessLossValue: true, damagedQty: true, damagedPaidBy: true, damagedReason: { select: { name: true } }, unworkedQty: true, theirQty: true, inspectionStatus: true, item: { select: { name: true, uom: { select: { symbol: true } } } } } },
      inspections: {
        orderBy: { inspectionDate: 'desc' },
        select: {
          id: true,
          inspectionNumber: true,
          inspectionDate: true,
          cancelledAt: true,
          lines: { select: { inspectedQty: true, passedQty: true, reworkQty: true, rejectedQty: true, damagedQty: true, bGradeQty: true, returnLine: { select: { item: { select: { uom: { select: { symbol: true } } } } } } } },
        },
      },
    },
  })
  res.json({
    success: true,
    data: {
      ...(await shaped(o, req)),
      receipts: receipts.map((r) => ({
        id: r.id,
        returnNumber: r.returnNumber,
        receiveNumber: r.receiveNumber,
        returnDate: r.returnDate,
        theirChallanNo: r.theirChallanNo,
        challanNumber: r.challan.challanNumber,
        cancelled: r.cancelledAt != null,
        lines: r.lines.map((l) => ({
          item: l.item.name,
          unit: l.item.uom?.symbol ?? '',
          received: Number(l.receivedQty),
          theirQty: l.theirQty == null ? null : Number(l.theirQty),
          processLoss: Number(l.wastedQty),
          excessLoss: Number(l.excessLossQty),
          excessLossValue: Number(l.excessLossValue),
          damagedNotReturned: Number(l.damagedQty),
          damagedReason: l.damagedReason?.name ?? null,
          damagedPaidBy: l.damagedPaidBy,
          unworked: Number(l.unworkedQty),
          inspectionStatus: l.inspectionStatus,
        })),
        inspections: r.inspections.map((q) => {
          // Totals by unit: pieces and metres are never added together.
          const byUnit = new Map<string, { unit: string; inspected: number; passed: number; rework: number; rejected: number; damaged: number; bGrade: number }>()
          for (const l of q.lines) {
            const unit = l.returnLine.item.uom?.symbol ?? ''
            const t = byUnit.get(unit) ?? { unit, inspected: 0, passed: 0, rework: 0, rejected: 0, damaged: 0, bGrade: 0 }
            t.inspected += Number(l.inspectedQty)
            t.passed += Number(l.passedQty)
            t.rework += Number(l.reworkQty)
            t.rejected += Number(l.rejectedQty)
            t.damaged += Number(l.damagedQty)
            t.bGrade += Number(l.bGradeQty)
            byUnit.set(unit, t)
          }
          return { id: q.id, inspectionNumber: q.inspectionNumber, inspectionDate: q.inspectionDate, cancelled: q.cancelledAt != null, byUnit: [...byUnit.values()] }
        }),
      })),
      challans: challans.map((c) => ({
        id: c.id,
        challanNumber: c.challanNumber,
        challanDate: c.challanDate,
        status: c.status,
        purpose: c.purpose,
        from: c.fromWarehouse.name,
        eWayRequired: c.eWayRequired,
        eWayBillNo: c.eWayBillNo,
        lines: c.lines.map((l) => ({ item: l.item.name, qty: Number(l.qty), unit: l.item.uom?.symbol ?? '' })),
      })),
    },
  })
})

/** POST / — Save draft, or Save and release ({ release: true }). A double click saves it once. */
router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createJobWorkOrderSchema.parse(req.body)
  const userId = req.user!.id
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'JOB_WORK_ORDER',
    userId,
    make: (tx) => createOrder(tx, data, userId),
    load: (orderId) => loadOrder(prisma, orderId),
    timeout: 60_000,
    maxWait: 20_000,
  })
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'JobWorkOrder', entityId: doc.id, after: doc })
  const order = shapeOrder(doc, seesMoney(req))
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      `${doc.orderNumber} ${doc.status === 'RELEASED' ? 'saved and released: goods can go out on it' : 'saved as a draft. Release it when the goods can go out'}.` +
      (order.needsRate ? ' No rate was found, so it is flagged: set the rate before billing.' : '') +
      (repeat ? ' (That was the same request again: nothing more was saved.)' : ''),
    data: order,
    repeat,
  })
})

/** PATCH /:id — a draft changed. */
router.patch('/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = editJobWorkOrderSchema.parse(req.body)
  const before = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, include: orderInclude })
  if (!before) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  const after = await run((tx) => editDraft(tx, req.params.id, data))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.orderNumber} saved.`, data: await shaped(after, req) })
})

/** POST /:id/release */
router.post('/:id/release', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const after = await run((tx) => releaseOrder(tx, req.params.id, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'JobWorkOrder', entityId: after.id, after: { status: after.status, releasedAt: after.releasedAt } })
  const order = await shaped(after, req)
  res.json({
    success: true,
    message: `${after.orderNumber} released: goods can go out on it.${order.needsRate ? ' It still has no rate: set one before billing.' : ''}`,
    data: order,
  })
})

/** POST /:id/amend — quantities, due date, rate (with approval). */
router.post('/:id/amend', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = amendJobWorkOrderSchema.parse(req.body)
  const before = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, include: orderInclude })
  if (!before) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  const me = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { id: true, name: true } })
  const after = await run((tx) => amendOrder(tx, req.params.id, data, { ...me, mayApproveRates: userCan(req.user, 'purchase', 'approve') }))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.orderNumber} amended.`, data: await shaped(after, req) })
})

/** POST /:id/cancel — with a reason. */
router.post('/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = cancelJobWorkOrderSchema.parse(req.body ?? {})
  const before = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, select: { status: true } })
  const after = await run((tx) => cancelOrder(tx, req.params.id, reason, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: after.id, before: { status: before?.status }, after: { status: after.status, cancelReason: reason } })
  res.json({ success: true, message: `${after.orderNumber} cancelled (it was ${before ? STATUS_WORDS[before.status] : 'open'}).`, data: await shaped(after, req) })
})

export default router
