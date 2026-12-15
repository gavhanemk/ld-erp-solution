// Sticker tracking Phase 3 screens in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 §5.2, §8.3.
// A test contractor (ZZTEST) with a login and two rolls on their way to them (tools/e2e-floor-setup.ts).
// On a phone (360 px), dark and light: sign in by phone and PIN, land on My Work, count a roll in, open a
// sticker of theirs, and be sent back to My Work from an office page. In the office: the contractor login
// window in Settings → People, and the default country code in Settings → Company. Screenshots to E2E_SHOTS.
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

// ── A contractor with a login, and rolls on their way to them ──
const hadCode = (await A('GET', '/settings/company')).body.data.phoneCountryCode ?? null
if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: '+91' })
const cutOp = (await q(`SELECT id FROM operations WHERE kind = 'CUTTING' AND "isActive" ORDER BY name LIMIT 1`))[0]
const con = (await A('POST', '/masters/contractors', { name: `ZZTEST Screens ${stamp}`, operationIds: [cutOp.id] })).body.data
const phone = `9${String(Date.now()).slice(-9)}`
const PIN = '583027'
await A('POST', '/settings/users/contractor-login', { contractorId: con.id, phone, pin: PIN })
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-floor-setup.ts')], {
  cwd: resolve(repo, 'apps/api'),
  env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA, FLOOR_TO_CONTRACTOR: con.id },
  encoding: 'utf8',
})
const floor = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
check('two rolls on their way to the test contractor', !!floor?.held, (setup.stderr || '').slice(-300))

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const fresh = async ({ width = 360, height = 800, theme = 'dark' } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height } })
  await ctx.addInitScript((t) => localStorage.setItem('theme', t), theme)
  return ctx.newPage()
}
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 60_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)

try {
  for (const theme of ['dark', 'light']) {
    const page = await fresh({ theme })
    await page.goto(`${WEB}/login`)
    await page.getByRole('button', { name: /Contractor\? Sign in with your phone and PIN/ }).click()
    await page.getByLabel('Phone number').fill(`0${phone.slice(0, 5)} ${phone.slice(5)}`)
    await page.getByLabel('PIN').fill(PIN)
    await shot(page, `contractor-signin-${theme}`)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    check(`${theme}: phone and PIN sign in and open My Work`, await visible(page.getByRole('heading', { name: 'My Work' })) && page.url().includes('/my-work'), page.url())
    check(`${theme}: My Work names the contractor`, await visible(page.getByText(con.name)))
    check(`${theme}: both rolls are coming to them`, await visible(page.getByText(floor.held)) && await visible(page.getByText(floor.transit)))
    check(`${theme}: nothing spills sideways at 360 px`, await noSideways(page))
    await shot(page, `contractor-my-work-${theme}`)
    if (theme === 'dark') {
      // Count one in, as the cutter would.
      await page.getByRole('button', { name: /Count in/ }).first().click()
      check('a roll counted in from My Work', await visible(page.getByText(/counted in/)))
      check('…and it is now with them', await visible(page.getByRole('heading', { name: /With me/ })))
      // Their own sticker opens from the scan box; its page offers only the way back to My Work.
      await page.getByLabel('Scan a sticker').fill(floor.transit)
      await page.getByLabel('Scan a sticker').press('Enter')
      check(`${floor.transit} opens from the scan box`, await visible(page.getByRole('heading', { name: floor.transit })))
      check('…with only the way back to My Work, no office buttons', await visible(page.getByRole('link', { name: /My Work/ })) && !(await page.getByRole('link', { name: /Track & trace/ }).count()))
      await shot(page, `contractor-sticker-${theme}`)
      // An office page sends them back.
      await page.goto(`${WEB}/inventory/requisitions`)
      check('an office page sends a contractor back to My Work', await visible(page.getByRole('heading', { name: 'My Work' })) && page.url().includes('/my-work'), page.url())
    }
    await page.context().close()
  }

  // ── The office: Settings → People and Settings → Company ──
  {
    const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } })
    await ctx.addInitScript((s) => {
      localStorage.setItem('access_token', s.accessToken)
      localStorage.setItem('refresh_token', s.refreshToken)
      localStorage.setItem('user', JSON.stringify(s.user))
    }, session)
    const page = await ctx.newPage()
    await page.goto(`${WEB}/settings/people`)
    check('People lists the contractor login with its phone', await visible(page.getByText(`Signs in on +91${phone}`)) && await visible(page.getByText(`Contractor login · ${con.code}`)))
    await page.getByRole('button', { name: /Contractor login/ }).click()
    check('the Contractor login window opens', await visible(page.getByText('Phone they sign in with')))
    await shot(page, 'office-contractor-login')
    await page.goto(`${WEB}/settings/company`)
    check('Settings → Company has the default country code', await visible(page.getByLabel('Default country code')) || await visible(page.getByText('Default country code')))
    await ctx.close()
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
