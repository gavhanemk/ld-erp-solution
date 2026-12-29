// Opening Stock: tick many items at once, a direct blank sheet for a category, and Ctrl+S
// (docs/superpowers/specs/2026-12-29-opening-stock-bulk-pick-design.md), in a browser, on the DEMO only
// (E2E_WEB, E2E_API, lderp_demo).
//
// Task 1: "Tick all" beside the picker's filters ticks every item the category/search/"bought before"
// filter currently shows, none of their colours or sizes; an item already ticked by hand keeps its own
// colours; the button becomes "Untick all N" and unticks only what is shown.
//
// Writes two fresh ZZTEST raw-material items under Buttons & Fasteners for this run (one colourless, one
// with two colours), via POST /masters/items — nothing pre-existing is relied on, so another session's
// test data never changes this run's result.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
await adminLogin(db) // refuses an API that is not on the demo database: this run writes
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0,
  fail = 0
const check = (name, ok, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${typeof extra === 'string' ? extra : JSON.stringify(extra).slice(0, 500)}` : ''}`)
}

const session = await (
  await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })
).json()
const auth = session.data ?? session
const call = async (method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.accessToken}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const office = async ({ theme = 'dark', width = 1366 } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } })
  await ctx.addInitScript(
    ([s, t]) => {
      localStorage.setItem('access_token', s.accessToken)
      localStorage.setItem('refresh_token', s.refreshToken)
      localStorage.setItem('user', JSON.stringify(s.user))
      localStorage.setItem('theme', t)
    },
    [auth, theme],
  )
  return ctx.newPage()
}
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))

try {
  // ── Setup: two fresh ZZTEST raw-material items under Buttons & Fasteners, for this run alone. ──
  const stamp = Date.now().toString(36).toUpperCase().slice(-6)
  const cat = (await db.query(`SELECT id FROM item_categories WHERE name = 'Buttons & Fasteners' AND "isActive" = true LIMIT 1`)).rows[0]
  const uom = (await db.query(`SELECT id FROM uom WHERE symbol = 'pcs' LIMIT 1`)).rows[0]
  const colourParam = (await db.query(`SELECT id FROM parameters WHERE name = 'Colour' LIMIT 1`)).rows[0]
  const [black, white] = (await db.query(`SELECT id, name FROM parameter_values WHERE "parameterId" = $1 AND name IN ('Black', 'White') AND "isActive" = true`, [colourParam.id])).rows

  const itemA = await call('POST', '/masters/items', { name: `ZZTEST Pick ${stamp}A`, type: 'RAW_MATERIAL', categoryId: cat.id, uomId: uom.id })
  check('setup: a plain item with no colour (A)', itemA.status === 201, itemA.body)
  const itemB = await call('POST', '/masters/items', { name: `ZZTEST Pick ${stamp}B`, type: 'RAW_MATERIAL', categoryId: cat.id, uomId: uom.id, variantValues: { [colourParam.id]: [black.id, white.id] } })
  check('setup: an item with two colours (B: Black, White)', itemB.status === 201, itemB.body)

  // ── Open the wizard, straight to raw materials, and the Add-items picker. ──
  const page = await office()
  await page.goto(`${WEB}/inventory/opening-stock/new?type=RM`, { waitUntil: 'networkidle' })
  await page.locator('[data-add-items]').click()
  const dialog = page.locator('[data-count-picker]')
  check('the Add items to count window opens', await visible(dialog))
  await dialog.locator('[data-bought-only]').uncheck() // fresh ZZTEST items have no purchase history
  await dialog.locator('input[aria-label="Find an item"]').fill(`ZZTEST Pick ${stamp}`)

  const tickAll = dialog.locator('[data-tick-all]')
  check('a "Tick all" button appears beside the filters when more than one item is shown', await visible(tickAll))

  // Tick item B by hand first and pick only Black for it — A is left untouched, so "Tick all" has
  // something real to do, and B's own choice must survive it.
  const rowA = dialog.locator(`[data-pick-item="${itemA.body?.data?.code ?? ''}"]`)
  const rowB = dialog.locator(`[data-pick-item="${itemB.body?.data?.code ?? ''}"]`)
  await rowB.locator('button[role="checkbox"]').click()
  await rowB.locator('[data-colour-picker]').click()
  await page.locator('[data-pick="Black"]').click()
  await page.keyboard.press('Escape')
  check('B\'s colour box shows one colour picked before "Tick all" runs', (await rowB.locator('[data-colour-picker]').innerText()).includes('Black'))

  await tickAll.click()
  const aChecked = await rowA.locator('button[role="checkbox"]').getAttribute('aria-checked')
  const bChecked = await rowB.locator('button[role="checkbox"]').getAttribute('aria-checked')
  check('clicking it ticks every item currently shown (A and B both ticked)', aChecked === 'true' && bChecked === 'true', { aChecked, bChecked })
  check("an item ticked by hand first (B) keeps its already-picked colour (Black) after \"Tick all\"", (await rowB.locator('[data-colour-picker]').innerText()).includes('Black'))

  check('the button now reads "Untick all N"', (await tickAll.innerText()).startsWith('Untick all'))
  await shot(page, 'count-sheet-tick-all')
  await tickAll.click()
  const aAfterUntick = await rowA.locator('button[role="checkbox"]').getAttribute('aria-checked')
  const bAfterUntick = await rowB.locator('button[role="checkbox"]').getAttribute('aria-checked')
  check('clicking "Untick all" unticks only what is shown (A and B both off)', aAfterUntick === 'false' && bAfterUntick === 'false', { aAfterUntick, bAfterUntick })

  // ── Task 2: a direct "blank sheet for this category" download. Clear the search first: the category
  // itself (not this run's two fixtures alone) must have more than a few items for the button to show. ──
  await dialog.locator('input[aria-label="Find an item"]').fill('')
  const downloadBtn = dialog.locator('[data-download-category]')
  check('a category tab offers "Download a blank sheet" when it has more than a few items', await visible(downloadBtn))
  const [dl] = await Promise.all([page.waitForEvent('download'), downloadBtn.click()])
  check('clicking it downloads an xlsx without ticking anything first', /^Opening stock count sheet \d{4}-\d{2}-\d{2}\.xlsx$/.test(dl.suggestedFilename()), dl.suggestedFilename())

  // ── Final review, Important 1: the download button's "more than a few items" threshold must count every
  // item in the category, not just the ones "Only items bought before" lets through — re-check it (its
  // default, unchecked above for the ZZTEST fixtures) to expose the bug: "Packing Material" has 4 items
  // today and only 1 ever bought, so the old, bought-only count (1) hid the button while the fixed,
  // category-wide count (4) shows it. ──
  await dialog.locator('input[aria-label="Find an item"]').fill('')
  await dialog.locator('[data-bought-only]').check()
  await dialog.locator('[data-pick-category="Packing Material"]').click()
  check(
    'the download button counts every item in the category, not only the ones "Only items bought before" lets through',
    await visible(dialog.locator('[data-download-category]')),
  )
  await dialog.locator('[data-pick-category="All"]').click()
  await dialog.locator('[data-bought-only]').uncheck() // back off, for the ZZTEST fixtures still to come

  // ── Final review, Important 2: a failed download says so — it never fails silently. ──
  await page.route('**/inventory/opening-stock/count-sheet?*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'ZZTEST forced failure' }) }))
  await dialog.locator('[data-download-category]').click()
  check('a failed download says so, in words, next to the button', await visible(dialog.getByText(/ZZTEST forced failure/)))
  await page.unroute('**/inventory/opening-stock/count-sheet?*')

  // Narrow the search to just item A: with only one eligible item left, the "Tick all" button hides.
  await dialog.locator('input[aria-label="Find an item"]').fill(itemA.body?.data?.code ?? '')
  check('searching to one item hides the button when nothing else is left to tick', !(await tickAll.first().isVisible().catch(() => false)))

  // ── Task 3: Ctrl+S saves the wizard. Add item A as a row, fill it in, reach Review, then Ctrl+S. ──
  await rowA.locator('button[role="checkbox"]').click()
  await page.locator('[data-add-picked]').click()
  await dialog.first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
  await page.locator('[data-cell="0:qty"]').fill('5')
  await page.locator('[data-cell="0:rate"]').fill('1')
  await page.getByRole('button', { name: /Review stock/ }).click()
  await visible(page.getByRole('button', { name: /Confirm and save/ }))
  await page.keyboard.press('Control+s')
  check('Ctrl+S confirms and saves, the same as clicking "Confirm and save"', await visible(page.locator('[aria-label="Done"]'), 20_000))

  await page.context().close()
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
} finally {
  await browser.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  await db.end()
  await exit(fail ? 1 : 0)
}
