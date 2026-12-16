import type { ReportColumn, ReportDefinition, ReportFilter, ReportParams } from '../types'
import { round2 } from './shared'
import { rupees } from './inventory-shared'
import { STYLE_COSTING_DETAIL_NOTES } from '@ld-erp/shared'
import { costingRegister } from '../../services/styleCosting.service'
import { buildStyleCostingStyleWorkbook, buildStyleCostingWorkbook, dmy } from '../workbook/styleCosting'

/**
 * Style Costing — the register, as the owner's own sample lays it out
 * ("Master Style Costing - Sample Export.xlsx", 14 Dec 2026: "create exact
 * same report"): one row per MO of every style the filters leave — the order
 * and its production, material issued and consumed, the actual cost head by
 * head, wastage, damage, rejection and shortage, and the total against the
 * BOM. The Production → Style Costing screen's own rows
 * (services/styleCosting costingRegister). Its workbook is the sample's
 * design, every style on the one sheet.
 */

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
const mtr = (key: string, label: string): ReportColumn => ({ key, label, type: 'qty', unit: 'mtr', total: 'sum' })

/** The day as it reads in India. */
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)

export const styleCostingReport: ReportDefinition = {
  id: 'style-costing',
  module: 'production',
  rights: [
    ['production.style-costing', 'view'],
    ['masters.costing', 'view'],
  ],
  title: 'Style Costing',
  description:
    'One row per MO of every style: the order and its production, material issued and consumed, the actual cost head by head, wastage, damage, rejection and shortage, and the total against the BOM — narrowed by style, colour, customer, SO, MO and dates.',
  filters: FILTERS,
  columns: [
    { key: 'sr', label: 'Sr.', type: 'integer', width: 5, total: 'none' },
    { key: 'styleCode', label: 'Style Code', type: 'text', width: 11 },
    { key: 'styleName', label: 'Style Name', type: 'text', width: 30 },
    { key: 'customer', label: 'Customer Name', type: 'text', width: 24 },
    { key: 'soText', label: 'SO No.', type: 'text', width: 13 },
    { key: 'moNumber', label: 'MO No.', type: 'text', width: 13 },
    { key: 'date', label: 'Production Date', type: 'date' },
    { key: 'colours', label: 'Colour', type: 'text', width: 11 },
    { key: 'bomVersion', label: 'BOM Ver.', type: 'text', width: 8 },
    { key: 'status', label: 'Status', type: 'text', width: 13 },
    pcs('orderQty', 'Order Qty'),
    pcs('producedQty', 'Produced Qty'),
    pcs('pendingQty', 'Pending Qty'),
    mtr('fabricIssuedMtr', 'Fabric Issued (Mtr)'),
    mtr('fabricConsumedMtr', 'Fabric Consumed (Mtr)'),
    money('materialIssued', 'Material Issued ₹'),
    money('materialConsumed', 'Material Consumed ₹'),
    money('fabric', 'Fabric Cost ₹'),
    money('trims', 'Trims Cost ₹'),
    money('accessories', 'Accessories Cost ₹'),
    money('labour', 'Labour Cost ₹'),
    money('jobWork', 'Job Work Cost ₹'),
    money('overhead', 'Overhead Cost ₹'),
    mtr('wastageMtr', 'Wastage Qty (Mtr)'),
    money('wastageCost', 'Wastage Cost ₹'),
    pcs('damagedQty', 'Damaged Qty'),
    money('damagedCost', 'Damaged Cost ₹'),
    pcs('rejectedQty', 'Rejected Qty'),
    money('rejectedCost', 'Rejected Cost ₹'),
    mtr('shortageMtr', 'Shortage Qty (Mtr)'),
    money('shortageCost', 'Shortage Cost ₹'),
    money('actual', 'Total Actual Cost ₹'),
    money('costPerPc', 'Cost per Pc ₹', 'none'),
  ],
  grids: false,
  register: {
    noun: { one: 'MO', many: 'MOs' },
    print: [
      { key: 'sr', label: 'Sr.' },
      // Each field in its own column (15 Dec 2026): name beside code, SO No. beside MO No., produced beside ordered.
      { key: 'styleCode', label: 'Style Code' },
      { key: 'styleName', label: 'Style Name', wrap: true, wide: true },
      { key: 'soText', label: 'SO No.' },
      { key: 'moNumber', label: 'MO No.' },
      { key: 'customer', wrap: true, wide: true },
      { key: 'status' },
      { key: 'orderQty', label: 'Order Qty' },
      { key: 'producedQty', label: 'Produced' },
      { key: 'fabric' },
      { key: 'trims' },
      { key: 'accessories' },
      { key: 'labour' },
      { key: 'jobWork' },
      { key: 'overhead' },
      { key: 'actual' },
    ],
    monthKey: false,
  },
  // Style-wise (one row per style, its MOs rolled in) or the full MO detail — the
  // owner's two export options, asked for at export time (16 Dec 2026).
  workbook: (ctx) => (ctx.params.view === 'style' ? buildStyleCostingStyleWorkbook(ctx) : buildStyleCostingWorkbook(ctx)),
  async run({ params, rowCap }) {
    const reg = await costingRegister(filterOf(params))
    const bomOf = new Map(
      reg.styles.map((s) => [s.styleId, s.activeBoms.map((b) => `${b.version}${b.approvedAt ? ` (${dmy(istDay(new Date(b.approvedAt)))})` : ''}`).join(', ')]),
    )
    const rows = reg.rows.map((r) => ({
      ...r,
      day: istDay(r.date),
      soText: r.soNumber ?? '—',
      activeBom: bomOf.get(r.styleId) ?? '',
    }))
    const sum = (k: 'actual' | 'producedQty') => round2(rows.reduce((t, r) => t + r[k], 0))
    const closed = rows.filter((r) => r.closed)
    const closedMade = closed.reduce((t, r) => t + r.producedQty, 0)
    const closedCost = closed.reduce((t, r) => t + r.actual, 0)
    return {
      rows: rows.slice(0, rowCap),
      totalRows: rows.length > rowCap ? rows.length : undefined,
      analysis: {
        headline: rows.length
          ? `${rows.length} ${rows.length === 1 ? 'MO' : 'MOs'} of ${reg.styles.length} ${reg.styles.length === 1 ? 'style' : 'styles'}: actual cost ${rupees(sum('actual'))} on ${sum('producedQty')} pieces produced.`
          : 'No MO matches these filters.',
        kpis: [
          { label: 'MOs', value: rows.length, format: 'integer', basis: `${closed.length} closed` },
          { label: 'Total actual cost', value: sum('actual'), format: 'money', basis: `${sum('producedQty')} pieces produced` },
          {
            label: 'Cost per piece (finished MOs)',
            value: closedMade > 0 ? round2(closedCost / closedMade) : null,
            format: 'money',
            basis: closedMade > 0 ? `${closedMade} pieces made on ${closed.length} finished MO${closed.length === 1 ? '' : 's'}` : 'no finished MO has made pieces yet',
          },
        ],
        panels: [],
        insights: [],
        // This analysis is always the MO detail (the catalogue has no style/MO choice), so the detail wording.
        caveats: STYLE_COSTING_DETAIL_NOTES.map(([term, meaning]) => `${term}: ${meaning}`),
      },
    }
  },
}
