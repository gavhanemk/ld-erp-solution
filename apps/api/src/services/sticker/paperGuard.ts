import type { Prisma, WipEventType } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'

/*
 * The same work entered twice (docs/16 §22, P1), from the phone's side: a save
 * kept on a phone with no signal that arrives after the office has entered the
 * same bundles from the paper card. The card came first on the server, so the
 * phone's copy is refused, naming the card entry. The card's own side — rows
 * already entered by phone show locked — is in paperCards.service.ts.
 *
 * No imports from the floor services: postEvent calls this, and they call postEvent.
 */

type Db = Prisma.TransactionClient

/** What a card entry covers, kept in its figures: the bundles counted in, and those worked on. */
export interface CardCovers {
  in: string[]
  work: string[]
}

const PART: Partial<Record<WipEventType, keyof CardCovers>> = { RECEIVE: 'in', PROCESS: 'work', REWORK_DONE: 'work' }

/** Refuses a phone save made before a card entry that covers the same bundles at the same step. */
export async function refusePaperDouble(db: Db, type: WipEventType, stepId: string | null, capturedAt: Date | null, bundleIds: string[]) {
  const part = PART[type]
  if (!part || !stepId || !capturedAt || !bundleIds.length) return
  const entries = await db.cardEntry.findMany({
    where: { stepId, status: { in: ['POSTED', 'PENDING'] }, createdAt: { gt: capturedAt } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, createdAt: true, enteredById: true, status: true, figures: true, card: { select: { version: true, transfer: { select: { transferNumber: true } } } } },
  })
  const wanted = new Set(bundleIds)
  for (const e of entries) {
    const covers = ((e.figures as { covers?: CardCovers } | null)?.covers ?? { in: [], work: [] })[part] ?? []
    const hit = covers.find((id) => wanted.has(id))
    if (!hit) continue
    const [bundle, typist] = await Promise.all([
      db.productionBundle.findUnique({ where: { id: hit }, select: { code: true } }),
      db.user.findUnique({ where: { id: e.enteredById }, select: { name: true } }),
    ])
    throw new AppError(
      `${bundle?.code ?? 'That bundle'} was already entered from card ${e.card.transfer.transferNumber}${e.card.version > 1 ? ` (duplicate ${e.card.version})` : ''} by ${typist?.name ?? 'the office'} on ${e.createdAt.toISOString().slice(0, 10)}${e.status === 'PENDING' ? ', waiting for approval' : ''}, after this phone save was made. It is not saved twice.`,
      409,
      'ALREADY_ON_CARD',
    )
  }
}
