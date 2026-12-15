import type { Prisma } from '@prisma/client'
import type { ReportFilter, ReportParams, Tone } from '../types'
import { istDayEnd } from './shared'

/*
 * What the inventory reports share: their filters, how a ledger row is named,
 * and the document number a row came from.
 *
 * Every inventory report reads the stock ledger, and every one values stock
 * the way the stores screens do — the sum of (in − out) × the rate each
 * movement carried — so a figure in a report and on the Inventory dashboard
 * never disagree.
 */

export const asOnFilter: ReportFilter = {
  key: 'asOn',
  label: 'As on',
  type: 'date',
  help: 'Stock at the end of this day. Leave blank for today',
}

export const warehouseFilter: ReportFilter = {
  key: 'warehouseId',
  label: 'Store',
  type: 'select',
  optionsFrom: 'warehouses',
}

export const categoryFilter: ReportFilter = {
  key: 'categoryId',
  label: 'Category',
  type: 'select',
  optionsFrom: 'itemCategories',
  help: 'A main category takes in its sub-categories',
}

/** Our stock unless asked otherwise: a customer's cloth is not the mill's money. */
/**
 * The in-house brand (27 Nov 2026): fabric is stocked under the brand it was
 * bought for, and a manufacturing order draws only its own brand's.
 */
export const brandFilter: ReportFilter = {
  key: 'brandId',
  label: 'Brand',
  type: 'select',
  optionsFrom: 'brands',
}

export const ownershipFilter: ReportFilter = {
  key: 'ownership',
  label: 'Whose stock',
  emptyLabel: 'Our own stock',
  type: 'select',
  options: [
    { value: 'OWNED', label: 'Our own stock' },
    { value: 'CUSTOMER_OWNED', label: "Customers' material" },
    { value: 'ALL', label: 'Both' },
  ],
  help: 'Leave blank for our own stock only',
}

/** The ownership values a report should read, from the filter. */
export function ownershipsOf(params: ReportParams): Array<'OWNED' | 'CUSTOMER_OWNED'> {
  if (params.ownership === 'ALL') return ['OWNED', 'CUSTOMER_OWNED']
  if (params.ownership === 'CUSTOMER_OWNED') return ['CUSTOMER_OWNED']
  return ['OWNED']
}

/** The last instant of the "as on" day, or now. */
export function asOnEnd(params: ReportParams): Date {
  return params.asOn ? istDayEnd(params.asOn) : new Date()
}

const DAY = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' })
export const asOnLabel = (params: ReportParams) =>
  params.asOn ? DAY.format(new Date(`${params.asOn}T00:00:00`)) : 'today'

export const daysBetween = (a: Date, b: Date) =>
  Math.max(0, Math.floor((b.getTime() - a.getTime()) / 86_400_000))

/**
 * Each category with its main category, and the ids under a category.
 *
 * Items hang off a sub-category ("Buttons" under "Trims"). A report reads
 * better grouped by the main one, and a filter on "Trims" has to take in
 * every sub-category under it.
 */
export async function loadCategories(tx: Prisma.TransactionClient) {
  const all = await tx.itemCategory.findMany({ select: { id: true, name: true, parentId: true } })
  const byId = new Map(all.map((c) => [c.id, c]))
  const mainOf = (id: string) => {
    let c = byId.get(id)
    for (let i = 0; c?.parentId && i < 10; i++) c = byId.get(c.parentId)
    return c?.name ?? ''
  }
  const names = (id: string) => {
    const own = byId.get(id)
    const main = mainOf(id)
    return { category: main, subCategory: own && own.name !== main ? own.name : '' }
  }
  /** The category and everything under it, or null for no filter. */
  const under = (id: string | undefined): string[] | null => {
    if (!id) return null
    const out = new Set([id])
    let grew = true
    while (grew) {
      grew = false
      for (const c of all) {
        if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
          out.add(c.id)
          grew = true
        }
      }
    }
    return [...out]
  }
  return { names, under }
}

/**
 * What kind of movement a ledger row is, in the words the stores use.
 *
 * Decided from the transaction type and the document it came from. Anything
 * that undoes a movement is filed with it, so each kind reads net: a floor
 * return is an issue undone, a sales return a despatch undone, a cancelled
 * GRN a purchase undone. Cutting and finished-goods receipts are made here,
 * not job work; moving stock between brand shares is its own kind, and nets
 * to nothing across the company (30 Nov 2026: these four were filed wrong).
 */
export type Bucket =
  | 'opening'
  | 'purchase'
  | 'customer'
  | 'issue'
  | 'production'
  | 'jobwork'
  | 'transfer'
  | 'reallocation'
  | 'adjustment'
  | 'stockin'
  | 'sale'

export function bucketOf(type: string, ref: string | null): Bucket {
  switch (type) {
    case 'OPENING':
      return 'opening'
    case 'PURCHASE':
      return 'purchase'
    case 'CUSTOMER_MATERIAL':
      return 'customer'
    case 'ISSUE':
      return 'issue'
    case 'PRODUCTION':
      // Goods back from a job worker; everything else is made here: cut panels, finished goods.
      return ref?.startsWith('JOB_WORK') ? 'jobwork' : 'production'
    case 'ADJUSTMENT':
      if (ref === 'STOCK_IN') return 'stockin'
      if (ref === 'CREDIT_NOTE_CANCEL') return 'sale'
      if (ref === 'FG_RECEIPT_CANCEL' || ref === 'CUTTING_CANCEL') return 'production'
      return 'adjustment'
    case 'SALE':
      return 'sale'
    case 'TRANSFER':
      return ref?.startsWith('JOB_WORK') ? 'jobwork' : 'transfer'
    case 'REALLOCATION':
      return 'reallocation'
    case 'RETURN':
      // A floor or a sample giving back what it was issued is the issue undone.
      if (ref === 'SAMPLING' || ref === 'MR_RETURN' || ref === 'MR_RETURN_CANCELLED') return 'issue'
      // A customer's goods coming back to us, or a challan cancelled, is the despatch undone.
      if (ref === 'CREDIT_NOTE' || ref === 'DELIVERY_CHALLAN_CANCEL') return 'sale'
      if (ref?.startsWith('CUSTOMER')) return 'customer'
      return 'purchase'
    default:
      return 'adjustment'
  }
}

export const BUCKET_LABEL: Record<Bucket, string> = {
  opening: 'Opening stock',
  purchase: 'Purchase / return',
  customer: 'Job Work In',
  issue: 'Issued to production',
  production: 'Made in production',
  jobwork: 'Job work',
  transfer: 'Store transfer',
  reallocation: 'Brand reallocation',
  adjustment: 'Stock adjustment',
  stockin: 'Stock in (no PO)',
  sale: 'Despatched',
}

export const BUCKET_TONE: Record<Bucket, Tone> = {
  opening: 'neutral',
  purchase: 'good',
  customer: 'info',
  issue: 'normal',
  production: 'good',
  jobwork: 'info',
  transfer: 'neutral',
  reallocation: 'neutral',
  adjustment: 'warn',
  stockin: 'info',
  sale: 'normal',
}

/** "₹12,34,567" for an insight sentence. */
export const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

/** A share as "42%", or a dash with nothing to divide by. */
export const pctOf = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}%` : '—'

// ── Brand, cost centre and kind of item (30 Nov 2026) ───────────────────────

/** Whose share: central stock (no brand yet) or one of our brands. */
export const brandShareFilter: ReportFilter = {
  key: 'brandId',
  label: 'Brand',
  type: 'select',
  optionsFrom: 'brands',
  options: [{ value: 'central', label: 'Central stock' }],
  help: 'Central stock is the company’s, for no brand yet',
}

/** The brand share asked for: undefined for every share, null for central stock. */
export function shareAsked(params: ReportParams): string | null | undefined {
  if (!params.brandId) return undefined
  return params.brandId === 'central' ? null : params.brandId
}

/** A department as a cost centre; choosing one takes in those that roll up into it. */
export const costCentreFilter: ReportFilter = {
  key: 'departmentId',
  label: 'Cost centre',
  type: 'select',
  optionsFrom: 'departments',
  wide: true,
  help: 'A department, with the departments that roll up into it',
}

/**
 * The departments as cost centres: each one's name and the one it rolls up
 * into, every department under one, and the tree in reading order — a
 * department, then those under it.
 */
export async function loadCostCentres(tx: Prisma.TransactionClient) {
  const all = await tx.department.findMany({ select: { id: true, name: true, code: true, parentId: true, isActive: true }, orderBy: { name: 'asc' } })
  const byId = new Map(all.map((d) => [d.id, d]))
  const childrenOf = (id: string | null) => all.filter((d) => (d.parentId ?? null) === id && (id === null || byId.has(id)))
  /** The department and every one under it. */
  const under = (id: string): string[] => {
    const out = [id]
    for (let i = 0; i < out.length; i++) for (const c of all) if (c.parentId === out[i] && !out.includes(c.id)) out.push(c.id)
    return out
  }
  /** Its parents, nearest first. */
  const above = (id: string): string[] => {
    const out: string[] = []
    let at = byId.get(id)?.parentId ?? null
    while (at && !out.includes(at) && out.length < 10) {
      out.push(at)
      at = byId.get(at)?.parentId ?? null
    }
    return out
  }
  // Reading order: each top department, then what is under it, depth-first.
  const ordered: Array<{ id: string; depth: number }> = []
  const walk = (id: string | null, depth: number) => {
    for (const d of childrenOf(id)) {
      if (ordered.some((o) => o.id === d.id)) continue
      ordered.push({ id: d.id, depth })
      walk(d.id, depth + 1)
    }
  }
  walk(null, 0)
  // A department whose parent is gone still has a place.
  for (const d of all) if (!ordered.some((o) => o.id === d.id)) ordered.push({ id: d.id, depth: 0 })
  return { byId, under, above, ordered, nameOf: (id: string) => byId.get(id)?.name ?? 'A department' }
}

/** Part of the design number or colour typed on the item: fabric is asked for by both. */
export const designNoFilter: ReportFilter = { key: 'designNo', label: 'Design No.', type: 'text', help: 'Part of a design number' }
export const colourFilter: ReportFilter = { key: 'colour', label: 'Colour', type: 'text', help: 'Part of a colour' }
/** The ILIKE pattern for a part typed into one of them, or null for none. */
export const partOf = (typed: string | undefined) => (typed?.trim() ? `%${typed.trim()}%` : null)

/** What an item is, for the kind filter: fabric and thread are told apart from other raw material. */
export const itemKindFilter: ReportFilter = {
  key: 'kind',
  label: 'What',
  type: 'select',
  options: [
    { value: 'FABRIC', label: 'Fabric' },
    { value: 'THREAD', label: 'Thread' },
    { value: 'RAW', label: 'Raw materials (all)' },
    { value: 'SEMI', label: 'Semi-finished' },
    { value: 'FG', label: 'Finished goods' },
  ],
  emptyLabel: 'Everything',
}

export type ItemKind = 'FABRIC' | 'THREAD' | 'RAW' | 'SEMI' | 'FG'
export const ITEM_KIND_WORDS: Record<ItemKind, string> = {
  FABRIC: 'Fabric',
  THREAD: 'Thread',
  RAW: 'Raw material',
  SEMI: 'Semi-finished',
  FG: 'Finished goods',
}

/**
 * What each item is, by its type and its category's whole line of parents —
 * fabric filed under "Raw Materials › Fabric › Cotton" is fabric. One rule
 * for every report, where each used to match one level up only.
 */
export async function loadItemKinds(tx: Prisma.TransactionClient) {
  const cats = await tx.itemCategory.findMany({ select: { id: true, name: true, parentId: true } })
  const byId = new Map(cats.map((c) => [c.id, c]))
  const line = (id: string | null) => {
    const names: string[] = []
    let c = id ? byId.get(id) : undefined
    for (let i = 0; c && i < 10; i++) {
      names.push(c.name)
      c = c.parentId ? byId.get(c.parentId) : undefined
    }
    return names
  }
  const kindOf = (type: string, categoryId: string | null): ItemKind => {
    if (type === 'FINISHED_GOOD') return 'FG'
    if (type === 'SEMI_FINISHED') return 'SEMI'
    const names = line(categoryId)
    if (names.some((n) => /fabric/i.test(n))) return 'FABRIC'
    if (names.some((n) => /thread/i.test(n))) return 'THREAD'
    return 'RAW'
  }
  /** Whether an item of this kind is wanted: RAW takes in fabric and thread. */
  const wanted = (asked: string | undefined, kind: ItemKind) =>
    !asked || asked === kind || (asked === 'RAW' && (kind === 'FABRIC' || kind === 'THREAD' || kind === 'RAW'))
  return { kindOf, wanted }
}
