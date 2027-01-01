// The BOM's job worker and job work charge pre-filled on the sales order and the MO, both editable, and Save as draft
// saving straight away with no preview (31 Dec 2026, the owner). In a browser, on the DEMO only (E2E_WEB, E2E_API,
// lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD.
//
// Two garments get, for the run, a finished item and an approved BOM whose job work is one row on the generic "Job
// Work" process to one demo job worker at ₹80 a piece — as the owner's own BOM has it: LD-SH-2605 Indigo, whose style
// has a routing (RT-SH-WASH, which has no Job Work stage), and LD-SH-2604 Grey Stripe, whose style has none.
//   · Indigo, an order naming no job worker: the New MO form starts at Complete outsource with the BOM's job worker and
//     ₹80, and says why. Not saved.
//   · Indigo, a draft order opened in the SO form: its line shows the BOM's job worker and ₹80, marked as from the BOM.
//     Changed to a second job worker at ₹95, Save as draft saves it straight away, with no preview.
//   · That order confirmed: its New MO form starts from the order line (second job worker, ₹95), and says so. Save as
//     draft saves the MO straight away, with no preview, as a complete outsource to that job worker at ₹95.
//   · Grey Stripe (no routing), an order naming the second job worker at ₹95: the New MO form sends the BOM's Job Work
//     out to them at ₹95. Not saved.
// Everything it makes is deleted after; the suppliers' Job worker ticks are put back. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const ROUTED = { style: 'LD-SH-2605', colour: 'Indigo' }
const UNROUTED = { style: 'LD-SH-2604', colour: 'Grey Stripe' }
const FABRIC = 'FAB-COT-001'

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

for (const g of [ROUTED, UNROUTED]) {
  g.row = (await q(`SELECT id, "sizeGroupId" FROM styles WHERE code = $1`, [g.style]))[0]
  if (!g.row) { console.log(`Style ${g.style} is not in the demo database.`); await exit(2) }
  if ((await q(`SELECT 1 FROM bom WHERE "styleId" = $1 AND (color = $2 OR $2 = ANY(colors))`, [g.row.id, g.colour])).length || (await q(`SELECT 1 FROM items WHERE "styleId" = $1 AND color = $2`, [g.row.id, g.colour])).length) {
    console.log(`${g.style} ${g.colour} already has a BOM or a finished item; this check makes its own. Reset the demo first.`)
    await exit(2)
  }
  g.size = (await q(`SELECT id FROM sizes WHERE "sizeGroupId" = $1 ORDER BY sequence LIMIT 1`, [g.row.sizeGroupId]))[0]
}
if (!(await q(`SELECT 1 FROM routings WHERE "styleId" = $1 AND "isActive"`, [ROUTED.row.id])).length || (await q(`SELECT 1 FROM routings WHERE "styleId" = $1`, [UNROUTED.row.id])).length) {
  console.log(`This check needs ${ROUTED.style} with a routing and ${UNROUTED.style} with none.`)
  await exit(2)
}
const jobWorkProcess = (await q(`SELECT id FROM operations WHERE code = 'OP-JW'`))[0]
const fabric = (await q(`SELECT id FROM items WHERE code = $1`, [FABRIC]))[0]
const customer = (await q(`SELECT id FROM customers WHERE "isActive" ORDER BY code LIMIT 1`))[0]
// The demo's own suppliers, their state set: not one added by hand while testing. Put back at the end.
const [w1, w2] = await q(`SELECT id, name, "isJobWorker" FROM suppliers WHERE "isActive" AND state IS NOT NULL ORDER BY code LIMIT 2`)
await q(`UPDATE suppliers SET "isJobWorker" = true WHERE id = ANY($1::text[])`, [[w1.id, w2.id]])
const stamp = Date.now().toString(36).toUpperCase()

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
const shotOf = async (name, locator) => SHOTS && (await locator.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => {}))
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const onScreen = async (loc) => {
  const n = await loc.count()
  for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i)
  return loc.first()
}
const textOf = async (loc) => ((await (await onScreen(loc)).innerText().catch(() => '')) || '').trim()
const valueOf = async (loc) => (await (await onScreen(loc)).inputValue().catch(() => '')) || ''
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
/** Waits up to `ms` for `fn` to come true. */
const until = async (fn, ms = 30_000) => {
  for (let t = 0; t < ms; t += 500) {
    if (await fn()) return true
    await page.waitForTimeout(500)
  }
  return false
}
const previewOpen = async () => (await page.getByText(/^Preview ·/).count()) > 0
const lineOf = async (soId) => (await q(`SELECT "jobWorkerId", "jobWorkRate"::float AS rate FROM sales_order_lines WHERE "soId" = $1`, [soId]))[0]
const moOf = async (soId) => (await q(`SELECT id, "makeMode"::text AS mode, "outsourceJobWorkerId" AS worker, "outsourceRate"::float AS rate FROM manufacturing_orders WHERE "soId" = $1 AND "deletedAt" IS NULL ORDER BY "createdAt" DESC LIMIT 1`, [soId]))[0]
/** The New MO form for a sales order, How it's made read once the BOM's plan is in. */
const openNewMo = async (soId) => {
  await page.goto(`${WEB}/production/orders?make=${soId}`)
  const howMade = page.getByRole('radiogroup', { name: "How it's made" })
  await howMade.waitFor({ timeout: 120_000 })
  const complete = howMade.getByRole('radio', { name: 'Complete outsource' })
  const preset = await until(async () => (await complete.getAttribute('aria-checked').catch(() => null)) === 'true', 20_000)
  return { howMade, preset }
}

const soIds = []
try {
  // ── Setup: each colour's finished item (a copy of the FG template) and its BOM; the sales orders ──
  const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'ld_erp' AND table_name = 'items' ORDER BY ordinal_position`)).map((r) => r.column_name)
  const over = { id: '$1', code: '$2', name: '$3', styleId: '$4', color: '$5', createdAt: 'now()', updatedAt: 'now()' }
  for (const [i, g] of [ROUTED, UNROUTED].entries()) {
    g.itemId = `zzsj${i}${stamp.toLowerCase()}`
    await q(`INSERT INTO items (${cols.map((c) => `"${c}"`).join(', ')}) SELECT ${cols.map((c) => over[c] ?? `"${c}"`).join(', ')} FROM items WHERE code = 'FG-SHRT-001'`, [g.itemId, `ZZ-FG-SJ${i}-${stamp}`, `Test shirt ${g.colour}`, g.row.id, g.colour])
    const bom = must(await A('POST', '/masters/bom', {
      styleId: g.row.id, color: g.colour, version: `ZZ-SJ-${stamp}`, notes: 'so-job-work browser check',
      lines: [{ componentItemId: fabric.id, qtyPerUnit: 1.6, wastagePercent: 0, unitCost: 210 }],
      costLines: [{ kind: 'JOB_WORK', name: 'Job Work', basis: 'PER_PIECE', value: 80, operationId: jobWorkProcess.id, supplierId: w1.id }],
    }), 'BOM')
    g.bomId = bom.id
    must(await A('PATCH', `/masters/bom/${g.bomId}/approve`, {}), 'BOM approval')
  }
  const newOrder = async (g, extra = {}) => {
    const so = must(await A('POST', '/sales/orders', { customerId: customer.id, lines: [{ itemId: g.itemId, totalQty: 20, unitPrice: 300, sizes: [{ sizeId: g.size.id, qty: 20 }], ...extra }] }), 'sales order')
    soIds.push(so.id)
    return so
  }
  const confirm = async (so) => must(await A('POST', `/sales/orders/${so.id}/confirm`, { creditReleaseReason: 'so-job-work browser check' }), 'confirm')
  const first = await newOrder(ROUTED)
  await confirm(first)
  const draft = await newOrder(ROUTED)
  console.log(`setup: ${first.soNumber} (confirmed) and ${draft.soNumber} (draft) for ${ROUTED.style} ${ROUTED.colour}; BOMs with Job Work to ${w1.name} at ₹80`)

  // ── The MO from an order that names no job worker: from the BOM, the whole garment at its job worker ──
  let mo = await openNewMo(first.id)
  check('an order with no job worker: the New MO form starts at Complete outsource, from the BOM', mo.preset)
  check('…with the BOM’s job worker', (await textOf(page.locator('[aria-label="Job worker for the complete outsource"]'))).includes(w1.name))
  check('…and its ₹80', Number(await valueOf(page.locator('[aria-label="Rate for one piece, complete outsource"]'))) === 80)
  check('…and says the BOM’s job work is no stage of the routing', await visible(page.getByText(/is no stage of the routing, so it is the whole garment at the job worker/)))
  await shotOf('sj1-mo-from-bom', page.locator('[data-how-made-field]'))

  // ── The draft in the SO form: the BOM's job worker and charge, then changed and saved as a draft ──
  await page.goto(`${WEB}/sales/orders?q=${encodeURIComponent(draft.soNumber)}`)
  const actions = page.locator('tbody tr').filter({ hasText: draft.soNumber }).first().locator('[aria-label^="Actions"]')
  await actions.waitFor({ timeout: 120_000 })
  await actions.click()
  await page.getByRole('menuitem', { name: 'Edit draft' }).click()
  const form = page.getByRole('dialog').last()
  const worker = form.getByRole('combobox', { name: 'Row 1 job worker' })
  const rate = form.locator('[aria-label="Row 1 job work rate"]')
  check('the SO line has a Job worker box', await visible(worker, 120_000))
  const filled = await until(async () => (await textOf(worker)).includes(w1.name), 30_000)
  check('…filled in with the BOM’s job worker', filled, await textOf(worker))
  check('…and the Job work ₹/pc with the BOM’s ₹80', await until(async () => Number(await valueOf(rate)) === 80, 10_000), await valueOf(rate))
  check('…marked as from the BOM', await visible(form.locator('[data-job-work-from-bom]')))
  await shotOf('sj2-so-line-from-bom', await onScreen(form.locator('[data-so-job-work]')))
  await pick(worker, w2.name)
  await (await onScreen(rate)).fill('95')
  await page.waitForTimeout(300)
  check('both can be changed on the order', (await textOf(worker)).includes(w2.name) && Number(await valueOf(rate)) === 95)
  check('…and are then no longer marked as from the BOM', (await form.locator('[data-job-work-from-bom]').count()) === 0)
  await shot('sj3-so-form-changed')
  await form.getByRole('button', { name: /Save as draft/ }).click()
  const savedSo = await until(async () => {
    const l = await lineOf(draft.id)
    return l?.jobWorkerId === w2.id && l?.rate === 95
  })
  check('Save as draft saves the order straight away, with the changed job worker and ₹95', savedSo, await lineOf(draft.id))
  check('…with no preview first', !(await previewOpen()))
  await shot('sj4-so-saved')

  // ── That order confirmed: its MO starts from the order line, and Save as draft saves it straight away ──
  must(await A('POST', `/sales/orders/${draft.id}/confirm`, { creditReleaseReason: 'so-job-work browser check' }), 'confirm')
  mo = await openNewMo(draft.id)
  check('the MO from that order starts at Complete outsource', mo.preset)
  check('…with the order line’s job worker, not the BOM’s', (await textOf(page.locator('[aria-label="Job worker for the complete outsource"]'))).includes(w2.name))
  check('…and its ₹95', Number(await valueOf(page.locator('[aria-label="Rate for one piece, complete outsource"]'))) === 95)
  check('…and says the sales order names them', await visible(page.locator('[data-from-order]')) && (await textOf(page.locator('[data-from-order]'))).includes(w2.name))
  await shotOf('sj5-mo-from-order', page.locator('[data-how-made-field]'))
  await page.getByRole('button', { name: /Save as draft/ }).first().click()
  const savedMo = await until(async () => !!(await moOf(draft.id)), 60_000)
  const row = savedMo ? await moOf(draft.id) : null
  check('Save as draft saves the MO straight away, with no preview first', savedMo && !(await previewOpen()), row)
  check('…as a complete outsource to that job worker at ₹95', row?.mode === 'COMPLETE_OUTSOURCE' && row?.worker === w2.id && row?.rate === 95, row)
  await page.waitForTimeout(1500)
  await shot('sj6-mo-saved')

  // ── A style with no routing: the BOM's Job Work goes out as a process, to the order's job worker at its charge ──
  const plain = await newOrder(UNROUTED, { jobWorkerId: w2.id, jobWorkRate: 95 })
  await confirm(plain)
  await page.goto(`${WEB}/production/orders?make=${plain.id}`)
  const some = page.getByRole('radiogroup', { name: "How it's made" }).getByRole('radio', { name: 'Some processes outside' })
  check('no routing: the New MO form sends the BOM’s Job Work out as a process', await until(async () => (await some.getAttribute('aria-checked').catch(() => null)) === 'true', 120_000))
  const rowWorker = page.locator('[aria-label="Job worker for Job Work"]')
  check('…to the job worker the order names', await until(async () => (await textOf(rowWorker)).includes(w2.name), 10_000), await textOf(rowWorker))
  check('…at the order’s ₹95, its only process', Number(await valueOf(page.locator('[aria-label="Rate for one piece, Job Work"]'))) === 95, await valueOf(page.locator('[aria-label="Rate for one piece, Job Work"]')))
  await shotOf('sj7-mo-no-routing-from-order', page.locator('[data-how-made-field]'))
  check('no errors on the page', errors.length === 0, errors)
} catch (e) {
  check(`ran to the end (${e.message})`, false)
  await shot('sj-failed')
} finally {
  await browser.close()
  // ── Cleanup: the MO, the sales orders, the BOM, the item; the suppliers as they were ──
  try {
    for (const soId of soIds) {
      for (const m of await q(`SELECT id FROM manufacturing_orders WHERE "soId" = $1`, [soId])) {
        const closed = await A('POST', `/production/orders/${m.id}/close`, { reason: 'so-job-work browser check: cleaning up' })
        const gone = closed.status < 300 ? await A('DELETE', `/production/orders/${m.id}?mode=permanent`) : closed
        if (gone.status >= 300) {
          await q(`DELETE FROM job_cards WHERE "moId" = $1`, [m.id])
          await q(`DELETE FROM material_requisitions WHERE "moId" = $1`, [m.id])
          await q(`DELETE FROM manufacturing_orders WHERE id = $1`, [m.id])
        }
      }
      await q(`DELETE FROM stock_reservations WHERE "soId" = $1`, [soId])
      await q(`DELETE FROM sales_orders WHERE id = $1`, [soId])
    }
    for (const g of [ROUTED, UNROUTED]) {
      if (g.bomId) await q(`DELETE FROM bom WHERE id = $1`, [g.bomId])
      if (g.itemId) await q(`DELETE FROM items WHERE id = $1`, [g.itemId])
    }
  } catch (e) {
    check('cleanup', false, e.message)
  }
  for (const w of [w1, w2]) await q(`UPDATE suppliers SET "isJobWorker" = $2 WHERE id = $1`, [w.id, w.isJobWorker])
  const left = await q(
    `SELECT (SELECT count(*) FROM bom WHERE id = ANY($1::text[]))::int AS boms, (SELECT count(*) FROM items WHERE id = ANY($2::text[]))::int AS items, (SELECT count(*) FROM sales_orders WHERE id = ANY($3::text[]))::int AS sos`,
    [[ROUTED.bomId, UNROUTED.bomId].filter(Boolean), [ROUTED.itemId, UNROUTED.itemId].filter(Boolean), soIds],
  )
  check('nothing left behind', left[0].boms + left[0].items + left[0].sos === 0, left[0])
  await db.end()
  console.log(`${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
