import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { lockRow } from '../../lib/lockRow'
import { getNumericPreference } from '../../lib/preferences'
import { assertOrderTargetOpen, createOrder, sentByLine, STATUS_WORDS } from './order.service'
import { ensureJobWorkerStore } from './stores'

/**
 * Send out on an order (docs/15, Phase 2). Every challan made from a store goes
 * out on a job work order: the one picked, or a Quick order made with it from
 * the lines on the challan (R1, §8.1 decision 5). The order says who, what
 * process, for which MO or sales order, and how much; the challan says what
 * went today. Its goods go only to that job worker's own store (R8).
 */

type Tx = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000

export interface ChallanLineIn {
  itemId: string
  qty: number
  orderLineId?: string | null
}
export interface Whose {
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  sizeId: string | null
}

export interface ChallanOrder {
  orderId: string
  orderNumber: string
  processName: string
  jobWorkerId: string
  moId: string | null
  soId: string | null
  /** The order's "due back", for a challan that names none. */
  expectedBy: Date | null
  /** Made just now, with the challan. */
  quick: boolean
  /** The order line each challan line sends, by position. */
  lineIds: string[]
  /** Lines going over plan beyond the allowance: what the manager approves. */
  overSend: string[]
}

const keyOf = (itemId: string, w: Whose) => [itemId, w.sizeId ?? '', w.ownership, w.ownerCustomerId ?? ''].join('|')

/**
 * The order a challan goes out on: the one named — released, a store order,
 * the same job worker and MO or sales order — or a Quick order made now from
 * its lines, for the process named.
 */
export async function orderForChallan(
  tx: Tx,
  data: {
    orderId?: string | null
    operationId?: string | null
    process?: string | null
    jobWorkerId?: string | null
    moId?: string | null
    soId?: string | null
    expectedBackOn?: Date | null
    challanDate?: Date | null
    /** Embroidery priced per 1,000 stitches: the stitches in one piece. */
    stitchesPerPiece?: number | null
    lines: ChallanLineIn[]
  },
  whose: Whose[],
  userId: string | null,
): Promise<ChallanOrder> {
  if (data.orderId) return onOrder(tx, data.orderId, data, whose)
  if (!data.jobWorkerId) throw new AppError('Pick the job worker, or the job work order.', 400, 'NO_ORDER')
  if (!userId) throw new AppError('Sign in again: the order is made in your name.', 401, 'NO_USER')

  // The process: picked, or typed as it is named in Masters → Processes.
  const typed = (data.process ?? '').trim()
  const operation = data.operationId
    ? await tx.operation.findUnique({ where: { id: data.operationId }, select: { id: true, name: true, jobWorkMode: true } })
    : typed
      ? await tx.operation.findFirst({
          where: { isActive: true, OR: [{ name: { equals: typed, mode: 'insensitive' } }, { code: { equals: typed, mode: 'insensitive' } }] },
          select: { id: true, name: true, jobWorkMode: true },
        })
      : null
  if (!operation) {
    throw new AppError(
      typed ? `"${typed}" is not a process in Masters → Processes. Pick the process, or the job work order.` : 'Pick the process, or the job work order.',
      400,
      'PICK_A_PROCESS',
    )
  }
  if (operation.jobWorkMode === 'CONVERTS') {
    throw new AppError(
      `${operation.name} makes something else from what is sent (fabric into cut sets, say), which Send out does not handle yet. Ask your ERP administrator.`,
      400,
      'QUICK_NEEDS_ORDER',
    )
  }

  // One order line per item, size and owner, planned at what goes now.
  const planned = new Map<string, { itemId: string; w: Whose; qty: number }>()
  data.lines.forEach((l, i) => {
    const k = keyOf(l.itemId, whose[i])
    const got = planned.get(k)
    if (got) got.qty = round3(got.qty + l.qty)
    else planned.set(k, { itemId: l.itemId, w: whose[i], qty: l.qty })
  })
  const order = await createOrder(
    tx,
    {
      jobWorkerId: data.jobWorkerId,
      operationId: operation.id,
      moId: data.moId ?? null,
      soId: data.soId ?? null,
      orderDate: data.challanDate ?? undefined,
      // Left empty: the rate card's turnaround days set it.
      expectedBy: data.expectedBackOn ?? undefined,
      notes: 'Made with its challan on Send out',
      release: true,
      lines: [...planned.values()].map((p) => ({
        inputItemId: p.itemId,
        inputSizeId: p.w.sizeId,
        ownership: p.w.ownership,
        ownerCustomerId: p.w.ownerCustomerId,
        plannedQty: p.qty,
      })),
    },
    userId,
  )
  // Priced per 1,000 stitches: the count goes on the order, or no charge could be worked out.
  const { rateBasis } = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: order.id }, select: { rateBasis: true } })
  if (rateBasis === 'PER_1000_STITCHES') {
    const stitches = data.stitchesPerPiece ?? 0
    if (!(Number.isInteger(stitches) && stitches > 0)) {
      throw new AppError(`${operation.name} for this job worker is priced per 1,000 stitches: type the stitches in one piece.`, 400, 'STITCHES_NEEDED')
    }
    await tx.jobWorkOrder.update({ where: { id: order.id }, data: { stitchesPerPiece: stitches } })
  }
  const lineOf = new Map(order.lines.map((l) => [keyOf(l.inputItemId, { ownership: l.ownership, ownerCustomerId: l.ownerCustomerId, sizeId: l.inputSizeId }), l.id]))
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    processName: operation.name,
    jobWorkerId: order.vendorId,
    moId: order.moId,
    soId: order.soId,
    expectedBy: order.expectedBy,
    quick: true,
    lineIds: data.lines.map((l, i) => lineOf.get(keyOf(l.itemId, whose[i]))!),
    overSend: order.moId ? await overMoPieces(tx, { moId: order.moId, operationId: operation.id, processName: operation.name, orderId: order.id, lines: data.lines }) : [],
  }
}

/**
 * Every Send out makes its own order, so an order's plan is never exceeded: the MO is the ceiling.
 * Pieces of an MO sent for one process, first time (not rework), across all its orders, against the
 * pieces the MO makes — beyond the over-send allowance a manager approves first. Only garments
 * (semi-finished and finished) count: fabric and trims go by their own measure.
 */
const GARMENT_TYPES = ['SEMI_FINISHED', 'FINISHED_GOOD'] as const
async function overMoPieces(tx: Tx, a: { moId: string; operationId: string; processName: string; orderId: string; lines: ChallanLineIn[] }) {
  const items = await tx.item.findMany({ where: { id: { in: a.lines.map((l) => l.itemId) }, type: { in: [...GARMENT_TYPES] } }, select: { id: true } })
  const pieceIds = new Set(items.map((i) => i.id))
  const now = round3(a.lines.filter((l) => pieceIds.has(l.itemId)).reduce((t, l) => t + l.qty, 0))
  if (!(now > 0)) return []
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: a.moId }, select: { moNumber: true, lines: { select: { totalQty: true } } } })
  const makes = mo.lines.reduce((t, l) => t + l.totalQty, 0)
  if (!(makes > 0)) return []
  const before = await tx.jobWorkChallanLine.findMany({
    where: { reworkRound: 0, item: { type: { in: [...GARMENT_TYPES] } }, challan: { status: { not: 'CANCELLED' }, order: { moId: a.moId, operationId: a.operationId, id: { not: a.orderId } } } },
    select: { qty: true },
  })
  const sent = round3(before.reduce((t, l) => t + Number(l.qty), 0) + now)
  const pct = await getNumericPreference('jobWorkOverSendPct', 0)
  return sent > makes * (1 + pct / 100) + 1e-9 ? [`${mo.moNumber}: ${sent} pieces for ${a.processName} against the ${makes} it makes`] : []
}

async function onOrder(
  tx: Tx,
  orderId: string,
  data: { jobWorkerId?: string | null; moId?: string | null; soId?: string | null; lines: ChallanLineIn[] },
  whose: Whose[],
): Promise<ChallanOrder> {
  await lockRow(tx, 'jobWorkOrder', orderId)
  const o = await tx.jobWorkOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNumber: true,
      source: true,
      status: true,
      vendorId: true,
      moId: true,
      soId: true,
      expectedBy: true,
      vendor: { select: { name: true } },
      operation: { select: { name: true } },
      lines: {
        orderBy: { lineNo: 'asc' },
        select: { id: true, inputItemId: true, inputSizeId: true, ownership: true, ownerCustomerId: true, plannedQty: true, inputItem: { select: { name: true } } },
      },
    },
  })
  if (!o) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  if (o.source !== 'STORE') {
    throw new AppError(`${o.orderNumber} is the Production Floor's. Send it on from the MO's stage on the Production Floor.`, 409, 'NOT_STORE_ORDER')
  }
  if (o.status === 'DRAFT') throw new AppError(`${o.orderNumber} is still a draft. Release it first, then send on it.`, 409, 'ORDER_NOT_RELEASED')
  if (o.status !== 'RELEASED' && o.status !== 'IN_PROGRESS' && o.status !== 'OPEN') {
    throw new AppError(`${o.orderNumber} is ${STATUS_WORDS[o.status]}, so nothing more goes out on it.`, 409, 'ORDER_NOT_OPEN')
  }
  if (data.jobWorkerId && data.jobWorkerId !== o.vendorId) {
    throw new AppError(`${o.orderNumber} is ${o.vendor.name}'s. A challan goes to the job worker its order names.`, 400, 'WRONG_JOB_WORKER')
  }
  if ((data.moId && data.moId !== o.moId) || (data.soId && data.soId !== o.soId)) {
    throw new AppError(`${o.orderNumber} is for another order. Its challans go for the MO or sales order it names.`, 400, 'WRONG_ORDER')
  }
  await assertOrderTargetOpen(tx, { moId: o.moId, soId: o.soId })

  const sent = await sentByLine(tx, [o.id])
  const adding = new Map<string, number>()
  const lineIds = data.lines.map((l, i) => {
    const k = keyOf(l.itemId, whose[i])
    const same = o.lines.filter((ol) => keyOf(ol.inputItemId, { ownership: ol.ownership, ownerCustomerId: ol.ownerCustomerId, sizeId: ol.inputSizeId }) === k)
    let line = l.orderLineId ? o.lines.find((ol) => ol.id === l.orderLineId) : undefined
    if (l.orderLineId && !line) throw new AppError(`That line is not on ${o.orderNumber}.`, 400, 'NOT_ON_ORDER')
    if (line && !same.includes(line)) {
      throw new AppError(`${line.inputItem.name} on ${o.orderNumber} is another item, size or owner from the one on the challan.`, 400, 'LINE_MISMATCH')
    }
    if (!line) {
      line = same.find((ol) => Number(ol.plannedQty) - (sent.get(ol.id) ?? 0) - (adding.get(ol.id) ?? 0) > 1e-9) ?? same[0]
    }
    if (!line) {
      throw new AppError(`That item is not on ${o.orderNumber}. Amend the order to add it, or send it on another order.`, 400, 'NOT_ON_ORDER')
    }
    adding.set(line.id, round3((adding.get(line.id) ?? 0) + l.qty))
    return line.id
  })

  // More than planned: within the allowance it goes; beyond it a manager approves first.
  const pct = await getNumericPreference('jobWorkOverSendPct', 0)
  const overSend: string[] = []
  for (const [lineId, add] of adding) {
    const ol = o.lines.find((x) => x.id === lineId)!
    const planned = Number(ol.plannedQty)
    const total = round3((sent.get(lineId) ?? 0) + add)
    if (total > planned * (1 + pct / 100) + 1e-9) overSend.push(`${ol.inputItem.name}: ${total} against ${planned} planned`)
  }
  return {
    orderId: o.id,
    orderNumber: o.orderNumber,
    processName: o.operation?.name ?? '',
    jobWorkerId: o.vendorId,
    moId: o.moId,
    soId: o.soId,
    expectedBy: o.expectedBy,
    quick: false,
    lineIds,
    overSend,
  }
}

/**
 * The store a challan's goods go to: the job worker's own (kind Job work, named
 * for them), and no other unit's (R8). Not named: their store — made now, on
 * their first send, when they have none yet (owner, 14 Dec 2026).
 */
export async function unitStoreFor(tx: Tx, jobWorkerId: string, toWarehouseId: string | null | undefined, userId?: string | null) {
  const [worker, theirs] = await Promise.all([
    tx.supplier.findUnique({ where: { id: jobWorkerId }, select: { name: true } }),
    tx.warehouse.findMany({ where: { jobWorkerId, kind: 'JOB_WORK', isActive: true }, orderBy: { code: 'asc' }, select: { id: true, name: true } }),
  ])
  const name = worker?.name ?? 'That job worker'
  if (toWarehouseId) {
    const w = await tx.warehouse.findUnique({ where: { id: toWarehouseId }, select: { id: true, name: true, kind: true, jobWorkerId: true } })
    if (!w) throw new AppError('That store does not exist', 404, 'NOT_FOUND')
    if (w.kind !== 'JOB_WORK' || w.jobWorkerId !== jobWorkerId) {
      throw new AppError(
        `${w.name} is not ${name}'s store. Goods for ${name} go to ${theirs[0] ? theirs[0].name : 'their own store: leave the store empty and it is made for them as you send'}.`,
        400,
        'WRONG_UNIT_STORE',
      )
    }
    return w.id
  }
  if (!theirs.length) return (await ensureJobWorkerStore(tx, jobWorkerId, { userId, why: `${name}'s first send` })).id
  return theirs[0].id
}

/** The first goods have left on it: a released order is in progress. */
export async function markOrderSent(tx: Tx, orderId: string) {
  await tx.jobWorkOrder.updateMany({ where: { id: orderId, status: 'RELEASED' }, data: { status: 'IN_PROGRESS' } })
}

/** A challan cancelled: with no other goods out on it, the order is back to released. */
export async function markOrderUnsent(tx: Tx, orderId: string) {
  const out = await tx.jobWorkChallan.count({ where: { orderId, status: { in: ['SENT', 'PARTLY_BACK', 'CLOSED'] } } })
  if (!out) await tx.jobWorkOrder.updateMany({ where: { id: orderId, status: 'IN_PROGRESS' }, data: { status: 'RELEASED' } })
}

/**
 * The first challan goods went out on, before any rework (R32): a rework
 * challan is named after it, and keeps its GST dates until the CA answers
 * (docs/15 §9 E). Followed back through the receipts the rework came from.
 */
export async function firstChallanOf(db: Tx, challanId: string) {
  const select = { id: true, challanNumber: true, challanDate: true, purpose: true, reworkOfReturn: { select: { challanId: true } } } as const
  let c = await db.jobWorkChallan.findUniqueOrThrow({ where: { id: challanId }, select })
  for (let hop = 0; hop < 20 && c.purpose === 'REWORK' && c.reworkOfReturn; hop++) {
    c = await db.jobWorkChallan.findUniqueOrThrow({ where: { id: c.reworkOfReturn.challanId }, select })
  }
  return { id: c.id, challanNumber: c.challanNumber, challanDate: c.challanDate }
}
