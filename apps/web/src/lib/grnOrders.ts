/**
 * A goods receipt's POs (Book GRN, owner 11 Dec 2026).
 *
 * A receipt holds lines from one PO or, booked with Book GRN, from several of
 * one supplier. The API sends `orders` (every PO, in PO-number order) beside
 * `po`, which is only there when there is exactly one. Screens read the POs
 * through here so a multi-PO receipt never shows one of its POs missing.
 */
export type PoRef = { id: string; poNumber: string; poDate?: string | null }

/** Every PO of a receipt: its `orders`, else its one `po`. */
export function ordersOf(grn: { po?: PoRef | null; orders?: PoRef[] | null } | null | undefined): PoRef[] {
  if (!grn) return []
  if (grn.orders?.length) return grn.orders
  return grn.po ? [grn.po] : []
}

/** "PO-2627-0047, PO-2627-0051". */
export const poNumbersOf = (grn: { po?: PoRef | null; orders?: PoRef[] | null } | null | undefined) =>
  ordersOf(grn)
    .map((o) => o.poNumber)
    .join(', ')
