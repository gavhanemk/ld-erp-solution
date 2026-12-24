import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { istDay } from '../lib/cheques'

/**
 * A supplier's old bills, as Purchase → Supplier Payments reads them
 * (Supplier Old Bills Part B, 24 Dec 2026).
 *
 * An old bill is a supplier's bill still unpaid from the old books, brought in
 * through Accounts → Opening (`runBills` in accounts/opening.service.ts): an
 * Accounts bill reference with no voucher line (`lineId` null), kind
 * `NEW_REF`, on the supplier's ledger, its amount signed — negative, a credit,
 * for a supplier's bill. There is no document behind it, so it is not a row of
 * any Purchase table; it is known by its bill number on that ledger.
 *
 * What is owed on one is read exactly the way Accounts reads a party's open
 * bills (`openBills` in accounts/books.service.ts): the sum of every reference
 * on that ledger under that bill number — the old one itself, plus every
 * reference on a POSTED voucher (a payment from Accounts, or from Purchase
 * once Part B posts them) — sign flipped, so a bill still owed reads
 * positive. Both screens therefore always agree.
 *
 * Only bill numbers raised by an old reference are old bills. A bill number
 * raised by a document (a purchase bill's own voucher) is not one, even on the
 * same ledger; an old advance (an opening `ADVANCE` reference) is not one
 * either.
 *
 * Read-only: nothing here writes.
 */

type Tx = Prisma.TransactionClient

/** One old bill, with what is owed on it (dates are India days, 'YYYY-MM-DD'). */
export type OldBill = {
  supplierId: string
  supplierName: string
  ledgerId: string
  /** The bill number exactly as the books keep it. */
  billNo: string
  billDate: string
  dueDate: string | null
  /** The old bill's own amount, as brought in. */
  billAmount: number
  /** What the books show still owed on this bill number. */
  owed: number
  /**
   * A purchase bill of the same supplier, not cancelled, whose number (the one
   * the books use: `supplierInvoiceNo?.trim() || billNumber`) is this old
   * bill's number ignoring case and surrounding spaces. The books match bills
   * by number, so such an old bill cannot safely be paid from Purchase.
   */
  sameAsBill: { id: string; billNumber: string } | null
}

/** Two decimal places, the way money is kept everywhere else in the books. */
const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100

/** The number the books know a purchase bill by — `supplierBillNo` in accounts/posting.service.ts. */
const supplierBillNo = (b: { supplierInvoiceNo: string | null; billNumber: string }) => b.supplierInvoiceNo?.trim() || b.billNumber

/** Two bill numbers are the same number when they match ignoring case and surrounding spaces. */
const numberKey = (billNo: string) => billNo.trim().toLowerCase()

/**
 * Every old bill matching the filter, settled ones included (their `owed` is
 * zero, or below it when the books show more paid than the bill). Always the
 * same three queries, however many suppliers and bills:
 *
 *   1. the old raising references (`lineId` null, `NEW_REF`) on supplier
 *      ledgers, with the ledger's supplier;
 *   2. the sum of every reference under those ledgers and bill numbers — old
 *      ones and those on POSTED vouchers, as `openBills` counts them;
 *   3. those suppliers' purchase bills that are not cancelled, for
 *      `sameAsBill`.
 *
 * Only the first runs when there are no old bills at all, as on live today.
 */
async function readOldBills(tx: Tx, filter: { supplierId?: string; billNo?: string }): Promise<OldBill[]> {
  const raising = await tx.billRef.findMany({
    where: {
      lineId: null,
      kind: 'NEW_REF',
      ...(filter.billNo !== undefined ? { billNo: filter.billNo } : {}),
      // A supplier's ledger: `IS NOT NULL`, or that one supplier.
      ledger: { supplierId: filter.supplierId ?? { not: null } },
    },
    select: {
      ledgerId: true,
      billNo: true,
      billDate: true,
      dueDate: true,
      amount: true,
      ledger: { select: { supplierId: true, supplier: { select: { name: true } } } },
    },
  })
  if (!raising.length) return []

  type Raised = {
    ledgerId: string
    supplierId: string
    supplierName: string
    billNo: string
    billDate: Date
    dueDate: Date | null
    billAmount: number
  }
  const raised = new Map<string, Raised>()
  for (const r of raising) {
    const key = `${r.ledgerId}|${r.billNo}`
    const seen = raised.get(key)
    if (seen) {
      // The import never brings in one bill number twice for a party; if it
      // ever were, the books would add the two, and so does this — dated by
      // the earlier.
      seen.billAmount = round2(seen.billAmount - Number(r.amount))
      if (r.billDate < seen.billDate) {
        seen.billDate = r.billDate
        seen.dueDate = r.dueDate
      }
      continue
    }
    raised.set(key, {
      ledgerId: r.ledgerId,
      supplierId: r.ledger.supplierId as string,
      supplierName: r.ledger.supplier?.name ?? '',
      billNo: r.billNo,
      billDate: r.billDate,
      dueDate: r.dueDate,
      billAmount: round2(-Number(r.amount)),
    })
  }
  const bills = [...raised.values()]

  // Every reference under these bill numbers, summed per ledger and number.
  // The two `in` lists can pair a ledger with another ledger's number; such a
  // sum matches no old bill below and is simply not read.
  const sums = await tx.billRef.groupBy({
    by: ['ledgerId', 'billNo'],
    where: {
      ledgerId: { in: [...new Set(bills.map((b) => b.ledgerId))] },
      billNo: { in: [...new Set(bills.map((b) => b.billNo))] },
      OR: [{ lineId: null }, { line: { voucher: { status: 'POSTED' } } }],
    },
    _sum: { amount: true },
  })
  const sumOf = new Map(sums.map((s) => [`${s.ledgerId}|${s.billNo}`, Number(s._sum.amount ?? 0)]))

  // `status` is never null, so this `not` leaves out only cancelled bills.
  const purchaseBills = await tx.purchaseInvoice.findMany({
    where: { supplierId: { in: [...new Set(bills.map((b) => b.supplierId))] }, status: { not: 'CANCELLED' } },
    orderBy: [{ billDate: 'asc' }, { billNumber: 'asc' }],
    select: { id: true, billNumber: true, supplierInvoiceNo: true, supplierId: true },
  })
  const billWithNumber = new Map<string, { id: string; billNumber: string }>()
  for (const p of purchaseBills) {
    const key = `${p.supplierId}|${numberKey(supplierBillNo(p))}`
    // The earliest such bill, when a supplier has more than one.
    if (!billWithNumber.has(key)) billWithNumber.set(key, { id: p.id, billNumber: p.billNumber })
  }

  return bills
    .sort(
      (a, b) =>
        a.billDate.getTime() - b.billDate.getTime() ||
        a.supplierName.localeCompare(b.supplierName) ||
        a.billNo.localeCompare(b.billNo)
    )
    .map((b) => ({
      supplierId: b.supplierId,
      supplierName: b.supplierName,
      ledgerId: b.ledgerId,
      billNo: b.billNo,
      billDate: istDay(b.billDate),
      dueDate: b.dueDate ? istDay(b.dueDate) : null,
      billAmount: b.billAmount,
      owed: round2(-(sumOf.get(`${b.ledgerId}|${b.billNo}`) ?? 0)),
      sameAsBill: billWithNumber.get(`${b.supplierId}|${numberKey(b.billNo)}`) ?? null,
    }))
}

/**
 * Every old bill still owed, oldest first — every supplier's, or one
 * supplier's when `supplierId` is given. "Still owed" is what Accounts counts
 * as open: at least half a paisa. Three queries whatever the count (see
 * `readOldBills`).
 *
 * When an old bill and a purchase bill in the books carry exactly the same
 * number, the books add the two under that one number, and `owed` here is
 * that sum, as Accounts shows it; `sameAsBill` marks such a bill (and one
 * whose number differs only in case or spaces, which the books keep apart).
 */
export async function openOldBills(tx: Tx, supplierId?: string): Promise<OldBill[]> {
  const all = await readOldBills(tx, { supplierId })
  return all.filter((b) => b.owed >= 0.005)
}

/**
 * One old bill of one supplier, by its number (spaces around it ignored;
 * otherwise exactly as the books keep it). Found even when nothing is owed on
 * it any more — then `owed` is 0, never below — so paying a settled old bill
 * is refused as more than is owed rather than as a bill that does not exist.
 * `OLD_BILL_NOT_FOUND` when the supplier has no old bill of that number.
 */
export async function oldBillOwed(tx: Tx, supplierId: string, billNo: string): Promise<OldBill> {
  const no = billNo.trim()
  const [bill] = await readOldBills(tx, { supplierId, billNo: no })
  if (!bill) {
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { name: true } })
    throw new AppError(`There is no old bill ${no} for ${supplier?.name ?? 'this supplier'}.`, 404, 'OLD_BILL_NOT_FOUND')
  }
  return { ...bill, owed: Math.max(0, bill.owed) }
}

/**
 * Refuses settling from Purchase — a payment, a Book Payment row or an
 * advance set off — an old bill that carries the number of one of the
 * supplier's purchase bills (`sameAsBill`). The books match bills by number,
 * so they would take the two for one bill: what is owed is then the two
 * together, and a payment could clear the wrong one. Such an old bill is paid
 * from Accounts, where the entry says which it settles.
 */
export function refuseSameNumber(bill: OldBill): void {
  if (!bill.sameAsBill) return
  throw new AppError(
    `${bill.billNo} is also the number of purchase bill ${bill.sameAsBill.billNumber}. Pay this old bill from Accounts → Payment.`,
    400,
    'SAME_NUMBER_AS_BILL',
  )
}
