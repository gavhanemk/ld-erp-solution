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
      ['One row per MO', 'Every manufacturing order of every style the filters leave, with what it has actually cost. Pick a style (or click its code) to see and export that style alone.'],
      ['Actual cost only', 'Only money actually spent is shown — nothing is estimated. An MO with no work done yet shows zero.'],
      ['Amounts', 'In rupees, before GST.'],
    ],
  },
  {
    title: 'Order & Production',
    rows: [
      ['Order Qty', 'Pieces the MO was made for.'],
      ['Produced Qty', 'Pieces received into finished goods from the MO, A and B grade.'],
      ['Pending Qty', 'Order Qty less Produced Qty.'],
      ['Status', 'Planned = not released yet. Released = released, nothing cut or made yet. In Production = work going on. Completed = finished. Short-Closed = closed before the full quantity was made.'],
    ],
  },
  {
    title: 'Material Issue & Consumption',
    rows: [
      ['Fabric Issued (Mtr)', 'Fabric metres given to the floor for the MO.'],
      ['Fabric Consumed (Mtr)', 'Fabric metres actually laid and cut.'],
      ['Material Issued', 'Value of all material given to the floor, at the price it was bought, before anything came back.'],
      ['Material Consumed', 'What the MO really used: material issued, less what came back, less wastage and shortage.'],
    ],
  },
  {
    title: 'Actual Cost Break-up',
    rows: [
      ['Fabric, Trims, Accessories', 'Material issued less what came back, at the price it was bought. Accessories = packing material (poly bags, cartons, hangers). Trims = everything else except fabric (thread, buttons, labels and the like).'],
      ['Labour', 'Pieces done at each step on our floor × that step’s rate per piece. If nothing was recorded on the floor, the BOM’s labour for the pieces produced.'],
      ['Job Work', 'The job worker’s bill. Until the bill comes, the charge entered when the goods came back.'],
      ['Overhead', 'The BOM’s overhead per piece × pieces produced.'],
    ],
  },
  {
    title: 'Wastage, Damage, Rejection & Shortage',
    rows: [
      ['Wastage', 'Fabric metres lost on the lay at cutting, valued at the fabric’s price.'],
      ['Shortage', 'Fabric metres a roll was short of at cutting, valued at the fabric’s price.'],
      ['Damaged, Rejected', 'Pieces damaged or rejected on the floor × what one cut piece of the MO cost.'],
    ],
  },
  {
    title: 'Totals',
    rows: [
      ['Total Actual Cost', 'Fabric + Trims + Accessories + Labour + Job Work + Overhead.'],
      ['Cost per Pc', 'Total Actual Cost ÷ Produced Qty. Shown only for finished MOs (Completed or Short-Closed); an MO still running shows its cost so far.'],
      ['Grand Total', 'Adds up every row the filters leave. Its Cost per Pc counts finished MOs only.'],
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
