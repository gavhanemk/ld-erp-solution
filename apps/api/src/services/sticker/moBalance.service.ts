import type { Prisma, PrismaClient } from '@prisma/client'

type Db = Prisma.TransactionClient | PrismaClient

/*
 * An order's balance (Step 9 of the after-cutting work, audit G16, 24 Dec 2026): the pieces its cutting documents
 * say were cut, with the opening pieces put on its floor, against where the floor shows them now — packed, between
 * stages, at a stage, with an outside unit, under repair, damaged, rejected, short, B-grade, written off. It refuses
 * nothing; a difference is shown for someone to look into. Reads only.
 */

const PLACES: Array<{ key: string; label: string }> = [
  { key: 'packed', label: 'packed' },
  { key: 'transit', label: 'between stages' },
  { key: 'stages', label: 'at stages' },
  { key: 'units', label: 'with outside units' },
  { key: 'repair', label: 'under repair' },
  { key: 'damaged', label: 'damaged' },
  { key: 'rejected', label: 'rejected' },
  { key: 'short', label: 'short' },
  { key: 'bGrade', label: 'B-grade' },
  { key: 'scrapped', label: 'written off' },
]
const PLACE_OF: Record<string, string> = {
  PACKED: 'packed',
  PACKED_B: 'packed',
  TRANSIT: 'transit',
  WIP: 'stages',
  DONE: 'stages',
  REWORK: 'repair',
  DAMAGED: 'damaged',
  REJECTED: 'rejected',
  SHORT: 'short',
  B_GRADE: 'bGrade',
  SCRAPPED: 'scrapped',
}

export interface MoBalance {
  cut: number
  opening: number
  /** Garments made outside and brought onto the floor after Incoming QC (job work Part 4). */
  fromJobWork: number
  places: Array<{ key: string; label: string; qty: number }>
  total: number
  /** Pieces in (cut + opening + from job work) less pieces shown somewhere: nought when it adds up. */
  difference: number
}

export async function moBalance(db: Db, moId: string): Promise<MoBalance> {
  const [cuts, opening, outside, rows] = await Promise.all([
    db.cuttingOrder.aggregate({ where: { moId, status: { not: 'CANCELLED' }, isOpening: false }, _sum: { actualPieces: true } }),
    db.wipEntry.aggregate({ where: { moId, eventType: 'OPENING', qty: { gt: 0 }, event: { reversedAt: null } }, _sum: { qty: true } }),
    db.wipEntry.aggregate({ where: { moId, eventType: 'JOB_WORK_IN', qty: { gt: 0 }, event: { reversedAt: null } }, _sum: { qty: true } }),
    db.wipEntry.groupBy({ by: ['bucket', 'vendorId'], where: { moId }, _sum: { qty: true } }),
  ])
  const at = new Map<string, number>()
  for (const r of rows) {
    const q = r._sum.qty ?? 0
    if (!q) continue
    const key = r.vendorId && PLACE_OF[r.bucket] !== 'packed' ? 'units' : (PLACE_OF[r.bucket] ?? 'stages')
    at.set(key, (at.get(key) ?? 0) + q)
  }
  const places = PLACES.map((p) => ({ ...p, qty: at.get(p.key) ?? 0 }))
  const total = places.reduce((s, p) => s + p.qty, 0)
  const cut = cuts._sum.actualPieces ?? 0
  const open = opening._sum.qty ?? 0
  const fromJobWork = outside._sum.qty ?? 0
  return { cut, opening: open, fromJobWork, places, total, difference: cut + open + fromJobWork - total }
}
