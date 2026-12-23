import type { Prisma } from '@prisma/client'
import { nextDocumentNumber } from './docNumber'

/**
 * The lots an inward document gives what it brings in (22 Dec 2026, the owner: "all lot numbers generated and
 * future generation should be completely unique, no two lot numbers should conflict"; every way stock comes in).
 *
 * The document takes its own from its series — OPLOT-2627-00001 for opening stock, SILOT- for a stock-in, RPLOT-
 * for a supplier's replacement goods — as a Job Work In receipt does from JWLOT; each material on it, and each
 * customer's material apart, is a lot under that (OPLOT-2627-00001-01, -02) in the lots register, whose numbers
 * are unique. The series counts atomically inside the caller's transaction, and the prefixes never overlap, so no
 * two inwards can be given one number.
 */
export type InwardLotSeries = 'OPLOT' | 'SILOT' | 'RPLOT'

export interface InwardMaterial {
  itemId: string
  /** A customer's material: a lot of its own, apart from ours of the same item. */
  customerId: string | null
  qty: number
}

/** Which lot a material takes: by item, and by customer for a customer's material. */
export const inwardLotKey = (m: { itemId: string; customerId?: string | null }) => `${m.itemId}|${m.customerId ?? ''}`

export async function lotsForInward(
  tx: Prisma.TransactionClient,
  opts: {
    series: InwardLotSeries
    /** The document's date: a back-dated one takes its own year's number. */
    date: Date
    /** As written on the lots register: OPENING, STOCK_IN, SUPPLIER_REPLACEMENT. */
    sourceType: string
    sourceId: string
    userId: string | null
    /** In the order the document lists them: the first material is -01. */
    materials: InwardMaterial[]
  },
): Promise<{ entryLot: string | null; count: number; lotOf: Map<string, string> }> {
  const byKey = new Map<string, InwardMaterial>()
  for (const m of opts.materials) {
    if (!(m.qty > 0)) continue
    const had = byKey.get(inwardLotKey(m))
    byKey.set(inwardLotKey(m), { itemId: m.itemId, customerId: m.customerId, qty: (had?.qty ?? 0) + m.qty })
  }
  const lotOf = new Map<string, string>()
  if (!byKey.size) return { entryLot: null, count: 0, lotOf }
  const entryLot = await nextDocumentNumber(tx, opts.series, opts.date)
  let seq = 0
  for (const [key, m] of byKey) {
    seq += 1
    const lotNumber = `${entryLot}-${String(seq).padStart(2, '0')}`
    await tx.lot.create({
      data: {
        lotNumber,
        itemId: m.itemId,
        qty: Math.round(m.qty * 1000) / 1000,
        rollCount: 0,
        nextRollNo: 1,
        sourceType: opts.sourceType,
        sourceId: opts.sourceId,
        customerId: m.customerId,
        createdById: opts.userId,
      },
    })
    lotOf.set(key, lotNumber)
  }
  return { entryLot, count: seq, lotOf }
}
