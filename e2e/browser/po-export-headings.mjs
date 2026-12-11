// Purchase Orders → Export: the file's headings match the screen's (PO No, PO Date, Supplier Name, Total Amount,
// Purchase Enquiry No — owner's renames of 10 Dec 2026). DEMO web (E2E_WEB) → DEMO API (E2E_API). Read only.
//
//   E2E_WEB=http://localhost:3309 E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node browser/po-export-headings.mjs
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { API, WEB, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
let pass = 0, fail = 0
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${String(extra).slice(0, 300)}` : ''}`) }

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1640, height: 950 }, acceptDownloads: true })
  await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)) }, session)
  await page.goto(`${WEB}/purchase/orders`, { waitUntil: 'domcontentloaded' })
  await page.locator('table.data-table tbody tr[data-row]').first().waitFor({ timeout: 180000 })
  await page.getByRole('button', { name: 'Export' }).first().click()
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.getByText('CSV (.csv)').click()])
  const text = readFileSync(await download.path(), 'utf8').replace(/^﻿/, '')
  const heads = text.split(/\r?\n/)[0].split(',').map((h) => h.replace(/^"|"$/g, '').trim())
  for (const h of ['PO No', 'PO Date', 'Supplier Name', 'Total Amount', 'Purchase Enquiry No']) check(`export heading "${h}"`, heads.includes(h), heads.join(' | '))
  check('old headings gone (Order No., Order Date, Supplier, Total, Enquiry No.)', !heads.some((h) => ['Order No.', 'Order Date', 'Supplier', 'Total', 'Enquiry No.'].includes(h)), heads.join(' | '))
} finally {
  await browser.close().catch(() => {})
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
