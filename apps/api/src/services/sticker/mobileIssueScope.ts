import { randomBytes } from 'node:crypto'

/*
 * A short code for the QR, in place of the token itself (18 Dec 2026, the
 * owner: the QR would not scan). A session's real token, signed and sized
 * like any other sign-in, makes too dense a QR to read back off a screen with
 * a phone's camera from arm's length. The QR instead carries this: an 8-byte
 * code good for one read within the session's own minutes, held only in this
 * process's memory — the phone's one visit to /api/mobile-session/:mrId/:code
 * trades it for the real token, and the code cannot be read again after.
 */
const codes = new Map<string, { token: string; mrId: string; expiresAt: number }>()
/** However many sessions came and went while this ran, a dead one is never left for long: swept off whenever a new one is minted. */
const sweep = () => {
  const now = Date.now()
  for (const [c, v] of codes) if (v.expiresAt < now) codes.delete(c)
}

/** A fresh code for this session's QR, holding its real token for `minutes`. */
export function mintMobileIssueCode(token: string, mrId: string, minutes: number): string {
  sweep()
  const code = randomBytes(8).toString('base64url')
  codes.set(code, { token, mrId, expiresAt: Date.now() + minutes * 60_000 })
  return code
}

/** The code's token, once — read and gone, so a QR photographed twice opens the session only the first time. */
export function redeemMobileIssueCode(mrId: string, code: string): string | null {
  const row = codes.get(code)
  if (!row || row.mrId !== mrId) return null
  codes.delete(code)
  if (row.expiresAt < Date.now()) return null
  return row.token
}

/*
 * A mobile issue session (18 Dec 2026, the owner: store floor scanning from a
 * phone, without needing a camera on the desk). "Scan using Mobile" on the
 * Material Requisition window mints a short-lived token for the one
 * requisition it was opened from — the store worker's own identity, so FIFO,
 * stock and audit entries are exactly as if they had typed it at the desk
 * themselves, just carrying `mobileIssueMrId` as well. An ordinary sign-in
 * carries no such id, so this never narrows the office's own login.
 *
 * Narrow on purpose: the session scans and issues that one requisition and
 * nothing else. Everything else — approving, buying, another requisition
 * entirely — stays the office's, on their own full login.
 */
const ALLOWED: Array<[method: string, path: RegExp]> = [
  ['GET', /^\/api\/auth\/me$/],
  ['GET', /^\/api\/packages\/find(\/options)?$/],
  ['GET', /^\/api\/packages\/pick$/],
  ['GET', /^\/api\/packages\/scan\/[^/]+$/],
  ['GET', /^\/api\/scan\/[^/]+$/],
  ['POST', /^\/api\/packages\/[^/]+\/issue$/],
  ['GET', /^\/api\/notifications(\/.*)?$/],
  ['PATCH', /^\/api\/notifications(\/.*)?$/],
]

/** Whether a mobile issue session may call this address — its own requisition read in full, the rest from the list above. */
export function mobileIssueMayCall(method: string, originalUrl: string, mrId: string) {
  const path = originalUrl.split('?')[0].replace(/\/+$/, '')
  if (method.toUpperCase() === 'GET' && path === `/api/inventory/requisitions/${mrId}`) return true
  return ALLOWED.some(([m, re]) => m === method.toUpperCase() && re.test(path))
}

export const NOT_FOR_MOBILE_ISSUE = 'This phone session is only for scanning and issuing the one requisition it was opened for. Open it again from the desk for anything else.'

/** The requisition a mobile session's own issue must stay on — refused if the one in the request is a different one. */
export const WRONG_MOBILE_SESSION = "That is not this phone session's requisition."
