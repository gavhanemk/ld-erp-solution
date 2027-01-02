import { Router } from 'express'
import type { JobWorkOrderStatus, Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { requireAnyPermission, requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { writeAuditLog } from '../lib/audit'
import { createOnce, requestIdOf } from '../lib/onceFor'
import { jobWorkThresholds } from '../services/jobWork/thresholds'
import { cancelScrap, recordScrap, recordScrapSchema, scrapView } from '../services/jobWork/scrap.service'
import { jobWorkAlerts, notifyJobWorkAlerts } from '../services/jobWork/alerts.service'
import { floorOrderFigures, orderLineFigures } from '../services/jobWork/lineFigures.service'
import { getPrintHeader } from '../lib/printData'
import { dryRun } from '../lib/dryRun'
import {
  amendJobWorkOrderSchema,
  changeWastage,
  changeWastageSchema,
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
  sentByLine,
  shapeOrder,
  STATUS_WORDS,
  type LoadedOrder,
} from '../services/jobWork/order.service'
import { approveJobWorkOutRequest, staleRequestLines } from '../services/moJobWorkOut.service'
import { ensureServicePo, sendServicePo } from '../services/jobWork/servicePo.service'
import { bomWasteItems } from '../services/jobWork/wastage'
import { closeOldOrder, closeOldSchema, fillInFigures, fillInOrder, fillInSchema, fillInView, oldOrdersList } from '../services/jobWork/oldOrders.service'
import {
  acceptAsBGrade,
  closeOrder,
  dismissProposal,
  dismissSchema,
  raiseDebitNote,
  raiseSchema,
  rerateOrder,
  scrapRejected,
  settleView,
  waiveCharge,
  waiveSchema,
} from '../services/jobWork/settle.service'
import {
  approveBillRequest,
  billRequests,
  bookJobWorkBill,
  decideRequestSchema,
  jobWorkBillSchema,
  receivedNotBilled,
  rejectBillRequest,
  unbilledCharges,
} from '../services/jobWork/bill.service'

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

/**
 * GET / — the orders, newest first, for the Orders tab (laid out as Job Work In,
 * owner 15 Dec 2026). Filters, each a comma list: status, source (STORE | FLOOR),
 * jobWorkerId, operationId; and q, from / to (the day it was made, IST), due=past
 * (released or at the job worker, past its due back date).
 *
 * Each store order's lines carry their R17 figures (received, process loss,
 * lost, still out), a floor order its own; `summary` counts for the tiles
 * (over the filters but the status and due ones, which the tiles set) and
 * `facets` the job workers and processes to pick from.
 */
router.get('/', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const list = (v: unknown) => (text(v) ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)

  // Everything but status and due: what the tiles count over.
  const base: Prisma.JobWorkOrderWhereInput[] = []
  const sources = list(req.query.source).filter((x) => x !== 'ALL')
  for (const x of sources) if (x !== 'STORE' && x !== 'FLOOR') throw new AppError(`Unknown source '${x}'`, 400, 'BAD_SOURCE')
  if (sources.length === 1) base.push({ source: sources[0] as 'STORE' | 'FLOOR' })
  const workers = list(req.query.jobWorkerId)
  if (workers.length) base.push({ vendorId: { in: workers } })
  const processes = list(req.query.operationId)
  if (processes.length) base.push({ operationId: { in: processes } })
  // One MO's (owner, 2 Jan 2027: the MO's Job Work Out button opens its own).
  const moId = text(req.query.moId)
  if (moId) base.push({ moId })
  const from = day(req.query.from)
  if (from) base.push({ createdAt: { gte: new Date(`${from}T00:00:00+05:30`) } })
  const to = day(req.query.to)
  if (to) base.push({ createdAt: { lte: new Date(`${to}T23:59:59.999+05:30`) } })
  const q = text(req.query.q)
  if (q) {
    base.push({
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

  // At the job worker takes in the floor's older word for it, OPEN (data step 1 turns those over).
  const AT_WORKER: JobWorkOrderStatus[] = ['IN_PROGRESS', 'OPEN']
  const today = new Date(`${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}T00:00:00+05:30`)
  const pastDue: Prisma.JobWorkOrderWhereInput = { status: { in: ['RELEASED', ...AT_WORKER] }, expectedBy: { lt: today } }
  const and = [...base]
  const statuses = list(req.query.status)
  for (const x of statuses) if (!STATUSES.includes(x as JobWorkOrderStatus)) throw new AppError(`Unknown status '${x}'`, 400, 'BAD_STATUS')
  if (statuses.length) {
    const wanted = statuses.flatMap((x) => (x === 'IN_PROGRESS' ? AT_WORKER : [x as JobWorkOrderStatus]))
    and.push({ status: { in: wanted } })
  }
  if (text(req.query.due) === 'past') and.push(pastDue)
  const where: Prisma.JobWorkOrderWhereInput = and.length ? { AND: and } : {}
  const baseWhere: Prisma.JobWorkOrderWhereInput = base.length ? { AND: base } : {}

  const [rows, total, byWorker, atWorker, overdue, drafts, workerFacet, processFacet] = await Promise.all([
    prisma.jobWorkOrder.findMany({ where, include: orderInclude, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.jobWorkOrder.count({ where }),
    prisma.jobWorkOrder.groupBy({ by: ['vendorId'], where: baseWhere }),
    prisma.jobWorkOrder.count({ where: { AND: [baseWhere, { status: { in: AT_WORKER } }] } }),
    prisma.jobWorkOrder.count({ where: { AND: [baseWhere, pastDue] } }),
    prisma.jobWorkOrder.count({ where: { AND: [baseWhere, { status: 'DRAFT' }] } }),
    prisma.jobWorkOrder.groupBy({ by: ['vendorId'], _count: { _all: true } }),
    prisma.jobWorkOrder.groupBy({ by: ['operationId'], _count: { _all: true } }),
  ])
  const [workerNames, processNames] = await Promise.all([
    prisma.supplier.findMany({ where: { id: { in: workerFacet.map((w) => w.vendorId) } }, select: { id: true, name: true } }),
    prisma.operation.findMany({ where: { id: { in: processFacet.map((p) => p.operationId).filter((x): x is string => !!x) } }, select: { id: true, name: true } }),
  ])
  const money = seesMoney(req as AuthRequest)
  const sent = await sentByLine(prisma, rows.map((o) => o.id))
  // R17, the figures every report uses: a store order's line by line, a floor order's as one.
  const [lineFig, floorFig] = await Promise.all([
    orderLineFigures(prisma, rows.filter((o) => o.source === 'STORE').map((o) => o.id)),
    floorOrderFigures(prisma, { id: { in: rows.filter((o) => o.source === 'FLOOR').map((o) => o.id) } }),
  ])
  const pick = (f: { received: number; processLoss: number; lost: number; pending: number; sent: number } | undefined) =>
    f ? { sent: f.sent, received: f.received, processLoss: f.processLoss, lost: f.lost, pending: f.pending } : null
  const nameOf = new Map([...workerNames, ...processNames].map((x) => [x.id, x.name]))
  res.json({
    success: true,
    data: rows.map((o) => {
      const shaped = shapeOrder(o, money, sent)
      return {
        ...shaped,
        lines: shaped.lines.map((l) => ({ ...l, figures: pick(lineFig.get(l.id)) })),
        floorFigures: o.source === 'FLOOR' ? pick(floorFig.get(o.id)) : null,
      }
    }),
    summary: { orders: total, jobWorkers: byWorker.length, atJobWorker: atWorker, pastDue: overdue, drafts },
    facets: {
      jobWorkers: workerFacet
        .map((w) => ({ value: w.vendorId, label: nameOf.get(w.vendorId) ?? '—', count: w._count._all }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      processes: processFacet
        .filter((p) => p.operationId)
        .map((p) => ({ value: p.operationId as string, label: nameOf.get(p.operationId as string) ?? '—', count: p._count._all }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    },
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  })
})

/**
 * GET /rate-preview — what a new order would start with, for the form as the
 * job worker, process, MO and items are picked: rate and where it comes from,
 * loss norm, inspection, mode and due back.
 */
/**
 * Scrap from process loss (docs/15 §18, Phase 7; R51): back as scrap into a
 * scrap store, sold at the unit by a registered job worker, or sold from the
 * unit on our own invoice (ITC-04 Table 5C).
 */
router.post('/scrap', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = recordScrapSchema.parse(req.body)
  const s = await run((tx) => recordScrap(tx, data, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'JobWorkScrap', entityId: s.id, after: s })
  res.status(201).json({ success: true, data: s, message: 'Recorded.' })
})

router.post('/scrap/:scrapId/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words').max(300) }).parse(req.body ?? {})
  const s = await run((tx) => cancelScrap(tx, req.params.scrapId, reason, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkScrap', entityId: s.id, after: s })
  res.json({ success: true, data: s, message: 'Taken back.' })
})

/** GET /:id/scrap — the order's receipt lines with process loss, and what became of it. */
router.get('/:id/scrap', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await run((tx) => scrapView(tx, req.params.id)) })
})

/** GET /thresholds — the job work settings the hub dashboard bands and flags by (docs/15 §17, D13). */
router.get('/thresholds', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await jobWorkThresholds() })
})

/** GET /alerts — today's job work alerts, worked out now (spec §9). */
router.get('/alerts', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await jobWorkAlerts(prisma) })
})

/** POST /alerts/notify — send today's alerts to the store and production managers now (a host's own scheduler calls this too). */
router.post('/alerts/notify', requirePermission(MODULE, 'approve'), async (_req, res) => {
  const r = await notifyJobWorkAlerts(prisma)
  res.json({ success: true, data: r, message: r.sent ? `${r.sent} notifications sent for ${r.alerts} alerts.` : r.alerts ? 'Everyone already has today’s alerts.' : 'No job work alerts today.' })
})

/**
 * GET /:id/figures — R17: each line's figures (a floor order: the order's, in
 * pieces) — sent, settled, pending, received, passed, rework out, rejected,
 * damaged there and at inspection, billable, billed, days out, return-by — and
 * its material balance, the two rows that each add up (owner, 15 Dec 2026), with
 * what the line comes back as, for the second row's unit. The reports count from the same.
 */
router.get('/:id/figures', requirePermission(MODULE, 'view'), async (req, res) => {
  const o = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, select: { id: true, source: true, lines: { orderBy: { lineNo: 'asc' }, select: { id: true, lineNo: true, inputItem: { select: { name: true, uom: { select: { symbol: true } } } }, outputItem: { select: { name: true, uom: { select: { symbol: true } } } } } } } })
  if (!o) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  if (o.source === 'FLOOR') {
    const f = (await floorOrderFigures(prisma, { id: o.id })).get(o.id) ?? null
    return res.json({ success: true, data: { order: f, lines: [] } })
  }
  const byLine = await orderLineFigures(prisma, [o.id])
  res.json({ success: true, data: { order: null, lines: o.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, item: l.inputItem.name, unit: l.inputItem.uom?.symbol ?? '', backAs: l.outputItem.name, backUnit: l.outputItem.uom?.symbol ?? '', figures: byLine.get(l.id) ?? null })) } })
})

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
 * GET /worker-processes — which process each job worker does for us, read off
 * the rate card (Masters → Job Work Rates): one row per job worker and process
 * with a rate in force today. The pickers on Send out and on the Production
 * Floor's Send on list a process's job workers first (owner, 15 Dec 2026).
 * Floor users read it too, and the BOM's Job Work costing (30 Dec 2026), so Job
 * Work, Production or Masters view is enough; the rate
 * shows only to those who see purchase money, and only when the card has one
 * rate for the pair (not one per style or category).
 */
router.get('/worker-processes', requireAnyPermission([[MODULE, 'view'], ['production', 'view'], ['masters', 'view']]), async (req: AuthRequest, res) => {
  const now = new Date()
  const cards = await prisma.jobWorkRate.findMany({
    where: {
      isActive: true,
      jobWorkerId: { not: null },
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }],
      operation: { isActive: true },
    },
    select: { jobWorkerId: true, operationId: true, operation: { select: { name: true } }, basis: true, rate: true, styleId: true, itemCategoryId: true },
  })
  const money = seesMoney(req)
  const pairs = new Map<string, { jobWorkerId: string; operationId: string; process: string; rates: Set<string>; basis: string; rate: number }>()
  for (const c of cards) {
    const key = `${c.jobWorkerId}|${c.operationId}`
    const pair = pairs.get(key) ?? { jobWorkerId: c.jobWorkerId!, operationId: c.operationId, process: c.operation.name, rates: new Set<string>(), basis: c.basis, rate: Number(c.rate) }
    pair.rates.add(`${c.basis}|${c.rate}|${c.styleId ?? ''}|${c.itemCategoryId ?? ''}`)
    pairs.set(key, pair)
  }
  const data = [...pairs.values()]
    .map(({ rates, rate, basis, ...p }) => ({ ...p, rate: money && rates.size === 1 ? rate : null, basis: rates.size === 1 ? basis : null, varies: rates.size > 1 }))
    .sort((a, b) => a.process.localeCompare(b.process))
  res.json({ success: true, data })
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
// ── Settle (docs/15 §15, Phase 4: R34–R38) ──────────────────────────────────

/** GET /settle — the Settle list across orders: ?jobWorkerId=, ?open=1 for what still waits. Money only to those who see purchase money. */
router.get('/settle', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  if (!seesMoney(req)) throw new AppError('The Settle list shows money: it needs access to see purchases.', 403, 'NO_MONEY')
  const jobWorkerId = typeof req.query.jobWorkerId === 'string' && req.query.jobWorkerId ? req.query.jobWorkerId : undefined
  res.json({ success: true, data: await settleView(prisma, { jobWorkerId, openOnly: req.query.open === '1' }) })
})

/** POST /settle/raise — a debit note from proposals of one job worker, one kind. Once per request (D11). */
router.post('/settle/raise', requirePermission('purchase', 'create'), async (req: AuthRequest, res) => {
  const data = raiseSchema.parse(req.body ?? {})
  const userId = req.user!.id
  const { doc, repeat } = await createOnce({
    requestId: data.requestId ?? requestIdOf(req.body),
    kind: 'JOB_WORK_DEBIT_NOTE',
    userId,
    make: (tx) => raiseDebitNote(tx, data, userId),
    load: (id) => prisma.purchaseNote.findUniqueOrThrow({ where: { id } }),
    timeout: 60_000,
    maxWait: 20_000,
  })
  if (!repeat) await writeAuditLog(req, { module: 'purchase', action: 'CREATE', entityType: 'PurchaseNote', entityId: doc.id, after: { noteNumber: doc.noteNumber, proposals: data.proposalIds } })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${doc.noteNumber} drafted for ₹${Number(doc.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. Check it and post it in Purchase → Debit notes.${repeat ? ' (That was the same request again: nothing more was made.)' : ''}`,
    data: doc,
    repeat,
  })
})

/** POST /settle/:proposalId/dismiss — nothing is charged, with a reason. */
router.post('/settle/:proposalId/dismiss', requirePermission('purchase', 'approve'), async (req: AuthRequest, res) => {
  const { reason } = dismissSchema.parse(req.body ?? {})
  const p = await run((tx) => dismissProposal(tx, req.params.proposalId, reason, req.user!.id))
  await writeAuditLog(req, { module: 'purchase', action: 'UPDATE', entityType: 'JobWorkProposal', entityId: p.id, after: { status: 'DISMISSED', reason } })
  res.json({ success: true, message: `Dismissed: ${p.order.orderNumber} will not charge ${p.jobWorker.name} for it.` })
})

/** POST /settle/:proposalId/b-grade — a rejected batch accepted as B-grade (it earns the charge). */
router.post('/settle/:proposalId/b-grade', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const p = await run((tx) => acceptAsBGrade(tx, req.params.proposalId, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkProposal', entityId: p.id, after: { acceptedAs: 'B-grade' } })
  res.json({ success: true, message: `${Number(p.qty)} rejected ${p.returnLine?.item.name ?? 'pieces'} on ${p.order.orderNumber} taken as B-grade: ${p.jobWorker.name} earns the charge on them.` })
})

/** POST /settle/:proposalId/scrap — a rejected batch to the scrap store; its proposal stays. */
router.post('/settle/:proposalId/scrap', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const p = await run((tx) => scrapRejected(tx, req.params.proposalId, req.user?.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkProposal', entityId: p.id, after: { scrappedTo: p.scrapStore } })
  res.json({ success: true, message: `${Number(p.qty)} rejected ${p.returnLine?.item.name ?? 'pieces'} moved to ${p.scrapStore}. Raise the debit note when ready.` })
})

/** POST /charges/:chargeId/waive — what is left unbilled of a charge, with a reason. */
router.post('/charges/:chargeId/waive', requirePermission('purchase', 'approve'), async (req: AuthRequest, res) => {
  const { reason } = waiveSchema.parse(req.body ?? {})
  const c = await run((tx) => waiveCharge(tx, req.params.chargeId, reason, req.user!.id))
  await writeAuditLog(req, { module: 'purchase', action: 'UPDATE', entityType: 'JobWorkCharge', entityId: c.id, after: { waived: true, reason } })
  res.json({ success: true, message: 'Waived: what was left unbilled of that charge will not be billed.' })
})

// ── Job workers' bills (Phase 4: R39–R45, D8) ───────────────────────────────

/** GET /bills/unbilled?jobWorkerId= — what that job worker can be billed for now. */
router.get('/bills/unbilled', requirePermission('purchase', 'view'), async (req: AuthRequest, res) => {
  const jobWorkerId = typeof req.query.jobWorkerId === 'string' ? req.query.jobWorkerId : ''
  if (!jobWorkerId) throw new AppError('Pick the job worker', 400, 'NO_JOB_WORKER')
  res.json({ success: true, data: await unbilledCharges(prisma, jobWorkerId) })
})

/** GET /bills/not-billed — received but not billed, per job worker and in total (R45). */
router.get('/bills/not-billed', requirePermission('purchase', 'view'), async (_req: AuthRequest, res) => {
  res.json({ success: true, data: await receivedNotBilled(prisma) })
})

/** POST /bills — book a job worker's bill from their charges; above a charge's rate it waits for approval. Once per request. */
router.post('/bills', requirePermission('purchase', 'create'), async (req: AuthRequest, res) => {
  const data = jobWorkBillSchema.parse(req.body ?? {})
  const userId = req.user!.id
  let said: Awaited<ReturnType<typeof bookJobWorkBill>> | null = null
  const { doc, repeat } = await createOnce({
    requestId: data.requestId ?? requestIdOf(req.body),
    kind: 'JOB_WORK_BILL',
    userId,
    make: async (tx) => {
      said = await bookJobWorkBill(tx, data, { id: userId })
      return { id: said.kind === 'BILL' ? said.bill.id : said.request.id }
    },
    load: async (id) => ({ id }),
    timeout: 60_000,
    maxWait: 20_000,
  })
  const done = said as Awaited<ReturnType<typeof bookJobWorkBill>> | null
  if (repeat || !done) {
    res.json({ success: true, message: 'That was the same request again: nothing more was booked.', data: doc, repeat: true })
    return
  }
  if (done.kind === 'REQUEST') {
    await writeAuditLog(req, { module: 'purchase', action: 'CREATE', entityType: 'JobWorkBillRequest', entityId: done.request.id, after: { supplierInvoiceNo: data.supplierInvoiceNo, total: done.total } })
    res.status(201).json({
      success: true,
      message: `Their bill ${data.supplierInvoiceNo} bills above the order's rate, so it waits for approval by someone else who approves purchases. Nothing is booked until then.`,
      data: { kind: 'REQUEST', id: done.request.id },
    })
    return
  }
  await writeAuditLog(req, { module: 'purchase', action: 'CREATE', entityType: 'PurchaseInvoice', entityId: done.bill.id, after: { billNumber: done.bill.billNumber, jobWork: true, total: done.total } })
  res.status(201).json({
    success: true,
    message: `${done.bill.billNumber} booked: ₹${Number(done.bill.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} with GST. Due: ${done.dueWhy}.${done.tdsNote ? ` ${done.tdsNote}` : ''}`,
    data: { kind: 'BILL', id: done.bill.id, billNumber: done.bill.billNumber },
  })
})

/** GET /bills/requests?status= — bills waiting for their rate to be approved. */
router.get('/bills/requests', requirePermission('purchase', 'view'), async (req: AuthRequest, res) => {
  const status = req.query.status === 'APPROVED' || req.query.status === 'REJECTED' ? req.query.status : 'PENDING'
  res.json({ success: true, data: await billRequests(prisma, { status }) })
})

/** POST /bills/requests/:id/approve — books it (someone else who approves purchases). */
router.post('/bills/requests/:id/approve', requirePermission('purchase', 'approve'), async (req: AuthRequest, res) => {
  const done = await run((tx) => approveBillRequest(tx, req.params.id, { id: req.user!.id }))
  if (done.kind !== 'BILL') throw new AppError('Could not book it.', 500, 'NOT_BOOKED')
  await writeAuditLog(req, { module: 'purchase', action: 'APPROVE', entityType: 'JobWorkBillRequest', entityId: req.params.id, after: { billNumber: done.bill.billNumber } })
  res.json({ success: true, message: `Approved and booked as ${done.bill.billNumber}. Due: ${done.dueWhy}.${done.tdsNote ? ` ${done.tdsNote}` : ''}`, data: { id: done.bill.id, billNumber: done.bill.billNumber } })
})

/** POST /bills/requests/:id/reject — with a reason; the charges stay unbilled. */
router.post('/bills/requests/:id/reject', requirePermission('purchase', 'approve'), async (req: AuthRequest, res) => {
  const { reason } = decideRequestSchema.parse(req.body ?? {})
  if (!reason || reason.length < 5) throw new AppError('Say why it is turned down — one line is enough.', 400, 'REASON_REQUIRED')
  const r = await run((tx) => rejectBillRequest(tx, req.params.id, reason, { id: req.user!.id }))
  await writeAuditLog(req, { module: 'purchase', action: 'REJECT', entityType: 'JobWorkBillRequest', entityId: r.id, after: { reason } })
  res.json({ success: true, message: `Turned down: their bill ${r.supplierInvoiceNo} is not booked, and the charges stay unbilled.` })
})

/**
 * GET /old-orders — Part F (owner, 2 Jan 2027): the orders from before Part A still to fill in, with their job worker,
 * MO, the day they went out and what went out and came back so far; `count` is Part B's gate (live only at none left).
 */
router.get('/old-orders', requirePermission(MODULE, 'view'), async (_req: AuthRequest, res) => {
  res.json({ success: true, data: await oldOrdersList(prisma) })
})

/** GET /:id/fill-in — what the Fill in and Close windows show for an old order. */
router.get('/:id/fill-in', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await fillInView(prisma, req.params.id, req.user) })
})

/** POST /:id/fill-in/figures — the material the earlier pieces used, to see and confirm before saving. Writes nothing. */
router.post('/:id/fill-in/figures', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const { outputs } = fillInSchema.pick({ outputs: true }).parse(req.body ?? {})
  res.json({ success: true, data: await fillInFigures(prisma, req.params.id, outputs, req.user) })
})

/** POST /:id/fill-in — an old order filled in; the material confirmed is taken off the job worker's stock, once. */
router.post('/:id/fill-in', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const data = fillInSchema.parse(req.body ?? {})
  const done = await run((tx) => fillInOrder(tx, req.params.id, data, req.user!))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: req.params.id, after: { filledIn: { workType: data.workType, outputs: data.outputs, wastage: data.wastage ?? null, taken: done.taken, receipts: done.written, note: data.note ?? null } } })
  const taken = done.taken.length ? ` Taken off ${done.jobWorker}'s stock as used in the ${done.pieces.toLocaleString('en-IN')} pieces received before: ${done.taken.map((t) => `${t.name} ${t.qty} ${t.uom}`).join(', ')}.` : ''
  res.json({ success: true, message: `${done.orderNumber} filled in.${taken}${done.wastageSet ? '' : ' Its wastage % is still to be set by someone who may approve purchases.'}`, data: done })
})

/** POST /:id/close-old — an old order that is really finished, closed with a reason. Nothing is written off. */
router.post('/:id/close-old', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const { reason } = closeOldSchema.parse(req.body ?? {})
  const done = await run((tx) => closeOldOrder(tx, req.params.id, reason, req.user!))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: req.params.id, after: { status: done.status, closeReason: reason, stillOut: done.stillOut } })
  const still = done.stillOut.length ? ` Still with ${done.jobWorker}, not written off: ${done.stillOut.map((s) => `${s.name} ${s.qty} ${s.uom}`).join(', ')}.` : ''
  res.json({ success: true, message: `${done.orderNumber} ${done.status === 'SHORT_CLOSED' ? 'short-closed' : 'closed'}.${still}`, data: done })
})

/** GET /:id/settle — one order's charges and proposals. */
router.get('/:id/settle', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  if (!seesMoney(req)) throw new AppError('The Settle tab shows money: it needs access to see purchases.', 403, 'NO_MONEY')
  res.json({ success: true, data: await settleView(prisma, { orderId: req.params.id }) })
})

/** POST /:id/close — closed (or short-closed) once everything is decided (R38). */
router.post('/:id/close', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const done = await run((tx) => closeOrder(tx, req.params.id, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: req.params.id, after: { status: done.status } })
  res.json({ success: true, message: `${done.orderNumber} ${done.status === 'SHORT_CLOSED' ? 'short-closed: less went out than planned, or some was lost' : 'closed'}.` })
})

router.get('/:id/print', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const data = await jobWorkOrderPrintData(prisma, req.params.id, req)
  if (!data) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data })
})

/**
 * What a job work order prints, read through `db`: the print page's, and the
 * preview's inside the transaction its save runs in. Its rate shows only to
 * whoever may see money. Null when there is none.
 */
async function jobWorkOrderPrintData(db: Prisma.TransactionClient | typeof prisma, id: string, req: AuthRequest) {
  const o = await db.jobWorkOrder.findUnique({ where: { id }, include: orderInclude })
  if (!o) return null
  const jobWorker = await db.supplier.findUniqueOrThrow({
    where: { id: o.vendorId },
    select: { name: true, code: true, gstin: true, phone: true, address: true, city: true, state: true, stateCode: true, pincode: true },
  })
  const header = await getPrintHeader('JWO')
  const order = shapeOrder(o, seesMoney(req), await sentByLine(db, [o.id]))
  // An MO's request: the lines it no longer needs and nothing went on are not printed, as its page leaves them out
  // (owner, 2 Jan 2027: "print still showing 6 items").
  const stale = o.moScope && o.moId ? new Set(await staleRequestLines(db, o.moId, o.id)) : new Set<string>()
  // A request's line taken off that a cancelled challan still names asks nothing: not printed either.
  const shown = order.lines.filter((l) => !stale.has(l.id) && !(o.moScope && Number(l.plannedQty) <= 0 && Number(l.sentQty) <= 0))
  return { ...header, order: shown.length === order.lines.length ? order : { ...order, lines: shown }, jobWorker }
}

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
    // An MO's Job Work Out request (31 Dec 2026): requested from the order's Job work tab, then approved.
    if (action === 'CREATE') return after?.target ? 'Requested from the order’s Job work tab' : after?.status === 'RELEASED' ? 'Made and released' : 'Saved as a draft'
    if (action === 'APPROVE') return after?.moScope ? 'Approved: its materials can go out' : 'Released: goods can go out on it'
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
  // An MO's request: its lines the MO no longer needs and nothing went on, flagged on the page (owner, 2 Jan 2027).
  const staleLineIds = o.moScope && o.moId ? await staleRequestLines(prisma, o.moId, o.id) : []
  // Its materials whose BOM line carries waste: the page warns where neither the BOM nor the order allows any (Part A).
  const bomWasteItemIds = o.moId ? [...(await bomWasteItems(prisma, o.moId))] : []
  res.json({
    success: true,
    data: {
      ...(await shaped(o, req)),
      staleLineIds,
      bomWasteItemIds,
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
    make: async (tx) => {
      const made = await createOrder(tx, data, userId)
      // Confirmed as it is made: its Service Purchase Order goes out with it (Part A, 2 Jan 2027).
      if (made.status === 'RELEASED') {
        await ensureServicePo(tx, made.id, userId)
        await sendServicePo(tx, made.id)
      }
      return loadOrder(tx, made.id)
    },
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

/**
 * POST /api/inventory/job-work/orders/:id/preview — a draft order as it will
 * print once changed, before it is saved (16 Dec 2026, preview before save):
 * the form's own save runs and is rolled back (lib/dryRun), so nothing is kept.
 * What the save would refuse is refused here, before the preview. A draft
 * keeps its own number.
 */
router.post('/:id/preview', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = editJobWorkOrderSchema.parse(req.body)
  const sheet = await dryRun(async (tx) => jobWorkOrderPrintData(tx, (await editDraft(tx, req.params.id, data)).id, req))
  if (!sheet) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data: sheet })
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
router.post('/:id/release', requireAnyPermission([[MODULE, 'edit'], [MODULE, 'approve']]), async (req: AuthRequest, res) => {
  // An MO's Job Work Out request is approved by the requisition's rule (31 Dec 2026); the hub's own order is released.
  const after = await run((tx) => approveJobWorkOutRequest(tx, req.params.id, req.user!))
  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'JobWorkOrder', entityId: after.id, after: { status: after.status, releasedAt: after.releasedAt, moScope: after.moScope } })
  const order = await shaped(after, req)
  res.json({
    success: true,
    message: `${after.orderNumber} ${after.moScope ? 'approved: scan its materials and send them out' : 'released: goods can go out on it'}.${order.needsRate ? ' It still has no rate: set one before billing.' : ''}`,
    data: order,
  })
})

/** POST /:id/amend — quantities, due date, rate (with approval), and the day a changed rate starts. */
router.post('/:id/amend', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = amendJobWorkOrderSchema.parse(req.body)
  const { rateFrom } = z.object({ rateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the day the new rate starts').optional() }).parse(req.body ?? {})
  const before = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, include: orderInclude })
  if (!before) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const fromDay = rateFrom ?? today
  if (data.rate !== undefined && fromDay > today) throw new AppError('A new rate starts today at the latest: pieces passed from then on take it anyway.', 400, 'RATE_FROM_FUTURE')
  const me = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { id: true, name: true } })
  let rerated = { filled: 0, moved: 0, kept: 0 }
  const after = await run(async (tx) => {
    const a = await amendOrder(tx, req.params.id, data, { ...me, mayApproveRates: userCan(req.user, 'purchase', 'approve') })
    // Charges not yet billed from that day on take the new rate (earlier ones keep theirs); ones that waited for a rate take it whatever their day.
    if (data.rate !== undefined) rerated = await rerateOrder(tx, req.params.id, me.name, { from: before.rate != null ? new Date(`${fromDay}T00:00:00+05:30`) : null })
    return a
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: after.id, before, after })
  const fromWords = new Date(`${fromDay}T00:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
  const said = [
    rerated.filled ? `${rerated.filled} ${rerated.filled === 1 ? 'charge that waited for a rate has' : 'charges that waited for a rate have'} it now, and can be billed` : '',
    rerated.moved ? `${rerated.moved} unbilled ${rerated.moved === 1 ? 'charge takes' : 'charges take'} the new rate` : '',
    rerated.kept ? `${rerated.kept} unbilled ${rerated.kept === 1 ? 'charge' : 'charges'} from before ${fromWords} ${rerated.kept === 1 ? 'keeps' : 'keep'} the old rate` : '',
  ].filter(Boolean)
  res.json({ success: true, message: `${after.orderNumber} amended.${said.length ? ` ${said.join('; ')}.` : ''}`, data: await shaped(after, req) })
})

/**
 * PATCH /:id/lines/:lineId/wastage — a material's wastage allowed (owner, 2 Jan 2027): purchase approvers only, with
 * why; kept with the old figure, who and when; refused once the order is settled.
 */
router.patch('/:id/lines/:lineId/wastage', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const data = changeWastageSchema.parse(req.body)
  const done = await run((tx) => changeWastage(tx, req.params.id, req.params.lineId, data, { id: req.user!.id, mayApprove: userCan(req.user, 'purchase', 'approve') }))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: req.params.id, after: { lineId: req.params.lineId, wastage: { from: done.oldPct, to: done.newPct }, reason: data.reason } })
  res.json({ success: true, message: `${done.orderNumber}: ${done.item} now allows ${done.newPct}% wastage (was ${done.oldPct}%).` })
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
