import type { JobWorkOrderStatus, Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { nextDocumentNumber } from '../../lib/docNumber'
import { lockRow } from '../../lib/lockRow'
import { lockChallans } from './locks'
import { getNumericPreference } from '../../lib/preferences'
import { lineForColour } from '../../lib/bomColours'
import { isFabricCategory } from '../../lib/fabric'
import { assertQtyFitsUnits, placesOfItems } from '../unitQuantity.service'
import { assertOwnersFitOrder } from '../ownership.service'
import { rateWords, resolveRate, type RateCardLine } from './rates'
import { wastageFor } from './wastage'

/**
 * The job work order made from a store (docs/15, Phase 1): the agreement the
 * challans go out on — job worker, process, rate, what goes, what comes back,
 * by when. The floor's own orders (source FLOOR) are made and kept by
 * floor.service; everything here refuses them.
 *
 * Statuses as built in Phase 1 (the rest follow the challans and receipts):
 *   new → DRAFT              Save draft
 *   new → RELEASED           Save and release (also Quick order on Send out, Phase 2)
 *   DRAFT → RELEASED         Release
 *   DRAFT → CANCELLED        Cancel, with a reason
 *   RELEASED → CANCELLED     Cancel, while nothing has been sent on it (R7)
 */

type Tx = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000
const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000

export const STATUS_WORDS: Record<JobWorkOrderStatus, string> = {
  DRAFT: 'a draft',
  RELEASED: 'released',
  IN_PROGRESS: 'in progress',
  OPEN: 'in progress',
  COMPLETED: 'completed',
  SHORT_CLOSED: 'short-closed',
  CLOSED: 'closed',
  CANCELLED: 'cancelled',
}

// ── What the screens send ────────────────────────────────────────────────────

const id = (what: string) => z.string({ required_error: `Pick ${what}` }).min(1, `Pick ${what}`)
const qty = z.number({ invalid_type_error: 'Quantity has to be a number' }).positive('A quantity is more than zero').max(9_999_999, 'That quantity looks like a typo')

const orderLineSchema = z
  .object({
    inputItemId: id('what goes out'),
    inputSizeId: z.string().min(1).optional().nullable(),
    ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).default('OWNED'),
    ownerCustomerId: z.string().min(1).optional().nullable(),
    plannedQty: qty,
    /** Only when the process converts: what comes back. The same item otherwise. */
    outputItemId: z.string().min(1).optional().nullable(),
    outputSizeId: z.string().min(1).optional().nullable(),
    /** Output per one unit of input, when it converts. Left out: from the MO's BOM. */
    yieldPerInput: z.number().positive('A yield is more than zero').max(100_000, 'That yield looks like a typo').optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .refine((l) => l.ownership !== 'CUSTOMER_OWNED' || !!l.ownerCustomerId, { message: "Say whose material it is", path: ['ownerCustomerId'] })

/** One row of what must come back (Part A, 2 Jan 2027): an item (a piece, a garment, processed fabric), its colour and size, how many; a fabric process's rolls. */
const outputIn = z.object({
  itemId: z.string().min(1).optional().nullable(),
  moLineId: z.string().min(1).optional().nullable(),
  color: z.string().trim().max(60).optional().nullable(),
  sizeId: z.string().min(1).optional().nullable(),
  qty,
  rolls: z.number().int('Rolls are whole').positive('Rolls are more than none').max(9999).optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
})

export const JOB_WORK_TYPES = ['COMPLETE_GARMENT', 'CUTTING', 'STITCHING', 'PIECE_PROCESS', 'FABRIC_PROCESS'] as const

const orderFields = z.object({
  jobWorkerId: id('the job worker'),
  /** What kind of job work it is (Part A): picked, and with what must come back, before the order is confirmed. */
  workType: z.enum(JOB_WORK_TYPES).optional().nullable(),
  outputs: z.array(outputIn).max(200).optional(),
  operationId: id('the process'),
  /** What it is for: an MO, a sales order, or neither (stock). */
  moId: z.string().min(1).optional().nullable(),
  soId: z.string().min(1).optional().nullable(),
  /** Left out: the process's own. */
  mode: z.enum(['SAME_ITEM', 'CONVERTS']).optional(),
  orderDate: z.coerce.date().optional(),
  /** "Due back". Left out: today + the rate card's turnaround, when it has one. */
  expectedBy: z.coerce.date().optional().nullable(),
  /** Left out: the rate card's, else the process's, else the setting. */
  lossNormPct: z.number().min(0, 'A loss norm cannot be below 0%').max(100, 'A loss norm cannot be above 100%').optional(),
  inspectionRequired: z.boolean().optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z.array(orderLineSchema).min(1, 'Add what goes out').max(50, 'Keep an order to 50 lines'),
})

export const createJobWorkOrderSchema = orderFields.extend({
  /** Save and release in one step. */
  release: z.boolean().optional(),
  requestId: z.string().optional(),
})
export const editJobWorkOrderSchema = orderFields

export const amendJobWorkOrderSchema = z.object({
  /** New planned quantities, by line. */
  lines: z.array(z.object({ id: id('the line'), plannedQty: qty })).max(50).optional(),
  expectedBy: z.coerce.date().optional().nullable(),
  /** A new rate: someone with purchase approval, not the person who made the order (R3). */
  rate: z.number({ invalid_type_error: 'The rate has to be a number' }).positive('A rate is more than zero').max(999_999, 'That rate looks like a typo').optional(),
  rateReason: z.string().trim().max(300).optional(),
  /** Fixed once released (R4): accepted on a draft only. */
  lossNormPct: z.number().min(0).max(100).optional(),
  inspectionRequired: z.boolean().optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
})

export const cancelJobWorkOrderSchema = z.object({
  reason: z.string().trim().min(5, 'Say why the order is cancelled — one line is enough').max(500),
})

type OrderInput = z.infer<typeof orderFields>

// ── Reading an order ─────────────────────────────────────────────────────────

const item = { select: { id: true, code: true, name: true, color: true, uom: { select: { symbol: true } } } } as const
const size = { select: { id: true, code: true } } as const

export const orderInclude = {
  vendor: { select: { id: true, code: true, name: true } },
  operation: { select: { id: true, code: true, name: true } },
  mo: { select: { id: true, moNumber: true } },
  so: { select: { id: true, soNumber: true, customer: { select: { name: true } } } },
  createdBy: { select: { id: true, name: true } },
  releasedBy: { select: { name: true } },
  cancelledBy: { select: { name: true } },
  closedBy: { select: { name: true } },
  // A Production Floor order (Phase 5, R58): its step, and a job card it went out on, for the link to the floor.
  step: { select: { id: true, name: true } },
  transfers: { where: { status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'asc' }, take: 1, select: { jobCardId: true } },
  lines: {
    orderBy: { lineNo: 'asc' },
    include: {
      inputItem: item,
      inputSize: size,
      outputItem: item,
      outputSize: size,
      ownerCustomer: { select: { id: true, name: true } },
      // The last change to its wastage allowed (Part A, 2 Jan 2027): who, when, from what, and why.
      wastageChanges: { orderBy: { changedAt: 'desc' }, take: 1, select: { oldPct: true, newPct: true, reason: true, changedAt: true, changedBy: { select: { name: true } } } },
    },
  },
  // What must come back (Part A): by MO line colour and size, or an item; a roll sent; the bundles it is.
  outputs: {
    orderBy: { lineNo: 'asc' },
    select: {
      id: true,
      lineNo: true,
      qty: true,
      color: true,
      rolls: true,
      notes: true,
      receivedBefore: true,
      item,
      size,
      moLine: { select: { id: true, color: true, style: { select: { code: true, name: true } } } },
      package: { select: { id: true, code: true } },
      bundles: { select: { pieces: true, bundle: { select: { id: true, code: true, bundleNo: true } } } },
    },
  },
} satisfies Prisma.JobWorkOrderInclude

export type LoadedOrder = Prisma.JobWorkOrderGetPayload<{ include: typeof orderInclude }>

/**
 * An order as the screens get it. Money goes only to those who may see it:
 * the rate, and the words naming it, are null — never zero — for anyone else.
 */
export function shapeOrder(o: LoadedOrder, seesMoney: boolean, sent: Map<string, number> = new Map()) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    source: o.source,
    status: o.status,
    jobWorker: o.vendor,
    process: o.operation,
    mode: o.mode,
    mo: o.mo,
    /** Made from an MO's Job Work Out request (Part 3): one outside process, or the complete outsource. */
    moScope: o.moScope,
    /** What kind of job work it is (Part A); null on an order from before, until someone fills it in. */
    workType: o.workType,
    /** What must come back (Part A). */
    outputs: o.outputs.map((x) => ({
      id: x.id,
      lineNo: x.lineNo,
      qty: Number(x.qty),
      color: x.color ?? x.moLine?.color ?? null,
      style: x.moLine?.style ?? null,
      item: x.item,
      size: x.size,
      moLineId: x.moLine?.id ?? null,
      roll: x.package,
      rolls: x.rolls,
      bundles: x.bundles.map((b) => ({ id: b.bundle.id, code: b.bundle.code, pieces: b.pieces })),
      notes: x.notes,
      /** Came back the old way before the order was filled in (Part F): lowers Still due only. */
      receivedBefore: Number(x.receivedBefore),
      stillDue: Math.max(0, round3(Number(x.qty) - Number(x.receivedBefore))),
    })),
    /** An old order filled in (Part F): when and by whom; and when it came back the old way since. */
    filledInAt: o.filledInAt,
    piecesRecheckAt: o.piecesRecheckAt,
    step: o.step,
    /** The floor's own (R58): its actions are on the MO stage's sheet, on the Production Floor. */
    floorLink:
      o.source === 'FLOOR' && o.step
        ? `/production/floor?view=stages${o.operation ? `&op=${o.operation.id}` : ''}${o.transfers[0]?.jobCardId ? `&card=${o.transfers[0].jobCardId}&step=${o.step.id}` : ''}`
        : null,
    so: o.so ? { id: o.so.id, soNumber: o.so.soNumber, customer: o.so.customer.name } : null,
    rate: seesMoney && o.rate != null ? Number(o.rate) : null,
    rateBasis: o.rateBasis,
    rateSource: seesMoney ? o.rateSource : null,
    /** No rate found: billing waits until one is set (§8.1, decision 5). */
    needsRate: o.rate == null,
    /** Set by hand (an approved change), not from the card or the process. */
    rateByHand: o.rateByHand,
    lossNormPct: Number(o.lossNormPct),
    inspectionRequired: o.inspectionRequired,
    expectedBy: o.expectedBy,
    notes: o.notes,
    isLegacy: o.isLegacy,
    createdAt: o.createdAt,
    createdBy: o.createdBy,
    releasedAt: o.releasedAt,
    releasedBy: o.releasedBy?.name ?? null,
    cancelledAt: o.cancelledAt,
    cancelledBy: o.cancelledBy?.name ?? null,
    cancelReason: o.cancelReason,
    closedAt: o.closedAt,
    lines: o.lines.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      inputItem: l.inputItem,
      inputSize: l.inputSize,
      ownership: l.ownership,
      ownerCustomer: l.ownerCustomer,
      plannedQty: Number(l.plannedQty),
      /** On challans not cancelled (R17 "Sent"), and what the order still plans to send. */
      sentQty: sent.get(l.id) ?? 0,
      toSendQty: Math.max(0, round3(Number(l.plannedQty) - (sent.get(l.id) ?? 0))),
      outputItem: l.outputItem,
      outputSize: l.outputSize,
      yieldPerInput: Number(l.yieldPerInput),
      expectedOutputQty: Number(l.expectedOutputQty),
      notes: l.notes,
      /** Wastage allowed at settle, % of what the pieces used (Part A), and its last change. */
      allowedWastagePct: Number(l.allowedWastagePct),
      lastWastageChange: l.wastageChanges[0]
        ? { oldPct: Number(l.wastageChanges[0].oldPct), newPct: Number(l.wastageChanges[0].newPct), reason: l.wastageChanges[0].reason, at: l.wastageChanges[0].changedAt, by: l.wastageChanges[0].changedBy.name }
        : null,
    })),
  }
}

/** Settled: closed or cancelled. A material's wastage allowed no longer changes then (owner, 2 Jan 2027). */
const SETTLED: JobWorkOrderStatus[] = ['CLOSED', 'SHORT_CLOSED', 'CANCELLED']

export const changeWastageSchema = z.object({
  pct: z.number({ invalid_type_error: 'The wastage has to be a number' }).min(0, 'Wastage cannot be below 0').max(100, 'Wastage is at most 100%'),
  reason: z.string().trim().min(5, 'Say why the wastage changes — one line is enough').max(300),
})

/**
 * A material's wastage allowed changed (owner, 2 Jan 2027): only by someone who may approve purchases, never once the
 * order is settled, with the old and new figures, who, when and why kept.
 */
export async function changeWastage(tx: Tx, orderId: string, lineId: string, data: z.infer<typeof changeWastageSchema>, user: { id: string; mayApprove: boolean }) {
  if (!user.mayApprove) throw new AppError('Only someone who may approve purchases changes the wastage allowed.', 403, 'WASTAGE_NEEDS_APPROVER')
  await lockRow(tx, 'jobWorkOrder', orderId)
  const line = await tx.jobWorkOrderLine.findFirst({
    where: { id: lineId, orderId },
    select: { id: true, allowedWastagePct: true, inputItem: { select: { name: true } }, order: { select: { orderNumber: true, status: true } } },
  })
  if (!line) throw new AppError('That line is not on this order.', 404, 'NOT_FOUND')
  if (SETTLED.includes(line.order.status)) throw new AppError(`${line.order.orderNumber} is ${STATUS_WORDS[line.order.status]}: its wastage can no longer change.`, 409, 'SETTLED')
  const oldPct = Number(line.allowedWastagePct)
  const newPct = Math.round(data.pct * 100) / 100
  if (Math.abs(oldPct - newPct) < 0.005) throw new AppError(`${line.inputItem.name.trim()} already allows ${newPct}%.`, 400, 'NO_CHANGE')
  await tx.jobWorkOrderLine.update({ where: { id: line.id }, data: { allowedWastagePct: newPct } })
  await tx.jobWorkWastageChange.create({ data: { orderLineId: line.id, oldPct, newPct, reason: data.reason, changedById: user.id } })
  return { orderNumber: line.order.orderNumber, item: line.inputItem.name.trim(), oldPct, newPct }
}

export const loadOrder = (db: Tx, orderId: string) => db.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId }, include: orderInclude })

// ── What has gone out on an order ────────────────────────────────────────────

/**
 * How much of each order line has been sent (R17 "Sent", fresh goods): its
 * lines on every challan not cancelled — one still waiting for a manager to
 * approve its value counts too, as its goods are spoken for. Rework rounds
 * (Phase 3) are left out: they send back what already went once.
 */
export async function sentByLine(db: Tx, orderIds: string[]): Promise<Map<string, number>> {
  const rows = await db.jobWorkChallanLine.findMany({
    where: { orderLine: { orderId: { in: orderIds } }, reworkRound: 0, challan: { status: { not: 'CANCELLED' } } },
    select: { orderLineId: true, qty: true },
  })
  const out = new Map<string, number>()
  for (const r of rows) out.set(r.orderLineId!, round3((out.get(r.orderLineId!) ?? 0) + Number(r.qty)))
  return out
}

// ── Checks shared by create, edit and release ───────────────────────────────

export async function jobWorkerOf(tx: Tx, jobWorkerId: string) {
  const s = await tx.supplier.findUnique({ where: { id: jobWorkerId }, select: { id: true, name: true, isActive: true, isJobWorker: true } })
  if (!s) throw new AppError('That job worker does not exist', 404, 'NOT_FOUND')
  if (!s.isJobWorker) {
    throw new AppError(`${s.name} is not marked as a job worker. Switch on "Job worker" for them in Masters → Suppliers first.`, 400, 'NOT_JOB_WORKER')
  }
  if (!s.isActive) throw new AppError(`${s.name} is switched off. Reactivate them in Masters → Suppliers, or pick another job worker.`, 400, 'INACTIVE')
  return s
}

async function processOf(tx: Tx, operationId: string) {
  const p = await tx.operation.findUnique({
    where: { id: operationId },
    select: { id: true, name: true, isActive: true, jobWorkRate: true, jobWorkMode: true, defaultRateBasis: true, defaultLossNormPct: true, inspectionRequired: true },
  })
  if (!p) throw new AppError('That process does not exist', 404, 'NOT_FOUND')
  if (!p.isActive) throw new AppError(`${p.name} is switched off. Reactivate it in Masters → Processes first.`, 400, 'INACTIVE')
  return p
}

/** The MO or SO it is for: open, and the two the same order when both are named. */
async function orderFor(tx: Tx, data: { moId?: string | null; soId?: string | null }) {
  let soId = data.soId ?? null
  let styleIds: string[] = []
  if (data.moId) {
    const mo = await tx.manufacturingOrder.findUnique({
      where: { id: data.moId },
      select: { id: true, moNumber: true, status: true, soId: true, heldAt: true, holdReason: true, deletedAt: true, cancelledFromStatus: true, lines: { select: { styleId: true } } },
    })
    if (!mo || mo.deletedAt) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
    if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') {
      throw new AppError(`${mo.moNumber} is ${mo.cancelledFromStatus ? 'cancelled' : mo.status.toLowerCase()}. Job work goes out for an open order.`, 400, 'MO_NOT_OPEN')
    }
    if (mo.heldAt) throw new AppError(`${mo.moNumber} is on hold${mo.holdReason ? ` (${mo.holdReason})` : ''}. Resume it before sending its work out.`, 409, 'MO_ON_HOLD')
    if (soId && mo.soId && soId !== mo.soId) throw new AppError(`${mo.moNumber} is for another sales order. Pick one or the other.`, 400, 'WRONG_ORDER')
    soId = mo.soId ?? soId
    styleIds = [...new Set(mo.lines.map((l) => l.styleId))]
  }
  if (soId) {
    const so = await tx.salesOrder.findUnique({ where: { id: soId }, select: { soNumber: true, status: true } })
    if (!so) throw new AppError('That sales order does not exist', 404, 'NOT_FOUND')
    if (so.status === 'CANCELLED' || so.status === 'COMPLETED') {
      throw new AppError(`${so.soNumber} is ${so.status.toLowerCase()}. Job work goes out for an open order.`, 400, 'SO_NOT_OPEN')
    }
  }
  return { moId: data.moId ?? null, soId, styleId: styleIds.length === 1 ? styleIds[0] : null }
}

/** Goods going out on an order made earlier: its MO and sales order must still be open, not on hold. */
export async function assertOrderTargetOpen(tx: Tx, o: { moId: string | null; soId: string | null }) {
  if (o.moId || o.soId) await orderFor(tx, o)
}

/** An item's category and every one above it, for rate-card lines by category. */
async function categoriesOf(tx: Tx, categoryId: string | null) {
  const ids: string[] = []
  for (let at = categoryId, depth = 0; at && depth < 6; depth++) {
    ids.push(at)
    at = (await tx.itemCategory.findUnique({ where: { id: at }, select: { parentId: true } }))?.parentId ?? null
  }
  return ids
}

/**
 * The rate a new order takes (spec §6.7, R2): from the rate card, else the
 * process. Categories count when every line's item sits under them.
 */
export async function rateFor(tx: Tx, q: { jobWorkerId: string; operationId: string; styleId: string | null; itemIds: string[]; on: Date }) {
  const process = await processOf(tx, q.operationId)
  const items = await tx.item.findMany({ where: { id: { in: q.itemIds } }, select: { categoryId: true } })
  const chains = await Promise.all(items.map((i) => categoriesOf(tx, i.categoryId)))
  const common = chains.length ? chains.reduce((a, b) => a.filter((c) => b.includes(c))) : []
  const card = await tx.jobWorkRate.findMany({
    where: { operationId: q.operationId, isActive: true },
    include: { jobWorker: { select: { name: true } }, style: { select: { name: true } }, itemCategory: { select: { name: true } } },
  })
  const lines: RateCardLine[] = card.map((c) => ({
    id: c.id,
    jobWorkerId: c.jobWorkerId,
    styleId: c.styleId,
    itemCategoryId: c.itemCategoryId,
    basis: c.basis,
    rate: Number(c.rate),
    lossNormPct: c.lossNormPct == null ? null : Number(c.lossNormPct),
    turnaroundDays: c.turnaroundDays,
    effectiveFrom: c.effectiveFrom,
    effectiveTo: c.effectiveTo,
    isActive: c.isActive,
    jobWorkerName: c.jobWorker?.name ?? null,
    styleName: c.style?.name ?? null,
    categoryName: c.itemCategory?.name ?? null,
  }))
  const resolved = resolveRate(lines, { jobWorkerId: q.jobWorkerId, styleId: q.styleId, categoryIds: common, on: q.on }, {
    name: process.name,
    jobWorkRate: process.jobWorkRate == null ? null : Number(process.jobWorkRate),
    defaultRateBasis: process.defaultRateBasis,
  })
  // Pieces counted whole (embroidery, washing) come back one for one: with no allowance set on the rate
  // card or the process, none is assumed, so a missing piece is shown as excess loss, never absorbed.
  const places = await placesOfItems(tx, q.itemIds)
  const allPieces = q.itemIds.length > 0 && q.itemIds.every((id) => (places.get(id)?.places ?? 3) === 0)
  const lossNormPct =
    resolved.lossNormPct ?? (process.defaultLossNormPct != null ? Number(process.defaultLossNormPct) : allPieces ? 0 : await getNumericPreference('jobWorkLossNormPct', 1))
  return { process, resolved, lossNormPct }
}

/**
 * Output per one unit of input, from the MO's BOM (R5): 1 ÷ the input used per
 * piece. Each MO line's own BOM, else the approved BOM of its style and colour.
 * Only when they all agree; otherwise the clerk types it.
 */
async function yieldFromMo(tx: Tx, moId: string, inputItemId: string) {
  const usesOf = { lines: { where: { componentItemId: inputItemId }, select: { effectiveQty: true, colors: true } } } as const
  const lines = await tx.mOLine.findMany({ where: { moId }, select: { styleId: true, color: true, bom: { select: usesOf } } })
  const perPiece = new Set<number>()
  for (const l of lines) {
    const bom =
      l.bom ??
      (await tx.bOM.findFirst({
        where: { styleId: l.styleId, status: 'APPROVED', OR: [{ color: l.color }, { colors: { has: l.color } }, { color: null }] },
        orderBy: [{ color: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
        select: usesOf,
      }))
    // Only a line of this MO line's colour (21 Dec 2026): another colour's fabric is not this colour's input.
    for (const b of bom?.lines ?? []) if (lineForColour(b, l.color) && Number(b.effectiveQty) > 0) perPiece.add(Number(b.effectiveQty))
  }
  return perPiece.size === 1 ? round6(1 / [...perPiece][0]) : null
}

/** The lines as they are kept: checked, with what comes back worked out (R5). */
async function shapeLines(tx: Tx, data: OrderInput, mode: 'SAME_ITEM' | 'CONVERTS', moId: string | null) {
  const itemIds = [...new Set(data.lines.flatMap((l) => [l.inputItemId, l.outputItemId].filter((x): x is string => !!x)))]
  const items = await tx.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, name: true, isActive: true, _count: { select: { variants: true } } } })
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const seen = new Set<string>()
  const out = []
  for (const [i, l] of data.lines.entries()) {
    const input = itemOf.get(l.inputItemId)
    if (!input) throw new AppError(`Line ${i + 1}: that item does not exist`, 404, 'NOT_FOUND')
    if (!input.isActive) throw new AppError(`${input.name} is switched off. Reactivate it in Masters → Items first.`, 400, 'INACTIVE')
    if (input._count.variants > 0) throw new AppError(`${input.name} comes in colours or sizes. Pick the one that goes out.`, 400, 'PICK_A_VARIANT')
    const key = [l.inputItemId, l.inputSizeId ?? '', l.ownership, l.ownerCustomerId ?? ''].join('|')
    if (seen.has(key)) throw new AppError(`${input.name} is on the order twice. Put the whole quantity on one line.`, 400, 'DUPLICATE_LINE')
    seen.add(key)

    let outputItemId = l.inputItemId
    let outputSizeId = l.inputSizeId ?? null
    let yieldPerInput = 1
    if (mode === 'CONVERTS') {
      if (!l.outputItemId) throw new AppError(`${input.name}: say what comes back from it.`, 400, 'NO_OUTPUT')
      const output = itemOf.get(l.outputItemId)
      if (!output) throw new AppError(`Line ${i + 1}: that item does not exist`, 404, 'NOT_FOUND')
      if (output._count.variants > 0) throw new AppError(`${output.name} comes in colours or sizes. Pick the one that comes back.`, 400, 'PICK_A_VARIANT')
      outputItemId = output.id
      outputSizeId = l.outputSizeId ?? null
      const fromBom = l.yieldPerInput ?? (moId ? await yieldFromMo(tx, moId, l.inputItemId) : null)
      if (!fromBom) {
        throw new AppError(
          `${input.name} → ${output.name}: type how many come back from one unit${moId ? ' — the MO\'s BOM does not say' : ''}.`,
          400,
          'NO_YIELD',
        )
      }
      yieldPerInput = round6(fromBom)
    }
    out.push({
      lineNo: i + 1,
      inputItemId: l.inputItemId,
      inputSizeId: l.inputSizeId ?? null,
      ownership: l.ownership,
      ownerCustomerId: l.ownership === 'CUSTOMER_OWNED' ? (l.ownerCustomerId ?? null) : null,
      plannedQty: l.plannedQty,
      outputItemId,
      outputSizeId,
      yieldPerInput,
      expectedOutputQty: round3(l.plannedQty * yieldPerInput),
      notes: l.notes ?? null,
    })
  }
  await assertQtyFitsUnits(tx, [
    ...out.map((l) => ({ itemId: l.inputItemId, qty: l.plannedQty, what: 'Planned' })),
  ])
  return out
}

/**
 * Everything an order's header and lines need, worked out from what was sent. `fromMoPlan`: made by the MO's own Job
 * Work Out (job work design Part 3), which sends the materials of its outside processes from the store — the BOM's
 * fabric and trims, never pieces — so the floor's own sending of pieces is no reason to refuse it.
 */
async function prepare(tx: Tx, data: OrderInput, opts: { fromMoPlan?: boolean } = {}) {
  await jobWorkerOf(tx, data.jobWorkerId)
  const target = await orderFor(tx, data)
  // Pieces of an MO whose route sends this process out from the Production Floor go from there, or
  // the same work would be counted twice (two pending rows, two ITC-04 rows). Its fabric may still go from a store.
  if (target.moId && !opts.fromMoPlan) {
    const stage = await tx.mOStep.findFirst({ where: { moId: target.moId, operationId: data.operationId, execution: 'OUTSOURCED', skippedAt: null }, select: { name: true, mo: { select: { moNumber: true } } } })
    if (stage) {
      const items = await tx.item.findMany({ where: { id: { in: data.lines.map((l) => l.inputItemId) } }, select: { name: true, category: { select: { name: true, parent: { select: { name: true } } } } } })
      const pieces = items.find((i) => !isFabricCategory(i.category))
      if (pieces) throw new AppError(`${stage.mo.moNumber} sends ${stage.name} out from the Production Floor. Send ${pieces.name} from that stage, so the work is counted once.`, 409, 'MO_STAGE_ON_FLOOR')
    }
  }
  // A customer's material goes out only for a job-work order of that customer's (R53).
  await assertOwnersFitOrder(tx, { soId: target.soId, moId: target.moId, doc: 'job work order' }, data.lines.map((l) => ({ itemId: l.inputItemId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId })))
  const on = data.orderDate ?? new Date()
  const { process, resolved, lossNormPct } = await rateFor(tx, {
    jobWorkerId: data.jobWorkerId,
    operationId: data.operationId,
    styleId: target.styleId,
    itemIds: data.lines.map((l) => l.inputItemId),
    on,
  })
  const mode = data.mode ?? process.jobWorkMode
  const lines = await shapeLines(tx, data, mode, target.moId)
  const dueBack =
    data.expectedBy !== undefined
      ? data.expectedBy
      : resolved.turnaroundDays != null
        ? new Date(on.getTime() + resolved.turnaroundDays * 86_400_000)
        : null
  return {
    on,
    header: {
      vendorId: data.jobWorkerId,
      operationId: process.id,
      mode,
      moId: target.moId,
      soId: target.soId,
      rate: resolved.rate,
      rateBasis: resolved.basis,
      rateCardId: resolved.rateCardId,
      rateSource: resolved.source,
      lossNormPct: data.lossNormPct ?? lossNormPct,
      inspectionRequired: data.inspectionRequired ?? process.inspectionRequired,
      expectedBy: dueBack,
      notes: data.notes ?? null,
    },
    lines,
  }
}

/** A store order, locked, for an action that changes it. `floorToo`: a Production Floor order is let through (its rate and due date, Phase 5). */
async function storeOrder(tx: Tx, orderId: string, opts: { floorToo?: boolean } = {}) {
  await lockRow(tx, 'jobWorkOrder', orderId)
  const o = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { id: true, orderNumber: true, source: true, status: true, createdById: true, rate: true, rateBasis: true, moScope: true } })
  if (!o) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  if (o.source !== 'STORE' && !(opts.floorToo && o.source === 'FLOOR')) {
    throw new AppError(`${o.orderNumber} is the Production Floor's. Change it from the MO's stage on the Production Floor.`, 409, 'NOT_STORE_ORDER')
  }
  return o
}

// ── The actions ──────────────────────────────────────────────────────────────

/** Save draft, or Save and release. */
export async function createOrder(tx: Tx, data: z.infer<typeof createJobWorkOrderSchema>, userId: string, opts: { fromMoPlan?: boolean } = {}) {
  const { on, header, lines } = await prepare(tx, data, opts)
  const release = data.release === true
  const order = await tx.jobWorkOrder.create({
    data: {
      ...header,
      orderNumber: await nextDocumentNumber(tx, 'JWO', on),
      source: 'STORE',
      status: release ? 'RELEASED' : 'DRAFT',
      createdById: userId,
      ...(release ? { releasedAt: new Date(), releasedById: userId } : {}),
      lines: { create: lines },
    },
  })
  // Part A (owner, 2 Jan 2027): an order the hub makes says its type, what must come back, and each material's
  // wastage allowed (from Settings, copied now). An MO's request sets its own (moJobWorkOut.service).
  if (!opts.fromMoPlan) {
    await saveTypeAndOutputs(tx, order.id, data)
    await defaultWastage(tx, order.id, data.moId ?? null, data.workType ?? null)
    if (release) await assertReadyToConfirm(tx, order.id)
  }
  return loadOrder(tx, order.id)
}

/** What kind of job work it is and what must come back, as the form sends them (left out: as it is). */
async function saveTypeAndOutputs(tx: Tx, orderId: string, data: { workType?: string | null; outputs?: Array<z.infer<typeof outputIn>> }) {
  if (data.workType !== undefined) await tx.jobWorkOrder.update({ where: { id: orderId }, data: { workType: (data.workType as (typeof JOB_WORK_TYPES)[number] | null) ?? null } })
  if (!data.outputs) return
  await tx.jobWorkOrderOutput.deleteMany({ where: { orderId } })
  let no = 0
  for (const r of data.outputs) {
    if (!r.itemId && !r.moLineId) throw new AppError('Each row of What must come back names the item (or the MO line) it is.', 400, 'OUTPUT_NEEDS_ITEM')
    await tx.jobWorkOrderOutput.create({
      data: { orderId, lineNo: ++no, itemId: r.itemId ?? null, moLineId: r.moLineId ?? null, color: r.color?.trim() || null, sizeId: r.sizeId ?? null, qty: r.qty, rolls: r.rolls ?? null, notes: r.notes ?? null },
    })
  }
}

/** Each material's wastage allowed, as a new order's lines start (Settings, copied now; 0 where the BOM line has waste). */
async function defaultWastage(tx: Tx, orderId: string, moId: string | null, workType: string | null) {
  for (const l of await tx.jobWorkOrderLine.findMany({ where: { orderId }, select: { id: true, inputItemId: true } })) {
    await tx.jobWorkOrderLine.update({ where: { id: l.id }, data: { allowedWastagePct: await wastageFor(tx, { moId, itemId: l.inputItemId, workType: workType as (typeof JOB_WORK_TYPES)[number] | null }) } })
  }
}

/**
 * No challan without a confirmed order, and no order confirmed without its type and what must come back (owner,
 * 2 Jan 2027). The Production Floor's own orders are not asked.
 */
export async function assertReadyToConfirm(tx: Tx, orderId: string) {
  const o = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId }, select: { orderNumber: true, source: true, workType: true, _count: { select: { outputs: true } } } })
  if (o.source !== 'STORE') return
  if (!o.workType) throw new AppError(`${o.orderNumber}: pick its job work type before it is confirmed.`, 400, 'NEEDS_WORK_TYPE')
  if (!o._count.outputs) throw new AppError(`${o.orderNumber}: fill in What must come back before it is confirmed.`, 400, 'NEEDS_OUTPUTS')
}

/** A draft changed: header and lines as sent. Its rate is looked up again when what it was looked up by changes. */
export async function editDraft(tx: Tx, orderId: string, data: z.infer<typeof editJobWorkOrderSchema>) {
  const o = await storeOrder(tx, orderId)
  if (o.status !== 'DRAFT') {
    throw new AppError(`${o.orderNumber} is ${STATUS_WORDS[o.status]}: only a draft is edited. Amend its quantities or due date instead.`, 409, 'NOT_DRAFT')
  }
  const before = await tx.jobWorkOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      vendorId: true,
      operationId: true,
      moId: true,
      rate: true,
      rateBasis: true,
      rateCardId: true,
      rateSource: true,
      rateByHand: true,
      lines: { select: { inputItemId: true } },
    },
  })
  const { header, lines } = await prepare(tx, data)
  // The rate is looked up again when anything it was looked up by changes — job
  // worker, process, MO (its style), or any line's item (its category). Nothing
  // changed: the one it was given stays, whatever the card says now (R2). A rate
  // set by hand stays either way.
  const items = (ids: string[]) => [...new Set(ids)].sort().join('|')
  const sameInputs =
    before.vendorId === header.vendorId &&
    before.operationId === header.operationId &&
    before.moId === header.moId &&
    items(before.lines.map((l) => l.inputItemId)) === items(lines.map((l) => l.inputItemId))
  const keepRate = before.rateByHand || sameInputs
  await tx.jobWorkOrderLine.deleteMany({ where: { orderId } })
  await tx.jobWorkOrder.update({
    where: { id: orderId },
    data: {
      ...header,
      ...(keepRate
        ? { rate: before.rate, rateBasis: before.rateBasis, rateCardId: before.rateCardId, rateSource: before.rateSource, rateByHand: before.rateByHand }
        : { rateByHand: false }),
      lines: { create: lines },
    },
  })
  await saveTypeAndOutputs(tx, orderId, data)
  await defaultWastage(tx, orderId, data.moId ?? null, data.workType ?? null)
  return loadOrder(tx, orderId)
}

/** Release: the order may now go out. A missing rate does not stop it; billing waits for one. */
export async function releaseOrder(tx: Tx, orderId: string, userId: string) {
  const o = await storeOrder(tx, orderId)
  if (o.status !== 'DRAFT') {
    throw new AppError(`${o.orderNumber} is ${STATUS_WORDS[o.status]}, so there is nothing to release.`, 409, 'NOT_DRAFT')
  }
  const full = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId }, select: { vendorId: true, operationId: true, _count: { select: { lines: true } } } })
  await jobWorkerOf(tx, full.vendorId)
  if (full.operationId) await processOf(tx, full.operationId)
  if (!full._count.lines) throw new AppError(`${o.orderNumber} has nothing on it. Add what goes out first.`, 400, 'NO_LINES')
  await assertReadyToConfirm(tx, orderId)
  await tx.jobWorkOrder.update({ where: { id: orderId }, data: { status: 'RELEASED', releasedAt: new Date(), releasedById: userId } })
  return loadOrder(tx, orderId)
}

/**
 * Amend (R3, R4): quantities up, or down but not below what has been sent;
 * the due date; the rate — by someone with purchase approval who did not make
 * the order, with a reason. The loss norm and inspection are fixed once released.
 */
export async function amendOrder(
  tx: Tx,
  orderId: string,
  data: z.infer<typeof amendJobWorkOrderSchema>,
  user: { id: string; name: string; mayApproveRates: boolean },
) {
  // What has gone out on it is counted against the new plan: its challans and their lines are
  // locked first, then the order (one lock order for every challan path).
  await lockChallans(tx, (await tx.jobWorkChallan.findMany({ where: { orderId }, select: { id: true } })).map((c) => c.id))
  // A floor order's rate, due date and note are amended here too (R58); what goes out on it is the floor's.
  const floorOnly = !data.lines?.length && data.lossNormPct === undefined && data.inspectionRequired === undefined
  const o = await storeOrder(tx, orderId, { floorToo: floorOnly })
  if (!['DRAFT', 'RELEASED', 'IN_PROGRESS', 'OPEN'].includes(o.status)) {
    throw new AppError(`${o.orderNumber} is ${STATUS_WORDS[o.status]}, so it can no longer be changed.`, 409, 'NOT_AMENDABLE')
  }
  if ((data.lossNormPct !== undefined || data.inspectionRequired !== undefined) && o.status !== 'DRAFT') {
    throw new AppError(`${o.orderNumber} is ${STATUS_WORDS[o.status]}: its loss norm and inspection are fixed once it is released.`, 409, 'FIXED_ON_RELEASE')
  }
  // An order's own job work is always inspected (job work Part 4): its inspection cannot be switched off.
  if (data.inspectionRequired === false && o.moScope != null) {
    throw new AppError(`${o.orderNumber} is a production order's job work: everything that comes back on it is inspected.`, 409, 'ALWAYS_INSPECTED')
  }
  const update: Prisma.JobWorkOrderUpdateInput = {}
  if (data.rate !== undefined) {
    if (!user.mayApproveRates) {
      throw new AppError('Changing a job work order\'s rate needs someone who may approve purchases. Ask them to change it.', 403, 'RATE_NEEDS_APPROVAL')
    }
    if (user.id === o.createdById) {
      throw new AppError(`You made ${o.orderNumber}, so someone else who may approve purchases has to change its rate.`, 403, 'SAME_PERSON')
    }
    if (!data.rateReason || data.rateReason.trim().length < 5) {
      throw new AppError('Say why the rate is changing — one line is enough.', 400, 'REASON_REQUIRED')
    }
    // Phase 4: only charges not yet billed take the new rate; none exist before then.
    const was = o.rate == null ? 'no rate' : rateWords(Number(o.rate), o.rateBasis)
    const day = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
    update.rate = data.rate
    update.rateByHand = true
    update.rateCard = { disconnect: true }
    update.rateSource = `Changed by ${user.name} on ${day}: ${rateWords(data.rate, o.rateBasis)} (was ${was}). ${data.rateReason.trim()}`
  }
  if (data.expectedBy !== undefined) update.expectedBy = data.expectedBy
  if (data.notes !== undefined) update.notes = data.notes
  if (data.lossNormPct !== undefined) update.lossNormPct = data.lossNormPct
  if (data.inspectionRequired !== undefined) update.inspectionRequired = data.inspectionRequired
  if (data.lines?.length) {
    const lines = await tx.jobWorkOrderLine.findMany({ where: { orderId }, include: { inputItem: { select: { id: true, name: true } } } })
    const sent = await sentByLine(tx, [orderId])
    await assertQtyFitsUnits(tx, data.lines.map((c) => ({ itemId: lines.find((l) => l.id === c.id)?.inputItemId ?? '', qty: c.plannedQty, what: 'Planned' })))
    for (const change of data.lines) {
      const line = lines.find((l) => l.id === change.id)
      if (!line) throw new AppError(`That line is not on ${o.orderNumber}.`, 400, 'BAD_LINE')
      const gone = sent.get(line.id) ?? 0
      if (change.plannedQty < gone) {
        throw new AppError(`${line.inputItem.name}: ${gone} has already gone out, so the order cannot be cut below that.`, 400, 'BELOW_SENT')
      }
      await tx.jobWorkOrderLine.update({
        where: { id: line.id },
        data: { plannedQty: change.plannedQty, expectedOutputQty: round3(change.plannedQty * Number(line.yieldPerInput)) },
      })
    }
  }
  if (Object.keys(update).length) await tx.jobWorkOrder.update({ where: { id: orderId }, data: update })
  return loadOrder(tx, orderId)
}

/** Cancel (R7): a draft, or a released order nothing has been sent on. */
export async function cancelOrder(tx: Tx, orderId: string, reason: string, userId: string) {
  const o = await storeOrder(tx, orderId)
  if (o.status === 'CANCELLED') throw new AppError(`${o.orderNumber} is already cancelled.`, 409, 'ALREADY_CANCELLED')
  if (o.status !== 'DRAFT' && o.status !== 'RELEASED') {
    throw new AppError(
      `${o.orderNumber} is ${STATUS_WORDS[o.status]}: goods have gone out on it, so it cannot be cancelled. Write off what will not come back, then close it.`,
      409,
      'GOODS_SENT',
    )
  }
  const sent = round3([...(await sentByLine(tx, [orderId])).values()].reduce((s, q) => s + q, 0))
  if (sent > 0) {
    throw new AppError(
      `${sent} is on challans of ${o.orderNumber}, so it cannot be cancelled. Cancel those challans first while nothing has come back, or write off what will not come back and close it.`,
      409,
      'GOODS_SENT',
    )
  }
  await tx.jobWorkOrder.update({ where: { id: orderId }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: userId, cancelReason: reason } })
  return loadOrder(tx, orderId)
}
