/**
 * Style Costing: how its figures are worked out, in plain words (the owner,
 * 14 Dec 2026: "this sounds confusing and complicated, make it easy to
 * understand"). One wording for the screen, the PDF and the Excel.
 */

/** Each term the report uses, and what it means. */
export const STYLE_COSTING_NOTES: Array<[term: string, meaning: string]> = [
  ['Estimated Cost', 'The BOM’s cost for one piece (Fabric + Trims + Accessories + Labour + Overhead, as entered when the BOM was made) × Order Qty. Job work for an outside process is entered on the BOM as that process’s labour. Material follows the BOM’s quantity for each size.'],
  ['Actual Cost', 'Fabric + Trims + Accessories + Labour + Job Work + Overhead.'],
  ['Cost Variance', 'Actual Cost − Estimated Cost. Red = it cost more than the BOM. Green = it cost less.'],
  ['Cost per Pc and Variance', 'Shown only for finished MOs (Completed or Short-Closed), in the Grand Total too. An MO still running shows what it has cost so far.'],
  ['Why Different', 'Where a finished MO’s Cost Variance comes from. Price = material issued at a price other than the BOM’s. Quantity = more or less material used than the BOM (wastage, extra issues, returns). Labour, Job Work, Overhead = actual less the BOM’s. Amounts under ₹1 are left out.'],
  ['Material Issued', 'All material given to the floor for the MO.'],
  ['Material Consumed', 'What the MO really used: material issued, less what came back, less wastage and shortage.'],
  ['Accessories', 'Packing material (poly bags, cartons, hangers). Trims are everything else except fabric.'],
  ['Wastage and Shortage', 'Fabric metres lost at cutting, valued at the fabric’s price.'],
  ['Damaged and Rejected Cost', 'Number of pieces × what one cut piece of the MO cost.'],
  ['Labour', 'Pieces done at each step × the rate per piece. If nothing was recorded on the floor, the BOM’s labour.'],
  ['Job Work', 'The job worker’s bill. Until the bill comes, the charge entered when the goods came back.'],
  ['Overhead', 'The BOM’s overhead per piece × pieces made.'],
]

/** The notes on the Excel's column headings, by column. */
export const STYLE_COSTING_HEAD_NOTES: Record<string, string> = {
  estimate: 'The BOM’s cost for one piece (Fabric + Trims + Accessories + Labour + Overhead, as entered when the BOM was made) × Order Qty, from the MO’s own BOM version.',
  wastageMtr: 'Fabric metres lost at cutting. Wastage Cost = these metres × the fabric’s price.',
  damagedCost: 'Damaged pieces × what one cut piece of the MO cost.',
  rejectedCost: 'Rejected pieces × what one cut piece of the MO cost.',
  shortageMtr: 'Fabric metres short on the rolls at cutting. Shortage Cost = these metres × the fabric’s price.',
  why: 'Where a finished MO’s Cost Variance comes from: Price, Quantity (material), Labour, Job Work, Overhead. Amounts under ₹1 are left out.',
}

/** A part of why an MO's cost differs from its BOM. */
export type WhyPart = 'PRICE' | 'QUANTITY' | 'MATERIAL' | 'LABOUR' | 'JOB_WORK' | 'OVERHEAD' | 'OTHER'

/** Each part's name, as the report prints it. */
export const WHY_PART_LABELS: Record<WhyPart, string> = {
  PRICE: 'Price',
  QUANTITY: 'Quantity',
  MATERIAL: 'Material',
  LABOUR: 'Labour',
  JOB_WORK: 'Job Work',
  OVERHEAD: 'Overhead',
  OTHER: 'Other',
}

/** An amount with its sign, Indian grouping: +2,536.50, −1,984.00. */
export const signedRupees = (n: number) =>
  `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The parts in one line: "Price −1,984.00 · Labour +2,536.50"; "As per BOM" when none is ₹1 or more. */
export function whyText(parts: Array<{ part: WhyPart; amount: number }> | null | undefined): string {
  if (!parts) return ''
  if (!parts.length) return 'As per BOM'
  return parts.map((p) => `${WHY_PART_LABELS[p.part]} ${signedRupees(p.amount)}`).join(' · ')
}
