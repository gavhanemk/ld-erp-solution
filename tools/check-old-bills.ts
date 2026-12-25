/**
 * Supplier Old Bills Part B, Task 6: old bills checked end to end against a
 * running test API — the Outstanding list and its Old Bills tile, paying an
 * old bill in part and then the rest, every refusal, money paid partly in
 * Accounts and the rest in Purchase, two clerks at once, Book Payment with old
 * bills, an advance set off against an old bill and a purchase bill together,
 * reversing and deleting, an old-bill payment never taken for an advance, the
 * TDS register, the prints, Accounts → Outstanding agreeing with Purchase
 * after each step, and Accounts → Opening refusing to bring the old bills in
 * again once Purchase has paid one.
 *
 * Old bills are set up for one non-VHAGAR supplier (never "Test Supplier",
 * whose advance the owner is testing) the way Accounts → Opening (`runBills`
 * in accounts/opening.service.ts) stores them: bill references with no
 * voucher line (`lineId` null), kind NEW_REF, the amount negative (a credit),
 * dated before the books start, and the ledger's opening balance set to their
 * total. The supplier must have no payments yet, no old bills and an opening
 * balance of nothing, and at least one purchase bill in the books (its number
 * is used for the same-number refusal). Test purchase bills are made straight
 * in the database and posted the way the bill route posts them, as in
 * check-supplier-advances.ts.
 *
 * Everything it makes is named OBCHK-<run>; at the end, even on failure, it
 * removes only that: its payments, set-offs, vouchers (with their lines, bill
 * references and revisions), test bills, the old bills and the opening balance
 * it set, any ledger its own entries made, and its audit rows, and puts the
 * books' start date back. Then it counts what is left of it (must be 0) and
 * compares every table's row count with the count before the run. The SP
 * number series keeps the numbers it used: gaps on a test copy.
 *
 * Near the end, with the old bills, their payments and set-offs still there,
 * it runs tools/check-accounts-posting.ts (which rolls itself back) and
 * expects it to pass.
 *
 * Refuses any database not named lderp_restore_…_test. Talks to the API at
 * API_URL (default http://localhost:5172/api, this branch's test API), which
 * must be on the same database, with a token signed for an active Super Admin
 * from JWT_SECRET, or from the first line of the file named by
 * JWT_SECRET_FILE. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_oldbills_test?schema=ld_erp" \
 *   JWT_SECRET_FILE=<the test API's secret file, kept outside the repo> \
 *   npx tsx ../../tools/check-old-bills.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import jwt from 'jsonwebtoken'
import { prisma } from '../packages/database/src/index'
import { postDocument, postWithin } from '../apps/api/src/services/accounts/posting.service'
import { dayText } from '../apps/api/src/services/accounts/books.service'

const API = (process.env.API_URL || 'http://localhost:5172/api').replace(/\/+$/, '')
const RUN = Date.now().toString(36).toUpperCase()
const TAG = `OBCHK-${RUN}`

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)?.slice(0, 900)}` : ''}`)
}
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
const n = (v: unknown) => Number(v ?? 0)
const inr = (v: number) => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// ── Days, as the books keep them: an Indian day, stored at midnight UTC ──────
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const addDays = (ymd: string, d: number) => new Date(new Date(`${ymd}T00:00:00Z`).getTime() + d * 86_400_000).toISOString().slice(0, 10)
const dayValue = (ymd: string) => new Date(`${ymd}T00:00:00Z`)
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)
const fyOf = (ymd: string) => {
  const y = Number(ymd.slice(0, 4)) - (Number(ymd.slice(5, 7)) >= 4 ? 0 : 1)
  return `${String(y).slice(2)}${String(y + 1).slice(2)}`
}
const dmy = (ymd: string) => `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}-${ymd.slice(0, 4)}`
const TODAY = istToday()
const BILL_DAY = addDays(TODAY, -20) // the test purchase bills
const ADV_DAY = addDays(TODAY, -10) // the advance

// ── The API ─────────────────────────────────────────────────────────────────
let token = ''
type Res = { status: number; body: any }
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const short = (r: Res) => ({ status: r.status, code: r.body?.code, message: r.body?.message, errors: r.body?.errors?.map((e: any) => e.message) })

function jwtSecret(): string {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET
  if (process.env.JWT_SECRET_FILE) return readFileSync(process.env.JWT_SECRET_FILE, 'utf8').split(/\r?\n/)[0].replace(/^﻿/, '').trim()
  throw new Error('Set JWT_SECRET, or JWT_SECRET_FILE to a file whose first line is the test API secret')
}

// ── What this run made or changed, for the clean-up ─────────────────────────
const made = {
  billIds: [] as string[],
  paymentIds: new Set<string>(),
  voucherIds: new Set<string>(),
  oldRefIds: new Set<string>(),
}
let started = new Date()
let ledgersBefore = new Set<string>()
let companyId = ''
let startBefore: Date | null = null
let startChanged = false
let supplierId = ''
let supplierLedgerId = ''
let openingBefore = 0
let openingChanged = false
let adminId = ''

async function tableCounts(): Promise<Map<string, number>> {
  const tables = await prisma.$queryRawUnsafe<Array<{ t: string }>>(
    `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'ld_erp' AND table_type = 'BASE TABLE' ORDER BY 1`,
  )
  const out = new Map<string, number>()
  for (const { t } of tables) {
    const [row] = await prisma.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM ld_erp."${t}"`)
    out.set(t, row.c)
  }
  return out
}

// ── Reading the books ───────────────────────────────────────────────────────
async function paymentVoucher(paymentId: string) {
  return prisma.voucher.findUnique({
    where: { sourceType_sourceId: { sourceType: 'SUPPLIER_PAYMENT', sourceId: paymentId } },
    include: {
      lines: { orderBy: { sortOrder: 'asc' }, include: { billRefs: true, ledger: { select: { systemKey: true, supplierId: true, name: true } } } },
    },
  })
}
type V = NonNullable<Awaited<ReturnType<typeof paymentVoucher>>>
const refsOf = (v: V | null) => (v?.lines ?? []).flatMap((l) => l.billRefs.map((r) => `${r.kind} ${r.billNo} ${n(r.amount).toFixed(2)}`)).sort()
const refDay = (v: V | null, billNo: string) => {
  const r = (v?.lines ?? []).flatMap((l) => l.billRefs).find((x) => x.billNo === billNo)
  return r ? istDay(r.billDate) : null
}
const balanced = (v: V | null) => {
  if (!v) return false
  const dr = r2(v.lines.reduce((t, l) => t + n(l.debit), 0))
  const cr = r2(v.lines.reduce((t, l) => t + n(l.credit), 0))
  return dr === cr && dr === r2(n(v.amount))
}
const billNow = (id: string) =>
  prisma.purchaseInvoice.findUniqueOrThrow({ where: { id }, select: { paidAmount: true, balanceAmount: true, status: true } }).then((b) => ({
    paid: n(b.paidAmount),
    balance: n(b.balanceAmount),
    status: b.status,
  }))

type Supplier = { id: string; code: string; name: string; ledgerId: string; ledgerName: string }

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (!/^lderp_restore_.*_test$/.test(db)) {
    console.error(`Refusing to run against "${db}": only a lderp_restore_…_test database.`)
    process.exit(1)
  }
  console.log(`database ${db} · API ${API} · run ${TAG} · today ${TODAY}`)

  const admin = await prisma.user.findFirst({
    where: { status: 'ACTIVE', role: { name: 'Super Admin' } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, email: true, name: true, roleId: true, role: { select: { name: true } } },
  })
  if (!admin) throw new Error('no active Super Admin on this database')
  adminId = admin.id
  token = jwt.sign({ id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role.name }, jwtSecret(), { expiresIn: '30m' })

  // The supplier: not VHAGAR, not Test Supplier, a bill-wise ledger with no old bills and no
  // opening balance, no payments and no pending TDS yet, no TDS section of its own, and at least
  // one purchase bill (not cancelled, of no VHAGAR order) whose voucher is in the books.
  const candidates = await prisma.supplier.findMany({
    where: {
      isActive: true,
      tdsSectionId: null,
      payments: { none: {} },
      NOT: [{ name: { contains: 'VHAGAR', mode: 'insensitive' } }, { name: { equals: 'Test Supplier', mode: 'insensitive' } }],
    },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true },
  })
  let S: Supplier | null = null
  let sameBill: { id: string; billNumber: string; number: string; balance: number } | null = null
  const cleanOnes: Supplier[] = []
  for (const s of candidates) {
    if (/vhagar/i.test(s.code ?? '')) continue
    const l = await prisma.ledger.findUnique({ where: { supplierId: s.id }, select: { id: true, name: true, billWise: true, openingBalance: true } })
    if (!l || !l.billWise || n(l.openingBalance) !== 0) continue
    if ((await prisma.billRef.count({ where: { ledgerId: l.id, lineId: null } })) > 0) continue
    if ((await prisma.pendingTds.count({ where: { supplierId: s.id } })) > 0) continue
    const sup = { id: s.id, code: s.code ?? '', name: s.name, ledgerId: l.id, ledgerName: l.name }
    const bills = await prisma.purchaseInvoice.findMany({
      where: { supplierId: s.id, status: { not: 'CANCELLED' }, NOT: { po: { brand: { name: { contains: 'VHAGAR', mode: 'insensitive' } } } } },
      orderBy: { billNumber: 'asc' },
      select: { id: true, billNumber: true, supplierInvoiceNo: true, balanceAmount: true },
    })
    let inBooks: (typeof bills)[number] | undefined
    for (const b of bills) {
      const v = await prisma.voucher.findUnique({ where: { sourceType_sourceId: { sourceType: 'PURCHASE_BILL', sourceId: b.id } }, select: { status: true } })
      if (v?.status === 'POSTED' && b.supplierInvoiceNo?.trim()) {
        inBooks = b
        break
      }
    }
    if (!S && inBooks) {
      S = sup
      sameBill = { id: inBooks.id, billNumber: inBooks.billNumber, number: inBooks.supplierInvoiceNo!.trim(), balance: n(inBooks.balanceAmount) }
    } else if (!bills.length && cleanOnes.length < 1) cleanOnes.push(sup)
    if (S && cleanOnes.length) break
  }
  if (!S || !sameBill) throw new Error('need an active non-VHAGAR supplier (not Test Supplier) with a purchase bill in the books and no payments, old bills or opening balance')
  if (!cleanOnes.length) throw new Error('need a second active non-VHAGAR supplier with a ledger and no bills')
  const S2 = cleanOnes[0]
  supplierId = S.id
  supplierLedgerId = S.ledgerId
  console.log(`supplier ${S.code} ${S.name} · same-number bill ${sameBill.billNumber} (${sameBill.number}) · other supplier ${S2.code} ${S2.name}`)

  // An item whose purchase ledger is already in the books (a raw material, not an expense head).
  const cats = new Map((await prisma.itemCategory.findMany({ select: { id: true, name: true, parentId: true, itemGroup: true } })).map((c) => [c.id, c]))
  const purchaseCats = new Set((await prisma.ledger.findMany({ where: { systemKey: { startsWith: 'PURCHASE_CAT:' } }, select: { systemKey: true } })).map((l) => l.systemKey!.slice('PURCHASE_CAT:'.length)))
  const items = await prisma.item.findMany({ where: { isActive: true, NOT: { name: { contains: 'VHAGAR', mode: 'insensitive' } } }, select: { id: true, name: true, categoryId: true }, orderBy: { createdAt: 'asc' }, take: 500 })
  const item = items.find((i) => {
    const chain = []
    for (let c = cats.get(i.categoryId); c && chain.length < 10; c = c.parentId ? cats.get(c.parentId) : undefined) chain.push(c)
    const top = chain[chain.length - 1]
    return top && top.itemGroup !== 'FIXED_ASSETS' && !chain.some((c) => /expense/i.test(c.name)) && purchaseCats.has(top.id)
  })
  if (!item) throw new Error('no item whose purchase ledger is already in the books')
  const section = await prisma.tdsSection.findFirst({ where: { section: '194C', isActive: true }, orderBy: { id: 'asc' }, select: { id: true, section: true } })
  if (!section) throw new Error('no active 194C section in Masters')
  const cash = await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'CASH' }, select: { id: true } })

  const company = await prisma.company.findFirstOrThrow({ select: { id: true, booksLockedUpTo: true, booksStartDate: true } })
  companyId = company.id
  startBefore = company.booksStartDate
  if (!company.booksStartDate) throw new Error('the books have no start date on this copy')
  if (company.booksLockedUpTo && istDay(company.booksLockedUpTo) >= BILL_DAY) throw new Error(`the books are closed up to ${istDay(company.booksLockedUpTo)}; this check needs ${BILL_DAY} open`)
  openingBefore = n((await prisma.ledger.findUniqueOrThrow({ where: { id: S.ledgerId }, select: { openingBalance: true } })).openingBalance)

  // Accounts makes its standard chart on first use; done before counting, so the count is only this run's.
  await call('GET', `/accounts/outstanding?side=payable&asOn=${TODAY}`)
  // What Outstanding says for suppliers that will have no old bills, before anything is made.
  const before = {
    all: await call('GET', '/purchase/payments/outstanding'),
    other: await call('GET', `/purchase/payments/outstanding?supplierId=${S2.id}`),
    testSupplier: await prisma.supplier.findFirst({ where: { name: 'Test Supplier' }, select: { id: true } }).then((t) => (t ? call('GET', `/purchase/payments/outstanding?supplierId=${t.id}`) : null)),
  }
  if (before.all.status !== 200) throw new Error(`the API at ${API} did not answer (${before.all.status}) — is it running, on this database?`)
  const countsBefore = await tableCounts()
  ledgersBefore = new Set((await prisma.ledger.findMany({ select: { id: true } })).map((l) => l.id))
  started = new Date(Date.now() - 1000)

  try {
    await run({ S, S2, sameBill, admin, item, section, cash, booksStart: istDay(company.booksStartDate), before })
  } catch (e) {
    check('the run finished without an unexpected error', false, String((e as Error)?.stack ?? e).slice(0, 900))
  } finally {
    await cleanUp(countsBefore)
  }
  console.log(`\n${pass} passed, ${fail} failed`)
}

type Ctx = {
  S: Supplier
  S2: Supplier
  sameBill: { id: string; billNumber: string; number: string; balance: number }
  admin: { id: string }
  item: { id: string }
  section: { id: string; section: string }
  cash: { id: string }
  booksStart: string
  before: { all: Res; other: Res; testSupplier: Res | null }
}
type Bill = { id: string; billNumber: string; no: string; total: number }
type Old = { billNo: string; billDate: string; dueDate: string | null; amount: number }

async function run({ S, S2, sameBill, admin, item, section, cash, booksStart, before }: Ctx) {
  // ── Test purchase bills, made and posted as the bill route posts them ───────
  const bills: Record<string, Bill> = {}
  const spec: Array<{ key: string; total: number; theirNo?: string }> = [
    { key: 'A', total: 5000 }, // Book Payment beside an old bill
    { key: 'B', total: 3000 }, // Book Payment without old bills, as before
    { key: 'C', total: 5000 }, // set off with an old bill
    // Same number as an old bill, but in lower case with a space after it ("inv-15" vs "INV-15 ").
    { key: 'V', total: 1000, theirNo: `${TAG.toLowerCase()}-inv-15 ` },
  ]
  for (const b of spec) {
    const no = `${TAG}-${b.key}`
    const bill = await prisma.purchaseInvoice.create({
      data: {
        billNumber: no,
        supplierInvoiceNo: b.theirNo ?? no,
        supplierId: S.id,
        billDate: dayValue(BILL_DAY),
        subtotal: b.total,
        taxableAmount: b.total,
        totalAmount: b.total,
        tdsAmount: 0,
        tdsAuto: false,
        balanceAmount: b.total,
        status: 'UNPAID',
        notes: `TEST ${TAG}`,
        createdById: admin.id,
        lines: { create: [{ itemId: item.id, description: `TEST ${TAG}`, qty: 1, unitPrice: b.total, taxableValue: b.total, amount: b.total, gstRate: 0 }] },
      },
      select: { id: true, billNumber: true, supplierInvoiceNo: true },
    })
    made.billIds.push(bill.id)
    bills[b.key] = { id: bill.id, billNumber: bill.billNumber, no: bill.supplierInvoiceNo!.trim() || bill.billNumber, total: b.total }
  }
  const posted = await prisma.$transaction(async (tx) => Promise.all(Object.values(bills).map((b) => postDocument(tx, 'PURCHASE_BILL', b.id, admin.id))), { timeout: 60_000, maxWait: 10_000 })
  check('setup: the test purchase bills post to the books', posted.every((r) => r === 'created'), posted)
  const { A, B, C, V: VB } = bills
  const seen = await call('GET', `/purchase/bills/${A.id}`)
  if (seen.status !== 200) throw new Error(`the API at ${API} cannot see the test bills — is it on this database? (${seen.status})`)

  // ── The old bills, stored as Accounts → Opening stores them ─────────────────
  const old = (key: string, daysBefore: number, amount: number, dueAfter: number | null = null): Old => {
    const billDate = addDays(booksStart, -daysBefore)
    return { billNo: `${TAG}-${key}`, billDate, dueDate: dueAfter === null ? null : addDays(billDate, dueAfter), amount }
  }
  const OB1 = old('OB1', 50, 5000, 30) // paid in part, then the rest
  const OB2 = old('OB2', 31, 8000) // paid partly in Accounts, the rest in Purchase
  const OB3 = old('OB3', 76, 4000, 30) // two clerks at once; then reversed
  const OB4 = old('OB4', 12, 6000, 30) // Book Payment
  const OB5 = old('OB5', 27, 3000) // set off with a purchase bill
  const OB6 = old('OB6', 40, 2000) // paid with TDS
  const OB7 = old('OB7', 7, 1500) // paid, then deleted
  const oldBills = [OB1, OB2, OB3, OB4, OB5, OB6, OB7]
  const addOldBills = async (list: Old[]) => {
    for (const o of list) {
      const ref = await prisma.billRef.create({
        data: { ledgerId: S.ledgerId, lineId: null, kind: 'NEW_REF', billNo: o.billNo, billDate: dayValue(o.billDate), dueDate: o.dueDate ? dayValue(o.dueDate) : null, amount: -o.amount },
        select: { id: true },
      })
      made.oldRefIds.add(ref.id)
    }
    openingChanged = true
    await prisma.ledger.update({ where: { id: S.ledgerId }, data: { openingBalance: { decrement: r2(list.reduce((t, o) => t + o.amount, 0)) } } })
  }
  const removeOldBills = async (list: Old[]) => {
    const refs = await prisma.billRef.findMany({ where: { ledgerId: S.ledgerId, lineId: null, billNo: { in: list.map((o) => o.billNo) } }, select: { id: true } })
    await prisma.billRef.deleteMany({ where: { id: { in: refs.map((r) => r.id) } } })
    for (const r of refs) made.oldRefIds.delete(r.id)
    await prisma.ledger.update({ where: { id: S.ledgerId }, data: { openingBalance: { increment: r2(list.reduce((t, o) => t + o.amount, 0)) } } })
  }
  await addOldBills(oldBills)
  const opening = n((await prisma.ledger.findUniqueOrThrow({ where: { id: S.ledgerId }, select: { openingBalance: true } })).openingBalance)
  check(`setup: ${oldBills.length} old bills on ${S.name}'s ledger (no voucher line, NEW_REF, negative), opening balance their total (${inr(opening)})`, opening === r2(openingBefore - 29500) && (await prisma.billRef.count({ where: { ledgerId: S.ledgerId, lineId: null, kind: 'NEW_REF' } })) === 7)

  // ── Reading what both screens say ───────────────────────────────────────────
  const outstandingOf = (id: string) => call('GET', `/purchase/payments/outstanding?supplierId=${id}`)
  const owedNow = async (o: Old) => ((await outstandingOf(S.id)).body?.oldBills ?? []).find((x: any) => x.billNo === o.billNo)?.owed ?? null
  // A purchase bill of S in Purchase but not in the books (no posted voucher on this copy — a gap
  // from before this work) cannot be in Accounts; it is named once and left out of Purchase's side.
  const notInBooks: Array<{ billNumber: string; balance: number }> = []
  for (const b of await prisma.purchaseInvoice.findMany({ where: { supplierId: S.id, status: { in: ['UNPAID', 'PARTIAL'] } }, select: { id: true, billNumber: true, balanceAmount: true } })) {
    const v = await prisma.voucher.findUnique({ where: { sourceType_sourceId: { sourceType: 'PURCHASE_BILL', sourceId: b.id } }, select: { status: true } })
    if (v?.status !== 'POSTED') notInBooks.push({ billNumber: b.billNumber, balance: n(b.balanceAmount) })
  }
  const gap = r2(notInBooks.reduce((t, b) => t + b.balance, 0))
  console.log(`  (left out of Purchase's side: ${notInBooks.map((b) => `${b.billNumber} ${inr(b.balance)}`).join(', ') || 'nothing'} — in Purchase with no voucher in this copy)`)
  check('setup: no test bill is among the bills not in the books', notInBooks.every((b) => !b.billNumber.startsWith(TAG)))

  const sameOutstanding = async (step: string) => {
    const acc = await call('GET', `/accounts/outstanding?side=payable&asOn=${TODAY}`)
    const party = (acc.body?.data?.parties ?? []).find((p: any) => p.ledgerId === S.ledgerId)
    const accounts = r2(n(party?.net))
    const out = await outstandingOf(S.id)
    const billsOwed = r2(n(out.body?.summary?.totalOutstanding))
    const payable = (out.body?.oldBills ?? []).filter((o: any) => !o.sameAsBill)
    const oldOwed = r2(payable.reduce((t: number, o: any) => t + n(o.owed), 0))
    const left = r2((out.body?.advances ?? []).filter((a: any) => a.supplierId === S.id).reduce((t: number, a: any) => t + n(a.left), 0))
    const purchase = r2(billsOwed - gap + oldOwed - left)
    // Bill by bill too: each old bill Purchase lists is owed the same in Accounts, and Accounts
    // shows no other old bill owed.
    const accBills = new Map<string, number>((party?.bills ?? []).map((b: any) => [b.billNo, n(b.amount)]))
    const ours = new Set(oldBills.map((o) => o.billNo))
    const byBill = payable.every((o: any) => accBills.get(o.billNo) === n(o.owed)) && [...accBills.keys()].filter((k) => ours.has(k)).every((k) => payable.some((o: any) => o.billNo === k))
    check(
      `Accounts → Outstanding equals Purchase (bills ${inr(r2(billsOwed - gap))} + old bills ${inr(oldOwed)} − advance ${inr(left)}), bill by bill — ${step}`,
      acc.status === 200 && out.status === 200 && accounts === purchase && byBill,
      { accounts, billsOwed, gap, oldOwed, left, purchase, byBill, accBills: [...accBills].filter(([k]) => ours.has(k)), payable: payable.map((o: any) => [o.billNo, o.owed]) },
    )
  }
  await sameOutstanding('old bills set up')

  // ── Outstanding lists them; the Old Bills tile ──────────────────────────────
  const out0 = await outstandingOf(S.id)
  const expected = [...oldBills]
    .sort((a, b) => a.billDate.localeCompare(b.billDate) || a.billNo.localeCompare(b.billNo))
    .map((o) => ({ supplierId: S.id, supplierName: S.name, ledgerId: S.ledgerId, billNo: o.billNo, billDate: o.billDate, dueDate: o.dueDate, billAmount: o.amount, owed: o.amount, sameAsBill: null }))
  check('Outstanding lists the old bills oldest first, with their dates, amounts and what is owed', out0.status === 200 && same(out0.body?.oldBills, expected), { got: out0.body?.oldBills, expected })
  const all0 = await call('GET', '/purchase/payments/outstanding')
  check('…and the same list for all suppliers (no other old bills on this copy)', same(all0.body?.oldBills, expected))
  // The Old Bills tile (payments/page.tsx): count and amount of the old bills not sharing a purchase bill's number.
  const tile = (list: any[]) => {
    const payable = (list ?? []).filter((o) => !o.sameAsBill)
    return { count: payable.length, amount: r2(payable.reduce((t, o) => t + n(o.owed), 0)), fromAccounts: (list ?? []).length - payable.length }
  }
  check('the Old Bills tile reads 7 bills · ₹29,500.00, none to pay from Accounts', same(tile(out0.body?.oldBills), { count: 7, amount: 29500, fromAccounts: 0 }) && same(tile(all0.body?.oldBills), { count: 7, amount: 29500, fromAccounts: 0 }), tile(out0.body?.oldBills))

  // Accounts → Opening would still take a fresh sheet of these bills: nothing has been paid on them yet.
  const sheet = () => {
    const rows = ['Party*,Bill no*,Bill date*,Due date,Amount still unpaid*,Bill or advance']
    for (const o of oldBills) rows.push(`"${S.ledgerName}",${o.billNo},${dmy(o.billDate)},${o.dueDate ? dmy(o.dueDate) : ''},${o.amount},Bill`)
    return { fileName: `${TAG}-old-bills.csv`, file: Buffer.from(rows.join('\r\n'), 'utf8').toString('base64') }
  }
  const preview0 = await call('POST', '/accounts/opening/bills', sheet())
  check('Accounts → Opening: the sheet of these old bills reads with no problems while nothing is paid on them', preview0.status === 200 && preview0.body?.data?.summary?.problems === 0 && preview0.body?.data?.summary?.bills === 7, { status: preview0.status, summary: preview0.body?.data?.summary, problems: (preview0.body?.data?.rows ?? []).flatMap((r: any) => r.problems) })

  // ── Paying an old bill ──────────────────────────────────────────────────────
  const payOld = async (body: Record<string, unknown>) => {
    const r = await call('POST', '/purchase/payments/old-bill', { supplierId: S.id, mode: 'CASH', paymentDate: TODAY, notes: `TEST ${TAG}`, ...body })
    if (r.body?.data?.id) made.paymentIds.add(r.body.data.id)
    return r
  }
  const paymentsOfS = () => prisma.supplierPayment.count({ where: { supplierId: S.id } })
  const refused = async (name: string, r: Res, status: number, code: string, message?: string) =>
    check(name, r.status === status && r.body?.code === code && (message === undefined || r.body?.message === message), short(r))

  // Refusals before anything is paid.
  await refused('OLD_BILL_NOT_FOUND: a number the supplier has no old bill of', await payOld({ billNo: `${TAG}-NONE`, amount: 100 }), 404, 'OLD_BILL_NOT_FOUND', `There is no old bill ${TAG}-NONE for ${S.name}.`)
  await refused("OLD_BILL_NOT_FOUND: another supplier's old bill number", await payOld({ supplierId: S2.id, billNo: OB1.billNo, amount: 100 }), 404, 'OLD_BILL_NOT_FOUND', `There is no old bill ${OB1.billNo} for ${S2.name}.`)
  await refused(
    'OLD_BILL_NOT_FOUND: the books keep a bill number\'s case — the same number in lower case is not found',
    await payOld({ billNo: OB1.billNo.toLowerCase(), amount: 100 }),
    404,
    'OLD_BILL_NOT_FOUND',
  )
  await refused(`OVERPAYMENT: one paisa more than the whole old bill (5,000.01 of 5,000)`, await payOld({ billNo: OB1.billNo, amount: 5000.01 }), 400, 'OVERPAYMENT', `That is more than is owed — only ${inr(5000)} is left on old bill ${OB1.billNo}.`)
  await refused(
    `BEFORE_BOOKS_START: dated ${addDays(booksStart, -1)}, the day before the books start`,
    await payOld({ billNo: OB1.billNo, amount: 100, paymentDate: addDays(booksStart, -1) }),
    400,
    'BEFORE_BOOKS_START',
    `The books start on ${dayText(booksStart)}. A payment made before then belongs in Accounts → Opening.`,
  )
  await refused('TDS_SECTION_NEEDED: tax deducted, and neither the window nor the supplier has a section', await payOld({ billNo: OB6.billNo, amount: 1800, tdsAmount: 200 }), 400, 'TDS_SECTION_NEEDED', 'Pick the TDS section this tax was deducted under.')
  // An old bill dated after the payment: possible once the books start is moved earlier than the old bills.
  const EARLY_START = addDays(OB3.billDate, -10)
  startChanged = true
  await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: dayValue(EARLY_START) } })
  try {
    await refused(
      `PAYMENT_BEFORE_BILL: books start moved to ${EARLY_START}; paying ${OB1.billNo} (dated ${OB1.billDate}) on ${addDays(OB1.billDate, -5)}`,
      await payOld({ billNo: OB1.billNo, amount: 100, paymentDate: addDays(OB1.billDate, -5) }),
      400,
      'PAYMENT_BEFORE_BILL',
      `Old bill ${OB1.billNo} is dated after this payment. Check the date.`,
    )
  } finally {
    await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: startBefore } })
    startChanged = false
  }
  check('…the books start is back as it was, and none of the refusals saved a payment', (await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { booksStartDate: true } })).booksStartDate?.getTime() === startBefore?.getTime() && (await paymentsOfS()) === 0)

  // Part, then the rest: 5,000 → 2,000 → gone.
  const p1r = await payOld({ billNo: `  ${OB1.billNo}  `, amount: 3000 })
  const p1 = p1r.body?.data
  check(
    'pay 3,000 of old bill OB1 (its number sent with spaces around it) → 201, the number saved as the books keep it, no purchase bill',
    p1r.status === 201 && p1?.openingBillNo === OB1.billNo && p1?.invoiceId === null && p1r.body?.message === `${p1?.paymentNumber}: ${inr(3000)} paid against old bill ${OB1.billNo} of ${S.name}.`,
    short(p1r),
  )
  if (!p1?.id) throw new Error('the first old-bill payment did not save')
  if (!(await prisma.supplierPayment.findUnique({ where: { id: p1.id } }))) throw new Error(`the API at ${API} is not on this database`)
  let v = await paymentVoucher(p1.id)
  check(
    'its voucher: supplier Dr 3,000 with one AGAINST_REF on the old bill number (dated as the old bill), cash Cr, "Paid to … against old bill …"',
    same(refsOf(v), [`AGAINST_REF ${OB1.billNo} 3000.00`]) && refDay(v, OB1.billNo) === OB1.billDate && v?.narration === `Paid to ${S.name} against old bill ${OB1.billNo}` && v?.status === 'POSTED' && balanced(v) && n(v?.lines.find((l) => l.ledgerId === S.ledgerId)?.debit) === 3000 && n(v?.lines.find((l) => l.ledgerId === cash.id)?.credit) === 3000,
    { refs: refsOf(v), narration: v?.narration },
  )
  check('OB1 owed 5,000 → 2,000', (await owedNow(OB1)) === 2000)
  await sameOutstanding('3,000 paid on OB1')

  // Accounts → Opening refuses to bring the old bills in again now Purchase has paid one.
  const preview1 = await call('POST', '/accounts/opening/bills', sheet())
  const problems1 = (preview1.body?.data?.rows ?? []).flatMap((r: any) => r.problems as string[])
  const named = `${S.ledgerName}'s old bills have money against them already — ${OB1.billNo} (${p1.paymentNumber}) — so they cannot be replaced. Cancel that voucher first.`
  check(
    `re-import refused after a Purchase payment: the preview names ${OB1.billNo} (${p1.paymentNumber}) on every row`,
    preview1.status === 200 && preview1.body?.data?.summary?.problems === 7 && (preview1.body?.data?.rows ?? []).every((r: any) => (r.problems as string[]).some((p) => p.replace(/\.$/, '') === named.replace(/\.$/, ''))),
    { summary: preview1.body?.data?.summary, sample: problems1.slice(0, 2) },
  )
  const refsBefore = JSON.stringify(await prisma.billRef.findMany({ where: { ledgerId: S.ledgerId, lineId: null }, orderBy: { billNo: 'asc' }, select: { id: true, billNo: true, amount: true, billDate: true } }))
  const confirm1 = await call('POST', '/accounts/opening/bills', { ...sheet(), confirm: true })
  const refsAfter = JSON.stringify(await prisma.billRef.findMany({ where: { ledgerId: S.ledgerId, lineId: null }, orderBy: { billNo: 'asc' }, select: { id: true, billNo: true, amount: true, billDate: true } }))
  const openingNow = n((await prisma.ledger.findUniqueOrThrow({ where: { id: S.ledgerId }, select: { openingBalance: true } })).openingBalance)
  check('…and bringing it in anyway (confirm) → 400 SHEET_PROBLEMS; the old bills and the opening balance untouched', confirm1.status === 400 && confirm1.body?.code === 'SHEET_PROBLEMS' && refsAfter === refsBefore && openingNow === opening, { confirm: short(confirm1), same: refsAfter === refsBefore, openingNow })

  await refused('OVERPAYMENT: one paisa over what is left (2,000.01 of 2,000)', await payOld({ billNo: OB1.billNo, amount: 2000.01 }), 400, 'OVERPAYMENT', `That is more than is owed — only ${inr(2000)} is left on old bill ${OB1.billNo}.`)
  const p2r = await payOld({ billNo: OB1.billNo, amount: 2000 })
  const p2 = p2r.body?.data
  check('pay the rest (2,000) → 201', p2r.status === 201 && p2?.openingBillNo === OB1.billNo, short(p2r))
  v = p2?.id ? await paymentVoucher(p2.id) : null
  check('its voucher: AGAINST_REF on OB1 for 2,000, balanced', same(refsOf(v), [`AGAINST_REF ${OB1.billNo} 2000.00`]) && balanced(v), refsOf(v))
  check('OB1 owed 2,000 → gone from Outstanding', (await owedNow(OB1)) === null)
  await refused('OVERPAYMENT: paying a settled old bill', await payOld({ billNo: OB1.billNo, amount: 1 }), 400, 'OVERPAYMENT', `Nothing is owed on old bill ${OB1.billNo} — it is already settled.`)
  await sameOutstanding('OB1 paid in full')

  // The prints.
  const print1 = await call('GET', `/purchase/payments/${p1.id}/print`)
  const print2 = p2?.id ? await call('GET', `/purchase/payments/${p2.id}/print`) : null
  const pp1 = print1.body?.data?.payment
  const pp2 = print2?.body?.data?.payment
  check(
    'payment print shows the old bill: number, date, owed before it (5,000 for the first, 2,000 for the second); no purchase bill, no advance block',
    print1.status === 200 && same(pp1?.oldBill, { billNo: OB1.billNo, billDate: OB1.billDate, balanceBefore: 5000 }) && pp1?.invoice === null && !('advance' in (pp1 ?? {})) && same(pp2?.oldBill, { billNo: OB1.billNo, billDate: OB1.billDate, balanceBefore: 2000 }),
    { first: pp1?.oldBill, second: pp2?.oldBill, keys: Object.keys(pp1 ?? {}) },
  )

  // ── A save that cannot post an old-bill payment is refused (service level) ──
  // The old bill taken out from under a payment of it, inside a transaction that is always rolled
  // back: posting that payment must stop the save (OLD_BILL_NOT_IN_BOOKS), not leave it unposted.
  // Through the routes this cannot be reached — they read the same old bill first and refuse
  // with OLD_BILL_NOT_FOUND — so postWithin is called as the routes call it.
  const ROLLBACK = new Error('ROLLBACK')
  let notInBooksCode = ''
  try {
    await prisma.$transaction(async (tx) => {
      await tx.billRef.deleteMany({ where: { ledgerId: S.ledgerId, lineId: null, billNo: OB1.billNo } })
      try {
        await postWithin(tx, 'SUPPLIER_PAYMENT', p1.id, admin.id)
        notInBooksCode = 'posted'
      } catch (e) {
        notInBooksCode = (e as { code?: string }).code ?? String(e)
      }
      throw ROLLBACK
    })
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const p1Voucher = await paymentVoucher(p1.id)
  check(
    'OLD_BILL_NOT_IN_BOOKS: with the old bill gone (rolled back), posting its payment from inside a save is refused, not skipped',
    notInBooksCode === 'OLD_BILL_NOT_IN_BOOKS' && same(refsOf(p1Voucher), [`AGAINST_REF ${OB1.billNo} 3000.00`]) && (await prisma.billRef.count({ where: { ledgerId: S.ledgerId, lineId: null, billNo: OB1.billNo } })) === 1,
    notInBooksCode,
  )

  // ── Part paid in Accounts, the rest in Purchase ─────────────────────────────
  const accPay = await prisma.voucher.create({
    data: {
      kind: 'PAYMENT',
      voucherNo: `${TAG}-AP`,
      financialYear: fyOf(TODAY),
      date: dayValue(TODAY),
      narration: `TEST ${TAG}: part of old bill ${OB2.billNo} paid in Accounts`,
      amount: 3000,
      mode: 'CASH',
      status: 'POSTED',
      sourceType: null,
      sourceId: null,
      createdById: admin.id,
      lines: {
        create: [
          {
            ledgerId: S.ledgerId,
            debit: 3000,
            credit: 0,
            sortOrder: 0,
            billRefs: { create: [{ ledgerId: S.ledgerId, kind: 'AGAINST_REF', billNo: OB2.billNo, billDate: dayValue(OB2.billDate), amount: 3000 }] },
          },
          { ledgerId: cash.id, debit: 0, credit: 3000, sortOrder: 1 },
        ],
      },
    },
    select: { id: true },
  })
  made.voucherIds.add(accPay.id)
  check('part paid in Accounts, rest in Purchase: a posted Accounts Payment of 3,000 against OB2 leaves 5,000 owed', (await owedNow(OB2)) === 5000)
  await sameOutstanding('3,000 of OB2 paid in Accounts')
  await refused('…Purchase refuses one paisa more than the rest (5,000.01)', await payOld({ billNo: OB2.billNo, amount: 5000.01 }), 400, 'OVERPAYMENT', `That is more than is owed — only ${inr(5000)} is left on old bill ${OB2.billNo}.`)
  const p3r = await payOld({ billNo: OB2.billNo, amount: 5000 })
  const p3 = p3r.body?.data
  check('…and takes the rest (5,000) → 201, OB2 gone from Outstanding', p3r.status === 201 && (await owedNow(OB2)) === null, short(p3r))
  const print3 = p3?.id ? await call('GET', `/purchase/payments/${p3.id}/print`) : null
  check("…its print says 5,000 was owed before it (the Accounts part not counted twice)", n(print3?.body?.data?.payment?.oldBill?.balanceBefore) === 5000, print3?.body?.data?.payment?.oldBill)
  await sameOutstanding('the rest of OB2 paid in Purchase')

  // ── Two payments of one old bill cannot over-pay ────────────────────────────
  const both = await Promise.all([payOld({ billNo: OB3.billNo, amount: 3000 }), payOld({ billNo: OB3.billNo, amount: 3000 })])
  const won = both.filter((r) => r.status === 201)
  const lost = both.filter((r) => r.status !== 201)
  const ob3Payments = await prisma.supplierPayment.findMany({ where: { supplierId: S.id, openingBillNo: OB3.billNo }, select: { id: true, amount: true } })
  check(
    'two payments of one old bill at once (3,000 each of 4,000): exactly one succeeds, the other is refused with what is left (1,000)',
    won.length === 1 && lost.length === 1 && lost[0].body?.code === 'OVERPAYMENT' && lost[0].body?.message === `That is more than is owed — only ${inr(1000)} is left on old bill ${OB3.billNo}.` && ob3Payments.length === 1 && (await owedNow(OB3)) === 1000,
    { both: both.map(short), ob3Payments },
  )
  const p4 = won[0]?.body?.data
  await sameOutstanding('two payments of OB3 at once')

  // ── Book Payment with old bills ─────────────────────────────────────────────
  const bulk = async (body: Record<string, unknown>) => {
    const r = await call('POST', '/purchase/payments/bulk', { mode: 'CASH', paymentDate: TODAY, notes: `TEST ${TAG}`, ...body })
    for (const p of Array.isArray(r.body?.data) ? r.body.data : []) if (p?.id) made.paymentIds.add(p.id)
    return r
  }
  const b1 = await bulk({ bills: [{ billId: A.id, amount: 2000 }], oldBills: [{ billNo: OB4.billNo, amount: 2500 }] })
  const [b1Bill, b1Old] = b1.body?.data ?? []
  check(
    'Book Payment with one purchase bill and one old bill in one request → 201, two payments, as many words as before',
    b1.status === 201 && b1.body?.data?.length === 2 && b1Bill?.invoiceId === A.id && b1Bill?.openingBillNo === null && b1Old?.invoiceId === null && b1Old?.openingBillNo === OB4.billNo && b1.body?.message === `2 payments recorded: ${b1Bill?.paymentNumber}, ${b1Old?.paymentNumber} — ${inr(4500)}.`,
    short(b1),
  )
  const aNow = await billNow(A.id)
  const vA = b1Bill?.id ? await paymentVoucher(b1Bill.id) : null
  const vO = b1Old?.id ? await paymentVoucher(b1Old.id) : null
  check(
    '…both settled: the purchase bill paid 2,000 (PARTIAL, owes 3,000), OB4 owes 3,500; each voucher has its own AGAINST_REF',
    aNow.paid === 2000 && aNow.balance === 3000 && aNow.status === 'PARTIAL' && (await owedNow(OB4)) === 3500 && same(refsOf(vA), [`AGAINST_REF ${A.no} 2000.00`]) && same(refsOf(vO), [`AGAINST_REF ${OB4.billNo} 2500.00`]) && balanced(vA) && balanced(vO),
    { aNow, refsA: refsOf(vA), refsO: refsOf(vO) },
  )
  await sameOutstanding('Book Payment of a purchase bill and an old bill')
  const b2 = await bulk({ bills: [], supplierId: S.id, oldBills: [{ billNo: OB4.billNo, amount: 3500 }] })
  check(
    'Book Payment with only old bills (bills: [], supplierId) → 201, one payment, OB4 gone',
    b2.status === 201 && b2.body?.data?.length === 1 && b2.body?.data?.[0]?.openingBillNo === OB4.billNo && b2.body?.message === `${b2.body?.data?.[0]?.paymentNumber} recorded against old bill ${OB4.billNo}.` && (await owedNow(OB4)) === null,
    short(b2),
  )
  const countBefore = await paymentsOfS()
  const bBefore = JSON.stringify(await billNow(B.id))
  const noSupplier = await bulk({ bills: [], oldBills: [{ billNo: OB5.billNo, amount: 100 }] })
  check('…only old bills and no supplier → 400 "Pick the supplier"', noSupplier.status === 400 && (noSupplier.body?.errors ?? []).some((e: any) => e.message === 'Pick the supplier'), short(noSupplier))
  await refused(
    "…an old bill that does not exist beside a purchase bill → 404 OLD_BILL_NOT_FOUND, and the purchase bill's payment is not saved either",
    await bulk({ bills: [{ billId: B.id, amount: 500 }], oldBills: [{ billNo: `${TAG}-NONE`, amount: 100 }] }),
    404,
    'OLD_BILL_NOT_FOUND',
  )
  await refused(
    "…a purchase bill of this supplier with another supplier named for the old bills → MIXED_SUPPLIERS",
    await bulk({ bills: [{ billId: B.id, amount: 500 }], supplierId: S2.id, oldBills: [{ billNo: OB5.billNo, amount: 100 }] }),
    400,
    'MIXED_SUPPLIERS',
    `These bills are not from ${S2.name}. One payment run is one supplier's — pay them separately.`,
  )
  await refused('…the same old bill twice in one run → 400', await bulk({ bills: [], supplierId: S.id, oldBills: [{ billNo: OB5.billNo, amount: 100 }, { billNo: OB5.billNo, amount: 100 }] }), 400, 'VALIDATION_ERROR')
  check('…none of those refusals saved a payment or touched the purchase bill', (await paymentsOfS()) === countBefore && JSON.stringify(await billNow(B.id)) === bBefore && (await owedNow(OB5)) === 3000)
  // A request without oldBills is checked and paid exactly as before — a stray supplierId is ignored, as it always was.
  const b3 = await bulk({ bills: [{ billId: B.id, amount: 1000 }], supplierId: S2.id })
  check(
    'a Book Payment request without oldBills behaves as before: 201, its words as before, no old bill on it (a stray supplierId ignored as before)',
    b3.status === 201 && b3.body?.data?.length === 1 && b3.body.data[0].invoiceId === B.id && b3.body.data[0].openingBillNo === null && b3.body?.message === `${b3.body.data[0].paymentNumber} recorded against ${B.billNumber}.`,
    short(b3),
  )
  await refused('…and one without oldBills and no bills is refused as before ("Tick at least one bill")', await bulk({ bills: [] }), 400, 'VALIDATION_ERROR')
  const tick = await bulk({ bills: [] })
  check('…with the same words as before', (tick.body?.errors ?? []).length === 1 && tick.body.errors[0].message === 'Tick at least one bill', short(tick))
  await sameOutstanding('Book Payment runs')

  // ── An advance set off against an old bill and a purchase bill together ─────
  const a1 = await call('POST', '/purchase/payments/advance', { supplierId: S.id, amount: 6000, mode: 'CASH', paymentDate: ADV_DAY, notes: `TEST ${TAG}` })
  const adv = a1.body?.data
  if (adv?.id) made.paymentIds.add(adv.id)
  check('an advance of 6,000 → 201', a1.status === 201 && !!adv?.id, short(a1))
  if (!adv?.id) throw new Error('the advance did not save')
  await sameOutstanding('an advance of 6,000 paid')
  const setOff = (paymentId: string, body: Record<string, unknown>) => call('POST', `/purchase/payments/${paymentId}/set-offs`, { note: `TEST ${TAG}`, bills: [], ...body })
  await refused(
    'MORE_THAN_LEFT across both: 4,000 on the purchase bill + 2,500 on the old bill, from 6,000',
    await setOff(adv.id, { bills: [{ billId: C.id, amount: 4000 }], oldBills: [{ billNo: OB5.billNo, amount: 2500 }] }),
    400,
    'MORE_THAN_LEFT',
    `Only ${inr(6000)} of ${adv.paymentNumber}'s balance can be set off; ${inr(6500)} was asked for.`,
  )
  await refused(
    'OVER_BILL: one paisa more than the old bill owes (3,000.01 of 3,000)',
    await setOff(adv.id, { oldBills: [{ billNo: OB5.billNo, amount: 3000.01 }] }),
    400,
    'OVER_BILL',
    `Only ${inr(3000)} is owed on old bill ${OB5.billNo}; ${inr(3000.01)} was asked to be set off.`,
  )
  check('…neither refusal set anything off', (await prisma.supplierAdvanceSetOff.count({ where: { paymentId: adv.id } })) === 0)
  const s1 = await setOff(adv.id, { bills: [{ billId: C.id, amount: 2000 }], oldBills: [{ billNo: OB5.billNo, amount: 3000 }] })
  check(
    'set off 2,000 against a purchase bill and 3,000 against old bill OB5 in one call → 200',
    s1.status === 200 && s1.body?.message === `${adv.paymentNumber} set off against ${C.billNumber}, old bill ${OB5.billNo}. ${inr(1000)} stays as advance.`,
    short(s1),
  )
  const cNow = await billNow(C.id)
  v = await paymentVoucher(adv.id)
  check(
    '…both settled: the purchase bill paid 2,000 (owes 3,000), OB5 gone; voucher AGAINST_REF bill 2,000 + AGAINST_REF OB5 3,000 (dated as the old bill) + ADVANCE 1,000, balanced',
    cNow.paid === 2000 && cNow.balance === 3000 && (await owedNow(OB5)) === null && same(refsOf(v), [`ADVANCE ${adv.paymentNumber} 1000.00`, `AGAINST_REF ${C.no} 2000.00`, `AGAINST_REF ${OB5.billNo} 3000.00`].sort()) && refDay(v, OB5.billNo) === OB5.billDate && balanced(v) && n(v?.amount) === 6000 && v?.narration === `Paid to ${S.name} on account, set off against bill ${C.no} and old bill ${OB5.billNo}`,
    { cNow, refs: refsOf(v), narration: v?.narration },
  )
  await sameOutstanding('an advance set off against a purchase bill and an old bill')
  const soOld = await prisma.supplierAdvanceSetOff.findFirst({ where: { paymentId: adv.id, openingBillNo: OB5.billNo }, select: { id: true } })
  const rm = await call('DELETE', `/purchase/payments/${adv.id}/set-offs/${soOld?.id}`, { reason: `TEST ${TAG} undo` })
  check('remove the old bill\'s set-off → 200, "old bill … is owed ₹3,000.00 again"', rm.status === 200 && rm.body?.message === `Set-off removed: old bill ${OB5.billNo} is owed ${inr(3000)} again.` && (await owedNow(OB5)) === 3000, short(rm))
  v = await paymentVoucher(adv.id)
  check('…voucher back to AGAINST_REF bill 2,000 + ADVANCE 4,000, balanced', same(refsOf(v), [`ADVANCE ${adv.paymentNumber} 4000.00`, `AGAINST_REF ${C.no} 2000.00`]) && balanced(v), refsOf(v))
  const s2 = await setOff(adv.id, { bills: [], oldBills: [{ billNo: OB5.billNo, amount: 1000 }] })
  check('set off against an old bill only (bills: []) → 200, OB5 owes 2,000', s2.status === 200 && s2.body?.message === `${adv.paymentNumber} set off against old bill ${OB5.billNo}. ${inr(3000)} stays as advance.` && (await owedNow(OB5)) === 2000, short(s2))
  await sameOutstanding('an advance set off against an old bill only')
  const advPrint = await call('GET', `/purchase/payments/${adv.id}/print`)
  const block = advPrint.body?.data?.payment?.advance
  check(
    "the advance's print names the old bill as an old bill (OB5 1,000) beside the purchase bill (2,000), and what is left (3,000)",
    advPrint.status === 200 && block?.left === 3000 && (block?.setOffs ?? []).some((s: any) => s.billNumber === OB5.billNo && s.oldBill === true && n(s.amount) === 1000) && (block?.setOffs ?? []).some((s: any) => s.billNumber === C.billNumber && !('oldBill' in s) && n(s.amount) === 2000),
    block,
  )

  // ── BOOKS_NOT_STARTED (books start cleared, then put back) ──────────────────
  const beforeCount = await paymentsOfS()
  startChanged = true
  await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: null } })
  try {
    await refused('BOOKS_NOT_STARTED: paying an old bill with no books start date', await payOld({ billNo: OB6.billNo, amount: 100 }), 400, 'BOOKS_NOT_STARTED', 'Set the books start date in Accounts first.')
    await refused('BOOKS_NOT_STARTED: setting an advance off against an old bill with no books start date', await setOff(adv.id, { oldBills: [{ billNo: OB6.billNo, amount: 100 }] }), 400, 'BOOKS_NOT_STARTED', 'Set the books start date in Accounts first.')
  } finally {
    await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: startBefore } })
    startChanged = false
  }
  check(
    '…nothing saved, and the books start is back exactly as it was',
    (await paymentsOfS()) === beforeCount && (await prisma.supplierAdvanceSetOff.count({ where: { paymentId: adv.id } })) === 2 && (await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { booksStartDate: true } })).booksStartDate?.getTime() === startBefore?.getTime(),
  )

  // ── Same number as a purchase bill: exactly, and in another case with spaces ─
  const SAME: Old = { billNo: sameBill.number, billDate: addDays(booksStart, -20), dueDate: null, amount: 700 }
  const VARIANT: Old = { billNo: `${TAG}-INV-15`, billDate: addDays(booksStart, -15), dueDate: null, amount: 900 }
  await addOldBills([SAME, VARIANT])
  try {
    const out1 = await outstandingOf(S.id)
    const sameRow = (out1.body?.oldBills ?? []).find((o: any) => o.billNo === SAME.billNo)
    const varRow = (out1.body?.oldBills ?? []).find((o: any) => o.billNo === VARIANT.billNo)
    check(
      `same number (${SAME.billNo}, as on ${sameBill.billNumber}): listed against that bill, owed the books' sum of both (${inr(r2(SAME.amount + sameBill.balance))})`,
      same(sameRow?.sameAsBill, { id: sameBill.id, billNumber: sameBill.billNumber }) && sameRow?.owed === r2(SAME.amount + sameBill.balance) && sameRow?.billAmount === SAME.amount,
      sameRow,
    )
    check(
      `same number, different case or spaces ("${VARIANT.billNo}" vs "${TAG.toLowerCase()}-inv-15 "): still treated as the same number — listed against ${VB.billNumber}, owed its own 900`,
      same(varRow?.sameAsBill, { id: VB.id, billNumber: VB.billNumber }) && varRow?.owed === 900,
      varRow,
    )
    const accNow = await call('GET', `/accounts/outstanding?side=payable&asOn=${TODAY}`)
    const accBills = ((accNow.body?.data?.parties ?? []).find((p: any) => p.ledgerId === S.ledgerId)?.bills ?? []) as any[]
    check(
      '…while the books keep the case/space one apart: two bills in Accounts (the purchase bill 1,000, the old bill 900)',
      accBills.some((b) => b.billNo === VB.no && n(b.amount) === 1000) && accBills.some((b) => b.billNo === VARIANT.billNo && n(b.amount) === 900),
      accBills.filter((b) => [VB.no, VARIANT.billNo].includes(b.billNo)),
    )
    check('the Old Bills tile leaves both out of its figure: still 5 bills owed, "+2 to pay from Accounts"', same(tile(out1.body?.oldBills), { count: (out1.body?.oldBills ?? []).length - 2, amount: r2((out1.body?.oldBills ?? []).filter((o: any) => !o.sameAsBill).reduce((t: number, o: any) => t + n(o.owed), 0)), fromAccounts: 2 }), tile(out1.body?.oldBills))
    const msg = (o: Old, pb: string) => `${o.billNo} is also the number of purchase bill ${pb}. Pay this old bill from Accounts → Payment.`
    const countSame = await paymentsOfS()
    await refused('SAME_NUMBER_AS_BILL: Pay Old Bill on the exact same number', await payOld({ billNo: SAME.billNo, amount: 100 }), 400, 'SAME_NUMBER_AS_BILL', msg(SAME, sameBill.billNumber))
    await refused('SAME_NUMBER_AS_BILL: Pay Old Bill on the different-case/spaces number', await payOld({ billNo: VARIANT.billNo, amount: 100 }), 400, 'SAME_NUMBER_AS_BILL', msg(VARIANT, VB.billNumber))
    await refused('SAME_NUMBER_AS_BILL: a Book Payment row', await bulk({ bills: [], supplierId: S.id, oldBills: [{ billNo: SAME.billNo, amount: 100 }] }), 400, 'SAME_NUMBER_AS_BILL', msg(SAME, sameBill.billNumber))
    await refused('SAME_NUMBER_AS_BILL: an advance set off against one', await setOff(adv.id, { oldBills: [{ billNo: VARIANT.billNo, amount: 100 }] }), 400, 'SAME_NUMBER_AS_BILL', msg(VARIANT, VB.billNumber))
    check('…none of them saved anything', (await paymentsOfS()) === countSame && (await prisma.supplierAdvanceSetOff.count({ where: { paymentId: adv.id } })) === 2)
  } finally {
    await removeOldBills([SAME, VARIANT])
  }
  check('…and the two same-number old bills are taken away again, the opening balance back', n((await prisma.ledger.findUniqueOrThrow({ where: { id: S.ledgerId }, select: { openingBalance: true } })).openingBalance) === opening)
  await sameOutstanding('the same-number old bills taken away again')

  // ── An old-bill payment is never treated as an advance ──────────────────────
  const advList = await call('GET', `/purchase/payments/advances?supplierId=${S.id}`)
  const oldPaymentIds = new Set([p1.id, p2?.id, p3?.id, p4?.id, b1Old?.id, b2.body?.data?.[0]?.id].filter(Boolean))
  check(
    'never an advance: GET /payments/advances lists only the advance (3,000 left), no old-bill payment',
    advList.status === 200 && (advList.body?.data ?? []).length === 1 && advList.body.data[0].id === adv.id && advList.body.data[0].left === 3000 && !(advList.body?.data ?? []).some((a: any) => oldPaymentIds.has(a.id)),
    advList.body?.data?.map((a: any) => [a.paymentNumber, a.left]),
  )
  const outAdv = (await outstandingOf(S.id)).body?.advances ?? []
  check('…Outstanding\'s advance figure is the advance alone (3,000)', same(outAdv.filter((a: any) => a.supplierId === S.id).map((a: any) => a.left), [3000]), outAdv)
  const list = await call('GET', `/purchase/payments?supplierId=${S.id}`)
  const rows = (list.body?.data ?? []) as any[]
  const oldRows = rows.filter((p) => oldPaymentIds.has(p.id))
  check(
    '…GET /payments: old-bill payments carry their old bill number and no advanceLeft; the advance carries advanceLeft 3,000 and its old-bill set-off by number',
    list.status === 200 && oldRows.length === oldPaymentIds.size && oldRows.every((p) => !!p.openingBillNo && p.invoiceId === null && !('advanceLeft' in p)) && rows.find((p) => p.id === adv.id)?.advanceLeft === 3000 && (rows.find((p) => p.id === adv.id)?.advanceSetOffs ?? []).some((s: any) => s.openingBillNo === OB5.billNo && s.invoice === null),
    oldRows.map((p) => [p.paymentNumber, p.openingBillNo, 'advanceLeft' in p]),
  )
  await refused('…set-off on an old-bill payment → NOT_AN_ADVANCE', await setOff(p1.id, { oldBills: [{ billNo: OB6.billNo, amount: 100 }] }), 409, 'NOT_AN_ADVANCE', `${p1.paymentNumber} already settles old bill ${OB1.billNo} — it is not an advance.`)
  await refused('…the same with a purchase bill named', await setOff(p1.id, { bills: [{ billId: C.id, amount: 100 }] }), 409, 'NOT_AN_ADVANCE', `${p1.paymentNumber} already settles old bill ${OB1.billNo} — it is not an advance.`)

  // ── TDS on an old-bill payment ──────────────────────────────────────────────
  const p5r = await payOld({ billNo: OB6.billNo, amount: 1800, tdsAmount: 200, tdsSectionId: section.id })
  const p5 = p5r.body?.data
  check(
    `pay old bill OB6 1,800 with 200 TDS under ${section.section} → 201, its section kept, OB6 gone (TDS settles it as the cash does)`,
    p5r.status === 201 && p5?.tdsSectionId === section.id && n(p5?.tdsAmount) === 200 && p5r.body?.message === `${p5?.paymentNumber}: ${inr(1800)} paid against old bill ${OB6.billNo} of ${S.name}. ${inr(200)} tax deducted under ${section.section}.` && (await owedNow(OB6)) === null,
    short(p5r),
  )
  v = p5?.id ? await paymentVoucher(p5.id) : null
  check(
    `…voucher: supplier Dr 2,000 (AGAINST_REF OB6 2,000), cash Cr 1,800, TDS Payable – ${section.section} Cr 200`,
    same(refsOf(v), [`AGAINST_REF ${OB6.billNo} 2000.00`]) && n(v?.lines.find((l) => l.ledgerId === S.ledgerId)?.debit) === 2000 && n(v?.lines.find((l) => l.ledgerId === cash.id)?.credit) === 1800 && n(v?.lines.find((l) => l.ledger.systemKey === `TDS_PAYABLE:${section.id}`)?.credit) === 200 && balanced(v),
    v?.lines.map((l) => [l.ledger.name, n(l.debit), n(l.credit)]),
  )
  const tdsReg = await call('GET', `/reports/tds-register/run?supplierId=${S.id}&source=PAYMENT`)
  const tdsRow = (tdsReg.body?.data?.rows ?? []).find((r: any) => r.document === p5?.paymentNumber)
  check(
    `TDS register: the old-bill payment's row — on 2,000 (amount + TDS), under ${section.section}, TDS 200, against "Old bill OB6"`,
    tdsReg.status === 200 && !!tdsRow && n(tdsRow.amount) === 2000 && tdsRow.section === section.section && n(tdsRow.tds) === 200 && tdsRow.billNumber === `Old bill ${OB6.billNo}`,
    { status: tdsReg.status, tdsRow },
  )
  const print5 = p5?.id ? await call('GET', `/purchase/payments/${p5.id}/print`) : null
  check('…its print shows old bill OB6 with 2,000 owed before it', same(print5?.body?.data?.payment?.oldBill, { billNo: OB6.billNo, billDate: OB6.billDate, balanceBefore: 2000 }), print5?.body?.data?.payment?.oldBill)
  await sameOutstanding('an old bill paid with TDS')

  // ── Reverse an old-bill payment; delete one (admin) ─────────────────────────
  if (p4?.id) {
    const rev = await call('POST', `/purchase/payments/${p4.id}/reverse`, { reason: `TEST ${TAG} reverse` })
    const v4 = await paymentVoucher(p4.id)
    check(
      'reverse an old-bill payment → 200 (no advance guard in the way), REVERSED, voucher cancelled, "Old bill … is owed again"',
      rev.status === 200 && rev.body?.data?.status === 'REVERSED' && v4?.status === 'CANCELLED' && rev.body?.message === `${p4.paymentNumber} reversed. Old bill ${OB3.billNo} is owed again.`,
      short(rev),
    )
    check('…OB3 owed in full again (4,000)', (await owedNow(OB3)) === 4000)
  } else check('reverse an old-bill payment', false, 'no OB3 payment to reverse')
  await sameOutstanding('an old-bill payment reversed')
  const p6r = await payOld({ billNo: OB7.billNo, amount: 1500 })
  const p6 = p6r.body?.data
  check('pay old bill OB7 in full (1,500) → 201, gone', p6r.status === 201 && (await owedNow(OB7)) === null, short(p6r))
  if (p6?.id) {
    const del = await call('DELETE', `/purchase/payments/${p6.id}`, { reason: `TEST ${TAG} delete` })
    check(
      'delete it (admin) → 200, "Old bill … is owed again", the payment gone, its voucher cancelled',
      del.status === 200 && del.body?.message === `${p6.paymentNumber} deleted. Old bill ${OB7.billNo} is owed again.` && !(await prisma.supplierPayment.findUnique({ where: { id: p6.id } })) && (await paymentVoucher(p6.id))?.status === 'CANCELLED',
      short(del),
    )
    check('…OB7 owed in full again (1,500)', (await owedNow(OB7)) === 1500)
  }
  await sameOutstanding('an old-bill payment deleted')

  // ── Suppliers without old bills: Outstanding exactly as before ──────────────
  const afterAll = await call('GET', '/purchase/payments/outstanding')
  const notS = (r: Res) => ((r.body?.data ?? []) as any[]).filter((b) => b.supplier?.id !== S.id)
  check(
    'GET /payments/outstanding: the same fields as before, and the bills of every other supplier exactly as before',
    afterAll.status === 200 && same(Object.keys(afterAll.body ?? {}), Object.keys(before.all.body ?? {})) && same(Object.keys(afterAll.body?.summary ?? {}), Object.keys(before.all.body?.summary ?? {})) && same(notS(afterAll), notS(before.all)),
    { keys: Object.keys(afterAll.body ?? {}), before: Object.keys(before.all.body ?? {}) },
  )
  const rowKeys = (r: Res) => [...new Set(((r.body?.data ?? []) as any[]).map((b) => Object.keys(b).join(',')))]
  check("…every bill row has the same fields as before, the old supplier's included", same(rowKeys(afterAll), rowKeys(before.all)), { after: rowKeys(afterAll), before: rowKeys(before.all) })
  const otherNow = await outstandingOf(S2.id)
  check(`…a supplier without old bills (${S2.name}): data and summary as before, no old bills`, same(otherNow.body?.data, before.other.body?.data) && same(otherNow.body?.summary, before.other.body?.summary) && same(otherNow.body?.oldBills, []), otherNow.body)
  if (before.testSupplier) {
    const t = await prisma.supplier.findFirstOrThrow({ where: { name: 'Test Supplier' }, select: { id: true } })
    const tsNow = await outstandingOf(t.id)
    check('…Test Supplier (read only): data, summary and advances as before, no old bills', same(tsNow.body?.data, before.testSupplier.body?.data) && same(tsNow.body?.summary, before.testSupplier.body?.summary) && same(tsNow.body?.advances, before.testSupplier.body?.advances) && same(tsNow.body?.oldBills, []))
  }

  // ── check-accounts-posting.ts, with the old bills, their payments and set-offs here ─
  const tool = resolve(typeof __dirname === 'string' ? __dirname : join(process.cwd(), '../../tools'), 'check-accounts-posting.ts')
  if (existsSync(tool)) {
    const tsx = createRequire(join(process.cwd(), 'package.json')).resolve('tsx/cli')
    const child = spawnSync(process.execPath, [tsx, tool], { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: 600_000 })
    const outText = `${child.stdout ?? ''}${child.stderr ?? ''}`
    const summary = outText.match(/(\d+) passed, (\d+) failed/)
    console.log(`  check-accounts-posting.ts: ${summary?.[0] ?? 'no summary'}${(outText.match(/posted: .*/) ?? [''])[0] ? ` · ${(outText.match(/posted: .*/) ?? [''])[0]}` : ''}`)
    check(
      'check-accounts-posting.ts passes with the old bills, old-bill payments (one with TDS, one reversed) and an old-bill set-off in place — every supplier\'s ledger equals Purchase',
      child.status === 0 && /PASS every supplier's ledger equals what Purchase says we owe/.test(outText) && summary?.[2] === '0',
      outText.split(/\r?\n/).filter((l) => l.startsWith('FAIL') || /Error/.test(l)).slice(0, 6),
    )
  } else check('check-accounts-posting.ts found beside this check', false, tool)
}

/** Only what this run made, even after a failure. */
async function cleanUp(countsBefore: Map<string, number>) {
  if (startChanged && companyId) {
    await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: startBefore } }).catch((e) => console.error('could not put the books start back:', e))
  }
  // Every payment of the test supplier since the run began is this run's: it had none before.
  if (supplierId) for (const p of await prisma.supplierPayment.findMany({ where: { supplierId, createdAt: { gte: started } }, select: { id: true } })) made.paymentIds.add(p.id)
  const paymentIds = [...made.paymentIds]
  const billIds = made.billIds
  // A deleted payment's voucher is kept, cancelled, under the payment's id.
  const voucherWhere = {
    OR: [
      { sourceType: 'SUPPLIER_PAYMENT', sourceId: { in: paymentIds } },
      { sourceType: 'PURCHASE_BILL', sourceId: { in: billIds } },
      { id: { in: [...made.voucherIds] } },
      { voucherNo: { startsWith: TAG } },
    ],
  }
  // The old bills: every bill reference with no line on the test ledger (it had none before the run).
  const oldRefWhere = supplierLedgerId ? { OR: [{ id: { in: [...made.oldRefIds] } }, { ledgerId: supplierLedgerId, lineId: null }] } : { id: { in: [...made.oldRefIds] } }
  const audits = {
    createdAt: { gte: started },
    OR: [
      { entityId: { in: [...paymentIds, ...billIds, ...made.voucherIds] } },
      // Accounts → Opening writes one only when an import goes through, which this run expects never to happen.
      { entityType: 'OpeningBills', userId: adminId || undefined },
    ],
  }
  try {
    await prisma.$transaction(
      async (tx) => {
        const vouchers = await tx.voucher.findMany({ where: voucherWhere, select: { id: true, lines: { select: { ledgerId: true } } } })
        // A ledger this run's own entries made (a TDS section's, say), and nothing else uses now.
        const touched = [...new Set(vouchers.flatMap((v) => v.lines.map((l) => l.ledgerId)))].filter((id) => !ledgersBefore.has(id))
        // The books refuse deletes unless the session says so outright, as the accounts check tools do.
        await tx.$executeRawUnsafe(`SELECT set_config('ld_erp.allow_books_delete', 'on', true)`)
        await tx.supplierAdvanceSetOff.deleteMany({ where: { OR: [{ paymentId: { in: paymentIds } }, { invoiceId: { in: billIds } }] } })
        await tx.pendingTds.deleteMany({ where: { OR: [{ paymentId: { in: paymentIds } }, { billId: { in: billIds } }] } })
        await tx.voucher.deleteMany({ where: { id: { in: vouchers.map((v) => v.id) } } })
        await tx.supplierPayment.deleteMany({ where: { id: { in: paymentIds } } })
        await tx.purchaseInvoice.deleteMany({ where: { id: { in: billIds } } })
        await tx.billRef.deleteMany({ where: oldRefWhere })
        if (supplierLedgerId && openingChanged) await tx.ledger.update({ where: { id: supplierLedgerId }, data: { openingBalance: openingBefore } })
        for (const id of touched) {
          const used = (await tx.voucherLine.count({ where: { ledgerId: id } })) + (await tx.billRef.count({ where: { ledgerId: id } }))
          if (!used) await tx.ledger.delete({ where: { id } })
        }
        await tx.auditLog.deleteMany({ where: audits })
      },
      { timeout: 60_000, maxWait: 10_000 },
    )
  } catch (e) {
    check('clean-up ran', false, String((e as Error)?.message ?? e).slice(0, 400))
  }

  const openingNow = supplierLedgerId ? n((await prisma.ledger.findUnique({ where: { id: supplierLedgerId }, select: { openingBalance: true } }))?.openingBalance) : openingBefore
  const startNow = companyId ? (await prisma.company.findUnique({ where: { id: companyId }, select: { booksStartDate: true } }))?.booksStartDate ?? null : startBefore
  const left = {
    bills: await prisma.purchaseInvoice.count({ where: { id: { in: billIds } } }),
    payments: await prisma.supplierPayment.count({ where: { OR: [{ id: { in: paymentIds } }, ...(supplierId ? [{ supplierId, createdAt: { gte: started } }] : [])] } }),
    setOffs: await prisma.supplierAdvanceSetOff.count({ where: { OR: [{ paymentId: { in: paymentIds } }, { invoiceId: { in: billIds } }] } }),
    vouchers: await prisma.voucher.count({ where: voucherWhere }),
    oldBillRefs: await prisma.billRef.count({ where: oldRefWhere }),
    newLedgers: await prisma.ledger.count({ where: { id: { notIn: [...ledgersBefore] } } }),
    audits: await prisma.auditLog.count({ where: audits }),
    openingBalance: openingNow === openingBefore ? 0 : 1,
    booksStart: (startNow?.getTime() ?? null) === (startBefore?.getTime() ?? null) ? 0 : 1,
  }
  const total = Object.values(left).reduce((t, x) => t + x, 0)
  console.log(`left over: ${total} ${JSON.stringify(left)}`)
  check('clean-up: nothing this run made is left (0 left over), the opening balance and books start as they were', total === 0, left)
  const countsAfter = await tableCounts()
  const changed = [...new Set([...countsBefore.keys(), ...countsAfter.keys()])].filter((t) => countsBefore.get(t) !== countsAfter.get(t)).map((t) => `${t} ${countsBefore.get(t)} → ${countsAfter.get(t)}`)
  check('clean-up: every table has the rows it had before the run', changed.length === 0, changed)
}

main()
  .catch((e) => {
    console.error(e)
    fail++
  })
  .finally(async () => {
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
