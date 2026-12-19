/**
 * Style Costing: how its figures are worked out, in plain words (the owner,
 * 14 Dec 2026: "this sounds confusing and complicated, make it easy to
 * understand"). One wording for the screen, the PDF and the Excel. Actual
 * cost only (16 Dec 2026): no estimate or variance.
 */

/**
 * How the report is worked out, in plain words, grouped as its columns are
 * (owner, 16 Dec 2026: "a help button … guidance how the report is
 * calculated overall in simple understandable language"). The screen shows it
 * in its "How it's calculated" window; the Excel and the PDF print the same
 * rows under the table.
 */
export const STYLE_COSTING_GUIDE: Array<{ title: string; rows: Array<[term: string, meaning: string]> }> = [
  {
    title: 'Order & Production',
    rows: [
      ['Order Qty', 'Pieces ordered on the MO.'],
      ['Produced Qty', 'Pieces finished and received in the store (A + B grade).'],
      ['Pending Qty', 'Order Qty − Produced Qty.'],
      ['Status', 'Planned: not started · Released: nothing cut yet · In Production · Completed · Short-Closed: stopped early.'],
    ],
  },
  {
    title: 'Material',
    rows: [
      ['Fabric Issued (Mtr)', 'Fabric sent to production.'],
      ['Fabric Consumed (Mtr)', 'Fabric actually cut.'],
      ['Material Issued', 'Value of all material sent to production.'],
      ['Material Consumed', 'Sent − returned − wastage − shortage.'],
    ],
  },
  {
    title: 'Actual Cost',
    rows: [
      ['Fabric, Trims, Accessories', 'Sent − returned, at purchase price. Accessories = packing material.'],
      ['Labour', 'Pieces done at each step × rate per piece.'],
      ['Job Work', 'The job worker’s bill.'],
      ['Overhead', 'BOM overhead per piece × pieces made.'],
    ],
  },
  {
    title: 'Losses',
    rows: [
      ['Wastage', 'Fabric wasted while cutting.'],
      ['Shortage', 'Fabric short in a roll while cutting.'],
      ['Damaged, Rejected', 'Pieces × cost of one cut piece.'],
    ],
  },
  {
    title: 'Totals',
    rows: [
      ['Total Actual Cost', 'Fabric + Trims + Accessories + Labour + Job Work + Overhead.'],
      ['Cost per Pc', 'Total Actual Cost ÷ pieces made. Finished MOs only.'],
      ['Style row', 'All the style’s MOs added together. Open it to see each MO.'],
      ['Grand Total', 'All styles added together.'],
    ],
  },
]

/** What the report is, in a line: the window's subtitle, and the first line of the Excel's and PDF's notes. */
export const STYLE_COSTING_SUMMARY = 'One row per style, its MOs under it · only real money spent · in rupees, without GST.'

/** A worked example, in a line. */
export const STYLE_COSTING_EXAMPLE = 'Example: ₹16,000 spent on an MO of 100 shirts = ₹160 a piece.'

/** The same, one row after another: what the Excel and the PDF print under the table. */
export const STYLE_COSTING_NOTES: Array<[term: string, meaning: string]> = [['This report', STYLE_COSTING_SUMMARY], ...STYLE_COSTING_GUIDE.flatMap((g) => g.rows), ['Example', STYLE_COSTING_EXAMPLE.replace(/^Example: /, '')]]

/**
 * The same, for the detail export (one row per MO, no style roll-up — owner,
 * 16 Dec 2026: "two options detail mo wise or style wise"): its Grand Total
 * sums MO rows, not styles, and it has no style row to explain.
 */
export const STYLE_COSTING_DETAIL_NOTES: Array<[term: string, meaning: string]> = STYLE_COSTING_NOTES.filter(([term]) => term !== 'Style row').map(([term, meaning]) =>
  term === 'Grand Total' ? [term, 'All rows added together.'] : [term, meaning],
)

/** The notes on the Excel's column headings, by column. */
export const STYLE_COSTING_HEAD_NOTES: Record<string, string> = {
  wastageMtr: 'Fabric metres lost at cutting. Wastage Cost = these metres × the fabric’s price.',
  damagedCost: 'Damaged pieces × what one cut piece of the MO cost.',
  rejectedCost: 'Rejected pieces × what one cut piece of the MO cost.',
  shortageMtr: 'Fabric metres short on the rolls at cutting. Shortage Cost = these metres × the fabric’s price.',
}

/** The register's figures that add up, an MO's into its style's and the styles' into the Grand Total. */
export const STYLE_COSTING_SUMMED = [
  'orderQty', 'producedQty', 'pendingQty', 'fabricIssuedMtr', 'fabricConsumedMtr', 'materialIssued', 'materialConsumed',
  'fabric', 'trims', 'accessories', 'labour', 'jobWork', 'overhead',
  'wastageMtr', 'wastageCost', 'damagedQty', 'damagedCost', 'rejectedQty', 'rejectedCost', 'shortageMtr', 'shortageCost',
  'actual',
] as const
export type StyleCostingSummedKey = (typeof STYLE_COSTING_SUMMED)[number]

/** What the roll-up reads of an MO's row: its style, its words and its figures. */
export type StyleCostingMoLike = Partial<Record<StyleCostingSummedKey, unknown>> & {
  styleId: unknown
  styleCode: unknown
  styleName: unknown
  customer?: unknown
  soNumber?: unknown
  colours?: unknown
  bomVersion?: unknown
  status?: unknown
  /** The MO's production date, ISO. Rolled up into the style's earliest and latest. */
  date?: unknown
}

/** One style: its MOs added together, and the words that stand for them. */
export type StyleCostingStyle<T> = Record<StyleCostingSummedKey, number> & {
  sr: number
  styleId: string
  styleCode: string
  styleName: string
  /** The one customer, or "3 customers". */
  customer: string
  /** The one SO, "2 SOs", or "—" when no MO came from an order. */
  soNumber: string
  /** "4 MOs". */
  moNumber: string
  colours: string
  bomVersion: string
  /** Completed when every MO is finished; In Production once any has started; else Released or Planned. */
  status: string
  /** The earliest and latest of its MOs' production dates, ISO. */
  dateFrom: string
  dateTo: string
  /** Finished MOs (Completed, Short-Closed) of all. */
  finished: number
  /** The cost and pieces of the finished MOs, which Cost per Pc is worked out from. */
  closedActual: number
  closedProduced: number
  costPerPc: number | null
  mos: T[]
}

const FINISHED = new Set(['Completed', 'Short-Closed'])
const n = (v: unknown) => (v == null || v === '' ? 0 : Number(v) || 0)
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`
const distinct = (vs: unknown[]) => [...new Set(vs.flatMap((v) => String(v ?? '').split(', ')).map((v) => v.trim()).filter((v) => v && v !== '—'))]

/**
 * The register's MO rows rolled up one row per style (owner, 16 Dec 2026:
 * "I want overall costing against that style … sub rows will contain all MOs
 * created under that style"), in the order the styles first come. Every
 * figure is the MOs' added together; Cost per Pc is the finished MOs' cost ÷
 * their pieces, as the Grand Total's. The screen, the Excel and the PDF all
 * roll up through here, so the three can never disagree.
 */
export function styleCostingRollup<T extends StyleCostingMoLike>(rows: T[], keyOf: (r: T) => string = (r) => String(r.styleId)): Array<StyleCostingStyle<T>> {
  const byStyle = new Map<string, T[]>()
  for (const r of rows) {
    const key = keyOf(r)
    const list = byStyle.get(key)
    if (list) list.push(r)
    else byStyle.set(key, [r])
  }
  return [...byStyle.values()].map((mos, i) => {
    const sums = Object.fromEntries(STYLE_COSTING_SUMMED.map((k) => [k, mos.reduce((t, r) => t + n(r[k]), 0)])) as Record<StyleCostingSummedKey, number>
    const done = mos.filter((r) => FINISHED.has(String(r.status)))
    const closedActual = done.reduce((t, r) => t + n(r.actual), 0)
    const closedProduced = done.reduce((t, r) => t + n(r.producedQty), 0)
    const customers = distinct(mos.map((r) => r.customer))
    const orders = distinct(mos.map((r) => r.soNumber))
    const colourList = distinct(mos.map((r) => r.colours))
    const dates = mos.map((r) => String(r.date ?? '')).filter(Boolean).sort()
    const statuses = new Set(mos.map((r) => String(r.status)))
    const status =
      done.length === mos.length
        ? 'Completed'
        : done.length || statuses.has('In Production')
          ? 'In Production'
          : statuses.has('Released')
            ? 'Released'
            : 'Planned'
    return {
      ...sums,
      sr: i + 1,
      styleId: String(mos[0].styleId),
      styleCode: String(mos[0].styleCode),
      styleName: String(mos[0].styleName),
      customer: customers.length === 1 ? customers[0] : plural(customers.length, 'customer'),
      soNumber: orders.length === 0 ? '—' : orders.length === 1 ? orders[0] : plural(orders.length, 'SO'),
      moNumber: plural(mos.length, 'MO'),
      colours: plural(colourList.length, 'colour'),
      bomVersion: distinct(mos.map((r) => r.bomVersion)).join(', '),
      status,
      dateFrom: dates[0] ?? '',
      dateTo: dates[dates.length - 1] ?? '',
      finished: done.length,
      closedActual,
      closedProduced,
      costPerPc: closedProduced > 0 ? closedActual / closedProduced : null,
      mos,
    }
  })
}
