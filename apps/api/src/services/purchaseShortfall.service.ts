/**
 * A bill that claims more than arrived (design: docs/superpowers/specs/2026-12-09-flexible-receiving-design.md).
 *
 * The supplier's bill is booked exactly as their invoice, so it matches what
 * they filed for GST. Whatever it claims beyond what arrived is claimed back on
 * a draft "Short quantity" debit note raised with the bill, and once the
 * supplier's bills cover the whole order the rest of the order line is closed
 * short — the goods are settled on paper and are not still being waited for.
 *
 * Measured on the whole order line, never one receipt alone: a PO line that
 * came in two lorries has both on the bill before a shortfall can be claimed,
 * so one lorry is never billed for the whole invoice.
 */
import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { nextDocumentNumber } from '../lib/docNumber'
import { ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { DOC_RULES, priceNote, syncBillAdjustments } from './purchaseNote.service'
import { releaseDocumentNumber } from '../lib/numberSeries'
import { receivedByPoLine, syncOrderFromReceipts } from './purchaseOrderSync.service'
import { assertSampleReopen } from './sampleSourcing.service'
import { postWithin } from './accounts/posting.service'

const round3 = (n: number) => Math.round(n * 1000) / 1000
const EPS = 0.0005

const itemInWords = (i: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }) => {
  const shade = itemShadeText(i)
  return shade ? `${i.name} (${shade})` : i.name
}

export interface BillShortfall {
  /** Position of the bill line in the bill (its `sortOrder`). */
  lineIndex: number
  grnLineId: string
  poLineId: string
  itemId: string
  /** In pieces / the item's own unit. */
  qty: number
}

/** What live bills (other than `excludeBillId`) have billed against each receipt line. */
async function billedByGrnLine(tx: Prisma.TransactionClient, grnLineIds: string[], excludeBillId?: string) {
  if (!grnLineIds.length) return new Map<string, number>()
  const sums = await tx.purchaseInvoiceLine.groupBy({
    by: ['grnLineId'],
    where: {
      grnLineId: { in: grnLineIds },
      bill: { status: { not: 'CANCELLED' }, ...(excludeBillId ? { id: { not: excludeBillId } } : {}) },
    },
    _sum: { qty: true },
  })
  return new Map(sums.map((s) => [s.grnLineId as string, Number(s._sum.qty ?? 0)]))
}

/** What live bills (other than `excludeBillId`) have billed against each order line, through its receipts. */
export async function billedOnPoLines(tx: Prisma.TransactionClient, poLineIds: string[], excludeBillId?: string) {
  if (!poLineIds.length) return new Map<string, number>()
  const rows = await tx.purchaseInvoiceLine.findMany({
    where: {
      grnLine: { poLineId: { in: poLineIds } },
      bill: { status: { not: 'CANCELLED' }, ...(excludeBillId ? { id: { not: excludeBillId } } : {}) },
    },
    select: { qty: true, grnLine: { select: { poLineId: true } } },
  })
  const out = new Map<string, number>()
  for (const r of rows) {
    const id = r.grnLine?.poLineId
    if (id) out.set(id, round3((out.get(id) ?? 0) + Number(r.qty)))
  }
  return out
}

/**
 * The shortfall on each line of a bill: what it bills beyond the room left on
 * its receipt line (delivered, less what other live bills already billed).
 * Rejected goods count as delivered — they arrived, and a rejection is settled
 * by its own return or note.
 *
 * Refuses, before anything is claimed:
 * - `UNBILLED_RECEIPT_FIRST` — another live receipt of the same order line
 *   still has something to bill and is not on this bill;
 * - `BILLED_MORE_THAN_ORDERED_AND_RECEIVED` — the order line would be billed
 *   beyond both what was ordered and what arrived (a slipped digit).
 */
export async function findBillShortfalls(
  tx: Prisma.TransactionClient,
  lines: Array<{ grnLineId?: string | null; qty: number }>,
  excludeBillId?: string
): Promise<BillShortfall[]> {
  const grnLineIds = [...new Set(lines.map((l) => l.grnLineId).filter((v): v is string => !!v))]
  if (!grnLineIds.length) return []

  const receipts = await tx.gRNLine.findMany({
    where: { id: { in: grnLineIds } },
    select: { id: true, receivedQty: true, poLineId: true, itemId: true },
  })
  const receiptById = new Map(receipts.map((r) => [r.id, r]))
  const billedElsewhere = await billedByGrnLine(tx, grnLineIds, excludeBillId)

  // Room is used up line by line, so two bill lines on one receipt line share it.
  const roomLeft = new Map(receipts.map((r) => [r.id, round3(Number(r.receivedQty) - (billedElsewhere.get(r.id) ?? 0))]))
  const shortfalls: BillShortfall[] = []
  lines.forEach((l, lineIndex) => {
    const r = l.grnLineId ? receiptById.get(l.grnLineId) : undefined
    if (!r || !r.poLineId) return
    const room = Math.max(0, roomLeft.get(r.id) ?? 0)
    const over = round3(l.qty - room)
    roomLeft.set(r.id, round3((roomLeft.get(r.id) ?? 0) - l.qty))
    if (over > EPS) shortfalls.push({ lineIndex, grnLineId: r.id, poLineId: r.poLineId, itemId: r.itemId, qty: over })
  })
  if (!shortfalls.length) return []

  const poLineIds = [...new Set(shortfalls.map((s) => s.poLineId))]
  const orderLines = await tx.purchaseOrderLine.findMany({
    where: { id: { in: poLineIds } },
    select: {
      id: true,
      qty: true,
      item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
      grnLines: {
        where: { grn: { status: { not: 'CANCELLED' } } },
        select: { id: true, receivedQty: true, grn: { select: { grnNumber: true } } },
      },
    },
  })
  const allReceiptIds = orderLines.flatMap((ol) => ol.grnLines.map((g) => g.id))
  const billedAll = await billedByGrnLine(tx, allReceiptIds, excludeBillId)
  const onThisBill = new Set(grnLineIds)

  for (const ol of orderLines) {
    const unit = ol.item.uom?.symbol ? ` ${ol.item.uom.symbol}` : ''
    const unbilled = ol.grnLines.find(
      (g) => !onThisBill.has(g.id) && round3(Number(g.receivedQty) - (billedAll.get(g.id) ?? 0)) > EPS
    )
    if (unbilled) {
      const left = round3(Number(unbilled.receivedQty) - (billedAll.get(unbilled.id) ?? 0))
      throw new AppError(
        `${unbilled.grn.grnNumber} also brought ${left}${unit} of ${itemInWords(ol.item)} — add it to this bill before claiming a shortfall.`,
        409,
        'UNBILLED_RECEIPT_FIRST'
      )
    }

    const received = round3(ol.grnLines.reduce((s, g) => s + Number(g.receivedQty), 0))
    const billedOther = round3(ol.grnLines.reduce((s, g) => s + (billedAll.get(g.id) ?? 0), 0))
    const billedHere = round3(
      lines.reduce((s, l) => s + (l.grnLineId && ol.grnLines.some((g) => g.id === l.grnLineId) ? l.qty : 0), 0)
    )
    const ordered = Number(ol.qty)
    const cap = Math.max(ordered, received)
    if (round3(billedOther + billedHere) > cap + EPS) {
      throw new AppError(
        `The bill claims ${round3(billedOther + billedHere)}${unit} of ${itemInWords(ol.item)}, more than both the ${ordered}${unit} ordered and the ${received}${unit} that arrived. Check the quantity on the bill.`,
        409,
        'BILLED_MORE_THAN_ORDERED_AND_RECEIVED'
      )
    }
  }

  return shortfalls
}

/**
 * Drafts the one "Short quantity" debit note for a bill's shortfalls, priced at
 * the rate each bill line was booked at net of its own discount (per the line's
 * pack), with the line's GST. Goods only: the bill's charges are not claimed.
 */
export async function raiseShortageNote(
  tx: Prisma.TransactionClient,
  a: {
    bill: { id: string; billNumber: string; poId: string | null; supplierId: string; billDate: Date }
    isIntraState: boolean
    userId: string
    shortfalls: BillShortfall[]
  }
): Promise<{ id: string; noteNumber: string }> {
  const billLines = await tx.purchaseInvoiceLine.findMany({
    where: { billId: a.bill.id },
    select: { id: true, sortOrder: true, itemId: true, hsnCode: true, qty: true, unitPrice: true, discount: true, gstRate: true, uomId: true, uomFactor: true },
  })
  const atIndex = new Map(billLines.map((l) => [l.sortOrder, l]))

  const priced = priceNote({
    isIntraState: a.isIntraState,
    lines: a.shortfalls.map((s) => {
      const bl = atIndex.get(s.lineIndex)
      if (!bl) throw new AppError('A line of that bill could not be found for its shortage note.', 500, 'BILL_LINE_MISSING')
      const net = round3(Number(bl.unitPrice) * (1 - Number(bl.discount ?? 0) / 100))
      return {
        itemId: s.itemId,
        billLineId: bl.id,
        description: `Billed on ${a.bill.billNumber} but did not arrive`,
        hsnCode: bl.hsnCode ?? null,
        originalQty: Number(bl.qty),
        originalRate: Number(bl.unitPrice),
        qty: s.qty,
        uomId: bl.uomId,
        uomFactor: Number(bl.uomFactor ?? 1),
        unitPrice: net,
        gstRate: Number(bl.gstRate ?? 0),
      }
    }),
  })

  const noteNumber = await nextDocumentNumber(tx, 'DN', a.bill.billDate)
  const note = await tx.purchaseNote.create({
    data: {
      noteNumber,
      status: 'DRAFT',
      reason: 'SHORT_QUANTITY',
      raisedForShortfall: true,
      issuedBy: 'OUR_COMPANY',
      docType: 'OUR_DEBIT_NOTE',
      effect: 'REDUCES_PAYABLE',
      supplierId: a.bill.supplierId,
      billId: a.bill.id,
      poId: a.bill.poId,
      noteDate: a.bill.billDate,
      reasonNote: `Short delivery on ${a.bill.billNumber}`,
      isIntraState: a.isIntraState,
      taxableAmount: priced.taxableAmount,
      cgst: priced.cgst,
      sgst: priced.sgst,
      igst: priced.igst,
      roundOff: priced.roundOff,
      totalAmount: priced.totalAmount,
      createdById: a.userId,
      lines: {
        create: priced.lines.map((l, i) => ({
          itemId: l.itemId,
          billLineId: l.billLineId ?? null,
          description: l.description ?? null,
          hsnCode: l.hsnCode ?? null,
          originalQty: l.originalQty ?? null,
          originalRate: l.originalRate ?? null,
          qty: l.qty,
          uomId: l.uomId ?? null,
          uomFactor: l.uomFactor ?? 1,
          unitPrice: l.unitPrice,
          taxableValue: l.taxableValue,
          gstRate: l.gstRate,
          cgst: l.cgst,
          sgst: l.sgst,
          igst: l.igst,
          amount: l.amount,
          sortOrder: i,
        })),
      },
    },
    select: { id: true, noteNumber: true },
  })
  return note
}

/**
 * Closes short each order line the supplier's live bills now cover in full
 * (billed ≥ ordered) that still has a balance, linked to the shortage note so
 * cancelling the note reopens it. Returns the orders touched; the caller brings
 * them up to date.
 */
export async function closeLinesBilledInFull(
  tx: Prisma.TransactionClient,
  a: { noteId: string; noteNumber: string; billNumber: string; poLineIds: string[]; userId: string }
): Promise<string[]> {
  const ids = [...new Set(a.poLineIds)]
  if (!ids.length) return []
  const billed = await billedOnPoLines(tx, ids)
  const lines = await tx.purchaseOrderLine.findMany({
    where: { id: { in: ids } },
    select: { id: true, poId: true, qty: true, pendingQty: true, shortClosed: true },
  })
  const touched = new Set<string>()
  for (const l of lines) {
    if (l.shortClosed || Number(l.pendingQty) <= EPS) continue
    if ((billed.get(l.id) ?? 0) + EPS < Number(l.qty)) continue
    await tx.purchaseOrderLine.update({
      where: { id: l.id },
      data: {
        shortClosed: true,
        shortCloseReason: `Billed in full on ${a.billNumber}; shortfall claimed on ${a.noteNumber}`,
        shortClosedAt: new Date(),
        shortClosedById: a.userId,
        shortCloseNoteId: a.noteId,
      },
    })
    touched.add(l.poId)
  }
  return [...touched]
}

/**
 * Reopens the order lines a document closed — a shortage note, or a receipt
 * saved with "Close the rest" — because that document is being cancelled or
 * removed. A sample's line keeps its own reopen check; where that refuses, the
 * line stays closed and says why. The orders are brought up to date.
 */
export async function reopenLinesClosedBy(
  tx: Prisma.TransactionClient,
  by: { noteId: string } | { grnId: string }
): Promise<Array<{ poNumber: string; itemName: string; skipped?: string }>> {
  const link = 'noteId' in by ? { shortCloseNoteId: by.noteId } : { shortCloseGrnId: by.grnId }
  const lines = await tx.purchaseOrderLine.findMany({
    where: { ...link, shortClosed: true },
    select: {
      id: true,
      poId: true,
      qty: true,
      receivedQty: true,
      sampleMaterialId: true,
      po: { select: { poNumber: true } },
      item: { select: { name: true, ...ITEM_SHADE } },
    },
  })
  const out: Array<{ poNumber: string; itemName: string; skipped?: string }> = []
  const pos = new Set<string>()
  for (const l of lines) {
    const said = { poNumber: l.po.poNumber, itemName: itemInWords(l.item) }
    try {
      await assertSampleReopen(tx, l)
    } catch (e) {
      if (e instanceof AppError) {
        out.push({ ...said, skipped: e.message })
        continue
      }
      throw e
    }
    await tx.purchaseOrderLine.update({
      where: { id: l.id },
      data: { shortClosed: false, shortCloseReason: null, shortClosedAt: null, shortClosedById: null, shortCloseNoteId: null, shortCloseGrnId: null },
    })
    pos.add(l.poId)
    out.push(said)
  }
  for (const poId of pos) await syncOrderFromReceipts(tx, poId)
  return out
}

/** "PO-… · item is pending again." for each line reopened; a skipped one says why it stayed closed. */
export function reopenedInWords(lines: Array<{ poNumber: string; itemName: string; skipped?: string }>): string {
  return lines
    .map((l) => (l.skipped ? ` ${l.poNumber} · ${l.itemName} stays closed: ${l.skipped}` : ` ${l.poNumber} · ${l.itemName} is pending again.`))
    .join('')
}

/**
 * Whether a bill's own shortage note is still needed: its bill still bills
 * more than its order lines received. Measured on the whole order line, so a
 * late delivery on a fresh receipt counts. Null when nothing is over-claimed
 * any more (or the note is not a bill's own shortage note).
 */
export async function shortfallStillNeeded(
  tx: Prisma.TransactionClient,
  noteId: string
): Promise<{ billNumber: string; qty: number } | null> {
  const note = await tx.purchaseNote.findUnique({
    where: { id: noteId },
    select: {
      raisedForShortfall: true,
      bill: { select: { billNumber: true, status: true, lines: { select: { grnLine: { select: { poLineId: true } } } } } },
    },
  })
  if (!note?.raisedForShortfall || !note.bill || note.bill.status === 'CANCELLED') return null
  const poLineIds = [...new Set(note.bill.lines.map((l) => l.grnLine?.poLineId).filter((x): x is string => !!x))]
  const billed = await billedOnPoLines(tx, poLineIds)
  const received = await receivedByPoLine(tx, poLineIds)
  const over = round3(poLineIds.reduce((s, id) => s + Math.max(0, (billed.get(id) ?? 0) - (received.get(id) ?? 0)), 0))
  return over > EPS ? { billNumber: note.bill.billNumber, qty: over } : null
}

/**
 * Cancels the shortage note a bill raised for itself, because the bill is
 * being cancelled, deleted or corrected: a posted one is taken back off the
 * bill and out of the books the way a note cancel does it. The lines it
 * closed reopen. Returns its number, or null when the bill has none.
 */
export async function cancelOwnShortageNote(
  tx: Prisma.TransactionClient,
  billId: string,
  userId: string,
  reason: string
): Promise<{ noteNumber: string; reopened: Array<{ poNumber: string; itemName: string; skipped?: string }> } | null> {
  const note = await tx.purchaseNote.findFirst({
    where: { billId, raisedForShortfall: true, status: { not: 'CANCELLED' } },
    select: { id: true, noteNumber: true, status: true },
  })
  if (!note) return null
  const wasPosted = note.status === 'POSTED'
  await tx.purchaseNote.update({
    where: { id: note.id },
    data: { status: 'CANCELLED', closedById: userId, closedAt: new Date(), closedReason: reason },
  })
  // A short delivery never moved goods, so there is no stock to put back.
  if (wasPosted) await syncBillAdjustments(tx, billId)
  await postWithin(tx, 'PURCHASE_NOTE', note.id, userId)
  const reopened = await reopenLinesClosedBy(tx, { noteId: note.id })
  return { noteNumber: note.noteNumber, reopened }
}

/**
 * Removes a bill's own shortage note while it is still a draft, because the
 * bill is being corrected: its lines are pinned to the very bill lines the
 * correction replaces, and a draft has gone nowhere, so it is deleted (its
 * number given back) and made again from the corrected bill. The lines it
 * closed reopen first.
 */
export async function removeOwnDraftShortageNote(tx: Prisma.TransactionClient, billId: string): Promise<string | null> {
  const note = await tx.purchaseNote.findFirst({
    where: { billId, raisedForShortfall: true, status: { notIn: ['CANCELLED', 'POSTED'] } },
    select: { id: true, noteNumber: true, docType: true, _count: { select: { attachments: true } } },
  })
  if (!note) return null
  if (note._count.attachments) {
    throw new AppError(`${note.noteNumber} has file(s) on it. Remove them before correcting the bill.`, 409, 'HAS_FILES')
  }
  await reopenLinesClosedBy(tx, { noteId: note.id })
  await tx.purchaseNote.delete({ where: { id: note.id } })
  await releaseDocumentNumber(tx, DOC_RULES[note.docType].series, note.noteNumber)
  return note.noteNumber
}

/** Live shortage-note lines (a bill's own, not cancelled), with the receipt line and order line their bill line points at. */
async function liveShortageLines(tx: Prisma.TransactionClient, where: Prisma.PurchaseNoteLineWhereInput) {
  return tx.purchaseNoteLine.findMany({
    where: { ...where, note: { raisedForShortfall: true, status: { not: 'CANCELLED' } } },
    select: {
      qty: true,
      note: { select: { noteNumber: true } },
      billLine: { select: { grnLineId: true, grnLine: { select: { poLineId: true } } } },
    },
  })
}

/**
 * What live shortage notes claim back on each receipt line (through the bill
 * line that billed it). A correction of that receipt only has to hold up what
 * the bill claims less this.
 */
export async function liveShortfallByGrnLine(tx: Prisma.TransactionClient, grnLineIds: string[]): Promise<Map<string, number>> {
  if (!grnLineIds.length) return new Map()
  const rows = await liveShortageLines(tx, { billLine: { grnLineId: { in: grnLineIds } } })
  const out = new Map<string, number>()
  for (const r of rows) {
    const id = r.billLine?.grnLineId
    if (id) out.set(id, round3((out.get(id) ?? 0) + Number(r.qty)))
  }
  return out
}

/** Live shortage claims on each order line: which note, and how much it claims back. */
export async function liveShortClaimsByPoLine(
  tx: Prisma.TransactionClient,
  poLineIds: string[]
): Promise<Map<string, Array<{ noteNumber: string; qty: number }>>> {
  if (!poLineIds.length) return new Map()
  const rows = await liveShortageLines(tx, { billLine: { grnLine: { poLineId: { in: poLineIds } } } })
  const out = new Map<string, Array<{ noteNumber: string; qty: number }>>()
  for (const r of rows) {
    const id = r.billLine?.grnLine?.poLineId
    if (!id) continue
    const list = out.get(id) ?? []
    const same = list.find((c) => c.noteNumber === r.note.noteNumber)
    if (same) same.qty = round3(same.qty + Number(r.qty))
    else list.push({ noteNumber: r.note.noteNumber, qty: round3(Number(r.qty)) })
    out.set(id, list)
  }
  return out
}
