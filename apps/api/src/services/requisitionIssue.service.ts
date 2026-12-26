import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import type { AuthRequest } from '../middleware/auth'
import { issueRequisition } from '../routes/inventory.routes'
import { checkFifo, lockPackage, packageRules, positionOf, replacementsOf, round3, takeFromPackage } from './package.service'
import { issueToFloor, onFloorRules, receiverFor } from './sticker/custody.service'

type Db = Prisma.TransactionClient

/**
 * The requisition window's issue (26 Dec 2026, the owner: "scan, then confirm
 * once", and stickers made in the window for stock that has none).
 *
 * Which of a requisition's lines are issued by their sticker — the item's
 * category says so, or it has stickers in store — and, for those, how much of
 * its stock in each store has no sticker yet: what the window offers to make
 * stickers for, instead of a typed box the server would refuse.
 */
export async function stickerFacts(db: Db, mrId: string) {
  const lines = await db.materialRequisitionLine.findMany({
    where: { mrId },
    select: { id: true, itemId: true, ownership: true, ownerCustomerId: true, item: { select: { categoryId: true } } },
  })
  if (!lines.length) return { bySticker: [] as string[], loose: [] as Array<{ lineId: string; warehouseId: string; store: string; qty: number }> }
  const rule = await packageRules(db)
  const itemIds = [...new Set(lines.map((l) => l.itemId))]
  // The stores each item is in: by its stock on the ledger, and by stickers still on a rack.
  const [held, stickered] = await Promise.all([
    db.$queryRaw<Array<{ itemId: string; warehouseId: string; store: string; ownership: string; ownerCustomerId: string | null }>>`
      SELECT DISTINCT l."itemId", l."warehouseId", w.name AS store, l.ownership::text AS ownership, l."ownerCustomerId"
      FROM ld_erp.stock_ledger l JOIN ld_erp.warehouses w ON w.id = l."warehouseId"
      WHERE l."itemId" = ANY(${itemIds}) AND l."sizeId" IS NULL
      GROUP BY l."itemId", l."warehouseId", w.name, l.ownership, l."ownerCustomerId"
      HAVING SUM(l."inQty" - l."outQty") > 0.0005`,
    db.stockPackage.groupBy({ by: ['itemId'], where: { itemId: { in: itemIds }, status: 'IN_STOCK' }, _count: true }),
  ])
  const hasStickers = new Set(stickered.map((s) => s.itemId))
  const bySticker = lines.filter((l) => hasStickers.has(l.itemId) || (l.item.categoryId ? rule(l.item.categoryId).tracked : false)).map((l) => l.id)
  const loose: Array<{ lineId: string; warehouseId: string; store: string; qty: number }> = []
  for (const l of lines) {
    if (!bySticker.includes(l.id)) continue
    const spots = held.filter((h) => h.itemId === l.itemId && h.ownership === l.ownership && (h.ownerCustomerId ?? null) === (l.ownerCustomerId ?? null))
    for (const s of spots) {
      const pos = await positionOf(db, { itemId: l.itemId, warehouseId: s.warehouseId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId ?? null })
      if (pos.loose > 0.0005) loose.push({ lineId: l.id, warehouseId: s.warehouseId, store: s.store, qty: pos.loose })
    }
  }
  return { bySticker, loose }
}

/** What a retired sticker became, in words: scan the sticker that took its place. */
export async function retiredMessage(tx: Prisma.TransactionClient, pkg: { id: string; code: string; status?: string }, unit: string, outcome: string) {
  const now = await replacementsOf(tx, pkg.id)
  const list = now.map((n) => `${n.code} (${n.qty} ${unit})`.replace(' )', ')')).join(', ')
  if (pkg.status === 'MERGED') {
    return now.length
      ? `Sticker ${pkg.code} was retired when its package was put together with others. It is now ${list}: scan that sticker instead. ${outcome}`
      : `Sticker ${pkg.code} was retired when its package was put together with others, and nothing of it is left in stock. ${outcome}`
  }
  return now.length
    ? `Sticker ${pkg.code} was retired when part of its roll went out. What is left of it is now ${list}: scan that sticker instead. ${outcome}`
    : `Sticker ${pkg.code} was retired when its roll was split, and nothing of it is left in stock. ${outcome}`
}

export interface PackageIssueInput {
  mrId: string
  lineId: string
  qty: number
  /** The store manager's reason for taking a newer package before an older one. */
  fifoReason?: string | null
  /** "To whom" (docs/16 R2): a contractor from the master, for a roll kept tracked on the floor. */
  toContractorId?: string | null
}

/**
 * One sticker issued against a requisition line: every rule of the scan
 * route (withdrawn, emptied, retired, held, a fixed asset, more than it holds,
 * another item or owner, another brand's share, FIFO), the issue itself, and
 * the package taken down — or handed onto the floor for a roll kept tracked.
 * The body of POST /packages/:id/issue, shared with the requisition window's
 * one issue of several stickers (26 Dec 2026). `exclude`: packages issued in
 * the same go, which do not count as older stock left on the rack.
 */
export async function issueFromPackage(tx: Db, packageId: string, input: PackageIssueInput, user: AuthRequest['user'], opts: { exclude?: string[] } = {}) {
  const pkg = await lockPackage(tx, packageId)
  const unit = pkg.item.uom?.symbol ?? ''
  if (pkg.status === 'EMPTY') {
    // Already used up: say where it went, so nobody hunts for the roll.
    const last = await tx.stockPackageMove.findFirst({ where: { packageId: pkg.id, type: 'ISSUED' }, orderBy: { createdAt: 'desc' } })
    throw new AppError(
      last
        ? `Sticker ${pkg.code} was already issued on ${last.createdAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} to ${last.referenceNumber ?? 'a requisition'}${last.notes ? ` (${last.notes})` : ''}. No second issue was posted.`
        : `Sticker ${pkg.code} is empty; nothing can be issued from it. No issue was posted.`,
      409,
      'ALREADY_ISSUED',
    )
  }
  if (pkg.status === 'SPLIT' || pkg.status === 'MERGED') throw new AppError(await retiredMessage(tx, pkg, unit, 'Nothing was issued.'), 409, 'STICKER_RETIRED')
  if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} is withdrawn; nothing can be issued from it.`, 400, 'NOT_IN_STOCK')
  // A machine is not used up: it moves to the department it works at.
  if (pkg.item.type === 'FIXED_ASSET') {
    throw new AppError(`${pkg.code} is a fixed asset (${pkg.item.code}). It is not issued: move it to the department it goes to, with Move.`, 400, 'FIXED_ASSET')
  }
  // A held roll stays on the rack until an approver releases it or it goes back to the customer.
  if (pkg.grade === 'R') {
    throw new AppError(`${pkg.code} is on hold: rejected at receipt${pkg.sourceRef ? ` on ${pkg.sourceRef}` : ''}. It cannot be issued until an approver releases it.`, 409, 'HELD')
  }
  if (pkg.grade === 'Q') throw new AppError(`${pkg.code} is To inspect: it came back from a job worker and waits for inspection. It cannot be issued until it is inspected.`, 409, 'TO_INSPECT')
  if (input.qty > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} has only ${Number(pkg.qty)} ${unit} in it.`, 400, 'OVER_PACKAGE')
  const line = await tx.materialRequisitionLine.findUnique({ where: { id: input.lineId }, select: { mrId: true, itemId: true, ownership: true, ownerCustomerId: true } })
  if (!line || line.mrId !== input.mrId) throw new AppError('That line is not on this requisition.', 400, 'WRONG_LINE')
  if (line.itemId !== pkg.itemId) throw new AppError(`That requisition line is not for ${pkg.item.name}.`, 400, 'WRONG_ITEM')
  if (line.ownership !== pkg.ownership || (line.ownerCustomerId ?? null) !== (pkg.ownerCustomerId ?? null)) {
    throw new AppError("That requisition wants a different owner's stock than this package holds.", 400, 'WRONG_OWNER')
  }

  // Whose roll it is (multi-brand phase 5): an MO's issue may take its own
  // brand's rolls and central ones; another brand's earmark is not its to take.
  const forMo = await tx.materialRequisition.findUnique({ where: { id: input.mrId }, select: { mo: { select: { brandId: true } } } })
  const usable: Array<string | null> = line.ownership === 'OWNED' && forMo?.mo?.brandId ? [forMo.mo.brandId, null] : [null]
  if (!usable.includes(pkg.brandId ?? null)) {
    const whose = pkg.brandId ? (await tx.brand.findUnique({ where: { id: pkg.brandId }, select: { name: true } }))?.name : null
    throw new AppError(`${pkg.code} is assigned to ${whose ?? 'another brand'}: it is not this requisition's to issue. Scan another roll, or move it between the brands first (approved).`, 409, 'OTHER_BRANDS_STOCK')
  }

  // FIFO: an older package of the same item in this store goes first,
  // unless the store manager lets this one go, with a reason.
  const fifo = await checkFifo(tx, pkg, user, input.fifoReason, unit, opts.exclude ?? [], usable)

  // The issue itself, with every rule the Issue screen has.
  // The scanned package comes down below, by itself: no other sticker is touched.
  const issued = await issueRequisition(tx, input.mrId, { lines: [{ lineId: input.lineId, issueQty: input.qty, warehouseId: pkg.warehouseId }] }, user, { stickers: 'caller', fromShare: pkg.brandId ?? null })

  // A roll kept tracked after issue (docs/16 R2, R3): it goes on the floor
  // to the receiver, whole or as a sticker of its own for the part issued.
  const category = (await tx.item.findUnique({ where: { id: pkg.itemId }, select: { categoryId: true } }))?.categoryId
  if ((await onFloorRules(tx))(category)) {
    const mr = { id: issued.after.id, mrNumber: issued.after.mrNumber, moId: issued.after.moId ?? null }
    const to = await receiverFor(tx, { moId: mr.moId, departmentId: issued.after.departmentId }, input.toContractorId)
    const went = await issueToFloor(tx, pkg, input.qty, { mr, to, userId: user!.id, unit, scanned: true, fifo })
    const audit = { mr: issued.after as unknown, handedOver: issued.handedOver as unknown }
    const stays = went.cutOff ? round3(Number(pkg.qty) - input.qty) : 0
    return {
      audit,
      pkgId: pkg.id,
      scannedId: pkg.id,
      code: pkg.code,
      mrId: issued.after.id,
      mrNumber: issued.after.mrNumber,
      left: stays,
      issuedAs: went.code,
      newSticker: went.cutOff ? { id: went.id, code: went.code, qty: went.qty } : null,
      fifoReason: fifo.fifoReason,
      onFloor: { handoverId: went.handoverId, to: went.to.name } as { handoverId: string; to: string } | null,
      message: went.cutOff
        ? `${input.qty} ${unit} of ${pkg.code} issued on ${issued.after.mrNumber} as ${went.code}, to ${went.to.name}: print its sticker. It is theirs once they count it in; ${stays} ${unit} stays on ${pkg.code}.`
        : `${pkg.code} (${input.qty} ${unit}) issued on ${issued.after.mrNumber} to ${went.to.name}. It stays tracked on the floor and is theirs once they count it in.`,
    }
  }

  // Part of a packet: it keeps its code and its sticker, and only what it
  // holds goes down — 50, then 40, then 35. All of it: the packet is empty.
  const ref = { referenceType: 'MATERIAL_REQUISITION', referenceId: input.mrId, referenceNumber: issued.after.mrNumber }
  const { left } = await takeFromPackage(tx, pkg, input.qty, {
    ...ref,
    ...fifo,
    notes: `To ${issued.after.department?.name ?? 'production'}`,
    userId: user?.id ?? null,
  })
  const audit = { mr: issued.after as unknown, handedOver: issued.handedOver as unknown }
  return {
    audit,
    pkgId: pkg.id,
    scannedId: pkg.id,
    code: pkg.code,
    mrId: issued.after.id,
    mrNumber: issued.after.mrNumber,
    left,
    issuedAs: pkg.code,
    // A part issued no longer makes a new sticker; kept for a repeat of an issue from before.
    newSticker: null as { id: string; code: string; qty: number } | null,
    fifoReason: fifo.fifoReason,
    onFloor: null as { handoverId: string; to: string } | null,
    message:
      left > 0
        ? `${input.qty} ${unit} issued from ${pkg.code} against ${issued.after.mrNumber}. ${left} ${unit} left on the same sticker.`
        : `${input.qty} ${unit} issued from ${pkg.code} against ${issued.after.mrNumber}. The package is now empty.`,
  }
}
