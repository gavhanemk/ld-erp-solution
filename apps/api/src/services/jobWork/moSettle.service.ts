import type { LossPaidBy, Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { userCan, type AuthRequest } from '../../middleware/auth'
import { getNumericPreference } from '../../lib/preferences'
import { linesForColour } from '../../lib/bomColours'
import { createJobWorkReturn } from '../../routes/inventory.routes'
import { jobWorkOutTargets, materialsFor, outsideKey } from '../moJobWorkOut.service'
import { lockMo } from '../wip.service'
import { lockChallans } from './locks'
import { kindOf, namedReasons } from './lossReasons'

/**
 * Settle an order's job work (job work design Part 5, 31 Dec 2026): what became of the material that went out.
 *
 * One settle covers an order's job work with one job worker for one process — or for the complete outsource: the
 * store order the material went out on and, for a process, the floor order the pieces came back on. Per material:
 *
 *   Sent · Used · Returned · Left to explain
 *
 * Used is the pieces back (accepted, rejected and damaged, counted at our gate; less what went back to them for
 * rework) × the BOM's consumption per piece, waste included, size by size where the BOM has sizes. The allowance is
 * the BOM's waste % only: it is inside that figure. What is left is split by the clerk: returned (received back into
 * a store of ours), consumed in production beyond the allowance (a reason, and someone who approves stock), or short
 * at the job worker (a reason from Masters → Loss Reasons, or typed, and whether they pay — a debit-note proposal when
 * they do). Each settle is booked as a receipt of its own against the challans, oldest first (settlement: no goods
 * arrived), so the challans close when nothing is left out, and the receipt can be cancelled like any other.
 *
 * Expected output is the material sent ÷ its consumption per piece; with several materials, the lowest sets it
 * (3,600 m ÷ 1.42 m = 2,535 pcs).
 */

type Db = PrismaClient | Prisma.TransactionClient
type Tx = Prisma.TransactionClient
type User = NonNullable<AuthRequest['user']>

const round3 = (n: number) => Math.round(n * 1000) / 1000
const round2 = (n: number) => Math.round(n * 100) / 100
const EPS = 0.0005
const SENT = ['SENT', 'PARTLY_BACK', 'CLOSED'] as const

const slotKey = (moLineId: string, sizeId: string | null | undefined) => `${moLineId}|${sizeId ?? ''}`
const keyOf = (itemId: string, ownership: string, ownerCustomerId: string | null | undefined) => `${itemId}|${ownership}|${ownerCustomerId ?? ''}`
const nameOf = (i: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }) =>
  [i.name, !i.styleId ? [i.designNo, i.color].filter(Boolean).join(' ') : ''].filter(Boolean).join(' — ')

/** The order picked and the others one settle covers with it: the same MO, job worker and process (or complete outsource). */
async function scopeOf(db: Db, orderId: string) {
  const o = await db.jobWorkOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNumber: true,
      moId: true,
      moScope: true,
      source: true,
      operationId: true,
      vendorId: true,
      vendor: { select: { id: true, name: true } },
      operation: { select: { name: true } },
      mo: { select: { id: true, moNumber: true, status: true, totalPlannedQty: true } },
    },
  })
  if (!o) throw new AppError('That job work order does not exist.', 404, 'NOT_FOUND')
  if (!o.moId || !o.mo) throw new AppError(`${o.orderNumber} is not an order's job work: settle it on its own Settle tab.`, 400, 'NOT_MO_JOB_WORK')
  const complete = o.moScope === 'COMPLETE'
  const orders = await db.jobWorkOrder.findMany({
    where: {
      moId: o.moId,
      vendorId: o.vendorId,
      status: { not: 'CANCELLED' },
      ...(complete ? { moScope: 'COMPLETE' } : { operationId: o.operationId, OR: [{ moScope: null }, { moScope: 'PROCESS' }] }),
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, orderNumber: true, source: true, status: true, servicePo: { select: { id: true, poNumber: true, status: true } } },
  })
  return { order: o, mo: o.mo, complete, orders, storeIds: orders.filter((x) => x.source === 'STORE').map((x) => x.id), floorIds: orders.filter((x) => x.source === 'FLOOR').map((x) => x.id) }
}
type Scope = Awaited<ReturnType<typeof scopeOf>>

/** The order's colours and sizes, with what each makes, and each BOM line's consumption by size. */
async function moLinesOf(db: Db, moId: string) {
  return db.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: {
      lines: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          color: true,
          totalQty: true,
          style: { select: { id: true, code: true } },
          sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } },
          bom: {
            select: {
              lines: {
                select: {
                  effectiveQty: true,
                  wastagePercent: true,
                  colors: true,
                  department: { select: { id: true } },
                  componentItem: { select: { id: true } },
                  sizes: { select: { sizeId: true, effectiveQty: true } },
                },
              },
            },
          },
        },
      },
    },
  })
}

/**
 * Pieces back on the scope, by colour and size: the garments counted at our gate (complete outsource), or the floor's
 * returns from the unit (a process) — accepted, rejected and damaged; less what went back to them for rework, which
 * comes back again and is counted then.
 */
async function piecesBackOf(db: Db, s: Scope) {
  const by = new Map<string, { back: number; accepted: number; rejected: number; damaged: number; atQc: number }>()
  const at = (k: string) => {
    const x = by.get(k) ?? { back: 0, accepted: 0, rejected: 0, damaged: 0, atQc: 0 }
    by.set(k, x)
    return x
  }
  if (s.complete) {
    if (!s.storeIds.length) return by
    const lines = await db.jobWorkPiecesLine.findMany({
      where: { moId: s.mo.id, jobWorkReturn: { cancelledAt: null, challan: { orderId: { in: s.storeIds } } } },
      select: { moLineId: true, sizeId: true, receivedQty: true, inspectionStatus: true, passedQty: true, bGradeQty: true, reworkQty: true, rejectedQty: true, damagedQty: true },
    })
    for (const l of lines) {
      const x = at(slotKey(l.moLineId, l.sizeId))
      x.back += l.receivedQty - l.reworkQty
      if (l.inspectionStatus === 'TO_INSPECT') x.atQc += l.receivedQty
      x.accepted += l.passedQty + l.bGradeQty
      x.rejected += l.rejectedQty
      x.damaged += l.damagedQty
    }
    return by
  }
  // Cut by the job worker on the cutting sheet (Part 6): the pieces they cut, good and rejected at the lay, are back.
  if (s.storeIds.length) {
    const cuts = await db.cuttingOrder.findMany({
      where: { jobWorkOrderId: { in: s.storeIds }, status: 'COMPLETED', moLineId: { not: null } },
      select: { moLineId: true, actualPieces: true, sizeBreakup: true, rejectedBreakup: true },
    })
    const sized = (v: unknown) => (v && typeof v === 'object' ? Object.entries(v as Record<string, number>).filter(([, q]) => Number(q) > 0) : [])
    for (const c of cuts) {
      const good = sized(c.sizeBreakup)
      if (!good.length && c.actualPieces > 0) good.push(['', c.actualPieces])
      for (const [sizeId, q] of good) {
        const x = at(slotKey(c.moLineId!, sizeId || null))
        x.back += Number(q)
        x.accepted += Number(q)
      }
      for (const [sizeId, q] of sized(c.rejectedBreakup)) {
        const x = at(slotKey(c.moLineId!, sizeId || null))
        x.back += Number(q)
        x.rejected += Number(q)
      }
    }
  }
  if (!s.floorIds.length) return by
  const entries = await db.wipEntry.findMany({
    where: { event: { jobWorkOrderId: { in: s.floorIds }, reversedAt: null, reversalOfId: null, type: { in: ['VENDOR_RETURN', 'DISPATCH'] } } },
    select: { moLineId: true, sizeId: true, bucket: true, qty: true, vendorId: true, event: { select: { type: true } } },
  })
  for (const e of entries) {
    if (!(e.qty > 0)) continue
    const x = at(slotKey(e.moLineId, e.sizeId))
    if (e.event.type === 'VENDOR_RETURN' && !e.vendorId) {
      // Accepted: done at the outside stage, or (Part 6) straight into the next stage of ours.
      if (e.bucket === 'DONE' || e.bucket === 'WIP') x.accepted += e.qty
      else if (e.bucket === 'REJECTED') x.rejected += e.qty
      else if (e.bucket === 'DAMAGED') x.damaged += e.qty
      else continue
      x.back += e.qty
    } else if (e.event.type === 'DISPATCH' && e.vendorId && e.bucket === 'REWORK') {
      // Sent back to put right: made already, so its material is not used again when it returns.
      x.back -= e.qty
    }
  }
  return by
}

/** Everything a settle reads: what went out, what is booked against it, the pieces back and what they used. */
export async function figuresOf(db: Db, orderId: string) {
  const s = await scopeOf(db, orderId)
  const [challans, mo, back] = await Promise.all([
    s.storeIds.length
      ? db.jobWorkChallan.findMany({
          where: { orderId: { in: s.storeIds }, status: { in: [...SENT] }, cancelledAt: null },
          orderBy: [{ challanDate: 'asc' }, { challanNumber: 'asc' }],
          select: {
            id: true,
            challanNumber: true,
            challanDate: true,
            fromWarehouseId: true,
            sentById: true,
            lines: {
              where: { sizeId: null, reworkRound: 0 },
              orderBy: { id: 'asc' },
              select: {
                id: true,
                itemId: true,
                qty: true,
                unitRate: true,
                declaredUnitValue: true,
                ownership: true,
                ownerCustomerId: true,
                ownerCustomer: { select: { name: true } },
                item: { select: { id: true, code: true, name: true, designNo: true, color: true, styleId: true, decimalPlaces: true, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } } },
                returnLines: {
                  where: { jobWorkReturn: { cancelledAt: null } },
                  select: { itemId: true, consumedQty: true, receivedQty: true, unworkedQty: true, usedQty: true, wastedQty: true, lostQty: true, damagedQty: true, rejectedQty: true },
                },
              },
            },
          },
        })
      : Promise.resolve([]),
    moLinesOf(db, s.mo.id),
    piecesBackOf(db, s),
  ])

  // Each material that went out, by item and whose it is, and each challan line still out (oldest first).
  type Mat = {
    key: string
    itemId: string
    item: (typeof challans)[number]['lines'][number]['item']
    ownership: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId: string | null
    owner: string | null
    sent: number
    value: number
    returned: number
    usedBooked: number
    beyond: number
    lost: number
    stillOut: number
    lines: Array<{ id: string; challanId: string; out: number }>
  }
  const mats = new Map<string, Mat>()
  for (const c of challans) {
    for (const l of c.lines) {
      const k = keyOf(l.itemId, l.ownership, l.ownerCustomerId)
      const m =
        mats.get(k) ??
        ({
          key: k,
          itemId: l.itemId,
          item: l.item,
          ownership: l.ownership,
          ownerCustomerId: l.ownerCustomerId,
          owner: l.ownerCustomer?.name ?? null,
          sent: 0,
          value: 0,
          returned: 0,
          usedBooked: 0,
          beyond: 0,
          lost: 0,
          stillOut: 0,
          lines: [],
        } as Mat)
      const qty = Number(l.qty)
      const rate = l.ownership === 'CUSTOMER_OWNED' ? Number(l.declaredUnitValue ?? l.unitRate ?? 0) : Number(l.unitRate ?? 0)
      let consumed = 0
      for (const r of l.returnLines) {
        consumed += Number(r.consumedQty)
        m.returned += Number(r.unworkedQty) + (r.itemId === l.itemId ? Number(r.receivedQty) : 0)
        m.usedBooked += Number(r.usedQty)
        m.beyond += Number(r.wastedQty)
        m.lost += Number(r.lostQty) + Number(r.damagedQty)
      }
      const out = round3(qty - consumed)
      m.sent = round3(m.sent + qty)
      m.value = round2(m.value + qty * rate)
      m.stillOut = round3(m.stillOut + Math.max(0, out))
      if (out > EPS) m.lines.push({ id: l.id, challanId: c.id, out })
      mats.set(k, m)
    }
  }
  const sentItems = new Set([...mats.values()].map((m) => m.itemId))

  // The BOM lines that go with this job work: those of its outside process (or the complete outsource), as Job Work
  // Out sends them; a material sent that none of them names, by any BOM line for it.
  let covered: Set<string> | null = null
  const { targets, route } = await jobWorkOutTargets(db, s.mo.id)
  const target = s.complete ? targets.find((t) => t.complete) : targets.find((t) => !t.complete && t.operationId === s.order.operationId)
  if (target) covered = new Set((await materialsFor(db, s.mo.id, target, route)).rows.map(outsideKey))
  const per = new Map<string, Map<string, number>>()
  const waste = new Map<string, { w: number; q: number }>()
  const take = (only: Set<string> | null, items: Set<string>) => {
    for (const line of mo.lines) {
      if (!line.bom) continue
      for (const b of linesForColour(line.bom.lines, line.color)) {
        const itemId = b.componentItem.id
        if (!items.has(itemId)) continue
        if (only && !only.has(`${itemId}|${b.department?.id ?? ''}|${line.style.id}`)) continue
        const bySize = new Map(b.sizes.map((z) => [z.sizeId, Number(z.effectiveQty)]))
        const m = per.get(itemId) ?? new Map<string, number>()
        const slots = line.sizes.length ? line.sizes.map((z) => z.sizeId as string | null) : [null]
        for (const sizeId of slots) {
          const k = slotKey(line.id, sizeId)
          m.set(k, round3((m.get(k) ?? 0) + (sizeId ? (bySize.get(sizeId) ?? Number(b.effectiveQty)) : Number(b.effectiveQty))))
        }
        per.set(itemId, m)
        const w = waste.get(itemId) ?? { w: 0, q: 0 }
        w.w += Number(b.effectiveQty) * Number(b.wastagePercent ?? 0)
        w.q += Number(b.effectiveQty)
        waste.set(itemId, w)
      }
    }
  }
  take(covered, sentItems)
  const unnamed = new Set([...sentItems].filter((i) => !per.has(i)))
  if (unnamed.size) take(null, unnamed)

  // The colours and sizes the order makes.
  const slots = mo.lines.flatMap((l) =>
    l.sizes.length
      ? [...l.sizes].sort((a, b) => a.size.sequence - b.size.sequence).map((z) => ({ moLineId: l.id, sizeId: z.sizeId as string | null, style: l.style.code, colour: l.color, size: z.size.code as string | null, planned: z.qty }))
      : [{ moLineId: l.id, sizeId: null as string | null, style: l.style.code, colour: l.color, size: null as string | null, planned: l.totalQty }],
  )
  const backOf = (k: string) => back.get(k) ?? { back: 0, accepted: 0, rejected: 0, damaged: 0, atQc: 0 }

  // What each material's pieces back used, shared over whose it is: the customer's first, then ours.
  const usedOf = new Map<string, number>()
  for (const [itemId, m] of per) usedOf.set(itemId, round3([...m].reduce((t, [k, q]) => t + Math.max(0, backOf(k).back) * q, 0)))
  const rows = [...mats.values()].sort((a, b) => a.item.name.localeCompare(b.item.name) || (a.ownership === 'CUSTOMER_OWNED' ? -1 : 1))
  const alloc = new Map<string, number>()
  for (const itemId of sentItems) {
    let due = usedOf.get(itemId) ?? 0
    const mine = rows.filter((r) => r.itemId === itemId).sort((a, b) => (a.ownership === b.ownership ? 0 : a.ownership === 'CUSTOMER_OWNED' ? -1 : 1))
    mine.forEach((r, i) => {
      const room = round3(r.usedBooked + r.stillOut)
      const give = i === mine.length - 1 ? due : Math.min(due, room)
      alloc.set(r.key, round3(give))
      due = round3(due - give)
    })
  }

  const materials = rows.map((r) => {
    const m = per.get(r.itemId)
    // One piece's use, on the order's own mix of sizes.
    let planned = 0
    let need = 0
    for (const sl of slots) {
      const q = m?.get(slotKey(sl.moLineId, sl.sizeId)) ?? 0
      if (q > 0) {
        planned += sl.planned
        need += sl.planned * q
      }
    }
    const perPiece = planned > 0 ? round3(need / planned) : 0
    const used = alloc.get(r.key) ?? 0
    const toBook = round3(Math.max(0, Math.min(r.stillOut, used - r.usedBooked)))
    const w = waste.get(r.itemId)
    const rate = r.sent > 0 ? r.value / r.sent : 0
    const left = round3(Math.max(0, r.stillOut - toBook))
    return {
      key: r.key,
      itemId: r.itemId,
      item: { code: r.item.code, name: nameOf(r.item), uom: r.item.uom?.symbol ?? '', places: r.item.decimalPlaces ?? 3, kind: kindOf(r.item) },
      ownership: r.ownership,
      owner: r.owner,
      perPiece,
      wastePct: w && w.q > 0 ? round2(w.w / w.q) : 0,
      sent: r.sent,
      used: round3(r.usedBooked + toBook),
      usedBooked: round3(r.usedBooked),
      toBook,
      returned: round3(r.returned),
      beyond: round3(r.beyond),
      lost: round3(r.lost),
      stillOut: r.stillOut,
      leftToExplain: left,
      rate: Math.round(rate * 10000) / 10000,
      leftValue: round2(left * rate),
      /** The pieces back used more than was sent: the BOM's consumption, or a count, wants checking. */
      overUsed: round3(Math.max(0, used - r.usedBooked - r.stillOut)),
      /** Not in the BOM's lines for this job work: nothing is worked out as used. */
      notInBom: !m,
      lines: r.lines,
    }
  })

  // Expected output: each material sent ÷ its use per piece; the lowest sets it.
  let expected: { pieces: number; by: string } | null = null
  for (const itemId of sentItems) {
    const rs = materials.filter((x) => x.itemId === itemId)
    const sent = rs.reduce((t, x) => t + x.sent, 0)
    const pp = rs[0]?.perPiece ?? 0
    if (!(pp > 0)) continue
    const pieces = Math.floor(round3(sent / pp) + 1e-9)
    if (!expected || pieces < expected.pieces) expected = { pieces, by: rs[0].item.name }
  }
  const sum = (f: 'back' | 'accepted' | 'rejected' | 'damaged' | 'atQc') => slots.reduce((t, sl) => t + backOf(slotKey(sl.moLineId, sl.sizeId))[f], 0)
  const backTotal = sum('back')
  return {
    scope: s,
    challans,
    materials,
    slots: slots.map((sl) => ({ ...sl, ...backOf(slotKey(sl.moLineId, sl.sizeId)) })),
    pieces: {
      planned: s.mo.totalPlannedQty ?? slots.reduce((t, sl) => t + sl.planned, 0),
      back: backTotal,
      accepted: sum('accepted'),
      rejected: sum('rejected'),
      damaged: sum('damaged'),
      atQc: sum('atQc'),
      expected: expected?.pieces ?? null,
      expectedBy: expected?.by ?? null,
      stillToCome: expected ? Math.max(0, expected.pieces - backTotal) : null,
    },
    perPieceOf: (itemId: string, moLineId: string, sizeId: string | null) => per.get(itemId)?.get(slotKey(moLineId, sizeId)) ?? 0,
  }
}

/** The Settle window: per material, Sent · Used · Returned · Left to explain; the pieces back and expected. */
export async function orderSettleView(db: Db, orderId: string) {
  const f = await figuresOf(db, orderId)
  const s = f.scope
  const settlements = s.storeIds.length
    ? await db.jobWorkReturn.findMany({
        where: { settlement: true, challan: { orderId: { in: s.storeIds } } },
        orderBy: { returnDate: 'desc' },
        select: { id: true, returnNumber: true, returnDate: true, cancelledAt: true, notes: true, challan: { select: { challanNumber: true } }, receivedBy: { select: { name: true } } },
      })
    : []
  return {
    order: { id: s.order.id, orderNumber: s.order.orderNumber, process: s.complete ? 'Complete outsource' : (s.order.operation?.name ?? 'Job work'), complete: s.complete },
    jobWorker: s.order.vendor,
    mo: { id: s.mo.id, moNumber: s.mo.moNumber, status: s.mo.status },
    orders: s.orders.map((o) => ({ id: o.id, orderNumber: o.orderNumber, source: o.source, status: o.status })),
    servicePo: s.orders.find((o) => o.servicePo)?.servicePo ?? null,
    pieces: f.pieces,
    slots: f.slots,
    materials: f.materials.map(({ lines: _lines, ...m }) => m),
    challans: f.challans.map((c) => ({ id: c.id, number: c.challanNumber, date: c.challanDate })),
    settlements: settlements.map((r) => ({ id: r.id, number: r.returnNumber, date: r.returnDate, challan: r.challan.challanNumber, by: r.receivedBy?.name ?? null, cancelled: !!r.cancelledAt, notes: r.notes })),
  }
}

/**
 * What one garment's material was worth, colour by colour and size by size: each material's use per piece at the
 * value it went out at. Rejected and damaged garments the job worker pays for are proposed at this (Part 5).
 */
export async function pieceValues(db: Db, orderId: string) {
  const f = await figuresOf(db, orderId)
  // Each material at what it went out at, ours and the customer's together (theirs at the value their challan carried).
  const rate = new Map<string, { value: number; qty: number }>()
  for (const m of f.materials) {
    const r = rate.get(m.itemId) ?? { value: 0, qty: 0 }
    r.value += m.sent * m.rate
    r.qty += m.sent
    rate.set(m.itemId, r)
  }
  return (moLineId: string, sizeId: string | null) =>
    round2([...rate].reduce((t, [itemId, r]) => t + f.perPieceOf(itemId, moLineId, sizeId) * (r.qty > 0 ? r.value / r.qty : 0), 0))
}

const qtyOpt = z.number({ invalid_type_error: 'Quantity has to be a number' }).min(0, 'A quantity cannot be below nothing').max(9_999_999, 'That quantity looks like a typo').optional()

export const settleSchema = z.object({
  requestId: z.string().optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  lines: z
    .array(
      z.object({
        key: z.string().min(1),
        /** Back into a store of ours, as itself. */
        returnedQty: qtyOpt,
        warehouseId: z.string().min(1).optional().nullable(),
        /** Consumed in production beyond the allowance: why. */
        consumedQty: qtyOpt,
        consumedReason: z.string().trim().max(300).optional().nullable(),
        /** Short at the job worker: why — a loss reason, or typed with who pays. */
        lostQty: qtyOpt,
        lostReasonId: z.string().min(1).optional().nullable(),
        lostReason: z.string().trim().max(300).optional().nullable(),
        lostTheyPay: z.boolean().optional(),
      }),
    )
    .max(200)
    .default([]),
})

/**
 * Settle: books what the pieces back used, and the clerk's split of what is left — returned, consumed beyond the
 * allowance, short — as settlement receipts against the challans, oldest first. Consumed and short need someone who
 * approves stock and did not send the challan, as Close by hand does; short above the limit in Settings, the right to
 * write off large job work losses.
 */
export async function settleOrder(tx: Tx, orderId: string, body: z.infer<typeof settleSchema>, user: User) {
  const head = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { moId: true } })
  if (!head?.moId) throw new AppError('That is not an order’s job work.', 404, 'NOT_FOUND')
  await lockMo(tx, head.moId)
  const first = await scopeOf(tx, orderId)
  const challanIds = (await tx.jobWorkChallan.findMany({ where: { orderId: { in: first.storeIds } }, select: { id: true } })).map((c) => c.id)
  await lockChallans(tx, challanIds)
  const f = await figuresOf(tx, orderId)
  const byKey = new Map(f.materials.map((m) => [m.key, m]))
  const asked = new Map(body.lines.map((l) => [l.key, l]))
  if (asked.size !== body.lines.length) throw new AppError('A material is there twice: settle each once.', 400, 'TWICE')

  const { check, reasons } = await namedReasons(tx, body.lines.map((l) => ((l.lostQty ?? 0) > 0 ? l.lostReasonId : null)))
  const stores = new Map(
    (
      await tx.warehouse.findMany({
        where: { id: { in: [...new Set(body.lines.filter((l) => (l.returnedQty ?? 0) > 0).map((l) => l.warehouseId).filter((x): x is string => !!x))] } },
        select: { id: true, name: true, kind: true, isActive: true },
      })
    ).map((w) => [w.id, w]),
  )

  type Plan = { m: (typeof f.materials)[number]; used: number; returned: number; warehouseId: string | null; consumed: number; consumedReason: string | null; lost: number; lostReasonId: string | null; lostPaidBy: LossPaidBy | null; lostWhy: string | null }
  const plans: Plan[] = []
  for (const l of body.lines) {
    if (!byKey.has(l.key)) throw new AppError('One of those materials did not go out on this job work. Open Settle again.', 400, 'NOT_SENT_HERE')
  }
  for (const m of f.materials) {
    const l = asked.get(m.key)
    const returned = round3(l?.returnedQty ?? 0)
    const consumed = round3(l?.consumedQty ?? 0)
    const lost = round3(l?.lostQty ?? 0)
    const total = round3(m.toBook + returned + consumed + lost)
    if (total <= EPS) continue
    const u = m.item.uom
    if (total > m.stillOut + EPS) {
      throw new AppError(
        `${m.item.name}: ${m.stillOut} ${u} is still out at ${f.scope.order.vendor.name}${m.toBook > 0 ? `, ${m.toBook} of it used in the pieces back` : ''} — you are settling ${total}. At most ${round3(m.stillOut - m.toBook)} ${u} is left to explain.`,
        400,
        'OVER_SETTLE',
      )
    }
    let warehouseId: string | null = null
    if (returned > 0) {
      const w = l?.warehouseId ? stores.get(l.warehouseId) : undefined
      if (!w) throw new AppError(`${m.item.name}: pick the store the ${returned} ${u} came back into.`, 400, 'STORE_NEEDED')
      if (!w.isActive || w.kind === 'JOB_WORK') throw new AppError(`${m.item.name}: ${w.name} is ${w.isActive ? 'a job worker’s store' : 'switched off'}. Pick a store of ours.`, 400, 'NOT_OUR_STORE')
      warehouseId = w.id
    }
    const consumedReason = l?.consumedReason?.trim() || null
    if (consumed > 0 && (consumedReason?.length ?? 0) < 5) throw new AppError(`${m.item.name}: say why ${consumed} ${u} was consumed beyond the BOM's allowance — one line is enough.`, 400, 'CONSUMED_REASON')
    let lostReasonId: string | null = null
    let lostPaidBy: LossPaidBy | null = null
    let lostWhy: string | null = null
    if (lost > 0) {
      if (l?.lostReasonId) {
        const r = check(l.lostReasonId, m.item.name, m.item.kind, 'short')
        lostReasonId = r.id
        lostPaidBy = r.paidBy
        lostWhy = r.name
      } else {
        lostWhy = l?.lostReason?.trim() || null
        if ((lostWhy?.length ?? 0) < 5) throw new AppError(`${m.item.name}: say why ${lost} ${u} is short — pick a reason, or type one.`, 400, 'SHORT_REASON')
        lostPaidBy = l?.lostTheyPay ? 'VENDOR' : 'US'
      }
    }
    plans.push({ m, used: m.toBook, returned, warehouseId, consumed, consumedReason, lost, lostReasonId, lostPaidBy, lostWhy })
  }
  if (!plans.length) {
    throw new AppError(
      f.materials.some((m) => m.leftToExplain > EPS)
        ? 'Nothing to book: say what became of what is left — returned, consumed or short.'
        : 'Nothing to settle: what is still out is all accounted for.',
      400,
      'NOTHING_TO_SETTLE',
    )
  }

  // Consumed and short write material off: someone who approves stock, not the person who sent it (Close by hand's rule).
  const writesOff = plans.some((p) => p.consumed > 0 || p.lost > 0)
  if (writesOff && !userCan(user, 'inventory', 'approve')) {
    throw new AppError('Consumed beyond the allowance and short are written off: they need someone who approves stock. Book the used and returned now, and ask them to settle the rest.', 403, 'NEEDS_APPROVAL')
  }

  // Each part spread over the challan lines still out, oldest first: used, then returned, consumed and short.
  type Out = { challanLineId: string; itemId: string; used: number; returned: number; consumed: number; lost: number; p: Plan }
  const perChallan = new Map<string, Out[]>()
  for (const p of plans) {
    const room = p.m.lines.map((x) => ({ ...x, left: x.out }))
    const outs = new Map<string, Out>()
    for (const part of ['used', 'returned', 'consumed', 'lost'] as const) {
      let need = p[part]
      for (const x of room) {
        if (need <= EPS) break
        const give = round3(Math.min(need, x.left))
        if (give <= EPS) continue
        const o = outs.get(x.id) ?? { challanLineId: x.id, itemId: p.m.itemId, used: 0, returned: 0, consumed: 0, lost: 0, p }
        o[part] = round3(o[part] + give)
        outs.set(x.id, o)
        x.left = round3(x.left - give)
        need = round3(need - give)
      }
    }
    for (const x of p.m.lines) {
      const o = outs.get(x.id)
      if (o) perChallan.set(x.challanId, [...(perChallan.get(x.challanId) ?? []), o])
    }
  }
  if (writesOff) {
    const mine = f.challans.filter((c) => perChallan.get(c.id)?.some((o) => o.consumed > 0 || o.lost > 0) && c.sentById === user.id)
    if (mine.length) throw new AppError(`You sent ${mine.map((c) => c.challanNumber).join(', ')}, so someone else who approves stock has to write off what is consumed or short on it.`, 403, 'SAME_PERSON')
  }
  // Short above the limit (a setting): only someone given "Write off large job work losses" by name.
  const lostValue = round2(plans.reduce((t, p) => t + p.lost * p.m.rate, 0))
  const limit = await getNumericPreference('jobWorkLostLimit', 25000)
  if (lostValue > limit + 0.005 && !userCan(user, 'inventory.job-work-write-off', 'approve')) {
    throw new AppError(
      `What is short is worth ₹${lostValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, above the ₹${limit.toLocaleString('en-IN')} limit in Settings → Preferences → Job work. It needs someone with "Write off large job work losses" (Settings → People → Roles).`,
      403,
      'LOST_LIMIT',
    )
  }

  const when = new Date()
  const written: Array<{ returnNumber: string; challanNumber: string }> = []
  for (const c of f.challans) {
    const outs = perChallan.get(c.id)
    if (!outs?.length) continue
    const touched = [...new Set(outs.map((o) => o.p))]
    const why = [
      `Settled on ${f.scope.mo.moNumber}`,
      ...touched.filter((p) => outs.some((o) => o.p === p && o.consumed > 0)).map((p) => `consumed beyond the allowance (${p.m.item.name}): ${p.consumedReason}`),
      ...touched.filter((p) => p.lostWhy && outs.some((o) => o.p === p && o.lost > 0)).map((p) => `short (${p.m.item.name}): ${p.lostWhy}`),
      body.notes?.trim() || null,
    ]
      .filter(Boolean)
      .join(' · ')
    const r = await createJobWorkReturn(
      tx,
      {
        challanId: c.id,
        returnDate: when,
        settlement: true,
        notes: why.slice(0, 1000),
        lines: outs.map((o) => ({
          challanLineId: o.challanLineId,
          consumedQty: round3(o.used + o.returned + o.consumed + o.lost),
          itemId: o.itemId,
          receivedQty: 0,
          usedQty: o.used,
          unworkedQty: o.returned,
          wastedQty: o.consumed,
          actualUseReason: o.consumed > 0 ? o.p.consumedReason : null,
          excessLossQty: 0,
          lostQty: o.lost,
          lostReasonId: o.lost > 0 ? o.p.lostReasonId : null,
          lostPaidBy: o.lost > 0 ? o.p.lostPaidBy : null,
          damagedQty: 0,
          rejectedQty: 0,
          warehouseId: o.returned > 0 ? o.p.warehouseId! : c.fromWarehouseId,
          notes: o.lost > 0 && !o.p.lostReasonId ? `Short: ${o.p.lostWhy}${o.p.lostPaidBy === 'VENDOR' ? ' (the job worker pays)' : ''}`.slice(0, 300) : null,
        })),
      },
      user.id,
    )
    written.push({ returnNumber: r.returnNumber, challanNumber: c.challanNumber })
  }
  // A lump-sum order charges once, when nothing is out and nothing waits for inspection.
  const { chargeLumpSumIfDone } = await import('./settle.service')
  for (const id of f.scope.storeIds) await chargeLumpSumIfDone(tx, id)
  const total = (k: 'used' | 'returned' | 'consumed' | 'lost') => plans.map((p) => ({ name: p.m.item.name, uom: p.m.item.uom, qty: p[k] })).filter((x) => x.qty > 0)
  return {
    moId: f.scope.mo.id,
    moNumber: f.scope.mo.moNumber,
    orderNumber: f.scope.order.orderNumber,
    jobWorker: f.scope.order.vendor.name,
    written,
    used: total('used'),
    returned: total('returned'),
    consumed: total('consumed'),
    lost: total('lost'),
    lostValue,
    theyPay: plans.some((p) => p.lost > 0 && p.lostPaidBy === 'VENDOR'),
    reasons: [...reasons.values()].map((r) => r.name),
  }
}
