import { prisma } from '@ld-erp/database'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { isAdminRole } from '../lib/access'
import { nextDocumentNumber } from '../lib/docNumber'
import { assertQtyFitsUnits, assertRequisitionFitsUnits } from './unitQuantity.service'
import type { approveRequisitionSchema } from '../schemas/inventory.schemas'

/**
 * Records the approver's decision on a requisition that is still pending.
 *
 * The status is part of the condition, not just read beforehand: two people
 * deciding at once, or a refusal arriving after the material was issued,
 * would otherwise both pass a check made a moment earlier. Used by both
 * the inventory screen and the approvals inbox, which are two doors into
 * the same decision.
 */
export async function decidePending(
  id: string,
  mrNumber: string,
  data: {
    status: 'APPROVED' | 'REJECTED'
    approvedById: string
    approvedAt: Date
    rejectionReason?: string
  },
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const done = await db.materialRequisition.updateMany({
    where: { id, status: 'PENDING', closedAt: null },
    data,
  })
  if (done.count === 0) {
    const now = await db.materialRequisition.findUnique({
      where: { id },
      select: { status: true, issuedAt: true, closedAt: true },
    })
    throw new AppError(
      now?.closedAt
        ? `${mrNumber} was withdrawn, so there is nothing to decide.`
        : now?.issuedAt
        ? `${mrNumber} has already been issued, so it can no longer be approved or refused.`
        : `${mrNumber} was just ${now?.status === 'REJECTED' ? 'refused' : 'approved'} by somebody else. Refresh to see it.`,
      409,
      'ALREADY_DECIDED',
    )
  }
}

/**
 * Holds a requisition for the rest of the transaction.
 *
 * Everything that changes what can still be issued or decided (an approval, an issue, a close) takes this first, so
 * two of them cannot both work from the same figures. A second waits here and, once through, reads what the first left.
 */
export async function lockRequisition(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.material_requisitions WHERE id = ${id} FOR UPDATE`
}

const qtyWords = (v: number) => String(Number(v.toFixed(3)))

/**
 * Approves a pending requisition, material by material (29 Dec 2026, the owner; docs/superpowers/specs/
 * 2026-12-29-requisition-line-approval-design.md), inside the caller's transaction:
 *   no lines sent — the whole requisition, exactly as before;
 *   a line sent at less than asked — it asks for what was approved; the rest is not owed here (an MO's plan shows it
 *     again as still to ask for, so nothing is lost);
 *   a line left out — it moves, as it is, to a new requisition still waiting for approval: same order, department,
 *     date and raiser, its note saying where it came from.
 * Nobody approves what they raised themselves, except the Admin; whole-unit items stay whole.
 */
export async function approveRequisition(
  tx: Prisma.TransactionClient,
  mrId: string,
  body: z.infer<typeof approveRequisitionSchema>,
  user: { id: string; role?: string | null; superAdmin?: boolean },
) {
  await lockRequisition(tx, mrId)
  const before = await tx.materialRequisition.findUnique({
    where: { id: mrId },
    include: {
      lines: {
        include: {
          item: { select: { name: true, uom: { select: { symbol: true } } } },
          _count: { select: { reservations: true, enquiryLines: true, poLines: true, floorReturnLines: true, transferTrims: true } },
        },
      },
    },
  })
  if (!before) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  if (before.status !== 'PENDING') {
    throw new AppError(`This requisition is already ${before.status.toLowerCase()}.`, 400, 'NOT_PENDING')
  }
  // docs/04-business-rules.md, section 7: nobody signs off their own request, except the Admin.
  const admin = !!user.superAdmin || isAdminRole(user.role)
  const selfApproved = Boolean(before.raisedById && before.raisedById === user.id)
  if (selfApproved && !admin) {
    throw new AppError('You raised this requisition, so somebody else has to approve it.', 403, 'SELF_APPROVAL')
  }

  const sent = body.lines
  if (sent && !sent.length) throw new AppError(`Tick at least one material of ${before.mrNumber} to approve.`, 400, 'NOTHING_TICKED')
  const byId = new Map(before.lines.map((l) => [l.id, l]))
  for (const s of sent ?? []) {
    const l = byId.get(s.lineId)
    if (!l) throw new AppError(`One of those materials is not on ${before.mrNumber}. Refresh and try again.`, 400, 'NOT_ON_REQUISITION')
    if (s.qty > Number(l.requestedQty) + 1e-9) {
      throw new AppError(
        `${l.item.name}: ${qtyWords(s.qty)} ${l.item.uom.symbol} is more than the ${qtyWords(Number(l.requestedQty))} asked for on ${before.mrNumber}.`,
        400,
        'QTY_ABOVE_ASKED',
      )
    }
  }
  if (sent) await assertQtyFitsUnits(tx, sent.map((s) => ({ itemId: byId.get(s.lineId)!.itemId, qty: s.qty, what: 'Approved' })))

  const approvedIds = new Set((sent ?? before.lines.map((l) => ({ lineId: l.id }))).map((s) => s.lineId))
  const waiting = before.lines.filter((l) => !approvedIds.has(l.id))
  const inUse = waiting.find((l) => Object.values(l._count).some((c) => c > 0))
  if (inUse) {
    throw new AppError(`${inUse.item.name} on ${before.mrNumber} already has stock or a purchase against it, so it is approved with the rest.`, 409, 'LINE_IN_USE')
  }

  // Cut what was approved for less.
  const cuts: string[] = []
  for (const s of sent ?? []) {
    const l = byId.get(s.lineId)!
    const asked = Number(l.requestedQty)
    if (s.qty < asked - 1e-9) {
      await tx.materialRequisitionLine.update({ where: { id: l.id }, data: { requestedQty: s.qty } })
      cuts.push(l.id)
    }
  }

  // What waits goes to a requisition of its own, still waiting for approval.
  let split: { id: string; mrNumber: string } | null = null
  if (waiting.length) {
    const mrNumber = await nextDocumentNumber(tx, 'MR')
    split = await tx.materialRequisition.create({
      data: {
        mrNumber,
        moId: before.moId,
        soId: before.soId,
        departmentId: before.departmentId,
        requestDate: before.requestDate,
        requiredDate: before.requiredDate,
        raisedById: before.raisedById,
        notes: `Split from ${before.mrNumber} when it was approved.${before.notes ? `\n${before.notes}` : ''}`,
      },
      select: { id: true, mrNumber: true },
    })
    await tx.materialRequisitionLine.updateMany({ where: { id: { in: waiting.map((l) => l.id) } }, data: { mrId: split.id } })
  }

  await decidePending(before.id, before.mrNumber, { status: 'APPROVED', approvedById: user.id, approvedAt: new Date() }, tx)
  // Whole-unit items stay whole on what is left (one raised before its unit counted whole is refused, as before).
  await assertRequisitionFitsUnits(tx, before.id)

  const approved = before.lines.filter((l) => approvedIds.has(l.id))
  const named = (l: (typeof before.lines)[number]) => {
    const s = sent?.find((x) => x.lineId === l.id)
    return cuts.includes(l.id) && s ? `${l.item.name.trim()} (${qtyWords(s.qty)} of ${qtyWords(Number(l.requestedQty))} ${l.item.uom.symbol})` : l.item.name.trim()
  }
  const message =
    !split && !cuts.length
      ? `${before.mrNumber} approved.`
      : `${before.mrNumber} approved: ${approved.map(named).join(', ')}.${split ? ` ${waiting.map((l) => l.item.name.trim()).join(', ')} ${waiting.length === 1 ? 'waits' : 'wait'} for approval in ${split.mrNumber}.` : ''}`
  return { mrId: before.id, mrNumber: before.mrNumber, split, message, selfApproved }
}
