/**
 * An order's number with the old order reference an opening gave it
 * (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §6):
 * "LDC-2627-0402 · old ref ORD-114"; the number alone for any other order.
 */
export function moWithRef(mo: { moNumber: string; openingRef?: string | null } | null | undefined): string {
  if (!mo) return ''
  return mo.openingRef ? `${mo.moNumber} · old ref ${mo.openingRef}` : mo.moNumber
}
