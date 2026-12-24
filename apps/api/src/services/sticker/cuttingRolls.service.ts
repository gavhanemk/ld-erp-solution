import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { lockPackage, recordPackageMove, round3 } from '../package.service'
import { countIn, holderName } from './custody.service'

/*
 * The rolls handed to a cutting contractor with a lay (22 Dec 2026, the owner:
 * "scan each roll's sticker when it is handed over, so we always know which
 * roll is with which contractor").
 *
 * Issuing sizes to a cutting contractor on the cutting sheet also hands them
 * the rolls, ticked (each was scanned once, at the store's issue — not scanned again here, the owner): each goes
 * from the cutting department to the contractor
 * and is counted in at once — they take it in person — so it is theirs from
 * then on, and "Receive with rolls" finds it with them. Whole rolls only:
 * what is not used comes back as an end bit when the lay is received. A roll
 * already with that contractor is noted on the lay and stays theirs. Nothing
 * new is stored: a roll's hand-over carries the lay (referenceType
 * CUTTING_ISSUE, referenceId the cutting order, referenceNumber its number),
 * and its moves say so in Track & Trace. Cancelling a lay before it comes back
 * cut hands its rolls back to the cutting department.
 */

type Db = Prisma.TransactionClient

/** A roll's hand-over to a cutting contractor with a lay, and back when the lay is cancelled. */
export const CUT_ISSUE_REF = 'CUTTING_ISSUE'
export const CUT_ISSUE_BACK_REF = 'CUTTING_ISSUE_CANCELLED'

/** The department that cuts an order: its cutting step's. */
async function cuttingDeptOf(db: Db, moId: string) {
  const step = await db.mOStep.findFirst({ where: { moId, kind: 'CUTTING', skippedAt: null }, select: { departmentId: true }, orderBy: { sequence: 'asc' } })
  return step?.departmentId ?? null
}

/** The cutting contractor by name, as the Contractors master spells it: rolls are only handed to one in it. */
async function contractorNamed(db: Db, name: string | null | undefined) {
  const clean = name?.trim().replace(/\s+/g, ' ')
  if (!clean) return null
  return db.contractor.findFirst({ where: { name: { equals: clean, mode: 'insensitive' }, isActive: true }, select: { id: true, name: true } })
}

/**
 * The order's rolls that may go on a lay: on the floor for this order, not in
 * transit, of the lay's fabric, and held by the cutting department or by the
 * contractor the lay is for.
 */
export async function rollsToGive(db: Db, moId: string, opts: { fabricItemId?: string | null; cutterName?: string | null }) {
  const [dept, cutter] = await Promise.all([cuttingDeptOf(db, moId), contractorNamed(db, opts.cutterName)])
  const holders: Prisma.StockPackageWhereInput[] = []
  if (dept) holders.push({ holderKind: 'DEPARTMENT', holderId: dept })
  if (cutter) holders.push({ holderKind: 'CONTRACTOR', holderId: cutter.id })
  if (!holders.length) return []
  const rows = await db.stockPackage.findMany({
    where: { status: 'ON_FLOOR', heldForMoId: moId, openHandoverId: null, ...(opts.fabricItemId ? { itemId: opts.fabricItemId } : {}), OR: holders },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, qty: true, lotNo: true, supplierLot: true, itemId: true, holderKind: true, item: { select: { code: true, uom: { select: { symbol: true } } } } },
  })
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    qty: round3(Number(r.qty)),
    unit: r.item.uom?.symbol ?? '',
    lotNo: r.lotNo,
    /** The supplier's (or an old ERP's) lot: rolls of two are not laid together, or the shades may differ. */
    supplierLot: r.supplierLot,
    itemId: r.itemId,
    itemCode: r.item.code,
    /** With the cutting department, or with this contractor already. */
    with: r.holderKind === 'CONTRACTOR' ? ('cutter' as const) : ('cutting' as const),
  }))
}

/**
 * Hands the rolls to the lay's contractor, counted in at once. Each roll is
 * checked as a lay checks it: on the floor for this order, counted in, of the
 * lay's fabric, and with the cutting department or this contractor. Returns
 * what they hold: the metres given and the rolls' lots.
 */
export async function giveRolls(
  tx: Db,
  cut: { id: string; moId: string; cutOrderNumber: string; fabricItemId: string | null; cutterName: string | null },
  packageIds: string[],
  userId: string,
) {
  const ids = [...new Set(packageIds)].sort()
  if (!ids.length) return { total: 0, unit: '', lots: [] as string[], count: 0 }
  const contractor = await contractorNamed(tx, cut.cutterName)
  if (!contractor) {
    throw new AppError(
      `${cut.cutterName ?? 'The cutting contractor'} is not in the Contractors master, so rolls cannot be handed to them. Add them with "Add new contractor", then issue again.`,
      400,
      'CUTTER_NOT_IN_MASTER',
    )
  }
  const dept = await cuttingDeptOf(tx, cut.moId)
  let total = 0
  let unit = ''
  const lots = new Set<string>()
  // Locked in id order, so two issues taking the same rolls wait for each other rather than deadlock.
  for (const id of ids) {
    const pkg = await lockPackage(tx, id)
    if (pkg.status !== 'ON_FLOOR') {
      throw new AppError(
        pkg.status === 'IN_STOCK' ? `${pkg.code} is in a store: issue it on the order's requisition first.` : `${pkg.code} is ${pkg.status === 'EMPTY' ? 'used up' : pkg.status.toLowerCase()}: nothing of it is left to give.`,
        409,
        'NOT_ON_FLOOR',
      )
    }
    if (pkg.openHandoverId) throw new AppError(`${pkg.code} is still in transit: count it in first.`, 409, 'IN_TRANSIT')
    if (pkg.heldForMoId !== cut.moId) throw new AppError(`${pkg.code} was issued for another order, not this one.`, 409, 'OTHER_ORDER')
    if (cut.fabricItemId && pkg.itemId !== cut.fabricItemId) throw new AppError(`${pkg.code} is ${pkg.item.code}, not the lay's fabric.`, 400, 'OTHER_FABRIC')
    const byCutter = pkg.holderKind === 'CONTRACTOR' && pkg.holderId === contractor.id
    const byDept = pkg.holderKind === 'DEPARTMENT' && !!dept && pkg.holderId === dept
    if (!byCutter && !byDept) {
      throw new AppError(`${pkg.code} is with ${await holderName(tx, pkg.holderKind, pkg.holderId)}, not the cutting department: hand it on first.`, 409, 'NOT_WITH_CUTTING')
    }
    const qty = Number(pkg.qty)
    total += qty
    unit = pkg.item.uom?.symbol ?? unit
    if (pkg.lotNo?.trim()) lots.add(pkg.lotNo.trim())
    if (byCutter) {
      // Theirs already: noted on the lay, nothing moves.
      await recordPackageMove(tx, {
        packageId: pkg.id,
        type: 'HANDED_OVER',
        qty: 0,
        balanceAfter: qty,
        warehouseId: pkg.warehouseId,
        referenceType: CUT_ISSUE_REF,
        referenceId: cut.id,
        referenceNumber: cut.cutOrderNumber,
        notes: `Put on ${cut.cutOrderNumber}, already with ${contractor.name}`,
        userId,
        holderKind: pkg.holderKind,
        holderId: pkg.holderId,
      })
      continue
    }
    const h = await tx.packageHandover.create({
      data: {
        packageId: pkg.id,
        fromKind: pkg.holderKind!,
        fromId: pkg.holderId!,
        toKind: 'CONTRACTOR',
        toId: contractor.id,
        moId: pkg.heldForMoId,
        sentQty: pkg.qty,
        referenceType: CUT_ISSUE_REF,
        referenceId: cut.id,
        referenceNumber: cut.cutOrderNumber,
        sentById: userId,
        // Ticked on the issue window, not scanned: the roll was scanned at the store's issue.
        scanned: false,
      },
    })
    await tx.stockPackage.update({ where: { id: pkg.id }, data: { openHandoverId: h.id } })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'HANDED_OVER',
      qty: 0,
      balanceAfter: qty,
      warehouseId: pkg.warehouseId,
      referenceType: CUT_ISSUE_REF,
      referenceId: cut.id,
      referenceNumber: cut.cutOrderNumber,
      notes: `Given to ${contractor.name} for cutting on ${cut.cutOrderNumber}`,
      userId,
      holderKind: pkg.holderKind,
      holderId: pkg.holderId,
    })
    // They take it in person with the lay: counted in as given.
    await countIn(tx, h.id, { notes: `Taken with ${cut.cutOrderNumber}` }, userId)
  }
  return { total: round3(total), unit, lots: [...lots], count: ids.length }
}

/**
 * The rolls handed over with a lay and still with its contractor, in the order they were given (23 Dec 2026,
 * the owner: one Receive cut window, its rolls already listed — they were scanned once, at the store's issue,
 * and not again). A roll used up, moved on or in transit since is left out. Read only.
 */
export async function rollsOnIssue(db: Db, cutId: string) {
  const moves = await db.stockPackageMove.findMany({
    where: { referenceType: CUT_ISSUE_REF, referenceId: cutId, type: 'HANDED_OVER' },
    orderBy: { createdAt: 'asc' },
    select: { packageId: true },
  })
  const ids = [...new Set(moves.map((m) => m.packageId))]
  if (!ids.length) return []
  const rows = await db.stockPackage.findMany({
    where: { id: { in: ids }, status: 'ON_FLOOR', openHandoverId: null },
    select: { id: true, code: true, qty: true, lotNo: true, holderKind: true, holderId: true, item: { select: { code: true, name: true, uom: { select: { symbol: true } } } } },
  })
  const byId = new Map(rows.map((r) => [r.id, r]))
  const kept = ids.map((id) => byId.get(id)).filter((r): r is (typeof rows)[number] => !!r)
  const names = await Promise.all(kept.map((r) => holderName(db, r.holderKind, r.holderId)))
  return kept.map((r, i) => ({ id: r.id, code: r.code, qty: round3(Number(r.qty)), unit: r.item.uom?.symbol ?? '', item: `${r.item.code} · ${r.item.name}`, lotNo: r.lotNo, holder: names[i] }))
}

/** The rolls handed over with a lay, for a lay that is changed while it is out: none moves with an edit. */
export async function rollsGivenOn(db: Db, cutId: string) {
  return db.stockPackageMove.count({ where: { referenceType: CUT_ISSUE_REF, referenceId: cutId, type: 'HANDED_OVER' } })
}

/**
 * A lay cancelled before it came back cut: the rolls handed over with it go
 * back to whoever gave them (the cutting department), counted in at once. A
 * roll used up since, or already moved on, stays where it is.
 */
export async function takeRollsBack(tx: Db, cut: { id: string; cutOrderNumber: string }, reason: string, userId: string) {
  const given = await tx.packageHandover.findMany({
    where: { referenceType: CUT_ISSUE_REF, referenceId: cut.id, status: 'COUNTED' },
    select: { packageId: true, fromKind: true, fromId: true, toKind: true, toId: true },
    orderBy: { packageId: 'asc' },
  })
  let back = 0
  for (const g of given) {
    const pkg = await lockPackage(tx, g.packageId)
    if (pkg.status !== 'ON_FLOOR' || pkg.openHandoverId || pkg.holderKind !== g.toKind || pkg.holderId !== g.toId) continue
    const toName = await holderName(tx, g.fromKind, g.fromId)
    const h = await tx.packageHandover.create({
      data: {
        packageId: pkg.id,
        fromKind: g.toKind,
        fromId: g.toId,
        toKind: g.fromKind,
        toId: g.fromId,
        moId: pkg.heldForMoId,
        sentQty: pkg.qty,
        referenceType: CUT_ISSUE_BACK_REF,
        referenceId: cut.id,
        referenceNumber: cut.cutOrderNumber,
        sentById: userId,
      },
    })
    await tx.stockPackage.update({ where: { id: pkg.id }, data: { openHandoverId: h.id } })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'HANDED_OVER',
      qty: 0,
      balanceAfter: Number(pkg.qty),
      warehouseId: pkg.warehouseId,
      referenceType: CUT_ISSUE_BACK_REF,
      referenceId: cut.id,
      referenceNumber: cut.cutOrderNumber,
      notes: `Back to ${toName}: ${cut.cutOrderNumber} cancelled (${reason})`,
      userId,
      holderKind: g.toKind,
      holderId: g.toId,
    })
    await countIn(tx, h.id, { notes: `${cut.cutOrderNumber} cancelled` }, userId)
    back += 1
  }
  return back
}
