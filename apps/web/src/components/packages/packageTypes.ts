import type { ShadeFields } from '@/lib/items'

/** What one labelled package physically is, in the words the store uses. */
export const PACK_TYPES = [
  { value: 'BOX', label: 'Box', one: 'box', many: 'boxes' },
  { value: 'ROLL', label: 'Roll', one: 'roll', many: 'rolls' },
  { value: 'CARTON', label: 'Carton', one: 'carton', many: 'cartons' },
  { value: 'BAG', label: 'Bag', one: 'bag', many: 'bags' },
  { value: 'BUNDLE', label: 'Bundle', one: 'bundle', many: 'bundles' },
  { value: 'PACKET', label: 'Packet', one: 'packet', many: 'packets' },
  { value: 'OTHER', label: 'Other', one: 'package', many: 'packages' },
] as const

/** "1 box", "3 boxes". */
export const packCount = (n: number, t: string) => {
  const p = PACK_TYPES.find((x) => x.value === t) ?? PACK_TYPES[6]
  return `${n} ${n === 1 ? p.one : p.many}`
}

export type PackType = (typeof PACK_TYPES)[number]['value']

export const packLabel = (t: string) => PACK_TYPES.find((p) => p.value === t)?.label ?? t

/**
 * What a package is, as a word in a heading: "Roll", "Carton" — "Package" for
 * one with no type of its own (18 Dec 2026, the owner: buttons in cartons were
 * called rolls). With `many`, the plural for a count: "Cartons", "Packages".
 */
export const packWord = (t: string | null | undefined, many = false) => {
  const p = PACK_TYPES.find((x) => x.value === t)
  if (!p || p.value === 'OTHER') return many ? 'Packages' : 'Package'
  return many ? p.many.charAt(0).toUpperCase() + p.many.slice(1) : p.label
}

export const STATUS: Record<string, { label: string; cls: string }> = {
  IN_STOCK: { label: 'In stock', cls: 'badge-success' },
  ON_FLOOR: { label: 'On the floor', cls: 'badge-info' },
  EMPTY: { label: 'Empty', cls: 'badge-neutral' },
  SPLIT: { label: 'Retired (split)', cls: 'badge-info' },
  MERGED: { label: 'Retired (put together)', cls: 'badge-info' },
  VOID: { label: 'Withdrawn', cls: 'badge-danger' },
}

export const qtyText = (n: number) => Number(n.toFixed(3)).toLocaleString('en-IN')

const round3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * `total` over `n` stickers, all the same but the last, which takes what does
 * not divide: 100 metres over 3 is 33.333, 33.333, 33.334. `places` is how
 * finely the item is counted: pieces and cartons (0) split whole, 10 over 3
 * being 3, 3 and 4 — never 3.333 of a carton.
 */
export function splitEvenly(total: number, n: number, places = 3): number[] {
  if (!(n >= 1) || !(total > 0)) return []
  const f = 10 ** places
  const each = Math.floor((total / n) * f + 1e-9) / f
  return [...Array<number>(n - 1).fill(each), round3(total - each * (n - 1))]
}

/** Sizes typed one by one — "98, 102 100.5" — as quantities, blanks and noughts left out. */
export const parseSizes = (text: string): number[] =>
  text
    .split(/[\s,;+]+/)
    .map(Number)
    .filter((q) => q > 0)
    .map(round3)

/**
 * A tab opened while the click is still fresh. A browser blocks a tab opened
 * after a save has come back, as though a page had popped it up on its own;
 * one opened on the click and filled in afterwards is allowed.
 */
export const openPrintTab = () => window.open('about:blank', '_blank')

/** Opens the stickers for these packages, ready to print: in the tab given, or a new one. */
export const printLabels = (ids: string[], tab?: Window | null) => {
  if (!ids.length) {
    tab?.close()
    return
  }
  const url = `/print/packages?ids=${ids.join(',')}`
  if (tab && !tab.closed) tab.location.href = url
  else window.open(url, '_blank')
}

/** Stock that went out on a document: an issue, a job-work challan, a return, a transfer. */
export type OutwardType = 'MR' | 'JOB_WORK' | 'PURCHASE_RETURN' | 'CUSTOMER_RETURN' | 'TRANSFER'
export interface OutwardRef {
  type: OutwardType
  id: string
  /** For a requisition issued more than once: what this issue handed over, "line:qty:store,…". */
  q?: string
}

/**
 * Opens the labels for what went out on a document, and the new stickers
 * for parts of packages that moved to another store, in one tab.
 */
export const printOutward = (out: OutwardRef | null, ids: string[], tab?: Window | null) => {
  if (!out) return printLabels(ids, tab)
  const qs = new URLSearchParams({ out: `${out.type}:${out.id}` })
  if (out.q) qs.set('q', out.q)
  if (ids.length) qs.set('ids', ids.join(','))
  const url = `/print/packages?${qs}`
  if (tab && !tab.closed) tab.location.href = url
  else window.open(url, '_blank')
}

export interface PackageMove {
  id: string
  type: string
  qty: number
  balanceAfter: number
  store: string
  toStore: string | null
  referenceType: string | null
  referenceId: string | null
  referenceNumber: string | null
  notes: string | null
  by: string | null
  createdAt: string
}

export interface PackageDetail {
  id: string
  code: string
  /** What its printed sticker's QR carries, word for word: the one drawn on screen scans the same. */
  qr?: string
  status: string
  packType: string
  qty: number
  initialQty: number
  unit: string
  lotNo: string | null
  /** Where in its store it sits: B-3. */
  rack: string | null
  notes: string | null
  sourceType: string
  createdAt: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  /** With a fabric's design and colour, a thread's colour. */
  item: { id: string; code: string; name: string; category: { name: string } | null; uom: { symbol: string } | null } & ShadeFields
  warehouse: { id: string; name: string }
  ownerCustomer: { id: string; name: string } | null
  parent: { id: string; code: string } | null
  children: Array<{ id: string; code: string; qty: string | number; status: string }>
  /** A retired sticker (split or put together): the stickers now on its stock. */
  replacedBy?: Array<{ code: string; qty: number }>
  /** Put together into this one. */
  mergedInto?: { id: string; code: string } | null
  /** Made by putting these together. */
  mergedFrom?: Array<{ id: string; code: string; initialQty: number | string }>
  /** Held: not issued until released. */
  held?: boolean
  /** A good, B-grade, rejected (R) or "To inspect" (Q: back from a job worker, waiting for inspection). */
  grade?: string
  /** Its lot was given at Job Work In receiving: shown, not edited. */
  lotLocked?: boolean
  /**
   * The roll it is: "Roll 2 of 3", and its receipt for Roll details — a
   * purchase receipt's (10 Dec 2026), or a Job Work In receipt's (18 Dec 2026).
   */
  roll?: { id: string; kind?: 'PURCHASE' | 'CUSTOMER'; grnId: string; rollNo: number; rollKey: string; of: number | null; inLot?: number | null } | null
  /** The barcode it already carried when it came in: scanning it finds this package. */
  barcode?: string | null
  /** Printed, then changed: what changed, to print again. */
  changedSincePrint?: string[]
  printCount?: number
  lastPrintedAt?: string | null
  /** The receipt it came on; `supplier` is the receipt's own (the same for one PO or several, 11 Dec 2026). */
  grn: { grnNumber: string; grnDate: string; po: { supplier: { name: string } | null } | null; supplier?: { name: string } | null } | null
  position: { inStore: number; inPackages: number; packages: number; loose: number }
  /** What else of this item is kept aside for other requisitions in this store, and what is left free — our own stock only; a customer's material is never reserved this way. */
  reservation: { reservedQty: number; freeQty: number } | null
  stores: Array<{ id: string; name: string }>
  /** The racks in use in its store, for the rack box to offer. */
  racks: string[]
  requisitions: Array<{
    lineId: string
    mrId: string
    mrNumber: string
    department: string
    owed: number
    requiredDate: string | null
    styleNo: string | null
    purpose: string | null
    moNumber: string | null
    soNumber: string | null
    customer: string | null
    sameStore: boolean
  }>
  moves: PackageMove[]
  newPackage?: { id: string; code: string } | null
  newPackages?: Array<{ id: string; code: string; qty: number }>
  /** Its category keeps a roll tracked on the floor after issue (docs/16 R2): issued to someone, by scan. */
  keepsOnFloor?: boolean
  /** Off the rack on the floor: who has it, a hand-over waiting, what is still to settle. */
  floor?: FloorState | null
  /** After a scanned issue: the part issued as a sticker of its own, and whom it went to. */
  newSticker?: { id: string; code: string; qty: number } | null
  onFloor?: { handoverId: string; to: string } | null
}

export interface FloorHandover {
  id: string
  from: string
  to: string
  status: 'IN_TRANSIT' | 'COUNTED' | 'CANCELLED'
  sentQty: number
  receivedQty: number | null
  shortQty: number
  excessQty: number
  settledQty: number
  /** Short or over still to settle. */
  openQty: number
  reference: string | null
  referenceType: string | null
  sentAt: string
  sentBy: string
  receivedAt: string | null
  receivedBy: string | null
  receivedById: string | null
  reason: { name: string; paidBy: string } | null
}

export interface FloorState {
  onFloor: boolean
  holder: { kind: string | null; id: string | null; name: string; since: string | null } | null
  mo: { id: string; moNumber: string } | null
  inTransit: { handoverId: string; from: string; to: string; toKind: string; sentQty: number; sentAt: string } | null
  wasteThreshold: number
  handovers: FloorHandover[]
}
