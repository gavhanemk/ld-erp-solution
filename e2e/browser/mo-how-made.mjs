// Part 2 of Job Work (docs/superpowers/plans/2026-12-30-job-work-part2-how-made.md) in a browser, on the DEMO only
// (E2E_WEB, E2E_API, lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD.
//
// LD-SH-2605 Indigo gets, for the run, a finished item and an approved BOM costed as a Complete outsource to one
// demo supplier (marked Job worker) at ₹120 a piece, and a confirmed sales order for 20 pieces.
//   · The sales order's Job Work Out, with no MO yet, opens the New MO form for it: How it's made starts at Complete
//     outsource, with the BOM's job worker and rate. Saved, the MO opens on its Job work tab: one Complete outsource
//     row, that job worker, not sent yet.
//   · Its stages loaded from RT-SH-WASH: every production stage goes out to that job worker; Final QC and Packing stay.
//   · Released, Stage settings shows each outside stage's job worker; one changed to a second job worker makes the
//     order Some processes outside, and its Job work tab then has a row per stage.
//   · The sales order's Job Work Out, with one MO, opens that MO on its Job work tab.
//   · Customer's material, not "Job work", on an order made from the customer's fabric (sales order type).
// Everything it makes is deleted after; the two suppliers' Job worker ticks are put back. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const STYLE = 'LD-SH-2605'
const COLOUR = 'Indigo'
const FABRIC = 'FAB-DEN-001'
const ROUTING = 'RT-SH-WASH'
const STAYS = ['Final QC', 'Packing']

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
if ((await q(`SELECT 1 FROM bom WHERE "styleId" = $1 AND color = $2`, [style.id, COLOUR])).length || (await q(`SELECT 1 FROM items WHERE "styleId" = $1 AND color = $2`, [style.id, COLOUR])).length) {
  console.log(`${STYLE} ${COLOUR} already has a BOM or a finished item; this check makes its own. Reset the demo first.`)
  await exit(2)
}
const routing = (await q(`SELECT id FROM routings WHERE code = $1`, [ROUTING]))[0]
const fabric = (await q(`SELECT id FROM items WHERE code = $1`, [FABRIC]))[0]
const size = (await q(`SELECT id FROM sizes WHERE "sizeGroupId" = $1 ORDER BY sequence LIMIT 1`, [style.sizeGroupId]))[0]
const customer = (await q(`SELECT id FROM customers WHERE "isActive" ORDER BY code LIMIT 1`))[0]
// The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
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
/** One part of a window that scrolls inside itself, whole. */
const shotOf = async (name, locator) => SHOTS && (await locator.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => {}))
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
const steps = (moId) => q(`SELECT s.name, s.execution::text AS execution, s."jobWorkerId" FROM mo_steps s WHERE s."moId" = $1 ORDER BY s.sequence`, [moId])
const moRow = async (moId) => (await q(`SELECT "makeMode"::text AS mode, "outsourceJobWorkerId" AS worker, "outsourceRate"::float AS rate, status::text AS status FROM manufacturing_orders WHERE id = $1`, [moId]))[0]
/** Opens a sales order's window from its list. */
const openSo = async (soNumber) => {
  await page.goto(`${WEB}/sales/orders?q=${encodeURIComponent(soNumber)}`)
  const actions = page.locator('tbody tr').filter({ hasText: soNumber }).first().locator('[aria-label^="Actions"]')
  await actions.waitFor({ timeout: 120_000 })
  await actions.click()
  await page.getByRole('menuitem', { name: 'View order' }).click()
  return page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: soNumber }) }).last()
}

let itemId = null, bomId = null, soId = null, moId = null
try {
  // ── Setup: the colour's finished item (a copy of the FG template), its BOM, a confirmed sales order ──
  itemId = `zzhm${stamp.toLowerCase()}`
  const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'ld_erp' AND table_name = 'items' ORDER BY ordinal_position`)).map((r) => r.column_name)
  const over = { id: '$1', code: '$2', name: '$3', styleId: '$4', color: '$5', createdAt: 'now()', updatedAt: 'now()' }
  await q(`INSERT INTO items (${cols.map((c) => `"${c}"`).join(', ')}) SELECT ${cols.map((c) => over[c] ?? `"${c}"`).join(', ')} FROM items WHERE code = 'FG-SHRT-001'`, [itemId, `ZZ-FG-HM-${stamp}`, `Test denim shirt ${COLOUR}`, style.id, COLOUR])
  const bom = must(await A('POST', '/masters/bom', {
    styleId: style.id, color: COLOUR, version: `ZZ-HM-${stamp}`, notes: 'mo-how-made browser check',
    lines: [{ componentItemId: fabric.id, qtyPerUnit: 1.6, wastagePercent: 0, unitCost: 210 }],
    costLines: [{ kind: 'JOB_WORK', name: 'Complete outsource', basis: 'PER_PIECE', value: 120, completeOutsource: true, supplierId: w1.id }],
  }), 'BOM')
  bomId = bom.id
  must(await A('PATCH', `/masters/bom/${bomId}/approve`, {}), 'BOM approval')
  const so = must(await A('POST', '/sales/orders', { customerId: customer.id, lines: [{ itemId, totalQty: 20, unitPrice: 300, sizes: [{ sizeId: size.id, qty: 20 }] }] }), 'sales order')
  soId = so.id
  must(await A('POST', `/sales/orders/${soId}/confirm`, { creditReleaseReason: 'mo-how-made browser check' }), 'confirm')
  console.log(`setup: ${so.soNumber}, BOM ${bom.version} (Complete outsource to ${w1.name} at ₹120)`)

  // ── The sales order with no MO: Job Work Out makes it, How it's made from the BOM ──
  let sd = await openSo(so.soNumber)
  const jwo = sd.getByRole('link', { name: 'Job Work Out' })
  check('the sales order has Job Work Out beside Plan production', await visible(jwo))
  check('…with no MO yet, it opens the New MO form for this order', ((await jwo.getAttribute('href').catch(() => '')) ?? '').includes(`make=${soId}&jobWork=1`), await jwo.getAttribute('href').catch(() => ''))
  await shot('hm1-so-job-work-out')
  await jwo.click()
  const howMade = page.getByRole('radiogroup', { name: "How it's made" })
  check('the MO form asks How it’s made', await visible(howMade, 120_000))
  const complete = howMade.getByRole('radio', { name: 'Complete outsource' })
  let preset = false
  for (let i = 0; i < 30 && !preset; i++) {
    preset = (await complete.getAttribute('aria-checked').catch(() => null)) === 'true'
    if (!preset) await page.waitForTimeout(500)
  }
  check('…starting at Complete outsource, from the BOM', preset)
  const workerShown = await textOf(page.locator('[aria-label="Job worker for the complete outsource"]'))
  check('…with the BOM’s job worker', workerShown.includes(w1.name), workerShown)
  const rateShown = await (await onScreen(page.locator('[aria-label="Rate for one piece, complete outsource"]'))).inputValue().catch(() => '')
  check('…and its rate', Number(rateShown) === 120, rateShown)
  check('…and says what the BOM sends out', await visible(page.getByText(`The BOM sends it out whole to ${w1.name} at ₹120/pc.`)))
  // The route on the form (31 Dec 2026): the job worker's block, our Incoming QC, Final QC and Packing, with costs.
  const block = page.locator('[data-route-table] [data-complete-block]')
  check('the form shows the route: production at the job worker as one block', await visible(block) && (await block.innerText()).includes('Production at the job worker'), await block.innerText().catch(() => ''))
  check('…then our Incoming QC on receipt', await visible(page.locator('[data-route-table] [data-incoming-qc]')))
  const finalRow = page.locator('[data-route-table] tr[data-stage="Final QC"]')
  check('…Final QC and Packing on our floor', (await finalRow.getAttribute('data-where').catch(() => '')) === 'ours' && (await page.locator('[data-route-table] tr[data-stage="Packing"]').getAttribute('data-where').catch(() => '')) === 'ours')
  check('…and the cost for 20 pieces at ₹120', (await block.innerText().catch(() => '')).includes('2,400.00'), await block.innerText().catch(() => ''))
  await shot('hm2-mo-form-how-made')
  await shotOf('hm2a-how-made-complete', page.locator('[data-how-made-field]'))
  // Some processes outside: each stage can be sent out, with its own job worker and rate.
  await howMade.getByRole('radio', { name: 'Some processes outside' }).click()
  const stitchWhere = page.getByRole('group', { name: 'Where Stitching is done' })
  check('Some processes outside: each stage says where it is done', await visible(stitchWhere))
  await stitchWhere.getByRole('button', { name: 'Outside' }).click()
  check('…Stitching sent out asks its job worker and rate', await visible(page.locator('[aria-label="Job worker for Stitching"]')) && await visible(page.locator('[aria-label="Rate for one piece, Stitching"]')))
  // Each stage sent out starts with the BOM's job worker (31 Dec 2026, the owner); the BOM's ₹120 is for the whole
  // garment, so a process's rate is its own usual job work rate (Stitching ₹42, Washing ₹12), both editable.
  const stitchOut = await textOf(page.locator('[aria-label="Job worker for Stitching"]'))
  check('…filled in with the BOM’s job worker', stitchOut.includes(w1.name), stitchOut)
  const stitchRate = await (await onScreen(page.locator('[aria-label="Rate for one piece, Stitching"]'))).inputValue().catch(() => '')
  check('…at the process’s own job work rate, not the whole garment’s ₹120', Number(stitchRate) === 42, stitchRate)
  await page.getByRole('group', { name: 'Where Washing is done' }).getByRole('button', { name: 'Outside' }).click()
  const washOut = await textOf(page.locator('[aria-label="Job worker for Washing"]'))
  const washRate = await (await onScreen(page.locator('[aria-label="Rate for one piece, Washing"]'))).inputValue().catch(() => '')
  check('…and so is Washing, sent out too, at its own ₹12', washOut.includes(w1.name) && Number(washRate) === 12, { washOut, washRate })
  await pick(page.locator('[aria-label="Job worker for Washing"]'), w2.name)
  await (await onScreen(page.locator('[aria-label="Rate for one piece, Washing"]'))).fill('15')
  await page.waitForTimeout(300)
  check('…both can be changed on the MO', (await textOf(page.locator('[aria-label="Job worker for Washing"]'))).includes(w2.name) && Number(await (await onScreen(page.locator('[aria-label="Rate for one piece, Washing"]'))).inputValue()) === 15)
  check('…and Final QC stays with us', await page.getByRole('group', { name: 'Where Final QC is done' }).getByRole('button', { name: 'Outside' }).isDisabled())
  await shot('hm2c-mo-form-some-outside')
  await shotOf('hm2d-how-made-some-outside', page.locator('[data-how-made-field]'))
  await howMade.getByRole('radio', { name: 'Complete outsource' }).click()
  const backWorker = await textOf(page.locator('[aria-label="Job worker for the complete outsource"]'))
  check('back to Complete outsource, the job worker and rate are as they were', backWorker.includes(w1.name) && Number(await page.locator('[aria-label="Rate for one piece, complete outsource"]').inputValue().catch(() => '')) === 120, backWorker)
  // A draft saves straight away, with no preview (31 Dec 2026, the owner).
  await page.getByRole('button', { name: /Save as draft/ }).first().click()
  const jwPanel = page.getByRole('tabpanel', { name: 'Job work' })
  check('saved, the MO opens on its Job work tab', await visible(jwPanel, 60_000))
  check('…saved as a draft with no preview first', (await page.getByRole('button', { name: 'Confirm & Save' }).count()) === 0)
  moId = (await q(`SELECT id FROM manufacturing_orders WHERE "soId" = $1 AND "deletedAt" IS NULL ORDER BY "createdAt" DESC LIMIT 1`, [soId]))[0]?.id ?? null
  const saved = moId ? await moRow(moId) : null
  check('…stored as a complete outsource to that job worker at ₹120', saved?.mode === 'COMPLETE_OUTSOURCE' && saved.worker === w1.id && saved.rate === 120, saved)
  const firstRow = jwPanel.locator('table[data-mo-job-work] tbody tr').first()
  check('…one Complete outsource row, to that job worker, not sent yet', (await visible(firstRow)) && /Complete outsource/.test(await firstRow.innerText()) && (await firstRow.innerText()).includes(w1.name) && /Not sent yet/.test(await firstRow.innerText()), await firstRow.innerText().catch(() => ''))
  check('…and How it’s made says Complete outsource', (await textOf(jwPanel.locator('[data-how-made]'))).startsWith('Complete outsource'))
  check('the order’s steps show a Job work tab', await visible(page.locator('[role="tab"][data-tab="jobwork"]').first()))
  check('…the row shows ₹120 a piece and its cost', /120\.00/.test(await firstRow.innerText()) && /2,400\.00/.test(await firstRow.innerText()), await firstRow.innerText().catch(() => ''))
  const tabRoute = jwPanel.locator('[data-mo-route]')
  check('…and the route, planned before the stages are loaded', await visible(tabRoute) && (await tabRoute.locator('[data-complete-block]').count()) === 1 && (await tabRoute.locator('[data-incoming-qc]').count()) === 1)
  await shot('hm3-mo-job-work-tab')
  await shotOf('hm3a-job-work-tab', jwPanel)

  // ── Its stages from the routing: the production stages go out to the job worker, Final QC and Packing stay ──
  if (!moId) throw new Error('the MO was not saved')
  must(await A('POST', `/production/orders/${moId}/routing`, { routingId: routing.id }), 'load stages')
  const loaded = await steps(moId)
  const out = loaded.filter((s) => !STAYS.includes(s.name))
  check(`loaded from ${ROUTING}: every production stage goes out to ${w1.name}`, out.length > 0 && out.every((s) => s.execution === 'OUTSOURCED' && s.jobWorkerId === w1.id), loaded)
  check('…and Final QC and Packing stay in our factory, with no job worker', STAYS.every((n) => loaded.some((s) => s.name === n && s.execution === 'IN_HOUSE' && !s.jobWorkerId)), loaded)

  // ── Released, Stage settings: each outside stage's job worker; one changed makes it Some processes outside ──
  const rel = await A('POST', `/production/orders/${moId}/release`, {})
  check('the MO releases', rel.status < 300, rel.body?.message)
  await page.goto(`${WEB}/production/orders?open=${moId}`)
  const stagesTab = page.locator('[role="tab"][data-tab="stages"]').first()
  await stagesTab.waitFor({ timeout: 120_000 })
  await stagesTab.click()
  const settings = page.getByRole('button', { name: 'Stage settings' })
  check('the released MO has Stage settings', await visible(settings))
  await (await onScreen(settings)).click()
  const stitchWorker = page.locator('[aria-label="Job worker for Stitching"]')
  check('Stage settings shows the job worker of each stage done outside', await visible(stitchWorker) && (await textOf(stitchWorker)).includes(w1.name), await textOf(stitchWorker))
  check('…and none for Final QC, done in our factory', !(await page.locator('[aria-label="Job worker for Final QC"]').count()))
  check('…its summary says Complete outsource', await visible(page.getByText(/^Complete outsource · \d+ stages/)))
  await shot('hm4-stage-settings')
  await pick(page.locator('[aria-label="Job worker for Washing"]'), w2.name)
  await (await onScreen(page.getByPlaceholder('e.g. Kaj buttons done outside this time'))).fill('Washing goes to another unit this time')
  check('…changed, it then says Some processes outside', await visible(page.getByText(/^Some processes outside · \d+ stages/)))
  await page.getByRole('button', { name: 'Save settings' }).click()
  let after = null
  for (let i = 0; i < 30; i++) {
    after = await moRow(moId)
    if (after?.mode !== 'COMPLETE_OUTSOURCE') break
    await page.waitForTimeout(500)
  }
  const washing = (await steps(moId)).find((s) => s.name === 'Washing')
  check(`saved: Washing goes to ${w2.name}`, washing?.jobWorkerId === w2.id, washing)
  check('…and the order is now Some processes outside, keeping the agreed job worker and rate', after?.mode === 'SOME_OUTSIDE' && after.worker === w1.id && after.rate === 120, after)

  // ── The sales order with one MO: Job Work Out opens it on its Job work tab ──
  sd = await openSo(so.soNumber)
  const jwo2 = sd.getByRole('link', { name: 'Job Work Out' })
  check('with one MO, the sales order’s Job Work Out opens it on its Job work tab', ((await jwo2.getAttribute('href').catch(() => '')) ?? '').includes(`open=${moId}&tab=jobwork`), await jwo2.getAttribute('href').catch(() => ''))
  await jwo2.click()
  const jw2 = page.getByRole('tabpanel', { name: 'Job work' })
  check('…and it does', await visible(jw2, 120_000))
  const rows2 = await jw2.locator('table[data-mo-job-work] tbody tr').allInnerTexts().catch(() => [])
  check('…a row per stage sent out, Washing to the second job worker', rows2.length === out.length && rows2.some((t) => t.startsWith('Washing') && t.includes(w2.name)), rows2)
  await shot('hm5-job-work-per-stage')
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) {
  check('the run finished', false, e.message)
  await shot('hm-failed').catch(() => {})
} finally {
  // ── Cleanup: the MO, the sales order, the BOM, the item; the suppliers as they were ──
  try {
    if (moId) {
      const closed = await A('POST', `/production/orders/${moId}/close`, { reason: 'mo-how-made browser check: cleaning up' })
      const gone = closed.status < 300 ? await A('DELETE', `/production/orders/${moId}?mode=permanent`) : closed
      if (gone.status >= 300) {
        await q(`DELETE FROM job_cards WHERE "moId" = $1`, [moId])
        await q(`DELETE FROM material_requisitions WHERE "moId" = $1`, [moId])
        await q(`DELETE FROM manufacturing_orders WHERE id = $1`, [moId])
      }
    }
    if (soId) {
      await q(`DELETE FROM stock_reservations WHERE "soId" = $1`, [soId])
      await q(`DELETE FROM sales_orders WHERE id = $1`, [soId])
    }
    if (bomId) await q(`DELETE FROM bom WHERE id = $1`, [bomId])
    if (itemId) await q(`DELETE FROM items WHERE id = $1`, [itemId])
  } catch (e) {
    check('cleanup', false, e.message)
  }
  for (const w of [w1, w2]) await q(`UPDATE suppliers SET "isJobWorker" = $2 WHERE id = $1`, [w.id, w.isJobWorker])
  const left = await q(`SELECT (SELECT count(*) FROM bom WHERE "styleId" = $1 AND color = $2)::int AS boms, (SELECT count(*) FROM items WHERE "styleId" = $1 AND color = $2)::int AS items, (SELECT count(*) FROM manufacturing_orders WHERE id = $3)::int AS mos, (SELECT count(*) FROM sales_orders WHERE id = $4)::int AS sos`, [style.id, COLOUR, moId ?? '', soId ?? ''])
  check('nothing left behind', left[0].boms + left[0].items + left[0].mos + left[0].sos === 0, left[0])
  await browser.close()
  await db.end()
  console.log(`\n${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
