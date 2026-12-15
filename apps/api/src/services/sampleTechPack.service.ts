import type { Prisma } from '@prisma/client'
import { normaliseTechPackContent, type TechPackContent } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import type { techPackDraftSchema } from '../schemas/sampling.schemas'
import type { z } from 'zod'

type Tx = Prisma.TransactionClient

/**
 * A sample's tech pack (owner, 15 Dec 2026): the request's draft (version 0,
 * for its latest round) and its made versions (1, 2…), each with its PDF in
 * Files. The draft is saved apart from the sample, so saving it never moves
 * the sample's version or its activity; making a version is a sample action
 * (MAKE_TECH_PACK).
 */

export interface TechPackDraftView {
  roundId: string
  content: TechPackContent
  updatedAt: string
  updatedByName: string
}
export interface TechPackVersionView {
  id: string
  version: number
  roundId: string
  revision: number
  attachmentId: string | null
  fileName: string | null
  madeAt: string | null
  madeByName: string | null
}

const draftView = (row: { roundId: string; content: unknown; updatedAt: Date; updatedByName: string }): TechPackDraftView => ({
  roundId: row.roundId,
  content: normaliseTechPackContent(row.content),
  updatedAt: row.updatedAt.toISOString(),
  updatedByName: row.updatedByName,
})

/** The draft, the made versions (newest first), and the newest one's content for a new draft to start from. */
export async function techPackView(db: Tx, requestId: string) {
  const rows = await db.sampleTechPack.findMany({
    where: { requestId },
    orderBy: { version: 'desc' },
    include: { round: { select: { revision: true } }, attachment: { select: { fileName: true } } },
  })
  const draft = rows.find((r) => r.version === 0) ?? null
  const made = rows.filter((r) => r.version > 0)
  const versions: TechPackVersionView[] = made.map((r) => ({
    id: r.id,
    version: r.version,
    roundId: r.roundId,
    revision: r.round.revision,
    attachmentId: r.attachmentId,
    fileName: r.attachment?.fileName ?? null,
    madeAt: r.madeAt?.toISOString() ?? null,
    madeByName: r.madeByName,
  }))
  return {
    draft: draft ? draftView(draft) : null,
    versions,
    lastContent: made[0] ? normaliseTechPackContent(made[0].content) : null,
    // What the newest version printed from the specification, for "changed since vN" (stage 2).
    lastPrinted: (made[0]?.printed as Record<string, unknown> | null | undefined) ?? null,
  }
}

/**
 * Saves the draft for the latest round, under the request's lock. `base` is
 * the draft's time when it was read: another window's save since is refused,
 * never written over. A draft begun on an older round moves to the latest.
 */
export async function saveTechPackDraft(
  tx: Tx,
  requestId: string,
  d: z.infer<typeof techPackDraftSchema>,
  actor: { name: string }
): Promise<TechPackDraftView> {
  await tx.$queryRaw`SELECT id FROM ld_erp.sample_requests WHERE id = ${requestId} FOR UPDATE`
  const request = await tx.sampleRequest.findUnique({
    where: { id: requestId },
    select: {
      number: true,
      deletedAt: true,
      cancelledAt: true,
      rounds: { orderBy: { revision: 'desc' }, take: 1, select: { id: true } },
    },
  })
  if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  if (request.deletedAt) throw new AppError(`${request.number} is in the recycle bin.`, 404, 'SAMPLE_BINNED')
  if (request.cancelledAt) throw new AppError('This request is cancelled.', 409, 'SAMPLE_RULE')
  if (request.rounds[0]?.id !== d.roundId)
    throw new AppError('Only the latest sample round’s tech pack can be changed.', 409, 'SAMPLE_RULE')
  const draft = await tx.sampleTechPack.findUnique({ where: { requestId_version: { requestId, version: 0 } } })
  if ((draft ? draft.updatedAt.toISOString() : null) !== d.base)
    throw new AppError(
      'This tech pack was changed in another window. Open it again before saving.',
      409,
      'STALE_TECH_PACK'
    )
  const content = d.content as unknown as Prisma.InputJsonValue
  const row = draft
    ? await tx.sampleTechPack.update({
        where: { id: draft.id },
        data: { roundId: d.roundId, content, updatedByName: actor.name },
      })
    : await tx.sampleTechPack.create({
        data: { requestId, roundId: d.roundId, version: 0, content, updatedByName: actor.name },
      })
  return draftView(row)
}
