/*
 * A production bundle's numbers (24 Dec 2026, the owner): its code is the order's full number and its own,
 * LDCM-2627-MO0001-B001, unique across companies and years, and what its sticker's QR and barcode hold. The
 * sticker prints the short number large, MO0001-B001: the order's short number and the bundle's. One helper for
 * every screen, message and print, so the short number is always made the same way.
 */

/** The number printed large on a bundle sticker: LDCM-2627-MO0001-B001 → MO0001-B001. */
export function shortBundleNo(code: string): string {
  const parts = code.split('-')
  return parts.length >= 2 ? `${parts[parts.length - 2]}-${parts[parts.length - 1]}` : code
}

/** The bundle's own part: LDCM-2627-MO0001-B001 → B001. */
export function bundleTail(code: string): string {
  const parts = code.split('-')
  return parts[parts.length - 1] ?? code
}

/** The order's short number in a bundle code: LDCM-2627-MO0001-B001 → MO0001. */
export function bundleMoShort(code: string): string {
  const parts = code.split('-')
  return parts.length >= 2 ? parts[parts.length - 2] : ''
}

/** A bundle's own number as its code writes it: 7 → B007. */
export const bundleNoText = (n: number) => `B${String(n).padStart(3, '0')}`
