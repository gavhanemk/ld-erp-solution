import type { Prisma, PrismaClient } from '@prisma/client'
import { lineFigures, type FigureChallan, type FigureReceipt, type LineFigures } from './figures'

/**
 * R17 from the database (docs/15 §17): the facts of each store challan line —
 * what went, what its receipts settled, what was sent on from it — and of each
 * receipt line, with its inspection and charges, gathered once and handed to
 * `lineFigures`. The reports and the figures route read from here, so a report
 * never counts a line its own way.
 */

type Db = PrismaClient | Prisma.TransactionClient

const LIVE_CHALLAN = { status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] as Array<'CANCELLED' | 'PENDING_APPROVAL'> } }

/** The challan lines asked for, each with its figures alone (one challan line). */
export async function challanLineFigures(db: Db, where: Prisma.JobWorkChallanLineWhereInput, now = new Date()) {
  const lines = await db.jobWorkChallanLine.findMany({
    where: { AND: [where, { challan: LIVE_CHALLAN }] },
    select: {
      id: true,
      qty: true,
      gstReturnBy: true,
      orderLineId: true,
      itemId: true,
      orderLine: { select: { yieldPerInput: true } },
      challan: { select: { id: true, challanDate: true, reworkOfReturnId: true } },
      sentOnward: { where: { line: { challan: LIVE_CHALLAN } }, select: { qty: true } },
      returnLines: {
        where: { jobWorkReturn: { cancelledAt: null } },
        select: {
          id: true,
          itemId: true,
          theirQty: true,
          consumedQty: true,
          receivedQty: true,
          rejectedQty: true,
          wastedQty: true,
          unworkedQty: true,
          damagedQty: true,
          lostQty: true,
          inspectionStatus: true,
          inspectionLines: { where: { inspection: { cancelledAt: null } }, select: { passedQty: true, reworkQty: true, rejectedQty: true, damagedQty: true, bGradeQty: true } },
          charges: { select: { pieces: true, qty: true, waived: true, billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { qty: true } } } },
        },
      },
    },
  })
  return lines.map((l) => {
    const challan: FigureChallan = {
      qty: Number(l.qty),
      challanDate: l.challan.challanDate,
      gstReturnBy: l.gstReturnBy,
      consumed: l.returnLines.reduce((t, r) => t + Number(r.consumedQty), 0),
      sentOnward: l.sentOnward.reduce((t, s) => t + Number(s.qty), 0),
      rework: !!l.challan.reworkOfReturnId,
    }
    const receipts: FigureReceipt[] = l.returnLines.map((r) => ({
      received: Number(r.receivedQty),
      rejectedAtReceipt: Number(r.rejectedQty),
      processLoss: Number(r.wastedQty),
      unworked: Number(r.unworkedQty),
      damagedNotReturned: Number(r.damagedQty),
      lost: Number(r.lostQty),
      consumed: Number(r.consumedQty),
      yieldPerInput: Number(l.orderLine?.yieldPerInput ?? 1) || 1,
      sameItem: r.itemId === l.itemId,
      theirQty: r.theirQty == null ? null : Number(r.theirQty),
      inspection: r.inspectionLines.length
        ? {
            passed: r.inspectionLines.reduce((t, x) => t + Number(x.passedQty), 0),
            rework: r.inspectionLines.reduce((t, x) => t + Number(x.reworkQty), 0),
            rejected: r.inspectionLines.reduce((t, x) => t + Number(x.rejectedQty), 0),
            damaged: r.inspectionLines.reduce((t, x) => t + Number(x.damagedQty), 0),
            bGrade: r.inspectionLines.reduce((t, x) => t + Number(x.bGradeQty), 0),
          }
        : null,
      waiting: r.inspectionStatus === 'TO_INSPECT',
    }))
    const charges = l.returnLines.flatMap((r) => r.charges.map((c) => ({ qty: Number(c.pieces), billed: billedPieces(c), waived: c.waived })))
    return { id: l.id, orderLineId: l.orderLineId, challanId: l.challan.id, challan, receipts, charges, figures: lineFigures({ challans: [challan], receipts, charges, now }) }
  })
}

/** Billed, in pieces: the bills' quantity in the charge's basis, turned back to pieces. */
function billedPieces(c: { pieces: Prisma.Decimal; qty: Prisma.Decimal; billings: Array<{ qty: Prisma.Decimal }> }) {
  const qty = Number(c.qty)
  const billed = c.billings.reduce((t, b) => t + Number(b.qty), 0)
  return qty > 0 ? (billed / qty) * Number(c.pieces) : 0
}

/** Each order line of the orders asked for, with its figures across all its challan lines. */
export async function orderLineFigures(db: Db, orderIds: string[], now = new Date()) {
  if (!orderIds.length) return new Map<string, LineFigures>()
  const byLine = await challanLineFigures(db, { orderLine: { orderId: { in: orderIds } } }, now)
  // An order line's charges: those on its receipts above, and any made on it without one (a lump sum's carrier rows).
  const out = new Map<string, LineFigures>()
  const lineIds = [...new Set(byLine.map((l) => l.orderLineId).filter((x): x is string => !!x))]
  for (const id of lineIds) {
    const mine = byLine.filter((l) => l.orderLineId === id)
    out.set(id, lineFigures({ challans: mine.map((m) => m.challan), receipts: mine.flatMap((m) => m.receipts), charges: mine.flatMap((m) => m.charges), now }))
  }
  return out
}

/**
 * A Production Floor order's figures (R17 in pieces): the floor's orders have no
 * lines, so the order is the line. Sent is fresh and rework out; pending is what
 * the unit holds now on the floor's ledger; received is what came back passed or
 * failed; billable and billed from its charges.
 */
export async function floorOrderFigures(db: Db, where: Prisma.JobWorkOrderWhereInput, now = new Date()) {
  const orders = await db.jobWorkOrder.findMany({
    where: { AND: [where, { source: 'FLOOR', stepId: { not: null } }] },
    select: {
      id: true,
      stepId: true,
      vendorId: true,
      transfers: { where: { cancelledAt: null }, orderBy: { dispatchDate: 'asc' }, select: { dispatchDate: true } },
      wipEvents: {
        where: { type: { in: ['DISPATCH', 'VENDOR_RETURN'] }, reversedAt: null },
        select: { type: true, entries: { select: { bucket: true, qty: true, vendorId: true } } },
      },
      charges: { select: { pieces: true, qty: true, waived: true, billings: { where: { purchaseInvoice: { status: { not: 'CANCELLED' } } }, select: { qty: true } } } },
    },
  })
  const held = orders.length
    ? await db.wipEntry.groupBy({
        by: ['stepId', 'vendorId'],
        where: { stepId: { in: orders.map((o) => o.stepId!) }, vendorId: { in: orders.map((o) => o.vendorId) } },
        _sum: { qty: true },
      })
    : []
  const out = new Map<string, LineFigures>()
  for (const o of orders) {
    const entries = o.wipEvents.flatMap((e) => e.entries.map((x) => ({ ...x, type: e.type })))
    const pos = (type: string, bucket: string, vendor: boolean) =>
      entries.filter((x) => x.type === type && x.bucket === bucket && (vendor ? !!x.vendorId : !x.vendorId) && x.qty > 0).reduce((t, x) => t + x.qty, 0)
    const fresh = pos('DISPATCH', 'WIP', true)
    const rework = pos('DISPATCH', 'REWORK', true)
    const pending = Math.max(0, Number(held.find((h) => h.stepId === o.stepId && h.vendorId === o.vendorId)?._sum.qty ?? 0))
    const first = o.transfers[0]?.dispatchDate ?? null
    const passed = pos('VENDOR_RETURN', 'DONE', false)
    const rejected = pos('VENDOR_RETURN', 'REJECTED', false)
    const damaged = pos('VENDOR_RETURN', 'DAMAGED', false)
    const charges = o.charges.map((c) => ({ qty: Number(c.pieces), billed: billedPieces(c), waived: c.waived }))
    const f = lineFigures({ challans: [], receipts: [], charges, now })
    const returnBy = first ? new Date(new Date(first).setFullYear(new Date(first).getFullYear() + 1)) : null
    out.set(o.id, {
      ...f,
      sent: fresh + rework,
      sentFirst: fresh,
      sentRework: rework,
      settled: fresh + rework - pending,
      pending,
      // The floor's units come back passed, failed or damaged-or-lost, per bundle: what came back was worked on.
      used: passed + rejected,
      damagedThere: damaged,
      received: passed + rejected,
      cameBack: passed + rejected,
      passed,
      reworkOut: rework,
      rejected,
      sentAddsUp: Math.abs(fresh + rework - (passed + rejected + damaged + pending)) < 0.0015,
      backAddsUp: true,
      daysOut: pending > 0 && first ? Math.max(0, Math.floor((now.getTime() - first.getTime()) / 86_400_000)) : null,
      returnBy: pending > 0 ? returnBy : null,
    })
  }
  return out
}
