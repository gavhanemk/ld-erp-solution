// Sticker tracking Phase 3 screens in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 §15.
// Bundles from tools/e2e-bundle-setup.ts, two test contractors (ZZTEST), one with a login.
//
// The office, at a desk: the count-in window's scan box refuses a bundle of another order with where it is
// (R21, E16) and adds one scanned twice once (R22, E17); Record work refuses a bundle still on its way,
// fills one in hand when scanned, offers the contractor pick (R37) and asks why damaged pieces are damaged
// (§4.4); New transfer opens the card from a scanned bundle (R20). The contractor, on a phone (360 px, touch):
// the camera button on the scan box (§6); a scanned bundle opens its count-in, counted in from there (S5);
// one in hand opens Record work, recorded from there. Dark and light; nothing spills sideways.
// Screenshots to E2E_SHOTS.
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
// The setup below blocks for seconds: the API closes the idle connection meanwhile, and the next
// request on it is reset. Such a request is sent once more, on a new connection.
const call = (url, init) => fetch(url, init).catch((e) => (e?.cause?.code === 'ECONNRESET' ? fetch(url, init) : Promise.reject(e)))
const adminToken = await adminLogin(db)
const A = async (m, p, b) => {
  const r = await call(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` }, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const stamp = Date.now().toString(36).toUpperCase()

// ── Two contractors, one with a login; bundles for them ──
const hadCode = (await A('GET', '/settings/company')).body.data.phoneCountryCode ?? null
if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: '+91' })
const sewOp = (await q(`SELECT id FROM operations WHERE kind = 'STITCHING' AND "isActive" ORDER BY name LIMIT 1`))[0]
const mineC = (await A('POST', '/masters/contractors', { name: `ZZTEST Scan ${stamp}`, operationIds: [sewOp.id] })).body.data
const otherC = (await A('POST', '/masters/contractors', { name: `ZZTEST Scan Other ${stamp}`, operationIds: [sewOp.id] })).body.data
const phone = `6${String(Date.now()).slice(-9)}`
const PIN = '480261'
await A('POST', '/settings/users/contractor-login', { contractorId: mineC.id, phone, pin: PIN })
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-bundle-setup.ts')], {
  cwd: resolve(repo, 'apps/api'),
  env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA, BUNDLE_CONTRACTOR: mineC.id, BUNDLE_OTHER: otherC.id },
  encoding: 'utf8',
})
const f = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
check('bundles for the test contractors', !!f?.transfer?.lines?.length && !!f.jobCardId, (setup.stderr || '').slice(-300))

const session = await (await call(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const office = async ({ theme = 'dark' } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } })
  await ctx.addInitScript(([s, t]) => {
    localStorage.setItem('access_token', s.accessToken)
    localStorage.setItem('refresh_token', s.refreshToken)
    localStorage.setItem('user', JSON.stringify(s.user))
    localStorage.setItem('theme', t)
  }, [session.data ?? session, theme])
  return ctx.newPage()
}
const phoneFor = async (theme) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true })
  await ctx.addInitScript((t) => localStorage.setItem('theme', t), theme)
  return ctx.newPage()
}
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 60_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
/** Any of the matches on screen: a window draws its rows twice (phone cards, desk table), one of them hidden. */
const shown = async (loc, timeout = 30_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await loc.evaluateAll((els) => els.some((e) => (e.checkVisibility ? e.checkVisibility() : e.offsetParent !== null))).catch(() => false)) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}
const scanInto = async (page, code, label = 'Scan a bundle') => {
  const box = page.getByLabel(label).last()
  await box.fill(code)
  await box.press('Enter')
}
const [l1, l2] = f?.transfer?.lines ?? []

try {
  // ── The office: the stitching sheet's count-in and Record work ──
  {
    const page = await office()
    await page.goto(`${WEB}/production/floor?card=${f.jobCardId}&step=${f.stepId}`)
    await page.getByRole('button', { name: 'Count in', exact: true }).first().click({ timeout: 120_000 })
    check('the count-in window has a bundle scan box', await visible(page.getByLabel('Scan a bundle')))
    await scanInto(page, f.other.code)
    check('a bundle of another order is refused, saying where it is (R21, E16)', await visible(page.getByText(new RegExp(`${f.other.code} is on .*, not this order`))))
    await scanInto(page, l1.code)
    check('a bundle on the card is added when scanned', await visible(page.getByText(`${l1.code} added.`)))
    await scanInto(page, l1.code)
    check('…and scanned again, it is added once (R22, E17)', await visible(page.getByText(`${l1.code} is already on this card: added once.`)))
    check('the scanned bundle is marked on the card', await shown(page.getByText('Scanned', { exact: true })))
    check('the count-in offers the contractor pick, the routing’s marked not confirmed (R37)', await visible(page.getByRole('option', { name: /routing: .*not confirmed/ }).or(page.getByText(/routing: .*not confirmed/))))
    await shot(page, 'office-count-in-scan')
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()

    await page.getByRole('button', { name: /Record work \/ damaged/ }).first().click()
    await scanInto(page, l2.code)
    check('Record work refuses a bundle still on its way, saying so', await visible(page.getByText(new RegExp(`${l2.code} is on its way to .*not been counted in yet\\. So it cannot be added to this entry`))))
    await scanInto(page, f.held.code)
    check('a bundle in hand is added, all it has in Done', await visible(page.getByText(`${f.held.code} added.`)) && (await page.getByLabel(`${f.held.code} Done`).last().inputValue()) === String(f.held.qty))
    await page.getByLabel(`${f.held.code} Done`).last().fill(String(f.held.qty - 1))
    await page.getByLabel(`${f.held.code} Damaged`).last().fill('1')
    check('damaged pieces ask why, from the loss reasons (§4.4)', await shown(page.getByLabel(`${f.held.code} damaged: why`)))
    check('…and the save says what is missing', await visible(page.getByText(new RegExp(`${f.held.code}: say why the 1 piece is damaged|Say what was wrong`))))
    await shot(page, 'office-record-work-scan')
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await page.context().close()
  }

  // ── The office: New transfer from a scanned bundle ──
  if (f.sendsOn) {
    const page = await office({ theme: 'light' })
    await page.goto(`${WEB}/production/floor?tab=transfers`)
    await page.getByRole('button', { name: /New transfer/ }).first().click({ timeout: 120_000 })
    await scanInto(page, f.held.code)
    check('New transfer opens the card from a scanned bundle, with it on (R20)', await visible(page.getByText(/Process transfer from/)) && await shown(page.getByText('Scanned', { exact: true })))
    await shot(page, 'office-new-transfer-scan-light')
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await page.context().close()
  }

  // ── The contractor, on a phone ──
  for (const theme of ['dark', 'light']) {
    const page = await phoneFor(theme)
    await page.goto(`${WEB}/login`)
    await page.getByRole('button', { name: /Contractor\? Sign in with your phone and PIN/ }).click()
    await page.getByLabel('Phone number').fill(phone)
    await page.getByLabel('PIN').fill(PIN)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    check(`${theme}: My Work opens on the phone`, await visible(page.getByRole('heading', { name: 'My Work' })))
    await visible(page.getByText(mineC.name))
    await shot(page, `contractor-my-work-open-${theme}`)
    check(`${theme}: the scan box has the camera button on a phone (§6)`, await visible(page.getByRole('button', { name: 'Use camera' })))
    check(`${theme}: nothing spills sideways at 360 px`, await noSideways(page))
    if (theme === 'dark') {
      const card = page.locator(`[data-my-bundle="${l2.code}"]`)
      check('the bundle on its way to them is listed with Count in', await visible(card.getByRole('button', { name: /Count in/ })))
      await scanInto(page, l2.code, 'Scan a sticker')
      check('a scanned bundle on its way to them opens its count-in, marked scanned', await visible(card.getByText(/scanned/)))
      await shot(page, 'contractor-bundle-scanned')
      await card.getByRole('button', { name: /Count in/ }).click()
      check('…and is counted in from My Work (S5)', await visible(page.getByText(/counted in/)))
      await scanInto(page, f.held.code, 'Scan a sticker')
      const held = page.locator(`[data-my-bundle="${f.held.code}"]`)
      check('a scanned bundle in hand opens Record work', await visible(held.getByLabel(`${f.held.code} done`)))
      await held.getByRole('button', { name: /^Record/ }).click()
      check('…and the work is recorded from My Work', await visible(page.getByText(/Recorded/)))
      const ev = (await q(`SELECT "contractorSource", scanned FROM wip_events WHERE "moId" = $1 AND type = 'PROCESS' ORDER BY "createdAt" DESC LIMIT 1`, [f.moId]))[0]
      check('…as theirs, signed in, scanned', ev?.contractorSource === 'SIGNED_IN' && ev?.scanned === true, JSON.stringify(ev))
      await shot(page, 'contractor-my-work-after')
    } else {
      await shot(page, 'contractor-my-work-light')
    }
    await page.context().close()
  }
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
