import type { Prisma, PrismaClient } from '@prisma/client'
import { bundleMoShort, shortBundleNo } from '@ld-erp/shared'
import { AppError } from '../../middleware/errorHandler'
import { resolveCode } from './resolve'

/*
 * Sticker confirmation (Step 1 of the after-cutting work, 24 Dec 2026; the owner's decision 6): once a bundle's
 * sticker is stuck on, it is scanned to confirm it, and only a confirmed bundle is sent on. Confirming takes a
 * scan only — the scan is the proof the sticker is on the bundle — so the window that calls this accepts a
 * scanner or the camera, never typing. A scan in a send window confirms the same way (floor.service dispatch).
 *
 * Bundles on the floor before confirming began are marked once "Existing bundle, not scanned"
 * (tools/confirm-existing-bundles.ts; on live only on the owner's word, after he has seen the count and list).
 */

type Db = Prisma.TransactionClient | PrismaClient

export type ConfirmHow = 'SCANNED' | 'EXISTING'
export const CONFIRM_WORDS: Record<ConfirmHow, string> = { SCANNED: 'Scanned', EXISTING: 'Existing bundle, not scanned' }

const PICK = {
  id: true,
  code: true,
  moId: true,
  qty: true,
  confirmedAt: true,
  confirmedHow: true,
  size: { select: { code: true } },
  cuttingOrder: { select: { status: true } },
} as const

/** A scanned sticker confirmed: its bundle, and whether it was confirmed already (then nothing changes). */
export async function confirmSticker(tx: Db, input: { code: string; moId?: string | null }, userId: string) {
  const code = resolveCode(input.code).code
  if (!code) throw new AppError('Scan the bundle’s sticker.', 400, 'NO_CODE')
  const b = await tx.productionBundle.findFirst({ where: { code: { equals: code, mode: 'insensitive' } }, select: PICK })
  if (!b) throw new AppError('Not a bundle sticker.', 404, 'NOT_A_BUNDLE')
  if (input.moId && b.moId !== input.moId) throw new AppError(`This bundle is from ${bundleMoShort(b.code)}, not this order.`, 409, 'OTHER_ORDER')
  if (b.cuttingOrder.status === 'CANCELLED') throw new AppError(`${shortBundleNo(b.code)} is a cancelled bundle: its cut receipt was undone.`, 409, 'CANCELLED_BUNDLE')
  if (b.confirmedAt) return { bundle: b, already: true }
  // Only one of two scans at the same moment confirms it; the other finds it confirmed.
  const done = await tx.productionBundle.updateMany({ where: { id: b.id, confirmedAt: null }, data: { confirmedAt: new Date(), confirmedById: userId, confirmedHow: 'SCANNED' } })
  const now = await tx.productionBundle.findUniqueOrThrow({ where: { id: b.id }, select: PICK })
  return { bundle: now, already: done.count === 0 }
}

/**
 * The bundles of a send that are not confirmed yet: those scanned in the send window are confirmed now (the scan
 * is the proof), any other stops the send. Run inside the send's transaction, so a send refused later confirms
 * nothing.
 */
export async function confirmOnSend(
  tx: Prisma.TransactionClient,
  bundles: Array<{ id: string; code: string; confirmedAt: Date | null }>,
  addedHow: Record<string, string> | undefined,
  userId: string,
) {
  const open = bundles.filter((b) => !b.confirmedAt)
  const notScanned = open.find((b) => addedHow?.[b.id] !== 'SCANNED')
  if (notScanned) {
    throw new AppError(
      `${shortBundleNo(notScanned.code)}: its sticker is not confirmed yet. Scan the sticker (here, or on Confirm stickers) before it is sent.`,
      409,
      'STICKER_NOT_CONFIRMED',
    )
  }
  if (open.length) {
    await tx.productionBundle.updateMany({ where: { id: { in: open.map((b) => b.id) }, confirmedAt: null }, data: { confirmedAt: new Date(), confirmedById: userId, confirmedHow: 'SCANNED' } })
  }
  return open.length
}
