import { Router } from 'express'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { myWork } from '../services/sticker/myWork.service'

/*
 * GET /api/my-work — a contractor's home (docs/16 §8.3). On a contractor's own
 * login it is always that contractor's. Somebody on the production floor may
 * look at any contractor's, as a supervisor working for them (R37), with
 * ?contractorId=; without one they get the list to pick from.
 */
const router = Router()

router.get('/', requirePermission('production', 'view'), async (req: AuthRequest, res) => {
  const own = req.user?.contractorId ?? null
  const asked = typeof req.query.contractorId === 'string' && req.query.contractorId ? req.query.contractorId : null
  if (!own && !userCan(req.user, 'production.floor', 'view')) {
    throw new AppError("Only the production floor may look at a contractor's work.", 403, 'FORBIDDEN')
  }
  const contractorId = own ?? asked
  if (!contractorId) {
    const contractors = await prisma.contractor.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true }, orderBy: { name: 'asc' } })
    return void res.json({ success: true, data: { pick: contractors } })
  }
  const exists = await prisma.contractor.findUnique({ where: { id: contractorId }, select: { id: true } })
  if (!exists) throw new AppError('That contractor is not in the Contractors master.', 404, 'NOT_FOUND')
  res.json({ success: true, data: { ...(await myWork(prisma, contractorId)), own: !!own } })
})

export default router
