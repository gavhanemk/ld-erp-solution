/**
 * A purchase order's goods receipt history (design: docs/superpowers/specs/2026-12-09-grn-history-design.md).
 *
 * The order line by line — ordered, received, rejected, into stock, closed
 * short, still due — its receipts with their lots, stores, quality check and
 * bills, and an activity log of who did what and when, for audit. People are
 * named with their login ID.
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { qcSummaryOf } from './grnQc.service'
import { rollChangesInWords, rollsForPrint } from './purchaseRolls.service'
import { receiptOnOrder } from '../lib/grnOrders'

type Db = Prisma.TransactionClient | PrismaClient
const round3 = (n: number) => Math.round(n * 1000) / 1000
const EPS = 0.0005

export interface Who {
  name: string
  /** The login ID (email). */
  login: string
  code: string | null
}
const whoOf = (u: { name: string; email: string | null; employeeCode?: string | null } | null | undefined): Who | null =>
  // A contractor's login has no email (docs/16 §5.2): blank here.
  u ? { name: u.name, login: u.email ?? '', code: u.employeeCode ?? null } : null
const WHO = { select: { name: true, email: true, employeeCode: true } } as const

export interface ActivityRow {
  at: string
  what: string
  document: string
  by: Who | null
  ip: string | null
  details: string | null
}

/** A snapshot's order lines, as the audit log stored them. */
type SnapLine = { id: string; qty?: unknown; receivedQty?: unknown; shortClosed?: boolean; shortCloseReason?: string | null; item?: { name?: string; uom?: { symbol?: string } | null } | null }
const snapLines = (snap: unknown): SnapLine[] => {
  const lines = (snap as { lines?: unknown } | null)?.lines
  return Array.isArray(lines) ? (lines as SnapLine[]) : []
}
const snapStatus = (snap: unknown) => (snap as { status?: string } | null)?.status

export async function purchaseOrderHistory(db: Db, poId: string) {
  const po = await db.purchaseOrder.findUnique({
    where: { id: poId },
    select: {
      id: true,
      poNumber: true,
      poDate: true,
      status: true,
      deletedAt: true,
      createdAt: true,
      sentAt: true,
      supplier: { select: { name: true } },
      createdBy: WHO,
      lines: {
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          qty: true,
          receivedQty: true,
          pendingQty: true,
          shortClosed: true,
          shortCloseReason: true,
          shortClosedAt: true,
          shortClosedBy: WHO,
          shortCloseNote: { select: { noteNumber: true } },
          shortCloseGrn: { select: { grnNumber: true } },
          item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
        },
      },
    },
  })
  if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')

  // Its own receipts and any Book GRN receipt with a line on it (owner, 11 Dec 2026).
  const fetched = await db.gRN.findMany({
    where: receiptOnOrder(poId),
    orderBy: [{ grnDate: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      grnNumber: true,
      grnDate: true,
      status: true,
      challanNo: true,
      challanDate: true,
      gateEntryNo: true,
      vehicleNo: true,
      lotNo: true,
      // This PO's own receipt lot on a receipt against several (Book GRN, 11 Dec 2026).
      poLots: { where: { poId }, select: { lotNo: true } },
      notes: true,
      createdAt: true,
      createdBy: WHO,
      qcRecords: { select: { id: true, result: true, inspectionDate: true, checklistData: true } },
      lines: {
        orderBy: { id: 'asc' },
        select: {
          id: true,
          poLineId: true,
          receivedQty: true,
          rejectedQty: true,
          acceptedQty: true,
          batchNumber: true,
          overReceiptReason: true,
          warehouse: { select: { name: true } },
          item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
          billLines: { select: { bill: { select: { id: true, billNumber: true, status: true } } } },
          // Its rolls (10 Dec 2026): number, size, design, shade lot.
          rolls: { orderBy: { sortOrder: 'asc' }, select: { rollNo: true, rollKey: true, qty: true, note: true } },
        },
      },
    },
  })
  // A receipt against several POs shows only this PO's lines here.
  const ownLines = new Set(po.lines.map((l) => l.id))
  const receipts = fetched.map((r) => ({ ...r, lines: r.lines.filter((l) => !l.poLineId || ownLines.has(l.poLineId)) }))

  // ── Order lines ──────────────────────────────────────────────────────────
  const live = receipts.filter((r) => r.status !== 'CANCELLED')
  const rejectedOf = new Map<string, number>()
  const intoStockOf = new Map<string, number>()
  for (const r of live) {
    for (const l of r.lines) {
      if (!l.poLineId) continue
      rejectedOf.set(l.poLineId, round3((rejectedOf.get(l.poLineId) ?? 0) + Number(l.rejectedQty)))
      intoStockOf.set(l.poLineId, round3((intoStockOf.get(l.poLineId) ?? 0) + Number(l.acceptedQty)))
    }
  }
  const lines = po.lines.map((l, i) => {
    const ordered = Number(l.qty)
    const received = Number(l.receivedQty)
    const balance = round3(Math.max(0, ordered - received))
    const status = l.shortClosed ? 'CLOSED_SHORT' : received <= EPS ? 'NOT_RECEIVED' : balance > EPS ? 'PARTLY_RECEIVED' : 'COMPLETE'
    return {
      id: l.id,
      no: i + 1,
      item: { code: l.item.code, name: l.item.name, shade: itemShadeText(l.item), uom: l.item.uom?.symbol ?? '' },
      ordered,
      received,
      rejected: rejectedOf.get(l.id) ?? 0,
      intoStock: intoStockOf.get(l.id) ?? 0,
      closedShort: l.shortClosed ? balance : 0,
      stillDue: l.shortClosed ? 0 : balance,
      status,
      closedBy: l.shortClosed ? whoOf(l.shortClosedBy) : null,
      closedAt: l.shortClosed ? (l.shortClosedAt?.toISOString() ?? null) : null,
      closeReason: l.shortClosed ? l.shortCloseReason : null,
      closedVia: l.shortClosed ? (l.shortCloseNote?.noteNumber ?? l.shortCloseGrn?.grnNumber ?? null) : null,
    }
  })

  // ── Receipts ─────────────────────────────────────────────────────────────
  const lineNo = new Map(lines.map((l) => [l.id, l.no]))
  const receiptRows = receipts.map((r) => {
    const qc = r.status === 'CANCELLED' ? null : qcSummaryOf(r.qcRecords)
    const bills = [...new Map(r.lines.flatMap((l) => l.billLines.map((b) => [b.bill.id, b.bill] as const))).values()].map((b) => ({
      billNumber: b.billNumber,
      status: b.status,
    }))
    return {
      id: r.id,
      grnNumber: r.grnNumber,
      grnDate: r.grnDate.toISOString(),
      status: r.status,
      challanNo: r.challanNo,
      challanDate: r.challanDate?.toISOString() ?? null,
      gateEntryNo: r.gateEntryNo,
      vehicleNo: r.vehicleNo,
      lotNo: r.lotNo ?? r.poLots[0]?.lotNo ?? null,
      notes: r.notes,
      createdAt: r.createdAt.toISOString(),
      createdBy: whoOf(r.createdBy),
      qc: r.status === 'CANCELLED' ? null : qc ? 'CHECKED' : 'PENDING',
      qcRejected: qc?.rejectedQty ?? 0,
      bills,
      lines: r.lines.map((l) => ({
        id: l.id,
        lineNo: l.poLineId ? (lineNo.get(l.poLineId) ?? null) : null,
        item: { code: l.item.code, name: l.item.name, shade: itemShadeText(l.item), uom: l.item.uom?.symbol ?? '' },
        lot: l.batchNumber,
        store: l.warehouse?.name ?? null,
        received: Number(l.receivedQty),
        rejected: Number(l.rejectedQty),
        intoStock: Number(l.acceptedQty),
        extraReason: l.overReceiptReason ?? null,
        ...rollsForPrint(l.rolls),
      })),
    }
  })

  // ── Totals ───────────────────────────────────────────────────────────────
  const sum = (f: (l: (typeof lines)[number]) => number) => round3(lines.reduce((s, l) => s + f(l), 0))
  const units = [...new Set(lines.map((l) => l.item.uom))]
  const totals = {
    unit: units.length === 1 ? units[0] : null,
    ordered: sum((l) => l.ordered),
    received: sum((l) => l.received),
    rejected: sum((l) => l.rejected),
    intoStock: sum((l) => l.intoStock),
    closedShort: sum((l) => l.closedShort),
    stillDue: sum((l) => l.stillDue),
    deliveries: live.length,
    cancelledDeliveries: receipts.length - live.length,
    lots: new Set(live.flatMap((r) => r.lines.map((l) => l.batchNumber).filter(Boolean))).size,
  }

  const activity = await activityOf(db, po, receipts, lines)

  return {
    order: {
      id: po.id,
      poNumber: po.poNumber,
      poDate: po.poDate.toISOString(),
      status: po.status,
      supplier: po.supplier?.name ?? null,
      createdAt: po.createdAt.toISOString(),
      createdBy: whoOf(po.createdBy),
    },
    totals,
    lines,
    receipts: receiptRows,
    activity,
  }
}

/** Who did what and when — newest first — from the audit log and the documents themselves. */
async function activityOf(
  db: Db,
  po: { id: string; poNumber: string; createdAt: Date; createdBy: { name: string; email: string | null; employeeCode: string | null } | null; lines: Array<{ id: string; shortClosed: boolean; shortCloseReason: string | null; shortClosedAt: Date | null; shortClosedBy: { name: string; email: string | null; employeeCode: string | null } | null; qty: unknown; receivedQty: unknown; shortCloseNote: { noteNumber: string } | null; shortCloseGrn: { grnNumber: string } | null; item: { name: string; uom: { symbol: string } | null } }> },
  receipts: Array<{ id: string; grnNumber: string; createdAt: Date; createdBy: { name: string; email: string | null; employeeCode: string | null } | null; challanNo: string | null; lines: Array<{ receivedQty: unknown; item: { uom: { symbol: string } | null }; billLines: Array<{ bill: { id: string } }> }> }>,
  lines: Array<{ id: string; item: { name: string; uom: string } }>
): Promise<ActivityRow[]> {
  const out: ActivityRow[] = []
  const add = (r: Omit<ActivityRow, 'at'> & { at: Date | string }) =>
    out.push({ ...r, at: typeof r.at === 'string' ? r.at : r.at.toISOString() })
  const grnById = new Map(receipts.map((r) => [r.id, r]))
  const billIds = [...new Set(receipts.flatMap((r) => r.lines.flatMap((l) => l.billLines.map((b) => b.bill.id))))]

  const logs = await db.auditLog.findMany({
    where: {
      OR: [
        { entityType: 'PurchaseOrder', entityId: po.id },
        { entityType: 'GRN', entityId: { in: receipts.map((r) => r.id) } },
        // Roll details changed on its receipts (10 Dec 2026).
        { entityType: 'GRNRoll', entityId: { in: receipts.map((r) => r.id) } },
        { entityType: 'GRN', action: 'DELETE', before: { path: ['poId'], equals: po.id } },
        // A deleted Book GRN receipt: its POs are on the record (orderIds).
        { entityType: 'GRN', action: 'DELETE', before: { path: ['orderIds'], array_contains: [po.id] } },
        { entityType: 'PurchaseInvoice', entityId: { in: billIds } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: { action: true, entityType: true, entityId: true, before: true, after: true, ipAddress: true, createdAt: true, user: WHO },
  })

  // The order: created, sent, cancelled, lines closed and reopened — read off its snapshots.
  let prevPo: unknown = null
  let poCreated = false
  const closeEvents: Array<{ lineId: string; at: Date }> = []
  const unitOf = new Map(lines.map((l) => [l.id, l.item.uom]))
  const nameOf = new Map(lines.map((l) => [l.id, l.item.name]))
  for (const log of logs.filter((l) => l.entityType === 'PurchaseOrder')) {
    const by = whoOf(log.user)
    const base = { document: po.poNumber, by, ip: log.ipAddress ?? null, at: log.createdAt }
    if (log.action === 'CREATE') {
      poCreated = true
      add({ ...base, what: 'Order created', details: null })
      prevPo = log.after
      continue
    }
    if (log.action !== 'UPDATE') continue
    const before = log.before ?? prevPo
    const after = log.after
    const said: string[] = []
    if (snapStatus(before) !== 'SENT' && snapStatus(after) === 'SENT' && snapStatus(before) === 'DRAFT') {
      add({ ...base, what: 'Order sent to supplier', details: null })
      said.push('sent')
    }
    if (snapStatus(before) !== 'CANCELLED' && snapStatus(after) === 'CANCELLED') {
      add({ ...base, what: 'Order cancelled', details: null })
      said.push('cancelled')
    }
    const was = new Map(snapLines(before).map((l) => [l.id, l]))
    for (const l of snapLines(after)) {
      const w = was.get(l.id)
      if (!w) continue
      if (!w.shortClosed && l.shortClosed) {
        const qty = round3(Math.max(0, Number(l.qty ?? 0) - Number(l.receivedQty ?? 0)))
        const unit = unitOf.get(l.id) ?? ''
        add({ ...base, what: `Balance closed — ${qty} ${unit}`.trim(), details: l.shortCloseReason ?? null })
        closeEvents.push({ lineId: l.id, at: log.createdAt })
        said.push('closed')
      } else if (w.shortClosed && !l.shortClosed) {
        add({ ...base, what: 'Line reopened', details: nameOf.get(l.id) ?? null })
        said.push('reopened')
      }
    }
    if (!said.length) add({ ...base, what: 'Order changed', details: null })
    prevPo = after
  }
  if (!poCreated) add({ at: po.createdAt, what: 'Order created', document: po.poNumber, by: whoOf(po.createdBy), ip: null, details: null })

  // Receipts: received, corrected, cancelled, deleted.
  const grnCreated = new Set<string>()
  for (const log of logs.filter((l) => l.entityType === 'GRN')) {
    const by = whoOf(log.user)
    const r = grnById.get(log.entityId)
    const number = r?.grnNumber ?? (log.before as { grnNumber?: string } | null)?.grnNumber ?? 'GRN'
    const base = { document: number, by, ip: log.ipAddress ?? null, at: log.createdAt }
    if (log.action === 'CREATE') {
      grnCreated.add(log.entityId)
      add({ ...base, what: receivedWords(r), details: r?.challanNo ? `Challan ${r.challanNo}` : null })
    } else if (log.action === 'UPDATE') {
      const status = snapStatus(log.after)
      if (status === 'CANCELLED') {
        const notes = (log.after as { notes?: string | null } | null)?.notes ?? ''
        add({ ...base, what: 'Receipt cancelled', details: notes.match(/Cancelled: (.*)$/m)?.[1] ?? null })
      } else {
        const notes = (log.after as { notes?: string | null } | null)?.notes ?? ''
        add({ ...base, what: 'Receipt corrected', details: notes.match(/corrected: ([^)\n]*)/)?.[1] ?? null })
      }
    } else if (log.action === 'DELETE') {
      add({ ...base, what: 'Receipt deleted', details: null })
    }
  }
  for (const log of logs.filter((l) => l.entityType === 'GRNRoll')) {
    const r = grnById.get(log.entityId)
    type Snap = { rolls?: Array<{ id?: string; rollNo: number; note?: string | null }> }
    const was = (log.before as Snap | null)?.rolls ?? []
    const now = (log.after as Snap | null)?.rolls ?? []
    // Paired by the roll's id (two items' roll 2 on one receipt are different rolls).
    const pair = (a: { id?: string; rollNo: number }) => was.find((b) => (a.id ? b.id === a.id : b.rollNo === a.rollNo))
    const words = rollChangesInWords(now.map((a) => ({ rollNo: a.rollNo, before: pair(a) ?? { note: null }, after: a })))
    // A change before 10 Dec to a design no. or shade lot alone: those are no longer shown.
    if (!words) continue
    add({
      document: r?.grnNumber ?? 'GRN',
      by: whoOf(log.user),
      ip: log.ipAddress ?? null,
      at: log.createdAt,
      what: 'Roll details changed',
      details: words,
    })
  }
  for (const r of receipts) {
    if (!grnCreated.has(r.id)) add({ at: r.createdAt, what: receivedWords(r), document: r.grnNumber, by: whoOf(r.createdBy), ip: null, details: r.challanNo ? `Challan ${r.challanNo}` : null })
  }

  // Bills on its receipts, and the debit notes on those bills.
  if (billIds.length) {
    const bills = await db.purchaseInvoice.findMany({
      where: { id: { in: billIds } },
      select: { id: true, billNumber: true, supplierInvoiceNo: true, createdAt: true, createdBy: WHO },
    })
    const billNo = new Map(bills.map((b) => [b.id, b.billNumber]))
    const billCreated = new Set<string>()
    for (const log of logs.filter((l) => l.entityType === 'PurchaseInvoice')) {
      const base = { document: billNo.get(log.entityId) ?? 'Bill', by: whoOf(log.user), ip: log.ipAddress ?? null, at: log.createdAt }
      if (log.action === 'CREATE') {
        billCreated.add(log.entityId)
        const inv = (log.after as { supplierInvoiceNo?: string | null } | null)?.supplierInvoiceNo
        add({ ...base, what: 'Bill booked', details: inv ? `Supplier bill ${inv}` : null })
      } else if (log.action === 'UPDATE') {
        add({ ...base, what: snapStatus(log.after) === 'CANCELLED' ? 'Bill cancelled' : 'Bill corrected', details: null })
      } else if (log.action === 'DELETE') {
        add({ ...base, what: 'Bill deleted', details: null })
      }
    }
    for (const b of bills) {
      if (!billCreated.has(b.id)) add({ at: b.createdAt, what: 'Bill booked', document: b.billNumber, by: whoOf(b.createdBy), ip: null, details: b.supplierInvoiceNo ? `Supplier bill ${b.supplierInvoiceNo}` : null })
    }
    const notes = await db.purchaseNote.findMany({
      where: { billId: { in: billIds } },
      select: { noteNumber: true, reason: true, raisedForShortfall: true, status: true, createdAt: true, createdBy: WHO, closedAt: true, closedBy: WHO, closedReason: true, totalAmount: true },
    })
    for (const n of notes) {
      const kind = n.raisedForShortfall ? 'short delivery' : n.reason.toLowerCase().replace(/_/g, ' ')
      add({ at: n.createdAt, what: 'Debit note raised', document: n.noteNumber, by: whoOf(n.createdBy), ip: null, details: `For ${kind} · ₹${Number(n.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` })
      if (n.status === 'CANCELLED' && n.closedAt) {
        add({ at: n.closedAt, what: 'Debit note cancelled', document: n.noteNumber, by: whoOf(n.closedBy), ip: null, details: n.closedReason ?? null })
      }
    }
  }

  // A balance closed by a shortage note or by a receipt's "Close the rest": no order audit row says so.
  for (const l of po.lines) {
    if (!l.shortClosed || !l.shortClosedAt) continue
    const said = closeEvents.some((e) => e.lineId === l.id && Math.abs(e.at.getTime() - l.shortClosedAt!.getTime()) < 10_000)
    if (said) continue
    const qty = round3(Math.max(0, Number(l.qty) - Number(l.receivedQty)))
    const via = l.shortCloseNote?.noteNumber ?? l.shortCloseGrn?.grnNumber
    add({
      at: l.shortClosedAt,
      what: `Balance closed — ${qty} ${l.item.uom?.symbol ?? ''}`.trim(),
      document: via ?? po.poNumber,
      by: whoOf(l.shortClosedBy),
      ip: null,
      details: l.shortCloseReason ?? null,
    })
  }

  return out.sort((a, b) => b.at.localeCompare(a.at))
}

/** "Goods received — 980 mtr" (units added up only when the receipt has one). */
function receivedWords(r: { lines: Array<{ receivedQty: unknown; item: { uom: { symbol: string } | null } }> } | undefined): string {
  if (!r) return 'Goods received'
  const units = [...new Set(r.lines.map((l) => l.item.uom?.symbol ?? ''))]
  if (units.length !== 1) return 'Goods received'
  const qty = round3(r.lines.reduce((s, l) => s + Number(l.receivedQty), 0))
  return `Goods received — ${qty.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${units[0]}`.trim()
}

