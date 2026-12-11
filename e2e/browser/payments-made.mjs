// Supplier Payments → Payments made, in Chrome, on the DEMO web (E2E_WEB) → DEMO API (E2E_API) → lderp_demo (10 Dec 2026).
// One fact per column with the owner's headings, the PO found through the receipts, an Actions menu with
// View / Print, and the printed payment voucher. Makes one ₹1 payment and reverses it at the end.
//
//   E2E_WEB=http://localhost:3309 E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node browser/payments-made.mjs
import { createRequire } from 'node:module'
import { API, WEB, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const token = await adminLogin(db)
const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
const call = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
  let j = null; try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
let pass = 0, fail = 0
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${String(extra).slice(0, 300)}` : ''}`) }

// A bill made from a receipt whose order is known, paid ₹1 now.
const owed = (await call('GET', '/purchase/payments/outstanding')).body.data
const bill = owed.find((b) => !b.po && b.lines?.some((l) => l.grnLine?.grn?.po?.poNumber))
if (!bill) { console.log('setup failed: no unpaid bill made from a receipt with an order'); await exit(1) }
const poNo = bill.lines.find((l) => l.grnLine?.grn?.po).grnLine.grn.po.poNumber
const grnNo = bill.lines.find((l) => l.grnLine?.grn).grnLine.grn.grnNumber
const bank = (await db.query(`SELECT id, "accountName" FROM bank_accounts WHERE "isActive" LIMIT 1`)).rows[0]
const ref = `ZZTEST-LIST-${Date.now().toString().slice(-6)}`
const made = await call('POST', '/purchase/payments/bulk', { mode: 'NEFT', bankAccountId: bank.id, referenceNo: ref, bills: [{ billId: bill.id, amount: 1 }] })
if (made.status !== 201) { console.log(`setup failed: ${made.status} ${made.body?.message}`); await exit(1) }
const pay = made.body.data[0]

const errors = []
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
const page = await browser.newPage({ viewport: { width: 1640, height: 950 } })
page.on('pageerror', (e) => errors.push(e.message))
await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)); localStorage.setItem('theme', 'light') }, session)
await page.goto(`${WEB}/purchase/payments`, { waitUntil: 'domcontentloaded' })
await page.getByRole('tab', { name: /Payments made/ }).click({ timeout: 180000 })
const table = page.locator('.list-rows table.data-table').first()
await table.waitFor({ timeout: 60000 })
await page.waitForTimeout(1200)

const heads = (await table.locator('thead th').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean)
for (const h of ['Payment No', 'Payment Date', 'Supplier Name', 'Against Bill', 'Supplier Bill No', 'PO No', 'Receipt No', 'Payment Mode', 'Reference', 'Paid Through', 'Amount', 'Recorded By', 'Status']) {
  check(`heading "${h}"`, heads.some((x) => x.toLowerCase() === h.toLowerCase()), heads.join(' | '))
}
check('old headings gone (Payment, Date, Supplier, Against, PO, How)', !heads.some((x) => ['payment', 'date', 'supplier', 'against', 'po', 'how'].includes(x.toLowerCase())), heads.join(' | '))
check('a Columns button', await page.getByRole('button', { name: /columns/i }).isVisible())

const row = table.locator('tbody tr[data-row]').filter({ hasText: pay.paymentNumber }).first()
const rowText = (await row.innerText()).replace(/\s+/g, ' ')
check('the row: PO No found through the receipt, not "Not one order"', rowText.includes(poNo) && !/Not one order/.test(rowText), rowText)
check('…the receipt, mode, reference and account each shown', rowText.includes(grnNo) && rowText.includes('NEFT') && rowText.includes(ref) && rowText.includes(bank.accountName), rowText)
check('…the supplier bill no and the status', rowText.includes(bill.supplierInvoiceNo) && /Posted/.test(rowText), rowText)

// Status and Actions pinned at the right, flush: no strip of scrolled text showing between them.
const gap = await row.evaluate((tr) => {
  const cells = [...tr.querySelectorAll(':scope > td')]
  const actions = cells[cells.length - 1].getBoundingClientRect()
  const status = cells[cells.length - 2].getBoundingClientRect()
  return Math.round(actions.left - status.right)
})
check('Status sits flush against Actions', Math.abs(gap) <= 1, `gap ${gap}px`)

await row.getByRole('button', { name: `Actions for ${pay.paymentNumber}` }).click()
await page.waitForTimeout(300)
const viewItem = page.getByRole('menuitem', { name: /View \/ Print/ }).first()
check('Actions menu: View / Print', await viewItem.isVisible())
check('…Reverse there too', await page.getByRole('menuitem', { name: /Reverse/ }).first().isVisible())
const href = await viewItem.getAttribute('href').catch(() => null) ?? await viewItem.locator('xpath=ancestor-or-self::a[1]').getAttribute('href').catch(() => null)
check('…View / Print opens the payment voucher', href === `/print/supplier-payment/${pay.id}`, href)
await page.keyboard.press('Escape')

// The printed voucher.
const sheet = await browser.newPage({ viewport: { width: 1300, height: 950 } })
sheet.on('pageerror', (e) => errors.push(e.message))
await sheet.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)) }, session)
await sheet.goto(`${WEB}/print/supplier-payment/${pay.id}`, { waitUntil: 'domcontentloaded' })
await sheet.getByText(/PAYMENT VOUCHER/i).first().waitFor({ timeout: 120000 }).catch(() => {})
const sheetText = (await sheet.locator('body').innerText()).replace(/\s+/g, ' ')
check('print page: the payment voucher with its number, bill and reference', /PAYMENT VOUCHER/i.test(sheetText) && sheetText.includes(pay.paymentNumber) && sheetText.includes(bill.billNumber) && sheetText.includes(ref), sheetText.slice(0, 300))
check('…a Print button', await sheet.getByRole('button', { name: /Print/ }).first().isVisible().catch(() => false))
await sheet.screenshot({ path: `${process.env.E2E_SHOTS ?? '.'}/payment-voucher.png` }).catch(() => {})
await page.screenshot({ path: `${process.env.E2E_SHOTS ?? '.'}/payments-made.png` }).catch(() => {})

check('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  // Always undone, even when a check above throws.
  await browser.close().catch(() => {})
  await call('POST', `/purchase/payments/${pay.id}/reverse`, { reason: 'ZZTEST payments list check' })
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
