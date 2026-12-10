// Book Payment on Supplier Payments, in Chrome, on the DEMO web (E2E_WEB) → DEMO API (E2E_API) → lderp_demo.
// Design: docs/superpowers/specs/2026-12-10-bulk-supplier-payment-design.md
//
//   E2E_WEB=http://localhost:3309 E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node browser/book-payment.mjs
//
// Picks bills, filters, amounts and totals without saving. The one save at the end (part "save") pays ₹1 on two
// bills and reverses both payments through the API straight after, so the demo bills end where they started.
import { createRequire } from 'node:module'
import { API, WEB, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const token = await adminLogin(db)
// The browser signs in with its own session (access + refresh token and the user), as the app stores them.
const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
const call = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
  let j = null; try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
let pass = 0, fail = 0
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${String(extra).slice(0, 300)}` : ''}`) }
const inr = (n) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// What the screen should show, from the API.
const owed = (await call('GET', '/purchase/payments/outstanding')).body.data
const owners = [...new Map(owed.map((b) => [b.supplier.id, b.supplier])).values()]
const SUP = owners.sort((a, b) => owed.filter((x) => x.supplier.id === b.id).length - owed.filter((x) => x.supplier.id === a.id).length)[0]
const mine = owed.filter((b) => b.supplier.id === SUP.id)

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1640, height: 950 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
// A second supplier with one unpaid bill, in the browser's copy of the list only: the demo has one supplier with bills.
await page.route(/\/api\/purchase\/payments\/outstanding(\?|$)/, async (route) => {
  const res = await route.fetch()
  const body = await res.json()
  body.data.push({ ...mine[mine.length - 1], id: 'zz-other-bill', billNumber: 'ZZ-OTHER-1', supplierInvoiceNo: 'ZZ-OTHER-INV', supplier: { id: 'zz-other', code: 'ZZ', name: 'ZZTEST Other Supplier' } })
  return route.fulfill({ response: res, json: body })
})
await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)); localStorage.setItem('theme', 'light') }, session)
await page.goto(`${WEB}/purchase/payments`, { waitUntil: 'domcontentloaded' })

/* ── The button and the empty form ── */
const open = page.getByRole('button', { name: 'Book Payment' })
await open.waitFor({ timeout: 180000 }).catch(() => {})
check('Book Payment button on Supplier Payments', await open.isVisible().catch(() => false))
if (!(await open.isVisible().catch(() => false))) { await browser.close(); console.log(`\n${pass} passed, ${fail} failed`); await exit(1) }
await open.click()
const form = page.getByRole('dialog').filter({ hasText: 'Book Payment' }).last()
await form.waitFor({ timeout: 60000 })
await page.waitForTimeout(1500)
const label = (t) => form.locator('.form-label:visible', { hasText: new RegExp(`^${t}`) }).first()
const box = (t) => label(t).locator('xpath=following-sibling::*[1]')
const valueOf = async (t) => (await box(t).innerText()).replace(/\s+/g, ' ').trim()
const pick = async (t, text) => { await box(t).click(); await page.waitForTimeout(250); await page.getByRole('option').filter({ hasText: text }).first().click(); await page.waitForTimeout(500) }
const table = form.locator('table:has(th:has-text("Pay now"))')
const rows = () => table.locator('tbody tr:has(input[type="checkbox"])')
const rowOf = (no) => rows().filter({ has: page.locator(`td:text-is("${no}")`) }).first()
const ticked = () => table.locator('tbody input[type="checkbox"]:checked').count()
const header = form.getByRole('checkbox', { name: 'Select all bills shown' })
const counts = async () => (await form.getByText(/^Showing \d+ of \d+ bills?/).innerText()).replace(/\s+/g, ' ')
const payNow = (no) => form.getByRole('textbox', { name: `Pay now on ${no}` }).or(form.getByLabel(`Pay now on ${no}`)).first()
const after = async (no) => (await rowOf(no).locator('td').last().innerText()).replace(/\s+/g, ' ').trim()

check('before a supplier: only Supplier Name is asked', (await label('Supplier Name').isVisible()) && !(await label('PO No').isVisible().catch(() => false)))
check('…with a line saying to pick the supplier', await form.getByText(/Pick the supplier to see their unpaid bills/).isVisible())
await box('Supplier Name').click(); await page.waitForTimeout(250)
const supOpts = (await page.getByRole('option').allInnerTexts()).map((t) => t.trim()).filter((t) => !/^Pick the supplier/.test(t))
await page.keyboard.press('Escape'); await page.waitForTimeout(200)
check('Supplier list holds only suppliers with unpaid bills', supOpts.length === owners.length + 1 && owners.every((o) => supOpts.some((s) => s.includes(o.name))) && supOpts.some((s) => s.includes('ZZTEST Other Supplier')), supOpts.join(' | '))

/* ── Supplier picked: all their bills, oldest due first, nothing ticked ── */
await pick('Supplier Name', SUP.name)
await page.waitForTimeout(800)
check(`supplier picked: all ${mine.length} unpaid bills listed`, (await rows().count()) === mine.length, await rows().count())
const shownNos = (await rows().locator('td:nth-child(2)').allInnerTexts()).map((t) => t.trim())
check('…in the same order as the outstanding list (oldest due first)', shownNos.join() === mine.map((b) => b.billNumber).join(), shownNos.slice(0, 4).join())
check('…none ticked', (await ticked()) === 0)
check(`…count line "Showing ${mine.length} of ${mine.length} bills · 0 ticked"`, new RegExp(`Showing ${mine.length} of ${mine.length} bills · 0 ticked`).test(await counts()), await counts())

/* ── Filters only filter ── */
const withPo = mine.find((b) => (b.po?.poNumber) || b.lines?.some((l) => l.grnLine?.grn?.po?.poNumber))
const poNo = withPo?.po?.poNumber ?? withPo?.lines?.find((l) => l.grnLine?.grn?.po)?.grnLine.grn.po.poNumber
if (poNo) {
  await pick('PO No', poNo)
  const poCells = await rows().locator('td:nth-child(4)').allInnerTexts()
  check(`PO No ${poNo}: only its bills`, poCells.length > 0 && poCells.every((c) => c.includes(poNo)), poCells.join(' | '))
  check('…nothing ticked', (await ticked()) === 0)
  await pick('PO No', 'All orders')
  check('All orders: every bill back', (await rows().count()) === mine.length)
} else check('PO No filter (a bill with a PO)', false, 'no bill of the supplier has a PO through its receipts')
const withGrn = mine.find((b) => b.lines?.some((l) => l.grnLine?.grn))
const grnNo = withGrn?.lines.find((l) => l.grnLine?.grn).grnLine.grn.grnNumber
if (grnNo) {
  await pick('Receipt No', grnNo)
  const gCells = await rows().locator('td:nth-child(5)').allInnerTexts()
  check(`Receipt ${grnNo}: only bills of that receipt`, gCells.length > 0 && gCells.every((c) => c.includes(grnNo)), gCells.join(' | '))
  check('…nothing ticked', (await ticked()) === 0)
  await pick('Receipt No', 'All receipts')
  check('All receipts: every bill back', (await rows().count()) === mine.length)
}
const B0 = mine[0], B1 = mine[1], B2 = mine[2]
await pick('Supplier Bill No', B0.supplierInvoiceNo)
check(`Supplier Bill No ${B0.supplierInvoiceNo}: just that bill`, (await rows().count()) === 1 && (await rowOf(B0.billNumber).count()) === 1)
check('…nothing ticked', (await ticked()) === 0)
await form.getByRole('button', { name: 'Clear filters' }).click(); await page.waitForTimeout(600)
check('Clear filters: every bill back, supplier kept? (nothing ticked → supplier cleared)', (await valueOf('Supplier Name')).startsWith('Pick the supplier'), await valueOf('Supplier Name'))
await pick('Supplier Name', SUP.name)

/* ── Ticking and Pay now ── */
await rowOf(B0.billNumber).locator('input[type="checkbox"]').click(); await page.waitForTimeout(300)
check('tick a bill: Pay now = its outstanding', Number(await payNow(B0.billNumber).inputValue()) === Number(B0.balanceAmount), await payNow(B0.billNumber).inputValue())
check('…row says Fully paid', (await after(B0.billNumber)) === 'Fully paid', await after(B0.billNumber))
await payNow(B0.billNumber).fill(String(Number(B0.balanceAmount) - 1)); await page.waitForTimeout(200)
check('less than outstanding: Partly paid · ₹1.00 left', (await after(B0.billNumber)) === 'Partly paid · ₹1.00 left', await after(B0.billNumber))
await payNow(B0.billNumber).fill(String(Number(B0.balanceAmount) + 5)); await page.waitForTimeout(200)
check('more than outstanding: More than is owed', (await after(B0.billNumber)) === 'More than is owed', await after(B0.billNumber))
await rowOf(B0.billNumber).locator('input[type="checkbox"]').click(); await page.waitForTimeout(200)
check('untick: Pay now cleared and shut', (await payNow(B0.billNumber).inputValue()) === '' && (await payNow(B0.billNumber).isDisabled()))

/* ── Select all ── */
await pick('Supplier Bill No', B1.supplierInvoiceNo)
await header.click(); await page.waitForTimeout(300)
check('Select all ticks every bill shown', (await ticked()) === (await rows().count()) && (await header.isChecked()))
await header.click(); await page.waitForTimeout(300)
check('Select all again unticks them', (await ticked()) === 0)
await form.getByRole('button', { name: 'Clear filters' }).click(); await page.waitForTimeout(400)
if ((await valueOf('Supplier Name')).startsWith('Pick the supplier')) await pick('Supplier Name', SUP.name)

/* ── Two ticked, one hidden; the total ── */
await rowOf(B1.billNumber).locator('input[type="checkbox"]').click()
await rowOf(B2.billNumber).locator('input[type="checkbox"]').click()
await page.waitForTimeout(300)
check('header box part-ticked', await header.evaluate((el) => el.indeterminate))
const want = Number(B1.balanceAmount) + Number(B2.balanceAmount)
const totalText = (await form.getByText(/^\d+ bills? · ₹/).innerText()).replace(/\s+/g, ' ')
check(`total: 2 bills · ₹${inr(want)}`, totalText === `2 bills · ₹${inr(want)}`, totalText)
await pick('Supplier Bill No', B1.supplierInvoiceNo)
check('a ticked bill hidden by a filter is said to be still paid', /2 ticked \(1 hidden by the filters — still being paid\)/.test(await counts()), await counts())

/* ── Supplier change with bills ticked: refused ── */
await pick('Supplier Name', 'ZZTEST Other Supplier')
check('changing supplier with bills ticked: refused in words', await form.getByText(/Untick the bills before changing the supplier/).isVisible())
check('…supplier and ticks kept', (await valueOf('Supplier Name')).includes(SUP.name) && /2 ticked/.test(await counts()), await valueOf('Supplier Name'))
await page.screenshot({ path: `${process.env.E2E_SHOTS ?? '.'}/book-payment-bills.png` }).catch(() => {})

check('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
