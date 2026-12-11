// Sticker tracking Phase 2 screens in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 §14.
// Needs the rolls tools/e2e-floor-setup.ts makes, passed as E2E_FLOOR (its JSON). Checks: Masters → Loss
// Reasons, the new preferences, a roll in transit counted in on its card, the floor actions on a roll
// held, and a lay recorded with its rolls from the cutting sheet — dark and light, phone and desktop,
// nothing spilling sideways. Screenshots go to E2E_SHOTS (a folder).
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
if ((await db.query(`SELECT current_database() d`)).rows[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const floor = JSON.parse(process.env.E2E_FLOOR || 'null')
if (!floor) { console.log('Run tools/e2e-floor-setup.ts first and pass its JSON as E2E_FLOOR.'); process.exit(2) }
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const pageFor = async ({ width = 1366, height = 860, theme = 'dark' } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height } })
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

try {
  // ── Masters → Loss Reasons, and the preferences ──
  {
    const page = await pageFor()
    await page.goto(`${WEB}/masters/loss-reasons`)
    check('Loss Reasons lists the reasons, with who bears each', await visible(page.getByText('ZZTEST Weaving flaw')) && await visible(page.getByText('The supplier')))
    await shot(page, 'floor-loss-reasons')
    await page.goto(`${WEB}/settings/preferences`)
    check('Preferences show the floor settings', await visible(page.getByText('Count-in difference accepted, in metres')) && await visible(page.getByText('Bundles keep to one roll')))
    await page.context().close()
  }

  // ── A roll in transit, counted in on its card (phone, dark) ──
  {
    const page = await pageFor({ width: 360, theme: 'dark' })
    await page.goto(`${WEB}/inventory/scan?code=${encodeURIComponent(floor.transit)}`)
    check(`${floor.transit} opens on its count-in: on its way to the cutting department`, await visible(page.getByText(/On its way from/)))
    check('  … nothing spills sideways at 360 px', await noSideways(page))
    await shot(page, 'floor-count-in-phone-dark')
    await page.getByRole('button', { name: 'Count in', exact: true }).last().click()
    check(`${floor.transit} counted in from the card`, await visible(page.getByText(new RegExp(`${floor.transit} counted in`))))
    await page.context().close()
  }

  // ── A roll held on the floor: return, hand on, declare waste (phone, light) ──
  {
    const page = await pageFor({ width: 360, theme: 'light' })
    await page.goto(`${WEB}/inventory/scan?code=${encodeURIComponent(floor.held)}`)
    const actions = await visible(page.getByRole('button', { name: /Return to a store/ })) && await visible(page.getByRole('button', { name: /Hand on/ })) && await visible(page.getByRole('button', { name: /Declare waste/ }))
    check(`${floor.held} on the floor offers return, hand on and declare waste`, actions)
    check('  … with who has it and the order it is for', await visible(page.getByText(floor.moNumber)))
    check('  … nothing spills sideways at 360 px', await noSideways(page))
    await shot(page, 'floor-held-phone-light')
    await page.context().close()
  }

  // ── A lay recorded with its rolls, from the cutting sheet (desktop, dark) ──
  {
    const page = await pageFor()
    await page.goto(`${WEB}/production/floor?card=${floor.jobCardId}&step=${floor.stepId}`)
    await page.getByRole('button', { name: /With rolls/ }).first().click({ timeout: 120_000 })
    check('the cutting sheet opens "Lay with rolls"', await visible(page.getByText(/Lay with rolls/)))
    await page.getByLabel('Scan a roll').fill(floor.held)
    await page.getByLabel('Scan a roll').press('Enter')
    check(`  … ${floor.held} scanned onto it`, await visible(page.getByLabel(`${floor.held} plies`)))
    await page.getByLabel('Marker length').fill('9.2')
    await page.getByLabel(`Size ${floor.size} in the marker`).fill('1')
    await page.getByLabel(`${floor.held} plies`).fill('6')
    await page.getByLabel(`${floor.held} end-bit`).fill('4.8')
    check('  … the roll’s sum shows it balances: 55.20 used + 4.80 end-bit = 60.00', await visible(page.getByText(/55\.20 used \+ 4\.80 end-bit = 60\.00 .* ✓/)))
    check('  … and the bundles it will tie', await visible(page.getByText(/Bundles to tie · 1/)))
    await shot(page, 'floor-lay-with-rolls')
    const popup = page.waitForEvent('popup', { timeout: 30_000 }).catch(() => null)
    await page.getByRole('button', { name: /Save the lay/ }).first().click()
    check('  … saved: 6 pieces from 1 roll, tied into a bundle', await visible(page.getByText(/6 pieces from 1 roll, tied into 1 bundle/)))
    check('  … and its bundle stickers open to print', !!(await popup))
    await page.context().close()
  }
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
} finally {
  await browser.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
