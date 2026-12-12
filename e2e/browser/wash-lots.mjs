// Sticker tracking Phase 5 screens in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 R24–R26, §4.0.
// Data from tools/e2e-wash-lots-setup.ts: a ZZTEST washing process that works in lots, and an order with three bundles
// (11 + 11 of one size, 10 of another) in hand at washing.
//
// Process Master shows the lots box ticked. The washing stage: Start wash lot by scan and "All of them", its tag
// printed; Washed; Count out bundle by bundle (a reject asks why), each under its own sticker; the count-out undone;
// counted out again with the washer having mixed them: by size, a preview of the new bundles, re-bundled and their
// stickers opened to print. The wash lot's sticker page. A manager splits a bundle (E21). On a phone (360 px) the
// panel fits. Dark and light. Screenshots to E2E_SHOTS.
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
const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-wash-lots-setup.ts')], {
  cwd: resolve(repo, 'apps/api'),
  env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA },
  encoding: 'utf8',
})
const f = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
check('an order with three bundles in hand at a washing step that works in lots', f?.bundles?.length === 3 && !!f.jobCardId, (setup.stderr || '').slice(-300))
const [B1, B2, B3] = f?.bundles ?? []
const reason = (await q(`SELECT id, name FROM loss_reasons WHERE "isActive" AND "appliesTo" IN ('PIECES','BOTH') ORDER BY name LIMIT 1`))[0] ?? null

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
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
const onScreen = async (loc) => {
  const n = await loc.count()
  for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i)
  return loc.first()
}
const type = async (page, label, value) => (await onScreen(page.getByLabel(label, { exact: true }))).fill(value)
const pick = async (page, label, text) => {
  await (await onScreen(page.getByLabel(label, { exact: true }))).click()
  await page.waitForTimeout(250)
  await page.getByRole('option').filter({ hasText: text }).first().click()
  await page.waitForTimeout(250)
}
/** The next tab the page opens (a print), checked for what it should show, then closed. */
const popup = async (page, act, selector) => {
  const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 60_000 }), act()])
  const ok = await tab.locator(selector).first().waitFor({ timeout: 120_000 }).then(() => true, () => false)
  await tab.close()
  return ok
}
const stage = (page) => page.goto(`${WEB}/production/floor?card=${f.jobCardId}&step=${f.washStepId}`)
const lotOf = (page) => page.locator('[data-wash-lot]').first()

try {
  // ── Process Master: the lots box ──
  {
    const page = await office()
    await page.goto(`${WEB}/masters/processes`)
    await page.getByPlaceholder('Search process name or code...').fill(f.operation)
    await page.waitForTimeout(1200)
    await page.getByRole('row').filter({ hasText: f.operation }).getByRole('button', { name: 'Edit process' }).click({ timeout: 120_000 })
    check('Process Master: "Bundles go through it in lots" is ticked', await page.getByRole('checkbox', { name: /Bundles go through it in lots/ }).isChecked().catch(() => false))
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await page.context().close()
  }

  // ── Start, washed, count out bundle by bundle ──
  let lotCode = ''
  {
    const page = await office()
    await stage(page)
    check('the washing stage shows its wash lots', await visible(page.getByRole('button', { name: 'Start wash lot' }), 120_000))
    await page.getByRole('button', { name: 'Start wash lot' }).click()
    const box = page.getByLabel('Scan a bundle').last()
    await box.fill(B1.code)
    await box.press('Enter')
    check('a scanned bundle in hand is added to the lot', await visible(page.getByText(`${B1.code} added.`)))
    await page.getByRole('button', { name: 'All of them' }).last().click()
    await type(page, 'Recipe', 'Enzyme 40°')
    await shot(page, 'p5-start-lot')
    check('the tag opens to print when the lot is started', await popup(page, () => page.getByRole('button', { name: /^Start with 3 bundles/ }).last().click(), '[data-wash-tag]'))
    check('…the lot started: 3 bundles, 32 pieces', await visible(page.getByText(/WL-\d+-\d+ started: 3 bundles, 32 pieces\./)))
    lotCode = (await q(`SELECT code FROM wash_lots WHERE "moId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [f.moId]))[0]?.code ?? ''
    check('…in the wash, with its bundles listed', await visible(lotOf(page).getByText('In the wash')) && (await visible(lotOf(page).getByText(/B001 11 · B002 11 · B003 10/))))
    await lotOf(page).getByRole('button', { name: 'Washed' }).click()
    check('marked washed', await visible(lotOf(page).getByText('Washed, to count out')))
    await lotOf(page).getByRole('button', { name: 'Count out' }).click()
    await page.getByRole('button', { name: 'All out' }).last().click()
    await type(page, `${B2.code} Out`, '10')
    await type(page, `${B2.code} Rejected`, '1')
    if (reason) {
      check('a reject asks why', await visible(page.getByText(new RegExp(`${B2.code}: say why the pieces are rejected`))))
      await pick(page, `${B2.code} rejected: why`, reason.name)
    } else {
      await page.getByPlaceholder('Shade-off after the wash').fill('Shade-off after the wash')
    }
    await shot(page, 'p5-count-out')
    await page.getByRole('button', { name: 'Count out', exact: true }).last().click()
    check('counted out bundle by bundle: 31 out, 1 rejected', await visible(page.getByText(new RegExp(`${lotCode} closed: 31 pieces out, 1 rejected\\.`))))
    const done = (await q(`SELECT b.code, SUM(e.qty)::int n FROM wip_entries e JOIN production_bundles b ON b.id = e."bundleId" WHERE e."stepId" = $1 AND e.bucket = 'DONE' GROUP BY b.code ORDER BY b.code`, [f.washStepId])).map((r) => `${r.code.split('-').pop()} ${r.n}`).join(', ')
    check('…each under its own sticker: B001 11, B002 10, B003 10 done', done === 'B001 11, B002 10, B003 10', done)
    await lotOf(page).getByRole('button', { name: 'Undo count-out' }).click()
    await page.getByPlaceholder('One line is enough').fill('Counted on the wrong lot')
    await page.getByRole('button', { name: 'Undo it' }).click()
    check('the count-out undone', await visible(page.getByText(/count-out undone|close undone/i)) || (await visible(lotOf(page).getByText('Washed, to count out'))))
    await page.context().close()
  }

  // ── The washer mixed them: by size, into new bundles ──
  {
    const page = await office({ theme: 'light' })
    await stage(page)
    await lotOf(page).getByRole('button', { name: 'Count out' }).click({ timeout: 120_000 })
    await page.getByLabel('The washer mixed the bundles').check()
    check('by size: a row for each size in the lot', (await shown(page.getByText(`Size ${f.sizes[0]}`, { exact: true }))) && (await shown(page.getByText(`Size ${f.sizes[1]}`, { exact: true }))))
    await page.getByRole('button', { name: 'All out' }).last().click()
    check('…with the new bundles shown before the save', await visible(page.locator('[data-regroup-preview]').filter({ hasText: `Size ${f.sizes[0]}: 11 + 11` })))
    check('…and how they were mixed asked', await visible(page.getByText('Say how the washer mixed the bundles.')))
    await page.getByPlaceholder('Both nets emptied into one load').fill('Both nets emptied into one load')
    await shot(page, 'p5-count-out-mixed-light')
    check('the new bundles’ stickers open to print after the save', await popup(page, () => page.getByRole('button', { name: 'Count out', exact: true }).last().click(), '.sticker'))
    check('…re-bundled into new bundles', await visible(page.getByText(/Re-bundled into .*B004/)))
    check('…the lot shows them', await visible(lotOf(page).getByText(/re-bundled as B004 11, B005 11, B006 10/)))
    await page.context().close()
  }

  // ── The wash lot's sticker page ──
  {
    const page = await office()
    await page.goto(`${WEB}/s/${encodeURIComponent(lotCode)}`)
    check('the wash lot opens from its code: kind, status, the order', await visible(page.getByText(/Wash lot · Wash lot at/), 120_000) && (await visible(page.getByText('Counted out'))))
    check('…with its history', await visible(page.getByText('Into the wash')) && (await visible(page.getByText('Re-bundled after the wash'))))
    await shot(page, 'p5-wash-lot-sticker')
    await page.context().close()
  }

  // ── A manager splits a bundle (E21) ──
  {
    const page = await office()
    await stage(page)
    await page.getByRole('button', { name: 'Split a bundle' }).click({ timeout: 120_000 })
    await type(page, 'Pieces going ahead', '4')
    await page.getByPlaceholder("Four go ahead for the buyer's sample").fill('Four go ahead for the sample')
    check('both stickers open to print after a split', await popup(page, () => page.getByRole('button', { name: 'Split', exact: true }).last().click(), '.sticker'))
    check('E21: 4 pieces go ahead as a new bundle', await visible(page.getByText(/4 pieces of LDC-.*-B004 go ahead as LDC-.*-B007/)))
    await page.context().close()
  }

  // ── On a phone ──
  for (const theme of ['dark', 'light']) {
    const page = await office({ theme, width: 360 })
    await stage(page)
    check(`${theme}: the wash lots fit a phone`, (await visible(lotOf(page), 120_000)) && (await noSideways(page)))
    await shot(page, `p5-phone-${theme}`)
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
