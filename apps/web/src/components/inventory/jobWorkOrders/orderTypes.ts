/*
 * A job work order as the screens get it (docs/15): the agreement goods go out
 * on — job worker, process, rate, what goes and what comes back, by when.
 */

export type OrderStatus = 'DRAFT' | 'RELEASED' | 'IN_PROGRESS' | 'OPEN' | 'COMPLETED' | 'SHORT_CLOSED' | 'CLOSED' | 'CANCELLED'
export type RateBasis = 'PER_PIECE' | 'PER_DOZEN' | 'PER_METRE' | 'PER_KG' | 'LUMP_SUM' | 'PER_1000_STITCHES'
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
  /** On the Orders list: R17's figures, the same as every report's (null when nothing went out). */
  figures?: OrderFigures | null
  /** Wastage allowed at settle, % of what the pieces used (Part A), and its last change. */
  allowedWastagePct?: number
  lastWastageChange?: { oldPct: number; newPct: number; reason: string; at: string; by: string } | null
}

/** What kind of job work an order is (Part A, 2 Jan 2027). */
export type JobWorkType = 'COMPLETE_GARMENT' | 'CUTTING' | 'STITCHING' | 'PIECE_PROCESS' | 'FABRIC_PROCESS'

/** One row of what must come back: an MO line's colour and size, or an item; a fabric process's roll and rolls; its bundles. */
export interface OrderOutput {
  id: string
  lineNo: number
  qty: number
  color: string | null
  style: { code: string; name: string } | null
  item: OrderItem | null
  size: { id: string; code: string } | null
  moLineId: string | null
  roll: { id: string; code: string } | null
  rolls: number | null
  bundles: Array<{ id: string; code: string; pieces: number }>
  notes: string | null
  /** Came back the old way before the order was filled in (Part F): lowers Still due only. */
  receivedBefore?: number
  stillDue?: number
}

/** What went out, came back, was lost in process or lost, and is still out — in the line's unit (R17). */
export interface OrderFigures {
  sent: number
  received: number
  processLoss: number
  lost: number
  pending: number
}

/** GET /inventory/job-work/orders: the page, the tiles' counts and the filters' choices. */
export interface OrdersList {
  data: JobWorkOrder[]
  summary: { orders: number; jobWorkers: number; atJobWorker: number; pastDue: number; drafts: number }
  facets: { jobWorkers: Array<{ value: string; label: string; count: number }>; processes: Array<{ value: string; label: string; count: number }> }
  pagination: { totalPages: number; total: number }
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
  /** Made from an MO's Job Work Out request (31 Dec 2026): one outside process, or the complete outsource. */
  moScope?: 'COMPLETE' | 'PROCESS' | null
  /** A Production Floor order's MO step, and where its sends and returns are done (R58). */
  step: { id: string; name: string } | null
  floorLink: string | null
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
  /** On the Orders list, a Production Floor order's figures as one (its bundles have no lines). */
  floorFigures?: OrderFigures | null
  /** On the order page only: the challans that went out on it, newest first. */
  challans?: OrderChallan[]
  /** On the order page only: what came back on it, receipt by receipt, newest first. */
  receipts?: OrderReceipt[]
  /** On an MO request's page: its lines the MO no longer needs and nothing went on (owner, 2 Jan 2027). */
  staleLineIds?: string[]
  /** What kind of job work it is, and what must come back (Part A); null and empty on an order from before. */
  workType?: JobWorkType | null
  outputs?: OrderOutput[]
  /** On the order page: its materials whose BOM line carries its own waste. */
  bomWasteItemIds?: string[]
  /** An old order filled in (Part F), and when it came back the old way since. */
  filledInAt?: string | null
  piecesRecheckAt?: string | null
}

export interface OrderChallan {
  id: string
  challanNumber: string
  challanDate: string
  status: 'PENDING_APPROVAL' | 'SENT' | 'PARTLY_BACK' | 'CLOSED' | 'CANCELLED'
  /** REWORK: pieces sent back from the inspection hold, at no new charge. */
  purpose?: 'FRESH' | 'REWORK'
  from: string
  eWayRequired: boolean | null
  eWayBillNo: string | null
  lines: Array<{ item: string; qty: number; unit: string }>
}

/** Whether a receipt line waits for inspection (stock grade Q, "To inspect"). */
export type InspectionStatus = 'TO_INSPECT' | 'INSPECTED' | 'NOT_REQUIRED'

/** A receipt (JWR) on the order page, with its inspections (docs/15 Phase 3). */
export interface OrderReceipt {
  id: string
  returnNumber: string
  /** The Receive back it was saved in, with the other receipts it made (one print, cancelled together). */
  receiveNumber: string | null
  returnDate: string
  theirChallanNo: string | null
  challanNumber: string
  cancelled: boolean
  lines: Array<{
    item: string
    unit: string
    received: number
    theirQty: number | null
    processLoss: number
    /** Of it, above the order's allowed loss %: for the job worker's bill (Phase 4). */
    excessLoss: number
    /** What that excess loss was worth when it came back, frozen for the debit note. */
    excessLossValue: number
    damagedNotReturned: number
    /** Why, from Masters → Loss Reasons, and who pays. */
    damagedReason: string | null
    damagedPaidBy: LossReason['paidBy'] | null
    unworked: number
    inspectionStatus: InspectionStatus
  }>
  inspections: OrderInspection[]
}

/** An inspection (JWQ): its figures added up over the lines it covered. */
/** An inspection's outcomes in one unit: pieces and metres are never added together. */
export interface InspectionTotals {
  unit: string
  inspected: number
  passed: number
  rework: number
  rejected: number
  damaged: number
  bGrade: number
}

export interface OrderInspection {
  id: string
  inspectionNumber: string
  inspectionDate: string
  cancelled: boolean
  byUnit: InspectionTotals[]
}

/** An item as Receive back gets it. */
export interface BackItem {
  id: string
  code: string
  name: string
  color: string | null
  uom: { symbol: string } | null
}

/** One order line still out with a job worker (GET /inventory/job-work/receipts/pending). */
export interface PendingLine {
  orderLineId: string
  order: { id: string; orderNumber: string; process: string | null; mode: JobWorkMode; inspectionRequired: boolean; lossNormPct: number; rateBasis?: string }
  inputItem: BackItem
  outputItem: BackItem
  /** What comes back is fabric or pieces: which loss reasons apply to damage on it. */
  kind: 'FABRIC' | 'PIECES'
  /** The packs what comes back may be counted in (a box of 20), from its item's units (job work Part 4). */
  packs?: Array<{ uomId: string; symbol: string; factor: number; decimalPlaces: number; isDefault: boolean }>
  /** "Ours", or "Raymond's". */
  whose: string
  yieldPerInput: number
  /** Still out, in what went out. */
  pending: number
  /** What that makes, at the order's yield. */
  expectedBack: number
  /** The challan lines it is out on, oldest first. */
  challanLines: Array<{ id: string; challanNumber: string; challanDate: string; purpose: 'FRESH' | 'REWORK'; reworkRound: number; out: number; stickers: LineStickers | null }>
}

/** A challan line sent on stickers (docs/15 §24): its stickers still there, those closed by count, and the short held. */
export interface LineStickers {
  /** "JW-2627-0012/1". */
  label: string
  open: Array<{ id: string; code: string; lotNo: string | null; sent: number; qty: number }>
  closedByCount: Array<{ id: string; code: string; lotNo: string | null; qty: number }>
  shortHeld: number
}

/** A receipt line waiting for inspection (GET /inventory/job-work/receipts/to-inspect). */
export interface ToInspectLine {
  returnLineId: string
  returnId: string
  returnNumber: string
  returnDate: string
  theirChallanNo: string | null
  jobWorker: { id: string; name: string }
  challanNumber: string
  order: { id: string; orderNumber: string } | null
  process: string | null
  /** The process's checklist: every check answered at inspection. */
  checks: string[]
  item: { id: string; code: string; name: string; uom: { symbol: string } | null }
  /** Fabric or pieces: which loss reasons apply to it. */
  kind: 'FABRIC' | 'PIECES'
  store: { id: string; name: string }
  received: number
  inspected: number
  toInspect: number
  valuePerUnit: number | null
  reworkRound: number
  /** Another round of rework is allowed; past the limit, reject or B-grade. */
  reworkAllowed: boolean
  /** Its stickers waiting there, oldest first (docs/15 §24 B5): say which passed, went for rework or failed. */
  stickers?: Array<{ id: string; code: string; qty: number }>
}

/** Rework pieces still in the hold, waiting to go back to the job worker. */
export interface ReworkHeld {
  returnLineId: string
  returnId: string
  returnNumber: string
  jobWorker: { id: string; name: string }
  order: { id: string; orderNumber: string } | null
  item: { code: string; name: string; uom: { symbol: string } | null }
  store: { id: string; name: string }
  held: number
  nextRound: number
  /** The stickers held for rework on it: what goes back (docs/15 §24 B5). */
  stickers?: Array<{ id: string; code: string; qty: number }>
}

export interface ToInspect {
  lines: ToInspectLine[]
  rework: ReworkHeld[]
}

/**
 * Why pieces were rejected or damaged at inspection: a reason from Masters →
 * Loss Reasons (shared with sticker tracking), and who pays follows from it.
 */
export interface LossReason {
  id: string
  name: string
  paidBy: 'SUPPLIER' | 'CONTRACTOR' | 'VENDOR' | 'US'
  appliesTo: 'FABRIC' | 'PIECES' | 'BOTH'
}
export const PAID_BY: Record<LossReason['paidBy'], string> = {
  SUPPLIER: 'The supplier pays',
  CONTRACTOR: 'A contractor pays',
  VENDOR: 'The job worker pays',
  US: 'We bear it',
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
  PER_1000_STITCHES: 'per 1,000 stitches',
}

/** "₹4.50 a piece", or null when there is no rate (or it is not shown). */
export const rateText = (rate: number | null, basis: RateBasis) =>
  rate == null ? null : `₹${rate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${BASIS_WORDS[basis]}`

/** A process a job worker does for us, off the rate card (GET /orders/worker-processes). */
export interface WorkerProcess {
  jobWorkerId: string
  operationId: string
  process: string
  /** Null when it is not shown (no purchase view) or the card has several. */
  rate: number | null
  basis: RateBasis | null
  /** The card has a rate per style or item category, not one for the pair. */
  varies: boolean
}

export const WORKER_PROCESSES_URL = '/inventory/job-work/orders/worker-processes'

/** "₹4.50 a piece", "rate by style", or "on the rate card" when the rate is hidden. */
export const workerRateWords = (w: WorkerProcess) => (w.varies ? 'rate by style' : (w.basis && rateText(w.rate, w.basis)) || 'on the rate card')

/** A quantity as the mill writes it: no trailing zeros, Indian grouping. */
export const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** "Cotton Poplin — White" */
export const itemLabel = (i: { name: string; color?: string | null }) => (i.color && !i.name.includes(i.color) ? `${i.name} — ${i.color}` : i.name)
