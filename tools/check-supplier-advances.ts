/**
 * Supplier Advances Part A, Task 6: the advance routes checked end to end
 * against a running test API — pay an advance (with and without TDS), set it
 * off against bills, every refusal, two clerks at once, money already settled
 * in Accounts, a closed period, undoing a set-off, reversing and deleting, the
 * bill guards, Accounts → Outstanding agreeing with Purchase after each step,
 * and paying an ordinary bill exactly as before. The final review's fix wave
 * (24 Dec 2026) adds: paying the rest of a set-off bill, a debit note after a
 * set-off, "as on" with a set-off, the TDS register's advance row, the
 * prints, a bill's own set-off rows, openAdvances against advanceLeft and its
 * query count, and the refusals for money settled in Accounts, dates before
 * the books start and an order an advance names (with a test order and a test
 * debit note, both removed again).
 *
 * It makes its own test bills straight in the database (the bill route needs a
 * whole GRN chain) and posts them to the books the way the bill route does,
 * for a supplier that has a ledger and nothing else yet — no bills, payments,
 * orders, pending TDS or entries — and is not VHAGAR. Everything it makes is
 * named ADVCHK-<run>; at the end, even on failure, it removes only that: its
 * set-offs, payments, vouchers (with their lines, bill references and
 * revisions), bills, any ledger its own entries made, and its audit rows, and
 * puts the books' closing date back. Then it counts what is left of it (must
 * be 0) and compares every table's row count with the count before the run.
 * The SP number series keeps the numbers it used: gaps on a test copy.
 *
 * Refuses any database not named lderp_restore_…_test. Talks to the API at
 * API_URL (default http://localhost:5171/api), which must be on the same
 * database, with a token signed for an active Super Admin from JWT_SECRET, or
 * from the first line of the file named by JWT_SECRET_FILE. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_advances_test?schema=ld_erp" \
 *   JWT_SECRET_FILE=<the test API's secret file, kept outside the repo> \
 *   npx tsx ../../tools/check-supplier-advances.ts
 */
import { readFileSync } from 'node:fs'
import jwt from 'jsonwebtoken'
import { PrismaClient, prisma, type Prisma } from '../packages/database/src/index'
import { postDocument } from '../apps/api/src/services/accounts/posting.service'
import { dayText } from '../apps/api/src/services/accounts/books.service'
import { syncBillAdjustments } from '../apps/api/src/services/purchaseNote.service'
import { advanceLeft, openAdvances } from '../apps/api/src/services/supplierAdvance.service'

const API = (process.env.API_URL || 'http://localhost:5171/api').replace(/\/+$/, '')
const RUN = Date.now().toString(36).toUpperCase()
const TAG = `ADVCHK-${RUN}`

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)?.slice(0, 700)}` : ''}`)
}
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
const n = (v: unknown) => Number(v ?? 0)
const inr = (v: number) => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// ── Days, as the books keep them: an Indian day, stored at midnight UTC ──────
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const addDays = (ymd: string, d: number) => new Date(new Date(`${ymd}T00:00:00Z`).getTime() + d * 86_400_000).toISOString().slice(0, 10)
const dayValue = (ymd: string) => new Date(`${ymd}T00:00:00Z`)
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)
const fyOf = (ymd: string) => {
  const y = Number(ymd.slice(0, 4)) - (Number(ymd.slice(5, 7)) >= 4 ? 0 : 1)
  return `${String(y).slice(2)}${String(y + 1).slice(2)}`
}
const TODAY = istToday()
const BILL_DAY = addDays(TODAY, -22) // the test bills
const ADV_DAY = addDays(TODAY, -13) // the advances
const BEFORE_ADV = addDays(TODAY, -18) // after the bills, before the advances
const LATE_BILL_DAY = addDays(TODAY, -3) // one bill dated after…
const BEFORE_LATE = addDays(TODAY, -8) // …this set-off date
const LOCK_DAY = addDays(`${TODAY.slice(0, 7)}-01`, -1) // the last day of last month
const OLD_ADV_DAY = addDays(LOCK_DAY, -10) // an advance in that month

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
const short = (r: Res) => ({ status: r.status, code: r.body?.code, message: r.body?.message })

function jwtSecret(): string {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET
  if (process.env.JWT_SECRET_FILE) return readFileSync(process.env.JWT_SECRET_FILE, 'utf8').split(/\r?\n/)[0].replace(/^﻿/, '').trim()
  throw new Error('Set JWT_SECRET, or JWT_SECRET_FILE to a file whose first line is the test API secret')
}

// ── What this run made, for the clean-up ────────────────────────────────────
const made = {
  billIds: [] as string[],
  paymentIds: new Set<string>(),
  voucherIds: new Set<string>(),
  // Final fix wave (24 Dec 2026): a test order and a test debit note.
  orderIds: [] as string[],
  noteIds: [] as string[],
}
let started = new Date()
let ledgersBefore = new Set<string>()
let lockBefore: Date | null = null
let lockChanged = false
// The books' start day, when a check moves it later for a moment (final fix wave).
let startBefore: Date | null = null
let startChanged = false
let companyId = ''
let supplierIds: string[] = []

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
      revisions: { orderBy: { revision: 'desc' }, take: 1, select: { action: true, reason: true } },
    },
  })
}
type V = NonNullable<Awaited<ReturnType<typeof paymentVoucher>>>
const refsOf = (v: V | null) => (v?.lines ?? []).flatMap((l) => l.billRefs.map((r) => `${r.kind} ${r.billNo} ${n(r.amount).toFixed(2)}`)).sort()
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
  token = jwt.sign({ id: admin.id, email: admin.email, name: admin.name, roleId: admin.roleId, role: admin.role.name }, jwtSecret(), { expiresIn: '30m' })

  // A supplier with a ledger and nothing else yet, so its figures are only this run's. Not VHAGAR.
  const clean = await prisma.supplier.findMany({
    where: {
      isActive: true,
      tdsSectionId: null,
      NOT: { name: { contains: 'VHAGAR', mode: 'insensitive' } },
      invoices: { none: {} },
      payments: { none: {} },
      purchaseOrders: { none: {} },
    },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true },
  })
  const usable: Array<{ id: string; code: string; name: string; ledgerId: string }> = []
  for (const s of clean) {
    const l = await prisma.ledger.findUnique({ where: { supplierId: s.id }, select: { id: true, openingBalance: true, _count: { select: { lines: true, billRefs: true } } } })
    const pending = await prisma.pendingTds.count({ where: { supplierId: s.id } })
    if (l && n(l.openingBalance) === 0 && l._count.lines === 0 && l._count.billRefs === 0 && pending === 0) usable.push({ ...s, code: s.code ?? '', ledgerId: l.id })
    if (usable.length === 2) break
  }
  if (usable.length < 2) throw new Error('need two active non-VHAGAR suppliers with a ledger and nothing else on it')
  const [S, S2] = usable
  supplierIds = [S.id, S2.id]
  console.log(`supplier ${S.code} ${S.name} · other supplier ${S2.code} ${S2.name}`)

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
  const otherPo = await prisma.purchaseOrder.findFirst({
    where: {
      supplierId: { not: S.id },
      deletedAt: null,
      status: { not: 'CANCELLED' },
      supplier: { NOT: { name: { contains: 'VHAGAR', mode: 'insensitive' } } },
      OR: [{ brandId: null }, { brand: { NOT: { name: { contains: 'VHAGAR', mode: 'insensitive' } } } }],
    },
    select: { id: true, poNumber: true },
  })
  const cash = await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'CASH' }, select: { id: true } })

  const company = await prisma.company.findFirstOrThrow({ select: { id: true, booksLockedUpTo: true, booksStartDate: true } })
  companyId = company.id
  lockBefore = company.booksLockedUpTo
  startBefore = company.booksStartDate
  if (!company.booksStartDate || istDay(company.booksStartDate) > OLD_ADV_DAY) throw new Error(`the books must start on or before ${OLD_ADV_DAY}`)
  if (lockBefore && istDay(lockBefore) >= OLD_ADV_DAY) throw new Error(`the books are closed up to ${istDay(lockBefore)}; this check needs ${OLD_ADV_DAY} open`)

  // Accounts makes its standard chart on first use; done before counting, so the count is only this run's.
  await call('GET', `/accounts/outstanding?side=payable&asOn=${TODAY}`)
  const countsBefore = await tableCounts()
  ledgersBefore = new Set((await prisma.ledger.findMany({ select: { id: true } })).map((l) => l.id))
  started = new Date(Date.now() - 1000)

  try {
    await run({ S, S2, admin, item, section, otherPo, cash })
  } catch (e) {
    check('the run finished without an unexpected error', false, String((e as Error)?.stack ?? e).slice(0, 600))
  } finally {
    await cleanUp(countsBefore)
  }
  console.log(`\n${pass} passed, ${fail} failed`)
}

type Ctx = {
  S: { id: string; code: string; name: string; ledgerId: string }
  S2: { id: string; code: string; name: string; ledgerId: string }
  admin: { id: string }
  item: { id: string }
  section: { id: string; section: string }
  otherPo: { id: string; poNumber: string } | null
  cash: { id: string }
}

async function run({ S, S2, admin, item, section, otherPo, cash }: Ctx) {
  // ── The test bills, made and posted as the bill route posts them ────────────
  type Bill = { id: string; billNumber: string; no: string; total: number }
  const bills: Record<string, Bill> = {}
  const spec: Array<{ key: string; supplierId: string; total: number; day: string; tds?: number; cancelled?: boolean; post: boolean }> = [
    { key: 'A', supplierId: S.id, total: 5000, day: BILL_DAY, post: true },
    { key: 'B', supplierId: S.id, total: 3000, day: BILL_DAY, post: true },
    { key: 'C', supplierId: S.id, total: 4000, day: BILL_DAY, post: true },
    { key: 'D', supplierId: S.id, total: 2000, day: BILL_DAY, tds: 20, post: true }, // TDS on the bill
    { key: 'E', supplierId: S.id, total: 1000, day: BILL_DAY, cancelled: true, post: false },
    { key: 'F', supplierId: S.id, total: 5000, day: LATE_BILL_DAY, post: true },
    { key: 'G', supplierId: S.id, total: 5000, day: BILL_DAY, post: true },
    { key: 'H', supplierId: S.id, total: 3000, day: BILL_DAY, post: true }, // paid the ordinary way
    { key: 'K', supplierId: S.id, total: 12000, day: BILL_DAY, post: true },
    { key: 'L', supplierId: S.id, total: 2000, day: TODAY, post: true }, // the closed-period set-off
    { key: 'X', supplierId: S2.id, total: 1000, day: BILL_DAY, post: false }, // another supplier's
    // Final fix wave (24 Dec 2026):
    { key: 'M', supplierId: S.id, total: 5000, day: BILL_DAY, post: true }, // set off, then the rest paid
    { key: 'N', supplierId: S.id, total: 5000, day: BILL_DAY, post: true }, // set off, then a debit note
    { key: 'P', supplierId: S.id, total: 3000, day: BILL_DAY, post: true }, // set off on a past day ("as on")
    { key: 'Q', supplierId: S.id, total: 2000, day: BILL_DAY, post: true }, // the books-start refusal
  ]
  for (const b of spec) {
    const no = `${TAG}-${b.key}`
    const tds = b.tds ?? 0
    const bill = await prisma.purchaseInvoice.create({
      data: {
        billNumber: no,
        supplierInvoiceNo: no,
        supplierId: b.supplierId,
        billDate: dayValue(b.day),
        subtotal: b.total,
        taxableAmount: b.total,
        totalAmount: b.total,
        tdsAmount: tds,
        tdsSection: tds ? section.section : null,
        tdsSectionId: tds ? section.id : null,
        tdsRate: tds ? r2((tds / b.total) * 100) : null,
        tdsAuto: false,
        balanceAmount: b.cancelled ? 0 : r2(b.total - tds),
        status: b.cancelled ? 'CANCELLED' : 'UNPAID',
        notes: `TEST ${TAG}`,
        createdById: admin.id,
        lines: { create: [{ itemId: item.id, description: `TEST ${TAG}`, qty: 1, unitPrice: b.total, taxableValue: b.total, amount: b.total, gstRate: 0 }] },
      },
      select: { id: true, billNumber: true },
    })
    made.billIds.push(bill.id)
    bills[b.key] = { id: bill.id, billNumber: bill.billNumber, no, total: b.total }
  }
  const posted = await prisma.$transaction(
    async (tx) => {
      const out: string[] = []
      for (const b of spec.filter((x) => x.post)) out.push(await postDocument(tx, 'PURCHASE_BILL', bills[b.key].id, admin.id))
      return out
    },
    { timeout: 60_000, maxWait: 10_000 },
  )
  check('setup: the test bills post to the books', posted.every((r) => r === 'created'), posted)
  const { A, B, C, D, E, F, G, H, K, L, X, M, N, P, Q } = bills
  const seen = await call('GET', `/purchase/bills/${A.id}`)
  if (seen.status !== 200) throw new Error(`the API at ${API} cannot see the test bills — is it on this database? (${seen.status})`)

  const leftOf = async (paymentId: string) => {
    const r = await call('GET', `/purchase/payments/advances?supplierId=${S.id}`)
    return (r.body?.data ?? []).find((a: any) => a.id === paymentId) ?? null
  }
  const sameOutstanding = async (step: string) => {
    const acc = await call('GET', `/accounts/outstanding?side=payable&asOn=${TODAY}`)
    const party = (acc.body?.data?.parties ?? []).find((p: any) => p.ledgerId === S.ledgerId)
    const accounts = r2(n(party?.net))
    const out = await call('GET', `/purchase/payments/outstanding?supplierId=${S.id}`)
    const owed = r2(n(out.body?.summary?.totalOutstanding))
    const adv = await call('GET', `/purchase/payments/advances?supplierId=${S.id}`)
    const left = r2((adv.body?.data ?? []).reduce((t: number, a: any) => t + n(a.left), 0))
    const purchase = r2(owed - left)
    check(`Accounts → Outstanding equals Purchase (bills ${inr(owed)} less advance left ${inr(left)}) — ${step}`, acc.status === 200 && out.status === 200 && adv.status === 200 && accounts === purchase, { accounts, owed, left, purchase })
  }
  await sameOutstanding('test bills booked')

  const advance = async (body: Record<string, unknown>) => {
    const r = await call('POST', '/purchase/payments/advance', { supplierId: S.id, mode: 'CASH', notes: `TEST ${TAG}`, ...body })
    if (r.body?.data?.id) made.paymentIds.add(r.body.data.id)
    return r
  }
  const setOff = (paymentId: string, lines: Array<[Bill, number]>, extra: Record<string, unknown> = {}) =>
    call('POST', `/purchase/payments/${paymentId}/set-offs`, { bills: lines.map(([b, amount]) => ({ billId: b.id, amount })), note: `TEST ${TAG}`, ...extra })

  // ── Advance without TDS ─────────────────────────────────────────────────────
  const a1 = await advance({ amount: 10000, paymentDate: ADV_DAY })
  const adv1 = a1.body?.data
  check('advance without TDS saves (201), no bill', a1.status === 201 && !!adv1?.id && adv1.invoiceId === null && n(adv1.tdsAmount) === 0, short(a1))
  if (!adv1?.id) throw new Error('the first advance did not save')
  if (!(await prisma.supplierPayment.findUnique({ where: { id: adv1.id } }))) throw new Error(`the API at ${API} is not on this database`)
  let v = await paymentVoucher(adv1.id)
  check('advance voucher: one ADVANCE ref for the gross 10,000, narration "on account"', JSON.stringify(refsOf(v)) === JSON.stringify([`ADVANCE ${adv1.paymentNumber} 10000.00`]) && v?.narration === `Paid to ${S.name} on account` && balanced(v), { refs: refsOf(v), narration: v?.narration })
  check('GET /payments/advances lists it with 10,000 left', (await leftOf(adv1.id))?.left === 10000)
  await sameOutstanding('advance of 10,000 paid')

  // ── Advance with TDS ────────────────────────────────────────────────────────
  const a2 = await advance({ amount: 9900, tdsAmount: 100, tdsSectionId: section.id, paymentDate: ADV_DAY })
  const adv2 = a2.body?.data
  check(
    `advance with TDS 100 on 10,000 under ${section.section} saves (201), section kept`,
    a2.status === 201 && n(adv2?.tdsAmount) === 100 && adv2?.tdsSectionId === section.id && a2.body?.message === `${adv2?.paymentNumber}: ${inr(9900)} paid to ${S.name} as an advance. ${inr(100)} tax deducted under ${section.section}.`,
    short(a2),
  )
  if (!adv2?.id) throw new Error('the TDS advance did not save')
  v = await paymentVoucher(adv2.id)
  const tdsLine = v?.lines.find((l) => l.ledger.systemKey === `TDS_PAYABLE:${section.id}`)
  const partyLine = v?.lines.find((l) => l.ledgerId === S.ledgerId)
  const cashLine = v?.lines.find((l) => l.ledgerId === cash.id)
  check(
    `advance with TDS: TDS Payable – ${section.section} credited 100, supplier debited 10,000 (ADVANCE 10,000), cash credited 9,900`,
    !!tdsLine && n(tdsLine.credit) === 100 && n(tdsLine.debit) === 0 && n(partyLine?.debit) === 10000 && n(cashLine?.credit) === 9900 && JSON.stringify(refsOf(v)) === JSON.stringify([`ADVANCE ${adv2.paymentNumber} 10000.00`]) && balanced(v),
    v?.lines.map((l) => [l.ledger.name, n(l.debit), n(l.credit)]),
  )
  await sameOutstanding('advance with TDS paid')

  // ── Refused advances ────────────────────────────────────────────────────────
  const paymentsOfS = () => prisma.supplierPayment.count({ where: { supplierId: S.id } })
  const before = await paymentsOfS()
  const noSection = await advance({ amount: 5000, tdsAmount: 50, paymentDate: ADV_DAY })
  check('TDS_SECTION_NEEDED when TDS is given and neither the window nor the supplier has a section', noSection.status === 400 && noSection.body?.code === 'TDS_SECTION_NEEDED', short(noSection))
  if (otherPo) {
    const badPo = await advance({ amount: 1000, purchaseOrderId: otherPo.id, paymentDate: ADV_DAY })
    check(`BAD_PO for another supplier's order (${otherPo.poNumber})`, badPo.status === 400 && badPo.body?.code === 'BAD_PO' && badPo.body?.message === `${otherPo.poNumber} is not ${S.name}'s order. Pick one of theirs, or leave it empty.`, short(badPo))
  } else check("BAD_PO for another supplier's order", false, 'no other non-VHAGAR order on this database to try')
  check('neither refused advance saved anything', (await paymentsOfS()) === before)

  // ── Set off 4,000 against bill A ────────────────────────────────────────────
  const s1 = await setOff(adv1.id, [[A, 4000]])
  check('set-off 4,000 against A → 200', s1.status === 200 && s1.body?.message === `${adv1.paymentNumber} set off against ${A.billNumber}. ${inr(6000)} stays as advance.`, short(s1))
  const a1now = await billNow(A.id)
  check('A paid +4,000, balance −4,000, PARTIAL', a1now.paid === 4000 && a1now.balance === 1000 && a1now.status === 'PARTIAL', a1now)
  check('advance left 6,000 (GET /payments/advances)', (await leftOf(adv1.id))?.left === 6000)
  v = await paymentVoucher(adv1.id)
  check('voucher refs = AGAINST_REF A 4,000 + ADVANCE 6,000, still balanced', JSON.stringify(refsOf(v)) === JSON.stringify([`ADVANCE ${adv1.paymentNumber} 6000.00`, `AGAINST_REF ${A.no} 4000.00`]) && balanced(v) && n(v?.amount) === 10000, refsOf(v))
  await sameOutstanding('4,000 set off against A')

  // ── The rest across bills B and C in one call ───────────────────────────────
  const s2 = await setOff(adv1.id, [[B, 3000], [C, 3000]])
  check('set-off of the rest across B and C in one call → 200', s2.status === 200 && s2.body?.message === `${adv1.paymentNumber} set off against ${B.billNumber}, ${C.billNumber}.`, short(s2))
  v = await paymentVoucher(adv1.id)
  check('ADVANCE ref gone: AGAINST_REF A 4,000 + B 3,000 + C 3,000, balanced', JSON.stringify(refsOf(v)) === JSON.stringify([`AGAINST_REF ${A.no} 4000.00`, `AGAINST_REF ${B.no} 3000.00`, `AGAINST_REF ${C.no} 3000.00`]) && balanced(v), refsOf(v))
  check('a used-up advance is no longer listed', (await leftOf(adv1.id)) === null)
  const [bNow, cNow] = [await billNow(B.id), await billNow(C.id)]
  check('B PAID, C PARTIAL with 1,000 left', bNow.status === 'PAID' && bNow.balance === 0 && cNow.status === 'PARTIAL' && cNow.balance === 1000, { bNow, cNow })
  await sameOutstanding('the rest set off against B and C')

  // ── An ordinary bill payment, exactly as before ─────────────────────────────
  const existing = await prisma.supplierPayment.findFirst({
    where: { invoiceId: { not: null }, status: 'POSTED', tdsAmount: 0, mode: 'CASH', bankAccountId: null, supplierId: { notIn: [S.id, S2.id] } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, paymentNumber: true, supplier: { select: { name: true } }, invoice: { select: { billNumber: true, supplierInvoiceNo: true } } },
  })
  const pay = await call('POST', '/purchase/payments', { billId: H.id, amount: 1000, mode: 'CASH', paymentDate: TODAY, notes: `TEST ${TAG}` })
  const normal = pay.body?.data
  if (normal?.id) made.paymentIds.add(normal.id)
  check('paying an ordinary bill still works (201), message as before', pay.status === 201 && normal?.invoiceId === H.id && pay.body?.message === `${normal?.paymentNumber} recorded against ${H.billNumber}.`, short(pay))
  const hNow = await billNow(H.id)
  check('the ordinary bill: paid 1,000, balance 2,000, PARTIAL', hNow.paid === 1000 && hNow.balance === 2000 && hNow.status === 'PARTIAL', hNow)
  const shape = (vv: V | null, supplierName: string, billNo: string, paymentNumber: string) =>
    vv && {
      kind: vv.kind,
      no: vv.voucherNo === paymentNumber,
      narration: vv.narration?.replace(supplierName, '<supplier>').replace(billNo, '<bill>'),
      lines: vv.lines.map((l) => ({
        side: n(l.debit) > 0 ? 'Dr' : 'Cr',
        ledger: l.ledger.supplierId ? 'supplier' : l.ledger.systemKey,
        refs: l.billRefs.map((r) => `${r.kind}${r.billNo === billNo ? ' <bill>' : ''}${r2(n(r.amount)) === r2(n(l.debit) - n(l.credit)) ? ' =line' : ''}`),
      })),
    }
  const mine = normal?.id ? shape(await paymentVoucher(normal.id), S.name, H.no, normal.paymentNumber) : null
  const theirs = existing ? shape(await paymentVoucher(existing.id), existing.supplier.name, existing.invoice!.supplierInvoiceNo?.trim() || existing.invoice!.billNumber, existing.paymentNumber) : null
  const expected = { kind: 'PAYMENT', no: true, narration: 'Paid to <supplier> against bill <bill>', lines: [{ side: 'Dr', ledger: 'supplier', refs: ['AGAINST_REF <bill> =line'] }, { side: 'Cr', ledger: 'CASH', refs: [] }] }
  check(
    `its voucher has the same shape as before${theirs ? ` (as ${existing!.paymentNumber})` : ''}: supplier Dr with one AGAINST_REF of the bill, cash Cr`,
    JSON.stringify(mine) === JSON.stringify(expected) && (!theirs || JSON.stringify(theirs) === JSON.stringify(expected)),
    { mine, theirs },
  )
  const list = await call('GET', `/purchase/payments?supplierId=${S.id}`)
  const rowOf = (id: string) => (list.body?.data ?? []).find((p: any) => p.id === id)
  check('GET /payments: the ordinary payment has no advanceLeft and no set-offs; advances carry advanceLeft', !!rowOf(normal?.id) && !('advanceLeft' in rowOf(normal?.id)) && rowOf(normal?.id).advanceSetOffs?.length === 0 && rowOf(adv2.id)?.advanceLeft === 10000 && rowOf(adv1.id)?.advanceLeft === 0)
  await sameOutstanding('an ordinary bill paid')

  // ── Refusals ────────────────────────────────────────────────────────────────
  const a3 = await advance({ amount: 2000, paymentDate: ADV_DAY })
  const adv3 = a3.body?.data
  if (!adv3?.id) throw new Error('the third advance did not save')
  await sameOutstanding('a third advance of 2,000 paid')
  const watched = [A, D, E, F, G, X]
  const figuresBefore = JSON.stringify(await Promise.all(watched.map((b) => billNow(b.id))))
  const refused = async (name: string, r: Res, status: number, code: string, message?: string) =>
    check(name, r.status === status && r.body?.code === code && (message === undefined || r.body?.message === message), short(r))
  await refused('MORE_THAN_LEFT: 2,500 from an advance with 2,000 left', await setOff(adv3.id, [[G, 2500]]), 400, 'MORE_THAN_LEFT', `Only ${inr(2000)} of ${adv3.paymentNumber}'s balance can be set off; ${inr(2500)} was asked for.`)
  await refused('one paisa over is refused (2,000.01 of 2,000 left)', await setOff(adv3.id, [[G, 2000.01]]), 400, 'MORE_THAN_LEFT', `Only ${inr(2000)} of ${adv3.paymentNumber}'s balance can be set off; ${inr(2000.01)} was asked for.`)
  await refused('OVER_BILL: 1,500 against A, which owes 1,000', await setOff(adv3.id, [[A, 1500]]), 400, 'OVER_BILL', `Only ${inr(1000)} is owed on ${A.billNumber}; ${inr(1500)} was asked to be set off.`)
  await refused("OTHER_SUPPLIER: another supplier's bill", await setOff(adv3.id, [[X, 500]]), 400, 'OTHER_SUPPLIER')
  await refused('BILL_CANCELLED: a cancelled bill', await setOff(adv3.id, [[E, 500]]), 409, 'BILL_CANCELLED')
  await refused('SET_OFF_BEFORE_BILL: dated before the bill', await setOff(adv3.id, [[F, 500]], { setOffDate: BEFORE_LATE }), 400, 'SET_OFF_BEFORE_BILL')
  await refused('SET_OFF_BEFORE_ADVANCE: dated before the advance', await setOff(adv3.id, [[G, 500]], { setOffDate: BEFORE_ADV }), 400, 'SET_OFF_BEFORE_ADVANCE')
  await refused('TDS_ALREADY_ON_BILL: an advance with TDS against a bill with TDS', await setOff(adv2.id, [[D, 500]]), 400, 'TDS_ALREADY_ON_BILL')
  if (normal?.id) await refused("NOT_AN_ADVANCE: a bill payment's id", await setOff(normal.id, [[G, 100]]), 409, 'NOT_AN_ADVANCE')
  else check("NOT_AN_ADVANCE: a bill payment's id", false, 'no ordinary payment to try it with')
  check('the refusals changed no bill and set nothing off', JSON.stringify(await Promise.all(watched.map((b) => billNow(b.id)))) === figuresBefore && (await prisma.supplierAdvanceSetOff.count({ where: { paymentId: { in: [adv2.id, adv3.id] } } })) === 0 && (await leftOf(adv3.id))?.left === 2000)

  // ── Two clerks at once ──────────────────────────────────────────────────────
  const both = await Promise.all([setOff(adv3.id, [[G, 2000]]), setOff(adv3.id, [[F, 2000]])])
  const ok = both.filter((r) => r.status === 200)
  const no = both.filter((r) => r.status !== 200)
  const setOffSum = n((await prisma.supplierAdvanceSetOff.aggregate({ where: { paymentId: adv3.id }, _sum: { amount: true } }))._sum.amount)
  const [gNow, fNow] = [await billNow(G.id), await billNow(F.id)]
  check(
    'two set-offs in parallel cannot over-clear: exactly one succeeds, the other MORE_THAN_LEFT, 2,000 set off in all',
    ok.length === 1 && no.length === 1 && ['MORE_THAN_LEFT', 'OVER_BILL'].includes(no[0].body?.code) && setOffSum === 2000 && r2(2000 - setOffSum) >= 0 && [gNow.paid, fNow.paid].sort().join() === '0,2000',
    { both: both.map(short), setOffSum, gNow, fNow },
  )
  check('…and the advance is used up, never below nothing (no longer listed)', (await leftOf(adv3.id)) === null)
  await sameOutstanding('two set-offs at once')

  // ── Money settled elsewhere (a refund typed in Accounts as a Receipt) ───────
  const receipt = await prisma.voucher.create({
    data: {
      kind: 'RECEIPT',
      voucherNo: `${TAG}-R`,
      financialYear: fyOf(TODAY),
      date: dayValue(TODAY),
      narration: `TEST ${TAG}: ${S.name} refunds part of ${adv2.paymentNumber}`,
      amount: 1000,
      mode: 'CASH',
      status: 'POSTED',
      sourceType: null,
      sourceId: null,
      createdById: admin.id,
      lines: {
        create: [
          { ledgerId: cash.id, debit: 1000, credit: 0, sortOrder: 0 },
          {
            ledgerId: S.ledgerId,
            debit: 0,
            credit: 1000,
            sortOrder: 1,
            billRefs: { create: [{ ledgerId: S.ledgerId, kind: 'AGAINST_REF', billNo: adv2.paymentNumber, billDate: dayValue(ADV_DAY), amount: -1000 }] },
          },
        ],
      },
    },
    select: { id: true },
  })
  made.voucherIds.add(receipt.id)
  const after = await leftOf(adv2.id)
  check('money settled elsewhere: a posted Accounts Receipt against the advance takes 1,000 off what is left (9,000)', after?.left === 9000 && after?.elsewhere === 1000, after)
  await refused('money settled elsewhere is not set off again (the old full 10,000 refused)', await setOff(adv2.id, [[K, 10000]]), 400, 'MORE_THAN_LEFT', `Only ${inr(9000)} of ${adv2.paymentNumber}'s balance can be set off; ${inr(10000)} was asked for.`)
  await sameOutstanding('a refund entered in Accounts')

  // ── A closed period ─────────────────────────────────────────────────────────
  const a5 = await advance({ amount: 1500, paymentDate: OLD_ADV_DAY })
  const adv5 = a5.body?.data
  if (!adv5?.id) throw new Error('the advance in last month did not save')
  const v5before = await paymentVoucher(adv5.id)
  lockChanged = true
  await prisma.company.update({ where: { id: companyId }, data: { booksLockedUpTo: dayValue(LOCK_DAY) } })
  try {
    const inLocked = await advance({ amount: 100, paymentDate: addDays(LOCK_DAY, -2) })
    check(`the period is really closed: a new advance dated ${addDays(LOCK_DAY, -2)} is refused (PERIOD_LOCKED)`, inLocked.status === 409 && inLocked.body?.code === 'PERIOD_LOCKED', short(inLocked))
    const s5 = await setOff(adv5.id, [[L, 1000]])
    check(`closed period: set-off still saves (advance dated ${OLD_ADV_DAY}, books closed up to ${LOCK_DAY})`, s5.status === 200, short(s5))
    const v5 = await paymentVoucher(adv5.id)
    check(
      'closed period: voucher balances, keeps its date and amount; only its bill references change',
      balanced(v5) && istDay(v5!.date) === OLD_ADV_DAY && n(v5!.amount) === 1500 && JSON.stringify(refsOf(v5)) === JSON.stringify([`ADVANCE ${adv5.paymentNumber} 500.00`, `AGAINST_REF ${L.no} 1000.00`]) && v5!.revisions[0]?.action === 'BILLS_CHANGED' && v5!.narration === v5before?.narration,
      { refs: refsOf(v5), date: v5 && istDay(v5.date), revision: v5?.revisions[0], narration: [v5before?.narration, v5?.narration] },
    )
    const lNow = await billNow(L.id)
    check('closed period: L paid 1,000, PARTIAL', lNow.paid === 1000 && lNow.balance === 1000 && lNow.status === 'PARTIAL', lNow)
    await sameOutstanding('a set-off in a closed period')
  } finally {
    await prisma.company.update({ where: { id: companyId }, data: { booksLockedUpTo: lockBefore } })
    lockChanged = false
  }
  const reopened = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { booksLockedUpTo: true } })
  check('closed period: reopened to exactly as it was', (reopened.booksLockedUpTo?.getTime() ?? null) === (lockBefore?.getTime() ?? null))

  // ── Remove a set-off ────────────────────────────────────────────────────────
  const adv1Now = (await call('GET', `/purchase/payments/${adv1.id}`)).body?.data
  const soId = (b: Bill) => (adv1Now?.advanceSetOffs ?? []).find((s: any) => s.invoice?.id === b.id)?.id as string | undefined
  const [soA, soB, soC] = [soId(A), soId(B), soId(C)]
  const rmA = await call('DELETE', `/purchase/payments/${adv1.id}/set-offs/${soA}`, { reason: `TEST ${TAG} undo` })
  check('remove a set-off → 200, message says the bill is owed again', rmA.status === 200 && rmA.body?.message === `Set-off removed: ${A.billNumber} is owed ${inr(5000)} again.`, short(rmA))
  const aBack = await billNow(A.id)
  check('A owed again: paid 0, balance 5,000, UNPAID', aBack.paid === 0 && aBack.balance === 5000 && aBack.status === 'UNPAID', aBack)
  v = await paymentVoucher(adv1.id)
  check('voucher back to ADVANCE for that amount: AGAINST_REF B 3,000 + C 3,000 + ADVANCE 4,000, balanced', JSON.stringify(refsOf(v)) === JSON.stringify([`ADVANCE ${adv1.paymentNumber} 4000.00`, `AGAINST_REF ${B.no} 3000.00`, `AGAINST_REF ${C.no} 3000.00`]) && balanced(v), refsOf(v))
  check('the advance is listed again with 4,000 left', (await leftOf(adv1.id))?.left === 4000)
  await sameOutstanding('a set-off removed')

  // ── The bill guards, on a bill cleared only by a set-off ────────────────────
  const blocker = `${adv1.paymentNumber} (an advance) is set off against it — remove that set-off first`
  const delCheck = await call('GET', `/purchase/bills/${C.id}/delete-check`)
  const delBill = await call('DELETE', `/purchase/bills/${C.id}`, { reason: `TEST ${TAG}` })
  check(
    'bill delete with a set-off → refused with the set-off named',
    delCheck.status === 200 && (delCheck.body?.data?.blockers ?? []).includes(blocker) && delBill.status === 409 && delBill.body?.code === 'BILL_IN_USE' && delBill.body?.message === `${C.billNumber} cannot be deleted yet: ${blocker}.` && !!(await prisma.purchaseInvoice.findUnique({ where: { id: C.id } })),
    { check: delCheck.body?.data?.blockers, delete: short(delBill) },
  )
  await refused('bill edit with a set-off → BILL_PAID with the new wording', await call('PATCH', `/purchase/bills/${C.id}`, {}), 409, 'BILL_PAID', `${C.billNumber} has already been paid against, or an advance set off against it, and can no longer be edited. Raise a debit note instead.`)
  await refused('bill cancel with a set-off → BILL_PAID with the new wording', await call('PATCH', `/purchase/bills/${C.id}/cancel`, { reason: `TEST ${TAG}` }), 409, 'BILL_PAID', `${C.billNumber} has payments against it, or an advance set off against it. Reverse those payments or remove the set-off first, or raise a debit note.`)
  check('…and C is untouched', JSON.stringify(await billNow(C.id)) === JSON.stringify({ paid: 3000, balance: 1000, status: 'PARTIAL' }))
  // A bill paid only the ordinary way keeps the words it always had (final fix wave).
  await refused('bill edit of an ordinarily paid bill → BILL_PAID with the old wording, as before', await call('PATCH', `/purchase/bills/${H.id}`, {}), 409, 'BILL_PAID', `${H.billNumber} has already been paid against and can no longer be edited. Raise a debit note instead.`)
  await refused('bill cancel of an ordinarily paid bill → BILL_PAID with the old wording, as before', await call('PATCH', `/purchase/bills/${H.id}/cancel`, { reason: `TEST ${TAG}` }), 409, 'BILL_PAID', `${H.billNumber} has payments against it. Reverse those first, or raise a debit note.`)

  // ── Reverse and delete an advance with set-offs ─────────────────────────────
  const rev = await call('POST', `/purchase/payments/${adv1.id}/reverse`, { reason: `TEST ${TAG} reverse` })
  check('reverse an advance with set-offs → HAS_SET_OFFS naming B and C', rev.status === 409 && rev.body?.code === 'HAS_SET_OFFS' && rev.body?.message?.startsWith(`Remove the set-offs of ${adv1.paymentNumber} first (`) && rev.body.message.includes(B.billNumber) && rev.body.message.includes(C.billNumber), short(rev))
  const del = await call('DELETE', `/purchase/payments/${adv1.id}`, { reason: `TEST ${TAG} delete` })
  check('delete an advance with set-offs → HAS_SET_OFFS', del.status === 409 && del.body?.code === 'HAS_SET_OFFS', short(del))
  const rmB = await call('DELETE', `/purchase/payments/${adv1.id}/set-offs/${soB}`, { reason: `TEST ${TAG} undo` })
  const rmC = await call('DELETE', `/purchase/payments/${adv1.id}/set-offs/${soC}`, { reason: `TEST ${TAG} undo` })
  check('its two set-offs removed', rmB.status === 200 && rmC.status === 200, [short(rmB), short(rmC)])
  const rev2 = await call('POST', `/purchase/payments/${adv1.id}/reverse`, { reason: `TEST ${TAG} reverse` })
  v = await paymentVoucher(adv1.id)
  check('after removing them, reverse works: REVERSED, voucher cancelled, no longer listed', rev2.status === 200 && rev2.body?.data?.status === 'REVERSED' && v?.status === 'CANCELLED' && (await leftOf(adv1.id)) === null, short(rev2))
  check('…and its message is an advance\'s, not "the bill is owed again"', rev2.body?.message === `${adv1.paymentNumber} reversed. It no longer counts as an advance to ${S.name}.`, short(rev2))
  const [bBack, cBack] = [await billNow(B.id), await billNow(C.id)]
  check('B and C owed in full again', bBack.balance === 3000 && bBack.status === 'UNPAID' && cBack.balance === 4000 && cBack.status === 'UNPAID', { bBack, cBack })
  await sameOutstanding('the advance reversed')

  await finalFixChecks({ S, S2, admin, section, receipt, adv2, leftOf, sameOutstanding, advance, setOff, refused, bills: { H, M, N, P, Q } })
}

type TestBill = { id: string; billNumber: string; no: string; total: number }
type FinalCtx = {
  S: Ctx['S']
  S2: Ctx['S2']
  admin: { id: string }
  section: Ctx['section']
  receipt: { id: string }
  adv2: { id: string; paymentNumber: string }
  leftOf: (paymentId: string) => Promise<any>
  sameOutstanding: (step: string) => Promise<void>
  advance: (body: Record<string, unknown>) => Promise<Res>
  setOff: (paymentId: string, lines: Array<[TestBill, number]>, extra?: Record<string, unknown>) => Promise<Res>
  refused: (name: string, r: Res, status: number, code: string, message?: string) => Promise<void>
  bills: Record<'H' | 'M' | 'N' | 'P' | 'Q', TestBill>
}

/**
 * The final review's fix wave (24 Dec 2026): paying the rest of a set-off
 * bill, a debit note after a set-off, "as on" with a set-off, the TDS
 * register's advance row, the prints, the bill's own set-off rows, the
 * openAdvances batch, and the three new refusals (settled in Accounts, before
 * the books start, an order an advance names).
 */
async function finalFixChecks({ S, S2, admin, section, receipt, adv2, leftOf, sameOutstanding, advance, setOff, refused, bills }: FinalCtx) {
  const { H, M, N, P, Q } = bills

  // ── The TDS register's row for an advance with TDS ──────────────────────────
  const tdsReg = await call('GET', `/reports/tds-register/run?supplierId=${S.id}&source=PAYMENT`)
  const advRow = (tdsReg.body?.data?.rows ?? []).find((r: any) => r.document === adv2.paymentNumber)
  check(
    `TDS register: the advance with TDS has its own row — on 10,000 (amount + TDS), under ${section.section}, TDS 100, no bill`,
    tdsReg.status === 200 && !!advRow && n(advRow.amount) === 10000 && advRow.section === section.section && n(advRow.tds) === 100 && advRow.billNumber === '',
    { status: tdsReg.status, advRow },
  )

  // ── Pay the rest of a bill that already has a set-off; a paisa over refused ─
  const a6 = await advance({ amount: 4000, paymentDate: ADV_DAY })
  const adv6 = a6.body?.data
  if (!adv6?.id) throw new Error('the fourth advance did not save')
  const s6 = await setOff(adv6.id, [[M, 2000], [N, 1000]])
  const mSet = await billNow(M.id)
  check('set off 2,000 against M and 1,000 against N → M paid 2,000, owes 3,000', s6.status === 200 && mSet.paid === 2000 && mSet.balance === 3000 && mSet.status === 'PARTIAL', { s6: short(s6), mSet })
  const paisaOver = await call('POST', '/purchase/payments', { billId: M.id, amount: 3000.01, mode: 'CASH', paymentDate: TODAY, notes: `TEST ${TAG}` })
  if (paisaOver.body?.data?.id) made.paymentIds.add(paisaOver.body.data.id)
  await refused('paying one paisa more than a set-off bill still owes (3,000.01 of 3,000) → OVERPAYMENT', paisaOver, 400, 'OVERPAYMENT', `That is more than is owed — only ₹3000.00 is left on ${M.billNumber}.`)
  const rest = await call('POST', '/purchase/payments', { billId: M.id, amount: 3000, mode: 'CASH', paymentDate: TODAY, notes: `TEST ${TAG}` })
  const restPay = rest.body?.data
  if (restPay?.id) made.paymentIds.add(restPay.id)
  const mPaid = await billNow(M.id)
  check('paying the rest (3,000) of a bill that has a set-off works: 201, M PAID, paid 5,000, owes 0', rest.status === 201 && mPaid.paid === 5000 && mPaid.balance === 0 && mPaid.status === 'PAID', { rest: short(rest), mPaid })
  const restPrint = restPay?.id ? await call('GET', `/purchase/payments/${restPay.id}/print`) : null
  const restPrinted = restPrint?.body?.data?.payment
  check(
    "the rest payment's print: owed just before it 3,000 (5,000 less the 2,000 set off earlier), and no advance block",
    restPrint?.status === 200 && n(restPrinted?.invoice?.balanceBefore) === 3000 && !('advance' in (restPrinted ?? {})),
    { balanceBefore: restPrinted?.invoice?.balanceBefore, keys: Object.keys(restPrinted ?? {}) },
  )
  await sameOutstanding('the rest of a set-off bill paid')

  // ── The advance's print, with set-offs and without ──────────────────────────
  const advPrint = await call('GET', `/purchase/payments/${adv6.id}/print`)
  const block = advPrint.body?.data?.payment?.advance
  const listedSetOffs = (block?.setOffs ?? []).map((s: any) => `${s.billNumber} ${n(s.amount)}`).sort()
  check(
    "an advance's print with set-offs names the bills (M 2,000, N 1,000) and what is left (1,000)",
    advPrint.status === 200 && block?.left === 1000 && JSON.stringify(listedSetOffs) === JSON.stringify([`${M.billNumber} 2000`, `${N.billNumber} 1000`].sort()),
    block,
  )
  const plainPrint = await call('GET', `/purchase/payments/${adv2.id}/print`)
  check("an advance with no set-offs prints as before: no advance block", plainPrint.status === 200 && !('advance' in (plainPrint.body?.data?.payment ?? {})))

  // ── The bill's own screen: its set-offs, beside its payments ────────────────
  const list = await call('GET', `/purchase/bills?supplierId=${S.id}&limit=100`)
  const rowOf = (id: string) => (list.body?.data ?? []).find((b: any) => b.id === id)
  const mRow = rowOf(M.id)
  const hRow = rowOf(H.id)
  check(
    'bills list: a set-off bill carries its set-off (M: the advance, 2,000), an ordinary bill an empty list (H)',
    list.status === 200 && mRow?.advanceSetOffs?.length === 1 && mRow.advanceSetOffs[0].payment?.paymentNumber === adv6.paymentNumber && n(mRow.advanceSetOffs[0].amount) === 2000 && Array.isArray(hRow?.advanceSetOffs) && hRow.advanceSetOffs.length === 0,
    { m: mRow?.advanceSetOffs, h: hRow?.advanceSetOffs },
  )
  check(
    "…and the rows add up: M's payment (3,000) + set-off (2,000) = its paid 5,000",
    r2((mRow?.payments ?? []).reduce((t: number, p: any) => t + n(p.amount), 0) + (mRow?.advanceSetOffs ?? []).reduce((t: number, s: any) => t + n(s.amount), 0)) === n(mRow?.paidAmount) && n(mRow?.paidAmount) === 5000,
  )
  const one = await call('GET', `/purchase/bills/${M.id}`)
  check('GET /bills/:id carries the same set-off', one.status === 200 && one.body?.data?.advanceSetOffs?.length === 1 && n(one.body.data.advanceSetOffs[0].amount) === 2000)

  // ── A posted debit note after a set-off ─────────────────────────────────────
  const note = await prisma.purchaseNote.create({
    data: {
      noteNumber: `${TAG}-DN`,
      status: 'POSTED',
      reason: 'WRONG_RATE',
      effect: 'REDUCES_PAYABLE',
      supplierId: S.id,
      billId: N.id,
      taxableAmount: 500,
      totalAmount: 500,
      notes: `TEST ${TAG}`,
      createdById: admin.id,
      postedById: admin.id,
      postedAt: new Date(),
    },
    select: { id: true },
  })
  made.noteIds.push(note.id)
  await prisma.$transaction((tx) => syncBillAdjustments(tx, N.id))
  const nNoted = await billNow(N.id)
  check('a posted debit note of 500 after a 1,000 set-off on N: the set-off stays in paid (1,000), owes 5,000 − 500 − 1,000 = 3,500', nNoted.paid === 1000 && nNoted.balance === 3500 && nNoted.status === 'PARTIAL', nNoted)
  // Taken away again (it was never posted to the books), so the next steps compare like with like.
  await prisma.purchaseNote.delete({ where: { id: note.id } })
  await prisma.$transaction((tx) => syncBillAdjustments(tx, N.id))
  const nBack = await billNow(N.id)
  check('…and with the note gone again N is back to paid 1,000, owes 4,000', nBack.paid === 1000 && nBack.balance === 4000 && nBack.status === 'PARTIAL', nBack)
  made.noteIds = made.noteIds.filter((id) => id !== note.id)

  // ── Supplier outstanding "as on", with a set-off on a past day ──────────────
  const SET_OFF_DAY = addDays(TODAY, -5)
  const s7 = await setOff(adv6.id, [[P, 1000]], { setOffDate: SET_OFF_DAY })
  check(`set off the last 1,000 of the advance against P, dated ${SET_OFF_DAY}`, s7.status === 200, short(s7))
  const asOn = async (ymd: string) => {
    const r = await call('GET', `/reports/supplier-outstanding/run?supplierId=${S.id}&asOn=${ymd}`)
    return { status: r.status, row: (r.body?.data?.rows ?? []).find((x: any) => x.billNumber === P.billNumber) }
  }
  const dayBefore = await asOn(addDays(SET_OFF_DAY, -1))
  const onTheDay = await asOn(SET_OFF_DAY)
  check(`supplier outstanding as on ${addDays(SET_OFF_DAY, -1)}, the day before the set-off: not counted (P paid 0, outstanding 3,000)`, dayBefore.status === 200 && n(dayBefore.row?.paid) === 0 && n(dayBefore.row?.balance) === 3000, dayBefore.row)
  check(`…as on ${SET_OFF_DAY}, the set-off day: counted (P paid 1,000, outstanding 2,000)`, onTheDay.status === 200 && n(onTheDay.row?.paid) === 1000 && n(onTheDay.row?.balance) === 2000, onTheDay.row)
  await sameOutstanding('a set-off dated on a past day')

  // ── An order an advance names cannot be deleted ─────────────────────────────
  const po = await prisma.purchaseOrder.create({
    data: { poNumber: `${TAG}-PO`, supplierId: S.id, createdById: admin.id, remark: `TEST ${TAG}` },
    select: { id: true, poNumber: true },
  })
  made.orderIds.push(po.id)
  const a8 = await advance({ amount: 300, paymentDate: ADV_DAY, purchaseOrderId: po.id })
  const adv8 = a8.body?.data
  check('an advance against the test order saves (201)', a8.status === 201 && adv8?.purchaseOrderId === po.id, short(a8))
  if (adv8?.id) {
    await refused(
      'deleting that order permanently → PO_HAS_ADVANCE, naming the advance',
      await call('DELETE', `/purchase/orders/${po.id}?permanent=1`),
      409,
      'PO_HAS_ADVANCE',
      `${adv8.paymentNumber} (an advance) was paid against ${po.poNumber}, so it cannot be deleted. Cancel the order instead, or delete that advance first.`,
    )
    await refused('moving it to the recycle bin → the same refusal', await call('DELETE', `/purchase/orders/${po.id}`), 409, 'PO_HAS_ADVANCE')
    const still = await prisma.purchaseOrder.findUnique({ where: { id: po.id }, select: { deletedAt: true } })
    check('…and the order is still there, not in the bin', !!still && still.deletedAt === null)
  }
  await sameOutstanding('an advance against an order')

  // ── openAdvances: one at a time agrees, and the queries do not grow ─────────
  const posted = await prisma.supplierPayment.findMany({ where: { invoiceId: null, status: 'POSTED' }, select: { id: true, paymentNumber: true } })
  const listed = new Map((await openAdvances(prisma)).map((a) => [a.id, a]))
  const disagree: unknown[] = []
  let withElsewhere = 0
  let usedUp = 0
  for (const p of posted) {
    const single = await advanceLeft(prisma, p.id)
    const row = listed.get(p.id)
    if (single.elsewhere !== 0) withElsewhere++
    if (single.left === 0) usedUp++
    const same = single.left > 0 ? !!row && row.left === single.left && row.setOff === single.setOff && row.elsewhere === single.elsewhere : row === undefined
    if (!same) disagree.push({ number: p.paymentNumber, single, row })
  }
  check(
    `openAdvances gives what advanceLeft gives, one at a time, for every posted advance on the database (${posted.length}: ${usedUp} used up, ${withElsewhere} settled partly in Accounts)`,
    disagree.length === 0 && posted.length >= 5 && usedUp >= 1 && withElsewhere >= 1,
    disagree,
  )
  const counter = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] })
  let queries = 0
  counter.$on('query', () => {
    queries++
  })
  const queriesFor = async (supplierId: string) => {
    queries = 0
    const rows = await openAdvances(counter as unknown as Prisma.TransactionClient, supplierId)
    return { queries, open: rows.length }
  }
  try {
    await advance({ supplierId: S2.id, amount: 100, paymentDate: ADV_DAY })
    const withOne = await queriesFor(S2.id)
    for (let i = 0; i < 4; i++) await advance({ supplierId: S2.id, amount: 100, paymentDate: ADV_DAY })
    const withFive = await queriesFor(S2.id)
    check(
      `openAdvances reads the same number of queries for 1 open advance as for 5 (${withOne.queries} and ${withFive.queries})`,
      withOne.open === 1 && withFive.open === 5 && withOne.queries === withFive.queries && withOne.queries > 0 && withOne.queries <= 10,
      { withOne, withFive },
    )
  } finally {
    await counter.$disconnect()
  }

  // ── Reverse or delete an advance Accounts has partly settled ────────────────
  const settledMsg = `${inr(1000)} of ${adv2.paymentNumber} was settled in Accounts by ${TAG}-R. Cancel or reverse that entry first.`
  await refused('reverse an advance an Accounts Receipt has partly settled → SETTLED_IN_ACCOUNTS, naming the receipt', await call('POST', `/purchase/payments/${adv2.id}/reverse`, { reason: `TEST ${TAG} reverse` }), 409, 'SETTLED_IN_ACCOUNTS', settledMsg)
  await refused('delete it → SETTLED_IN_ACCOUNTS, the same words', await call('DELETE', `/purchase/payments/${adv2.id}`, { reason: `TEST ${TAG} delete` }), 409, 'SETTLED_IN_ACCOUNTS', settledMsg)
  const adv2Still = await prisma.supplierPayment.findUnique({ where: { id: adv2.id }, select: { status: true } })
  check('…and the advance is untouched: still POSTED, still 9,000 left', adv2Still?.status === 'POSTED' && (await leftOf(adv2.id))?.left === 9000)
  const cancelled = await call('POST', `/accounts/vouchers/${receipt.id}/cancel`, { reason: `TEST ${TAG} undo the refund` })
  check('the Receipt is cancelled in Accounts → the advance has its 10,000 back', cancelled.status === 200 && (await leftOf(adv2.id))?.left === 10000, short(cancelled))
  const revAfter = await call('POST', `/purchase/payments/${adv2.id}/reverse`, { reason: `TEST ${TAG} reverse` })
  check('…and now the reverse works, with an advance\'s message', revAfter.status === 200 && revAfter.body?.data?.status === 'REVERSED' && revAfter.body?.message === `${adv2.paymentNumber} reversed. It no longer counts as an advance to ${S.name}.`, short(revAfter))
  await sameOutstanding('a settled advance reversed after its Accounts entry was cancelled')

  // ── Before the books start ──────────────────────────────────────────────────
  const startDay = istDay(startBefore as Date)
  const early = await advance({ amount: 100, paymentDate: addDays(startDay, -1) })
  await refused(
    `Pay advance dated ${addDays(startDay, -1)}, the day before the books start → BEFORE_BOOKS_START`,
    early,
    400,
    'BEFORE_BOOKS_START',
    `The books start on ${dayText(startDay)}. Money paid ahead before then belongs in Accounts → Opening.`,
  )
  const a9 = await advance({ amount: 500, paymentDate: ADV_DAY })
  const adv9 = a9.body?.data
  if (!adv9?.id) throw new Error('the books-start advance did not save')
  const qBefore = JSON.stringify(await billNow(Q.id))
  const LATER_START = addDays(ADV_DAY, 1)
  startChanged = true
  await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: dayValue(LATER_START) } })
  try {
    await refused(
      `set off an advance dated ${ADV_DAY} once the books start is moved to ${LATER_START} → BEFORE_BOOKS_START`,
      await setOff(adv9.id, [[Q, 500]]),
      400,
      'BEFORE_BOOKS_START',
      `${adv9.paymentNumber} is dated before the books start on ${dayText(LATER_START)}. Money paid ahead before then belongs in Accounts → Opening, so it cannot be set off here.`,
    )
    check('…and nothing was set off: Q unchanged, no set-off row', JSON.stringify(await billNow(Q.id)) === qBefore && (await prisma.supplierAdvanceSetOff.count({ where: { paymentId: adv9.id } })) === 0)
  } finally {
    await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: startBefore } })
    startChanged = false
  }
  const restored = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { booksStartDate: true } })
  check('the books start is back exactly as it was', (restored.booksStartDate?.getTime() ?? null) === (startBefore?.getTime() ?? null))
  const s9 = await setOff(adv9.id, [[Q, 500]])
  check('…and with it back, the same set-off saves', s9.status === 200, short(s9))
  await sameOutstanding('the books-start checks')
}

/** Only what this run made, even after a failure. */
async function cleanUp(countsBefore: Map<string, number>) {
  if (lockChanged) {
    await prisma.company.update({ where: { id: companyId }, data: { booksLockedUpTo: lockBefore } }).catch((e) => console.error('could not reopen the books:', e))
  }
  if (startChanged) {
    await prisma.company.update({ where: { id: companyId }, data: { booksStartDate: startBefore } }).catch((e) => console.error('could not put the books start back:', e))
  }
  // Every payment of the two test suppliers since the run began is this run's: they had none before.
  for (const p of await prisma.supplierPayment.findMany({ where: { supplierId: { in: supplierIds }, createdAt: { gte: started } }, select: { id: true } })) made.paymentIds.add(p.id)
  const paymentIds = [...made.paymentIds]
  const billIds = made.billIds
  const voucherWhere = {
    OR: [
      { sourceType: 'SUPPLIER_PAYMENT', sourceId: { in: paymentIds } },
      { sourceType: 'PURCHASE_BILL', sourceId: { in: billIds } },
      { id: { in: [...made.voucherIds] } },
      { voucherNo: { startsWith: TAG } },
    ],
  }
  // The test notes made straight in the database, the test orders, and the Receipt Accounts cancelled.
  const noteWhere = { OR: [{ id: { in: made.noteIds } }, { noteNumber: { startsWith: TAG } }] }
  const orderWhere = { OR: [{ id: { in: made.orderIds } }, { poNumber: { startsWith: TAG } }] }
  const audits = { entityId: { in: [...paymentIds, ...billIds, ...made.voucherIds, ...made.orderIds, ...made.noteIds] }, createdAt: { gte: started } }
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
        // The orders after the advances that name them; the notes before the bills they adjust.
        await tx.purchaseOrder.deleteMany({ where: orderWhere })
        await tx.purchaseNote.deleteMany({ where: noteWhere })
        await tx.purchaseInvoice.deleteMany({ where: { id: { in: billIds } } })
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

  const left = {
    bills: await prisma.purchaseInvoice.count({ where: { id: { in: billIds } } }),
    payments: await prisma.supplierPayment.count({ where: { OR: [{ id: { in: paymentIds } }, { supplierId: { in: supplierIds }, createdAt: { gte: started } }] } }),
    setOffs: await prisma.supplierAdvanceSetOff.count({ where: { OR: [{ paymentId: { in: paymentIds } }, { invoiceId: { in: billIds } }] } }),
    vouchers: await prisma.voucher.count({ where: voucherWhere }),
    orders: await prisma.purchaseOrder.count({ where: orderWhere }),
    notes: await prisma.purchaseNote.count({ where: noteWhere }),
    newLedgers: await prisma.ledger.count({ where: { id: { notIn: [...ledgersBefore] } } }),
    audits: await prisma.auditLog.count({ where: audits }),
  }
  const total = Object.values(left).reduce((t, x) => t + x, 0)
  console.log(`left over: ${total} ${JSON.stringify(left)}`)
  check('clean-up: nothing this run made is left (0 left over)', total === 0, left)
  const countsAfter = await tableCounts()
  const changed = [...new Set([...countsBefore.keys(), ...countsAfter.keys()])].filter((t) => countsBefore.get(t) !== countsAfter.get(t)).map((t) => `${t} ${countsBefore.get(t)} → ${countsAfter.get(t)}`)
  check('clean-up: every table has the rows it had before the run', changed.length === 0, changed)
  const lock = await prisma.company.findUnique({ where: { id: companyId }, select: { booksLockedUpTo: true, booksStartDate: true } })
  check('clean-up: the books closing date is as it was', (lock?.booksLockedUpTo?.getTime() ?? null) === (lockBefore?.getTime() ?? null))
  check('clean-up: the books start date is as it was', (lock?.booksStartDate?.getTime() ?? null) === (startBefore?.getTime() ?? null))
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
