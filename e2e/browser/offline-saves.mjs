// Sticker tracking Phase 7 in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 Phase 7.
// A contractor's phone loses its signal: a count-in and a Record work are kept on the phone. Meanwhile the office
// records work on the same bundle. The signal returns: the count-in is sent by itself and saved once, with the phone's
// clock; the work, more than is now in hand, comes back as "Could not save" with the server's reason, until read.
// Bundles from tools/e2e-bundle-setup.ts (ZZTEST). Dark; 360 px. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const adminToken = await adminLogin(db)
const A = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` }, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const stamp = Date.now().toString(36).toUpperCase()

const hadCode = (await A('GET', '/settings/company')).body.data.phoneCountryCode ?? null
if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: '+91' })
const sewOp = (await q(`SELECT id FROM operations WHERE kind = 'STITCHING' AND "isActive" ORDER BY name LIMIT 1`))[0]
const mine = (await A('POST', '/masters/contractors', { name: `ZZTEST Offline ${stamp}`, operationIds: [sewOp.id] })).body.data
const other = (await A('POST', '/masters/contractors', { name: `ZZTEST Offline Other ${stamp}`, operationIds: [sewOp.id] })).body.data
const phone = `8${String(Date.now()).slice(-9)}`
const PIN = '371946'
await A('POST', '/settings/users/contractor-login', { contractorId: mine.id, phone, pin: PIN })
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-bundle-setup.ts')], {
  cwd: resolve(repo, 'apps/api'),
  env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA, BUNDLE_CONTRACTOR: mine.id, BUNDLE_OTHER: other.id },
  encoding: 'utf8',
})
const f = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
check('bundles for the test contractor: two on their way, one in hand', f?.transfer?.lines?.length === 2 && !!f.held, (setup.stderr || '').slice(-300))
const [l1] = f?.transfer?.lines ?? []

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const visible = (loc, timeout = 60_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

try {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true })
  await ctx.addInitScript(() => localStorage.setItem('theme', 'dark'))
  const page = await ctx.newPage()
  await page.goto(`${WEB}/login`)
  await page.getByRole('button', { name: /Contractor\? Sign in with your phone and PIN/ }).click()
  await page.getByLabel('Phone number').fill(phone)
  await page.getByLabel('PIN').fill(PIN)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  check('My Work opens on the phone', await visible(page.getByRole('heading', { name: 'My Work' }), 120_000))
  const coming = page.locator(`[data-my-bundle="${l1.code}"]`)
  const held = page.locator(`[data-my-bundle="${f.held.code}"]`)
  await visible(coming)

  // ── No signal: both saves are kept on the phone ──
  await ctx.setOffline(true)
  await coming.getByRole('button', { name: /^Receive/ }).click()
  check('with no signal, a count-in is kept on the phone', (await visible(coming.locator('[data-kept-save]'))) && (await visible(page.getByText('1 save is kept on this phone, waiting for the signal.'))))
  await held.getByRole('button', { name: /Record work/ }).click()
  await held.getByRole('button', { name: /^Record/ }).click()
  check('…and so is Record work', await visible(held.locator('[data-kept-save]')))
  check('the phone says what waits: 2 saves', await visible(page.getByText('2 saves are kept on this phone, waiting for the signal.')))
  check('…nothing reached the server', (await q(`SELECT count(*)::int n FROM wip_events WHERE "moId" = $1 AND "clientKey" IS NOT NULL`, [f.moId]))[0].n === 0)
  check('…the page still fits the phone', await noSideways(page))
  await shot(page, 'p7-offline-kept')

  // ── Meanwhile the office records work on the bundle in hand ──
  const office = await A('POST', `/production/orders/${f.moId}/steps/${f.stepId}/work`, { lines: [{ bundleId: f.held.bundleId, done: 4 }] })
  check('meanwhile the office records 4 done on the bundle in hand', office.status === 201, JSON.stringify(office.body).slice(0, 200))

  // ── The signal returns ──
  await ctx.setOffline(false)
  check('when the signal returns, the saves go by themselves: one sent, one could not be saved', await visible(page.getByText(/1 save from this phone sent; 1 could not be saved/), 90_000))
  const ev = await q(`SELECT "clientKey", "capturedAt", "createdAt", "contractorSource" FROM wip_events WHERE "moId" = $1 AND type = 'RECEIVE' AND "clientKey" IS NOT NULL`, [f.moId])
  check('the count-in is saved once, as theirs, with the phone’s clock from when it was counted', ev.length === 1 && ev[0].contractorSource === 'SIGNED_IN' && new Date(ev[0].capturedAt) < new Date(ev[0].createdAt), JSON.stringify(ev))
  const refused = page.locator('[data-could-not-save]')
  check('the work, more than is now in hand, is listed as "Could not save", with the server’s reason', await visible(refused.getByText(new RegExp(`Work on ${f.held.code}: ${f.held.qty} done`))) && (await visible(refused.getByText(/in hand/))))
  await shot(page, 'p7-could-not-save')
  await refused.getByRole('button', { name: /Dismiss/ }).click()
  const gone = (loc) => loc.first().waitFor({ state: 'detached', timeout: 30_000 }).then(() => true, () => false)
  check('…until it is read', await gone(page.locator('[data-could-not-save]')))
  check('nothing is left waiting on the phone', await gone(page.locator('[data-kept-saves]')))
  await ctx.close()
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
} finally {
  await browser.close()
  if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: null })
  // The shared demo: other sessions' tests and screens expect every user to have an email (demo only).
  await q(`UPDATE users u SET email = 'zztest.contractor.' || lower(c.code) || '.' || u.id || '@example.com'
    FROM contractors c WHERE c.id = u."contractorId" AND u.email IS NULL AND c.name LIKE 'ZZTEST %'`)
  console.log(`\n${pass} passed, ${fail} failed`)
  await db.end()
  await exit(fail ? 1 : 0)
}
