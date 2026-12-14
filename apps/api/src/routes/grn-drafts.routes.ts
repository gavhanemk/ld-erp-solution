import { Router } from 'express'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'

/*
 * Goods receipt drafts (owner, 14 Dec 2026 — docs/superpowers/specs/2026-12-12-grn-drafts-design.md).
 *
 * "Save draft" in Receive goods and Book GRN keeps what was typed so anyone can
 * finish it later. A draft is the window's own state as JSON, in a table of its
 * own: no GRN number, no stock, lots, stickers or PO figures, and the challan is
 * not held for it — nothing that reads receipts ever sees one. Booking it is the
 * ordinary save (POST /purchase/grn with `draftId`), which removes it.
 *
 * Saving needs only the supplier and at least one of their open goods POs;
 * nothing else is checked until it is booked.
 */
const router = Router()
const MODULE = 'purchase'

/** A draft's state, at most this many characters of JSON: a receipt bigger than that is booked or split. */
const MAX_PAYLOAD = 1_000_000

const draftSchema = z.object({
  kind: z.enum(['RECEIVE', 'BOOK']),
  supplierId: z.string().min(1),
  poIds: z.array(z.string().min(1)).min(1).max(20),
  challanNo: z.string().trim().max(100).optional().nullable(),
  payload: z.record(z.unknown()),
})
type DraftInput = z.infer<typeof draftSchema>

const ROW_SELECT = {
  id: true,
  kind: true,
  poIds: true,
  challanNo: true,
  createdAt: true,
  updatedAt: true,
  supplier: { select: { id: true, name: true } },
  createdBy: { select: { name: true } },
  updatedBy: { select: { name: true } },
} satisfies Prisma.GrnDraftSelect

type DraftRow = Prisma.GrnDraftGetPayload<{ select: typeof ROW_SELECT }>

/**
 * The rows the screen lists: each PO named by its number (a draft keeps only the ids), in number order,
 * with its status — the windows decide "still waiting" from it, not from their capped picker lists.
 */
async function rowsOf<T extends DraftRow>(drafts: T[]) {
  const ids = [...new Set(drafts.flatMap((d) => d.poIds))]
  const pos = ids.length ? await prisma.purchaseOrder.findMany({ where: { id: { in: ids } }, select: { id: true, poNumber: true, status: true } }) : []
  const byId = new Map(pos.map((p) => [p.id, p]))
  return drafts.map((d) => ({
    ...d,
    orders: d.poIds
      .filter((id) => byId.has(id))
      .map((id) => ({ id, poNumber: byId.get(id)!.poNumber, status: byId.get(id)!.status as string }))
      .sort((a, b) => a.poNumber.localeCompare(b.poNumber, 'en', { numeric: true })),
  }))
}

/**
 * What a draft must be to be saved: one supplier's open goods POs (one for a
 * Receive goods draft), and not too big. Returns the PO ids without repeats.
 */
async function checkDraft(data: DraftInput): Promise<string[]> {
  if (data.kind === 'RECEIVE' && data.poIds.length !== 1) {
    throw new AppError('A Receive goods draft is for one PO.', 400, 'DRAFT_ONE_PO')
  }
  if (JSON.stringify(data.payload).length > MAX_PAYLOAD) {
    throw new AppError('This draft is too big to save — book it, or split it into two receipts.', 400, 'DRAFT_TOO_BIG')
  }
  const supplier = await prisma.supplier.findUnique({ where: { id: data.supplierId }, select: { id: true } })
  if (!supplier) throw new AppError('That supplier no longer exists — open the window again.', 400, 'DRAFT_SUPPLIER_NOT_FOUND')
  const ids = [...new Set(data.poIds)]
  const pos = await prisma.purchaseOrder.findMany({
    where: { id: { in: ids } },
    select: { id: true, poNumber: true, supplierId: true, isService: true, status: true },
  })
  if (pos.length !== ids.length) throw new AppError('One of these POs no longer exists — open the window again.', 400, 'DRAFT_PO_NOT_FOUND')
  for (const po of pos) {
    if (po.supplierId !== data.supplierId) {
      throw new AppError(`${po.poNumber} is another supplier's PO: one draft holds one supplier's goods.`, 400, 'DRAFT_PO_OTHER_SUPPLIER')
    }
    if (po.isService) throw new AppError(`${po.poNumber} is a service PO: services are not received on a goods receipt.`, 400, 'DRAFT_PO_SERVICE')
    if (po.status !== 'SENT' && po.status !== 'PARTIALLY_RECEIVED') {
      throw new AppError(`${po.poNumber} is not waiting for goods.`, 400, 'DRAFT_PO_NOT_OPEN')
    }
  }
  return ids
}

/** The drafts, the most recently saved first. */
router.get('/', requirePermission(MODULE, 'view'), async (_req, res) => {
  const drafts = await prisma.grnDraft.findMany({ select: ROW_SELECT, orderBy: { updatedAt: 'desc' }, take: 200 })
  res.json({ success: true, data: await rowsOf(drafts) })
})

/** One draft with what was typed, to reopen it. */
router.get('/:id', requirePermission(MODULE, 'create'), async (req, res) => {
  const draft = await prisma.grnDraft.findUnique({ where: { id: req.params.id }, select: { ...ROW_SELECT, payload: true } })
  if (!draft) throw new AppError('This draft was booked or deleted.', 404, 'DRAFT_NOT_FOUND')
  const [row] = await rowsOf([draft])
  res.json({ success: true, data: row })
})

router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = draftSchema.parse(req.body)
  const poIds = await checkDraft(data)
  const draft = await prisma.grnDraft.create({
    data: {
      kind: data.kind,
      supplierId: data.supplierId,
      poIds,
      challanNo: data.challanNo?.trim() || null,
      payload: data.payload as Prisma.InputJsonValue,
      createdById: req.user!.id,
      updatedById: req.user!.id,
    },
    select: { id: true, kind: true, supplierId: true, poIds: true, challanNo: true },
  })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'GrnDraft', entityId: draft.id, after: draft })
  res.status(201).json({ success: true, message: 'Draft saved.', data: { id: draft.id } })
})

/** Saving the same draft again: what was typed replaces what was there. */
router.patch('/:id', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const before = await prisma.grnDraft.findUnique({ where: { id: req.params.id }, select: { id: true, kind: true, supplierId: true, poIds: true, challanNo: true } })
  if (!before) throw new AppError('This draft was booked or deleted — save it again as a new draft.', 404, 'DRAFT_NOT_FOUND')
  const data = draftSchema.parse(req.body)
  const poIds = await checkDraft(data)
  const after = await prisma.grnDraft.update({
    where: { id: before.id },
    data: {
      kind: data.kind,
      supplierId: data.supplierId,
      poIds,
      challanNo: data.challanNo?.trim() || null,
      payload: data.payload as Prisma.InputJsonValue,
      updatedById: req.user!.id,
    },
    select: { id: true, kind: true, supplierId: true, poIds: true, challanNo: true },
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'GrnDraft', entityId: after.id, before, after })
  res.json({ success: true, message: 'Draft saved.', data: { id: after.id } })
})

router.delete('/:id', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const before = await prisma.grnDraft.findUnique({ where: { id: req.params.id }, select: { id: true, kind: true, supplierId: true, poIds: true, challanNo: true } })
  if (!before) throw new AppError('This draft was already booked or deleted.', 404, 'DRAFT_NOT_FOUND')
  await prisma.grnDraft.delete({ where: { id: before.id } })
  await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'GrnDraft', entityId: before.id, before })
  res.json({ success: true, message: 'Draft deleted.' })
})

export default router
