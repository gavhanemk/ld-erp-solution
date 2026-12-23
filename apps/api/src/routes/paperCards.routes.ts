import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { getPrintHeader } from '../lib/printData'
import { MAX_FILE_BYTES, signedDownloadUrl, signedUploadUrl, statObject, storagePathFor } from '../lib/storage'
import {
  approveEntry,
  cardCode,
  cardEntries,
  cardEntrySchema,
  cardPrintData,
  cardView,
  enterCard,
  laySheetData,
  planEntry,
  planSummary,
  printCard,
  printCardSchema,
  recut,
  recutOptions,
  recutSchema,
  undoRecut,
  undoRecutSchema,
  undoEntry,
} from '../services/sticker/paperCards.service'

/*
 * Paper cards and office entry (docs/16 §22, Phase 8), under /api/production/cards.
 * Reading a card and its prints: production view. Printing a card (a new
 * version, which voids the one before), entering one, a recut: production
 * create. Taking an entry back: production edit. Approving a late entry needs a
 * production manager (production approve). Every write is audited.
 */

const router = Router()
const MODULE = 'production'
const T = { timeout: 60_000, maxWait: 20_000 }
const mayApprove = (req: AuthRequest) => userCan(req.user, MODULE, 'approve')
const pcs = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'piece' : 'pieces'}`
const kindOf = (raw: unknown) => (String(raw ?? '').toUpperCase() === 'ALTERATION' ? 'ALTERATION' : 'WORK')

/** GET /cards/view?code= — a card as the paper has it, for entering it: rows, locks, reasons, fields. */
router.get('/cards/view', requirePermission(MODULE, 'view'), async (req, res) => {
  const code = z.string().trim().min(1, 'Scan the card or type its number').parse(req.query.code)
  res.json({ success: true, data: await cardView(prisma, code) })
})

/** POST /cards/:transferId/print — a new print of a work card or an alteration card (a reprint says why). */
router.post('/cards/:transferId/print', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = printCardSchema.parse(req.body ?? {})
  const card = await prisma.$transaction((tx) => printCard(tx, req.params.transferId, data, req.user!.id), T)
  const t = await prisma.processTransfer.findUniqueOrThrow({ where: { id: card.transferId }, select: { transferNumber: true } })
  await writeAuditLog(req, { module: MODULE, action: card.version > 1 ? 'UPDATE' : 'CREATE', entityType: 'FloorCard', entityId: card.id, after: { ...card, reason: data.reason ?? null } })
  res.status(201).json({
    success: true,
    message: card.version > 1 ? `${t.transferNumber}: duplicate ${card.version} printed. The one before is refused from now on.` : `${t.transferNumber}: card printed.`,
    data: { id: card.id, version: card.version, kind: card.kind, code: cardCode(t.transferNumber, card.kind, card.version) },
  })
})

/** GET /cards/:transferId/print-data?kind=&version= — what the card print shows. */
router.get('/cards/:transferId/print-data', requirePermission(MODULE, 'view'), async (req, res) => {
  const kind = kindOf(req.query.kind)
  const version = z.coerce.number().int().min(1).parse(req.query.version)
  const header = await getPrintHeader('PTC')
  res.json({ success: true, data: { ...header, ...(await cardPrintData(prisma, req.params.transferId, kind, version)) } })
})

/** POST /cards/preview — what an entry would record, bundle by bundle (the split by size, P3), before it is saved. */
router.post('/cards/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = cardEntrySchema.parse(req.body)
  // Read under the order's lock, then let go: a preview writes nothing.
  const out = await prisma.$transaction(async (tx) => planSummary(await planEntry(tx, data)), T)
  res.json({ success: true, data: out })
})

/** POST /cards/enter — a paper card entered (docs/16 §22). */
router.post('/cards/enter', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = cardEntrySchema.parse(req.body)
  const out = await prisma.$transaction((tx) => enterCard(tx, data, { userId: req.user!.id, mayApprove: mayApprove(req) }), T)
  if (out.duplicate || !out.plan) return res.json({ success: true, message: 'That card entry was already saved.', data: { id: out.entry.id, status: out.entry.status } })
  const p = out.plan
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'CardEntry', entityId: out.entry.id, after: { ...data, status: out.entry.status } })
  const sum = (k: 'inQty' | 'done' | 'alter' | 'damaged' | 'short' | 'diffShort') => p.lines.reduce((s, l) => s + l[k], 0)
  const parts = [
    sum('inQty') ? `${pcs(sum('inQty'))} counted in` : null,
    sum('done') ? `${sum('done')} ${p.kind === 'ALTERATION' ? 'put right' : 'done'}` : null,
    sum('alter') ? `${sum('alter')} back for alteration` : null,
    sum('damaged') ? `${sum('damaged')} damaged` : null,
    sum('short') + sum('diffShort') ? `${sum('short') + sum('diffShort')} short` : null,
  ].filter(Boolean)
  const code = cardCode(p.t.transferNumber, p.kind, p.card.version)
  const excess = p.excess.length ? ` ${p.excess.map((x) => `${x.qty} over on ${x.code}`).join(', ')}: held as excess, not added — probably pieces from another card.` : ''
  res.status(201).json({
    success: true,
    message:
      out.entry.status === 'PENDING'
        ? `${code}: entered, but it is more than ${p.lateDays} days after the work date, so it waits for a production manager's approval before it counts.${excess}`
        : `${code}: ${parts.join(', ') || 'entered'}.${excess}`,
    data: { id: out.entry.id, status: out.entry.status, summary: planSummary(p) },
  })
})

/** GET /cards/entries?status= — card entries: those waiting for approval, or the latest. */
router.get('/cards/entries', requirePermission(MODULE, 'view'), async (req, res) => {
  const status = z.enum(['PENDING', 'POSTED', 'UNDONE']).nullish().parse(req.query.status || null)
  res.json({ success: true, data: await cardEntries(prisma, { status, take: Number(req.query.take) || 50 }) })
})

/** POST /cards/entries/:id/approve — a late entry approved (P7). */
router.post('/cards/entries/:id/approve', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const entry = await prisma.$transaction((tx) => approveEntry(tx, req.params.id, { userId: req.user!.id, mayApprove: mayApprove(req) }), T)
  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'CardEntry', entityId: entry.id, after: { status: entry.status } })
  res.json({ success: true, message: 'Approved: the card entry now counts.', data: entry })
})

/** POST /cards/entries/:id/undo — a card entered by mistake taken back (P19). */
router.post('/cards/entries/:id/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words').max(500) }).parse(req.body)
  const entry = await prisma.$transaction((tx) => undoEntry(tx, req.params.id, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CardEntry', entityId: entry.id, after: { status: entry.status, reason } })
  res.json({ success: true, message: 'Card entry taken back.', data: entry })
})

/** POST /cards/:transferId/photo-url — where to put a photo of the filled card. */
router.post('/cards/:transferId/photo-url', requirePermission(MODULE, 'create'), async (req, res) => {
  const { fileName } = z
    .object({
      fileName: z.string().min(1, 'The photo needs a name').max(255),
      sizeBytes: z.number().int().positive('That file is empty').max(MAX_FILE_BYTES, `Photos have to be ${MAX_FILE_BYTES / 1024 / 1024}MB or smaller`),
    })
    .parse(req.body)
  const t = await prisma.processTransfer.findUnique({ where: { id: req.params.transferId }, select: { id: true } })
  if (!t) throw new AppError('Card not found', 404, 'NOT_FOUND')
  const path = storagePathFor('floor-cards', t.id, fileName)
  const { uploadUrl } = await signedUploadUrl(path)
  res.json({ success: true, data: { uploadUrl, storagePath: path, fileName } })
})

/** GET /cards/entries/:id/photo — the photo of a card entered. */
router.get('/cards/entries/:id/photo', requirePermission(MODULE, 'view'), async (req, res) => {
  const e = await prisma.cardEntry.findUnique({ where: { id: req.params.id }, select: { photoPath: true } })
  if (!e?.photoPath) throw new AppError('No photo was attached to that card entry.', 404, 'NOT_FOUND')
  await statObject(e.photoPath)
  res.json({ success: true, data: { url: await signedDownloadUrl(e.photoPath) } })
})

/** GET /cards/recut-options?code= — a bundle and the steps where it has damaged pieces, for a recut. */
router.get('/cards/recut-options', requirePermission(MODULE, 'view'), async (req, res) => {
  const code = z.string().trim().min(1, 'Scan the bundle').parse(req.query.code)
  res.json({ success: true, data: await recutOptions(prisma, code) })
})

/** POST /cards/recut — a damaged panel cut again from a same-shade end-bit (P12). */
router.post('/cards/recut', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = recutSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => recut(tx, data, req.user!.id), T)
  if (out.duplicate) return res.json({ success: true, message: 'That recut was already saved.' })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'WipEvent', entityId: out.event.id, after: { ...data, sameRoll: out.sameRoll } })
  res.status(201).json({
    success: true,
    message: `${out.code}: ${pcs(data.pieces)} recut from ${out.endBit}${out.sameRoll ? ' (its own roll)' : ' (same shade)'} and ${out.outside ? `waiting with the failed pieces at ${out.step}: send it to the unit with "Back to the unit"` : `back in hand at ${out.step}`}. ${out.left > 0 ? `${out.left} left on the end-bit.` : 'The end-bit is used up.'}`,
    data: { eventId: out.event.id, sameRoll: out.sameRoll, left: out.left },
  })
})

/** GET /cards/lay-sheet/:cuttingOrderId — what the lay sheet prints for a cutting issue. */
/** POST /cards/recut/:eventId/undo — a recut taken back, while nothing has moved on (the owner, 14 Dec 2026). */
router.post('/cards/recut/:eventId/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = undoRecutSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => undoRecut(tx, req.params.eventId, reason, req.user!.id), T)
  res.json({ success: true, message: `${out.code}: the recut is taken back. ${out.metres} ${out.unit} back on ${out.endBit}; the piece is among the damaged at ${out.step} again.` })
})

router.get('/cards/lay-sheet/:cuttingOrderId', requirePermission(MODULE, 'view'), async (req, res) => {
  const header = await getPrintHeader('PTC')
  res.json({ success: true, data: { ...header, ...(await laySheetData(prisma, req.params.cuttingOrderId)) } })
})

export default router
