// Book a Supplier Bill → Payment Terms from Supplier Master, in Chrome, on the DEMO web (E2E_WEB) → DEMO API
// (E2E_API) → lderp_demo (11 Dec 2026). Design: docs/superpowers/specs/2026-12-11-bill-payment-terms-design.md
// Never saves a bill. Changes one supplier's Payment Terms and puts them back at the end.
//
//   E2E_WEB=http://localhost:3309 E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node browser/bill-terms.mjs
import { createRequire } from 'node:module'
import { API, WEB, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
await adminLogin(db)
const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
const q = async (sql, p = []) => (await db.query(sql, p)).rows
let pass = 0, fail = 0
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${String(extra).slice(0, 300)}` : ''}`) }

const SUP = (await q(`SELECT s.id, s.name, s."paymentTerms", s."creditDays" FROM suppliers s
  WHERE s."isActive" AND EXISTS (SELECT 1 FROM purchase_invoices p WHERE p."supplierId" = s.id) ORDER BY s.name LIMIT 1`))[0]
if (!SUP) { console.log('setup failed: no supplier with bills in the demo'); await exit(1) }
const termsNow = async () => (await q(`SELECT "paymentTerms", "creditDays" FROM suppliers WHERE id = $1`, [SUP.id]))[0]
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const THEIR_DATE = '2026-12-01'

const errors = []
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  await q(`UPDATE suppliers SET "paymentTerms" = NULL WHERE id = $1`, [SUP.id]) // starts with none saved
  const page = await browser.newPage({ viewport: { width: 1640, height: 950 } })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)); localStorage.setItem('theme', 'light') }, session)
  await page.goto(`${WEB}/purchase/bills`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Book Bill' }).first().click({ timeout: 180000 })
  const form = page.getByRole('dialog').filter({ hasText: 'Book a Supplier Bill' }).last()
  await form.waitFor({ timeout: 60000 })
  await page.waitForTimeout(2500)
  const labels = (await form.locator('.form-label:visible').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  const terms = form.locator('#bill-terms')
  const termsText = async () => (await terms.innerText()).replace(/\s+/g, ' ').trim()
  const due = form.locator('#bill-due')

  check('"Payment Terms", not "Terms (days)"', labels.includes('Payment Terms') && !labels.some((l) => /Terms \(days\)/.test(l)), labels.join(' | '))
  check('no 45 days to start with: "Pick the supplier first"', /Pick the supplier first/.test(await termsText()), await termsText())

  // The supplier, picked in Bill Details.
  await form.locator('#bill-supplier').click(); await page.waitForTimeout(250)
  await page.getByRole('option').filter({ hasText: SUP.name }).first().click(); await page.waitForTimeout(800)
  check('supplier with none saved: the box says so', /No terms saved/.test(await termsText()), await termsText())
  await form.locator('#bill-supplier-date').fill(THEIR_DATE)
  await page.waitForTimeout(200)
  check('…and the due date is left empty, not 45 days', (await due.inputValue()) === '', await due.inputValue())

  // + Add new terms, from the bill.
  const addTerms = async (text) => {
    await terms.click(); await page.waitForTimeout(250)
    await page.getByPlaceholder(/Type to search/).last().fill(text)
    await page.waitForTimeout(200)
    await page.getByRole('button', { name: new RegExp(`Add .${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}. as a new payment terms`) }).click()
    await page.waitForTimeout(300)
  }
  await addTerms('30 days from bill')
  const win = page.getByRole('alertdialog').filter({ hasText: 'Add Payment Terms' })
  check('"+ Add new terms": a small window over the bill, the term typed in it', (await win.isVisible()) && (await win.locator('input, textarea').first().inputValue()) === '30 days from bill')
  check('…saying it is saved to the supplier, with nothing to replace', (await win.innerText()).includes(SUP.name) && !/Replaces/.test(await win.innerText()), await win.innerText())
  await win.getByRole('button', { name: 'Save terms' }).click()
  await page.waitForTimeout(1200)
  check('saved: chosen on the bill', /30 days from bill/.test(await termsText()), await termsText())
  check('…and in Supplier Master', (await termsNow()).paymentTerms === '30 days from bill', JSON.stringify(await termsNow()))
  check('…due date = their bill date + 30', (await due.inputValue()) === addDays(THEIR_DATE, 30), await due.inputValue())
  check('…the bill form still open', await form.isVisible())

  // Replacing the term.
  await addTerms('45 days from bill')
  check('a second term: the window says what it replaces', /Replaces .30 days from bill./.test(await win.innerText()), await win.innerText())
  await win.getByRole('button', { name: 'Save terms' }).click()
  await page.waitForTimeout(1200)
  check('replaced: 45 days on the bill and in Supplier Master', /45 days from bill/.test(await termsText()) && (await termsNow()).paymentTerms === '45 days from bill', await termsText())
  check('…due date = their bill date + 45', (await due.inputValue()) === addDays(THEIR_DATE, 45), await due.inputValue())

  // A term without days.
  await addTerms('Advance')
  await win.getByRole('button', { name: 'Save terms' }).click()
  await page.waitForTimeout(1200)
  check('a term without days ("Advance"): due date left for you to type', /Advance/.test(await termsText()) && (await due.inputValue()) === '', await due.inputValue())
  check('Credit Days in Supplier Master untouched', (await termsNow()).creditDays === SUP.creditDays, JSON.stringify(await termsNow()))

  // A fresh bill with the supplier picked again: filled straight from Supplier Master.
  await form.getByRole('button', { name: 'Cancel' }).click().catch(() => {})
  await page.waitForTimeout(500)
  await q(`UPDATE suppliers SET "paymentTerms" = '30 days' WHERE id = $1`, [SUP.id])
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Book Bill' }).first().click({ timeout: 180000 })
  await form.waitFor({ timeout: 60000 }); await page.waitForTimeout(2500)
  await form.locator('#bill-supplier-date').fill(THEIR_DATE)
  await form.locator('#bill-supplier').click(); await page.waitForTimeout(250)
  await page.getByRole('option').filter({ hasText: SUP.name }).first().click(); await page.waitForTimeout(800)
  check('next bill: Payment Terms fetched from Supplier Master', /30 days/.test(await termsText()), await termsText())
  check('…due date worked out from it (bill date + 30)', (await due.inputValue()) === addDays(THEIR_DATE, 30), await due.inputValue())
  await page.screenshot({ path: `${process.env.E2E_SHOTS ?? '.'}/bill-terms.png`, clip: { x: 0, y: 0, width: 1640, height: 700 } }).catch(() => {})
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close().catch(() => {})
  await q(`UPDATE suppliers SET "paymentTerms" = $2 WHERE id = $1`, [SUP.id, SUP.paymentTerms])
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
