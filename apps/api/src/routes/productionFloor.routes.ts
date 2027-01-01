import { Router } from 'express'
import { runningPart } from '../lib/brandNumber'
import type { Prisma, TransferStatus } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requireAnyPermission, requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { getPrintHeader } from '../lib/printData'
import { dryRun } from '../lib/dryRun'
import { PREVIEW_NUMBER, bundleTail, shortBundleNo, mayReplaceCutRole } from '@ld-erp/shared'
import { ITEM_SHADE } from '../lib/fabric'
import { applyRouting, assertSameStages, editRoute, editRouteSchema, passedBy, routeFromRouting, routeStepSchema, routingsFor } from '../services/route.service'
import {
  billSchema,
  cancelTransfer,
  changeSizes,
  closeJobWorkOrder,
  decide,
  decideSchema,
  destinationsOf,
  dispatch,
  dispatchSchema,
  eWayInputsFor,
  firstChallanOf,
  holdMo,
  receive,
  receiveSchema,
  receiveWithSizes,
  dispatchWithSizes,
  joinableAt,
  recordWork,
  resumeMo,
  reworkDone,
  reworkDoneSchema,
  sendBack,
  sendBackSchema,
  setReturnBill,
  setTransport,
  settleSchema,
  settleShort,
  sizeChangeSchema,
  transportSchema,
  undoEvent,
  undoSizeChange,
  vendorReturn,
  vendorReturnSchema,
  workSchema,
} from '../services/floor.service'
import { flowSummary } from '../services/floorView.service'
import { intoBundlesOf, orderSizes, sizeChangeHistory } from '../services/sizeChanges.service'
import { processCode } from '../services/challanNo'
import { stageReport } from '../services/stageReport.service'
import { balancesOf } from '../services/wip.service'
import { contractorsFor, correctLayFabric, createCutting, cuttingContractors, cuttingSchema, cutterIssueSchema, issueToCutter, layFabricSchema, fabricOverBomPct, presetBundleQty, smallLastBundleQty, stillWithCutter } from '../services/cutting.service'
import { rollsOnIssue, rollsToGive } from '../services/sticker/cuttingRolls.service'
import { boardCards, ensureJobCards, fillJobCardBlanks, jobCardDetail, jobCardSchema, listJobCards, orderColourSizes, stageSheets, stageTabs, STAGES, updateJobCard, type Stage } from '../services/jobCard.service'
import { orderBrand } from '../lib/orderBrand'
import { FLOOR_LIVE, FLOOR_ORDERS, heldByOrder } from '../services/jobWork/floorOrders'
import { approveChallanValue, askChallanValue, askValueSchema, bomValueUpTo, challanValueFor, floorTerms, rejectChallanValue } from '../services/jobWork/floorOrder.service'
import { lossReasonsFor } from '../services/jobWork/lossReasons'
import { reasonsRequired } from '../services/sticker/floorReasons'
import { bundlesEndingWith, bundleWhere } from '../services/sticker/bundleScan'
import { confirmSticker } from '../services/sticker/confirm.service'
import { ackPhotoFolder, acknowledgeSchema, acknowledgeTransfer } from '../services/sticker/acknowledge.service'
import { notifyProductionManagers } from '../services/sticker/flagPm.service'
import { settleTrimsSchema, trimsFor, trimsOn } from '../services/sticker/challanTrims.service'
import { materialReady, unitMaterial } from '../services/materialReady.service'
import { settleTrims } from '../services/sticker/trimSettle.service'
import { MAX_FILE_BYTES, signedDownloadUrl, signedUploadUrl, statObject, storagePathFor } from '../lib/storage'
import { NOT_YOUR_STEP } from '../services/sticker/scope'
import { stickerAddress } from '../services/sticker/site'
import { CARD_CONTRACTORS } from '../services/sticker/floorCapture'
import type { NextFunction, Response } from 'express'
import { bomFiguresFor, COLOUR_FIGURES } from '../lib/bomColours'
import { jobWorkOutSent, jobWorkOutTargets } from '../services/moJobWorkOut.service'

/**
 * The floor: an order's stages, its job cards and their department sheets
 * (cutting, stitching, other processes, checks), the transfer cards between
 * departments, the work recorded at each step, and job work orders for steps
 * done outside. Mounted beside production.routes under /api/production.
 *
 * Recording what moved — sending, counting in, work done, a return from a
 * unit — needs production:create, which the floor desks have. Settling a
 * shortfall, deciding on damaged pieces, undoing an entry and changing a
 * route need production:edit; writing pieces off, passing rejects as they
 * are, leaving out a required step and changing a released order's route
 * need production:approve as well.
 */

const router = Router()
const MODULE = 'production'
const T = { timeout: 60_000, maxWait: 20_000 }

const reasonSchema = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words').max(500) })
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const mayApprove = (req: AuthRequest) => userCan(req.user, MODULE, 'approve')
const pcs = (n: number) => n.toLocaleString('en-IN')

/**
 * The floor desks (production:create), or a contractor on their own login for
 * work at a step the order names them on (docs/16 R36, S5, E28): counting in a
 * transfer to that step, recording work there. Anybody else's step is refused.
 */
const floorOrOwnStep = (stepOf: (req: AuthRequest) => Promise<string | null>) => (req: AuthRequest, res: Response, next: NextFunction) => {
  const mine = req.user?.contractorId
  if (!mine) return requirePermission(MODULE, 'create')(req, res, next)
  stepOf(req)
    .then((stepId) => (stepId ? prisma.mOStep.findUnique({ where: { id: stepId }, select: { contractorId: true } }) : null))
    .then((s) => (s?.contractorId === mine ? next() : res.status(403).json({ success: false, message: NOT_YOUR_STEP, code: 'NOT_YOURS' })))
    .catch(next)
}
const transferStep = async (req: AuthRequest) =>
  (await prisma.processTransfer.findUnique({ where: { id: req.params.id }, select: { toStepId: true, vendorId: true } }).then((t) => (t && !t.vendorId ? t.toStepId : null))) ?? null
const workStep = async (req: AuthRequest) =>
  (await prisma.mOStep.findFirst({ where: { id: req.params.stepId, moId: req.params.id }, select: { id: true } }))?.id ?? null

// ─── Route ────────────────────────────────────────────────────

/** GET /routings/for?styleIds=a,b — the routings an order with these styles could take, best fit first. */
router.get('/routings/for', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = String(req.query.styleIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!ids.length) throw new AppError('Say which styles', 400, 'NO_STYLES')
  res.json({ success: true, data: await routingsFor(prisma, ids) })
})

/**
 * POST /orders/:id/routing — gives an order a routing's steps, while nothing
 * has been cut on it. With `steps`, the routing's stages as changed for this
 * order in the same window: loaded, then set to these, in one go.
 */
router.post('/orders/:id/routing', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { routingId, steps } = z
    .object({ routingId: z.string().min(1, 'Pick a routing'), steps: z.array(routeStepSchema).min(1).max(60).optional() })
    .parse(req.body)
  const routing = await prisma.$transaction(async (tx) => {
    const mo = await tx.manufacturingOrder.findUnique({ where: { id: req.params.id }, select: { moNumber: true, status: true, totalPackedQty: true } })
    if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
    if (mo.status === 'CLOSED' || mo.status === 'COMPLETED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}.`, 409, 'NOT_OPEN')
    // Cut the old way, from the order's own Cutting, before it had stages: those pieces have no
    // bundles for the stages to move, so the order carries on without stages unless they are cancelled.
    const oldCuts = await tx.cuttingOrder.findMany({ where: { moId: req.params.id, status: { not: 'CANCELLED' }, bundles: { none: {} } }, select: { cutOrderNumber: true } })
    if (oldCuts.length) {
      const which = oldCuts.map((c) => c.cutOrderNumber).join(', ')
      throw new AppError(
        `${mo.moNumber} was cut the old way (${which}) before its stages were set up, so it carries on without stages: book what is packed in Inventory → Finished Goods In. ${
          mo.totalPackedQty > 0 ? 'Some of it is already packed, so it stays without stages.' : `To use stages instead, first cancel ${oldCuts.length === 1 ? 'that cutting' : 'those cuttings'} under Cutting on the order.`
        }`,
        409,
        'CUT_WITHOUT_ROUTE',
      )
    }
    // Packed without stages (its old cuttings since cancelled): stages now would cut and pack the same pieces again.
    if (mo.totalPackedQty > 0) {
      throw new AppError(`${pcs(mo.totalPackedQty)} pcs of ${mo.moNumber} were packed without stages, so it carries on without them.`, 409, 'PACKED_WITHOUT_ROUTE')
    }
    // Production starts once the materials are with the floor: the stages
    // are loaded after the store has issued them.
    if (mo.status !== 'DRAFT') {
      // Material sent to a job worker on the order's Job Work Out counts as issued for its outside processes (Part 3).
      const issued = (await tx.materialRequisitionLine.count({ where: { mr: { moId: req.params.id }, issuedQty: { gt: 0 } } })) || (await jobWorkOutSent(tx, req.params.id))
      if (!issued) throw new AppError(`${mo.moNumber}'s materials have not been issued yet. Raise its requisition and have the store issue it (or send its outside work's materials on its Job Work Out), then load the stages.`, 409, 'MATERIALS_NOT_ISSUED')
    }
    const routing = await applyRouting(tx, req.params.id, routingId)
    // Settings changed for this order before loading — never which stages, nor their order: those are the routing's.
    if (steps) assertSameStages(steps, routing.steps, routing.code)
    // Nothing has moved yet, so every step is written as given.
    if (steps) await editRoute(tx, req.params.id, { steps: steps.map((s) => ({ ...s, id: null })), reason: `Set for ${mo.moNumber} when its stages were loaded` })
    if (mo.status !== 'DRAFT') await ensureJobCards(tx, req.params.id)
    const names = (await tx.mOStep.findMany({ where: { moId: req.params.id }, orderBy: { sequence: 'asc' }, select: { name: true } })).map((s) => s.name)
    return { routing, names }
  }, T)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'ManufacturingOrder',
    entityId: req.params.id,
    after: { routingId, routing: routing.routing.code, route: routing.names, changed: !!steps },
  })
  res.json({
    success: true,
    message: `Stages set: ${routing.names.join(' → ')} (from ${routing.routing.code}${steps ? ', with settings for this order' : ''}). Each colour's process sheets are ready, starting with cutting.`,
  })
})

/**
 * PATCH /orders/:id/route — the settings of this order's stages ahead of the
 * pieces: done outside or here, unit, rate, instructions, check. Which stages
 * there are and their order stay the routing's (see /route/from-routing).
 */
router.patch('/orders/:id/route', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = editRouteSchema.parse(req.body)
  const mo = await prisma.manufacturingOrder.findUnique({
    where: { id: req.params.id },
    select: { moNumber: true, status: true, routing: { select: { code: true } }, steps: { orderBy: { sequence: 'asc' }, select: { id: true, name: true, operationId: true } } },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  assertSameStages(data.steps, mo.steps, mo.routing?.code ?? null)
  if (data.steps.some((s, i) => s.id !== mo.steps[i].id)) assertSameStages([], mo.steps, mo.routing?.code ?? null)
  if (mo.status === 'CLOSED') throw new AppError(`${mo.moNumber} is closed.`, 409, 'NOT_OPEN')
  if (mo.status !== 'DRAFT' && !mayApprove(req)) throw new AppError(`${mo.moNumber} is on the floor: changing its route needs a production manager.`, 403, 'NEEDS_APPROVAL')
  const out = await prisma.$transaction((tx) => editRoute(tx, req.params.id, data), T)
  const after = await prisma.mOStep.findMany({ where: { moId: req.params.id }, orderBy: { sequence: 'asc' }, select: { name: true } })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'ManufacturingOrder',
    entityId: req.params.id,
    before: { route: mo.steps.map((s) => s.name) },
    after: { route: after.map((s) => s.name), reason: data.reason },
  })
  res.json({ success: true, message: `${mo.moNumber}'s stages saved: ${after.map((s) => s.name).join(' → ')}.${out.fixed.length ? ` ${out.fixed.join(', ')} stayed as ${out.fixed.length === 1 ? 'it was' : 'they were'}: pieces have been through.` : ''}` })
})

/**
 * GET /orders/:id/route/from-routing — what this order's stages would become
 * if taken afresh from its routing: the stages the pieces have reached stay,
 * the rest follow the routing as it is now.
 */
router.get('/orders/:id/route/from-routing', requirePermission(MODULE, 'view'), async (req, res) => {
  // A dry run only reads, but it runs in a transaction for the order's lock; nothing is written.
  const out = await prisma.$transaction((tx) => routeFromRouting(tx, req.params.id, { reason: 'preview', dryRun: true }), T)
  res.json({ success: true, data: out })
})

/** POST /orders/:id/route/from-routing — the order's stages taken afresh from its routing, after it was changed. */
router.post('/orders/:id/route/from-routing', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const mo = await prisma.manufacturingOrder.findUnique({ where: { id: req.params.id }, select: { moNumber: true, status: true } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.status === 'CLOSED') throw new AppError(`${mo.moNumber} is closed.`, 409, 'NOT_OPEN')
  if (mo.status !== 'DRAFT' && !mayApprove(req)) throw new AppError(`${mo.moNumber} is on the floor: changing its stages needs a production manager.`, 403, 'NEEDS_APPROVAL')
  const out = await prisma.$transaction((tx) => routeFromRouting(tx, req.params.id, { reason }), T)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'ManufacturingOrder',
    entityId: req.params.id,
    before: { route: out.now, routingVersion: out.loadedVersion },
    after: { route: out.next, routing: out.routing.code, routingVersion: out.routing.version, reason },
  })
  res.json({
    success: true,
    message: `${mo.moNumber} now follows ${out.routing.code} v${out.routing.version}: ${out.next.join(' → ')}.${out.kept.length ? ` ${out.kept.join(', ')} stayed as ${out.kept.length === 1 ? 'it was' : 'they were'}: pieces have been through.` : ''}`,
  })
})

router.post('/orders/:id/hold', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const mo = await prisma.$transaction((tx) => holdMo(tx, req.params.id, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: mo.id, after: { heldAt: mo.heldAt, holdReason: reason } })
  res.json({ success: true, message: `${mo.moNumber} is on hold: nothing moves on the floor for it until it is resumed.` })
})

router.post('/orders/:id/resume', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const mo = await prisma.$transaction((tx) => resumeMo(tx, req.params.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: mo.id, after: { heldAt: null } })
  res.json({ success: true, message: `${mo.moNumber} resumed.` })
})

/** GET /orders/:id/flow — the route with each step's figures, the bundles, cards and job work. */
router.get('/orders/:id/flow', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await flowSummary(prisma, req.params.id) })
})

// Each stage's material: ready for how many pieces, item by item, and what is pending (26 Dec 2026).
router.get('/orders/:id/material', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await materialReady(prisma, req.params.id) })
})

// ─── Transfer cards ───────────────────────────────────────────

const transferInclude = {
  mo: { select: { id: true, moNumber: true, brand: { select: { name: true, type: true } }, customer: { select: { name: true } }, so: { select: { soNumber: true, customerPORef: true, customer: { select: { name: true } } } } } },
  fromStep: { select: { id: true, name: true, departmentId: true, department: { select: { name: true } } } },
  toStep: { select: { id: true, name: true, kind: true, isQcStep: true, departmentId: true, department: { select: { name: true } } } },
  vendor: { select: { id: true, name: true, gstin: true, address: true, city: true, state: true, stateCode: true } },
  /** On our floor: who the bundles were given to (docs/16 §22.3). */
  contractor: { select: { id: true, code: true, name: true } },
  /** The contractors named when sent and when received: the receive and the next send start with them (28 Dec 2026). */
  wipEvents: CARD_CONTRACTORS,
  jobWorkOrder: { select: { id: true, orderNumber: true, rate: true, rateBasis: true, stitchesPerPiece: true } },
  jobCard: {
    select: {
      id: true,
      jobCardNumber: true,
      orderNo: true,
      projectId: true,
      designNo: true,
      fabricQuality: true,
      lotNo: true,
      moLine: { select: { color: true, style: { select: { code: true } } } },
    },
  },
  createdBy: { select: { name: true } },
  cancelledBy: { select: { name: true } },
  lines: {
    orderBy: { bundle: { bundleNo: 'asc' } },
    select: {
      id: true,
      dispatchedQty: true,
      receivedQty: true,
      shortQty: true,
      settledQty: true,
      excessQty: true,
      bundle: {
        select: {
          id: true,
          code: true,
          bundleNo: true,
          // Made by an earlier size change: its pieces change size no more (count-in's Change sizes).
          parentId: true,
          size: { select: { code: true, sequence: true } },
          moLine: { select: { color: true, style: { select: { code: true, name: true } } } },
          // The challan's list of bundles: plies across the lay, and the lay's lot (shade).
          plyFrom: true,
          plyTo: true,
          cuttingOrder: { select: { lotNo: true } },
        },
      },
    },
  },
} satisfies Prisma.ProcessTransferInclude

/**
 * Transfers with the stages each passed by on its order's route — none for
 * one sent in the route's order. Only transfers made before the order was
 * kept strictly can have any; the screen offers to take those back.
 */
async function withPassed<T extends { moId: string; fromStepId: string; toStepId: string; isRework: boolean; status: string }>(rows: T[]) {
  const moIds = [...new Set(rows.map((r) => r.moId))]
  const steps = moIds.length
    ? await prisma.mOStep.findMany({ where: { moId: { in: moIds } }, select: { id: true, moId: true, sequence: true, name: true, kind: true, isQcStep: true, execution: true, skippedAt: true } })
    : []
  return rows.map((r) => ({
    ...r,
    passed: r.isRework || r.status === 'CANCELLED' ? [] : passedBy(steps.filter((s) => s.moId === r.moId), r.fromStepId, r.toStepId).map((s) => s.name),
  }))
}


const OPEN_TRANSFER: TransferStatus[] = ['DISPATCHED', 'PARTLY_RECEIVED', 'DISCREPANCY']

/** The views of the transfers list, as its tabs name them. */
const VIEWS: Record<string, Prisma.ProcessTransferWhereInput> = {
  count: { vendorId: null, status: { in: ['DISPATCHED', 'PARTLY_RECEIVED'] } },
  short: { status: 'DISCREPANCY' },
  units: { vendorId: { not: null }, status: { in: ['DISPATCHED', 'PARTLY_RECEIVED'] } },
  received: { status: 'RECEIVED' },
  cancelled: { status: 'CANCELLED' },
}

/**
 * The list's dropdown filters, the same for the list and its tab counts:
 * from and to which stage (a process of the master), which outside unit (or
 * our own floor only), whose order, which order, and sent between two dates.
 */
function transferFilters(query: Record<string, unknown>): Prisma.ProcessTransferWhereInput[] {
  const and: Prisma.ProcessTransferWhereInput[] = []
  const fromOp = text(query.fromOp)
  if (fromOp) and.push({ fromStep: { operationId: fromOp } })
  const toOp = text(query.toOp)
  if (toOp) and.push({ toStep: { operationId: toOp } })
  const unit = text(query.unit)
  if (unit === 'none') and.push({ vendorId: null })
  else if (unit === 'any') and.push({ vendorId: { not: null } })
  else if (unit) and.push({ vendorId: unit })
  const customerId = text(query.customerId)
  if (customerId) and.push({ mo: { so: { customerId } } })
  const from = text(query.from)
  if (from) and.push({ dispatchDate: { gte: new Date(`${from}T00:00:00+05:30`) } })
  const to = text(query.to)
  if (to) and.push({ dispatchDate: { lte: new Date(`${to}T23:59:59.999+05:30`) } })
  return and
}

/** GET /transfers/counts — how many transfers each tab of the list holds, under the same filters. */
router.get('/transfers/counts', requirePermission(MODULE, 'view'), async (req, res) => {
  const base = transferFilters(req.query)
  const moId = text(req.query.moId)
  if (moId) base.push({ moId })
  const of = (w?: Prisma.ProcessTransferWhereInput) => prisma.processTransfer.count({ where: { AND: [...base, ...(w ? [w] : [])] } })
  const [count, short, units, received, all] = await Promise.all([of(VIEWS.count), of(VIEWS.short), of(VIEWS.units), of(VIEWS.received), of()])
  res.json({ success: true, data: { count, short, units, received, all } })
})

/**
 * GET /transfers/filters — the choices for the screen's dropdowns: the stages
 * (processes, cutting first, in the process master's order), the customers,
 * styles and orders that have job cards (open orders first), and the outside
 * units transfers have gone to.
 */
router.get('/transfers/filters', requirePermission(MODULE, 'view'), async (_req, res) => {
  const [ops, cards, units] = await Promise.all([
    prisma.operation.findMany({ where: { moSteps: { some: { mo: { jobCards: { some: {} } } } } }, select: { id: true, name: true, kind: true, sortOrder: true } }),
    prisma.jobCard.findMany({
      take: 3000,
      orderBy: { createdAt: 'desc' },
      select: {
        mo: { select: { id: true, moNumber: true, status: true, so: { select: { customer: { select: { id: true, name: true } } } } } },
        moLine: { select: { style: { select: { id: true, code: true, name: true } } } },
      },
    }),
    prisma.processTransfer.findMany({ where: { vendorId: { not: null } }, distinct: ['vendorId'], select: { vendor: { select: { id: true, name: true } } } }),
  ])
  const unique = <T extends { id: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()]
  const open = (s: string) => !['CLOSED', 'COMPLETED', 'CANCELLED'].includes(s)
  res.json({
    success: true,
    data: {
      stages: ops
        .sort((a, b) => Number(b.kind === 'CUTTING') - Number(a.kind === 'CUTTING') || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
        .map((o) => ({ id: o.id, name: o.name })),
      customers: unique(cards.flatMap((c) => (c.mo.so ? [c.mo.so.customer] : []))).sort((a, b) => a.name.localeCompare(b.name)),
      styles: unique(cards.map((c) => c.moLine.style)).sort((a, b) => a.code.localeCompare(b.code)),
      orders: unique(cards.map((c) => ({ id: c.mo.id, moNumber: c.mo.moNumber, open: open(c.mo.status), customer: c.mo.so?.customer.name ?? null })))
        .sort((a, b) => Number(b.open) - Number(a.open) || b.moNumber.localeCompare(a.moNumber)),
      units: units.flatMap((u) => (u.vendor ? [u.vendor] : [])).sort((a, b) => a.name.localeCompare(b.name)),
    },
  })
})

/** GET /transfers — filters: moId, status, open=1, vendor=1|0, q, fromOp, toOp, unit, customerId, from, to, page, limit. */
router.get('/transfers', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  const and: Prisma.ProcessTransferWhereInput[] = transferFilters(req.query)
  const moId = text(req.query.moId)
  if (moId) and.push({ moId })
  const jobCardId = text(req.query.jobCardId)
  if (jobCardId) and.push({ jobCardId })
  const view = text(req.query.view)
  if (view && VIEWS[view]) and.push(VIEWS[view])
  const stepId = text(req.query.toStepId)
  if (stepId) and.push({ toStepId: stepId })
  const status = text(req.query.status)
  if (status) and.push({ status: status as TransferStatus })
  if (req.query.open === '1') and.push({ status: { in: OPEN_TRANSFER } })
  if (req.query.vendor === '1') and.push({ vendorId: { not: null } })
  if (req.query.vendor === '0') and.push({ vendorId: null })
  const q = text(req.query.q)
  if (q) {
    and.push({
      OR: [
        { transferNumber: { contains: q, mode: 'insensitive' } },
        { mo: { moNumber: { contains: q, mode: 'insensitive' } } },
        { jobCard: { jobCardNumber: { contains: q, mode: 'insensitive' } } },
        { jobCard: { designNo: { contains: q, mode: 'insensitive' } } },
        { fromStep: { name: { contains: q, mode: 'insensitive' } } },
        { toStep: { name: { contains: q, mode: 'insensitive' } } },
        { vendor: { name: { contains: q, mode: 'insensitive' } } },
        { lines: { some: { bundle: { code: { contains: q, mode: 'insensitive' } } } } },
      ],
    })
  }
  const where: Prisma.ProcessTransferWhereInput = and.length ? { AND: and } : {}
  const [rows, total] = await Promise.all([
    prisma.processTransfer.findMany({ where, include: transferInclude, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.processTransfer.count({ where }),
  ])
  res.json({ success: true, data: await withPassed(rows), pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } })
})

router.get('/transfers/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const t = await prisma.processTransfer.findUnique({ where: { id: req.params.id }, include: transferInclude })
  if (!t) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: (await withPassed([t]))[0] })
})

/**
 * GET /transfers/:id/print — the transfer card; to an outside unit, the
 * job-work challan, with the goods' HSN and a value for the challan.
 */
/**
 * The transfer card — to an outside unit, the job-work challan — as its page
 * prints it: read by the print route, and by the preview (`db` = its
 * rolled-back transaction). Null when there is no such transfer.
 */
async function processTransferPrintData(db: Prisma.TransactionClient | typeof prisma, id: string) {
  const t = await db.processTransfer.findUnique({ where: { id }, include: transferInclude })
  if (!t) return null
  const header = await getPrintHeader(t.vendorId ? 'JW' : 'PTC')
  // What a garment of each line is carried at for the challan: its BOM cost,
  // else the item's standard rate; and the HSN it is billed under.
  const lines = await db.mOLine.findMany({
    where: { moId: t.moId },
    select: {
      color: true,
      styleId: true,
      style: { select: { code: true } },
      // The colour's own material on a colour-wise BOM (21 Dec 2026), else the BOM's.
      bom: { select: { costPerPiece: true, totalCost: true, colourCosts: COLOUR_FIGURES } },
      soLine: { select: { item: { select: { name: true, hsnCode: true, standardRate: true } } } },
    },
  })
  // A direct order (stock or samples) has no order line: its finished item is the style's in that colour.
  const own = await db.item.findMany({
    where: { type: 'FINISHED_GOOD', variants: { none: {} }, styleId: { in: lines.filter((l) => !l.soLine).map((l) => l.styleId) } },
    select: { styleId: true, color: true, name: true, hsnCode: true, standardRate: true },
  })
  const itemOf = (l: (typeof lines)[number]) =>
    l.soLine?.item ?? own.find((i) => i.styleId === l.styleId && (i.color ?? '').trim().toLowerCase() === (l.color ?? '').trim().toLowerCase()) ?? null
  // Since Phase 5 (R56) a challan to a unit carries its own value per piece, frozen when it went.
  const frozen = t.valuePerPiece != null ? Number(t.valuePerPiece) : null
  const goods = lines.map((l) => {
    const item = itemOf(l)
    return {
      style: l.style.code,
      color: l.color,
      item: item?.name ?? null,
      hsnCode: item?.hsnCode ?? null,
      rate: frozen ?? Number((l.bom ? bomFiguresFor(l.bom, l.color).material : null) ?? item?.standardRate ?? 0),
    }
  })
  const value = { perPiece: frozen, source: t.valueSource, awaitingApproval: !!t.valueTypedById && !t.valueApprovedById }
  // Each bundle's pieces in the sizes they are as they left (a bundle can hold two since a size change
  // at stitching), from the send's own entries rather than the size it was cut in.
  const sent = await db.wipEntry.findMany({ where: { event: { transferId: t.id, type: 'DISPATCH' }, qty: { gt: 0 } }, select: { bundleId: true, sizeId: true, qty: true } })
  const sizeRows = await db.size.findMany({ where: { id: { in: [...new Set(sent.map((e) => e.sizeId).filter((x): x is string => !!x))] } }, select: { id: true, code: true, sequence: true } })
  const sizeById = new Map(sizeRows.map((z) => [z.id, z]))
  const sizesOf = (bundleId: string) => {
    const by = new Map<string, { code: string; sequence: number; qty: number }>()
    for (const e of sent.filter((x) => x.bundleId === bundleId && x.sizeId)) {
      const z = sizeById.get(e.sizeId!)
      if (!z) continue
      const had = by.get(z.id) ?? { code: z.code, sequence: z.sequence, qty: 0 }
      had.qty += e.qty
      by.set(z.id, had)
    }
    return [...by.values()].sort((a, b) => a.sequence - b.sequence).map(({ code, qty }) => ({ code, qty }))
  }
  // A rework challan's GST year runs from the first challan those pieces went to the unit on.
  const first =
    t.isRework && t.vendorId
      ? await firstChallanOf(db as Prisma.TransactionClient, { id: t.id, moId: t.moId, toStepId: t.toStepId, vendorId: t.vendorId, dispatchDate: t.dispatchDate, bundleIds: t.lines.map((l) => l.bundle.id) })
      : null
  // The card's QR opens it in the ERP (Step 2): this system's sticker link address, as every QR.
  const linkAddress = stickerAddress((await db.company.findFirst({ select: { stickerLinkAddress: true } }))?.stickerLinkAddress)
  return {
    ...header,
    linkAddress,
    // The trims that went with it (Step 3), printed under the bundles.
    trims: await trimsOn(db, t.id),
    brand: await orderBrand(db, { moId: t.moId }),
    transfer: { ...t, lines: t.lines.map((l) => ({ ...l, sizesNow: sizesOf(l.bundle.id) })) },
    goods,
    value,
    gstFrom: first ? { challan: first.transferNumber, date: first.dispatchDate } : null,
  }
}

/**
 * GET /transfers/:id/acknowledge-view — a challan as the phone shows it once its QR is scanned (Step 2, 24 Dec
 * 2026): to whom it went, each bundle and what was sent, and whether the unit's count was taken.
 */
router.get('/transfers/:id/acknowledge-view', requirePermission(MODULE, 'view'), async (req, res) => {
  const t = await prisma.processTransfer.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      transferNumber: true,
      status: true,
      dispatchDate: true,
      expectedBackOn: true,
      partsSent: true,
      issuedBy: true,
      vendor: { select: { name: true } },
      toStep: { select: { name: true } },
      mo: { select: { id: true, moNumber: true } },
      acknowledgedAt: true,
      acknowledgedById: true,
      acknowledgedName: true,
      acknowledgedHow: true,
      acknowledgedPhoto: true,
      lines: { select: { id: true, dispatchedQty: true, acknowledgedQty: true, receivedQty: true, bundle: { select: { code: true, bundleNo: true, size: { select: { code: true } } } } }, orderBy: { bundle: { bundleNo: 'asc' } } },
    },
  })
  if (!t) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  const by = t.acknowledgedById ? ((await prisma.user.findUnique({ where: { id: t.acknowledgedById }, select: { name: true } }))?.name ?? null) : null
  const trims = await trimsOn(prisma, t.id)
  const given = await prisma.processTransfer.findUnique({ where: { id: t.id }, select: { contractor: { select: { name: true } } } })
  res.json({
    success: true,
    data: {
      id: t.id,
      transferNumber: t.transferNumber,
      status: t.status,
      outside: !!t.vendor,
      vendor: t.vendor?.name ?? null,
      toStep: t.toStep.name,
      mo: t.mo,
      dispatchDate: t.dispatchDate,
      expectedBackOn: t.expectedBackOn,
      partsSent: t.partsSent,
      issuedBy: t.issuedBy,
      lines: t.lines.map((l) => ({ id: l.id, code: l.bundle.code, size: l.bundle.size?.code ?? null, sent: l.dispatchedQty, acknowledged: l.acknowledgedQty, received: l.receivedQty })),
      acknowledged: t.acknowledgedAt ? { at: t.acknowledgedAt, by, signedBy: t.acknowledgedName, how: t.acknowledgedHow, photo: !!t.acknowledgedPhoto } : null,
      contractor: given?.contractor?.name ?? null,
      trims,
    },
  })
})

/**
 * POST /orders/:id/trims-suggest — the trims a send of these pieces to the next step takes, from the BOM (the
 * receiving process's own materials, not fabric), with what was issued to that department and is left to give.
 */
router.post('/orders/:id/trims-suggest', requirePermission(MODULE, 'view'), async (req, res) => {
  const d = z.object({ toStepId: z.string().min(1), lines: z.array(z.object({ bundleId: z.string().min(1), qty: z.coerce.number().int().min(0) })).max(1000) }).parse(req.body)
  res.json({ success: true, data: await trimsFor(prisma, req.params.id, d.toStepId, d.lines) })
})

/**
 * POST /transfers/:id/trims/settle — what became of a card's trims with its contractor (Step 3): used, returned,
 * damaged, short. Returned ones go back into the store on the requisition's floor return, at the rate they went
 * out at; the rest were out of stock already. Never more than the contractor still has.
 */
router.post('/transfers/:id/trims/settle', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const d = settleTrimsSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => settleTrims(tx, req.params.id, d, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProcessTransfer', entityId: req.params.id, after: { trimsSettled: d, floorReturns: out.backs } })
  res.json({ success: true, message: `${out.transferNumber}: trims settled with ${out.who}.${out.backs.length ? ` Returned into the store on ${out.backs.join(', ')}.` : ''}` })
})

/** POST /transfers/:id/acknowledge — the unit's count at handover and who signed; a difference is flagged. */
router.post('/transfers/:id/acknowledge', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const d = acknowledgeSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => acknowledgeTransfer(tx, req.params.id, d, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProcessTransfer', entityId: req.params.id, after: { acknowledged: out } })
  res.json({
    success: true,
    message: out.differs
      ? `${out.transferNumber}: the unit counted ${pcs(out.counted)} of ${pcs(out.sent)} pcs. Saved, and the production manager is told; what was sent stays ${pcs(out.sent)}.`
      : `${out.transferNumber}: acknowledged, ${pcs(out.counted)} pcs as sent.`,
    data: out,
  })
})

/** POST /transfers/:id/ack-photo-url — where to put a photo of the signed challan (optional). */
router.post('/transfers/:id/ack-photo-url', requirePermission(MODULE, 'create'), async (req, res) => {
  const { fileName } = z
    .object({
      fileName: z.string().min(1, 'The photo needs a name').max(255),
      sizeBytes: z.number().int().positive('That file is empty').max(MAX_FILE_BYTES, `Photos have to be ${MAX_FILE_BYTES / 1024 / 1024}MB or smaller`),
    })
    .parse(req.body)
  const t = await prisma.processTransfer.findUnique({ where: { id: req.params.id }, select: { id: true } })
  if (!t) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  // challan-acks/<transfer id>/…: the acknowledgement takes only a photo in this challan's own folder.
  const path = storagePathFor('challan-acks', t.id, fileName)
  if (!path.startsWith(ackPhotoFolder(t.id))) throw new AppError('Could not place that photo.', 500, 'BAD_PHOTO_PATH')
  const { uploadUrl } = await signedUploadUrl(path)
  res.json({ success: true, data: { uploadUrl, storagePath: path, fileName } })
})

/** GET /transfers/:id/ack-photo — the photo of the signed challan. */
router.get('/transfers/:id/ack-photo', requirePermission(MODULE, 'view'), async (req, res) => {
  const t = await prisma.processTransfer.findUnique({ where: { id: req.params.id }, select: { acknowledgedPhoto: true } })
  if (!t?.acknowledgedPhoto) throw new AppError('No photo was kept for that challan.', 404, 'NOT_FOUND')
  await statObject(t.acknowledgedPhoto)
  res.json({ success: true, data: { url: await signedDownloadUrl(t.acknowledgedPhoto) } })
})

router.get('/transfers/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await processTransferPrintData(prisma, req.params.id)
  if (!data) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  res.json({ success: true, data })
})

/**
 * Where pieces at a step go next: the next step of the order's route (none
 * from the last one), with how many pieces of each bundle may go there and,
 * for the last step, what each bundle still has to go through first.
 */
router.get('/orders/:id/destinations', requirePermission(MODULE, 'view'), async (req, res) => {
  const fromStepId = typeof req.query.fromStepId === 'string' ? req.query.fromStepId : ''
  if (!fromStepId) throw new AppError('Say which step the pieces are at.', 400, 'NO_STEP')
  const mo = await prisma.manufacturingOrder.findUnique({
    where: { id: req.params.id },
    select: { id: true, steps: { orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, name: true, kind: true, isQcStep: true, execution: true, skippedAt: true } } },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const list = await destinationsOf(prisma, mo, fromStepId)
  res.json({
    success: true,
    data: list.map((c) => ({ stepId: c.step.id, name: c.step.name, last: c.last, next: c.next, caps: c.caps, missing: c.missing })),
  })
})

/**
 * GET /orders/:id/transfer-terms?fromStepId&toStepId&vendorId&bundleId — what a
 * send to an outside unit goes at, before it is saved: the order it joins (or
 * the rate a new one would take, from the rate card, R55) and the value per
 * piece the challan carries (the BOM's material up to the step, R56; none when
 * the style has no approved BOM, and the sender types one).
 */
router.get('/orders/:id/transfer-terms', requirePermission(MODULE, 'view'), async (req, res) => {
  const fromStepId = text(req.query.fromStepId)
  const toStepId = text(req.query.toStepId)
  const vendorId = text(req.query.vendorId)
  const bundleId = text(req.query.bundleId)
  if (!fromStepId || !toStepId) throw new AppError('Say which step the pieces leave and where they go.', 400, 'NO_STEP')
  const mo = await prisma.manufacturingOrder.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      steps: {
        orderBy: { sequence: 'asc' },
        select: { id: true, sequence: true, name: true, kind: true, departmentId: true, skippedAt: true, operationId: true, ratePerPiece: true, workstationId: true, execution: true },
      },
      lines: { select: { id: true }, take: 1 },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const to = mo.steps.find((s) => s.id === toStepId)
  if (!to) throw new AppError('That step is not on this order’s route.', 404, 'NOT_FOUND')
  let order: { id: string; orderNumber: string; stitchesPerPiece: number | null } | null = null
  let rate: { rate: number | null; basis: string; source: string | null } | null = null
  if (vendorId) {
    const live = await prisma.jobWorkOrder.findFirst({
      where: { moId: mo.id, stepId: to.id, vendorId, source: 'FLOOR', status: { in: [...FLOOR_LIVE] } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, orderNumber: true, rate: true, rateBasis: true, rateSource: true, stitchesPerPiece: true },
    })
    if (live) {
      order = { id: live.id, orderNumber: live.orderNumber, stitchesPerPiece: live.stitchesPerPiece }
      rate = { rate: live.rate == null ? null : Number(live.rate), basis: live.rateBasis, source: live.rateSource }
    } else {
      const t = await floorTerms(prisma, { moId: mo.id, step: to, vendorId, on: new Date() })
      rate = { rate: t.rate, basis: t.basis, source: t.rateSource }
    }
  }
  const moLineId = bundleId ? (await prisma.productionBundle.findUnique({ where: { id: bundleId }, select: { moLineId: true } }))?.moLineId : mo.lines[0]?.id
  const value = moLineId ? await bomValueUpTo(prisma, { moLineId, route: mo.steps.filter((s) => !s.skippedAt), fromStepId }) : null
  // No approved BOM: the value asked for, and whether it is approved yet (before the pieces go).
  const asked = !value && moLineId ? await challanValueFor(prisma, moLineId, fromStepId) : null
  // What the window asks Send out's e-way check with, beside the value: the unit's store and the goods.
  const eWay = vendorId ? await eWayInputsFor(prisma, { steps: mo.steps, fromStepId, vendorId, bundleId: bundleId ?? null }) : null
  // A stage done outside (job work Part 6): the BOM's material for it owed to the unit, and whether the order's Job
  // Work Out can send it (an outside process of the order; a complete outsource sends its own block only).
  const material =
    vendorId && to.execution === 'OUTSOURCED'
      ? { ...(await unitMaterial(prisma, mo.id, to.id, vendorId)), onJobWorkOut: (await jobWorkOutTargets(prisma, mo.id)).targets.some((t) => t.key === `op:${to.operationId}`) }
      : null
  res.json({
    success: true,
    data: {
      order,
      rate,
      eWay,
      material,
      value: value ? { perPiece: value.value, source: value.source } : null,
      asked: asked
        ? {
            id: asked.id,
            perPiece: Number(asked.valuePerPiece),
            note: asked.note,
            askedBy: asked.askedBy.name,
            mine: asked.askedById === (req as AuthRequest).user?.id,
            approved: !!asked.approvedAt,
            approvedBy: asked.approvedBy?.name ?? null,
          }
        : null,
    },
  })
})

/**
 * POST /orders/:id/transfers/preview — the transfer card (to an outside unit,
 * the job-work challan) as it will print, before it is saved (16 Dec 2026,
 * preview before save): the send runs and is rolled back (lib/dryRun), so
 * nothing is kept — no transfer, no bundle moved, no number, no job work
 * order. What the send would refuse is refused here, before the preview. Its
 * number reads "Assigned on save", and so does a job work order the send
 * would make. Pieces moving between two steps of one department print no
 * card: `data` is null and the form sends them on as before.
 */
router.post('/orders/:id/transfers/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = dispatchSchema.parse(req.body)
  const sheet = await dryRun(async (tx) => {
    const ordersBefore = await tx.jobWorkOrder.count()
    const out = await dispatchWithSizes(tx, req.params.id, data, req.user!.id, { mayApprove: mayApprove(req) })
    // The same request again: it went through, and its answer was lost on the way back.
    if (out.duplicate) throw new AppError('This was already saved.', 409, 'ALREADY_SAVED')
    if ('sameDepartment' in out && out.sameDepartment) return null
    const printed = await processTransferPrintData(tx, out.transfer.id)
    return printed && { printed, newOrder: (await tx.jobWorkOrder.count()) > ordersBefore }
  }, T.timeout)
  if (!sheet) return res.json({ success: true, data: null })
  const { printed, newOrder } = sheet
  const order = printed.transfer.jobWorkOrder && newOrder ? { ...printed.transfer.jobWorkOrder, orderNumber: PREVIEW_NUMBER } : printed.transfer.jobWorkOrder
  res.json({ success: true, data: { ...printed, transfer: { ...printed.transfer, transferNumber: PREVIEW_NUMBER, jobWorkOrder: order } } })
})

router.post('/orders/:id/transfers', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = dispatchSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => dispatchWithSizes(tx, req.params.id, data, req.user!.id, { mayApprove: mayApprove(req) }), T)
  const t = await prisma.processTransfer.findUniqueOrThrow({ where: { id: out.transfer.id }, include: transferInclude })
  if (!out.duplicate) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'ProcessTransfer', entityId: t.id, after: t })
  const total = t.lines.reduce((s, l) => s + l.dispatchedQty, 0)
  res.status(out.duplicate ? 200 : 201).json({
    success: true,
    message: out.duplicate
      ? `${t.transferNumber} was already saved.`
      : t.vendor
        ? `${t.transferNumber}: ${pcs(total)} pieces in ${t.lines.length} ${t.lines.length === 1 ? 'bundle' : 'bundles'} sent to ${t.vendor.name} for ${t.toStep.name}, on ${t.jobWorkOrder?.orderNumber}. Print the job-work challan to go with them.`
        : t.fromStep.departmentId === t.toStep.departmentId
          ? `${pcs(total)} pieces moved on to ${t.toStep.name}. Both are ${t.toStep.department.name}, so they are there now: nothing to receive, no card to print.`
          : `${t.transferNumber}: ${pcs(total)} pieces in ${t.lines.length} ${t.lines.length === 1 ? 'bundle' : 'bundles'} sent from ${t.fromStep.name} to ${t.toStep.name}, waiting to be received.${
              out.sizes?.moves.length ? ` Sizes changed first: ${sizeMoves(out.sizes.moves)}.` : ''
            }`,
    data: t,
  })
})

router.post('/transfers/:id/receive', floorOrOwnStep(transferStep), async (req: AuthRequest, res) => {
  const data = receiveSchema.parse(req.body)
  // Counted in, and any pieces made as another size there, in one transaction.
  // More than was sent needs a production manager (24 Dec 2026): the server decides who that is.
  const out = await prisma.$transaction((tx) => receiveWithSizes(tx, req.params.id, data, req.user!.id, { mayApprove: mayApprove(req) }), T)
  const t = await prisma.processTransfer.findUniqueOrThrow({ where: { id: req.params.id }, include: transferInclude })
  if (!out.duplicate) await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProcessTransfer', entityId: t.id, after: t })
  const got = t.lines.reduce((s, l) => s + l.receivedQty, 0)
  const short = t.lines.reduce((s, l) => s + l.shortQty - l.settledQty, 0)
  const excess = t.lines.reduce((s, l) => s + l.excessQty, 0)
  // Closed short, or more than was sent accepted: flagged to the production manager (Step 2, the owner's decision 7).
  if (!out.duplicate && ((data.close && short > 0) || (data.excess && excess > 0))) {
    const sentAll = t.lines.reduce((s, l) => s + l.dispatchedQty, 0)
    await notifyProductionManagers(prisma, {
      type: 'COUNT_IN_DIFFERS',
      title: `${t.transferNumber}: ${pcs(got)} of ${pcs(sentAll)} pcs received at ${t.toStep.name}`,
      message: `${short ? `${pcs(short)} pcs short, to be settled. ` : ''}${data.excess && excess ? `${pcs(excess)} pcs more than was sent, accepted: ${data.excess.reason}. ` : ''}Received by ${t.receivedBy ?? 'the desk'}.`,
      href: `/s/${encodeURIComponent(t.transferNumber)}`,
    })
  }
  res.json({
    success: true,
    message: out.duplicate
      ? 'That count was already saved.'
      : `${t.transferNumber}: ${pcs(got)} received at ${t.toStep.name}.${excess ? ` ${pcs(excess)} more than was sent — taken off ${t.fromStep.name}.` : ''}${short ? ` ${pcs(short)} short, to be settled.` : t.status === 'PARTLY_RECEIVED' ? ' The rest is still on its way.' : ''}${
          out.damaged ? ` ${pcs(out.damaged)} arrived damaged: decide on the ${t.toStep.name} sheet — rework, B-grade or write off.` : ''
        }${
          out.sizes?.moves?.length ? ` Sizes changed: ${sizeMoves(out.sizes.moves)}.${putInto(out.sizes.moves)}` : ''
        }`,
    // A contractor's login gets the words only: never another step's record (R36).
    data: req.user?.contractorId ? undefined : t,
  })
})

router.post('/transfers/:id/settle', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = settleSchema.parse(req.body)
  await prisma.$transaction((tx) => settleShort(tx, req.params.id, data, { userId: req.user!.id, mayApprove: mayApprove(req) }), T)
  const t = await prisma.processTransfer.findUniqueOrThrow({ where: { id: req.params.id }, include: transferInclude })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProcessTransfer', entityId: t.id, after: t })
  const open = t.lines.reduce((s, l) => s + l.shortQty - l.settledQty, 0)
  res.json({ success: true, message: open ? `${t.transferNumber}: ${pcs(open)} still short.` : `${t.transferNumber} is settled.`, data: t })
})

/**
 * A floor challan's value per piece when the style has no approved BOM (R56):
 * asked for by the sender, approved by someone with inventory approval who did
 * not ask — before the challan goes (owner, 12 Dec 2026).
 */
router.post('/orders/:id/challan-values', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = askValueSchema.parse(req.body)
  const v = await prisma.$transaction((tx) => askChallanValue(tx, req.params.id, data, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'FloorChallanValue', entityId: v.id, after: { valuePerPiece: Number(v.valuePerPiece) } })
  res.status(201).json({ success: true, data: v, message: `₹${Number(v.valuePerPiece)} a piece asked for: someone with inventory approval, other than you, approves it before the pieces go.` })
})

router.post('/challan-values/:id/approve', requirePermission('inventory', 'approve'), async (req: AuthRequest, res) => {
  const v = await prisma.$transaction((tx) => approveChallanValue(tx, req.params.id, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'FloorChallanValue', entityId: v.id, after: { valuePerPiece: Number(v.valuePerPiece) } })
  res.json({ success: true, data: v, message: `₹${Number(v.valuePerPiece)} a piece approved: the pieces can go.` })
})

router.post('/challan-values/:id/reject', requirePermission('inventory', 'approve'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const v = await prisma.$transaction((tx) => rejectChallanValue(tx, req.params.id, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'REJECT', entityType: 'FloorChallanValue', entityId: v.id, after: { reason } })
  res.json({ success: true, data: v, message: 'Rejected: a new value can be asked for.' })
})

router.post('/transfers/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const t = await prisma.$transaction((tx) => cancelTransfer(tx, req.params.id, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProcessTransfer', entityId: t.id, after: t })
  res.json({ success: true, message: `${t.transferNumber} taken back: the pieces are back where they were sent from.`, data: t })
})

/** PATCH /transfers/:id/transport — a challan to a unit's vehicle, transporter, lorry receipt and e-way bill, added or put right after it went. */
router.patch('/transfers/:id/transport', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = transportSchema.parse(req.body)
  const { before, after } = await prisma.$transaction((tx) => setTransport(tx, req.params.id, data), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProcessTransfer', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.transferNumber}: transport${after.eWayBillNo ? ' and e-way bill' : ''} saved.`, data: after })
})

// ─── Work at a step ───────────────────────────────────────────

router.post('/orders/:id/steps/:stepId/work', floorOrOwnStep(workStep), async (req: AuthRequest, res) => {
  const data = workSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => recordWork(tx, req.params.id, req.params.stepId, data, req.user!.id, { mayApprove: mayApprove(req) }), T)
  if (out.duplicate) return res.json({ success: true, message: 'That was already saved.' })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'WipEvent', entityId: out.event!.id, after: data })
  const t = (k: 'done' | 'damaged' | 'rejected' | 'rework' | 'bGrade' | 'short') => data.lines.reduce((s, l) => s + (l[k] ?? 0), 0)
  const parts = [
    t('done') && `${pcs(t('done'))} done`,
    t('rework') && `${pcs(t('rework'))} to rework`,
    t('rejected') && `${pcs(t('rejected'))} rejected`,
    t('damaged') && `${pcs(t('damaged'))} damaged`,
    t('bGrade') && `${pcs(t('bGrade'))} B-grade`,
    t('short') && `${pcs(t('short'))} short`,
  ].filter(Boolean)
  const pending = 'materialPending' in out ? (out.materialPending ?? 0) : 0
  res.status(201).json({
    success: true,
    message: `Recorded: ${parts.join(', ')}.${pending ? ` Material pending for ${pending} ${pending === 1 ? 'item' : 'items'} until the store issues it.` : ''}`,
  })
})

router.post('/orders/:id/steps/:stepId/decide', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = decideSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => decide(tx, req.params.id, req.params.stepId, data, { userId: req.user!.id, mayApprove: mayApprove(req) }), T)
  if (out.duplicate) return res.json({ success: true, message: 'That was already saved.' })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'WipEvent', entityId: out.event!.id, after: data })
  const n = data.lines.reduce((s, l) => s + l.qty, 0)
  const to =
    data.from === 'SHORT' && data.to === 'WIP'
      ? 'found and back in hand'
      : { REWORK: 'sent for rework', B_GRADE: 'set aside as B-grade', SCRAPPED: 'written off', DONE: 'passed as they are', WIP: 'back to be checked again', DAMAGED: 'marked damaged', REJECTED: 'marked rejected' }[data.to]
  res.status(201).json({ success: true, message: `${pcs(n)} ${n === 1 ? 'piece' : 'pieces'} ${to}.` })
})

router.post('/orders/:id/steps/:stepId/rework-done', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = reworkDoneSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => reworkDone(tx, req.params.id, req.params.stepId, data, req.user!.id), T)
  if (out.duplicate) return res.json({ success: true, message: 'That was already saved.' })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'WipEvent', entityId: out.event!.id, after: data })
  const n = data.lines.reduce((s, l) => s + l.qty, 0)
  res.status(201).json({ success: true, message: `${pcs(n)} ${n === 1 ? 'piece' : 'pieces'} put right.` })
})

router.post('/events/:id/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => undoEvent(tx, req.params.id, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WipEvent', entityId: req.params.id, after: { undoneBy: out.reversal.id, reason } })
  if (out.event.type === 'SIZE_CHANGE') await auditSizeChangeUndo(req, req.params.id, out.event.moId, reason)
  res.json({ success: true, message: 'Undone: the pieces are back where they were.' })
})

// ─── Size changes (size jumps at stitching) ───────────────────

/** "20 pcs M → L, 50 pcs XL → XXL": a size change in a line. */
/** Bundles every piece of which changed size: the same bundle, now the new size, its sticker printed again. */
/** After a size change (26 Dec 2026, the owner): where the pieces go now — "Put 5 pcs into bundle B002." */
const putInto = (moves: Array<{ into: string; qty: number; made?: boolean }> | undefined) =>
  moves?.length ? ` ${moves.map((m) => `Put ${pcs(m.qty)} pcs into bundle ${bundleTail(m.into)}${m.made ? ', a new bundle: print its sticker' : ''}.`).join(' ')}` : ''

const sizeMoves = (moves: Array<{ fromSize: string; toSize: string; qty: number }>) => {
  const by = new Map<string, number>()
  for (const m of moves) by.set(`${m.fromSize} → ${m.toSize}`, (by.get(`${m.fromSize} → ${m.toSize}`) ?? 0) + m.qty)
  return [...by].map(([k, n]) => `${pcs(n)} pcs ${k}`).join(', ')
}

/** The order's history line for a size change taken back: what it moved, and why it was taken back. */
async function auditSizeChangeUndo(req: AuthRequest, eventId: string, moId: string, reason: string) {
  const rows = await prisma.sizeChange.findMany({
    where: { eventId },
    select: { qty: true, step: { select: { name: true } }, fromBundle: { select: { code: true } }, toBundle: { select: { code: true } }, fromSize: { select: { code: true } }, toSize: { select: { code: true } } },
  })
  // Into the bundle the pieces joined (since 26 Dec 2026); 12 Nov – 26 Dec in their own bundle, from and to the same.
  const into = (await intoBundlesOf(prisma, [eventId])).get(eventId)
  const moves = rows.map((r) => ({ from: r.fromBundle.code, fromSize: r.fromSize.code, to: into?.code ?? r.toBundle?.code ?? r.fromBundle.code, toSize: r.toSize.code, qty: r.qty }))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: moId, after: { sizeChangeUndone: { eventId, step: rows[0]?.step.name ?? null, reason, moves } } })
  return moves
}

/** GET /orders/:id/sizes — each line's sizes: planned, moved by size changes, revised, packed; and every size change. */
router.get('/orders/:id/sizes', requirePermission(MODULE, 'view'), async (req, res) => {
  const [lines, history] = await Promise.all([orderSizes(prisma, req.params.id), sizeChangeHistory(prisma, { moId: req.params.id })])
  res.json({ success: true, data: { lines, history } })
})

/** GET /orders/:id/colour-size — every colour's figures size by size at each stage, as its work card's sheets count them. Reads only. */
router.get('/orders/:id/colour-size', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await orderColourSizes(prisma, req.params.id) })
})

/**
 * POST /orders/:id/size-changes — pieces of another size at stitching (a size
 * jump), moved into a bundle of that size at the same stage (26 Dec 2026): no
 * bundle or sticker is made. Anyone who records the floor's work may, with a
 * reason; only a production manager may make a bundle for them when none of
 * that size is there.
 */
router.post('/orders/:id/size-changes', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = sizeChangeSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => changeSizes(tx, req.params.id, data, req.user!.id, { mayApprove: mayApprove(req) }), T)
  if (out.duplicate) return res.json({ success: true, message: 'That was already saved.', data: { eventIds: out.eventIds, bundleIds: out.bundleIds } })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'ManufacturingOrder',
    entityId: req.params.id,
    after: { sizeChange: { eventIds: out.eventIds, step: out.step, reason: data.reason ?? null, moves: out.moves } },
  })
  res.status(201).json({
    success: true,
    message: `Sizes changed at ${out.step}: ${sizeMoves(out.moves)}.${putInto(out.moves)}`,
    data: { eventIds: out.eventIds, bundleIds: out.bundleIds },
  })
})

/**
 * GET /orders/:id/steps/:stepId/joinable?moLineId= — the bundles of one work card at a stage that pieces of another
 * size may join: their size, pieces here, fabric lot and who holds them (26 Dec 2026).
 */
router.get('/orders/:id/steps/:stepId/joinable', requirePermission(MODULE, 'view'), async (req, res) => {
  const bundleId = String(req.query.bundleId ?? '')
  const moLineId =
    String(req.query.moLineId ?? '') ||
    (bundleId ? ((await prisma.productionBundle.findFirst({ where: { id: bundleId, moId: req.params.id }, select: { moLineId: true } }))?.moLineId ?? '') : '')
  if (!moLineId) throw new AppError('Say which work card.', 400, 'NO_LINE')
  res.json({ success: true, data: await joinableAt(prisma, req.params.id, req.params.stepId, moLineId) })
})

/** POST /size-changes/:eventId/undo — the pieces go back to their bundles, while still where the change put them. production:edit, like every undo. */
router.post('/size-changes/:eventId/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => undoSizeChange(tx, req.params.eventId, reason, req.user!.id), T)
  const moves = await auditSizeChangeUndo(req, req.params.eventId, out.event.moId, reason)
  res.json({ success: true, message: `Size change undone (${sizeMoves(moves)}): the pieces are back in the bundles they came from.` })
})

// ─── Job work orders ──────────────────────────────────────────

const jwoInclude = {
  mo: { select: { id: true, moNumber: true, so: { select: { soNumber: true, customer: { select: { name: true } } } } } },
  step: { select: { id: true, name: true } },
  vendor: { select: { id: true, name: true } },
  wipEvents: {
    where: { type: { in: ['DISPATCH', 'VENDOR_RETURN'] }, reversedAt: null },
    select: {
      type: true,
      chargeQty: true,
      chargeRate: true,
      billNo: true,
      entries: { select: { bucket: true, qty: true, vendorId: true } },
      // The charge as made: by the kg or per 1,000 stitches it is not pieces × rate.
      jobWorkCharges: { select: { amount: true } },
    },
  },
} satisfies Prisma.JobWorkOrderInclude

/** GET /job-work-orders — filters: status, vendorId, moId, q. With what each unit holds and what is charged. */
router.get('/job-work-orders', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  // The floor's own orders; Job Work Out's are listed under Inventory.
  const and: Prisma.JobWorkOrderWhereInput[] = [FLOOR_ORDERS]
  const status = text(req.query.status)
  // "OPEN" is the floor's word for an order still taking pieces (FLOOR_LIVE).
  if (status) and.push(status === 'OPEN' ? { status: { in: [...FLOOR_LIVE] } } : { status: status as Prisma.EnumJobWorkOrderStatusFilter['equals'] })
  const vendorId = text(req.query.vendorId)
  if (vendorId) and.push({ vendorId })
  const moId = text(req.query.moId)
  if (moId) and.push({ moId })
  const q = text(req.query.q)
  if (q) {
    and.push({
      OR: [
        { orderNumber: { contains: q, mode: 'insensitive' } },
        { mo: { moNumber: { contains: q, mode: 'insensitive' } } },
        { vendor: { name: { contains: q, mode: 'insensitive' } } },
        { step: { name: { contains: q, mode: 'insensitive' } } },
      ],
    })
  }
  const where: Prisma.JobWorkOrderWhereInput = and.length ? { AND: and } : {}
  const [rows, total] = await Promise.all([
    prisma.jobWorkOrder.findMany({ where, include: jwoInclude, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.jobWorkOrder.count({ where }),
  ])
  // What each unit holds of each order now, read off the ledger by order.
  const held = await heldByOrder(prisma, rows)
  const amountOf = (e: (typeof rows)[number]['wipEvents'][number]) => e.jobWorkCharges.reduce((s, c) => s + Number(c.amount ?? 0), 0)
  res.json({
    success: true,
    data: rows.map((j) => {
      const entries = j.wipEvents.flatMap((e) => e.entries.map((x) => ({ ...x, type: e.type })))
      const returns = j.wipEvents.filter((e) => e.type === 'VENDOR_RETURN')
      const charged = returns.reduce((s, e) => s + amountOf(e), 0)
      return {
        id: j.id,
        orderNumber: j.orderNumber,
        status: j.status,
        rate: j.rate == null ? null : Number(j.rate),
        expectedBy: j.expectedBy,
        createdAt: j.createdAt,
        mo: j.mo,
        step: j.step,
        vendor: j.vendor,
        sent: entries.filter((x) => x.type === 'DISPATCH' && x.bucket === 'WIP' && x.vendorId && x.qty > 0).reduce((s, x) => s + x.qty, 0),
        // Accepted: done at the outside stage, or (job work Part 6) straight into the next stage of ours.
        accepted: entries.filter((x) => x.type === 'VENDOR_RETURN' && (x.bucket === 'DONE' || (x.bucket === 'WIP' && !x.vendorId)) && x.qty > 0).reduce((s, x) => s + x.qty, 0),
        rejected: entries.filter((x) => x.type === 'VENDOR_RETURN' && x.bucket === 'REJECTED' && x.qty > 0).reduce((s, x) => s + x.qty, 0),
        damaged: entries.filter((x) => x.type === 'VENDOR_RETURN' && x.bucket === 'DAMAGED' && x.qty > 0).reduce((s, x) => s + x.qty, 0),
        held: held.get(j.id) ?? 0,
        charged: Math.round(charged * 100) / 100,
        unbilled: Math.round(returns.filter((e) => !e.billNo).reduce((s, e) => s + amountOf(e), 0) * 100) / 100,
      }
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/**
 * GET /job-work-orders/:id/terms?bundleId= — how a floor order charges (rate, basis, stitches a piece), for
 * the Back from the unit and wash-lot windows; and what Send out's e-way check is asked with for pieces
 * going back to it (the unit's store and the goods), for the Back to the unit window.
 */
router.get('/job-work-orders/:id/terms', requirePermission(MODULE, 'view'), async (req, res) => {
  const j = await prisma.jobWorkOrder.findFirst({
    where: { id: req.params.id, ...FLOOR_ORDERS },
    select: { rate: true, rateBasis: true, stitchesPerPiece: true, vendorId: true, stepId: true, mo: { select: { steps: { select: { id: true, sequence: true, kind: true, skippedAt: true } } } } },
  })
  if (!j) throw new AppError('Job work order not found', 404, 'NOT_FOUND')
  const eWay = j.stepId && j.mo ? await eWayInputsFor(prisma, { steps: j.mo.steps, fromStepId: j.stepId, vendorId: j.vendorId, bundleId: text(req.query.bundleId) ?? null }) : null
  res.json({ success: true, data: { rate: j.rate == null ? null : Number(j.rate), basis: j.rateBasis, stitchesPerPiece: j.stitchesPerPiece, eWay } })
})
router.post('/job-work-orders/:id/return', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = vendorReturnSchema.parse(req.body)
  // More back than the unit held needs a production manager (24 Dec 2026, G5): the server decides who that is.
  const out = await prisma.$transaction((tx) => vendorReturn(tx, req.params.id, data, req.user!.id, { mayApprove: mayApprove(req) }), T)
  if (!('event' in out)) return res.json({ success: true, message: 'That return was already saved.' })
  const ev = out.event
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'WipEvent', entityId: ev.id, after: data })
  const t = (k: 'accepted' | 'rejected' | 'damaged' | 'short') => data.lines.reduce((s, l) => s + (l[k] ?? 0), 0)
  // Short at the unit, or more back than they held: flagged to the production manager (Step 2).
  if (t('short') || data.excess) {
    const j = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.id }, select: { orderNumber: true, vendor: { select: { name: true } } } })
    await notifyProductionManagers(prisma, {
      type: 'RETURN_DIFFERS',
      title: `${j?.orderNumber ?? 'A job work order'}: ${j?.vendor.name ?? 'the unit'} returned ${t('short') ? `${pcs(t('short'))} pcs short` : 'more than they held'}`,
      message: `${t('short') ? `${pcs(t('short'))} pcs short at the unit. ` : ''}${data.excess ? `More back than they held, accepted: ${data.excess.reason}. ` : ''}Entered by ${data.personName || 'the desk'}.`,
      href: '/production/floor',
    })
  }
  const charged = ev.chargeQty ?? 0
  const charge = !charged
    ? ' Nothing charged.'
    : ev.chargeRate == null
      ? ` Charged: ${pcs(charged)} pcs — the order has no rate yet, so the charge waits for one.`
      : ` Charged: ${pcs(charged)} pcs${out.chargeAmount != null ? `, ₹${out.chargeAmount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : ''}.`
  res.status(201).json({
    success: true,
    message: `Back from the unit: ${pcs(t('accepted'))} good${t('rejected') ? `, ${pcs(t('rejected'))} rejected` : ''}${t('damaged') ? `, ${pcs(t('damaged'))} damaged` : ''}${t('short') ? `, ${pcs(t('short'))} short` : ''}${data.excess ? ' (more than they held, accepted by a production manager)' : ''}.${out.into && t('accepted') ? ` The good pieces are now in hand at ${out.into.name}.` : ''}${charge}${
      out.proposed ? ` ${pcs(out.proposed)} they pay for: a debit note to them is proposed under Job Work Out → Settle & bills.` : ''
    }${out.warning ? ` ${out.warning}` : ''}`,
  })
})

router.post('/job-work-orders/:id/send-back', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = sendBackSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => sendBack(tx, req.params.id, data, req.user!.id), T)
  if (!out.duplicate) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'ProcessTransfer', entityId: out.transfer.id, after: out.transfer })
  const n = data.lines.reduce((s, l) => s + l.qty, 0)
  res.status(201).json({ success: true, message: `${out.transfer.transferNumber}: ${pcs(n)} pieces sent back to put right. Print the challan to go with them.`, data: out.transfer })
})

router.post('/job-work-orders/:id/close', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const j = await prisma.$transaction((tx) => closeJobWorkOrder(tx, req.params.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkOrder', entityId: j.id, after: j })
  res.json({ success: true, message: `${j.orderNumber} closed.` })
})

router.patch('/job-work-returns/:eventId/bill', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = billSchema.parse(req.body)
  const ev = await prisma.$transaction((tx) => setReturnBill(tx, req.params.eventId, data), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WipEvent', entityId: ev.id, after: data })
  res.json({ success: true, message: `Bill ${data.billNo} noted against the return.` })
})

// ─── Job cards and the departments' sheets ────────────────────

const page = (req: AuthRequest | Parameters<Parameters<typeof router.get>[1]>[0]) => ({
  page: Math.max(1, Number(req.query.page) || 1),
  limit: Math.min(200, Math.max(1, Number(req.query.limit) || 25)),
})

/** GET /job-cards?q=&show=open|all&moId= — one per colour of each order, with where its pieces are. */
router.get('/job-cards', requirePermission(MODULE, 'view'), async (req, res) => {
  const p = page(req)
  const out = await listJobCards(prisma, { q: text(req.query.q), show: text(req.query.show), moId: text(req.query.moId), ...p })
  res.json({ success: true, data: out.data, pagination: { ...p, total: out.total, pages: Math.ceil(out.total / p.limit) || 1 } })
})

/** GET /job-cards/:id — the job card and everything its sheets show. */
router.get('/job-cards/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  // Anything the order has learnt since the card was made fills its blanks.
  const card = await prisma.jobCard.findUnique({ where: { id: req.params.id }, select: { moId: true } })
  if (card) await prisma.$transaction((tx) => fillJobCardBlanks(tx, card.moId), { timeout: 30_000 })
  res.json({ success: true, data: await jobCardDetail(prisma, req.params.id) })
})

/** GET /job-cards/:id/print?stepId= — the job card, or one of its sheets, to print. */
router.get('/job-cards/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  // As when the card is opened: anything the order has learnt since fills its blanks before it prints.
  const card = await prisma.jobCard.findUnique({ where: { id: req.params.id }, select: { moId: true } })
  if (card) await prisma.$transaction((tx) => fillJobCardBlanks(tx, card.moId), { timeout: 30_000 })
  const detail = await jobCardDetail(prisma, req.params.id)
  const step = detail.steps.find((s) => s.id === text(req.query.stepId))
  const header = await getPrintHeader(!step ? 'JC' : step.kind === 'CUTTING' ? 'CUT' : 'SHEET')
  // The department's challan run on this order, e.g. CUT/2627-0002: its challans are /01, /02 under it.
  const op = step ? await prisma.operation.findUnique({ where: { id: step.operationId }, select: { code: true } }) : null
  const series = step ? `${processCode(op?.code, processCode(step.name, 'GEN'))}/${runningPart(detail.mo.moNumber)}` : null
  // The customer's brand the order is made under, when it has one (Masters → Outside Brands).
  const outside = card ? await prisma.manufacturingOrder.findUnique({ where: { id: card.moId }, select: { outsideBrand: { select: { name: true } } } }) : null
  res.json({ success: true, data: { ...header, brand: await orderBrand(prisma, { moId: card?.moId }), outsideBrand: outside?.outsideBrand ?? null, detail, series } })
})

router.patch('/job-cards/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = jobCardSchema.parse(req.body)
  const card = await prisma.$transaction((tx) => updateJobCard(tx, req.params.id, data), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobCard', entityId: card.id, after: card })
  res.json({ success: true, message: `${card.jobCardNumber} saved.`, data: card })
})

/** GET /stage-tabs — the stages on open orders' routes, with the work waiting at each. */
/**
 * GET /stage-report?operationId=&from=&to=&moId= — everything that happened at
 * one stage, entry by entry: in, done, sent on, damaged and why.
 */
router.get('/stage-report', requirePermission(MODULE, 'view'), async (req, res) => {
  const s = (k: string) => (typeof req.query[k] === 'string' && req.query[k] ? (req.query[k] as string) : undefined)
  const operationId = s('operationId')
  if (!operationId) throw new AppError('Say which stage.', 400, 'NO_STAGE')
  const from = s('from') ? new Date(`${s('from')}T00:00:00+05:30`) : undefined
  const to = s('to') ? new Date(`${s('to')}T23:59:59.999+05:30`) : undefined
  res.json({ success: true, data: await stageReport(prisma, { operationId, from, to, moId: s('moId') }) })
})

/** GET /board?q=&show=open|all — every open job card, its route, and where its pieces are stage by stage. */
router.get('/board', requirePermission(MODULE, 'view'), async (req, res) => {
  const p = page(req)
  const out = await boardCards(prisma, {
    q: text(req.query.q),
    show: text(req.query.show),
    stage: text(req.query.stage),
    needs: text(req.query.needs),
    customerId: text(req.query.customerId),
    styleId: text(req.query.styleId),
    moId: text(req.query.moId),
    due: text(req.query.due),
    ...p,
  })
  res.json({ success: true, data: out.data, pagination: { ...p, total: out.total, pages: Math.ceil(out.total / p.limit) || 1 } })
})

router.get('/stage-tabs', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await stageTabs(prisma) })
})

/** GET /stage-sheets?operationId=|stage=&show=active|waiting|done|all — one stage's sheets. */
router.get('/stage-sheets', requirePermission(MODULE, 'view'), async (req, res) => {
  const stage = text(req.query.stage) as Stage | undefined
  const operationId = text(req.query.operationId)
  if (stage && !STAGES.includes(stage)) throw new AppError('That is not a stage', 400, 'NO_STAGE')
  if (!stage && !operationId) throw new AppError('Say which stage', 400, 'NO_STAGE')
  const p = page(req)
  const out = await stageSheets(prisma, { stage, q: text(req.query.q), show: text(req.query.show), operationId, ...p })
  res.json({ success: true, data: out.data, pagination: { ...p, total: out.total, pages: Math.ceil(out.total / p.limit) || 1 } })
})

/** GET /cutting-contractors — every cutting contractor named before, latest first, for the pick list. */
router.get('/cutting-contractors', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await cuttingContractors(prisma) })
})

/**
 * GET /bundles/scan?code= — a scanned bundle and where its pieces are (docs/16 R20–R22), for a
 * floor window to add it when it is where the window works, or refuse it with where it is (R21).
 */
router.get('/bundles/scan', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req, res) => {
  const code = text(req.query.code)
  if (!code) throw new AppError('Scan or type a bundle number.', 400, 'NO_CODE')
  let b = await bundleWhere(prisma, code)
  if (!b) {
    // Typed short, as the sticker prints it large (24 Dec 2026): MO0001-B001, or B001 within a window's order.
    const fits = await bundlesEndingWith(prisma, code, text(req.query.moId))
    if (fits.length === 1) b = await bundleWhere(prisma, fits[0].code)
    else if (fits.length > 1) return res.json({ success: true, data: null, matches: fits })
  }
  if (!b) throw new AppError(`${code.trim().toUpperCase()} is not a bundle sticker. Scan the bundle's own sticker.`, 404, 'NOT_A_BUNDLE')
  res.json({ success: true, data: b })
})

/**
 * GET /loss-reasons — why pieces can be damaged, rejected, short or written off (docs/16 §4.4),
 * from Masters → Loss Reasons, and whether a floor save must name one (once the master has any).
 * Read-only, names only: a contractor's own login reads it too, to record its own work.
 */
router.get(
  '/loss-reasons',
  (req: AuthRequest, res: Response, next: NextFunction) => (req.user?.contractorId ? next() : requirePermission(MODULE, 'view')(req, res, next)),
  async (req: AuthRequest, res) => {
    const [reasons, required] = await Promise.all([lossReasonsFor(prisma as unknown as Prisma.TransactionClient, 'PIECES'), reasonsRequired(prisma as unknown as Prisma.TransactionClient)])
    // Who pays, for the desks' Back from the unit window (what is charged and what goes on a debit note); a contractor's login gets names only.
    res.json({ success: true, data: reasons.map((r) => ({ id: r.id, name: r.name, ...(req.user?.contractorId ? {} : { paidBy: r.paidBy }) })), required })
  },
)

/**
 * GET /contractors?operationId= (or ?stepId=) — the Contractors master's people for one process, for
 * "Done by" and the floor windows' contractor pick (docs/16 R37). By step, also the routing's own
 * contractor for it (`planned`).
 */
/**
 * GET /employees — who can hand pieces over or count them in, from Masters → Employees (24 Dec 2026), for
 * the floor's windows: read with production's own permission, so the floor needs no Masters access.
 */
router.get('/employees', requirePermission(MODULE, 'view'), async (_req, res) => {
  const data = await prisma.employee.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
    select: { id: true, employeeCode: true, name: true, designation: true, department: { select: { name: true } } },
  })
  res.json({ success: true, data })
})

router.get('/contractors', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const stepId = text(req.query.stepId)
  const step = stepId ? await prisma.mOStep.findUnique({ where: { id: stepId }, select: { operationId: true, contractor: { select: { id: true, name: true } } } }) : null
  const operationId = text(req.query.operationId) ?? step?.operationId
  if (!operationId) throw new AppError('Say which process', 400, 'NO_PROCESS')
  const [data, process] = await Promise.all([contractorsFor(prisma, operationId), prisma.operation.findUnique({ where: { id: operationId }, select: { name: true } })])
  // Every other contractor in use too, after the process's own (24 Dec 2026, the owner: "pick another contractor
  // responsible for fusing"). Not to a contractor's own login: it sees only its own name.
  const others = req.user?.contractorId
    ? []
    : await prisma.contractor.findMany({ where: { isActive: true, id: { notIn: data.map((c) => c.id) } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
  res.json({ success: true, data, others, operationId, process: process?.name ?? null, planned: step?.contractor ?? null })
})

/**
 * GET /orders/:id/cutting-rolls?fabricItemId=&cutter= — the order's rolls that may be handed to a cutting
 * contractor with a lay: on the floor for it, counted in, of that fabric, with the cutting department or
 * that contractor (22 Dec 2026). Read only.
 */
router.get('/orders/:id/cutting-rolls', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await prisma.$transaction((tx) => rollsToGive(tx, req.params.id, { fabricItemId: text(req.query.fabricItemId), cutterName: text(req.query.cutter) }))
  res.json({ success: true, data })
})

/**
 * GET /cutting-issues/:id/rolls — the rolls handed over with an issue to a cutting contractor and still with
 * them, in the order given: the Receive cut window lists them without a second scan (23 Dec 2026). Read only.
 */
router.get('/cutting-issues/:id/rolls', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await prisma.$transaction((tx) => rollsOnIssue(tx, req.params.id))
  // The standard bundle quantity (Settings → Stickers and floor): the window splits the good pieces by it (24 Dec 2026).
  res.json({ success: true, data, standardBundle: await presetBundleQty(), smallLastBundle: await smallLastBundleQty(), overBomPct: await fabricOverBomPct() })
})

/** POST /orders/:id/cutting-issues — sizes issued to a cutting contractor, on the cutting sheet, with the rolls handed over. */
router.post('/orders/:id/cutting-issues', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = cutterIssueSchema.parse(req.body)
  // Replacing rejected pieces (Step 6): also Operations, the Store Manager and the admins (the owner, 24 Dec 2026).
  const issue = await prisma.$transaction((tx) => issueToCutter(tx, req.params.id, data, req.user!.id, { mayApprove: mayApprove(req), mayReplace: !!req.user?.superAdmin || mayReplaceCutRole(req.user?.role) }), T)
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'CuttingOrder', entityId: issue.id, after: issue })
  const rolls = issue.rollsGiven ? ` ${issue.rollsGiven} ${issue.rollsGiven === 1 ? 'roll' : 'rolls'} handed over.` : ''
  res.status(201).json({ success: true, message: `${issue.cutOrderNumber}: ${pcs(issue.plannedPieces)} pieces issued to ${issue.cutterName} for cutting.${rolls}`, data: issue })
})

/** POST /cutting/:id/receive — what came back cut from the contractor: tied into bundles, stickers to print. */
router.post('/cutting/:id/receive', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const issue = await prisma.cuttingOrder.findUnique({ where: { id: req.params.id }, select: { moId: true, fabricItemId: true } })
  if (!issue) throw new AppError('That issue to a cutting contractor was not found', 404, 'NOT_FOUND')
  const data = cuttingSchema.parse({ ...req.body, fabricItemId: req.body?.fabricItemId || issue.fabricItemId || '' })
  const cut = await prisma.$transaction((tx) => createCutting(tx, issue.moId, data, req.user!.id, { mayApprove: mayApprove(req), issueId: req.params.id }), T)
  const bundles = await prisma.productionBundle.count({ where: { cuttingOrderId: cut.id } })
  await writeAuditLog(req, { module: MODULE, action: cut.receiptOfId ? 'CREATE' : 'UPDATE', entityType: 'CuttingOrder', entityId: cut.id, after: cut })
  res.json({
    success: true,
    message: `${cut.cutOrderNumber}: ${pcs(cut.actualPieces)} pieces received from ${cut.cutterName ?? 'the contractor'}, tied into ${bundles} ${bundles === 1 ? 'bundle' : 'bundles'}. Print the stickers.${await stillWithCutter(prisma, cut)}`,
    data: { ...cut, bundles },
  })
})

/**
 * PATCH /cutting/:id/fabric — a received lay's fabric put right: given, used
 * and wasted, so what is left over with the contractor reads true. Only the
 * record changes; its pieces and bundles stay.
 */
router.patch('/cutting/:id/fabric', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = layFabricSchema.parse(req.body)
  const { before, after } = await prisma.$transaction((tx) => correctLayFabric(tx, req.params.id, data), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CuttingOrder', entityId: after.id, before, after })
  const left = after.fabricIssued == null ? null : Math.round((Number(after.fabricIssued) - Number(after.fabricUsed ?? 0) - Number(after.wastage ?? 0)) * 1000) / 1000
  const unit = after.fabricItem?.uom?.symbol ? ` ${after.fabricItem.uom.symbol}` : ''
  res.json({
    success: true,
    message: `${after.cutOrderNumber}: fabric saved${left == null ? '' : left > 0 ? ` — ${left}${unit} left over with ${after.cutterName ?? 'the contractor'}` : left < 0 ? ` — ${-left}${unit} more used than given` : ' — all of it accounted for'}.`,
    data: after,
  })
})

// ─── Prints: bundle stickers and the cutting document ─────────

/**
 * What each bundle's sticker says (GET /orders/:id/stickers?cutting=&line=&ids=a,b). A bundle made
 * from another by a size change at stitching names the bundle and size it was made from, and every
 * bundle says what it holds now beside what was tied into it. `cutting` gives the bundles cut in
 * that lay only, not those made from them later as another size (`line` and `ids` give those too).
 * An opening bundle (spec 2026-12-15 §7) says its order's old reference, "Opening" and its own old
 * reference. What was asked for and is no longer there — bundles or cut records removed with their
 * order by a take-back, opening bundles taken back — is counted in `missing`, never an error; an
 * order no longer there is said so in words. Exported for the checks that roll it back.
 */
export async function bundleStickers(db: Prisma.TransactionClient | typeof prisma, moId: string, q: { cutting?: string; line?: string; ids?: string }) {
  const moLineId = q.line
  const ids = (q.ids ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const cuts = (q.cutting ?? '').split(',').filter(Boolean)
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: { moNumber: true, openingRef: true, customer: { select: { name: true } }, so: { select: { soNumber: true, customerPORef: true, customer: { select: { name: true } } } } },
  })
  if (!mo) {
    throw new AppError('That production order is no longer there, so there is nothing to print: taking back an opening entry removes the order it made, with its bundles.', 404, 'NOT_FOUND')
  }
  const bundles = await db.productionBundle.findMany({
    where: {
      moId,
      // Several cuts at once, comma-separated: the colours of a lay laid together (docs/16 §23).
      ...(cuts.length ? { cuttingOrderId: { in: cuts }, parentId: null } : {}),
      ...(moLineId ? { moLineId } : {}),
      ...(ids.length ? { id: { in: ids } } : {}),
    },
    orderBy: { bundleNo: 'asc' },
    select: {
      id: true,
      code: true,
      bundleNo: true,
      qty: true,
      sizeId: true,
      size: { select: { code: true } },
      parent: { select: { code: true, bundleNo: true, size: { select: { code: true } } } },
      // Split from it (Step 8): printed on its sticker, so the old and new stickers name each other.
      children: { where: { splitAtStepId: { not: null } }, select: { code: true }, orderBy: { bundleNo: 'asc' } },
      sizeChangeIn: { select: { undoneAt: true } },
      moLine: { select: { color: true, style: { select: { code: true, name: true } } } },
      // An opening cut record ties opening pieces to the order: the sticker says "Opening" and the date.
      cuttingOrder: { select: { cutOrderNumber: true, cutDate: true, lotNo: true, status: true, isOpening: true, madeOutside: true } },
      // The batch or bundle reference the opening row came with.
      oldRef: true,
      // Its plies across the lay, and how often its sticker has been printed (docs/16 R13, R19).
      plyFrom: true,
      plyTo: true,
      printCount: true,
    },
  })
  // The rolls its plies came from, on a lay recorded roll by roll (docs/16 R13).
  const plyLinks = bundles.length
    ? await db.traceLink.findMany({ where: { eventType: 'PLY', reversedAt: null, childCode: { in: bundles.map((b) => b.code) } }, select: { parentCode: true, childCode: true, qty: true }, orderBy: { parentCode: 'asc' } })
    : []
  const rollsOf = new Map<string, Array<{ code: string; plies: number }>>()
  for (const l of plyLinks) rollsOf.set(l.childCode, [...(rollsOf.get(l.childCode) ?? []), { code: l.parentCode, plies: Number(l.qty) }])
  // What each bundle holds now: the sum of its entries anywhere on the floor (a balance is never
  // stored), leaving out pieces packed into finished goods or written off — those have left it.
  // Pieces short, damaged or set aside still count: they wait for a decision against the bundle.
  // A bundle with no entries at all holds what was tied into it.
  const gone = new Set<string>(['PACKED', 'PACKED_B', 'SCRAPPED'])
  const held = bundles.length
    ? await db.wipEntry.groupBy({ by: ['bundleId', 'bucket', 'sizeId'], where: { bundleId: { in: bundles.map((b) => b.id) } }, _sum: { qty: true } })
    : []
  const now = new Map<string, number>()
  // And size by size (since 12 Nov 2026 a bundle can hold pieces made as another size in it).
  const nowBySize = new Map<string, Map<string | null, number>>()
  for (const r of held) {
    const q = gone.has(r.bucket) ? 0 : (r._sum.qty ?? 0)
    now.set(r.bundleId, (now.get(r.bundleId) ?? 0) + q)
    const at = nowBySize.get(r.bundleId) ?? new Map<string | null, number>()
    at.set(r.sizeId, (at.get(r.sizeId) ?? 0) + q)
    nowBySize.set(r.bundleId, at)
  }
  const sizeIds = [...new Set([...nowBySize.values()].flatMap((m) => [...m.keys()]).filter((x): x is string => !!x))]
  const codeOfSize = new Map((sizeIds.length ? await db.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true } }) : []).map((z) => [z.id, z.code]))
  // A bundle's sticker size: the size it was cut in — or, every piece of it now made as one other size,
  // that size ("cut as" the old one). Holding both, it says how many were made as which.
  const sizesOf = (b: (typeof bundles)[number]) => {
    const at = [...(nowBySize.get(b.id)?.entries() ?? [])].filter(([, q]) => q > 0)
    const others = at.filter(([z]) => z && z !== b.sizeId).map(([z, q]) => ({ size: codeOfSize.get(z!) ?? '', qty: q }))
    const cutLeft = at.find(([z]) => z === b.sizeId)?.[1] ?? 0
    if (others.length === 1 && !cutLeft) return { size: { code: others[0].size }, cutAs: b.size?.code ?? null, madeAs: [] }
    return { size: b.size, cutAs: null, madeAs: others }
  }
  // Opening bundles taken back: their pieces are off the floor, so no sticker (spec §9). Taken back means
  // placed by an OPENING that is now undone, with none still standing — not merely "on an opening cut":
  // a bundle split off an opening bundle, or made when the washer mixed them, carries its opening cut
  // but was never placed (SPLIT, REGROUP), and prints like any other.
  const opened = bundles.filter((b) => b.cuttingOrder.isOpening).map((b) => b.id)
  const placings = opened.length
    ? await db.wipEntry.findMany({ where: { bundleId: { in: opened }, eventType: 'OPENING', qty: { gt: 0 } }, select: { bundleId: true, event: { select: { reversedAt: true } } } })
    : []
  const standing = new Set(placings.filter((p) => !p.event.reversedAt).map((p) => p.bundleId))
  const takenBack = new Set(placings.filter((p) => p.event.reversedAt && !standing.has(p.bundleId)).map((p) => p.bundleId))
  // Asked for, and no longer there: removed with their order's take-back, or never this order's.
  const found = new Set(bundles.map((b) => b.id))
  const cutsThere = cuts.length ? new Set((await db.cuttingOrder.findMany({ where: { id: { in: cuts }, moId }, select: { id: true } })).map((c) => c.id)) : new Set<string>()
  const company = await db.company.findFirst({ select: { name: true, stickerLinkAddress: true } })
  return {
    company: company?.name ?? '',
    // Where the QR points (docs/16 R19, R28): <address>/s/<code>; empty, the bare code.
    linkAddress: stickerAddress(company?.stickerLinkAddress),
    mo,
    missing: { bundles: ids.filter((id) => !found.has(id)).length, cuttings: cuts.filter((id) => !cutsThere.has(id)).length, takenBack: takenBack.size },
    bundles: bundles
      .filter((b) => !takenBack.has(b.id))
      .map((b) => ({
        id: b.id,
        code: b.code,
        bundleNo: b.bundleNo,
        qty: b.qty,
        now: now.get(b.id) ?? b.qty,
        ...sizesOf(b),
        parent: b.parent,
        undone: !!b.sizeChangeIn?.undoneAt,
        moLine: b.moLine,
        cuttingOrder: b.cuttingOrder,
        oldRef: b.oldRef,
        plyFrom: b.plyFrom,
        plyTo: b.plyTo,
        rolls: rollsOf.get(b.code) ?? [],
        printCount: b.printCount,
      }))
      // Not a cancelled lay's, and not a bundle of a size change since undone that holds nothing.
      .filter((b) => b.cuttingOrder.status !== 'CANCELLED' && !(b.undone && b.now === 0)),
  }
}

/** GET /orders/:id/stickers?cutting=&line=&ids=a,b — what each bundle's sticker says (bundleStickers). */
router.get('/orders/:id/stickers', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req, res) => {
  res.json({ success: true, data: await bundleStickers(prisma, req.params.id, { cutting: text(req.query.cutting), line: text(req.query.line), ids: String(req.query.ids ?? '') }) })
})

/**
 * POST /bundles/printed — bundle stickers sent to the printer (docs/16 R19).
 * The count goes up; a sticker printed before is a reprint under the same
 * code, and each reprint is in the audit log.
 */
router.post('/bundles/printed', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const { ids } = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) }).parse(req.body)
  const before = await prisma.productionBundle.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, printCount: true } })
  await prisma.productionBundle.updateMany({ where: { id: { in: ids } }, data: { printCount: { increment: 1 }, lastPrintedAt: new Date() } })
  for (const b of before.filter((x) => x.printCount > 0)) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProductionBundle', entityId: b.id, before: { printCount: b.printCount }, after: { reprinted: b.code, printCount: b.printCount + 1 } })
  }
  res.json({ success: true, reprinted: before.filter((x) => x.printCount > 0).map((x) => x.code) })
})

/**
 * POST /bundles/confirm — a bundle's sticker confirmed by a scan once stuck on (Step 1, 24 Dec 2026): only a
 * confirmed bundle is sent on. The window takes a scanner or the camera only, never typing. A sticker of another
 * order (when the window says which), a cancelled bundle and a code that is no bundle are refused in so many words;
 * one confirmed already changes nothing.
 */
router.post('/bundles/confirm', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  // why: confirmed without a scan (26 Dec 2026, the owner), with the reason; kept in the history below.
  const d = z.object({ code: z.string().trim().min(1).max(300), moId: z.string().min(1).optional(), why: z.string().trim().min(3, 'Say why it is confirmed without a scan').max(200).optional() }).parse(req.body)
  const out = await prisma.$transaction((tx) => confirmSticker(tx, d, req.user!.id))
  const how = out.bundle.confirmedHow === 'MANUAL' ? 'MANUAL' : 'SCANNED'
  if (!out.already) await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ProductionBundle', entityId: out.bundle.id, after: { stickerConfirmed: out.bundle.code, how, ...(how === 'MANUAL' ? { why: d.why } : {}) } })
  res.json({
    success: true,
    message: out.already ? 'Already confirmed.' : how === 'MANUAL' ? `${shortBundleNo(out.bundle.code)} confirmed without scan.` : `${shortBundleNo(out.bundle.code)} confirmed.`,
    data: { id: out.bundle.id, code: out.bundle.code, size: out.bundle.size?.code ?? null, qty: out.bundle.qty, confirmedAt: out.bundle.confirmedAt, confirmedHow: out.bundle.confirmedHow, already: out.already },
  })
})

/** GET /cutting/:id/print — the cutting document: the lay, sizes planned and cut, the bundles, and any made from them later as another size. */
router.get('/cutting/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const cut = await prisma.cuttingOrder.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      cutOrderNumber: true,
      cutDate: true,
      status: true,
      fabricIssued: true,
      fabricUsed: true,
      wastage: true,
      noOfLayers: true,
      lotNo: true,
      ratio: true,
      cutterName: true,
      bundleSize: true,
      sizeBreakup: true,
      plannedBreakup: true,
      actualPieces: true,
      notes: true,
      createdAt: true,
      createdBy: { select: { name: true } },
      // With the fabric's own design and colour, printed beside the garment's.
      fabricItem: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
      moLine: { select: { color: true, totalQty: true, style: { select: { code: true, name: true } }, sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } } } },
      mo: {
        select: {
          id: true,
          moNumber: true,
          totalPlannedQty: true,
          so: { select: { soNumber: true, customerPORef: true, customer: { select: { name: true } } } },
          customer: { select: { name: true } },
        },
      },
      bundles: {
        orderBy: { bundleNo: 'asc' },
        select: {
          id: true,
          code: true,
          bundleNo: true,
          qty: true,
          size: { select: { code: true } },
          parentId: true,
          sizeChangeIn: {
            select: { qty: true, undoneAt: true, step: { select: { name: true } }, fromBundle: { select: { bundleNo: true } }, fromSize: { select: { code: true } }, toSize: { select: { code: true } } },
          },
        },
      },
    },
  })
  if (!cut) throw new AppError('Cutting not found', 404, 'NOT_FOUND')
  // A bundle made later from one of this lay's, as another size at stitching, carries the lay too
  // (every piece traces back to where it was cut) but was not cut here: the document lists only the
  // bundles tied at cutting, and names the others in a note under them. Undone ones are left out.
  const bundles = cut.bundles.filter((b) => !b.parentId).map((b) => ({ id: b.id, code: b.code, bundleNo: b.bundleNo, qty: b.qty, size: b.size }))
  const madeAsOtherSize = cut.bundles.flatMap((b) =>
    b.parentId && b.sizeChangeIn && !b.sizeChangeIn.undoneAt
      ? [
          {
            id: b.id,
            bundleNo: b.bundleNo,
            size: b.sizeChangeIn.toSize.code,
            qty: b.sizeChangeIn.qty,
            fromBundleNo: b.sizeChangeIn.fromBundle.bundleNo,
            fromSize: b.sizeChangeIn.fromSize.code,
            step: b.sizeChangeIn.step.name,
          },
        ]
      : [],
  )
  // Where its bundles are now: what has gone on to the next step.
  const held = await balancesOf(prisma, cut.mo.id)
  const ids = new Set(bundles.map((b) => b.id))
  const atCutting = held.filter((r) => ids.has(r.bundleId) && r.bucket === 'DONE')
  const steps = await prisma.mOStep.findMany({ where: { moId: cut.mo.id, kind: 'CUTTING' }, select: { id: true } })
  const cuttingStepIds = new Set(steps.map((s) => s.id))
  const waiting = atCutting.filter((r) => cuttingStepIds.has(r.stepId)).reduce((s, r) => s + r.qty, 0)
  res.json({
    success: true,
    data: { ...(await getPrintHeader('CUT')), brand: await orderBrand(prisma, { moId: cut.mo.id }), cutting: { ...cut, bundles }, madeAsOtherSize, waitingAtCutting: waiting },
  })
})

export default router
