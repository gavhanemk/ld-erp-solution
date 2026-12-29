import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { lockRow } from '../lib/lockRow'
import { materialPlan } from './manufacturing.service'
import { syncMaterialPending } from './materialReady.service'

/*
 * A material not needed on one order (29 Dec 2026, the owner: "002 is not necessary for production and we want to
 * complete production without that item"; docs/superpowers/specs/2026-12-29-requisition-line-approval-design.md, part 2).
 * Kept on the order, keyed as its process choice is (the item and the BOM's department):
 *   the order's plan asks for no more of it, and Raise requisitions refuses it;
 *   what is still asked on its requisitions and not issued is let go — a pending requisition's line comes off, an
 *     approved one asks for what was issued and what was held for it goes back; a requisition left with nothing to
 *     give is closed, or done when all of it was issued;
 *   its stage stops waiting for it, and Material pending for it clears, so the order can be finished and closed.
 * Refused while it is being bought on its line (change it on the indent or purchase order first). The BOM is not
 * changed: Change BOM on the order does that, for future orders. Needed again deletes the mark; lines let go are not
 * brought back — the order's Materials asks for it again as usual.
 */

type Tx = Prisma.TransactionClient
const n = (v: unknown) => Number(v ?? 0)
const r3 = (v: number) => Math.round(v * 1000) / 1000
const EPS = 1e-6
const fmt = (v: number) => r3(v).toLocaleString('en-IN')
/** The statuses an order's materials still change in (as the process change). */
const OPEN = ['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING']

export const notNeededSchema = z
  .object({
    /** The plan row: its item and the BOM's department (empty when the BOM named none). */
    itemId: z.string().min(1).optional(),
    bomDepartmentId: z.string().optional(),
    /** Or a requisition line of the order, from the Approve window: its plan row is found from it. */
    mrLineId: z.string().min(1).optional(),
    reason: z.string().max(500).default(''),
  })
  .refine((d) => !!d.itemId || !!d.mrLineId, { message: 'Say which material' })
export type NotNeededInput = z.infer<typeof notNeededSchema>

async function openOrder(tx: Tx, moId: string) {
  const mo = await tx.manufacturingOrder.findUnique({ where: { id: moId }, select: { id: true, moNumber: true, status: true } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (!OPEN.includes(mo.status)) throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}: its materials no longer change.`, 409, 'NOT_OPEN')
  return mo
}

/** The plan rows of one material on the order — every style and owner of it under that BOM department. */
async function rowsOf(tx: Tx, moId: string, moNumber: string, input: NotNeededInput) {
  const plan = await materialPlan(tx, moId)
  let itemId = input.itemId ?? ''
  let bomDepartmentId = input.bomDepartmentId ?? ''
  if (input.mrLineId) {
    const line = await tx.materialRequisitionLine.findUnique({ where: { id: input.mrLineId }, select: { itemId: true, mrId: true, mr: { select: { moId: true, departmentId: true } } } })
    if (!line || line.mr.moId !== moId) throw new AppError(`That material is not on a requisition of ${moNumber}.`, 400, 'NOT_IN_PLAN')
    const ofItem = plan.rows.filter((r) => r.item.id === line.itemId)
    // The row it was asked on, else the one its department draws, else the item's only BOM department.
    const row =
      ofItem.find((r) => r.mrs.some((m) => m.id === line.mrId)) ??
      ofItem.find((r) => r.department?.id === line.mr.departmentId) ??
      (new Set(ofItem.map((r) => r.bomDepartment?.id ?? '')).size === 1 ? ofItem[0] : undefined)
    if (!row) throw new AppError(`That material is not on ${moNumber}'s plan. Refresh and try again.`, 400, 'NOT_IN_PLAN')
    itemId = row.item.id
    bomDepartmentId = row.bomDepartment?.id ?? ''
  }
  const rows = plan.rows.filter((r) => r.item.id === itemId && (r.bomDepartment?.id ?? '') === bomDepartmentId)
  if (!rows.length) throw new AppError(`That material is not on ${moNumber}'s plan. Refresh and try again.`, 400, 'NOT_IN_PLAN')
  return { rows, itemId, bomDepartmentId }
}

/** Marks a material not needed on the order, and lets go of what is still asked for it. */
export async function markNotNeeded(tx: Tx, moId: string, input: NotNeededInput, userId: string) {
  const mo = await openOrder(tx, moId)
  const reason = (input.reason ?? '').trim()
  if (reason.length < 3) throw new AppError('Say why it is not needed on this order.', 400, 'NO_REASON')
  const { rows, itemId, bomDepartmentId } = await rowsOf(tx, moId, mo.moNumber, input)
  const item = rows[0].item
  const unit = item.uom ? ` ${item.uom}` : ''
  if (await tx.moMaterialNotNeeded.findUnique({ where: { moId_itemId_bomDepartmentId: { moId, itemId, bomDepartmentId } } })) {
    throw new AppError(`${item.name} is already marked not needed on ${mo.moNumber}.`, 409, 'ALREADY_NOT_NEEDED')
  }

  // What is still asked for it on the order's requisitions, as the plan counts them.
  const mrIds = [...new Set(rows.flatMap((r) => r.mrs.map((m) => m.id)))]
  for (const id of mrIds) await lockRow(tx, 'requisition', id)
  const lines = mrIds.length
    ? await tx.materialRequisitionLine.findMany({
        where: { itemId, mrId: { in: mrIds }, approval: { not: 'REJECTED' }, mr: { closedAt: null, status: { not: 'REJECTED' } } },
        select: {
          id: true,
          approval: true,
          requestedQty: true,
          issuedQty: true,
          fulfilment: true,
          purchaseQty: true,
          mr: { select: { id: true, mrNumber: true, status: true } },
          _count: { select: { poLines: true, enquiryLines: true, reservations: true, floorReturnLines: true, transferTrims: true } },
        },
      })
    : []
  const open = lines.filter((l) => n(l.requestedQty) - n(l.issuedQty) > EPS)
  const buying = open.filter((l) => l.fulfilment === 'PURCHASE' || l._count.poLines > 0 || l._count.enquiryLines > 0 || n(l.purchaseQty) > 0)
  if (buying.length) {
    throw new AppError(`${item.name} on ${[...new Set(buying.map((l) => l.mr.mrNumber))].join(', ')} is being bought: change it on the indent or purchase order first.`, 409, 'ON_PURCHASE')
  }

  await tx.moMaterialNotNeeded.create({ data: { moId, itemId, bomDepartmentId, reason, markedById: userId } })

  const why = `Not needed on ${mo.moNumber}: ${reason}`
  const released: Array<{ mrNumber: string; qty: number; closed: boolean }> = []
  for (const l of open) {
    const qty = r3(n(l.requestedQty) - n(l.issuedQty))
    // A pending requisition's line, with nothing against it, comes off; else it asks for what was issued.
    const untouched = l.approval === 'PENDING' && n(l.issuedQty) <= EPS && Object.values(l._count).every((c) => c === 0)
    if (untouched) await tx.materialRequisitionLine.delete({ where: { id: l.id } })
    else {
      await tx.materialRequisitionLine.update({ where: { id: l.id }, data: { requestedQty: n(l.issuedQty) } })
      await tx.stockReservation.updateMany({ where: { mrLineId: l.id, status: 'ACTIVE' }, data: { status: 'RELEASED', qty: 0, releasedAt: new Date(), releasedById: userId, releaseReason: why } })
    }
    released.push({ mrNumber: l.mr.mrNumber, qty, closed: false })
  }
  // A requisition left with nothing to give: closed, or done when all of it was issued.
  for (const id of new Set(open.map((l) => l.mr.id))) {
    const left = await tx.materialRequisitionLine.findMany({ where: { mrId: id, approval: { not: 'REJECTED' } }, select: { requestedQty: true, issuedQty: true } })
    if (left.some((l) => n(l.requestedQty) - n(l.issuedQty) > EPS)) continue
    const anyIssued = left.some((l) => n(l.issuedQty) > EPS)
    await tx.materialRequisition.update({
      where: { id },
      data: anyIssued ? { issuedAt: new Date(), issuedById: userId } : { closedAt: new Date(), closedById: userId, closeReason: why },
    })
    await tx.stockReservation.updateMany({ where: { mrId: id, status: 'ACTIVE' }, data: { status: 'RELEASED', qty: 0, releasedAt: new Date(), releasedById: userId, releaseReason: why } })
    const mrNumber = open.find((l) => l.mr.id === id)!.mr.mrNumber
    for (const r of released) if (r.mrNumber === mrNumber) r.closed = !anyIssued
  }

  // Its stage no longer waits for it: what was allowed ahead of it clears.
  await syncMaterialPending(tx, moId)
  const let_ = released.map((r) => `${fmt(r.qty)}${unit} on ${r.mrNumber}${r.closed ? ' (closed: nothing left on it)' : ''}`)
  const message = `${item.name.trim()} is not needed on ${mo.moNumber}.${let_.length ? ` Let go: ${let_.join(', ')}.` : ''}`
  return { mo: { id: mo.id, moNumber: mo.moNumber }, item: { id: item.id, name: item.name.trim() }, itemId, bomDepartmentId, released, message }
}

/** Needed again: the mark comes off, and the order's plan asks for it again. */
export async function undoNotNeeded(tx: Tx, moId: string, key: { itemId: string; bomDepartmentId?: string }) {
  const mo = await openOrder(tx, moId)
  const where = { moId_itemId_bomDepartmentId: { moId, itemId: key.itemId, bomDepartmentId: key.bomDepartmentId ?? '' } }
  const mark = await tx.moMaterialNotNeeded.findUnique({ where })
  const item = await tx.item.findUnique({ where: { id: key.itemId }, select: { name: true } })
  if (!mark) throw new AppError(`${item?.name.trim() ?? 'That material'} is not marked not needed on ${mo.moNumber}.`, 409, 'NOT_MARKED')
  await tx.moMaterialNotNeeded.delete({ where })
  return { mark, message: `${item?.name.trim() ?? 'The material'} is needed again on ${mo.moNumber}: ask for it from the order's Materials as usual.` }
}
