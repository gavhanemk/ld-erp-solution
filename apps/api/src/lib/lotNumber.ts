import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { financialYearOf } from './docNumber'

/**
 * Lot numbers for goods received against a purchase order (5 Dec 2026, the
 * owner's rules).
 *
 * One order, many receipts; one lot per receipt. The receipt's lot is
 * P015-G042-L001-26-27: the order's running number, the receipt's, a lot
 * count of its own, and the financial year of the receipt's date. It is kept
 * on the receipt (GRN.lotNo).
 *
 * Each material on the receipt is an inventory lot under it, numbered in the
 * order it first appears: P015-G042-L001-01-26-27, -02, and so on, kept on
 * the receipt's lines. Two rows of one material (two stores, say) are the same
 * material lot. That is what QC and stock are tracked by, material by
 * material, each traceable to its receipt and order.
 *
 * The lot count never starts again: not with a new year, not with a new
 * order, which is what keeps every lot number unique. It is kept as a number
 * series of its own (docType LOT, no year), so Settings → Document numbering
 * shows where it has got to, and is bumped with an atomic increment inside
 * the receipt's own transaction: two receipts saved at the same moment cannot
 * be given the same lot. A lot, once given, is never changed, and a material
 * number once given under a receipt is never given again (GRN.lotSeq).
 */
export const LOT_DOC_TYPE = 'LOT'

/** The running part of a document number: PO-2627-0018 → 18. */
const runningOf = (number: string) => Number(number.match(/(\d+)\D*$/)?.[1] ?? 0)
const pad = (n: number, width: number) => String(n).padStart(width, '0')

/** The next receipt lot: P015-G042-L001-26-27. */
export async function nextReceiptLot(
  tx: Prisma.TransactionClient,
  doc: { poNumber: string; grnNumber: string; date: Date },
): Promise<string> {
  const company = await tx.company.findFirst({ select: { id: true, fyStartMonth: true } })
  if (!company) throw new AppError('Company profile is not set up yet', 409, 'NO_COMPANY')
  // Opened by the first receipt that needs one; the second of two at once finds it made.
  await tx.numberSeries.createMany({
    data: [{ companyId: company.id, docType: LOT_DOC_TYPE, financialYear: '', prefix: 'L', separator: '-', padding: 3, lastNumber: 0 }],
    skipDuplicates: true,
  })
  const series = await tx.numberSeries.update({
    where: { companyId_docType_financialYear: { companyId: company.id, docType: LOT_DOC_TYPE, financialYear: '' } },
    data: { lastNumber: { increment: 1 } },
    select: { lastNumber: true },
  })
  return receiptLotOf(doc, series.lastNumber, financialYearOf(doc.date, company.fyStartMonth ?? 4))
}

/** P015-G042-L001-26-27, from its order, its receipt, its lot count and its year ("2627"). */
function receiptLotOf(doc: { poNumber: string; grnNumber: string }, lot: number, fy: string): string {
  return `P${pad(runningOf(doc.poNumber), 3)}-G${pad(runningOf(doc.grnNumber), 3)}-L${pad(lot, 3)}-${fy.slice(0, 2)}-${fy.slice(2)}`
}

/**
 * The lot the next receipt will be given, without giving it — for the Receive
 * goods form to show before saving (owner, 9 Dec 2026). A receipt saved in
 * between takes it, so the one saved may come out a number later.
 */
export async function peekReceiptLot(
  tx: Prisma.TransactionClient,
  doc: { poNumber: string; grnNumber: string; date: Date },
): Promise<string> {
  const company = await tx.company.findFirst({ select: { id: true, fyStartMonth: true } })
  if (!company) throw new AppError('Company profile is not set up yet', 409, 'NO_COMPANY')
  const series = await tx.numberSeries.findUnique({
    where: { companyId_docType_financialYear: { companyId: company.id, docType: LOT_DOC_TYPE, financialYear: '' } },
    select: { lastNumber: true },
  })
  return receiptLotOf(doc, (series?.lastNumber ?? 0) + 1, financialYearOf(doc.date, company.fyStartMonth ?? 4))
}

/** A material's lot under its receipt's: P015-G042-L001-26-27, 2 → P015-G042-L001-02-26-27. */
export function materialLot(receiptLot: string, n: number): string {
  const m = receiptLot.match(/^(.*-L\d+)(-\d{2}-\d{2})$/)
  if (!m) throw new AppError(`Lot ${receiptLot} is not in the receipt lot format`, 500, 'BAD_LOT')
  return `${m[1]}-${pad(n, 2)}${m[2]}`
}

/**
 * A roll's key: its material lot with the roll's number put before the year,
 * P015-G042-L001-01-26-27 roll 3 is P015-G042-L001-01-03-26-27 (10 Dec 2026).
 * Two digits, three from 100. A lot without the year part takes the number
 * on the end. Lots themselves are made exactly as before.
 */
export function rollKeyOf(materialLot: string, n: number): string {
  const m = materialLot.match(/^(.*)(-\d{2}-\d{2})$/)
  return m ? `${m[1]}-${pad(n, 2)}${m[2]}` : `${materialLot}-${pad(n, 2)}`
}

/**
 * Each row's lot. A row that brings nothing in has none. A material the
 * receipt already has a lot for (`kept`, by item) keeps it; one new to the
 * receipt gets the next number under the receipt's lot. Rows of one material
 * share its lot.
 */
export function materialLots(
  rows: Array<{ itemId: string; accepted: number }>,
  receiptLot: string | null,
  lastSeq: number,
  kept: Map<string, string> = new Map(),
): { lots: Array<string | null>; lastSeq: number } {
  let seq = lastSeq
  const lots = rows.map((r) => {
    if (r.accepted <= 0) return null
    let lot = kept.get(r.itemId)
    if (!lot) {
      if (!receiptLot) throw new AppError('This receipt has no lot to number its materials under', 500, 'NO_RECEIPT_LOT')
      seq += 1
      lot = materialLot(receiptLot, seq)
      kept.set(r.itemId, lot)
    }
    return lot
  })
  return { lots, lastSeq: seq }
}
