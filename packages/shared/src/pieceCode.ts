/**
 * Our own codes for finished goods (23 Dec 2026, the owner: "we are not using gs1, we are creating our own barcodes").
 * The product code is <garment>-<style no>-<colour>-<size> (SH-2701-BL-M); its style part (SH-2701) is worked out
 * once and kept on the style, so codes printed for life stay true.
 */

/** New style codes start with it (LDCM-SH-2701); a product code leaves it off. */
export const COMPANY_STYLE_PREFIX = 'LDCM'

/** A part of a code as it is printed: capitals, letters and digits only. " 2xl " is 2XL. */
export function cleanCodePart(s: string | null | undefined): string {
  return String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/**
 * A style's part of the product code: its code without the leading company or brand part (LDCM-SH-2701 is SH-2701,
 * TE-TS-2601 is TS-2601). Where another style already has that, the code is kept whole (VH-SH-2601), and failing that
 * gets -2, -3… A style code with odd characters is cleaned first: capitals, letters, digits and single dashes.
 * The migration 20261223130000 fills existing styles by these same rules.
 */
export function productCodeFor(styleCode: string, takeOff: readonly string[], taken: ReadonlySet<string>): string {
  // A code of only punctuation cleans to nothing: a fixed word then, never an empty part (LDCM--2-…).
  const whole =
    styleCode
      .toUpperCase()
      .replace(/\s+/g, '')
      .replace(/[^A-Z0-9-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'STYLE'
  const dash = whole.indexOf('-')
  const front = dash > 0 ? whole.slice(0, dash) : ''
  const short = front && takeOff.some((t) => t.toUpperCase() === front) ? whole.slice(dash + 1) : whole
  if (!taken.has(short)) return short
  if (!taken.has(whole)) return whole
  let n = 2
  while (taken.has(`${whole}-${n}`)) n++
  return `${whole}-${n}`
}

/**
 * A finished piece's code, as the scanner and search read it (§7.2): a brand code of 1–8 letters or digits (the
 * Brands master's rule), the product code, and a serial of six or more digits — VHA-SH-2701-BL-M-000123. It never
 * catches a carton (CT-000045), a package (PK-000123), a lot (OPLOT-2627-00001-01) or a bundle (…-B001); a code of
 * this shape that is not a piece (a customer's barcode) is still looked up the normal way.
 */
export const PIECE_CODE = /^[A-Z0-9]{1,8}-[A-Z0-9][A-Z0-9-]*-\d{6,}$/

/** What comes before a piece's serial: the brand of ours, the product code, the colour and the size, each when known. */
export function pieceCodeStem(p: { brandCode: string; productCode: string; colourCode: string | null; sizeCode: string | null }): string {
  return [p.brandCode, p.productCode, p.colourCode, p.sizeCode].filter(Boolean).join('-')
}
