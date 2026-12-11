// Book Payment, the edges (11 Dec 2026), in Chrome on the DEMO web (E2E_WEB) → DEMO API (E2E_API). Never saves.
//  - more than 100 bills ticked: said before the preview, not a bare "Validation error" from the server;
//  - Reference / Cheque Number / Notes stop at the length the server keeps;
//  - a refusal from the server is shown in words (its field messages), and the list is read again so the
//    balances are current, with the ticks kept;
//  - the "untick the bills before changing the supplier" message goes once the bills are unticked.
// Extra bills and a second supplier are added to the browser's copy of the list only.
//
//   E2E_WEB=http://localhost:3309 E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node browser/book-payment-edges.mjs
import { createRequire } from 'node:module'
import { API, WEB, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
const owed = await fetch(`${API}/purchase/payments/outstanding`, { headers: { authorization: `Bearer ${session.accessToken}` } }).then((r) => r.json())
let pass = 0, fail = 0
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${String(extra).slice(0, 300)}` : ''}`) }

const counts = new Map()
for (const b of owed.data) counts.set(b.supplier.id, (counts.get(b.supplier.id) ?? 0) + 1)
const supId = [...counts].sort((a, b) => b[1] - a[1])[0][0]
const mine = owed.data.filter((b) => b.supplier.id === supId)
const SUP = mine[0].supplier
const B0 = mine[0]
const EXTRA = 110 - mine.length // to take the supplier past 100 bills

const errors = []
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1640, height: 950 } })
  page.on('pageerror', (e) => errors.push(e.message))
  let fetches = 0
  await page.route(/\/api\/purchase\/payments\/outstanding(\?|$)/, async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    fetches++
    const tmpl = body.data.find((b) => b.supplier.id === supId)
    for (let i = 0; i < Math.max(0, EXTRA); i++) body.data.push({ ...tmpl, id: `zz-extra-${i}`, billNumber: `ZZ-EXTRA-${String(i).padStart(3, '0')}`, supplierInvoiceNo: `ZZX-${i}` })
    body.data.push({ ...tmpl, id: 'zz-other-bill', billNumber: 'ZZ-OTHER-1', supplierInvoiceNo: 'ZZ-OTHER-INV', supplier: { id: 'zz-other', code: 'ZZ', name: 'ZZTEST Other Supplier' } })
    // From the second read on, B0 has been part paid elsewhere: ₹1 less is owed.
    if (fetches > 1) { const b = body.data.find((x) => x.id === B0.id); if (b) b.balanceAmount = String(Number(B0.balanceAmount) - 1) }
    return route.fulfill({ response: res, json: body })
  })
  await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)); localStorage.setItem('theme', 'light') }, session)
  await page.goto(`${WEB}/purchase/payments`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Book Payment' }).click({ timeout: 180000 })
  const form = page.getByRole('dialog').filter({ hasText: 'Book Payment' }).last()
  await form.waitFor({ timeout: 60000 }); await page.waitForTimeout(1500)
  const label = (t) => form.locator('.form-label:visible', { hasText: new RegExp(`^${t}`) }).first()
  const box = (t) => label(t).locator('xpath=following-sibling::*[1]')
  const pick = async (t, text) => { await box(t).click(); await page.waitForTimeout(250); await page.getByRole('option').filter({ hasText: text }).first().click(); await page.waitForTimeout(500) }
  const table = form.locator('table:has(th:has-text("Pay now"))')
  const rowOf = (no) => table.locator('tbody tr:has(input[type="checkbox"])').filter({ has: page.locator(`td:text-is("${no}")`) }).first()
  const header = form.getByRole('checkbox', { name: 'Select all bills shown' })
  const previewWin = page.getByRole('dialog', { name: /Preview · Supplier Payment/ })
  const previewBtn = form.getByRole('button', { name: 'Preview & Confirm Payment' })

  await pick('Supplier Name', SUP.name)

  // ── The supplier message goes once the bills are unticked ──
  await rowOf(B0.billNumber).locator('input[type="checkbox"]').click(); await page.waitForTimeout(200)
  await pick('Supplier Name', 'ZZTEST Other Supplier')
  const msg = form.getByText(/Untick the bills before changing the supplier/)
  check('change supplier with a bill ticked: refused in words', await msg.isVisible())
  await rowOf(B0.billNumber).locator('input[type="checkbox"]').click(); await page.waitForTimeout(300)
  check('…untick it: the message goes', !(await msg.isVisible().catch(() => false)))

  // ── The lengths the server keeps ──
  await form.locator('#book-pay-reference').fill('R'.repeat(70))
  check('Reference stops at 60 characters', (await form.locator('#book-pay-reference').inputValue()).length === 60, (await form.locator('#book-pay-reference').inputValue()).length)
  await form.locator('#book-pay-notes').fill('N'.repeat(1010))
  check('Notes stop at 1000 characters', (await form.locator('#book-pay-notes').inputValue()).length === 1000, (await form.locator('#book-pay-notes').inputValue()).length)
  await pick('Payment Mode', 'Cheque')
  await form.locator('#book-pay-cheque-no').fill('9'.repeat(50))
  check('Cheque Number stops at 40 characters', (await form.locator('#book-pay-cheque-no').inputValue()).length === 40, (await form.locator('#book-pay-cheque-no').inputValue()).length)
  await pick('Payment Mode', 'NEFT')
  await form.locator('#book-pay-reference').fill('ZZTEST-EDGES')
  await form.locator('#book-pay-notes').fill('')
  await box('Paid Through').click(); await page.waitForTimeout(250); await page.getByRole('option').nth(1).click(); await page.waitForTimeout(300)

  // ── More than 100 bills ──
  await header.click(); await page.waitForTimeout(500)
  await previewBtn.click(); await page.waitForTimeout(600)
  check('Select all over 110 bills, then Preview: "Pay at most 100 bills at a time", no preview', (await form.getByText(/Pay at most 100 bills at a time/).first().isVisible()) && !(await previewWin.isVisible().catch(() => false)))
  await header.click(); await page.waitForTimeout(300)

  // ── A refusal in words, and the list read again ──
  await rowOf(B0.billNumber).locator('input[type="checkbox"]').click(); await page.waitForTimeout(200)
  await page.route(/\/api\/purchase\/payments\/bulk$/, (r) => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'Validation error', code: 'VALIDATION_ERROR', errors: [{ path: ['referenceNo'], message: 'Put the transaction reference in' }] }) }))
  await previewBtn.click()
  await previewWin.getByRole('button', { name: 'Confirm & Save' }).waitFor({ timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(400)
  await previewWin.getByRole('button', { name: 'Confirm & Save' }).click()
  await page.waitForTimeout(1500)
  const err = form.locator('#book-pay-error')
  check('a server refusal shows its reason, not a bare "Validation error"', (await err.isVisible()) && /Put the transaction reference in/.test(await err.innerText()) && !/^\s*Validation error\s*$/.test(await err.innerText()), await err.innerText().catch(() => ''))
  const outstandingCell = (await rowOf(B0.billNumber).locator('td').nth(9).innerText()).replace(/[₹,\s]/g, '')
  check('…the list read again: the bill shows what is owed now', Number(outstandingCell) === Number(B0.balanceAmount) - 1, `${outstandingCell} (was ${B0.balanceAmount})`)
  check('…and the tick kept', await rowOf(B0.billNumber).locator('input[type="checkbox"]').isChecked())
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close().catch(() => {})
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
