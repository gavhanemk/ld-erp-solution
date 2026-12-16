import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import type { AuthRequest } from '../middleware/auth'
import { stepBackDocumentNumber } from '../lib/numberSeries'
import { event } from './sampling.service'

type Tx = Prisma.TransactionClient
type Actor = NonNullable<AuthRequest['user']>

/**
 * The recycle bin for sample requests (owner, 11 Dec 2026), as purchase
 * orders and enquiries have one.
 *
 * Only a request that never went further than its draft can be deleted:
 * never released, so nothing was bought, issued, made or sent for it, and no
 * charge stands on it. Anything further along is cancelled with a reason
 * instead, and keeps its history. Binning marks the row; every list and
 * screen outside the bin passes over it; restoring clears the mark. Deleting
 * one for good removes it with its rounds, files and history, and frees its
 * number when it was the newest.
 */

export const DELETE_ONLY_DRAFTS =
  'Only a request that was never released can be deleted. Cancel this one instead: its history stays.'

/** Why this request cannot be deleted, or null when it can. Read under the request's lock. */
export async function deleteBlocker(tx: Tx, id: string): Promise<string | null> {
  const [released, made, charged, ordered] = await Promise.all([
    tx.sampleRound.count({ where: { requestId: id, OR: [{ releasedAt: { not: null } }, { state: { not: 'DRAFT' } }] } }),
    Promise.all([
      tx.sampleStage.count({ where: { round: { requestId: id } } }),
      tx.sampleWork.count({ where: { round: { requestId: id } } }),
      tx.sampleTransfer.count({ where: { round: { requestId: id } } }),
      tx.sampleJobWork.count({ where: { round: { requestId: id } } }),
      tx.sampleDispatch.count({ where: { round: { requestId: id } } }),
      tx.sampleCloseOut.count({ where: { requestId: id } }),
      tx.sampleMaterial.count({
        where: {
          round: { requestId: id },
          OR: [{ issuedQty: { gt: 0 } }, { usedQty: { gt: 0 } }, { wasteQty: { gt: 0 } }, { returnedQty: { gt: 0 } }],
        },
      }),
    ]).then((n) => n.some((x) => x > 0)),
    tx.sampleCharge.count({ where: { requestId: id, removedAt: null } }),
    tx.purchaseOrderLine.count({ where: { sampleMaterial: { round: { requestId: id } } } }),
  ])
  if (released || made || ordered) return DELETE_ONLY_DRAFTS
  if (charged) return 'A charge is recorded on this request. Remove the charge first, or cancel the request instead.'
  return null
}

async function lockedRequest(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.sample_requests WHERE id = ${id} FOR UPDATE`
  const row = await tx.sampleRequest.findUnique({
    where: { id },
    select: { id: true, number: true, version: true, deletedAt: true, style: { select: { code: true, stage: true } } },
  })
  if (!row) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  return row
}

/** Into the bin: refused for anything past its draft. */
export async function binSample(tx: Tx, id: string, actor: Actor, version?: number) {
  const row = await lockedRequest(tx, id)
  if (row.deletedAt) throw new AppError(`${row.number} is already in the recycle bin.`, 409, 'DELETED')
  if (version !== undefined && version !== row.version)
    throw new AppError('This sample changed in another window. Refresh it before deleting.', 409, 'STALE_SAMPLE')
  const blocked = await deleteBlocker(tx, id)
  if (blocked) throw new AppError(blocked, 409, 'SAMPLE_NOT_DELETABLE')
  await event(tx, id, row.version, 'BIN', actor, {})
  await tx.sampleRequest.update({ where: { id }, data: { deletedAt: new Date(), deletedById: actor.id } })
  return `${row.number} moved to the recycle bin. Its number stays reserved until it is restored or deleted permanently.`
}

/** Back out of the bin, as it was. Its number was never given to anything else. */
export async function restoreSample(tx: Tx, id: string, actor: Actor) {
  const row = await lockedRequest(tx, id)
  if (!row.deletedAt) throw new AppError(`${row.number} is not in the recycle bin.`, 409, 'NOT_DELETED')
  await tx.sampleRequest.update({ where: { id }, data: { deletedAt: null, deletedById: null } })
  await event(tx, id, row.version, 'RESTORE', actor, {})
  return `${row.number} restored. It is back in the sample register.`
}

/**
 * Gone for good, from the register or from the bin, with its rounds, files
 * and history. Returns the storage paths to remove once committed, and the
 * message. A development style made for it stays in Masters → Styles.
 */
export async function deleteSampleForGood(tx: Tx, id: string) {
  const row = await lockedRequest(tx, id)
  const blocked = await deleteBlocker(tx, id)
  if (blocked) throw new AppError(blocked, 409, 'SAMPLE_NOT_DELETABLE')
  const files = await tx.sampleAttachment.findMany({ where: { requestId: id }, select: { storagePath: true } })
  const round = { round: { requestId: id } }
  // A tech pack keeps its file, so it goes first.
  await tx.sampleTechPack.deleteMany({ where: { requestId: id } })
  await tx.sampleAttachment.deleteMany({ where: { requestId: id } })
  await tx.sampleCharge.deleteMany({ where: { requestId: id } })
  await tx.sampleMaterial.deleteMany({ where: round })
  await tx.sampleEvent.deleteMany({ where: { requestId: id } })
  await tx.sampleRound.deleteMany({ where: { requestId: id } })
  await tx.sampleRequest.delete({ where: { id } })
  const freed = await stepBackDocumentNumber(tx, 'SAMPLE', row.number)
  const style =
    row.style?.stage === 'DEVELOPMENT'
      ? ` Its development style ${row.style.code} stays in Masters → Styles; delete it there if it is not wanted.`
      : ''
  return {
    removeObjects: files.map((f) => f.storagePath),
    message: `${row.number} deleted permanently.${freed ? ` The next sample request takes ${row.number}.` : ''}${style}`,
  }
}

/** What is in the bin, newest first, for Settings → Recycle bin. */
export async function binnedSamples(tx: Tx) {
  const rows = await tx.sampleRequest.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: 'desc' },
    take: 200,
    select: {
      id: true,
      number: true,
      title: true,
      deletedAt: true,
      deletedById: true,
      customer: { select: { name: true } },
      brand: { select: { name: true } },
      _count: { select: { attachments: true } },
    },
  })
  const ids = [...new Set(rows.map((r) => r.deletedById).filter(Boolean))] as string[]
  const users = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
  const nameById = new Map(users.map((u) => [u.id, u.name]))
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    title: r.title,
    buyer: r.customer?.name ?? 'Internal development',
    brand: r.brand.name,
    files: r._count.attachments,
    deletedAt: r.deletedAt,
    deletedBy: r.deletedById ? (nameById.get(r.deletedById) ?? 'Someone since removed') : null,
  }))
}
