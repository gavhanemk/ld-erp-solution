import type { Prisma, PrismaClient } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'

/**
 * The customer's material on one manufacturing order (job work design Part 5) — also on an MO made with no sales
 * order — item by item:
 *
 *   issued to our floor (less floor returns) · sent to job workers · used there in the pieces back · returned from
 *   them · consumed beyond the allowance · short there, with why · still at job workers · returned to the customer
 *
 * Receipts are against the sales order, not the MO: they are shown beside it, for the whole order, when it has one.
 */

type Db = PrismaClient | Prisma.TransactionClient
const round3 = (n: number) => Math.round(n * 1000) / 1000

export async function moCustomerMaterial(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: { id: true, moNumber: true, isJobWork: true, soId: true, customerId: true, customer: { select: { id: true, name: true } }, so: { select: { soNumber: true, customer: { select: { id: true, name: true } } } } },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const customer = mo.so?.customer ?? mo.customer
  if (!customer) return { mo: { id: mo.id, moNumber: mo.moNumber }, customer: null, so: null, rows: [] }
  const theirs = { ownership: 'CUSTOMER_OWNED' as const, ownerCustomerId: customer.id }
  const item = { select: { id: true, code: true, name: true, designNo: true, color: true, uom: { select: { symbol: true } } } }
  const [issued, sent, back, received, mos] = await Promise.all([
    db.materialRequisitionLine.findMany({ where: { mr: { moId }, ...theirs }, select: { itemId: true, issuedQty: true, returnedQty: true, item } }),
    db.jobWorkChallanLine.findMany({
      where: {
        ...theirs,
        reworkRound: 0,
        challan: { cancelledAt: null, status: { notIn: ['PENDING_APPROVAL', 'CANCELLED'] }, purpose: 'FRESH', fromJobWorkerId: null, OR: [{ moId }, { order: { moId } }] },
      },
      select: {
        itemId: true,
        qty: true,
        item,
        challan: { select: { challanNumber: true, jobWorker: { select: { name: true } } } },
        returnLines: {
          where: { jobWorkReturn: { cancelledAt: null } },
          select: {
            itemId: true,
            consumedQty: true,
            receivedQty: true,
            unworkedQty: true,
            usedQty: true,
            wastedQty: true,
            lostQty: true,
            damagedQty: true,
            notes: true,
            actualUseReason: true,
            lostReason: { select: { name: true } },
            damagedReason: { select: { name: true } },
            jobWorkReturn: { select: { returnNumber: true } },
          },
        },
      },
    }),
    db.customerMaterialReturnLine.findMany({ where: { return: { cancelledAt: null, moId } }, select: { itemId: true, qty: true, item, return: { select: { returnNumber: true } } } }),
    mo.soId ? db.customerGRNLine.findMany({ where: { grn: { soId: mo.soId, status: 'POSTED' } }, select: { itemId: true, receivedQty: true, item } }) : Promise.resolve([]),
    mo.soId ? db.manufacturingOrder.count({ where: { soId: mo.soId } }) : Promise.resolve(0),
  ])

  type Row = {
    itemId: string
    item: { code: string; name: string; uom: string }
    receivedForOrder: number
    issuedToFloor: number
    sentToJobWorkers: number
    usedThere: number
    returnedFromThem: number
    consumedBeyond: number
    shortThere: number
    stillThere: number
    returnedToCustomer: number
    why: string[]
  }
  const rows = new Map<string, Row>()
  const at = (i: { id: string; code: string; name: string; designNo: string | null; color: string | null; uom: { symbol: string } | null }) => {
    const r =
      rows.get(i.id) ??
      ({
        itemId: i.id,
        item: { code: i.code, name: [i.name, [i.designNo, i.color].filter(Boolean).join(' ')].filter(Boolean).join(' — '), uom: i.uom?.symbol ?? '' },
        receivedForOrder: 0,
        issuedToFloor: 0,
        sentToJobWorkers: 0,
        usedThere: 0,
        returnedFromThem: 0,
        consumedBeyond: 0,
        shortThere: 0,
        stillThere: 0,
        returnedToCustomer: 0,
        why: [],
      } as Row)
    rows.set(i.id, r)
    return r
  }
  for (const l of received) at(l.item).receivedForOrder += Number(l.receivedQty)
  for (const l of issued) at(l.item).issuedToFloor += Number(l.issuedQty) - Number(l.returnedQty)
  for (const l of sent) {
    const r = at(l.item)
    r.sentToJobWorkers += Number(l.qty)
    let settled = 0
    for (const x of l.returnLines) {
      settled += Number(x.consumedQty)
      r.usedThere += Number(x.usedQty)
      r.returnedFromThem += Number(x.unworkedQty) + (x.itemId === l.itemId ? Number(x.receivedQty) : 0)
      r.consumedBeyond += Number(x.wastedQty)
      r.shortThere += Number(x.lostQty) + Number(x.damagedQty)
      if (Number(x.wastedQty) > 0 && x.actualUseReason) r.why.push(`${x.jobWorkReturn.returnNumber}: ${round3(Number(x.wastedQty))} ${r.item.uom} consumed — ${x.actualUseReason}`)
      if (Number(x.lostQty) > 0) r.why.push(`${x.jobWorkReturn.returnNumber}: ${round3(Number(x.lostQty))} ${r.item.uom} short at ${l.challan.jobWorker.name} — ${x.lostReason?.name ?? x.notes ?? 'no reason given'}`)
      if (Number(x.damagedQty) > 0) r.why.push(`${x.jobWorkReturn.returnNumber}: ${round3(Number(x.damagedQty))} ${r.item.uom} damaged at ${l.challan.jobWorker.name}${x.damagedReason ? ` — ${x.damagedReason.name}` : ''}`)
    }
    r.stillThere += Math.max(0, Number(l.qty) - settled)
  }
  for (const l of back) at(l.item).returnedToCustomer += Number(l.qty)
  return {
    mo: { id: mo.id, moNumber: mo.moNumber },
    customer,
    so: mo.soId ? { id: mo.soId, soNumber: mo.so?.soNumber ?? '', manufacturingOrders: mos } : null,
    rows: [...rows.values()]
      .map((r) => ({
        ...r,
        receivedForOrder: round3(r.receivedForOrder),
        issuedToFloor: round3(r.issuedToFloor),
        sentToJobWorkers: round3(r.sentToJobWorkers),
        usedThere: round3(r.usedThere),
        returnedFromThem: round3(r.returnedFromThem),
        consumedBeyond: round3(r.consumedBeyond),
        shortThere: round3(r.shortThere),
        stillThere: round3(r.stillThere),
        returnedToCustomer: round3(r.returnedToCustomer),
      }))
      .sort((a, b) => a.item.name.localeCompare(b.item.name)),
  }
}
