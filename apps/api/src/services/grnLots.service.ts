import type { Prisma } from '@prisma/client'
import { materialLot, nextReceiptLot } from '../lib/lotNumber'

/**
 * Lots on a goods receipt — one receipt lot per PO on it (owner, 11 Dec 2026:
 * "own lot per PO"), in the format lib/lotNumber has always used:
 *
 *   GRN-012 against PO-45 and PO-47
 *     PO-45's goods  P045-G012-L007-26-27, materials P045-G012-L007-01-26-27, -02 …
 *     PO-47's goods  P047-G012-L008-26-27, materials -01, -02 …
 *
 * So every sticker still shows the PO its goods came on. A receipt against one
 * PO is exactly as before: one lot. The L number comes from the company-wide
 * LOT counter and is never given twice; a material number under a PO's lot is
 * never given twice either (its lotSeq only goes up), even when a correction
 * takes the line off again. Nothing is written here: the caller saves the
 * returned PO lots (grn_po_lots) and the lines' lots with the receipt.
 */

export type PoLot = { poId: string; lotNo: string; lotSeq: number }

export async function lotsForReceipt(
  tx: Prisma.TransactionClient,
  args: {
    grn: { grnNumber: string; grnDate: Date }
    /** Each line in order: its material, the PO it is on, and what it brings into stock. */
    rows: Array<{ itemId: string; poId: string; poNumber: string; accepted: number }>
    /** On a correction: the receipt's PO lots and the lots its lines already have, by `${poId}|${itemId}`. */
    existing?: { poLots: PoLot[]; kept: Map<string, string> }
  },
): Promise<{ lots: Array<string | null>; poLots: PoLot[] }> {
  const poLots = new Map((args.existing?.poLots ?? []).map((l) => [l.poId, { ...l }]))
  const kept = new Map(args.existing?.kept ?? [])
  const keyOf = (r: { poId: string; itemId: string }) => `${r.poId}|${r.itemId}`

  // New PO lots first, in PO-number order, so GRN-012 gives PO-45 L007 and PO-47 L008.
  const needing = new Map<string, string>()
  for (const r of args.rows) {
    if (r.accepted > 0 && !kept.has(keyOf(r)) && !poLots.has(r.poId)) needing.set(r.poId, r.poNumber)
  }
  const ordered = [...needing].sort((a, b) => a[1].localeCompare(b[1], 'en', { numeric: true }))
  for (const [poId, poNumber] of ordered) {
    const lotNo = await nextReceiptLot(tx, { poNumber, grnNumber: args.grn.grnNumber, date: args.grn.grnDate })
    poLots.set(poId, { poId, lotNo, lotSeq: 0 })
  }

  // Each material under its PO's lot, numbered in the order it first appears; rows of one
  // material on one PO share its lot (two stores, or the same item on two PO lines).
  const lots = args.rows.map((r) => {
    if (r.accepted <= 0) return null
    const key = keyOf(r)
    let lot = kept.get(key)
    if (!lot) {
      const poLot = poLots.get(r.poId)!
      poLot.lotSeq += 1
      lot = materialLot(poLot.lotNo, poLot.lotSeq)
      kept.set(key, lot)
    }
    return lot
  })

  return { lots, poLots: [...poLots.values()] }
}
