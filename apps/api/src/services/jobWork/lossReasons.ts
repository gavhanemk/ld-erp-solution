import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { isFabricCategory } from '../../lib/fabric'

/**
 * Loss reasons in Job Work Out (docs/15 Phase 3): why pieces or fabric were
 * rejected or damaged — at inspection, or damaged and not returned on Receive
 * back — from Masters → Loss Reasons (shared with sticker tracking, docs/16
 * R33), and who pays, copied from the reason when saved. Read here, never
 * written: the master screen keeps them.
 */

type Tx = Prisma.TransactionClient
export type LossKind = 'FABRIC' | 'PIECES'

/** Fabric or pieces, for the loss reasons that apply (appliesTo FABRIC / PIECES / BOTH). */
export const kindOf = (item: { category: { name: string; parent: { name: string } | null } | null }): LossKind => (isFabricCategory(item.category) ? 'FABRIC' : 'PIECES')

/** The reasons a picker offers: active, for fabric or pieces, in the master's order. */
export async function lossReasonsFor(db: Tx, kind?: LossKind | null) {
  return db.lossReason.findMany({
    where: { isActive: true, ...(kind ? { appliesTo: { in: [kind, 'BOTH'] } } : {}) },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true, paidBy: true, appliesTo: true },
  })
}

/**
 * The reasons a save names, read once; `check` refuses one that is not in the
 * master, switched off, or for the other kind (fabric / pieces).
 */
export async function namedReasons(db: Tx, ids: Array<string | null | undefined>) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))]
  const reasons = new Map(
    (await db.lossReason.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, paidBy: true, appliesTo: true, isActive: true } })).map((x) => [x.id, x]),
  )
  const check = (id: string | null | undefined, itemName: string, kind: LossKind, what: string) => {
    const x = id ? reasons.get(id) : undefined
    if (!x) throw new AppError(`${itemName}: that reason for the ${what} is not in Masters → Loss Reasons.`, 404, 'NOT_FOUND')
    if (!x.isActive) throw new AppError(`${itemName}: "${x.name}" is switched off in Masters → Loss Reasons. Pick another.`, 400, 'REASON_OFF')
    if (x.appliesTo !== 'BOTH' && x.appliesTo !== kind) {
      throw new AppError(`${itemName}: "${x.name}" is a loss reason for ${x.appliesTo === 'FABRIC' ? 'fabric' : 'pieces'}, and this is ${kind === 'FABRIC' ? 'fabric' : 'pieces'}.`, 400, 'REASON_KIND')
    }
    return x
  }
  return { reasons, check }
}
