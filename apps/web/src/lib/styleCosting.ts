/**
 * Production → Style Costing: what GET /production/style-costing/:styleId
 * sends, and the sums the screen and its printed copy both make of it — the
 * MO filters, the totals, the customers and the material used item by item —
 * so the two can never disagree.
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

export interface Figures {
  material: number
  labour: number
  overhead: number
  cost: number
  price: number | null
  margin: number | null
}

export interface ColourCosting {
  colour: string | null
  bom: (Figures & { id: string; version: string; forAllColours: boolean; components: number; baseSize: string | null; approvedAt: string | null; approvedBy: string | null }) | null
  draft: { id: string; version: string } | null
}

export interface VersionRow extends Figures {
  id: string
  version: string
  colours: string[]
  status: 'DRAFT' | 'APPROVED' | 'OBSOLETE'
  createdAt: string
  approvedAt: string | null
  approvedBy: string | null
  copiedFrom: string | null
  previousVersion: string | null
  costChange: number | null
}

/** One MO of the style: who it is for, its pieces and its estimated cost. */
export interface OrderRow {
  id: string
  moNumber: string
  status: string
  date: string
  soNumber: string | null
  customerId: string | null
  customer: string
  jobWork: boolean
  colours: string[]
  versions: string[]
  planned: number
  made: number
  madeB: number
  /** Pieces planned × the cost per piece of each line's BOM version. */
  estimate: number
  /** False when a line has no BOM with a cost: the estimate leaves it out. */
  costed: boolean
  /** The BOM's labour and overhead for the pieces planned (no actual labour is recorded yet). */
  labourOverhead: number
  /** This style's share of the MO's pieces: below 1 when the MO makes other styles too. */
  share: number
  /** Material issued less floor returns, at stock cost (this style's share). */
  actualMaterial: number
  /** Job workers' processing bills before GST (this style's share). */
  jobWorkBilled: number
  /** Material + job work + the BOM's labour and overhead. */
  actual: number
}

/** One material on one MO: planned from its material plan, and issued less returns (this style's share). */
export interface MaterialRow {
  moId: string
  item: { id: string; code: string; name: string; designNo: string | null; color: string | null; uom: string | null; places: number; category: string }
  /** OWNED, or CUSTOMER_OWNED: a job-work customer's material, at no value to us. */
  ownership: string
  planned: number
  /** Extra approved for the MO on top of the BOM: it is in what was issued, not in what was planned. */
  extra: number
  issued: number
  /** What was issued less returns, at the cost it left the store at (₹). */
  value: number
}

export interface Costing {
  style: { id: string; code: string; name: string; garment: string | null; brand: string | null; sizeRun: string | null; colours: string[] }
  colours: ColourCosting[]
  versions: VersionRow[]
  orders: OrderRow[]
  materials: MaterialRow[]
}

export const MO_STATUS: Record<string, string> = {
  DRAFT: 'Draft',
  RELEASED: 'Released',
  CUTTING: 'Cutting',
  STITCHING: 'Stitching',
  FINISHING: 'Finishing',
  QC: 'QC',
  PACKING: 'Packing',
  COMPLETED: 'Completed',
  CLOSED: 'Closed',
}

/** An MO still being made: it has not used all it will yet, so it is compared only once completed. */
export const OPEN_MO = new Set(['DRAFT', 'RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING'])

/** Who an MO is for, as the customer filter keys it: a customer's id, else "Stock" or "Samples". */
export const customerKeyOf = (o: OrderRow) => o.customerId ?? o.customer

/** The day an MO was made, as the day reads here (yyyy-mm-dd), not in UTC. */
export const localDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA')

export interface OrderFilters {
  moQuery: string
  customerKey: string
  from: string
  to: string
}

/** The MOs the filters leave: MO or SO number, customer, and the day made between. */
export function filterOrders(orders: OrderRow[], f: OrderFilters) {
  const words = f.moQuery.trim().toLowerCase()
  return orders.filter(
    (o) =>
      (!words || o.moNumber.toLowerCase().includes(words) || (o.soNumber ?? '').toLowerCase().includes(words)) &&
      (!f.customerKey || customerKeyOf(o) === f.customerKey) &&
      (!f.from || localDay(o.date) >= f.from) &&
      (!f.to || localDay(o.date) <= f.to),
  )
}

/** The MOs' pieces and costs, added up. */
export function orderTotals(orders: OrderRow[]) {
  return orders.reduce(
    (t, o) => ({
      planned: t.planned + o.planned,
      made: t.made + o.made + o.madeB,
      estimate: t.estimate + o.estimate,
      material: t.material + o.actualMaterial,
      jobWork: t.jobWork + o.jobWorkBilled,
      labourOverhead: t.labourOverhead + o.labourOverhead,
      actual: t.actual + o.actual,
    }),
    { planned: 0, made: 0, estimate: 0, material: 0, jobWork: 0, labourOverhead: 0, actual: 0 },
  )
}

/** The same MOs, summed by customer (stock and samples as their own rows), most pieces first. */
export function byCustomerOf(orders: OrderRow[]) {
  const m = new Map<string, { key: string; customer: string; orders: number; planned: number; made: number; estimate: number }>()
  for (const o of orders) {
    const c = m.get(customerKeyOf(o)) ?? { key: customerKeyOf(o), customer: o.customer, orders: 0, planned: 0, made: 0, estimate: 0 }
    c.orders += 1
    c.planned += o.planned
    c.made += o.made + o.madeB
    c.estimate += o.estimate
    m.set(c.key, c)
  }
  return [...m.values()].sort((a, b) => b.planned - a.planned)
}

/** How many materials each MO had planned that the store never issued. */
export function notIssuedByMo(materials: MaterialRow[]) {
  const out = new Map<string, number>()
  for (const m of materials) if (m.planned > 0 && Math.abs(m.issued) < 0.0005) out.set(m.moId, (out.get(m.moId) ?? 0) + 1)
  return out
}

/**
 * The material of the MOs given, summed item by item (and whose it is), with
 * the difference from plan and its value at the rate it was issued at —
 * biggest overrun first.
 */
export function materialsByItem(materials: MaterialRow[], mos: OrderRow[]) {
  const ids = new Set(mos.map((o) => o.id))
  const sum = new Map<string, Omit<MaterialRow, 'moId'> & { key: string }>()
  for (const m of materials) {
    if (!ids.has(m.moId)) continue
    const key = `${m.item.id}|${m.ownership}`
    const a = sum.get(key) ?? { key, item: m.item, ownership: m.ownership, planned: 0, extra: 0, issued: 0, value: 0 }
    a.planned += m.planned
    a.extra += m.extra
    a.issued += m.issued
    a.value += m.value
    sum.set(key, a)
  }
  const rows = [...sum.values()]
    .map((a) => {
      const diff = Math.abs(a.issued - a.planned) < 0.0005 ? 0 : a.issued - a.planned
      // The difference valued at the rate it was issued at; nothing issued, no rate.
      const rate = a.issued > 0.0005 ? a.value / a.issued : null
      return { ...a, diff, diffPct: a.planned > 0 ? (diff / a.planned) * 100 : null, diffValue: rate == null ? null : diff * rate }
    })
    .sort((x, y) => (y.diffValue ?? 0) - (x.diffValue ?? 0) || x.item.code.localeCompare(y.item.code))
  const totals = rows.reduce(
    (t, r) => ({ value: t.value + r.value, over: t.over + Math.max(0, r.diffValue ?? 0), net: t.net + (r.diffValue ?? 0) }),
    { value: 0, over: 0, net: 0 },
  )
  return { rows, totals }
}
