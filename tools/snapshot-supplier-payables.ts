/**
 * A read-only snapshot of everything the supplier advances work must leave
 * untouched: every purchase bill's totals, every supplier payment, and the
 * accounts entries behind them — the PURCHASE_BILL, SUPPLIER_PAYMENT and
 * PURCHASE_NOTE vouchers, each voucher's lines, and each line's bill
 * references — plus every "opening" bill reference (a bill reference with
 * no line: the balance a party owed when the books started).
 *
 * Take one snapshot before any change and another after, then compare them.
 * "0 differences" is the proof that paying an advance, setting it off, and
 * undoing a set-off never altered an existing bill, payment or voucher.
 *
 * Read-only: it runs nothing but SELECTs, and refuses to run against any
 * database whose name does not start with "lderp_restore" or "lderp_demo".
 *
 * From apps/api:
 *
 *   npx tsx ../../tools/snapshot-supplier-payables.ts take <file>
 *   npx tsx ../../tools/snapshot-supplier-payables.ts compare <a> <b>
 *
 * compare prints every differing key and exits 1 if there is even one;
 * it prints "0 differences" and exits 0 when the two files agree.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { prisma } from '../packages/database/src/index'

interface Bill {
  id: string
  billNumber: string
  status: string
  totalAmount: string
  tdsAmount: string
  noteAdjustment: string
  paidAmount: string
  balanceAmount: string
}

// Ruling P1: a FIXED column list — exactly what supplier_payments has on
// origin/main today (packages/database/prisma/schema.prisma, model
// SupplierPayment), minus updatedAt. It has no updatedAt column, so this is
// every column it has; a later migration's new column can never show up
// here as a difference, because it is never selected.
interface Payment {
  id: string
  paymentNumber: string
  supplierId: string
  invoiceId: string | null
  warehouseId: string | null
  bankAccountId: string | null
  paymentDate: string
  amount: string
  tdsAmount: string
  mode: string
  referenceNo: string | null
  chequeNo: string | null
  chequeDate: string | null
  notes: string | null
  status: string
  reversedAt: string | null
  reversedById: string | null
  reversalReason: string | null
  createdById: string
  createdAt: string
}

interface BillRefOut {
  kind: string
  billNo: string
  billDate: string
  amount: string
}

interface VoucherLineOut {
  ledgerId: string
  debit: string
  credit: string
  billRefs: BillRefOut[]
}

interface VoucherOut {
  voucherNo: string
  date: string
  status: string
  narration: string | null
  amount: string
  lines: VoucherLineOut[]
}

interface OpeningRefOut {
  ledgerId: string
  kind: string
  billNo: string
  billDate: string
  amount: string
}

interface Snapshot {
  takenAt: string
  database: string
  bills: Bill[]
  payments: Payment[]
  vouchers: VoucherOut[]
  openingBillRefs: OpeningRefOut[]
}

const SOURCE_TYPES = ['PURCHASE_BILL', 'SUPPLIER_PAYMENT', 'PURCHASE_NOTE'] as const

// Every amount in these tables is Decimal(12,2) or Decimal(14,2) — always
// two places — so a fixed-format string keeps the file byte-identical run
// to run, whatever shape Prisma's Decimal happens to print a value in.
const money = (n: unknown): string | null => (n == null ? null : Number(n).toFixed(2))
const iso = (d: unknown): string | null => (d == null ? null : new Date(d as string | Date).toISOString())

async function assertSafeDatabase(): Promise<string> {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!db.startsWith('lderp_restore') && !db.startsWith('lderp_demo')) {
    throw new Error(`Refusing to run against "${db}": only a lderp_restore… or lderp_demo… database.`)
  }
  return db
}

async function take(): Promise<Snapshot> {
  const database = await assertSafeDatabase()

  const bills: Bill[] = (
    await prisma.purchaseInvoice.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, billNumber: true, status: true, totalAmount: true, tdsAmount: true, noteAdjustment: true, paidAmount: true, balanceAmount: true },
    })
  ).map((b) => ({
    id: b.id,
    billNumber: b.billNumber,
    status: b.status,
    totalAmount: money(b.totalAmount)!,
    tdsAmount: money(b.tdsAmount)!,
    noteAdjustment: money(b.noteAdjustment)!,
    paidAmount: money(b.paidAmount)!,
    balanceAmount: money(b.balanceAmount)!,
  }))

  const payments: Payment[] = (
    await prisma.supplierPayment.findMany({
      orderBy: { id: 'asc' },
      select: {
        id: true, paymentNumber: true, supplierId: true, invoiceId: true, warehouseId: true, bankAccountId: true,
        paymentDate: true, amount: true, tdsAmount: true, mode: true, referenceNo: true, chequeNo: true, chequeDate: true,
        notes: true, status: true, reversedAt: true, reversedById: true, reversalReason: true, createdById: true, createdAt: true,
      },
    })
  ).map((p) => ({
    id: p.id,
    paymentNumber: p.paymentNumber,
    supplierId: p.supplierId,
    invoiceId: p.invoiceId,
    warehouseId: p.warehouseId,
    bankAccountId: p.bankAccountId,
    paymentDate: iso(p.paymentDate)!,
    amount: money(p.amount)!,
    tdsAmount: money(p.tdsAmount)!,
    mode: p.mode,
    referenceNo: p.referenceNo,
    chequeNo: p.chequeNo,
    chequeDate: iso(p.chequeDate),
    notes: p.notes,
    status: p.status,
    reversedAt: iso(p.reversedAt),
    reversedById: p.reversedById,
    reversalReason: p.reversalReason,
    createdById: p.createdById,
    createdAt: iso(p.createdAt)!,
  }))

  const vouchers: VoucherOut[] = (
    await prisma.voucher.findMany({
      where: { sourceType: { in: [...SOURCE_TYPES] } },
      orderBy: [{ voucherNo: 'asc' }, { id: 'asc' }],
      select: {
        voucherNo: true, date: true, status: true, narration: true, amount: true,
        lines: {
          orderBy: { id: 'asc' },
          select: {
            ledgerId: true, debit: true, credit: true,
            billRefs: { orderBy: { id: 'asc' }, select: { kind: true, billNo: true, billDate: true, amount: true } },
          },
        },
      },
    })
  ).map((v) => ({
    voucherNo: v.voucherNo,
    date: iso(v.date)!,
    status: v.status,
    narration: v.narration,
    amount: money(v.amount)!,
    lines: v.lines.map((l) => ({
      ledgerId: l.ledgerId,
      debit: money(l.debit)!,
      credit: money(l.credit)!,
      billRefs: l.billRefs.map((r) => ({ kind: r.kind, billNo: r.billNo, billDate: iso(r.billDate)!, amount: money(r.amount)! })),
    })),
  }))

  // Opening bill references: acc_bill_refs rows whose lineId is null.
  const openingBillRefs: OpeningRefOut[] = (
    await prisma.billRef.findMany({
      where: { lineId: null },
      orderBy: { id: 'asc' },
      select: { ledgerId: true, kind: true, billNo: true, billDate: true, amount: true },
    })
  ).map((r) => ({ ledgerId: r.ledgerId, kind: r.kind, billNo: r.billNo, billDate: iso(r.billDate)!, amount: money(r.amount)! }))

  return { takenAt: new Date().toISOString(), database, bills, payments, vouchers, openingBillRefs }
}

/** Keys each list by `key(row, index)` and reports additions, removals and changed rows. */
function diffList<T>(label: string, key: (row: T, i: number) => string, a: T[], b: T[]): string[] {
  const am = new Map(a.map((r, i) => [key(r, i), r]))
  const bm = new Map(b.map((r, i) => [key(r, i), r]))
  const out: string[] = []
  for (const k of new Set([...am.keys(), ...bm.keys()])) {
    const x = am.get(k)
    const y = bm.get(k)
    if (x === undefined) out.push(`${label} new      ${k}  ${JSON.stringify(y)}`)
    else if (y === undefined) out.push(`${label} gone     ${k}  ${JSON.stringify(x)}`)
    else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${label} changed  ${k}  ${JSON.stringify(x)} → ${JSON.stringify(y)}`)
  }
  return out.sort()
}

function compare(a: Snapshot, b: Snapshot): string[] {
  return [
    ...diffList('bill      ', (r: Bill) => r.id, a.bills, b.bills),
    ...diffList('payment   ', (r: Payment) => r.id, a.payments, b.payments),
    ...diffList('voucher   ', (r: VoucherOut) => r.voucherNo, a.vouchers, b.vouchers),
    ...diffList('openingRef', (_r: OpeningRefOut, i: number) => String(i), a.openingBillRefs, b.openingBillRefs),
  ].sort()
}

async function main() {
  const [cmd, x, y] = process.argv.slice(2)
  if (cmd === 'take' && x) {
    const snap = await take()
    writeFileSync(x, JSON.stringify(snap, null, 1))
    console.log(
      `Snapshot of ${snap.database}: ${snap.bills.length} bills, ${snap.payments.length} payments, ${snap.vouchers.length} vouchers, ${snap.openingBillRefs.length} opening bill references → ${x}`,
    )
  } else if (cmd === 'compare' && x && y) {
    const a: Snapshot = JSON.parse(readFileSync(x, 'utf8'))
    const b: Snapshot = JSON.parse(readFileSync(y, 'utf8'))
    console.log(`Snapshots: ${a.database} ${a.takenAt}  →  ${b.database} ${b.takenAt}`)
    const differences = compare(a, b)
    console.log(`${differences.length} differences`)
    for (const d of differences) console.log(d)
    process.exitCode = differences.length ? 1 : 0
  } else {
    console.error('Usage: snapshot-supplier-payables.ts take <file> | compare <a> <b>')
    process.exitCode = 2
  }
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
