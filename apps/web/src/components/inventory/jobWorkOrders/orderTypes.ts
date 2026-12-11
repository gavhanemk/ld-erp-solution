/*
 * A job work order as the screens get it (docs/15): the agreement goods go out
 * on — job worker, process, rate, what goes and what comes back, by when.
 */

export type OrderStatus = 'DRAFT' | 'RELEASED' | 'IN_PROGRESS' | 'OPEN' | 'COMPLETED' | 'SHORT_CLOSED' | 'CLOSED' | 'CANCELLED'
export type RateBasis = 'PER_PIECE' | 'PER_DOZEN' | 'PER_METRE' | 'PER_KG' | 'LUMP_SUM'
export type JobWorkMode = 'SAME_ITEM' | 'CONVERTS'

export interface OrderItem {
  id: string
  code: string
  name: string
  color: string | null
  uom: { symbol: string } | null
}

export interface OrderLine {
  id: string
  lineNo: number
  inputItem: OrderItem
  inputSize: { id: string; code: string } | null
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomer: { id: string; name: string } | null
  plannedQty: number
  /** On challans not cancelled (R17 "Sent"), and what is still to go out. */
  sentQty: number
  toSendQty: number
  outputItem: OrderItem
  outputSize: { id: string; code: string } | null
  yieldPerInput: number
  expectedOutputQty: number
  notes: string | null
}

export interface JobWorkOrder {
  id: string
  orderNumber: string
  source: 'STORE' | 'FLOOR'
  status: OrderStatus
  jobWorker: { id: string; code: string; name: string }
  process: { id: string; code: string; name: string } | null
  mode: JobWorkMode
  mo: { id: string; moNumber: string } | null
  so: { id: string; soNumber: string; customer: string } | null
  /** Null for anyone who may not see purchase money — never zero. */
  rate: number | null
  rateBasis: RateBasis
  rateSource: string | null
  /** No rate found: billing waits until one is set. */
  needsRate: boolean
  rateByHand: boolean
  lossNormPct: number
  inspectionRequired: boolean
  expectedBy: string | null
  notes: string | null
  isLegacy: boolean
  createdAt: string
  createdBy: { id: string; name: string }
  releasedAt: string | null
  releasedBy: string | null
  cancelledAt: string | null
  cancelledBy: string | null
  cancelReason: string | null
  closedAt: string | null
  lines: OrderLine[]
  /** On the order page only: the challans that went out on it, newest first. */
  challans?: OrderChallan[]
}

export interface OrderChallan {
  id: string
  challanNumber: string
  challanDate: string
  status: 'PENDING_APPROVAL' | 'SENT' | 'PARTLY_BACK' | 'CLOSED' | 'CANCELLED'
  from: string
  eWayRequired: boolean | null
  eWayBillNo: string | null
  lines: Array<{ item: string; qty: number; unit: string }>
}

/** What Send out reads once a job worker is picked (GET /inventory/job-work/orders/sending). */
export interface Sending {
  stores: Array<{ id: string; name: string; distanceKm: number | null }>
  orders: JobWorkOrder[]
  pending: { perUnit: Array<{ unit: string; qty: number }>; oldestDays: number | null }
}

/** The status badges of docs/15 §4. */
export const ORDER_STATUS: Record<OrderStatus, { label: string; cls: string }> = {
  DRAFT: { label: 'Draft', cls: 'badge-neutral' },
  RELEASED: { label: 'Released', cls: 'badge-info' },
  IN_PROGRESS: { label: 'At job worker', cls: 'badge-purple' },
  OPEN: { label: 'At job worker', cls: 'badge-purple' },
  COMPLETED: { label: 'Completed', cls: 'badge-success' },
  SHORT_CLOSED: { label: 'Short-closed', cls: 'badge-neutral' },
  CLOSED: { label: 'Closed', cls: 'badge-neutral' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-neutral' },
}

export const BASIS_WORDS: Record<RateBasis, string> = {
  PER_PIECE: 'a piece',
  PER_DOZEN: 'a dozen',
  PER_METRE: 'a metre',
  PER_KG: 'a kg',
  LUMP_SUM: 'lump sum',
}

/** "₹4.50 a piece", or null when there is no rate (or it is not shown). */
export const rateText = (rate: number | null, basis: RateBasis) =>
  rate == null ? null : `₹${rate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${BASIS_WORDS[basis]}`

/** A quantity as the mill writes it: no trailing zeros, Indian grouping. */
export const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** "Cotton Poplin — White" */
export const itemLabel = (i: { name: string; color?: string | null }) => (i.color && !i.name.includes(i.color) ? `${i.name} — ${i.color}` : i.name)
