import { Router } from 'express'
import { isTestSite } from '../services/sticker/site'

/*
 * GET /api/site — what the print pages need to know about this system (24 Dec 2026): whether it is a test
 * system, so every sticker made here says TEST. Live answers { test: false } and prints as it always has.
 */
const router = Router()

router.get('/', (_req, res) => {
  res.json({ success: true, data: { test: isTestSite() } })
})

export default router
