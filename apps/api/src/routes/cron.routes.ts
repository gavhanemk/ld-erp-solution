import { Router, type Request, type Response } from 'express'
import { timingSafeEqual } from 'crypto'
import { prisma } from '@ld-erp/database'
import { notifyJobWorkAlerts } from '../services/jobWork/alerts.service'
import { logger } from '../utils/logger'

/**
 * Jobs run by Vercel Cron (apps/api/vercel.json), not by a timer in the API:
 * on Vercel the API is a function, alive only while it answers. Vercel calls
 * each path with "Authorization: Bearer <CRON_SECRET>"; anything else, or no
 * CRON_SECRET set on the server, is refused. No user session: these routes sit
 * outside authMiddleware.
 */
const router = Router()

function fromCron(req: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const sent = Buffer.from(req.headers.authorization ?? '')
  const want = Buffer.from(`Bearer ${secret}`)
  return sent.length === want.length && timingSafeEqual(sent, want)
}

/** GET /api/cron/job-work-alerts — daily, 08:30 IST (03:00 UTC): today's job work alerts to the store and production managers' bells (docs/15 §17). */
router.get('/job-work-alerts', async (req: Request, res: Response) => {
  if (!fromCron(req)) return res.status(401).json({ success: false, message: 'Not from the scheduler.', code: 'NOT_CRON' })
  const r = await notifyJobWorkAlerts(prisma)
  logger.info(`Job work alerts (cron): ${r.alerts} alerts, ${r.sent} notifications sent`)
  res.json({ success: true, data: r })
})

export default router
