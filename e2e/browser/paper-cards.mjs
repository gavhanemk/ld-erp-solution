// Sticker tracking Phase 8 in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 §22.
// Data from tools/e2e-paper-cards-setup.ts: a ZZTEST stitcher, an order cut into three bundles of 10 sent to stitching
// on one card, and a cutting issue still with the cutter.
//
// The card's window prints the work card (QR with its version, a row per bundle); printing it again asks why and reads
// Duplicate 2. Enter from card: the old version refused, the newest opened; Save says what is missing; a row entered
// from paper, showing under it, and the rest of it entered later on the same row (P2); totals by size with the split
// shown first; an entry taken back. The lay sheet prints. The reports: how entries were made, open work cards, the
// contractor day list. Settings → Preferences has Paper cards; Settings → Company has the time zone.
// On a phone (390 px) the screen fits. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { WEB, API, demoDb, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-paper-cards-setup.ts')], {
  cwd: resolve(repo, 'apps/api'),
  env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA },
  encoding: 'utf8',
})
const f = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
check('an order with three bundles on one card to a stitcher, and a cutting issue', f?.bundles?.length === 3 && !!f.transfer?.number && !!f.issue?.id, (setup.stderr || '').slice(-300))
const num = f?.transfer?.number ?? ''
const [B1, B2] = f?.bundles ?? []
const short = (code) => code.split('-').pop()
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const hasReasons = (await q(`SELECT count(*)::int n FROM loss_reasons WHERE "isActive" AND "appliesTo" IN ('PIECES','BOTH')`))[0].n > 0

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const office = async ({ theme = 'dark', width = 1366 } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addInitScript(([s, t]) => {
    localStorage.setItem('access_token', s.accessToken)
    localStorage.setItem('refresh_token', s.refreshToken)
    localStorage.setItem('user', JSON.stringify(s.user))
    localStorage.setItem('theme', t)
  }, [session.data ?? session, theme])
  return ctx.newPage()
}
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 60_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
/** The next tab the page opens (a print): what it shows, then closed. */
const popup = async (page, act, selector, text) => {
  const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 60_000 }), act()])
  const ok = await tab.locator(selector).first().waitFor({ timeout: 120_000 }).then(() => true, () => false)
  const has = ok && text ? (await tab.locator(selector).first().innerText()).includes(text) : ok
  const rows = ok ? await tab.locator('[data-card-row]').count() : 0
  const qr = ok ? await tab.locator(`${selector} svg`).count() : 0
  if (SHOTS && ok) await tab.screenshot({ path: `${SHOTS}/p8-print-${Date.now()}.png`, fullPage: true })
  await tab.close()
  return { ok: has, rows, qr }
}
const openCard = async (page, code) => {
  await page.getByLabel('Card', { exact: true }).fill(code)
  await page.getByRole('button', { name: 'Open', exact: true }).click()
}

try {
  // ── The work card print, and printing it again ──
  {
    const page = await office()
    await page.goto(`${WEB}/production/floor?tab=transfers&q=${encodeURIComponent(num)}`)
    const row = page.locator('[data-row]').filter({ hasText: num }).first()
    check('the transfer is on the transfers list', await visible(row, 120_000))
    await row.click()
    const btn = page.getByRole('button', { name: `Work card for ${num}` })
    check('the card’s window offers the work card', await visible(btn))
    check('… and says who the bundles were given to: the stitching step’s contractor, picked by default', await visible(page.getByText('Given to', { exact: true })) && (await visible(page.getByText(`${f.contractor.code} ${f.contractor.name}`).first())))
    const first = await popup(page, () => btn.click(), `[data-work-card="${num}#V1"]`, 'WORK CARD')
    check('the work card prints: version 1 in its QR, a row per bundle', first.ok && first.rows === 3 && first.qr > 0, JSON.stringify(first))
    await btn.click()
    check('printing it again asks why', await visible(page.getByText(/printed before \(the first print\)/)))
    await page.getByPlaceholder('One line is enough').fill('The first one got wet')
    const second = await popup(page, () => page.getByRole('button', { name: 'Print again' }).click(), `[data-work-card="${num}#V2"]`, 'Duplicate 2')
    check('… and the reprint reads Duplicate 2', second.ok, JSON.stringify(second))
    await page.context().close()
  }

  // ── Enter from card ──
  {
    const page = await office()
    await page.goto(`${WEB}/production/cards`)
    await openCard(page, `${num}#V1`)
    check('the card printed before is refused, saying it was printed again and why', await visible(page.getByText(/The first one got wet/)))
    await openCard(page, num)
    check('the bare number opens the newest version, its rows in the paper’s order', await visible(page.locator(`[data-card-code="${num}#V2"]`)) && (await page.locator('[data-card-row]').count()) === 3)
    await shot(page, 'p8-enter-open')
    await page.getByRole('button', { name: 'Save card' }).click()
    check('Save says what is missing: the work date, and a row', await visible(page.locator('[data-card-problems]').getByText(/work date/)) && (await page.locator('[data-card-problems]').innerText()).includes('row'))
    await page.getByLabel('Work date', { exact: true }).fill(today)
    const s1 = short(B1.code)
    await page.getByLabel(`${s1} received`, { exact: true }).fill('10')
    await page.getByLabel(`${s1} done`, { exact: true }).fill('8')
    await page.getByLabel(`${s1} damaged`, { exact: true }).fill('1')
    check('the row checks itself: 10 in = 8 done + 1 damaged + 1 still in hand', (await page.locator(`[data-still="${B1.code}"]`).innerText()).trim().startsWith('1'))
    if (hasReasons) await page.getByLabel(`${s1} reason number`, { exact: true }).fill('1')
    await page.getByLabel('Signed or thumbed by the contractor').check()
    await page.getByRole('button', { name: 'Save card' }).click()
    check('the row is entered from paper', await visible(page.locator('[data-card-said]').getByText(/counted in/), 60_000), await page.locator('[data-card-said]').innerText().catch(() => ''))
    const row1 = page.locator(`[data-card-row="${B1.code}"]`)
    check(
      '… it shows under the row, from this paper card and by whom; the row still takes its 1 in hand, nothing more to count in',
      (await visible(row1.locator('[data-earlier]').getByText(/paper card/))) && (await page.getByLabel(`${s1} received`, { exact: true }).isDisabled()) && !(await page.getByLabel(`${s1} done`, { exact: true }).isDisabled()),
    )
    const ev = await q(`SELECT e."contractorSource" s, e."cardEntryId" c FROM wip_events e JOIN wip_entries x ON x."eventId" = e.id WHERE x."bundleId" = $1 AND e.type = 'PROCESS' AND e."reversedAt" IS NULL`, [B1.id])
    check('in the floor ledger it is from paper, confirmed because the card was signed', ev.length > 0 && ev.every((r) => r.s === 'PAPER' && r.c), JSON.stringify(ev))

    // P2: the last piece comes back later, entered on the same row.
    await page.getByLabel(`${s1} done`, { exact: true }).fill('1')
    await page.getByRole('button', { name: 'Save card' }).click()
    check('P2 the same row takes a second entry: the last piece back, 1 done', await visible(page.locator('[data-card-said]').getByText(/: 1 done\./), 60_000), await page.locator('[data-card-said]').innerText().catch(() => ''))
    check('… both entries show under the row, and it has nothing left to enter', (await row1.locator('[data-earlier]').count()) >= 3 && (await visible(row1.locator('[data-row-done]'), 60_000)))

    // Totals by size: B2 and B3's tickets lost.
    await page.getByRole('tab', { name: /Totals by size/ }).click()
    const sizeA = f.sizeA.code
    await page.getByLabel(`Size ${sizeA} received`, { exact: true }).fill('10')
    await page.getByLabel(`Size ${sizeA} done`, { exact: true }).fill('6')
    await page.getByRole('button', { name: 'Show the split' }).click()
    const split = page.locator('[data-card-split]')
    check('by size: the split is shown before saving, oldest bundle first', await visible(split.getByText(B2.code)), await split.innerText().catch(() => ''))
    await page.getByRole('button', { name: 'Save card' }).click()
    check('… and saved', await visible(page.locator('[data-card-said]').getByText(/10 pieces counted in, 6 done/), 60_000), await page.locator('[data-card-said]').innerText().catch(() => ''))
    await shot(page, 'p8-enter-saved')

    // Taken back.
    const latest = page.locator('[data-card-entry]').first()
    await latest.getByRole('button', { name: /Take back/ }).click()
    await page.getByPlaceholder('One line is enough').fill('Typed against the wrong card')
    await page.getByRole('button', { name: 'Take it back' }).click()
    check('an entry is taken back while nothing has moved on', await visible(page.locator('[data-card-said]').getByText(/taken back/), 60_000))

    // On a phone.
    const phone = await office({ width: 390 })
    await phone.goto(`${WEB}/production/cards?code=${encodeURIComponent(num)}`)
    check('on a phone the screen opens the card and fits, the rows scrolling on their own', (await visible(phone.locator('[data-card-row]'), 120_000)) && (await noSideways(phone)))
    await shot(phone, 'p8-enter-phone')
    await phone.context().close()
    await page.context().close()
  }

  // ── The lay sheet ──
  {
    const page = await office()
    await page.goto(`${WEB}/print/lay-sheet/${f.issue.id}`)
    check('the lay sheet prints for a cutting issue still with the cutter', await visible(page.locator(`[data-lay-sheet="${f.issue.number}"]`).getByText('LAY SHEET'), 120_000))
    await shot(page, 'p8-lay-sheet')
    await page.context().close()
  }

  // ── Reports and settings ──
  {
    const page = await office()
    await page.goto(`${WEB}/reports/floor-performance?section=entries`)
    check('Floor Performance has "How entries were made" in place of the scan rate', await visible(page.getByRole('tab', { name: 'How entries were made', exact: true }), 120_000))
    await page.goto(`${WEB}/reports/floor-open-cards?contractor=${encodeURIComponent(f.contractor.code)}`)
    check('the open work cards report lists the card', await visible(page.getByText(num).first(), 120_000))
    await page.goto(`${WEB}/reports/floor-contractor-day?contractor=${encodeURIComponent(f.contractor.code)}`)
    check('the contractor day list names the stitcher', await visible(page.getByText(f.contractor.name).first(), 120_000))
    await page.goto(`${WEB}/settings/preferences`)
    check('Settings → Preferences has the paper card settings', await visible(page.getByText('Second language on work cards'), 120_000) && (await visible(page.getByText('Days before a card entry needs approval'))))
    await page.goto(`${WEB}/settings/company`)
    check('Settings → Company has the time zone the floor’s days are counted in, set on the demo', (await visible(page.getByText('Time zone', { exact: true }), 120_000)) && (await visible(page.getByText('Asia/Kolkata').first())))
    await shot(page, 'p8-settings')
    await page.context().close()
  }
} catch (err) {
  console.log(err)
  fail++
} finally {
  await browser.close()
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
