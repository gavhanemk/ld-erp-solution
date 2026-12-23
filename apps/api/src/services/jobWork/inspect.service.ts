import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { nextDocumentNumber } from '../../lib/docNumber'
import { lockRow } from '../../lib/lockRow'
import { getNumericPreference } from '../../lib/preferences'
import { recordMovement, transferStock } from '../stock.service'
import { cutOffForMove, recordPackageMove, takeFromPackage } from '../package.service'
import { cleanEWayNo, eWayFor } from './eway'
import { firstChallanOf, unitStoreFor } from './sendOut'
import { kindOf, namedReasons } from './lossReasons'
import { assertOurStore } from './ourStore'
import { ensureScrapStore } from './stores'
import { chargeFor, chargeTerms, earnsCharge, kgPerPieceOf, propose, recordCharge, undoChargesOf, type ChargeTerms } from './charges.service'
import { partsForValue } from '../stock.service'
import { afterChallanRollsSent, rollsSentOn } from '../sticker/custody.service'
import { REWORK_HOLD_REF, stickersOfReturnLine } from './rollsBack.service'

/**
 * Inspection of what came back, and rework (docs/15 Phase 3, R27–R33).
 *
 * What comes back on an order that is inspected waits in its store as stock
 * grade Q, "To inspect" (§3). An inspection takes some or all of a receipt
 * line and puts each piece in exactly one place:
 *
 *   passed    Q → A, in the same store or the one picked (ours: not a job
 *             worker's, not transit)
 *   rejected  Q → R, with a reason from Masters → Loss Reasons and who pays,
 *             copied from the reason when saved
 *   B-grade   Q → B, accepted as second quality — at any inspection, and the
 *             way out once the rework rounds are used up
 *   damaged   Q → R in the scrap store (a store of kind Scrap), at the value
 *             frozen on the receipt line for the debit note, with a reason
 *             from Loss Reasons and who pays, as rejected. Disposal, or
 *             handing them to the job worker who pays, is Phase 4's
 *   rework    stays Q until "Send back for rework", a REWORK challan to the
 *             same job worker on the same order line, no new charge (R32),
 *             up to the rework rounds allowed (a setting)
 *
 * They leave the hold in that order — damaged, rejected, B-grade, then passed
 * — so the paisa remainder of the receipt's value stays with the good stock.
 *
 * Phase 4 (owner, 12 Dec 2026): every piece the job worker worked on earns the
 * order's rate — passed, B-grade, rejected, damaged — unless its loss reason
 * says the job worker pays; the charge goes into the pieces' stock value (our
 * own goods). Pieces the job worker pays for make a debit-note proposal at the
 * value frozen on the receipt line (D1) instead. Rework earns nothing until it
 * passes, and then once (R32).
 */

type Tx = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000
const qty = z.number({ invalid_type_error: 'Quantity has to be a number' }).min(0, 'A quantity cannot be below nothing').max(9_999_999, 'That quantity looks like a typo')

// ── What the screens send ────────────────────────────────────────────────────

export const inspectSchema = z.object({
  returnId: z.string().min(1, 'Pick the receipt'),
  inspectionDate: z.coerce.date().optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  requestId: z.string().optional(),
  lines: z
    .array(
      z.object({
        returnLineId: z.string().min(1),
        inspectedQty: z.number().positive('Inspect more than nothing').max(9_999_999),
        passedQty: qty.default(0),
        reworkQty: qty.default(0),
        rejectedQty: qty.default(0),
        /** Why rejected: a reason from Masters → Loss Reasons; who pays comes with it. */
        rejectReasonId: z.string().min(1).optional().nullable(),
        rejectNote: z.string().trim().max(300).optional().nullable(),
        damagedQty: qty.default(0),
        /** Why damaged: as for rejected pieces. */
        damagedReasonId: z.string().min(1).optional().nullable(),
        bGradeQty: qty.default(0),
        /**
         * By sticker (docs/15 §24 B5): which stickers ended where, and how much of each — whole by
         * default, a sticker split between outcomes cut. Left out, each outcome takes this receipt
         * line's own stickers, oldest first, never another receipt's or another owner's.
         */
        stickers: z
          .array(z.object({ packageId: z.string().min(1), outcome: z.enum(['PASSED', 'REWORK', 'REJECTED', 'DAMAGED', 'B_GRADE']), qty: z.number().positive().max(9_999_999) }))
          .max(500)
          .optional(),
        /** Passed goods go here; left out, they stay in the store they came into. */
        passedWarehouseId: z.string().min(1).optional().nullable(),
        /** The process's checklist (R28): every check answered; a failure says on how many, and why. */
        checks: z
          .array(z.object({ check: z.string().min(1).max(100), ok: z.boolean(), qty: qty.optional().nullable(), reason: z.string().trim().max(300).optional().nullable() }))
          .max(30)
          .optional(),
      }),
    )
    .min(1, 'Inspect at least one line')
    .max(50),
})

export const cancelInspectionSchema = z.object({ reason: z.string().trim().min(5, 'Say why — one line is enough').max(500) })

export const reworkSchema = z.object({
  lines: z
    .array(
      z.object({
        returnLineId: z.string().min(1),
        qty: z.number().positive('Send more than nothing').max(9_999_999),
        /** The stickers held for rework that go (docs/15 §24 B5); left out, this line's, oldest first. */
        packageIds: z.array(z.string().min(1)).max(500).optional(),
      }),
    )
    .min(1)
    .max(50),
  expectedBackOn: z.coerce.date().optional().nullable(),
  vehicleNo: z.string().max(20).optional().nullable(),
  transporter: z.string().max(120).optional().nullable(),
  lrNumber: z.string().max(50).optional().nullable(),
  lrDate: z.coerce.date().optional().nullable(),
  eWayBillNo: z.string().trim().max(20).optional().nullable(),
  eWayBillDate: z.coerce.date().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  requestId: z.string().optional(),
})

// ── Stickers follow the grade ────────────────────────────────────────────────

/**
 * The stickers of goods in the hold follow what the inspection decided: whole
 * packages oldest first are re-graded (or emptied when the goods leave stock,
 * or moved to the job worker for rework); a package only partly taken is cut,
 * the part getting a sticker of its own. Goods with no sticker need nothing.
 */
async function shiftStickers(
  tx: Tx,
  a: {
    itemId: string
    warehouseId: string
    qty: number
    fromGrade: string
    /** null: the goods leave stock (damaged). */
    toGrade: string | null
    toWarehouseId?: string | null
    notes: string
    ref: { referenceType: string; referenceId: string; referenceNumber: string }
    userId: string | null
    /** Whose stock it is: a customer's roll is never regraded for ours, or the other way (docs/15 §24 B5). */
    owner: { ownership: 'OWNED' | 'CUSTOMER_OWNED'; ownerCustomerId: string | null }
    /** The stickers named, and how much of each: exactly these. */
    exact?: Array<{ id: string; qty: number }>
    /** This receipt line's own stickers: taken first, oldest first. */
    pool?: string[]
  },
) {
  const select = { id: true, code: true, qty: true, itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, packType: true, packUnit: true, lotNo: true, rack: true, sourceId: true, sourceRef: true, grnLineId: true, grade: true, status: true } as const
  let pkgs: Array<Prisma.StockPackageGetPayload<{ select: typeof select }> & { want?: number }>
  if (a.exact?.length) {
    const found = await tx.stockPackage.findMany({ where: { id: { in: a.exact.map((e) => e.id) } }, select })
    pkgs = a.exact.map((e) => {
      const p = found.find((x) => x.id === e.id)
      if (!p || p.status !== 'IN_STOCK' || p.warehouseId !== a.warehouseId || p.grade !== a.fromGrade || p.itemId !== a.itemId) {
        throw new AppError(`${p?.code ?? 'A sticker named'} is not ${a.fromGrade === 'Q' ? 'waiting for inspection' : `grade ${a.fromGrade}`} in that store.`, 409, 'STICKER_NOT_THERE')
      }
      if (p.ownership !== a.owner.ownership || (p.ownerCustomerId ?? null) !== (a.owner.ownerCustomerId ?? null)) throw new AppError(`${p.code} is another owner's stock.`, 409, 'OTHER_OWNER')
      if (e.qty > Number(p.qty) + 0.0005) throw new AppError(`${p.code} holds ${Number(p.qty)}, not ${e.qty}.`, 400, 'OVER_PACKAGE')
      return { ...p, want: e.qty }
    })
  } else {
    pkgs = await tx.stockPackage.findMany({
      where: { itemId: a.itemId, warehouseId: a.warehouseId, grade: a.fromGrade, status: 'IN_STOCK', ownership: a.owner.ownership, ownerCustomerId: a.owner.ownerCustomerId },
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
      select,
    })
    if (a.pool?.length) {
      const pool = new Set(a.pool)
      pkgs = [...pkgs.filter((p) => pool.has(p.id)), ...pkgs.filter((p) => !pool.has(p.id))]
    }
  }
  let left = round3(a.qty)
  const moved: string[] = []
  for (const p of pkgs) {
    if (left <= 0.0005) break
    const has = round3(Number(p.qty))
    const take = round3(Math.min(p.want ?? has, has, left))
    left = round3(left - take)
    if (a.toGrade === null) {
      await takeFromPackage(tx, p, take, { notes: a.notes, userId: a.userId, ...a.ref })
      continue
    }
    const moving = a.toWarehouseId && a.toWarehouseId !== a.warehouseId ? a.toWarehouseId : null
    const part = take < has - 0.0005 ? await cutOffForMove(tx, p, take, { notes: a.notes, userId: a.userId, toWarehouseId: moving ?? a.warehouseId, ...a.ref }) : null
    const id = part?.id ?? p.id
    moved.push(id)
    await tx.stockPackage.update({ where: { id }, data: { grade: a.toGrade, ...(moving ? { warehouseId: moving, rack: null } : {}) } })
    await recordPackageMove(tx, {
      packageId: id,
      type: moving ? 'TRANSFERRED' : a.toGrade === 'A' ? 'RELEASED' : 'EDITED',
      qty: take,
      balanceAfter: take,
      warehouseId: a.warehouseId,
      toWarehouseId: moving,
      notes: a.notes,
      userId: a.userId,
      ...a.ref,
    })
  }
  return moved
}

// ── Reading ──────────────────────────────────────────────────────────────────

/** How much of each receipt line has been inspected, and sent back for rework. */
async function inspectedOf(db: Tx, returnLineIds: string[]) {
  const rows = await db.jobWorkInspectionLine.findMany({
    where: { returnLineId: { in: returnLineIds }, inspection: { cancelledAt: null } },
    select: { returnLineId: true, inspectedQty: true, reworkQty: true },
  })
  const inspected = new Map<string, number>()
  const rework = new Map<string, number>()
  for (const r of rows) {
    inspected.set(r.returnLineId, round3((inspected.get(r.returnLineId) ?? 0) + Number(r.inspectedQty)))
    rework.set(r.returnLineId, round3((rework.get(r.returnLineId) ?? 0) + Number(r.reworkQty)))
  }
  return { inspected, rework }
}

type ReworkKeyed = { id: string; itemId: string; orderLineId: string | null; challanLine: { itemId: string; sizeId: string | null; orderLineId: string | null } }

/** One piece of goods on a receipt: the order line, item and size a rework challan line also carries. */
const reworkKey = (orderLineId: string | null, itemId: string, sizeId: string | null) => `${orderLineId ?? ''}|${itemId}|${sizeId ?? ''}`
const keyOfReturnLine = (l: ReworkKeyed) => reworkKey(l.orderLineId ?? l.challanLine.orderLineId, l.itemId, l.itemId === l.challanLine.itemId ? l.challanLine.sizeId : null)

/**
 * What of each receipt line's rework pieces is still held: rework recorded less
 * what went back, matched by order line, item and size (two sizes of one style
 * never share), and shared between lines of the same kind in line order.
 */
async function reworkHeldByLine(db: Tx, returnId: string, lines: ReworkKeyed[], rework: Map<string, number>) {
  const rows = await db.jobWorkChallanLine.findMany({
    where: { challan: { reworkOfReturnId: returnId, status: { not: 'CANCELLED' } } },
    select: { itemId: true, sizeId: true, orderLineId: true, qty: true },
  })
  const sent = new Map<string, number>()
  for (const r of rows) {
    const k = reworkKey(r.orderLineId, r.itemId, r.sizeId)
    sent.set(k, round3((sent.get(k) ?? 0) + Number(r.qty)))
  }
  const held = new Map<string, number>()
  for (const l of lines) {
    const k = keyOfReturnLine(l)
    const own = rework.get(l.id) ?? 0
    const taken = Math.min(own, sent.get(k) ?? 0)
    sent.set(k, round3((sent.get(k) ?? 0) - taken))
    held.set(l.id, round3(own - taken))
  }
  return held
}

/**
 * What waits for inspection, and what is held for rework, line by line —
 * with the process's checklist and whether the rework rounds allow another.
 */
export async function toInspect(db: Tx, q: { jobWorkerId?: string | null }) {
  const limit = await getNumericPreference('jobWorkReworkRounds', 2)
  const lines = await db.jobWorkReturnLine.findMany({
    where: { inspectionStatus: 'TO_INSPECT', jobWorkReturn: { cancelledAt: null, ...(q.jobWorkerId ? { jobWorkerId: q.jobWorkerId } : {}) } },
    orderBy: { jobWorkReturn: { returnDate: 'asc' } },
    select: {
      id: true,
      receivedQty: true,
      valuePerUnit: true,
      item: { select: { id: true, code: true, name: true, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } } },
      warehouse: { select: { id: true, name: true } },
      jobWorkReturn: { select: { id: true, returnNumber: true, returnDate: true, theirChallanNo: true, jobWorker: { select: { id: true, name: true } } } },
      challanLine: { select: { reworkRound: true, challan: { select: { challanNumber: true } } } },
      orderLine: { select: { order: { select: { id: true, orderNumber: true, operation: { select: { name: true, inspectionChecks: true } } } } } },
    },
  })
  const { inspected } = await inspectedOf(db, lines.map((l) => l.id))
  // The stickers each line's goods wait on, to name at inspection (docs/15 §24 B5): not those held for rework.
  const stickersOf = new Map<string, Array<{ id: string; code: string; qty: number }>>()
  for (const l of lines) {
    const pool = await stickersOfReturnLine(db, l.id, { warehouseId: l.warehouse.id, grade: 'Q' })
    if (!pool.length) continue
    const held = new Set((await reworkHeldStickers(db, l.jobWorkReturn.id, l.id, l.warehouse.id)).map((p) => p.id))
    stickersOf.set(l.id, pool.filter((p) => !held.has(p.id)).map((p) => ({ id: p.id, code: p.code, qty: round3(Number(p.qty)) })))
  }
  return lines
    .map((l) => ({
      returnLineId: l.id,
      /** Its stickers waiting there, oldest first: say which passed, went for rework or failed. */
      stickers: stickersOf.get(l.id) ?? [],
      returnId: l.jobWorkReturn.id,
      returnNumber: l.jobWorkReturn.returnNumber,
      returnDate: l.jobWorkReturn.returnDate,
      theirChallanNo: l.jobWorkReturn.theirChallanNo,
      jobWorker: l.jobWorkReturn.jobWorker,
      challanNumber: l.challanLine.challan.challanNumber,
      order: l.orderLine?.order ? { id: l.orderLine.order.id, orderNumber: l.orderLine.order.orderNumber } : null,
      process: l.orderLine?.order.operation?.name ?? null,
      checks: l.orderLine?.order.operation?.inspectionChecks ?? [],
      item: { id: l.item.id, code: l.item.code, name: l.item.name, uom: l.item.uom },
      /** Which loss reasons apply to it: fabric's, or pieces'. */
      kind: kindOf(l.item),
      store: l.warehouse,
      received: Number(l.receivedQty),
      inspected: inspected.get(l.id) ?? 0,
      toInspect: round3(Number(l.receivedQty) - (inspected.get(l.id) ?? 0)),
      valuePerUnit: l.valuePerUnit == null ? null : Number(l.valuePerUnit),
      reworkRound: l.challanLine.reworkRound,
      /** Another round of rework is allowed (R33). */
      reworkAllowed: l.challanLine.reworkRound < limit,
    }))
    .filter((l) => l.toInspect > 0.0005)
}

/** Rework pieces still in the hold, waiting to go back (R32). */
export async function reworkHeld(db: Tx, q: { jobWorkerId?: string | null }) {
  const rows = await db.jobWorkInspectionLine.findMany({
    where: { reworkQty: { gt: 0 }, inspection: { cancelledAt: null, jobWorkReturn: { cancelledAt: null, ...(q.jobWorkerId ? { jobWorkerId: q.jobWorkerId } : {}) } } },
    select: {
      returnLine: {
        select: {
          id: true,
          itemId: true,
          orderLineId: true,
          returnId: true,
          item: { select: { code: true, name: true, uom: { select: { symbol: true } } } },
          warehouse: { select: { id: true, name: true } },
          jobWorkReturn: { select: { returnNumber: true, jobWorker: { select: { id: true, name: true } } } },
          challanLine: { select: { reworkRound: true, itemId: true, sizeId: true, orderLineId: true } },
          orderLine: { select: { order: { select: { id: true, orderNumber: true } } } },
        },
      },
    },
  })
  const byLine = new Map<string, (typeof rows)[number]['returnLine']>()
  for (const r of rows) byLine.set(r.returnLine.id, r.returnLine)
  const { rework } = await inspectedOf(db, [...byLine.keys()])
  const heldOf = new Map<string, number>()
  for (const returnId of new Set([...byLine.values()].map((l) => l.returnId))) {
    const held = await reworkHeldByLine(db, returnId, [...byLine.values()].filter((l) => l.returnId === returnId), rework)
    for (const [id, n] of held) heldOf.set(id, n)
  }
  const out = []
  for (const l of byLine.values()) {
    const held = heldOf.get(l.id) ?? 0
    if (held > 0.0005) {
      // The stickers held for rework on it: what Send back for rework sends (docs/15 §24 B5).
      const stickers = (await reworkHeldStickers(db, l.returnId, l.id, l.warehouse.id)).map((p) => ({ id: p.id, code: p.code, qty: round3(Number(p.qty)) }))
      out.push({
        returnLineId: l.id,
        stickers,
        returnId: l.returnId,
        returnNumber: l.jobWorkReturn.returnNumber,
        jobWorker: l.jobWorkReturn.jobWorker,
        order: l.orderLine?.order ?? null,
        item: l.item,
        store: l.warehouse,
        held,
        nextRound: l.challanLine.reworkRound + 1,
      })
    }
  }
  return out
}

// ── Inspect ──────────────────────────────────────────────────────────────────

export async function inspect(tx: Tx, data: z.infer<typeof inspectSchema>, userId: string) {
  await lockRow(tx, 'jobWorkReturn', data.returnId)
  const r = await tx.jobWorkReturn.findUnique({
    where: { id: data.returnId },
    select: {
      id: true,
      returnNumber: true,
      returnDate: true,
      cancelledAt: true,
      jobWorker: { select: { name: true } },
      lines: {
        select: {
          id: true,
          itemId: true,
          warehouseId: true,
          receivedQty: true,
          rejectedQty: true,
          weightKg: true,
          valuePerUnit: true,
          inspectionStatus: true,
          orderLineId: true,
          item: { select: { name: true, category: { select: { name: true, parent: { select: { name: true } } } } } },
          challanLine: { select: { reworkRound: true, ownership: true, ownerCustomerId: true, sizeId: true, itemId: true } },
          orderLine: { select: { order: { select: { operation: { select: { inspectionChecks: true } } } } } },
        },
      },
    },
  })
  if (!r) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  if (r.cancelledAt) throw new AppError(`${r.returnNumber} is cancelled.`, 409, 'CANCELLED')
  const limit = await getNumericPreference('jobWorkReworkRounds', 2)
  const { inspected } = await inspectedOf(tx, r.lines.map((l) => l.id))
  const asked = new Map<string, number>()
  // The loss reasons named, read once: who pays is copied from each when saved.
  const { reasons, check: reasonFor } = await namedReasons(
    tx,
    data.lines.flatMap((l) => [l.rejectedQty > 0 ? l.rejectReasonId : null, l.damagedQty > 0 ? l.damagedReasonId : null]),
  )

  for (const l of data.lines) {
    const line = r.lines.find((x) => x.id === l.returnLineId)
    if (!line) throw new AppError(`That line is not on ${r.returnNumber}.`, 400, 'NOT_ON_RECEIPT')
    if (line.inspectionStatus !== 'TO_INSPECT') {
      throw new AppError(`${line.item.name} on ${r.returnNumber} ${line.inspectionStatus === 'INSPECTED' ? 'is already inspected' : 'needs no inspection'}.`, 409, 'NOT_TO_INSPECT')
    }
    const now = round3((asked.get(line.id) ?? 0) + l.inspectedQty)
    asked.set(line.id, now)
    const left = round3(Number(line.receivedQty) - (inspected.get(line.id) ?? 0))
    if (now > left + 1e-9) throw new AppError(`${line.item.name}: ${left} is still to inspect on ${r.returnNumber}, and ${now} is being inspected.`, 400, 'OVER_INSPECT')
    const ends = round3(l.passedQty + l.reworkQty + l.rejectedQty + l.damagedQty + l.bGradeQty)
    if (ends !== round3(l.inspectedQty)) {
      throw new AppError(
        `${line.item.name}: ${l.passedQty} passed + ${l.reworkQty} rework + ${l.rejectedQty} rejected + ${l.damagedQty} damaged + ${l.bGradeQty} B-grade is ${ends}, but ${l.inspectedQty} was inspected. Every piece ends in one place.`,
        400,
        'INSPECTION_NOT_ACCOUNTED',
      )
    }
    // Every rejected or damaged line says why, and so who pays (Loss Reasons).
    if (l.rejectedQty > 0 && !l.rejectReasonId) throw new AppError(`${line.item.name}: say why ${l.rejectedQty} were rejected — pick a loss reason.`, 400, 'REJECT_REASON')
    if (l.damagedQty > 0 && !l.damagedReasonId) throw new AppError(`${line.item.name}: say why ${l.damagedQty} were damaged — pick a loss reason.`, 400, 'DAMAGE_REASON')
    if (l.rejectedQty > 0) reasonFor(l.rejectReasonId, line.item.name, kindOf(line.item), 'rejection')
    if (l.damagedQty > 0) reasonFor(l.damagedReasonId, line.item.name, kindOf(line.item), 'damage')
    if (l.reworkQty > 0 && line.challanLine.reworkRound >= limit) {
      throw new AppError(
        `${line.item.name} has been back for rework ${line.challanLine.reworkRound} ${line.challanLine.reworkRound === 1 ? 'time' : 'times'}, the most allowed (Settings → Preferences → Job work). Reject these pieces or accept them as B-grade.`,
        400,
        'REWORK_LIMIT',
      )
    }
    // The process's checklist (R28): every check answered; a failure on how many, and why.
    const wanted = line.orderLine?.order.operation?.inspectionChecks ?? []
    if (wanted.length) {
      const given = new Map((l.checks ?? []).map((c) => [c.check, c]))
      const missing = wanted.filter((w) => !given.has(w))
      if (missing.length) throw new AppError(`${line.item.name}: answer the checks ${missing.join(', ')} — passed or failed.`, 400, 'CHECKS_MISSING')
    }
    for (const c of l.checks ?? []) {
      if (!c.ok && (!(Number(c.qty) > 0) || (c.reason ?? '').trim().length < 3)) {
        throw new AppError(`${line.item.name}: "${c.check}" failed — say on how many pieces, and why.`, 400, 'CHECK_FAILURE_REASON')
      }
    }
    if (l.passedWarehouseId && l.passedQty > 0) await assertOurStore(tx, l.passedWarehouseId, 'Passed goods')
    // By sticker: each outcome's stickers add up to it, each one of this line's own (docs/15 §24 B5).
    if (l.stickers?.length) {
      const pool = await stickersOfReturnLine(tx, line.id, { warehouseId: line.warehouseId, grade: 'Q' })
      const byId = new Map(pool.map((p) => [p.id, p]))
      const per = new Map<string, number>()
      for (const x of l.stickers) {
        const p = byId.get(x.packageId)
        if (!p) throw new AppError(`A sticker named is not waiting for inspection on ${line.item.name} of ${r.returnNumber}.`, 400, 'NOT_ON_LINE')
        per.set(p.id, round3((per.get(p.id) ?? 0) + x.qty))
        if ((per.get(p.id) ?? 0) > Number(p.qty) + 0.0005) throw new AppError(`${p.code} holds ${Number(p.qty)}; more than that is named for it.`, 400, 'OVER_PACKAGE')
      }
      const sumOf = (o: string) => round3(l.stickers!.filter((x) => x.outcome === o).reduce((t, x) => t + x.qty, 0))
      for (const [o, want, words] of [
        ['PASSED', l.passedQty, 'passed'],
        ['REWORK', l.reworkQty, 'rework'],
        ['REJECTED', l.rejectedQty, 'rejected'],
        ['DAMAGED', l.damagedQty, 'damaged'],
        ['B_GRADE', l.bGradeQty, 'B-grade'],
      ] as const) {
        if (Math.abs(sumOf(o) - round3(want)) > 0.0005) throw new AppError(`${line.item.name}: the stickers named ${words} come to ${sumOf(o)}, but ${want} is ${words}.`, 400, 'STICKERS_NOT_ACCOUNTED')
      }
    }
  }

  // Damaged pieces go to the scrap store (owner, 12 Dec 2026), made with the first of them when there is none (14 Dec 2026).
  const scrap = data.lines.some((l) => l.damagedQty > 0) ? await ensureScrapStore(tx, { userId, why: 'the first damaged pieces at inspection' }) : null

  const when = data.inspectionDate ?? new Date()
  if (when.getTime() < r.returnDate.getTime() - 24 * 3600 * 1000) {
    throw new AppError(`${r.returnNumber} came back on ${r.returnDate.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}: it cannot be inspected before that.`, 400, 'BEFORE_RECEIPT')
  }
  const inspectionNumber = await nextDocumentNumber(tx, 'JWQ', when)
  const made = await tx.jobWorkInspection.create({
    data: { inspectionNumber, returnId: r.id, inspectionDate: when, inspectorId: userId, notes: data.notes ?? null },
  })
  // One by one, so each line's charges and proposals can name it.
  const madeLines: string[] = []
  for (const l of data.lines) {
    madeLines.push(
      (
        await tx.jobWorkInspectionLine.create({
          select: { id: true },
          data: {
          inspectionId: made.id,
          returnLineId: l.returnLineId,
          inspectedQty: l.inspectedQty,
          passedQty: l.passedQty,
          reworkQty: l.reworkQty,
          rejectedQty: l.rejectedQty,
          rejectReasonId: l.rejectedQty > 0 ? l.rejectReasonId! : null,
          rejectPaidBy: l.rejectedQty > 0 ? reasons.get(l.rejectReasonId!)!.paidBy : null,
          rejectNote: l.rejectNote ?? null,
          damagedQty: l.damagedQty,
          damagedReasonId: l.damagedQty > 0 ? l.damagedReasonId! : null,
          damagedPaidBy: l.damagedQty > 0 ? reasons.get(l.damagedReasonId!)!.paidBy : null,
          bGradeQty: l.bGradeQty,
          checks: (l.checks ?? []) as Prisma.InputJsonValue,
          passedWarehouseId: l.passedQty > 0 ? (l.passedWarehouseId ?? null) : null,
          },
        })
      ).id,
    )
  }
  // Each order line's terms for charging, read once.
  const termsOf = new Map<string, ChargeTerms>()
  for (const line of r.lines) if (line.orderLineId && !termsOf.has(line.orderLineId)) termsOf.set(line.orderLineId, await chargeTerms(tx, line.orderLineId))

  // The stock follows: out of the hold, into where each piece ended.
  const ref = { referenceType: 'JOB_WORK_INSPECTION', referenceId: made.id, referenceNumber: inspectionNumber }
  let charged = 0
  let missingRate = false
  for (const [k, l] of data.lines.entries()) {
    const line = r.lines.find((x) => x.id === l.returnLineId)!
    const inspectionLineId = madeLines[k]
    const orderTerms = line.orderLineId ? termsOf.get(line.orderLineId) : undefined
    // Washed by the kg: the pieces are charged at what this receipt line weighed.
    const terms = orderTerms ? { ...orderTerms, kgPerPiece: kgPerPieceOf(line) } : undefined
    const ours = line.challanLine.ownership === 'OWNED'
    const key = {
      itemId: line.itemId,
      warehouseId: line.warehouseId,
      ownership: line.challanLine.ownership,
      ownerCustomerId: line.challanLine.ownerCustomerId,
      sizeId: line.itemId === line.challanLine.itemId ? line.challanLine.sizeId : null,
    }
    // The share the receipt put it in on (multi-brand), both ways.
    const brandId =
      (await tx.stockLedger.findFirst({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: r.id, itemId: line.itemId, warehouseId: line.warehouseId, grade: 'Q', inQty: { gt: 0 } }, select: { brandId: true } }))?.brandId ?? null
    // Out of the hold and in where it ended, in exactly the parts it went out in.
    // Out of the hold and in where it ended: in exactly the parts it went out in, or,
    // when the job worker earned a charge on it (our own goods), at that value + the charge (R46).
    // This line's own stickers, and those named per outcome (docs/15 §24 B5).
    const pool = (await stickersOfReturnLine(tx, line.id, { warehouseId: line.warehouseId, grade: 'Q' })).map((p) => p.id)
    const owner = { ownership: line.challanLine.ownership, ownerCustomerId: line.challanLine.ownerCustomerId }
    const named = (o: string) => (l.stickers ?? []).filter((x) => x.outcome === o).map((x) => ({ id: x.packageId, qty: x.qty }))
    const stickersFor = (o: string) => ({ owner, ...(named(o).length ? { exact: named(o) } : { pool }) })
    let outcome = 'PASSED'
    const regrade = async (q: number, to: string, words: string, into?: string | null, atRate?: number, earns = false) => {
      if (q <= 0) return
      const out = await recordMovement(tx, { ...key, brandId, transactionType: 'TRANSFER', direction: 'OUT', qty: q, grade: 'Q', ...(atRate !== undefined ? { atRate } : {}), referenceType: ref.referenceType, referenceId: made.id, transactionDate: when, notes: `${inspectionNumber}: ${words}`, stickers: 'caller', ignoreReservations: true, earlierDate: 'move-up' })
      const charge = earns && terms ? chargeFor(terms, q) : null
      const add = ours && charge?.amount != null ? charge.amount : 0
      const parts = add > 0 ? partsForValue(q, out.parts.reduce((t, p) => t + p.qty * p.unitRate, 0) + add) : out.parts
      await recordMovement(tx, { ...key, brandId, warehouseId: into ?? line.warehouseId, transactionType: 'TRANSFER', direction: 'IN', qty: q, parts, grade: to, referenceType: ref.referenceType, referenceId: made.id, transactionDate: when, notes: `${inspectionNumber}: ${words}${add > 0 ? ` + ₹${add.toFixed(2)} job work charge` : ''}`, earlierDate: 'move-up' })
      await shiftStickers(tx, { itemId: line.itemId, warehouseId: line.warehouseId, qty: q, fromGrade: 'Q', toGrade: to, toWarehouseId: into ?? null, notes: `${inspectionNumber}: ${words}`, ref, userId, ...stickersFor(outcome) })
      if (earns && terms) {
        const made2 = await recordCharge(tx, { terms, source: 'INSPECTION', pieces: q, returnLineId: line.id, inspectionLineId, warehouseId: into ?? line.warehouseId, grade: to, chargeDate: when, valueAdded: add })
        if (made2?.amount != null) charged += Number(made2.amount)
        if (made2 && made2.amount == null) missingRate = true
      }
    }
    // Damaged first, at the value frozen for the debit note (our own goods; a customer's carry none of ours),
    // to the scrap store as rejected; then rejected, B-grade, and passed last, so the paisa remainder stays
    // with the good stock (owner, 12 Dec 2026).
    const frozen = line.challanLine.ownership === 'OWNED' && line.valuePerUnit != null ? Number(line.valuePerUnit) : undefined
    const damagedPaidBy = l.damagedQty > 0 ? reasons.get(l.damagedReasonId!)!.paidBy : null
    const rejectPaidBy = l.rejectedQty > 0 ? reasons.get(l.rejectReasonId!)!.paidBy : null
    outcome = 'DAMAGED'
    await regrade(l.damagedQty, 'R', `damaged at ${r.jobWorker?.name ?? 'the job worker'} (${reasons.get(l.damagedReasonId ?? '')?.name ?? 'no reason'}), to ${scrap?.name ?? 'the scrap store'}`, scrap?.id, frozen, earnsCharge(damagedPaidBy))
    outcome = 'REJECTED'
    await regrade(l.rejectedQty, 'R', `rejected (${reasons.get(l.rejectReasonId ?? '')?.name ?? 'no reason'})`, null, undefined, earnsCharge(rejectPaidBy))
    outcome = 'B_GRADE'
    await regrade(l.bGradeQty, 'B', 'accepted as B-grade', null, undefined, true)
    outcome = 'PASSED'
    await regrade(l.passedQty, 'A', 'passed', l.passedWarehouseId, undefined, true)
    // Held for rework, last: what the outcomes above left of this line's stickers (or those named) stay
    // in the hold, marked, so Send back for rework sends exactly these (docs/15 §24 B5).
    if (l.reworkQty > 0) {
      await shiftStickers(tx, { itemId: line.itemId, warehouseId: line.warehouseId, qty: l.reworkQty, fromGrade: 'Q', toGrade: 'Q', toWarehouseId: null, notes: `${inspectionNumber}: held for rework`, ref: { referenceType: REWORK_HOLD_REF, referenceId: made.id, referenceNumber: inspectionNumber }, userId, ...stickersFor('REWORK') })
    }
    // What the job worker pays for: a debit-note proposal at the value frozen on the receipt line (D1) —
    // for a customer's goods, the value their challan carried, though none of it is ours in stock.
    const claim = line.valuePerUnit != null && Number(line.valuePerUnit) > 0 ? Number(line.valuePerUnit) : undefined
    if (terms && claim !== undefined) {
      if (l.damagedQty > 0 && !earnsCharge(damagedPaidBy)) {
        await propose(tx, { terms, kind: 'DAMAGED', qty: l.damagedQty, valuePerUnit: claim, returnLineId: line.id, inspectionLineId, reasonId: l.damagedReasonId, warehouseId: scrap?.id ?? null, grade: 'R' })
      }
      if (l.rejectedQty > 0 && !earnsCharge(rejectPaidBy)) {
        await propose(tx, { terms, kind: 'REJECTED', qty: l.rejectedQty, valuePerUnit: claim, returnLineId: line.id, inspectionLineId, reasonId: l.rejectReasonId, warehouseId: line.warehouseId, grade: 'R' })
      }
    }
  }

  // Fully inspected lines are done; part-inspected wait for the rest.
  const after = await inspectedOf(tx, r.lines.map((l) => l.id))
  for (const line of r.lines) {
    if (line.inspectionStatus !== 'TO_INSPECT') continue
    if ((after.inspected.get(line.id) ?? 0) >= Number(line.receivedQty) - 0.0005) await tx.jobWorkReturnLine.update({ where: { id: line.id }, data: { inspectionStatus: 'INSPECTED' } })
  }
  // A lump-sum order charges once, when nothing is out and nothing waits for inspection.
  const { chargeLumpSumIfDone } = await import('./settle.service')
  for (const t of termsOf.values()) await chargeLumpSumIfDone(tx, t.orderId)
  return { id: made.id, inspectionNumber, returnNumber: r.returnNumber, scrapStore: scrap?.name ?? null, charged: Math.round(charged * 100) / 100, rateMissing: missingRate }
}

/**
 * Cancel an inspection (R31): only while nothing it passed has moved on, no
 * rework from the receipt has gone back, and (Phase 4) none of its charges is
 * billed. Its stock goes back into the hold.
 */
export async function cancelInspection(tx: Tx, id: string, reason: string, userId: string) {
  // The receipt first, as inspecting and Send back for rework lock it: a cancel and an inspection of the rest wait for each other.
  const head = await tx.jobWorkInspection.findUnique({ where: { id }, select: { returnId: true } })
  if (head) await lockRow(tx, 'jobWorkReturn', head.returnId)
  await lockRow(tx, 'jobWorkInspection', id)
  const q = await tx.jobWorkInspection.findUnique({
    where: { id },
    select: { id: true, inspectionNumber: true, cancelledAt: true, returnId: true, lines: { select: { id: true, returnLineId: true } } },
  })
  if (!q) throw new AppError('That inspection does not exist', 404, 'NOT_FOUND')
  if (q.cancelledAt) throw new AppError(`${q.inspectionNumber} is already cancelled.`, 409, 'ALREADY_CANCELLED')
  const rework = await tx.jobWorkChallan.findFirst({ where: { reworkOfReturnId: q.returnId, status: { not: 'CANCELLED' } }, select: { challanNumber: true } })
  if (rework) throw new AppError(`Rework from this receipt went back on ${rework.challanNumber}. Cancel that challan first.`, 409, 'REWORK_SENT')
  const { assertStockUnused } = await import('../stock.service')
  await assertStockUnused(tx, { referenceId: q.id, label: q.inspectionNumber, suggestion: 'Bring the goods back into the store first, or correct the stock with a stock adjustment.' })
  // Its charges go with it, unless billed; its proposals too, unless a debit note was raised (R31).
  await undoChargesOf(tx, { inspectionLineIds: q.lines.map((l) => l.id) }, q.inspectionNumber)

  const why = `${q.inspectionNumber} cancelled: ${reason}`
  const rows = await tx.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_INSPECTION', referenceId: q.id }, orderBy: { createdAt: 'asc' } })
  // The hold each item left: where it, and its stickers, go back to.
  const holdOf = new Map(rows.filter((x) => Number(x.outQty) > 0 && x.grade === 'Q').map((x) => [x.itemId, x.warehouseId]))
  const ref = { referenceType: 'JOB_WORK_INSPECTION_CANCELLED', referenceId: q.id, referenceNumber: q.inspectionNumber }
  // What it put in comes out; what it took out of the hold goes back in.
  for (const x of rows.filter((x) => Number(x.inQty) > 0)) {
    await recordMovement(tx, { brandId: x.brandId, itemId: x.itemId, warehouseId: x.warehouseId, sizeId: x.sizeId, grade: x.grade, ownership: x.ownership, ownerCustomerId: x.ownerCustomerId, transactionType: 'TRANSFER', direction: 'OUT', qty: Number(x.inQty), referenceType: ref.referenceType, referenceId: q.id, notes: why, stickers: 'caller', ignoreReservations: true, earlierDate: 'move-up' })
    const hold = holdOf.get(x.itemId)
    // Exactly the stickers this inspection moved there, back to the hold (docs/15 §24 B6).
    const movedHere = await tx.stockPackage.findMany({
      where: { itemId: x.itemId, warehouseId: x.warehouseId, grade: x.grade, status: 'IN_STOCK', ownership: x.ownership, ownerCustomerId: x.ownerCustomerId, moves: { some: { referenceType: 'JOB_WORK_INSPECTION', referenceId: q.id } } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, qty: true },
    })
    let need = Number(x.inQty)
    const exact = movedHere.flatMap((p) => {
      if (need <= 0.0005) return []
      const t = Math.min(Number(p.qty), need)
      need = round3(need - t)
      return [{ id: p.id, qty: t }]
    })
    await shiftStickers(tx, { itemId: x.itemId, warehouseId: x.warehouseId, qty: Number(x.inQty), fromGrade: x.grade, toGrade: 'Q', toWarehouseId: hold && hold !== x.warehouseId ? hold : null, notes: why, ref, userId, owner: { ownership: x.ownership, ownerCustomerId: x.ownerCustomerId }, ...(exact.length ? { exact } : {}) })
  }
  for (const x of rows.filter((x) => Number(x.outQty) > 0)) {
    await recordMovement(tx, { brandId: x.brandId, itemId: x.itemId, warehouseId: x.warehouseId, sizeId: x.sizeId, grade: x.grade, ownership: x.ownership, ownerCustomerId: x.ownerCustomerId, transactionType: 'TRANSFER', direction: 'IN', qty: Number(x.outQty), unitRate: Number(x.unitRate ?? 0), referenceType: ref.referenceType, referenceId: q.id, notes: why, earlierDate: 'move-up' })
  }
  // Passed into another store, or damaged into the scrap store: their stickers came back with them above.
  await tx.jobWorkInspection.update({ where: { id: q.id }, data: { cancelledAt: new Date(), cancelledById: userId, cancelReason: reason } })
  await tx.jobWorkReturnLine.updateMany({ where: { id: { in: q.lines.map((l) => l.returnLineId) }, inspectionStatus: 'INSPECTED' }, data: { inspectionStatus: 'TO_INSPECT' } })
  // Pieces waiting for inspection again: a lump-sum order charged when it completed is not complete any more.
  const orderId = (await tx.jobWorkReturn.findUnique({ where: { id: q.returnId }, select: { challan: { select: { orderId: true } } } }))?.challan.orderId
  if (orderId) await (await import('./settle.service')).undoLumpSumIfReopened(tx, orderId)
  return { id: q.id, inspectionNumber: q.inspectionNumber }
}

// ── Send back for rework ─────────────────────────────────────────────────────

/**
 * The stickers an inspection of this receipt (not cancelled) held for rework on one of its lines,
 * still in the hold: what Send back for rework sends (docs/15 §24 B5).
 */
async function reworkHeldStickers(tx: Tx, returnId: string, returnLineId: string, warehouseId: string) {
  const pool = await stickersOfReturnLine(tx, returnLineId, { warehouseId, grade: 'Q' })
  if (!pool.length) return []
  const marks = await tx.stockPackageMove.findMany({ where: { packageId: { in: pool.map((p) => p.id) }, referenceType: REWORK_HOLD_REF }, select: { packageId: true, referenceId: true } })
  const live = new Set(
    (await tx.jobWorkInspection.findMany({ where: { id: { in: [...new Set(marks.map((m) => m.referenceId!).filter(Boolean))] }, returnId, cancelledAt: null }, select: { id: true } })).map((q) => q.id),
  )
  const held = new Set(marks.filter((m) => m.referenceId && live.has(m.referenceId)).map((m) => m.packageId))
  return pool.filter((p) => held.has(p.id))
}

/** A calendar year after a day: section 143's "within one year". */
function yearAfter(d: Date) {
  const out = new Date(d)
  out.setFullYear(out.getFullYear() + 1)
  return out
}

/**
 * Send back for rework (R32, R33): the rework pieces of a receipt go back to
 * the job worker on a REWORK challan — the same order line, from the hold, no
 * new charge. Each time is a round; past the limit they are rejected or taken
 * as B-grade instead. A fresh dispatch of goods that came back: its own GST
 * date, and its print names the receipt (R11).
 */
export async function sendForRework(tx: Tx, returnId: string, data: z.infer<typeof reworkSchema>, user: { id: string }) {
  await lockRow(tx, 'jobWorkReturn', returnId)
  const r = await tx.jobWorkReturn.findUnique({
    where: { id: returnId },
    select: {
      id: true,
      returnNumber: true,
      cancelledAt: true,
      challan: { select: { id: true, jobWorkerId: true, process: true, orderId: true, soId: true, moId: true, jobWorker: { select: { name: true, isActive: true } } } },
      lines: {
        select: {
          id: true,
          itemId: true,
          warehouseId: true,
          valuePerUnit: true,
          orderLineId: true,
          item: { select: { name: true, hsnCode: true, isToolOrDie: true } },
          challanLine: { select: { reworkRound: true, ownership: true, ownerCustomerId: true, sizeId: true, itemId: true, orderLineId: true, declaredUnitValue: true, gstBaseDate: true, gstReturnBy: true } },
        },
      },
    },
  })
  if (!r) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  if (r.cancelledAt) throw new AppError(`${r.returnNumber} is cancelled.`, 409, 'CANCELLED')
  if (!r.challan.jobWorker.isActive) throw new AppError(`${r.challan.jobWorker.name} is no longer active, so nothing can be sent to them.`, 400, 'SUPPLIER_INACTIVE')
  const limit = await getNumericPreference('jobWorkReworkRounds', 2)
  const { rework } = await inspectedOf(tx, r.lines.map((l) => l.id))
  const heldOf = await reworkHeldByLine(tx, r.id, r.lines, rework)
  const asked = new Map<string, number>()
  for (const x of data.lines) asked.set(x.returnLineId, round3((asked.get(x.returnLineId) ?? 0) + x.qty))

  const picked = data.lines.map((x) => {
    const line = r.lines.find((l) => l.id === x.returnLineId)
    if (!line) throw new AppError(`That line is not on ${r.returnNumber}.`, 400, 'NOT_ON_RECEIPT')
    const held = heldOf.get(line.id) ?? 0
    const sending = asked.get(line.id) ?? x.qty
    if (sending > held + 1e-9) throw new AppError(`${line.item.name}: ${held} from ${r.returnNumber} is held for rework, and ${sending} is being sent.`, 400, 'OVER_REWORK')
    const round = line.challanLine.reworkRound + 1
    if (round > limit) {
      throw new AppError(`${line.item.name} has been back for rework ${line.challanLine.reworkRound} times, the most allowed. Reject these pieces or accept them as B-grade at inspection.`, 400, 'REWORK_LIMIT')
    }
    return { line, qty: x.qty, round, packageIds: x.packageIds ?? null }
  })
  const from = [...new Set(picked.map((p) => p.line.warehouseId))]
  if (from.length > 1) throw new AppError('Rework that is held in two stores goes on two challans: one store a challan.', 400, 'ONE_STORE')

  const toWarehouseId = await unitStoreFor(tx, r.challan.jobWorkerId, null, user.id)
  const now = new Date()
  // Until the CA answers (docs/15 §9 E), rework keeps the first challan's GST dates and is named after it.
  const first = await firstChallanOf(tx, r.challan.id)
  const valueOf = (p: (typeof picked)[number]) => Number(p.line.valuePerUnit ?? p.line.challanLine.declaredUnitValue ?? 0)
  const noValue = picked.find((p) => !(valueOf(p) > 0))
  if (noValue) throw new AppError(`${noValue.line.item.name} has no value on record, so it cannot go on a challan: every challan line needs one, never ₹0. Reject it or accept it as B-grade at inspection instead.`, 400, 'VALUE_MISSING')
  const consignment = Math.round(picked.reduce((t, p) => t + valueOf(p) * p.qty, 0) * 100) / 100
  const eWay = await eWayFor(tx, { jobWorkerId: r.challan.jobWorkerId, toWarehouseId, value: consignment, itemIds: picked.map((p) => p.line.itemId) })
  const eWayNo = cleanEWayNo(data.eWayBillNo)
  if (eWayNo && !/^\d{12}$/.test(eWayNo)) throw new AppError(`${eWayNo} is not an e-way bill number: it is 12 digits.`, 400, 'EWAY_NO_BAD')
  if (eWay.required && eWay.blocks && !eWayNo) throw new AppError(`${eWay.reason}. Type the e-way bill number to send it out.`, 400, 'EWAY_REQUIRED')

  const challanNumber = await nextDocumentNumber(tx, 'JW', now)
  const challan = await tx.jobWorkChallan.create({
    data: {
      challanNumber,
      jobWorkerId: r.challan.jobWorkerId,
      process: r.challan.process,
      orderId: r.challan.orderId,
      soId: r.challan.soId,
      moId: r.challan.moId,
      purpose: 'REWORK',
      reworkOfReturnId: r.id,
      eWayRequired: eWay.required,
      eWayReason: eWay.reason,
      fromWarehouseId: from[0],
      toWarehouseId,
      challanDate: now,
      expectedBackOn: data.expectedBackOn ?? null,
      vehicleNo: data.vehicleNo ?? null,
      transporter: data.transporter ?? null,
      lrNumber: data.lrNumber ?? null,
      lrDate: data.lrDate ?? null,
      eWayBillNo: eWayNo,
      eWayBillDate: data.eWayBillDate ?? null,
      notes: [`Rework of ${first.challanNumber} (back on ${r.returnNumber})`, data.notes].filter(Boolean).join(' · '),
      status: 'SENT',
      sentById: user.id,
      lines: {
        create: picked.map((p) => ({
          itemId: p.line.itemId,
          qty: p.qty,
          orderLineId: p.line.orderLineId ?? p.line.challanLine.orderLineId,
          reworkRound: p.round,
          hsnCode: p.line.item.hsnCode ?? null,
          ownership: p.line.challanLine.ownership,
          ownerCustomerId: p.line.challanLine.ownerCustomerId,
          sizeId: p.line.itemId === p.line.challanLine.itemId ? p.line.challanLine.sizeId : null,
          declaredUnitValue: valueOf(p) || null,
          valueSource: 'REWORK',
          // The line it came back on carries the first challan's dates (a rework of a rework too).
          gstBaseDate: p.line.challanLine.gstBaseDate ?? first.challanDate,
          gstReturnBy: p.line.item.isToolOrDie ? null : (p.line.challanLine.gstReturnBy ?? yearAfter(p.line.challanLine.gstBaseDate ?? first.challanDate)),
        })),
      },
    },
    include: { lines: true },
  })
  // Each pick's own challan line: two sizes of one style, or two picks of the same quantity, never share one.
  const used = new Set<string>()
  const lineOf = (p: (typeof picked)[number]) => {
    const sizeId = p.line.itemId === p.line.challanLine.itemId ? p.line.challanLine.sizeId : null
    const orderLineId = p.line.orderLineId ?? p.line.challanLine.orderLineId
    const l = challan.lines.find((c) => !used.has(c.id) && c.itemId === p.line.itemId && (c.sizeId ?? null) === (sizeId ?? null) && (c.orderLineId ?? null) === (orderLineId ?? null) && Math.abs(Number(c.qty) - p.qty) < 0.0005)
    if (l) used.add(l.id)
    return l
  }
  const rollsOf = new Map<string, string[]>()
  // From the hold to the job worker's floor: grade Q out, and there it is simply stock out for work.
  for (const p of picked) {
    const key ={ ownership: p.line.challanLine.ownership, ownerCustomerId: p.line.challanLine.ownerCustomerId, sizeId: p.line.itemId === p.line.challanLine.itemId ? p.line.challanLine.sizeId : null }
    const t = await transferStock(tx, {
      itemId: p.line.itemId,
      fromWarehouseId: from[0],
      toWarehouseId,
      qty: p.qty,
      ...key,
      grade: 'Q',
      toGrade: 'A',
      referenceType: 'JOB_WORK_CHALLAN',
      referenceId: challan.id,
      transactionDate: now,
      notes: `${challanNumber}: rework of ${r.returnNumber} at ${r.challan.jobWorker.name}`,
      stickers: 'caller',
      ignoreReservations: true,
    })
    // The stickers held for rework on this line (or those named): never another receipt's, or another owner's (B5).
    const heldForRework = await reworkHeldStickers(tx, r.id, p.line.id, from[0])
    const owner = { ownership: p.line.challanLine.ownership, ownerCustomerId: p.line.challanLine.ownerCustomerId }
    let exact: Array<{ id: string; qty: number }> | undefined
    if (p.packageIds?.length) {
      const ok = new Map(heldForRework.map((h) => [h.id, h]))
      exact = p.packageIds.map((id) => {
        const h = ok.get(id)
        if (!h) throw new AppError('A sticker named is not held for rework on this receipt.', 400, 'NOT_HELD_FOR_REWORK')
        return { id, qty: Number(h.qty) }
      })
      const sum = round3(exact.reduce((t, e) => t + e.qty, 0))
      if (Math.abs(sum - p.qty) > 0.0005) throw new AppError(`The stickers named hold ${sum}, and ${p.qty} is being sent.`, 400, 'STICKERS_NOT_ACCOUNTED')
    }
    const moved = await shiftStickers(tx, {
      itemId: p.line.itemId,
      warehouseId: from[0],
      qty: p.qty,
      fromGrade: 'Q',
      toGrade: 'A',
      toWarehouseId,
      notes: `${challanNumber}: rework`,
      ref: { referenceType: 'JOB_WORK_CHALLAN', referenceId: challan.id, referenceNumber: challanNumber },
      userId: user.id,
      owner,
      ...(exact ? { exact } : { pool: heldForRework.map((h) => h.id) }),
    })
    const line = lineOf(p)
    if (line) {
      await tx.jobWorkChallanLine.update({ where: { id: line.id }, data: { unitRate: t.unitRate } })
      rollsOf.set(line.id, [...(rollsOf.get(line.id) ?? []), ...moved])
    }
  }
  // The stickers that went back are on the rework challan, each on its own line, so they come back by sticker too (docs/15 §24 B5).
  const wentBack = await rollsSentOn(tx, challan.id)
  let n = 0
  for (const [lineId, ids] of rollsOf) {
    if (!ids.length) continue
    const pkgs = await tx.stockPackage.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, qty: true, lotNo: true, grade: true } })
    for (const pkg of pkgs) await tx.jobWorkChallanRoll.create({ data: { lineId, packageId: pkg.id, barcode: pkg.code, qty: pkg.qty, lotNo: pkg.lotNo, grade: pkg.grade, sortOrder: n++ } })
  }
  // Sticker tracking (docs/16 §7 rule 8, E35): the tracked rolls that went back are the job worker's again.
  await afterChallanRollsSent(tx, { challanId: challan.id, challanNumber, jobWorkerId: r.challan.jobWorkerId, packageIds: wentBack, userId: user.id })
  return { id: challan.id, challanNumber, eWayRequired: eWay.required, eWayReason: eWay.reason, eWayBillNo: eWayNo }
}
