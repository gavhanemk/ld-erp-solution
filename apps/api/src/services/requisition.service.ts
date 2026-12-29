import { prisma } from '@ld-erp/database'
import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { isAdminRole } from '../lib/access'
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
const nameOf = (l: { item: { name: string } }) => l.item.name.trim()
const listWords = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
type Decider = { id: string; role?: string | null; superAdmin?: boolean }

/**
 * Decides a requisition's waiting materials, each on its own (29 Dec 2026, the owner: "make it sap like but user
 * friendly"; docs/superpowers/specs/2026-12-29-requisition-line-approval-design.md, part 3), inside the caller's
 * transaction:
 *   nothing named — every waiting material is approved at what was asked, as approving the whole requisition was;
 *   `lines` — those materials approved, each at the quantity approved (never more than asked: a lower figure is all
 *     that is owed of it; on an MO's requisition the rest shows again as still to ask for);
 *   `refuse` — those materials refused, each with its reason;
 *   anything else still waiting stays waiting, on the same requisition.
 * The requisition follows its materials: approved as soon as one is (Part approved while others wait), refused when
 * every one is refused, else still waiting. Nobody approves what they raised themselves, except the Admin; refusing
 * one's own is allowed, as it always was. Whole-unit items stay whole.
 */
export async function approveRequisition(tx: Prisma.TransactionClient, mrId: string, body: z.infer<typeof approveRequisitionSchema>, user: Decider) {
  await lockRequisition(tx, mrId)
  const before = await tx.materialRequisition.findUnique({
    where: { id: mrId },
    include: { lines: { include: { item: { select: { name: true, uom: { select: { symbol: true } } } } } } },
  })
  if (!before) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  if (before.closedAt) throw new AppError(`${before.mrNumber} was withdrawn, so there is nothing to decide.`, 409, 'ALREADY_DECIDED')
  const waiting = before.lines.filter((l) => l.approval === 'PENDING')
  if (before.status === 'REJECTED' || !waiting.length) {
    throw new AppError(`Nothing on ${before.mrNumber} is waiting for approval.`, 400, 'NOT_PENDING')
  }

  const sentLines = body.lines
  const sentRefuse = body.refuse ?? []
  if (sentLines && !sentLines.length && !sentRefuse.length) {
    throw new AppError(`Tick at least one material of ${before.mrNumber} to approve, or refuse one.`, 400, 'NOTHING_TICKED')
  }
  const byId = new Map(before.lines.map((l) => [l.id, l]))
  const waitingLine = (lineId: string) => {
    const l = byId.get(lineId)
    if (!l) throw new AppError(`One of those materials is not on ${before.mrNumber}. Refresh and try again.`, 400, 'NOT_ON_REQUISITION')
    if (l.approval !== 'PENDING') {
      throw new AppError(`${nameOf(l)} on ${before.mrNumber} is already ${l.approval === 'APPROVED' ? 'approved' : 'refused'}. Refresh and try again.`, 409, 'NOT_WAITING')
    }
    return l
  }
  // Nothing named: every waiting material, at what was asked.
  const approving = sentLines ?? (sentRefuse.length ? [] : waiting.map((l) => ({ lineId: l.id, qty: Number(l.requestedQty) })))
  for (const s of approving) {
    const l = waitingLine(s.lineId)
    if (s.qty > Number(l.requestedQty) + 1e-9) {
      throw new AppError(
        `${nameOf(l)}: ${qtyWords(s.qty)} ${l.item.uom.symbol} is more than the ${qtyWords(Number(l.requestedQty))} asked for on ${before.mrNumber}.`,
        400,
        'QTY_ABOVE_ASKED',
      )
    }
  }
  for (const r of sentRefuse) {
    const l = waitingLine(r.lineId)
    if (r.reason.trim().length < 3) throw new AppError(`Say why ${nameOf(l)} is refused.`, 400, 'NO_REASON')
    if (approving.some((a) => a.lineId === r.lineId)) throw new AppError(`${nameOf(l)} cannot be approved and refused at once.`, 400, 'BOTH')
  }
  // docs/04-business-rules.md, section 7: nobody signs off their own request, except the Admin.
  const admin = !!user.superAdmin || isAdminRole(user.role)
  const raisedIt = Boolean(before.raisedById && before.raisedById === user.id)
  if (approving.length && raisedIt && !admin) {
    throw new AppError('You raised this requisition, so somebody else has to approve it.', 403, 'SELF_APPROVAL')
  }
  if (approving.length) await assertQtyFitsUnits(tx, approving.map((s) => ({ itemId: byId.get(s.lineId)!.itemId, qty: s.qty, what: 'Approved' })))

  // Each line decided only while it still waits: two people deciding at once cannot both land.
  const now = new Date()
  const cuts = new Map<string, number>()
  const decide = async (lineId: string, data: Prisma.MaterialRequisitionLineUncheckedUpdateManyInput) => {
    const done = await tx.materialRequisitionLine.updateMany({ where: { id: lineId, approval: 'PENDING' }, data })
    if (done.count !== 1) throw new AppError(`${nameOf(byId.get(lineId)!)} on ${before.mrNumber} was just decided by somebody else. Refresh to see it.`, 409, 'ALREADY_DECIDED')
  }
  for (const s of approving) {
    const asked = Number(byId.get(s.lineId)!.requestedQty)
    const cut = s.qty < asked - 1e-9
    if (cut) cuts.set(s.lineId, asked)
    await decide(s.lineId, { approval: 'APPROVED', decidedById: user.id, decidedAt: now, ...(cut ? { requestedQty: s.qty } : {}) })
  }
  for (const r of sentRefuse) await decide(r.lineId, { approval: 'REJECTED', decidedById: user.id, decidedAt: now, refuseReason: r.reason.trim() })

  // The requisition follows its materials.
  const lines = await tx.materialRequisitionLine.findMany({ where: { mrId }, select: { approval: true, refuseReason: true } })
  const anyApproved = lines.some((l) => l.approval === 'APPROVED')
  const anyWaiting = lines.some((l) => l.approval === 'PENDING')
  if (before.status === 'PENDING' && anyApproved) {
    await decidePending(before.id, before.mrNumber, { status: 'APPROVED', approvedById: user.id, approvedAt: now }, tx)
  } else if (before.status === 'PENDING' && !anyWaiting) {
    const reasons = [...new Set(lines.map((l) => l.refuseReason).filter((x): x is string => !!x))]
    await decidePending(before.id, before.mrNumber, { status: 'REJECTED', approvedById: user.id, approvedAt: now, rejectionReason: reasons.join('; ') }, tx)
  }
  // Whole-unit items stay whole on what is asked (one raised before its unit counted whole is refused, as before).
  if (approving.length) await assertRequisitionFitsUnits(tx, before.id)

  const approvedNames = approving.map((s) => {
    const l = byId.get(s.lineId)!
    return cuts.has(l.id) ? `${nameOf(l)} (${qtyWords(s.qty)} of ${qtyWords(cuts.get(l.id)!)} ${l.item.uom.symbol})` : nameOf(l)
  })
  const refusedNames = sentRefuse.map((r) => nameOf(byId.get(r.lineId)!))
  const stillWaiting = waiting.filter((l) => !approving.some((a) => a.lineId === l.id) && !sentRefuse.some((r) => r.lineId === l.id)).map(nameOf)
  const everything = !stillWaiting.length && !refusedNames.length && !cuts.size && approving.length === waiting.length
  const allRefused = !approving.length && !stillWaiting.length && !anyApproved
  const message = everything
    ? `${before.mrNumber} approved.`
    : allRefused
      ? `${before.mrNumber} refused.`
      : [
          `${before.mrNumber}:`,
          approvedNames.length ? `${listWords(approvedNames)} approved.` : '',
          refusedNames.length ? `${listWords(refusedNames)} refused.` : '',
          stillWaiting.length ? `${listWords(stillWaiting)} still ${stillWaiting.length === 1 ? 'waits' : 'wait'} for approval.` : '',
        ]
          .filter(Boolean)
          .join(' ')
  return {
    mrId: before.id,
    mrNumber: before.mrNumber,
    message,
    selfApproved: raisedIt && approving.length > 0,
    approved: approving.length,
    refused: sentRefuse.length,
    waiting: stillWaiting.length,
  }
}

/** Refuses every material still waiting on a requisition, with one reason: the Refuse button, the inbox and the assistant. */
export async function refuseRequisition(tx: Prisma.TransactionClient, mrId: string, reason: string, user: Decider) {
  const waiting = await tx.materialRequisitionLine.findMany({ where: { mrId, approval: 'PENDING' }, select: { id: true } })
  if (!waiting.length) {
    const mr = await tx.materialRequisition.findUnique({ where: { id: mrId }, select: { mrNumber: true } })
    if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
    throw new AppError(`Nothing on ${mr.mrNumber} is waiting for approval.`, 400, 'NOT_PENDING')
  }
  return approveRequisition(tx, mrId, { refuse: waiting.map((l) => ({ lineId: l.id, reason })) }, user)
}

/** A requisition line the store may work on: approved, on an approved requisition. */
export const lineApproved = (l: { approval: string }) => l.approval === 'APPROVED'
