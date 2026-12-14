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
  estimate: number
  actual: number
  /** Closed MOs only (Completed, Short-Closed); null for an open one. */
  costPerPc: number | null
  variance: number | null
  /** A fraction: 0.021 is 2.1%. */
  variancePct: number | null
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
  'estimate', 'actual',
] as const

/**
 * The Grand Total, as the sample works it out: every column summed; cost per
 * piece, variance and variance % from closed MOs only.
 */
export function registerTotal(rows: RegisterRow[]): RegisterFigures {
  const t = Object.fromEntries(SUMMED.map((k) => [k, rows.reduce((s, r) => s + (r[k] ?? 0), 0)])) as Record<(typeof SUMMED)[number], number>
  const closed = rows.filter((r) => r.closed)
  const cActual = closed.reduce((s, r) => s + r.actual, 0)
  const cProduced = closed.reduce((s, r) => s + r.producedQty, 0)
  const cEst = closed.reduce((s, r) => s + r.estimate, 0)
  return {
    ...t,
    costPerPc: cProduced > 0 ? cActual / cProduced : null,
    variance: closed.length ? cActual - cEst : null,
    variancePct: cEst > 0 ? (cActual - cEst) / cEst : null,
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
    label: 'Totals & Variance',
    tone: 'indigo',
    cols: [
      { key: 'estimate', head: 'Total Est. Cost ₹', kind: 'money' },
      { key: 'actual', head: 'Total Actual Cost ₹', kind: 'money' },
      { key: 'costPerPc', head: 'Cost per Pc ₹', kind: 'money' },
      { key: 'variance', head: 'Cost Variance ₹', kind: 'money' },
      { key: 'variancePct', head: 'Variance %', kind: 'money' },
    ],
  },
]

/** How the figures are worked out, as the Excel's notes say it. */
export const REGISTER_NOTES = [
  'Total Est. Cost = the MO’s own BOM version for the Order Qty (material by the BOM’s quantities size by size, at its rates; its labour and overhead). Total Actual Cost = Fabric + Trims + Accessories + Labour + Job Work + Overhead.',
  'Cost per Pc and Cost Variance (Actual − Est.) are shown for closed MOs (Completed / Short-Closed) only. Open MOs show cost booked to date. The Grand Total’s Cost per Pc, Cost Variance and Variance % use closed MOs only.',
  'Wastage / Shortage Qty = fabric metres from cutting, valued at the fabric’s issue rate. Damaged / Rejected Cost = pcs × the MO’s actual cost per cut pc.',
  'Material Consumed + Wastage Cost + Shortage Cost = Fabric + Trims + Accessories Cost. Material Issued is before returns from the floor. Accessories = packing material. Red variance = over BOM, green = under BOM.',
  'Labour = pieces done at each step of the production floor × its rate (the BOM’s, for pieces made, where the floor recorded none). Job Work = the job workers’ bills, else the charges booked on returns. Overhead = the BOM’s overhead × pieces made.',
]
