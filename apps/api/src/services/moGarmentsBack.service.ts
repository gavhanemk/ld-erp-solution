import type { Prisma, PrismaClient, StepExecution, WipBucket } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { nextDocumentNumber } from '../lib/docNumber'
import { getNumericPreference } from '../lib/preferences'
import { runningPart } from '../lib/brandNumber'
import { lockMo, postEvent, type Move } from './wip.service'
import { syncProgress } from './floor.service'
import { writeLinks, type LinkInput } from './sticker/traceLinks.service'
import { namedReasons } from './jobWork/lossReasons'
import { assertTheirChallanNew } from './jobWork/theirChallan'
import { earnsCharge, orderChargeTerms, propose, recordCharge, type ChargeTerms } from './jobWork/charges.service'
import { pieceValues } from './jobWork/moSettle.service'

/**
 * Garments back from an order's complete outsource (job work design Part 4, 31 Dec 2026).
 *
 * The job worker made the whole garment from the material that went out on the order's Job Work Out challans. What
 * comes back is pieces, by colour and size — never stock: they are counted at our gate onto a receipt against the
 * order's challan (Receive garments), held at Incoming QC until checked, and what is checked goes onto our floor at
 * the first stage of ours after the outside work — Final QC — as bundles: passed in hand there, B-grade set aside,
 * rejected and damaged held for the floor's decision, each with its reason. Rework goes back to the job worker and
 * is still due from them. Packing books finished goods as for garments made on our floor; Incoming QC never stands in
 * for Final QC, and nothing here posts to the stock ledger. The material the garments used is settled in Part 5
 * (Settle); Incoming QC makes the job worker's charges — passed, B-grade, and rejected or damaged we pay for, at the
 * order's rate — and proposes a debit note for those they pay for, at the value of the material in one garment.
 *
 * Each checked line makes one bundle (stickers printed and scanned on, as every bundle is) and one floor event
 * (JOB_WORK_IN), hanging off a cutting record made outside (madeOutside, one per colour per check, JW/<order>/nn).
 */

type Db = PrismaClient | Prisma.TransactionClient
type Tx = Prisma.TransactionClient

const DONE = ['COMPLETED', 'CLOSED', 'SHORT_CLOSED']
const pcs = (n: number) => n.toLocaleString('en-IN')

/** The stage garments from outside land at: the first stage of ours after the last one done outside. */
export function landingStage<T extends { sequence: number; execution: StepExecution; skippedAt: Date | null }>(steps: T[]): T | null {
  const live = steps.filter((s) => !s.skippedAt).sort((a, b) => a.sequence - b.sequence)
  let last = -1
  live.forEach((s, i) => {
    if (s.execution === 'OUTSOURCED') last = i
  })
  if (last < 0) return null
  return live.slice(last + 1).find((s) => s.execution === 'IN_HOUSE') ?? null
}

const whole = (what: string) => z.number({ invalid_type_error: `${what} has to be a number` }).int(`${what} is in whole pieces`).min(0, `${what} cannot be below nothing`).max(9_999_999, 'That count looks like a typo')

export const receiveGarmentsSchema = z
  .object({
    /** The order's complete outsource job work order. */
    orderId: z.string().min(1, 'Pick the job work order'),
    /** The challan it comes back against; left out, the oldest still out. */
    challanId: z.string().min(1).optional().nullable(),
    returnDate: z.coerce.date().optional(),
    theirChallanNo: z.string().trim().max(50).optional().nullable(),
    theirChallanDate: z.coerce.date().optional().nullable(),
    noDocumentReason: z.string().trim().max(300).optional().nullable(),
    vehicleNo: z.string().trim().max(20).optional().nullable(),
    lrNumber: z.string().trim().max(50).optional().nullable(),
    eWayBillNo: z.string().trim().max(20).optional().nullable(),
    notes: z.string().trim().max(1000).optional().nullable(),
    requestId: z.string().optional(),
    lines: z
      .array(
        z.object({
          moLineId: z.string().min(1),
          sizeId: z.string().min(1).optional().nullable(),
          receivedQty: whole('Pieces counted'),
          theirQty: whole('Their count').optional().nullable(),
          /** Their challan says more than was counted (short in transit): why, from Masters → Loss Reasons. */
          shortReasonId: z.string().min(1).optional().nullable(),
        }),
      )
      .min(1, 'Count the garments that came back')
      .max(400),
  })
  .superRefine((d, ctx) => {
    if (!d.theirChallanNo?.trim() && (d.noDocumentReason?.trim().length ?? 0) < 5) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['theirChallanNo'], message: "Type their challan number — or, for an unregistered unit with no paper, say why there is none." })
    }
    if (!d.lines.some((l) => l.receivedQty > 0)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'Nothing counted: type the pieces that came back.' })
  })

export const inspectGarmentsSchema = z.object({
  requestId: z.string().optional(),
  lines: z
    .array(
      z.object({
        id: z.string().min(1),
        passedQty: whole('Passed'),
        bGradeQty: whole('B-grade').default(0),
        reworkQty: whole('Rework').default(0),
        rejectedQty: whole('Rejected').default(0),
        rejectReasonId: z.string().min(1).optional().nullable(),
        damagedQty: whole('Damaged').default(0),
        damagedReasonId: z.string().min(1).optional().nullable(),
      }),
    )
    .min(1, 'Check at least one line')
    .max(400),
})

const lineSelect = {
  id: true,
  moNumber: true,
  status: true,
  makeMode: true,
  steps: { orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, name: true, kind: true, execution: true, skippedAt: true } },
  lines: {
    orderBy: { id: 'asc' },
    select: { id: true, color: true, totalQty: true, style: { select: { code: true, name: true } }, sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } } },
  },
} as const satisfies Prisma.ManufacturingOrderSelect

type MoRead = Prisma.ManufacturingOrderGetPayload<{ select: typeof lineSelect }>

/** Each colour and size the order makes, in the order's own order: what can come back. */
function slotsOf(mo: MoRead) {
  return mo.lines.flatMap((l) =>
    l.sizes.length
      ? [...l.sizes]
          .sort((a, b) => a.size.sequence - b.size.sequence)
          .map((z) => ({ moLineId: l.id, sizeId: z.sizeId as string | null, style: l.style.code, colour: l.color, size: z.size.code as string | null, planned: z.qty }))
      : [{ moLineId: l.id, sizeId: null as string | null, style: l.style.code, colour: l.color, size: null as string | null, planned: l.totalQty }],
  )
}
const slotKey = (moLineId: string, sizeId: string | null | undefined) => `${moLineId}|${sizeId ?? ''}`
const slotName = (s: { style: string; colour: string; size: string | null }) => `${s.style} ${s.colour}${s.size ? ` size ${s.size}` : ''}`

/** The garments back on the order so far, from receipts still standing. */
function piecesOf(db: Db, moId: string) {
  return db.jobWorkPiecesLine.findMany({
    where: { moId, jobWorkReturn: { cancelledAt: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      moLineId: true,
      sizeId: true,
      receivedQty: true,
      theirQty: true,
      inspectionStatus: true,
      passedQty: true,
      bGradeQty: true,
      reworkQty: true,
      rejectedQty: true,
      damagedQty: true,
      inspectedAt: true,
      rejectReason: { select: { name: true } },
      damagedReason: { select: { name: true } },
      bundle: { select: { id: true, code: true, qty: true } },
      jobWorkReturn: {
        select: {
          id: true,
          returnNumber: true,
          receiveNumber: true,
          returnDate: true,
          theirChallanNo: true,
          jobWorker: { select: { id: true, name: true } },
          challan: { select: { challanNumber: true, orderId: true } },
        },
      },
    },
  })
}

/**
 * Garments back on an order: by colour and size, what was ordered, what is back, at Incoming QC, passed, rework,
 * rejected and still due; the receipts waiting for QC; the receipts so far with their bundles; the order's complete
 * outsource job work orders it can come back on; and the stage passed garments go to.
 */
export async function garmentsBackPlan(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({ where: { id: moId }, select: lineSelect })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const [orders, pieces, overPct] = await Promise.all([
    db.jobWorkOrder.findMany({
      where: { moId, moScope: 'COMPLETE', source: 'STORE', status: { not: 'CANCELLED' } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        vendor: { select: { id: true, name: true } },
        challans: { where: { status: { in: ['SENT', 'PARTLY_BACK', 'CLOSED'] } }, orderBy: [{ challanDate: 'asc' }, { challanNumber: 'asc' }], select: { id: true, challanNumber: true, challanDate: true, status: true } },
      },
    }),
    piecesOf(db, moId),
    getNumericPreference('jobWorkOverReceiptPct', 2),
  ])
  const landing = landingStage(mo.steps)
  const rows = slotsOf(mo).map((s) => {
    const its = pieces.filter((p) => p.moLineId === s.moLineId && (p.sizeId ?? null) === s.sizeId)
    const sum = (f: (p: (typeof its)[number]) => number) => its.reduce((t, p) => t + f(p), 0)
    const received = sum((p) => p.receivedQty)
    const rework = sum((p) => p.reworkQty)
    const net = received - rework
    return {
      ...s,
      received,
      atQc: sum((p) => (p.inspectionStatus === 'TO_INSPECT' ? p.receivedQty : 0)),
      passed: sum((p) => p.passedQty),
      bGrade: sum((p) => p.bGradeQty),
      rework,
      rejected: sum((p) => p.rejectedQty + p.damagedQty),
      due: Math.max(0, s.planned - net),
      /** The most that can still be counted in, with the over-receipt allowance. */
      canTake: Math.max(0, Math.floor((s.planned * (100 + overPct)) / 100) - net),
    }
  })
  const slot = new Map(rows.map((r) => [slotKey(r.moLineId, r.sizeId), r]))
  const receipts = new Map<string, { id: string; returnNumber: string; receiveNumber: string | null; returnDate: Date; theirChallanNo: string | null; jobWorker: { id: string; name: string } | null; challanNumber: string; orderId: string | null; lines: Array<Record<string, unknown>> }>()
  for (const p of pieces) {
    const r = p.jobWorkReturn
    const at = receipts.get(r.id) ?? { id: r.id, returnNumber: r.returnNumber, receiveNumber: r.receiveNumber, returnDate: r.returnDate, theirChallanNo: r.theirChallanNo, jobWorker: r.jobWorker, challanNumber: r.challan.challanNumber, orderId: r.challan.orderId, lines: [] }
    const s = slot.get(slotKey(p.moLineId, p.sizeId))
    at.lines.push({
      id: p.id,
      moLineId: p.moLineId,
      sizeId: p.sizeId,
      style: s?.style ?? '',
      colour: s?.colour ?? '',
      size: s?.size ?? null,
      received: p.receivedQty,
      theirs: p.theirQty,
      status: p.inspectionStatus,
      passed: p.passedQty,
      bGrade: p.bGradeQty,
      rework: p.reworkQty,
      rejected: p.rejectedQty,
      rejectReason: p.rejectReason?.name ?? null,
      damaged: p.damagedQty,
      damagedReason: p.damagedReason?.name ?? null,
      bundle: p.bundle,
    })
    receipts.set(r.id, at)
  }
  const all = [...receipts.values()]
  return {
    mo: { id: mo.id, moNumber: mo.moNumber, status: mo.status },
    complete: mo.makeMode === 'COMPLETE_OUTSOURCE',
    overPct,
    landing: landing ? { id: landing.id, name: landing.name } : null,
    orders: orders.map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      status: o.status,
      open: !DONE.includes(o.status),
      jobWorker: o.vendor,
      challans: o.challans.map((c) => ({ id: c.id, number: c.challanNumber, date: c.challanDate, open: c.status !== 'CLOSED' })),
    })),
    rows,
    totals: {
      planned: rows.reduce((t, r) => t + r.planned, 0),
      received: rows.reduce((t, r) => t + r.received, 0),
      atQc: rows.reduce((t, r) => t + r.atQc, 0),
      passed: rows.reduce((t, r) => t + r.passed + r.bGrade, 0),
      rework: rows.reduce((t, r) => t + r.rework, 0),
      rejected: rows.reduce((t, r) => t + r.rejected, 0),
      due: rows.reduce((t, r) => t + r.due, 0),
    },
    toInspect: all.filter((r) => r.lines.some((l) => l.status === 'TO_INSPECT')).map((r) => ({ ...r, lines: r.lines.filter((l) => l.status === 'TO_INSPECT') })),
    receipts: all.reverse(),
  }
}

/** Receive garments: counted at our gate onto one receipt against the order's challan, held at Incoming QC. */
export async function receiveGarments(tx: Tx, moId: string, data: z.infer<typeof receiveGarmentsSchema>, userId: string | null) {
  await lockMo(tx, moId)
  const mo = await tx.manufacturingOrder.findUnique({ where: { id: moId }, select: lineSelect })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}: nothing more comes in on it.`, 409, 'NOT_OPEN')
  const order = await tx.jobWorkOrder.findFirst({
    where: { id: data.orderId, moId, moScope: 'COMPLETE', source: 'STORE', status: { not: 'CANCELLED' } },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      vendorId: true,
      vendor: { select: { name: true } },
      challans: { where: { status: { in: ['SENT', 'PARTLY_BACK', 'CLOSED'] } }, orderBy: [{ challanDate: 'asc' }, { challanNumber: 'asc' }], select: { id: true, challanNumber: true, challanDate: true, status: true } },
    },
  })
  if (!order) throw new AppError(`That job work order is not ${mo.moNumber}'s complete outsource.`, 404, 'NOT_FOUND')
  if (DONE.includes(order.status)) throw new AppError(`${order.orderNumber} is ${order.status.toLowerCase().replace('_', ' ')}: garments no longer come back on it.`, 409, 'ORDER_CLOSED')
  // Against the challan picked, else the oldest still out — or, everything on them settled, the last one that went.
  const challan = data.challanId
    ? order.challans.find((c) => c.id === data.challanId)
    : (order.challans.find((c) => c.status !== 'CLOSED') ?? order.challans[order.challans.length - 1])
  if (!challan) {
    throw new AppError(
      data.challanId ? `That challan is not one ${order.orderNumber} went out on.` : `Nothing has gone out on ${order.orderNumber} yet: garments come back against a challan that went to ${order.vendor.name}.`,
      400,
      'NO_CHALLAN',
    )
  }
  const when = data.returnDate ?? new Date()
  if (when.getTime() > Date.now() + 60_000) throw new AppError('The date they came back cannot be after today.', 400, 'FUTURE_DATE')
  if (when.toISOString().slice(0, 10) < challan.challanDate.toISOString().slice(0, 10)) {
    throw new AppError(`They cannot have come back before ${challan.challanNumber} went out (${challan.challanDate.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}).`, 400, 'BEFORE_CHALLAN')
  }
  await assertTheirChallanNew(tx, { jobWorkerId: order.vendorId, theirChallanNo: data.theirChallanNo, on: when, orderIds: [order.id], moId, what: 'GARMENTS' })

  // Each colour and size counted once, and on the order; at most what it makes, with the allowance.
  const slots = new Map(slotsOf(mo).map((s) => [slotKey(s.moLineId, s.sizeId), s]))
  const counted = new Map<string, { moLineId: string; sizeId: string | null; receivedQty: number; theirQty: number | null; shortReasonId: string | null }>()
  for (const l of data.lines) {
    if (l.receivedQty <= 0 && !l.theirQty) continue
    const k = slotKey(l.moLineId, l.sizeId)
    if (!slots.has(k)) throw new AppError(`One of those colours or sizes is not on ${mo.moNumber}.`, 400, 'NOT_ON_ORDER')
    const at = counted.get(k)
    if (at) {
      at.receivedQty += l.receivedQty
      at.theirQty = at.theirQty == null && l.theirQty == null ? null : (at.theirQty ?? 0) + (l.theirQty ?? 0)
      at.shortReasonId = at.shortReasonId ?? l.shortReasonId ?? null
    } else counted.set(k, { moLineId: l.moLineId, sizeId: l.sizeId ?? null, receivedQty: l.receivedQty, theirQty: l.theirQty ?? null, shortReasonId: l.shortReasonId ?? null })
  }
  const lines = [...counted.values()].filter((l) => l.receivedQty > 0)
  if (!lines.length) throw new AppError('Nothing counted: type the pieces that came back.', 400, 'NOTHING_TO_RECORD')
  // Short in transit (their challan says more): the reason the clerk gave, a loss reason for pieces. Kept only on a short.
  const isShort = (l: { theirQty: number | null; receivedQty: number }) => l.theirQty != null && l.theirQty > l.receivedQty
  const { check: reasonFor } = await namedReasons(tx, lines.map((l) => (isShort(l) ? l.shortReasonId : null)))
  const shortWhy = new Map(
    lines.map((l) => {
      const s = slots.get(slotKey(l.moLineId, l.sizeId))!
      if (isShort(l) && !l.shortReasonId) {
        throw new AppError(`${slotName(s)}: their challan says ${pcs(l.theirQty!)}, ${pcs(l.receivedQty)} counted. Pick why it is short in transit.`, 400, 'SHORT_REASON')
      }
      return [slotKey(l.moLineId, l.sizeId), isShort(l) ? reasonFor(l.shortReasonId, slotName(s), 'PIECES', 'short in transit') : null] as const
    }),
  )
  const overPct = await getNumericPreference('jobWorkOverReceiptPct', 2)
  const back = await tx.jobWorkPiecesLine.groupBy({ by: ['moLineId', 'sizeId'], where: { moId, jobWorkReturn: { cancelledAt: null } }, _sum: { receivedQty: true, reworkQty: true } })
  const already = new Map(back.map((b) => [slotKey(b.moLineId, b.sizeId), (b._sum.receivedQty ?? 0) - (b._sum.reworkQty ?? 0)]))
  for (const l of lines) {
    const s = slots.get(slotKey(l.moLineId, l.sizeId))!
    const net = already.get(slotKey(l.moLineId, l.sizeId)) ?? 0
    const most = Math.max(0, Math.floor((s.planned * (100 + overPct)) / 100) - net)
    if (l.receivedQty > most) {
      throw new AppError(
        `${slotName(s)}: the order makes ${pcs(s.planned)}${net ? ` and ${pcs(net)} are already back` : ''}, so at most ${pcs(most)} more can come in (${overPct}% over is allowed). Check the count.`,
        400,
        'MORE_THAN_ORDERED',
      )
    }
  }

  // Their challan says more than we counted: the difference is still due from them (one line each), with why.
  const short = lines
    .filter(isShort)
    .map((l) => {
      const k = slotKey(l.moLineId, l.sizeId)
      const why = shortWhy.get(k)
      return `${slotName(slots.get(k)!)}: their challan says ${pcs(l.theirQty!)}, ${pcs(l.receivedQty)} counted${why ? ` — ${why.name}` : ''}`
    })
  const [returnNumber, receiveNumber] = [await nextDocumentNumber(tx, 'JWR', when), await nextDocumentNumber(tx, 'JWB', when)]
  const r = await tx.jobWorkReturn.create({
    data: {
      returnNumber,
      receiveNumber,
      challanId: challan.id,
      jobWorkerId: order.vendorId,
      noDocumentReason: data.theirChallanNo?.trim() ? null : data.noDocumentReason?.trim() || null,
      returnDate: when,
      vehicleNo: data.vehicleNo || null,
      lrNumber: data.lrNumber || null,
      theirChallanNo: data.theirChallanNo?.trim() || null,
      theirChallanDate: data.theirChallanDate ?? null,
      eWayBillNo: data.eWayBillNo || null,
      notes: [data.notes, ...short.map((x) => `Short in transit: ${x}`)].filter(Boolean).join(' · ') || null,
      receivedById: userId,
      pieces: {
        create: lines.map((l) => ({
          moId,
          moLineId: l.moLineId,
          sizeId: l.sizeId,
          receivedQty: l.receivedQty,
          theirQty: l.theirQty,
          shortReasonId: shortWhy.get(slotKey(l.moLineId, l.sizeId))?.id ?? null,
        })),
      },
    },
    select: { id: true },
  })
  const total = lines.reduce((t, l) => t + l.receivedQty, 0)
  return { id: r.id, returnNumber, receiveNumber, challanNumber: challan.challanNumber, orderNumber: order.orderNumber, jobWorker: order.vendor.name, pieces: total, short }
}

/**
 * Incoming QC on garments back: each line passed, B-grade, rework, rejected and damaged, adding up to what was
 * counted, rejected and damaged with a reason. What stays with us goes onto the floor at the stage after the outside
 * work, one bundle and one floor event per line.
 */
export async function inspectGarments(tx: Tx, moId: string, data: z.infer<typeof inspectGarmentsSchema>, userId: string) {
  await lockMo(tx, moId)
  const mo = await tx.manufacturingOrder.findUnique({ where: { id: moId }, select: lineSelect })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}: nothing more goes onto its floor.`, 409, 'NOT_OPEN')
  const ids = [...new Set(data.lines.map((l) => l.id))]
  if (ids.length !== data.lines.length) throw new AppError('A line is there twice: check each line once.', 400, 'TWICE')
  const found = await tx.jobWorkPiecesLine.findMany({
    where: { id: { in: ids }, moId },
    select: {
      id: true,
      moLineId: true,
      sizeId: true,
      receivedQty: true,
      inspectionStatus: true,
      jobWorkReturn: { select: { id: true, returnNumber: true, cancelledAt: true, jobWorker: { select: { name: true } }, challan: { select: { orderId: true } } } },
    },
  })
  const byId = new Map(found.map((f) => [f.id, f]))
  const slots = new Map(slotsOf(mo).map((s) => [slotKey(s.moLineId, s.sizeId), s]))
  const { check, reasons } = await namedReasons(tx, data.lines.flatMap((l) => [l.rejectedQty ? l.rejectReasonId : null, l.damagedQty ? l.damagedReasonId : null]))
  for (const l of data.lines) {
    const f = byId.get(l.id)
    if (!f) throw new AppError(`One of those lines is not a receipt of garments for ${mo.moNumber}.`, 404, 'NOT_FOUND')
    const name = slotName(slots.get(slotKey(f.moLineId, f.sizeId)) ?? { style: '', colour: '', size: null })
    if (f.jobWorkReturn.cancelledAt) throw new AppError(`${f.jobWorkReturn.returnNumber} is cancelled.`, 409, 'CANCELLED')
    if (f.inspectionStatus !== 'TO_INSPECT') throw new AppError(`${name} on ${f.jobWorkReturn.returnNumber} has already been through Incoming QC.`, 409, 'ALREADY_INSPECTED')
    const sum = l.passedQty + l.bGradeQty + l.reworkQty + l.rejectedQty + l.damagedQty
    if (sum !== f.receivedQty) {
      throw new AppError(`${name} on ${f.jobWorkReturn.returnNumber}: ${pcs(f.receivedQty)} came in, and passed, B-grade, rework, rejected and damaged add up to ${pcs(sum)}.`, 400, 'DOES_NOT_ADD_UP')
    }
    if (l.rejectedQty) check(l.rejectReasonId, name, 'PIECES', 'rejected pieces')
    if (l.damagedQty) check(l.damagedReasonId, name, 'PIECES', 'damaged pieces')
  }
  const onFloor = data.lines.filter((l) => l.passedQty + l.bGradeQty + l.rejectedQty + l.damagedQty > 0)
  const landing = landingStage(mo.steps)
  if (onFloor.length && !landing) {
    throw new AppError(
      mo.steps.length
        ? `${mo.moNumber} has no stage of ours after the outside work: its route needs Final QC (or Packing) after the stages the job worker does.`
        : `${mo.moNumber}'s stages are not set up yet: set them up (Final QC and Packing ours) before the garments go onto the floor.`,
      409,
      'NO_STAGE_OF_OURS',
    )
  }

  const now = new Date()
  const prefix = `JW/${runningPart(mo.moNumber)}/`
  const [last, numbered] = await Promise.all([
    tx.productionBundle.aggregate({ where: { moId }, _max: { bundleNo: true } }),
    tx.cuttingOrder.findMany({ where: { cutOrderNumber: { startsWith: prefix } }, select: { cutOrderNumber: true } }),
  ])
  let bundleNo = last._max.bundleNo ?? 0
  let cutNo = Math.max(0, ...numbered.map((c) => Number(c.cutOrderNumber.slice(prefix.length)) || 0))
  const links: LinkInput[] = []
  const made: Array<{ id: string; code: string; qty: number }> = []
  const cuts = new Map<string, { id: string; cutOrderNumber: string }>()
  // One cutting record made outside per colour checked now, its pieces by size.
  for (const moLineId of [...new Set(onFloor.map((l) => byId.get(l.id)!.moLineId))]) {
    const its = onFloor.filter((l) => byId.get(l.id)!.moLineId === moLineId)
    const sizes = new Map<string, number>()
    for (const l of its) {
      const f = byId.get(l.id)!
      const k = f.sizeId ?? ''
      sizes.set(k, (sizes.get(k) ?? 0) + l.passedQty + l.bGradeQty + l.rejectedQty + l.damagedQty)
    }
    const pieces = [...sizes.values()].reduce((t, q) => t + q, 0)
    const from = [...new Set(its.map((l) => byId.get(l.id)!.jobWorkReturn))]
    cutNo += 1
    const cut = await tx.cuttingOrder.create({
      data: {
        cutOrderNumber: `${prefix}${String(cutNo).padStart(2, '0')}`,
        moId,
        moLineId,
        cutDate: now,
        plannedPieces: pieces,
        actualPieces: pieces,
        sizeBreakup: Object.fromEntries([...sizes].filter(([k]) => k)),
        status: 'COMPLETED',
        // Kept out of lays and fabric use as an opening one is: nothing was cut on our floor.
        isOpening: true,
        madeOutside: true,
        notes: `Garments back from ${from[0].jobWorker?.name ?? 'the job worker'} on ${[...new Set(from.map((x) => x.returnNumber))].join(', ')}, passed Incoming QC`,
        createdById: userId,
      },
      select: { id: true, cutOrderNumber: true },
    })
    cuts.set(moLineId, cut)
  }
  for (const l of data.lines) {
    const f = byId.get(l.id)!
    const qty = l.passedQty + l.bGradeQty + l.rejectedQty + l.damagedQty
    let bundleId: string | null = null
    if (qty > 0) {
      const cut = cuts.get(f.moLineId)!
      bundleNo += 1
      const bundle = await tx.productionBundle.create({
        data: { code: `${mo.moNumber}-B${String(bundleNo).padStart(3, '0')}`, bundleNo, moId, moLineId: f.moLineId, cuttingOrderId: cut.id, sizeId: f.sizeId, qty },
        select: { id: true, code: true, qty: true },
      })
      bundleId = bundle.id
      made.push(bundle)
      const step = landing!
      const moves: Move[] = (
        [
          { bucket: 'WIP', qty: l.passedQty },
          { bucket: 'B_GRADE', qty: l.bGradeQty },
          { bucket: 'REJECTED', qty: l.rejectedQty, lossReasonId: l.rejectReasonId ?? null },
          { bucket: 'DAMAGED', qty: l.damagedQty, lossReasonId: l.damagedReasonId ?? null },
        ] as Array<{ bucket: WipBucket; qty: number; lossReasonId?: string | null }>
      )
        .filter((m) => m.qty > 0)
        .map((m) => ({ stepId: step.id, bundleId: bundle.id, ...m }))
      const event = await postEvent(tx, {
        moId,
        type: 'JOB_WORK_IN',
        stepId: step.id,
        eventDate: now,
        contractorId: null,
        cuttingOrderId: cut.id,
        notes: `Incoming QC on ${f.jobWorkReturn.returnNumber}${l.reworkQty ? ` · ${pcs(l.reworkQty)} back to the job worker for rework` : ''}`,
        createdById: userId,
        moves,
      })
      // The bundle's first link, as a lay's bundles have, and the receipt it came in on (Track & Trace).
      links.push({ parentKind: 'LAY', parentCode: cut.cutOrderNumber, childKind: 'BUNDLE', childCode: bundle.code, qty, uom: 'pcs', eventType: 'BUNDLE', eventId: bundle.id })
      links.push({ parentKind: 'DOCUMENT', parentCode: f.jobWorkReturn.returnNumber, childKind: 'BUNDLE', childCode: bundle.code, qty, uom: 'pcs', eventType: 'JOB_WORK_IN', eventId: event.id })
    }
    await tx.jobWorkPiecesLine.update({
      where: { id: l.id },
      data: {
        inspectionStatus: 'INSPECTED',
        passedQty: l.passedQty,
        bGradeQty: l.bGradeQty,
        reworkQty: l.reworkQty,
        rejectedQty: l.rejectedQty,
        rejectReasonId: l.rejectedQty ? (l.rejectReasonId ?? null) : null,
        damagedQty: l.damagedQty,
        damagedReasonId: l.damagedQty ? (l.damagedReasonId ?? null) : null,
        inspectedAt: now,
        inspectedById: userId,
        bundleId,
      },
    })
  }
  await writeLinks(tx, links)
  if (made.length) await syncProgress(tx, moId)

  // What the job worker earns, and what they pay for (Part 5): passed and B-grade earn the order's rate, and rejected or
  // damaged pieces we pay for; those they pay for are proposed for a debit note at the value of one garment's material.
  const terms = new Map<string, ChargeTerms>()
  const values = new Map<string, Awaited<ReturnType<typeof pieceValues>>>()
  let proposed = 0
  let unpriced = 0
  for (const l of data.lines) {
    const f = byId.get(l.id)!
    const orderId = f.jobWorkReturn.challan.orderId
    if (!orderId) continue
    if (!terms.has(orderId)) terms.set(orderId, await orderChargeTerms(tx, orderId))
    const t = terms.get(orderId)!
    const rej = l.rejectedQty && l.rejectReasonId ? reasons.get(l.rejectReasonId) : undefined
    const dmg = l.damagedQty && l.damagedReasonId ? reasons.get(l.damagedReasonId) : undefined
    if (l.passedQty) await recordCharge(tx, { terms: t, source: 'INSPECTION', pieces: l.passedQty, piecesLineId: l.id, grade: 'A', chargeDate: now, valueAdded: 0 })
    if (l.bGradeQty) await recordCharge(tx, { terms: t, source: 'INSPECTION', pieces: l.bGradeQty, piecesLineId: l.id, grade: 'B', chargeDate: now, valueAdded: 0 })
    const weOwe = (rej && earnsCharge(rej.paidBy) ? l.rejectedQty : 0) + (dmg && earnsCharge(dmg.paidBy) ? l.damagedQty : 0)
    if (weOwe) await recordCharge(tx, { terms: t, source: 'INSPECTION', pieces: weOwe, piecesLineId: l.id, grade: 'R', chargeDate: now, valueAdded: 0 })
    for (const [kind, qty, r] of [
      ['REJECTED', l.rejectedQty, rej],
      ['DAMAGED', l.damagedQty, dmg],
    ] as const) {
      if (!qty || !r || earnsCharge(r.paidBy)) continue
      if (!values.has(orderId)) values.set(orderId, await pieceValues(tx, orderId))
      const each = values.get(orderId)!(f.moLineId, f.sizeId)
      if (each > 0) {
        await propose(tx, { terms: t, kind, qty, valuePerUnit: each, piecesLineId: l.id, reasonId: r.id })
        proposed += qty
      } else unpriced += qty
    }
  }
  const sum = (k: 'passedQty' | 'bGradeQty' | 'reworkQty' | 'rejectedQty' | 'damagedQty') => data.lines.reduce((t, l) => t + l[k], 0)
  return {
    moNumber: mo.moNumber,
    stage: landing?.name ?? null,
    bundles: made,
    passed: sum('passedQty'),
    bGrade: sum('bGradeQty'),
    rework: sum('reworkQty'),
    rejected: sum('rejectedQty'),
    damaged: sum('damagedQty'),
    jobWorker: found[0]?.jobWorkReturn.jobWorker?.name ?? null,
    /** Rejected or damaged pieces the job worker pays for: on the Settle list for a debit note. */
    proposed,
    /** …and those that could not be valued (no value on what went out): to raise by hand. */
    unpriced,
  }
}
