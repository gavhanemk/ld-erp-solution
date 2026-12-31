// One QR for all on a Job Work Out (31 Dec 2026, the owner: "Generate one combined QR. Scanning it should process all
// selected stickers together, just like scanning each sticker individually"). In a browser, on the DEMO only (E2E_WEB,
// E2E_API, lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD (the demo's Admin).
//
// LD-SH-2605 Indigo gets, for the run, a finished item, an approved BOM whose buttons are for Kaj Button at a demo job
// worker in another state, and a released stock order for 100 pieces (800 buttons), made Some processes outside. Its
// Job Work Out request is asked and approved. The buttons go by their stickers: two boxes of 400 in the trims store.
//   · Send out: Issue now 800 picks both boxes on the screen. Check challan will not go on unscanned; Send from phone
//     does: Check challan with Send from phone as its button and no Send out. Without the e-way bill it stops; with
//     it the QR opens, and the list is kept for the order.
//   · A send that is not the desk's list is refused (LIST_CHANGED) and nothing goes.
//   · The phone opens the list: both boxes, Send stopped until each is checked. The older box scanned, the newer one
//     ticked by hand, which asks a reason from the list. The vehicle changed on the phone. Send: one challan, with
//     the desk's e-way bill and the phone's vehicle; its note names the box sent without scanning, and why.
//   · The desk sees it sent and shows the challan; the list sent again is refused (LIST_ISSUED); the phone link
//     opened again says Already sent.
// After: the challan cancelled (the buttons come back), then everything the run made deleted, and the category's
// issue way and the suppliers' Job worker ticks put back. Screenshots to E2E_SHOTS.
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

let orderId = null
try {
  // ── Setup: the colour's finished item, its BOM (buttons for Kaj Button, outside at ₹4), a released order ──
  itemId = `zzjp${stamp.toLowerCase()}`
  const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'ld_erp' AND table_name = 'items' ORDER BY ordinal_position`)).map((r) => r.column_name)
  const over = { id: '$1', code: '$2', name: '$3', styleId: '$4', color: '$5', createdAt: 'now()', updatedAt: 'now()' }
  await q(`INSERT INTO items (${cols.map((c) => `"${c}"`).join(', ')}) SELECT ${cols.map((c) => over[c] ?? `"${c}"`).join(', ')} FROM items WHERE code = 'FG-SHRT-001'`, [itemId, `ZZ-FG-JP-${stamp}`, `Test denim shirt ${COLOUR}`, style.id, COLOUR])
  const bom = must(await A('POST', '/masters/bom', {
    styleId: style.id, color: COLOUR, version: `ZZ-JP-${stamp}`, notes: 'mo-job-work-out-phone browser check',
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
    const id = `zzjpbox${stamp.toLowerCase()}${k}`
    await q(`INSERT INTO stock_packages (id, code, "itemId", "warehouseId", "initialQty", qty, "sourceType", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, 400, 400, 'STOCK', now() - ($5 || ' days')::interval, now())`, [id, `PK-ZZJP-${stamp}-${k}`, button.id, trims.id, String(days)])
    boxes.push({ id, code: `PK-ZZJP-${stamp}-${k}` })
  }

  // The order's Job Work Out request, asked and approved (the request page itself is checked by mo-job-work-out.mjs).
  const asked = must(await A('POST', `/production/orders/${moId}/job-work-out/request`, { target: `op:${kaj.id}`, jobWorkerId: w2.id }), 'request')
  orderId = asked.id
  must(await A('POST', `/inventory/job-work/orders/${orderId}/release`, {}), 'approve')

  // ── The desk: Issue now 800 picks both boxes on the screen; Send from phone takes it to Check challan ──
  await page.goto(`${WEB}/inventory/job-work/orders/${orderId}`)
  await page.locator('[data-jwo-send-out]').waitFor({ timeout: 120_000 })
  await page.locator('[data-jwo-send-out]').click()
  const win = page.locator('[data-mo-job-work-out]')
  await win.waitFor({ timeout: 60_000 })
  await page.locator('[data-issue-now-qty]').waitFor({ timeout: 60_000 })
  await page.locator('[data-issue-now-qty]').fill('800')
  await page.locator('[data-issue-now-apply]').click()
  check('Issue now 800 picks both boxes, picked on the screen', await visible(page.locator(`[data-going="${boxes[1].code}"]`), 30_000) && (await page.locator('[data-going]').count()) === 2, await textOf(page.locator('[data-going-out]')))
  await page.locator('[data-jwo-check-challan]').click()
  await page.waitForTimeout(800)
  check('…Check challan will not go on while they are not scanned', (await page.locator('[data-jwo-check]').count()) === 0 && await visible(page.getByText(/not scanned yet/).first(), 5_000))
  const phoneChoose = page.locator('[data-jwo-phone-choose]')
  check('…Send from phone is offered at the foot of the window', await visible(phoneChoose))
  await shot('jp1-choose')
  await phoneChoose.click()
  const checkView = page.locator('[data-jwo-check]')
  check('Send from phone goes to Check challan: one challan from the trims store, 800 buttons', await visible(checkView, 60_000) && (await page.locator('[data-jwo-challan]').count()) === 1 && /800/.test(await textOf(page.locator(`[data-jwo-challan="${trims.name}"]`))), await textOf(checkView))
  check('…its button is Send from phone, with no Send out while the boxes are not scanned', await visible(page.locator('[data-jwo-phone]')) && (await page.locator('[data-jwo-send]').count()) === 0)
  await page.locator('[data-jwo-phone]').click()
  await page.waitForTimeout(800)
  const lists = async () => q(`SELECT id, "mrId", "issuedAt", "issuedById", result FROM issue_pick_lists WHERE "moId" = $1 ORDER BY "createdAt"`, [moId])
  check('…without the e-way bill it stops, saying why, and keeps no list', (await lists()).length === 0 && await visible(page.getByText(/Type its e-way bill number to send it/).first(), 5_000))
  await page.locator(`[data-jwo-eway="${trims.name}"]`).fill(EWAY)
  await shot('jp2-check-challan')
  await page.locator('[data-jwo-phone]').click()
  const qrWin = page.locator('[data-phone-qr]')
  check('…with it, the QR opens', await visible(qrWin, 30_000))
  check('…headed Send from the phone', await visible(page.getByText(/Send from the phone ·/).first()))
  const saved = await lists()
  check('…the list is kept for the order, not a requisition', saved.length === 1 && saved[0].mrId === null && !saved[0].issuedAt, saved)
  const href = (await page.locator('[data-phone-link]').getAttribute('href')) ?? ''
  check('…its link opens the phone page for this order', href.includes(`/inventory/issue-pick?mo=${encodeURIComponent(moId)}&p=${saved[0]?.id}`), href)
  await shot('jp3-qr')

  // ── A send that is not the desk's list is refused, and nothing goes ──
  const kept = must(await A('GET', `/production/orders/${moId}/job-work-out/pick-lists/${saved[0].id}`), 'read the list')
  const base = { target: kept.target, jobWorkerId: kept.jobWorker.id, eWayBillNo: EWAY, pickListId: kept.id, lines: [] }
  const changed = await A('POST', `/production/orders/${moId}/job-work-out`, { ...base, requestId: `jp-${stamp}-1`, stickers: kept.stickers.slice(0, 1).map((s) => ({ packageId: s.packageId, lineId: s.lineId, qty: s.qty })) })
  const challansNow = async () => q(`SELECT id, "challanNumber" AS no, "eWayBillNo" AS eway, "vehicleNo" AS vehicle, notes FROM job_work_challans WHERE "orderId" = $1 ORDER BY "createdAt"`, [orderId])
  check('a send that is not the desk\'s list is refused (LIST_CHANGED), nothing sent', changed.status === 409 && changed.body?.code === 'LIST_CHANGED' && (await challansNow()).length === 0 && !(await lists())[0].issuedAt, changed.body)

  // ── The store phone: the list, each box checked, then Send ──
  const phone = await ctx.newPage()
  phone.on('pageerror', (e) => errors.push(`phone: ${e.message}`))
  await phone.setViewportSize({ width: 412, height: 900 })
  await phone.goto(href)
  const rowsOnPhone = phone.locator('[data-pick-row]')
  check('the phone opens the send: Send out · the order, to the job worker', await visible(phone.getByText(`Send out · ${kept.moNumber}`), 120_000) && (await textOf(phone.locator('[data-pick-send-to]'))).includes(w2.name), await textOf(phone.locator('[data-pick-send-to]')))
  check('…both boxes listed', (await rowsOnPhone.count()) === 2 && await visible(phone.locator(`[data-pick-row="${boxes[0].code}"]`)) && await visible(phone.locator(`[data-pick-row="${boxes[1].code}"]`)))
  check('…the desk\'s e-way bill shown with the dispatch', (await textOf(phone.locator('[data-pick-dispatch]'))).includes(EWAY), await textOf(phone.locator('[data-pick-dispatch]')))
  await phone.locator('[data-pick-issue]').click()
  check('…Send is stopped until each box is checked', await visible(phone.locator('[data-pick-missing]'), 5_000) && (await challansNow()).length === 0)
  const scanBox = phone.getByLabel("Scan a box's sticker")
  await scanBox.fill(boxes[0].code)
  await scanBox.press('Enter')
  check('…the older box scanned: checked', await visible(phone.getByText(`${boxes[0].code} checked.`), 10_000) && (await textOf(phone.locator('[data-pick-count]'))).startsWith('1 of 2'), await textOf(phone.locator('[data-pick-count]')))
  await phone.locator(`[data-pick-hand="${boxes[1].code}"]`).click()
  const tick = phone.getByRole('button', { name: 'Tick it' })
  await tick.waitFor({ timeout: 10_000 })
  await tick.click()
  check('…ticked by hand, it asks a reason from the list first', await visible(phone.getByText('Pick a reason.'), 5_000) && (await textOf(phone.locator('[data-pick-count]'))).startsWith('1 of 2'))
  await phone.locator('[data-why-pick="hand"]').selectOption('Sticker damaged or missing')
  await tick.click()
  check('…with a reason, the newer box is ticked by hand', (await textOf(phone.locator(`[data-pick-row="${boxes[1].code}"]`))).includes('By hand: Sticker damaged or missing') && (await textOf(phone.locator('[data-pick-count]'))).startsWith('2 of 2'), await textOf(phone.locator(`[data-pick-row="${boxes[1].code}"]`)))
  await phone.locator('[data-pick-vehicle]').fill('MH04AB1234')
  await phone.screenshot({ path: SHOTS ? `${SHOTS}/jp4-phone.png` : undefined, fullPage: true }).catch(() => {})
  await phone.locator('[data-pick-issue]').click()
  check('Send on the phone: sent, one challan to print', await visible(phone.locator('[data-pick-done]'), 60_000) && (await phone.locator('[data-pick-challans] li').count()) === 1, await textOf(phone.locator('body')))
  await phone.screenshot({ path: SHOTS ? `${SHOTS}/jp5-phone-sent.png` : undefined, fullPage: true }).catch(() => {})
  const sent = await challansNow()
  for (const c of sent) challanIds.push(c.id)
  check('…one challan on the request, with the desk\'s e-way bill and the phone\'s vehicle', sent.length === 1 && sent[0].eway === EWAY && sent[0].vehicle === 'MH04AB1234', sent)
  check('…its note names the box sent without scanning, and why; not the scanned one', (sent[0]?.notes ?? '').includes(`Sent without scanning: ${boxes[1].code} (Sticker damaged or missing)`) && !(sent[0]?.notes ?? '').includes(boxes[0].code), sent[0]?.notes)
  check('…both boxes went to the job worker', (await q(`SELECT count(*)::int AS n FROM stock_packages p JOIN warehouses w ON w.id = p."warehouseId" WHERE p.id = ANY($1::text[]) AND w.kind::text = 'JOB_WORK'`, [boxes.map((b) => b.id)]))[0].n === 2)
  const doneList = (await lists())[0]
  check('…the list is sent, by whom, with its challan', !!doneList.issuedAt && !!doneList.issuedById && doneList.result?.challans?.[0]?.challanNumber === sent[0]?.no, doneList)

  // ── The desk sees it sent ──
  const deskDone = page.locator('[data-jwo-done]')
  check('the desk sees it sent and shows the challan', await visible(deskDone, 30_000) && (await page.locator(`[data-jwo-sent="${sent[0]?.no}"]`).count()) === 1, await textOf(win))
  await shot('jp6-desk-sent')

  // ── Sent once ──
  const again = await A('POST', `/production/orders/${moId}/job-work-out`, { ...base, requestId: `jp-${stamp}-2`, stickers: kept.stickers.map((s) => ({ packageId: s.packageId, lineId: s.lineId, qty: s.qty })) })
  check('the list sent again is refused (LIST_ISSUED), nothing more sent', again.status === 409 && again.body?.code === 'LIST_ISSUED' && (await challansNow()).length === 1, again.body)
  await phone.goto(href)
  check('…the phone link opened again says Already sent, with its challan', await visible(phone.locator('[data-pick-already]'), 60_000) && (await textOf(phone.locator('[data-pick-challans]'))).includes(sent[0]?.no ?? '?'), await textOf(phone.locator('body')))
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) {
  check('the run finished', false, e.message)
  await shot('jp-failed').catch(() => {})
} finally {
  try {
    for (const id of challanIds) must(await A('PATCH', `/inventory/job-work/${id}/cancel`, { reason: 'mo-job-work-out-phone browser check: cleaning up' }), 'cancel the challan')
    check('cancelled, the buttons are back in the trims store', Math.abs((await buttonsInTrims()) - before) < 1e-6, { before, now: await buttonsInTrims() })
    if (moId) await q(`DELETE FROM issue_pick_lists WHERE "moId" = $1`, [moId])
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
      const closed = await A('POST', `/production/orders/${moId}/close`, { reason: 'mo-job-work-out-phone browser check: cleaning up' })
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
  const left = await q(`SELECT (SELECT count(*) FROM bom WHERE "styleId" = $1 AND color = $2)::int AS boms, (SELECT count(*) FROM items WHERE "styleId" = $1 AND color = $2)::int AS items, (SELECT count(*) FROM manufacturing_orders WHERE id = $3)::int AS mos, (SELECT count(*) FROM job_work_challans WHERE id = ANY($4::text[]))::int AS challans, (SELECT count(*) FROM stock_packages WHERE code LIKE $5)::int AS boxes, (SELECT count(*) FROM issue_pick_lists WHERE "moId" = $3)::int AS lists`, [style.id, COLOUR, moId ?? '', challanIds, `PK-ZZJP-${stamp}-%`])
  const catNow = (await q(`SELECT "issueMode"::text AS mode FROM item_categories WHERE id = $1`, [cat.id]))[0]
  check('nothing left behind', left[0].boms + left[0].items + left[0].mos + left[0].challans + left[0].boxes + left[0].lists === 0 && Math.abs((await buttonsInTrims()) - before) < 1e-6 && catNow.mode === cat.mode, { ...left[0], mode: catNow.mode })
  await browser.close()
  await db.end()
  console.log(`\n${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
