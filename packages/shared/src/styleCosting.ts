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
    title: 'What this report shows',
    rows: [
      ['Each row', 'One manufacturing order (MO).'],
      ['What you see', 'How much money was really spent to make that MO.'],
      ['Nothing is guessed', 'Only real spending is shown. If work has not started, the cost is 0.'],
      ['Amounts', 'In rupees, without GST.'],
    ],
  },
  {
    title: 'Order & Production',
    rows: [
      ['Order Qty', 'How many pieces the MO is for.'],
      ['Produced Qty', 'How many pieces are finished and received in the store (A grade + B grade).'],
      ['Pending Qty', 'Pieces still to be made: Order Qty − Produced Qty.'],
      ['Status', 'Planned: not started. Released: started, nothing cut yet. In Production: being made. Completed: finished. Short-Closed: stopped before all pieces were made.'],
    ],
  },
  {
    title: 'Material',
    rows: [
      ['Fabric Issued (Mtr)', 'Metres of fabric sent from the store to production.'],
      ['Fabric Consumed (Mtr)', 'Metres of fabric actually cut.'],
      ['Material Issued ₹', 'Value of all material sent from the store — fabric, trims and packing — at the price we bought it.'],
      ['Material Consumed ₹', 'Value of material really used: material sent − material returned − wastage − shortage.'],
    ],
  },
  {
    title: 'Actual Cost',
    rows: [
      ['Fabric Cost', 'Fabric sent to production − fabric returned to the store, at the price we bought it.'],
      ['Trims Cost', 'The same for trims: thread, buttons, labels and so on.'],
      ['Accessories Cost', 'The same for packing material: poly bags, cartons, hangers.'],
      ['Labour Cost', 'Pieces done at each step (cutting, stitching, finishing…) × the rate per piece. If nothing was entered on the production floor: the BOM labour rate × pieces made.'],
      ['Job Work Cost', 'The job worker’s bill. If the bill has not come yet: the charge entered when the goods came back.'],
      ['Overhead Cost', 'The BOM overhead for one piece × pieces made.'],
    ],
  },
  {
    title: 'Losses',
    rows: [
      ['Wastage', 'Fabric wasted while cutting — metres, and their value.'],
      ['Shortage', 'Fabric found less in a roll while cutting — metres, and their value.'],
      ['Damaged, Rejected', 'Pieces damaged or rejected × the cost of one cut piece.'],
    ],
  },
  {
    title: 'Totals',
    rows: [
      ['Total Actual Cost', 'Fabric + Trims + Accessories + Labour + Job Work + Overhead.'],
      ['Cost per Pc', 'Total Actual Cost ÷ pieces made. Shown only when the MO is finished.'],
      ['Grand Total', 'All the rows on the screen added together.'],
    ],
  },
  {
    title: 'Example',
    rows: [
      ['An MO for 100 shirts', 'Fabric ₹10,000 + Trims ₹1,500 + Accessories ₹500 + Labour ₹3,000 + Job Work ₹600 + Overhead ₹400 = Total Actual Cost ₹16,000.'],
      ['100 shirts made', 'Cost per Pc = ₹16,000 ÷ 100 = ₹160.'],
    ],
  },
]

/** The same, one row after another: what the Excel and the PDF print under the table. */
export const STYLE_COSTING_NOTES: Array<[term: string, meaning: string]> = STYLE_COSTING_GUIDE.flatMap((g) => g.rows)

/** The notes on the Excel's column headings, by column. */
export const STYLE_COSTING_HEAD_NOTES: Record<string, string> = {
  wastageMtr: 'Fabric metres lost at cutting. Wastage Cost = these metres × the fabric’s price.',
  damagedCost: 'Damaged pieces × what one cut piece of the MO cost.',
  rejectedCost: 'Rejected pieces × what one cut piece of the MO cost.',
  shortageMtr: 'Fabric metres short on the rolls at cutting. Shortage Cost = these metres × the fabric’s price.',
}
