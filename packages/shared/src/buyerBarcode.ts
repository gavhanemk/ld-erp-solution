/**
 * A customer's barcode on their own sticker (23 Dec 2026, §7.5): the customer's pattern with its parts filled in. The
 * server builds it to save what is printed, and the sticker sheet builds it to print, so both use this one function.
 * Month and year are India time, whichever clock runs it.
 */

const IST_MS = 5.5 * 60 * 60 * 1000

/** One size's barcode: the pattern's parts filled in; a part it doesn't know is left as typed. */
export function buyerBarcode(pattern: string, p: { position: number; code: string; article: string; colour: string; mfd: Date }): string {
  const india = new Date(p.mfd.getTime() + IST_MS)
  const year = String(india.getUTCFullYear())
  const parts: Record<string, string> = {
    size: String(p.position).padStart(2, '0'),
    sizecode: p.code,
    article: p.article,
    colour: p.colour,
    color: p.colour,
    yy: year.slice(2),
    yyyy: year,
    mm: String(india.getUTCMonth() + 1).padStart(2, '0'),
  }
  return pattern.replace(/\{(\w+)\}/g, (whole, k: string) => parts[k.toLowerCase()] ?? whole)
}

/** The sticker's MFD, month and year in India time: the same month the barcode's {mm} and {yy} carry. */
export function buyerMfdText(mfd: Date): string {
  const india = new Date(mfd.getTime() + IST_MS)
  return `${String(india.getUTCMonth() + 1).padStart(2, '0')}/${india.getUTCFullYear()}`
}

/** A barcode as it is saved and looked up — as the scanner tidies a scan: trimmed, capitals, no spaces. */
export function normaliseBuyerBarcode(s: string): string {
  return s.trim().toUpperCase().replace(/\s+/g, '')
}
