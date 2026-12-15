import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { namedReasons } from '../jobWork/lossReasons'

/*
 * Why pieces on the floor are damaged, rejected, short or written off (docs/16
 * §4.4), from Masters → Loss Reasons: the one list Job Work Out's inspections
 * use too. The reason goes on each floor ledger row, so one save can carry
 * pieces with different reasons.
 *
 * Required once the master has an active reason for pieces. Until a person
 * adds them, the save's own words say why, as they always have, so the floor
 * never stops for an empty master.
 */

type Tx = Prisma.TransactionClient

/** A floor line's loss reason (a schema field). */
export const lossReasonField = z.string().min(1).nullish()

type Ask = { id: string | null | undefined; qty: number; code: string; what: 'damaged' | 'rejected' | 'short' | 'lost' }

const PHRASE: Record<Ask['what'], [one: string, many: string]> = {
  damaged: ['is damaged', 'are damaged'],
  rejected: ['was rejected', 'were rejected'],
  short: ['is short', 'are short'],
  lost: ['is written off', 'are written off'],
}

/** Whether the floor must name a reason: the master has an active one for pieces. */
export async function reasonsRequired(tx: Tx) {
  return (await tx.lossReason.count({ where: { isActive: true, appliesTo: { in: ['PIECES', 'BOTH'] } } })) > 0
}

/**
 * Checks the reasons a floor save names: each one in the master, in use and
 * for pieces; and, once the master has any, one for every line with pieces
 * damaged, rejected, short or written off ("B004: say why the 2 pieces are
 * damaged."). A reason on a line with no such pieces is dropped. Returns
 * whether reasons were required, and the id to write for each ask.
 */
export async function checkFloorReasons(tx: Tx, asks: Ask[], opts: { optional?: boolean } = {}) {
  const live = asks.filter((a) => a.qty > 0)
  const { check } = await namedReasons(
    tx,
    live.map((a) => a.id),
  )
  for (const a of live) if (a.id) check(a.id, a.code, 'PIECES', `${a.what} pieces`)
  const required = await reasonsRequired(tx)
  // A short at a count-in is often not known yet (§4.4): named when it is, required when it is settled.
  if (required && !opts.optional) {
    const missing = live.find((a) => !a.id)
    if (missing) {
      throw new AppError(
        `${missing.code}: say why the ${missing.qty} piece${missing.qty === 1 ? '' : 's'} ${PHRASE[missing.what][missing.qty === 1 ? 0 : 1]}. Pick the reason from Masters → Loss Reasons.`,
        400,
        'NO_LOSS_REASON',
      )
    }
  }
  return { required }
}

/** Bundle codes by id, for the messages above. */
export async function bundleCodes(tx: Tx, ids: string[]) {
  const rows = ids.length ? await tx.productionBundle.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, code: true } }) : []
  const byId = new Map(rows.map((b) => [b.id, b.code]))
  return (id: string) => byId.get(id) ?? 'That bundle'
}
