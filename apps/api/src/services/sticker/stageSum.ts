import type { Prisma, PrismaClient, WipBucket, WipEventType } from '@prisma/client'

type Db = PrismaClient | Prisma.TransactionClient

/*
 * The stage sum (docs/16 R32, Phase 4), bundle by bundle: at each step, what
 * came in, and what became of it there — done, damaged, rejected, rework,
 * B-grade, short — with what is still in hand read off the bundle's places.
 * The stage forms show it live as pieces are entered, so a bundle closes at a
 * step only when received = done + damaged + rejected + rework + short + in hand.
 *
 * Read off the floor ledger, leaving out undone entries. Pieces put back in hand
 * to be worked again (rework done at a check, a short found) are not received
 * twice: the form shows them as "back again".
 */

export interface StageSum {
  stepId: string
  received: number
  done: number
  damaged: number
  rejected: number
  rework: number
  bGrade: number
  short: number
}

/**
 * Received at a step: counted in, an excess, a short found on its transfer, straight into a unit's hands, or a unit's
 * accepted pieces straight into the next stage of ours (job work Part 6).
 */
const RECEIVED: WipEventType[] = ['RECEIVE', 'EXCESS', 'SETTLE', 'DISPATCH', 'VENDOR_RETURN']
/** Pieces handed from one bundle to another where they lie: a split, a wash lot's re-bundling (docs/16 R24, §4.2). */
const HANDED: WipEventType[] = ['SPLIT', 'REGROUP']
/** What takes pieces out of hand into an outcome: work recorded, a unit's return. */
const WORKED: WipEventType[] = ['PROCESS', 'VENDOR_RETURN']
/** Sent on, or packed, straight from in hand: done there too. */
const STRAIGHT_ON: WipEventType[] = ['DISPATCH', 'EXCESS', 'PACK']
const OUTCOME: Partial<Record<WipBucket, keyof Omit<StageSum, 'stepId' | 'received'>>> = {
  DONE: 'done',
  DAMAGED: 'damaged',
  REJECTED: 'rejected',
  REWORK: 'rework',
  B_GRADE: 'bGrade',
  SHORT: 'short',
}

/** Each bundle's stage sums, by bundle id, for the steps it has reached. */
export async function bundleStageSums(db: Db, moId: string, moLineId?: string): Promise<Map<string, StageSum[]>> {
  const where = { moId, ...(moLineId ? { moLineId } : {}), eventType: { not: 'REVERSAL' as const }, event: { reversedAt: null } }
  const [ins, outs] = await Promise.all([
    db.wipEntry.groupBy({ by: ['bundleId', 'stepId', 'bucket', 'eventType'], where: { ...where, qty: { gt: 0 } }, _sum: { qty: true } }),
    db.wipEntry.groupBy({ by: ['bundleId', 'stepId', 'bucket', 'eventType'], where: { ...where, qty: { lt: 0 } }, _sum: { qty: true } }),
  ])
  const sums = new Map<string, Map<string, StageSum>>()
  const at = (bundleId: string, stepId: string) => {
    let bySteps = sums.get(bundleId)
    if (!bySteps) sums.set(bundleId, (bySteps = new Map()))
    let s = bySteps.get(stepId)
    if (!s) bySteps.set(stepId, (s = { stepId, received: 0, done: 0, damaged: 0, rejected: 0, rework: 0, bGrade: 0, short: 0 }))
    return s
  }
  for (const r of ins) {
    const qty = r._sum.qty ?? 0
    if (r.bucket === 'WIP' && RECEIVED.includes(r.eventType)) at(r.bundleId, r.stepId).received += qty
    if (HANDED.includes(r.eventType)) {
      // Handed over in hand: received by the new bundle; handed over done: done by it.
      if (r.bucket === 'WIP') at(r.bundleId, r.stepId).received += qty
      else if (r.bucket === 'DONE') at(r.bundleId, r.stepId).done += qty
    }
    const k = OUTCOME[r.bucket]
    if (k && WORKED.includes(r.eventType)) at(r.bundleId, r.stepId)[k] += qty
  }
  for (const r of outs) {
    const qty = Math.abs(r._sum.qty ?? 0)
    if (r.bucket === 'WIP' && STRAIGHT_ON.includes(r.eventType)) at(r.bundleId, r.stepId).done += qty
    if (HANDED.includes(r.eventType)) {
      // The bundle that gave them: they were never its to account for here.
      if (r.bucket === 'WIP') at(r.bundleId, r.stepId).received -= qty
      else if (r.bucket === 'DONE') at(r.bundleId, r.stepId).done -= qty
    }
  }
  return new Map([...sums].map(([id, bySteps]) => [id, [...bySteps.values()]]))
}
