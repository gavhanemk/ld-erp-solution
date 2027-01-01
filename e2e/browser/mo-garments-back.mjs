// Part 4 of Job Work (docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md): garments back from an
// order's complete outsource, in a browser, on the DEMO only (E2E_WEB, E2E_API, lderp_demo). Signs in as
// E2E_EMAIL / E2E_PASSWORD.
//
// LD-SH-2605 Indigo gets, for the run, a finished item and an approved BOM, and a released stock order made Complete
// outsource by a demo supplier (marked Job worker), 60 + 40 pieces in two sizes, its stages from RT-SH-WASH; its
// 800 buttons go out on the order's Job Work Out challan (through the API).
//   · The Job work tab shows Garments back: 100 ordered, all still due, with Receive garments.
//   · Receive garments: their challan, 50 and 40 counted (their challan says 52, so why it is short is asked):
//     saved, 90 back, all at Incoming QC; its receipt prints with the short's reason, and Track & Trace finds it.
//   · Leftover back: the buttons (in boxes of 100 for the run) counted as 2 boxes fill Received with 200; their 250
//     asks why short; the preview (a dry run, nothing kept) prints 2 box and the reason. Closed without saving.
//   · Incoming QC: 2 rejected (with a reason) and 1 for rework of the first size; Passed fills itself (47); saved,
//     the garments are on the floor at Final QC as 2 bundles whose stickers print from the window.
//   · The tab then reads 87 passed, 2 rejected, 11 still due.
// After: everything the run made is deleted and the supplier's Job worker tick is put back. Screenshots to E2E_SHOTS.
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
const trims = (await q(`SELECT id, name FROM warehouses WHERE code = 'WH-TRIM'`))[0]
const [s1, s2] = await q(`SELECT id, code FROM sizes WHERE "sizeGroupId" = $1 ORDER BY sequence LIMIT 2`, [style.sizeGroupId])
const brand = style.brandId ?? (await q(`SELECT id FROM brands WHERE "isActive" AND type::text = 'LD_COTTON_MILLS' LIMIT 1`))[0]?.id
// The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
const [w1] = await q(`SELECT id, name, "isJobWorker" FROM suppliers WHERE "isActive" AND state IS NOT NULL ORDER BY code LIMIT 1`)
await q(`UPDATE suppliers SET "isJobWorker" = true WHERE id = $1`, [w1.id])
const buttonCat = (await q(`SELECT c.id, c."issueMode"::text AS mode FROM item_categories c JOIN items i ON i."categoryId" = c.id WHERE i.id = $1`, [button.id]))[0]
await q(`UPDATE item_categories SET "issueMode" = 'QUANTITY' WHERE id = $1`, [buttonCat.id])
// The receive number's series (JWB), as its migration makes it for every company: the demo's company was seeded
// after that migration ran, so it may have none. Made for the run and taken away after.
const jwr = (await q(`SELECT "companyId", separator, "financialYear" FROM number_series WHERE "docType" = 'JWR' LIMIT 1`))[0]
const madeJwb = jwr && !(await q(`SELECT 1 FROM number_series WHERE "docType" = 'JWB' AND "companyId" = $1`, [jwr.companyId])).length
if (madeJwb) await q(`INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive") VALUES ('zz-jwb-check', $1, 'JWB', 'JWB', $2, $3, 0, 4, true)`, [jwr.companyId, jwr.separator, jwr.financialYear])
// Buttons come in boxes of 100 for the run (Masters → Items → its units), unless they already have a box.
const boxUom = (await q(`SELECT id FROM uom WHERE symbol = 'box'`))[0]
const madeBox = boxUom && !(await q(`SELECT 1 FROM item_units WHERE "itemId" = $1 AND "uomId" = $2`, [button.id, boxUom.id])).length
if (madeBox) await q(`INSERT INTO item_units (id, "itemId", "uomId", factor, "isDefault", "createdAt", "updatedAt") VALUES ('zz-box-check', $1, $2, 100, false, now(), now())`, [button.id, boxUom.id])
const boxOf = Number((await q(`SELECT factor FROM item_units WHERE "itemId" = $1 AND "uomId" = $2`, [button.id, boxUom?.id ?? '']))[0]?.factor ?? 0)
const buttonUnit = (await q(`SELECT u.symbol FROM items i JOIN uom u ON u.id = i."uomId" WHERE i.id = $1`, [button.id]))[0]?.symbol ?? ''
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
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const textOf = async (loc) => ((await loc.first().innerText().catch(() => '')) || '').trim()
const figure = async (panel, label) => Number((await textOf(panel.locator(`[data-garments-figure="${label}"] dd`))).replace(/[^\d]/g, '') || NaN)

let itemId = null, bomId = null, moId = null
const challanIds = []
try {
  // ── Setup: the colour's finished item, its BOM, a released complete outsource order, its buttons sent ──
  itemId = `zzgb${stamp.toLowerCase()}`
  const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'ld_erp' AND table_name = 'items' ORDER BY ordinal_position`)).map((r) => r.column_name)
  const over = { id: '$1', code: '$2', name: '$3', styleId: '$4', color: '$5', createdAt: 'now()', updatedAt: 'now()' }
  await q(`INSERT INTO items (${cols.map((c) => `"${c}"`).join(', ')}) SELECT ${cols.map((c) => over[c] ?? `"${c}"`).join(', ')} FROM items WHERE code = 'FG-SHRT-001'`, [itemId, `ZZ-FG-GB-${stamp}`, `Test denim shirt ${COLOUR}`, style.id, COLOUR])
  const bom = must(await A('POST', '/masters/bom', {
    styleId: style.id, color: COLOUR, version: `ZZ-GB-${stamp}`, notes: 'mo-garments-back browser check',
    lines: [
      { componentItemId: denim.id, qtyPerUnit: 1.5, wastagePercent: 0, unitCost: 210 },
      { componentItemId: button.id, qtyPerUnit: 8, wastagePercent: 0, unitCost: 1 },
      { componentItemId: thread.id, qtyPerUnit: 0.1, wastagePercent: 0, unitCost: 1 },
      { componentItemId: polybag.id, qtyPerUnit: 1, wastagePercent: 0, unitCost: 1 },
    ],
  }), 'BOM')
  bomId = bom.id
  must(await A('PATCH', `/masters/bom/${bomId}/approve`, {}), 'BOM approval')
  const mo = must(await A('POST', '/production/orders', {
    brandId: brand, purpose: 'STOCK', makeMode: 'COMPLETE_OUTSOURCE', outsourceJobWorkerId: w1.id, outsourceRate: 120,
    lines: [{ styleId: style.id, color: COLOUR, sizes: [{ sizeId: s1.id, qty: 60 }, { sizeId: s2.id, qty: 40 }] }],
  }), 'MO')
  moId = mo.id
  must(await A('POST', `/production/orders/${moId}/routing`, { routingId: routing.id }), 'load stages')
  must(await A('POST', `/production/orders/${moId}/release`, {}), 'release')
  const out = must(await A('GET', `/production/orders/${moId}/job-work-out?target=complete`), 'job work out plan')
  const bLine = out.lines.find((l) => l.item.id === button.id)
  // A send goes on an approved request (31 Dec 2026): asked for, approved, then sent.
  const asked = must(await A('POST', `/production/orders/${moId}/job-work-out/request`, { target: 'complete', jobWorkerId: w1.id }), 'request the job work out')
  if (asked.status === 'DRAFT') must(await A('POST', `/inventory/job-work/orders/${asked.id}/release`, {}), 'approve the request')
  const sent = must(await A('POST', `/production/orders/${moId}/job-work-out`, { target: 'complete', jobWorkerId: w1.id, eWayBillNo: EWAY, lines: [{ lineId: bLine.id, warehouseId: trims.id, issueQty: 800, unscannedReason: 'No sticker on this packet' }] }), 'send the buttons')
  for (const c of sent.challans) challanIds.push(c.id)
  console.log(`setup: ${mo.moNumber}, complete outsource to ${w1.name}, ${s1.code} 60 + ${s2.code} 40, 800 buttons out on ${sent.challans.map((c) => c.challanNumber).join(', ')}`)

  // ── The Job work tab: Garments back, all still due ──
  await page.goto(`${WEB}/production/orders?open=${moId}`)
  const jwTab = page.locator('[role="tab"][data-tab="jobwork"]').first()
  await jwTab.waitFor({ timeout: 120_000 })
  await jwTab.click()
  const panel = page.getByRole('tabpanel', { name: 'Job work' })
  const summary = panel.locator('[data-garments-summary]')
  check('the Job work tab shows Garments back', await visible(summary, 60_000))
  check('…100 ordered, 100 still due', (await figure(panel, 'Ordered')) === 100 && (await figure(panel, 'Still due')) === 100, await textOf(summary))
  check('…the leftover material comes back with Leftover back, not as garments', await visible(panel.locator('[data-receive-row]').filter({ hasText: 'Leftover back' })))
  await shot('gb1-tab')

  // ── Receive garments ──
  await panel.locator('[data-garments-receive-open]').click()
  const win = page.locator('[data-garments-receive]')
  check('Receive garments opens, by colour and size', await visible(win, 30_000) && (await win.locator('[data-count]').count()) === 2)
  const save = page.locator('[data-garments-save]').first()
  await win.locator(`[data-count="${COLOUR}|${s1.code}"]`).fill('50')
  await win.locator(`[data-count="${COLOUR}|${s2.code}"]`).fill('40')
  await page.waitForTimeout(300)
  check('…without their challan it cannot be saved, and says why', await save.isDisabled() && /their challan/i.test(await textOf(page.getByText(/Type their challan number/))))
  await win.locator('[data-their-challan]').fill(`TC-${stamp}`)
  await win.getByLabel(`Their count ${COLOUR} · ${s1.code}`).fill('52')
  await win.locator(`[data-count="${COLOUR}|${s1.code}"]`).fill('70')
  await page.waitForTimeout(300)
  check('…70 of a size with 60 ordered is stopped (2% over allowed)', await save.isDisabled() && (await visible(page.getByText(/at most 61 more can come in/), 5_000)))
  await win.locator(`[data-count="${COLOUR}|${s1.code}"]`).fill('50')
  await page.waitForTimeout(300)
  check('…their 52 against our 50: why it is short is asked before it saves', await save.isDisabled() && (await visible(page.getByText(/pick why it is short/), 5_000)))
  await page.getByRole('combobox', { name: `Why short ${COLOUR} · ${s1.code}` }).click()
  await page.getByRole('option').filter({ hasText: 'Damage at outside unit' }).first().click()
  await page.waitForTimeout(300)
  check('…with it, Receive 90 pcs', !(await save.isDisabled()) && /90/.test(await textOf(save)), await textOf(save))
  await shot('gb2-receive')
  await save.click()
  const received = page.locator('[data-garments-received]')
  check('saved: 90 back, waiting at Incoming QC, their 52 noted', await visible(received, 60_000) && /90 pcs back/.test(await textOf(received)) && /Incoming QC/.test(await textOf(received)) && /52/.test(await textOf(received)), await textOf(received))
  check('…and the window offers its receipt to print', await visible(page.locator('[data-print-garments-receipt]'), 5_000))
  await shot('gb2b-received')
  await page.locator('[data-garments-done]').first().click()
  const notice = panel.locator('[data-send-notice]')
  check('…Done: the tab says the same', await visible(notice, 30_000) && /90 pcs back/.test(await textOf(notice)), await textOf(notice))
  const rec = await q(
    `SELECT r."returnNumber", r."receiveNumber", r."theirChallanNo", (SELECT count(*)::int FROM job_work_pieces_lines p WHERE p."returnId" = r.id) AS lines,
            (SELECT l.name FROM job_work_pieces_lines p JOIN loss_reasons l ON l.id = p."shortReasonId" WHERE p."returnId" = r.id LIMIT 1) AS why
       FROM job_work_returns r WHERE r."challanId" = ANY($1::text[])`,
    [challanIds],
  )
  check('…one receipt against the challan, two lines, the short with its reason', rec.length === 1 && rec[0].lines === 2 && rec[0].theirChallanNo === `TC-${stamp}` && rec[0].why === 'Damage at outside unit', rec)

  // ── The receipt prints, and Track & Trace finds it by its numbers ──
  const sheet = await ctx.newPage()
  await sheet.goto(`${WEB}/print/job-work-receive/${encodeURIComponent(rec[0].receiveNumber)}`)
  const sheetText = await sheet.locator('body').innerText({ timeout: 60_000 }).catch(() => '')
  await sheet.waitForTimeout(1500)
  const sheetNow = (await sheet.locator('body').innerText().catch(() => '')) || sheetText
  check('the receipt prints: both sizes, into Incoming QC, the short with its reason', sheetNow.includes(rec[0].returnNumber) && sheetNow.includes('Incoming QC') && sheetNow.includes('Short · Damage at outside unit') && sheetNow.includes(s2.code), sheetNow.slice(0, 600))
  if (SHOTS) await sheet.screenshot({ path: `${SHOTS}/gb2c-receipt-print.png`, fullPage: true })
  await sheet.close()
  const hitsOf = async (n) => must(await A('GET', `/trace/search?q=${encodeURIComponent(n)}`), 'trace search')
  const byReceive = await hitsOf(rec[0].receiveNumber)
  const byReceipt = await hitsOf(rec[0].returnNumber)
  const byChallan = await hitsOf(sent.challans[0].challanNumber)
  check('Track & Trace finds the receive number, opening the order', byReceive.some((h) => h.kind === 'MO' && h.id === moId && h.title === rec[0].receiveNumber && /Garments back/.test(h.sub)), byReceive)
  check('…the receipt number too', byReceipt.some((h) => h.kind === 'MO' && h.id === moId && h.title === rec[0].returnNumber), byReceipt)
  check('…and the Job Work Out challan', byChallan.some((h) => h.kind === 'MO' && h.id === moId && h.title === sent.challans[0].challanNumber && /Job Work Out/.test(h.sub)), byChallan)
  await page.waitForTimeout(800)
  check('…the tab: 90 back, 90 at Incoming QC, 10 still due', (await figure(panel, 'Back')) === 90 && (await figure(panel, 'At Incoming QC')) === 90 && (await figure(panel, 'Still due')) === 10, await textOf(summary))

  // ── Leftover back: the buttons counted in boxes, short in transit with why; previewed, not saved ──
  await panel.locator('[data-receive-row]').filter({ hasText: 'Leftover back' }).first().click()
  const packPick = page.getByLabel(`Counted in: ${button.name}`, { exact: true })
  check('Leftover back offers to count the buttons in boxes', await visible(packPick, 60_000))
  let intoStore = ''
  for (let i = 0; i < 30 && !intoStore.includes(trims.name); i++) {
    intoStore = await textOf(page.getByRole('combobox', { name: `Into store: ${button.name}` }))
    if (!intoStore.includes(trims.name)) await page.waitForTimeout(500)
  }
  check(`…into the store they left from (${trims.name})`, intoStore.includes(trims.name), intoStore)
  // The garments' own challan of theirs: leftover material on the same paper is allowed.
  await page.getByLabel(/Their challan no/).first().fill(`TC-${stamp}`)
  await packPick.selectOption(boxUom.id)
  await page.getByLabel(`box received: ${button.name}`, { exact: true }).fill('2')
  await page.waitForTimeout(300)
  const receivedBox = page.getByLabel(`Received: ${button.name}`, { exact: true })
  check(`…2 boxes fill Received with ${2 * boxOf}`, (await receivedBox.inputValue()) === String(2 * boxOf), await receivedBox.inputValue())
  await page.getByLabel(`Their challan says: ${button.name}`, { exact: true }).fill(String(2 * boxOf + 50))
  await page.waitForTimeout(300)
  const whyShort = page.getByRole('combobox', { name: `Why short: ${button.name}` })
  check('…their challan saying more offers why it is short', await visible(whyShort, 5_000))
  await whyShort.click()
  await page.getByRole('option').filter({ hasText: 'Damage at outside unit' }).first().click()
  await page.waitForTimeout(300)
  await shot('gb2d-leftover-packs')
  await page.getByRole('button', { name: 'Receive back' }).first().click()
  const previewText = async () => ((await page.locator('body').innerText().catch(() => '')) || '')
  const previewed = await page.getByRole('button', { name: /Back to Edit/i }).first().waitFor({ timeout: 60_000 }).then(() => true, () => false)
  await page.waitForTimeout(1500)
  const pv = await previewText()
  check('…its preview prints 2 box, the pieces and the short with its reason', previewed && pv.includes('2 box') && pv.includes(`= ${(2 * boxOf).toLocaleString('en-IN')} ${buttonUnit}`) && pv.includes('Short · Damage at outside unit'), pv.slice(pv.indexOf('JOB WORK'), pv.indexOf('JOB WORK') + 900))
  await shot('gb2e-leftover-preview')
  await page.getByRole('button', { name: /Back to Edit/i }).first().click()
  await page.waitForTimeout(300)
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
  await page.waitForTimeout(800)
  const kept = await q(`SELECT count(*)::int AS n FROM job_work_return_lines l JOIN job_work_challan_lines c ON c.id = l."challanLineId" WHERE c."challanId" = ANY($1::text[])`, [challanIds])
  check('…and the preview kept nothing', kept[0].n === 0, kept)

  // ── Incoming QC ──
  await panel.locator('[data-garments-qc-open]').click()
  const qcWin = page.locator('[data-garments-qc]')
  check('Incoming QC opens with both lines', await visible(qcWin, 30_000) && (await qcWin.locator('[data-qc-line]').count()) === 2)
  const slot1 = `${COLOUR} · ${s1.code}`
  await qcWin.getByLabel(`Rejected ${slot1}`, { exact: true }).fill('2')
  await qcWin.getByLabel(`Rework ${slot1}`, { exact: true }).fill('1')
  await page.waitForTimeout(300)
  const qcSave = page.locator('[data-garments-save]').first()
  check('…rejected pieces need a reason before it saves', await qcSave.isDisabled() && (await visible(page.getByText(/pick why the pieces are rejected/i), 5_000)))
  check('…Passed fills itself: 50 − 2 − 1 = 47', (await textOf(qcWin.locator(`[data-qc-line="${COLOUR}|${s1.code}"] [data-passed]`))) === '47', await textOf(qcWin.locator(`[data-qc-line="${COLOUR}|${s1.code}"] [data-passed]`)))
  await page.getByRole('combobox', { name: `Why rejected ${slot1}` }).click()
  await page.getByRole('option').filter({ hasText: 'Stitching damage' }).first().click()
  await page.waitForTimeout(300)
  await shot('gb3-qc')
  await qcSave.click()
  const qcDone = page.locator('[data-garments-qc-done]')
  check('saved: on the floor at Final QC as 2 bundles', await visible(qcDone, 60_000) && /Final QC as 2 bundles/.test(await textOf(qcDone)), await textOf(qcDone))
  check('…rework is still due from the job worker', /1 for rework: still due/.test(await textOf(qcDone)), await textOf(qcDone))
  check('…and the window offers their stickers', await visible(page.locator('[data-print-garment-bundles]')))
  const floor = await q(`SELECT e.bucket::text AS bucket, SUM(e.qty)::int AS qty FROM wip_entries e JOIN mo_steps s ON s.id = e."stepId" WHERE e."moId" = $1 AND s.name = 'Final QC' GROUP BY e.bucket`, [moId])
  const inBucket = (b) => floor.find((r) => r.bucket === b)?.qty ?? 0
  check('…the floor holds 87 in hand at Final QC and 2 rejected', inBucket('WIP') === 87 && inBucket('REJECTED') === 2, floor)
  await shot('gb4-qc-done')
  await page.getByRole('button', { name: 'Done' }).first().click()
  await page.waitForTimeout(1200)
  check('the tab then reads 87 passed, 2 rejected, 11 still due', (await figure(panel, 'Passed')) === 87 && (await figure(panel, 'Rejected')) === 2 && (await figure(panel, 'Still due')) === 11, await textOf(summary))
  await shot('gb5-tab-after')
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) {
  check('the run finished', false, e.message)
  await shot('gb-failed').catch(() => {})
} finally {
  // ── Cleanup: the floor, the receipts, the challan (cancelled: the buttons come back), then the rest ──
  try {
    if (moId) {
      const codes = (await q(`SELECT code FROM production_bundles WHERE "moId" = $1`, [moId])).map((r) => r.code)
      const cuts = (await q(`SELECT "cutOrderNumber" AS n FROM cutting_orders WHERE "moId" = $1`, [moId])).map((r) => r.n)
      const receipts = (await q(`SELECT id, "returnNumber" AS n FROM job_work_returns WHERE "challanId" = ANY($1::text[])`, [challanIds]))
      await q(`DELETE FROM trace_links WHERE "childCode" = ANY($1::text[]) OR "parentCode" = ANY($2::text[])`, [codes, [...cuts, ...receipts.map((r) => r.n)]])
      // The job worker's charges made at Incoming QC (job work Part 5) hang on the pieces lines.
      await q(`DELETE FROM job_work_charges WHERE "piecesLineId" IN (SELECT id FROM job_work_pieces_lines WHERE "moId" = $1)`, [moId])
      await q(`DELETE FROM job_work_pieces_lines WHERE "moId" = $1`, [moId])
      await q(`DELETE FROM wip_entries WHERE "moId" = $1`, [moId])
      await q(`DELETE FROM wip_events WHERE "moId" = $1`, [moId])
      await q(`DELETE FROM production_bundles WHERE "moId" = $1`, [moId])
      await q(`DELETE FROM cutting_orders WHERE "moId" = $1`, [moId])
      if (receipts.length) await q(`DELETE FROM job_work_returns WHERE id = ANY($1::text[])`, [receipts.map((r) => r.id)])
    }
    for (const id of challanIds) must(await A('PATCH', `/inventory/job-work/${id}/cancel`, { reason: 'mo-garments-back browser check: cleaning up' }), 'cancel the challan')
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
      const closed = await A('POST', `/production/orders/${moId}/close`, { reason: 'mo-garments-back browser check: cleaning up' })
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
  await q(`UPDATE suppliers SET "isJobWorker" = $2 WHERE id = $1`, [w1.id, w1.isJobWorker])
  await q(`UPDATE item_categories SET "issueMode" = $2::"IssueMode" WHERE id = $1`, [buttonCat.id, buttonCat.mode]).catch(() => {})
  if (madeJwb) await q(`DELETE FROM number_series WHERE id = 'zz-jwb-check'`)
  if (madeBox) await q(`DELETE FROM item_units WHERE id = 'zz-box-check'`)
  const left = await q(`SELECT (SELECT count(*) FROM bom WHERE "styleId" = $1 AND color = $2)::int AS boms, (SELECT count(*) FROM items WHERE "styleId" = $1 AND color = $2)::int AS items, (SELECT count(*) FROM manufacturing_orders WHERE id = $3)::int AS mos, (SELECT count(*) FROM job_work_challans WHERE id = ANY($4::text[]))::int AS challans`, [style.id, COLOUR, moId ?? '', challanIds])
  check('nothing left behind', left[0].boms + left[0].items + left[0].mos + left[0].challans === 0, left[0])
  await browser.close()
  await db.end()
  console.log(`\n${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
