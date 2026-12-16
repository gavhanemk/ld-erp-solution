// Sticker tracking Phase 1 screens in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16.
// The docs/02 §8 checks for each new screen: dark and light, phone (360 px) and desktop, nothing
// spilling sideways, and the four states (loading, empty, error, not found / not allowed). Then the
// scan box opening any sticker, scanner mode, Track & trace for bundles and lays, the address
// field, and signing in landing back on the sticker. Screenshots go to E2E_SHOTS (a folder).
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { API, WEB, demoDb, adminLogin, staffLogins, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (id, name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(5)} ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const enc = encodeURIComponent

const sessionOf = async (email, password) => {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  return r.json()
}
const adminToken = await adminLogin(db)
await staffLogins(adminToken)
const admin = await sessionOf(process.env.E2E_EMAIL, process.env.E2E_PASSWORD)
const keeper = await sessionOf('zztest.keeper@ldcottonmills.com', process.env.E2E_STAFF_PASSWORD || process.env.E2E_PASSWORD)

const one = async (sql) => (await q(sql))[0]
const pkg = await one(`SELECT l."childCode" code, l."parentCode" grn FROM trace_links l WHERE l."eventType" = 'GRN' AND l."reversedAt" IS NULL LIMIT 1`)
// A bundle cut in a lay: not one put on the floor as opening stock, whose story has no cutting.
const bundle = await one(`SELECT b.code, c."cutOrderNumber" lay FROM production_bundles b JOIN cutting_orders c ON c.id = b."cuttingOrderId" WHERE c.status <> 'CANCELLED' AND NOT c."isOpening" ORDER BY b."createdAt" DESC LIMIT 1`)
const garment = await one(`SELECT code FROM garments LIMIT 1`)

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const pageFor = async (session, { width = 1366, height = 800, theme = 'dark' } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height } })
  await ctx.addInitScript(([s, t]) => {
    if (s) {
      localStorage.setItem('access_token', s.accessToken)
      localStorage.setItem('refresh_token', s.refreshToken)
      localStorage.setItem('user', JSON.stringify(s.user))
    }
    localStorage.setItem('theme', t)
  }, [session, theme])
  return ctx.newPage()
}
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const settle = (page) => page.waitForLoadState('networkidle').catch(() => {})

try {
  // ── The sticker page: dark and light, phone and desktop ──
  for (const [theme, width] of [['dark', 360], ['light', 360], ['dark', 1366], ['light', 1366]]) {
    const page = await pageFor(admin, { width, height: 800, theme })
    await page.goto(`${WEB}/s/${enc(pkg.code)}`)
    await page.getByRole('heading', { name: pkg.code }).waitFor({ timeout: 120_000 })
    await page.getByText('Where it came from').waitFor()
    await settle(page)
    const light = await page.evaluate(() => document.documentElement.classList.contains('light'))
    check(`P-${theme[0]}${width}`, `sticker page ${pkg.code}, ${theme}, ${width}px: left, holder and its receipt ${pkg.grn}, nothing spills sideways`,
      (await page.getByText('Left', { exact: true }).isVisible()) && (await page.getByText(pkg.grn).first().isVisible()) && (await noSideways(page)) && light === (theme === 'light'))
    await shot(page, `sticker-package-${theme}-${width}`)
    await page.context().close()
  }
  {
    const page = await pageFor(admin, { width: 360, theme: 'light' })
    await page.goto(`${WEB}/s/${enc(bundle.code)}`)
    await page.getByRole('heading', { name: bundle.code }).waitFor({ timeout: 120_000 })
    await page.getByText('Cut', { exact: true }).first().waitFor({ timeout: 30_000 })
    check('B1', `bundle ${bundle.code}: its lay above it and its history from the floor (360px, light)`, (await page.getByText(bundle.lay).first().isVisible()) && (await noSideways(page)))
    await page.getByRole('button', { name: 'Every step back' }).click()
    await page.getByText('Every step back').waitFor({ state: 'detached', timeout: 20_000 })
    check('B2', '  … "Every step back" opens the whole chain', (await page.getByText(bundle.lay).count()) >= 1)
    await shot(page, 'sticker-bundle-light-360')
    await page.goto(`${WEB}/s/${enc(bundle.lay)}`)
    await page.getByRole('heading', { name: bundle.lay }).waitFor({ timeout: 60_000 })
    check('B3', `lay ${bundle.lay} opens from its link-encoded address, its bundles below it`, (await page.getByText(bundle.code).first().isVisible()) && (await noSideways(page)))
    await shot(page, 'sticker-lay-light-360')
    await page.goto(`${WEB}/s/${enc(garment.code)}`)
    await page.getByRole('heading', { name: garment.code }).waitFor({ timeout: 60_000 })
    check('E1', 'empty state: a garment sent nowhere says so in words', await page.getByText(/Nothing made from it|Nothing on file before this one/).first().isVisible())
    await page.context().close()
  }

  // ── The four states ──
  {
    const page = await pageFor(admin, { width: 360 })
    await page.route('**/api/scan/**', async (r) => { await new Promise((res) => setTimeout(res, 2500)); await r.continue() })
    await page.goto(`${WEB}/s/${enc(pkg.code)}`)
    check('S1', 'loading: "Looking up …" while it is fetched', await page.getByText(/Looking up/).isVisible({ timeout: 60_000 }).catch(() => false))
    await page.unroute('**/api/scan/**')
    await page.route('**/api/scan/**', (r) => r.abort())
    await page.goto(`${WEB}/s/${enc(pkg.code)}`)
    await page.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 60_000 })
    check('S2', 'error: says it could not be opened, with Try again', await page.getByText('Could not be opened').isVisible())
    await shot(page, 'sticker-error-dark-360')
    await page.unroute('**/api/scan/**')
    await page.getByRole('button', { name: 'Try again' }).click()
    await page.getByRole('heading', { name: pkg.code }).waitFor({ timeout: 60_000 })
    check('S3', '  … Try again loads it once the API answers', await page.getByText('Where it came from').isVisible())
    await page.goto(`${WEB}/s/NO-SUCH-CODE-1`)
    await page.getByText('Not on file').waitFor({ timeout: 60_000 })
    check('S4', 'not found: "Not on file" and what to do', await page.getByText(/Check the sticker/).isVisible())
    await shot(page, 'sticker-missing-dark-360')
    await page.context().close()
    const kp = await pageFor(keeper, { width: 360, theme: 'light' })
    await kp.goto(`${WEB}/s/${enc(bundle.code)}`)
    await kp.getByText('Not open to your role').waitFor({ timeout: 120_000 })
    check('S5', 'not allowed: a store keeper opening a bundle is told why', await kp.getByText(/not allow you to open bundles/).isVisible())
    await shot(kp, 'sticker-forbidden-light-360')
    await kp.goto(`${WEB}/s/${enc(pkg.code)}`)
    await kp.getByRole('heading', { name: pkg.code }).waitFor({ timeout: 60_000 })
    check('S6', '  … and on a sticker they may open, the receipt above it shows its code only, locked', (await kp.getByText(pkg.grn).first().isVisible()) && (await kp.locator('svg.lucide-lock').count()) >= 1)
    await kp.context().close()
  }

  // ── The scan box opens any sticker; scanner mode ──
  {
    const page = await pageFor(admin, { width: 360 })
    await page.goto(`${WEB}/inventory/scan`)
    const box = page.getByLabel('Package code')
    await box.waitFor({ timeout: 120_000 })
    await box.fill(bundle.code)
    await box.press('Enter')
    await page.waitForURL(`**/s/${enc(bundle.code)}`, { timeout: 60_000 })
    check('C1', 'scan page: a bundle code opens its sticker page', true)
    await page.goto(`${WEB}/inventory/scan`)
    await box.waitFor()
    await box.fill(`https://stickers.example.test/s/${enc(bundle.lay)}`)
    await box.press('Enter')
    await page.waitForURL((u) => decodeURIComponent(u.pathname) === `/s/${bundle.lay}`, { timeout: 60_000 })
    check('C2', "scan page: a lay's phone link opens the lay", true)
    await page.goto(`${WEB}/inventory/scan`)
    await box.waitFor()
    await box.fill(pkg.code)
    await box.press('Enter')
    await page.getByRole('link', { name: /Sticker page/ }).waitFor({ timeout: 60_000 })
    check('C3', 'scan page: a store sticker keeps its card, with a link to its sticker page', await noSideways(page))
    await shot(page, 'scan-package-dark-360')
    await page.goto(`${WEB}/inventory/scan`)
    await box.waitFor()
    await page.getByLabel(/This device has a scanner/).check()
    check('C4', 'scanner mode: the box keeps the cursor without the on-screen keyboard', (await box.getAttribute('inputmode')) === 'none')
    await page.locator('h1').click()
    await page.keyboard.type(bundle.code, { delay: 5 })
    await page.keyboard.press('Enter')
    await page.waitForURL(`**/s/${enc(bundle.code)}`, { timeout: 60_000 })
    check('C5', 'scanner mode: a fast burst with the cursor off the box is a scan', true)
    await page.goto(`${WEB}/inventory/scan`)
    await box.waitFor()
    const remembered = await page.getByLabel(/This device has a scanner/).evaluate((el) => new Promise((done) => {
      const t0 = Date.now()
      const look = () => (el.checked || Date.now() - t0 > 10_000 ? done(el.checked) : setTimeout(look, 100))
      look()
    }))
    check('C6', 'scanner mode is remembered on this device', remembered === true)
    await page.getByLabel(/This device has a scanner/).uncheck()
    await page.context().close()
  }

  // ── Track & trace for bundles and lays ──
  {
    const page = await pageFor(admin, { width: 1366, theme: 'light' })
    await page.goto(`${WEB}/inventory/trace?b=${enc(bundle.code)}`)
    await page.getByRole('link', { name: 'Sticker page' }).waitFor({ timeout: 120_000 })
    check('T1', `Track & trace ?b=${bundle.code}: the bundle and its floor history`, (await page.getByText(bundle.code).first().isVisible()) && (await page.getByText('Cut', { exact: true }).first().isVisible()))
    await shot(page, 'trace-bundle-light-1366')
    await page.goto(`${WEB}/inventory/trace?l=${enc(bundle.lay)}`)
    await page.getByText(/bundles?$/).first().waitFor({ timeout: 60_000 })
    check('T2', `Track & trace ?l=${bundle.lay}: the lay and its bundles`, await page.getByText(bundle.code).first().isVisible())
    await page.context().close()
    const phone = await pageFor(admin, { width: 360 })
    await phone.goto(`${WEB}/inventory/trace?l=${enc(bundle.lay)}`)
    await phone.getByText(bundle.code).first().waitFor({ timeout: 120_000 })
    check('T3', 'Track & trace for a lay at 360px: nothing spills sideways', await noSideways(phone))
    await shot(phone, 'trace-lay-dark-360')
    await phone.context().close()
  }

  // ── The address field ──
  {
    const page = await pageFor(admin, { width: 1366, theme: 'light' })
    await page.goto(`${WEB}/settings/company`)
    const field = page.locator('#stickerLinkAddress')
    await field.waitFor({ timeout: 120_000 })
    await field.fill('http://not-https.example.test')
    await page.getByRole('button', { name: /^Save/ }).first().click()
    await page.getByText(/starting https:\/\//).first().waitFor({ timeout: 30_000 })
    check('L1', 'Settings → Company: an http address is refused at the field, saying what to type', true)
    await shot(page, 'settings-sticker-link-light-1366')
    await page.context().close()
  }

  // ── Signed out: sign in, and land on the sticker ──
  {
    const page = await pageFor(null, { width: 360 })
    await page.goto(`${WEB}/s/${enc(pkg.code)}`)
    await page.waitForURL(/\/login\?next=/, { timeout: 120_000 })
    await page.locator('input[type="email"]').fill(process.env.E2E_EMAIL)
    await page.locator('input[type="password"]').fill(process.env.E2E_PASSWORD)
    await page.locator('button[type="submit"]').click()
    await page.waitForURL(`**/s/${enc(pkg.code)}`, { timeout: 120_000 })
    const back = await page.getByRole('heading', { name: pkg.code }).waitFor({ timeout: 60_000 }).then(() => true, () => false)
    check('G1', 'signed out, a sticker link goes to sign-in and back to the sticker', back)
    await page.goto(`${WEB}/login?next=${enc('//evil.example.test/x')}`)
    await page.locator('input[type="email"]').fill(process.env.E2E_EMAIL)
    await page.locator('input[type="password"]').fill(process.env.E2E_PASSWORD)
    await page.locator('button[type="submit"]').click()
    await page.waitForURL('**/dashboard', { timeout: 120_000 })
    check('G2', 'a ?next= to another site is ignored: the dashboard', true)
    await page.context().close()
  }
} catch (e) {
  fail++
  console.log(`FAIL  stopped: ${String(e?.message ?? e).split('\n')[0]}`)
} finally {
  await browser.close()
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
