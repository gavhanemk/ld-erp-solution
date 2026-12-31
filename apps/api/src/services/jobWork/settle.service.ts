import type { JobWorkProposalKind, Prisma, PurchaseNoteReason } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { lockRow } from '../../lib/lockRow'
import { getPreference } from '../../lib/preferences'
import { lockedBalanceOf, partsForValue, recordMovement, sharesOf } from '../stock.service'
import { createPurchaseNoteIn } from '../../routes/purchase-notes.routes'
import { createNoteSchema } from '../../schemas/purchase-note.schemas'
import { addLateValue, chargeFor, chargeTerms, dropCharges, orderChargeTerms, recordCharge } from './charges.service'
import { lockChallans } from './locks'
import { stickersOfReturnLine } from './rollsBack.service'
import { moveStickersTo } from '../sticker/putBack.service'
import { ensureScrapStore } from './stores'
import { stillOut } from '../../routes/inventory.routes'

/**
 * Settling a job work order (docs/15 §15, Phase 4; R34–R38).
 *
 * The Settle list holds what the job worker pays for — damaged, rejected, lost,
 * process loss above the allowance — each raised as a debit note or dismissed
 * with a reason. Raising one for pieces still with us takes their value out of
 * stock as recovered from the job worker; the pieces stay in their store at ₹0,
 * so the count still matches the floor (owner, 12 Dec 2026). The note's GST is
 * a setting with no default: the first note is refused until it is set.
 *
 * Charges are waived here (with approval), a missing rate is filled in when a
 * manager sets it, and the order is closed once everything is decided.
 */

type Tx = Prisma.TransactionClient

const round2 = (n: number) => Math.round(n * 100) / 100
const round3 = (n: number) => Math.round(n * 1000) / 1000

/** The debit note's reason for each kind of proposal. */
const NOTE_REASON: Record<JobWorkProposalKind, PurchaseNoteReason> = {
  DAMAGED: 'DAMAGED_MATERIAL',
  REJECTED: 'REJECTED_WORKMANSHIP',
  LOST: 'LOST_AT_JOB_WORKER',
  EXCESS_LOSS: 'EXCESS_PROCESS_LOSS',
}
export const KIND_WORDS: Record<JobWorkProposalKind, string> = {
  DAMAGED: 'damaged',
  REJECTED: 'rejected',
  LOST: 'lost',
  EXCESS_LOSS: 'process loss above the allowance',
}

const reasonText = z.string().trim().min(5, 'Say why — one line is enough').max(500)

export const raiseSchema = z.object({
  proposalIds: z.array(z.string().min(1)).min(1, 'Pick what to charge').max(100),
  noteDate: z.coerce.date().optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  requestId: z.string().optional(),
})
export const dismissSchema = z.object({ reason: reasonText })
export const waiveSchema = z.object({ reason: reasonText })

/** The GST % on a job work debit note: a setting with no default — ask your CA (owner, 12 Dec 2026). */
async function debitNoteGst() {
  const v = String((await getPreference('jobWorkDebitNoteGstPct', '')) ?? '').trim()
  if (v === '') {
    throw new AppError(
      'Set the GST % for job work debit notes first: Settings → Preferences → Job work. Ask your CA which rate applies — until it is set, no job work debit note is raised.',
      400,
      'DEBIT_NOTE_GST_NOT_SET',
    )
  }
  return Number(v)
}

const proposalSelect = {
  id: true,
  orderId: true,
  jobWorkerId: true,
  kind: true,
  qty: true,
  valuePerUnit: true,
  amount: true,
  status: true,
  warehouseId: true,
  grade: true,
  inspectionLineId: true,
  orderLineId: true,
  reason: { select: { name: true } },
  jobWorker: { select: { name: true } },
  order: { select: { orderNumber: true, operation: { select: { name: true } } } },
  // A Production Floor return's damaged pieces (Phase 5): no receipt line, the piece's item instead.
  itemId: true,
  item: { select: { name: true, hsnCode: true } },
  wipEvent: { select: { theirChallanNo: true, eventDate: true } },
  // Garments back from a complete outsource, rejected or damaged at Incoming QC (Part 5): no receipt line, no stock.
  piecesLine: {
    select: {
      moLine: { select: { color: true, style: { select: { id: true, code: true, name: true, fabricItemId: true } } } },
      size: { select: { code: true } },
      jobWorkReturn: { select: { returnNumber: true, receiveNumber: true, challan: { select: { challanNumber: true } } } },
    },
  },
  returnLine: {
    select: {
      id: true,
      itemId: true,
      item: { select: { name: true, hsnCode: true } },
      challanLine: { select: { itemId: true, sizeId: true, hsnCode: true, ownership: true, ownerCustomerId: true, item: { select: { name: true, hsnCode: true } } } },
      jobWorkReturn: { select: { returnNumber: true, theirChallanNo: true, challan: { select: { challanNumber: true } } } },
    },
  },
} satisfies Prisma.JobWorkProposalSelect

/** Locks proposals in id order (one lock order), then reads them. */
async function lockedProposals(tx: Tx, ids: string[]) {
  const sorted = [...new Set(ids)].sort()
  for (const id of sorted) await lockRow(tx, 'jobWorkProposal', id)
  return tx.jobWorkProposal.findMany({ where: { id: { in: sorted } }, select: proposalSelect })
}

/**
 * Pieces the job worker pays for that are still with us (damaged in the scrap
 * store, rejected in the hold's store): their value leaves stock at what was
 * frozen for them, as recovered from the job worker, and they stay where they
 * are at ₹0 (owner, 12 Dec 2026).
 */
async function recoverValue(tx: Tx, p: Awaited<ReturnType<typeof lockedProposals>>[number], noteNumber: string, noteId: string) {
  // A customer's goods carry none of our value: the note charges their declared value, and stock is not touched.
  if (!p.warehouseId || !p.returnLine || p.returnLine.challanLine.ownership !== 'OWNED') return
  const key = {
    itemId: p.returnLine.itemId,
    warehouseId: p.warehouseId,
    ownership: 'OWNED' as const,
    sizeId: p.returnLine.itemId === p.returnLine.challanLine.itemId ? p.returnLine.challanLine.sizeId : null,
    grade: p.grade ?? 'R',
  }
  const q = Number(p.qty)
  const shares = (await sharesOf(tx, key)).filter((s) => s.qty > 0)
  const here = round3(shares.reduce((t, s) => t + s.qty, 0))
  if (here < q - 0.0005) {
    const wh = await tx.warehouse.findUnique({ where: { id: p.warehouseId }, select: { name: true } })
    throw new AppError(
      `Only ${here} of the ${q} ${KIND_WORDS[p.kind]} ${p.returnLine.item.name} are still in ${wh?.name ?? 'their store'}, so their value cannot be taken out as recovered. Bring them back there first, or dismiss this and raise the note by hand.`,
      409,
      'PIECES_GONE',
    )
  }
  const ref = { referenceType: 'JOB_WORK_RECOVERY', referenceId: noteId }
  const words = `${noteNumber}: ${KIND_WORDS[p.kind]} at ${p.jobWorker.name}, value recovered from them — the pieces stay here at ₹0`
  // Exactly the frozen amount leaves, share by share, at the frozen rate (the last part carrying the paisa).
  let left = q
  let taken = 0
  for (const [k, sh] of shares.entries()) {
    if (!(left > 0.0005)) break
    const take = round3(Math.min(left, sh.qty))
    const value = k === shares.length - 1 || take >= left - 0.0005 ? round2(Number(p.amount) - taken) : round2((Number(p.amount) * take) / q)
    for (const part of partsForValue(take, value)) {
      await recordMovement(tx, { ...key, brandId: sh.brandId, transactionType: 'ADJUSTMENT', direction: 'OUT', qty: part.qty, atRate: part.unitRate, ...ref, notes: words, stickers: 'caller', ignoreReservations: true, earlierDate: 'move-up' })
    }
    await recordMovement(tx, { ...key, brandId: sh.brandId, transactionType: 'ADJUSTMENT', direction: 'IN', qty: take, unitRate: 0, ...ref, notes: words, earlierDate: 'move-up' })
    left = round3(left - take)
    taken = round2(taken + value)
  }
}

/**
 * Raise a debit note from proposals (R37): one job worker, one kind, each
 * still open. Valued as frozen — the receipt's value per piece, never the
 * input's rate for output pieces (D1). Once per request, proposals locked (D11).
 */
export async function raiseDebitNote(tx: Tx, data: z.infer<typeof raiseSchema>, userId: string) {
  const ps = await lockedProposals(tx, data.proposalIds)
  if (ps.length !== new Set(data.proposalIds).size) throw new AppError('One of those is no longer on the Settle list.', 404, 'NOT_FOUND')
  const decided = ps.find((p) => p.status !== 'OPEN')
  if (decided) throw new AppError(`That proposal on ${decided.order.orderNumber} is already ${decided.status === 'RAISED' ? 'on a debit note' : 'dismissed'}.`, 409, 'ALREADY_DECIDED')
  if (new Set(ps.map((p) => p.jobWorkerId)).size > 1) throw new AppError('One debit note is for one job worker. Pick proposals of one job worker.', 400, 'MIXED_JOB_WORKERS')
  if (new Set(ps.map((p) => p.kind)).size > 1) throw new AppError('One debit note is for one kind — damaged, rejected, lost or excess loss. Raise each kind on its own note.', 400, 'MIXED_KINDS')
  const gstRate = await debitNoteGst()
  // The ledger the recovery is credited to: chosen in Settings, never assumed (owner, 12 Dec 2026).
  const ledgerId = String((await getPreference('jobWorkRecoveryLedgerId', '')) ?? '').trim()
  if (!ledgerId || !(await tx.ledger.findFirst({ where: { id: ledgerId, isActive: true }, select: { id: true } }))) {
    throw new AppError('Pick the ledger job work recoveries are credited to first: Settings → Preferences → Job work.', 400, 'RECOVERY_LEDGER_NOT_SET')
  }
  const kind = ps[0].kind
  const worker = ps[0].jobWorker.name
  const orders = [...new Set(ps.map((p) => p.order.orderNumber))]
  // Garments back from a complete outsource (Part 5): charged as the garment — the style's finished item in that
  // colour, else any of its finished items, else the fabric it is made of.
  const garmentItem = new Map<string, { id: string; hsnCode: string | null }>()
  for (const p of ps) {
    if (!p.piecesLine) continue
    const st = p.piecesLine.moLine.style
    const leaf = { styleId: st.id, type: 'FINISHED_GOOD' as const, isActive: true, variants: { none: {} } }
    const g =
      (await tx.item.findFirst({ where: { ...leaf, color: { equals: p.piecesLine.moLine.color, mode: 'insensitive' } }, orderBy: { code: 'asc' }, select: { id: true, hsnCode: true } })) ??
      (await tx.item.findFirst({ where: leaf, orderBy: { code: 'asc' }, select: { id: true, hsnCode: true } })) ??
      (st.fabricItemId ? await tx.item.findUnique({ where: { id: st.fabricItemId }, select: { id: true, hsnCode: true } }) : null)
    if (!g) throw new AppError(`${st.code} has no finished item in Masters → Items to put the debit note's line on. Add it first.`, 400, 'NO_GARMENT_ITEM')
    garmentItem.set(p.id, g)
  }
  // The order's Service Purchase Order (Part 5): the note is filed against it, so Purchase sees it with the bill.
  const spoIds = [...new Set((await tx.jobWorkOrder.findMany({ where: { id: { in: [...new Set(ps.map((p) => p.orderId))] } }, select: { servicePoId: true } })).map((o) => o.servicePoId))]
  const spo = spoIds.length === 1 && spoIds[0] ? await tx.purchaseOrder.findUnique({ where: { id: spoIds[0] }, select: { id: true, poNumber: true } }) : null
  const lines = ps.map((p) => {
    const qtyOf = Number(p.qty)
    if (p.piecesLine) {
      const g = garmentItem.get(p.id)!
      const pl = p.piecesLine
      return {
        itemId: g.id,
        description: `${KIND_WORDS[p.kind][0].toUpperCase()}${KIND_WORDS[p.kind].slice(1)} garments from ${worker} — ${p.order.orderNumber}, ${pl.moLine.style.code} ${pl.moLine.color}${pl.size ? ` size ${pl.size.code}` : ''}, ${pl.jobWorkReturn.receiveNumber ?? pl.jobWorkReturn.returnNumber} against ${pl.jobWorkReturn.challan.challanNumber}${p.reason ? `: ${p.reason.name}` : ''}`.slice(0, 500),
        hsnCode: g.hsnCode ?? null,
        qty: qtyOf,
        unitPrice: Math.round((Number(p.amount) / qtyOf) * 10000) / 10000,
        gstRate,
      }
    }
    if (!p.returnLine && p.itemId && p.item) {
      // Damaged on a Production Floor return: the piece itself, at the value it went out at.
      return {
        itemId: p.itemId,
        description: `Damaged at ${worker}${p.order.operation ? ` (${p.order.operation.name})` : ''} — ${p.order.orderNumber}, back from the unit${p.wipEvent?.theirChallanNo ? ` on their challan ${p.wipEvent.theirChallanNo}` : ''}`.slice(0, 500),
        hsnCode: p.item.hsnCode ?? null,
        qty: qtyOf,
        unitPrice: Math.round((Number(p.amount) / qtyOf) * 10000) / 10000,
        gstRate,
      }
    }
    // Output pieces for damaged and rejected; the input (what went out) for lost and excess loss.
    const input = kind === 'LOST' || kind === 'EXCESS_LOSS'
    const itemId = input ? p.returnLine?.challanLine.itemId : p.returnLine?.itemId
    if (!itemId || !p.returnLine) throw new AppError(`A proposal on ${p.order.orderNumber} has no receipt line to charge.`, 400, 'NO_LINE')
    const item = input ? p.returnLine.challanLine.item : p.returnLine.item
    const qty = Number(p.qty)
    return {
      itemId,
      description: `${KIND_WORDS[p.kind][0].toUpperCase()}${KIND_WORDS[p.kind].slice(1)} at ${worker}${p.order.operation ? ` (${p.order.operation.name})` : ''} — ${p.order.orderNumber}, ${p.returnLine.jobWorkReturn.returnNumber} against ${p.returnLine.jobWorkReturn.challan.challanNumber}${p.reason ? `: ${p.reason.name}` : ''}`.slice(0, 500),
      hsnCode: (input ? p.returnLine.challanLine.hsnCode : null) ?? item.hsnCode ?? null,
      qty,
      // Frozen: an exact total (excess loss) or the value per piece, to four places (D1).
      unitPrice: Math.round((Number(p.amount) / qty) * 10000) / 10000,
      gstRate,
    }
  })
  const note = await createPurchaseNoteIn(
    tx,
    createNoteSchema.parse({
      reason: NOTE_REASON[kind],
      reasonNote: `${lines.reduce((s, l) => s + l.qty, 0)} ${KIND_WORDS[kind]} at job work`,
      issuedBy: 'OUR_COMPANY',
      docType: 'OUR_DEBIT_NOTE',
      supplierId: ps[0].jobWorkerId,
      withoutBillReason: `Job work, ${KIND_WORDS[kind]}: ${orders.join(', ')}${spo ? ` (Service PO ${spo.poNumber})` : ''}`.slice(0, 300),
      poId: spo?.id ?? null,
      noteDate: data.noteDate ?? new Date(),
      notes: data.notes ?? undefined,
      lines,
    }),
    userId,
  )
  for (const p of ps) if (p.kind === 'DAMAGED' || p.kind === 'REJECTED') await recoverValue(tx, p, note.noteNumber, note.id)
  await tx.jobWorkProposal.updateMany({ where: { id: { in: ps.map((p) => p.id) } }, data: { status: 'RAISED', noteId: note.id, decidedById: userId, decidedAt: new Date() } })
  return note
}

/**
 * A job worker's debit note cancelled or deleted: what it was raised from goes
 * back on the Settle list, and the value it took out of the pieces still here
 * (recoverValue) goes back into them, the ₹0 pieces out and the same pieces in
 * at the value they left at — only what recoverValue wrote, so a customer's
 * goods (never touched) stay as they are. Refused when those pieces are no longer there.
 * Returns how many proposals are open again.
 */
export async function afterJobWorkNoteCancelled(tx: Tx, noteId: string) {
  const raised = (await tx.jobWorkProposal.findMany({ where: { noteId, status: 'RAISED' }, select: { id: true } })).map((p) => p.id).sort()
  if (!raised.length) return 0
  for (const id of raised) await lockRow(tx, 'jobWorkProposal', id)
  const note = await tx.purchaseNote.findUniqueOrThrow({ where: { id: noteId }, select: { noteNumber: true } })
  const rows = await tx.stockLedger.findMany({
    where: { referenceType: 'JOB_WORK_RECOVERY', referenceId: noteId },
    orderBy: { createdAt: 'asc' },
    select: { itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, sizeId: true, grade: true, brandId: true, inQty: true, outQty: true, unitRate: true },
  })
  type Spot = { key: { itemId: string; warehouseId: string; ownership: (typeof rows)[number]['ownership']; ownerCustomerId: string | null; sizeId: string | null; grade: string }; brandId: string | null; atNil: number; outs: Array<{ qty: number; unitRate: number }> }
  const spots = new Map<string, Spot>()
  for (const r of rows) {
    const k = [r.itemId, r.warehouseId, r.ownership, r.ownerCustomerId ?? '', r.sizeId ?? '', r.grade, r.brandId ?? ''].join('|')
    const s = spots.get(k) ?? { key: { itemId: r.itemId, warehouseId: r.warehouseId, ownership: r.ownership, ownerCustomerId: r.ownerCustomerId, sizeId: r.sizeId, grade: r.grade }, brandId: r.brandId, atNil: 0, outs: [] }
    if (Number(r.inQty) > 0) s.atNil = round3(s.atNil + Number(r.inQty))
    if (Number(r.outQty) > 0) s.outs.push({ qty: Number(r.outQty), unitRate: Number(r.unitRate ?? 0) })
    spots.set(k, s)
  }
  const ref = { referenceType: 'JOB_WORK_RECOVERY', referenceId: noteId }
  const words = `${note.noteNumber} cancelled: the value recovered from the job worker goes back into the pieces`
  for (const s of spots.values()) {
    if (!(s.atNil > 0.0005)) continue
    const here = await lockedBalanceOf(tx, { ...s.key, brandId: s.brandId })
    if (here.qty < s.atNil - 0.0005) {
      const [item, wh] = await Promise.all([
        tx.item.findUnique({ where: { id: s.key.itemId }, select: { name: true } }),
        tx.warehouse.findUnique({ where: { id: s.key.warehouseId }, select: { name: true } }),
      ])
      throw new AppError(
        `Only ${here.qty} of the ${s.atNil} ${item?.name ?? 'pieces'} charged on ${note.noteNumber} are still in ${wh?.name ?? 'their store'}, so their value cannot be put back. Bring them back there first.`,
        409,
        'PIECES_GONE',
      )
    }
    await recordMovement(tx, { ...s.key, brandId: s.brandId, transactionType: 'ADJUSTMENT', direction: 'OUT', qty: s.atNil, atRate: 0, ...ref, notes: words, stickers: 'caller', ignoreReservations: true, earlierDate: 'move-up' })
    await recordMovement(tx, { ...s.key, brandId: s.brandId, transactionType: 'ADJUSTMENT', direction: 'IN', qty: s.atNil, parts: s.outs, ...ref, notes: words, earlierDate: 'move-up' })
  }
  await tx.jobWorkProposal.updateMany({ where: { id: { in: raised } }, data: { status: 'OPEN', noteId: null, decidedById: null, decidedAt: null } })
  return raised.length
}

/** Dismiss a proposal, with a reason (R37): nothing is charged; the pieces keep their value. */
export async function dismissProposal(tx: Tx, id: string, reason: string, userId: string) {
  const [p] = await lockedProposals(tx, [id])
  if (!p) throw new AppError('That is no longer on the Settle list.', 404, 'NOT_FOUND')
  if (p.status !== 'OPEN') throw new AppError(`It is already ${p.status === 'RAISED' ? 'on a debit note' : 'dismissed'}.`, 409, 'ALREADY_DECIDED')
  await tx.jobWorkProposal.update({ where: { id }, data: { status: 'DISMISSED', dismissReason: reason, decidedById: userId, decidedAt: new Date() } })
  return p
}

/**
 * A rejected batch the job worker would pay for, accepted as B-grade instead
 * (R34): the pieces move from rejected to B-grade where they are, earn the job
 * worker's charge (owner, 12 Dec 2026: B-grade earns it) with its value, and
 * the proposal is dismissed.
 */
export async function acceptAsBGrade(tx: Tx, id: string, userId: string) {
  const [p] = await lockedProposals(tx, [id])
  if (!p) throw new AppError('That is no longer on the Settle list.', 404, 'NOT_FOUND')
  if (p.kind !== 'REJECTED' || p.status !== 'OPEN' || !p.warehouseId || !p.returnLine || !p.orderLineId) {
    throw new AppError('Only a rejected batch still waiting for a decision can be accepted as B-grade.', 400, 'NOT_REJECTED')
  }
  const q = Number(p.qty)
  const ours = p.returnLine.challanLine.ownership === 'OWNED'
  const key = {
    itemId: p.returnLine.itemId,
    warehouseId: p.warehouseId,
    ownership: p.returnLine.challanLine.ownership,
    ownerCustomerId: p.returnLine.challanLine.ownerCustomerId,
    sizeId: p.returnLine.itemId === p.returnLine.challanLine.itemId ? p.returnLine.challanLine.sizeId : null,
  }
  const terms = await chargeTerms(tx, p.orderLineId)
  const charge = chargeFor(terms, q)
  // Earned either way; only our own goods carry it in their stock value (a customer's stay at ₹0).
  const add = ours ? (charge?.amount ?? 0) : 0
  const ref = { referenceType: 'JOB_WORK_SETTLE', referenceId: p.id }
  const words = `${p.order.orderNumber}: rejected at ${p.jobWorker.name}, accepted as B-grade${add > 0 ? ` + ₹${add.toFixed(2)} job work charge` : ''}`
  const shares = (await sharesOf(tx, { ...key, grade: 'R' })).filter((s) => s.qty > 0)
  let left = q
  for (const sh of shares) {
    if (!(left > 0.0005)) break
    const take = round3(Math.min(left, sh.qty))
    const out = await recordMovement(tx, { ...key, brandId: sh.brandId, grade: 'R', transactionType: 'TRANSFER', direction: 'OUT', qty: take, ...ref, notes: words, stickers: 'caller', ignoreReservations: true, earlierDate: 'move-up' })
    const share = round2((add * take) / q)
    await recordMovement(tx, { ...key, brandId: sh.brandId, grade: 'B', transactionType: 'TRANSFER', direction: 'IN', qty: take, parts: share > 0 ? partsForValue(take, out.parts.reduce((t, x) => t + x.qty * x.unitRate, 0) + share) : out.parts, ...ref, notes: words, earlierDate: 'move-up' })
    left = round3(left - take)
  }
  if (left > 0.0005) throw new AppError(`Only ${round3(q - left)} of the ${q} rejected pieces are still there, so they cannot all be taken as B-grade.`, 409, 'PIECES_GONE')
  if (charge) await recordCharge(tx, { terms, source: 'INSPECTION', pieces: q, returnLineId: p.returnLine.id, inspectionLineId: p.inspectionLineId, warehouseId: p.warehouseId, grade: 'B', valueAdded: add })
  await tx.jobWorkProposal.update({ where: { id }, data: { status: 'DISMISSED', dismissReason: 'Accepted as B-grade: the job worker earns the charge', decidedById: userId, decidedAt: new Date() } })
  return p
}

/** A rejected batch scrapped (R34): to the scrap store, still rejected; its proposal stays to be raised. */
export async function scrapRejected(tx: Tx, id: string, userId?: string | null) {
  const [p] = await lockedProposals(tx, [id])
  if (!p) throw new AppError('That is no longer on the Settle list.', 404, 'NOT_FOUND')
  if (p.kind !== 'REJECTED' || p.status !== 'OPEN' || !p.warehouseId || !p.returnLine) throw new AppError('Only a rejected batch still waiting for a decision can be scrapped here.', 400, 'NOT_REJECTED')
  // Made with the first scrapped pieces when there is none yet (owner, 14 Dec 2026).
  const scrap = await ensureScrapStore(tx, { userId, why: 'the first rejected batch scrapped' })
  if (scrap.id === p.warehouseId) throw new AppError(`These pieces are already in ${scrap.name}.`, 400, 'ALREADY_SCRAPPED')
  const q = Number(p.qty)
  const key = {
    itemId: p.returnLine.itemId,
    ownership: p.returnLine.challanLine.ownership,
    ownerCustomerId: p.returnLine.challanLine.ownerCustomerId,
    sizeId: p.returnLine.itemId === p.returnLine.challanLine.itemId ? p.returnLine.challanLine.sizeId : null,
    grade: 'R',
  }
  const ref = { referenceType: 'JOB_WORK_SETTLE', referenceId: p.id }
  const words = `${p.order.orderNumber}: rejected at ${p.jobWorker.name}, scrapped to ${scrap.name}`
  // Their own stickers go to the scrap store with them, whole ones as far as they cover it (22 Dec 2026), rather than
  // the oldest held stickers in the store being taken down in their place.
  if (!key.sizeId) {
    let cover = q
    const going: string[] = []
    // The line's own (by sticker, by count), and the held ones its receipt made for what came back rejected.
    const rl = await tx.jobWorkReturnLine.findUnique({ where: { id: p.returnLine.id }, select: { returnId: true } })
    const own = await stickersOfReturnLine(tx, p.returnLine.id, { warehouseId: p.warehouseId, grade: 'R' })
    const made = rl
      ? await tx.stockPackage.findMany({
          where: { sourceType: 'JOB_WORK_RETURN', sourceId: rl.returnId, itemId: key.itemId, warehouseId: p.warehouseId, grade: 'R', status: 'IN_STOCK', id: { notIn: own.map((x) => x.id) } },
          orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
          select: { id: true, code: true, qty: true },
        })
      : []
    for (const s of [...own, ...made]) {
      if (Number(s.qty) > cover + 0.0005) continue
      going.push(s.id)
      cover = round3(cover - Number(s.qty))
    }
    await moveStickersTo(tx, going, scrap.id, { ...ref, notes: words }, userId ?? null)
  }
  const shares = (await sharesOf(tx, { ...key, warehouseId: p.warehouseId })).filter((s) => s.qty > 0)
  let left = q
  for (const sh of shares) {
    if (!(left > 0.0005)) break
    const take = round3(Math.min(left, sh.qty))
    const out = await recordMovement(tx, { ...key, warehouseId: p.warehouseId, brandId: sh.brandId, transactionType: 'TRANSFER', direction: 'OUT', qty: take, ...ref, notes: words, ignoreReservations: true, earlierDate: 'move-up' })
    await recordMovement(tx, { ...key, warehouseId: scrap.id, brandId: sh.brandId, transactionType: 'TRANSFER', direction: 'IN', qty: take, parts: out.parts, ...ref, notes: words, earlierDate: 'move-up' })
    left = round3(left - take)
  }
  if (left > 0.0005) throw new AppError(`Only ${round3(q - left)} of the ${q} rejected pieces are still there.`, 409, 'PIECES_GONE')
  await tx.jobWorkProposal.update({ where: { id }, data: { warehouseId: scrap.id } })
  return { ...p, scrapStore: scrap.name }
}

/** Unbilled quantity of each charge: what it is for, less what bills billed; none once waived. */
export async function unbilledOf(db: Tx, chargeIds: string[]) {
  const rows = await db.jobWorkChargeBilling.groupBy({ by: ['chargeId'], where: { chargeId: { in: chargeIds }, purchaseInvoice: { status: { not: 'CANCELLED' } } }, _sum: { qty: true } })
  return new Map(rows.map((r) => [r.chargeId, Number(r._sum.qty ?? 0)]))
}

/** Waive what is left unbilled of a charge (R37): with a reason, by someone who approves purchases. */
export async function waiveCharge(tx: Tx, id: string, reason: string, userId: string) {
  await lockRow(tx, 'jobWorkCharge', id)
  const c = await tx.jobWorkCharge.findUnique({ where: { id }, select: { id: true, waived: true, qty: true, order: { select: { orderNumber: true } } } })
  if (!c) throw new AppError('That charge does not exist.', 404, 'NOT_FOUND')
  if (c.waived) throw new AppError('That charge is already waived.', 409, 'ALREADY_WAIVED')
  const billed = (await unbilledOf(tx, [id])).get(id) ?? 0
  if (billed >= Number(c.qty) - 0.0005) throw new AppError(`That charge on ${c.order.orderNumber} is fully billed: there is nothing left to waive.`, 409, 'FULLY_BILLED')
  return tx.jobWorkCharge.update({ where: { id }, data: { waived: true, waivedById: userId, waivedAt: new Date(), waiveReason: reason } })
}

/**
 * The order's rate set or changed (R3, E22; owner, 12 Dec 2026). Charges that
 * waited as "rate missing" take the rate, and their value goes into the
 * pieces still in stock (the rest is expense only). Charges with a rate that no
 * bill has touched take the new rate from `from` on (the day the change starts):
 * pieces passed before it keep the rate they were passed at. Stock value
 * already booked stays, as a bill's rate difference does. Billed or waived
 * charges are left alone.
 */
export async function rerateOrder(tx: Tx, orderId: string, byWhom: string, opts: { from?: Date | null } = {}) {
  const charges = await tx.jobWorkCharge.findMany({
    where: { orderId, waived: false, source: { not: 'LUMP_SUM' }, basis: { not: 'LUMP_SUM' } },
    select: { id: true, rate: true, qty: true, basis: true, chargeDate: true, orderLineId: true, billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { id: true }, take: 1 } },
  })
  let filled = 0
  let moved = 0
  let kept = 0
  for (const c of charges) {
    if (c.billings.length) continue
    // A floor order's charges have no line: the order's own rate (Phase 5).
    const terms = c.orderLineId ? await chargeTerms(tx, c.orderLineId) : await orderChargeTerms(tx, orderId)
    if (terms.rate == null) continue
    if (c.rate != null && Number(c.rate) === terms.rate) continue
    if (c.rate != null && opts.from && c.chargeDate < opts.from) {
      kept++
      continue
    }
    // Priced on the quantity it was charged at; stitches never recorded leave it without an amount.
    const amount = c.basis === 'PER_1000_STITCHES' && !(Number(c.qty) > 0) ? null : round2(Number(c.qty) * terms.rate)
    await tx.jobWorkCharge.update({ where: { id: c.id }, data: { rate: terms.rate, amount } })
    if (c.rate == null) {
      filled++
      await addLateValue(tx, c.id, `${terms.orderNumber}: rate set by ${byWhom} — the job work charge goes into what is still in stock`)
    } else moved++
  }
  // A lump sum that waited for its rate: it takes it now, spread as when it was charged.
  const lump = await tx.jobWorkCharge.findFirst({ where: { orderId, source: 'LUMP_SUM', rate: null, waived: false }, select: { id: true } })
  const o = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { rate: true } })
  if (lump && o?.rate != null) {
    await tx.jobWorkCharge.update({ where: { id: lump.id }, data: { rate: o.rate, amount: round2(Number(o.rate)) } })
    await spreadLumpSum(tx, lump.id)
    filled++
  }
  return { filled, moved, kept }
}

/**
 * A lump sum, spread over the order's pieces as a late rate is (owner, 12 Dec 2026): each
 * piece's share goes into its value where it still is in stock, the rest to the expense only.
 */
async function spreadLumpSum(tx: Tx, lumpId: string) {
  const lump = await tx.jobWorkCharge.findUniqueOrThrow({ where: { id: lumpId }, select: { id: true, orderId: true, amount: true, order: { select: { orderNumber: true } } } })
  const amount = Number(lump.amount ?? 0)
  if (!(amount > 0)) return 0
  const carriers = await tx.jobWorkCharge.findMany({ where: { orderId: lump.orderId, basis: 'LUMP_SUM', source: { not: 'LUMP_SUM' } }, orderBy: { createdAt: 'asc' }, select: { id: true, pieces: true } })
  const total = carriers.reduce((t, c) => t + Number(c.pieces), 0)
  if (!(total > 0)) return 0
  let given = 0
  let added = 0
  for (const [k, c] of carriers.entries()) {
    const share = k === carriers.length - 1 ? round2(amount - given) : round2((amount * Number(c.pieces)) / total)
    given = round2(given + share)
    // The share is this row's amount (it is never billed: its quantity is nothing; the lump is billed once).
    await tx.jobWorkCharge.update({ where: { id: c.id }, data: { amount: share } })
    added = round2(added + (await addLateValue(tx, c.id, `${lump.order.orderNumber}: lump sum spread — its share goes into what is still in stock`)))
  }
  await tx.jobWorkCharge.update({ where: { id: lump.id }, data: { valueAdded: added } })
  return added
}

/**
 * What is still out on an order's challans, what of it waits for inspection,
 * and what inspection held for rework that has not gone back yet.
 */
async function openOn(tx: Tx, orderId: string) {
  const challans = await tx.jobWorkChallan.findMany({ where: { orderId, status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] } }, select: { id: true } })
  let out = 0
  for (const c of challans) out += (await stillOut(tx, c.id)).reduce((t, o) => t + Math.max(0, o.outstanding), 0)
  const toInspect = await tx.jobWorkReturnLine.count({ where: { inspectionStatus: 'TO_INSPECT', orderLine: { orderId }, jobWorkReturn: { cancelledAt: null } } })
  let reworkHeld = 0
  const anyRework = await tx.jobWorkInspectionLine.findFirst({ where: { reworkQty: { gt: 0 }, inspection: { cancelledAt: null }, returnLine: { orderLine: { orderId }, jobWorkReturn: { cancelledAt: null } } }, select: { returnLine: { select: { jobWorkReturn: { select: { jobWorkerId: true } } } } } })
  if (anyRework) {
    const { reworkHeld: heldList } = await import('./inspect.service')
    reworkHeld = round3((await heldList(tx, { jobWorkerId: anyRework.returnLine.jobWorkReturn.jobWorkerId })).filter((h) => h.order?.id === orderId).reduce((t, h) => t + h.held, 0))
  }
  return { out: round3(out), toInspect, reworkHeld }
}

/**
 * A lump-sum order charges once, when nothing is out, nothing waits for
 * inspection and nothing is held for rework (R30), and the lump is spread over
 * its pieces as a late rate is.
 */
export async function chargeLumpSumIfDone(tx: Tx, orderId: string) {
  const o = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { id: true, rateBasis: true, rate: true, vendorId: true, source: true, lines: { select: { id: true }, take: 1 } } })
  if (!o || o.rateBasis !== 'LUMP_SUM' || o.source !== 'STORE') return null
  if (await tx.jobWorkCharge.findFirst({ where: { orderId, source: 'LUMP_SUM' }, select: { id: true } })) return null
  const sent = await tx.jobWorkChallan.count({ where: { orderId, status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] } } })
  if (!sent) return null
  const open = await openOn(tx, orderId)
  if (open.out > 0 || open.toInspect > 0 || open.reworkHeld > 0) return null
  const lump = await tx.jobWorkCharge.create({
    data: {
      orderId,
      orderLineId: o.lines[0]?.id ?? null,
      jobWorkerId: o.vendorId,
      source: 'LUMP_SUM',
      pieces: 1,
      qty: 1,
      basis: 'LUMP_SUM',
      rate: o.rate,
      amount: o.rate == null ? null : round2(Number(o.rate)),
      valueAdded: 0,
    },
  })
  // Spread over the pieces as a late rate is: what is still in stock takes its share (owner, 12 Dec 2026).
  if (o.rate != null) await spreadLumpSum(tx, lump.id)
  return lump
}

/**
 * A lump-sum order that is no longer done — a receipt or an inspection undone,
 * goods out again — loses its lump: it is charged again when the order is done
 * again. Its pieces' shares go back to nothing; value already put into stock
 * stays there, and the next spread adds only what is above it. Refused once
 * the lump is billed; a waived lump stays waived.
 */
export async function undoLumpSumIfReopened(tx: Tx, orderId: string) {
  const lump = await tx.jobWorkCharge.findFirst({
    where: { orderId, source: 'LUMP_SUM', waived: false },
    select: { id: true, order: { select: { orderNumber: true } }, billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { purchaseInvoice: { select: { billNumber: true, supplierInvoiceNo: true } } }, take: 1 } },
  })
  if (!lump) return false
  const open = await openOn(tx, orderId)
  if (!(open.out > 0 || open.toInspect > 0 || open.reworkHeld > 0)) return false
  const bill = lump.billings[0]?.purchaseInvoice
  if (bill) {
    throw new AppError(
      `The lump sum on ${lump.order.orderNumber} is billed on ${bill.billNumber}${bill.supplierInvoiceNo ? ` (their ${bill.supplierInvoiceNo})` : ''}, and this would open the order again. Cancel that bill first.`,
      409,
      'LUMP_SUM_BILLED',
    )
  }
  await tx.jobWorkCharge.updateMany({ where: { orderId, basis: 'LUMP_SUM', source: { not: 'LUMP_SUM' } }, data: { amount: 0 } })
  await dropCharges(tx, { id: lump.id })
  return true
}

/**
 * Close the order (R38): nothing still out (write it off as lost first —
 * close by hand), nothing waiting for inspection or held for rework, every
 * charge billed or waived, every proposal decided. Short-closed when less went out than
 * planned or anything was written off as lost; closed otherwise.
 */
export async function closeOrder(tx: Tx, orderId: string, userId: string) {
  await lockChallans(tx, (await tx.jobWorkChallan.findMany({ where: { orderId }, select: { id: true } })).map((c) => c.id))
  await lockRow(tx, 'jobWorkOrder', orderId)
  const o = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { id: true, orderNumber: true, status: true, source: true } })
  if (!o) throw new AppError('That order does not exist', 404, 'NOT_FOUND')
  if (o.source !== 'STORE') throw new AppError(`${o.orderNumber} is a production floor order: it closes with its MO step.`, 400, 'FLOOR_ORDER')
  if (!['RELEASED', 'IN_PROGRESS', 'COMPLETED', 'OPEN'].includes(o.status)) throw new AppError(`${o.orderNumber} is ${o.status.toLowerCase().replace('_', ' ')}.`, 409, 'NOT_OPEN')
  const open = await openOn(tx, orderId)
  if (open.out > 0) throw new AppError(`${open.out} is still out at the job worker on ${o.orderNumber}. Receive it, or close its challan by hand (written off as lost), first.`, 409, 'STILL_OUT')
  if (open.toInspect > 0) throw new AppError(`${open.toInspect} ${open.toInspect === 1 ? 'line waits' : 'lines wait'} for inspection on ${o.orderNumber}. Inspect first.`, 409, 'TO_INSPECT')
  if (open.reworkHeld > 0) throw new AppError(`${open.reworkHeld} held for rework on ${o.orderNumber} ${open.reworkHeld === 1 ? 'has' : 'have'} not gone back to the job worker. Send ${open.reworkHeld === 1 ? 'it' : 'them'} back for rework first.`, 409, 'REWORK_HELD')
  await chargeLumpSumIfDone(tx, orderId)
  const charges = await tx.jobWorkCharge.findMany({ where: { orderId, waived: false }, select: { id: true, qty: true, rate: true } })
  const billed = await unbilledOf(tx, charges.map((c) => c.id))
  const unbilled = charges.filter((c) => Number(c.qty) - (billed.get(c.id) ?? 0) > 0.0005)
  if (unbilled.length) {
    throw new AppError(
      `${unbilled.length} ${unbilled.length === 1 ? 'charge' : 'charges'} on ${o.orderNumber} ${unbilled.length === 1 ? 'is' : 'are'} not billed${unbilled.some((c) => c.rate == null) ? ' (some wait for a rate)' : ''}. Book the job worker's bill, or waive what will not be billed, first.`,
      409,
      'UNBILLED',
    )
  }
  const openProposals = await tx.jobWorkProposal.count({ where: { orderId, status: 'OPEN' } })
  if (openProposals) throw new AppError(`${openProposals} ${openProposals === 1 ? 'item waits' : 'items wait'} on the Settle list for ${o.orderNumber}: raise a debit note or dismiss ${openProposals === 1 ? 'it' : 'them'} first.`, 409, 'PROPOSALS_OPEN')
  const lines = await tx.jobWorkOrderLine.findMany({ where: { orderId }, select: { id: true, plannedQty: true } })
  const { sentByLine } = await import('./order.service')
  const sent = await sentByLine(tx, [orderId])
  const lost = await tx.jobWorkReturnLine.count({ where: { orderLine: { orderId }, lostQty: { gt: 0 }, jobWorkReturn: { cancelledAt: null } } })
  const short = lost > 0 || lines.some((l) => (sent.get(l.id) ?? 0) < Number(l.plannedQty) - 0.0005)
  await tx.jobWorkOrder.update({ where: { id: orderId }, data: { status: short ? 'SHORT_CLOSED' : 'CLOSED', closedAt: new Date() } })
  void userId
  return { orderNumber: o.orderNumber, status: short ? 'SHORT_CLOSED' : 'CLOSED' }
}

/** What the Settle list shows: proposals, and charges with what is unbilled (R37, R45). */
export async function settleView(db: Tx, q: { orderId?: string; jobWorkerId?: string; openOnly?: boolean }) {
  const where = { ...(q.orderId ? { orderId: q.orderId } : {}), ...(q.jobWorkerId ? { jobWorkerId: q.jobWorkerId } : {}) }
  const [proposals, charges] = await Promise.all([
    db.jobWorkProposal.findMany({
      where: { ...where, ...(q.openOnly ? { status: 'OPEN' as const } : {}) },
      orderBy: { createdAt: 'desc' },
      select: {
        ...proposalSelect,
        // For the Settle screen only: each quantity's unit, and what an excess loss is measured against.
        order: { select: { orderNumber: true, lossNormPct: true, operation: { select: { name: true } } } },
        item: { select: { name: true, hsnCode: true, uom: { select: { symbol: true } } } },
        returnLine: {
          select: {
            ...proposalSelect.returnLine.select,
            wastedQty: true,
            excessLossQty: true,
            item: { select: { name: true, hsnCode: true, uom: { select: { symbol: true } } } },
            challanLine: { select: { ...proposalSelect.returnLine.select.challanLine.select, item: { select: { name: true, hsnCode: true, uom: { select: { symbol: true } } } } } },
          },
        },
        createdAt: true,
        dismissReason: true,
        decidedAt: true,
        decidedBy: { select: { name: true } },
        note: { select: { id: true, noteNumber: true, status: true } },
        warehouse: { select: { name: true } },
      },
    }),
    db.jobWorkCharge.findMany({
      where: { ...where, ...(q.openOnly ? { waived: false } : {}) },
      orderBy: { chargeDate: 'desc' },
      select: {
        id: true,
        source: true,
        chargeDate: true,
        pieces: true,
        qty: true,
        basis: true,
        rate: true,
        amount: true,
        valueAdded: true,
        grade: true,
        waived: true,
        waiveReason: true,
        orderId: true,
        jobWorker: { select: { id: true, name: true } },
        order: { select: { orderNumber: true, operation: { select: { name: true } } } },
        warehouse: { select: { name: true } },
        returnLine: { select: { item: { select: { code: true, name: true, uom: { select: { symbol: true } } } }, jobWorkReturn: { select: { returnNumber: true, receiveNumber: true } } } },
        wipEvent: { select: { theirChallanNo: true } },
        piecesLine: { select: { moLine: { select: { color: true, style: { select: { code: true } } } }, size: { select: { code: true } }, jobWorkReturn: { select: { returnNumber: true, receiveNumber: true } } } },
        inspectionLine: { select: { inspection: { select: { inspectionNumber: true } } } },
        billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { qty: true, rate: true, amount: true, reason: true, purchaseInvoice: { select: { id: true, billNumber: true, supplierInvoiceNo: true } } } },
      },
    }),
  ])
  return {
    proposals: proposals.map((p) => ({
      id: p.id,
      kind: p.kind,
      status: p.status,
      qty: Number(p.qty),
      valuePerUnit: Number(p.valuePerUnit),
      amount: Number(p.amount),
      orderId: p.orderId,
      orderNumber: p.order.orderNumber,
      process: p.order.operation?.name ?? null,
      jobWorker: { id: p.jobWorkerId, name: p.jobWorker.name },
      reason: p.reason?.name ?? null,
      item: p.returnLine
        ? p.kind === 'LOST' || p.kind === 'EXCESS_LOSS'
          ? p.returnLine.challanLine.item.name
          : p.returnLine.item.name
        : p.piecesLine
          ? `${p.piecesLine.moLine.style.code} ${p.piecesLine.moLine.color}${p.piecesLine.size ? ` size ${p.piecesLine.size.code}` : ''}`
          : (p.item?.name ?? null),
      unit: (p.returnLine ? (p.kind === 'LOST' || p.kind === 'EXCESS_LOSS' ? p.returnLine.challanLine.item.uom?.symbol : p.returnLine.item.uom?.symbol) : p.piecesLine ? 'pcs' : p.item?.uom?.symbol) ?? null,
      // Excess loss, explained: wasted at the job worker, of which the order allowed this much (its loss %).
      loss:
        p.kind === 'EXCESS_LOSS' && p.returnLine
          ? { wasted: Number(p.returnLine.wastedQty), allowed: round3(Number(p.returnLine.wastedQty) - Number(p.returnLine.excessLossQty)), pct: Number(p.order.lossNormPct) }
          : null,
      receipt:
        p.returnLine?.jobWorkReturn.returnNumber ??
        (p.piecesLine ? (p.piecesLine.jobWorkReturn.receiveNumber ?? p.piecesLine.jobWorkReturn.returnNumber) : null) ??
        (p.wipEvent ? `Floor return${p.wipEvent.theirChallanNo ? ` (their ${p.wipEvent.theirChallanNo})` : ''}` : null),
      challan: p.returnLine?.jobWorkReturn.challan.challanNumber ?? p.piecesLine?.jobWorkReturn.challan.challanNumber ?? null,
      store: p.warehouse?.name ?? null,
      note: p.note,
      dismissReason: p.dismissReason,
      decidedBy: p.decidedBy?.name ?? null,
      decidedAt: p.decidedAt,
      createdAt: p.createdAt,
    })),
    charges: charges.map((c) => {
      const billedQty = round3(c.billings.reduce((t, b) => t + Number(b.qty), 0))
      const unbilledQty = c.waived ? 0 : round3(Math.max(0, Number(c.qty) - billedQty))
      return {
        id: c.id,
        source: c.source,
        chargeDate: c.chargeDate,
        orderId: c.orderId,
        orderNumber: c.order.orderNumber,
        process: c.order.operation?.name ?? null,
        jobWorker: c.jobWorker,
        item: c.returnLine?.item ?? (c.piecesLine ? { code: c.piecesLine.moLine.style.code, name: `${c.piecesLine.moLine.style.code} ${c.piecesLine.moLine.color}${c.piecesLine.size ? ` size ${c.piecesLine.size.code}` : ''}`, uom: { symbol: 'pcs' } } : null),
        receipt:
          c.returnLine?.jobWorkReturn.receiveNumber ??
          c.returnLine?.jobWorkReturn.returnNumber ??
          (c.piecesLine ? (c.piecesLine.jobWorkReturn.receiveNumber ?? c.piecesLine.jobWorkReturn.returnNumber) : null) ??
          (c.wipEvent ? `Floor return${c.wipEvent.theirChallanNo ? ` (their ${c.wipEvent.theirChallanNo})` : ''}` : null),
        inspection: c.inspectionLine?.inspection.inspectionNumber ?? null,
        pieces: Number(c.pieces),
        qty: Number(c.qty),
        basis: c.basis,
        rate: c.rate == null ? null : Number(c.rate),
        amount: c.amount == null ? null : Number(c.amount),
        valueAdded: Number(c.valueAdded),
        store: c.warehouse?.name ?? null,
        grade: c.grade,
        waived: c.waived,
        waiveReason: c.waiveReason,
        billedQty,
        unbilledQty,
        unbilledAmount: c.rate == null ? null : round2(unbilledQty * Number(c.rate)),
        bills: c.billings.map((b) => ({ ...b.purchaseInvoice, qty: Number(b.qty), rate: Number(b.rate), amount: Number(b.amount), reason: b.reason })),
      }
    }),
  }
}
