import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'

/**
 * The contractor bundles sent on our floor are given to (docs/16 §22.3, the owner, 14 Dec 2026):
 * the one the office picked when sending them, else the step's planned contractor. The work card
 * prints them; entering the card for somebody else needs a reason (P9).
 */
export async function givenTo(tx: Prisma.TransactionClient, stepId: string, picked: string | null | undefined) {
  if (picked) {
    const c = await tx.contractor.findUnique({ where: { id: picked }, select: { isActive: true } })
    if (!c?.isActive) throw new AppError('That contractor is not in use.', 400, 'BAD_CONTRACTOR')
    return picked
  }
  return (await tx.mOStep.findUnique({ where: { id: stepId }, select: { contractorId: true } }))?.contractorId ?? null
}
