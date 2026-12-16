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
      ['Grand Total', 'All rows added together.'],
    ],
  },
]

/** What the report is, in a line: the window's subtitle, and the first line of the Excel's and PDF's notes. */
export const STYLE_COSTING_SUMMARY = 'One row per MO · only real money spent · in rupees, without GST.'

/** A worked example, in a line. */
export const STYLE_COSTING_EXAMPLE = 'Example: ₹16,000 spent on an MO of 100 shirts = ₹160 a piece.'

/** The same, one row after another: what the Excel and the PDF print under the table. */
export const STYLE_COSTING_NOTES: Array<[term: string, meaning: string]> = [['This report', STYLE_COSTING_SUMMARY], ...STYLE_COSTING_GUIDE.flatMap((g) => g.rows), ['Example', STYLE_COSTING_EXAMPLE.replace(/^Example: /, '')]]

/** The notes on the Excel's column headings, by column. */
export const STYLE_COSTING_HEAD_NOTES: Record<string, string> = {
  wastageMtr: 'Fabric metres lost at cutting. Wastage Cost = these metres × the fabric’s price.',
  damagedCost: 'Damaged pieces × what one cut piece of the MO cost.',
  rejectedCost: 'Rejected pieces × what one cut piece of the MO cost.',
  shortageMtr: 'Fabric metres short on the rolls at cutting. Shortage Cost = these metres × the fabric’s price.',
}
