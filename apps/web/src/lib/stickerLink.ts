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
 */
export function codeFromScan(text: string): string {
  let s = text.trim()
  // The phone's issue QR (29 Dec 2026): kept whole, as the page it opens, so a scanner of ours can open it too.
  const list = issueListPath(s)
  if (list) return list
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
  return (s.split('/').filter(Boolean).pop() ?? s).trim()
}

/**
 * The page a phone's issue QR opens (`<address>/inventory/issue-pick?mr=…&p=…`), from a scan of it — so Google
 * Lens, a QR scanner and the ERP's own Scan screen all reach the same list. Null for anything else.
 */
export function issueListPath(text: string): string | null {
  const m = text.trim().match(/(?:^|\/)inventory\/issue-pick\?([^#\s]*)/)
  if (!m) return null
  const q = new URLSearchParams(m[1])
  const mr = q.get('mr')
  const mo = q.get('mo')
  const p = q.get('p')
  if (mr && p) return `/inventory/issue-pick?mr=${encodeURIComponent(mr)}&p=${encodeURIComponent(p)}`
  // A Job Work Out's send list (One QR for all, 31 Dec 2026).
  return mo && p ? `/inventory/issue-pick?mo=${encodeURIComponent(mo)}&p=${encodeURIComponent(p)}` : null
}

/** The in-app page a code opens: `/s/<code>`. */
export const stickerPage = (code: string) => `${STICKER_PATH}${encodeURIComponent(code)}`
