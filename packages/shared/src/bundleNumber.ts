/*
 * A production bundle's numbers (24 Dec 2026, the owner): its code is the order's full number and its own,
 * LDCM-2627-MO0001-B001, unique across companies and years, and what its sticker's QR and barcode hold. The
 * sticker prints the short number large, MO0001-B001: the order's short number and the bundle's. One helper for
 * every screen, message and print, so the short number is always made the same way.
 */

/**
 * A bundle code's last two parts: the order's short number and the bundle's own — which, for a bundle split from
 * another (Step 8, 24 Dec 2026), carries its letter: LDCM-2627-MO0001-B012-A → MO0001, B012-A. Codes without a
 * letter read exactly as before.
 */
const SPLIT = /^(?:.*-)?([^-]+)-(B\d+-[A-Z]{1,3})$/
function partsOf(code: string): { mo: string; tail: string } | null {
  const m = SPLIT.exec(code)
  if (m) return { mo: m[1], tail: m[2] }
  const parts = code.split('-')
  return parts.length >= 2 ? { mo: parts[parts.length - 2], tail: parts[parts.length - 1] } : null
}

/** The number printed large on a bundle sticker: LDCM-2627-MO0001-B001 → MO0001-B001; a split one, MO0001-B012-A. */
export function shortBundleNo(code: string): string {
  const p = partsOf(code)
  return p ? `${p.mo}-${p.tail}` : code
}

/** The bundle's own part: LDCM-2627-MO0001-B001 → B001; a split one, B012-A. */
export function bundleTail(code: string): string {
  return partsOf(code)?.tail ?? code
}

/** The order's short number in a bundle code: LDCM-2627-MO0001-B001 → MO0001. */
export function bundleMoShort(code: string): string {
  return partsOf(code)?.mo ?? ''
}

/** A split's letter: the first bundle split from B012 is B012-A, the 27th B012-AA. */
export function splitLetter(n: number): string {
  let s = ''
  for (let i = n; i >= 0; i = Math.floor(i / 26) - 1) s = String.fromCharCode(65 + (i % 26)) + s
  return s
}

/** A bundle's own number as its code writes it: 7 → B007. */
export const bundleNoText = (n: number) => `B${String(n).padStart(3, '0')}`
