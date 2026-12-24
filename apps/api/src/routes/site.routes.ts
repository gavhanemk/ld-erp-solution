import { Router } from 'express'
import { isTestSite, packCartonsOn } from '../services/sticker/site'

/*
 * GET /api/site — what the screens need to know about this system (24 Dec 2026): whether it is a test system, so
 * every sticker made here says TEST, and whether Pack cartons is switched on. Live answers { test: false,
 * packCartons: false } until Pack cartons' new scanning is ready.
 */
const router = Router()

router.get('/', (_req, res) => {
  res.json({ success: true, data: { test: isTestSite(), packCartons: packCartonsOn() } })
})

export default router
