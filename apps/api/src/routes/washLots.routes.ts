import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { stickerAddressHere } from '../services/sticker/resolve'
import {
  cancelWashLot,
  closeSchema,
  closeWashLot,
  lotWithBundles,
  markWashed,
  splitBundle,
  splitSchema,
  startSchema,
  startWashLot,
  undoClose,
  undoSplit,
} from '../services/sticker/washLot.service'

/*
 * Wash lots and bundle splits (docs/16 R24–R26, Phase 5), under /api/production.
 * Start and close: production create. Undo a close, cancel a lot: production
 * edit. A split needs a production manager (production approve). Every write
 * is audited.
 */

const router = Router()
const MODULE = 'production'
const T = { timeout: 60_000, maxWait: 20_000 }
const reasonSchema = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words').max(500) })
const mayApprove = (req: AuthRequest) => userCan(req.user, MODULE, 'approve')
const pcs = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'piece' : 'pieces'}`

/** POST /orders/:id/wash-lots — start a lot with the scanned bundles (R25). */
router.post('/orders/:id/wash-lots', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = startSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => startWashLot(tx, req.params.id, data, req.user!.id), T)
  if (out.duplicate) return res.json({ success: true, message: 'That was already saved.', data: out.lot })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'WashLot', entityId: out.lot.id, after: { ...data, code: out.lot.code } })
  res.status(201).json({ success: true, message: `${out.lot.code} started: ${out.bundles} ${out.bundles === 1 ? 'bundle' : 'bundles'}, ${pcs(out.pieces ?? 0)}.`, data: out.lot })
})

/** POST /wash-lots/:id/washed — out of the machine, waiting to be counted out. */
router.post('/wash-lots/:id/washed', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const lot = await prisma.$transaction((tx) => markWashed(tx, req.params.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WashLot', entityId: lot.id, after: { status: lot.status } })
  res.json({ success: true, message: `${lot.code} washed.`, data: lot })
})

/** POST /wash-lots/:id/close — every piece accounted for, bundle by bundle or, when mixed, size by size (R26). */
router.post('/wash-lots/:id/close', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = closeSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => closeWashLot(tx, req.params.id, data, req.user!.id), T)
  if (out.duplicate) return res.json({ success: true, message: 'That was already saved.', data: out.lot })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WashLot', entityId: out.lot.id, after: { closed: data, made: out.made } })
  const t = out.totals!
  const parts = [`${pcs(t.out)} out`, t.damaged && `${t.damaged} damaged`, t.rejected && `${t.rejected} rejected`, t.short && `${t.short} short`].filter(Boolean).join(', ')
  res.json({
    success: true,
    message: `${out.lot.code} closed: ${parts}.${out.made.length ? ` Re-bundled into ${out.made.join(', ')}: print their stickers.` : ''}`,
    data: { ...out.lot, made: out.made, madeIds: out.madeIds },
  })
})

/** POST /wash-lots/:id/undo-close — the close taken back while its pieces are still where it put them. */
router.post('/wash-lots/:id/undo-close', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const lot = await prisma.$transaction((tx) => undoClose(tx, req.params.id, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WashLot', entityId: lot.id, after: { closeUndone: reason } })
  res.json({ success: true, message: `${lot.code}'s close undone: it can be counted out again.`, data: lot })
})

/** POST /wash-lots/:id/cancel — a lot not closed; its bundles are free for another. */
router.post('/wash-lots/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const lot = await prisma.$transaction((tx) => cancelWashLot(tx, req.params.id, reason), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WashLot', entityId: lot.id, after: { cancelled: reason } })
  res.json({ success: true, message: `${lot.code} cancelled.`, data: lot })
})

/** GET /wash-lots/print?ids=a,b — what each lot's tag says: code, order, bundles in, recipe, and its sticker link. */
router.get('/wash-lots/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = String(req.query.ids ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!ids.length) throw new AppError('Say which wash lots to print.', 400, 'NOTHING_TO_PRINT')
  const lots = await prisma.$transaction(async (tx) => Promise.all(ids.slice(0, 100).map((id) => lotWithBundles(tx, id))))
  // The QR carries the sticker link once Settings → Company has its address (R28); the page builds it, as for bundles.
  const company = await prisma.company.findFirst({ select: { name: true, stickerLinkAddress: true } })
  res.json({
    success: true,
    data: {
      company: company?.name ?? '',
      linkAddress: stickerAddressHere(company?.stickerLinkAddress),
      lots: lots.map(({ lot, bundles }) => ({
        id: lot.id,
        code: lot.code,
        moNumber: lot.mo.moNumber,
        step: lot.step.name,
        unit: lot.vendor?.name ?? null,
        recipe: lot.recipe,
        startedAt: lot.startedAt,
        bundles: bundles.map((b) => ({ code: b.code, in: b.in })),
        pieces: bundles.reduce((s, b) => s + b.in, 0),
        printCount: lot.printCount,
      })),
    },
  })
})

/** POST /wash-lots/printed — tags sent to the printer; a reprint keeps the code and is audited. */
router.post('/wash-lots/printed', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const { ids } = z.object({ ids: z.array(z.string().min(1)).min(1).max(100) }).parse(req.body)
  const before = await prisma.washLot.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, printCount: true } })
  await prisma.washLot.updateMany({ where: { id: { in: ids } }, data: { printCount: { increment: 1 }, lastPrintedAt: new Date() } })
  for (const l of before.filter((x) => x.printCount > 0)) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WashLot', entityId: l.id, before: { printCount: l.printCount }, after: { reprinted: l.code, printCount: l.printCount + 1 } })
  }
  res.json({ success: true, reprinted: before.filter((x) => x.printCount > 0).map((x) => x.code) })
})

/** GET /wash-lots/:id — a lot, its bundles and what each holds in the wash now. */
router.get('/wash-lots/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const { lot, bundles } = await prisma.$transaction((tx) => lotWithBundles(tx, req.params.id))
  res.json({ success: true, data: { ...lot, bundles: bundles.map((b) => ({ id: b.id, code: b.code, moLineId: b.moLineId, sizeId: b.sizeId, in: b.in, now: b.now })) } })
})

/** POST /bundles/:id/split — part of a bundle goes ahead (R24): a production manager only. */
router.post('/bundles/:id/split', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = splitSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => splitBundle(tx, req.params.id, data, { userId: req.user!.id, mayApprove: mayApprove(req) }), T)
  if (out.duplicate) return res.json({ success: true, message: 'That was already saved.' })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'ProductionBundle', entityId: out.bundle!.id, after: { splitFrom: out.from, ...data } })
  res.status(201).json({ success: true, message: `${pcs(out.bundle!.qty)} of ${out.from} go ahead as ${out.bundle!.code}: print its sticker.`, data: out.bundle })
})

/** POST /splits/:eventId/undo — a split taken back while its pieces are still where it put them. */
router.post('/splits/:eventId/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  await prisma.$transaction((tx) => undoSplit(tx, req.params.eventId, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'WipEvent', entityId: req.params.eventId, after: { splitUndone: reason } })
  res.json({ success: true, message: 'Split undone: the pieces are back in their bundle.' })
})

export default router
