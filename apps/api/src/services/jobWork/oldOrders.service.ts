import type { JobWorkOrderStatus, Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { userCan, type AuthRequest } from '../../middleware/auth'
import { lockRow } from '../../lib/lockRow'
import { createJobWorkReturn } from '../../routes/inventory.routes'
import { lockChallans } from './locks'
import { orderLineFigures } from './lineFigures.service'
import { JOB_WORK_TYPES, STATUS_WORDS } from './order.service'
import { bomWasteItems } from './wastage'
import { moPieces } from '../moJobWorkOut.service'

/**
 * Part F (owner, 2 Jan 2027): the job work orders from before Part A, filled in before the new Receive screen (Part B)
 * goes live. Nothing is guessed — each is filled in by hand:
 *
 *   - its job work type and What must come back (the MO's colours and sizes, starting empty, or item rows);
 *   - each material's wastage %, by someone who may approve purchases only (as in Part A), kept in its history;
 *   - the finished pieces that came back the old way before, by colour and size: they lower Still due only and never
 *     come into stock again;
 *   - the material those earlier pieces used, less what the old receipts (and an earlier fill-in) already took off,
 *     shown and confirmed before it is taken off the job worker's stock — so it is never taken twice.
 *
 * An old order that is really finished can be closed with a reason instead, after seeing what material is still with
 * the job worker. Filled in and then received the old way again (Part B not live yet): back on the list as "Check
 * pieces again" (oldWay.ts). Only someone who may confirm orders (Inventory edit or approve) fills in or closes.
 */

type Db = PrismaClient | Prisma.TransactionClient
type Tx = Prisma.TransactionClient
type User = NonNullable<AuthRequest['user']>

const round3 = (n: number) => Math.round(n * 1000) / 1000
const round2 = (n: number) => Math.round(n * 100) / 100
const EPS = 0.0005
const OPEN: JobWorkOrderStatus[] = ['RELEASED', 'IN_PROGRESS', 'OPEN', 'COMPLETED']
const LIVE_CHALLAN = { cancelledAt: null, status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] as Array<'CANCELLED' | 'PENDING_APPROVAL'> } }
const slotKey = (moLineId: string | null | undefined, sizeId: string | null | undefined) => `${moLineId ?? ''}|${sizeId ?? ''}`

export const mayConfirmOrders = (user: AuthRequest['user']) => userCan(user, 'inventory', 'edit') || userCan(user, 'inventory', 'approve')
const maySetWastage = (user: AuthRequest['user']) => userCan(user, 'purchase', 'approve')

function assertMayConfirm(user: AuthRequest['user']) {
  if (!mayConfirmOrders(user)) throw new AppError('Only someone who may confirm job work orders fills in or closes an old order.', 403, 'NEEDS_CONFIRMER')
}

/**
 * The orders on the list: open orders of a store (and an MO's request still waiting for approval) that are not filled
 * in, filled in with their wastage % still to set, or received the old way since they were filled in.
 */
export const oldOrderWhere: Prisma.JobWorkOrderWhereInput = {
  source: 'STORE',
  OR: [{ status: { in: OPEN } }, { status: 'DRAFT', moScope: { not: null } }],
  AND: [
    {
      OR: [
        { filledInAt: null, OR: [{ workType: null }, { outputs: { none: {} } }] },
        { filledInAt: { not: null }, wastageSetAt: null },
        { piecesRecheckAt: { not: null } },
      ],
    },
  ],
}

type OldState = 'NOT_FILLED' | 'WASTAGE' | 'RECHECK'
const stateOf = (o: { filledInAt: Date | null; piecesRecheckAt: Date | null }): OldState => (o.piecesRecheckAt ? 'RECHECK' : !o.filledInAt ? 'NOT_FILLED' : 'WASTAGE')

/** The list and its count (the count is Part B's gate: it goes live only at none left). */
export async function oldOrdersList(db: Db) {
  const orders = await db.jobWorkOrder.findMany({
    where: oldOrderWhere,
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      moScope: true,
      filledInAt: true,
      piecesRecheckAt: true,
      vendor: { select: { id: true, name: true } },
      operation: { select: { name: true } },
      mo: { select: { id: true, moNumber: true } },
      challans: { where: LIVE_CHALLAN, orderBy: { challanDate: 'asc' }, select: { challanDate: true, challanNumber: true } },
      lines: { select: { id: true, inputItem: { select: { uom: { select: { symbol: true } } } } } },
    },
  })
  const figures = await orderLineFigures(db, orders.map((o) => o.id))
  // Garments counted at our gate the old way (an MO's complete outsource): a hint for the pieces received before.
  const pieces = orders.length
    ? await db.jobWorkPiecesLine.findMany({ where: { jobWorkReturn: { cancelledAt: null, challan: { orderId: { in: orders.map((o) => o.id) } } } }, select: { receivedQty: true, jobWorkReturn: { select: { challan: { select: { orderId: true } } } } } })
    : []
  const piecesBack = new Map<string, number>()
  for (const p of pieces) {
    const orderId = p.jobWorkReturn.challan.orderId
    if (orderId) piecesBack.set(orderId, (piecesBack.get(orderId) ?? 0) + p.receivedQty)
  }
  const rows = orders.map((o) => {
    const byUnit = new Map<string, { unit: string; sent: number; back: number; out: number }>()
    for (const l of o.lines) {
      const f = figures.get(l.id)
      if (!f) continue
      const unit = l.inputItem.uom?.symbol ?? ''
      const u = byUnit.get(unit) ?? { unit, sent: 0, back: 0, out: 0 }
      u.sent = round3(u.sent + f.sent)
      u.back = round3(u.back + f.cameBack)
      u.out = round3(u.out + f.pending)
      byUnit.set(unit, u)
    }
    return {
      id: o.id,
      orderNumber: o.orderNumber,
      status: o.status,
      state: stateOf(o),
      jobWorker: o.vendor,
      mo: o.mo,
      work: o.moScope === 'COMPLETE' ? 'Complete outsource' : (o.operation?.name ?? null),
      sentOn: o.challans[0]?.challanDate ?? null,
      challans: o.challans.map((c) => c.challanNumber),
      byUnit: [...byUnit.values()],
      piecesBack: piecesBack.get(o.id) ?? 0,
    }
  })
  return {
    count: rows.length,
    notFilled: rows.filter((r) => r.state === 'NOT_FILLED').length,
    wastageToSet: rows.filter((r) => r.state === 'WASTAGE').length,
    recheck: rows.filter((r) => r.state === 'RECHECK').length,
    rows,
  }
}

// ── The material the earlier pieces used ─────────────────────────────────────

type OutRow = { moLineId?: string | null; itemId?: string | null; sizeId?: string | null; receivedBefore: number }

/** An order's materials as Part F reads them: each line, its challan lines still out, and what came back on them. */
async function materialsOf(db: Db, orderId: string) {
  const lines = await db.jobWorkOrderLine.findMany({
    where: { orderId },
    orderBy: { lineNo: 'asc' },
    select: {
      id: true,
      lineNo: true,
      inputItemId: true,
      outputItemId: true,
      yieldPerInput: true,
      ownership: true,
      ownerCustomer: { select: { name: true } },
      allowedWastagePct: true,
      inputItem: { select: { id: true, code: true, name: true, decimalPlaces: true, uom: { select: { symbol: true } } } },
      challanLines: {
        where: { reworkRound: 0, challan: LIVE_CHALLAN },
        select: {
          id: true,
          qty: true,
          challan: { select: { id: true, challanNumber: true, challanDate: true, fromWarehouseId: true } },
          sentOnward: { where: { line: { challan: { status: { not: 'CANCELLED' } } } }, select: { qty: true } },
          returnLines: {
            where: { jobWorkReturn: { cancelledAt: null } },
            select: { itemId: true, consumedQty: true, receivedQty: true, rejectedQty: true, unworkedQty: true, wastedQty: true, damagedQty: true, lostQty: true, usedQty: true },
          },
        },
      },
    },
  })
  return lines.map((l) => {
    let sent = 0
    let off = 0
    let offSameItem = 0
    const out: Array<{ id: string; challanId: string; challanDate: Date; fromWarehouseId: string; left: number }> = []
    for (const c of l.challanLines) {
      const qty = Number(c.qty)
      let consumed = c.sentOnward.reduce((t, s) => t + Number(s.qty), 0)
      for (const r of c.returnLines) {
        consumed += Number(r.consumedQty)
        // Used in pieces: Settle's and an earlier fill-in's bookings, and what came back made into something else.
        off += Number(r.usedQty)
        if (r.itemId !== l.inputItemId) off += Number(r.consumedQty) - Number(r.unworkedQty) - Number(r.wastedQty) - Number(r.damagedQty) - Number(r.lostQty) - Number(r.usedQty)
        else offSameItem += Number(r.receivedQty) + Number(r.rejectedQty)
      }
      sent += qty
      const left = round3(qty - consumed)
      if (left > EPS) out.push({ id: c.id, challanId: c.challan.id, challanDate: c.challan.challanDate, fromWarehouseId: c.challan.fromWarehouseId, left })
    }
    out.sort((a, b) => a.challanDate.getTime() - b.challanDate.getTime())
    return {
      id: l.id,
      lineNo: l.lineNo,
      itemId: l.inputItemId,
      outputItemId: l.outputItemId,
      yieldPerInput: Number(l.yieldPerInput) || 1,
      ownership: l.ownership,
      owner: l.ownerCustomer?.name ?? null,
      item: { id: l.inputItem.id, code: l.inputItem.code, name: l.inputItem.name.trim(), uom: l.inputItem.uom?.symbol ?? '', places: l.inputItem.decimalPlaces ?? 3 },
      allowedWastagePct: Number(l.allowedWastagePct),
      sent: round3(sent),
      stillOut: round3(out.reduce((t, x) => t + x.left, 0)),
      /** Already taken off for pieces: by the BOM (pieces of something else), and the same item back (a piece process). */
      offForPieces: round3(off),
      offSameItem: round3(offSameItem),
      out,
    }
  })
}
type Material = Awaited<ReturnType<typeof materialsOf>>[number]

/** What a total asks of several lines: each takes what it has room for, in order; the last takes the rest. */
function spread(total: number, lines: Array<{ key: string; room: number }>) {
  const give = new Map<string, number>()
  let due = round3(total)
  lines.forEach((l, i) => {
    const g = i === lines.length - 1 ? due : Math.min(due, Math.max(0, l.room))
    give.set(l.key, round3(g))
    due = round3(due - g)
  })
  return give
}

/**
 * Per material: what the earlier pieces used (by the BOM for an MO's colours and sizes; for item rows, the same item
 * or what it makes by its yield), what is already taken off, what is to be taken off now (never more than is still
 * out), and what the pieces used beyond what is out (a count or the BOM wants checking).
 */
export async function earlierPiecesMaterial(db: Db, orderId: string, rows: OutRow[]) {
  const o = await db.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId }, select: { moId: true, vendor: { select: { name: true } } } })
  const mats = await materialsOf(db, orderId)
  const before = rows.filter((r) => r.receivedBefore > EPS)
  const byBom = !!o.moId && before.some((r) => r.moLineId)
  const need = new Map<string, number>()
  const unknown = new Set<string>()
  if (byBom) {
    const { figuresOf } = await import('./moSettle.service')
    const f = await figuresOf(db, orderId)
    const items = [...new Set(mats.map((m) => m.itemId))]
    for (const itemId of items) {
      const total = round3(before.filter((r) => r.moLineId).reduce((t, r) => t + r.receivedBefore * f.perPieceOf(itemId, r.moLineId!, r.sizeId ?? null), 0))
      const mine = mats.filter((m) => m.itemId === itemId).sort((a, b) => (a.ownership === b.ownership ? a.lineNo - b.lineNo : a.ownership === 'CUSTOMER_OWNED' ? -1 : 1))
      if (!(total > EPS) && mine.length) {
        const inBom = f.materials.some((m) => m.itemId === itemId && !m.notInBom)
        if (!inBom) mine.forEach((m) => unknown.add(m.id))
      }
      for (const [k, g] of spread(total, mine.map((m) => ({ key: m.id, room: m.offForPieces + m.stillOut })))) need.set(k, g)
    }
  } else {
    // Item rows: the same item back (a piece process), or what it is made into, by the line's yield.
    for (const r of before) {
      const matches = mats.filter((m) => r.itemId && (r.itemId === m.itemId || r.itemId === m.outputItemId))
      if (!matches.length) continue
      const per = (m: Material) => (r.itemId === m.itemId ? 1 : m.yieldPerInput)
      const given = spread(r.receivedBefore, matches.map((m) => ({ key: m.id, room: (m.offForPieces + m.offSameItem + m.stillOut) * per(m) })))
      for (const m of matches) need.set(m.id, round3((need.get(m.id) ?? 0) + (given.get(m.id) ?? 0) / per(m)))
    }
    if (before.length) for (const m of mats) if (!need.has(m.id)) unknown.add(m.id)
  }
  return mats.map((m) => {
    const used = round3(need.get(m.id) ?? 0)
    const off = round3(m.offForPieces + (byBom ? 0 : m.offSameItem))
    const gap = round3(used - off)
    const toTake = round3(Math.max(0, Math.min(m.stillOut, gap)))
    return {
      lineId: m.id,
      item: m.item,
      ownership: m.ownership,
      owner: m.owner,
      sent: m.sent,
      stillOut: m.stillOut,
      used,
      alreadyOff: off,
      toTake,
      /** The earlier pieces used more than is still out: the pieces counted, or the BOM, want checking. */
      over: round3(Math.max(0, gap - m.stillOut)),
      /** Already taken off more than these pieces use: nothing is put back here; Settle looks at it. */
      takenBeyond: round3(Math.max(0, -gap)),
      /** Not worked out: the BOM does not name it, or the rows do not make it. Nothing is taken off. */
      notWorkedOut: unknown.has(m.id) && used <= EPS,
      jobWorker: o.vendor.name,
    }
  })
}

// ── The window ───────────────────────────────────────────────────────────────

/** What the Fill in and Close windows show. */
export async function fillInView(db: Db, orderId: string, user: AuthRequest['user']) {
  const o = await db.jobWorkOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      source: true,
      mode: true,
      moScope: true,
      workType: true,
      moId: true,
      filledInAt: true,
      piecesRecheckAt: true,
      wastageSetAt: true,
      filledInBy: { select: { name: true } },
      wastageSetBy: { select: { name: true } },
      vendor: { select: { id: true, name: true } },
      operation: { select: { name: true } },
      mo: { select: { id: true, moNumber: true } },
      challans: { where: LIVE_CHALLAN, orderBy: { challanDate: 'asc' }, select: { challanDate: true, challanNumber: true } },
      outputs: {
        orderBy: { lineNo: 'asc' },
        select: { id: true, moLineId: true, itemId: true, color: true, sizeId: true, qty: true, rolls: true, receivedBefore: true, item: { select: { id: true, code: true, name: true, uom: { select: { symbol: true } } } }, size: { select: { id: true, code: true } } },
      },
    },
  })
  if (!o) throw new AppError('That job work order does not exist.', 404, 'NOT_FOUND')
  if (o.source !== 'STORE') throw new AppError(`${o.orderNumber} is the Production Floor's: its pieces are counted on the floor.`, 400, 'FLOOR_ORDER')
  const [mats, slots, bomWaste, oldBack, piecesBack] = await Promise.all([
    materialsOf(db, orderId),
    o.moId ? moPieces(db, o.moId) : Promise.resolve([]),
    o.moId ? bomWasteItems(db, o.moId) : Promise.resolve(new Set<string>()),
    // What the old receipts brought back, by item: a hint for the pieces received before, never filled in from it.
    db.jobWorkReturnLine.groupBy({ by: ['itemId'], where: { jobWorkReturn: { cancelledAt: null, settlement: false, challan: { orderId } }, receivedQty: { gt: 0 } }, _sum: { receivedQty: true } }),
    db.jobWorkPiecesLine.groupBy({ by: ['moLineId', 'sizeId'], where: { jobWorkReturn: { cancelledAt: null, challan: { orderId } } }, _sum: { receivedQty: true } }),
  ])
  const backItems = oldBack.length ? await db.item.findMany({ where: { id: { in: oldBack.map((b) => b.itemId) } }, select: { id: true, name: true, uom: { select: { symbol: true } } } }) : []
  const outBySlot = new Map(o.outputs.filter((x) => x.moLineId).map((x) => [slotKey(x.moLineId, x.sizeId), x]))
  const piecesBySlot = new Map(piecesBack.map((p) => [slotKey(p.moLineId, p.sizeId), p._sum.receivedQty ?? 0]))
  return {
    order: {
      id: o.id,
      orderNumber: o.orderNumber,
      status: o.status,
      statusWords: STATUS_WORDS[o.status],
      state: stateOf(o),
      mode: o.mode,
      moScope: o.moScope,
      workType: o.workType,
      work: o.moScope === 'COMPLETE' ? 'Complete outsource' : (o.operation?.name ?? null),
      jobWorker: o.vendor,
      mo: o.mo,
      sentOn: o.challans[0]?.challanDate ?? null,
      challans: o.challans.map((c) => c.challanNumber),
      filledInAt: o.filledInAt,
      filledInBy: o.filledInBy?.name ?? null,
      wastageSetAt: o.wastageSetAt,
      wastageSetBy: o.wastageSetBy?.name ?? null,
      piecesRecheckAt: o.piecesRecheckAt,
    },
    mayConfirm: mayConfirmOrders(user),
    mayWastage: maySetWastage(user),
    /** An MO's colours and sizes, with what this order has on each so far (none: empty, nothing guessed). */
    slots: slots.map((s) => {
      const x = outBySlot.get(slotKey(s.moLineId, s.sizeId))
      return { ...s, mustComeBack: x ? Number(x.qty) : null, receivedBefore: x ? Number(x.receivedBefore) : 0, piecesBackOldWay: piecesBySlot.get(slotKey(s.moLineId, s.sizeId)) ?? 0 }
    }),
    /** Item rows already on it (an order with no MO, or a fabric process). */
    outputs: o.outputs
      .filter((x) => !x.moLineId)
      .map((x) => ({ id: x.id, itemId: x.itemId, item: x.item, color: x.color, sizeId: x.sizeId, size: x.size, qty: Number(x.qty), rolls: x.rolls, receivedBefore: Number(x.receivedBefore) })),
    materials: mats.map((m) => ({
      lineId: m.id,
      item: m.item,
      ownership: m.ownership,
      owner: m.owner,
      sent: m.sent,
      stillOut: m.stillOut,
      /** Shown only once set by a purchase approver: an old order's 0 was never decided. */
      wastagePct: o.wastageSetAt ? m.allowedWastagePct : null,
      bomWaste: bomWaste.has(m.itemId),
    })),
    oldBack: oldBack.map((b) => {
      const it = backItems.find((i) => i.id === b.itemId)
      return { itemId: b.itemId, name: it?.name.trim() ?? '', uom: it?.uom?.symbol ?? '', qty: round3(Number(b._sum.receivedQty ?? 0)) }
    }),
    piecesBackOldWay: piecesBack.reduce((t, p) => t + (p._sum.receivedQty ?? 0), 0),
  }
}

// ── Fill in ──────────────────────────────────────────────────────────────────

const qty = z.number({ invalid_type_error: 'Quantity has to be a number' }).min(0, 'A quantity cannot be below nothing').max(9_999_999, 'That quantity looks like a typo')

export const fillInSchema = z.object({
  workType: z.enum(JOB_WORK_TYPES, { errorMap: () => ({ message: 'Pick the job work type' }) }),
  outputs: z
    .array(
      z.object({
        moLineId: z.string().min(1).optional().nullable(),
        itemId: z.string().min(1).optional().nullable(),
        color: z.string().trim().max(60).optional().nullable(),
        sizeId: z.string().min(1).optional().nullable(),
        qty: qty.refine((n) => n > 0, 'How many must come back is more than none'),
        receivedBefore: qty.default(0),
        rolls: z.number().int().positive().max(9999).optional().nullable(),
      }),
    )
    .min(1, 'Fill in what must come back')
    .max(200),
  /** Each material's wastage %: purchase approvers only, every material, typed (never guessed). */
  wastage: z.array(z.object({ lineId: z.string().min(1), pct: z.number().min(0, 'Wastage cannot be below 0').max(100, 'Wastage is at most 100%') })).optional(),
  /** What the person saw and confirmed is taken off the job worker's stock for the earlier pieces. */
  takeOff: z.array(z.object({ lineId: z.string().min(1), qty })).default([]),
  note: z.string().trim().max(500).optional().nullable(),
})

async function oldOrderFor(tx: Db, orderId: string) {
  const o = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { id: true, orderNumber: true, status: true, source: true, moScope: true, moId: true, vendor: { select: { name: true } } } })
  if (!o) throw new AppError('That job work order does not exist.', 404, 'NOT_FOUND')
  if (o.source !== 'STORE') throw new AppError(`${o.orderNumber} is the Production Floor's: its pieces are counted on the floor.`, 400, 'FLOOR_ORDER')
  const open = OPEN.includes(o.status) || (o.status === 'DRAFT' && !!o.moScope)
  if (!open) throw new AppError(`${o.orderNumber} is ${STATUS_WORDS[o.status]}: there is nothing to fill in.`, 409, 'NOT_OPEN')
  return o
}

/** The figures for the window's confirm step: read only. */
export async function fillInFigures(db: Db, orderId: string, rows: OutRow[], user: AuthRequest['user']) {
  assertMayConfirm(user)
  await oldOrderFor(db, orderId)
  return earlierPiecesMaterial(db, orderId, rows)
}

/** Fill in an old order: its type, what must come back with the pieces received before, wastage %, and the material taken off. */
export async function fillInOrder(tx: Tx, orderId: string, body: z.infer<typeof fillInSchema>, user: User) {
  assertMayConfirm(user)
  await lockChallans(tx, (await tx.jobWorkChallan.findMany({ where: { orderId }, select: { id: true } })).map((c) => c.id))
  await lockRow(tx, 'jobWorkOrder', orderId)
  const o = await oldOrderFor(tx, orderId)

  // What must come back: an MO's colours and sizes are checked against the MO; item rows name their item.
  const slots = o.moId ? await moPieces(tx, o.moId) : []
  for (const [i, r] of body.outputs.entries()) {
    if (r.moLineId) {
      if (!o.moId || !slots.some((s) => s.moLineId === r.moLineId && (s.sizeId ?? null) === (r.sizeId ?? null))) throw new AppError('A colour or size is not on this order’s MO. Close the window and open it again.', 400, 'NOT_ON_MO')
    } else if (!r.itemId) throw new AppError(`What must come back, row ${i + 1}: pick the item.`, 400, 'OUTPUT_NEEDS_ITEM')
    if (r.receivedBefore > r.qty + EPS) throw new AppError(`What must come back, row ${i + 1}: ${r.receivedBefore} received before is more than the ${r.qty} that must come back.`, 400, 'BEFORE_OVER')
  }
  const keys = body.outputs.map((r) => (r.moLineId ? slotKey(r.moLineId, r.sizeId) : `${r.itemId}|${r.color ?? ''}|${r.sizeId ?? ''}`))
  if (new Set(keys).size !== keys.length) throw new AppError('A row of What must come back is there twice: put it on one row.', 400, 'TWICE')

  // Wastage %: only someone who may approve purchases, every material, as typed.
  const lines = await tx.jobWorkOrderLine.findMany({ where: { orderId }, select: { id: true, allowedWastagePct: true, inputItem: { select: { name: true } } } })
  if (body.wastage?.length) {
    if (!maySetWastage(user)) throw new AppError('Only someone who may approve purchases sets the wastage %. Save without it: they set it later.', 403, 'WASTAGE_NEEDS_APPROVER')
    const given = new Map(body.wastage.map((w) => [w.lineId, w.pct]))
    const missing = lines.filter((l) => !given.has(l.id))
    if (missing.length) throw new AppError(`Type the wastage % of every material: ${missing.map((l) => l.inputItem.name.trim()).join(', ')} ${missing.length === 1 ? 'is' : 'are'} still empty.`, 400, 'WASTAGE_EVERY_LINE')
    if (body.wastage.some((w) => !lines.some((l) => l.id === w.lineId))) throw new AppError('A material is not on this order. Close the window and open it again.', 400, 'NOT_ON_ORDER')
  }

  // The material the earlier pieces used: at most what was confirmed, never more than is left to take — so a second
  // save takes nothing more.
  const figures = await earlierPiecesMaterial(tx, orderId, body.outputs)
  const confirmed = new Map(body.takeOff.map((t) => [t.lineId, t.qty]))
  const rising = figures.filter((f) => f.toTake > (confirmed.get(f.lineId) ?? 0) + EPS)
  if (rising.length) {
    throw new AppError(
      `Confirm what is taken off ${o.vendor.name}'s stock for the earlier pieces: ${rising.map((f) => `${f.item.name} ${f.toTake} ${f.item.uom}`).join(', ')}. Look at the figures again, then save.`,
      409,
      'TAKE_OFF_TO_CONFIRM',
    )
  }
  const taking = figures.map((f) => ({ f, qty: round3(Math.min(f.toTake, confirmed.get(f.lineId) ?? 0)) })).filter((t) => t.qty > EPS)

  // Saved: the type, the rows (with what came before), the wastage and its history, who filled it in.
  await tx.jobWorkOrderOutput.deleteMany({ where: { orderId } })
  let no = 0
  for (const r of body.outputs) {
    const s = r.moLineId ? slots.find((x) => x.moLineId === r.moLineId && (x.sizeId ?? null) === (r.sizeId ?? null)) : null
    await tx.jobWorkOrderOutput.create({
      data: { orderId, lineNo: ++no, moLineId: r.moLineId ?? null, itemId: r.itemId ?? null, color: s?.color ?? (r.color?.trim() || null), sizeId: r.sizeId ?? null, qty: r.qty, receivedBefore: round3(r.receivedBefore), rolls: r.rolls ?? null },
    })
  }
  const now = new Date()
  if (body.wastage?.length) {
    const why = `Set when the old order was filled in${body.note?.trim() ? `: ${body.note.trim()}` : ''}`.slice(0, 300)
    for (const w of body.wastage) {
      const l = lines.find((x) => x.id === w.lineId)!
      const pct = round2(w.pct)
      await tx.jobWorkOrderLine.update({ where: { id: l.id }, data: { allowedWastagePct: pct } })
      await tx.jobWorkWastageChange.create({ data: { orderLineId: l.id, oldPct: Number(l.allowedWastagePct), newPct: pct, reason: why, changedById: user.id } })
    }
  }
  await tx.jobWorkOrder.update({
    where: { id: orderId },
    data: { workType: body.workType, filledInAt: now, filledInById: user.id, piecesRecheckAt: null, ...(body.wastage?.length ? { wastageSetAt: now, wastageSetById: user.id } : {}) },
  })

  // Taken off the job worker's stock as used: a booking of its own per challan, oldest first (no goods arrived).
  const pieces = round3(body.outputs.reduce((t, r) => t + r.receivedBefore, 0))
  const perChallan = new Map<string, { fromWarehouseId: string; lines: Array<{ challanLineId: string; itemId: string; qty: number }> }>()
  const mats = await materialsOf(tx, orderId)
  for (const t of taking) {
    const m = mats.find((x) => x.id === t.f.lineId)!
    let need = t.qty
    for (const x of m.out) {
      if (need <= EPS) break
      const give = round3(Math.min(need, x.left))
      const c = perChallan.get(x.challanId) ?? { fromWarehouseId: x.fromWarehouseId, lines: [] }
      c.lines.push({ challanLineId: x.id, itemId: m.itemId, qty: give })
      perChallan.set(x.challanId, c)
      need = round3(need - give)
    }
  }
  const written: string[] = []
  for (const [challanId, c] of perChallan) {
    const r = await createJobWorkReturn(
      tx,
      {
        challanId,
        returnDate: now,
        settlement: true,
        notes: `Old order ${o.orderNumber} filled in: used in the ${pieces.toLocaleString('en-IN')} pieces received before${body.note?.trim() ? ` · ${body.note.trim()}` : ''}`.slice(0, 1000),
        lines: c.lines.map((l) => ({ challanLineId: l.challanLineId, consumedQty: l.qty, itemId: l.itemId, receivedQty: 0, usedQty: l.qty, warehouseId: c.fromWarehouseId, wastedQty: 0, damagedQty: 0, rejectedQty: 0, excessLossQty: 0 })),
      },
      user.id,
    )
    written.push(r.returnNumber)
  }
  return {
    orderNumber: o.orderNumber,
    jobWorker: o.vendor.name,
    wastageSet: !!body.wastage?.length,
    taken: taking.map((t) => ({ name: t.f.item.name, uom: t.f.item.uom, qty: t.qty })),
    written,
    pieces,
  }
}

// ── Close an old order that is really finished ───────────────────────────────

export const closeOldSchema = z.object({ reason: z.string().trim().min(5, 'Say why the order is closed — one line is enough').max(500) })

/** Closed with a reason, after seeing what is still with the job worker: nothing is written off by closing. */
export async function closeOldOrder(tx: Tx, orderId: string, reason: string, user: User) {
  assertMayConfirm(user)
  await lockChallans(tx, (await tx.jobWorkChallan.findMany({ where: { orderId }, select: { id: true } })).map((c) => c.id))
  await lockRow(tx, 'jobWorkOrder', orderId)
  const o = await oldOrderFor(tx, orderId)
  if (o.status === 'DRAFT') throw new AppError(`${o.orderNumber} is still waiting for approval, so nothing went out on it: cancel it instead.`, 409, 'DRAFT')
  const onList = await tx.jobWorkOrder.count({ where: { AND: [{ id: orderId }, oldOrderWhere] } })
  if (!onList) throw new AppError(`${o.orderNumber} is filled in: close it from its own page when it is settled.`, 409, 'NOT_OLD')
  const waiting = await tx.jobWorkReturnLine.count({ where: { inspectionStatus: 'TO_INSPECT', jobWorkReturn: { cancelledAt: null, challan: { orderId } } } })
  const piecesWaiting = await tx.jobWorkPiecesLine.count({ where: { inspectionStatus: 'TO_INSPECT', jobWorkReturn: { cancelledAt: null, challan: { orderId } } } })
  if (waiting + piecesWaiting) throw new AppError(`Something that came back on ${o.orderNumber} waits for inspection. Inspect it first.`, 409, 'TO_INSPECT')
  const mats = await materialsOf(tx, orderId)
  const still = mats.filter((m) => m.stillOut > EPS)
  await tx.jobWorkOrder.update({
    where: { id: orderId },
    data: { status: still.length ? 'SHORT_CLOSED' : 'CLOSED', closedAt: new Date(), closedById: user.id, closeReason: reason, piecesRecheckAt: null },
  })
  return { orderNumber: o.orderNumber, jobWorker: o.vendor.name, status: still.length ? ('SHORT_CLOSED' as const) : ('CLOSED' as const), stillOut: still.map((m) => ({ name: m.item.name, uom: m.item.uom, qty: m.stillOut })) }
}
