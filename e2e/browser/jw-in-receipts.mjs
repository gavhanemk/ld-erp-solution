// Job Work In → Receipts (11 Dec 2026), in Chrome on the DEMO web (E2E_WEB) → DEMO API (E2E_API).
//  - an approved receipt's Actions offer "Print stickers", which opens its stickers to print;
//  - the list's sideways scroll bar is in view without scrolling the page down (a laptop screen, 1366 × 768);
//  - "What arrived" scrolls sideways on its own, so every column after Markings can be reached.
// "Print stickers" makes any stickers the receipt has not had yet (demo only); nothing else is written.
//
//   E2E_WEB=http://localhost:3309 E2E_API=http://localhost:5106/api E2E_EMAIL=… E2E_PASSWORD=… node browser/jw-in-receipts.mjs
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
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)); localStorage.setItem('theme', 'light') }, session)
  await page.goto(`${WEB}/inventory/customer-material`, { waitUntil: 'domcontentloaded' })
  const table = page.locator('table.data-table').first()
  const rows = table.locator('tbody tr[data-row]')
  await rows.first().waitFor({ timeout: 180000 })
  await page.waitForTimeout(1500)

  // ── The sideways bar in view ──
  const box = await table.evaluate((t) => {
    let el = t.parentElement
    while (el && !['auto', 'scroll'].includes(getComputedStyle(el).overflowX)) el = el.parentElement
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { bottom: Math.round(r.bottom), inner: window.innerHeight, wide: el.scrollWidth > el.clientWidth }
  })
  check('the list scrolls sideways in its own box', !!box && box.wide, JSON.stringify(box))
  check('…whose bottom (with the sideways bar) is on screen without scrolling the page', !!box && box.bottom <= box.inner, JSON.stringify(box))

  // ── Print stickers on an approved receipt ──
  const posted = rows.filter({ hasText: 'Approved' }).first()
  const grnNo = (await posted.locator('td').nth(1).innerText()).trim()
  await posted.scrollIntoViewIfNeeded()
  await posted.getByRole('button', { name: new RegExp(`Actions for ${grnNo}`) }).click()
  await page.waitForTimeout(300)
  const item = page.getByRole('menuitem', { name: /Print stickers/ }).first()
  check(`Actions on an approved receipt (${grnNo}) offer "Print stickers"`, await item.isVisible().catch(() => false))
  if (await item.isVisible().catch(() => false)) {
    const popup = context.waitForEvent('page', { timeout: 30000 }).catch(() => null)
    await item.click()
    const tab = await popup
    // The tab opens blank at once (so it is not blocked as a pop-up), then goes to the stickers.
    if (tab) await tab.waitForURL(/\/print\/packages/, { timeout: 60000 }).catch(() => {})
    check('…which opens its stickers to print in a new tab', !!tab && /\/print\/packages/.test(tab.url()), tab?.url())
    await tab?.close().catch(() => {})
  } else {
    await page.keyboard.press('Escape')
  }

  // ── What arrived: every column reachable ──
  await rows.first().locator('[data-row-open]').click()
  await page.waitForTimeout(600)
  const sub = page.locator('table.subtable').first()
  await sub.waitFor({ timeout: 20000 })
  const reach = await sub.evaluate((t) => {
    let el = t.parentElement
    while (el && !['auto', 'scroll'].includes(getComputedStyle(el).overflowX)) el = el.parentElement
    if (!el) return { own: false }
    el.scrollLeft = el.scrollWidth
    const heads = [...t.querySelectorAll('thead th')]
    const last = heads[heads.length - 1].getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const mark = heads.find((h) => h.textContent.trim() === 'Markings')?.getBoundingClientRect()
    return { own: el !== document.scrollingElement && el.tagName !== 'HTML', lastIn: last.right <= box.right + 1, markIn: !!mark && mark.right <= box.right + 1, lastText: heads[heads.length - 1].textContent.trim() }
  })
  check('"What arrived" scrolls sideways on its own', reach.own, JSON.stringify(reach))
  check('…scrolled across, Markings and the column after it are in view', reach.lastIn && reach.markIn, JSON.stringify(reach))
  check('…the column after Markings is named (Actions), or not shown when no item has any', reach.lastText === 'Actions' || reach.lastText === 'Markings', reach.lastText)
  await page.screenshot({ path: `${process.env.E2E_SHOTS ?? '.'}/jw-in-receipts.png` }).catch(() => {})
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  await browser.close().catch(() => {})
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
