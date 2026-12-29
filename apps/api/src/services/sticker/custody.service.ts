import type { HolderKind, PackageHandover, Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { getNumericPreference } from '../../lib/preferences'
import { createPackages, lockPackage, recordPackageMove, round3, type Splittable } from '../package.service'
import { reverseLinks, writeLinks } from './traceLinks.service'
import { kindOf, namedReasons } from '../jobWork/lossReasons'

/*
 * Who has a roll once it leaves the store (docs/16 R1–R7, R15).
 *
 * A roll of a category kept tracked after issue does not go empty at a
 * requisition issue: it goes ON_FLOOR, in transit to the department or
 * contractor it was issued to, and is theirs once they count it in. The
 * stock ledger is untouched by all of this: the issue and the floor return
 * write it exactly as they always have. These are the package's own moves.
 *
 * A sticker in a store keeps its store in warehouseId, as always. holderKind
 * and holderId are filled only while it is on the floor: in transit, it is
 * still the sender's (R5).
 */

type Db = Prisma.TransactionClient

/** The reference an issue's hand-over carries. */
export const ISSUE_REF = 'MATERIAL_REQUISITION'
export const HAND_ON_REF = 'HAND_ON'
export const RETURN_REF = 'FLOOR_RETURN'
export const WASTE_REF = 'DECLARED_WASTE'
export const SETTLE_REF = 'PACKAGE_HANDOVER'
/** A roll sent to an outside unit on a job-work challan (docs/16 §7 rule 8, E35). */
export const JOB_WORK_REF = 'JOB_WORK_CHALLAN'
/** The trace link from a roll to the job-work challan it went out on. */
export const JOB_WORK_OUT_EVENT = 'JOB_WORK_OUT'
/** A roll back from an outside unit on a Job Work receipt (Receive back), and what the unit used of it. */
export const JOB_WORK_BACK_REF = 'JOB_WORK_RETURN'
export const JOB_WORK_BACK_EVENT = 'JOB_WORK_BACK'

export type Holder = { kind: HolderKind; id: string }

/**
 * Categories whose packages stay alive on the floor after an issue (R2): the
 * category's own "Keep tracking after issue", or any group above it, the same
 * way "Track by package" is read.
 */
export async function onFloorRules(db: Db): Promise<(categoryId: string | null | undefined) => boolean> {
  const all = await db.itemCategory.findMany({ select: { id: true, parentId: true, trackOnFloor: true } })
  const byId = new Map(all.map((c) => [c.id, c]))
  const memo = new Map<string, boolean>()
  return (categoryId) => {
    if (!categoryId) return false
    const had = memo.get(categoryId)
    if (had !== undefined) return had
    let on = false
    for (let c = byId.get(categoryId), i = 0; c && i < 10; c = c.parentId ? byId.get(c.parentId) : undefined, i++) {
      if (c.trackOnFloor) {
        on = true
        break
      }
    }
    memo.set(categoryId, on)
    return on
  }
}

/** Whether one item's packages stay alive on the floor. */
export async function keepsOnFloor(db: Db, itemId: string) {
  const item = await db.item.findUnique({ where: { id: itemId }, select: { categoryId: true } })
  return (await onFloorRules(db))(item?.categoryId)
}

/** Holders by name, for messages and screens: "Cutting", "CON-003 Ramesh", a store, a supplier. */
export async function holderNames(db: Db, list: Array<{ kind: HolderKind | null; id: string | null }>) {
  const ids = (k: HolderKind) => [...new Set(list.filter((h) => h.kind === k && h.id).map((h) => h.id as string))]
  const [stores, departments, contractors, suppliers] = await Promise.all([
    ids('STORE').length ? db.warehouse.findMany({ where: { id: { in: ids('STORE') } }, select: { id: true, name: true } }) : [],
    ids('DEPARTMENT').length ? db.department.findMany({ where: { id: { in: ids('DEPARTMENT') } }, select: { id: true, name: true } }) : [],
    ids('CONTRACTOR').length ? db.contractor.findMany({ where: { id: { in: ids('CONTRACTOR') } }, select: { id: true, code: true, name: true } }) : [],
    ids('VENDOR').length ? db.supplier.findMany({ where: { id: { in: ids('VENDOR') } }, select: { id: true, name: true } }) : [],
  ])
  const out = new Map<string, string>()
  for (const s of stores) out.set(`STORE|${s.id}`, s.name)
  for (const d of departments) out.set(`DEPARTMENT|${d.id}`, `${d.name} department`)
  for (const c of contractors) out.set(`CONTRACTOR|${c.id}`, `${c.code} ${c.name}`)
  for (const s of suppliers) out.set(`VENDOR|${s.id}`, s.name)
  return (h: { kind: HolderKind | null; id: string | null }) => (h.kind && h.id ? (out.get(`${h.kind}|${h.id}`) ?? 'somebody no longer in the masters') : 'nobody')
}

export async function holderName(db: Db, kind: HolderKind | null, id: string | null) {
  return (await holderNames(db, [{ kind, id }]))({ kind, id })
}

/** Checks a holder a roll is being sent to exists and is in use. */
async function checkReceiver(db: Db, to: Holder) {
  if (to.kind === 'CONTRACTOR') {
    const c = await db.contractor.findUnique({ where: { id: to.id }, select: { isActive: true } })
    if (!c?.isActive) throw new AppError('That contractor is not in the Contractors master, or is no longer in use.', 400, 'BAD_RECEIVER')
  } else if (to.kind === 'DEPARTMENT') {
    const d = await db.department.findUnique({ where: { id: to.id }, select: { isActive: true } })
    if (!d?.isActive) throw new AppError('That department is not in use.', 400, 'BAD_RECEIVER')
  } else {
    throw new AppError('A roll on the floor is handed to a department or a contractor. To put it back in a store, return it.', 400, 'BAD_RECEIVER')
  }
}

/**
 * Who a roll issued on a requisition goes to (R2, docs/16 §5.1): the
 * contractor picked under "To whom"; else the one contractor the order's
 * steps in the requisition's department name; else that department. Until
 * cutters are in the Contractors master, that is the Cutting department.
 */
export async function receiverFor(db: Db, mr: { moId: string | null; departmentId: string }, toContractorId?: string | null): Promise<Holder> {
  if (toContractorId) {
    const to: Holder = { kind: 'CONTRACTOR', id: toContractorId }
    await checkReceiver(db, to)
    return to
  }
  if (mr.moId) {
    const steps = await db.mOStep.findMany({ where: { moId: mr.moId, departmentId: mr.departmentId, contractorId: { not: null }, skippedAt: null }, select: { contractorId: true } })
    const named = [...new Set(steps.map((s) => s.contractorId as string))]
    if (named.length === 1) return { kind: 'CONTRACTOR', id: named[0] }
  }
  return { kind: 'DEPARTMENT', id: mr.departmentId }
}

/**
 * Whom a requisition's rolls may be issued to, for the "To whom" choice: its
 * department, the contractors its order's steps there name, and the active
 * contractors who take on those steps' processes.
 */
export async function receiverChoices(db: Db, mrId: string) {
  const mr = await db.materialRequisition.findUnique({ where: { id: mrId }, select: { moId: true, departmentId: true, department: { select: { name: true } } } })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  const steps = mr.moId
    ? await db.mOStep.findMany({ where: { moId: mr.moId, departmentId: mr.departmentId, skippedAt: null }, select: { contractorId: true, operationId: true } })
    : []
  const ops = [...new Set(steps.map((s) => s.operationId))]
  const named = new Set(steps.map((s) => s.contractorId).filter((x): x is string => !!x))
  const contractors = await db.contractor.findMany({
    where: { isActive: true, OR: [{ id: { in: [...named] } }, ...(ops.length ? [{ operationIds: { hasSome: ops } }] : [])] },
    select: { id: true, code: true, name: true },
    orderBy: { name: 'asc' },
  })
  const fallback = await receiverFor(db, { moId: mr.moId, departmentId: mr.departmentId })
  return {
    department: { id: mr.departmentId, name: mr.department.name },
    contractors: contractors.map((c) => ({ id: c.id, label: `${c.code} ${c.name}`, onOrder: named.has(c.id) })),
    default: fallback,
  }
}

async function tolerance(sent: number) {
  const [m, pct] = await Promise.all([getNumericPreference('stickerCountInToleranceM', 0), getNumericPreference('stickerCountInTolerancePct', 0)])
  return Math.max(m, (sent * pct) / 100)
}

const qtyWords = (n: number, unit: string) => `${round3(n)}${unit ? ` ${unit}` : ''}`

/**
 * A requisition issue of a roll kept tracked after issue (R2, R3). The stock
 * ledger issue is the caller's (issueRequisition, as for any scanned issue).
 * Here: the whole roll, or the part issued cut off as a child sticker, goes
 * ON_FLOOR in transit to the receiver, with its hand-over.
 */
export async function issueToFloor(
  tx: Db,
  pkg: Splittable & { packUnit?: string | null },
  qty: number,
  ctx: {
    mr: { id: string; mrNumber: string; moId: string | null }
    to: Holder
    userId: string
    unit: string
    scanned?: boolean
    fifo?: { fifoSkippedId?: string | null; fifoReason?: string | null }
    /** Added to the sticker's own notes: "issued without scanning: sticker torn" (29 Dec 2026). */
    note?: string | null
  },
) {
  const has = round3(Number(pkg.qty))
  const t = round3(qty)
  if (!(t > 0)) throw new AppError('Issue more than nought.', 400, 'BAD_QTY')
  if (t > has + 1e-9) throw new AppError(`${pkg.code} has only ${qtyWords(has, ctx.unit)} in it.`, 400, 'OVER_PACKAGE')
  const toName = await holderName(tx, ctx.to.kind, ctx.to.id)
  const ref = { referenceType: ISSUE_REF, referenceId: ctx.mr.id, referenceNumber: ctx.mr.mrNumber }
  let moving = { id: pkg.id, code: pkg.code, qty: has }
  let cutOff = false
  if (t < has - 0.0005) {
    // Part of a roll (R3): what leaves is a sticker of its own, which goes on
    // the floor; what stays keeps its code on the rack.
    const left = round3(has - t)
    const [part] = await createPackages(tx, {
      spot: { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId },
      packType: pkg.packType,
      packUnit: pkg.packUnit ?? null,
      qtys: [t],
      lotNo: pkg.lotNo,
      supplierLot: pkg.supplierLot,
      rack: null,
      notes: [`${qtyWords(t, ctx.unit)} of ${pkg.code}, issued on ${ctx.mr.mrNumber}`, ctx.note].filter(Boolean).join(' · '),
      sourceType: 'SPLIT',
      sourceId: pkg.sourceId,
      sourceRef: pkg.sourceRef,
      grnLineId: pkg.grnLineId,
      sourceLineId: pkg.sourceLineId ?? null,
      parentId: pkg.id,
      userId: ctx.userId,
      fromPackage: true,
      unit: ctx.unit,
      itemName: '',
      grade: pkg.grade,
    })
    await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: left } })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'ISSUED',
      qty: -t,
      balanceAfter: left,
      warehouseId: pkg.warehouseId,
      ...ref,
      relatedPackageId: part.id,
      ...(ctx.fifo ?? {}),
      notes: [`${qtyWords(t, ctx.unit)} issued as ${part.code}, tracked on the floor with ${toName}; ${qtyWords(left, ctx.unit)} left on this sticker`, ctx.note].filter(Boolean).join(' · '),
      userId: ctx.userId,
      // The new sticker carries the issue's link: its metres are what went.
      link: false,
    })
    moving = { id: part.id, code: part.code, qty: t }
    cutOff = true
  }
  const handover = await tx.packageHandover.create({
    data: {
      packageId: moving.id,
      fromKind: 'STORE',
      fromId: pkg.warehouseId,
      toKind: ctx.to.kind,
      toId: ctx.to.id,
      moId: ctx.mr.moId,
      sentQty: moving.qty,
      ...ref,
      sentById: ctx.userId,
      scanned: ctx.scanned ?? false,
    },
  })
  await tx.stockPackage.update({
    where: { id: moving.id },
    data: { status: 'ON_FLOOR', rack: null, holderKind: 'STORE', holderId: pkg.warehouseId, heldSince: new Date(), heldForMoId: ctx.mr.moId, openHandoverId: handover.id },
  })
  await recordPackageMove(tx, {
    packageId: moving.id,
    type: 'HANDED_OVER',
    qty: 0,
    balanceAfter: moving.qty,
    warehouseId: pkg.warehouseId,
    ...ref,
    ...(cutOff ? {} : (ctx.fifo ?? {})),
    notes: [`Issued to ${toName}; theirs once they count it in`, ctx.note].filter(Boolean).join(' · '),
    userId: ctx.userId,
    holderKind: 'STORE',
    holderId: pkg.warehouseId,
  })
  await writeLinks(tx, [
    { parentKind: 'PACKAGE', parentCode: moving.code, childKind: 'DOCUMENT', childCode: ctx.mr.mrNumber, qty: moving.qty, uom: ctx.unit, eventType: 'ISSUE', eventId: handover.id },
  ])
  return { ...moving, cutOff, handoverId: handover.id, to: { ...ctx.to, name: toName } }
}

/** What a hand-over is waiting for, in words, for a refusal. */
async function inTransitWords(db: Db, pkg: { code: string; openHandoverId: string | null }) {
  if (!pkg.openHandoverId) return null
  const h = await db.packageHandover.findUnique({ where: { id: pkg.openHandoverId }, select: { toKind: true, toId: true } })
  return h ? `${pkg.code} is in transit to ${await holderName(db, h.toKind, h.toId)}: count it in first.` : null
}

/** The package must be on the floor and counted in (R5): not in transit, not in a store, not used up. */
export async function assertHeld(db: Db, pkg: { code: string; status: string; openHandoverId: string | null }) {
  if (pkg.status !== 'ON_FLOOR') {
    throw new AppError(
      pkg.status === 'IN_STOCK' ? `${pkg.code} is in a store, not on the floor.` : `${pkg.code} is ${pkg.status === 'EMPTY' ? 'used up' : pkg.status.toLowerCase()}: nothing is left of it on the floor.`,
      409,
      'NOT_ON_FLOOR',
    )
  }
  const transit = await inTransitWords(db, pkg)
  if (transit) throw new AppError(transit, 409, 'IN_TRANSIT')
}

/**
 * The receiver's count (R4, R39, R40). Received defaults to what was sent. A
 * difference within the count-in tolerance is accepted; beyond it, it is held
 * on the hand-over to be settled. From now on the roll is the receiver's, and
 * it holds what they counted. A second count-in of the same hand-over is
 * refused; the same one sent twice (same key) counts once.
 */
export async function countIn(
  tx: Db,
  handoverId: string,
  input: { receivedQty?: number | null; scanned?: boolean; clientKey?: string | null; notes?: string | null },
  userId: string,
): Promise<{ handover: PackageHandover; code: string; repeat: boolean; message: string }> {
  if (input.clientKey) {
    const had = await tx.packageHandover.findUnique({ where: { clientKey: input.clientKey } })
    if (had) {
      if (had.id !== handoverId) throw new AppError('That count-in key was already used for another roll. Reload the screen and try again.', 409, 'REQUEST_ID_REUSED')
      const code = (await tx.stockPackage.findUniqueOrThrow({ where: { id: had.packageId }, select: { code: true } })).code
      return { handover: had, code, repeat: true, message: `${code} was already counted in: ${Number(had.receivedQty)}.` }
    }
  }
  const head = await tx.packageHandover.findUnique({ where: { id: handoverId }, select: { packageId: true } })
  if (!head) throw new AppError('That hand-over does not exist', 404, 'NOT_FOUND')
  // One count-in at a time (R40): the second waits here, then finds it counted.
  const pkg = await lockPackage(tx, head.packageId)
  const unit = pkg.item.uom?.symbol ?? ''
  const h = await tx.packageHandover.findUniqueOrThrow({ where: { id: handoverId }, include: { receivedBy: { select: { name: true } } } })
  if (h.status === 'COUNTED') {
    throw new AppError(
      `${pkg.code} was already counted in${h.receivedBy ? ` by ${h.receivedBy.name}` : ''}: ${qtyWords(Number(h.receivedQty), unit)}. Nothing was changed.`,
      409,
      'ALREADY_COUNTED',
    )
  }
  if (h.status === 'CANCELLED' || pkg.openHandoverId !== h.id) throw new AppError(`That hand-over of ${pkg.code} is no longer open.`, 409, 'NOT_IN_TRANSIT')
  const sent = Number(h.sentQty)
  const got = round3(input.receivedQty ?? sent)
  if (got < 0) throw new AppError('Received cannot be below nought.', 400, 'BAD_QTY')
  const diff = round3(got - sent)
  const within = Math.abs(diff) <= (await tolerance(sent)) + 1e-9
  const [toName, fromName] = await Promise.all([holderName(tx, h.toKind, h.toId), holderName(tx, h.fromKind, h.fromId)])
  const after = await tx.packageHandover.update({
    where: { id: h.id },
    data: {
      receivedQty: got,
      shortQty: diff < 0 ? -diff : 0,
      excessQty: diff > 0 ? diff : 0,
      settledQty: within ? Math.abs(diff) : 0,
      status: 'COUNTED',
      receivedAt: new Date(),
      receivedById: userId,
      receivedForContractorId: h.toKind === 'CONTRACTOR' ? h.toId : null,
      scanned: input.scanned ?? h.scanned,
      clientKey: input.clientKey ?? null,
    },
  })
  await tx.stockPackage.update({
    where: { id: pkg.id },
    data: { qty: got, status: got > 0.0005 ? 'ON_FLOOR' : 'EMPTY', holderKind: h.toKind, holderId: h.toId, heldSince: new Date(), openHandoverId: null },
  })
  const said =
    diff === 0
      ? `as sent`
      : `${qtyWords(sent, unit)} sent, ${qtyWords(Math.abs(diff), unit)} ${diff < 0 ? 'short' : 'over'}${within ? ', within the count-in tolerance' : ', held to settle'}`
  // Where a difference was found (R16, R33): in transit from the sender, so it is theirs.
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'COUNTED_IN',
    qty: diff,
    balanceAfter: got,
    warehouseId: pkg.warehouseId,
    referenceType: h.referenceType,
    referenceId: h.referenceId,
    referenceNumber: h.referenceNumber,
    notes: [`Counted in by ${toName}: ${qtyWords(got, unit)}, ${said}`, input.notes].filter(Boolean).join(' · '),
    userId,
    holderKind: h.fromKind,
    holderId: h.fromId,
  })
  const message =
    diff === 0 || within
      ? `${pkg.code} counted in: ${qtyWords(got, unit)} with ${toName}.`
      : `${pkg.code} counted in: ${qtyWords(got, unit)} with ${toName}. ${qtyWords(Math.abs(diff), unit)} ${diff < 0 ? 'short' : 'over'} against ${fromName}'s ${qtyWords(sent, unit)}, held on the hand-over to settle.`
  return { handover: after, code: pkg.code, repeat: false, message }
}

export type SettleAction = 'FOUND' | 'CLAIM' | 'WRITE_OFF' | 'KEEP'

/**
 * Settles a hand-over's short or excess (R6), as a floor transfer's short is.
 * A short: found (the metres turn up, back on the roll), claimed from the
 * supplier, or written off, with the loss reason. An excess: kept (the roll
 * held more than its sticker said) or written off (counted over by mistake).
 * Never by the person who counted it in.
 */
export async function settleHandover(
  tx: Db,
  handoverId: string,
  input: { action: SettleAction; qty?: number | null; lossReasonId?: string | null; notes?: string | null },
  userId: string,
) {
  const head = await tx.packageHandover.findUnique({ where: { id: handoverId }, select: { packageId: true } })
  if (!head) throw new AppError('That hand-over does not exist', 404, 'NOT_FOUND')
  const pkg = await lockPackage(tx, head.packageId)
  const unit = pkg.item.uom?.symbol ?? ''
  const h = await tx.packageHandover.findUniqueOrThrow({ where: { id: handoverId } })
  if (h.status !== 'COUNTED') throw new AppError(`${pkg.code} has not been counted in on that hand-over yet.`, 409, 'NOT_COUNTED')
  if (h.receivedById === userId) throw new AppError('The person who counted it in cannot settle the difference: somebody else who approves stickers does.', 403, 'NOT_THE_RAISER')
  const short = Number(h.shortQty)
  const excess = Number(h.excessQty)
  const open = round3((short > 0 ? short : excess) - Number(h.settledQty))
  if (open <= 0.0005) throw new AppError(`Nothing is left to settle on that hand-over of ${pkg.code}.`, 409, 'NOTHING_TO_SETTLE')
  const qty = round3(input.qty ?? open)
  if (!(qty > 0) || qty > open + 1e-9) throw new AppError(`Settle between nought and the ${qtyWords(open, unit)} still open.`, 400, 'BAD_QTY')
  const isShort = short > 0
  const allowed: SettleAction[] = isShort ? ['FOUND', 'CLAIM', 'WRITE_OFF'] : ['KEEP', 'WRITE_OFF']
  if (!allowed.includes(input.action)) {
    throw new AppError(isShort ? 'A short is found, claimed or written off.' : 'An excess is kept or written off.', 400, 'BAD_ACTION')
  }
  const reason = input.lossReasonId ? await tx.lossReason.findUnique({ where: { id: input.lossReasonId }, select: { name: true, isActive: true } }) : null
  if (input.lossReasonId && !reason?.isActive) throw new AppError('That loss reason is not in use.', 400, 'BAD_REASON')
  if ((input.action === 'CLAIM' || (isShort && input.action === 'WRITE_OFF')) && !reason) throw new AppError('Pick the loss reason: it says who bears it.', 400, 'NO_REASON')
  const changesRoll = input.action === 'FOUND' || (!isShort && input.action === 'WRITE_OFF')
  if (changesRoll && pkg.status !== 'ON_FLOOR') {
    throw new AppError(`${pkg.code} is no longer on the floor, so its quantity is not changed here. Correct the store's stock with a stock adjustment.`, 409, 'NOT_ON_FLOOR')
  }
  if (!isShort && input.action === 'WRITE_OFF' && qty > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} holds only ${qtyWords(Number(pkg.qty), unit)} now.`, 409, 'OVER_PACKAGE')
  const change = input.action === 'FOUND' ? qty : !isShort && input.action === 'WRITE_OFF' ? -qty : 0
  const balance = round3(Number(pkg.qty) + change)
  if (change !== 0) await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: balance, ...(balance <= 0.0005 ? { status: 'EMPTY', holderKind: null, holderId: null } : {}) } })
  const what = { FOUND: 'found', CLAIM: 'claimed', WRITE_OFF: 'written off', KEEP: 'kept' }[input.action]
  const words = `${qtyWords(qty, unit)} ${isShort ? 'short' : 'over'} on the hand-over ${what}${reason ? `: ${reason.name}` : ''}`
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: input.action === 'FOUND' || input.action === 'KEEP' ? 'CORRECTED' : 'LOSS',
    qty: change,
    balanceAfter: balance,
    warehouseId: pkg.warehouseId,
    referenceType: SETTLE_REF,
    referenceId: h.id,
    referenceNumber: h.referenceNumber,
    notes: [words, input.notes].filter(Boolean).join(' · '),
    userId,
    // A short at count-in is the sender's (R16).
    holderKind: h.fromKind,
    holderId: h.fromId,
    lossReasonId: input.lossReasonId ?? null,
  })
  const after = await tx.packageHandover.update({
    where: { id: h.id },
    data: { settledQty: round3(Number(h.settledQty) + qty), ...(input.lossReasonId ? { lossReasonId: input.lossReasonId } : {}) },
  })
  return { handover: after, code: pkg.code, message: `${pkg.code}: ${words}.` }
}

/**
 * A roll handed on from its holder to another (R7): another cutter, another
 * department. Two scans, as at the issue: it stays the sender's until the
 * receiver counts it in. To go back to a store, it is returned instead.
 */
export async function handOn(tx: Db, packageId: string, input: { to: Holder; scanned?: boolean; notes?: string | null }, userId: string) {
  const pkg = await lockPackage(tx, packageId)
  const unit = pkg.item.uom?.symbol ?? ''
  await assertHeld(tx, pkg)
  await checkReceiver(tx, input.to)
  if (pkg.holderKind === input.to.kind && pkg.holderId === input.to.id) throw new AppError(`${pkg.code} is already with them.`, 400, 'SAME_HOLDER')
  const [fromName, toName] = await Promise.all([holderName(tx, pkg.holderKind, pkg.holderId), holderName(tx, input.to.kind, input.to.id)])
  const h = await tx.packageHandover.create({
    data: {
      packageId: pkg.id,
      fromKind: pkg.holderKind!,
      fromId: pkg.holderId!,
      toKind: input.to.kind,
      toId: input.to.id,
      moId: pkg.heldForMoId,
      sentQty: pkg.qty,
      referenceType: HAND_ON_REF,
      sentById: userId,
      scanned: input.scanned ?? false,
    },
  })
  await tx.stockPackage.update({ where: { id: pkg.id }, data: { openHandoverId: h.id } })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'HANDED_OVER',
    qty: 0,
    balanceAfter: Number(pkg.qty),
    warehouseId: pkg.warehouseId,
    referenceType: HAND_ON_REF,
    referenceId: h.id,
    notes: [`Handed on from ${fromName} to ${toName}; theirs once they count it in`, input.notes].filter(Boolean).join(' · '),
    userId,
    holderKind: pkg.holderKind,
    holderId: pkg.holderId,
  })
  return { handover: h, code: pkg.code, message: `${pkg.code} (${qtyWords(Number(pkg.qty), unit)}) handed on to ${toName}. It is theirs once they count it in.` }
}

/**
 * The requisition a roll on the floor was issued on, and its line for the
 * roll's item and owner with the most still out: a same-code end-bit comes
 * back against it (R15).
 */
export async function issueOf(db: Db, pkg: { id: string; itemId: string; ownership: string; ownerCustomerId: string | null; parentId?: string | null }) {
  const h = await db.packageHandover.findFirst({ where: { packageId: pkg.id, referenceType: ISSUE_REF }, orderBy: { sentAt: 'asc' }, select: { referenceId: true } })
  if (!h?.referenceId) return null
  const lines = await db.materialRequisitionLine.findMany({
    where: { mrId: h.referenceId, itemId: pkg.itemId, ownership: pkg.ownership as never, ownerCustomerId: pkg.ownerCustomerId },
    select: { id: true, issuedQty: true, returnedQty: true },
  })
  const best = lines.map((l) => ({ id: l.id, out: round3(Number(l.issuedQty) - Number(l.returnedQty)) })).sort((a, b) => b.out - a.out)[0]
  return best ? { mrId: h.referenceId, lineId: best.id, out: best.out } : null
}

/**
 * The end-bit back in a store under its own code (R15), after the caller
 * has written the floor return (returnFromFloor) for the measured quantity.
 * It goes IN_STOCK with what was measured. A difference against what was on
 * the sticker is a short (or excess) on this hand-over, against the holder:
 * the cutter (E9).
 */
export async function endBitBack(
  tx: Db,
  pkg: Awaited<ReturnType<typeof lockPackage>>,
  input: { qty: number; warehouseId: string; rack?: string | null; floorReturn: { id: string; returnNumber: string }; scanned?: boolean },
  userId: string,
) {
  const unit = pkg.item.uom?.symbol ?? ''
  const recorded = round3(Number(pkg.qty))
  const measured = round3(input.qty)
  const diff = round3(measured - recorded)
  const within = Math.abs(diff) <= (await tolerance(recorded)) + 1e-9
  const [fromName, store] = await Promise.all([holderName(tx, pkg.holderKind, pkg.holderId), tx.warehouse.findUniqueOrThrow({ where: { id: input.warehouseId }, select: { name: true } })])
  const h = await tx.packageHandover.create({
    data: {
      packageId: pkg.id,
      fromKind: pkg.holderKind!,
      fromId: pkg.holderId!,
      toKind: 'STORE',
      toId: input.warehouseId,
      moId: pkg.heldForMoId,
      sentQty: recorded,
      receivedQty: measured,
      shortQty: diff < 0 ? -diff : 0,
      excessQty: diff > 0 ? diff : 0,
      settledQty: within ? Math.abs(diff) : 0,
      status: 'COUNTED',
      referenceType: RETURN_REF,
      referenceId: input.floorReturn.id,
      referenceNumber: input.floorReturn.returnNumber,
      sentById: userId,
      receivedAt: new Date(),
      receivedById: userId,
      scanned: input.scanned ?? false,
    },
  })
  await tx.stockPackage.update({
    where: { id: pkg.id },
    data: { status: 'IN_STOCK', qty: measured, warehouseId: input.warehouseId, rack: input.rack ?? null, holderKind: null, holderId: null, heldSince: null, heldForMoId: null, openHandoverId: null },
  })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'RETURNED',
    qty: diff,
    balanceAfter: measured,
    warehouseId: pkg.warehouseId,
    toWarehouseId: input.warehouseId,
    referenceType: RETURN_REF,
    referenceId: input.floorReturn.id,
    referenceNumber: input.floorReturn.returnNumber,
    notes:
      diff === 0
        ? `Back from ${fromName} into ${store.name}: ${qtyWords(measured, unit)}, as on the sticker`
        : `Back from ${fromName} into ${store.name}: ${qtyWords(measured, unit)} measured against ${qtyWords(recorded, unit)} on the sticker — ${qtyWords(Math.abs(diff), unit)} ${diff < 0 ? 'short' : 'over'}${within ? ', within the tolerance' : ', held to settle'}`,
    userId,
    // Against the holder it came back from (R15, E9).
    holderKind: pkg.holderKind,
    holderId: pkg.holderId,
  })
  return {
    handover: h,
    message:
      `${pkg.code} is back in ${store.name} with ${qtyWords(measured, unit)}, on its own sticker.` +
      (diff !== 0 && !within ? ` ${qtyWords(Math.abs(diff), unit)} ${diff < 0 ? 'short' : 'over'} against ${fromName}, held to settle.` : ''),
  }
}

/**
 * Undoes the same-code end-bits a floor return brought back, when the return
 * is cancelled (R41): each roll goes back on the floor with whoever returned
 * it, holding what its sticker said. Refused once a roll has moved since.
 */
export async function undoEndBitReturns(tx: Db, floorReturn: { id: string; returnNumber: string }, reason: string, userId: string | null) {
  const moves = await tx.stockPackageMove.findMany({ where: { type: 'RETURNED', referenceType: RETURN_REF, referenceId: floorReturn.id }, orderBy: { createdAt: 'asc' } })
  for (const m of moves) {
    const pkg = await lockPackage(tx, m.packageId)
    if (pkg.status !== 'IN_STOCK' || pkg.warehouseId !== m.toWarehouseId || Math.abs(Number(pkg.qty) - Number(m.balanceAfter)) > 0.0005) {
      throw new AppError(`${pkg.code} came back on ${floorReturn.returnNumber} and has moved since, so the return cannot be taken back. Correct the stock with a stock adjustment instead.`, 409, 'STOCK_ALREADY_USED')
    }
    const h = await tx.packageHandover.findFirst({ where: { packageId: pkg.id, referenceType: RETURN_REF, referenceId: floorReturn.id, status: 'COUNTED' } })
    if (h) await tx.packageHandover.update({ where: { id: h.id }, data: { status: 'CANCELLED' } })
    const recorded = round3(Number(m.balanceAfter) - Number(m.qty))
    await tx.stockPackage.update({
      where: { id: pkg.id },
      data: { status: 'ON_FLOOR', qty: recorded, warehouseId: m.warehouseId, rack: null, holderKind: m.holderKind, holderId: m.holderId, heldSince: new Date(), heldForMoId: h?.moId ?? null, openHandoverId: null },
    })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'CORRECTED',
      qty: round3(recorded - Number(m.balanceAfter)),
      balanceAfter: recorded,
      warehouseId: m.toWarehouseId ?? m.warehouseId,
      toWarehouseId: m.warehouseId,
      referenceType: 'FLOOR_RETURN_CANCELLED',
      referenceId: floorReturn.id,
      referenceNumber: floorReturn.returnNumber,
      notes: `${floorReturn.returnNumber} cancelled (${reason}): back on the floor with ${await holderName(tx, m.holderKind, m.holderId)}`,
      userId,
      holderKind: m.holderKind,
      holderId: m.holderId,
    })
  }
  return moves.length
}

/**
 * An end-bit declared waste (R15, E10): a LOSS of all it holds, with the
 * reason picked from Loss reasons. Up to the waste threshold, whoever may
 * work the floor declares it; above it, somebody who approves stickers.
 */
export async function declareWaste(tx: Db, packageId: string, input: { lossReasonId: string; notes?: string | null; mayApprove: boolean }, userId: string) {
  const pkg = await lockPackage(tx, packageId)
  const unit = pkg.item.uom?.symbol ?? ''
  await assertHeld(tx, pkg)
  const qty = round3(Number(pkg.qty))
  const threshold = await getNumericPreference('stickerEndBitWasteM', 0.5)
  if (qty > threshold + 1e-9 && !input.mayApprove) {
    throw new AppError(
      `${pkg.code} holds ${qtyWords(qty, unit)}, more than the ${qtyWords(threshold, unit)} an end-bit may be declared waste at. Somebody who approves stickers declares it, or return it to the store.`,
      403,
      'NEEDS_APPROVAL',
    )
  }
  const reason = await tx.lossReason.findUnique({ where: { id: input.lossReasonId }, select: { name: true, isActive: true } })
  if (!reason?.isActive) throw new AppError('Pick the loss reason: it says who bears it.', 400, 'NO_REASON')
  const holder = await holderName(tx, pkg.holderKind, pkg.holderId)
  await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: 0, status: 'EMPTY', holderKind: null, holderId: null, heldSince: null } })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'LOSS',
    qty: -qty,
    balanceAfter: 0,
    warehouseId: pkg.warehouseId,
    referenceType: WASTE_REF,
    referenceId: pkg.id,
    notes: [`${qtyWords(qty, unit)} declared waste with ${holder}: ${reason.name}`, input.notes].filter(Boolean).join(' · '),
    userId,
    holderKind: pkg.holderKind,
    holderId: pkg.holderId,
    lossReasonId: input.lossReasonId,
  })
  return { code: pkg.code, message: `${pkg.code}: ${qtyWords(qty, unit)} declared waste (${reason.name}). The sticker is used up.` }
}

/**
 * Refuses closing a requisition or an order while a roll issued on it is
 * still on the floor (E32): return it, lay it or declare it waste first.
 */
export async function assertNoRollsOnFloor(db: Db, on: { mrId: string } | { moId: string }, what: string) {
  const rolls = await db.stockPackage.findMany({
    where: { status: 'ON_FLOOR', ...('mrId' in on ? { handovers: { some: { referenceType: ISSUE_REF, referenceId: on.mrId } } } : { heldForMoId: on.moId }) },
    select: { code: true, qty: true, holderKind: true, holderId: true, item: { select: { uom: { select: { symbol: true } } } } },
    orderBy: { code: 'asc' },
    take: 6,
  })
  if (!rolls.length) return
  const name = await holderNames(db, rolls.map((r) => ({ kind: r.holderKind, id: r.holderId })))
  const listed = rolls
    .slice(0, 5)
    .map((r) => `${r.code} (${qtyWords(Number(r.qty), r.item.uom?.symbol ?? '')} with ${name({ kind: r.holderKind, id: r.holderId })})`)
    .join(', ')
  throw new AppError(
    `${what} cannot be closed while rolls issued on it are still on the floor: ${listed}${rolls.length > 5 ? ' and more' : ''}. Return them to the store, lay them, or declare them waste first.`,
    409,
    'ROLLS_ON_FLOOR',
  )
}

/**
 * A package's life off the rack, for its screens: who has it and since when,
 * the order it is for, a hand-over waiting for its count-in, and every
 * hand-over with what is still to settle on it. Null for a package that has
 * never left a store this way.
 */
export async function floorState(
  db: Db,
  pkg: { id: string; status: string; holderKind: HolderKind | null; holderId: string | null; heldSince: Date | null; heldForMoId: string | null; openHandoverId: string | null },
) {
  const handovers = await db.packageHandover.findMany({
    where: { packageId: pkg.id },
    orderBy: { sentAt: 'desc' },
    take: 30,
    include: { sentBy: { select: { name: true } }, receivedBy: { select: { name: true } }, lossReason: { select: { name: true, paidBy: true } } },
  })
  if (!handovers.length && pkg.status !== 'ON_FLOOR') return null
  const name = await holderNames(db, [{ kind: pkg.holderKind, id: pkg.holderId }, ...handovers.flatMap((h) => [{ kind: h.fromKind, id: h.fromId }, { kind: h.toKind, id: h.toId }])])
  const mo = pkg.heldForMoId ? await db.manufacturingOrder.findUnique({ where: { id: pkg.heldForMoId }, select: { id: true, moNumber: true } }) : null
  const open = pkg.openHandoverId ? handovers.find((h) => h.id === pkg.openHandoverId) : undefined
  return {
    onFloor: pkg.status === 'ON_FLOOR',
    holder: pkg.status === 'ON_FLOOR' ? { kind: pkg.holderKind, id: pkg.holderId, name: name({ kind: pkg.holderKind, id: pkg.holderId }), since: pkg.heldSince } : null,
    mo,
    inTransit: open ? { handoverId: open.id, from: name({ kind: open.fromKind, id: open.fromId }), to: name({ kind: open.toKind, id: open.toId }), toKind: open.toKind, sentQty: Number(open.sentQty), sentAt: open.sentAt } : null,
    wasteThreshold: await getNumericPreference('stickerEndBitWasteM', 0.5),
    handovers: handovers.map((h) => {
      const short = Number(h.shortQty)
      const excess = Number(h.excessQty)
      return {
        id: h.id,
        from: name({ kind: h.fromKind, id: h.fromId }),
        to: name({ kind: h.toKind, id: h.toId }),
        status: h.status,
        sentQty: Number(h.sentQty),
        receivedQty: h.receivedQty == null ? null : Number(h.receivedQty),
        shortQty: short,
        excessQty: excess,
        settledQty: Number(h.settledQty),
        openQty: round3(Math.max(0, (short > 0 ? short : excess) - Number(h.settledQty))),
        reference: h.referenceNumber,
        referenceType: h.referenceType,
        sentAt: h.sentAt,
        sentBy: h.sentBy.name,
        receivedAt: h.receivedAt,
        receivedBy: h.receivedBy?.name ?? null,
        receivedById: h.receivedById,
        reason: h.lossReason ? { name: h.lossReason.name, paidBy: h.lossReason.paidBy } : null,
      }
    }),
  }
}

/*
 * Rolls on job-work challans (docs/16 §7 rule 8, E35; agreed with Job Work
 * Out, 11 Dec 2026). Job Work Out moves the stock and the stickers; these
 * write only the hand-over to the outside unit and the trace link, never
 * stock. A roll of a category kept tracking after issue (R2) is the unit's
 * from the challan (R1): in transit to them until it is counted in on the
 * unit's login, or comes back.
 */

/**
 * At the end of a challan's dispatch, and of a send back for rework: each
 * tracked roll that went is handed over to the job worker, from the store it
 * left (or from the unit it was sent on from, whose own hand-over is then
 * counted: they had it to send on).
 */
export async function afterChallanRollsSent(
  tx: Db,
  a: { challanId: string; challanNumber: string; jobWorkerId: string; packageIds: string[]; userId: string | null },
) {
  const ids = [...new Set(a.packageIds.filter(Boolean))]
  if (!ids.length) return []
  const c = await tx.jobWorkChallan.findUnique({ where: { id: a.challanId }, select: { fromWarehouseId: true, fromJobWorkerId: true, moId: true, sentById: true } })
  const by = a.userId ?? c?.sentById ?? null
  // Nobody to sign for it: nothing is written rather than a hand-over with no sender.
  if (!c || !by) return []
  const tracked = await onFloorRules(tx)
  const pkgs = await tx.stockPackage.findMany({
    where: { id: { in: ids } },
    select: { id: true, code: true, qty: true, item: { select: { categoryId: true, uom: { select: { symbol: true } } } } },
    orderBy: { code: 'asc' },
  })
  const from: Holder = c.fromJobWorkerId ? { kind: 'VENDOR', id: c.fromJobWorkerId } : { kind: 'STORE', id: c.fromWarehouseId }
  const made: PackageHandover[] = []
  for (const p of pkgs) {
    if (!tracked(p.item.categoryId)) continue
    const open = await tx.packageHandover.findMany({ where: { packageId: p.id, toKind: 'VENDOR', status: 'IN_TRANSIT', referenceType: JOB_WORK_REF } })
    // Already handed over on this challan: once only.
    if (open.some((h) => h.referenceId === a.challanId)) continue
    // Sent on from another unit: that unit had it.
    const earlier = open
    for (const h of earlier) {
      await tx.packageHandover.update({ where: { id: h.id }, data: { status: 'COUNTED', receivedQty: h.sentQty, receivedAt: new Date(), receivedById: by } })
    }
    const h = await tx.packageHandover.create({
      data: {
        packageId: p.id,
        fromKind: from.kind,
        fromId: from.id,
        toKind: 'VENDOR',
        toId: a.jobWorkerId,
        moId: c.moId,
        sentQty: p.qty,
        referenceType: JOB_WORK_REF,
        referenceId: a.challanId,
        referenceNumber: a.challanNumber,
        sentById: by,
      },
    })
    await writeLinks(tx, [
      { parentKind: 'PACKAGE', parentCode: p.code, childKind: 'DOCUMENT', childCode: a.challanNumber, qty: Number(p.qty), uom: p.item.uom?.symbol ?? '', eventType: JOB_WORK_OUT_EVENT, eventId: h.id },
    ])
    made.push(h)
  }
  return made
}

/** The stickers a challan took out of a store: what its dispatch or rework moved, whole or cut off. */
export async function rollsSentOn(tx: Db, challanId: string) {
  const moves = await tx.stockPackageMove.findMany({ where: { referenceType: JOB_WORK_REF, referenceId: challanId, type: 'TRANSFERRED' }, select: { packageId: true } })
  return [...new Set(moves.map((m) => m.packageId))]
}

/**
 * A challan cancelled, its rolls back where they left from: its hand-overs
 * still in transit are cancelled and their trace links marked reversed. One
 * the unit has counted in stands, as any count does.
 */
export async function afterChallanRollsBack(tx: Db, a: { challanId: string; userId: string | null }) {
  const open = await tx.packageHandover.findMany({ where: { referenceType: JOB_WORK_REF, referenceId: a.challanId, status: 'IN_TRANSIT' }, select: { id: true, packageId: true } })
  if (!open.length) return 0
  await tx.packageHandover.updateMany({ where: { id: { in: open.map((h) => h.id) } }, data: { status: 'CANCELLED' } })
  await reverseLinks(tx, JOB_WORK_OUT_EVENT, open.map((h) => h.id), { parentKind: 'PACKAGE' })
  return open.length
}

/** One roll back on a Job Work receipt: what the unit used, lost, and sent back measured. */
export interface RollBack {
  packageId: string
  /** What the unit used of it (converted into what came back): CONSUMED. */
  usedQty: number
  /** Process loss, damage not returned: each a LOSS with its reason from Masters → Loss Reasons. */
  losses?: Array<{ qty: number; lossReasonId: string }>
  /** Unworked, back under the same code, as measured. 0 when nothing of it came back. */
  backQty: number
  /** The store it comes back into; needed when something came back. */
  warehouseId?: string | null
  rack?: string | null
  scanned?: boolean
}

/**
 * Rolls back from an outside unit on a Job Work receipt (agreed 12 Dec 2026,
 * docs/16 §7 rule 8): the third function, called by Job Work Out's Receive
 * back after it has written the stock, once per receipt (one challan). Each
 * roll named must have gone out on that challan and still be at the unit.
 *
 * - What the unit used is CONSUMED; each loss is a LOSS with its reason.
 * - Unworked back: the SAME sticker returns to the store, holding what was
 *   measured. A difference from what should have been left is, as for an
 *   end-bit (R15, E9), held against the unit on the hand-over back, unless it
 *   is within the count-in tolerance. Nothing back: the sticker is used up.
 * - The hand-over to the unit closes: they had all of it.
 * - A trace link goes from the roll to the receipt, for what was used.
 *
 * Writes the stickers' own records only, never stock. A roll that went out
 * without a hand-over (its category is not kept tracking) still comes back
 * under its code, with no hand-overs.
 */
export async function afterChallanRollsReturned(
  tx: Db,
  a: { returnId: string; returnNumber: string; challanId: string; jobWorkerId: string; userId: string | null; rolls: RollBack[] },
) {
  if (!a.rolls.length) return []
  const c = await tx.jobWorkChallan.findUnique({ where: { id: a.challanId }, select: { challanNumber: true, sentById: true } })
  if (!c) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
  const by = a.userId ?? c.sentById
  if (!by) throw new AppError('Say who received it back.', 400, 'NO_USER')
  const sent = new Set(await rollsSentOn(tx, a.challanId))
  const unitName = await holderName(tx, 'VENDOR', a.jobWorkerId)
  const ref = { referenceType: JOB_WORK_BACK_REF, referenceId: a.returnId, referenceNumber: a.returnNumber }
  const { check } = await namedReasons(
    tx,
    a.rolls.flatMap((r) => (r.losses ?? []).map((l) => l.lossReasonId)),
  )
  const out: Array<{ code: string; back: number; message: string }> = []
  for (const r of a.rolls) {
    const pkg = await lockPackage(tx, r.packageId)
    const unit = pkg.item.uom?.symbol ?? ''
    if (!sent.has(pkg.id)) throw new AppError(`${pkg.code} did not go out on ${c.challanNumber}, so it cannot come back on it.`, 400, 'NOT_ON_CHALLAN')
    if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} is not at ${unitName}: it is ${pkg.status.toLowerCase().replace(/_/g, ' ')}.`, 409, 'NOT_AT_UNIT')
    const item = await tx.item.findUniqueOrThrow({ where: { id: pkg.itemId }, select: { category: { select: { name: true, parent: { select: { name: true } } } } } })
    const used = round3(r.usedQty)
    const back = round3(r.backQty)
    const losses = (r.losses ?? []).filter((l) => l.qty > 0)
    for (const l of losses) {
      if (!l.lossReasonId) throw new AppError(`${pkg.code}: say why ${qtyWords(l.qty, unit)} was lost.`, 400, 'NO_LOSS_REASON')
      check(l.lossReasonId, pkg.code, kindOf(item), 'loss')
    }
    if (used < 0 || back < 0 || losses.some((l) => l.qty < 0)) throw new AppError(`${pkg.code}: quantities cannot be below nought.`, 400, 'BAD_QTY')
    if (back > 0 && !r.warehouseId) throw new AppError(`${pkg.code}: say which store it comes back into.`, 400, 'NO_STORE')
    const held = round3(Number(pkg.qty))
    const lost = round3(losses.reduce((s, l) => s + l.qty, 0))
    const left = round3(held - used - lost)
    if (left < -((await tolerance(held)) + 1e-9)) {
      throw new AppError(`${pkg.code}: ${qtyWords(used, unit)} used + ${qtyWords(lost, unit)} lost is more than the ${qtyWords(held, unit)} it held.`, 400, 'OVER_ROLL')
    }
    const moveBase = { packageId: pkg.id, warehouseId: pkg.warehouseId, ...ref, userId: by, holderKind: 'VENDOR' as const, holderId: a.jobWorkerId }
    let balance = held
    if (used > 0) {
      balance = round3(balance - used)
      await recordPackageMove(tx, { ...moveBase, type: 'CONSUMED', qty: -used, balanceAfter: balance, notes: `Used at ${unitName}: ${qtyWords(used, unit)}` })
    }
    for (const l of losses) {
      balance = round3(balance - l.qty)
      await recordPackageMove(tx, { ...moveBase, type: 'LOSS', qty: -l.qty, balanceAfter: Math.max(0, balance), notes: `Lost at ${unitName}: ${qtyWords(l.qty, unit)}`, lossReasonId: l.lossReasonId })
    }
    // The way out closes: the unit had all of it.
    const outward = await tx.packageHandover.findFirst({ where: { packageId: pkg.id, toKind: 'VENDOR', toId: a.jobWorkerId, status: 'IN_TRANSIT', referenceType: JOB_WORK_REF } })
    if (outward) await tx.packageHandover.update({ where: { id: outward.id }, data: { status: 'COUNTED', receivedQty: outward.sentQty, receivedAt: new Date(), receivedById: by } })
    const expected = Math.max(0, left)
    const diff = round3(back - expected)
    const within = Math.abs(diff) <= (await tolerance(expected)) + 1e-9
    if (back > 0) {
      const store = await tx.warehouse.findUniqueOrThrow({ where: { id: r.warehouseId! }, select: { name: true } })
      // The way back: what was measured against what should have been left, held against the unit (R15, E9).
      if (outward) {
        await tx.packageHandover.create({
          data: {
            packageId: pkg.id,
            fromKind: 'VENDOR',
            fromId: a.jobWorkerId,
            toKind: 'STORE',
            toId: r.warehouseId!,
            moId: outward.moId,
            sentQty: expected,
            receivedQty: back,
            shortQty: diff < 0 ? -diff : 0,
            excessQty: diff > 0 ? diff : 0,
            settledQty: within ? Math.abs(diff) : 0,
            status: 'COUNTED',
            ...ref,
            sentById: by,
            receivedAt: new Date(),
            receivedById: by,
            scanned: r.scanned ?? false,
          },
        })
      }
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { status: 'IN_STOCK', qty: back, warehouseId: r.warehouseId!, rack: r.rack ?? null } })
      await recordPackageMove(tx, {
        ...moveBase,
        type: 'RETURNED',
        qty: round3(back - balance),
        balanceAfter: back,
        toWarehouseId: r.warehouseId!,
        notes:
          diff === 0
            ? `Back from ${unitName} into ${store.name}, unworked: ${qtyWords(back, unit)}`
            : `Back from ${unitName} into ${store.name}, unworked: ${qtyWords(back, unit)} measured against ${qtyWords(expected, unit)} left — ${qtyWords(Math.abs(diff), unit)} ${diff < 0 ? 'short' : 'over'}${within || !outward ? '' : ', held to settle'}`,
      })
    } else {
      // Nothing of it back: used up. All of it must be accounted for, as on a lay (R11): a loss names why.
      if (!within) {
        throw new AppError(
          `${pkg.code}: ${qtyWords(held, unit)} went to ${unitName}; ${qtyWords(used, unit)} used + ${qtyWords(lost, unit)} lost leaves ${qtyWords(expected, unit)}, and nothing came back. Say what came back, or put the rest as a loss with its reason.`,
          400,
          'ROLL_NOT_ACCOUNTED',
        )
      }
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { status: 'EMPTY', qty: 0, rack: null } })
      await recordPackageMove(tx, { ...moveBase, type: 'CORRECTED', qty: round3(-balance), balanceAfter: 0, notes: `Used up at ${unitName}` })
    }
    if (used > 0) {
      await writeLinks(tx, [
        { parentKind: 'PACKAGE', parentCode: pkg.code, childKind: 'DOCUMENT', childCode: a.returnNumber, qty: used, uom: unit, eventType: JOB_WORK_BACK_EVENT, eventId: `${a.returnId}:${pkg.id}` },
      ])
    }
    out.push({
      code: pkg.code,
      back,
      message:
        back > 0
          ? `${pkg.code} is back in store with ${qtyWords(back, unit)}${diff !== 0 && !within ? `, ${qtyWords(Math.abs(diff), unit)} ${diff < 0 ? 'short' : 'over'} against ${unitName}` : ''}.`
          : `${pkg.code} was used up at ${unitName}.`,
    })
  }
  return out
}

/**
 * A Job Work receipt cancelled (Job Work Out's receipt cancel): each roll it
 * brought back goes back to the unit as it was, the hand-over to the unit
 * opens again, the hand-over back is cancelled and the receipt's links are
 * marked reversed (R41). Refused once a roll has moved since it came back.
 */
export async function undoChallanRollsReturned(tx: Db, a: { returnId: string; returnNumber?: string | null; userId: string | null }) {
  const moves = await tx.stockPackageMove.findMany({ where: { referenceType: JOB_WORK_BACK_REF, referenceId: a.returnId }, orderBy: { createdAt: 'asc' } })
  if (!moves.length) return 0
  const byPkg = new Map<string, typeof moves>()
  for (const m of moves) byPkg.set(m.packageId, [...(byPkg.get(m.packageId) ?? []), m])
  for (const [packageId, mine] of byPkg) {
    const pkg = await lockPackage(tx, packageId)
    const unit = pkg.item.uom?.symbol ?? ''
    const lastAt = new Date(Math.max(...mine.map((m) => m.createdAt.getTime())))
    // Any move since that is not this receipt's (a move with no reference is one too).
    const later = (await tx.stockPackageMove.findMany({ where: { packageId, createdAt: { gt: lastAt } }, select: { referenceType: true, referenceId: true, referenceNumber: true } })).find(
      (m) => !(m.referenceType === JOB_WORK_BACK_REF && m.referenceId === a.returnId),
    )
    if (later) {
      throw new AppError(`${pkg.code} has moved since it came back${later.referenceNumber ? ` (${later.referenceNumber})` : ''}, so the receipt cannot be cancelled. Undo that first.`, 409, 'ROLL_MOVED_SINCE')
    }
    // What it held at the unit: what it holds now, with the receipt's moves taken back.
    const before = round3(Number(pkg.qty) - mine.reduce((s, m) => s + Number(m.qty), 0))
    const unitStore = mine[0].warehouseId
    const jobWorkerId = mine[0].holderId
    await tx.stockPackage.update({ where: { id: pkg.id }, data: { status: 'IN_STOCK', qty: before, warehouseId: unitStore, rack: null } })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: 'CORRECTED',
      qty: round3(before - Number(pkg.qty)),
      balanceAfter: before,
      warehouseId: pkg.warehouseId,
      toWarehouseId: unitStore,
      referenceType: `${JOB_WORK_BACK_REF}_CANCELLED`,
      referenceId: a.returnId,
      referenceNumber: a.returnNumber ?? mine[0].referenceNumber,
      notes: `${a.returnNumber ?? mine[0].referenceNumber ?? 'The receipt'} cancelled: back at the unit with ${qtyWords(before, unit)}`,
      userId: a.userId,
      holderKind: 'VENDOR',
      holderId: jobWorkerId,
    })
    // The way back is cancelled; the way out is open again.
    await tx.packageHandover.updateMany({ where: { packageId, referenceType: JOB_WORK_BACK_REF, referenceId: a.returnId }, data: { status: 'CANCELLED' } })
    const outward = await tx.packageHandover.findFirst({ where: { packageId, toKind: 'VENDOR', toId: jobWorkerId ?? undefined, status: 'COUNTED', referenceType: JOB_WORK_REF }, orderBy: { receivedAt: 'desc' } })
    if (outward) await tx.packageHandover.update({ where: { id: outward.id }, data: { status: 'IN_TRANSIT', receivedQty: null, receivedAt: null, receivedById: null } })
  }
  await reverseLinks(tx, JOB_WORK_BACK_EVENT, [...byPkg.keys()].map((id) => `${a.returnId}:${id}`), { parentKind: 'PACKAGE' })
  return byPkg.size
}
