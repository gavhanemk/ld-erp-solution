// Whose material an order is made from (31 Dec 2026, the owner: "Allow three options: 1. Customer's Material 2. Our
// Material 3. Mixed Material … allow users to specify which materials are supplied by the customer and which are
// supplied by us"). In a browser, on the DEMO only (E2E_WEB, E2E_API, lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD.
//
//   · A draft sales order opened in the SO form: Order type offers Our material, Customer's material and Mixed. Mixed
//     bills our material (the choice is fixed), and a markup box appears. Saved with 10%: the order is job work, Mixed,
//     billed separately at cost + 10%.
//   · The order's view says Mixed material, ours billed at cost + 10%.
//   · Its MO's Materials tab: the fabric is the customer's, the buttons ours. Switching the buttons to the customer's is
//     saved on the order (it stays after the page is opened again), and switching back leaves nothing saved.
// Everything it makes is deleted after. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const STYLE = 'LD-SH-2601'
const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`) }
const token = await adminLogin(db)
const A = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const must = (r, what) => {
  if (r.status >= 300) throw new Error(`${what}: ${r.status} ${r.body?.message ?? JSON.stringify(r.body)}`)
  return r.body?.data ?? r.body
}

const style = (await q(`SELECT id, "sizeGroupId" FROM styles WHERE code = $1`, [STYLE]))[0]
if (!style) { console.log(`Style ${STYLE} is not in the demo database.`); await exit(2) }
const size = (await q(`SELECT id FROM sizes WHERE "sizeGroupId" = $1 ORDER BY sequence LIMIT 1`, [style.sizeGroupId]))[0]
const [fabric, button] = await Promise.all(['FAB-COT-001', 'BTN-PLY-001'].map(async (code) => (await q(`SELECT id FROM items WHERE code = $1`, [code]))[0]))
// Job work is booked under the house brand: the one marked default, else the oldest of our own.
const brand = (await q(`SELECT id FROM brands WHERE "isActive" AND type::text <> 'CUSTOM' ORDER BY "isDefault" DESC, "createdAt" LIMIT 1`))[0]
// A customer who has sent us nothing, so only the order decides whose its materials are.
const customer = (await q(`SELECT id, name FROM customers c WHERE "isActive" AND NOT "isBlacklisted" AND NOT EXISTS (SELECT 1 FROM customer_grn g WHERE g."customerId" = c.id) ORDER BY code LIMIT 1`))[0]
const stamp = Date.now().toString(36).toUpperCase()
const COLOUR = `ZZ MS ${stamp}`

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
const shot = async (name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const onScreen = async (loc) => {
  const n = await loc.count()
  for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i)
  return loc.first()
}
const textOf = async (loc) => ((await (await onScreen(loc)).innerText().catch(() => '')) || '').trim()
const until = async (fn, ms = 30_000) => {
  for (let t = 0; t < ms; t += 500) {
    if (await fn()) return true
    await page.waitForTimeout(500)
  }
  return false
}
const orderRow = async (id) => (await q(`SELECT "materialSource"::text AS source, "isJobWork" AS job, "ownMaterialBilling"::text AS billing, "ownMaterialMarkupPct"::float AS markup FROM sales_orders WHERE id = $1`, [id]))[0]
const swapsOf = async (id) => (await q(`SELECT "materialSwaps" AS s FROM manufacturing_orders WHERE id = $1`, [id]))[0]?.s ?? []
const actionsFor = async (soNumber, label) => {
  await page.goto(`${WEB}/sales/orders?q=${encodeURIComponent(soNumber)}`)
  const actions = page.locator('tbody tr').filter({ hasText: soNumber }).first().locator('[aria-label^="Actions"]')
  await actions.waitFor({ timeout: 120_000 })
  await actions.click()
  await page.getByRole('menuitem', { name: label }).click()
  return page.getByRole('dialog').last()
}

let itemId = null, bomId = null, soId = null, moId = null
try {
  // ── Setup: a colour of its own, its finished item and BOM (1.5 m fabric, 8 buttons a shirt), a draft order ──
  await q(`UPDATE styles SET colors = array_append(colors, $2) WHERE id = $1`, [style.id, COLOUR])
  itemId = `zzms${stamp.toLowerCase()}`
  const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'ld_erp' AND table_name = 'items' ORDER BY ordinal_position`)).map((r) => r.column_name)
  const over = { id: '$1', code: '$2', name: '$3', styleId: '$4', color: '$5', createdAt: 'now()', updatedAt: 'now()' }
  await q(`INSERT INTO items (${cols.map((c) => `"${c}"`).join(', ')}) SELECT ${cols.map((c) => over[c] ?? `"${c}"`).join(', ')} FROM items WHERE code = 'FG-SHRT-001'`, [itemId, `ZZ-FG-MS-${stamp}`, `Test shirt ${COLOUR}`, style.id, COLOUR])
  const bom = must(await A('POST', '/masters/bom', {
    styleId: style.id, color: COLOUR, version: `ZZ-MS-${stamp}`, notes: 'material-source browser check',
    lines: [
      { componentItemId: fabric.id, qtyPerUnit: 1.5, wastagePercent: 0, unitCost: 210 },
      { componentItemId: button.id, qtyPerUnit: 8, wastagePercent: 0, unitCost: 1 },
    ],
  }), 'BOM')
  bomId = bom.id
  must(await A('PATCH', `/masters/bom/${bomId}/approve`, {}), 'BOM approval')
  const so = must(await A('POST', '/sales/orders', { customerId: customer.id, brandId: brand.id, lines: [{ itemId, totalQty: 20, unitPrice: 300, sizes: [{ sizeId: size.id, qty: 20 }] }] }), 'sales order')
  soId = so.id
  check('an order saved without the choice reads as before', (await orderRow(soId)).source === null, await orderRow(soId))
  console.log(`setup: ${so.soNumber} (draft) for ${customer.name}, ${STYLE} ${COLOUR}`)

  // ── The SO form: three choices; Mixed bills ours, with a markup ──
  const form = await actionsFor(so.soNumber, 'Edit draft')
  const type = form.locator('#so-type')
  check('the SO form has Order type', await visible(type, 120_000))
  check('…reading Our material for this own order', (await textOf(type)).includes('Our material'), await textOf(type))
  await (await onScreen(type)).click()
  const options = await page.getByRole('option').allInnerTexts()
  check('…with three choices: our material, the customer’s, and mixed', ['Our material', 'Customer', 'Mixed'].every((w) => options.some((o) => o.includes(w))) && options.length === 3, options)
  await page.getByRole('option').filter({ hasText: 'Mixed' }).first().click()
  await page.waitForTimeout(400)
  const own = form.locator('#so-own-material')
  check('Mixed: our material is billed, and that is fixed', (await textOf(own)).includes('Billed separately') && (await (await onScreen(own)).isDisabled()), await textOf(own))
  const markup = form.locator('#so-markup')
  check('…with a markup box', await visible(markup, 5_000))
  await (await onScreen(markup)).fill('10')
  await shot('ms1-so-form-mixed')
  await form.getByRole('button', { name: /Save as draft/ }).click()
  const saved = await until(async () => {
    const r = await orderRow(soId)
    return r.source === 'MIXED' && r.markup === 10
  }, 60_000)
  const row = await orderRow(soId)
  check('saved: Mixed, job work, our material billed separately at cost + 10%', saved && row.job && row.billing === 'BILLED', row)

  // ── The order's view ──
  must(await A('POST', `/sales/orders/${soId}/confirm`, { creditReleaseReason: 'material-source browser check' }), 'confirm')
  const view = await actionsFor(so.soNumber, 'View order')
  const badge = view.locator('[data-so-source]')
  check('the order’s view says Mixed material', await visible(badge, 60_000) && (await textOf(badge)) === 'Mixed material' && (await badge.first().getAttribute('data-so-source')) === 'MIXED', await textOf(badge))
  check('…and ours billed at cost + 10%', await visible(view.getByText('Ours billed separately at cost + 10%'), 10_000))
  await shot('ms2-so-view')

  // ── Its MO: whose each material is, switched and saved ──
  const soLine = (await q(`SELECT id FROM sales_order_lines WHERE "soId" = $1`, [soId]))[0]
  const mo = must(await A('POST', '/production/orders', { soId, release: true, lines: [{ soLineId: soLine.id, sizes: [{ sizeId: size.id, qty: 20 }] }] }), 'MO')
  moId = mo.id
  check('the MO takes Mixed from the order', (await q(`SELECT "materialSource"::text AS s FROM manufacturing_orders WHERE id = $1`, [moId]))[0].s === 'MIXED')
  const openMaterials = async () => {
    await page.goto(`${WEB}/production/orders?open=${moId}`)
    const matTab = page.locator('[role="tab"][data-tab="materials"]')
    await matTab.waitFor({ timeout: 120_000 })
    if ((await matTab.getAttribute('aria-selected')) !== 'true') await matTab.click()
  }
  await openMaterials()
  const fabricOwner = page.locator('[data-flip-owner="FAB-COT-001"]')
  const buttonOwner = page.locator('[data-flip-owner="BTN-PLY-001"]')
  check('Materials tab: the fabric is the customer’s', await visible(fabricOwner, 60_000) && (await textOf(fabricOwner)).startsWith(`${customer.name}'s`), await textOf(fabricOwner))
  check('…the buttons ours', (await textOf(buttonOwner)).startsWith('Ours'), await textOf(buttonOwner))
  check('…the order says Mixed material', (await textOf(page.locator('[data-mo-source]'))) === 'Mixed material', await textOf(page.locator('[data-mo-source]')))
  await shot('ms3-mo-materials')
  await (await onScreen(buttonOwner)).click()
  const switched = await until(async () => (await textOf(buttonOwner)).startsWith(`${customer.name}'s`), 30_000)
  check('the buttons switched to the customer’s', switched, await textOf(buttonOwner))
  check('…saved on the order', await until(async () => (await swapsOf(moId)).length === 1, 10_000), await swapsOf(moId))
  await openMaterials()
  check('…and still the customer’s when the order is opened again', await until(async () => (await textOf(buttonOwner)).startsWith(`${customer.name}'s`), 60_000), await textOf(buttonOwner))
  await (await onScreen(buttonOwner)).click()
  check('switched back to ours', await until(async () => (await textOf(buttonOwner)).startsWith('Ours'), 30_000), await textOf(buttonOwner))
  check('…nothing left saved', await until(async () => (await swapsOf(moId)).length === 0, 10_000), await swapsOf(moId))
  await shot('ms4-mo-back')
  check('no errors on the page', errors.length === 0, errors)
} catch (e) {
  check(`ran to the end (${e.message})`, false)
  await shot('ms-failed')
} finally {
  await browser.close()
  // ── Cleanup: the MO, the order, the BOM, the item, the colour ──
  try {
    if (moId) {
      const closed = await A('POST', `/production/orders/${moId}/close`, { reason: 'material-source browser check: cleaning up' })
      const gone = closed.status < 300 ? await A('DELETE', `/production/orders/${moId}?mode=permanent`) : closed
      if (gone.status >= 300) {
        await q(`DELETE FROM job_cards WHERE "moId" = $1`, [moId])
        await q(`DELETE FROM material_requisitions WHERE "moId" = $1`, [moId])
        await q(`DELETE FROM manufacturing_orders WHERE id = $1`, [moId])
      }
    }
    if (soId) {
      for (const m of await q(`SELECT id FROM manufacturing_orders WHERE "soId" = $1`, [soId])) await q(`DELETE FROM manufacturing_orders WHERE id = $1`, [m.id])
      await q(`DELETE FROM stock_reservations WHERE "soId" = $1`, [soId])
      await q(`DELETE FROM sales_orders WHERE id = $1`, [soId])
    }
    if (bomId) await q(`DELETE FROM bom WHERE id = $1`, [bomId])
    if (itemId) await q(`DELETE FROM items WHERE id = $1`, [itemId])
    await q(`UPDATE styles SET colors = array_remove(colors, $2) WHERE id = $1`, [style.id, COLOUR])
  } catch (e) {
    check('cleanup', false, e.message)
  }
  const left = await q(
    `SELECT (SELECT count(*) FROM bom WHERE id = $1)::int AS boms, (SELECT count(*) FROM items WHERE id = $2)::int AS items, (SELECT count(*) FROM sales_orders WHERE id = $3)::int AS sos`,
    [bomId ?? '', itemId ?? '', soId ?? ''],
  )
  check('nothing left behind', left[0].boms + left[0].items + left[0].sos === 0, left[0])
  await db.end()
  console.log(`${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
