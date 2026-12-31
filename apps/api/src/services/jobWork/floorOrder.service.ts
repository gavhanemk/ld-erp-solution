import type { Prisma, RateBasis } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { getNumericPreference } from '../../lib/preferences'
import { linesForColour } from '../../lib/bomColours'
import { jobWorkerOf, rateFor } from './order.service'
import { rateWords } from './rates'
import { FLOOR_LIVE } from './floorOrders'
import { ensureServicePo } from './servicePo.service'

/**
 * The Production Floor's job work (docs/15 §16, Phase 5): its outside steps
 * still run on the floor's screens, by bundle, but each unit's work sits on a
 * job work order made by the same rules as a store order (R55), its challans
 * carry a value per piece (R56), and what comes back is charged and settled by
 * Job Work Out's services (R57).
 */

type Tx = Prisma.TransactionClient

const round4 = (n: number) => Math.round(n * 10000) / 10000

/**
 * The floor counts pieces: a rate by the piece or the dozen, by the kg of pieces
 * (weighed when they come back) or per 1,000 stitches (the stitches in one piece
 * said when they go) is one it can use.
 */
const FLOOR_BASES: RateBasis[] = ['PER_PIECE', 'PER_DOZEN', 'PER_KG', 'PER_1000_STITCHES']

export type FloorStep = { id: string; name: string; operationId: string; ratePerPiece: Prisma.Decimal | number | null; workstationId: string | null }

/**
 * What a floor order for this step at this unit is agreed at (R55): the rate
 * card first (a line for the unit, the style, or any order of the process);
 * else the MO step's own rate, from its routing; else the process's job-work
 * rate. A card line by the metre is passed over — the floor counts pieces.
 * Nothing found: no rate, and billing waits until one is set, as on a store
 * order.
 */
export async function floorTerms(tx: Tx, a: { moId: string; step: FloorStep; vendorId: string; on: Date }) {
  const [op, lines] = await Promise.all([
    tx.operation.findUnique({ where: { id: a.step.operationId }, select: { id: true, name: true, isActive: true, jobWorkRate: true, defaultRateBasis: true } }),
    tx.mOLine.findMany({ where: { moId: a.moId }, select: { styleId: true } }),
  ])
  const styles = [...new Set(lines.map((l) => l.styleId))]
  const stepRate = a.step.ratePerPiece != null && Number(a.step.ratePerPiece) > 0 ? Number(a.step.ratePerPiece) : null
  // A switched-off process has no card to read: the step's rate stands.
  const looked = op?.isActive ? await rateFor(tx, { jobWorkerId: a.vendorId, operationId: op.id, styleId: styles.length === 1 ? styles[0] : null, itemIds: [], on: a.on }) : null
  const lossNormPct = looked?.lossNormPct ?? (await getNumericPreference('jobWorkLossNormPct', 1))
  const r = looked?.resolved
  const passedOver = r && r.rateCardId && !FLOOR_BASES.includes(r.basis) ? ` (the rate card's ${rateWords(r.rate ?? 0, r.basis)} is passed over: the floor counts pieces)` : ''
  if (r && r.rateCardId && r.rate != null && FLOOR_BASES.includes(r.basis)) {
    return { rate: r.rate, basis: r.basis, rateCardId: r.rateCardId, rateSource: r.source, lossNormPct, turnaroundDays: r.turnaroundDays }
  }
  if (stepRate != null) {
    return { rate: stepRate, basis: 'PER_PIECE' as RateBasis, rateCardId: null, rateSource: `MO step: ${a.step.name} · ${rateWords(stepRate, 'PER_PIECE')}, from its routing${passedOver}`, lossNormPct, turnaroundDays: r?.turnaroundDays ?? null }
  }
  if (op && op.jobWorkRate != null && Number(op.jobWorkRate) > 0 && FLOOR_BASES.includes(op.defaultRateBasis)) {
    return { rate: Number(op.jobWorkRate), basis: op.defaultRateBasis, rateCardId: null, rateSource: `Process rate: ${op.name} · ${rateWords(Number(op.jobWorkRate), op.defaultRateBasis)}${passedOver}`, lossNormPct, turnaroundDays: null }
  }
  return { rate: null, basis: 'PER_PIECE' as RateBasis, rateCardId: null, rateSource: `No rate on the card, the MO step or the process${passedOver}: set it before billing`, lossNormPct, turnaroundDays: null }
}

/**
 * The stitches in one piece an order charged per 1,000 stitches goes at: the
 * order's own once set, else the one said now. One order is one design, so a
 * different count is refused. Other bases keep what the order has.
 */
function stitchesFor(a: { basis: RateBasis; orderNumber: string | null; has: number | null; asked: number | null | undefined; step: string }) {
  if (a.basis !== 'PER_1000_STITCHES') return a.has
  if (a.has && a.asked && a.asked !== a.has) {
    throw new AppError(
      `${a.orderNumber} is for ${a.has.toLocaleString('en-IN')} stitches a piece, and one order is one design. Check the count, or send these once ${a.orderNumber} is closed.`,
      409,
      'OTHER_DESIGN',
    )
  }
  const n = a.has ?? a.asked ?? null
  if (!n) throw new AppError(`${a.step} is charged per 1,000 stitches: say how many stitches one piece has.`, 400, 'NO_STITCHES')
  return n
}

/**
 * The floor's order for one MO step at one outside unit (R55): the one still
 * taking pieces, or a new one — released as it is made, since the pieces are
 * leaving now. Numbered on its MO (MO-2627-0001-JW1), as the floor's always were.
 * A lot due back later than the order moves the order's due date out to it.
 */
export async function floorOrderFor(
  tx: Tx,
  a: { mo: { id: string; moNumber: string; soId: string | null }; step: FloorStep; vendorId: string; expectedBy: Date | null; stitchesPerPiece?: number | null; on: Date; userId: string },
) {
  const live = await tx.jobWorkOrder.findFirst({
    where: { moId: a.mo.id, stepId: a.step.id, vendorId: a.vendorId, source: 'FLOOR', status: { in: [...FLOOR_LIVE] } },
    orderBy: { createdAt: 'asc' },
  })
  if (live) {
    const stitches = stitchesFor({ basis: live.rateBasis, orderNumber: live.orderNumber, has: live.stitchesPerPiece, asked: a.stitchesPerPiece, step: a.step.name })
    const later = !!a.expectedBy && (!live.expectedBy || a.expectedBy.getTime() > live.expectedBy.getTime())
    if (!later && stitches === live.stitchesPerPiece) return live
    return tx.jobWorkOrder.update({
      where: { id: live.id },
      data: { ...(later ? { expectedBy: a.expectedBy } : {}), ...(stitches !== live.stitchesPerPiece ? { stitchesPerPiece: stitches } : {}) },
    })
  }
  await jobWorkerOf(tx, a.vendorId)
  const found = await floorTerms(tx, { moId: a.mo.id, step: a.step, vendorId: a.vendorId, on: a.on })
  // The order's own job work for this process and job worker (Part 6): its pieces go at the rate its materials went at
  // — the MO's, from its BOM — and one Service Purchase Order backs both.
  const ours = await tx.jobWorkOrder.findFirst({
    where: { moId: a.mo.id, vendorId: a.vendorId, operationId: a.step.operationId, source: 'STORE', moScope: 'PROCESS', status: { not: 'CANCELLED' }, rate: { not: null }, rateBasis: 'PER_PIECE' },
    orderBy: { createdAt: 'asc' },
    select: { orderNumber: true, rate: true, rateSource: true },
  })
  const terms = ours?.rate != null ? { ...found, rate: Number(ours.rate), basis: 'PER_PIECE' as RateBasis, rateCardId: null, rateSource: ours.rateSource ?? `${a.mo.moNumber}'s job work rate (${ours.orderNumber})` } : found
  const stitches = stitchesFor({ basis: terms.basis, orderNumber: null, has: null, asked: a.stitchesPerPiece, step: a.step.name })
  const [count, unit] = await Promise.all([
    // JW1, JW2… count the floor's own; a store order for this MO takes none of them.
    tx.jobWorkOrder.count({ where: { moId: a.mo.id, source: 'FLOOR' } }),
    a.step.workstationId ? tx.workstation.findUnique({ where: { id: a.step.workstationId }, select: { id: true, supplierId: true } }) : null,
  ])
  const now = new Date()
  const made = await tx.jobWorkOrder.create({
    data: {
      orderNumber: `${a.mo.moNumber}-JW${count + 1}`,
      source: 'FLOOR',
      status: 'IN_PROGRESS',
      moId: a.mo.id,
      soId: a.mo.soId,
      stepId: a.step.id,
      operationId: a.step.operationId,
      vendorId: a.vendorId,
      workstationId: unit?.supplierId === a.vendorId ? unit.id : null,
      mode: 'SAME_ITEM',
      rate: terms.rate,
      rateBasis: terms.basis,
      rateCardId: terms.rateCardId,
      rateSource: terms.rateSource,
      stitchesPerPiece: stitches,
      lossNormPct: terms.lossNormPct,
      // The floor's own count of what comes back is its inspection.
      inspectionRequired: false,
      expectedBy: a.expectedBy ?? (terms.turnaroundDays != null ? new Date(a.on.getTime() + terms.turnaroundDays * 86_400_000) : null),
      createdById: a.userId,
      releasedAt: now,
      releasedById: a.userId,
    },
  })
  // The Service Purchase Order behind the work (Part 5): the order's own, shared with its materials' order.
  const poId = await ensureServicePo(tx, made.id, a.userId)
  if (poId) {
    await tx.purchaseOrder.updateMany({ where: { id: poId, status: 'DRAFT', deletedAt: null }, data: { status: 'SENT', sentAt: now } })
    return tx.jobWorkOrder.findUniqueOrThrow({ where: { id: made.id } })
  }
  return made
}

// ─── The value a floor challan carries (R56) ─────────────────

type RouteStep = { id: string; sequence: number; departmentId: string; name: string }

const bomPick = {
  id: true,
  version: true,
  color: true,
  status: true,
  style: { select: { code: true, name: true } },
  lines: { select: { departmentId: true, totalCost: true, customerSupplied: true, colors: true } },
} as const

/** The MO line's own BOM once approved (it stays its BOM if made obsolete later), else the approved one of its style and colour. */
async function bomOf(tx: Tx, moLineId: string) {
  const line = await tx.mOLine.findUnique({ where: { id: moLineId }, select: { styleId: true, color: true, bom: { select: bomPick } } })
  if (!line) return null
  const bom =
    line.bom && line.bom.status !== 'DRAFT'
      ? line.bom
      : await tx.bOM.findFirst({
          where: { styleId: line.styleId, status: 'APPROVED', OR: [{ color: line.color }, { colors: { has: line.color } }, { color: null }] },
          orderBy: [{ color: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
          select: bomPick,
        })
  // Only the line's colour's materials (21 Dec 2026): the BOM's common lines and its colour's own.
  return bom ? { ...bom, lines: linesForColour(bom.lines, line.color) } : null
}

/**
 * The value of one piece as it leaves for a unit (R56): the BOM's material that
 * is in it by the step it leaves. A line counts when it names no department
 * (fabric, in from the cut), a department at or before that step on the route,
 * or a department not on the route at all (when it goes on is not known, so it
 * is taken as in). A line of a later step's department is not in yet. At the
 * base size: one value per piece for the challan. Null with no approved BOM, or
 * when the material comes to nothing.
 */
export async function bomValueUpTo(tx: Tx, a: { moLineId: string; route: RouteStep[]; fromStepId: string }) {
  const bom = await bomOf(tx, a.moLineId)
  if (!bom) return null
  const from = a.route.find((s) => s.id === a.fromStepId)
  if (!from) return null
  const later = new Set(a.route.filter((s) => s.sequence > from.sequence).map((s) => s.departmentId))
  const earlier = new Set(a.route.filter((s) => s.sequence <= from.sequence).map((s) => s.departmentId))
  const counted = bom.lines.filter((l) => !l.departmentId || earlier.has(l.departmentId) || !later.has(l.departmentId))
  const value = round4(counted.reduce((t, l) => t + Number(l.totalCost ?? 0), 0))
  if (!(value > 0)) return null
  return {
    value,
    source: `BOM ${bom.style.code} v${bom.version}${bom.color ? ` ${bom.color}` : ''}: material in it by ${from.name} — ${counted.length} of ${bom.lines.length} lines`,
  }
}

// ─── A typed value, approved before the challan goes (R56; owner, 12 Dec 2026) ───
//
// With no approved BOM the sender types the value of one piece as it leaves,
// and someone with inventory approval who did not type it approves it BEFORE
// the challan goes: the value decides the e-way bill (₹1 lakh) and the
// challan's GST value. One MO line leaving one step; once approved it stands
// for every send of that line from that step. Rejected, it can be asked again.

export const askValueSchema = z.object({
  /** Any bundle of the MO line the value is for. */
  bundleId: z.string().min(1, 'Pick the bundles going'),
  fromStepId: z.string().min(1, 'Say which step the pieces leave'),
  valuePerPiece: z.number({ invalid_type_error: 'The value has to be a number' }).positive('A value is more than zero').max(1_000_000, 'That value looks like a typo'),
  note: z.string().trim().max(300).optional().nullable(),
})

const valueSelect = {
  id: true,
  valuePerPiece: true,
  note: true,
  askedAt: true,
  askedById: true,
  approvedAt: true,
  askedBy: { select: { name: true } },
  approvedBy: { select: { name: true } },
} satisfies Prisma.FloorChallanValueSelect

/** The value asked for, or approved, for this MO line leaving this step (not a rejected one). */
export function challanValueFor(db: Tx, moLineId: string, fromStepId: string) {
  return db.floorChallanValue.findFirst({ where: { moLineId, fromStepId, rejectedAt: null }, orderBy: { askedAt: 'desc' }, select: valueSelect })
}

/** Ask for a value to be approved: a new one, or a new figure for one still waiting. */
export async function askChallanValue(tx: Tx, moId: string, d: z.infer<typeof askValueSchema>, userId: string) {
  const bundle = await tx.productionBundle.findFirst({ where: { id: d.bundleId, moId }, select: { moLineId: true } })
  if (!bundle) throw new AppError('That bundle is not on this order.', 400, 'BAD_BUNDLE')
  const route = await tx.mOStep.findMany({ where: { moId, skippedAt: null }, orderBy: { sequence: 'asc' }, select: { id: true, sequence: true, departmentId: true, name: true } })
  if (!route.some((s) => s.id === d.fromStepId)) throw new AppError('That step is not on this order’s route.', 404, 'NOT_FOUND')
  if (await bomValueUpTo(tx, { moLineId: bundle.moLineId, route, fromStepId: d.fromStepId })) {
    throw new AppError('The style has an approved BOM: the challan’s value comes from it, with nothing to approve.', 409, 'VALUE_FROM_BOM')
  }
  const live = await challanValueFor(tx, bundle.moLineId, d.fromStepId)
  if (live?.approvedAt) {
    throw new AppError(`₹${Number(live.valuePerPiece)} a piece is already approved for these pieces (by ${live.approvedBy?.name ?? 'a manager'}). To change it, someone with inventory approval rejects it first.`, 409, 'ALREADY_APPROVED')
  }
  const value = Math.round(d.valuePerPiece * 10000) / 10000
  if (live) {
    return tx.floorChallanValue.update({ where: { id: live.id }, data: { valuePerPiece: value, note: d.note ?? null, askedById: userId, askedAt: new Date() }, select: valueSelect })
  }
  return tx.floorChallanValue.create({ data: { moLineId: bundle.moLineId, fromStepId: d.fromStepId, valuePerPiece: value, note: d.note ?? null, askedById: userId }, select: valueSelect })
}

/** Approve it: someone with inventory approval who did not ask. */
export async function approveChallanValue(tx: Tx, id: string, userId: string) {
  const v = await tx.floorChallanValue.findUnique({ where: { id }, select: { id: true, askedById: true, approvedAt: true, rejectedAt: true } })
  if (!v) throw new AppError('That value does not exist', 404, 'NOT_FOUND')
  if (v.rejectedAt) throw new AppError('It was rejected: ask for a value again.', 409, 'REJECTED')
  if (v.approvedAt) throw new AppError('It is already approved.', 409, 'ALREADY_APPROVED')
  if (v.askedById === userId) throw new AppError('You asked for this value. Someone else with inventory approval approves it.', 403, 'SAME_PERSON')
  return tx.floorChallanValue.update({ where: { id }, data: { approvedById: userId, approvedAt: new Date() }, select: valueSelect })
}

/** Reject it, with a reason: a new value can then be asked for. An approved one too, before a challan goes on it again. */
export async function rejectChallanValue(tx: Tx, id: string, reason: string, userId: string) {
  const v = await tx.floorChallanValue.findUnique({ where: { id }, select: { id: true, rejectedAt: true } })
  if (!v) throw new AppError('That value does not exist', 404, 'NOT_FOUND')
  if (v.rejectedAt) throw new AppError('It is already rejected.', 409, 'REJECTED')
  return tx.floorChallanValue.update({ where: { id }, data: { rejectedById: userId, rejectedAt: new Date(), rejectReason: reason }, select: valueSelect })
}
