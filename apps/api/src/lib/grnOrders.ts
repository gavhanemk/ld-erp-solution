import type { Prisma } from '@prisma/client'

/**
 * A goods receipt's POs (Book GRN, owner 11 Dec 2026).
 *
 * A receipt holds lines from one PO or, booked with Book GRN, from several of
 * one supplier. Each line points at the PO line it receives (grn_lines.poLineId),
 * so a receipt's POs are read from its lines — `grn.po` is only there when there
 * is exactly one. Everything that shows or searches a receipt's PO goes through
 * here, so a multi-PO receipt is never shown with one of its POs missing.
 */
export type GrnOrderRef = { id: string; poNumber: string; poDate: Date }

export const GRN_ORDER_SELECT = { id: true, poNumber: true, poDate: true } as const

/** Select the receipt's POs through its lines (add to a GRN select or include). */
export const GRN_ORDERS_SELECT = {
  lines: { select: { poLine: { select: { po: { select: GRN_ORDER_SELECT } } } } },
} as const

/** The receipt's POs, each once, in PO-number order; a receipt with no PO lines falls back to its own `po`. */
export function ordersOfReceipt(grn: {
  /** The receipt's own PO, used only when its lines name none (receipts from before lines carried their PO line). */
  po?: { id?: string; poNumber: string; poDate?: Date } | null
  lines?: Array<{ poLine?: { po?: GrnOrderRef | null } | null }>
}): GrnOrderRef[] {
  const byId = new Map<string, GrnOrderRef>()
  for (const l of grn.lines ?? []) {
    const po = l.poLine?.po
    if (po) byId.set(po.id, { id: po.id, poNumber: po.poNumber, poDate: po.poDate })
  }
  // single PO only: a fallback for receipts whose lines name no PO line; every newer receipt's POs come from its lines
  if (!byId.size && grn.po) {
    byId.set(grn.po.id ?? grn.po.poNumber, { id: grn.po.id ?? '', poNumber: grn.po.poNumber, poDate: grn.po.poDate as Date })
  }
  return [...byId.values()].sort((a, b) => a.poNumber.localeCompare(b.poNumber, 'en', { numeric: true }))
}

/** Receipts against a PO: its own single-PO receipts and any receipt with a line on it. */
export function receiptOnOrder(poId: string): Prisma.GRNWhereInput {
  return { OR: [{ poId }, { lines: { some: { poLine: { poId } } } }] }
}

/** "PO-2627-0047, PO-2627-0051". */
export const poNumbersText = (orders: Array<{ poNumber: string }>) => orders.map((o) => o.poNumber).join(', ')
