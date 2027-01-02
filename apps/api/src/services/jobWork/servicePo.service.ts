import type { Prisma } from '@prisma/client'
import { getPreference } from '../../lib/preferences'
import { nextPurchaseOrderNumber } from '../../lib/numberSeries'
import { lockRow } from '../../lib/lockRow'
import { priceOrder, purchaseSplit, purchaseTaxContext, supplierBillingAddress } from '../../routes/purchase.routes'

/**
 * The Service Purchase Order behind an order's job work (job work design Part 5, decision 15: "do as per standard
 * flow, Service Purchase Order is also standard"). Made with the MO's job work order — the process as the service,
 * the order's pieces at its rate — with no step for the clerk: one record pair, made together and linked. The store's
 * order for the process's materials and the floor's order for its pieces (Part 6) share it, as they are one piece of
 * work for one job worker. Purchase sees it under Service Purchase Orders like any other; it is sent when the store
 * approves the Job Work Out request (the job worker is given the work then). The job worker's bill is booked against
 * it from Job Work Out's Book bill (bill.service), never from the Expenses screen (purchase.routes refuses it there).
 */

type Tx = Prisma.TransactionClient

const round2 = (n: number) => Math.round(n * 100) / 100

/** An order of an MO's job work: its scope, MO, process, job worker and terms. */
async function orderOf(tx: Tx, orderId: string) {
  return tx.jobWorkOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNumber: true,
      source: true,
      status: true,
      moScope: true,
      moId: true,
      stepId: true,
      vendorId: true,
      operationId: true,
      rate: true,
      rateBasis: true,
      plannedQty: true,
      servicePoId: true,
      step: { select: { operationId: true } },
      operation: { select: { id: true, name: true, jobWorkSac: true, jobWorkExpenseItemId: true } },
      mo: { select: { id: true, moNumber: true, totalPlannedQty: true, so: { select: { soNumber: true } } } },
      outputs: { select: { qty: true } },
    },
  })
}
type OrderRead = NonNullable<Awaited<ReturnType<typeof orderOf>>>

/** The process an order is for: its own, else its MO step's (a floor order). */
const processOf = (o: OrderRead) => o.operationId ?? o.step?.operationId ?? null

/**
 * The orders that are one piece of work with this one: the same MO, process and job worker — the store's order for
 * the materials (scope PROCESS, or the complete outsource) and the floor's orders for the pieces at that process.
 */
async function siblingsOf(tx: Tx, o: OrderRead) {
  if (!o.moId) return []
  const op = processOf(o)
  const all = await tx.jobWorkOrder.findMany({
    where: { moId: o.moId, vendorId: o.vendorId, status: { not: 'CANCELLED' }, id: { not: o.id } },
    select: { id: true, source: true, moScope: true, operationId: true, servicePoId: true, step: { select: { operationId: true } } },
  })
  if (o.moScope === 'COMPLETE') return all.filter((s) => s.moScope === 'COMPLETE')
  return all.filter((s) => s.moScope !== 'COMPLETE' && (s.operationId ?? s.step?.operationId ?? null) === op && (s.source === 'FLOOR' || s.moScope === 'PROCESS'))
}

/** Whether this order is an MO's job work, which a Service Purchase Order backs. */
const isOrdersJobWork = (o: OrderRead) => !!o.moId && (!!o.moScope || o.source === 'FLOOR')

/**
 * The order's Service Purchase Order: its own, a sibling's, or a new draft. Returns null — and makes none — when it is
 * not an MO's job work, or the Job Work Charges head or the process's SAC is not set yet: the bill asks for those
 * itself (bill.service), and this is called again when it is booked.
 */
export async function ensureServicePo(tx: Tx, orderId: string, userId: string) {
  const o = await orderOf(tx, orderId)
  // The hub's own store order (no MO request behind it) has one too, now that it is confirmed first (Part A).
  const hub = !!o && o.source === 'STORE' && !o.moScope
  if (!o || (!hub && (!isOrdersJobWork(o) || !o.mo))) return null
  if (o.servicePoId) return o.servicePoId
  // One at a time per MO: two first sends of one order at once would each make their own.
  await lockRow(tx, o.mo ? 'manufacturingOrder' : 'jobWorkOrder', o.mo ? o.mo.id : o.id)
  const again = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { servicePoId: true } })
  if (again?.servicePoId) return again.servicePoId
  const shared = (await siblingsOf(tx, o)).find((s) => s.servicePoId)?.servicePoId ?? null
  if (shared) {
    await tx.jobWorkOrder.update({ where: { id: o.id }, data: { servicePoId: shared } })
    return shared
  }

  const op = processOf(o)
  const process = op ? await tx.operation.findUnique({ where: { id: op }, select: { name: true, jobWorkSac: true, jobWorkExpenseItemId: true } }) : null
  const headId = process?.jobWorkExpenseItemId ?? (String((await getPreference('jobWorkChargesHeadId', '')) ?? '').trim() || null)
  if (!headId) return null
  const sac = process?.jobWorkSac?.trim() || '9988'
  const code = await tx.hsnCode.findFirst({ where: { code: sac, isActive: true }, select: { gstRate: true } })
  if (!code) return null

  const tax = await purchaseTaxContext(tx, o.vendorId)
  // What comes back: the MO's pieces, else what must come back (pieces, or a fabric process's metres).
  const back = Math.round(o.outputs.reduce((t, x) => t + Number(x.qty), 0) * 1000) / 1000
  const pieces = hub ? back || o.plannedQty || 1 : o.mo!.totalPlannedQty || o.plannedQty || 1
  const unit = hub && o.rateBasis === 'PER_METRE' ? 'metres' : 'pieces'
  const rate = o.rate != null && (o.rateBasis === 'PER_PIECE' || (hub && o.rateBasis === 'PER_METRE')) ? Number(o.rate) : 0
  const forWhat = o.mo ? o.mo.moNumber : o.orderNumber
  const gstRate = tax.supplierIsUnregistered ? 0 : Number(code.gstRate)
  const work = o.moScope === 'COMPLETE' ? 'Complete outsource' : (process?.name ?? 'Job work')
  const lines = [{ itemId: headId, qty: pieces, unitRate: rate, discount: 0, gstRate }]
  const priced = priceOrder(lines as Parameters<typeof priceOrder>[0], 0, purchaseSplit(tax))
  const poNumber = await nextPurchaseOrderNumber(tx, new Date())
  const po = await tx.purchaseOrder.create({
    data: {
      poNumber,
      supplierId: o.vendorId,
      poType: 'NONE',
      isService: true,
      poDate: new Date(),
      supplierAddress: await supplierBillingAddress(tx, o.vendorId, null),
      reference: o.mo ? `${o.mo.moNumber}${o.mo.so ? ` · ${o.mo.so.soNumber}` : ''} · ${o.orderNumber}` : o.orderNumber,
      remark: `Made with job work order ${o.orderNumber}. Book the job worker's bill from Inventory → Job Work Out → Settle & bills.`,
      placeOfSupplyCode: tax.placeOfSupply,
      subtotal: priced.subtotal,
      discountAmount: priced.discount,
      taxableAmount: priced.taxable,
      cgst: priced.cgst,
      sgst: priced.sgst,
      igst: priced.igst,
      roundOff: priced.roundOff,
      otherCharges: priced.otherCharges,
      totalAmount: priced.total,
      notes: `${work} for ${forWhat}: ${pieces.toLocaleString('en-IN')} ${unit}${rate > 0 ? ` at ₹${rate} a ${unit === 'metres' ? 'metre' : 'piece'}` : ' (rate to be set on the job work order)'}.`,
      createdById: userId,
      lines: {
        create: [
          {
            itemId: headId,
            description: (o.mo ? `${work} — ${o.mo.moNumber} (${o.orderNumber})` : `${work} — ${o.orderNumber}`).slice(0, 300),
            hsnCode: sac,
            qty: pieces,
            unitRate: rate,
            discount: 0,
            gstRate,
            amount: round2(priced.lineTotals[0]),
            pendingQty: pieces,
            sortOrder: 0,
          },
        ],
      },
    },
    select: { id: true },
  })
  await tx.jobWorkOrder.update({ where: { id: o.id }, data: { servicePoId: po.id } })
  return po.id
}

/** The job worker is given the work (the store approved the request): the Service Purchase Order goes out as sent. */
export async function sendServicePo(tx: Tx, orderId: string) {
  const o = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { servicePoId: true } })
  if (!o?.servicePoId) return
  await tx.purchaseOrder.updateMany({ where: { id: o.servicePoId, status: 'DRAFT', deletedAt: null }, data: { status: 'SENT', sentAt: new Date() } })
}

/** Prices a Service Purchase Order again from its one line, after its quantity or rate moved. */
async function reprice(tx: Tx, poId: string, line: { id: string; itemId: string; qty: number; unitRate: number; gstRate: number }, supplierId: string) {
  const tax = await purchaseTaxContext(tx, supplierId)
  const priced = priceOrder([{ itemId: line.itemId, qty: line.qty, unitRate: line.unitRate, discount: 0, gstRate: line.gstRate }] as Parameters<typeof priceOrder>[0], 0, purchaseSplit(tax))
  await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { qty: line.qty, unitRate: line.unitRate, amount: round2(priced.lineTotals[0]) } })
  await tx.purchaseOrder.update({
    where: { id: poId },
    data: { subtotal: priced.subtotal, taxableAmount: priced.taxable, cgst: priced.cgst, sgst: priced.sgst, igst: priced.igst, roundOff: priced.roundOff, totalAmount: priced.total },
  })
}

/**
 * The Service Purchase Order line a job worker's bill line for this order goes on, made room for: the order's pieces
 * are what was ordered, and pieces back within the allowance above them are billed too, so the line grows to fit
 * (no step for the clerk). A rate set on the order after the Service Purchase Order was made is carried onto it while
 * nothing is billed. Null when no Service Purchase Order can be made yet, or the order is not charged by the piece.
 */
export async function servicePoLineFor(tx: Tx, orderId: string, billing: number, userId: string) {
  const poId = await ensureServicePo(tx, orderId, userId)
  if (!poId) return null
  const o = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId }, select: { rate: true, rateBasis: true } })
  if (o.rateBasis !== 'PER_PIECE') return null
  await lockRow(tx, 'purchaseOrder', poId)
  const po = await tx.purchaseOrder.findUniqueOrThrow({
    where: { id: poId },
    select: { id: true, supplierId: true, status: true, deletedAt: true, lines: { orderBy: { sortOrder: 'asc' }, take: 1, select: { id: true, itemId: true, qty: true, unitRate: true, gstRate: true } } },
  })
  const line = po.lines[0]
  if (!line || po.deletedAt || po.status === 'CANCELLED') return null
  // Billing is the job worker being paid for work given: a draft goes out as sent first.
  if (po.status === 'DRAFT') await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: 'SENT', sentAt: new Date() } })
  const billed = Number(
    (await tx.purchaseInvoiceLine.aggregate({ where: { poLineId: line.id, bill: { status: { not: 'CANCELLED' } } }, _sum: { qty: true } }))._sum.qty ?? 0,
  )
  const need = Math.round((billed + billing) * 1000) / 1000
  const rate = o.rate != null ? Number(o.rate) : Number(line.unitRate)
  const qty = Math.max(Number(line.qty), need)
  if (qty !== Number(line.qty) || (billed === 0 && rate !== Number(line.unitRate))) {
    await reprice(tx, po.id, { id: line.id, itemId: line.itemId, qty, unitRate: billed === 0 ? rate : Number(line.unitRate), gstRate: Number(line.gstRate) }, po.supplierId)
    await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { pendingQty: Math.max(0, qty - billed) } })
  }
  return { poId: po.id, poLineId: line.id }
}
