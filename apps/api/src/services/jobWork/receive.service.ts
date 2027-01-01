import type { LossPaidBy, Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { nextDocumentNumber } from '../../lib/docNumber'
import { getNumericPreference } from '../../lib/preferences'
import { createJobWorkReturn, stillOut } from '../../routes/inventory.routes'
import { lockChallans } from './locks'
import { placesOfItems } from '../unitQuantity.service'
import { lossAgainstNorm, settleFigures, splitByWeight, spreadOverChallans } from './figures'
import { kindOf, namedReasons } from './lossReasons'
import { assertOurStore } from './ourStore'
import { isInspected } from './inspected'
import { assertTheirChallanNew } from './theirChallan'
import { PREVIEW_NUMBER } from '@ld-erp/shared'
import { assertBalanceKept, lineLabel, makeNewRolls, planStickersBack, stickerLines, stickersBackSchema } from './rollsBack.service'

/**
 * Receive back, by job worker (docs/15 Phase 3, R20–R26).
 *
 * One receipt for one job worker: each line is an order line of theirs, with
 * what was counted, what their challan says, and — as the process needs — the
 * input back unworked, the process loss and the pieces spoiled and not
 * returned. The line is worked out (figures.ts), refused when it does not add
 * up or settles more than is out, and spread over the challans it went out on,
 * oldest first unless one is picked. It is saved as one receipt per challan
 * (each with its own JWR number and the same "their challan"), so every
 * receipt still settles one challan, as reports and ITC-04 read them. The
 * receipts of one Receive back share a receive number (JWB): one print, one
 * look-up, cancelled together. What comes back on an order that is inspected
 * waits as grade Q, "To inspect".
 */

type Tx = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000
const qty = z.number({ invalid_type_error: 'Quantity has to be a number' }).min(0, 'A quantity cannot be below nothing').max(9_999_999, 'That quantity looks like a typo')

export const receiveBackSchema = z
  .object({
    jobWorkerId: z.string().min(1, 'Pick the job worker'),
    returnDate: z.coerce.date().optional(),
    theirChallanNo: z.string().trim().max(50).optional().nullable(),
    theirChallanDate: z.coerce.date().optional().nullable(),
    /** An unregistered unit with no paper: why there is no challan (R21). */
    noDocumentReason: z.string().trim().max(300).optional().nullable(),
    vehicleNo: z.string().max(20).optional().nullable(),
    lrNumber: z.string().max(50).optional().nullable(),
    eWayBillNo: z.string().trim().max(20).optional().nullable(),
    notes: z.string().trim().max(1000).optional().nullable(),
    requestId: z.string().optional(),
    lines: z
      .array(
        z.object({
          orderLineId: z.string().min(1, 'Every line names the order line it came back on'),
          /** Settle this challan line rather than the oldest (R20). */
          challanLineId: z.string().min(1).optional().nullable(),
          /** Left out: the input (same item) or the order's output (converting). */
          cameBackItemId: z.string().min(1).optional().nullable(),
          receivedQty: qty,
          theirQty: qty.optional().nullable(),
          unworkedQty: qty.optional(),
          processLossQty: qty.optional(),
          damagedNotReturnedQty: qty.optional(),
          /** Why damaged there and not returned: a reason from Masters → Loss Reasons; who pays comes with it. */
          damagedReasonId: z.string().min(1).optional().nullable(),
          /** Came back but not good, on an order with no inspection: held apart (grade R), with why and so who pays. */
          rejectedQty: qty.optional(),
          rejectedReasonId: z.string().min(1).optional().nullable(),
          /** What the pieces that came back weighed, on an order priced per kg of pieces. */
          weightKg: z.number({ invalid_type_error: 'The weight has to be a number' }).positive('The weight is more than nothing').max(9_999_999).optional().nullable(),
          /** Input used, typed instead of worked out from the yield — with a reason. */
          actualUseQty: z.number().positive('Input used is more than nothing').max(9_999_999).optional().nullable(),
          actualUseReason: z.string().trim().max(300).optional().nullable(),
          warehouseId: z.string().min(1, 'Pick the store it comes into'),
          /**
           * A line that went out on stickers comes back by them (docs/15 §24): each roll scanned
           * or picked, what cannot be read by count, shorts cleared. Its quantities are the sums.
           */
          stickers: stickersBackSchema.optional().nullable(),
          /**
           * Counted in a pack of what came back (a box of 20, from the item's units): kept on the
           * receipt for its print. Every quantity on the line is still in the item's own unit.
           */
          uomId: z.string().min(1).optional().nullable(),
          /** Their challan says more than was counted (short in transit): why, from Masters → Loss Reasons. */
          shortReasonId: z.string().min(1).optional().nullable(),
        }),
      )
      .min(1, 'Add what came back')
      .max(50),
  })
  .superRefine((d, ctx) => {
    if (!d.theirChallanNo?.trim() && (d.noDocumentReason?.trim().length ?? 0) < 5) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['theirChallanNo'], message: "Type their challan number — or, for an unregistered unit with no paper, say why there is none." })
    }
    d.lines.forEach((l, i) => {
      if (l.actualUseQty != null && (l.actualUseReason?.trim().length ?? 0) < 5) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'actualUseReason'], message: 'Say why the input used differs from the yield — one line is enough.' })
      }
      const byRolls = l.stickers && (l.stickers.rolls.length || l.stickers.byCount || l.stickers.shorts.length)
      if (!byRolls && ![l.receivedQty, l.rejectedQty ?? 0, l.unworkedQty ?? 0, l.processLossQty ?? 0, l.damagedNotReturnedQty ?? 0].some((n) => n > 0)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'receivedQty'], message: 'Nothing on this line: type what came back.' })
      }
    })
  })

const item = {
  select: {
    id: true,
    code: true,
    name: true,
    color: true,
    uom: { select: { symbol: true } },
    category: { select: { name: true, parent: { select: { name: true } } } },
    // Its packs (a box of 20): what comes back may be counted in one (job work Part 4).
    buyUnits: { select: { factor: true, isDefault: true, uom: { select: { id: true, symbol: true, decimalPlaces: true } } }, orderBy: { factor: 'asc' } },
  },
} as const

/**
 * What is still out with a job worker, by order line — for Receive back: the
 * order, the process, how it comes back, the challan lines it is out on
 * (oldest first) and what each still holds.
 */
export async function pendingFor(db: Tx, jobWorkerId: string) {
  const lines = await db.jobWorkChallanLine.findMany({
    where: { orderLineId: { not: null }, challan: { jobWorkerId, status: { in: ['SENT', 'PARTLY_BACK'] } } },
    select: {
      id: true,
      challanId: true,
      reworkRound: true,
      challan: { select: { challanNumber: true, challanDate: true, purpose: true, expectedBackOn: true } },
      orderLine: {
        select: {
          id: true,
          yieldPerInput: true,
          inputItem: item,
          outputItem: item,
          ownership: true,
          ownerCustomer: { select: { name: true } },
          order: { select: { id: true, orderNumber: true, mode: true, inspectionRequired: true, moScope: true, lossNormPct: true, rateBasis: true, operation: { select: { name: true } } } },
        },
      },
    },
  })
  const out = new Map<string, number>()
  for (const id of [...new Set(lines.map((l) => l.challanId))]) for (const o of await stillOut(db, id)) out.set(o.line.id, o.outstanding)
  // The lines sent on stickers (docs/15 §24): their stickers still there, those closed by count, the short held.
  const openLines = lines.filter((l) => (out.get(l.id) ?? 0) > 0.0005 && l.orderLine)
  const stickered = await stickerLines(db, openLines.map((l) => l.id))
  const sentRows = await db.jobWorkChallanRoll.findMany({ where: { lineId: { in: openLines.map((l) => l.id) }, packageId: { not: null } }, select: { lineId: true, packageId: true, qty: true } })
  const sentOf = new Map(sentRows.map((r) => [`${r.lineId}:${r.packageId}`, round3(Number(r.qty))]))
  type OnStickers = {
    /** "JW-2627-0012/1": how messages and links name the line. */
    label: string
    open: Array<{ id: string; code: string; lotNo: string | null; sent: number; qty: number }>
    closedByCount: Array<{ id: string; code: string; lotNo: string | null; qty: number }>
    shortHeld: number
  }
  const stickersOf = (lineId: string): OnStickers | null => {
    const s = stickered.get(lineId)
    if (!s?.withStickers) return null
    return {
      label: lineLabel(s),
      open: s.open.map((o) => ({ id: o.id, code: o.code, lotNo: o.lotNo, sent: sentOf.get(`${lineId}:${o.id}`) ?? o.qty, qty: o.qty })),
      closedByCount: s.closedByCount.map((c) => ({ id: c.id, code: c.code, lotNo: c.lotNo, qty: c.qty })),
      shortHeld: round3(s.shortHeld),
    }
  }
  const byLine = new Map<string, { orderLine: NonNullable<(typeof lines)[number]['orderLine']>; challanLines: Array<{ id: string; challanNumber: string; challanDate: Date; purpose: string; reworkRound: number; out: number; stickers: OnStickers | null }> }>()
  for (const l of openLines) {
    const left = out.get(l.id) ?? 0
    const g = byLine.get(l.orderLine!.id) ?? { orderLine: l.orderLine!, challanLines: [] }
    g.challanLines.push({ id: l.id, challanNumber: l.challan.challanNumber, challanDate: l.challan.challanDate, purpose: l.challan.purpose, reworkRound: l.reworkRound, out: left, stickers: stickersOf(l.id) })
    byLine.set(l.orderLine!.id, g)
  }
  return [...byLine.values()].map(({ orderLine: ol, challanLines }) => {
    challanLines.sort((a, b) => a.challanDate.getTime() - b.challanDate.getTime() || a.challanNumber.localeCompare(b.challanNumber))
    const pending = round3(challanLines.reduce((t, c) => t + c.out, 0))
    const y = Number(ol.yieldPerInput)
    return {
      orderLineId: ol.id,
      order: { id: ol.order.id, orderNumber: ol.order.orderNumber, process: ol.order.operation?.name ?? null, mode: ol.order.mode, inspectionRequired: isInspected(ol.order), lossNormPct: Number(ol.order.lossNormPct), rateBasis: ol.order.rateBasis },
      inputItem: { id: ol.inputItem.id, code: ol.inputItem.code, name: ol.inputItem.name, color: ol.inputItem.color, uom: ol.inputItem.uom },
      outputItem: { id: ol.outputItem.id, code: ol.outputItem.code, name: ol.outputItem.name, color: ol.outputItem.color, uom: ol.outputItem.uom },
      /** What comes back is fabric or pieces: which loss reasons apply to damage on it. */
      kind: kindOf(ol.order.mode === 'CONVERTS' ? ol.outputItem : ol.inputItem),
      /** The packs what comes back may be counted in (a box of 20), from its item's units. */
      packs: (ol.order.mode === 'CONVERTS' ? ol.outputItem : ol.inputItem).buyUnits.map((u) => ({ uomId: u.uom.id, symbol: u.uom.symbol, factor: Number(u.factor), decimalPlaces: u.uom.decimalPlaces, isDefault: u.isDefault })),
      whose: ol.ownership === 'CUSTOMER_OWNED' ? `${ol.ownerCustomer?.name ?? 'Customer'}'s` : 'Ours',
      yieldPerInput: y,
      /** Still out, in what went out. */
      pending,
      /** What that makes, at the order's yield. */
      expectedBack: round3(ol.order.mode === 'CONVERTS' ? pending * y : pending),
      challanLines,
    }
  })
}

/** Receive back: one or more receipts, one per challan settled. */
export async function receiveBack(tx: Tx, data: z.infer<typeof receiveBackSchema>, userId: string | null) {
  const worker = await tx.supplier.findUnique({ where: { id: data.jobWorkerId }, select: { id: true, name: true } })
  if (!worker) throw new AppError('That job worker does not exist', 404, 'NOT_FOUND')
  const overPct = await getNumericPreference('jobWorkOverReceiptPct', 2)

  // Each line's store: in use, ours, not a job worker's, not transit — as inspection's passed store.
  for (const id of [...new Set(data.lines.map((l) => l.warehouseId))]) await assertOurStore(tx, id, 'Goods back from job work')

  // Each line's order line, and the challan lines it is out on.
  const read = []
  for (const l of data.lines) {
    const ol = await tx.jobWorkOrderLine.findUnique({
      where: { id: l.orderLineId },
      select: {
        id: true,
        yieldPerInput: true,
        inputItemId: true,
        outputItemId: true,
        inputItem: { select: { name: true, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } } },
        outputItem: { select: { name: true, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } } },
        order: { select: { id: true, orderNumber: true, vendorId: true, source: true, status: true, mode: true, lossNormPct: true, inspectionRequired: true, moScope: true, rateBasis: true, vendor: { select: { name: true } } } },
      },
    })
    if (!ol) throw new AppError('That order line does not exist', 404, 'NOT_FOUND')
    // A receipt settles the orders of the job worker it came from (E5).
    if (ol.order.vendorId !== data.jobWorkerId) {
      throw new AppError(`${ol.order.orderNumber} is ${ol.order.vendor.name}'s order. A receipt settles only the orders of the job worker it came from (${worker.name}).`, 400, 'WRONG_JOB_WORKER')
    }
    if (ol.order.source !== 'STORE') throw new AppError(`${ol.order.orderNumber} is the Production Floor's: take it back on the floor.`, 409, 'NOT_STORE_ORDER')
    if (!['RELEASED', 'IN_PROGRESS', 'OPEN'].includes(ol.order.status)) throw new AppError(`${ol.order.orderNumber} is ${ol.order.status.toLowerCase().replace('_', ' ')}.`, 409, 'ORDER_NOT_OPEN')
    const challanLines = await tx.jobWorkChallanLine.findMany({
      where: { orderLineId: ol.id, challan: { status: { in: ['SENT', 'PARTLY_BACK'] } }, ...(l.challanLineId ? { id: l.challanLineId } : {}) },
      orderBy: [{ challan: { challanDate: 'asc' } }, { challan: { challanNumber: 'asc' } }],
      select: { id: true, challanId: true, reworkRound: true, challan: { select: { challanNumber: true } } },
    })
    if (l.challanLineId && !challanLines.length) throw new AppError(`That challan line is not out on ${ol.order.orderNumber}.`, 400, 'NOT_ON_ORDER')
    read.push({ l, ol, challanLines })
  }
  // Their challan entered once against each order it settles.
  await assertTheirChallanNew(tx, { jobWorkerId: worker.id, theirChallanNo: data.theirChallanNo, on: data.returnDate ?? new Date(), orderIds: read.map((r) => r.ol.order.id) })
  // One receipt at a time against what is out (E27): every challan this receipt may settle, then
  // their lines, each in id order (one lock order for every challan path), so two receipts — or a
  // receipt and a cancel — on the same challans queue rather than deadlock, and each counts what
  // is still out after the other.
  await lockChallans(tx, read.flatMap((r) => r.challanLines.map((c) => c.challanId)))
  const out = new Map<string, number>()
  for (const id of [...new Set(read.flatMap((r) => r.challanLines.map((c) => c.challanId)))]) for (const o of await stillOut(tx, id)) out.set(o.line.id, o.outstanding)

  const challanOf = new Map(read.flatMap((r) => r.challanLines.map((c) => [c.id, c.challanId] as const)))
  // The places each input is counted in: the loss allowance is rounded down to them (whole pieces).
  const places = await placesOfItems(tx, [...new Set(read.map((r) => r.ol.inputItemId))])
  // Damaged there and not returned says why, and so who pays (Loss Reasons), as at inspection.
  const { reasons, check: reasonFor } = await namedReasons(tx, [
    ...read.map((r) => ((r.l.damagedNotReturnedQty ?? 0) > 0 ? r.l.damagedReasonId : null)),
    ...read.map((r) => ((r.l.rejectedQty ?? 0) > 0 ? r.l.rejectedReasonId : null)),
    // By sticker: each roll's loss and damage, by count's loss, and each short cleared.
    ...read.flatMap((r) => [
      ...(r.l.stickers?.rolls ?? []).flatMap((x) => [x.lossReasonId, x.damagedReasonId]),
      r.l.stickers?.byCount?.lossReasonId,
      ...(r.l.stickers?.shorts ?? []).map((x) => x.reasonId),
    ]),
    // Short in transit, and why (Part 4).
    ...read.map((r) => r.l.shortReasonId),
  ])
  // The packs lines were counted in (Part 4): one of the item's own units, with what one holds.
  const packWanted = read.filter((r) => r.l.uomId).map((r) => ({ itemId: r.ol.order.mode === 'CONVERTS' ? r.ol.outputItemId : r.ol.inputItemId, uomId: r.l.uomId! }))
  const packOf = new Map(
    (packWanted.length ? await tx.itemUnit.findMany({ where: { OR: packWanted }, select: { itemId: true, uomId: true, factor: true } }) : []).map((u) => [`${u.itemId}:${u.uomId}`, u]),
  )
  const taken = new Map<string, number>()
  const byChallan = new Map<string, Array<Parameters<typeof createJobWorkReturn>[1]['lines'][number]>>()
  const flags: string[] = []
  // The balance rule (docs/15 §24): every line sent with stickers this receipt may touch, before it.
  const before = await stickerLines(tx, read.flatMap((r) => r.challanLines.map((c) => c.id)))
  for (const { l, ol, challanLines } of read) {
    const name = ol.order.mode === 'CONVERTS' ? ol.outputItem.name : ol.inputItem.name
    const backItem = ol.order.mode === 'CONVERTS' ? ol.outputItem : ol.inputItem
    const backItemId = ol.order.mode === 'CONVERTS' ? ol.outputItemId : ol.inputItemId
    // Counted in a pack (Part 4): one of the item's units, kept for the print; the counts are in its own unit.
    const pack = l.uomId ? packOf.get(`${backItemId}:${l.uomId}`) : undefined
    if (l.uomId && !pack) throw new AppError(`${name} on ${ol.order.orderNumber}: that pack is not one of its units (Masters → Items → its units).`, 400, 'NOT_ITEM_UNIT')
    if (pack && l.stickers) throw new AppError(`${name} on ${ol.order.orderNumber} came back on stickers: each roll is counted as it is, not in a pack.`, 400, 'PACK_ON_STICKERS')
    const packFields = pack ? { uomId: pack.uomId, uomFactor: Number(pack.factor) } : {}
    // Short in transit (their challan says more than was counted): why, when the clerk says (Part 4).
    const shortOf = (counted: number) =>
      l.theirQty != null && l.theirQty - counted > 0.0005 && l.shortReasonId ? reasonFor(l.shortReasonId, `${name} on ${ol.order.orderNumber}`, kindOf(backItem), 'short in transit') : null
    const why = (r: { name: string } | null) => (r ? ` — ${r.name}` : '')
    // Rejected as it came back: only where no inspection follows (an inspected order rejects at inspection).
    const rejectedIn = l.rejectedQty ?? 0
    if (rejectedIn > 0 && isInspected(ol.order)) throw new AppError(`${name} on ${ol.order.orderNumber} is inspected: reject pieces at inspection, not on Receive back.`, 400, 'REJECT_AT_INSPECTION')
    if (rejectedIn > 0 && l.stickers) throw new AppError(`${name} on ${ol.order.orderNumber} came back on stickers: note a faulty roll on its own row instead.`, 400, 'REJECT_ON_STICKERS')
    const rejectReason =
      rejectedIn > 0
        ? l.rejectedReasonId
          ? reasonFor(l.rejectedReasonId, `${name} on ${ol.order.orderNumber}`, kindOf(backItem), 'rejected pieces')
          : (() => {
              throw new AppError(`${name} on ${ol.order.orderNumber}: say why ${rejectedIn} were rejected — pick a loss reason.`, 400, 'REJECT_REASON')
            })()
        : null
    // Washed by the kg: what came back is charged at what it weighed, so the weight is needed (pieces aren't kg).
    const byWeight = ol.order.rateBasis === 'PER_KG' && !/^kgs?$/i.test(backItem.uom?.symbol ?? '')
    if (byWeight && l.receivedQty + rejectedIn > 0 && !(l.weightKg && l.weightKg > 0)) {
      throw new AppError(`${name} on ${ol.order.orderNumber} is charged per kg: type what the pieces that came back weighed.`, 400, 'WEIGHT_NEEDED')
    }
    const weightKg = byWeight ? (l.weightKg ?? null) : null
    const openOnStickers = challanLines.filter((c) => before.get(c.id)?.withStickers && (before.get(c.id)?.open.length ?? 0) > 0)
    if (!l.stickers && openOnStickers.length) {
      const codes = openOnStickers.flatMap((c) => before.get(c.id)!.open.map((s) => s.code))
      throw new AppError(
        `${name} on ${ol.order.orderNumber} went out on stickers (${codes.slice(0, 6).join(', ')}${codes.length > 6 ? ` and ${codes.length - 6} more` : ''}): scan or pick the rolls that came back, or receive them by count with a reason.`,
        400,
        'STICKERS_EXPECTED',
      )
    }
    if (l.stickers) {
      // By sticker: each roll settles its own challan line — no spreading oldest first (docs/15 §24).
      const planned = await planStickersBack(tx, {
        jobWorkerId: data.jobWorkerId,
        jobWorkerName: worker.name,
        orderNumber: ol.order.orderNumber,
        mode: ol.order.mode,
        yieldPerInput: Number(ol.yieldPerInput),
        openLineIds: challanLines.map((c) => c.id),
        lossNormPct: Number(ol.order.lossNormPct),
        input: l.stickers,
        reasonFor: (id, what) => reasonFor(id, what, kindOf(ol.order.mode === 'CONVERTS' ? ol.outputItem : ol.inputItem), 'damage'),
      })
      flags.push(...planned.flags)
      // A roll from another challan of the job worker brings its line into the balance check too.
      for (const [id, l] of planned.lines) if (!before.has(id)) before.set(id, l)
      const receivedAll = round3(planned.parts.reduce((t, p) => t + p.received, 0))
      // A conversion: what came back against the input used, at the order's yield (R23).
      if (ol.order.mode === 'CONVERTS' && receivedAll > 0) {
        const usedAll = round3(planned.parts.reduce((t, p) => t + p.used, 0))
        const f = settleFigures({ mode: 'CONVERTS', yieldPerInput: Number(ol.yieldPerInput), pending: Number.MAX_SAFE_INTEGER, received: receivedAll, unworked: 0, processLoss: 0, damagedNotReturned: 0, actualUse: usedAll, overReceiptPct: overPct })
        if (f.problem) throw new AppError(`${name} on ${ol.order.orderNumber}: ${f.problem.message}`, 400, f.problem.code)
        if (f.betterYield) flags.push(`Better yield on ${name} (${ol.order.orderNumber})`)
      }
      const shortReasonAll = shortOf(receivedAll)
      if (l.theirQty != null && Math.abs(l.theirQty - receivedAll) > 0.0005) {
        flags.push(`${l.theirQty > receivedAll ? 'Short' : 'Excess'} in transit: their challan says ${round3(l.theirQty)} ${name}, ${receivedAll} counted${why(shortReasonAll)}`)
      }
      const inPlaces = places.get(ol.inputItemId)?.places ?? 3
      planned.parts.forEach((p, k) => {
        const line = planned.lines.get(p.challanLineId)!
        const challanId = line.challanId
        const loss = lossAgainstNorm({ processLoss: p.processLoss, processed: p.used + p.processLoss + p.damaged, normPct: Number(ol.order.lossNormPct), places: inPlaces })
        if (loss.excess > 0) flags.push(`Excess loss on ${ol.inputItem.name} (${ol.order.orderNumber}): ${loss.excess} above the ${Number(ol.order.lossNormPct)}% allowed (${loss.allowed}), marked for the job worker's bill`)
        const rows = byChallan.get(challanId) ?? []
        // Damage there needs its reason on the line: the first roll's, for what the receipt shows. Who pays
        // goes roll by roll, though: each roll's damage, and each short cleared as lost, is charged by its own reason.
        const damagedRoll = p.plan.rolls.find((r) => r.damaged)
        const reason = damagedRoll?.damaged ? reasons.get(damagedRoll.damaged.reasonId) ?? null : null
        const lostClear = p.plan.shortCleared.find((x) => x.as === 'LOST')
        const lostReason = lostClear?.reasonId ? reasons.get(lostClear.reasonId) ?? null : null
        const claims: Array<{ kind: 'DAMAGED' | 'LOST'; qty: number; reasonId: string; paidBy: LossPaidBy }> = []
        for (const r of p.plan.rolls) {
          const x = r.damaged && r.damaged.qty > 0 ? reasons.get(r.damaged.reasonId) : undefined
          if (x && r.damaged) claims.push({ kind: 'DAMAGED', qty: r.damaged.qty, reasonId: x.id, paidBy: x.paidBy })
        }
        for (const s of p.plan.shortCleared) {
          const x = s.as === 'LOST' && s.reasonId && s.qty > 0 ? reasons.get(s.reasonId) : undefined
          if (x) claims.push({ kind: 'LOST', qty: s.qty, reasonId: x.id, paidBy: x.paidBy })
        }
        rows.push({
          challanLineId: p.challanLineId,
          orderLineId: p.orderLineId ?? ol.id,
          consumedQty: p.consumed,
          itemId: ol.order.mode === 'CONVERTS' && (p.orderLineId ?? ol.id) === ol.id ? ol.outputItemId : line.itemId,
          receivedQty: p.received,
          wastedQty: p.processLoss,
          excessLossQty: loss.excess,
          damagedQty: p.damaged,
          damagedReasonId: reason?.id ?? null,
          damagedPaidBy: reason?.paidBy ?? null,
          lostQty: p.lost,
          lostReasonId: p.lost > 0 ? (lostReason?.id ?? null) : null,
          lostPaidBy: p.lost > 0 ? (lostReason?.paidBy ?? null) : null,
          rejectedQty: 0,
          weightKg: weightKg && receivedAll > 0 ? round3((weightKg * p.received) / receivedAll) : null,
          unworkedQty: p.unworked,
          theirQty: l.theirQty == null ? null : k === 0 ? round3(l.theirQty - (receivedAll - p.received)) : p.received,
          actualUseReason: l.actualUseReason ?? null,
          warehouseId: l.warehouseId,
          notes: null,
          byCountQty: p.byCountQty,
          byCountReason: p.plan.byCount?.reason ?? null,
          // The first part carries their whole count, so the short's reason too.
          shortReasonId: k === 0 && shortReasonAll ? shortReasonAll.id : null,
          stickerPlan: { plan: p.plan, line },
          claims,
        })
        byChallan.set(challanId, rows)
      })
      continue
    }
    const rooms = challanLines.map((c) => ({ id: c.id, out: round3((out.get(c.id) ?? 0) - (taken.get(c.id) ?? 0)) })).filter((r) => r.out > 0.0005)
    const pending = round3(rooms.reduce((t, r) => t + r.out, 0))
    if (pending <= 0) throw new AppError(`Nothing of ${ol.inputItem.name} is still out on ${ol.order.orderNumber}${l.challanLineId ? ' on that challan' : ''}.`, 400, 'NOTHING_OUT')
    // Rework and first-time goods (or two rework rounds) out on one order line are never settled
    // oldest first between them (R32, review): the round decides the rework limit, so the line names its challan.
    if (!l.challanLineId) {
      const outOn = challanLines.filter((c) => rooms.some((r) => r.id === c.id))
      if (new Set(outOn.map((c) => c.reworkRound)).size > 1) {
        throw new AppError(
          `${name} on ${ol.order.orderNumber} is out on ${outOn.map((c) => `${c.challan.challanNumber} (${c.reworkRound ? `rework round ${c.reworkRound}` : 'first time'})`).join(', ')}. Say which challan these came back on: rework and first-time goods are not settled oldest first between them.`,
          400,
          'NAME_CHALLAN',
        )
      }
    }
    // What came back: the same item, or what the order makes from it (E4).
    const cameBack = ol.order.mode === 'CONVERTS' ? ol.outputItemId : ol.inputItemId
    if (l.cameBackItemId && l.cameBackItemId !== cameBack) {
      throw new AppError(
        ol.order.mode === 'CONVERTS'
          ? `${ol.order.orderNumber} makes ${ol.outputItem.name}; only that comes back on this line.`
          : `${ol.inputItem.name} went out on ${ol.order.orderNumber}, so only it comes back on this line — not another item or size. Take what was sent as short, and hold the other for a decision.`,
        400,
        'ITEM_DIFFERS',
      )
    }
    // Everything counted in, good and rejected: it settles what went out the same way.
    const received = round3(l.receivedQty + rejectedIn)
    const unworked = l.unworkedQty ?? 0
    const processLoss = l.processLossQty ?? 0
    const damagedNotReturned = l.damagedNotReturnedQty ?? 0
    const damageReason =
      damagedNotReturned > 0
        ? l.damagedReasonId
          ? reasonFor(l.damagedReasonId, `${name} on ${ol.order.orderNumber}`, kindOf(ol.order.mode === 'CONVERTS' ? ol.outputItem : ol.inputItem), 'damage')
          : (() => {
              throw new AppError(`${name} on ${ol.order.orderNumber}: say why ${damagedNotReturned} were damaged and not returned — pick a loss reason.`, 400, 'DAMAGE_REASON')
            })()
        : null
    const f = settleFigures({ mode: ol.order.mode, yieldPerInput: Number(ol.yieldPerInput), pending, received, unworked, processLoss, damagedNotReturned, actualUse: l.actualUseQty ?? null, overReceiptPct: overPct })
    if (f.problem) throw new AppError(`${name} on ${ol.order.orderNumber}: ${f.problem.message}`, 400, f.problem.code)
    if (f.betterYield) flags.push(`Better yield on ${name} (${ol.order.orderNumber})`)
    // Their challan against what was counted: the difference stays against the job worker (R23, E2).
    const shortReason = shortOf(received)
    if (l.theirQty != null && Math.abs(l.theirQty - received) > 0.0005) {
      flags.push(`${l.theirQty > received ? 'Short' : 'Excess'} in transit: their challan says ${round3(l.theirQty)} ${name}, ${round3(received)} counted${why(shortReason)}`)
    }
    // Loss above the order's allowance, in what went out: marked "excess loss" for the bill (Phase 4).
    const inPlaces = places.get(ol.inputItemId)?.places ?? 3
    const loss = lossAgainstNorm({ processLoss, processed: f.inputUsed + processLoss + f.damagedInput, normPct: Number(ol.order.lossNormPct), places: inPlaces })
    if (loss.excess > 0) {
      flags.push(`Excess loss on ${ol.inputItem.name} (${ol.order.orderNumber}): ${loss.excess} above the ${Number(ol.order.lossNormPct)}% allowed (${loss.allowed}), marked for the job worker's bill`)
    }
    const whole = Number.isInteger(received) && Number.isInteger(damagedNotReturned)
    const parts = spreadOverChallans(rooms, { inputUsed: f.inputUsed, unworked, processLoss, damagedInput: f.damagedInput, received, damagedNotReturned }, whole)
    const excessOf = splitByWeight(loss.excess, parts.map((p) => p.processLoss), inPlaces === 0)
    // The rejected pieces sit on the oldest challans first, as the good ones are spread.
    let rejectLeft = rejectedIn
    parts.forEach((p, k) => {
      taken.set(p.id, round3((taken.get(p.id) ?? 0) + p.settled))
      const challanId = challanOf.get(p.id)!
      const lines = byChallan.get(challanId) ?? []
      const rejectedHere = round3(Math.min(rejectLeft, p.received))
      rejectLeft = round3(rejectLeft - rejectedHere)
      lines.push({
        challanLineId: p.id,
        orderLineId: ol.id,
        consumedQty: p.settled,
        itemId: cameBack,
        receivedQty: round3(p.received - rejectedHere),
        wastedQty: p.processLoss,
        excessLossQty: excessOf[k],
        damagedQty: p.damagedNotReturned,
        damagedReasonId: p.damagedNotReturned > 0 && damageReason ? damageReason.id : null,
        damagedPaidBy: p.damagedNotReturned > 0 && damageReason ? damageReason.paidBy : null,
        rejectedQty: rejectedHere,
        rejectReasonId: rejectedHere > 0 && rejectReason ? rejectReason.id : null,
        rejectPaidBy: rejectedHere > 0 && rejectReason ? rejectReason.paidBy : null,
        weightKg: weightKg && received > 0 ? round3((weightKg * p.received) / received) : null,
        unworkedQty: p.unworked,
        // Their count on the first part carries the whole difference; the others match.
        theirQty: l.theirQty == null ? null : k === 0 ? round3(l.theirQty - (received - p.received)) : p.received,
        shortReasonId: k === 0 && shortReason ? shortReason.id : null,
        ...packFields,
        actualUseReason: l.actualUseReason ?? null,
        warehouseId: l.warehouseId,
        notes: null,
      })
      byChallan.set(challanId, lines)
    })
  }

  const receipts = []
  for (const [challanId, lines] of byChallan) {
    const r = await createJobWorkReturn(
      tx,
      {
        challanId,
        returnDate: data.returnDate,
        vehicleNo: data.vehicleNo ?? null,
        lrNumber: data.lrNumber ?? null,
        theirChallanNo: data.theirChallanNo?.trim() || null,
        theirChallanDate: data.theirChallanDate ?? null,
        eWayBillNo: data.eWayBillNo ?? null,
        noDocumentReason: data.noDocumentReason ?? null,
        notes: [data.notes, ...flags].filter(Boolean).join(' · ') || null,
        lines,
      },
      userId,
    )
    // What needs new stickers by the usual rule: lines that came back by quantity only. By sticker,
    // the rolls kept their own or were given new ones on the receipt (docs/15 §24 B4).
    const byRolls = new Set(lines.filter((x) => x.stickerPlan).map((x) => x.challanLineId))
    const back = await tx.jobWorkReturnLine.findMany({
      where: { returnId: r.returnId },
      select: { challanLineId: true, itemId: true, warehouseId: true, receivedQty: true, rejectedQty: true, unworkedQty: true, challanLine: { select: { itemId: true, ownership: true, ownerCustomerId: true } } },
    })
    const autoLines = back
      .filter((x) => !byRolls.has(x.challanLineId))
      .flatMap((x) => [
        { itemId: x.itemId, warehouseId: x.warehouseId, ownership: x.challanLine.ownership, ownerCustomerId: x.challanLine.ownerCustomerId, qty: round3(Number(x.receivedQty) + Number(x.rejectedQty)) },
        { itemId: x.challanLine.itemId, warehouseId: x.warehouseId, ownership: x.challanLine.ownership, ownerCustomerId: x.challanLine.ownerCustomerId, qty: Number(x.unworkedQty) },
      ])
      .filter((x) => x.qty > 0)
    receipts.push({ id: r.returnId, returnNumber: r.returnNumber, challanId, challanNumber: r.challan.challanNumber, challanStatus: r.challan.status, byRolls: byRolls.size > 0, autoLines })
  }
  // Rolls joined from two challan lines: their stickers now every receipt is written (docs/15 §24 B11-5).
  for (const rows of byChallan.values()) {
    for (const row of rows) {
      const later = row.stickerPlan?.plan.newRolls.filter((n) => n.later) ?? []
      if (!later.length) continue
      const receipt = receipts.find((x) => x.challanId === row.stickerPlan!.line.challanId)!
      const rl = await tx.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: receipt.id, challanLineId: row.challanLineId }, select: { id: true, itemId: true, warehouseId: true } })
      const inRow = await tx.stockLedger.findFirst({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: receipt.id, itemId: rl.itemId, inQty: { gt: 0 } }, select: { brandId: true, grade: true, ownership: true, ownerCustomerId: true } })
      const unit = (await tx.item.findUnique({ where: { id: rl.itemId }, select: { uom: { select: { symbol: true } } } }))?.uom?.symbol ?? ''
      await makeNewRolls(
        tx,
        {
          returnId: receipt.id,
          returnNumber: receipt.returnNumber,
          returnLineId: rl.id,
          line: row.stickerPlan!.line,
          jobWorkerName: worker.name,
          storeId: rl.warehouseId,
          grade: inRow?.grade === 'Q' ? 'Q' : 'A',
          spot: { itemId: rl.itemId, ownership: inRow?.ownership ?? 'OWNED', ownerCustomerId: inRow?.ownerCustomerId ?? null, brandId: inRow?.brandId ?? null },
          unit,
          userId: userId ?? '',
        },
        later,
        row.stickerPlan!.plan,
      )
    }
  }
  // The balance rule kept on every line sent with stickers (docs/15 §24).
  await assertBalanceKept(tx, before, worker.name)
  // One receive number for all of them, in the series of the year it is dated.
  const receiveNumber = await nextDocumentNumber(tx, 'JWB', data.returnDate ?? new Date())
  await tx.jobWorkReturn.updateMany({ where: { id: { in: receipts.map((r) => r.id) } }, data: { receiveNumber } })
  const toInspect = await tx.jobWorkReturnLine.count({ where: { returnId: { in: receipts.map((r) => r.id) }, inspectionStatus: 'TO_INSPECT' } })
  // What the excess loss was worth, all of it this job worker's to pay (Phase 4).
  const excessValue = Number((await tx.jobWorkReturnLine.aggregate({ where: { returnId: { in: receipts.map((r) => r.id) } }, _sum: { excessLossValue: true } }))._sum.excessLossValue ?? 0)
  if (excessValue > 0) flags.push(`Excess loss worth ₹${excessValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, for ${worker.name}'s bill`)
  // A lump-sum order charges once, when nothing is out and nothing waits for inspection (Phase 4).
  const { chargeLumpSumIfDone } = await import('./settle.service')
  const orderIds = await tx.jobWorkChallan.findMany({ where: { id: { in: [...byChallan.keys()] }, orderId: { not: null } }, select: { orderId: true } })
  for (const id of new Set(orderIds.map((o) => o.orderId!))) await chargeLumpSumIfDone(tx, id)
  return { jobWorker: worker.name, receiveNumber, receipts, flags, toInspect, excessValue }
}

/**
 * One Receive back, by its receive number or the number of any receipt it made
 * (one look-up): who it came from, their paper, and every receipt with its
 * challan and lines — what the print and the look-up show. A receipt from
 * before receive numbers stands alone.
 */
export async function receiveOf(db: Tx, number: string) {
  const n = number.trim().toUpperCase()
  const one = await db.jobWorkReturn.findFirst({ where: { OR: [{ receiveNumber: n }, { returnNumber: n }] }, select: { id: true, receiveNumber: true } })
  if (!one) throw new AppError(`No receive or receipt is numbered ${number.trim()}.`, 404, 'NOT_FOUND')
  const receipts = await db.jobWorkReturn.findMany({
    where: one.receiveNumber ? { receiveNumber: one.receiveNumber } : { id: one.id },
    orderBy: { returnNumber: 'asc' },
    select: {
      id: true,
      returnNumber: true,
      receiveNumber: true,
      returnDate: true,
      theirChallanNo: true,
      theirChallanDate: true,
      noDocumentReason: true,
      vehicleNo: true,
      lrNumber: true,
      eWayBillNo: true,
      notes: true,
      cancelledAt: true,
      cancelReason: true,
      receivedBy: { select: { name: true } },
      jobWorker: { select: { id: true, name: true, gstin: true, phone: true, address: true, city: true, state: true, stateCode: true, pincode: true } },
      challan: {
        select: {
          id: true,
          challanNumber: true,
          challanDate: true,
          purpose: true,
          jobWorker: { select: { id: true, name: true, gstin: true, phone: true, address: true, city: true, state: true, stateCode: true, pincode: true } },
          order: { select: { id: true, orderNumber: true, operation: { select: { name: true } } } },
        },
      },
      lines: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          receivedQty: true,
          theirQty: true,
          consumedQty: true,
          unworkedQty: true,
          wastedQty: true,
          excessLossQty: true,
          excessLossValue: true,
          damagedQty: true,
          damagedPaidBy: true,
          damagedReason: { select: { name: true } },
          inspectionStatus: true,
          item: { select: { code: true, name: true, hsnCode: true, uom: { select: { symbol: true } } } },
          warehouse: { select: { name: true } },
          // Counted in a pack, and why short in transit (Part 4).
          uom: { select: { symbol: true } },
          uomFactor: true,
          shortReason: { select: { name: true } },
        },
      },
      // Garments back from a complete outsource (Part 4), by colour and size, waiting at or through Incoming QC.
      pieces: {
        orderBy: [{ moLine: { color: 'asc' } }, { size: { sequence: 'asc' } }],
        select: {
          id: true,
          receivedQty: true,
          theirQty: true,
          inspectionStatus: true,
          shortReason: { select: { name: true } },
          moLine: { select: { color: true, style: { select: { code: true, name: true } } } },
          size: { select: { code: true } },
        },
      },
    },
  })
  const head = receipts[0]
  return {
    receiveNumber: head.receiveNumber,
    returnDate: head.returnDate,
    // An older receipt has no job worker of its own: its challan's.
    jobWorker: head.jobWorker ?? head.challan.jobWorker,
    theirChallanNo: head.theirChallanNo,
    theirChallanDate: head.theirChallanDate,
    noDocumentReason: head.noDocumentReason,
    vehicleNo: head.vehicleNo,
    lrNumber: head.lrNumber,
    eWayBillNo: head.eWayBillNo,
    receivedBy: head.receivedBy?.name ?? null,
    cancelled: receipts.every((r) => r.cancelledAt),
    receipts: receipts.map((r) => ({
      id: r.id,
      returnNumber: r.returnNumber,
      notes: r.notes,
      cancelledAt: r.cancelledAt,
      cancelReason: r.cancelReason,
      challan: { id: r.challan.id, challanNumber: r.challan.challanNumber, challanDate: r.challan.challanDate, purpose: r.challan.purpose, order: r.challan.order },
      lines: [
        ...r.lines.map((l) => ({
          id: l.id,
          item: l.item,
          store: l.warehouse.name,
          received: Number(l.receivedQty),
          theirs: l.theirQty == null ? null : Number(l.theirQty),
          settled: Number(l.consumedQty),
          unworked: Number(l.unworkedQty),
          processLoss: Number(l.wastedQty),
          excessLoss: Number(l.excessLossQty),
          excessLossValue: Number(l.excessLossValue),
          damaged: Number(l.damagedQty),
          damagedReason: l.damagedReason?.name ?? null,
          damagedPaidBy: l.damagedPaidBy,
          inspectionStatus: l.inspectionStatus,
          // The count as it was taken: 2 box of 20 (Part 4); null in the item's own unit.
          pack: l.uom && l.uomFactor && Number(l.uomFactor) !== 1 ? { symbol: l.uom.symbol, factor: Number(l.uomFactor), count: round3(Number(l.receivedQty) / Number(l.uomFactor)) } : null,
          shortReason: l.shortReason?.name ?? null,
        })),
        ...r.pieces.map((p) => ({
          id: p.id,
          item: { code: p.moLine.style.code, name: `${p.moLine.style.name} · ${p.moLine.color}${p.size ? ` · size ${p.size.code}` : ''}`, hsnCode: null, uom: { symbol: 'pcs' } },
          store: 'Incoming QC',
          received: p.receivedQty,
          theirs: p.theirQty,
          settled: 0,
          unworked: 0,
          processLoss: 0,
          excessLoss: 0,
          excessLossValue: 0,
          damaged: 0,
          damagedReason: null,
          damagedPaidBy: null,
          inspectionStatus: p.inspectionStatus,
          pack: null,
          shortReason: p.shortReason?.name ?? null,
        })),
      ],
    })),
  }
}

/**
 * A receive as a preview shows it: its receive number and every receipt's
 * read "Assigned on save" — the save gives them (16 Dec 2026).
 */
export const unnumbered = <R extends { receiveNumber: string | null; receipts: Array<{ returnNumber: string }> }>(receive: R): R => ({
  ...receive,
  receiveNumber: PREVIEW_NUMBER,
  receipts: receive.receipts.map((x) => ({ ...x, returnNumber: PREVIEW_NUMBER })),
})
