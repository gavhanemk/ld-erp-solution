import { withSections } from '../sections'
import { stockSummary } from './stock-summary'
import { inventoryMatrix } from './inventory-matrix'
import { brandByCostCentre, stockByCostCentre } from './inventory-cost-centres'
import { stockMovement } from './stock-movement'
import { fifoExceptions } from './fifo-exceptions'
import { itemStockLedger } from './item-stock-ledger'
import { packetBalances } from './packet-balances'
import { stockAgeing } from './stock-ageing'
import { reorderStatus } from './reorder-status'
import { materialConsumption } from './material-consumption'
import { requisitionFulfilment } from './requisition-fulfilment'
import { jobWorkPending } from './job-work-pending'
import { jobWorkBillRates, jobWorkLost } from './job-work-settle'
import { customerMaterialStock } from './customer-material-stock'
import { jobWorkOrders } from './job-work-orders'
import { jobWorkEWayCategories } from './job-work-eway-categories'
import { stockCountVariance } from './stock-count-variance'
import { stockReconciliation } from './stock-reconciliation'
import { itc04Sent } from './itc04-sent'
import { itc04Received } from './itc04-received'
import { itc04Onward } from './itc04-onward'

/*
 * The inventory reports, nine (30 Nov 2026). There were eighteen, several
 * answering one subject from two sides. Each side is kept whole as a tab —
 * its columns, filters, totals, workbook and print — because the sides count
 * different things, and one table of both would lose a figure from each. Old
 * links land on their tab (registry.ts, FOLDED_INTO).
 */

/** Stock on hand, item by item and store by store. Fabric is its kind filter. */
export const stockSummaryReport = stockSummary

/**
 * Company, brands and cost centres: a store is where stock is, a brand whose
 * it is, a cost centre the department that holds it or used it.
 */
export const inventoryMatrixReport = withSections(
  {
    id: 'inventory-matrix',
    module: 'inventory',
    title: 'Inventory Matrix: Company, Brands & Cost Centres',
    description:
      'Our own stock as one company, by the brand that owns it and by the cost centre that holds it on its floor or consumed it — each brand’s share at its own average, adding up to the closing stock the books carry.',
  },
  [
    { key: 'brand', label: 'By brand', report: inventoryMatrix },
    { key: 'cost-centre', label: 'By cost centre', report: stockByCostCentre },
    { key: 'brand-cost-centre', label: 'Brand × cost centre', report: brandByCostCentre },
  ],
)

export const stockMovementReport = withSections(
  {
    id: 'stock-movement',
    module: 'inventory',
    title: 'Stock Movement Register',
    description:
      'Opening stock, what came in and went out by kind, and closing stock for each item and store — with values, turnover and days of cover — and every sticker that went out ahead of an older one.',
  },
  [
    { key: 'movement', label: 'Movement by item', report: stockMovement },
    { key: 'fifo', label: 'FIFO exceptions', report: fifoExceptions },
  ],
)

export const itemStockLedgerReport = withSections(
  {
    id: 'item-stock-ledger',
    module: 'inventory',
    title: 'Item Stock Ledger',
    description:
      'Every receipt, issue, transfer, job work and count, with its document and the running balance — and the stickered packets that make up the stock today.',
  },
  [
    { key: 'ledger', label: 'Ledger', report: itemStockLedger },
    { key: 'packets', label: 'Packets on hand', report: packetBalances },
  ],
)

export const ageingReorderReport = withSections(
  {
    id: 'stock-ageing-reorder',
    module: 'inventory',
    title: 'Stock Ageing & Reorder Analysis',
    description:
      'How long stock has sat since it was last used — moving, slow, idle, dead — and what to buy: items out of stock, below their minimum or reorder level, or over their maximum.',
  },
  [
    { key: 'ageing', label: 'Ageing', report: stockAgeing },
    { key: 'reorder', label: 'Reorder', report: reorderStatus },
  ],
)

export const consumptionReport = withSections(
  {
    id: 'material-consumption',
    module: 'inventory',
    title: 'Material Consumption & Requisition Analysis',
    description:
      'What each cost centre, order and style used, at what value, and how fully and how fast each requisition was served.',
  },
  [
    { key: 'consumption', label: 'Consumption', report: materialConsumption },
    { key: 'fulfilment', label: 'Requisition fulfilment', report: requisitionFulfilment },
  ],
)

export const jobWorkReport = withSections(
  {
    id: 'job-work-reconciliation',
    module: 'inventory',
    title: 'Job Work In & Out Reconciliation',
    description:
      "Material at job workers — sent, back, wasted, damaged, still out and its GST one-year date — customers' own material held, and whether each customer order's material is accounted for.",
  },
  [
    { key: 'job-workers', label: 'At job workers', report: jobWorkPending },
    { key: 'customer-material', label: 'Job Work In', report: customerMaterialStock },
    { key: 'customer-orders', label: 'Customer orders: ready to close?', report: jobWorkOrders },
    { key: 'eway-categories', label: 'E-way exemption: categories', report: jobWorkEWayCategories },
    { key: 'bill-rates', label: 'Job work bill rates', report: jobWorkBillRates },
    { key: 'lost', label: 'Lost at job workers (ITC to review)', report: jobWorkLost },
  ],
)

export const stockAuditReport = withSections(
  {
    id: 'stock-audit',
    module: 'inventory',
    title: 'Stock Audit & Reconciliation',
    description:
      'Counted against book, line by line, with the value missing or found — and the ledger checked against stickers, garment tags, cartons and holds, with negative stock and what to do about each.',
  },
  [
    { key: 'count', label: 'Count variance', report: stockCountVariance },
    { key: 'checks', label: 'Ledger checks', report: stockReconciliation },
  ],
)

export const itc04Report = withSections(
  {
    id: 'itc04',
    module: 'inventory',
    title: 'GST ITC-04',
    description:
      "The job-work return, table by table, in the GST form's own column order: inputs sent to job workers, received back, and sent on from one job worker to another.",
  },
  [
    { key: 'table-4', label: 'Table 4: Sent', report: itc04Sent },
    { key: 'table-5a', label: 'Table 5A: Received back', report: itc04Received },
    { key: 'table-5b', label: 'Table 5B: Sent on', report: itc04Onward },
  ],
)

export const INVENTORY_REPORTS = [
  stockSummaryReport,
  inventoryMatrixReport,
  stockMovementReport,
  itemStockLedgerReport,
  ageingReorderReport,
  consumptionReport,
  jobWorkReport,
  stockAuditReport,
  itc04Report,
]
