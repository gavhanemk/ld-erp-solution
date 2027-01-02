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
 * the same job worker and MO or sales order. Never one made with the challan
 * any more (owner, 2 Jan 2027): the order is made and confirmed first.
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
  // No challan without a confirmed order (owner, 2 Jan 2027): its type and what must come back first, then the send.
  throw new AppError('Make and confirm the job work order first (its type and what must come back), then send on it.', 409, 'ORDER_FIRST')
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
