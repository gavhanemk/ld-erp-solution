import type { Prisma } from '@prisma/client'
import { dispatch as sendNow } from '../apps/api/src/services/floor.service'

/**
 * For the floor checks (Step 1, 24 Dec 2026): only a bundle whose sticker is confirmed is sent on, so a check
 * that is not about stickers sends as the floor does — every sticker of the order scanned first. Inside the
 * check's own transaction, so nothing of it is kept.
 */
export async function stickersScanned(tx: Prisma.TransactionClient, moId: string) {
  await tx.productionBundle.updateMany({ where: { moId, confirmedAt: null }, data: { confirmedAt: new Date(), confirmedHow: 'SCANNED' } })
}

/** The floor's send, its order's stickers scanned first. */
export const dispatchScanned: typeof sendNow = async (tx, moId, d, userId) => {
  await stickersScanned(tx, moId)
  return sendNow(tx, moId, d, userId)
}
