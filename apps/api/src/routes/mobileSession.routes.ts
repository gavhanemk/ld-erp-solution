import { Router } from 'express'
import { redeemMobileIssueCode } from '../services/sticker/mobileIssueScope'

/**
 * The one address a phone calls before it has a token at all (18 Dec 2026,
 * "Scan using Mobile"): trading the QR's short code for the real session
 * token. Outside authMiddleware on purpose — there is nothing to authenticate
 * with yet — and the code itself is the secret: one read, gone from memory
 * after (mintMobileIssueCode/redeemMobileIssueCode), so a QR seen by anyone
 * else once this page has already opened it is worth nothing.
 */
const router = Router()

router.get('/:mrId/:code', (req, res) => {
  const token = redeemMobileIssueCode(req.params.mrId, req.params.code)
  if (!token) {
    return res.status(404).json({ success: false, message: 'This phone session has expired or was already opened. Go back to the desk and press Scan using Mobile again.', code: 'MOBILE_SESSION_GONE' })
  }
  res.json({ success: true, data: { token } })
})

export default router
