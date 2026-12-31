// The manufacturing order form after the owner's three asks of 31 Dec 2026, in a browser, on the DEMO only
// (E2E_WEB, E2E_API, lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD. Needs the test data of
// tools/seed-demo-mo-form-data.ts (Finished Goods with Shirts under it).
//
//   1. Add item on a direct order's colour with no finished item: the form offers only Finished Goods categories,
//      starts at Shirts with the Style on it, and the Style stays whatever category is picked. Saved, the line shows
//      the new item. (The item it makes is deleted after.)
//   2. How it's made says where the stages come from — LD-SH-2605's own routing RT-SH-WASH — and Edit routing
//      opens that routing's own form over the order (closed without saving: no routing is changed).
//   3. The form's parts as steps over it, Basic Details in two groups, and a complete outsource's stages folded
//      under the job worker's block until shown.
// Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

// A style with no finished item yet, so Add item opens a new one. (On a style that has one, Add item opens that item
// to add the colour to it: LD-SH-2601 has FIN-002 on the demo, with its White and Sky Blue.)
const STYLE = 'LD-SH-2605'
const STYLE_NAME = 'Sterling Denim Shirt'
const COLOUR = 'Indigo'
const ROUTING = 'RT-SH-WASH'

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`) }
await adminLogin(db)

const style = (await q(`SELECT id FROM styles WHERE code = $1`, [STYLE]))[0]
if (!style) { console.log(`Style ${STYLE} is not in the demo database.`); await exit(2) }
if ((await q(`SELECT 1 FROM items WHERE "styleId" = $1`, [style.id])).length) {
  console.log(`${STYLE} already has a finished item; this check adds its own. Remove it first.`)
  await exit(2)
}
if (!(await q(`SELECT 1 FROM item_categories WHERE name = 'Shirts' AND "itemGroup" = 'FINISHED_GOODS'`)).length) {
  console.log('No Shirts under Finished Goods: run tools/seed-demo-mo-form-data.ts first.')
  await exit(2)
}
const routingBefore = (await q(`SELECT version, "updatedAt" FROM routings WHERE code = $1`, [ROUTING]))[0]
// The database's own clock, as its rows are stamped (UTC, no zone): read and sent back the same way, so the
// items this run makes are told apart from the ones there before.
const started = (await q(`SELECT (now() AT TIME ZONE 'UTC') AS t`))[0].t

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } })
await ctx.addInitScript((s) => {
  localStorage.setItem('access_token', s.accessToken)
  localStorage.setItem('refresh_token', s.refreshToken)
  localStorage.setItem('user', JSON.stringify(s.user))
  localStorage.setItem('theme', 'light')
}, session.data ?? session)
const page = await ctx.newPage()
page.on('dialog', (d) => d.accept().catch(() => {}))
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const shot = async (name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png` }))
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const onScreen = async (loc) => {
  const n = await loc.count()
  for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i)
  return loc.first()
}
const textOf = async (loc) => ((await (await onScreen(loc)).innerText().catch(() => '')) || '').trim()
const pick = async (where, search, option = search) => {
  const trigger = await onScreen(where)
  await trigger.scrollIntoViewIfNeeded().catch(() => {})
  await trigger.click({ timeout: 15_000 })
  await page.keyboard.type(search)
  await page.waitForTimeout(500)
  const opts = page.getByRole('option').filter({ hasText: option })
  await opts.first().waitFor({ timeout: 10_000 })
  await opts.first().click()
  await page.waitForTimeout(400)
}

let madeItems = []
try {
  await page.goto(`${WEB}/production/orders`)
  await page.getByRole('button', { name: /New MO/ }).first().click({ timeout: 120_000 })
  const form = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Manufacturing Order' }) }).last()
  await form.waitFor({ timeout: 60_000 })

  // 3. The steps and the two groups.
  const steps = form.locator('[data-mo-steps] button')
  await steps.first().waitFor({ timeout: 60_000 })
  const stepText = await steps.allInnerTexts()
  check('the form shows its three parts as steps', stepText.length === 3 && stepText[0].includes('Basic details') && stepText[1].includes('What to make') && stepText[2].includes("How it's made"), stepText)
  await form.getByRole('radio', { name: 'Direct (no sales order)' }).click()
  check('Made for is two choices that say what each means', await visible(form.getByText('For stock, samples or a customer, with no sales order')))
  check('Basic Details in two groups: Order, and Schedule & notes', await visible(form.getByRole('group', { name: 'Order' })) && await visible(form.getByRole('group', { name: 'Schedule & notes' })))

  // The style and its colour.
  await pick(form.getByRole('combobox', { name: 'Row 1 style' }), STYLE)
  await (await onScreen(form.locator('[aria-label^="Row 1 colours"]'))).click()
  // A style of one colour may have it ticked already: ticked once, not toggled off.
  const colourOption = page.getByRole('option').filter({ hasText: COLOUR }).first()
  await colourOption.waitFor({ timeout: 10_000 })
  if ((await colourOption.getAttribute('aria-selected')) !== 'true') await colourOption.click()
  await page.keyboard.press('Escape')
  const addItem = form.getByRole('button', { name: 'Add item' })
  check('the colour with no finished item offers Add item', await visible(addItem))

  // 2. Where the stages come from, and Edit routing.
  const source = form.locator('[data-route-source]')
  check(`How it’s made says the stages come from ${ROUTING}`, await visible(source) && (await textOf(source)).includes(`Stages from ${ROUTING}`), await textOf(source))
  check('…the style’s own routing in Masters → Routings', (await textOf(source)).includes(`${STYLE}'s own routing in Masters → Routings`), await textOf(source))
  const edit = form.locator('[data-edit-routing]')
  check('…with Edit routing beside it', await visible(edit) && (await textOf(edit)) === 'Edit routing', await textOf(edit))
  await shot('rd1-mo-form-direct')
  await edit.click()
  const routingForm = page.getByRole('dialog').filter({ hasText: 'Kaj Button' }).filter({ hasNot: page.locator('[data-mo-steps]') }).last()
  check(`Edit routing opens ${ROUTING}’s own form over the order, with its processes`, await visible(routingForm, 60_000))
  await shot('rd2-routing-over-mo')
  await (await onScreen(routingForm.getByRole('button', { name: 'Cancel' }))).click()
  await page.waitForTimeout(600)
  check('…and closes back to the order', await visible(form.locator('[data-route-source]')))

  // 3. A complete outsource: the job worker's stages folded under its block.
  await form.getByRole('radiogroup', { name: "How it's made" }).getByRole('radio', { name: 'Complete outsource' }).click()
  const block = form.locator('[data-route-table] [data-complete-block]')
  check('a complete outsource shows the job worker’s block, its stages named in order', await visible(block) && (await textOf(block)).includes('Cutting → Cutting QC'), await textOf(block))
  const cutting = form.locator('[data-route-table] tr[data-stage="Cutting"]')
  check('…folded until shown', !(await cutting.isVisible()))
  await block.getByRole('button', { name: /Show the \d+ stages/ }).click()
  check('…and Show the stages opens them', await cutting.isVisible())
  check('…its missing rate said as what to do', await visible(form.getByText("Type the job worker's ₹ per piece above: the job work total leaves it out until then.")))
  await shot('rd3-complete-outsource')

  // 1. Add item: Finished Goods only, the Style always on the form.
  await addItem.first().click()
  const itemForm = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'New Item' }) }).last()
  await itemForm.waitFor({ timeout: 60_000 })
  const category = itemForm.getByRole('combobox', { name: /^Category/ })
  await category.waitFor({ timeout: 30_000 })
  check('Add item starts under Finished Goods', (await textOf(category)).includes('Finished Goods'), await textOf(category))
  check('…in Shirts, found from the style', (await textOf(itemForm.getByRole('combobox', { name: /^Sub Category/ }))).includes('Shirts'))
  const styleBox = itemForm.getByRole('combobox', { name: /^Style/ })
  check('…with the Style on it', await visible(styleBox) && (await textOf(styleBox)).includes(STYLE_NAME), await textOf(styleBox))
  await category.click()
  await page.waitForTimeout(500)
  // The empty "Select..." choice aside, every option a Finished Goods category.
  const options = (await page.getByRole('option').allInnerTexts()).map((t) => t.trim()).filter((t) => t && !/^Select/.test(t))
  check('…the Category offers the Finished Goods categories only', options.length > 0 && options.every((t) => t.includes('Finished Goods')) && !options.some((t) => /Fabric|Thread|Buttons/.test(t)), options)
  await page.getByRole('option').filter({ hasText: 'Finished Goods' }).first().click()
  await page.waitForTimeout(500)
  check('picking the category again keeps the Style on the form', await styleBox.isVisible())
  check('…and its Colours, this one ticked', await visible(itemForm.getByText("THE STYLE'S COLOURS").or(itemForm.getByText("The style's colours"))))
  await shot('rd4-add-item')
  // Should an item look like this one, the form's own warning is answered "Create new anyway".
  const anyway = itemForm.getByRole('button', { name: 'Create new anyway' })
  if (await visible(anyway, 3000)) await anyway.first().click()
  await (await onScreen(itemForm.getByRole('button', { name: /Save item|Save/ }))).click()
  const confirmSave = page.getByRole('button', { name: /Save anyway|Confirm|Create new anyway/ })
  if (await visible(confirmSave, 3000)) await (await onScreen(confirmSave)).click()
  check('saved, the item form closes', await itemForm.waitFor({ state: 'detached', timeout: 60_000 }).then(() => true, () => false))
  madeItems = await q(`SELECT id, code, type::text AS type, "parentItemId", color FROM items WHERE "styleId" = $1 AND "createdAt" >= $2 ORDER BY "createdAt"`, [style.id, started])
  check('…a finished good for the style, its colour a variant', madeItems.length > 0 && madeItems.every((i) => i.type === 'FINISHED_GOOD') && madeItems.some((i) => i.color === COLOUR), madeItems)
  const variant = madeItems.find((i) => i.color === COLOUR && i.parentItemId) ?? madeItems.find((i) => i.color === COLOUR)
  check('…and the order’s line shows it', !!variant && await visible(form.getByText(variant.code)), variant)
  check('no page errors', errors.length === 0, errors)
  await shot('rd5-item-on-line')
} catch (e) {
  check('the run finished', false, e.message)
  await shot('rd-failed').catch(() => {})
} finally {
  // The items it made, children first; the routing was never saved.
  const ids = (await q(`SELECT id FROM items WHERE "styleId" = $1 AND "createdAt" >= $2`, [style.id, started])).map((r) => r.id)
  if (ids.length) {
    await q(`DELETE FROM items WHERE id = ANY($1::text[]) AND "parentItemId" IS NOT NULL`, [ids])
    await q(`DELETE FROM items WHERE id = ANY($1::text[])`, [ids])
  }
  const routingAfter = (await q(`SELECT version, "updatedAt" FROM routings WHERE code = $1`, [ROUTING]))[0]
  check(`${ROUTING} is as it was`, routingAfter.version === routingBefore.version && routingAfter.updatedAt.getTime() === routingBefore.updatedAt.getTime())
  check('the item it made is gone again', !(await q(`SELECT 1 FROM items WHERE "styleId" = $1 AND "createdAt" >= $2`, [style.id, started])).length)
  await browser.close()
  await db.end()
  console.log(`DONE: ${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
