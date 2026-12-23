import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { lockPackage, recordPackageMove, round3, takeFromPackage } from '../package.service'

/*
 * Stock coming back on its own sticker (22 Dec 2026, the owner: "same sticker for life"; Part 2 of every inward
 * traced, step 1).
 *
 * Stock that goes out without a scan — a typed issue to the floor, a challan to a job worker — has its stickers
 * taken down, and each sticker's history names the document it went out on (ISSUED, −qty). What comes back on a
 * return against that document goes back on those same stickers, with their code and their lot: the sticker taken
 * from last first, as the roll most likely still open on the table (the owner, 22 Dec 2026), then the one before,
 * each up to what that document took from it and no more than it first held. A sticker since merged, split, voided,
 * kept on the floor or in stock in another store cannot take it; what none can take is left for a new sticker,
 * which carries the lot of the sticker it would have gone on.
 */

/**
 * What a put-back is written under on a sticker's history, by the document bringing it back: its own name, apart
 * from a roll scanned back (FLOOR_RETURN, JOB_WORK_RETURN), which its own undo looks for.
 */
export const PUT_BACK_REF = {
  MR_RETURN: 'MR_RETURN_PUT_BACK',
  JOB_WORK_RETURN: 'JOB_WORK_RETURN_PUT_BACK',
} as const

/** A document whose stock is coming back: the one the stickers were taken down for. */
export interface TakenBy {
  referenceType: string
  referenceIds: string[]
}
const takenWhere = (t: TakenBy | TakenBy[]) =>
  (Array.isArray(t) ? t : [t]).filter((x) => x.referenceIds.length).map((x) => ({ referenceType: x.referenceType, referenceId: { in: x.referenceIds } }))

export async function putBackOnStickers(
  tx: Prisma.TransactionClient,
  opts: {
    /** One document or several: a challan, and the return itself where it took them down at the job worker's. */
    takenBy: TakenBy | TakenBy[]
    itemId: string
    ownership: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId: string | null
    /** The share it came back into: only that share's stickers take it. */
    brandId: string | null
    /** The grade it came back as: rejected stock goes back on its held stickers. Usable (A) left out. */
    grade?: string
    /** The store it came back into: a sticker put back is in that store now. */
    warehouseId: string
    qty: number
    /** The document bringing it back, written on each sticker's history (and found again to cancel it). */
    by: { referenceType: string; referenceId: string; referenceNumber: string; notes: string }
    userId: string | null
  },
): Promise<{ put: number; left: number; codes: string[]; lotNo: string | null }> {
  let left = round3(opts.qty)
  const codes: string[] = []
  const by = takenWhere(opts.takenBy)
  if (left <= 0.0005 || !by.length) return { put: 0, left, codes, lotNo: null }
  const taken = await tx.stockPackageMove.findMany({
    where: {
      type: 'ISSUED',
      OR: by,
      qty: { lt: 0 },
      package: { itemId: opts.itemId, ownership: opts.ownership, ownerCustomerId: opts.ownerCustomerId, brandId: opts.brandId, grade: opts.grade ?? 'A' },
    },
    select: { packageId: true, qty: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })
  // Each sticker once, in the order it was last taken from; what the document took from it in all.
  const order: string[] = []
  const tookFrom = new Map<string, number>()
  for (const m of taken) {
    if (!tookFrom.has(m.packageId)) order.push(m.packageId)
    tookFrom.set(m.packageId, round3((tookFrom.get(m.packageId) ?? 0) - Number(m.qty)))
  }
  let lotNo: string | null = null
  for (const id of order) {
    if (left <= 0.0005) break
    const pkg = await lockPackage(tx, id)
    lotNo ??= pkg.lotNo
    const usable = pkg.status === 'EMPTY' || (pkg.status === 'IN_STOCK' && pkg.warehouseId === opts.warehouseId)
    if (!usable || pkg.mergedIntoId) continue
    const room = round3(Math.min(tookFrom.get(id) ?? 0, Number(pkg.initialQty) - Number(pkg.qty)))
    const put = round3(Math.min(room, left))
    if (put <= 0.0005) continue
    const now = round3(Number(pkg.qty) + put)
    await tx.stockPackage.update({ where: { id }, data: { qty: now, status: 'IN_STOCK', warehouseId: opts.warehouseId } })
    await recordPackageMove(tx, {
      packageId: id,
      type: 'RETURNED',
      qty: put,
      balanceAfter: now,
      warehouseId: opts.warehouseId,
      toWarehouseId: opts.warehouseId,
      referenceType: opts.by.referenceType,
      referenceId: opts.by.referenceId,
      referenceNumber: opts.by.referenceNumber,
      notes: opts.by.notes,
      userId: opts.userId,
    })
    codes.push(pkg.code)
    lotNo = pkg.lotNo
    left = round3(left - put)
  }
  return { put: round3(opts.qty - left), left, codes, lotNo }
}

/**
 * A move between stores undone (22 Dec 2026, Part 2 step 3): the stickers it moved go back where they came from as
 * themselves — only those still where it put them, in stock, holding what they held when they arrived. One issued
 * from, cut or moved on since stays where it is, and the stock service's own rule deals with the rest as before.
 * Called before the stock moves back, so the stickers left behind still answer for what is there.
 */
export async function moveBackMoved(
  tx: Prisma.TransactionClient,
  opts: {
    /** The document that moved them: its id on each sticker's history. */
    movedBy: string
    /** Where it put them, and where they came from. */
    from: string
    to: string
    by: { referenceType: string; referenceId: string; referenceNumber: string; notes: string }
    userId: string | null
  },
): Promise<string[]> {
  const moves = await tx.stockPackageMove.findMany({
    where: { type: 'TRANSFERRED', referenceId: opts.movedBy, toWarehouseId: opts.from },
    select: { packageId: true, balanceAfter: true },
    orderBy: { createdAt: 'asc' },
  })
  const codes: string[] = []
  const seen = new Set<string>()
  for (const m of moves) {
    if (seen.has(m.packageId)) continue
    seen.add(m.packageId)
    const pkg = await lockPackage(tx, m.packageId)
    if (pkg.status !== 'IN_STOCK' || pkg.warehouseId !== opts.from || Math.abs(Number(pkg.qty) - Number(m.balanceAfter)) > 0.0005) continue
    await tx.stockPackage.update({ where: { id: pkg.id }, data: { warehouseId: opts.to, rack: null } })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'TRANSFERRED',
      qty: Number(pkg.qty),
      balanceAfter: Number(pkg.qty),
      warehouseId: opts.from,
      toWarehouseId: opts.to,
      referenceType: opts.by.referenceType,
      referenceId: opts.by.referenceId,
      referenceNumber: opts.by.referenceNumber,
      notes: opts.by.notes,
      userId: opts.userId,
    })
    codes.push(pkg.code)
  }
  return codes
}

/** Stickers going with their stock to another store, whole, as themselves: moved, not taken down. */
export async function moveStickersTo(
  tx: Prisma.TransactionClient,
  ids: string[],
  to: string,
  by: { referenceType: string; referenceId: string; referenceNumber?: string | null; notes: string },
  userId: string | null,
): Promise<number> {
  for (const id of ids) {
    const pkg = await lockPackage(tx, id)
    await tx.stockPackage.update({ where: { id }, data: { warehouseId: to, rack: null } })
    await recordPackageMove(tx, {
      packageId: id,
      type: 'TRANSFERRED',
      qty: Number(pkg.qty),
      balanceAfter: Number(pkg.qty),
      warehouseId: pkg.warehouseId,
      toWarehouseId: to,
      referenceType: by.referenceType,
      referenceId: by.referenceId,
      referenceNumber: by.referenceNumber ?? null,
      notes: by.notes,
      userId,
    })
  }
  return ids.length
}

/** The lot of the sticker a document last took an item from: what comes back of it is that lot. */
export async function lotTakenBy(tx: Prisma.TransactionClient, takenBy: TakenBy | TakenBy[], itemId: string): Promise<string | null> {
  const by = takenWhere(takenBy)
  if (!by.length) return null
  const m = await tx.stockPackageMove.findFirst({
    where: { type: 'ISSUED', OR: by, qty: { lt: 0 }, package: { itemId, lotNo: { not: null } } },
    select: { package: { select: { lotNo: true } } },
    orderBy: { createdAt: 'desc' },
  })
  return m?.package.lotNo ?? null
}

/**
 * A return cancelled: what it put back on stickers comes off them again, before its stock goes out, so taking the
 * stock out does not take another roll's sticker down in its place. Refused when a sticker no longer holds what was
 * put on it: it has been issued or moved since.
 */
export async function takeBackPutBacks(
  tx: Prisma.TransactionClient,
  by: { referenceType: string; referenceId: string; referenceNumber: string },
  cancel: { referenceType: string; notes: string },
  userId: string | null,
): Promise<number> {
  const moves = await tx.stockPackageMove.findMany({
    where: { type: 'RETURNED', referenceType: by.referenceType, referenceId: by.referenceId },
    select: { packageId: true, qty: true },
    orderBy: { createdAt: 'asc' },
  })
  for (const m of moves) {
    const pkg = await lockPackage(tx, m.packageId)
    const qty = round3(Number(m.qty))
    if (pkg.status !== 'IN_STOCK' || Number(pkg.qty) < qty - 0.0005) {
      throw new AppError(`${pkg.code} came back on ${by.referenceNumber} and has been issued or moved since, so the return cannot be taken back. Correct the stock with a stock adjustment instead.`, 409, 'STOCK_ALREADY_USED')
    }
    await takeFromPackage(tx, pkg, qty, { referenceType: cancel.referenceType, referenceId: by.referenceId, referenceNumber: by.referenceNumber, notes: cancel.notes, userId })
  }
  return moves.length
}
