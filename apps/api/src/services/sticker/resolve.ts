import { normaliseCode } from '../package.service'
import { READABLE_GARMENT } from '../garment.service'

/*
 * What a scanned or typed sticker is (docs/16 §1.2, R27): the first half of
 * the one scan resolver. Pure, so tools/check-sticker-resolve.ts can test it
 * without a database; the lookup that follows is services/sticker/lookup.ts.
 *
 * Only the code counters that never change form are told apart by their
 * shape: PK- (stock_package_code_seq), a piece's LDCM-…-YYMM-000457
 * (garment_code_seq) and CT- (fg_carton_code_seq). Everything else — a bundle, a lay, a document — is
 * numbered by a series whose prefix is set in Settings and carries the brand
 * (LDC-2627-0192-B001, CUT/2627-0001/01), so it is looked up as written in
 * each table instead of guessed from a prefix.
 */

/** The path every sticker link uses, for good (docs/16 §11, answer 1): `/s/<code>`. */
export const STICKER_PATH = '/s/'

/** What the cleaned text looks like. ANY: not one of the fixed shapes, so every table is asked. */
export type CodeShape = 'PACKAGE' | 'GARMENT' | 'CARTON' | 'RETAIL' | 'ANY'

export interface Resolved {
  /** The code as the lookup will use it: PK-0057, LDCM-SH-2701-BL-M-2612-000457, CT-0012, or the text tidied. */
  code: string
  shape: CodeShape
  /** What was scanned or typed, trimmed: kept for messages and for barcodes stored as typed. */
  raw: string
}

/**
 * The code inside what a scanner or a phone hands over.
 *
 * A sticker link is `<sticker link address>/s/<code>`; whatever comes after
 * the last `/s/` is the code, decoded (a lay's slashes travel as %2F). Any
 * other link gives its last part, as the old stickers' readers did. Text that
 * is not a link is kept whole, slashes and all: a floor challan number is
 * `<process code>/<order>/<nn>` — CUT/2627-0002/01 for a lay, STI/2627-0001/03
 * for a transfer card — and the process code is whatever the Process master says.
 */
export function stickerText(input: string): string {
  let s = input.trim()
  const isLink = /^[a-z][a-z0-9+.-]*:\/\//i.test(s)
  if (!isLink && !s.startsWith(STICKER_PATH)) return s
  s = s.split(/[?#]/)[0]
  const at = s.lastIndexOf(STICKER_PATH)
  if (at >= 0) {
    s = s.slice(at + STICKER_PATH.length)
    try {
      s = decodeURIComponent(s)
    } catch {
      // A broken %-escape is read as it stands.
    }
  } else {
    s = s.split('/').filter(Boolean).pop() ?? s
  }
  return s.trim()
}

/** Text from a scanner, a phone link or a keyboard, as a code and the shape it has. */
export function resolveCode(input: string): Resolved {
  const raw = input.trim()
  const text = stickerText(raw)
  const tidy = text.toUpperCase().replace(/\s+/g, '')
  if (!tidy) return { code: '', shape: 'ANY', raw }

  // A shirt's barcode: thirteen digits. Looked up in the retail barcodes, whatever its prefix.
  if (/^\d{13}$/.test(tidy)) return { code: tidy, shape: 'RETAIL', raw }
  // PK-0057, pk57, 57, or an old six-digit PK-000057.
  if (/^(?:PK-?)?\d{1,9}$/.test(tidy)) return { code: normaliseCode(tidy), shape: 'PACKAGE', raw }
  // A piece's code (23 Dec 2026): LDCM-SH-2701-BL-M-2612-000457, in any case.
  if (READABLE_GARMENT.test(tidy)) return { code: tidy, shape: 'GARMENT', raw }
  // CT-0012, ct12.
  const carton = tidy.match(/^CT-?(\d+)$/)
  if (carton) return { code: `CT-${String(Number(carton[1])).padStart(4, '0')}`, shape: 'CARTON', raw }
  return { code: tidy, shape: 'ANY', raw }
}

/**
 * The link a new QR code carries, or the bare code when no sticker link
 * address is set (Settings → Company). Never falls back to the address the
 * app happens to be served from: a sticker lasts for years.
 */
export function stickerLink(address: string | null | undefined, code: string): string {
  const base = (address ?? '').trim().replace(/\/+$/, '')
  if (!base) return code
  return `${base}${STICKER_PATH}${encodeURIComponent(code)}`
}

/**
 * What a package's sticker QR says on the roll, for drawing it on a screen
 * (19 Dec 2026): the address its last print carried — "" for the bare code.
 * Printed with nothing recorded, it carries the bare code too: no package
 * sticker was ever printed with a link before prints were recorded. Never
 * printed, it is what its first print will carry: today's address.
 */
export function printedQr(pkg: { code: string; printedLinkAddress: string | null; printCount: number }, address: string | null | undefined): string {
  // A test or local copy draws its own address (or the bare code), never the live one a copied package was printed with.
  const own = ownStickerAddress()
  if (own !== undefined) return stickerLink(own, pkg.code)
  return stickerLink(pkg.printedLinkAddress ?? (pkg.printCount > 0 ? '' : address), pkg.code)
}

/**
 * The address this system's stickers carry, when it is not the one saved in
 * Settings (24 Dec 2026, the owner: "make the sticker link follow the system
 * it runs on, so test stickers never open live; live sticker links must not
 * change"):
 *
 * - STICKER_LINK_ADDRESS, when this system names one (a test system's own
 *   https address; "" for the bare code);
 * - else, on a copy whose database is on this computer, the bare code — so a
 *   copy of live never prints, or shows, a link to the live site;
 * - else undefined: live (its database is not local, and it sets no such
 *   variable) uses Settings exactly as before.
 */
export function ownStickerAddress(): string | undefined {
  const named = process.env.STICKER_LINK_ADDRESS
  if (named !== undefined) return named.trim().replace(/\/+$/, '')
  try {
    const host = new URL(process.env.DATABASE_URL ?? '').hostname
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return ''
  } catch {
    // No database address to read: as live.
  }
  return undefined
}

/** The sticker link address on this system: its own (see ownStickerAddress), else the one saved in Settings. */
export const stickerAddressHere = (saved: string | null | undefined): string | null => ownStickerAddress() ?? saved ?? null
