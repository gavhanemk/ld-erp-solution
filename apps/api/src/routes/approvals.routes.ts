import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { isAdmin, requirePermission, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { approveRequisition, refuseRequisition } from '../services/requisition.service'
import { approveAdjustment, rejectAdjustment } from '../services/stockAdjustment.service'
import { approveSalesOrder, rejectSalesOrder } from '../services/salesOrder.service'
import { rejectAdjustmentSchema, rejectRequisitionSchema } from '../schemas/inventory.schemas'
import { stickersNote } from '../services/stickers.service'

const router = Router()

// Purchase orders are not here: purchase has no approval step.
const documentType = z.enum(['SO', 'MR', 'ADJ'])
type DocumentType = z.infer<typeof documentType>

/** Which permission module governs each document type. */
const MODULE_FOR: Record<DocumentType, string> = {
  SO: 'sales',
  MR: 'inventory',
  ADJ: 'inventory',
}

const rejectBody = z.object({
  reason: z.string().min(1, 'A reason is required when rejecting').max(500),
})

/**
 * A sales order for a customer over their credit limit, or blacklisted, is
 * approved only with a reason for releasing it. The first approve comes back
 * CREDIT_HOLD with the figures; the screen asks why and sends it again.
 */
const approveBody = z.object({
  creditReleaseReason: z
    .string()
    .trim()
    .min(5, 'Say why the credit hold is being released, in a few words')
    .max(500)
    .optional()
    .nullable(),
})

/**
 * Approving is guarded per module, so the route cannot know which permission to
 * demand until it has read the type off the URL. requirePermission is therefore
 * resolved per request rather than at mount time.
 */
function guard(action: 'approve') {
  return (req: AuthRequest, res: Parameters<ReturnType<typeof requirePermission>>[1], next: Parameters<ReturnType<typeof requirePermission>>[2]) => {
    const parsed = documentType.safeParse(req.params.type)
    if (!parsed.success) {
      throw new AppError(`Unknown document type '${req.params.type}'`, 400, 'BAD_TYPE')
    }
    return requirePermission(MODULE_FOR[parsed.data], action)(req, res, next)
  }
}

// POST /api/approvals/:type/:id/approve
router.post('/:type/:id/approve', guard('approve'), async (req: AuthRequest, res) => {
  const type = documentType.parse(req.params.type)
  const id = req.params.id
  const userId = req.user!.id
  const { creditReleaseReason } = approveBody.parse(req.body ?? {})

  const result = await approve(type, id, userId, isAdmin(req.user), creditReleaseReason)

  await writeAuditLog(req, {
    module: MODULE_FOR[type],
    action: 'APPROVE',
    entityType: result.entityType,
    entityId: id,
    before: result.before,
    after: result.after,
  })

  res.json({ success: true, message: `${result.number} approved.${'note' in result ? (result.note ?? '') : ''}`, data: result.after })
})

// POST /api/approvals/:type/:id/reject
router.post('/:type/:id/reject', guard('approve'), async (req: AuthRequest, res) => {
  const type = documentType.parse(req.params.type)
  const { reason } = rejectBody.parse(req.body)
  const id = req.params.id

  const result = await reject(type, id, reason, req.user!.id)

  await writeAuditLog(req, {
    module: MODULE_FOR[type],
    action: 'REJECT',
    entityType: result.entityType,
    entityId: id,
    before: result.before,
    // The reason is kept on the document — in its notes, or a column of its
    // own — so the after snapshot already carries it; the audit row needs no
    // separate field for it.
    after: result.after,
  })

  res.json({ success: true, message: `${result.number} rejected`, data: result.after })
})

async function approve(
  type: DocumentType,
  id: string,
  userId: string,
  admin = false,
  creditReleaseReason?: string | null,
) {
  if (type === 'SO') {
    // Draft only, never by the person who raised it, and a credit hold needs a
    // reason. The assistant approves through the same function.
    const { before, after } = await approveSalesOrder(id, userId, { admin, creditReleaseReason })
    return { entityType: 'SalesOrder', number: before.soNumber, before, after }
  }

  if (type === 'ADJ') {
    // A stock count: approving posts its differences into stock.
    const { before, after, stickers } = await approveAdjustment(id, userId, admin)
    return { entityType: 'StockAdjustment', number: before.adjustmentNumber, before, after, note: stickersNote(stickers?.count ?? 0) }
  }

  const before = await prisma.materialRequisition.findUnique({ where: { id } })
  if (!before) throw new AppError('Material requisition not found', 404, 'NOT_FOUND')
  // Every material still waiting, approved, by the requisitions screen's own rules (29 Dec 2026: a status on each
  // material): nobody approves their own except the Admin, whole units, still waiting.
  await prisma.$transaction((tx) => approveRequisition(tx, id, {}, { id: userId, superAdmin: admin }), { timeout: 30_000 })
  const after = await prisma.materialRequisition.findUniqueOrThrow({ where: { id } })
  return { entityType: 'MaterialRequisition', number: before.mrNumber, before, after }
}

async function reject(type: DocumentType, id: string, reason: string, userId: string) {
  if (type === 'SO') {
    // A confirmed order is cancelled or short-closed, not rejected.
    const { before, after } = await rejectSalesOrder(id, userId, reason)
    return { entityType: 'SalesOrder', number: before.soNumber, before, after }
  }

  if (type === 'ADJ') {
    rejectAdjustmentSchema.parse({ reason })
    const { before, after } = await rejectAdjustment(id, userId, reason)
    return { entityType: 'StockAdjustment', number: before.adjustmentNumber, before, after }
  }

  const before = await prisma.materialRequisition.findUnique({ where: { id } })
  if (!before) throw new AppError('Material requisition not found', 404, 'NOT_FOUND')

  // The same bar as the inventory screen sets: a reason somebody can act on.
  rejectRequisitionSchema.parse({ reason })

  // Only what is still waiting: every waiting material refused with the reason (any approved stay approved), and who
  // refused it kept on each (29 Dec 2026: a status on each material).
  await prisma.$transaction((tx) => refuseRequisition(tx, id, reason, { id: userId }), { timeout: 30_000 })
  const after = await prisma.materialRequisition.findUniqueOrThrow({ where: { id } })
  return { entityType: 'MaterialRequisition', number: before.mrNumber, before, after }
}

export default router
