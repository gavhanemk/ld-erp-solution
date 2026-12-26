import type { ReportDefinition, ReportParams } from './types'
import { resolveSection, type ResolvedReport } from './sections'
import { purchaseHsnSummary, purchaseRegister } from './definitions/purchase-register'
import { supplierOutstanding } from './definitions/supplier-outstanding'
import { goodsReceiptRegister } from './definitions/goods-receipt-register'
import { purchaseOrderStatus } from './definitions/purchase-order-status'
import { noteRegister } from './definitions/note-register'
import { purchaseReturnRegister } from './definitions/purchase-return-register'
import { indentAgainstPo } from './definitions/indent-against-po'
import { purchasesByItem } from './definitions/purchases-by-item'
import { grnQcRegister } from './definitions/grn-qc'
import { tdsPendingRegister, tdsRegister } from './definitions/tds-register'
import { withSections } from './sections'
import { SALES_REPORTS } from './definitions/sales'
import { INVENTORY_REPORTS } from './definitions/inventory-reports'
import { wipReconciliation } from './definitions/wip-reconciliation'
import { bomRegister } from './definitions/bom-register'
import { styleCostingReport } from './definitions/style-costing'
import { rollReconciliation } from './definitions/roll-reconciliation'
import { floorDifferences } from './definitions/floor-differences'
import { workAheadOfMaterial } from './definitions/work-ahead-of-material'
import { notScanned } from './definitions/not-scanned'
import { floorPerformance } from './definitions/floor-performance'
import { contractorScorecard } from './definitions/contractor-scorecard'
import { liveWipMap } from './definitions/live-wip-map'
import { floorContractorDay, floorOpenCards } from './definitions/floor-cards'
import { costCentreExpenses, expenseAllocationRegister, unallocatedEntries } from './definitions/accounts-dimensions'

/**
 * Every report the ERP knows about.
 *
 * Adding one is a file and a line here. Nothing else changes: the picker, the
 * permission, the CSV and the workbook all read the definition.
 */
export const REPORTS: ReportDefinition[] = [
  // Purchase — eight, none repeating another. Four more were folded in:
  // GRN Against Bill (Goods Receipt Register), Rejected on QC (GRN QC
  // Register), Pending PO Items (Purchase Order Status) and the Expenses
  // Booking Register (Purchases by Item); old links to them land on these.
  // Two additions since: the TDS Register (nothing else lists the tax kept back
  // from suppliers) and the Purchase Return Register (14 Dec 2026) — ten in all.
  // The bills, and their GST by HSN (14 Dec 2026): one report, two tabs.
  withSections(
    { id: purchaseRegister.id, module: purchaseRegister.module, title: purchaseRegister.title, description: purchaseRegister.description },
    [
      { key: 'bills', label: 'Bills', report: purchaseRegister },
      { key: 'hsn', label: 'HSN Summary', report: purchaseHsnSummary },
    ],
  ),
  purchasesByItem,
  goodsReceiptRegister,
  grnQcRegister,
  purchaseOrderStatus,
  indentAgainstPo,
  supplierOutstanding,
  noteRegister,
  // Goods sent back, line by line, with the debit note each wrote (audit 14 Dec 2026: the challans had no register).
  purchaseReturnRegister,
  // Deducted, and what is still to deduct (owner, 12 Dec 2026): one report, two tabs.
  withSections(
    { id: tdsRegister.id, module: tdsRegister.module, title: tdsRegister.title, description: tdsRegister.description },
    [
      { key: 'deducted', label: 'Deducted', report: tdsRegister },
      { key: 'pending', label: 'Pending', report: tdsPendingRegister },
    ],
  ),
  // Inventory — nine (30 Nov 2026), from eighteen: a subject answered from
  // two sides is one report with a tab for each (definitions/inventory-reports.ts).
  ...INVENTORY_REPORTS,
  wipReconciliation,
  // Every BOM with its lines and costing, in Excel and PDF (12 Dec 2026).
  bomRegister,
  // Production → Style Costing as a report: one row per MO, laid out as the owner's sample (14 Dec 2026).
  styleCostingReport,
  // Every roll issued to the floor, metre by metre (docs/16 Phase 2); each lay's fabric against its BOM (Phase 6).
  rollReconciliation,
  // The floor (docs/16 §9, Phase 6): every difference, how each stage did, each contractor's month, what is open now.
  floorDifferences,
  // Work recorded ahead of the material issued for its stage (26 Dec 2026).
  workAheadOfMaterial,
  // Bundles added without scanning, for the production manager (26 Dec 2026).
  notScanned,
  floorPerformance,
  contractorScorecard,
  liveWipMap,
  floorOpenCards,
  floorContractorDay,
  unallocatedEntries,
  costCentreExpenses,
  expenseAllocationRegister,
  ...SALES_REPORTS,
]

/**
 * Reports folded into another, so a saved link, a bookmark or a check that
 * calls one by its old name still opens it: on its tab, with what it always
 * showed asked for (Fabric Stock is Stock Summary's fabric).
 */
const FOLDED_INTO: Record<string, { id: string; section?: string; params?: ReportParams }> = {
  'grn-against-bill': { id: 'goods-receipt-register' },
  'qc-rejections': { id: 'grn-qc-register' },
  'pending-po-items': { id: 'purchase-order-status' },
  'expense-register': { id: 'purchases-by-item' },
  'fabric-stock': { id: 'stock-summary', params: { kind: 'FABRIC' } },
  'fifo-exceptions': { id: 'stock-movement', section: 'fifo' },
  'packet-balances': { id: 'item-stock-ledger', section: 'packets' },
  'stock-ageing': { id: 'stock-ageing-reorder', section: 'ageing' },
  'reorder-status': { id: 'stock-ageing-reorder', section: 'reorder' },
  'requisition-fulfilment': { id: 'material-consumption', section: 'fulfilment' },
  'job-work-pending': { id: 'job-work-reconciliation', section: 'job-workers' },
  'customer-material-stock': { id: 'job-work-reconciliation', section: 'customer-material' },
  'job-work-orders': { id: 'job-work-reconciliation', section: 'customer-orders' },
  'job-work-eway-categories': { id: 'job-work-reconciliation', section: 'eway-categories' },
  'stock-count-variance': { id: 'stock-audit', section: 'count' },
  'stock-reconciliation': { id: 'stock-audit', section: 'checks' },
  'itc04-sent': { id: 'itc04', section: 'table-4' },
  'itc04-received': { id: 'itc04', section: 'table-5a' },
  // Not a table of ITC-04 since Job Work Out Phase 6 (D3): a working list in the job work report.
  'itc04-onward': { id: 'job-work-reconciliation', section: 'sent-on' },
  'itc04-received-other': { id: 'itc04', section: 'table-5b' },
  'itc04-supplied': { id: 'itc04', section: 'table-5c' },
  'job-work-orders-due': { id: 'job-work-reconciliation', section: 'orders' },
  'job-work-gst-register': { id: 'job-work-reconciliation', section: 'gst' },
  'job-work-deemed-supply': { id: 'job-work-reconciliation', section: 'deemed' },
  'job-work-process-loss': { id: 'job-work-reconciliation', section: 'loss' },
  'job-work-performance': { id: 'job-work-reconciliation', section: 'performance' },
  'job-work-charges': { id: 'job-work-reconciliation', section: 'charges' },
  'job-work-msme-due': { id: 'job-work-reconciliation', section: 'msme' },
}

/** Where an old report's link now lands, for the screen to move its address there. */
export const FOLDED_LINKS = FOLDED_INTO

/** The report a link names — its own, or the one it was folded into. */
export function findReport(id: string): ReportDefinition | undefined {
  const wanted = FOLDED_INTO[id]?.id ?? id
  return REPORTS.find((r) => r.id === wanted)
}

/**
 * The report a link names, on the tab it asks for: an old report's name
 * opens its tab, with the filters it always had, unless the link says
 * otherwise.
 */
export function openReport(id: string, params: ReportParams): ResolvedReport | undefined {
  const folded = FOLDED_INTO[id]
  const top = REPORTS.find((r) => r.id === (folded?.id ?? id))
  if (!top) return undefined
  const asked = folded ? { ...folded.params, ...params, section: params.section ?? folded.section } : params
  return resolveSection(top, asked)
}
