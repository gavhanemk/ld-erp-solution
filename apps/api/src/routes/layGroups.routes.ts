import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { getPrintHeader } from '../lib/printData'
import { layGroupSchema, laySheetGroupData, openIssues, previewLayGroup, saveLayGroup, undoLayGroup } from '../services/sticker/layGroup.service'

/*
 * A lay of several colours (docs/16 §23, Phase 9), under /api/production. Reading: production view.
 * Saving: production create, as a lay of one colour. Undoing: production edit. Audited.
 */

const router = Router()
const MODULE = 'production'
const T = { timeout: 120_000, maxWait: 20_000 }
const pcs = (n: number) => `${n.toLocaleString('en-IN')} ${n === 1 ? 'piece' : 'pieces'}`

/** GET /cutting/:moId/open-issues — the order's colours with a cutter and not yet laid: what a lay can take together. */
router.get('/cutting/:moId/open-issues', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await openIssues(prisma, req.params.moId) })
})

/** POST /cutting/:moId/lay-groups/preview — a lay of several colours worked out as it is filled in. */
router.post('/cutting/:moId/lay-groups/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = layGroupSchema.parse(req.body)
  res.json({ success: true, data: await prisma.$transaction((tx) => previewLayGroup(tx, req.params.moId, data), T) })
})

/** POST /cutting/:moId/lay-groups — a lay of several colours saved: every colour or none. */
router.post('/cutting/:moId/lay-groups', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = layGroupSchema.parse(req.body)
  const mo = await prisma.manufacturingOrder.findUnique({ where: { id: req.params.moId }, select: { moNumber: true, _count: { select: { steps: true } } } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (!mo._count.steps) throw new AppError(`Cutting is recorded on the cutting sheet once ${mo.moNumber}'s stages are set up.`, 409, 'NEEDS_STAGES')
  const out = await prisma.$transaction((tx) => saveLayGroup(tx, req.params.moId, data, req.user!.id, { mayApprove: userCan(req.user, MODULE, 'approve') }), T)
  if (!out.repeat) await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CuttingOrder', entityId: out.parts[0].cutId, after: { layGroup: out.code, parts: out.parts } })
  const bundles = out.parts.reduce((s, p) => s + p.bundles, 0)
  res.status(out.repeat ? 200 : 201).json({
    success: true,
    message: out.repeat
      ? `Lay ${out.code} was already saved: nothing more was recorded.`
      : `Lay ${out.code}, ${out.parts.length} colours: ${out.parts.map((p) => `${p.colour} ${pcs(p.pieces)}`).join(', ')}, tied into ${bundles} ${bundles === 1 ? 'bundle' : 'bundles'} — print the stickers.`,
    data: out,
  })
})

/** POST /cutting/lay-groups/undo — a lay of several colours taken back, all its colours together. */
router.post('/cutting/lay-groups/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { code, reason } = z.object({ code: z.string().trim().min(1), reason: z.string().trim().min(5, 'Say why, in a few words').max(500) }).parse(req.body)
  const parts = await prisma.$transaction((tx) => undoLayGroup(tx, code, reason, req.user!.id), T)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CuttingOrder', entityId: parts[0]?.cutId ?? code, after: { layGroup: code, undone: true, reason } })
  res.json({ success: true, message: `Lay ${code} undone, every colour: the bundles are cancelled and every roll holds what it held before the lay.`, data: parts })
})

/** GET /cutting/lay-sheet?ids=a,b — the lay sheet for several colours laid together. */
router.get('/cutting/lay-sheet', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = String(req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20)
  const header = await getPrintHeader('PTC')
  res.json({ success: true, data: { ...header, ...(await laySheetGroupData(prisma, ids)) } })
})

export default router
