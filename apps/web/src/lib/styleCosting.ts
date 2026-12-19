/**
 * Production → Style Costing: the register as GET
 * /production/style-costing/register sends it — one row per MO, laid out as
 * the owner's sample (14 Dec 2026) — and the Grand Total the screen and its
 * printed copy both make of it, so the two can never disagree.
 */

/** A style to pick, as GET /production/style-costing/styles gives it. */
export interface StyleChoice {
  id: string
  code: string
  name: string
  colours: string[]
  brand: string | null
  boms: number
}

/** An MO's status as the register names it. */
export type RegisterStatus = 'Planned' | 'Released' | 'In Production' | 'Completed' | 'Short-Closed'

/** The register's figures, a row's or a total's. */
export interface RegisterFigures {
  orderQty: number
  producedQty: number
  pendingQty: number
  fabricIssuedMtr: number
  fabricConsumedMtr: number
  materialIssued: number
  materialConsumed: number
  fabric: number
  trims: number
  /** Packing material. */
  accessories: number
  labour: number
  jobWork: number
  overhead: number
  wastageMtr: number
  wastageCost: number
  damagedQty: number
  damagedCost: number
  rejectedQty: number
  rejectedCost: number
  shortageMtr: number
  shortageCost: number
  actual: number
  /** Closed MOs only (Completed, Short-Closed); null for an open one. */
  costPerPc: number | null
}

/**
 * One colour of an MO's pieces (19 Dec 2026, the owner: colour-wise sub
 * rows). Order Qty and Produced Qty are this colour's own; every other
 * figure is the MO's, shared out by this colour's share of its Order Qty —
 * the store and the floor do not keep fabric, labour or losses apart by
 * colour.
 */
export interface RegisterColourRow extends RegisterFigures {
  colours: string
  /** This colour's own finished-good item (its SKU), where the style has one. */
  itemCode: string | null
  bomVersion: string
  status: RegisterStatus | string
}

/** One MO. */
export interface RegisterRow extends RegisterFigures {
  sr: number
  styleId: string
  styleCode: string
  styleName: string
  moId: string
  customerId: string | null
  customer: string
  soNumber: string | null
  moNumber: string
  date: string
  colours: string
  bomVersion: string
  status: RegisterStatus | string
  closed: boolean
  colourSplit: RegisterColourRow[]
}

export interface CostingRegister {
  rows: RegisterRow[]
  styles: Array<{ styleId: string; styleCode: string; styleName: string; activeBoms: Array<{ version: string; approvedAt: string | null }> }>
  /** yyyy-mm-dd, as the day reads in India. */
  period: { from: string | null; to: string }
}

const SUMMED = [
  'orderQty', 'producedQty', 'pendingQty', 'fabricIssuedMtr', 'fabricConsumedMtr', 'materialIssued', 'materialConsumed',
  'fabric', 'trims', 'accessories', 'labour', 'jobWork', 'overhead',
  'wastageMtr', 'wastageCost', 'damagedQty', 'damagedCost', 'rejectedQty', 'rejectedCost', 'shortageMtr', 'shortageCost',
  'actual',
] as const

/**
 * The Grand Total, as the sample works it out: every column summed; cost per
 * piece from closed MOs only.
 */
export function registerTotal(rows: RegisterRow[]): RegisterFigures {
  const t = Object.fromEntries(SUMMED.map((k) => [k, rows.reduce((s, r) => s + (r[k] ?? 0), 0)])) as Record<(typeof SUMMED)[number], number>
  const closed = rows.filter((r) => r.closed)
  const cActual = closed.reduce((s, r) => s + r.actual, 0)
  const cProduced = closed.reduce((s, r) => s + r.producedQty, 0)
  return {
    ...t,
    costPerPc: cProduced > 0 ? cActual / cProduced : null,
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 2026-12-14 → 14-Dec-2026. */
export const dmy = (day: string) => {
  const [y, m, d] = day.slice(0, 10).split('-')
  return `${d}-${MONTHS[Number(m) - 1]}-${y}`
}
/** A moment, as its day reads in India: 14-Dec-2026. */
export const dmyOf = (iso: string) => dmy(new Date(new Date(iso).getTime() + 330 * 60_000).toISOString())

/**
 * A style's earliest and latest production date, as one short line — the
 * same month stays written once: "12–15 Dec 2026", not two full dates
 * fighting the Production Date column for room.
 */
export function stylePeriod(fromIso: string, toIso: string): string {
  if (!fromIso) return '—'
  if (fromIso === toIso) return dmyOf(fromIso)
  const ist = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000)
  const a = ist(fromIso)
  const b = ist(toIso)
  if (a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth()) {
    return `${a.getUTCDate()}–${b.getUTCDate()} ${MONTHS[a.getUTCMonth()]} ${a.getUTCFullYear()}`
  }
  return `${dmyOf(fromIso)} – ${dmyOf(toIso)}`
}

/** The sample's six column groups, and the columns under each, in order. */
export const REGISTER_GROUPS: Array<{ label: string; tone: string; cols: Array<{ key: string; head: string; kind: 'int' | 'text' | 'mtr' | 'money' }> }> = [
  {
    label: 'Production Record',
    tone: 'slate',
    cols: [
      { key: 'sr', head: 'Sr.', kind: 'int' },
      { key: 'styleCode', head: 'Style Code', kind: 'text' },
      { key: 'styleName', head: 'Style Name', kind: 'text' },
      { key: 'customer', head: 'Customer Name', kind: 'text' },
      { key: 'soNumber', head: 'SO No.', kind: 'text' },
      { key: 'moNumber', head: 'MO No.', kind: 'text' },
      { key: 'date', head: 'Production Date', kind: 'text' },
      { key: 'colours', head: 'Colour', kind: 'text' },
      { key: 'bomVersion', head: 'BOM Ver.', kind: 'text' },
      { key: 'status', head: 'Status', kind: 'text' },
    ],
  },
  {
    label: 'Order & Production',
    tone: 'sky',
    cols: [
      { key: 'orderQty', head: 'Order Qty', kind: 'int' },
      { key: 'producedQty', head: 'Produced Qty', kind: 'int' },
      { key: 'pendingQty', head: 'Pending Qty', kind: 'int' },
    ],
  },
  {
    label: 'Material Issue & Consumption',
    tone: 'teal',
    cols: [
      { key: 'fabricIssuedMtr', head: 'Fabric Issued (Mtr)', kind: 'mtr' },
      { key: 'fabricConsumedMtr', head: 'Fabric Consumed (Mtr)', kind: 'mtr' },
      { key: 'materialIssued', head: 'Material Issued ₹', kind: 'money' },
      { key: 'materialConsumed', head: 'Material Consumed ₹', kind: 'money' },
    ],
  },
  {
    label: 'Actual Cost Break-up',
    tone: 'green',
    cols: [
      { key: 'fabric', head: 'Fabric Cost ₹', kind: 'money' },
      { key: 'trims', head: 'Trims Cost ₹', kind: 'money' },
      { key: 'accessories', head: 'Accessories Cost ₹', kind: 'money' },
      { key: 'labour', head: 'Labour Cost ₹', kind: 'money' },
      { key: 'jobWork', head: 'Job Work Cost ₹', kind: 'money' },
      { key: 'overhead', head: 'Overhead Cost ₹', kind: 'money' },
    ],
  },
  {
    label: 'Wastage, Damage, Rejection & Shortage',
    tone: 'rose',
    cols: [
      { key: 'wastageMtr', head: 'Wastage Qty (Mtr)', kind: 'mtr' },
      { key: 'wastageCost', head: 'Wastage Cost ₹', kind: 'money' },
      { key: 'damagedQty', head: 'Damaged Qty', kind: 'int' },
      { key: 'damagedCost', head: 'Damaged Cost ₹', kind: 'money' },
      { key: 'rejectedQty', head: 'Rejected Qty', kind: 'int' },
      { key: 'rejectedCost', head: 'Rejected Cost ₹', kind: 'money' },
      { key: 'shortageMtr', head: 'Shortage Qty (Mtr)', kind: 'mtr' },
      { key: 'shortageCost', head: 'Shortage Cost ₹', kind: 'money' },
    ],
  },
  {
    label: 'Totals',
    tone: 'indigo',
    cols: [
      { key: 'actual', head: 'Total Actual Cost ₹', kind: 'money' },
      { key: 'costPerPc', head: 'Cost per Pc ₹', kind: 'money' },
    ],
  },
]
