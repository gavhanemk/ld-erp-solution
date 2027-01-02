import type { Prisma, PrismaClient } from '@prisma/client'
import { getNumericPreference } from '../../lib/preferences'

/*
 * The wastage a material sent for job work is allowed at settle (owner, 2 Jan 2027, job work Part A): 0 when its BOM
 * line carries its own waste; else Settings' figure for fabric, for trims, or for a fabric process's loss — copied
 * onto the order as it is made, so a later change in Settings leaves the order as it is.
 */

type Db = PrismaClient | Prisma.TransactionClient
type Kind = 'COMPLETE_GARMENT' | 'CUTTING' | 'STITCHING' | 'PIECE_PROCESS' | 'FABRIC_PROCESS'

/** The materials of an MO whose BOM line carries its own waste. */
export async function bomWasteItems(db: Db, moId: string) {
  const boms = (await db.mOLine.findMany({ where: { moId }, select: { bomId: true } })).map((l) => l.bomId).filter((x): x is string => !!x)
  if (!boms.length) return new Set<string>()
  const lines = await db.bOMLine.findMany({ where: { bomId: { in: boms }, wastagePercent: { gt: 0 } }, select: { componentItemId: true } })
  return new Set(lines.map((l) => l.componentItemId))
}

/** The wastage % a material starts at on a new order. */
export async function wastageFor(db: Db, a: { moId: string | null; itemId: string; workType: Kind | null }) {
  if (a.moId && (await bomWasteItems(db, a.moId)).has(a.itemId)) return 0
  if (a.workType === 'FABRIC_PROCESS') return getNumericPreference('jobWorkProcessLossPct', 0)
  const it = await db.item.findUnique({ where: { id: a.itemId }, select: { category: { select: { name: true, parent: { select: { name: true } } } } } })
  const fabric = /fabric/i.test(it?.category?.name ?? '') || /fabric/i.test(it?.category?.parent?.name ?? '')
  return getNumericPreference(fabric ? 'jobWorkWastageFabricPct' : 'jobWorkWastageTrimsPct', 0)
}
