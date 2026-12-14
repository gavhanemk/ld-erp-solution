import type { ReportColumn, ReportDefinition, ReportFilter, ReportParams } from '../types'
import { withSections } from '../sections'
import { round2 } from './shared'
import { rupees } from './inventory-shared'
import { masterCosting } from '../../services/styleCosting.service'

/**
 * Style Costing — the master report (14 Dec 2026, the owner: "every style in
 * one report, filters to see their data; not a report per style, not data
 * spread over sheets — one row per style, and one row per MO, two sheets in
 * one workbook"). The Production → Style Costing screen's own figures
 * (services/styleCosting masterCosting), for every style with an MO or a
 * sales order, narrowed by the filters:
 *
 *   - Style-wise: one row per style — orders, pieces, estimated and actual
 *     cost head by head, losses, sales and margin;
 *   - MO-wise: one row per MO — the same for the MO, its sales order's sales
 *     shared across the order's MOs by pieces planned.
 *
 * Its workbook is those two sheets and nothing else.
 */

const RIGHTS: Array<[string, string]> = [
  ['production.style-costing', 'view'],
  ['masters.costing', 'view'],
]
const MO_STATUS: Record<string, string> = {
  DRAFT: 'Draft',
  RELEASED: 'Released',
  CUTTING: 'Cutting',
  STITCHING: 'Stitching',
  FINISHING: 'Finishing',
  QC: 'QC',
  PACKING: 'Packing',
  COMPLETED: 'Completed',
  CLOSED: 'Closed',
  NOT_STARTED: 'Not in production yet',
  INVOICED: 'Invoiced without an SO',
}

const FILTERS: ReportFilter[] = [
  { key: 'style', label: 'Style', type: 'select', optionsFrom: 'styles', wide: true, emptyLabel: 'Every style' },
  { key: 'q', label: 'Style code or name', type: 'text' },
  { key: 'colour', label: 'Colour', type: 'text', help: 'One colour, as the style names it' },
  { key: 'customer', label: 'Customer', type: 'select', optionsFrom: 'customers', wide: true },
  { key: 'so', label: 'SO No.', type: 'text' },
  { key: 'mo', label: 'MO No.', type: 'text' },
  { key: 'from', label: 'From', type: 'date' },
  { key: 'to', label: 'To', type: 'date' },
]
const filterOf = (p: ReportParams) => ({
  styleId: p.style || undefined,
  styleQuery: p.q || undefined,
  colour: p.colour || undefined,
  customerId: p.customer || undefined,
  so: p.so || undefined,
  mo: p.mo || undefined,
  from: p.from || undefined,
  to: p.to || undefined,
})

const money = (key: string, label: string, total: 'sum' | 'none' = 'sum'): ReportColumn => ({ key, label, type: 'money', total })
const pcs = (key: string, label: string): ReportColumn => ({ key, label, type: 'integer', total: 'sum' })
/** The cost columns both sheets share, in the same order. */
const COST_COLUMNS: ReportColumn[] = [
  pcs('planned', 'Pcs Planned'),
  pcs('cut', 'Pcs Cut'),
  pcs('made', 'Pcs Made (A)'),
  pcs('madeB', 'Pcs Made (B)'),
  pcs('damaged', 'Pcs Damaged'),
  pcs('rejected', 'Pcs Rejected'),
  pcs('scrapped', 'Pcs Scrapped'),
  // Each cost head as a pair, estimated then actual, for comparing side by side.
  money('estFabric', 'Fabric (Estimated)'),
  money('fabric', 'Fabric (Actual)'),
  money('estTrims', 'Trims & Accessories (Estimated)'),
  money('trims', 'Trims & Accessories (Actual)'),
  money('estPacking', 'Packing Material (Estimated)'),
  money('packing', 'Packing Material (Actual)'),
  money('estMaterial', 'Material Total (Estimated)'),
  money('material', 'Material Total (Actual)'),
  money('estLabour', 'Labour (Estimated)'),
  money('labour', 'Labour (Actual)'),
  money('jobWork', 'Job Work (Actual)'),
  money('estOverhead', 'Overhead (Estimated)'),
  money('overhead', 'Overhead (Actual)'),
  money('estimate', 'Total Cost (Estimated, BOM)'),
  money('actual', 'Total Cost (Actual)'),
  money('difference', 'Actual − Estimated (completed)'),
  money('matQtyVar', 'Material Diff — Quantity (completed)'),
  money('matRateVar', 'Material Diff — Rate (completed)'),
  money('perPiece', 'Actual Cost / Pc Made', 'none'),
  money('overPlan', 'Material Beyond Plan'),
  money('scrappedValue', 'Scrapped Value'),
  money('bGradeValue', 'B-grade Value'),
  { key: 'ordered', label: 'Pcs Ordered', type: 'qty', total: 'sum' },
  money('orderValue', 'Order Value'),
  { key: 'invoicedQty', label: 'Pcs Invoiced', type: 'qty', total: 'sum' },
  money('invoiced', 'Invoiced'),
  money('costOfSold', 'Cost of Pcs Invoiced'),
  money('margin', 'Gross Margin'),
]
/** The Style-wise sheet: actual cost only (the owner, 14 Dec 2026: "show only actual cost per style"). */
const ESTIMATE_KEYS = new Set(['estFabric', 'estTrims', 'estPacking', 'estMaterial', 'estLabour', 'estOverhead', 'estimate', 'difference', 'matQtyVar', 'matRateVar'])
const ACTUAL_COLUMNS = COST_COLUMNS.filter((c) => !ESTIMATE_KEYS.has(c.key))
const STYLE_CAVEATS = [
  'Actual = material issued less returns at stock cost, labour (pieces done at each step of our floor × its rate; the BOM’s on pieces made where the floor recorded nothing), job work (bills, else charges booked on returns) and the BOM’s overhead on pieces made. A style with an MO still in production shows its cost so far.',
  'Sales are before GST; invoiced is less credit notes. Gross margin = invoiced − pieces invoiced × the actual cost a piece made of the order’s own MOs.',
  'Damaged, rejected, scrapped and B-grade pieces are valued at the BOM cost a piece. The MO-wise sheet sets each MO’s actual cost beside its BOM estimate.',
]
const CAVEATS = [
  'Estimated = the BOM version each MO line is made to × pieces planned. Actual = material issued less returns at stock cost, labour (pieces done at each step of our floor × its rate; the BOM’s on pieces made where the floor recorded nothing), job work (bills, else charges booked on returns) and the BOM’s overhead on pieces made.',
  'An MO still in production shows its cost so far; actual − estimated counts completed MOs only. Material is estimated from the BOM’s quantities size by size (as the plan and the issue take them) at the BOM’s rates; its difference is split into quantity (used more or less than planned, at the BOM’s rate) and rate (issued at a price other than the BOM’s).',
  'Sales are before GST; invoiced is less credit notes. Gross margin = invoiced − pieces invoiced × the actual cost a piece made of the order’s own MOs.',
  'Damaged, rejected, scrapped and B-grade pieces are valued at the BOM cost a piece.',
]

// ── Sheet 1: Style-wise, one row per style ─────────────────────────────────

const styleWise: ReportDefinition = {
  id: 'style-costing',
  module: 'production',
  title: 'Style Costing',
  description: 'One row per style: its SOs and MOs, pieces, actual cost head by head, losses, sales and gross margin.',
  filters: FILTERS,
  columns: [
    { key: 'sr', label: 'Sr. No.', type: 'integer', width: 7, total: 'none' },
    { key: 'styleCode', label: 'Style No.', type: 'text', width: 14 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 30 },
    { key: 'brand', label: 'Brand', type: 'text', width: 14 },
    { key: 'colours', label: 'Colours', type: 'text', width: 22 },
    { key: 'customers', label: 'Customers', type: 'integer', total: 'none' },
    { key: 'sos', label: 'SOs', type: 'integer', total: 'sum' },
    { key: 'mos', label: 'MOs', type: 'integer', total: 'sum' },
    { key: 'mosDone', label: 'MOs Completed', type: 'integer', total: 'sum' },
    ...ACTUAL_COLUMNS,
    { key: 'marginPct', label: 'Margin %', type: 'percent', total: 'none' },
  ],
  grids: false,
  register: {
    noun: { one: 'style', many: 'styles' },
    print: [
      { key: 'sr', label: 'Sr.' },
      { key: 'styleCode', sub: ['styleName'], label: 'Style', wrap: true, wide: true },
      { key: 'mos', sub: ['sos'], label: 'MOs', subLabel: 'SOs' },
      { key: 'made', sub: ['madeB'], label: 'Pcs Made', subLabel: 'B-grade' },
      { key: 'material' },
      { key: 'labour' },
      { key: 'jobWork' },
      { key: 'overhead' },
      { key: 'actual' },
      { key: 'perPiece', label: 'Actual / Pc' },
      { key: 'invoiced' },
      { key: 'margin', sub: ['marginPct'], label: 'Margin' },
    ],
    monthKey: false,
  },
  async run({ params, rowCap }) {
    const m = await masterCosting(filterOf(params))
    const rows = m.styles.map((s, i) => ({ ...s, sr: i + 1, marginPct: s.marginPct == null ? null : round2(s.marginPct) / 100 }))
    const sum = (k: string) => round2(rows.reduce((t, r) => t + Number((r as Record<string, unknown>)[k] ?? 0), 0))
    const invoiced = sum('invoiced')
    const margin = sum('margin')
    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: rows.length ? `${rows.length} ${rows.length === 1 ? 'style' : 'styles'}: actual cost so far ${rupees(sum('actual'))} on ${sum('made') + sum('madeB')} pieces made.` : 'No style matches these filters.',
        kpis: [
          { label: 'Styles', value: rows.length, format: 'integer', basis: `${sum('mos')} MOs, ${sum('sos')} SOs` },
          { label: 'Actual cost so far', value: sum('actual'), format: 'money', basis: `${sum('made') + sum('madeB')} pieces made` },
          { label: 'Invoiced', value: invoiced, format: 'money', basis: 'before GST, less credit notes' },
          { label: 'Gross margin', value: invoiced > 0 ? margin : null, format: 'money', basis: invoiced > 0 ? `${((margin / invoiced) * 100).toFixed(1)}% of invoiced` : 'nothing invoiced', tone: invoiced > 0 ? (margin < 0 ? 'bad' : 'good') : undefined },
        ],
        panels: [],
        insights: [],
        caveats: STYLE_CAVEATS,
      },
    }
  },
}

// ── Sheet 2: MO-wise, one row per MO ───────────────────────────────────────

const moWise: ReportDefinition = {
  id: 'style-costing',
  module: 'production',
  title: 'Style Costing',
  description: 'One row per MO of every style: customer, SO, pieces, estimated and actual cost head by head, losses, and its order’s sales shared by pieces planned.',
  filters: FILTERS,
  columns: [
    { key: 'styleCode', label: 'Style No.', type: 'text', width: 14 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 30 },
    { key: 'moNumber', label: 'MO No.', type: 'text', width: 15 },
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'statusText', label: 'Status', type: 'text', width: 14 },
    { key: 'customer', label: 'Customer', type: 'text', width: 26 },
    { key: 'soNumber', label: 'SO No.', type: 'text', width: 15 },
    { key: 'colours', label: 'Colours', type: 'text', width: 18 },
    { key: 'boms', label: 'BOM', type: 'text', width: 8 },
    ...COST_COLUMNS,
    { key: 'labourBasisText', label: 'Labour From', type: 'text', width: 14 },
    { key: 'note', label: 'Note', type: 'text', width: 40 },
  ],
  grids: false,
  register: {
    documentKey: 'styleCode',
    noun: { one: 'style', many: 'styles' },
    lineKeys: ['moNumber', 'date', 'statusText', 'customer', 'soNumber', 'planned', 'made', 'estimate', 'material', 'labour', 'jobWork', 'overhead', 'actual', 'invoiced', 'margin', 'note'],
    print: [
      { key: 'styleCode', sub: ['styleName'], label: 'Style', wrap: true, wide: true },
      { key: 'moNumber', sub: ['date', 'statusText'], label: 'MO', subLabel: 'Date · Status' },
      { key: 'customer', sub: ['soNumber'], subLabel: 'SO', wrap: true, wide: true },
      { key: 'planned', sub: ['made'], label: 'Pcs', subLabel: 'Made' },
      { key: 'estimate', label: 'Estimated' },
      { key: 'material' },
      { key: 'labour' },
      { key: 'jobWork' },
      { key: 'overhead' },
      { key: 'actual' },
      { key: 'invoiced' },
      { key: 'margin' },
    ],
    noteKey: 'note',
    monthKey: false,
  },
  async run({ params, rowCap }) {
    const m = await masterCosting(filterOf(params))
    const rows = m.mos.map((r) => ({
      ...r,
      statusText: MO_STATUS[String(r.status)] ?? String(r.status),
      labourBasisText: r.labourBasis === 'FLOOR' ? 'Production floor' : r.labourBasis === 'BOM' ? 'BOM, pieces made' : '',
      note: [
        r.kind === 'SO_ONLY' ? 'Sales order not in production yet.' : '',
        r.kind === 'INVOICE_ONLY' ? 'Invoiced without a sales order.' : '',
        r.salesShared ? 'Its order’s sales shared across the order’s MOs by pieces planned.' : '',
        r.kind === 'MO' && !r.done ? 'In production: cost so far.' : '',
      ]
        .filter(Boolean)
        .join(' '),
    }))
    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: rows.length ? `${m.mos.filter((r) => r.kind === 'MO').length} MOs of ${m.styles.length} ${m.styles.length === 1 ? 'style' : 'styles'}.` : 'No MO matches these filters.',
        kpis: [{ label: 'MOs', value: m.mos.filter((r) => r.kind === 'MO').length, format: 'integer', basis: `${m.styles.length} styles` }],
        panels: [],
        insights: [],
        caveats: CAVEATS,
      },
    }
  },
}

export const styleCostingReport = withSections(
  {
    id: 'style-costing',
    module: 'production',
    rights: RIGHTS,
    workbookAllTabs: true,
    workbookSummary: false,
    title: 'Style Costing',
    description:
      'Every style’s costing in one report: one row per style and one row per MO — orders, pieces, estimated and actual cost head by head, losses, sales and gross margin — narrowed by style, colour, customer, SO, MO and dates.',
  },
  [
    { key: 'styles', label: 'Style-wise', report: styleWise },
    { key: 'mos', label: 'MO-wise', report: moWise },
  ],
)
