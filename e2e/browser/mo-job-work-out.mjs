// Job Work Out from an order (docs/superpowers/specs/2026-12-31-material-source-and-job-work-out-request-design.md): the
// MO asks, the store approves, then scans and sends, lot by lot. In a browser, on the DEMO only (E2E_WEB, E2E_API,
// lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD (the demo's Admin, who may approve their own request).
//
// LD-SH-2605 Indigo gets, for the run, a finished item and an approved BOM whose buttons are for Kaj Button, done by
// a demo supplier in another state (marked Job worker) at ₹4 a piece, and a released stock order for 100 pieces made
// Some processes outside, its stages from RT-SH-WASH. The buttons go out by their stickers for the run: two boxes of
// 400 in the trims store, the older one first.
//   · The order's Materials tab: the buttons say Job Work Out · Kaj Button, with Request Job Work Out, and cannot be
//     asked for on a requisition; the thread is asked for as before.
//   · Request Job Work Out shows Kaj Button to that job worker, asking for the 800 buttons; Request opens the request
//     on Inventory → Job Work Out: waiting for approval, 800 requested, nothing to send yet.
//   · Approve; Send out opens the order's picking on Kaj Button, its job worker fixed. Issue now 400 picks the older
//     box; Check challan shows one challan from the trims store with an e-way bill needed; without it Send out stops,
//     with it the challan is made. The request then reads 400 sent, 400 still to send.
//   · Send out again: Add without scanning asks for a reason from the list; No scanner here adds the newer box, and
//     the second challan says it went without scanning, and why. The request reads 800 sent, none left, two challans.
// After: the challans are cancelled (the buttons come back), then everything the run made is deleted and the
// category's issue way and the suppliers' Job worker ticks are put back. Screenshots to E2E_SHOTS.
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
/** The buttons' category: its issue way is put back after the run. */
const cat = (await q(`SELECT c.id, c."issueMode"::text AS mode FROM items i JOIN item_categories c ON c.id = i."categoryId" WHERE i.id = $1`, [button.id]))[0]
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
/** Waits for a figure on the page to read `want` (the page reads the order again after each send). */
const reads = async (loc, want) => {
  for (let i = 0; i < 40; i++) {
    if ((await textOf(loc)) === want) return true
    await page.waitForTimeout(500)
  }
  return false
}

let itemId = null, bomId = null, moId = null
const challanIds = []
/** The two boxes of buttons made for the run. */
const boxes = []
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

  // The buttons by their stickers for the run: two boxes in the trims store, the older one first.
  await q(`UPDATE item_categories SET "issueMode" = 'SCAN' WHERE id = $1`, [cat.id])
  for (const [k, days] of [[1, 10], [2, 2]]) {
    const id = `zzjobox${stamp.toLowerCase()}${k}`
    await q(`INSERT INTO stock_packages (id, code, "itemId", "warehouseId", "initialQty", qty, "sourceType", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, 400, 400, 'STOCK', now() - ($5 || ' days')::interval, now())`, [id, `PK-ZZJO-${stamp}-${k}`, button.id, trims.id, String(days)])
    boxes.push({ id, code: `PK-ZZJO-${stamp}-${k}` })
  }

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
  const askLink = page.locator(`[data-send-outside="BTN-PLY-001"]`)
  check('…with Request Job Work Out', (await textOf(askLink)) === 'Request Job Work Out', await textOf(askLink))
  await shot('jo1-materials-tab')

  // ── Request Job Work Out: Kaj Button to that job worker, the buttons asked for ──
  await askLink.click()
  const ask = page.locator('[data-jwo-request]')
  check('Request Job Work Out opens on the order', await visible(ask, 60_000))
  check('…to the order’s job worker', (await page.locator('[data-jwo-request-worker]').inputValue().catch(() => '')) === w2.id)
  const askLine = page.locator('[data-jwo-request-line="BTN-PLY-001"]')
  check('…asking for the 800 buttons, and only them', await visible(askLine) && /800/.test(await textOf(askLine)) && (await page.locator('[data-jwo-request-line]').count()) === 1, await textOf(ask))
  await shotOf('jo2-request', page.locator('[role="dialog"]').filter({ has: ask }))
  await page.locator('[data-jwo-request-send]').first().click()

  // ── The request on Inventory → Job Work Out: waiting for approval ──
  await page.waitForURL(/\/inventory\/job-work\/orders\/[^/?]+/, { timeout: 60_000 })
  const orderId = page.url().match(/orders\/([^/?]+)/)?.[1] ?? ''
  const reqRow = (await q(`SELECT status::text AS status, "moScope"::text AS scope, "vendorId" AS vendor, rate::float AS rate, "inspectionRequired" AS qc FROM job_work_orders WHERE id = $1`, [orderId]))[0]
  check('Request opens the request on Inventory → Job Work Out', !!reqRow && reqRow.status === 'DRAFT' && reqRow.scope === 'PROCESS' && reqRow.vendor === w2.id && reqRow.rate === 4 && reqRow.qc === true, reqRow)
  const title = page.locator('.page-title')
  check('…it says it waits for approval', await visible(title.getByText('Waiting for approval')), await textOf(title))
  const line = page.locator('[data-jwo-line="BTN-PLY-001"]')
  check('…800 requested, none sent, 800 still to send', await visible(line) && /800/.test(await textOf(line.locator('td').nth(3))) && (await textOf(line.locator('[data-jwo-sent-qty]'))) === '0' && (await textOf(line.locator('[data-jwo-to-send]'))) === '800', await textOf(line))
  check('…its column says Requested', await visible(page.locator('th', { hasText: 'Requested' })))
  check('…no Send out, and no Change, until it is approved', (await page.locator('[data-jwo-send-out]').count()) === 0 && (await page.getByRole('button', { name: 'Change' }).count()) === 0)
  await shot('jo3-request-page')

  // ── Approve, then Send out the first lot: Issue now picks the older box ──
  await page.locator('[data-jwo-approve]').click()
  check('Approve: it is released', await visible(page.locator('[data-jwo-send-out]'), 30_000) && (await q(`SELECT status::text AS s FROM job_work_orders WHERE id = $1`, [orderId]))[0].s === 'RELEASED')
  const sendLot = async (n, add) => {
    await page.locator('[data-jwo-send-out]').click()
    const win = page.locator('[data-mo-job-work-out]')
    await win.waitFor({ timeout: 60_000 })
    await add(win)
    await page.locator('[data-jwo-check-challan]').click()
    const checkView = page.locator('[data-jwo-check]')
    await checkView.waitFor({ timeout: 60_000 })
    const fromTrims = page.locator(`[data-jwo-challan="${trims.name}"]`)
    check(`lot ${n}: Check challan shows one challan from ${trims.name}, 400 buttons, an e-way bill needed`, (await page.locator('[data-jwo-challan]').count()) === 1 && /400/.test(await textOf(fromTrims)) && (await visible(page.locator(`[data-jwo-eway="${trims.name}"]`))), await textOf(checkView))
    await shot(`jo${n === 1 ? 5 : 8}-check-challan`)
    if (n === 1) {
      await page.locator('[data-jwo-send]').click()
      await page.waitForTimeout(800)
      check('…Send out without the e-way bill is stopped, saying why', (await q(`SELECT count(*)::int AS n FROM job_work_challans WHERE "moId" = $1`, [moId]))[0].n === 0 && await visible(page.getByText(/Type its e-way bill number to send it/), 5_000))
    }
    await page.locator(`[data-jwo-eway="${trims.name}"]`).fill(EWAY)
    await page.locator('[data-jwo-send]').click()
    const done = page.locator('[data-jwo-done]')
    const ok = await visible(done, 60_000)
    const number = (await page.locator('[data-jwo-sent]').first().getAttribute('data-jwo-sent').catch(() => '')) ?? ''
    check(`lot ${n}: sent, one challan to print`, ok && (await page.locator('[data-jwo-sent]').count()) === 1 && !!number, number)
    await page.locator('[role="dialog"]').filter({ has: win }).getByRole('button', { name: 'Close' }).first().click()
    await page.waitForTimeout(1200)
    return number
  }
  const lot1 = await sendLot(1, async (win) => {
    check('Send out opens the order’s picking on Kaj Button', (await textOf(page.locator('[data-jwo-target]'))).includes('Kaj Button'))
    const worker = page.locator('[data-jwo-worker]')
    check('…its job worker fixed, as the request asks', (await worker.inputValue().catch(() => '')) === w2.id && (await worker.isDisabled()))
    check('…the buttons only, by their stickers: Issue now offered', !(await textOf(win)).includes(thread.name) && (await visible(page.locator('[data-issue-now-qty]'))))
    await shot('jo4-send-choose')
    await page.locator('[data-issue-now-qty]').fill('400')
    await page.locator('[data-issue-now-apply]').click()
    const going = page.locator(`[data-going="${boxes[0].code}"]`)
    check('…Issue now 400 picks the older box, picked on screen', await visible(going, 30_000) && (await page.locator('[data-going]').count()) === 1 && /scan to check/.test(await textOf(going)), await textOf(page.locator('[data-going-out]')))
    // Picked on the screen is not sent: it is scanned, checked on the phone, or marked with a reason (31 Dec 2026, the owner).
    check('…it waits to be scanned, with Mark without scanning only as the way out', await visible(page.locator('[data-unchecked]')) && await visible(page.locator('[data-mark-no-scan]')), await textOf(page.locator('[data-going-out]')))
    await page.locator('[data-jwo-check-challan]').click()
    await page.waitForTimeout(800)
    check('…Check challan will not go on while it is not scanned, saying why', (await page.locator('[data-jwo-check]').count()) === 0 && await visible(page.getByText(/picked on the screen is not scanned yet/).first(), 5_000))
    const box = page.locator('[data-scan-box]').last()
    await box.fill(boxes[0].code)
    await box.press('Enter')
    check('…scanned, it is checked: nothing waits any more', await visible(page.locator('[data-scanned-count]'), 30_000) && !(await visible(page.locator('[data-unchecked]'), 3_000)) && !/scan to check/.test(await textOf(going)), await textOf(page.locator('[data-going-out]')))
    check('…and the refusal said before is gone', !(await visible(page.getByText(/picked on the screen is not scanned yet/).first(), 2_000)))
    await shot('jo4b-scanned')
  })
  const after1 = await q(`SELECT c.id, c."challanNumber" AS no, c."eWayBillNo" AS eway, c.notes FROM job_work_challans c WHERE c."orderId" = $1 ORDER BY c."createdAt"`, [orderId])
  for (const c of after1) challanIds.push(c.id)
  check('…on the request, with its e-way bill', after1.length === 1 && after1[0].no === lot1 && after1[0].eway === EWAY, after1)
  check('the request reads 400 sent, 400 still to send', (await reads(line.locator('[data-jwo-sent-qty]'), '400')) && (await reads(line.locator('[data-jwo-to-send]'), '400')), await textOf(line))
  await shot('jo6-request-after-lot-1')

  // ── The second lot: added without scanning, a reason from the list ──
  const lot2 = await sendLot(2, async () => {
    await page.locator('[data-no-scan-open]').click()
    const why = page.locator('[data-no-scan-why]')
    const options = await why.locator('option').allInnerTexts().catch(() => [])
    check('Add without scanning asks why, from the list', ['No scanner here', 'Scanner not working', 'Sticker damaged or missing', 'Urgent', 'Other'].every((o) => options.includes(o)), options)
    await page.locator('[data-no-scan-add]').click()
    check('…not added until a reason is picked', (await page.locator('[data-going]').count()) === 0 && await visible(page.getByText(/Pick why it is added without scanning/), 5_000))
    await why.selectOption('No scanner here')
    await shot('jo7-no-scan')
    await page.locator('[data-no-scan-add]').click()
    const going = page.locator(`[data-going="${boxes[1].code}"]`)
    check('…No scanner here adds the newer box, marked so', await visible(going, 30_000) && /Without scanning: No scanner here/.test(await textOf(going)), await textOf(page.locator('[data-going-out]')))
  })
  const after2 = await q(`SELECT c.id, c."challanNumber" AS no, c.notes FROM job_work_challans c WHERE c."orderId" = $1 ORDER BY c."createdAt"`, [orderId])
  for (const c of after2) if (!challanIds.includes(c.id)) challanIds.push(c.id)
  check('…a second challan on the same request', after2.length === 2 && after2[1].no === lot2, after2)
  check('…its note says the box went without scanning, and why', (after2[1]?.notes ?? '').includes(`Sent without scanning: ${boxes[1].code} (No scanner here)`), after2[1]?.notes)
  check('the request reads 800 sent, none left', (await reads(line.locator('[data-jwo-sent-qty]'), '800')) && (await reads(line.locator('[data-jwo-to-send]'), '0')), await textOf(line))
  check('…both challans listed on it', [lot1, lot2].every((n) => n) && (await visible(page.getByText(lot1))) && (await visible(page.getByText(lot2))))
  check('…and both boxes went to the job worker', (await q(`SELECT count(*)::int AS n FROM stock_packages p JOIN warehouses w ON w.id = p."warehouseId" WHERE p.id = ANY($1::text[]) AND w.kind::text = 'JOB_WORK'`, [boxes.map((b) => b.id)]))[0].n === 2)
  await shot('jo9-request-after-lot-2')

  // ── Back on the order: the Job work tab asks too, and shows the request ──
  await page.goto(`${WEB}/production/orders?open=${moId}`)
  await page.getByRole('tab', { name: /Job work/ }).waitFor({ timeout: 120_000 })
  await page.getByRole('tab', { name: /Job work/ }).click()
  const jwPanel = page.getByRole('tabpanel', { name: 'Job work' })
  check('the Job work tab has Request Job Work Out', await visible(jwPanel.locator('[data-request-jwo]'), 60_000))
  const kajRow = jwPanel.locator('table[data-mo-job-work] tbody tr').filter({ hasText: 'Kaj Button' }).first()
  check('…and Kaj Button is no longer Not sent yet', (await visible(kajRow)) && !/Not sent yet/.test(await kajRow.innerText()), await kajRow.innerText().catch(() => ''))
  await shotOf('jo10-job-work-tab', jwPanel)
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
    if (boxes.length) {
      const ids = boxes.map((b) => b.id)
      await q(`UPDATE stock_packages SET "parentId" = NULL WHERE "parentId" = ANY($1::text[])`, [ids])
      await q(`DELETE FROM stock_packages WHERE id = ANY($1::text[])`, [ids])
    }
    if (bomId) await q(`DELETE FROM bom WHERE id = $1`, [bomId])
    if (itemId) await q(`DELETE FROM items WHERE id = $1`, [itemId])
  } catch (e) {
    check('cleanup', false, e.message)
  }
  for (const w of [w1, w2]) await q(`UPDATE suppliers SET "isJobWorker" = $2 WHERE id = $1`, [w.id, w.isJobWorker])
  await q(`UPDATE item_categories SET "issueMode" = $2::"IssueMode" WHERE id = $1`, [cat.id, cat.mode])
  const left = await q(`SELECT (SELECT count(*) FROM bom WHERE "styleId" = $1 AND color = $2)::int AS boms, (SELECT count(*) FROM items WHERE "styleId" = $1 AND color = $2)::int AS items, (SELECT count(*) FROM manufacturing_orders WHERE id = $3)::int AS mos, (SELECT count(*) FROM job_work_challans WHERE id = ANY($4::text[]))::int AS challans, (SELECT count(*) FROM stock_packages WHERE code LIKE $5)::int AS boxes`, [style.id, COLOUR, moId ?? '', challanIds, `PK-ZZJO-${stamp}-%`])
  const catNow = (await q(`SELECT "issueMode"::text AS mode FROM item_categories WHERE id = $1`, [cat.id]))[0]
  check('nothing left behind', left[0].boms + left[0].items + left[0].mos + left[0].challans + left[0].boxes === 0 && Math.abs((await buttonsInTrims()) - before) < 1e-6 && catNow.mode === cat.mode, { ...left[0], mode: catNow.mode })
  await browser.close()
  await db.end()
  console.log(`\n${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
