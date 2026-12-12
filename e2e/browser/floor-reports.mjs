// Sticker tracking Phase 6 reports in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 §9, S10.
// Reports → Production lists the floor reports; each opens, every tab of it too, and downloads as Excel; on a phone
// (360 px) a report fits. Dark and light. Reads only. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
if ((await db.query(`SELECT current_database() d`)).rows[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const token = (session.data ?? session).accessToken
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const office = async ({ theme = 'dark', width = 1366 } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height: 860 }, ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addInitScript(([s, t]) => {
    localStorage.setItem('access_token', s.accessToken)
    localStorage.setItem('refresh_token', s.refreshToken)
    localStorage.setItem('user', JSON.stringify(s.user))
    localStorage.setItem('theme', t)
  }, [session.data ?? session, theme])
  return ctx.newPage()
}
const visible = (loc, timeout = 120_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

const REPORTS = [
  { id: 'roll-reconciliation', title: 'Roll Reconciliation', tabs: ['Rolls', 'Consumption against BOM'] },
  { id: 'floor-differences', title: 'Floor Differences', tabs: [] },
  { id: 'floor-performance', title: 'Floor Performance', tabs: ['Stage yield', 'Turnaround', 'How entries were made'] },
  { id: 'contractor-scorecard', title: 'Contractor Scorecard', tabs: [] },
  { id: 'live-wip-map', title: 'Live WIP Map', tabs: [] },
]

try {
  {
    const page = await office()
    await page.goto(`${WEB}/reports?module=production`)
    for (const r of REPORTS) check(`Reports → Production lists ${r.title}`, await visible(page.getByText(r.title, { exact: true })))
    await shot(page, 'p6-reports-list')
    for (const r of REPORTS) {
      await page.goto(`${WEB}/reports/${r.id}`)
      const opened = await visible(page.getByRole('heading', { name: new RegExp(r.title) }))
      check(`${r.title} opens`, opened)
      for (const t of r.tabs) {
        await page.getByRole('tab', { name: t, exact: true }).first().click({ timeout: 60_000 }).catch(() => {})
        check(`${r.title}: the "${t}" tab opens`, await page.getByRole('tab', { name: t, exact: true }).first().getAttribute('aria-selected').then((v) => v === 'true', () => false))
        await page.waitForTimeout(800)
      }
      await shot(page, `p6-${r.id}`)
      for (const t of r.tabs.length ? r.tabs : [null]) {
        const section = t ? `&section=${encodeURIComponent({ Rolls: 'rolls', 'Consumption against BOM': 'consumption', 'Stage yield': 'yield', Turnaround: 'turnaround', 'How entries were made': 'entries' }[t])}` : ''
        const res = await fetch(`${API}/reports/${r.id}/export?format=xlsx${section}`, { headers: { authorization: `Bearer ${token}` } })
        const type = res.headers.get('content-type') ?? ''
        const size = (await res.arrayBuffer()).byteLength
        check(`${r.title}${t ? ` — ${t}` : ''} downloads as Excel`, res.status === 200 && /spreadsheet/.test(type) && size > 2000, `${res.status} ${type} ${size}`)
      }
    }
    await page.context().close()
  }
  // The norm the Turnaround tab reads on our floor: a process's normal turnaround (owner, 12 Dec 2026).
  {
    const page = await office()
    await page.goto(`${WEB}/masters/processes`)
    await page.getByRole('button', { name: 'Edit process' }).first().click({ timeout: 120_000 })
    check('Process Master has "Normal turnaround (days)"', await visible(page.getByText('Normal turnaround (days)')))
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await page.goto(`${WEB}/reports/floor-performance?section=turnaround`)
    check('Turnaround says what each due date came from', await visible(page.getByText(/Due by/i)))
    await page.context().close()
  }
  for (const theme of ['dark', 'light']) {
    const page = await office({ theme, width: 360 })
    await page.goto(`${WEB}/reports/live-wip-map`)
    check(`${theme}: a floor report fits a phone`, (await visible(page.getByRole('heading', { name: /Live WIP Map/ }))) && (await noSideways(page)))
    await shot(page, `p6-phone-${theme}`)
    await page.context().close()
  }
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
} finally {
  await browser.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  await db.end()
  await exit(fail ? 1 : 0)
}
