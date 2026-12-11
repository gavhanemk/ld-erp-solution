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
await payNow(B0.billNumber).fill('0.004'); await page.waitForTimeout(200)
check('three decimals (0.004): "At most 2 decimals", not a ₹0.00 payment', (await after(B0.billNumber)) === 'At most 2 decimals', await after(B0.billNumber))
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

/* ══ Payment details, attachment, the preview, saving ══ */
await form.getByRole('button', { name: 'Close' }).click(); await page.waitForTimeout(400)
await open.click(); await form.waitFor({ timeout: 60000 }); await page.waitForTimeout(1200)
const previewBtn = form.getByRole('button', { name: 'Preview & Confirm Payment' })
// The same preview window as PO, GRN and Book Bill: the printed voucher, Back to Edit, Confirm & Save.
const confirmWin = page.getByRole('dialog', { name: /Preview · Supplier Payment/ })
const confirmBtn = () => confirmWin.getByRole('button', { name: 'Confirm & Save' })
const backBtn = () => confirmWin.getByRole('button', { name: 'Back to Edit', exact: true })
const openPreview = async () => { await previewBtn.click(); await confirmBtn().waitFor({ timeout: 20000 }).catch(() => {}); await page.waitForTimeout(400) }
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })()

check('one Preview & Confirm Payment button, at the bottom of the form', (await previewBtn.count()) === 1 && ((await previewBtn.boundingBox())?.y ?? 0) > ((await form.getByText('Payment Details', { exact: true }).boundingBox())?.y ?? 9999))
check('…with Cancel beside it', await form.getByRole('button', { name: 'Cancel' }).isVisible())
check('details: Location starts at Head office', (await valueOf('Location')) === 'Head office', await valueOf('Location'))
check('details: Paid On starts today', (await form.locator('#book-pay-date').inputValue()) === today)
check('details: Payment Mode starts at NEFT', (await valueOf('Payment Mode')) === 'NEFT', await valueOf('Payment Mode'))
check('details: NEFT asks for Paid Through and Reference', (await label('Paid Through').isVisible()) && (await label('Reference').isVisible()))
check('details: an optional Attachment box for the payment proof', (await label('Attachment').isVisible()) && !/\*/.test(await label('Attachment').innerText()))
await pick('Payment Mode', 'Cheque')
check('Cheque: asks for Cheque Number and Cheque Date (as the Pay form)', (await label('Cheque Number').isVisible()) && (await label('Cheque Date').isVisible()))
await pick('Payment Mode', 'Cash')
check('Cash: Paid Through no longer required (as the Pay form)', (await label('Paid Through').innerText()).trim() === 'Paid Through', await label('Paid Through').innerText())
await pick('Payment Mode', 'NEFT')

// Messages must land in view, not only exist: a short laptop screen, the body scrolled to the bottom first.
await page.setViewportSize({ width: 1366, height: 560 })
const body = form.locator('div.overflow-y-auto').first()
const toBottom = () => body.evaluate((el) => { el.scrollTop = el.scrollHeight })
const inView = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight }).catch(() => false)
await pick('Supplier Name', SUP.name) // the bills table makes the form long enough to scroll
await toBottom()
await previewBtn.click(); await page.waitForTimeout(700)
check('Preview with nothing ticked: says so, no window', (await form.getByText('Tick at least one bill').first().isVisible()) && !(await confirmWin.isVisible().catch(() => false)))
check('…and the message is scrolled into view', await inView(form.locator('#book-pay-problems')))
await page.setViewportSize({ width: 1640, height: 950 })
await rowOf(B1.billNumber).locator('input[type="checkbox"]').click()
await rowOf(B2.billNumber).locator('input[type="checkbox"]').click()
await payNow(B1.billNumber).fill('1'); await payNow(B2.billNumber).fill('1')
await previewBtn.click(); await page.waitForTimeout(300)
check('NEFT without a reference: "Put the transaction reference in"', await form.getByText('Put the transaction reference in').first().isVisible())
check('…without an account: "Say which account it was paid from"', await form.getByText('Say which account it was paid from').first().isVisible())
check('…no window', !(await confirmWin.isVisible().catch(() => false)))
await payNow(B1.billNumber).fill(String(Number(B1.balanceAmount) + 5))
await previewBtn.click(); await page.waitForTimeout(300)
check('a bill over its outstanding: named, no window', (await form.getByText(new RegExp(`${B1.billNumber}: More than is owed`)).first().isVisible()) && !(await confirmWin.isVisible().catch(() => false)))
await payNow(B1.billNumber).fill('1')
const before = new Date(new Date(B1.billDate).getTime() - 86_400_000 + 5.5 * 3600_000).toISOString().slice(0, 10)
await form.locator('#book-pay-date').fill(before)
await previewBtn.click(); await page.waitForTimeout(300)
check('Paid On before a ticked bill: named', await form.getByText(`${B1.billNumber} is dated after this payment. Check the date.`).first().isVisible())
await form.locator('#book-pay-date').fill(today)
await box('Paid Through').click(); await page.waitForTimeout(250); await page.getByRole('option').nth(1).click(); await page.waitForTimeout(300)
const ref = `ZZTEST-BOOK-${Date.now().toString().slice(-6)}`
await form.locator('#book-pay-reference').fill(ref)
await form.locator('#book-pay-files').setInputFiles({ name: 'zztest-advice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 zztest') })
check('the chosen file is listed', await form.getByText('zztest-advice.pdf').isVisible())
await pick('Supplier Bill No', B1.supplierInvoiceNo) // B2 now hidden, still ticked

await openPreview()
check('Preview: the voucher preview opens, as on PO / GRN / Book Bill', (await confirmWin.isVisible()) && (await confirmBtn().isEnabled()))
await page.screenshot({ path: `${process.env.E2E_SHOTS ?? '.'}/book-payment-confirm.png` }).catch(() => {})
const cw = (await confirmWin.innerText().catch(() => '')).replace(/\s+/g, ' ')
check('…the voucher lists both bills, the hidden one too', cw.includes(B1.billNumber) && cw.includes(B2.billNumber), cw.slice(0, 300))
check('…paid 1.00 on each, still owed after', (cw.match(/(^|\s)1\.00(\s|$)/g) ?? []).length >= 2 && cw.includes(inr(Number(B1.balanceAmount) - 1)), cw.slice(0, 600))
check('…the details, the total and the file', cw.includes('NEFT') && cw.includes(ref) && /₹ ?2\.00/.test(cw) && /one payment per bill/i.test(cw) && cw.includes('zztest-advice.pdf'), cw.slice(0, 600))
await backBtn().click(); await page.waitForTimeout(300)
check('Back to Edit: window shut, everything kept', !(await confirmWin.isVisible().catch(() => false)) && /2 ticked/.test(await counts()) && (await payNow(B1.billNumber).inputValue()) === '1' && (await form.getByText('zztest-advice.pdf').isVisible()))
await form.locator('#book-pay-reference').click()
await page.keyboard.press('Control+s'); await confirmBtn().waitFor({ timeout: 20000 }).catch(() => {})
check('Ctrl+S opens the same preview', await confirmWin.isVisible())

// The server refusing: the window shuts, the form keeps everything and says why.
await page.route(/\/api\/purchase\/payments\/bulk$/, (r) => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ success: false, code: 'OVERPAYMENT', message: `That is more than is owed — only ₹0.50 is left on ${B1.billNumber}.` }) }))
await page.setViewportSize({ width: 1366, height: 560 })
await toBottom()
await confirmBtn().click(); await page.waitForTimeout(900)
check('server refuses: window shut, message on the form', !(await confirmWin.isVisible().catch(() => false)) && (await form.getByText(`only ₹0.50 is left on ${B1.billNumber}`).isVisible()))
check('…and scrolled into view', await inView(form.locator('#book-pay-error')))
await page.setViewportSize({ width: 1640, height: 950 })
check('…ticks, amounts and file kept', /2 ticked/.test(await counts()) && (await payNow(B1.billNumber).inputValue()) === '1' && (await form.getByText('zztest-advice.pdf').isVisible()))
await page.unroute(/\/api\/purchase\/payments\/bulk$/)

// The connection dropping: the form cannot know whether it saved, so it says to check.
await page.route(/\/api\/purchase\/payments\/bulk$/, (r) => r.abort())
await openPreview()
await confirmBtn().click(); await page.waitForTimeout(900)
check('connection lost: says to check Payment History, not "nothing was recorded"', (await form.getByText(/check Payment History before trying again/).isVisible()) && !(await form.getByText(/Nothing was recorded/).isVisible().catch(() => false)))
await page.unroute(/\/api\/purchase\/payments\/bulk$/)

// The real save, on the demo: ₹1 on each. The demo has no file storage, so the storage calls are answered here:
// the file goes up once, to the first bill's payment, and the server copies it onto the other payment.
const storage = { uploadUrl: [], put: 0, attach: [], copy: [] }
await page.route(/\/api\/purchase\/payments\/[^/]+\/attachments\/upload-url$/, (r) => { const id = r.request().url().split('/payments/')[1].split('/')[0]; storage.uploadUrl.push(id); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { uploadUrl: 'http://zz-storage.invalid/upload', storagePath: `supplier-payments/${id}/zztest-advice.pdf` } }) }) })
await page.route(/zz-storage\.invalid/, (r) => { storage.put++; return r.fulfill({ status: 200, body: '' }) })
await page.route(/\/api\/purchase\/payments\/[^/]+\/attachments$/, (r) => { if (r.request().method() !== 'POST') return r.continue(); storage.attach.push(r.request().url().split('/payments/')[1].split('/')[0]); return r.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, data: { id: 'zz' } }) }) })
await page.route(/\/api\/purchase\/payments\/[^/]+\/attachments\/copy$/, (r) => { storage.copy.push({ from: r.request().url().split('/payments/')[1].split('/')[0], body: r.request().postDataJSON() }); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { copied: 1 }, fileFailures: [] }) }) })
await openPreview()
await confirmBtn().click()
await form.waitFor({ state: 'detached', timeout: 60000 }).catch(() => {})
const note = page.getByText(/payments recorded: SP-/).first()
await note.waitFor({ timeout: 30000 }).catch(() => {})
const noteText = await note.innerText().catch(() => '')
check('Confirm & Save: form closes, the message names both payments', (await note.isVisible().catch(() => false)) && (noteText.match(/SP-/g) ?? []).length === 2, noteText)
const made = []
for (const b of [B1, B2]) {
  const h = (await call('GET', `/purchase/payments?billId=${b.id}`)).body.data.filter((p) => p.referenceNo === ref && p.status !== 'REVERSED')
  made.push(...h)
}
check('…one payment per bill, ₹1.00 each, the reference on both', made.length === 2 && made.every((p) => Number(p.amount) === 1), made.map((p) => `${p.paymentNumber} ${p.amount}`).join(', '))
const firstId = made.find((p) => p.invoice?.billNumber === B1.billNumber)?.id, secondId = made.find((p) => p.invoice?.billNumber === B2.billNumber)?.id
check('…the file sent once, after the save, to one payment', storage.uploadUrl.length === 1 && storage.put === 1 && storage.attach.length === 1 && [firstId, secondId].includes(storage.uploadUrl[0]), JSON.stringify(storage))
check('…and copied by the server onto the other payment', storage.copy.length === 1 && storage.copy[0].from === storage.uploadUrl[0] && JSON.stringify(storage.copy[0].body?.paymentIds) === JSON.stringify([[firstId, secondId].find((x) => x !== storage.uploadUrl[0])]), JSON.stringify(storage.copy))
check('…the message says the file is with each payment', /saved with each payment/i.test(noteText), noteText)
const after1 = (await call('GET', '/purchase/payments/outstanding')).body.data.find((b) => b.id === B1.id)
check('…bill balance down by ₹1.00', after1 && Math.abs(Number(after1.balanceAmount) - (Number(B1.balanceAmount) - 1)) < 0.006, after1?.balanceAmount)
for (const p of made) await call('POST', `/purchase/payments/${p.id}/reverse`, { reason: 'ZZTEST book payment check' })
await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {})

// Storage refusing (as on a computer without it): the payments stand, the message says the file did not attach.
await open.click(); await form.waitFor({ timeout: 60000 }); await page.waitForTimeout(1200)
await pick('Supplier Name', SUP.name)
await rowOf(B1.billNumber).locator('input[type="checkbox"]').click()
await payNow(B1.billNumber).fill('1')
await box('Paid Through').click(); await page.waitForTimeout(250); await page.getByRole('option').nth(1).click(); await page.waitForTimeout(300)
const ref2 = `${ref}-B`
await form.locator('#book-pay-reference').fill(ref2)
await form.locator('#book-pay-files').setInputFiles({ name: 'zztest-advice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 zztest') })
await openPreview()
await confirmBtn().click()
await form.waitFor({ state: 'detached', timeout: 60000 }).catch(() => {})
const note2 = page.getByText(/recorded against|payments recorded/).first()
await note2.waitFor({ timeout: 30000 }).catch(() => {})
const note2Text = await note2.innerText().catch(() => '')
check('no file storage: payment saved, message says the file did not attach', /SP-/.test(note2Text) && /did not attach/i.test(note2Text) && /zztest-advice\.pdf/.test(note2Text), note2Text)
const made2 = (await call('GET', `/purchase/payments?billId=${B1.id}`)).body.data.filter((p) => p.referenceNo === ref2 && p.status !== 'REVERSED')
for (const p of made2) await call('POST', `/purchase/payments/${p.id}/reverse`, { reason: 'ZZTEST book payment check' })
const back1 = (await call('GET', '/purchase/payments/outstanding')).body.data.find((b) => b.id === B1.id)
check('cleanup: payments reversed, bill owed what it was', back1 && Math.abs(Number(back1.balanceAmount) - Number(B1.balanceAmount)) < 0.006, back1?.balanceAmount)

check('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
