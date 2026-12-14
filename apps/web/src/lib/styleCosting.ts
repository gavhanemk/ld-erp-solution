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
  /** Material + job work + labour + overhead, so far. */
  actual: number
  soId: string | null
  /** Pieces cut on the production floor (none on an MO not run step by step there). */
  cut: number
  /** The estimate's parts: the BOM's material — fabric, trims, packing — labour and overhead, for the pieces planned. */
  estMaterial: number
  estFabric: number
  estTrims: number
  estPacking: number
  estLabour: number
  estOverhead: number
  /** Material issued less returns, by kind (this style's share): they add up to actualMaterial. */
  fabric: number
  trims: number
  packing: number
  /** Pieces done at each in-house step × its rate (FLOOR); the BOM's labour × pieces made where the floor recorded nothing (BOM). */
  labour: number
  labourBasis: 'FLOOR' | 'BOM' | 'NONE'
  /** In-house steps that did pieces but have no rate: their work is not in the labour. */
  unrated: string[]
  /** The BOM's overhead × pieces made: no overhead is recorded against an MO. */
  overhead: number
  /** Pieces found damaged or rejected at a step (some later reworked), set aside as B-grade on the floor, and scrapped. */
  damaged: number
  rejected: number
  bGradeFloor: number
  scrapped: number
  /** Those pieces at the BOM cost per piece of the line's version. */
  damagedValue: number
  rejectedValue: number
  scrappedValue: number
  /** The material difference's parts: quantity (more or less than planned, at the BOM's rate) and rate (issued at another price). */
  matQtyVar: number
  matRateVar: number
}

/** The style's sales on one sales order (or invoiced without one): ordered, and invoiced less credit notes, before GST. */
export interface SaleRow {
  soId: string | null
  soNumber: string | null
  date: string
  status: string | null
  customerId: string | null
  customer: string
  jobWork: boolean
  ordered: number
  orderValue: number
  invoicedQty: number
  invoiced: number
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
  sales: SaleRow[]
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
  /** Part of an SO number. */
  soQuery?: string
  /** Part of an MO number. */
  moQuery: string
  customerKey: string
  from: string
  to: string
}

/** The MOs the filters leave: SO number, MO number, customer, and the day made between. */
export function filterOrders(orders: OrderRow[], f: OrderFilters) {
  const mo = f.moQuery.trim().toLowerCase()
  const so = (f.soQuery ?? '').trim().toLowerCase()
  return orders.filter(
    (o) =>
      (!mo || o.moNumber.toLowerCase().includes(mo)) &&
      (!so || (o.soNumber ?? '').toLowerCase().includes(so)) &&
      (!f.customerKey || customerKeyOf(o) === f.customerKey) &&
      (!f.from || localDay(o.date) >= f.from) &&
      (!f.to || localDay(o.date) <= f.to),
  )
}

/**
 * The sales the same filters leave: SO number, customer, the day ordered
 * between — and, with an MO asked for, only the orders those MOs were made
 * for.
 */
export function filterSales(sales: SaleRow[], f: OrderFilters, mos: OrderRow[]) {
  const so = (f.soQuery ?? '').trim().toLowerCase()
  const forMos = f.moQuery.trim() ? new Set(mos.map((o) => o.soId).filter(Boolean)) : null
  return sales.filter(
    (r) =>
      (!so || (r.soNumber ?? '').toLowerCase().includes(so)) &&
      (!f.customerKey || (r.customerId ?? r.customer) === f.customerKey) &&
      (!f.from || localDay(r.date) >= f.from) &&
      (!f.to || localDay(r.date) <= f.to) &&
      (!forMos || (r.soId != null && forMos.has(r.soId))),
  )
}

/** The cost heads of the MOs given, estimated (BOM, pieces planned) against actual (so far). */
export function costHeads(orders: OrderRow[]) {
  const sum = (k: keyof OrderRow) => orders.reduce((t, o) => t + Number(o[k] ?? 0), 0)
  const made = orders.reduce((t, o) => t + o.made + o.madeB, 0)
  const rows = [
    { key: 'fabric', label: 'Fabric', est: sum('estFabric'), actual: sum('fabric') },
    { key: 'trims', label: 'Trims & accessories', est: sum('estTrims'), actual: sum('trims') },
    { key: 'packing', label: 'Packing material', est: sum('estPacking'), actual: sum('packing') },
    { key: 'material', label: 'Material', est: sum('estMaterial'), actual: sum('actualMaterial'), subtotal: true },
    { key: 'labour', label: 'Labour', est: sum('estLabour'), actual: sum('labour') },
    // A BOM prices an outside step as labour: there is no estimate of job work of its own.
    { key: 'jobWork', label: 'Job work', est: null as number | null, actual: sum('jobWorkBilled') },
    { key: 'overhead', label: 'Overhead', est: sum('estOverhead'), actual: sum('overhead') },
    { key: 'total', label: 'Total cost', est: sum('estimate'), actual: sum('actual'), total: true },
  ]
  return { rows, made }
}

/** What was lost on the MOs given: pieces, and their value at the BOM's cost a piece. */
export function lossesOf(orders: OrderRow[]) {
  const sum = (k: keyof OrderRow) => orders.reduce((t, o) => t + Number(o[k] ?? 0), 0)
  const bGrade = orders.reduce((t, o) => t + Math.max(o.bGradeFloor, o.madeB), 0)
  // B-grade at the BOM cost a piece too: made in full, sold for less.
  const bGradeValue = orders.reduce((t, o) => {
    const pc = o.planned > 0 ? o.estimate / o.planned : 0
    return t + Math.max(o.bGradeFloor, o.madeB) * pc
  }, 0)
  return {
    damaged: { pieces: sum('damaged'), value: sum('damagedValue') },
    rejected: { pieces: sum('rejected'), value: sum('rejectedValue') },
    scrapped: { pieces: sum('scrapped'), value: sum('scrappedValue') },
    bGrade: { pieces: bGrade, value: bGradeValue },
  }
}

/** The actual cost a piece made, of the MOs given that have made any. */
export function costPerPieceOf(orders: OrderRow[]) {
  const making = orders.filter((o) => o.made + o.madeB > 0)
  const made = making.reduce((t, o) => t + o.made + o.madeB, 0)
  return made > 0 ? making.reduce((t, o) => t + o.actual, 0) / made : null
}

/**
 * One sales order's margin: invoiced less the pieces invoiced × the actual
 * cost a piece made of its own MOs — or, where none of its MOs has made
 * anything (or it was invoiced without an order), of all the style's.
 */
export function saleMargin(r: SaleRow, orders: OrderRow[], stylePerPiece: number | null) {
  const own = r.soId ? costPerPieceOf(orders.filter((o) => o.soId === r.soId)) : null
  const perPiece = own ?? stylePerPiece
  const cost = perPiece == null ? null : r.invoicedQty * perPiece
  return { perPiece, own: own != null, cost, margin: cost == null ? null : r.invoiced - cost }
}

/** Sales against cost, for the sales orders given: invoiced, the cost of the pieces invoiced, and the margin. */
export function marginOf(sales: SaleRow[], orders: OrderRow[]) {
  const perPiece = costPerPieceOf(orders)
  const ordered = sales.reduce((t, r) => t + r.ordered, 0)
  const orderValue = sales.reduce((t, r) => t + r.orderValue, 0)
  const invoicedQty = sales.reduce((t, r) => t + r.invoicedQty, 0)
  const invoiced = sales.reduce((t, r) => t + r.invoiced, 0)
  const each = sales.map((r) => saleMargin(r, orders, perPiece))
  const costOfSold = invoicedQty > 0 && each.every((m) => m.cost != null) ? each.reduce((t, m) => t + (m.cost ?? 0), 0) : invoicedQty > 0 ? null : 0
  const margin = costOfSold == null ? null : invoiced - costOfSold
  return { ordered, orderValue, invoicedQty, invoiced, perPiece, costOfSold, margin, marginPct: margin != null && invoiced > 0 ? (margin / invoiced) * 100 : null }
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

/** The figures every master row carries: pieces, the estimate and the actual cost head by head, losses and sales. */
export interface MasterFigures {
  planned: number
  cut: number
  made: number
  madeB: number
  damaged: number
  rejected: number
  scrapped: number
  bGrade: number
  estimate: number
  estMaterial: number
  estFabric: number
  estTrims: number
  estPacking: number
  estLabour: number
  estOverhead: number
  fabric: number
  trims: number
  packing: number
  material: number
  labour: number
  jobWork: number
  overhead: number
  actual: number
  damagedValue: number
  rejectedValue: number
  scrappedValue: number
  bGradeValue: number
  /** Material issued beyond the MO's plan, at the rate it was issued at. */
  overPlan: number
  /** The material difference on completed MOs, in its two parts: quantity (used more or less than planned) and rate (issued at a price other than the BOM's). */
  matQtyVar: number
  matRateVar: number
  ordered: number
  orderValue: number
  invoicedQty: number
  invoiced: number
  /** Pieces invoiced × the actual cost a piece made of the order's own MOs. */
  costOfSold: number
  margin: number
}

/** One style in the master report: its whole history, as filtered. */
export interface MasterStyle extends MasterFigures {
  styleId: string
  styleCode: string
  styleName: string
  brand: string
  colours: string
  sos: number
  mos: number
  mosDone: number
  customers: number
  doneEstimate: number
  doneActual: number
  /** Actual − estimated over its completed MOs; null with none completed. */
  difference: number | null
  perPiece: number | null
  marginPct: number | null
  madeAll: number
}

/**
 * One row of the master report's MO-wise table: an MO (its order's sales
 * shared across the order's MOs by pieces planned), an order not in
 * production yet, or an invoice without an order.
 */
export interface MasterMo extends MasterFigures {
  kind: 'MO' | 'SO_ONLY' | 'INVOICE_ONLY'
  styleId: string
  styleCode: string
  styleName: string
  brand: string
  moId: string | null
  moNumber: string | null
  date: string
  status: string
  done: boolean
  soNumber: string | null
  customerId: string | null
  customer: string
  jobWorkOrder: boolean
  colours: string
  boms: string
  labourBasis: 'FLOOR' | 'BOM' | 'NONE'
  difference: number | null
  perPiece: number | null
  salesShared: boolean
}

export interface MasterCosting {
  styles: MasterStyle[]
  mos: MasterMo[]
}

/** The master figures added up. */
export function sumFigures<T extends MasterFigures>(rows: T[]): MasterFigures {
  const keys: Array<keyof MasterFigures> = [
    'planned', 'cut', 'made', 'madeB', 'damaged', 'rejected', 'scrapped', 'bGrade',
    'estimate', 'estMaterial', 'estFabric', 'estTrims', 'estPacking', 'estLabour', 'estOverhead',
    'fabric', 'trims', 'packing', 'material', 'labour', 'jobWork', 'overhead', 'actual',
    'damagedValue', 'rejectedValue', 'scrappedValue', 'bGradeValue', 'overPlan', 'matQtyVar', 'matRateVar',
    'ordered', 'orderValue', 'invoicedQty', 'invoiced', 'costOfSold', 'margin',
  ]
  const out = Object.fromEntries(keys.map((k) => [k, 0])) as unknown as MasterFigures
  for (const r of rows) for (const k of keys) out[k] += Number(r[k] ?? 0)
  return out
}
