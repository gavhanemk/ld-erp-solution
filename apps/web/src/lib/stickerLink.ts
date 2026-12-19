/**
 * What a sticker's QR carries (docs/16 §9, R28): `<sticker link address>/s/<code>`,
 * so a phone camera opens the sticker's page. The address is the company's,
 * set in Settings → Company; empty, the QR carries the bare code, as before.
 * Never the address the screen happens to be served from: a label PC on
 * localhost would print links no phone can open, and a sticker lasts for years.
 *
 * The same rule as the API's services/sticker/resolve.ts `stickerLink`.
 */
export const STICKER_PATH = '/s/'
/** "Scan using Mobile"'s own link (`/m/issue/<mrId>`): it opens the page itself, never a sticker. */
export const MOBILE_ISSUE_PATH = '/m/issue/'

export function stickerLink(address: string | null | undefined, code: string): string {
  const base = (address ?? '').trim().replace(/\/+$/, '')
  if (!base) return code
  return `${base}${STICKER_PATH}${encodeURIComponent(code)}`
}

/**
 * The code inside what a scanner or a camera hands over: a sticker link gives
 * what follows its last `/s/`, decoded (a lay's slashes travel as %2F); any
 * other link its last part. Anything else is kept as it is, slashes and all:
 * CUT/2627-0001/01 is a lay's number, not a path.
 *
 * One other link is never read this way: "Scan using Mobile"'s own QR
 * (`/m/issue/<mrId>`), which opens that page — the requisition's own id is
 * its last path part, so the generic rule above would otherwise hand it
 * over as if it were a sticker's code (the owner, 19 Dec 2026: scanning that
 * QR a second time, by mistake, inside the scan box, was read as a package
 * code and refused with a bare id in the message). Kept whole instead, so
 * `isMobileIssueLink` below can still name it for a clear refusal.
 */
export function codeFromScan(text: string): string {
  let s = text.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !s.startsWith(STICKER_PATH)) return s
  s = s.split(/[?#]/)[0]
  const at = s.lastIndexOf(STICKER_PATH)
  if (at >= 0) {
    try {
      return decodeURIComponent(s.slice(at + STICKER_PATH.length)).trim()
    } catch {
      return s.slice(at + STICKER_PATH.length).trim()
    }
  }
  if (s.includes(MOBILE_ISSUE_PATH)) return s
  return (s.split('/').filter(Boolean).pop() ?? s).trim()
}

/** True for the text `codeFromScan` deliberately left whole: the mobile-issue page's own link, not a sticker. */
export const isMobileIssueLink = (code: string) => code.includes(MOBILE_ISSUE_PATH)

/** The in-app page a code opens: `/s/<code>`. */
export const stickerPage = (code: string) => `${STICKER_PATH}${encodeURIComponent(code)}`
