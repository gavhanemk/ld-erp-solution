import { Box, CircleDot, Cylinder, Package, Scissors, Shirt, Tag, type LucideIcon } from 'lucide-react'
import { fetchEveryPage } from '@/lib/export'

/**
 * Telling same-name fabric and thread apart (27 Nov 2026).
 *
 * Fabric is set up one design and colour per item and thread one colour per
 * item (Masters → Items), so several items can share a name — three "Cotton
 * Twill" items differ only by their Design No. and Colour. Every picker and
 * every list that shows an item uses these, so the same words appear on every
 * screen: "Design No: 120 · Colour: Navy", exactly as typed in the master.
 * A finished good is left alone: its colour is already in its name.
 */

export interface ShadeFields {
  designNo?: string | null
  color?: string | null
  /** A variant's size, from the Parameter Master (30 Nov 2026). */
  size?: string | null
  /**
   * A variant's other parameters (1 Dec 2026), the ones with no column of
   * their own — a fabric's Width. Colour and Size are not in it.
   */
  parameterValues?: Array<{ parameter: { name: string }; value: { name: string } }> | null
  /** Set on a finished good, whose colour is already in its name. */
  styleId?: string | null
  /** A packing item's own size, in inches (26 Dec 2026 audit). */
  lengthIn?: number | string | null
  widthIn?: number | string | null
  heightIn?: number | string | null
}

/** A packing item's own size, read out: "10 × 14 in" (flat) or "24 × 16 × 12 in" (a carton, with height). */
export function packDimensions(i: ShadeFields | null | undefined): string {
  if (!i || !i.lengthIn || !i.widthIn) return ''
  return [i.lengthIn, i.widthIn, i.heightIn].filter((v) => v != null && v !== '').map(Number).join(' × ') + ' in'
}

/**
 * "Design No: 120 · Colour: Navy"; a thread "Colour: White"; a variant
 * "Colour: Black · Size: 24L" or "Colour: Navy · Width: 58 inch"; a poly bag
 * "Dimensions: 10 × 14 in"; '' for anything else.
 */
export function itemShade(i: ShadeFields | null | undefined): string {
  if (!i || i.styleId) return ''
  const dims = packDimensions(i)
  return [
    i.designNo ? `Design No: ${i.designNo}` : null,
    i.color ? `Colour: ${i.color}` : null,
    i.size ? `Size: ${i.size}` : null,
    dims ? `Dimensions: ${dims}` : null,
    ...(i.parameterValues ?? []).map((p) => `${p.parameter.name}: ${p.value.name}`),
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * The values on their own, for a table with Design No., Colour and Size
 * columns ('' when none). Size is a variant's (1 Dec 2026); a finished
 * good's garment size is on its stock row, not the item, so a screen that
 * has the row's size shows that instead.
 */
export function itemShadeCols(i: ShadeFields | null | undefined): { designNo: string; colour: string; size: string } {
  if (!i || i.styleId) return { designNo: '', colour: '', size: '' }
  return { designNo: i.designNo ?? '', colour: i.color ?? '', size: i.size ?? '' }
}

/**
 * Every item in Masters → Items that matches `filters`, not just the first
 * page. The list answers at most 200 rows a request, so a picker that asked
 * once for 500 quietly got the first 200 names — and with one item per design
 * and colour that limit is reached sooner.
 *
 * Items that can hold stock, unless `parents` is asked for: a parent with
 * colour and size variants (30 Nov 2026) holds none of its own, so a PO,
 * receipt, issue or requisition is made against one of its variants, and the
 * server refuses stock booked to the parent. A report's item filter asks for
 * parents too, so one can be picked with all its variants.
 */
/**
 * An expense head's item (2 Dec 2026): labour, job charges, repairs, filed
 * under Expenses. A service bought, never stock, so the screens where
 * material comes in or moves (Job Work In, job work sent out, a requisition)
 * leave it out, and Expenses with it from their category list.
 */
export function isExpenseItem(it: { category?: { name?: string; itemGroup?: string | null; parent?: { name?: string; itemGroup?: string | null } | null } | null }) {
  const c = it.category
  if (!c) return false
  const main = c.parent ?? c
  return (main.itemGroup ?? c.itemGroup) === 'EXPENSES' || /expense/i.test(main.name ?? '')
}

/**
 * A picture of what kind of material something is, from its category name
 * (and an item's own type, where the caller has one) — so a long list of
 * materials groups and scans at a glance instead of reading every name.
 */
export function categoryIcon(text: string): LucideIcon {
  const kind = text.toLowerCase()
  if (kind.includes('fabric')) return Shirt
  if (kind.includes('thread')) return Cylinder
  if (kind.includes('button') || kind.includes('fastener')) return CircleDot
  if (kind.includes('label') || kind.includes('tag')) return Tag
  if (kind.includes('pack')) return Package
  if (kind.includes('trim')) return Scissors
  return Box
}

export async function everyItem<T>(
  filters: Record<string, string | number | boolean | undefined> = {},
  { parents = false }: { parents?: boolean } = {},
): Promise<T[]> {
  const q = new URLSearchParams()
  if (!parents) q.set('stockable', 'true')
  for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== '') q.set(k, String(v))
  const { rows } = await fetchEveryPage<T>((page) => {
    q.set('page', String(page))
    q.set('limit', '200')
    return `/masters/items?${q.toString()}`
  })
  return rows
}
