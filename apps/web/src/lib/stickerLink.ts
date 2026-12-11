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

/** The in-app page a code opens: `/s/<code>`. */
export const stickerPage = (code: string) => `${STICKER_PATH}${encodeURIComponent(code)}`
