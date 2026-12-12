import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { lockRowNoKey } from '../lib/lockRow'
import { ITEM_SHADE } from '../lib/fabric'
import { syncOrderFromReceipts } from './purchaseOrderSync.service'

/**
 * The POs a goods receipt is booked against — one from Receive goods, or the
 * ones ticked in Book GRN (owner, 11 Dec 2026) — loaded, locked and checked
 * before anything is written.
 */

/** At most this many POs on one receipt (design §6). */
export const MAX_RECEIPT_ORDERS = 20

const orderInclude = {
  lines: { include: { item: { select: { name: true, ...ITEM_SHADE } } } },
  deliveryWarehouse: { select: { id: true, name: true, address: true } },
} satisfies Prisma.PurchaseOrderInclude

export type ReceiptOrder = Prisma.PurchaseOrderGetPayload<{ include: typeof orderInclude }>
export type ReceiptPoLine = ReceiptOrder['lines'][number]

const byNumber = (a: { poNumber: string }, b: { poNumber: string }) => a.poNumber.localeCompare(b.poNumber, 'en', { numeric: true })
/** IGST, or CGST + SGST, as the PO itself settled it; none when it carries no tax. */
const gstTypeOf = (po: { igst: Prisma.Decimal | number; cgst: Prisma.Decimal | number }) =>
  Number(po.igst) > 0 ? 'IGST' : Number(po.cgst) > 0 ? 'CGST_SGST' : null

/**
 * Loads the receipt's POs and checks they may be received together.
 *
 * Locks first — the supplier, then each PO, in id order — so two receipts for
 * the same supplier are checked one after the other: the challan rule and the
 * POs' pending quantities are then read after the other has saved.
 *
 * `lines` are only read for which PO lines they are on and how much each brings.
 */
export async function loadReceiptOrders(
  tx: Prisma.TransactionClient,
  args: {
    poId?: string | null
    poIds?: string[] | null
    lines: Array<{ poLineId: string; receivedQty: number }>
    /** Correcting a receipt already booked: its POs are fixed, and only a deleted or cancelled one stops it. */
    correcting?: boolean
  },
): Promise<{ orders: ReceiptOrder[]; poLines: Map<string, ReceiptPoLine & { poNumber: string }>; supplierId: string; singlePoId: string | null }> {
  const ids = [...new Set(args.poIds?.length ? args.poIds : args.poId ? [args.poId] : [])]
  if (!ids.length) throw new AppError('Pick the purchase order these goods came against', 400, 'NO_PO')
  if (ids.length > MAX_RECEIPT_ORDERS) {
    throw new AppError(`One GRN holds at most ${MAX_RECEIPT_ORDERS} POs.`, 400, 'PO_TOO_MANY')
  }

  const heads = await tx.purchaseOrder.findMany({ where: { id: { in: ids } }, select: { id: true, supplierId: true } })
  for (const supplierId of [...new Set(heads.map((h) => h.supplierId))].sort()) await lockRowNoKey(tx, 'supplier', supplierId)
  for (const id of [...ids].sort()) await lockRowNoKey(tx, 'purchaseOrder', id)

  const orders = (await tx.purchaseOrder.findMany({ where: { id: { in: ids } }, include: orderInclude })).sort(byNumber)
  if (orders.length !== ids.length || orders.some((o) => o.deletedAt)) {
    if (args.correcting) throw new AppError('The purchase order this receipt is against no longer exists', 404, 'NOT_FOUND')
    throw new AppError(ids.length > 1 ? 'One of those purchase orders does not exist' : 'That purchase order does not exist', 404, 'NOT_FOUND')
  }

  for (const po of args.correcting ? [] : orders) {
    if (po.isService) {
      throw new AppError(`${po.poNumber} is a service order. A service is not received at the gate — bill it from Expenses.`, 400, 'PO_IS_SERVICE')
    }
    if (po.status === 'DRAFT') {
      throw new AppError(`${po.poNumber} has not been sent to the supplier yet. Send it first, then receive against it.`, 400, 'PO_NOT_SENT')
    }
    if (po.status === 'CANCELLED') {
      throw new AppError(`${po.poNumber} was cancelled, so nothing can be received against it.`, 400, 'PO_CANCELLED')
    }
    if (po.status === 'COMPLETED') {
      throw new AppError(
        `${po.poNumber} is complete — everything on it has either been received or closed short. Reopen a line first if more is expected.`,
        400,
        'PO_DONE',
      )
    }
  }

  const gone = args.correcting ? orders.find((o) => o.status === 'CANCELLED') : undefined
  if (gone) {
    throw new AppError(`${gone.poNumber} was cancelled — this receipt can no longer be corrected against it.`, 400, 'PO_CANCELLED')
  }

  if (new Set(orders.map((o) => o.supplierId)).size > 1) {
    throw new AppError('These POs are from different suppliers. One GRN holds one supplier\'s goods — book each supplier\'s challan on its own GRN.', 400, 'PO_MIXED_SUPPLIERS')
  }
  if (new Set(orders.map(gstTypeOf).filter(Boolean)).size > 1) {
    throw new AppError(
      `These POs are taxed differently — ${orders.filter((o) => gstTypeOf(o) === 'IGST').map((o) => o.poNumber).join(', ')} with IGST, the others with CGST + SGST. Book them on separate GRNs.`,
      400,
      'PO_MIXED_GST',
    )
  }

  // Each line carries its PO's number, so a refusal about a line names the PO it is on.
  const poLines = new Map<string, ReceiptPoLine & { poNumber: string }>()
  for (const o of orders) for (const l of o.lines) poLines.set(l.id, { ...l, poNumber: o.poNumber })

  // A ticked PO that brings nothing is a slip: untick it, or the quantity was forgotten.
  if (orders.length > 1) {
    const brought = new Map<string, number>()
    for (const l of args.lines) {
      const line = poLines.get(l.poLineId)
      if (line) brought.set(line.poId, (brought.get(line.poId) ?? 0) + Number(l.receivedQty || 0))
    }
    const idle = orders.find((o) => !((brought.get(o.id) ?? 0) > 0))
    if (idle) throw new AppError(`${idle.poNumber} has nothing received — untick it or enter a quantity.`, 400, 'PO_NOTHING_RECEIVED')
  }

  return { orders, poLines, supplierId: orders[0].supplierId, singlePoId: orders.length === 1 ? orders[0].id : null }
}

/** The POs a booked receipt is against: its own PO, and the PO of every line (a Book GRN receipt has several). */
export async function receiptOrderIds(
  tx: Prisma.TransactionClient,
  grn: { poId: string | null; lines: Array<{ poLineId: string | null }> },
): Promise<string[]> {
  const lineIds = [...new Set(grn.lines.map((l) => l.poLineId).filter((id): id is string => !!id))]
  const rows = lineIds.length ? await tx.purchaseOrderLine.findMany({ where: { id: { in: lineIds } }, select: { poId: true } }) : []
  // single PO only: the receipt's own PO joins its lines' POs, so no PO is missed
  return [...new Set([...(grn.poId ? [grn.poId] : []), ...rows.map((r) => r.poId)])]
}

/** A challan number as compared: capitals and spaces ignored ("ch 1872" = "CH1872"). */
export const challanKey = (no: string) => no.toLowerCase().replace(/\s+/g, '')

/** 11-12-2026, the receipt's day in India. */
const ddmmyyyy = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10).split('-').reverse().join('-')

/** The live receipt of this supplier that already has this challan, if any. */
export async function findChallanBooking(
  tx: Prisma.TransactionClient,
  args: { supplierId: string; challanNo?: string | null; exceptGrnId?: string | null },
): Promise<{ id: string; grnNumber: string; grnDate: Date; challanNo: string } | null> {
  const key = args.challanNo ? challanKey(args.challanNo) : ''
  if (!key) return null
  const rows = await tx.$queryRaw<Array<{ id: string; grnNumber: string; grnDate: Date; challanNo: string }>>`
    SELECT id, "grnNumber", "grnDate", "challanNo" FROM ld_erp.grn
    WHERE "supplierId" = ${args.supplierId}
      AND status <> 'CANCELLED'
      AND "challanNo" IS NOT NULL
      AND lower(regexp_replace("challanNo", '\\s+', '', 'g')) = ${key}
      AND id <> ${args.exceptGrnId ?? ''}
    ORDER BY "grnDate", "createdAt"
    LIMIT 1`
  return rows[0] ?? null
}

/**
 * One delivery challan = one GRN (owner, 11 Dec 2026). A new receipt whose
 * challan this supplier has already booked on a live receipt is refused,
 * naming it — the same delivery booked twice doubles the stock and lets it be
 * billed again. A cancelled receipt frees its challan; a correction keeps its own.
 */
export async function assertChallanFree(
  tx: Prisma.TransactionClient,
  args: { supplierId: string; challanNo?: string | null; exceptGrnId?: string | null },
): Promise<void> {
  const booked = await findChallanBooking(tx, args)
  if (!booked) return
  throw new AppError(
    `Challan ${booked.challanNo} from this supplier is already booked on ${booked.grnNumber} (${ddmmyyyy(booked.grnDate)}). ` +
      `One challan is booked on one GRN — if it covers more POs, cancel ${booked.grnNumber} (while unbilled) and book the whole challan with Book GRN.`,
    409,
    'CHALLAN_ALREADY_BOOKED',
  )
}

/** Brings each PO's received, pending and status up to date from its receipts. */
export async function syncReceiptOrders(tx: Prisma.TransactionClient, poIds: Iterable<string>): Promise<void> {
  for (const id of [...new Set(poIds)].sort()) await syncOrderFromReceipts(tx, id)
}
