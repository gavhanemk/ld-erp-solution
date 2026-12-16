import { Router } from 'express'
import { maySeeCosts, requirePermission, type AuthRequest } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { costingRegister, costingStyles } from '../services/styleCosting.service'

/**
 * Production → Style Costing: the register, one row per MO of every style the
 * filters leave, and the styles to pick from. A costing report, so it is for
 * those with "See costs & margins" (Role access) as well as the screen itself.
 */
const router = Router()
const MODULE = 'production'

const assertMaySeeCosts = (req: AuthRequest) => {
  if (!maySeeCosts(req.user)) throw new AppError('Style Costing shows costs and margins: it needs "See costs & margins" in Role access.', 403, 'COSTS_FORBIDDEN')
}

/** GET /api/production/style-costing/styles?q= — the styles to pick from. */
router.get('/styles', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  assertMaySeeCosts(req)
  res.json({ success: true, data: await costingStyles(String(req.query.q ?? '')) })
})

/**
 * GET /api/production/style-costing/register?style=&q=&colour=&customer=&so=&mo=&from=&to=
 * — the register: one row per MO of every style the filters leave.
 */
router.get('/register', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  assertMaySeeCosts(req)
  const q = (k: string) => (typeof req.query[k] === 'string' && req.query[k] ? String(req.query[k]) : undefined)
  res.json({
    success: true,
    data: await costingRegister({ styleId: q('style'), styleQuery: q('q'), colour: q('colour'), customerId: q('customer'), so: q('so'), mo: q('mo'), from: q('from'), to: q('to') }),
  })
})

export default router
