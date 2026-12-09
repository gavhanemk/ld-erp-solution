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
 * The shortfall a bill claims back, measured on each order line it touches:
 * what all live bills (this one included) bill beyond what all live receipts
 * brought in, less what other bills' shortage notes already claim. It is put
 * on this bill's lines that bill more than their own receipt line holds.
 * Rejected goods count as delivered — they arrived, and a rejection is settled
 * by its own return or note.
 *
 * Refused, before anything is claimed:
 * - `BILLED_MORE_THAN_ORDERED_AND_RECEIVED` — for every order line the bill
 *   touches, shortfall or not: billed beyond both what was ordered and what
 *   arrived is a slipped digit, or the same goods billed a second time;
 * - `UNBILLED_RECEIPT_FIRST` — a shortfall is claimed while another live
 *   receipt of the same order line still has something to bill and is not on
 *   this bill.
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
  const poLineIds = [...new Set(receipts.map((r) => r.poLineId).filter((x): x is string => !!x))]
  if (!poLineIds.length) return []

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
  const billedElsewhere = await billedByGrnLine(tx, allReceiptIds, excludeBillId)
  const claimedElsewhere = await liveClaimsOnPoLines(tx, poLineIds, { excludeBillId })
  const onThisBill = new Set(grnLineIds)

  const shortfalls: BillShortfall[] = []
  for (const ol of orderLines) {
    const unit = ol.item.uom?.symbol ? ` ${ol.item.uom.symbol}` : ''
    const mine = lines
      .map((l, lineIndex) => ({ l, lineIndex, r: l.grnLineId ? receiptById.get(l.grnLineId) : undefined }))
      .filter((x): x is { l: (typeof lines)[number]; lineIndex: number; r: NonNullable<typeof x.r> } => x.r?.poLineId === ol.id)
    const received = round3(ol.grnLines.reduce((s, g) => s + Number(g.receivedQty), 0))
    const billedOther = round3(ol.grnLines.reduce((s, g) => s + (billedElsewhere.get(g.id) ?? 0), 0))
    const billedHere = round3(mine.reduce((s, x) => s + x.l.qty, 0))
    const ordered = Number(ol.qty)

    if (round3(billedOther + billedHere) > Math.max(ordered, received) + EPS) {
      throw new AppError(
        `The bill claims ${round3(billedOther + billedHere)}${unit} of ${itemInWords(ol.item)} with the bills before it, more than both the ${ordered}${unit} ordered and the ${received}${unit} that arrived. Check the quantity on the bill.`,
        409,
        'BILLED_MORE_THAN_ORDERED_AND_RECEIVED'
      )
    }

    const short = round3(billedOther + billedHere - received - (claimedElsewhere.get(ol.id) ?? 0))
    if (short <= EPS) continue

    const unbilled = ol.grnLines.find(
      (g) => !onThisBill.has(g.id) && round3(Number(g.receivedQty) - (billedElsewhere.get(g.id) ?? 0)) > EPS
    )
    if (unbilled) {
      const left = round3(Number(unbilled.receivedQty) - (billedElsewhere.get(unbilled.id) ?? 0))
      throw new AppError(
        `${unbilled.grn.grnNumber} also brought ${left}${unit} of ${itemInWords(ol.item)} — add it to this bill before claiming a shortfall.`,
        409,
        'UNBILLED_RECEIPT_FIRST'
      )
    }

    // Onto the lines that bill more than their own receipt holds (room shared
    // by two lines on one receipt); anything left onto this order line's last.
    const roomLeft = new Map<string, number>()
    let left = short
    for (const x of mine) {
      if (left <= EPS) break
      const room = roomLeft.has(x.r.id)
        ? roomLeft.get(x.r.id)!
        : round3(Number(x.r.receivedQty) - (billedElsewhere.get(x.r.id) ?? 0))
      roomLeft.set(x.r.id, round3(room - x.l.qty))
      const over = round3(Math.min(left, x.l.qty - Math.max(0, room)))
      if (over > EPS) {
        shortfalls.push({ lineIndex: x.lineIndex, grnLineId: x.r.id, poLineId: ol.id, itemId: x.r.itemId, qty: over })
        left = round3(left - over)
      }
    }
    if (left > EPS && mine.length) {
      const last = mine[mine.length - 1]
      const same = shortfalls.find((sf) => sf.lineIndex === last.lineIndex)
      if (same) same.qty = round3(same.qty + left)
      else shortfalls.push({ lineIndex: last.lineIndex, grnLineId: last.r.id, poLineId: ol.id, itemId: last.r.itemId, qty: left })
    }
  }

  return shortfalls.sort((a, b) => a.lineIndex - b.lineIndex)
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
 * (billed ≥ ordered) that still has a balance and that a live shortage note
 * claims part of — linked to that note (the newest), so cancelling it reopens
 * the line. Run after any bill is booked or corrected, whichever bill carries
 * the note. Returns the orders touched; the caller brings them up to date.
 */
export async function closeLinesBilledInFull(
  tx: Prisma.TransactionClient,
  a: { billNumber: string; poLineIds: string[]; userId: string }
): Promise<string[]> {
  const ids = [...new Set(a.poLineIds)]
  if (!ids.length) return []
  const billed = await billedOnPoLines(tx, ids)
  const notes = await liveShortageNotesOnPoLines(tx, ids)
  const lines = await tx.purchaseOrderLine.findMany({
    where: { id: { in: ids } },
    select: { id: true, poId: true, qty: true, pendingQty: true, shortClosed: true },
  })
  const touched = new Set<string>()
  for (const l of lines) {
    if (l.shortClosed || Number(l.pendingQty) <= EPS) continue
    if ((billed.get(l.id) ?? 0) + EPS < Number(l.qty)) continue
    const note = notes.get(l.id)
    if (!note) continue
    await tx.purchaseOrderLine.update({
      where: { id: l.id },
      data: {
        shortClosed: true,
        shortCloseReason: `Billed in full on ${a.billNumber}; shortfall claimed on ${note.noteNumber}`,
        shortClosedAt: new Date(),
        shortClosedById: a.userId,
        shortCloseNoteId: note.id,
      },
    })
    touched.add(l.poId)
  }
  return [...touched]
}

/**
 * Reopens order lines a shortage note closed once the supplier's live bills no
 * longer cover the order (a bill behind them cancelled, deleted or cut down):
 * the close said "billed in full", and that is no longer so.
 */
export async function recheckNoteCloses(
  tx: Prisma.TransactionClient,
  poLineIds: string[]
): Promise<Array<{ poNumber: string; itemName: string; skipped?: string }>> {
  const ids = [...new Set(poLineIds)]
  if (!ids.length) return []
  const billed = await billedOnPoLines(tx, ids)
  const lines = await tx.purchaseOrderLine.findMany({
    where: { id: { in: ids }, shortClosed: true, shortCloseNoteId: { not: null } },
    select: { id: true, qty: true, shortCloseNoteId: true },
  })
  const out: Array<{ poNumber: string; itemName: string; skipped?: string }> = []
  for (const l of lines) {
    if ((billed.get(l.id) ?? 0) + EPS >= Number(l.qty)) continue
    out.push(...(await reopenLinesClosedBy(tx, { noteId: l.shortCloseNoteId!, onlyPoLineId: l.id })))
  }
  return out
}

/** The order lines a bill's receipt lines belong to. */
export async function poLinesOfBill(tx: Prisma.TransactionClient, billId: string): Promise<string[]> {
  const rows = await tx.purchaseInvoiceLine.findMany({ where: { billId }, select: { grnLine: { select: { poLineId: true } } } })
  return [...new Set(rows.map((r) => r.grnLine?.poLineId).filter((x): x is string => !!x))]
}

/**
 * Reopens the order lines a document closed — a shortage note, or a receipt
 * saved with "Close the rest" — because that document is being cancelled or
 * removed. A sample's line keeps its own reopen check; where that refuses, the
 * line stays closed and says why. The orders are brought up to date.
 */
export async function reopenLinesClosedBy(
  tx: Prisma.TransactionClient,
  by: ({ noteId: string } | { grnId: string }) & { onlyPoLineId?: string }
): Promise<Array<{ poNumber: string; itemName: string; skipped?: string }>> {
  const link = 'noteId' in by ? { shortCloseNoteId: by.noteId } : { shortCloseGrnId: by.grnId }
  const lines = await tx.purchaseOrderLine.findMany({
    where: { ...link, shortClosed: true, ...(by.onlyPoLineId ? { id: by.onlyPoLineId } : {}) },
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
 * Whether a bill's own shortage note is still needed: on an order line it
 * claims, the live bills still bill more than the live receipts brought in,
 * beyond what the other live shortage notes already claim. Measured on the
 * whole order line, so a late delivery on a fresh receipt counts. Null when
 * nothing is left for this note to claim (or it is not a bill's own note).
 */
export async function shortfallStillNeeded(
  tx: Prisma.TransactionClient,
  noteId: string
): Promise<{ billNumber: string; qty: number } | null> {
  const note = await tx.purchaseNote.findUnique({
    where: { id: noteId },
    select: {
      raisedForShortfall: true,
      bill: { select: { billNumber: true, status: true } },
      lines: { select: { qty: true, billLine: { select: { grnLine: { select: { poLineId: true } } } } } },
    },
  })
  if (!note?.raisedForShortfall || !note.bill || note.bill.status === 'CANCELLED') return null
  const own = new Map<string, number>()
  for (const l of note.lines) {
    const id = l.billLine?.grnLine?.poLineId
    if (id) own.set(id, round3((own.get(id) ?? 0) + Number(l.qty)))
  }
  const poLineIds = [...own.keys()]
  const billed = await billedOnPoLines(tx, poLineIds)
  const received = await receivedByPoLine(tx, poLineIds)
  const others = await liveClaimsOnPoLines(tx, poLineIds, { excludeNoteId: noteId })
  const still = round3(
    poLineIds.reduce((s, id) => {
      const over = (billed.get(id) ?? 0) - (received.get(id) ?? 0) - (others.get(id) ?? 0)
      return s + Math.min(own.get(id) ?? 0, Math.max(0, over))
    }, 0)
  )
  return still > EPS ? { billNumber: note.bill.billNumber, qty: still } : null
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


/** Live shortage-note lines (a bill's own, not cancelled), with the receipt line and order line their bill line points at. */
async function liveShortageLines(tx: Prisma.TransactionClient, where: Prisma.PurchaseNoteLineWhereInput) {
  return tx.purchaseNoteLine.findMany({
    where: { ...where, note: { raisedForShortfall: true, status: { not: 'CANCELLED' } } },
    select: {
      qty: true,
      note: { select: { id: true, noteNumber: true, billId: true, createdAt: true } },
      billLine: { select: { grnLineId: true, grnLine: { select: { poLineId: true } } } },
    },
  })
}

/** What live shortage notes claim on each order line, leaving out one bill's notes or one note. */
async function liveClaimsOnPoLines(
  tx: Prisma.TransactionClient,
  poLineIds: string[],
  leaveOut: { excludeBillId?: string; excludeNoteId?: string }
): Promise<Map<string, number>> {
  if (!poLineIds.length) return new Map()
  const rows = await liveShortageLines(tx, { billLine: { grnLine: { poLineId: { in: poLineIds } } } })
  const out = new Map<string, number>()
  for (const r of rows) {
    if (leaveOut.excludeBillId && r.note.billId === leaveOut.excludeBillId) continue
    if (leaveOut.excludeNoteId && r.note.id === leaveOut.excludeNoteId) continue
    const id = r.billLine?.grnLine?.poLineId
    if (id) out.set(id, round3((out.get(id) ?? 0) + Number(r.qty)))
  }
  return out
}

/** The newest live shortage note claiming part of each order line. */
async function liveShortageNotesOnPoLines(
  tx: Prisma.TransactionClient,
  poLineIds: string[]
): Promise<Map<string, { id: string; noteNumber: string }>> {
  const rows = await liveShortageLines(tx, { billLine: { grnLine: { poLineId: { in: poLineIds } } } })
  const out = new Map<string, { id: string; noteNumber: string; at: Date }>()
  for (const r of rows) {
    const id = r.billLine?.grnLine?.poLineId
    if (!id) continue
    const was = out.get(id)
    if (!was || r.note.createdAt > was.at) out.set(id, { id: r.note.id, noteNumber: r.note.noteNumber, at: r.note.createdAt })
  }
  return new Map([...out].map(([k, v]) => [k, { id: v.id, noteNumber: v.noteNumber }]))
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

/** A bill's own draft shortage note, as it stood before the bill was corrected. */
export interface OwnDraftNote {
  id: string
  noteNumber: string
  docType: keyof typeof DOC_RULES
  lines: Array<{ id: string; qty: number; grnLineId: string | null; unitPrice: number; discount: number; gstRate: number; uomFactor: number }>
}

/**
 * Takes a bill's own draft shortage note off the bill lines a correction is
 * about to replace (its lines are pinned to them), remembering what it
 * claimed against what. settleOwnNoteAfterEdit puts it back or remakes it.
 */
export async function detachOwnDraftNote(tx: Prisma.TransactionClient, billId: string): Promise<OwnDraftNote | null> {
  const note = await tx.purchaseNote.findFirst({
    where: { billId, raisedForShortfall: true, status: { notIn: ['CANCELLED', 'POSTED'] } },
    select: {
      id: true,
      noteNumber: true,
      docType: true,
      lines: { select: { id: true, qty: true, billLine: { select: { grnLineId: true, unitPrice: true, discount: true, gstRate: true, uomFactor: true } } } },
    },
  })
  if (!note) return null
  await tx.purchaseNoteLine.updateMany({ where: { noteId: note.id }, data: { billLineId: null } })
  return {
    id: note.id,
    noteNumber: note.noteNumber,
    docType: note.docType,
    lines: note.lines.map((l) => ({
      id: l.id,
      qty: Number(l.qty),
      grnLineId: l.billLine?.grnLineId ?? null,
      unitPrice: Number(l.billLine?.unitPrice ?? 0),
      discount: Number(l.billLine?.discount ?? 0),
      gstRate: Number(l.billLine?.gstRate ?? 0),
      uomFactor: Number(l.billLine?.uomFactor ?? 1),
    })),
  }
}

/**
 * After a bill is corrected: its own draft shortage note stays as it was —
 * with whatever accounts had settled on it — when the corrected bill claims
 * the same shortfall on the same receipt lines at the same price; it is
 * pointed at the new bill lines. Otherwise it is removed (number given back,
 * the lines it closed reopened) and, if anything is still short, made again.
 */
export async function settleOwnNoteAfterEdit(
  tx: Prisma.TransactionClient,
  a: {
    was: OwnDraftNote | null
    bill: { id: string; billNumber: string; poId: string | null; supplierId: string; billDate: Date }
    shortfalls: BillShortfall[]
    isIntraState: boolean
    userId: string
  }
): Promise<{ kept?: string; removed?: string; raised?: string }> {
  const billLines = await tx.purchaseInvoiceLine.findMany({
    where: { billId: a.bill.id },
    select: { id: true, sortOrder: true, grnLineId: true, unitPrice: true, discount: true, gstRate: true, uomFactor: true },
  })
  const atIndex = new Map(billLines.map((l) => [l.sortOrder, l]))
  const was = a.was
  if (was) {
    const pairs = a.shortfalls.map((sf) => ({ sf, nl: was.lines.find((l) => l.grnLineId === sf.grnLineId), bl: atIndex.get(sf.lineIndex) }))
    const same =
      a.shortfalls.length === was.lines.length &&
      pairs.every(
        ({ sf, nl, bl }) =>
          !!nl &&
          !!bl &&
          Math.abs(nl.qty - sf.qty) < EPS &&
          Math.abs(nl.unitPrice - Number(bl.unitPrice)) < EPS &&
          Math.abs(nl.discount - Number(bl.discount ?? 0)) < EPS &&
          Math.abs(nl.gstRate - Number(bl.gstRate ?? 0)) < EPS &&
          Math.abs(nl.uomFactor - Number(bl.uomFactor ?? 1)) < EPS
      )
    if (same) {
      for (const { nl, bl } of pairs) await tx.purchaseNoteLine.update({ where: { id: nl!.id }, data: { billLineId: bl!.id } })
      return { kept: was.noteNumber }
    }
    await reopenLinesClosedBy(tx, { noteId: was.id })
    await tx.purchaseNote.delete({ where: { id: was.id } })
    await releaseDocumentNumber(tx, DOC_RULES[was.docType].series, was.noteNumber)
  }
  const raised = a.shortfalls.length
    ? (await raiseShortageNote(tx, { bill: a.bill, isIntraState: a.isIntraState, userId: a.userId, shortfalls: a.shortfalls })).noteNumber
    : undefined
  return { ...(was ? { removed: was.noteNumber } : {}), ...(raised ? { raised } : {}) }
}

/** The bill-edit answer about its shortage note: kept, replaced, removed or raised. */
export function settledInWords(s: { kept?: string; removed?: string; raised?: string }): string {
  if (s.removed && s.raised) return ` ${s.removed} was replaced by ${s.raised} for what is now short.`
  if (s.removed) return ` ${s.removed} was removed — nothing is billed beyond what arrived any more.`
  if (s.raised) return ` ${s.raised} is waiting in draft for what was billed but did not arrive.`
  return ''
}
