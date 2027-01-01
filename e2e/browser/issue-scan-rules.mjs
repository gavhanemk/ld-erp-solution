// Issue only by scanning, or with a reason (31 Dec 2026, the owner: "No material should be issued without valid
// scanning or authorised manual issue with a selected reason … Check all issue entry points, including Bulk Issue").
// In a browser, on the DEMO only (E2E_WEB, E2E_API, lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD (the demo's
// Admin, who may approve their own requisition).
//
// For the run: a department of its own (so the list shows only these requisitions), two packets of buttons in the
// trims store (an older 30, a newer 50), and two approved requisitions from that department —
//   A: 40 buttons and 5 poly bags (a packing item kept on stickers, with none on this stock), B: 3 poly bags.
//   · The server: a typed issue of the poly bags, or of the buttons, with no reason is refused; nothing goes.
//   · Bulk issue: ticking both and pressing Scan and issue issues nothing by itself — it opens A's own Issue window,
//     "Bulk issue · 1 of 2". Issue now 40 picks the older packet (30) and 10 of the newer, picked on the screen;
//     Check slip will not go on until they are scanned. The older is scanned; the newer is marked without scanning
//     with a reason. The 5 poly bags need a reason too ("no sticker on it in store"). Then the slip, then Issue.
//   · The packets read 0 (older, empty) and 40 (newer); the newer's move and the poly bags' stock record say why.
//   · Closed, B's window opens ("2 of 2"); closed without issuing, the table says nothing left the store for B.
// After: everything the run made is deleted (its stock moves too, so the store's figures are as they were).
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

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

const itemOf = async (code) => (await q(`SELECT id, name FROM items WHERE code = $1`, [code]))[0]
const [button, polybag] = await Promise.all(['BTN-PLY-001', 'PKG-POLY-001'].map(itemOf))
const trims = (await q(`SELECT id, name FROM warehouses WHERE code = 'WH-TRIM'`))[0]
const packing = (await q(`SELECT id, "companyId" FROM departments WHERE code = 'PKG'`))[0]
if (!button || !polybag || !trims || !packing) { console.log('The demo is missing BTN-PLY-001, PKG-POLY-001, WH-TRIM or the Packing department.'); await exit(2) }
if ((await q(`SELECT 1 FROM stock_packages WHERE "itemId" = ANY($1::text[]) AND status::text = 'IN_STOCK'`, [[button.id, polybag.id]])).length) {
  console.log('The demo already has stickers on these buttons or poly bags; this check makes its own. Reset the demo first.')
  await exit(2)
}
const stamp = Date.now().toString(36).toUpperCase()
const inTrims = async (itemId) => Number((await q(`SELECT COALESCE(SUM("inQty" - "outQty"), 0)::float AS n FROM stock_ledger WHERE "itemId" = $1 AND "warehouseId" = $2`, [itemId, trims.id]))[0].n)
const before = { button: await inTrims(button.id), polybag: await inTrims(polybag.id) }
const issuedOn = async (mrId) => (await q(`SELECT COALESCE(SUM(l."issuedQty"), 0)::float AS n FROM material_requisition_lines l WHERE l."mrId" = $1`, [mrId]))[0].n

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

const deptId = `zziss${stamp.toLowerCase()}`
const deptName = `ZZ Issue check ${stamp}`
const boxes = []
const mrs = []
try {
  // ── Setup: a department of its own, two packets of buttons, two approved requisitions ──
  await q(`INSERT INTO departments (id, "companyId", name, code, "isActive") VALUES ($1, $2, $3, $4, true)`, [deptId, packing.companyId, deptName, `ZZI${stamp}`.slice(0, 20)])
  for (const [k, qty, days] of [[1, 30, 10], [2, 50, 2]]) {
    const id = `zzisbox${stamp.toLowerCase()}${k}`
    await q(`INSERT INTO stock_packages (id, code, "itemId", "warehouseId", "initialQty", qty, "sourceType", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $5, 'STOCK', now() - ($6 || ' days')::interval, now())`, [id, `PK-ZZIS-${stamp}-${k}`, button.id, trims.id, qty, String(days)])
    boxes.push({ id, code: `PK-ZZIS-${stamp}-${k}` })
  }
  const raise = async (lines) => {
    const mr = must(await A('POST', '/inventory/requisitions', { departmentId: deptId, lines: lines.map((l) => ({ ...l, warehouseId: trims.id })) }), 'raise')
    mrs.push(mr)
    must(await A('PATCH', `/inventory/requisitions/${mr.id}/approve`, {}), `approve ${mr.mrNumber}`)
    return mr
  }
  const mrA = await raise([{ itemId: button.id, requestedQty: 40 }, { itemId: polybag.id, requestedQty: 5 }])
  const mrB = await raise([{ itemId: polybag.id, requestedQty: 3 }])
  const lineOf = (mr, itemId) => mr.lines.find((l) => l.itemId === itemId || l.item?.id === itemId)
  console.log(`setup: ${mrA.mrNumber} (40 buttons, 5 poly bags), ${mrB.mrNumber} (3 poly bags), packets ${boxes.map((b) => b.code).join(', ')}`)

  // ── The server: nothing typed out of a sticker item without a reason ──
  const noWhy = await A('POST', `/inventory/requisitions/${mrB.id}/issue`, { lines: [{ lineId: lineOf(mrB, polybag.id).id, warehouseId: trims.id, issueQty: 3 }] })
  check('server: poly bags with no sticker, typed with no reason, are refused', noWhy.status === 400 && noWhy.body?.code === 'NO_SCAN_REASON', noWhy.body)
  const empty = await A('POST', `/inventory/requisitions/${mrB.id}/issue`, {})
  check('…and so is the issue that names nothing (it used to say "Issued")', empty.status === 400 && empty.body?.code === 'NOTHING_TO_ISSUE', empty.body)
  const btnTyped = await A('POST', `/inventory/requisitions/${mrA.id}/issue`, { lines: [{ lineId: lineOf(mrA, button.id).id, warehouseId: trims.id, issueQty: 40 }] })
  check('…and buttons typed with no reason', btnTyped.status === 400 && btnTyped.body?.code === 'NO_SCAN_REASON', btnTyped.body)
  check('…nothing went', (await issuedOn(mrA.id)) === 0 && (await issuedOn(mrB.id)) === 0 && (await inTrims(polybag.id)) === before.polybag)

  // ── Bulk issue: both ticked; Scan and issue opens each one's own Issue window, nothing issued from here ──
  await page.goto(`${WEB}/inventory/requisitions?q=${encodeURIComponent(deptName)}`)
  const bulkBtn = page.locator('[data-bulk-issue]')
  await bulkBtn.waitFor({ timeout: 120_000 })
  for (let i = 0; i < 40 && !/\(2\)/.test(await textOf(bulkBtn)); i++) await page.waitForTimeout(500)
  check('the list shows the two, Bulk issue (2)', /\(2\)/.test(await textOf(bulkBtn)), await textOf(bulkBtn))
  await bulkBtn.click()
  const run = page.getByRole('button', { name: /Scan and issue \d+ materials?/ }).first()
  await visible(run, 60_000)
  await page.getByLabel('Select all', { exact: true }).check()
  check('Bulk issue says it scans: Scan and issue 3 materials', /Scan and issue 3 materials/.test(await textOf(run)), await textOf(run))
  await shot('is1-bulk-table')
  await run.click()
  const banner = page.locator('[data-bulk-issue-queue]')
  check('…it opens a requisition’s own Issue window: Bulk issue · 1 of 2', await visible(banner, 60_000) && /1 of 2/.test(await textOf(banner)), await textOf(banner))
  check('…and nothing was issued by pressing it', (await issuedOn(mrA.id)) === 0 && (await issuedOn(mrB.id)) === 0)
  const firstIsA = (await textOf(banner)).includes(`${mrA.mrNumber} ·`)

  /** B's window: closed without issuing anything. */
  const leaveB = async (at) => {
    check(`${mrB.mrNumber}’s Issue window: ${at} of 2`, (await textOf(banner)).includes(`${at} of 2`) && (await textOf(banner)).includes(`${mrB.mrNumber} ·`), await textOf(banner))
    await page.getByRole('button', { name: 'Close' }).first().click()
  }
  /** A's window: the buttons scanned (and one marked with a reason), the poly bags with a reason, then issued. */
  const issueA = async (at) => {
    check(`${mrA.mrNumber}’s Issue window: ${at} of 2`, await visible(banner.filter({ hasText: `${at} of 2` }), 60_000) && (await textOf(banner)).includes(`${mrA.mrNumber} ·`), await textOf(banner))
    // The buttons: Issue now 40 picks the older packet whole and 10 of the newer, picked on the screen.
    await page.locator(`[data-issue-item="BTN-PLY-001"]`).first().click()
    await page.locator('[data-issue-now-qty]').fill('40')
    await page.locator('[data-issue-now-apply]').click()
    const older = page.locator(`[data-going="${boxes[0].code}"]`)
    const newer = page.locator(`[data-going="${boxes[1].code}"]`)
    check('Issue now 40: the older packet (30) and 10 of the newer, picked on the screen', await visible(older, 30_000) && await visible(newer) && /scan to check/.test(await textOf(older)), await textOf(page.locator('[data-going-out]')))
    await shot('is2-picked')
    await page.locator('[data-issue-check-slip]').click()
    await page.waitForTimeout(800)
    check('…Check slip will not go on while they are not scanned, saying why', (await page.locator('[data-issue-check]').count()) === 0 && await visible(page.getByText(/picked on the screen are not scanned yet/).first(), 5_000))
    const box = page.locator('[data-scan-box]').last()
    await box.fill(boxes[0].code)
    await box.press('Enter')
    for (let i = 0; i < 30 && /scan to check/.test(await textOf(older)); i++) await page.waitForTimeout(500)
    check('the older packet scanned: checked', !/scan to check/.test(await textOf(older)), await textOf(older))
    // The newer packet: no scan — the emergency way, a reason from the list.
    await page.locator('[data-mark-no-scan]').click()
    check('…marking the other without scanning needs a reason', /scan to check/.test(await textOf(newer)) && await visible(page.locator('[data-unchecked] .warn-text', { hasText: 'Pick a reason' }), 5_000), await textOf(page.locator('[data-unchecked]')))
    await page.locator('[data-why-pick="mark"]').selectOption('Sticker damaged or missing')
    await page.locator('[data-mark-no-scan]').click()
    for (let i = 0; i < 20 && !/Without scanning/.test(await textOf(newer)); i++) await page.waitForTimeout(500)
    check('…with Sticker damaged or missing it is marked so', /Without scanning: Sticker damaged or missing/.test(await textOf(newer)), await textOf(newer))
    await shot('is3-scanned-and-marked')

    // The poly bags: no sticker on this stock — issued as it is only with a reason.
    await page.locator(`[data-issue-item="PKG-POLY-001"]`).first().click()
    const typedNo = page.locator('[data-typed-no-sticker]')
    check('poly bags: no sticker on it in store, so a reason is asked for', await visible(typedNo, 30_000), await textOf(page.locator('[data-issue-panel]')))
    const qtyBox = page.getByLabel(`${polybag.name} quantity to issue`, { exact: true })
    if ((await qtyBox.inputValue().catch(() => '')) !== '5') await qtyBox.fill('5')
    await page.locator('[data-issue-check-slip]').click()
    await page.waitForTimeout(800)
    check('…Check slip will not go on without the reason', (await page.locator('[data-issue-check]').count()) === 0 && await visible(page.getByText(/has no sticker in store/).first(), 5_000))
    await page.locator('[data-why-pick="typed"]').selectOption('No scanner here')
    await shot('is4-typed-why')
    await page.locator('[data-issue-check-slip]').click()
    check('with the reason: the slip to check', await visible(page.locator('[data-issue-check]'), 60_000))
    await shot('is5-slip')
    await page.locator('[data-issue-confirm]').click()
    check('Issue: done', await visible(page.locator('[data-issue-done]'), 60_000))
    await shot('is6-issued')

    // What the store's records say.
    const pk = await q(`SELECT id, qty::float AS qty, status::text AS status FROM stock_packages WHERE id = ANY($1::text[])`, [boxes.map((b) => b.id)])
    const pkOf = (id) => pk.find((p) => p.id === id)
    check('the older packet is empty (30 went); the newer keeps 40 of its 50', pkOf(boxes[0].id)?.qty === 0 && pkOf(boxes[0].id)?.status === 'EMPTY' && pkOf(boxes[1].id)?.qty === 40, pk)
    const moves = await q(`SELECT "packageId", qty::float AS qty, notes FROM stock_package_moves WHERE "packageId" = ANY($1::text[]) AND "referenceId" = $2`, [boxes.map((b) => b.id), mrA.id])
    const newerMove = moves.find((m) => m.packageId === boxes[1].id)
    check('…the newer’s move says it went without scanning, and why', /issued without scanning: Sticker damaged or missing/.test(newerMove?.notes ?? ''), moves)
    check('…the older’s does not', !/without scanning/.test(moves.find((m) => m.packageId === boxes[0].id)?.notes ?? 'x'), moves)
    const bagOut = await q(`SELECT "outQty"::float AS qty, notes FROM stock_ledger WHERE "itemId" = $1 AND "referenceId" = $2`, [polybag.id, mrA.id])
    check('the 5 poly bags went, and their stock record says why', bagOut.length === 1 && bagOut[0].qty === 5 && /issued without a sticker: No scanner here/.test(bagOut[0].notes ?? ''), bagOut)
    check(`${mrA.mrNumber}: 40 buttons and 5 poly bags issued`, (await issuedOn(mrA.id)) === 45)
    await page.getByRole('button', { name: 'Close' }).first().click()
  }
  if (firstIsA) {
    await issueA(1)
    await visible(banner.filter({ hasText: '2 of 2' }), 60_000)
    await leaveB(2)
  } else {
    await leaveB(1)
    await issueA(2)
  }

  // ── Back on the table: how each went ──
  const resultB = page.locator(`[data-result-mr="${mrB.mrNumber}"]`)
  check(`back on the table: ${mrB.mrNumber} says nothing left the store`, await visible(resultB, 60_000) && /closed without issuing: nothing left the store/.test(await textOf(resultB)), await textOf(page.locator('[data-results-table]')))
  check(`…${mrA.mrNumber} says it was issued`, /Issued/i.test(await textOf(page.locator(`[data-result-mr="${mrA.mrNumber}"]`))), await textOf(page.locator(`[data-result-mr="${mrA.mrNumber}"]`)))
  check(`…and ${mrB.mrNumber} really has nothing issued`, (await issuedOn(mrB.id)) === 0)
  await shot('is7-results')

  // ── One QR for all, on the store phone: Can't scan needs a reason; a typed line carries the desk's ──
  const mrC = await raise([{ itemId: button.id, requestedQty: 20 }, { itemId: polybag.id, requestedQty: 2 }])
  const list = must(await A('POST', `/inventory/requisitions/${mrC.id}/pick-lists`, {
    stickers: [{ packageId: boxes[1].id, lineId: lineOf(mrC, button.id).id, qty: 20 }],
    lines: [{ lineId: lineOf(mrC, polybag.id).id, warehouseId: trims.id, issueQty: 2, unscannedReason: 'Urgent' }],
  }), 'the phone list')
  const phone = await ctx.newPage()
  phone.on('pageerror', (e) => errors.push(e.message))
  await phone.setViewportSize({ width: 420, height: 860 })
  await phone.goto(`${WEB}/inventory/issue-pick?mr=${encodeURIComponent(mrC.id)}&p=${encodeURIComponent(list.id)}`)
  const bagRow = phone.locator('[data-pick-material="PKG-POLY-001"] [data-pick-row]')
  check('phone: the poly bags show the desk’s reason, No sticker: Urgent', await visible(bagRow, 120_000) && /No sticker: Urgent/.test(await textOf(bagRow)), await textOf(bagRow))
  await phone.locator(`[data-pick-hand="${boxes[1].code}"]`).click()
  await phone.getByRole('button', { name: 'Tick it' }).click()
  check('…Can’t scan, Tick it with no reason: not ticked, it asks why', await visible(phone.getByRole('alert').filter({ hasText: 'Pick a reason' }), 5_000) && (await phone.locator(`[data-pick-hand="${boxes[1].code}"]`).count()) === 1)
  await phone.locator('[data-why-pick="hand"]').selectOption('Scanner not working')
  await phone.screenshot({ path: SHOTS ? `${SHOTS}/is8-phone-why.png` : undefined }).catch(() => {})
  await phone.getByRole('button', { name: 'Tick it' }).click()
  const boxRow = phone.locator(`[data-pick-row="${boxes[1].code}"]`)
  check('…with Scanner not working it is ticked by hand, the reason shown', await visible(boxRow.getByText('By hand: Scanner not working'), 5_000), await textOf(boxRow))
  await phone.locator('[data-pick-material="PKG-POLY-001"] [data-pick-hand]').click()
  await phone.locator('[data-pick-issue]').click()
  check('…Issue on the phone: done', await visible(phone.locator('[data-pick-done]'), 60_000), await textOf(phone.locator('[data-pick-bar]')))
  await phone.screenshot({ path: SHOTS ? `${SHOTS}/is9-phone-done.png` : undefined }).catch(() => {})
  const newerNow = (await q(`SELECT qty::float AS qty FROM stock_packages WHERE id = $1`, [boxes[1].id]))[0]?.qty
  const phoneMove = (await q(`SELECT notes FROM stock_package_moves WHERE "packageId" = $1 AND "referenceId" = $2`, [boxes[1].id, mrC.id]))[0]
  check('…the newer packet down to 20, its move saying why it was not scanned', newerNow === 20 && /issued without scanning: Scanner not working/.test(phoneMove?.notes ?? ''), { newerNow, phoneMove })
  const bagC = await q(`SELECT "outQty"::float AS qty, notes FROM stock_ledger WHERE "itemId" = $1 AND "referenceId" = $2`, [polybag.id, mrC.id])
  check('…the 2 poly bags went with the desk’s reason on their stock record', bagC.length === 1 && bagC[0].qty === 2 && /issued without a sticker: Urgent/.test(bagC[0].notes ?? ''), bagC)
  await phone.close()
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) {
  check('the run finished', false, e.message)
  await shot('is-failed').catch(() => {})
} finally {
  // ── Cleanup: everything the run made, its stock moves too ──
  try {
    const mrIds = mrs.map((m) => m.id)
    const boxIds = boxes.map((b) => b.id)
    const kids = boxIds.length ? (await q(`SELECT id FROM stock_packages WHERE "parentId" = ANY($1::text[])`, [boxIds])).map((r) => r.id) : []
    const allBoxes = [...boxIds, ...kids]
    if (mrIds.length) {
      const vouchers = (await q(`SELECT id FROM acc_vouchers WHERE "sourceId" = ANY($1::text[])`, [mrIds])).map((r) => r.id)
      if (vouchers.length) {
        await q(`DELETE FROM acc_voucher_lines WHERE "voucherId" = ANY($1::text[])`, [vouchers])
        await q(`DELETE FROM acc_vouchers WHERE id = ANY($1::text[])`, [vouchers])
      }
      await q(`DELETE FROM stock_package_moves WHERE "referenceId" = ANY($1::text[])`, [mrIds])
      await q(`DELETE FROM package_handovers WHERE "referenceId" = ANY($1::text[])`, [mrIds])
      await q(`DELETE FROM stock_ledger WHERE "referenceId" = ANY($1::text[])`, [mrIds])
      for (const t of ['issue_pick_lists', 'stock_reservations', 'stock_reallocations']) await q(`DELETE FROM ${t} WHERE "mrId" = ANY($1::text[])`, [mrIds])
      await q(`DELETE FROM material_requisition_lines WHERE "mrId" = ANY($1::text[])`, [mrIds])
      await q(`DELETE FROM material_requisitions WHERE id = ANY($1::text[])`, [mrIds])
    }
    if (allBoxes.length) {
      await q(`DELETE FROM stock_package_moves WHERE "packageId" = ANY($1::text[])`, [allBoxes])
      await q(`DELETE FROM package_handovers WHERE "packageId" = ANY($1::text[])`, [allBoxes])
      await q(`UPDATE stock_packages SET "parentId" = NULL WHERE "parentId" = ANY($1::text[])`, [boxIds])
      await q(`DELETE FROM stock_packages WHERE id = ANY($1::text[])`, [allBoxes])
    }
    await q(`DELETE FROM departments WHERE id = $1`, [deptId])
    const now = { button: await inTrims(button.id), polybag: await inTrims(polybag.id) }
    check('nothing left behind: the trims store’s buttons and poly bags as they were', now.button === before.button && now.polybag === before.polybag, { before, now })
  } catch (e) {
    check('cleanup', false, e.message)
  }
  await browser.close().catch(() => {})
  await db.end().catch(() => {})
  console.log(`${pass} passed, ${fail} failed`)
  await exit(fail ? 1 : 0)
}
