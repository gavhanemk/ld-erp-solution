// Opening Stock: tick many items at once, a direct blank sheet for a category, and Ctrl+S
// (docs/superpowers/specs/2026-12-29-opening-stock-bulk-pick-design.md), in a browser, on the DEMO only
// (E2E_WEB, E2E_API, lderp_demo).
//
// Task 1: "Tick all" beside the picker's filters ticks every item the category/search/"bought before"
// filter currently shows, none of their colours or sizes; an item already ticked by hand keeps its own
// colours; the button becomes "Untick all N" and unticks only what is shown, leaving an item hidden by
// the filter (ticked before the filter narrowed) exactly as it was.
//
// Task 2: a category tab's "Blank sheet" button downloads every item of that category (or, on "All",
// every raw material), regardless of "Only items bought before" or the search box; it shows a busy state
// and an inline error, never failing silently, and the error clears on switching tabs.
//
// Task 3: Ctrl+S on the entry step reaches Review, the same as clicking "Review stock"; on Review, it
// saves when nothing is wrong, and does nothing but say so when a row still has a problem.
//
// Final review (29 Dec 2026): the download button's visibility and the "all on the sheet" exclusion from
// "Tick all" are proven against a category this run makes for itself, not real demo data, so the result
// never depends on what else has been bought or sold.
//
// Writes, for this run alone, via POST /masters/items and /masters/item-categories: three raw-material
// items under Buttons & Fasteners (one colourless, one with two colours, one named so it never matches
// this run's search term), and a fresh category with one never-bought item of its own. Nothing
// pre-existing is relied on, so another session's test data never changes this run's result. Everything
// made is deactivated, and the saved opening-stock entry reversed, when the run ends.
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
const hidden = (loc, timeout = 5_000) => loc.first().waitFor({ state: 'hidden', timeout }).then(() => true, () => false)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))

let savedId = null
const madeItemIds = []
let madeCategoryId = null

try {
  // ── Setup. ──
  const stamp = Date.now().toString(36).toUpperCase().slice(-6)
  const cat = (await db.query(`SELECT id FROM item_categories WHERE name = 'Buttons & Fasteners' AND "isActive" = true LIMIT 1`)).rows[0]
  const rawMaterialsMain = (await db.query(`SELECT id FROM item_categories WHERE name = 'Raw Materials' AND "parentId" IS NULL LIMIT 1`)).rows[0]
  const uom = (await db.query(`SELECT id FROM uom WHERE symbol = 'pcs' LIMIT 1`)).rows[0]
  const colourParam = (await db.query(`SELECT id FROM parameters WHERE name = 'Colour' LIMIT 1`)).rows[0]
  const [black, white] = (await db.query(`SELECT id, name FROM parameter_values WHERE "parameterId" = $1 AND name IN ('Black', 'White') AND "isActive" = true`, [colourParam.id])).rows

  const itemA = await call('POST', '/masters/items', { name: `ZZTEST Pick ${stamp}A`, type: 'RAW_MATERIAL', categoryId: cat.id, uomId: uom.id })
  check('setup: a plain item with no colour (A)', itemA.status === 201, itemA.body)
  if (itemA.body?.data?.id) madeItemIds.push(itemA.body.data.id)
  const itemB = await call('POST', '/masters/items', { name: `ZZTEST Pick ${stamp}B`, type: 'RAW_MATERIAL', categoryId: cat.id, uomId: uom.id, variantValues: { [colourParam.id]: [black.id, white.id] } })
  check('setup: an item with two colours (B: Black, White)', itemB.status === 201, itemB.body)
  if (itemB.body?.data?.id) madeItemIds.push(itemB.body.data.id)
  // Named so it never matches the search term A and B are found with below — proves "Untick all" (Task 1)
  // leaves a ticked item alone when the filter hides it.
  const itemOdd = await call('POST', '/masters/items', { name: `ZZTEST Odd ${stamp}`, type: 'RAW_MATERIAL', categoryId: cat.id, uomId: uom.id })
  check('setup: a third item, named so the others\' search never matches it (Odd)', itemOdd.status === 201, itemOdd.body)
  if (itemOdd.body?.data?.id) madeItemIds.push(itemOdd.body.data.id)

  // A category this run owns outright, with one item never bought — the real-data-free case for the
  // final review's Important 1 (the download button must count it despite "Only items bought before").
  const madeCat = await call('POST', '/masters/item-categories', { name: `ZZTEST Never Bought ${stamp}`, parentId: rawMaterialsMain.id })
  check('setup: a fresh category of this run\'s own', madeCat.status === 201, madeCat.body)
  madeCategoryId = madeCat.body?.data?.id ?? null
  const itemNeverBought = madeCategoryId ? await call('POST', '/masters/items', { name: `ZZTEST Never Bought ${stamp}`, type: 'RAW_MATERIAL', categoryId: madeCategoryId, uomId: uom.id }) : { status: 0 }
  check('setup: one never-bought item in it', itemNeverBought.status === 201, itemNeverBought.body)
  if (itemNeverBought.body?.data?.id) madeItemIds.push(itemNeverBought.body.data.id)

  // ── Open the wizard, straight to raw materials, and the Add-items picker. ──
  const page = await office()
  await page.goto(`${WEB}/inventory/opening-stock/new?type=RM`, { waitUntil: 'networkidle' })
  await page.locator('[data-add-items]').click()
  const dialog = page.locator('[data-count-picker]')
  check('the Add items to count window opens', await visible(dialog))
  await dialog.locator('[data-bought-only]').uncheck() // fresh ZZTEST items have no purchase history
  const findBox = dialog.locator('input[aria-label="Find an item"]')
  const rowA = dialog.locator(`[data-pick-item="${itemA.body?.data?.code ?? ''}"]`)
  const rowB = dialog.locator(`[data-pick-item="${itemB.body?.data?.code ?? ''}"]`)
  const rowOdd = dialog.locator(`[data-pick-item="${itemOdd.body?.data?.code ?? ''}"]`)

  // Tick Odd by hand before any search narrows it out of view, so "Untick all" (below) has something
  // hidden-but-ticked to leave alone.
  await rowOdd.locator('button[role="checkbox"]').click()
  check('Odd is ticked before the search narrows it out of view', (await rowOdd.locator('button[role="checkbox"]').getAttribute('aria-checked')) === 'true')

  await findBox.fill(`ZZTEST Pick ${stamp}`) // matches A and B; "Odd" is a different name and drops out of view

  const tickAll = dialog.locator('[data-tick-all]')
  check('a "Tick all" button appears beside the filters when more than one item is shown', await visible(tickAll))

  // Tick item B by hand first and pick only Black for it — A is left untouched, so "Tick all" has
  // something real to do, and B's own choice must survive it.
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

  await findBox.fill('')
  check('… and leaves an item hidden by the filter at the time (Odd) ticked', (await rowOdd.locator('button[role="checkbox"]').getAttribute('aria-checked')) === 'true')
  await rowOdd.locator('button[role="checkbox"]').click() // done proving the point: untick it, so Task 3's "Add" below is not affected by it
  check('Odd is now unticked again, for the rest of this run', (await rowOdd.locator('button[role="checkbox"]').getAttribute('aria-checked')) === 'false')

  // ── Task 2: a direct "blank sheet for this category" download — every item of the category, the whole
  // list on "All", regardless of the search box or "Only items bought before". ──
  await dialog.locator('[data-pick-category="Buttons & Fasteners"]').click()
  const downloadBtn = dialog.locator('[data-download-category]')
  check('a category tab offers a "Blank sheet" download, naming the category', await visible(downloadBtn), await downloadBtn.innerText().catch(() => ''))
  check('… naming the category itself in its label', (await downloadBtn.innerText()).includes('Buttons & Fasteners'))
  {
    const [req, dl] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('/inventory/opening-stock/count-sheet') && r.url().includes(`categoryIds=${cat.id}`)),
      page.waitForEvent('download'),
      downloadBtn.click(),
    ])
    check('clicking it on a category sends that category\'s id, and downloads an xlsx', /^Opening stock count sheet \d{4}-\d{2}-\d{2}\.xlsx$/.test(dl.suggestedFilename()), { url: req.url(), file: dl.suggestedFilename() })
  }

  await dialog.locator('[data-pick-category="All"]').click()
  check('on "All" the label says every item, not one category', (await downloadBtn.innerText()).includes('every item'))
  {
    const [req, dl] = await Promise.all([page.waitForRequest((r) => r.url().includes('/inventory/opening-stock/count-sheet')), page.waitForEvent('download'), downloadBtn.click()])
    check('… and the request carries no categoryIds at all', !req.url().includes('categoryIds='), req.url())
    check('… still downloads an xlsx', /^Opening stock count sheet \d{4}-\d{2}-\d{2}\.xlsx$/.test(dl.suggestedFilename()), dl.suggestedFilename())
  }

  // ── Final review, Important 1 (real-data-free): a category of items never bought still gets its "Blank
  // sheet" button, with "Only items bought before" at its default (checked) — the bug this fixes hid it
  // whenever a category had few or no ever-bought items, which is opening stock's ordinary case. ──
  await dialog.locator('[data-bought-only]').check()
  await dialog.locator(`[data-pick-category="ZZTEST Never Bought ${stamp}"]`).click()
  check(
    'a category of items never bought still offers its "Blank sheet", with "Only items bought before" checked',
    await visible(downloadBtn),
  )

  // ── Final review, Important 2: a failed download says so, in words, next to the button — never silently. ──
  await page.route('**/inventory/opening-stock/count-sheet*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'ZZTEST forced failure' }) }))
  await downloadBtn.click()
  check('a failed download says so, in words, next to the button', await visible(dialog.getByText(/ZZTEST forced failure/)))
  await page.unroute('**/inventory/opening-stock/count-sheet*')

  // ── Final review, Minor (clearing the old error): switching tabs clears it — it never seems to be about
  // a category it was never about. ──
  await dialog.locator('[data-pick-category="All"]').click()
  check('switching category tabs clears the old error message', await hidden(dialog.getByText(/ZZTEST forced failure/)))

  // ── Final review, Minor (a friendly message on a real network failure, not "Failed to fetch"). ──
  await page.route('**/inventory/opening-stock/count-sheet*', (route) => route.abort('failed'))
  await downloadBtn.click()
  check('a real network failure says so in plain words, not "Failed to fetch"', await visible(dialog.getByText(/Could not reach the server/)))
  check('… and never shows the raw browser error text', !(await dialog.getByText(/Failed to fetch/).isVisible().catch(() => false)))
  await page.unroute('**/inventory/opening-stock/count-sheet*')
  await dialog.locator('[data-pick-category="All"]').click() // clears the error, back to a clean All tab

  await dialog.locator('[data-bought-only]').uncheck() // back off, for the ZZTEST fixtures still to come
  await findBox.fill(`ZZTEST Pick ${stamp}`)

  // Narrow the search to just item A: with only one eligible item left, the "Tick all" button hides.
  await findBox.fill(itemA.body?.data?.code ?? '')
  check('searching to one item hides the button when nothing else is left to tick', !(await tickAll.first().isVisible().catch(() => false)))
  await findBox.fill(`ZZTEST Pick ${stamp}`)

  // ── Task 3: add A (no colour) and B (both colours) — 3 rows (A, B/Black, B/White). ──
  await rowA.locator('button[role="checkbox"]').click()
  await rowB.locator('button[role="checkbox"]').click()
  await rowB.locator('[data-colour-picker]').click()
  await page.locator('[data-pick="Black"]').click()
  await page.locator('[data-pick="White"]').click()
  await page.keyboard.press('Escape')
  const bColoursText = await rowB.locator('[data-colour-picker]').innerText()
  check('B has both colours picked before adding', bColoursText.includes('All colours') || (bColoursText.includes('Black') && bColoursText.includes('White')), bColoursText)
  await page.locator('[data-add-picked]').click()
  await dialog.first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})

  // ── Final review, Minor (a "Tick all" that already excludes a fully-on-sheet item, not just "one item
  // shown"): reopen the picker on A and B — both now entirely on the sheet — and "Tick all" must stay
  // hidden even though two items are shown, not because only one is. ──
  await page.locator('[data-add-items]').click()
  check('the Add items window reopens', await visible(dialog))
  await dialog.locator('[data-bought-only]').uncheck()
  await findBox.fill(`ZZTEST Pick ${stamp}`)
  check('A now shows as all on the sheet', (await rowA.innerText()).includes('all on the sheet'))
  check('B now shows as all on the sheet too', (await rowB.innerText()).includes('all on the sheet'))
  check('"Tick all" stays hidden: both items shown are already fully on the sheet, not just one', !(await tickAll.first().isVisible().catch(() => false)))
  await page.getByRole('button', { name: 'Cancel', exact: true }).click() // FormFrame's footer renders outside [data-count-picker]
  await dialog.first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})

  // ── Final review, Important (I1 in the review): Ctrl+S on the entry step reaches Review, the same as
  // clicking "Review stock" — the spec asked for this, and the app's other two-step forms work this way. ──
  await page.locator('[data-cell="0:qty"]').fill('5')
  await page.locator('[data-cell="0:rate"]').fill('1')
  await page.locator('[data-cell="1:qty"]').fill('2')
  await page.locator('[data-cell="1:rate"]').fill('1')
  await page.locator('[data-cell="2:qty"]').fill('3')
  await page.locator('[data-cell="2:rate"]').fill('1')
  await page.keyboard.press('Control+s')
  const confirmBtn = page.getByRole('button', { name: /Confirm and save/ })
  check('Ctrl+S on the entry step reaches Review, the same as clicking "Review stock"', await visible(confirmBtn))
  check('"Confirm and save" is enabled once every row is right', await confirmBtn.first().getAttribute('disabled').then((v) => v === null))
  await page.waitForTimeout(1300) // Ctrl+S has a 1200ms repeat guard; the Review-step press above must clear it first
  const [saveRes] = await Promise.all([page.waitForResponse((r) => r.url().includes('/inventory/opening-stock/entry') && r.request().method() === 'POST'), page.keyboard.press('Control+s')])
  check('Ctrl+S confirms and saves, the same as clicking "Confirm and save"', await visible(page.locator('[aria-label="Done"]'), 20_000))
  savedId = (await saveRes.json().catch(() => null))?.data?.id ?? null

  await page.context().close()
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
} finally {
  // ── Take back everything this run made: the saved entry, then the items and category. ──
  if (savedId) {
    const asked = await call('POST', `/inventory/opening-stock/${savedId}/changes`, { kind: 'REVERSAL', reason: 'ZZTEST browser check done' })
    const approved = asked.body?.data?.id ? await call('POST', `/inventory/opening-stock/changes/${asked.body.data.id}/approve`, {}) : { status: 0 }
    check('clean-up: the saved entry is taken back', approved.status === 200, { asked: asked.body?.message, approved: approved.body?.message })
  }
  // B's two colours are variant items of their own (separate ids), not just B's parent — take those back too.
  const toDeactivate = madeItemIds.length ? (await db.query(`SELECT id FROM items WHERE id = ANY($1) OR "parentItemId" = ANY($1)`, [madeItemIds])).rows.map((r) => r.id) : []
  const deactivated = await Promise.all(toDeactivate.map((id) => call('PATCH', `/masters/items/${id}`, { isActive: false })))
  const catDeactivated = madeCategoryId ? await call('PATCH', `/masters/item-categories/${madeCategoryId}`, { isActive: false }) : { status: 0 }
  check('clean-up: every item this run made (and its colour variants) is deactivated', toDeactivate.length > 0 && deactivated.every((r) => r.status === 200), deactivated.map((r) => r.status))
  check('clean-up: the category this run made is deactivated', catDeactivated.status === 200, catDeactivated.body)
  await browser.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  await db.end()
  await exit(fail ? 1 : 0)
}
