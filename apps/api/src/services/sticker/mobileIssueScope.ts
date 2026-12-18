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
