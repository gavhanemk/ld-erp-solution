import type { MOStatus, Prisma, PrismaClient, ProcessKind, StepExecution, WipBucket, WipEventType } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { assertNotCancelling } from './orderCancel.service'
import { nextDocumentNumber } from '../lib/docNumber'
import { balancesOf, flowsOf, keyOf, lockMo, postEvent, reverseEvent, sizeBalancesOf, type BalanceRow, type Move } from './wip.service'
import { captureFields, captureOf } from './sticker/floorCapture'
import { readSnapshot } from './sticker/captureFields'
import { bundleCodes, checkFloorReasons, lossReasonField } from './sticker/floorReasons'
import { processData, processDataField } from './sticker/processData'
import { destinationsFrom, isCheck, isLastStep, nextStepAfter, passedBy, type RouteStep } from './route.service'
import { nextChallanNo } from './challanNo'
import { bomValueUpTo, challanValueFor, floorOrderFor } from './jobWork/floorOrder.service'
import { isFloorLive } from './jobWork/floorOrders'
import { dropCharges, earnsCharge, orderChargeTerms, propose, recordCharge, undoChargesOf } from './jobWork/charges.service'
import { cleanEWayNo, eWayFor } from './jobWork/eway'
import { assertTheirChallanNew } from './jobWork/theirChallan'
import { givenTo } from './sticker/givenTo'
import { confirmOnSend } from './sticker/confirm.service'
import { attachTrims, checkTrims, trimLinesField } from './sticker/challanTrims.service'
import { causedAtFor } from './sticker/causedAt'
import { assertMaterialForWork, checkMaterialForWork, savePending } from './materialReady.service'
import { notifyProductionManagers } from './sticker/flagPm.service'
import { intoBundlesOf, movedInOf, bundleMovesOf } from './sizeChanges.service'
import { bundleNoText, bundleTail } from '@ld-erp/shared'
import { madeOutsideStages } from './jobWork/landing'

/**
 * The floor: what happens to an order's pieces between cutting and packing.
 *
 * A transfer card sends one job card's bundles from one step to the next one
 * on the order's route — never anywhere else — and is printed to go with
 * them. The receiving department counts them in; a shortfall is held as short
 * until somebody settles it, an excess is taken off the sender's count, and
 * neither ever overwrites what the sender wrote.
 *
 * At each step the work is recorded per bundle: done, damaged, rejected, or
 * sent for rework, and damaged or rejected pieces then wait for a decision —
 * rework, B-grade, or write-off. A working step (stitching, finishing) may
 * also send pieces on straight from in hand, as its paper sheet did: in, out,
 * damaged. A check sends on only what it has passed. A step done outside goes
 * to a unit on a job work order, on a job-work challan, and what comes back is
 * counted against it. Packing into finished goods takes only pieces the last
 * step has done.
 *
 * Every function here runs inside the caller's transaction and takes the
 * order's lock before it reads a balance.
 */

type Tx = Prisma.TransactionClient
type Db = PrismaClient | Prisma.TransactionClient

const OPEN_STATUSES: MOStatus[] = ['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING', 'COMPLETED']

const pcs = z.number().int('Pieces are whole numbers').min(0, 'Pieces cannot be less than nothing').max(1_000_000)
const person = z.string().trim().max(120).optional().nullable()
const note = z.string().trim().max(1000).optional().nullable()
const clientKey = z.string().trim().min(8).max(80).optional().nullable()
const reasonText = z.string().trim().min(5, 'Say why, in a few words').max(500)

/**
 * One size change at stitching (26 Dec 2026, the owner: "no new bundles"): pieces of a bundle that are another size
 * of the order, and the bundle of that size at the same stage they join. It makes no bundle and no sticker, and
 * leaves no bundle holding two sizes.
 */
const sizeMoveLine = z.object({
  bundleId: z.string().min(1),
  toSizeId: z.string().min(1, 'Pick the new size'),
  qty: pcs,
  /** The bundle of the new size, at this stage, the pieces join. */
  intoBundleId: z.string().min(1).nullish(),
  /** No bundle of the new size here to join: a production manager makes one, with its own sticker. Rare. */
  newBundle: z.boolean().optional(),
  /** Why this change; the save's own reason when not said. */
  reason: reasonText.nullish(),
})
/** Size changes saved with a receive or a send at stitching, in the same go. */
const sizeMovesField = z.object({ lines: z.array(sizeMoveLine).min(1), reason: reasonText.nullish() }).optional()

/**
 * Someone picked from Masters → Employees (24 Dec 2026): who handed pieces over, or counted them in. Their
 * name is kept on the record as it was then, beside the link.
 */
async function employeeOf(tx: Tx, id: string | null | undefined) {
  if (!id) return null
  const e = await tx.employee.findUnique({ where: { id }, select: { id: true, name: true, isActive: true } })
  if (!e || !e.isActive) throw new AppError('That person is not in Masters → Employees, or is no longer in use.', 400, 'BAD_EMPLOYEE')
  return e
}

const stepSelect = {
  id: true,
  sequence: true,
  name: true,
  kind: true,
  isQcStep: true,
  execution: true,
  skippedAt: true,
  skip: true,
  departmentId: true,
  workstationId: true,
  ratePerPiece: true,
  operationId: true,
} satisfies Prisma.MOStepSelect

/**
 * A floor job work order's MO and step, which every floor order has. One made
 * from a store (Job Work Out, docs/15) has neither and is never handled here.
 */
async function floorOrderHead(tx: Tx, jobWorkOrderId: string) {
  const head = await tx.jobWorkOrder.findUnique({ where: { id: jobWorkOrderId }, select: { orderNumber: true, source: true, moId: true, stepId: true } })
  if (!head) throw new AppError('Job work order not found', 404, 'NOT_FOUND')
  if (head.source !== 'FLOOR' || !head.moId || !head.stepId) {
    throw new AppError(`${head.orderNumber} is a Job Work Out order, not one of the Production Floor's. Open it under Inventory → Job Work Out.`, 409, 'NOT_FLOOR')
  }
  return { moId: head.moId, stepId: head.stepId }
}

/** The order, locked, with its route — refused when nothing may move on it. */
export async function openMo(tx: Tx, moId: string) {
  await lockMo(tx, moId)
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      status: true,
      heldAt: true,
      holdReason: true,
      soId: true,
      steps: { orderBy: { sequence: 'asc' }, select: stepSelect },
    },
  })
  if (!mo.steps.length) {
    throw new AppError(`${mo.moNumber} has no route, so its pieces are not tracked step by step. Pick a routing for it first.`, 409, 'NO_ROUTE')
  }
  if (!OPEN_STATUSES.includes(mo.status)) {
    throw new AppError(`${mo.moNumber} is ${mo.status === 'DRAFT' ? 'still a draft: release it first' : 'closed'}, so nothing moves on the floor for it.`, 409, 'NOT_OPEN')
  }
  if (mo.heldAt) throw new AppError(`${mo.moNumber} is on hold${mo.holdReason ? ` (${mo.holdReason})` : ''}. Resume it before recording anything.`, 409, 'ON_HOLD')
  return mo
}

type OpenMo = Awaited<ReturnType<typeof openMo>>
export const stepOf = (mo: OpenMo, stepId: string) => {
  const s = mo.steps.find((x) => x.id === stepId)
  if (!s) throw new AppError('That step is not on this order’s route.', 404, 'NOT_FOUND')
  return s
}

/** The same save sent twice is recognised by its key and stored once. */
async function seen(tx: Tx, key: string | null | undefined) {
  if (!key) return false
  const [ev, tr] = await Promise.all([tx.wipEvent.findUnique({ where: { clientKey: key }, select: { id: true } }), tx.processTransfer.findUnique({ where: { clientKey: key }, select: { id: true } })])
  return !!(ev || tr)
}

/** Lines naming the same bundle twice are one line. */
function byBundle<T extends { bundleId: string }>(lines: T[], add: (a: T, b: T) => T, key: (l: T) => string = (l) => l.bundleId) {
  const out = new Map<string, T>()
  for (const l of lines) out.set(key(l), out.has(key(l)) ? add(out.get(key(l))!, l) : { ...l })
  return [...out.values()]
}

// ─── Transfer cards ───────────────────────────────────────────

/** To an outside unit: the vehicle, transporter, lorry receipt and e-way bill, as a store challan has them. */
const transportFields = {
  vehicleNo: z.string().trim().max(30).optional().nullable(),
  transporter: z.string().trim().max(120).optional().nullable(),
  lrNumber: z.string().trim().max(60).optional().nullable(),
  lrDate: z.coerce.date().optional().nullable(),
  eWayBillNo: z.string().trim().max(30).optional().nullable(),
  eWayBillDate: z.coerce.date().optional().nullable(),
}
export const transportSchema = z.object(transportFields)

/** Pieces leaving a step at or after stitching are garments; before it, cut pieces. */
function stitchedBy(steps: Array<{ id: string; sequence: number; kind: ProcessKind; skippedAt: Date | null }>, fromStepId: string) {
  const at = steps.find((s) => s.id === fromStepId)?.sequence
  return at != null && steps.some((s) => s.kind === 'STITCHING' && !s.skippedAt && s.sequence <= at)
}

/**
 * What the e-way bill check needs beyond the value (R12): the unit's own store,
 * for its distance, and the goods — the finished item once the pieces are
 * stitched (garments), none while they are cut pieces, which take the stricter
 * rule (docs/15 §9 D). The Send out window asks the same check with these.
 */
export async function eWayInputsFor(db: Tx, a: { steps: Array<{ id: string; sequence: number; kind: ProcessKind; skippedAt: Date | null }>; fromStepId: string; vendorId: string; bundleId: string | null }) {
  const [store, piece] = await Promise.all([
    db.warehouse.findFirst({ where: { jobWorkerId: a.vendorId, kind: 'JOB_WORK', isActive: true }, orderBy: { code: 'asc' }, select: { id: true } }),
    a.bundleId && stitchedBy(a.steps, a.fromStepId) ? pieceItemOf(db, a.bundleId) : null,
  ])
  return { toWarehouseId: store?.id ?? null, itemIds: piece ? [piece.itemId] : [] }
}

/**
 * The e-way bill check for a challan to a unit, worked out as it is saved and
 * kept on it (R12), as Send out does: to another state it is stopped without the
 * number; within the state only when the setting says to stop.
 */
async function challanEWay(tx: Tx, a: Parameters<typeof eWayInputsFor>[1] & { value: number; eWayNo: string | null; refuse: boolean }) {
  if (a.eWayNo && !/^\d{12}$/.test(a.eWayNo)) throw new AppError(`${a.eWayNo} is not an e-way bill number: it is 12 digits.`, 400, 'EWAY_NO_BAD')
  const check = await eWayFor(tx, { jobWorkerId: a.vendorId, ...(await eWayInputsFor(tx, a)), value: Math.round(a.value * 100) / 100 })
  if (a.refuse && check.required && check.blocks && !a.eWayNo) throw new AppError(`${check.reason}. Type the e-way bill number to send it out.`, 400, 'EWAY_REQUIRED')
  return check
}

export const dispatchSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23); the sending process's fields asked on sending on (R31).
  ...captureFields,
  ...processDataField,
  fromStepId: z.string().min(1, 'Say which step it leaves'),
  /** The next step of the route; refused when it names any other. Taken as the next one when not said. */
  toStepId: z.string().optional().nullable(),
  /** The outside unit, when the next step is done outside. Its rate comes from the rate card (R55), never from here. */
  vendorId: z.string().optional().nullable(),
  /** On our floor: the contractor the bundles are given to; the step's planned one when not said (docs/16 §22.3). */
  toContractorId: z.string().min(1).nullish(),
  /** Pieces sent on from in hand beyond the stage's material: a production manager's reason allows it (28 Dec 2026). */
  materialReason: z.string().trim().min(3, 'Say why the work goes ahead of the material').max(500).optional().nullable(),
  /** When this lot is due (24 Dec 2026: every send, not only to a unit), kept on its card or challan. Optional. */
  expectedBy: z.coerce.date().optional().nullable(),
  /** Only some parts of each piece go (collar and cuff to fusing): printed on the card or challan. Optional. */
  partsSent: z.string().trim().max(200).nullish(),
  /** Trims that go with the bundles to the contractor (Step 3), out of what was issued to the department. Optional. */
  trims: trimLinesField,
  lines: z.array(z.object({ bundleId: z.string().min(1), qty: pcs })).min(1, 'Pick the bundles going'),
  issuedBy: person,
  /** Who hands them over, from Masters → Employees (24 Dec 2026); their name goes in issuedBy. */
  issuedById: z.string().nullish(),
  ...transportFields,
  /** To a unit charged per 1,000 stitches: the stitches in one piece (one design per order). */
  stitchesPerPiece: z.number().int('Stitches are a whole number').min(1, 'Stitches are more than nothing').max(10_000_000).optional().nullable(),
  notes: note,
  dispatchDate: z.coerce.date().optional(),
  clientKey,
  /** Sending on from stitching: pieces found to be another size once stitched, moved into their size's bundle first. */
  sizeChanges: sizeMovesField,
})

/** The day a moment falls on in India, as YYYY-MM-DD. */
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
/**
 * The dates of a send, checked here and not only on the screen (24 Dec 2026, audit G13): not sent in the future,
 * and not due before it was sent.
 */
export function sendDatesOk(sentOn: Date, dueOn: Date | null, now = new Date()) {
  if (istDay(sentOn) > istDay(now)) throw new AppError('The sent date is in the future: pick today or a day before.', 400, 'FUTURE_DATE')
  if (dueOn && istDay(dueOn) < istDay(sentOn)) throw new AppError('The due date is before the sent date.', 400, 'DUE_BEFORE_SENT')
}

/** A working step on our own floor sends pieces on straight from in hand; a check, cutting or a unit only what it has done. */
export const sendsFromHand = (s: { kind: ProcessKind; isQcStep: boolean; execution: StepExecution }) => s.kind !== 'CUTTING' && !isCheck(s) && s.execution === 'IN_HOUSE'

type TakeBackFacts = {
  id: string
  transferNumber: string
  vendorId: string | null
  toStep: { name: string }
  lines: Array<{ receivedQty: number; shortQty: number; excessQty: number }>
}

/**
 * A count-in taken back, so a transfer that went wrong can be cancelled —
 * only when it was counted in as sent, and only while the pieces still sit at
 * the step as they were counted in. Once that step has worked on any of them,
 * undoing the count fails, and the transfer stands.
 */
async function takeBackCount(tx: Tx, t: TakeBackFacts, reason: string, userId: string) {
  if (t.lines.some((l) => l.shortQty > 0 || l.excessQty > 0)) {
    throw new AppError(`${t.transferNumber} was received with a difference, so it stands. Send the pieces on from ${t.toStep.name} instead.`, 409, 'ALREADY_RECEIVED')
  }
  const counts = await tx.wipEvent.findMany({ where: { transferId: t.id, type: 'RECEIVE', reversedAt: null }, select: { id: true }, orderBy: { createdAt: 'desc' } })
  for (const ev of counts) {
    try {
      await reverseEvent(tx, ev.id, `Count-in taken back, to cancel ${t.transferNumber}: ${reason}`, userId)
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') {
        throw new AppError(
          `${t.toStep.name} has already worked on some of these pieces, so ${t.transferNumber} can no longer be taken back. Send the pieces on from ${t.toStep.name} instead.`,
          409,
          'WORKED_ON',
        )
      }
      throw err
    }
  }
  await tx.processTransferLine.updateMany({ where: { transferId: t.id }, data: { receivedQty: 0 } })
  await tx.processTransfer.update({ where: { id: t.id }, data: { status: 'DISPATCHED', receivedBy: null, receivedAt: null } })
}

/**
 * Where pieces at a step may go next, with how many of each bundle — read
 * fresh, for the transfer form and for the check when it is saved.
 */
export async function destinationsOf<T extends RouteStep>(db: Tx | PrismaClient, mo: { id: string; steps: T[] }, fromId: string) {
  const [bundles, sent, opened] = await Promise.all([
    db.productionBundle.findMany({ where: { moId: mo.id }, select: { id: true, qty: true, parentId: true, splitAtStepId: true } }),
    db.processTransferLine.findMany({
      where: { transfer: { moId: mo.id, isRework: false, status: { not: 'CANCELLED' } } },
      select: { bundleId: true, dispatchedQty: true, transfer: { select: { toStepId: true } } },
    }),
    // Garments back from job work (Part 4) were made through every stage before theirs, outside: the same.
    db.wipEntry.groupBy({ by: ['bundleId', 'stepId'], where: { moId: mo.id, eventType: { in: ['OPENING', 'JOB_WORK_IN'] }, event: { reversedAt: null } }, _sum: { qty: true } }),
  ])
  // Accepted pieces an outside unit's return put straight into a stage of ours (job work Part 6): sent there, though
  // no transfer card was made.
  const fromUnits = await db.wipEntry.groupBy({
    by: ['bundleId', 'stepId'],
    where: { moId: mo.id, eventType: 'VENDOR_RETURN', bucket: 'WIP', vendorId: null, qty: { gt: 0 }, event: { reversedAt: null } },
    _sum: { qty: true },
  })
  // Short pieces settled as "never sent" went back to the sender (settleShort): they were not sent after all,
  // and may go again (24 Dec 2026, audit G1). Read from the settlements themselves.
  const notSent = await db.wipEntry.findMany({
    where: { moId: mo.id, eventType: 'SETTLE', bucket: 'DONE', qty: { gt: 0 }, event: { reversedAt: null, transfer: { isRework: false, status: { not: 'CANCELLED' } } } },
    select: { bundleId: true, qty: true, event: { select: { transfer: { select: { toStepId: true } } } } },
  })
  // An opening bundle was placed at its stage having been through every stage before it, before
  // go-live (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §7): it reads as sent
  // to each stage after cutting up to its own, though no transfer card was made. Worked out here,
  // never stored.
  const seqOf = new Map(mo.steps.map((s) => [s.id, s.sequence]))
  const passed = opened.flatMap((o) => {
    const at = seqOf.get(o.stepId)
    if (at == null) return []
    return mo.steps.filter((s) => s.kind !== 'CUTTING' && s.sequence <= at).map((s) => ({ bundleId: o.bundleId, toStepId: s.id, qty: o._sum.qty ?? 0 }))
  })
  // Pieces a size change moved into another bundle (26 Dec 2026): from then on they are that bundle's, as if it had
  // carried them through every stage up to the one where they moved; the bundle they left carries that many less.
  // Worked out here, never stored, so the cutting record and the stickers' cut quantities stay as cut.
  const moved = await bundleMovesOf(db, { moId: mo.id })
  const shift = new Map<string, number>()
  const joined = moved.flatMap((m) => {
    shift.set(m.into.id, (shift.get(m.into.id) ?? 0) + m.qty)
    shift.set(m.fromBundle.id, (shift.get(m.fromBundle.id) ?? 0) - m.qty)
    const at = seqOf.get(m.stepId)
    if (at == null) return []
    return mo.steps
      .filter((s) => s.kind !== 'CUTTING' && s.sequence <= at)
      .flatMap((s) => [
        { bundleId: m.into.id, toStepId: s.id, qty: m.qty },
        { bundleId: m.fromBundle.id, toStepId: s.id, qty: -m.qty },
      ])
  })
  return destinationsFrom(
    mo.steps,
    fromId,
    bundles.map((b) => (shift.has(b.id) ? { ...b, qty: b.qty + shift.get(b.id)! } : b)),
    [
      ...sent.map((l) => ({ bundleId: l.bundleId, toStepId: l.transfer.toStepId, qty: l.dispatchedQty })),
      ...notSent.filter((x) => x.event.transfer).map((x) => ({ bundleId: x.bundleId, toStepId: x.event.transfer!.toStepId, qty: -x.qty })),
      ...passed,
      ...joined,
      ...fromUnits.map((u) => ({ bundleId: u.bundleId, toStepId: u.stepId, qty: u._sum.qty ?? 0 })),
    ],
  )
}

/**
 * Sends bundles on from a step to the next step of the order's route — in
 * the route's order, so none is passed by — and to the last one only once
 * they have been through all the others.
 *
 * Between two steps of the same department — cutting and its own check, the
 * final check and packing — nothing changes hands: the department does both.
 * The move is counted in there and then, so nobody counts their own pieces in.
 */
export async function dispatch(tx: Tx, moId: string, d: z.infer<typeof dispatchSchema>, userId: string, opts: { mayApprove?: boolean } = {}) {
  const mo = await openMo(tx, moId)
  const issuer = await employeeOf(tx, d.issuedById)
  if (issuer) d = { ...d, issuedBy: issuer.name }
  if (await seen(tx, d.clientKey)) {
    const dup = await tx.processTransfer.findUniqueOrThrow({ where: { clientKey: d.clientKey! } })
    return { transfer: dup, duplicate: true }
  }
  const from = stepOf(mo, d.fromStepId)
  if (!nextStepAfter(mo.steps, from.id)) throw new AppError(`${from.name} is the last step: its pieces go to Finished Goods In, not to another step.`, 409, 'LAST_STEP')
  const lines = byBundle(
    d.lines.filter((l) => l.qty > 0),
    (a, b) => ({ ...a, qty: a.qty + b.qty }),
  )
  if (!lines.length) throw new AppError('Enter how many pieces of each bundle are going.', 400, 'NOTHING_SENT')
  // What the sending process asks when its pieces go on (docs/16 R31), checked before anything is written.
  const closeData = await processData(tx, from.id, 'close', d.data, { requireFilled: true })

  // Where they go: the next step of the route, in its order — never past one.
  const [choice] = await destinationsOf(tx, mo, from.id)
  if (!choice) throw new AppError(`${from.name} is the last step: its pieces go to Finished Goods In, not to another step.`, 409, 'LAST_STEP')
  if (d.toStepId && d.toStepId !== choice.step.id) {
    const asked = stepOf(mo, d.toStepId)
    const passed = passedBy(mo.steps, from.id, asked.id).map((s) => s.name)
    throw new AppError(
      asked.id === from.id
        ? `The pieces are already at ${from.name}. From here they go to ${choice.step.name}.`
        : asked.skippedAt
          ? `${asked.name} is left out of this order's route. From ${from.name} the pieces go to ${choice.step.name}.`
          : passed.length
            ? `From ${from.name} the pieces go to ${choice.step.name} next: the stages run in the route's order, so ${passed.join(', ')} cannot be passed by. To leave a stage out or change their order, change the style's routing in Masters → Routings, then take its new stages on the order.`
            : `Pieces do not go back to ${asked.name}. From ${from.name} they go to ${choice.step.name}.`,
      409,
      'NOT_NEXT_STEP',
    )
  }
  const to = choice.step
  // Pieces that reached this step past others go no further until their card is taken back.
  const cameIn = await tx.processTransfer.findMany({
    where: { moId, toStepId: from.id, isRework: false, status: { not: 'CANCELLED' }, lines: { some: { bundleId: { in: lines.map((l) => l.bundleId) } } } },
    select: { transferNumber: true, fromStepId: true },
  })
  const cameWrong = cameIn.map((t) => ({ t, by: passedBy(mo.steps, t.fromStepId, from.id) })).find((x) => x.by.length)
  if (cameWrong) {
    throw new AppError(
      `${cameWrong.t.transferNumber} brought these pieces to ${from.name} past ${cameWrong.by.map((s) => s.name).join(', ')}. Take that card back first, then send the pieces on in the route's order.`,
      409,
      'TAKE_BACK_FIRST',
    )
  }
  const bundles = await tx.productionBundle.findMany({ where: { id: { in: lines.map((l) => l.bundleId) }, moId }, select: { id: true, code: true, sizeId: true, moLineId: true, confirmedAt: true } })
  if (bundles.length !== lines.length) throw new AppError('One of those bundles is not on this order.', 400, 'BAD_BUNDLE')
  // Only a bundle whose sticker is confirmed is sent on (Step 1, 24 Dec 2026): a scan here confirms it.
  await confirmOnSend(tx, bundles, d.addedHow, userId)
  const sizeOf = new Map(bundles.map((b) => [b.id, b.sizeId]))
  const codeOf = new Map(bundles.map((b) => [b.id, b.code]))
  if (new Set(bundles.map((b) => b.moLineId)).size > 1) throw new AppError('A transfer carries one work card’s bundles: send each colour on its own transfer.', 400, 'ONE_JOB_CARD')
  const jobCard = await tx.jobCard.findUnique({ where: { moLineId: bundles[0].moLineId }, select: { id: true } })

  // Done pieces go first; at a working step, pieces in hand after them.
  const held = await balancesOf(tx, moId)
  const has = (bundleId: string, bucket: WipBucket) => held.filter((r) => r.stepId === from.id && r.bundleId === bundleId && r.bucket === bucket && !r.vendorId).reduce((t, r) => t + r.qty, 0)
  const fromHand = sendsFromHand(from)
  const takes = lines.map((l) => {
    const done = Math.min(l.qty, has(l.bundleId, 'DONE'))
    const hand = fromHand ? Math.min(l.qty - done, has(l.bundleId, 'WIP')) : 0
    if (done + hand < l.qty) {
      const there = has(l.bundleId, 'DONE') + (fromHand ? has(l.bundleId, 'WIP') : 0)
      throw new AppError(`${codeOf.get(l.bundleId)}: ${there} ${fromHand ? 'at' : isCheck(from) ? 'good at' : 'done at'} ${from.name}, so ${l.qty} is more than there is.`, 409, 'NOT_ENOUGH_PIECES')
    }
    return { ...l, done, hand }
  })

  // No more of a bundle than the next step still takes.
  for (const l of lines) {
    const cap = choice.caps[l.bundleId] ?? 0
    if (l.qty <= cap) continue
    const code = codeOf.get(l.bundleId) ?? 'A bundle'
    const missing = choice.missing[l.bundleId]
    throw new AppError(
      choice.last && missing?.length
        ? `${code} has not been through ${missing.join(', ')} yet, so it cannot go to ${to.name}: everything else on the route comes first.`
        : cap > 0
          ? `${code}: only ${cap} more of its pieces can go to ${to.name}; the rest have already been sent there.`
          : `${code} has already been sent to ${to.name}.`,
      409,
      'NOT_ALLOWED_THERE',
    )
  }

  const vendorId = d.vendorId || null
  if (to.execution === 'OUTSOURCED' && !vendorId) throw new AppError(`${to.name} is done outside: say which unit the pieces go to.`, 400, 'NO_VENDOR')
  const when = d.dispatchDate ?? new Date()
  sendDatesOk(when, d.expectedBy ?? null)
  let jobWorkOrderId: string | null = null
  let value: { valuePerPiece: number; valueSource: string; valueTypedById?: string; valueApprovedById?: string; valueApprovedAt?: Date } | null = null
  let toUnit: Partial<Prisma.ProcessTransferUncheckedCreateInput> = {}
  if (vendorId) {
    // The order, by the same rules as a store order: rate from the card (R55).
    const order = await floorOrderFor(tx, { mo, step: to, vendorId, expectedBy: d.expectedBy ?? null, stitchesPerPiece: d.stitchesPerPiece ?? null, on: when, userId })
    jobWorkOrderId = order.id
    value = await challanValue(tx, { mo, moLineId: bundles[0].moLineId, fromStepId: from.id })
    const eWayNo = cleanEWayNo(d.eWayBillNo)
    // The trims going with them are on the same challan (24 Dec 2026): their value counts in its e-way bill check.
    const trimValue = (await checkTrims(tx, { moId, toStepId: to.id }, d.trims)).value
    const eWay = await challanEWay(tx, { steps: mo.steps, fromStepId: from.id, vendorId, bundleId: bundles[0].id, value: value.valuePerPiece * lines.reduce((s, l) => s + l.qty, 0) + trimValue, eWayNo, refuse: true })
    toUnit = {
      transporter: d.transporter || null,
      lrNumber: d.lrNumber || null,
      lrDate: d.lrDate ?? null,
      eWayBillNo: eWayNo,
      eWayBillDate: d.eWayBillDate ?? null,
      eWayRequired: eWay.required,
      eWayReason: eWay.reason,
      expectedBackOn: d.expectedBy ?? order.expectedBy ?? null,
    }
  }

  // Pieces leaving a working step straight from in hand were worked on there.
  // Record that first, as the step's own work, so its sheet, its report and
  // its piece-rate wages count them — not "sent on, never processed".
  const handWork = takes.filter((l) => l.hand > 0)
  if (handWork.length) {
    // Worked here, so they need the stage's material as recorded work does (28 Dec 2026, the owner): refused beyond
    // what was issued, or kept as Material pending when a production manager allows it with a reason.
    const handShort = await assertMaterialForWork(tx, {
      moId,
      stepId: from.id,
      pieces: handWork.map((l) => ({ bundleId: l.bundleId, qty: l.hand })),
      reason: d.materialReason,
      mayApprove: !!opts.mayApprove,
    })
    const handEvent = await postEvent(tx, {
    ...captureOf(d),
      moId,
      type: 'PROCESS',
      stepId: from.id,
      reworkStepId: null,
      reason: null,
      personName: d.issuedBy,
      eventDate: when,
      notes: 'Recorded as done when sent on',
      createdById: userId,
      moves: handWork.flatMap((l): Move[] => [
        { stepId: from.id, bundleId: l.bundleId, bucket: 'WIP', qty: -l.hand },
        { stepId: from.id, bundleId: l.bundleId, bucket: 'DONE', qty: l.hand },
      ]),
    })
    if (handShort.length) await savePending(tx, handShort, { moId, stepId: from.id, eventId: handEvent.id, reason: d.materialReason ?? '', allowedById: userId })
  }
  // Out to a unit: the job-work challan's own series, one run for GST. On our
  // floor: the sending department's challan on this order, e.g. STI/2627-0001/01.
  const transferNumber = vendorId ? await nextDocumentNumber(tx, 'JW', when) : await nextChallanNo(tx, mo, { stepId: from.id })
  const transfer = await tx.processTransfer.create({
    data: {
      transferNumber,
      moId,
      fromStepId: from.id,
      toStepId: to.id,
      vendorId,
      contractorId: vendorId ? null : await givenTo(tx, to.id, d.toContractorId),
      jobWorkOrderId,
      ...(value ?? {}),
      ...toUnit,
      jobCardId: jobCard?.id ?? null,
      dispatchDate: when,
      // On our floor too: when the lot is due, and the parts sent when only some go (24 Dec 2026).
      ...(vendorId ? {} : { expectedBackOn: d.expectedBy ?? null }),
      partsSent: d.partsSent || null,
      issuedBy: d.issuedBy ?? null,
      issuedById: issuer?.id ?? null,
      vehicleNo: d.vehicleNo ?? null,
      notes: d.notes ?? null,
      createdById: userId,
      clientKey: d.clientKey ?? null,
      lines: { create: lines.map((l) => ({ bundleId: l.bundleId, sizeId: sizeOf.get(l.bundleId) ?? null, dispatchedQty: l.qty })) },
    },
  })
  // Trims with the bundles (Step 3): out of what the store issued to the receiving department, checked here.
  await attachTrims(tx, { id: transfer.id, moId, toStepId: to.id, vendorId }, d.trims)
  await postEvent(tx, {
    ...captureOf(d),
    ...closeData,
    plannedStepId: from.id,
    moId,
    type: 'DISPATCH',
    stepId: to.id,
    transferId: transfer.id,
    vendorId,
    jobWorkOrderId,
    eventDate: when,
    personName: d.issuedBy,
    createdById: userId,
    moves: takes.flatMap((l): Move[] => [
      // What came from in hand was booked done just above.
      { stepId: from.id, bundleId: l.bundleId, bucket: 'DONE', qty: -(l.done + l.hand) },
      // An outside unit does not count in on our system: the pieces are in
      // its hands from the challan.
      vendorId ? { stepId: to.id, bundleId: l.bundleId, bucket: 'WIP', qty: l.qty, vendorId } : { stepId: to.id, bundleId: l.bundleId, bucket: 'TRANSIT', qty: l.qty },
    ]),
  })
  if (!vendorId && to.departmentId === from.departmentId) {
    const sent = await tx.processTransferLine.findMany({ where: { transferId: transfer.id }, select: { id: true, dispatchedQty: true } })
    await receive(tx, transfer.id, { lines: sent.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })), close: false, receivedBy: d.issuedBy ?? null, receivedAt: when, notes: 'Same department: no handover' }, userId)
    return { transfer: await tx.processTransfer.findUniqueOrThrow({ where: { id: transfer.id } }), duplicate: false, sameDepartment: true }
  }
  await syncProgress(tx, moId)
  return { transfer, duplicate: false }
}

/**
 * The value a challan to a unit carries per piece (R56): the BOM's material
 * up to the step the pieces leave. With no approved BOM, a typed value already
 * approved by someone other than the one who typed it (owner, 12 Dec 2026: it
 * decides the e-way bill and the challan's GST value, so it is approved before
 * the challan goes). Neither: refused, saying what to do.
 */
async function challanValue(tx: Tx, a: { mo: OpenMo; moLineId: string; fromStepId: string }) {
  const route = a.mo.steps.filter((s) => !s.skippedAt)
  const bom = await bomValueUpTo(tx, { moLineId: a.moLineId, route, fromStepId: a.fromStepId })
  if (bom) return { valuePerPiece: bom.value, valueSource: bom.source }
  const asked = await challanValueFor(tx, a.moLineId, a.fromStepId)
  if (asked?.approvedAt) {
    const day = asked.approvedAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
    return {
      valuePerPiece: Number(asked.valuePerPiece),
      valueSource: `Typed by ${asked.askedBy.name}, approved by ${asked.approvedBy?.name ?? 'a manager'} on ${day}: no approved BOM`,
      valueTypedById: asked.askedById,
      valueApprovedById: (await tx.floorChallanValue.findUniqueOrThrow({ where: { id: asked.id }, select: { approvedById: true } })).approvedById ?? undefined,
      valueApprovedAt: asked.approvedAt,
    }
  }
  const line = await tx.mOLine.findUnique({ where: { id: a.moLineId }, select: { color: true, style: { select: { code: true } } } })
  const what = `${line?.style.code ?? 'This style'}${line?.color ? ` ${line.color}` : ''}`
  throw new AppError(
    asked
      ? `${what} has no approved BOM, and the value of ₹${Number(asked.valuePerPiece)} a piece asked for by ${asked.askedBy.name} still waits for approval. Someone with inventory approval, other than ${asked.askedBy.name}, approves it; then the pieces can go.`
      : `${what} has no approved BOM, so the challan has no value per piece for its e-way bill and GST. Type the value of one piece as it leaves and ask for it to be approved — by someone with inventory approval other than you — or approve the style's BOM first.`,
    409,
    'NO_CHALLAN_VALUE',
  )
}

/** Hand-overs from bundle to bundle while a unit held the pieces: a wash lot re-bundled because the washer mixed it, or a bundle split there. */
const HANDED_OVER: WipEventType[] = ['REGROUP', 'SPLIT']

/**
 * The value per piece a bundle went out to the unit at, on this order: its
 * latest challan's. A bundle made at the unit out of others (HANDED_OVER) went
 * out on theirs: the value of the pieces it was made from.
 */
async function sentValueOf(tx: Tx, jobWorkOrderId: string, bundleId: string, depth = 0): Promise<{ value: number; challan: string } | null> {
  const l = await tx.processTransferLine.findFirst({
    where: { bundleId, transfer: { jobWorkOrderId, status: { not: 'CANCELLED' }, valuePerPiece: { not: null } } },
    orderBy: { transfer: { dispatchDate: 'desc' } },
    select: { transfer: { select: { valuePerPiece: true, transferNumber: true } } },
  })
  if (l?.transfer.valuePerPiece != null) return { value: Number(l.transfer.valuePerPiece), challan: l.transfer.transferNumber }
  if (depth > 4) return null
  const made = await tx.wipEntry.findFirst({
    where: { bundleId, qty: { gt: 0 }, vendorId: { not: null }, eventType: { in: HANDED_OVER }, event: { reversedAt: null } },
    select: { eventId: true, moLineId: true, sizeId: true },
  })
  if (!made) return null
  const givers = await tx.wipEntry.findMany({ where: { eventId: made.eventId, qty: { lt: 0 }, moLineId: made.moLineId, sizeId: made.sizeId }, select: { bundleId: true, qty: true } })
  let pieces = 0
  let total = 0
  let challan: string | null = null
  for (const g of givers) {
    const v = await sentValueOf(tx, jobWorkOrderId, g.bundleId, depth + 1)
    if (!v) continue
    pieces += -g.qty
    total += -g.qty * v.value
    challan ??= v.challan
  }
  return pieces > 0 && challan ? { value: Math.round((total / pieces) * 10000) / 10000, challan } : null
}

/**
 * The bundles these were made from at the unit (HANDED_OVER), and theirs in
 * turn, with these: the bundles the challans carried.
 */
async function withSources(db: Tx, bundleIds: string[], at: { stepId: string; vendorId: string }) {
  const ids = new Set(bundleIds)
  let frontier = [...ids]
  for (let depth = 0; frontier.length && depth < 5; depth++) {
    const made = await db.wipEntry.findMany({
      where: { bundleId: { in: frontier }, qty: { gt: 0 }, stepId: at.stepId, vendorId: at.vendorId, eventType: { in: HANDED_OVER }, event: { reversedAt: null } },
      select: { eventId: true },
    })
    if (!made.length) break
    const givers = await db.wipEntry.findMany({ where: { eventId: { in: [...new Set(made.map((m) => m.eventId))] }, qty: { lt: 0 } }, select: { bundleId: true } })
    frontier = [...new Set(givers.map((g) => g.bundleId))].filter((id) => !ids.has(id))
    for (const id of frontier) ids.add(id)
  }
  return [...ids]
}

/**
 * The first challan the pieces of a challan to a unit went out on, at that step
 * to that unit: for a rework challan, the one its GST year runs from — the same
 * goods going back do not start the year again.
 */
export async function firstChallanOf(db: Tx, t: { id: string; moId: string; toStepId: string; vendorId: string; dispatchDate: Date; bundleIds: string[] }) {
  const ids = await withSources(db, t.bundleIds, { stepId: t.toStepId, vendorId: t.vendorId })
  return db.processTransfer.findFirst({
    where: { moId: t.moId, toStepId: t.toStepId, vendorId: t.vendorId, status: { not: 'CANCELLED' }, id: { not: t.id }, dispatchDate: { lte: t.dispatchDate }, lines: { some: { bundleId: { in: ids } } } },
    orderBy: [{ dispatchDate: 'asc' }, { createdAt: 'asc' }],
    select: { transferNumber: true, dispatchDate: true },
  })
}

/** The item a bundle's pieces are, for a debit note: its sales order line's, else its style's in that colour, else its style's. */
async function pieceItemOf(tx: Tx, bundleId: string) {
  const b = await tx.productionBundle.findUnique({ where: { id: bundleId }, select: { sizeId: true, moLine: { select: { styleId: true, color: true, soLine: { select: { itemId: true } } } } } })
  if (!b) return null
  // As the challan print finds it: a finished good of the style with no variants of its own.
  const own = { type: 'FINISHED_GOOD' as const, variants: { none: {} }, styleId: b.moLine.styleId }
  const itemId =
    b.moLine.soLine?.itemId ??
    (await tx.item.findFirst({ where: { ...own, color: { equals: b.moLine.color.trim(), mode: 'insensitive' } }, select: { id: true }, orderBy: { createdAt: 'asc' } }))?.id ??
    (await tx.item.findFirst({ where: own, select: { id: true }, orderBy: { createdAt: 'asc' } }))?.id ??
    null
  return itemId ? { itemId, sizeId: b.sizeId } : null
}

export const receiveSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  // shortReasonId: why its pieces closed short, when known at the count (docs/16 §4.4).
  lines: z.array(z.object({ lineId: z.string().min(1), qty: pcs, shortReasonId: lossReasonField })).default([]),
  /** Nothing more is coming: whatever has not been counted in is short. */
  close: z.boolean().default(false),
  receivedBy: person,
  /** Who counted them, from Masters → Employees (24 Dec 2026); their name goes in receivedBy. */
  receivedById: z.string().nullish(),
  /**
   * More counted in than was sent (24 Dec 2026, the owner: "blocked unless the production manager accepts it
   * with a reason"): the manager's reason, which lets the extra in as excess.
   */
  excess: z.object({ reason: reasonText }).optional(),
  receivedAt: z.coerce.date().optional(),
  notes: note,
  clientKey,
  /**
   * Receiving at stitching: pieces of these bundles that are another size, moved into a bundle of that size here
   * (26 Dec 2026), recorded with the count in one go — a bundle received on this same card may be the one joined.
   */
  sizeChanges: sizeMovesField,
  /**
   * Pieces that arrived damaged (13 Nov 2026): counted in with the rest, then
   * put among the damaged at the receiving step in the same save, as Record
   * work / damaged on the sheet does — waiting there for rework, B-grade or
   * write-off. They are part of each bundle's count in `lines`.
   */
  damaged: z
    .object({
      // lossReasonId: why, from Masters → Loss Reasons (docs/16 §4.4); the words below then only a note.
      lines: z.array(z.object({ bundleId: z.string().min(1), qty: pcs, lossReasonId: lossReasonField })).min(1),
      reason: z.string().trim().max(500).optional().nullable(),
    })
    .optional(),
})

/**
 * Counts a transfer in at the receiving desk. Up to what was sent comes off
 * the way; more than that is taken off the sender's count as excess. Closing
 * declares the rest short.
 */
export async function receive(tx: Tx, transferId: string, d: z.infer<typeof receiveSchema>, userId: string, opts: { mayApprove?: boolean } = {}) {
  const counter = await employeeOf(tx, d.receivedById)
  if (counter) d = { ...d, receivedBy: counter.name }
  const head = await tx.processTransfer.findUnique({ where: { id: transferId }, select: { moId: true } })
  if (!head) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  const mo = await openMo(tx, head.moId)
  if (await seen(tx, d.clientKey)) return { transfer: await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId } }), duplicate: true }
  const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId }, include: { lines: true } })
  if (t.vendorId) throw new AppError(`${t.transferNumber} went to an outside unit: record what comes back on its job work order.`, 409, 'AT_VENDOR')
  if (t.status === 'CANCELLED') throw new AppError(`${t.transferNumber} was cancelled.`, 409, 'CANCELLED')
  if (t.status === 'RECEIVED' || t.status === 'DISCREPANCY') throw new AppError(`${t.transferNumber} has already been received.`, 409, 'ALREADY_RECEIVED')

  const lineById = new Map(t.lines.map((l) => [l.id, l]))
  const counted = new Map<string, number>()
  const shortWhy = new Map<string, string>()
  for (const l of d.lines) {
    if (!lineById.has(l.lineId)) throw new AppError(`That bundle is not on ${t.transferNumber}.`, 400, 'BAD_LINE')
    if (l.qty > 0) counted.set(l.lineId, (counted.get(l.lineId) ?? 0) + l.qty)
    if (l.shortReasonId) shortWhy.set(l.lineId, l.shortReasonId)
  }
  if (!counted.size && !d.close) throw new AppError('Enter what was received, or close it as short.', 400, 'NOTHING_COUNTED')

  const inMoves: Move[] = []
  const excessMoves: Move[] = []
  const shortMoves: Move[] = []
  const change = new Map<string, { received: number; excess: number; short: number }>()
  const sender = stepOf(mo, t.fromStepId)
  const held = await balancesOf(tx, mo.id)
  const senderDone = (bundleId: string) => held.filter((r) => r.stepId === t.fromStepId && r.bundleId === bundleId && r.bucket === 'DONE' && !r.vendorId).reduce((s, r) => s + r.qty, 0)
  for (const line of t.lines) {
    const pending = line.dispatchedQty + line.excessQty - line.receivedQty - line.shortQty
    const qty = counted.get(line.id) ?? 0
    const off = Math.min(qty, Math.max(0, pending))
    const excess = qty - off
    const c = { received: qty, excess, short: 0 }
    if (off) inMoves.push({ stepId: t.toStepId, bundleId: line.bundleId, bucket: 'TRANSIT', qty: -off }, { stepId: t.toStepId, bundleId: line.bundleId, bucket: 'WIP', qty: off })
    if (excess) {
      // The sender's miscount: off what it has done, then — at a working
      // step — off what it has in hand.
      const done = sendsFromHand(sender) ? Math.min(excess, Math.max(0, senderDone(line.bundleId))) : excess
      excessMoves.push(
        { stepId: t.fromStepId, bundleId: line.bundleId, bucket: 'DONE', qty: -done },
        { stepId: t.fromStepId, bundleId: line.bundleId, bucket: 'WIP', qty: -(excess - done) },
        { stepId: t.toStepId, bundleId: line.bundleId, bucket: 'WIP', qty: excess },
      )
    }
    const left = pending - off
    if (d.close && left > 0) {
      c.short = left
      shortMoves.push(
        { stepId: t.toStepId, bundleId: line.bundleId, bucket: 'TRANSIT', qty: -left },
        { stepId: t.toStepId, bundleId: line.bundleId, bucket: 'SHORT', qty: left, lossReasonId: shortWhy.get(line.id) ?? null },
      )
    }
    if (c.received || c.short) change.set(line.id, c)
  }
  // More counted in than was sent: refused, unless a production manager accepts it with a reason (24 Dec 2026).
  const over = t.lines.filter((l) => (change.get(l.id)?.excess ?? 0) > 0)
  if (over.length) {
    const code = await bundleCodes(tx, over.map((l) => l.bundleId))
    const l = over[0]
    const pending = Math.max(0, l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty)
    const words = `${code(l.bundleId)}: only ${pending} ${pending === 1 ? 'piece is' : 'pieces are'} pending, ${counted.get(l.id) ?? 0} counted.`
    if (!d.excess) throw new AppError(`${words} More than was sent needs a production manager, with a reason.`, 400, 'MORE_THAN_SENT')
    if (!opts.mayApprove) throw new AppError(`${words} Only a production manager can accept more than was sent.`, 403, 'NEEDS_APPROVAL')
  }

  const when = d.receivedAt ?? new Date()
  const common = { moId: mo.id, stepId: t.toStepId, transferId: t.id, eventDate: when, personName: d.receivedBy, notes: d.notes, createdById: userId, ...captureOf(d) }
  let key = d.clientKey ?? null
  const once = () => {
    const k = key
    key = null
    return k
  }
  const fromName = sender.name
  if (inMoves.length) await postEvent(tx, { ...common, type: 'RECEIVE', clientKey: once(), moves: inMoves })
  if (excessMoves.length) {
    await postEvent(tx, {
      ...common,
      type: 'EXCESS',
      clientKey: once(),
      moves: excessMoves,
      reason: d.excess ? `More than was sent, accepted by a production manager: ${d.excess.reason}` : undefined,
      shortMessage: (detail) => `More was received than ${t.transferNumber} sent, and ${fromName} has no more of it done to account for the extra (${detail}). Count again.`,
    })
  }
  if (shortMoves.length) {
    // A reason named for a short is checked; none is needed yet (docs/16 §4.4).
    const code = await bundleCodes(tx, shortMoves.map((m) => m.bundleId))
    await checkFloorReasons(tx, shortMoves.filter((m) => m.bucket === 'SHORT').map((m) => ({ id: m.lossReasonId, qty: m.qty, code: code(m.bundleId), what: 'short' as const })), { optional: true })
    await postEvent(tx, { ...common, type: 'SHORT', clientKey: once(), moves: shortMoves, reason: 'Closed short at the count' })
  }

  for (const [id, c] of change) {
    await tx.processTransferLine.update({
      where: { id },
      data: { receivedQty: { increment: c.received }, excessQty: { increment: c.excess }, shortQty: { increment: c.short } },
    })
  }
  const after = await tx.processTransferLine.findMany({ where: { transferId: t.id } })
  const allIn = after.every((l) => l.dispatchedQty + l.excessQty - l.receivedQty - l.shortQty <= 0)
  const open = after.some((l) => l.shortQty > l.settledQty)
  const transfer = await tx.processTransfer.update({
    where: { id: t.id },
    data: {
      status: allIn ? (open ? 'DISCREPANCY' : 'RECEIVED') : 'PARTLY_RECEIVED',
      receivedBy: d.receivedBy ?? t.receivedBy,
      receivedById: counter?.id ?? t.receivedById,
      receivedAt: when,
    },
  })
  await syncProgress(tx, mo.id)
  return { transfer, duplicate: false }
}

export const settleSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  lines: z
    .array(
      z.object({
        lineId: z.string().min(1),
        qty: pcs,
        /** FOUND: turned up after all. NOT_SENT: never left the sender. LOST: written off. */
        outcome: z.enum(['FOUND', 'NOT_SENT', 'LOST']),
        /** Why they were lost (docs/16 §4.4): required for LOST once the master has reasons. */
        lossReasonId: lossReasonField,
      }),
    )
    .min(1),
  reason: reasonText,
  clientKey,
})

/** Settles pieces held short on a transfer. Writing them off needs a production manager. */
export async function settleShort(tx: Tx, transferId: string, d: z.infer<typeof settleSchema>, by: { userId: string; mayApprove: boolean }) {
  const head = await tx.processTransfer.findUnique({ where: { id: transferId }, select: { moId: true } })
  if (!head) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  const mo = await openMo(tx, head.moId)
  if (await seen(tx, d.clientKey)) return { transfer: await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId } }), duplicate: true }
  const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId }, include: { lines: { include: { bundle: { select: { code: true } } } } } })
  const lineById = new Map(t.lines.map((l) => [l.id, l]))
  const moves: Move[] = []
  const settled = new Map<string, number>()
  for (const s of d.lines) {
    if (s.qty <= 0) continue
    const line = lineById.get(s.lineId)
    if (!line) throw new AppError(`That bundle is not on ${t.transferNumber}.`, 400, 'BAD_LINE')
    const open = line.shortQty - line.settledQty - (settled.get(line.id) ?? 0)
    if (s.qty > open) throw new AppError(`${line.bundle.code}: ${open} short to settle, so ${s.qty} is too many.`, 400, 'MORE_THAN_SHORT')
    if (s.outcome === 'LOST' && !by.mayApprove) throw new AppError('Writing pieces off needs a production manager.', 403, 'NEEDS_APPROVAL')
    if (s.outcome === 'LOST') await checkFloorReasons(tx, [{ id: s.lossReasonId, qty: s.qty, code: line.bundle.code, what: 'lost' }])
    moves.push({ stepId: t.toStepId, bundleId: line.bundleId, bucket: 'SHORT', qty: -s.qty, lossReasonId: s.outcome === 'LOST' ? (s.lossReasonId ?? null) : null })
    if (s.outcome === 'FOUND') moves.push({ stepId: t.toStepId, bundleId: line.bundleId, bucket: 'WIP', qty: s.qty })
    else if (s.outcome === 'NOT_SENT') moves.push({ stepId: t.fromStepId, bundleId: line.bundleId, bucket: 'DONE', qty: s.qty })
    else moves.push({ stepId: t.toStepId, bundleId: line.bundleId, bucket: 'SCRAPPED', qty: s.qty })
    settled.set(line.id, (settled.get(line.id) ?? 0) + s.qty)
  }
  if (!moves.length) throw new AppError('Enter how many pieces are being settled.', 400, 'NOTHING_SETTLED')
  const outcomes = [...new Set(d.lines.filter((l) => l.qty > 0).map((l) => l.outcome))]
  await postEvent(tx, {
    ...captureOf(d),
    moId: mo.id,
    type: 'SETTLE',
    stepId: t.toStepId,
    transferId: t.id,
    reason: `${outcomes.map((o) => ({ FOUND: 'found', NOT_SENT: 'never sent', LOST: 'written off' })[o]).join(', ')}: ${d.reason}`,
    clientKey: d.clientKey,
    createdById: by.userId,
    moves,
  })
  for (const [id, n] of settled) await tx.processTransferLine.update({ where: { id }, data: { settledQty: { increment: n } } })
  const after = await tx.processTransferLine.findMany({ where: { transferId: t.id } })
  const transfer = await tx.processTransfer.update({
    where: { id: t.id },
    data: { status: after.some((l) => l.shortQty > l.settledQty) ? 'DISCREPANCY' : 'RECEIVED' },
  })
  await syncProgress(tx, mo.id)
  return { transfer, duplicate: false }
}

/**
 * Takes a transfer back: the pieces return to the step that sent them. One
 * still on its way, or one counted in on our floor that nobody there has
 * worked on yet; after that it stands.
 */
export async function cancelTransfer(tx: Tx, transferId: string, reason: string, userId: string) {
  const head = await tx.processTransfer.findUnique({ where: { id: transferId }, select: { moId: true } })
  if (!head) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  await openMo(tx, head.moId)
  const t0 = await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId }, include: { lines: true, toStep: { select: { name: true } } } })
  if (t0.status === 'CANCELLED') throw new AppError(`${t0.transferNumber} is already cancelled.`, 409, 'ALREADY_CANCELLED')
  // Its trims partly accounted for (used, returned, damaged, short): it stands (Step 3).
  const settledTrims = await tx.processTransferTrim.count({ where: { transferId, OR: [{ usedQty: { gt: 0 } }, { returnedQty: { gt: 0 } }, { damagedQty: { gt: 0 } }, { shortQty: { gt: 0 } }] } })
  if (settledTrims) throw new AppError(`${t0.transferNumber} cannot be cancelled: its trims have been partly settled with the contractor.`, 409, 'TRIMS_SETTLED')
  // Counted in on our floor, and nobody there has touched the pieces yet: the
  // count-in is taken back first, then it is cancelled like one on its way.
  if (!t0.vendorId && t0.lines.some((l) => l.receivedQty > 0)) await takeBackCount(tx, t0, reason, userId)
  const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId }, include: { lines: true } })
  if (t.status !== 'DISPATCHED' || t.lines.some((l) => l.receivedQty > 0 || l.shortQty > 0)) {
    throw new AppError(
      t.vendorId
        ? `${t.transferNumber} cannot be cancelled: the unit has already returned some of it.`
        : `${t.transferNumber} has been received, so it stands. Send the pieces back on a new transfer if they went wrong.`,
      409,
      'ALREADY_RECEIVED',
    )
  }
  const sent = await tx.wipEvent.findFirst({ where: { transferId: t.id, type: 'DISPATCH', reversedAt: null } })
  if (sent) {
    try {
      await reverseEvent(tx, sent.id, `Cancelled ${t.transferNumber}: ${reason}`, userId)
    } catch (err) {
      // A unit does not count in on our system: what it has returned stands.
      if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') {
        throw new AppError(`${t.transferNumber} cannot be cancelled: ${t.vendorId ? 'the unit has already returned some of it' : 'some of its pieces have moved on'}.`, 409, 'ALREADY_RECEIVED')
      }
      throw err
    }
  }
  const transfer = await tx.processTransfer.update({
    where: { id: t.id },
    data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: userId, cancelReason: reason },
  })
  await syncProgress(tx, t.moId)
  return transfer
}

const transportSelect = { vehicleNo: true, transporter: true, lrNumber: true, lrDate: true, eWayBillNo: true, eWayBillDate: true } satisfies Prisma.ProcessTransferSelect

/** The vehicle, transporter, lorry receipt and e-way bill of a challan to a unit, added or put right after it went. */
export async function setTransport(tx: Tx, transferId: string, d: z.infer<typeof transportSchema>) {
  const head = await tx.processTransfer.findUnique({ where: { id: transferId }, select: { moId: true } })
  if (!head) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  await lockMo(tx, head.moId)
  const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId }, select: { id: true, transferNumber: true, status: true, vendorId: true, ...transportSelect } })
  if (!t.vendorId) throw new AppError(`${t.transferNumber} moved pieces on our own floor: only a challan to an outside unit carries transport and an e-way bill.`, 400, 'NOT_TO_A_UNIT')
  if (t.status === 'CANCELLED') throw new AppError(`${t.transferNumber} was cancelled.`, 409, 'CANCELLED')
  const eWayNo = d.eWayBillNo === undefined ? undefined : cleanEWayNo(d.eWayBillNo)
  if (eWayNo && !/^\d{12}$/.test(eWayNo)) throw new AppError(`${eWayNo} is not an e-way bill number: it is 12 digits.`, 400, 'EWAY_NO_BAD')
  const text = (v: string | null | undefined) => (v === undefined ? undefined : v || null)
  const after = await tx.processTransfer.update({
    where: { id: t.id },
    data: {
      vehicleNo: text(d.vehicleNo),
      transporter: text(d.transporter),
      lrNumber: text(d.lrNumber),
      lrDate: d.lrDate,
      eWayBillNo: eWayNo,
      eWayBillDate: d.eWayBillDate,
    },
    select: { id: true, transferNumber: true, ...transportSelect },
  })
  const before = { vehicleNo: t.vehicleNo, transporter: t.transporter, lrNumber: t.lrNumber, lrDate: t.lrDate, eWayBillNo: t.eWayBillNo, eWayBillDate: t.eWayBillDate }
  return { before, after }
}

// ─── Work at a step ───────────────────────────────────────────

export const workSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23); the process's own fields (R31).
  ...captureFields,
  ...processDataField,
  lines: z
    .array(
      z.object({
        bundleId: z.string().min(1),
        done: pcs.default(0),
        damaged: pcs.default(0),
        rejected: pcs.default(0),
        rework: pcs.default(0),
        bGrade: pcs.default(0),
        /** Not there when counted at the step: held short there until found or written off (docs/16 §4.3). */
        short: pcs.default(0),
        // Why, from Masters → Loss Reasons (docs/16 §4.4): one bundle may be on two lines with different reasons.
        damagedReasonId: lossReasonField,
        rejectedReasonId: lossReasonField,
        shortReasonId: lossReasonField,
        /** Rejected at a check: the earlier stage that caused it (Step 5, audit G15). */
        rejectedCausedAtStepId: z.string().min(1).nullish(),
      }),
    )
    .min(1, 'Pick the bundles worked on'),
  /** Whose people put the rework right: this step's, or an earlier one's. */
  reworkStepId: z.string().optional().nullable(),
  /** What was wrong, for damaged or rejected pieces — and where it went wrong. */
  reason: z.string().trim().max(500).optional().nullable(),
  personName: person,
  eventDate: z.coerce.date().optional(),
  notes: note,
  clientKey,
  /** Work beyond the material issued for the stage, allowed by a production manager (26 Dec 2026): why. */
  materialReason: z.string().trim().min(3, 'Say why the work goes ahead of the material').max(500).optional().nullable(),
})

/** Records work done at a step on pieces in hand there. */
export async function recordWork(tx: Tx, moId: string, stepId: string, d: z.infer<typeof workSchema>, userId: string, opts: { mayApprove?: boolean } = {}) {
  const mo = await openMo(tx, moId)
  if (await seen(tx, d.clientKey)) return { duplicate: true }
  const step = stepOf(mo, stepId)
  if (step.kind === 'CUTTING') throw new AppError('Cutting is recorded on the cutting document, which also makes the bundles.', 400, 'USE_CUTTING')
  const lines = byBundle(
    d.lines,
    (a, b) => ({
      ...a,
      done: a.done + b.done,
      damaged: a.damaged + b.damaged,
      rejected: a.rejected + b.rejected,
      rework: a.rework + b.rework,
      bGrade: a.bGrade + b.bGrade,
      short: a.short + b.short,
    }),
    (l) => `${l.bundleId}|${l.damaged ? (l.damagedReasonId ?? '') : ''}|${l.rejected ? `${l.rejectedReasonId ?? ''}|${l.rejectedCausedAtStepId ?? ''}` : ''}|${l.short ? (l.shortReasonId ?? '') : ''}`,
  ).filter((l) => l.done + l.damaged + l.rejected + l.rework + l.bGrade + l.short > 0)
  if (!lines.length) throw new AppError('Enter the pieces worked on.', 400, 'NOTHING_RECORDED')
  const bad = lines.reduce((s, l) => s + l.damaged + l.rejected + l.short, 0)
  const code = await bundleCodes(tx, lines.map((l) => l.bundleId))
  const why = await checkFloorReasons(
    tx,
    lines.flatMap((l) => [
      { id: l.damagedReasonId, qty: l.damaged, code: code(l.bundleId), what: 'damaged' as const },
      { id: l.rejectedReasonId, qty: l.rejected, code: code(l.bundleId), what: 'rejected' as const },
      { id: l.shortReasonId, qty: l.short, code: code(l.bundleId), what: 'short' as const },
    ]),
  )
  // With reasons from the master the words are only a note; until it has any, they say why.
  if (bad > 0 && !why.required && !d.reason?.trim()) {
    throw new AppError(lines.some((l) => l.short) ? 'Say what was wrong with the damaged or rejected pieces, or why pieces are short.' : 'Say what was wrong with the damaged or rejected pieces.', 400, 'NO_REASON')
  }
  const reworkStep = reworkStepFor(mo, step, d.reworkStepId, lines.some((l) => l.rework > 0))
  // Material ready (26 Dec 2026, the owner): pieces worked here beyond the material issued for the stage are refused,
  // or kept as Material pending when a production manager allows them with a reason. No stock moves.
  const materialShort = await assertMaterialForWork(tx, {
    moId,
    stepId: step.id,
    pieces: lines.map((l) => ({ bundleId: l.bundleId, qty: l.done + l.damaged + l.rejected + l.rework + l.bGrade })),
    reason: d.materialReason,
    mayApprove: !!opts.mayApprove,
  })
  const moves = lines.flatMap((l): Move[] => [
    { stepId: step.id, bundleId: l.bundleId, bucket: 'WIP', qty: -(l.done + l.damaged + l.rejected + l.rework + l.bGrade + l.short) },
    { stepId: step.id, bundleId: l.bundleId, bucket: 'DONE', qty: l.done },
    { stepId: step.id, bundleId: l.bundleId, bucket: 'DAMAGED', qty: l.damaged, lossReasonId: l.damaged ? (l.damagedReasonId ?? null) : null },
    { stepId: step.id, bundleId: l.bundleId, bucket: 'REJECTED', qty: l.rejected, lossReasonId: l.rejected ? (l.rejectedReasonId ?? null) : null, causedAtStepId: l.rejected ? causedAtFor(mo.steps, step, l.rejectedCausedAtStepId) : null },
    { stepId: step.id, bundleId: l.bundleId, bucket: 'REWORK', qty: l.rework, reworkStepId: reworkStep?.id ?? step.id },
    { stepId: step.id, bundleId: l.bundleId, bucket: 'B_GRADE', qty: l.bGrade },
    { stepId: step.id, bundleId: l.bundleId, bucket: 'SHORT', qty: l.short, lossReasonId: l.short ? (l.shortReasonId ?? null) : null },
  ])
  const event = await postEvent(tx, {
    ...captureOf(d),
    // Asked in full when pieces were worked; a save of losses alone may leave them out.
    ...(await processData(tx, step.id, 'work', d.data, { requireFilled: lines.some((l) => l.done > 0) })),
    moId,
    type: 'PROCESS',
    stepId: step.id,
    reworkStepId: lines.some((l) => l.rework > 0) ? reworkStep?.id ?? step.id : null,
    reason: d.reason ?? null,
    personName: d.personName,
    eventDate: d.eventDate,
    notes: d.notes,
    clientKey: d.clientKey,
    createdById: userId,
    moves,
    shortMessage: (detail) => `${detail}, so that is more than is in hand there. Receive it first if it has just arrived.`,
  })
  const materialPending = await savePending(tx, materialShort, { moId, stepId: step.id, eventId: event.id, reason: d.materialReason ?? '', allowedById: userId })
  await syncProgress(tx, moId)
  return { event, duplicate: false, materialPending }
}

/** Rework is put right by this step's people or an earlier step's — never a later one. */
function reworkStepFor(mo: OpenMo, step: OpenMo['steps'][number], reworkStepId: string | null | undefined, needed: boolean) {
  if (!needed) return null
  if (!reworkStepId) return step
  const r = stepOf(mo, reworkStepId)
  if (r.sequence > step.sequence) throw new AppError(`Rework from ${step.name} goes back to ${step.name} or a step before it, not ${r.name}.`, 400, 'BAD_REWORK_STEP')
  return r
}

export const decideSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  /** Where the pieces are now. SHORT: short when counted at the step (Record work), not on a transfer. */
  from: z.enum(['DAMAGED', 'REJECTED', 'DONE', 'SHORT']),
  /** What is decided for them. */
  to: z.enum(['REWORK', 'B_GRADE', 'SCRAPPED', 'DONE', 'WIP', 'DAMAGED', 'REJECTED']),
  // lossReasonId: why done pieces were found faulty after all (docs/16 §4.4).
  lines: z.array(z.object({ bundleId: z.string().min(1), qty: pcs, lossReasonId: lossReasonField })).min(1),
  reworkStepId: z.string().optional().nullable(),
  reason: reasonText,
  personName: person,
  eventDate: z.coerce.date().optional(),
  clientKey,
})

const DECISIONS: Record<string, string[]> = {
  DAMAGED: ['REWORK', 'B_GRADE', 'SCRAPPED', 'DONE', 'WIP'],
  REJECTED: ['REWORK', 'B_GRADE', 'SCRAPPED', 'DONE', 'WIP'],
  DONE: ['DAMAGED', 'REJECTED'],
  // Short at the step: found after all, or written off, as a transfer's short is settled (docs/16 §4.3).
  SHORT: ['WIP', 'SCRAPPED'],
}

/**
 * Pieces short at a step that were recorded short there (Record work), bundle
 * by bundle: what the step holds short less what is still open on transfers
 * counted in there, which are settled on their transfer.
 */
async function houseShort(tx: Tx, moId: string, stepId: string, bundleIds: string[]) {
  const [held, onTransfers] = await Promise.all([
    tx.wipEntry.groupBy({ by: ['bundleId'], where: { moId, stepId, bucket: 'SHORT', vendorId: null, bundleId: { in: bundleIds } }, _sum: { qty: true } }),
    tx.processTransferLine.findMany({ where: { bundleId: { in: bundleIds }, transfer: { moId, toStepId: stepId, status: { not: 'CANCELLED' } } }, select: { bundleId: true, shortQty: true, settledQty: true } }),
  ])
  const left = new Map(bundleIds.map((id) => [id, { here: 0, transfers: 0 }]))
  for (const r of held) left.get(r.bundleId)!.here += r._sum.qty ?? 0
  for (const l of onTransfers) left.get(l.bundleId)!.transfers += Math.max(0, l.shortQty - l.settledQty)
  return left
}

/**
 * A decision on pieces at a step: damaged or rejected ones put right,
 * set aside as B-grade, written off, passed after all, or checked again — or
 * done ones found faulty after all. Writing off and passing after all need a
 * production manager.
 */
export async function decide(tx: Tx, moId: string, stepId: string, d: z.infer<typeof decideSchema>, by: { userId: string; mayApprove: boolean }) {
  const mo = await openMo(tx, moId)
  if (await seen(tx, d.clientKey)) return { duplicate: true }
  const step = stepOf(mo, stepId)
  if (!DECISIONS[d.from]?.includes(d.to)) throw new AppError('That is not a decision that can be made on those pieces.', 400, 'BAD_DECISION')
  if ((d.to === 'SCRAPPED' || (d.to === 'DONE' && d.from !== 'DONE')) && !by.mayApprove) {
    throw new AppError(d.to === 'SCRAPPED' ? 'Writing pieces off needs a production manager.' : 'Passing rejected or damaged pieces as they are needs a production manager.', 403, 'NEEDS_APPROVAL')
  }
  if (d.to === 'WIP' && d.from !== 'SHORT' && !isCheck(step)) throw new AppError(`Only a check sends pieces back to be checked again; at ${step.name} send them for rework instead.`, 400, 'BAD_DECISION')
  // Done pieces found faulty name why; damaged or rejected ones keep the reason they have.
  const faulted = d.from === 'DONE'
  const lines = byBundle(
    d.lines.filter((l) => l.qty > 0),
    (a, b) => ({ ...a, qty: a.qty + b.qty }),
    (l) => `${l.bundleId}|${faulted ? (l.lossReasonId ?? '') : ''}`,
  )
  if (!lines.length) throw new AppError('Enter how many pieces.', 400, 'NOTHING_DECIDED')
  if (d.from === 'SHORT') {
    // A transfer's short is settled on the transfer, where it says whether they were ever sent.
    const left = await houseShort(tx, mo.id, step.id, lines.map((l) => l.bundleId))
    const code = await bundleCodes(tx, lines.map((l) => l.bundleId))
    for (const l of lines) {
      const at = left.get(l.bundleId)!
      const free = Math.max(0, at.here - at.transfers)
      if (l.qty > free) {
        throw new AppError(
          `${code(l.bundleId)}: ${free} short recorded at ${step.name}${at.transfers ? `; ${at.transfers} more are short on a transfer, settled on the transfer` : ''}, so ${l.qty} is too many.`,
          400,
          'MORE_THAN_SHORT',
        )
      }
    }
  }
  if (faulted) {
    const code = await bundleCodes(tx, lines.map((l) => l.bundleId))
    await checkFloorReasons(tx, lines.map((l) => ({ id: l.lossReasonId, qty: l.qty, code: code(l.bundleId), what: d.to === 'DAMAGED' ? ('damaged' as const) : ('rejected' as const) })))
  }
  const reworkStep = d.to === 'REWORK' ? reworkStepFor(mo, step, d.reworkStepId, true) : null
  const event = await postEvent(tx, {
    ...captureOf(d),
    moId,
    type: 'DECIDE',
    stepId: step.id,
    reworkStepId: reworkStep?.id ?? null,
    reason: d.reason,
    personName: d.personName,
    eventDate: d.eventDate,
    clientKey: d.clientKey,
    createdById: by.userId,
    moves: lines.flatMap((l): Move[] => [
      { stepId: step.id, bundleId: l.bundleId, bucket: d.from as WipBucket, qty: -l.qty },
      { stepId: step.id, bundleId: l.bundleId, bucket: d.to as WipBucket, qty: l.qty, reworkStepId: d.to === 'REWORK' ? reworkStep!.id : null, lossReasonId: faulted ? (l.lossReasonId ?? null) : null },
    ]),
  })
  await syncProgress(tx, moId)
  return { event, duplicate: false }
}

export const reworkDoneSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  lines: z.array(z.object({ bundleId: z.string().min(1), qty: pcs, reworkStepId: z.string().optional().nullable() })).min(1),
  personName: person,
  eventDate: z.coerce.date().optional(),
  notes: note,
  clientKey,
})

/**
 * Rework put right. At a check the pieces go back to be checked again; at any
 * other step they are done. Reworked pieces are not new production: they
 * were never counted done before.
 */
export async function reworkDone(tx: Tx, moId: string, stepId: string, d: z.infer<typeof reworkDoneSchema>, userId: string) {
  const mo = await openMo(tx, moId)
  if (await seen(tx, d.clientKey)) return { duplicate: true }
  const step = stepOf(mo, stepId)
  const back: WipBucket = isCheck(step) ? 'WIP' : 'DONE'
  const moves = d.lines
    .filter((l) => l.qty > 0)
    .flatMap((l): Move[] => [
      { stepId: step.id, bundleId: l.bundleId, bucket: 'REWORK', qty: -l.qty, reworkStepId: l.reworkStepId ?? step.id },
      { stepId: step.id, bundleId: l.bundleId, bucket: back, qty: l.qty },
    ])
  if (!moves.length) throw new AppError('Enter how many pieces were put right.', 400, 'NOTHING_RECORDED')
  const event = await postEvent(tx, {
    ...captureOf(d),
    moId,
    type: 'REWORK_DONE',
    stepId: step.id,
    personName: d.personName,
    eventDate: d.eventDate,
    notes: d.notes,
    clientKey: d.clientKey,
    createdById: userId,
    moves,
  })
  await syncProgress(tx, moId)
  return { event, duplicate: false }
}

// ─── Job work orders ──────────────────────────────────────────

export const vendorReturnSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23); the process's fields asked when goods come back (R31).
  ...captureFields,
  ...processDataField,
  lines: z
    .array(
      z.object({
        bundleId: z.string().min(1),
        accepted: pcs.default(0),
        rejected: pcs.default(0),
        /** Spoiled or lost at the unit: chargeable to them. */
        damaged: pcs.default(0),
        /** Not come back and not accounted for (24 Dec 2026, G5): short at the unit. */
        short: pcs.default(0),
        // Why, from Masters → Loss Reasons (docs/16 §4.4).
        rejectedReasonId: lossReasonField,
        damagedReasonId: lossReasonField,
        shortReasonId: lossReasonField,
      }),
    )
    .min(1, 'Pick the bundles that came back'),
  /** More back than the unit held (Excess): only a production manager accepts it, with a reason (24 Dec 2026, G5). */
  excess: z.object({ reason: z.string().trim().min(3, 'Say why more came back than they held').max(300) }).nullish(),
  theirChallanNo: z.string().trim().max(60).optional().nullable(),
  eventDate: z.coerce.date().optional(),
  /**
   * Pieces charged for at the rate; defaults to the fresh work, not rework, that
   * earns the charge: accepted, and failed or damaged pieces we pay for. Never
   * more than came back, less what the unit pays for.
   */
  chargeQty: z.number().int().min(0).max(1_000_000).optional().nullable(),
  rate: z.number().min(0).max(100_000).optional().nullable(),
  /** An order charged by the kg: what the accepted and failed pieces weighed as they came back. */
  weightKg: z.number().positive('The weight is more than nothing').max(1_000_000).optional().nullable(),
  billNo: z.string().trim().max(60).optional().nullable(),
  billDate: z.coerce.date().optional().nullable(),
  reason: z.string().trim().max(500).optional().nullable(),
  personName: person,
  notes: note,
  clientKey,
})

/** Where a return's weight is kept, beside the process's own fields. */
const WEIGHT_KEY = 'weightKg'

/**
 * Who pays for each failed or damaged lot on a return (R30, as inspection
 * does): its loss reason says. One we pay for still earns the unit its charge;
 * one they pay for earns nothing and is proposed as a debit note. With no reason
 * (the master has none yet), as before: damaged at the unit is theirs, and
 * failed waits for a decision with nothing charged.
 */
async function payersOf(tx: Tx, ids: Array<string | null | undefined>) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))]
  const paid = new Map((wanted.length ? await tx.lossReason.findMany({ where: { id: { in: wanted } }, select: { id: true, paidBy: true } }) : []).map((r) => [r.id, r.paidBy]))
  return (id: string | null | undefined, what: 'rejected' | 'damaged') => {
    const by = id ? paid.get(id) : undefined
    return { earns: by ? earnsCharge(by) : false, theyPay: by ? !earnsCharge(by) : what === 'damaged' }
  }
}

/** The pieces a return may charge for, from its own entries: accepted, and failed or damaged ones we pay for. */
async function earnableOf(tx: Tx, entries: Array<{ bucket: WipBucket; qty: number; lossReasonId: string | null }>) {
  const payer = await payersOf(tx, entries.map((e) => e.lossReasonId))
  return entries
    .filter((e) => e.qty > 0)
    .reduce((s, e) => s + (e.bucket === 'DONE' || ((e.bucket === 'REJECTED' || e.bucket === 'DAMAGED') && payer(e.lossReasonId, e.bucket === 'REJECTED' ? 'rejected' : 'damaged').earns) ? e.qty : 0), 0)
}

/** What one piece of a return weighed, for an order charged by the kg: its weight over the accepted and failed pieces. */
function kgPerPieceOf(data: unknown, entries: Array<{ bucket: WipBucket; qty: number }>) {
  const kg = readSnapshot(data).find((x) => x.key === WEIGHT_KEY)?.value
  const weighed = entries.filter((e) => e.qty > 0 && (e.bucket === 'DONE' || e.bucket === 'REJECTED')).reduce((s, e) => s + e.qty, 0)
  return typeof kg === 'number' && kg > 0 && weighed > 0 ? kg / weighed : null
}

/**
 * Pieces back from an outside unit, counted by bundle: accepted ones are done
 * at the step and can go on; rejected and damaged ones wait for a decision,
 * and their loss reason says who pays. Pieces sent back for rework come off
 * what they hold for rework; fresh work comes off the rest first.
 */
export async function vendorReturn(tx: Tx, jobWorkOrderId: string, d: z.infer<typeof vendorReturnSchema>, userId: string, opts: { mayApprove?: boolean } = {}) {
  const head = await floorOrderHead(tx, jobWorkOrderId)
  const mo = await openMo(tx, head.moId)
  if (await seen(tx, d.clientKey)) return { duplicate: true }
  const j = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: jobWorkOrderId }, include: { vendor: { select: { name: true } } } })
  if (!isFloorLive(j.status)) throw new AppError(`${j.orderNumber} is ${j.status.toLowerCase().replace('_', ' ')}.`, 409, 'NOT_OPEN')
  const rate = j.rate != null ? Number(j.rate) : null
  // The charge is at the order's rate (R57). Their bill at another rate is booked
  // under Job Work Out → Settle & bills, where a higher one needs approval.
  if (d.rate != null && d.rate !== rate) {
    throw new AppError(
      rate == null
        ? `${j.orderNumber} has no rate yet: set it under Inventory → Job Work Out (an approved change). The pieces are charged when it is set.`
        : `${j.orderNumber} is at ₹${rate} a piece. Leave the rate as it is: their bill at another rate is booked under Job Work Out → Settle & bills.`,
      400,
      'RATE_IS_THE_ORDERS',
    )
  }
  const step = stepOf(mo, head.stepId)
  // An outside stage is not one of ours (job work Part 6, 31 Dec 2026): the accepted pieces go straight into the hands
  // of the next stage of ours, never done here. Done here only when the next stage is outside too, or there is none.
  const after = nextStepAfter(mo.steps, step.id)
  const into = after && after.execution !== 'OUTSOURCED' ? after : null
  const lines = byBundle(
    d.lines,
    (a, b) => ({ ...a, accepted: a.accepted + b.accepted, rejected: a.rejected + b.rejected, damaged: a.damaged + b.damaged, short: a.short + b.short }),
    (l) => `${l.bundleId}|${l.rejected ? (l.rejectedReasonId ?? '') : ''}|${l.damaged ? (l.damagedReasonId ?? '') : ''}|${l.short ? (l.shortReasonId ?? '') : ''}`,
  ).filter((l) => l.accepted + l.rejected + l.damaged + l.short > 0)
  if (!lines.length) throw new AppError('Enter what came back.', 400, 'NOTHING_BACK')
  const code = await bundleCodes(tx, lines.map((l) => l.bundleId))
  const why = await checkFloorReasons(
    tx,
    lines.flatMap((l) => [
      { id: l.rejectedReasonId, qty: l.rejected, code: code(l.bundleId), what: 'rejected' as const },
      { id: l.damagedReasonId, qty: l.damaged, code: code(l.bundleId), what: 'damaged' as const },
    ]),
  )
  // A reason named for a short is checked; none is needed (as at the count-in).
  await checkFloorReasons(tx, lines.map((l) => ({ id: l.shortReasonId, qty: l.short, code: code(l.bundleId), what: 'short' as const })), { optional: true })
  if (lines.some((l) => l.rejected + l.damaged > 0) && !why.required && !d.reason?.trim()) throw new AppError('Say what was wrong with the rejected or damaged pieces.', 400, 'NO_REASON')
  // Their challan is entered once (shared with Receive back).
  await assertTheirChallanNew(tx, { jobWorkerId: j.vendorId, theirChallanNo: d.theirChallanNo, on: d.eventDate ?? new Date(), orderIds: [j.id] })
  const terms = await orderChargeTerms(tx, j.id)
  const weighed = lines.reduce((s, l) => s + l.accepted + l.rejected, 0)
  if (terms.basis === 'PER_KG' && weighed > 0 && !d.weightKg) {
    throw new AppError(`${j.orderNumber} is charged by the kg: weigh the ${weighed} pieces that came back and enter the weight.`, 400, 'NO_WEIGHT')
  }
  const kgPerPiece = terms.basis === 'PER_KG' && d.weightKg && weighed > 0 ? d.weightKg / weighed : null
  const payer = await payersOf(tx, lines.flatMap((l) => [l.rejectedReasonId, l.damagedReasonId]))

  let held = await balancesOf(tx, mo.id)
  const at = (bundleId: string, bucket: WipBucket) =>
    held.filter((r) => r.stepId === step.id && r.vendorId === j.vendorId && r.bucket === bucket && r.bundleId === bundleId).reduce((s, r) => s + r.qty, 0)
  // More back than the unit holds (G5): refused, unless a production manager accepts it with a reason; the extra
  // is the sender's miscount, taken off what the step that sent it has done (then, at a working step, in hand).
  const wanted = new Map<string, number>()
  for (const l of lines) wanted.set(l.bundleId, (wanted.get(l.bundleId) ?? 0) + l.accepted + l.rejected + l.damaged + l.short)
  const over = [...wanted].map(([bundleId, qty]) => ({ bundleId, extra: qty - at(bundleId, 'WIP') - at(bundleId, 'REWORK') })).filter((x) => x.extra > 0)
  if (over.length) {
    const first = over[0]
    const words = `${code(first.bundleId)}: ${j.vendor.name} holds ${first.extra > 0 ? at(first.bundleId, 'WIP') + at(first.bundleId, 'REWORK') : 0}, ${wanted.get(first.bundleId)} entered.`
    if (!d.excess) throw new AppError(`${words} More back than they held needs a production manager, with a reason.`, 400, 'MORE_THAN_HELD')
    if (!opts.mayApprove) throw new AppError(`${words} Only a production manager can accept more back than they held.`, 403, 'NEEDS_APPROVAL')
    const excessMoves: Move[] = []
    for (const x of over) {
      const via = await tx.processTransferLine.findFirst({
        where: { bundleId: x.bundleId, transfer: { jobWorkOrderId: j.id, vendorId: j.vendorId, status: { not: 'CANCELLED' } } },
        orderBy: { transfer: { dispatchDate: 'desc' } },
        select: { transfer: { select: { fromStepId: true } } },
      })
      const sender = via ? stepOf(mo, via.transfer.fromStepId) : null
      if (!sender) throw new AppError(`${code(x.bundleId)} did not go to ${j.vendor.name} on ${j.orderNumber}.`, 409, 'NOT_SENT_HERE')
      const senderDone = held.filter((r) => r.stepId === sender.id && r.bundleId === x.bundleId && r.bucket === 'DONE' && !r.vendorId).reduce((s, r) => s + r.qty, 0)
      const done = sendsFromHand(sender) ? Math.min(x.extra, Math.max(0, senderDone)) : x.extra
      excessMoves.push(
        { stepId: sender.id, bundleId: x.bundleId, bucket: 'DONE', qty: -done },
        { stepId: sender.id, bundleId: x.bundleId, bucket: 'WIP', qty: -(x.extra - done) },
        { stepId: step.id, bundleId: x.bundleId, bucket: 'WIP', qty: x.extra, vendorId: j.vendorId },
      )
    }
    await postEvent(tx, {
      ...captureOf(d),
      moId: mo.id,
      type: 'EXCESS',
      stepId: step.id,
      vendorId: j.vendorId,
      jobWorkOrderId: j.id,
      eventDate: d.eventDate,
      personName: d.personName,
      reason: `More back from ${j.vendor.name} than they held, accepted by a production manager: ${d.excess.reason}`,
      createdById: userId,
      moves: excessMoves,
      shortMessage: (detail) => `More came back than ${j.vendor.name} held, and the step that sent it has no more done to account for the extra (${detail}). Count again.`,
    })
    held = await balancesOf(tx, mo.id)
  }
  let fresh = 0
  let earnable = 0
  const theyPay: Array<{ bundleId: string; kind: 'REJECTED' | 'DAMAGED'; qty: number; reasonId: string | null }> = []
  const moves: Move[] = []
  // One bundle on two lines (two reasons) takes from what the unit holds once, in turn.
  const taken = new Map<string, number>()
  for (const l of lines) {
    const total = l.accepted + l.rejected + l.damaged + l.short
    const fromWork = Math.min(total, Math.max(0, at(l.bundleId, 'WIP') - (taken.get(l.bundleId) ?? 0)))
    taken.set(l.bundleId, (taken.get(l.bundleId) ?? 0) + fromWork)
    const fromRework = total - fromWork
    const rej = payer(l.rejectedReasonId, 'rejected')
    const dmg = payer(l.damagedReasonId, 'damaged')
    const earned = (rej.earns ? l.rejected : 0) + (dmg.earns ? l.damaged : 0)
    const freshAccepted = Math.min(l.accepted, fromWork)
    // Fresh work earns the charge: the accepted pieces first, then failed or damaged ones we pay for.
    fresh += freshAccepted + Math.min(fromWork - freshAccepted, earned)
    earnable += l.accepted + earned
    if (l.rejected && rej.theyPay) theyPay.push({ bundleId: l.bundleId, kind: 'REJECTED', qty: l.rejected, reasonId: l.rejectedReasonId ?? null })
    if (l.damaged && dmg.theyPay) theyPay.push({ bundleId: l.bundleId, kind: 'DAMAGED', qty: l.damaged, reasonId: l.damagedReasonId ?? null })
    moves.push(
      { stepId: step.id, bundleId: l.bundleId, bucket: 'WIP', qty: -fromWork, vendorId: j.vendorId },
      { stepId: step.id, bundleId: l.bundleId, bucket: 'REWORK', qty: -fromRework, vendorId: j.vendorId, reworkStepId: step.id },
      into ? { stepId: into.id, bundleId: l.bundleId, bucket: 'WIP', qty: l.accepted } : { stepId: step.id, bundleId: l.bundleId, bucket: 'DONE', qty: l.accepted },
      { stepId: step.id, bundleId: l.bundleId, bucket: 'REJECTED', qty: l.rejected, lossReasonId: l.rejected ? (l.rejectedReasonId ?? null) : null },
      { stepId: step.id, bundleId: l.bundleId, bucket: 'DAMAGED', qty: l.damaged, lossReasonId: l.damaged ? (l.damagedReasonId ?? null) : null },
      // Short at the unit: kept against it (its vendor), so its losses and stock show it.
      { stepId: step.id, bundleId: l.bundleId, bucket: 'SHORT', qty: l.short, vendorId: j.vendorId, lossReasonId: l.short ? (l.shortReasonId ?? null) : null },
    )
  }
  const charged = d.chargeQty ?? fresh
  if (charged > earnable) {
    const paidByThem = theyPay.reduce((s, p) => s + p.qty, 0)
    throw new AppError(
      `Pieces charged can be at most ${earnable}: what came back${paidByThem ? `, less the ${paidByThem} ${j.vendor.name} pays for` : ''}.`,
      400,
      'CHARGE_OVER',
    )
  }
  // Material ready (26 Dec 2026): a return is never refused — the pieces are back — but beyond what the unit was given
  // it is kept as Material pending by itself, and the production managers are told.
  const materialShort = await checkMaterialForWork(tx, {
    moId: mo.id,
    stepId: step.id,
    vendorId: j.vendorId,
    pieces: lines.map((l) => ({ bundleId: l.bundleId, qty: l.accepted + l.rejected + l.damaged })),
  })
  const fields = await processData(tx, step.id, 'return', d.data, { requireFilled: lines.some((l) => l.accepted > 0) })
  // The weight goes with the process's own fields, so the return's history shows it and a later bill reads it.
  const weight = kgPerPiece != null ? [{ key: WEIGHT_KEY, label: 'Weight back', unit: 'kg', value: d.weightKg! }] : []
  const data = weight.length ? { data: [...(Array.isArray(fields.data) ? fields.data : []), ...weight] as Prisma.InputJsonValue } : fields
  const event = await postEvent(tx, {
    ...captureOf(d),
    ...data,
    moId: mo.id,
    type: 'VENDOR_RETURN',
    stepId: step.id,
    vendorId: j.vendorId,
    jobWorkOrderId: j.id,
    theirChallanNo: d.theirChallanNo ?? null,
    chargeQty: charged,
    chargeRate: rate,
    billNo: d.billNo ?? null,
    billDate: d.billDate ?? null,
    reason: d.reason ?? null,
    personName: d.personName,
    eventDate: d.eventDate,
    notes: d.notes,
    clientKey: d.clientKey,
    createdById: userId,
    moves,
    shortMessage: (detail) => `${j.vendor.name} does not hold that many: ${detail}.`,
  })
  // What we owe the unit: the pieces that earn it, at the order's rate (R57) —
  // by the kg, at what one piece weighed. The floor's pieces are not in stock,
  // so none of it goes into stock value; the MO's cost sheet carries it.
  const charge = await recordCharge(tx, { terms: { ...terms, kgPerPiece }, source: 'FLOOR_RETURN', pieces: charged, wipEventId: event.id, chargeDate: event.eventDate, valueAdded: 0 })
  // What the unit owes us: the failed or damaged pieces it pays for, at the value they went out at (R57, D1).
  const unpriced = new Set<string>()
  let proposed = 0
  for (const p of theyPay) {
    const sent = await sentValueOf(tx, j.id, p.bundleId)
    const piece = await pieceItemOf(tx, p.bundleId)
    if (!sent || !piece) {
      unpriced.add(p.bundleId)
      continue
    }
    await propose(tx, { terms, kind: p.kind, qty: p.qty, valuePerUnit: sent.value, wipEventId: event.id, itemId: piece.itemId, sizeId: piece.sizeId, reasonId: p.reasonId })
    proposed += p.qty
  }
  if (materialShort.length) {
    const why = `Returned by ${j.vendor.name} above the material it was given`
    await savePending(tx, materialShort, { moId: mo.id, stepId: step.id, eventId: event.id, reason: why, allowedById: null, vendorId: j.vendorId })
    await notifyProductionManagers(tx, {
      title: 'Material pending',
      message: `${mo.moNumber} at ${step.name}: ${why} — ${materialShort.map((s) => s.item.name).join(', ')}.`,
      href: `/production/orders?open=${mo.id}`,
      type: 'MATERIAL_PENDING',
    })
  }
  await syncChallans(tx, j.id)
  await syncProgress(tx, mo.id)
  return {
    event,
    duplicate: false,
    proposed,
    /** Where the accepted pieces went: the next stage of ours, in hand (Part 6); null when they wait here, done. */
    into: into ? { id: into.id, name: into.name } : null,
    chargeAmount: charge?.amount == null ? null : Number(charge.amount),
    ...(unpriced.size
      ? { warning: `${unpriced.size} bundle${unpriced.size === 1 ? '' : 's'} of pieces they pay for went out before challans carried a value, so no debit note is proposed for them. Raise one by hand.` }
      : {}),
  }
}

export const sendBackSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  from: z.enum(['REJECTED', 'DAMAGED']),
  lines: z.array(z.object({ bundleId: z.string().min(1), qty: pcs })).min(1),
  reason: reasonText,
  issuedBy: person,
  /** Who hands them over, from Masters → Employees (24 Dec 2026). */
  issuedById: z.string().nullish(),
  ...transportFields,
  dispatchDate: z.coerce.date().optional(),
  notes: note,
  clientKey,
})

/**
 * Rejected pieces sent back to the unit to put right, on a challan of their
 * own, with its e-way bill check worked out and kept on it as on any challan
 * to a unit, and stopped without the number as dispatch is.
 */
export async function sendBack(tx: Tx, jobWorkOrderId: string, d: z.infer<typeof sendBackSchema>, userId: string) {
  const issuer = await employeeOf(tx, d.issuedById)
  if (issuer) d = { ...d, issuedBy: issuer.name }
  const head = await floorOrderHead(tx, jobWorkOrderId)
  const stepId = head.stepId
  const mo = await openMo(tx, head.moId)
  if (await seen(tx, d.clientKey)) return { transfer: await tx.processTransfer.findUniqueOrThrow({ where: { clientKey: d.clientKey! } }), duplicate: true }
  const j = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: jobWorkOrderId } })
  if (!isFloorLive(j.status)) throw new AppError(`${j.orderNumber} is ${j.status.toLowerCase().replace('_', ' ')}.`, 409, 'NOT_OPEN')
  const lines = byBundle(
    d.lines.filter((l) => l.qty > 0),
    (a, b) => ({ ...a, qty: a.qty + b.qty }),
  )
  if (!lines.length) throw new AppError('Enter how many pieces go back.', 400, 'NOTHING_SENT')
  const bundles = await tx.productionBundle.findMany({ where: { id: { in: lines.map((l) => l.bundleId) }, moId: mo.id }, select: { id: true, sizeId: true } })
  if (bundles.length !== lines.length) throw new AppError('One of those bundles is not on this order.', 400, 'BAD_BUNDLE')
  const sizeOf = new Map(bundles.map((b) => [b.id, b.sizeId]))
  const when = d.dispatchDate ?? new Date()
  // The same pieces, back for rework: the value they first went out at.
  const before = await sentValueOf(tx, j.id, lines[0].bundleId)
  const eWayNo = cleanEWayNo(d.eWayBillNo)
  const eWay = before
    ? await challanEWay(tx, { steps: mo.steps, fromStepId: stepId, vendorId: j.vendorId, bundleId: lines[0].bundleId, value: before.value * lines.reduce((s, l) => s + l.qty, 0), eWayNo, refuse: true })
    : null
  const transfer = await tx.processTransfer.create({
    data: {
      transferNumber: await nextDocumentNumber(tx, 'JW', when),
      moId: mo.id,
      fromStepId: stepId,
      toStepId: stepId,
      vendorId: j.vendorId,
      jobWorkOrderId: j.id,
      ...(before ? { valuePerPiece: before.value, valueSource: `As sent on ${before.challan}: back for rework` } : {}),
      isRework: true,
      dispatchDate: when,
      issuedBy: d.issuedBy ?? null,
      issuedById: issuer?.id ?? null,
      vehicleNo: d.vehicleNo ?? null,
      transporter: d.transporter || null,
      lrNumber: d.lrNumber || null,
      lrDate: d.lrDate ?? null,
      eWayBillNo: eWayNo,
      eWayBillDate: d.eWayBillDate ?? null,
      eWayRequired: eWay?.required ?? null,
      eWayReason: eWay?.reason ?? null,
      notes: [d.reason, d.notes].filter(Boolean).join(' · ') || null,
      createdById: userId,
      clientKey: d.clientKey ?? null,
      lines: { create: lines.map((l) => ({ bundleId: l.bundleId, sizeId: sizeOf.get(l.bundleId) ?? null, dispatchedQty: l.qty })) },
    },
  })
  await postEvent(tx, {
    ...captureOf(d),
    moId: mo.id,
    type: 'DISPATCH',
    stepId: stepId,
    transferId: transfer.id,
    vendorId: j.vendorId,
    jobWorkOrderId: j.id,
    reworkStepId: stepId,
    reason: d.reason,
    eventDate: when,
    personName: d.issuedBy,
    createdById: userId,
    moves: lines.flatMap((l): Move[] => [
      { stepId: stepId, bundleId: l.bundleId, bucket: d.from, qty: -l.qty },
      { stepId: stepId, bundleId: l.bundleId, bucket: 'REWORK', qty: l.qty, vendorId: j.vendorId, reworkStepId: stepId },
    ]),
  })
  await syncProgress(tx, mo.id)
  return { transfer, duplicate: false }
}

/**
 * A unit's challans, marked back as its returns come in. A unit does not count
 * in on our system, so each return is set against the oldest challan of each
 * bundle first: a challan is back when all it carried has come back, partly
 * back while some has. Pieces that came back under bundles made at the unit
 * (HANDED_OVER) count for the bundles they were made from. Worked out afresh
 * after every return, and after one is undone.
 */
export async function syncChallans(tx: Tx, jobWorkOrderId: string) {
  const j = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: jobWorkOrderId }, select: { moId: true, stepId: true, vendorId: true } })
  const [challans, returned, handed] = await Promise.all([
    tx.processTransfer.findMany({
      where: { jobWorkOrderId, status: { not: 'CANCELLED' } },
      orderBy: [{ dispatchDate: 'asc' }, { createdAt: 'asc' }],
      include: { lines: true },
    }),
    tx.wipEntry.groupBy({
      by: ['bundleId'],
      where: { eventType: 'VENDOR_RETURN', qty: { lt: 0 }, vendorId: { not: null }, event: { jobWorkOrderId, reversedAt: null } },
      _sum: { qty: true },
    }),
    j.moId && j.stepId
      ? tx.wipEntry.findMany({
          where: { moId: j.moId, stepId: j.stepId, vendorId: j.vendorId, eventType: { in: HANDED_OVER }, event: { reversedAt: null } },
          select: { eventId: true, bundleId: true, moLineId: true, sizeId: true, qty: true, event: { select: { createdAt: true } } },
        })
      : [],
  ])
  const back = new Map(returned.map((r) => [r.bundleId, -(r._sum.qty ?? 0)]))
  backToSources(back, handed)
  for (const t of challans) {
    let sent = 0
    let got = 0
    for (const l of t.lines) {
      const left = back.get(l.bundleId) ?? 0
      const qty = Math.min(l.dispatchedQty, left)
      back.set(l.bundleId, left - qty)
      if (qty !== l.receivedQty) await tx.processTransferLine.update({ where: { id: l.id }, data: { receivedQty: qty } })
      sent += l.dispatchedQty
      got += qty
    }
    const status = got >= sent ? 'RECEIVED' : got > 0 ? 'PARTLY_RECEIVED' : 'DISPATCHED'
    if (status !== t.status) await tx.processTransfer.update({ where: { id: t.id }, data: { status, receivedAt: got ? t.receivedAt ?? new Date() : null } })
  }
}

/**
 * Pieces back under bundles made at the unit, moved onto the bundles they were
 * made from (per colour and size, as the hand-over moved them): a new bundle's
 * first pieces back are its sources', any more its own (sent back to put right
 * on a challan of its own). Newest hand-over first, so a bundle made from one
 * made earlier traces back to the challans.
 */
function backToSources(back: Map<string, number>, handed: Array<{ eventId: string; bundleId: string; moLineId: string; sizeId: string | null; qty: number; event: { createdAt: Date } }>) {
  type Row = { givers: Array<{ bundleId: string; qty: number }>; made: Array<{ bundleId: string; qty: number }> }
  const events = new Map<string, { at: number; rows: Map<string, Row> }>()
  for (const e of handed) {
    const ev = events.get(e.eventId) ?? { at: e.event.createdAt.getTime(), rows: new Map<string, Row>() }
    const k = `${e.moLineId}|${e.sizeId ?? ''}`
    const row = ev.rows.get(k) ?? { givers: [], made: [] }
    if (e.qty < 0) row.givers.push({ bundleId: e.bundleId, qty: -e.qty })
    else row.made.push({ bundleId: e.bundleId, qty: e.qty })
    ev.rows.set(k, row)
    events.set(e.eventId, ev)
  }
  for (const ev of [...events.values()].sort((a, b) => b.at - a.at)) {
    for (const row of ev.rows.values()) {
      let pool = 0
      for (const m of row.made) {
        const got = back.get(m.bundleId) ?? 0
        const theirs = Math.min(got, m.qty)
        back.set(m.bundleId, got - theirs)
        pool += theirs
      }
      for (const g of row.givers) {
        const take = Math.min(pool, g.qty)
        if (take > 0) back.set(g.bundleId, (back.get(g.bundleId) ?? 0) + take)
        pool -= take
      }
    }
  }
}

/** Closes a job work order once the unit holds nothing of it. */
export async function closeJobWorkOrder(tx: Tx, jobWorkOrderId: string) {
  const head = await floorOrderHead(tx, jobWorkOrderId)
  await lockMo(tx, head.moId)
  const j = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: jobWorkOrderId }, include: { vendor: { select: { name: true } } } })
  if (!isFloorLive(j.status)) throw new AppError(`${j.orderNumber} is already ${j.status.toLowerCase().replace('_', ' ')}.`, 409, 'NOT_OPEN')
  const held = (await balancesOf(tx, head.moId)).filter((r) => r.stepId === head.stepId && r.vendorId === j.vendorId).reduce((s, r) => s + r.qty, 0)
  if (held > 0) throw new AppError(`${j.vendor.name} still holds ${held} pieces of ${j.orderNumber}. Record them back (damaged, if they are lost) first.`, 409, 'STILL_HELD')
  return tx.jobWorkOrder.update({ where: { id: j.id }, data: { status: 'CLOSED', closedAt: new Date() } })
}

export const billSchema = z.object({
  billNo: z.string().trim().min(1, 'Enter their bill number').max(60),
  billDate: z.coerce.date().optional().nullable(),
  chargeQty: z.number().int().min(0).max(1_000_000).optional().nullable(),
  rate: z.number().min(0).max(100_000).optional().nullable(),
})

/** Their bill for a return, when it comes: which return it charges for, and at what. */
export async function setReturnBill(tx: Tx, eventId: string, d: z.infer<typeof billSchema>) {
  const head = await tx.wipEvent.findUnique({ where: { id: eventId }, select: { moId: true } })
  if (!head) throw new AppError('That return was not found.', 404, 'NOT_FOUND')
  // The lock an undo takes: noted while the same return is being undone, it waits, then finds it undone.
  await lockMo(tx, head.moId)
  const ev = await tx.wipEvent.findUniqueOrThrow({
    where: { id: eventId },
    select: { id: true, type: true, reversedAt: true, chargeRate: true, jobWorkOrderId: true, data: true, entries: { select: { bucket: true, qty: true, lossReasonId: true } } },
  })
  if (ev.type !== 'VENDOR_RETURN') throw new AppError('That return was not found.', 404, 'NOT_FOUND')
  if (ev.reversedAt) throw new AppError('That return has been undone.', 409, 'UNDONE')
  if (d.rate != null && d.rate !== (ev.chargeRate == null ? null : Number(ev.chargeRate))) {
    throw new AppError('The rate is the order\'s. Their bill at another rate is booked under Job Work Out → Settle & bills, where a higher one needs approval.', 400, 'RATE_IS_THE_ORDERS')
  }
  // Fewer or more pieces charged: the return's charge follows, while no bill has it.
  if (d.chargeQty != null) {
    const most = await earnableOf(tx, ev.entries)
    if (d.chargeQty > most) throw new AppError(`That return can charge for at most ${most} pieces: what came back, less what the unit pays for.`, 400, 'CHARGE_OVER')
    const billed = await tx.jobWorkChargeBilling.findFirst({ where: { charge: { wipEventId: ev.id }, purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { purchaseInvoice: { select: { billNumber: true } } } })
    if (billed) throw new AppError(`That return's charge is billed on ${billed.purchaseInvoice.billNumber}. Cancel that bill first.`, 409, 'CHARGES_BILLED')
    await dropCharges(tx, { wipEventId: ev.id })
    if (ev.jobWorkOrderId) {
      const terms = await orderChargeTerms(tx, ev.jobWorkOrderId)
      const kgPerPiece = terms.basis === 'PER_KG' ? kgPerPieceOf(ev.data, ev.entries) : null
      await recordCharge(tx, { terms: { ...terms, kgPerPiece }, source: 'FLOOR_RETURN', pieces: d.chargeQty, wipEventId: ev.id, valueAdded: 0 })
    }
  }
  return tx.wipEvent.update({
    where: { id: ev.id },
    data: {
      billNo: d.billNo,
      billDate: d.billDate ?? null,
      ...(d.chargeQty != null ? { chargeQty: d.chargeQty } : {}),
    },
  })
}

// ─── Packing into finished goods ──────────────────────────────

/**
 * Pieces a receipt may take from a place: first quality from what a last step
 * has passed (or holds in hand, at a last step that packs from hand), B-grade
 * from what is set aside as B-grade at any step. Never pieces at a unit.
 */
const packableAt = (r: BalanceRow, grade: 'A' | 'B', lastIds: Set<string>, handIds: Set<string>) =>
  !r.vendorId && (grade === 'B' ? r.bucket === 'B_GRADE' : (r.bucket === 'DONE' && lastIds.has(r.stepId)) || (r.bucket === 'WIP' && handIds.has(r.stepId)))

/**
 * What an order has ready to pack, by colour line and size, grade A and B
 * apart: exactly what packForReceipt may take (barcodes Phase 3, Pack cartons).
 * An order with no route has nothing on the floor, so nothing here.
 */
export async function readyToPack(db: Tx, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      id: true,
      steps: { orderBy: { sequence: 'asc' }, select: stepSelect },
      lines: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          color: true,
          styleId: true,
          style: { select: { code: true } },
          sizes: { select: { sizeId: true, size: { select: { code: true, sequence: true } } } },
          soLine: { select: { itemId: true, item: { select: { code: true } } } },
        },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (!mo.steps.length) return []
  const last = mo.steps.filter((s) => isLastStep(mo.steps, s.id))
  const lastIds = new Set(last.map((s) => s.id))
  const handIds = new Set(last.filter(sendsFromHand).map((s) => s.id))
  const [bundles, held, styleItems] = await Promise.all([
    db.productionBundle.findMany({ where: { moId }, select: { id: true, moLineId: true } }),
    balancesOf(db, moId),
    db.item.findMany({
      where: { type: 'FINISHED_GOOD', isActive: true, styleId: { in: mo.lines.filter((l) => !l.soLine).map((l) => l.styleId) } },
      select: { id: true, code: true, styleId: true, color: true },
    }),
  ])
  const sized = await sizeBalancesOf(db, bundles.map((b) => b.id))
  const lineOf = new Map(bundles.map((b) => [b.id, b.moLineId]))
  const sums = new Map<string, number>()
  for (const r of held) {
    for (const grade of ['A', 'B'] as const) {
      if (!packableAt(r, grade, lastIds, handIds)) continue
      const moLineId = lineOf.get(r.bundleId)
      if (!moLineId) continue
      for (const [sizeId, q] of sized.get(keyOf(r)) ?? []) {
        if (!sizeId || q <= 0) continue
        const k = `${moLineId}|${sizeId}|${grade}`
        sums.set(k, (sums.get(k) ?? 0) + q)
      }
    }
  }
  const sameColour = (a: string | null, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase()
  return mo.lines.map((l) => {
    const item = l.soLine ? { id: l.soLine.itemId, code: l.soLine.item.code } : (styleItems.find((i) => i.styleId === l.styleId && sameColour(i.color, l.color)) ?? null)
    return {
      moLineId: l.id,
      itemId: item?.id ?? null,
      itemCode: item?.code ?? null,
      color: l.color,
      style: l.style.code,
      sizes: [...l.sizes]
        .sort((a, b) => a.size.sequence - b.size.sequence)
        .map((z) => ({ sizeId: z.sizeId, code: z.size.code, a: sums.get(`${l.id}|${z.sizeId}|A`) ?? 0, b: sums.get(`${l.id}|${z.sizeId}|B`) ?? 0 })),
    }
  })
}

/**
 * The order's bundles as Pack cartons picks them (24 Dec 2026, the owner: "every packed piece must come from a named
 * bundle"): what each has ready to pack, grade A and B apart and by the size its pieces are now (the same pieces
 * packForReceipt may take); what is still on the floor, and where most of it is; the cartons its pieces went into; and
 * whether its cut was cancelled. In bundle order.
 */
export async function packableBundles(db: Tx, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: { id: true, steps: { orderBy: { sequence: 'asc' }, select: stepSelect }, lines: { select: { id: true, color: true, style: { select: { code: true } } } } },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const last = mo.steps.filter((s) => isLastStep(mo.steps, s.id))
  const lastIds = new Set(last.map((s) => s.id))
  const handIds = new Set(last.filter(sendsFromHand).map((s) => s.id))
  const stepName = new Map(mo.steps.map((s) => [s.id, s.name]))
  const lineOf = new Map(mo.lines.map((l) => [l.id, l]))
  const [bundles, held] = await Promise.all([
    db.productionBundle.findMany({
      where: { moId },
      orderBy: { bundleNo: 'asc' },
      select: { id: true, code: true, bundleNo: true, moLineId: true, sizeId: true, cuttingOrder: { select: { status: true } } },
    }),
    balancesOf(db, moId),
  ])
  const ids = bundles.map((b) => b.id)
  const [sized, packs] = await Promise.all([
    sizeBalancesOf(db, ids),
    db.wipEntry.findMany({
      where: { bundleId: { in: ids }, bucket: { in: ['PACKED', 'PACKED_B'] }, qty: { gt: 0 }, event: { type: 'PACK', reversedAt: null, fgReceiptId: { not: null } } },
      select: { bundleId: true, event: { select: { fgReceiptId: true } } },
    }),
  ])
  const receiptIds = [...new Set(packs.map((p) => p.event.fgReceiptId!))]
  const cartonOf = new Map(
    (receiptIds.length ? await db.fgCarton.findMany({ where: { fgReceiptId: { in: receiptIds } }, orderBy: { code: 'asc' }, select: { code: true, fgReceiptId: true } }) : []).map((c) => [c.fgReceiptId!, c.code]),
  )
  const looseIds = receiptIds.filter((id) => !cartonOf.has(id))
  const looseReceipt = new Map(
    (looseIds.length ? await db.finishedGoodsReceipt.findMany({ where: { id: { in: looseIds } }, select: { id: true, fgrNumber: true } }) : []).map((r) => [r.id, r.fgrNumber]),
  )
  const sizeIds = new Set<string>(bundles.map((b) => b.sizeId).filter((x): x is string => !!x))
  for (const at of sized.values()) for (const k of at.keys()) if (k) sizeIds.add(k)
  const sizes = new Map((await db.size.findMany({ where: { id: { in: [...sizeIds] } }, select: { id: true, code: true, sequence: true } })).map((z) => [z.id, z]))

  return bundles.map((b) => {
    const parts = { A: new Map<string, number>(), B: new Map<string, number>() }
    // Pieces not ready to pack, by step and kind of place: still being made, on the way, waiting for a decision…
    const onFloor = new Map<string, { stepId: string; bucket: string; qty: number }>()
    for (const r of held) {
      if (r.bundleId !== b.id || r.qty <= 0 || ['PACKED', 'PACKED_B', 'SCRAPPED'].includes(r.bucket)) continue
      const grade = packableAt(r, 'A', lastIds, handIds) ? 'A' : packableAt(r, 'B', lastIds, handIds) ? 'B' : null
      if (!grade) {
        const k = `${r.stepId}|${r.bucket}`
        onFloor.set(k, { stepId: r.stepId, bucket: r.bucket, qty: (onFloor.get(k)?.qty ?? 0) + r.qty })
        continue
      }
      // By the size the pieces are now, as readyToPack counts them (pieces with no size are not packed by size).
      for (const [z, q] of sized.get(keyOf(r)) ?? []) {
        if (!z || q <= 0) continue
        parts[grade].set(z, (parts[grade].get(z) ?? 0) + q)
      }
    }
    // Its own size first, then the others in the size run's order.
    const ordered = (m: Map<string, number>) =>
      [...m]
        .filter(([, q]) => q > 0)
        .sort(([x], [y]) => (x === b.sizeId ? -1 : y === b.sizeId ? 1 : (sizes.get(x)?.sequence ?? 0) - (sizes.get(y)?.sequence ?? 0)))
        .map(([sizeId, qty]) => ({ sizeId, size: sizes.get(sizeId)?.code ?? null, qty }))
    const A = ordered(parts.A)
    const B = ordered(parts.B)
    const main = A[0]?.sizeId ?? B[0]?.sizeId ?? b.sizeId
    const most = [...onFloor.values()].sort((x, y) => y.qty - x.qty)[0]
    const line = lineOf.get(b.moLineId)
    return {
      bundleId: b.id,
      code: b.code,
      bundleNo: b.bundleNo,
      moLineId: b.moLineId,
      colour: line?.color ?? '',
      style: line?.style.code ?? '',
      sizeId: main,
      size: main ? (sizes.get(main)?.code ?? null) : null,
      a: A.reduce((t, p) => t + p.qty, 0),
      b: B.reduce((t, p) => t + p.qty, 0),
      sizes: { A: A.map((p) => p.size ?? '').filter(Boolean), B: B.map((p) => p.size ?? '').filter(Boolean) },
      parts: { A, B },
      floor: [...onFloor.values()].reduce((t, p) => t + p.qty, 0),
      floorAt: most ? (stepName.get(most.stepId) ?? null) : null,
      floorBucket: most?.bucket ?? null,
      packedIn: [...new Set(packs.filter((p) => p.bundleId === b.id).map((p) => cartonOf.get(p.event.fgReceiptId!)).filter((c): c is string => !!c))].sort(),
      // Packed into stock with no carton (Put into stock without a carton, or Finished Goods In): its receipts.
      packedLoose: [...new Set(packs.filter((p) => p.bundleId === b.id && !cartonOf.has(p.event.fgReceiptId!)).map((p) => looseReceipt.get(p.event.fgReceiptId!)).filter((c): c is string => !!c))].sort(),
      cancelled: b.cuttingOrder?.status === 'CANCELLED',
    }
  })
}
export type PackableBundle = Awaited<ReturnType<typeof packableBundles>>[number]

/**
 * Takes the pieces a finished-goods receipt books in off the floor: first
 * quality only from pieces the last step has passed, B-grade only from pieces
 * set aside as B-grade. The oldest bundles go first. Refused when the floor
 * has not finished that many — nothing is packed that was not made.
 *
 * A size is taken by the size the pieces are now, not the size their bundle was
 * cut in: since 12 Nov 2026 a bundle can hold pieces made as another size, so
 * XS booked in finds the XS pieces of an S bundle, and S booked in leaves them.
 */
export async function packForReceipt(
  tx: Tx,
  a: {
    moId: string
    fgReceiptId: string
    lines: Array<{ itemId: string; sizeId: string | null; qty: number; grade: string }>
    userId: string
    date: Date
    capture?: ReturnType<typeof captureOf>
    bundleIds?: string[] | null
    /** Pack cartons (24 Dec 2026): the pieces come from exactly these bundles, so many of each size; else as below. */
    fromBundles?: Array<{ bundleId: string; sizeId: string | null; qty: number }> | null
  },
) {
  const mo = await openMo(tx, a.moId)
  const scannedFirst = (r: BalanceRow) => (a.bundleIds?.includes(r.bundleId) ? 0 : 1)
  const [moLines, bundles, held, items] = await Promise.all([
    tx.mOLine.findMany({ where: { moId: mo.id }, select: { id: true, styleId: true, color: true, soLine: { select: { itemId: true } } } }),
    tx.productionBundle.findMany({ where: { moId: mo.id }, select: { id: true, bundleNo: true, moLineId: true, sizeId: true } }),
    balancesOf(tx, mo.id),
    tx.item.findMany({ where: { id: { in: [...new Set(a.lines.map((l) => l.itemId))] } }, select: { id: true, code: true, styleId: true, color: true } }),
  ])
  const itemById = new Map(items.map((i) => [i.id, i]))
  const sizeCodes = new Map(
    (await tx.size.findMany({ where: { id: { in: a.lines.map((l) => l.sizeId).filter(Boolean) as string[] } }, select: { id: true, code: true } })).map((s) => [s.id, s.code]),
  )
  const last = mo.steps.filter((s) => isLastStep(mo.steps, s.id))
  const lastIds = new Set(last.map((s) => s.id))
  const bundleNo = new Map(bundles.map((b) => [b.id, b.bundleNo]))
  const left = new Map(held.map((r) => [keyOf(r), r.qty]))
  // What each place holds, size by size, as the pieces are now.
  const leftOfSize = new Map<string, number>()
  for (const [k, at] of await sizeBalancesOf(tx, bundles.map((b) => b.id))) for (const [size, q] of at) leftOfSize.set(`${k}|${size ?? ''}`, q)

  const moves: Move[] = []
  if (a.fromBundles?.length) {
    // Named bundles: so many pieces of each, done pieces first, then those in hand at a packing step. One grade.
    if (new Set(a.lines.map((l) => l.grade)).size > 1) throw new AppError('Packed from named bundles, a receipt holds one grade.', 400, 'MIXED_GRADES')
    const grade = a.lines[0]?.grade === 'B' ? 'B' : 'A'
    const handIds = new Set(last.filter(sendsFromHand).map((s) => s.id))
    const codeOf = new Map((await tx.productionBundle.findMany({ where: { id: { in: a.fromBundles.map((f) => f.bundleId) } }, select: { id: true, code: true } })).map((b) => [b.id, b.code]))
    for (const f of a.fromBundles) {
      const ofSize = (r: BalanceRow) => (f.sizeId ? (leftOfSize.get(`${keyOf(r)}|${f.sizeId}`) ?? 0) : (left.get(keyOf(r)) ?? 0))
      const sources = held
        .filter((r) => r.bundleId === f.bundleId && ofSize(r) > 0 && packableAt(r, grade, lastIds, handIds))
        .sort((x, y) => (x.bucket === 'WIP' ? 1 : 0) - (y.bucket === 'WIP' ? 1 : 0))
      let need = Math.round(f.qty)
      for (const r of sources) {
        if (need <= 0) break
        const k = keyOf(r)
        const take = Math.min(need, left.get(k) ?? 0, ofSize(r))
        if (take <= 0) continue
        left.set(k, (left.get(k) ?? 0) - take)
        if (f.sizeId) leftOfSize.set(`${k}|${f.sizeId}`, ofSize(r) - take)
        const sizeId = f.sizeId ?? undefined
        moves.push({ stepId: r.stepId, bundleId: r.bundleId, bucket: r.bucket, qty: -take, sizeId }, { stepId: r.stepId, bundleId: r.bundleId, bucket: grade === 'B' ? 'PACKED_B' : 'PACKED', qty: take, sizeId })
        need -= take
      }
      if (need > 0) {
        const size = f.sizeId ? ` in ${sizeCodes.get(f.sizeId) ?? 'that size'}` : ''
        throw new AppError(`Only ${Math.round(f.qty) - need} pcs of ${codeOf.get(f.bundleId) ?? 'that bundle'}${size} are ready to pack (grade ${grade}); ${Math.round(f.qty)} can't go in.`, 409, 'NOT_READY')
      }
    }
  }
  for (const line of a.fromBundles?.length ? [] : a.lines) {
    const item = itemById.get(line.itemId)
    const linesOfItem = moLines.filter(
      (m) => m.soLine?.itemId === line.itemId || (item?.styleId === m.styleId && (item?.color ?? '').trim().toLowerCase() === m.color.trim().toLowerCase()),
    )
    if (!linesOfItem.length) throw new AppError(`${item?.code ?? 'That item'} is not made on ${mo.moNumber}.`, 400, 'NOT_ON_MO')
    const lineIds = new Set(linesOfItem.map((m) => m.id))
    // A garment item with no size run is booked in without a size: it takes
    // pieces of any size of its line. One with a size takes pieces that are
    // that size now, in whatever bundle.
    const mine = new Set(bundles.filter((b) => lineIds.has(b.moLineId)).map((b) => b.id))
    const ofSize = (r: BalanceRow) => (line.sizeId ? (leftOfSize.get(`${keyOf(r)}|${line.sizeId}`) ?? 0) : Infinity)
    const want: WipBucket = line.grade === 'B' ? 'B_GRADE' : 'DONE'
    // Done pieces first; at a working last step (packing), pieces in hand after.
    const handIds = new Set(last.filter(sendsFromHand).map((s) => s.id))
    const rank = (r: BalanceRow) => (r.bucket === 'WIP' ? 1 : 0)
    const sources: BalanceRow[] = held
      .filter((r) => mine.has(r.bundleId) && ofSize(r) > 0 && packableAt(r, want === 'B_GRADE' ? 'B' : 'A', lastIds, handIds))
      // Bundles scanned at FG In (docs/16 R20) are packed first: the pieces booked are theirs.
      .sort((x, y) => scannedFirst(x) - scannedFirst(y) || rank(x) - rank(y) || (bundleNo.get(x.bundleId) ?? 0) - (bundleNo.get(y.bundleId) ?? 0))
    let need = Math.round(line.qty)
    for (const r of sources) {
      if (need <= 0) break
      const k = keyOf(r)
      const take = Math.min(need, left.get(k) ?? 0, ofSize(r))
      if (take <= 0) continue
      left.set(k, (left.get(k) ?? 0) - take)
      if (line.sizeId) leftOfSize.set(`${k}|${line.sizeId}`, ofSize(r) - take)
      // Packed in the size booked: what the order's sizes, the stock and the garments go by.
      const sizeId = line.sizeId ?? undefined
      moves.push(
        { stepId: r.stepId, bundleId: r.bundleId, bucket: r.bucket, qty: -take, sizeId },
        { stepId: r.stepId, bundleId: r.bundleId, bucket: want === 'B_GRADE' ? 'PACKED_B' : 'PACKED', qty: take, sizeId },
      )
      need -= take
    }
    if (need > 0) {
      const ready = Math.round(line.qty) - need
      const size = line.sizeId ? ` in ${sizeCodes.get(line.sizeId) ?? 'that size'}` : ''
      throw new AppError(
        line.grade === 'B'
          ? `Only ${ready} pieces of ${item?.code}${size} are set aside as B-grade on ${mo.moNumber}, so ${Math.round(line.qty)} cannot be packed as B-grade.`
          : `Only ${ready} pieces of ${item?.code}${size} have reached ${last.map((s) => s.name).join(' / ')} on ${mo.moNumber}; the rest are still on the floor.`,
        409,
        'NOT_FINISHED',
      )
    }
  }
  if (!moves.length) return null
  const event = await postEvent(tx, { ...(a.capture ?? {}), moId: mo.id, type: 'PACK', fgReceiptId: a.fgReceiptId, eventDate: a.date, createdById: a.userId, moves })
  await syncProgress(tx, mo.id)
  return event
}

/** A cancelled finished-goods receipt puts its pieces back where they were packed from. */
export async function unpackForReceipt(tx: Tx, fgReceiptId: string, reason: string, userId: string) {
  const packs = await tx.wipEvent.findMany({ where: { fgReceiptId, type: 'PACK', reversedAt: null }, select: { id: true, moId: true } })
  for (const p of packs) await reverseEvent(tx, p.id, reason, userId)
  for (const moId of new Set(packs.map((p) => p.moId))) await syncProgress(tx, moId)
}

// ─── Size changes (size jumps at stitching) ───────────────────

/**
 * A count-in with what was found on the desk, in one go — the Receive window.
 * Counted in first; then the pieces that arrived damaged put among the damaged
 * there (as Record work / damaged does); then, at stitching, the pieces of a
 * bundle that are another size moved into a bundle of that size here, by the
 * same rules as everywhere (changeSizes) — a bundle counted in on this card may
 * be the one they join. Inside the caller's transaction, so anything refused
 * takes the count back with it.
 */
export async function receiveWithSizes(tx: Tx, transferId: string, d: z.infer<typeof receiveSchema>, userId: string, opts: { mayApprove?: boolean } = {}) {
  const r = await receive(tx, transferId, d, userId, opts)
  if (r.duplicate) return { ...r, sizes: null, damaged: 0 }
  const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: transferId }, select: { moId: true, toStepId: true } })
  const hurt = d.damaged?.lines.filter((l) => l.qty > 0) ?? []
  if (hurt.length) {
    await recordWork(
      tx,
      t.moId,
      t.toStepId,
      workSchema.parse({
        // Who counted, and how (R23); and why each lot is damaged (docs/16 §4.4).
        contractorId: d.contractorId,
        scanned: d.scanned,
        capturedAt: d.capturedAt,
        lines: hurt.map((l) => ({ bundleId: l.bundleId, damaged: l.qty, damagedReasonId: l.lossReasonId })),
        reason: d.damaged!.reason,
        personName: d.receivedBy ?? null,
        eventDate: d.receivedAt,
        notes: d.notes ?? null,
      }),
      userId,
    )
  }
  const damaged = hurt.reduce((s, l) => s + l.qty, 0)
  const lines = d.sizeChanges?.lines.filter((l) => l.qty > 0) ?? []
  if (!lines.length) return { ...r, sizes: null, damaged }
  const sizes = await changeSizes(
    tx,
    t.moId,
    sizeChangeSchema.parse({
      contractorId: d.contractorId,
      scanned: d.scanned,
      capturedAt: d.capturedAt,
      stepId: t.toStepId,
      lines,
      reason: d.sizeChanges!.reason ?? null,
      personName: d.receivedBy ?? null,
      eventDate: d.receivedAt,
      notes: d.notes ?? null,
    }),
    userId,
    opts,
  )
  return { ...r, sizes, damaged }
}

/**
 * Sending on from stitching with pieces found to be another size once stitched (26 Dec 2026, the owner: "often the
 * change is known only after the pieces are stitched"): they move into their new size's bundle first, then the
 * bundles go — in one go, so a refused change sends nothing.
 */
export async function dispatchWithSizes(tx: Tx, moId: string, d: z.infer<typeof dispatchSchema>, userId: string, opts: { mayApprove?: boolean } = {}) {
  const lines = d.sizeChanges?.lines.filter((l) => l.qty > 0) ?? []
  const sizes = lines.length
    ? await changeSizes(
        tx,
        moId,
        sizeChangeSchema.parse({
          contractorId: d.contractorId,
          scanned: d.scanned,
          capturedAt: d.capturedAt,
          stepId: d.fromStepId,
          lines,
          reason: d.sizeChanges!.reason ?? null,
          personName: d.issuedBy ?? null,
          eventDate: d.dispatchDate,
          notes: null,
          clientKey: d.clientKey ? `${d.clientKey}:sizes`.slice(0, 80) : null,
        }),
        userId,
        opts,
      )
    : null
  const out = await dispatch(tx, moId, d, userId, opts)
  return { ...out, sizes }
}

export const sizeChangeSchema = z.object({
  // Who did it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  stepId: z.string().min(1, 'Say which step'),
  /** Each bundle, its pieces' new size, how many, and the bundle of that size they join. */
  lines: z.array(sizeMoveLine).min(1, 'Pick the pieces that are another size'),
  reason: reasonText.nullish(),
  personName: person,
  eventDate: z.coerce.date().optional(),
  notes: note,
  clientKey,
})

/** One size change saved: the pieces, the bundle they left and the one they joined (made, in the rare case). */
export interface SizeMoveDone {
  eventId: string
  from: string
  fromSize: string
  into: string
  toSize: string
  qty: number
  made: boolean
}

const CONFIRMED_HOLDER = ['SIGNED_IN', 'PICKED', 'PAPER']

/**
 * The bundles of one work card at a stage that pieces of another size may join (26 Dec 2026): in that size, with
 * pieces in hand or done there on our own floor (not still on the way, sent on, packed or cancelled), with the
 * fabric lot they were cut from and who holds them — the contractor named when they came in, when somebody named
 * one. For the size-change panel, and for the check when it is saved.
 */
export async function joinableAt(db: Tx | PrismaClient, moId: string, stepId: string, moLineId: string) {
  const bundles = await db.productionBundle.findMany({
    where: { moId, moLineId },
    orderBy: { bundleNo: 'asc' },
    select: { id: true, code: true, sizeId: true, size: { select: { code: true } }, cuttingOrder: { select: { lotNo: true } } },
  })
  const ids = bundles.map((b) => b.id)
  const [here, holders, movedIn] = await Promise.all([
    db.wipEntry.groupBy({
      by: ['bundleId'],
      where: { moId, bundleId: { in: ids }, stepId, vendorId: null, reworkStepId: null, bucket: { in: ['WIP', 'DONE'] } },
      _sum: { qty: true },
    }),
    // The entry that last put pieces in hand there, for who holds them.
    db.wipEntry.findMany({
      where: { moId, bundleId: { in: ids }, stepId, vendorId: null, bucket: 'WIP', qty: { gt: 0 }, event: { reversedAt: null, type: { in: ['RECEIVE', 'EXCESS', 'OPENING', 'SETTLE', 'JOB_WORK_IN'] } } },
      orderBy: { createdAt: 'desc' },
      select: { bundleId: true, event: { select: { contractorId: true, contractorSource: true, contractor: { select: { name: true } } } } },
    }),
    movedInOf(db, moId),
  ])
  const qtyOf = new Map(here.map((h) => [h.bundleId, h._sum.qty ?? 0]))
  const holderOf = new Map<string, { id: string; name: string } | null>()
  for (const h of holders) {
    if (holderOf.has(h.bundleId)) continue
    const e = h.event
    holderOf.set(h.bundleId, e.contractorId && e.contractor && CONFIRMED_HOLDER.includes(e.contractorSource ?? '') ? { id: e.contractorId, name: e.contractor.name } : null)
  }
  return bundles.map((b) => ({
    id: b.id,
    code: b.code,
    sizeId: b.sizeId,
    size: b.size?.code ?? null,
    lot: b.cuttingOrder.lotNo?.trim() || null,
    /** Pieces in hand or done here now. */
    here: qtyOf.get(b.id) ?? 0,
    /** Of those, pieces it took in from other bundles: they do not change size again. */
    movedIn: movedIn.get(`${b.id}|${stepId}`) ?? 0,
    holder: holderOf.get(b.id) ?? null,
  }))
}

const sameLot = (a: string | null, b: string | null) => !a || !b || a.toUpperCase().replace(/\s+/g, '') === b.toUpperCase().replace(/\s+/g, '')

/**
 * A size jump: pieces of a bundle that are another size of the order at
 * stitching (cut as 38, made as 40). Since 26 Dec 2026 (the owner: "no new
 * bundles") they move out of their bundle into one of the new size already at
 * that stage — the one the user picks — so no bundle holds two sizes, no
 * bundle or sticker is made, and the stickers' cut quantities stay true: from
 * then on the pieces are that bundle's. Only at stitching done on our own
 * floor; only to a size on the order line and a bundle of the same work card,
 * fabric lot and holder; only pieces still in the size they were cut in
 * (pieces change size once). With no bundle of the new size there, a
 * production manager may make one, with its own sticker — rare. The order's
 * planned sizes are never edited, and nothing is posted to stock: finished
 * goods take the pieces by their bundle's size when they are packed. One
 * ledger entry a change, so each is undone on its own.
 */
export async function changeSizes(tx: Tx, moId: string, d: z.infer<typeof sizeChangeSchema>, userId: string, opts: { mayApprove?: boolean } = {}) {
  const mo = await openMo(tx, moId)
  if (await seen(tx, d.clientKey)) {
    const ev = await tx.wipEvent.findUniqueOrThrow({ where: { clientKey: d.clientKey! }, select: { id: true } })
    return { eventIds: [ev.id], bundleIds: [] as string[], duplicate: true, step: '', moves: [] as SizeMoveDone[] }
  }
  const step = stepOf(mo, d.stepId)
  if (step.kind !== 'STITCHING') throw new AppError(`Sizes change only at stitching, not at ${step.name}.`, 400, 'NOT_AT_STITCHING')
  if (step.execution !== 'IN_HOUSE') {
    throw new AppError(`${step.name} on ${mo.moNumber} is done by an outside unit; sizes change only where stitching is done on our own floor.`, 400, 'NOT_AT_STITCHING')
  }

  // One line per bundle, new size and bundle joined; each with its reason.
  type Line = z.infer<typeof sizeMoveLine> & { reason: string }
  const merged = new Map<string, Line>()
  for (const l of d.lines) {
    if (l.qty <= 0) continue
    const reason = l.reason ?? d.reason
    if (!reason) throw new AppError('Say why the pieces are another size.', 400, 'NO_REASON')
    const k = `${l.bundleId}|${l.toSizeId}|${l.newBundle ? '+' : (l.intoBundleId ?? '')}`
    const had = merged.get(k)
    merged.set(k, had ? { ...had, qty: had.qty + l.qty } : { ...l, reason })
  }
  const lines = [...merged.values()]
  if (!lines.length) throw new AppError('Enter how many pieces of each bundle are another size.', 400, 'NOTHING_RECORDED')
  const missing = lines.find((l) => !l.newBundle && !l.intoBundleId)
  if (missing) throw new AppError('Pick the bundle the pieces join.', 400, 'NO_BUNDLE')
  const fromIds = [...new Set(lines.map((l) => l.bundleId))]
  const intoIds = [...new Set(lines.flatMap((l) => (l.intoBundleId && !l.newBundle ? [l.intoBundleId] : [])))]
  const bundles = await tx.productionBundle.findMany({
    where: { id: { in: [...new Set([...fromIds, ...intoIds])] }, moId },
    select: {
      id: true,
      code: true,
      moLineId: true,
      sizeId: true,
      cuttingOrderId: true,
      plyFrom: true,
      plyTo: true,
      size: { select: { code: true } },
      cuttingOrder: { select: { lotNo: true } },
      parent: { select: { code: true, size: { select: { code: true } } } },
    },
  })
  if (bundles.length !== new Set([...fromIds, ...intoIds]).size) throw new AppError('One of those bundles is not on this order.', 400, 'BAD_BUNDLE')
  const byId = new Map(bundles.map((b) => [b.id, b]))
  // A bundle made by a size change before 12 Nov 2026 holds pieces already made as another size: a
  // mistake there is undone, not changed again.
  const again = fromIds.map((id) => byId.get(id)!).find((b) => b.parent)
  if (again) {
    throw new AppError(
      `${again.code} was made from ${again.parent!.code} (cut as ${again.parent!.size?.code ?? 'another size'}) by an earlier size change, so its pieces are already another size. To correct it, undo that change.`,
      409,
      'ALREADY_CHANGED',
    )
  }
  if (new Set(fromIds.map((id) => byId.get(id)!.moLineId)).size > 1) throw new AppError('Change one work card’s sizes at a time: these bundles are of different colours.', 400, 'ONE_JOB_CARD')
  const moLineId = byId.get(fromIds[0])!.moLineId
  const onOrder = new Map(
    (await tx.mOLineSize.findMany({ where: { moLineId }, select: { sizeId: true, size: { select: { code: true, sequence: true } } }, orderBy: { size: { sequence: 'asc' } } })).map((z) => [
      z.sizeId,
      z.size.code,
    ]),
  )
  const tail = (code: string) => bundleTail(code)
  for (const l of lines) {
    const b = byId.get(l.bundleId)!
    if (!b.sizeId) throw new AppError(`${b.code} has no size, so it cannot change size.`, 400, 'NO_SIZE')
    if (l.toSizeId === b.sizeId) throw new AppError(`${tail(b.code)} is size ${b.size?.code} already: pick another size for its pieces.`, 400, 'SAME_SIZE')
    if (!onOrder.has(l.toSizeId)) {
      throw new AppError(`Pieces can change only to a size on the order: ${[...onOrder.values()].join(', ')}.`, 400, 'NOT_ON_ORDER')
    }
    if (l.newBundle || !l.intoBundleId) continue
    const into = byId.get(l.intoBundleId)!
    const to = onOrder.get(l.toSizeId)
    if (into.id === b.id) throw new AppError(`Pick a bundle of size ${to} for ${tail(b.code)}'s pieces to join, not ${tail(b.code)} itself.`, 400, 'SAME_BUNDLE')
    if (into.moLineId !== b.moLineId) throw new AppError(`${tail(into.code)} is on another work card: pieces join a bundle of the same style and colour.`, 400, 'NOT_SAME_CARD')
    if (into.sizeId !== l.toSizeId) throw new AppError(`${tail(into.code)} is size ${into.size?.code ?? '—'}, not size ${to}.`, 400, 'WRONG_SIZE')
    if (!sameLot(into.cuttingOrder.lotNo, b.cuttingOrder.lotNo)) {
      throw new AppError(`${tail(into.code)} was cut from lot ${into.cuttingOrder.lotNo} and ${tail(b.code)} from lot ${b.cuttingOrder.lotNo}: pieces join a bundle of the same fabric lot.`, 400, 'OTHER_LOT')
    }
  }

  // Pieces that reached stitching past a step change nothing until their card is taken back.
  const cameIn = await tx.processTransfer.findMany({
    where: { moId, toStepId: step.id, isRework: false, status: { not: 'CANCELLED' }, lines: { some: { bundleId: { in: fromIds } } } },
    select: { transferNumber: true, fromStepId: true },
  })
  const cameWrong = cameIn.map((t) => ({ t, by: passedBy(mo.steps, t.fromStepId, step.id) })).find((x) => x.by.length)
  if (cameWrong) {
    throw new AppError(
      `${cameWrong.t.transferNumber} brought these pieces to ${step.name} past ${cameWrong.by.map((s) => s.name).join(', ')}. Take that card back first, then send the pieces on in the route's order.`,
      409,
      'TAKE_BACK_FIRST',
    )
  }

  // Pieces given to an outside unit for this step were stitched there, where sizes do not change.
  const viaUnit = await tx.processTransfer.findMany({
    where: { moId, toStepId: step.id, vendorId: { not: null }, status: { not: 'CANCELLED' }, lines: { some: { bundleId: { in: fromIds } } } },
    select: { transferNumber: true, vendor: { select: { name: true } }, lines: { select: { bundleId: true } } },
  })
  for (const t of viaUnit) {
    const b = t.lines.map((l) => byId.get(l.bundleId)).find(Boolean)
    if (b) {
      throw new AppError(
        `${b.code} was stitched by ${t.vendor?.name ?? 'an outside unit'} (${t.transferNumber}); sizes change only on pieces stitched on our own floor.`,
        409,
        'STITCHED_OUTSIDE',
      )
    }
  }

  // The bundles here that pieces may join: at this stage now, and who holds them.
  const here = new Map((await joinableAt(tx, moId, step.id, moLineId)).map((j) => [j.id, j]))
  for (const l of lines) {
    const b = byId.get(l.bundleId)!
    const to = onOrder.get(l.toSizeId)
    if (l.newBundle) {
      if (!opts.mayApprove) throw new AppError(`No size ${to} bundle is here to join. Only a production manager can make a new bundle for them.`, 403, 'NEEDS_APPROVAL')
      const join = [...here.values()].find((j) => j.sizeId === l.toSizeId && j.here > 0 && sameLot(j.lot, b.cuttingOrder.lotNo))
      if (join) throw new AppError(`${tail(join.code)} is size ${to} here: move the pieces into it.`, 409, 'JOIN_ONE')
      continue
    }
    const into = here.get(l.intoBundleId!)
    if (!into || into.here <= 0) throw new AppError(`${tail(byId.get(l.intoBundleId!)!.code)} is not at ${step.name} now: pick a size ${to} bundle received here.`, 409, 'NOT_HERE')
    const mine = here.get(b.id)?.holder ?? null
    if (into.holder && mine && into.holder.id !== mine.id) {
      throw new AppError(`${tail(into.code)} is with ${into.holder.name} and ${tail(b.code)} with ${mine.name}: pieces join a bundle held by the same contractor.`, 409, 'OTHER_HOLDER')
    }
  }

  // Each bundle's pieces here still in the size they were cut in — in hand first, then those done and waiting to go
  // on — less any it took in from other bundles (pieces change size once).
  const bySize = await sizeBalancesOf(tx, fromIds)
  const placeOf = (bundleId: string, bucket: 'WIP' | 'DONE') => keyOf({ stepId: step.id, vendorId: null, bucket, bundleId, reworkStepId: null })
  const left = new Map<string, number>()
  for (const id of fromIds) {
    const b = byId.get(id)!
    for (const bucket of ['WIP', 'DONE'] as const) left.set(`${id}|${bucket}`, bySize.get(placeOf(id, bucket))?.get(b.sizeId) ?? 0)
  }
  const asked = new Map<string, number>()
  for (const l of lines) asked.set(l.bundleId, (asked.get(l.bundleId) ?? 0) + l.qty)
  for (const [bundleId, n] of asked) {
    const b = byId.get(bundleId)!
    const took = here.get(bundleId)?.movedIn ?? 0
    const there = Math.max(0, (left.get(`${bundleId}|WIP`) ?? 0) + (left.get(`${bundleId}|DONE`) ?? 0) - took)
    if (n > there) {
      throw new AppError(
        `${tail(b.code)} has ${there} pcs of size ${b.size?.code ?? ''} at ${step.name}${took ? ` (besides the ${took} it took in from other bundles, which do not change again)` : ''}, so ${n} is more than there is.`,
        409,
        'NOT_ENOUGH_PIECES',
      )
    }
  }
  const take = (bundleId: string, bucket: 'WIP' | 'DONE', want: number) => {
    const k = `${bundleId}|${bucket}`
    const n = Math.min(want, left.get(k) ?? 0)
    left.set(k, (left.get(k) ?? 0) - n)
    return n
  }

  // One entry a change: out of the bundle they left, into the one they join, where they lie.
  const moves: SizeMoveDone[] = []
  const made: string[] = []
  let first = true
  for (const l of lines) {
    const from = byId.get(l.bundleId)!
    let into: { id: string; code: string } = l.intoBundleId && !l.newBundle ? byId.get(l.intoBundleId)! : from
    let madeId: string | null = null
    if (l.newBundle) {
      // The rare case: a bundle of the new size, made for these pieces, linked to the one they left.
      const no = ((await tx.productionBundle.aggregate({ where: { moId }, _max: { bundleNo: true } }))._max.bundleNo ?? 0) + 1
      const nb = await tx.productionBundle.create({
        data: {
          code: `${mo.moNumber}-${bundleNoText(no)}`,
          bundleNo: no,
          moId,
          moLineId,
          cuttingOrderId: from.cuttingOrderId,
          sizeId: l.toSizeId,
          qty: l.qty,
          parentId: from.id,
          splitAtStepId: step.id,
          plyFrom: from.plyFrom,
          plyTo: from.plyTo,
        },
        select: { id: true, code: true },
      })
      into = nb
      madeId = nb.id
      made.push(nb.id)
    }
    const inHand = take(from.id, 'WIP', l.qty)
    const done = take(from.id, 'DONE', l.qty - inHand)
    const event = await postEvent(tx, {
      ...captureOf(d),
      moId,
      type: 'SIZE_CHANGE',
      stepId: step.id,
      reason: l.reason,
      personName: d.personName,
      eventDate: d.eventDate,
      notes: d.notes,
      clientKey: first ? d.clientKey : null,
      createdById: userId,
      moves: [
        { stepId: step.id, bundleId: from.id, bucket: 'WIP', qty: -inHand, sizeId: from.sizeId },
        { stepId: step.id, bundleId: into.id, bucket: 'WIP', qty: inHand, sizeId: l.toSizeId },
        { stepId: step.id, bundleId: from.id, bucket: 'DONE', qty: -done, sizeId: from.sizeId },
        { stepId: step.id, bundleId: into.id, bucket: 'DONE', qty: done, sizeId: l.toSizeId },
      ],
      shortMessage: (detail) => `${detail}, so that is more than is in hand there.`,
    })
    first = false
    await tx.sizeChange.create({
      data: {
        moId,
        moLineId,
        stepId: step.id,
        eventId: event.id,
        fromBundleId: from.id,
        toBundleId: madeId,
        fromSizeId: from.sizeId!,
        toSizeId: l.toSizeId,
        qty: l.qty,
        reason: l.reason,
        createdById: userId,
      },
    })
    moves.push({ eventId: event.id, from: from.code, fromSize: from.size?.code ?? '', into: into.code, toSize: onOrder.get(l.toSizeId) ?? '', qty: l.qty, made: !!madeId })
  }
  await syncProgress(tx, moId)
  return {
    eventIds: moves.map((m) => m.eventId),
    /** Bundles made for the pieces (the rare case): their stickers to print. */
    bundleIds: made,
    duplicate: false,
    step: step.name,
    moves,
  }
}

/**
 * Takes a size change back: the pieces go back into the bundle they came
 * from, while every one of them is still where the change put them. One that
 * moved pieces into another bundle (since 26 Dec 2026) is undone only while
 * both bundles are still at the stage, neither sent on since. A bundle made
 * for them stays on record, marked undone.
 */
export async function undoSizeChange(tx: Tx, eventId: string, reason: string, userId: string) {
  const ev = await tx.wipEvent.findUnique({ where: { id: eventId }, select: { moId: true, type: true } })
  if (!ev || ev.type !== 'SIZE_CHANGE') throw new AppError('That size change was not found.', 404, 'NOT_FOUND')
  await openMo(tx, ev.moId)
  const row = await tx.sizeChange.findFirst({ where: { eventId }, select: { fromBundleId: true, toBundleId: true, stepId: true, createdAt: true, qty: true, step: { select: { name: true } } } })
  const into = (await intoBundlesOf(tx, [eventId])).get(eventId) ?? null
  const joined = into?.id ?? row?.toBundleId ?? null
  if (row && joined) {
    const sent = await tx.processTransferLine.findFirst({
      where: { bundleId: { in: [row.fromBundleId, joined] }, transfer: { fromStepId: row.stepId, status: { not: 'CANCELLED' }, createdAt: { gt: row.createdAt } } },
      select: { bundle: { select: { code: true } } },
    })
    if (sent) {
      throw new AppError(`${bundleTail(sent.bundle.code)} has been sent on from ${row.step.name} since, so this size change can no longer be undone. Make a new size change instead.`, 409, 'SENT_ON')
    }
  }
  let out: Awaited<ReturnType<typeof reverseEvent>>
  try {
    out = await reverseEvent(tx, eventId, reason, userId)
  } catch (err) {
    if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES' && row && into) {
      throw new AppError(`${bundleTail(into.code)} no longer has the ${row.qty} pcs at ${row.step.name}, so this size change cannot be undone. Make a new size change instead.`, 409, 'NOT_ENOUGH_PIECES')
    }
    throw err
  }
  await tx.sizeChange.updateMany({ where: { eventId }, data: { undoneAt: new Date(), undoneById: userId, undoReason: reason } })
  await syncProgress(tx, ev.moId)
  return out
}

// ─── Undo ─────────────────────────────────────────────────────

const UNDOABLE: WipEventType[] = ['PROCESS', 'DECIDE', 'REWORK_DONE', 'VENDOR_RETURN', 'SETTLE']

/**
 * Undoes one entry made at a step — work recorded, a decision, a return —
 * while its pieces are still where it put them. Transfers, cuttings and
 * packing are taken back on their own documents.
 */
export async function undoEvent(tx: Tx, eventId: string, reason: string, userId: string) {
  const ev = await tx.wipEvent.findUnique({ where: { id: eventId }, select: { moId: true, type: true, transferId: true, jobWorkOrderId: true } })
  if (!ev) throw new AppError('That entry was not found.', 404, 'NOT_FOUND')
  if (ev.type === 'SIZE_CHANGE') return undoSizeChange(tx, eventId, reason, userId)
  await openMo(tx, ev.moId)
  if (!UNDOABLE.includes(ev.type)) {
    throw new AppError('Take that back on its own document: cancel the transfer, the cutting, or the finished-goods receipt.', 400, 'UNDO_ON_DOCUMENT')
  }
  // A return's charges and debit-note proposals go with it — refused once billed or raised.
  if (ev.type === 'VENDOR_RETURN') await undoChargesOf(tx, { wipEventIds: [eventId] }, 'that return')
  const out = await reverseEvent(tx, eventId, reason, userId)
  // Work recorded short and written off since: undoing it must not take a transfer's short instead.
  const shorts = [...new Set(out.event.entries.filter((e) => e.bucket === 'SHORT' && e.qty > 0 && !ev.transferId).map((e) => `${e.stepId}|${e.bundleId}`))]
  for (const k of shorts) {
    const [stepId, bundleId] = k.split('|')
    const at = (await houseShort(tx, ev.moId, stepId, [bundleId])).get(bundleId)!
    if (at.here < at.transfers) throw new AppError('It cannot be undone: the pieces it recorded short have been found or written off since. Undo that first.', 409, 'NOT_ENOUGH_PIECES')
  }
  if (ev.type === 'SETTLE' && ev.transferId) {
    // The settled pieces are short again.
    const back = new Map<string, number>()
    for (const e of out.event.entries) if (e.bucket === 'SHORT' && e.qty < 0) back.set(e.bundleId, (back.get(e.bundleId) ?? 0) - e.qty)
    for (const [bundleId, n] of back) await tx.processTransferLine.updateMany({ where: { transferId: ev.transferId, bundleId }, data: { settledQty: { decrement: n } } })
    await tx.processTransfer.update({ where: { id: ev.transferId }, data: { status: 'DISCREPANCY' } })
  }
  if (ev.type === 'VENDOR_RETURN' && ev.jobWorkOrderId) await syncChallans(tx, ev.jobWorkOrderId)
  await syncProgress(tx, ev.moId)
  return out
}

// ─── Hold ─────────────────────────────────────────────────────

export async function holdMo(tx: Tx, moId: string, reason: string, userId: string) {
  await lockMo(tx, moId)
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, select: { moNumber: true, status: true, heldAt: true } })
  if (mo.heldAt) throw new AppError(`${mo.moNumber} is already on hold.`, 409, 'ALREADY_HELD')
  if (mo.status === 'CLOSED' || mo.status === 'DRAFT') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}; there is nothing on the floor to hold.`, 409, 'NOT_OPEN')
  return tx.manufacturingOrder.update({ where: { id: moId }, data: { heldAt: new Date(), heldById: userId, holdReason: reason } })
}

export async function resumeMo(tx: Tx, moId: string) {
  await lockMo(tx, moId)
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, select: { moNumber: true, heldAt: true, soId: true } })
  if (!mo.heldAt) throw new AppError(`${mo.moNumber} is not on hold.`, 409, 'NOT_HELD')
  await assertNotCancelling(tx, mo.soId, `${mo.moNumber} stays on hold`)
  return tx.manufacturingOrder.update({ where: { id: moId }, data: { heldAt: null, heldById: null, holdReason: null } })
}

// ─── Figures ──────────────────────────────────────────────────

const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0)

export type FigureStep = { id: string; sequence: number; kind: ProcessKind; isQcStep: boolean; skippedAt: Date | null; name: string; execution: StepExecution }
type FlowRow = { stepId: string; bucket: WipBucket; eventType: WipEventType; qty: number }
export type Flows = { ins: FlowRow[]; outs: FlowRow[] }

/**
 * Per step, what has come, what has been done, what is where now — worked out
 * from the entries, never stored. For the whole order, or for one job card
 * (one line of it). Shared by the order's timeline, the job cards and the
 * departments' sheets, and the figures kept on the order itself.
 */
export async function stepFigures(db: Db, moId: string, steps: FigureStep[], planned: number, moLineId?: string) {
  const [held, flows, withCutter, madeOutside] = await Promise.all([
    balancesOf(db as Tx, moId, moLineId),
    flowsOf(db as Tx, moId, moLineId),
    // Pieces a job worker still has to cut (job work Part 6): their issues on the cutting sheet not yet received.
    (db as Tx).cuttingOrder.aggregate({ where: { moId, ...(moLineId ? { moLineId } : {}), status: 'IN_PROGRESS', jobWorkOrderId: { not: null } }, _sum: { plannedPieces: true } }),
    madeOutsideOf(db as Tx, moId, planned, moLineId),
  ])
  return figuresFrom(steps, planned, held, flows, { cutOutside: withCutter._sum.plannedPieces ?? 0, madeOutside })
}

/** A complete outsource's stages, all of them the job worker's: what its Job Work Out and garments back say. */
export type MadeOutside = { sent: number; back: number; accepted: number; rejected: number; damaged: number; pending: number }

/**
 * On a complete outsource (job work Part 4), the job worker makes the whole garment: its stages show the pieces the
 * material went out for, once a challan has gone, and the garments back by Incoming QC — never their production,
 * which is not ours to track. Rework sent back to them is still to come. Undefined on any other order.
 */
async function madeOutsideOf(db: Tx, moId: string, planned: number, moLineId?: string): Promise<MadeOutside | undefined> {
  const mo = await db.manufacturingOrder.findUnique({ where: { id: moId }, select: { makeMode: true } })
  if (mo?.makeMode !== 'COMPLETE_OUTSOURCE') return undefined
  const [challans, back] = await Promise.all([
    db.jobWorkChallan.count({ where: { status: { in: ['SENT', 'PARTLY_BACK', 'CLOSED'] }, order: { moId, moScope: 'COMPLETE', status: { not: 'CANCELLED' } } } }),
    db.jobWorkPiecesLine.aggregate({
      where: { moId, ...(moLineId ? { moLineId } : {}), jobWorkReturn: { cancelledAt: null } },
      _sum: { receivedQty: true, reworkQty: true, passedQty: true, bGradeQty: true, rejectedQty: true, damagedQty: true },
    }),
  ])
  const s = back._sum
  const net = (s.receivedQty ?? 0) - (s.reworkQty ?? 0)
  const sent = challans ? planned : 0
  return { sent, back: net, accepted: (s.passedQty ?? 0) + (s.bGradeQty ?? 0), rejected: s.rejectedQty ?? 0, damaged: s.damagedQty ?? 0, pending: Math.max(0, sent - net) }
}

/**
 * The work done on the floor in the ERP, for the reports that measure it —
 * Floor Performance's stage yield and Style-wise Costing — which leave opening
 * pieces out (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md
 * §7): the same figures without the OPENING events, so opening pieces are
 * never cut, done, rejected or B-grade, and not passed at the stages before
 * their own. One thing is kept (ruling, 15 Dec 2026): pieces placed in hand
 * at a stage other than cutting are work still to do there, which the floor
 * does after go-live — they count as received at that stage, so its yield
 * (done ÷ in) stays true; `openedIn` is that count per step. Placed done (at
 * cutting), rejected or B-grade, they count nowhere. Work done on them since
 * (sent on, stitched, packed) counts as any. An opening taken back is gone
 * either way: its event is undone and the undoing is never a flow. `opened`:
 * every opening piece on the order (or line).
 */
export async function workFigures(db: Db, moId: string, steps: FigureStep[], planned: number, moLineId?: string) {
  const [held, flows] = await Promise.all([balancesOf(db as Tx, moId, moLineId), flowsOf(db as Tx, moId, moLineId)])
  const own = (rows: FlowRow[]) => rows.filter((r) => r.eventType !== 'OPENING')
  const placedInHand = (s: FigureStep) =>
    s.kind === 'CUTTING' ? 0 : sum(flows.ins.filter((r) => r.eventType === 'OPENING' && r.stepId === s.id && r.bucket === 'WIP'), (r) => r.qty)
  const stepById = new Map(steps.map((s) => [s.id, s]))
  return {
    figures: figuresFrom(steps, planned, held, { ins: own(flows.ins), outs: own(flows.outs) }).map((f) => {
      const openedIn = placedInHand(stepById.get(f.stepId)!)
      return { ...f, received: f.received + openedIn, openedIn }
    }),
    opened: sum(flows.ins.filter((r) => r.eventType === 'OPENING'), (r) => r.qty),
  }
}

/** The same figures, from balances and flows already read — for many job cards at once. */
export function figuresFrom(
  steps: FigureStep[],
  planned: number,
  held: Array<Pick<BalanceRow, 'stepId' | 'bucket' | 'vendorId' | 'qty'>>,
  flows: Flows,
  /** Pieces issued to a job worker's cutting and not yet received (Part 6): what an outside cutting stage still has. */
  extra: { cutOutside?: number; madeOutside?: MadeOutside } = {},
) {
  const sorted = [...steps].sort((a, b) => a.sequence - b.sequence)
  // A complete outsource's stages (Part 4) show its job work, as one: the job worker made the whole garment.
  const theirs = new Set(extra.madeOutside ? madeOutsideStages(sorted).map((s) => s.id) : [])
  const inOf = (stepId: string, bucket: WipBucket, types: WipEventType[]) => sum(flows.ins.filter((r) => r.stepId === stepId && r.bucket === bucket && types.includes(r.eventType)), (r) => r.qty)
  const outOf = (stepId: string, bucket: WipBucket, types: WipEventType[]) => sum(flows.outs.filter((r) => r.stepId === stepId && r.bucket === bucket && types.includes(r.eventType)), (r) => r.qty)
  const now = (stepId: string, bucket: WipBucket, where: 'house' | 'vendor' | 'any' = 'house') =>
    sum(
      held.filter((r) => r.stepId === stepId && r.bucket === bucket && (where === 'any' || (where === 'vendor' ? !!r.vendorId : !r.vendorId))),
      (r) => r.qty,
    )

  // Opening pieces (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §7) were put
  // on the floor at their stage, having been through every stage before it before go-live. They
  // count as cut, as received, done and sent on at each earlier stage, and as received at their
  // own; there they are in hand, done, rejected or B-grade as they were placed. None on an order
  // without opening pieces, whose figures are as before.
  const opened = flows.ins.filter((r) => r.eventType === 'OPENING')
  const seqOf = new Map(sorted.map((s) => [s.id, s.sequence]))
  const openedAll = sum(opened, (r) => r.qty)

  let lostBefore = 0
  return sorted.map((s) => {
    const openedPast = sum(opened.filter((r) => (seqOf.get(r.stepId) ?? -Infinity) > s.sequence), (r) => r.qty)
    const openedHere = sum(opened.filter((r) => r.stepId === s.id), (r) => r.qty)
    const cut = s.kind === 'CUTTING' ? inOf(s.id, 'DONE', ['CUT']) + openedAll : 0
    // Garments back from a job worker (job work Part 4) are received at the stage they were put at, and nowhere
    // before it: the stages before were the job worker's, never ours.
    // Accepted pieces an outside unit's return put straight into this stage of ours (Part 6) are received here too.
    const received = s.kind === 'CUTTING' ? cut : inOf(s.id, 'WIP', ['RECEIVE', 'EXCESS', 'SETTLE', 'DISPATCH', 'JOB_WORK_IN', 'VENDOR_RETURN']) + openedHere + openedPast
    // A working step sends pieces on, and packs them, straight from in hand:
    // those were done there too.
    const straightOn = outOf(s.id, 'WIP', ['DISPATCH', 'EXCESS', 'PACK'])
    // Done pieces made as another size here count as done in the size they
    // are made as; for a job card or an order the two sides cancel out.
    // Opening pieces at a cutting step were cut before go-live whatever they
    // are now (done, rejected, B-grade): all of them are cutting's work there.
    // At any other step only those placed as done are.
    const completed =
      inOf(s.id, 'DONE', ['CUT', 'PROCESS', 'VENDOR_RETURN', 'REWORK_DONE', 'DECIDE', 'SIZE_CHANGE']) +
      (s.kind === 'CUTTING' ? openedHere : inOf(s.id, 'DONE', ['OPENING'])) -
      outOf(s.id, 'DONE', ['DECIDE', 'SIZE_CHANGE']) +
      straightOn +
      openedPast
    const sentOn = outOf(s.id, 'DONE', ['DISPATCH', 'EXCESS']) + outOf(s.id, 'WIP', ['DISPATCH', 'EXCESS']) - inOf(s.id, 'DONE', ['SETTLE']) + openedPast
    const figures = {
      received,
      completed,
      sentOn,
      packed: outOf(s.id, 'DONE', ['PACK']) + outOf(s.id, 'WIP', ['PACK']),
      damaged: inOf(s.id, 'DAMAGED', ['PROCESS', 'VENDOR_RETURN', 'DECIDE']),
      rejected: inOf(s.id, 'REJECTED', ['PROCESS', 'VENDOR_RETURN', 'DECIDE', 'OPENING']),
      rework: inOf(s.id, 'REWORK', ['PROCESS', 'DECIDE', 'DISPATCH']),
      bGrade: inOf(s.id, 'B_GRADE', ['PROCESS', 'DECIDE', 'OPENING']),
      scrapped: now(s.id, 'SCRAPPED', 'any'),
      inTransit: now(s.id, 'TRANSIT'),
      inHand: now(s.id, 'WIP'),
      atVendor: now(s.id, 'WIP', 'vendor') + now(s.id, 'REWORK', 'vendor'),
      inRework: now(s.id, 'REWORK'),
      waiting: now(s.id, 'DONE'),
      damagedNow: now(s.id, 'DAMAGED'),
      rejectedNow: now(s.id, 'REJECTED'),
      short: now(s.id, 'SHORT'),
      bGradeNow: now(s.id, 'B_GRADE'),
      // Pieces written off as lost on the way here will not come either.
      yetToCome: Math.max(0, planned - (s.kind === 'CUTTING' ? cut : received) - lostBefore - inOf(s.id, 'SCRAPPED', ['SETTLE'])),
    }
    lostBefore += figures.scrapped + figures.bGrade
    const somethingHere =
      figures.inTransit + figures.inHand + figures.atVendor + figures.inRework + figures.waiting + figures.damagedNow + figures.rejectedNow + figures.short
    const state = s.skippedAt
      ? somethingHere
        ? 'IN_PROGRESS'
        : 'SKIPPED'
      : figures.received === 0 && somethingHere === 0
        ? 'NOT_STARTED'
        : // Sent here and none received yet (26 Dec 2026, the owner): on the way, not in progress.
          figures.received === 0 && somethingHere === figures.inTransit
          ? 'ON_THE_WAY'
          : somethingHere === 0 && figures.yetToCome === 0
            ? 'DONE'
            : 'IN_PROGRESS'
    const flags = [
      figures.short > 0 ? 'DISCREPANCY' : null,
      now(s.id, 'REWORK', 'any') > 0 ? 'REWORK' : null,
      figures.damagedNow + figures.rejectedNow > 0 ? 'DECISION' : null,
      isCheck(s) && figures.inHand > 0 ? 'QC_PENDING' : null,
      figures.atVendor > 0 ? 'AT_VENDOR' : null,
    ].filter(Boolean) as string[]
    // An outside stage is not one of ours (job work Part 6): it shows its job work — sent, back, accepted, still
    // there — never as done here. Back is what left the unit's hands on its returns; accepted, what of it was good.
    // Cutting done outside (Part 6) comes back cut on the cutting sheet: what was cut is what came back, all of it good
    // (pieces rejected at the lay are in no bundle); still to come is what the job worker has yet to cut.
    const cutAway = s.execution === 'OUTSOURCED' && s.kind === 'CUTTING'
    const back = s.execution === 'OUTSOURCED' ? (cutAway ? cut : outOf(s.id, 'WIP', ['VENDOR_RETURN']) + outOf(s.id, 'REWORK', ['VENDOR_RETURN'])) : 0
    const outside = theirs.has(s.id)
      ? { ...extra.madeOutside! }
      : cutAway
        ? { sent: cut + (extra.cutOutside ?? 0), back, accepted: back, rejected: 0, damaged: 0, pending: extra.cutOutside ?? 0 }
        : s.execution === 'OUTSOURCED'
          ? {
              sent: figures.received + inOf(s.id, 'REWORK', ['DISPATCH']),
              back,
              accepted: Math.max(0, back - inOf(s.id, 'REJECTED', ['VENDOR_RETURN']) - inOf(s.id, 'DAMAGED', ['VENDOR_RETURN']) - inOf(s.id, 'SHORT', ['VENDOR_RETURN'])),
              rejected: inOf(s.id, 'REJECTED', ['VENDOR_RETURN']),
              damaged: inOf(s.id, 'DAMAGED', ['VENDOR_RETURN']),
              pending: figures.atVendor,
            }
          : null
    return { stepId: s.id, state, flags, ...figures, outside }
  })
}

/**
 * Brings the order's own figures up to date from its entries: where the work
 * stands, pieces stitched and finished, and when it started. Never typed.
 */
export async function syncProgress(tx: Tx, moId: string) {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: { totalPlannedQty: true, actualStartDate: true, steps: { select: { id: true, sequence: true, kind: true, isQcStep: true, skippedAt: true, name: true, execution: true } } },
  })
  if (!mo.steps.length) return
  const [held, flows] = await Promise.all([balancesOf(tx, moId), flowsOf(tx, moId)])
  const figs = figuresFrom(mo.steps, mo.totalPlannedQty, held, flows)
  const byId = new Map(figs.map((f) => [f.stepId, f]))
  const cut = sum(mo.steps.filter((s) => s.kind === 'CUTTING'), (s) => byId.get(s.id)!.received)
  // Pieces on the order: those cut here, and garments made outside and brought onto the floor (job work Part 4).
  const started = cut + sum(flows.ins.filter((r) => r.eventType === 'JOB_WORK_IN'), (r) => r.qty)
  const flags = new Set(figs.flatMap((f) => f.flags))
  const onFloor = sum(figs, (f) => f.inTransit + f.inHand + f.atVendor + f.inRework + f.waiting + f.damagedNow + f.rejectedNow + f.short + f.bGradeNow)
  const progress =
    started === 0
      ? 'NOT_STARTED'
      : flags.has('DISCREPANCY')
        ? 'DISCREPANCY'
        : flags.has('REWORK')
          ? 'REWORK'
          : flags.has('QC_PENDING')
            ? 'QC_PENDING'
            : onFloor === 0 && started >= mo.totalPlannedQty
              ? 'DONE'
              : 'IN_PROGRESS'
  const lastIds = new Set(mo.steps.filter((s) => isLastStep(mo.steps, s.id)).map((s) => s.id))
  // An order with opening pieces started on the opening date — their cutting was before go-live —
  // unless it started earlier still. Read only for such an order; any other starts the day it is first cut.
  const openedOn =
    cut > 0 && flows.ins.some((r) => r.eventType === 'OPENING')
      ? (await tx.wipEvent.aggregate({ where: { moId, type: 'OPENING', reversedAt: null }, _min: { eventDate: true } }))._min.eventDate
      : null
  const startedOn =
    openedOn && (!mo.actualStartDate || openedOn < mo.actualStartDate) ? openedOn : started > 0 && !mo.actualStartDate ? new Date() : null
  await tx.manufacturingOrder.update({
    where: { id: moId },
    data: {
      progress,
      // Stitched on our floor: stitching done outside is not our production (job work Part 6).
      totalStitchedQty: sum(mo.steps.filter((s) => s.kind === 'STITCHING' && s.execution !== 'OUTSOURCED'), (s) => byId.get(s.id)!.completed),
      totalFinishedQty: sum(mo.steps.filter((s) => lastIds.has(s.id)), (s) => byId.get(s.id)!.completed),
      ...(startedOn ? { actualStartDate: startedOn } : {}),
    },
  })
}
