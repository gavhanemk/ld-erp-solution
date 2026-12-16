import type { MOStatus, Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { stepBackBrandDocumentNumber } from '../lib/brandNumber'
import { assertNotCancelling } from './orderCancel.service'
import { orderForPlanning, PLANNABLE_ORDER_STATUSES } from './manufacturing.service'
import { ensureJobCards } from './jobCard.service'

type Tx = Prisma.TransactionClient

/**
 * A cancelled manufacturing order (the owner, 16 Dec 2026).
 *
 * - It stays in the MO list, struck through, until someone deletes it.
 * - "Undo cancel" puts it back as it was — draft, released or wherever it had
 *   got to — when its sales order is still open and no other MO has planned
 *   its pieces since. Requisitions closed with it stay closed: the store is
 *   asked again.
 * - Delete asks two ways, as a purchase order does. To the recycle bin: the
 *   row is marked, every list passes over it and its number stays reserved;
 *   Settings → Recycle bin restores it (as cancelled) or deletes it for good.
 *   Permanently: it goes with its requisitions and job cards, and when its
 *   number was the newest the next MO takes it. A number from the middle
 *   stays a gap.
 * - Only an order nothing physical happened on can be deleted: no material
 *   issued or bought for it, nothing cut, worked, sent out or packed.
 *   Anything further along stays on record, cancelled.
 */

const LIVE: MOStatus[] = ['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING']

/** Why this order cannot be deleted, or null when it can. Read under the order's lock. */
export async function moDeleteBlocker(tx: Tx, mo: { id: string; moNumber: string }): Promise<string | null> {
  const id = mo.id
  const mr = { mr: { moId: id } }
  const checks: Array<[Promise<number>, string]> = [
    [tx.materialRequisition.count({ where: { moId: id, issuedAt: { not: null } } }), 'the store issued material to it'],
    [tx.materialRequisitionLine.count({ where: { ...mr, issuedQty: { gt: 0 } } }), 'the store issued material to it'],
    [
      tx.materialRequisitionLine.count({ where: { ...mr, OR: [{ poLines: { some: {} } }, { enquiryLines: { some: {} } }] } }),
      'a purchase order or enquiry was raised for its material',
    ],
    [tx.floorReturn.count({ where: mr }), 'material was returned from the floor against it'],
    [tx.stockReallocation.count({ where: { OR: [{ moId: id }, mr] } }), 'stock was moved to or from it'],
    [tx.materialExtra.count({ where: { moId: id } }), 'extra material was asked for it'],
    [tx.stockPackage.count({ where: { heldForMoId: id } }), 'rolls are held for it'],
    [tx.packageHandover.count({ where: { moId: id } }), 'rolls were handed over for it'],
    [tx.cuttingOrder.count({ where: { moId: id } }), 'cutting is recorded on it'],
    [tx.productionBundle.count({ where: { moId: id } }), 'cutting is recorded on it'],
    [tx.wipEvent.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.wipEntry.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.cardEntry.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.processTransfer.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.sizeChange.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.washLot.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.floorChallanValue.count({ where: { moLine: { moId: id } } }), 'work is recorded on the floor'],
    [tx.productionEntry.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.productionQC.count({ where: { moId: id } }), 'work is recorded on the floor'],
    [tx.jobWorkOrder.count({ where: { moId: id } }), 'job work was sent out for it'],
    [tx.jobWorkChallan.count({ where: { moId: id } }), 'job work was sent out for it'],
    [tx.garment.count({ where: { moId: id } }), 'finished pieces are booked against it'],
    [tx.finishedGoodsReceipt.count({ where: { moId: id } }), 'finished pieces are booked against it'],
    [tx.packingOrder.count({ where: { moId: id } }), 'finished pieces are booked against it'],
  ]
  const counts = await Promise.all(checks.map(([n]) => n))
  const why = [...new Set(checks.filter((_, i) => counts[i] > 0).map(([, w]) => w))]
  if (!why.length) return null
  return `${mo.moNumber} cannot be deleted: ${why.join('; ')}. It stays on record as cancelled.`
}

async function lockedMo(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.manufacturing_orders WHERE id = ${id} FOR UPDATE`
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id },
    select: { id: true, moNumber: true, status: true, soId: true, cancelledFromStatus: true, deletedAt: true },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  return mo
}

const mustBeCancelled = (mo: { moNumber: string; status: MOStatus }) => {
  if (mo.status !== 'CLOSED') throw new AppError(`${mo.moNumber} is not cancelled. Cancel it first, then delete it.`, 409, 'NOT_CANCELLED')
}

/**
 * Undo cancel: back to the status it was cancelled from. One cancelled
 * before that was kept comes back released when it has job cards (it was
 * released once), else as a draft.
 */
export async function undoCancelMo(tx: Tx, id: string) {
  const mo = await lockedMo(tx, id)
  if (mo.deletedAt) throw new AppError(`${mo.moNumber} is in the recycle bin. Restore it first.`, 409, 'IN_BIN')
  if (mo.status !== 'CLOSED') throw new AppError(`${mo.moNumber} is not cancelled.`, 409, 'NOT_CANCELLED')
  const back: MOStatus = mo.cancelledFromStatus ?? ((await tx.jobCard.count({ where: { moId: id } })) ? 'RELEASED' : 'DRAFT')
  if (mo.soId) {
    await assertNotCancelling(tx, mo.soId, `${mo.moNumber} cannot come back`)
    const plan = await orderForPlanning(tx, mo.soId, id)
    if (!(PLANNABLE_ORDER_STATUSES as readonly string[]).includes(plan.so.status)) {
      throw new AppError(
        `${plan.so.soNumber} is ${plan.so.status.toLowerCase().replace(/_/g, ' ')}, so ${mo.moNumber} cannot come back.`,
        409,
        'ORDER_NOT_OPEN',
      )
    }
    // Another MO may have planned these pieces since it was cancelled.
    const lines = await tx.mOLine.findMany({
      where: { moId: id, soLineId: { not: null } },
      select: { soLineId: true, totalQty: true, color: true, style: { select: { code: true } }, sizes: { select: { sizeId: true, qty: true } } },
    })
    const over: string[] = []
    for (const line of plan.lines) {
      const mine = lines.filter((l) => l.soLineId === line.soLineId)
      if (!mine.length) continue
      const want = mine.reduce((t, l) => t + l.totalQty, 0)
      const sizeOver = line.sizes.some((z) => mine.reduce((t, l) => t + (l.sizes.find((x) => x.sizeId === z.sizeId)?.qty ?? 0), 0) > z.remaining)
      if (want > line.remaining || sizeOver) {
        const what = `${line.style?.code ?? line.item.code}${line.color ? ` ${line.color}` : ''}`
        over.push(`${what}: ${want.toLocaleString('en-IN')} pcs, ${line.remaining.toLocaleString('en-IN')} left to plan`)
      }
    }
    if (over.length) {
      throw new AppError(
        `${mo.moNumber} cannot come back: another MO has planned some of its pieces on ${plan.so.soNumber} since it was cancelled (${over.join('; ')}).`,
        409,
        'OVER_PLANNED',
      )
    }
  }
  await tx.manufacturingOrder.update({
    where: { id },
    data: { status: back, closedAt: null, closedById: null, closeReason: null, cancelledFromStatus: null },
  })
  if (LIVE.includes(back)) {
    if (mo.soId) await tx.salesOrder.updateMany({ where: { id: mo.soId, status: 'CONFIRMED' }, data: { status: 'IN_PRODUCTION' } })
    await ensureJobCards(tx, id)
  }
  const word = back === 'DRAFT' ? 'a draft' : back.toLowerCase()
  return { moNumber: mo.moNumber, back, message: `${mo.moNumber} is back as ${word}. Requisitions closed with it stay closed: raise them again if the material is still wanted.` }
}

/** Into the recycle bin: only a cancelled order nothing physical happened on. */
export async function binMo(tx: Tx, id: string, userId: string) {
  const mo = await lockedMo(tx, id)
  if (mo.deletedAt) throw new AppError(`${mo.moNumber} is already in the recycle bin.`, 409, 'IN_BIN')
  mustBeCancelled(mo)
  const blocked = await moDeleteBlocker(tx, mo)
  if (blocked) throw new AppError(blocked, 409, 'MO_NOT_DELETABLE')
  await tx.manufacturingOrder.update({ where: { id }, data: { deletedAt: new Date(), deletedById: userId } })
  return `${mo.moNumber} moved to the recycle bin. Its number stays reserved until it is restored or deleted permanently.`
}

/** Out of the bin, as it went in: cancelled, in the MO list again. Its number was never given to anything else. */
export async function restoreMo(tx: Tx, id: string) {
  const mo = await lockedMo(tx, id)
  if (!mo.deletedAt) throw new AppError(`${mo.moNumber} is not in the recycle bin.`, 409, 'NOT_IN_BIN')
  await tx.manufacturingOrder.update({ where: { id }, data: { deletedAt: null, deletedById: null } })
  return `${mo.moNumber} restored. It is back in the MO list as cancelled.`
}

/**
 * Gone for good, from the list or from the bin, with its requisitions and job
 * cards. The guards are checked again rather than trusted from when it was
 * binned. Its number goes back when it was the newest.
 */
export async function deleteMoForGood(tx: Tx, id: string) {
  const mo = await lockedMo(tx, id)
  mustBeCancelled(mo)
  const blocked = await moDeleteBlocker(tx, mo)
  if (blocked) throw new AppError(blocked, 409, 'MO_NOT_DELETABLE')
  const mrs = await tx.materialRequisition.findMany({ where: { moId: id }, select: { id: true, mrNumber: true } })
  const mrIds = mrs.map((m) => m.id)
  if (mrIds.length) {
    await tx.stockReservation.deleteMany({ where: { mrId: { in: mrIds } } })
    await tx.materialRequisition.deleteMany({ where: { id: { in: mrIds } } })
  }
  await tx.jobCard.deleteMany({ where: { moId: id } })
  await tx.manufacturingOrder.delete({ where: { id } })
  const freed = await stepBackBrandDocumentNumber(tx, 'MO', mo.moNumber)
  const withIt = mrs.length ? ` ${mrs.map((m) => m.mrNumber).join(', ')} went with it.` : ''
  return {
    moNumber: mo.moNumber,
    message: `${mo.moNumber} deleted permanently.${withIt}${freed ? ' Its number is free: the next MO takes it.' : ' Later MOs already have numbers after it, so its number stays unused.'}`,
  }
}

/** What is in the bin, newest first, for Settings → Recycle bin. */
export async function binnedMos(tx: Tx) {
  const rows = await tx.manufacturingOrder.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: 'desc' },
    take: 200,
    select: {
      id: true,
      moNumber: true,
      purpose: true,
      totalPlannedQty: true,
      closeReason: true,
      deletedAt: true,
      deletedById: true,
      brand: { select: { name: true } },
      customer: { select: { name: true } },
      so: { select: { soNumber: true, customer: { select: { name: true } } } },
    },
  })
  const ids = [...new Set(rows.map((r) => r.deletedById).filter(Boolean))] as string[]
  const users = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
  const nameById = new Map(users.map((u) => [u.id, u.name]))
  return rows.map((r) => ({
    id: r.id,
    number: r.moNumber,
    madeFor: r.so
      ? `${r.so.soNumber} · ${r.so.customer.name}`
      : r.customer
        ? r.customer.name
        : r.purpose === 'SAMPLE'
          ? 'Samples'
          : 'Stock',
    brand: r.brand.name,
    pieces: r.totalPlannedQty,
    reason: r.closeReason,
    deletedAt: r.deletedAt,
    deletedBy: r.deletedById ? (nameById.get(r.deletedById) ?? 'Someone since removed') : null,
  }))
}
