// Book a Supplier Bill → the Supplier Bill No the form fills from ticked deliveries clears again when they are
// unticked; a number typed by hand is never touched (owner, 11 Dec 2026). DEMO web (E2E_WEB) → DEMO API (E2E_API).
// The demo receipts carry no supplier bill numbers, so two are added to the browser's copy of the list only.
// Never saves a bill.
//
//   E2E_WEB=http://localhost:3309 E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node browser/bill-billno-autofill.mjs
import { createRequire } from 'node:module'
import { API, WEB, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
await adminLogin(db)
const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
let pass = 0, fail = 0
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${String(extra).slice(0, 300)}` : ''}`) }

const errors = []
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1640, height: 950 } })
  page.on('pageerror', (e) => errors.push(e.message))
  let R1 = null, R2 = null, supplierName = null
  await page.route(/\/api\/purchase\/grn\?/, async (route) => {
    const res = await route.fetch()
    if (!/unbilled=1/.test(route.request().url())) return route.fulfill({ response: res })
    const body = await res.json()
    // The two newest unbilled receipts of the first supplier with two: INV-A on 1 Dec, INV-B on 2 Dec.
    const bySup = new Map()
    for (const g of body.data) bySup.set(g.po?.supplier?.id, [...(bySup.get(g.po?.supplier?.id) ?? []), g])
    const pair = [...bySup.values()].find((l) => l.length >= 2)
    if (pair) {
      pair[0].supplierInvoiceNo = 'INV-A'; pair[0].supplierInvoiceDate = '2026-12-01T00:00:00.000Z'
      pair[1].supplierInvoiceNo = 'INV-B'; pair[1].supplierInvoiceDate = '2026-12-02T00:00:00.000Z'
      R1 ??= pair[0].grnNumber; R2 ??= pair[1].grnNumber; supplierName ??= pair[0].po.supplier.name
    }
    return route.fulfill({ response: res, json: body })
  })
  await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)); localStorage.setItem('theme', 'light') }, session)
  await page.goto(`${WEB}/purchase/bills`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Book Bill' }).first().click({ timeout: 180000 })
  const form = page.getByRole('dialog').filter({ hasText: 'Book a Supplier Bill' }).last()
  await form.waitFor({ timeout: 60000 })
  await page.waitForTimeout(2500)
  if (!R1) { console.log('setup failed: no supplier with two unbilled receipts'); await exit(1) }

  const billNo = form.locator('#bill-supplier-no')
  const billDate = form.locator('#bill-supplier-date')
  const tick = async (grn) => { await form.getByRole('checkbox', { name: new RegExp(`^Bill ${grn}\\b`) }).click(); await page.waitForTimeout(1800) }
  // The supplier, so the deliveries show.
  await form.locator('.form-label:visible', { hasText: /^Supplier Name/ }).first().locator('xpath=following-sibling::*[1]').click()
  await page.waitForTimeout(250)
  await page.getByRole('option').filter({ hasText: supplierName }).first().click()
  await page.waitForTimeout(1500)

  await tick(R1)
  check('tick a delivery with INV-A: Supplier Bill No fills in', (await billNo.inputValue()) === 'INV-A', await billNo.inputValue())
  check('…and their bill date with it', (await billDate.inputValue()) === '2026-12-01', await billDate.inputValue())
  await tick(R1)
  check('untick it: the filled-in Supplier Bill No clears', (await billNo.inputValue()) === '', await billNo.inputValue())
  check('…and the date it brought clears too', (await billDate.inputValue()) === '', await billDate.inputValue())

  await tick(R1)
  await tick(R2)
  check('two deliveries, INV-A and INV-B: the first stays (still on the bill)', (await billNo.inputValue()) === 'INV-A', await billNo.inputValue())
  await tick(R1)
  check('untick INV-A\'s delivery: becomes INV-B, the one left', (await billNo.inputValue()) === 'INV-B', await billNo.inputValue())
  await tick(R2)
  check('untick that too: empty', (await billNo.inputValue()) === '', await billNo.inputValue())

  // A number typed by hand is the clerk's: never filled over, never cleared.
  await billNo.fill('MY-123')
  await tick(R1)
  check('typed MY-123, then tick INV-A\'s delivery: MY-123 kept', (await billNo.inputValue()) === 'MY-123', await billNo.inputValue())
  await tick(R1)
  check('…untick it: MY-123 still kept', (await billNo.inputValue()) === 'MY-123', await billNo.inputValue())
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close().catch(() => {})
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
