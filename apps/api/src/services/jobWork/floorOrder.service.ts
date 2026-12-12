import type { Prisma, RateBasis } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { getNumericPreference } from '../../lib/preferences'
import { jobWorkerOf, rateFor } from './order.service'
import { rateWords } from './rates'
import { FLOOR_LIVE } from './floorOrders'

/**
 * The Production Floor's job work (docs/15 §16, Phase 5): its outside steps
 * still run on the floor's screens, by bundle, but each unit's work sits on a
 * job work order made by the same rules as a store order (R55), its challans
 * carry a value per piece (R56), and what comes back is charged and settled by
 * Job Work Out's services (R57).
 */

type Tx = Prisma.TransactionClient

const round4 = (n: number) => Math.round(n * 10000) / 10000

/** The floor counts pieces, so a rate by the piece or the dozen is one it can use. */
const FLOOR_BASES: RateBasis[] = ['PER_PIECE', 'PER_DOZEN']

export type FloorStep = { id: string; name: string; operationId: string; ratePerPiece: Prisma.Decimal | number | null; workstationId: string | null }

/**
 * What a floor order for this step at this unit is agreed at (R55): the rate
 * card first (a line for the unit, the style, or any order of the process);
 * else the MO step's own rate, from its routing; else the process's job-work
 * rate. A card line by the metre or the kilo is passed over — the floor counts
 * pieces. Nothing found: no rate, and billing waits until one is set, as on a
 * store order.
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
 * The floor's order for one MO step at one outside unit (R55): the one still
 * taking pieces, or a new one — released as it is made, since the pieces are
 * leaving now. Numbered on its MO (MO-2627-0001-JW1), as the floor's always were.
 */
export async function floorOrderFor(
  tx: Tx,
  a: { mo: { id: string; moNumber: string; soId: string | null }; step: FloorStep; vendorId: string; expectedBy: Date | null; on: Date; userId: string },
) {
  const live = await tx.jobWorkOrder.findFirst({
    where: { moId: a.mo.id, stepId: a.step.id, vendorId: a.vendorId, source: 'FLOOR', status: { in: [...FLOOR_LIVE] } },
    orderBy: { createdAt: 'asc' },
  })
  if (live) return live
  await jobWorkerOf(tx, a.vendorId)
  const terms = await floorTerms(tx, { moId: a.mo.id, step: a.step, vendorId: a.vendorId, on: a.on })
  const [count, unit] = await Promise.all([
    // JW1, JW2… count the floor's own; a store order for this MO takes none of them.
    tx.jobWorkOrder.count({ where: { moId: a.mo.id, source: 'FLOOR' } }),
    a.step.workstationId ? tx.workstation.findUnique({ where: { id: a.step.workstationId }, select: { id: true, supplierId: true } }) : null,
  ])
  const now = new Date()
  return tx.jobWorkOrder.create({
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
      lossNormPct: terms.lossNormPct,
      // The floor's own count of what comes back is its inspection.
      inspectionRequired: false,
      expectedBy: a.expectedBy ?? (terms.turnaroundDays != null ? new Date(a.on.getTime() + terms.turnaroundDays * 86_400_000) : null),
      createdById: a.userId,
      releasedAt: now,
      releasedById: a.userId,
    },
  })
}

// ─── The value a floor challan carries (R56) ─────────────────

type RouteStep = { id: string; sequence: number; departmentId: string; name: string }

const bomPick = {
  id: true,
  version: true,
  color: true,
  status: true,
  style: { select: { code: true, name: true } },
  lines: { select: { departmentId: true, totalCost: true, customerSupplied: true } },
} as const

/** The MO line's own BOM once approved (it stays its BOM if made obsolete later), else the approved one of its style and colour. */
async function bomOf(tx: Tx, moLineId: string) {
  const line = await tx.mOLine.findUnique({ where: { id: moLineId }, select: { styleId: true, color: true, bom: { select: bomPick } } })
  if (!line) return null
  if (line.bom && line.bom.status !== 'DRAFT') return line.bom
  return tx.bOM.findFirst({
    where: { styleId: line.styleId, status: 'APPROVED', OR: [{ color: line.color }, { colors: { has: line.color } }, { color: null }] },
    orderBy: [{ color: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
    select: bomPick,
  })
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

/** Approve a value typed on a floor challan (R56): someone with inventory approval who did not type it. */
export async function approveTransferValue(tx: Tx, transferId: string, userId: string) {
  const t = await tx.processTransfer.findUnique({
    where: { id: transferId },
    select: { id: true, transferNumber: true, valuePerPiece: true, valueTypedById: true, valueApprovedById: true, status: true },
  })
  if (!t) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
  if (!t.valueTypedById) throw new AppError(`${t.transferNumber}'s value came from the BOM: there is nothing to approve.`, 409, 'NOT_TYPED')
  if (t.valueApprovedById) throw new AppError(`${t.transferNumber}'s value is already approved.`, 409, 'ALREADY_APPROVED')
  if (t.valueTypedById === userId) throw new AppError(`You typed ${t.transferNumber}'s value. Someone else with inventory approval approves it.`, 403, 'SAME_PERSON')
  return tx.processTransfer.update({ where: { id: t.id }, data: { valueApprovedById: userId, valueApprovedAt: new Date() }, select: { id: true, transferNumber: true, valuePerPiece: true, valueApprovedAt: true } })
}
