import { Router } from 'express'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { requirePermission, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { assertNotSavedAlready, onceFor, requestIdOf } from '../lib/onceFor'
import { getPrintHeader } from '../lib/printData'
import { dryRun } from '../lib/dryRun'
import { autoStickers } from '../services/stickers.service'
import { pendingFor, receiveBack, receiveBackSchema, receiveOf, unnumbered } from '../services/jobWork/receive.service'
import { cancelInspection, cancelInspectionSchema, inspect, inspectSchema, reworkHeld, reworkSchema, sendForRework, toInspect } from '../services/jobWork/inspect.service'
import { lossReasonsFor } from '../services/jobWork/lossReasons'

/**
 * Receive back, inspection and rework (docs/15 Phase 3):
 * /api/inventory/job-work/receipts. Mounted ahead of the inventory router, so
 * "receipts" is never read as a challan's id. A save sent twice (a double
 * click, a retry) is done once (D11, E26).
 */
const router = Router()
const MODULE = 'inventory'
const run = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn, { timeout: 120_000, maxWait: 20_000 })
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** GET /pending?jobWorkerId= — what is still out with them, by order line, for Receive back. */
router.get('/pending', requirePermission(MODULE, 'view'), async (req, res) => {
  const jobWorkerId = z.string().min(1, 'Pick the job worker').parse(req.query.jobWorkerId)
  res.json({ success: true, data: await run((tx) => pendingFor(tx, jobWorkerId)) })
})

/** GET /to-inspect?jobWorkerId= — what waits for inspection; and what is held for rework. */
router.get('/to-inspect', requirePermission(MODULE, 'view'), async (req, res) => {
  const jobWorkerId = text(req.query.jobWorkerId)
  const [lines, rework] = await run(async (tx) => [await toInspect(tx, { jobWorkerId }), await reworkHeld(tx, { jobWorkerId })] as const)
  res.json({ success: true, data: { lines, rework } })
})

/**
 * GET /loss-reasons?kind=FABRIC|PIECES — the reasons an inspection or a Receive
 * back may pick for rejected or damaged pieces, and who pays for each. Read-only:
 * Masters → Loss Reasons keeps them; a storekeeper need not see the masters to pick one.
 */
router.get('/loss-reasons', requirePermission(MODULE, 'view'), async (req, res) => {
  const kind = z.enum(['FABRIC', 'PIECES']).optional().parse(text(req.query.kind) ?? undefined)
  res.json({ success: true, data: await run((tx) => lossReasonsFor(tx, kind)) })
})

/** GET /receive/:number — one Receive back, by its receive number or any of its receipts' (one look-up). */
router.get('/receive/:number', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await run((tx) => receiveOf(tx, req.params.number)) })
})

/** GET /receive/:number/print — the receipts of one Receive back on one sheet. */
router.get('/receive/:number/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const receive = await run((tx) => receiveOf(tx, req.params.number))
  const header = await getPrintHeader('JWB')
  res.json({ success: true, data: { ...header, receive } })
})

/**
 * POST /preview — what Receive back will print, before it is saved (16 Dec
 * 2026, preview before save): the form's own save runs and is rolled back
 * (lib/dryRun), so nothing is kept — no receipt, no stock in, no charge, no
 * number — and no stickers are made. What the save would refuse is refused
 * here, before the preview.
 */
router.post('/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = receiveBackSchema.parse(req.body)
  await assertNotSavedAlready(req.body, 'JOB_WORK_RECEIVE_BACK')
  const receive = await dryRun(async (tx) => receiveOf(tx, (await receiveBack(tx, data, req.user?.id ?? null)).receiveNumber), 120_000)
  const header = await getPrintHeader('JWB')
  res.json({ success: true, data: { ...header, receive: unnumbered(receive) } })
})

/** POST / — Receive back: one receipt per challan settled, all under one receive number. */
router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = receiveBackSchema.parse(req.body)
  const userId = req.user?.id ?? null
  const { result, repeat } = await run((tx) =>
    onceFor(tx, requestIdOf(req.body), 'JOB_WORK_RECEIVE_BACK', userId, async () => {
      const r = await receiveBack(tx, data, userId)
      return { ...r, receipts: r.receipts.map((x) => ({ ...x })) } as unknown as Prisma.InputJsonValue
    }),
  )
  const r = result as unknown as Awaited<ReturnType<typeof receiveBack>>
  if (!repeat) {
    for (const x of r.receipts) {
      await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'JobWorkReturn', entityId: x.id, after: { ...x, receiveNumber: r.receiveNumber, jobWorkerId: data.jobWorkerId, flags: r.flags } })
      // By sticker, only what came back by quantity is stickered by the usual rule (docs/15 §24 B4).
      if (!x.byRolls) await autoStickers({ sourceType: 'JOB_WORK_RETURN', sourceId: x.id }, userId)
      else if (x.autoLines.length) await autoStickers({ sourceType: 'JOB_WORK_RETURN', sourceId: x.id, lines: x.autoLines }, userId)
    }
  }
  const numbers = r.receipts.map((x) => x.returnNumber).join(', ')
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      `${r.receiveNumber} saved (${r.receipts.length === 1 ? `receipt ${numbers}` : `receipts ${numbers}, one for each challan`}): what came back from ${r.jobWorker} is in.` +
      (r.toInspect ? ' It waits to be inspected ("To inspect") before it can be used.' : '') +
      (r.flags.length ? ` ${r.flags.join('. ')}.` : '') +
      (repeat ? ' (That was the same request again: nothing more was saved.)' : ''),
    data: r,
    repeat,
  })
})

/** POST /inspections — inspect some or all of a receipt's lines. */
router.post('/inspections', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = inspectSchema.parse(req.body)
  const userId = req.user!.id
  const { result, repeat } = await run((tx) =>
    onceFor(tx, requestIdOf(req.body), 'JOB_WORK_INSPECTION', userId, async () => (await inspect(tx, data, userId)) as unknown as Prisma.InputJsonValue),
  )
  const q = result as unknown as Awaited<ReturnType<typeof inspect>>
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'JobWorkInspection', entityId: q.id, after: { ...q, lines: data.lines } })
  const sum = (k: 'passedQty' | 'reworkQty' | 'rejectedQty' | 'damagedQty' | 'bGradeQty') => data.lines.reduce((t, l) => t + (l[k] ?? 0), 0)
  const said = [
    sum('passedQty') && `${sum('passedQty')} passed`,
    sum('reworkQty') && `${sum('reworkQty')} for rework`,
    sum('rejectedQty') && `${sum('rejectedQty')} rejected`,
    sum('bGradeQty') && `${sum('bGradeQty')} B-grade`,
    sum('damagedQty') && `${sum('damagedQty')} damaged, to ${q.scrapStore ?? 'the scrap store'}`,
  ].filter(Boolean)
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${q.inspectionNumber} saved on ${q.returnNumber}: ${said.join(', ')}.${repeat ? ' (That was the same request again: nothing more was saved.)' : ''}`,
    data: q,
    repeat,
  })
})

/** PATCH /inspections/:id/cancel — with a reason; its goods go back into the hold. */
router.patch('/inspections/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = cancelInspectionSchema.parse(req.body ?? {})
  const q = await run((tx) => cancelInspection(tx, req.params.id, reason, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkInspection', entityId: q.id, after: { cancelled: true, reason } })
  res.json({ success: true, message: `${q.inspectionNumber} cancelled: what it inspected waits to be inspected again.`, data: q })
})

/** POST /:returnId/rework — Send back for rework: a REWORK challan from the hold. */
router.post('/:returnId/rework', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = reworkSchema.parse(req.body)
  const userId = req.user!.id
  const { result, repeat } = await run((tx) =>
    onceFor(tx, requestIdOf(req.body), 'JOB_WORK_REWORK', userId, async () => (await sendForRework(tx, req.params.returnId, data, { id: userId })) as unknown as Prisma.InputJsonValue),
  )
  const c = result as unknown as Awaited<ReturnType<typeof sendForRework>>
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'JobWorkChallan', entityId: c.id, after: { ...c, reworkOf: req.params.returnId } })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      `${c.challanNumber} saved: the rework goes back to the job worker, with no new charge.` +
      (c.eWayRequired && !c.eWayBillNo ? ` E-way bill needed — ${c.eWayReason.replace(/^Needed: /, '')}. Add its number before the goods leave.` : '') +
      (repeat ? ' (That was the same request again: nothing more was saved.)' : ''),
    data: c,
    repeat,
  })
})

export default router
