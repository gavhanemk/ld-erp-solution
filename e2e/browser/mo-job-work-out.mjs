// Part 3 of Job Work (docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md): an order's Job Work Out in a
// browser, on the DEMO only (E2E_WEB, E2E_API, lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD.
//
// LD-SH-2605 Indigo gets, for the run, a finished item and an approved BOM whose buttons are for Kaj Button, done by
// a demo supplier in another state (marked Job worker) at ₹4 a piece, and a released stock order for 100 pieces made
// Some processes outside, its stages from RT-SH-WASH.
//   · The order's Materials tab: the buttons say Job Work Out · Kaj Button, with Send material, and cannot be asked
//     for on a requisition; the thread is asked for as before.
//   · Send material opens the Job Work Out window on Kaj Button, to that job worker: 500 buttons typed, Check
//     challan shows one challan from the trims store, an e-way bill needed (another state), nothing saved yet.
//   · Send out without the e-way bill is stopped; with it, the challan is made: the job work order for the order's
//     process at ₹4 a piece, every piece back held for QC, 500 buttons gone from the trims store.
//   · The Materials tab then says 500 sent; the Job work tab has Send material too.
// After: the challan is cancelled (the buttons come back), then everything the run made is deleted and the
// suppliers' Job worker ticks are put back. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const STYLE = 'LD-SH-2605'
const COLOUR = 'Indigo'
const ROUTING = 'RT-SH-WASH'
const EWAY = '123456789012'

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

const style = (await q(`SELECT id, "sizeGroupId", "brandId" FROM styles WHERE code = $1`, [STYLE]))[0]
if (!style) { console.log(`Style ${STYLE} is not in the demo database.`); await exit(2) }
if ((await q(`SELECT 1 FROM bom WHERE "styleId" = $1 AND color = $2`, [style.id, COLOUR])).length || (await q(`SELECT 1 FROM items WHERE "styleId" = $1 AND color = $2`, [style.id, COLOUR])).length) {
  console.log(`${STYLE} ${COLOUR} already has a BOM or a finished item; this check makes its own. Reset the demo first.`)
  await exit(2)
}
const routing = (await q(`SELECT id FROM routings WHERE code = $1`, [ROUTING]))[0]
const itemOf = async (code) => (await q(`SELECT id, name FROM items WHERE code = $1`, [code]))[0]
const [denim, button, thread, polybag] = await Promise.all(['FAB-DEN-001', 'BTN-PLY-001', 'THR-PC-001', 'PKG-POLY-001'].map(itemOf))
const kaj = (await q(`SELECT id FROM operations WHERE code = 'OP-KAJ'`))[0]
const trims = (await q(`SELECT id, name FROM warehouses WHERE code = 'WH-TRIM'`))[0]
const size = (await q(`SELECT id FROM sizes WHERE "sizeGroupId" = $1 ORDER BY sequence LIMIT 1`, [style.sizeGroupId]))[0]
const brand = style.brandId ?? (await q(`SELECT id FROM brands WHERE "isActive" AND type::text = 'LD_COTTON_MILLS' LIMIT 1`))[0]?.id
// The second demo supplier is in another state (07): its challan needs an e-way bill whatever the value.
// The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
const [w1, w2] = await q(`SELECT id, name, "isJobWorker" FROM suppliers WHERE "isActive" AND state IS NOT NULL ORDER BY code LIMIT 2`)
await q(`UPDATE suppliers SET "isJobWorker" = true WHERE id = ANY($1::text[])`, [[w1.id, w2.id]])
const stamp = Date.now().toString(36).toUpperCase()
/** Buttons in the trims store, by the ledger. */
const buttonsInTrims = async () => Number((await q(`SELECT COALESCE(SUM("inQty" - "outQty"), 0)::float AS n FROM stock_ledger WHERE "itemId" = $1 AND "warehouseId" = $2`, [button.id, trims.id]))[0].n)
const before = await buttonsInTrims()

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
const textOf = async (loc) => ((await loc.first().innerText().catch(() => '')) || '').trim()

let itemId = null, bomId = null, moId = null
const challanIds = []
try {
  // ── Setup: the colour's finished item, its BOM (buttons for Kaj Button, outside at ₹4), a released order ──
  itemId = `zzjo${stamp.toLowerCase()}`
  const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'ld_erp' AND table_name = 'items' ORDER BY ordinal_position`)).map((r) => r.column_name)
  const over = { id: '$1', code: '$2', name: '$3', styleId: '$4', color: '$5', createdAt: 'now()', updatedAt: 'now()' }
  await q(`INSERT INTO items (${cols.map((c) => `"${c}"`).join(', ')}) SELECT ${cols.map((c) => over[c] ?? `"${c}"`).join(', ')} FROM items WHERE code = 'FG-SHRT-001'`, [itemId, `ZZ-FG-JO-${stamp}`, `Test denim shirt ${COLOUR}`, style.id, COLOUR])
  const bom = must(await A('POST', '/masters/bom', {
    styleId: style.id, color: COLOUR, version: `ZZ-JO-${stamp}`, notes: 'mo-job-work-out browser check',
    lines: [
      { componentItemId: denim.id, qtyPerUnit: 1.5, wastagePercent: 0, unitCost: 210 },
      { componentItemId: button.id, qtyPerUnit: 8, wastagePercent: 0, unitCost: 1 },
      { componentItemId: thread.id, qtyPerUnit: 0.1, wastagePercent: 0, unitCost: 1 },
      { componentItemId: polybag.id, qtyPerUnit: 1, wastagePercent: 0, unitCost: 1 },
    ],
    costLines: [{ kind: 'JOB_WORK', name: 'Kaj Button', basis: 'PER_PIECE', value: 4, operationId: kaj.id, supplierId: w2.id }],
  }), 'BOM')
  bomId = bom.id
  must(await A('PATCH', `/masters/bom/${bomId}/approve`, {}), 'BOM approval')
  const mo = must(await A('POST', '/production/orders', {
    brandId: brand, purpose: 'STOCK', makeMode: 'SOME_OUTSIDE', outsideProcesses: [{ operationId: kaj.id, jobWorkerId: w2.id, rate: 4 }],
    lines: [{ styleId: style.id, color: COLOUR, sizes: [{ sizeId: size.id, qty: 100 }] }],
  }), 'MO')
  moId = mo.id
  must(await A('POST', `/production/orders/${moId}/routing`, { routingId: routing.id }), 'load stages')
  must(await A('POST', `/production/orders/${moId}/release`, {}), 'release')
  console.log(`setup: ${mo.moNumber}, Kaj Button outside to ${w2.name} at ₹4, 100 pcs (800 buttons)`)

  // ── The Materials tab: the buttons go on the Job Work Out, not a requisition ──
  await page.goto(`${WEB}/production/orders?open=${moId}`)
  const matTab = page.locator('[role="tab"][data-tab="materials"]')
  await matTab.waitFor({ timeout: 120_000 })
  if ((await matTab.getAttribute('aria-selected')) !== 'true') await matTab.click()
  const goes = page.locator(`[data-goes-outside="BTN-PLY-001"]`)
  check('Materials tab: the buttons say Job Work Out · Kaj Button', await visible(goes, 60_000) && (await textOf(goes)).includes('Job Work Out · Kaj Button'), await textOf(goes))
  const buttonRow = page.locator('tr').filter({ has: goes })
  const box = buttonRow.locator('input[type="checkbox"]')
  check('…and cannot be ticked for a requisition', (await box.count()) === 0 || (await box.first().isDisabled()))
  check('…the thread, made here, still has its quantity to ask for', await visible(page.locator('tr').filter({ hasText: 'THR-PC-001' }).locator('[data-ask-row]')))
  await shot('jo1-materials-tab')

  // ── Send material: the Job Work Out window, on Kaj Button, to that job worker ──
  await page.locator(`[data-send-outside="BTN-PLY-001"]`).click()
  const win = page.locator('[data-mo-job-work-out]')
  check('Send material opens the Job Work Out window', await visible(win, 60_000))
  const what = page.locator('[data-jwo-target]')
  check('…on Kaj Button', await visible(what) && (await textOf(what)).includes('Kaj Button'), await textOf(what))
  const worker = page.locator('[data-jwo-worker]')
  check('…to the order’s job worker', (await worker.inputValue().catch(() => '')) === w2.id, await worker.inputValue().catch(() => ''))
  const qtyBox = page.getByLabel(`${button.name} quantity to send`, { exact: true })
  check('…with the buttons to type, 800 still to send', await visible(qtyBox) && (await textOf(win)).includes('800'))
  check('…and only the buttons: no denim, thread or poly bag', !(await textOf(win)).includes(thread.name) && !(await textOf(win)).includes(denim.name))
  await shot('jo2-window-choose')
  await qtyBox.fill('500')
  await page.waitForTimeout(600)
  check('…500 typed, the list says 300 left after this', /300 pcs left/.test(await textOf(page.locator('[data-issue-list]'))), await textOf(page.locator('[data-issue-list]')))
  await page.locator('[data-jwo-check-challan]').click()

  // ── Check challan: one challan from the trims store, an e-way bill needed, nothing saved ──
  const checkView = page.locator('[data-jwo-check]')
  check('Check challan shows the challan as it will go', await visible(checkView, 60_000))
  const fromTrims = page.locator(`[data-jwo-challan="${trims.name}"]`)
  check(`…one challan, from ${trims.name}, 500 buttons`, (await page.locator('[data-jwo-challan]').count()) === 1 && /500/.test(await textOf(fromTrims)), await textOf(checkView))
  check('…an e-way bill is needed: the job worker is in another state', await visible(page.locator(`[data-jwo-eway="${trims.name}"]`)))
  check('…nothing saved yet', (await q(`SELECT count(*)::int AS n FROM job_work_challans WHERE "moId" = $1`, [moId]))[0].n === 0)
  await shot('jo3-check-challan')
  await page.locator('[data-jwo-send]').click()
  await page.waitForTimeout(800)
  check('Send out without the e-way bill is stopped, saying why', (await q(`SELECT count(*)::int AS n FROM job_work_challans WHERE "moId" = $1`, [moId]))[0].n === 0 && await visible(page.getByText(/Type its e-way bill number to send it/), 5_000))
  await page.locator(`[data-jwo-eway="${trims.name}"]`).fill(EWAY)
  await page.locator('[data-jwo-send]').click()

  // ── Sent: the challan, its job work order, the stock gone from the trims store ──
  const done = page.locator('[data-jwo-done]')
  check('with the e-way bill, it sends: the challans to print', await visible(done, 60_000))
  const sentRows = page.locator('[data-jwo-sent]')
  const number = (await sentRows.first().getAttribute('data-jwo-sent').catch(() => '')) ?? ''
  check('…one challan number', (await sentRows.count()) === 1 && !!number, number)
  await shot('jo4-sent')
  const ch = await q(`SELECT c.id, c.status::text AS status, c."eWayBillNo" AS eway, o."moScope"::text AS scope, o.rate::float AS rate, o."rateBasis"::text AS basis, o."inspectionRequired" AS qc, o."vendorId" AS vendor, o."plannedQty"::float AS planned FROM job_work_challans c JOIN job_work_orders o ON o.id = c."orderId" WHERE c."moId" = $1`, [moId])
  for (const c of ch) challanIds.push(c.id)
  check('…saved, with its e-way bill', ch.length === 1 && ch[0].eway === EWAY && ['SENT', 'PENDING_APPROVAL'].includes(ch[0].status), ch)
  check('…on a job work order for the order’s process, to that job worker, ₹4 a piece, 100 pieces, held for QC', ch[0]?.scope === 'PROCESS' && ch[0].vendor === w2.id && ch[0].rate === 4 && ch[0].basis === 'PER_PIECE' && ch[0].planned === 100 && ch[0].qc === true, ch[0])
  if (ch[0]?.status === 'SENT') check('…500 buttons gone from the trims store', Math.abs((await buttonsInTrims()) - (before - 500)) < 1e-6, { before, now: await buttonsInTrims() })
  check('…and Send more, 300 still to go', await visible(page.locator('[data-jwo-more]')))
  await page.locator('[role="dialog"]').filter({ has: page.locator('[data-mo-job-work-out]') }).getByRole('button', { name: 'Close' }).first().click()

  // ── Back on the order: the Materials tab says what went; the Job work tab sends too ──
  // The material out, the order opens on its next step, as after an issue: back to Materials by hand.
  await matTab.click()
  const sentNote = page.locator(`[data-sent-outside="BTN-PLY-001"]`)
  check('the Materials tab then says 500 sent', await visible(sentNote, 60_000) && /500/.test(await textOf(sentNote)), await textOf(sentNote))
  await shot('jo5-materials-after')
  await page.getByRole('tab', { name: /Job work/ }).click()
  const jwPanel = page.getByRole('tabpanel', { name: 'Job work' })
  check('the Job work tab has Send material too', await visible(jwPanel.locator('[data-send-material]')))
  const kajRow = jwPanel.locator('table[data-mo-job-work] tbody tr').filter({ hasText: 'Kaj Button' }).first()
  check('…and Kaj Button is no longer Not sent yet', (await visible(kajRow)) && !/Not sent yet/.test(await kajRow.innerText()), await kajRow.innerText().catch(() => ''))
  await shotOf('jo6-job-work-tab', jwPanel)
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) {
  check('the run finished', false, e.message)
  await shot('jo-failed').catch(() => {})
} finally {
  // ── Cleanup: the challan cancelled (the buttons come back), then everything the run made ──
  try {
    for (const id of challanIds) must(await A('PATCH', `/inventory/job-work/${id}/cancel`, { reason: 'mo-job-work-out browser check: cleaning up' }), 'cancel the challan')
    check('cancelled, the buttons are back in the trims store', Math.abs((await buttonsInTrims()) - before) < 1e-6, { before, now: await buttonsInTrims() })
    const orders = moId ? (await q(`SELECT id FROM job_work_orders WHERE "moId" = $1`, [moId])).map((r) => r.id) : []
    if (challanIds.length) {
      await q(`DELETE FROM stock_ledger WHERE "referenceId" = ANY($1::text[])`, [challanIds])
      await q(`DELETE FROM job_work_challans WHERE id = ANY($1::text[])`, [challanIds])
    }
    if (orders.length) {
      for (const t of ['job_work_charges', 'job_work_proposals', 'job_work_order_lines']) await q(`DELETE FROM ${t} WHERE "orderId" = ANY($1::text[])`, [orders])
      for (const t of ['wip_events', 'process_transfers']) await q(`UPDATE ${t} SET "jobWorkOrderId" = NULL WHERE "jobWorkOrderId" = ANY($1::text[])`, [orders])
      await q(`DELETE FROM job_work_orders WHERE id = ANY($1::text[])`, [orders])
    }
    if (moId) {
      const closed = await A('POST', `/production/orders/${moId}/close`, { reason: 'mo-job-work-out browser check: cleaning up' })
      const gone = closed.status < 300 ? await A('DELETE', `/production/orders/${moId}?mode=permanent`) : closed
      if (gone.status >= 300) {
        await q(`DELETE FROM job_cards WHERE "moId" = $1`, [moId])
        await q(`DELETE FROM material_requisitions WHERE "moId" = $1`, [moId])
        await q(`DELETE FROM manufacturing_orders WHERE id = $1`, [moId])
      }
    }
    if (bomId) await q(`DELETE FROM bom WHERE id = $1`, [bomId])
    if (itemId) await q(`DELETE FROM items WHERE id = $1`, [itemId])
  } catch (e) {
    check('cleanup', false, e.message)
  }
  for (const w of [w1, w2]) await q(`UPDATE suppliers SET "isJobWorker" = $2 WHERE id = $1`, [w.id, w.isJobWorker])
  const left = await q(`SELECT (SELECT count(*) FROM bom WHERE "styleId" = $1 AND color = $2)::int AS boms, (SELECT count(*) FROM items WHERE "styleId" = $1 AND color = $2)::int AS items, (SELECT count(*) FROM manufacturing_orders WHERE id = $3)::int AS mos, (SELECT count(*) FROM job_work_challans WHERE id = ANY($4::text[]))::int AS challans`, [style.id, COLOUR, moId ?? '', challanIds])
  check('nothing left behind', left[0].boms + left[0].items + left[0].mos + left[0].challans === 0 && Math.abs((await buttonsInTrims()) - before) < 1e-6, left[0])
  await browser.close()
  await db.end()
  console.log(`\n${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
