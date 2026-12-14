// A picked record past the first page of a capped list (docs/16 §16.5, Job Work Out B1–B5; 12 Dec 2026),
// in Chrome, on the DEMO web (E2E_WEB) → DEMO API (E2E_API) → lderp_demo. Each case uses a record that sorts
// past the cap — a real one where the demo has enough, else the list's answer is cut to the cap in the
// browser with the record left off (the screen's request is the same; the demo needs no 200 dummy stores).
// What it makes it cancels at the end.
//
//   E2E_WEB=http://localhost:3314 E2E_API=http://localhost:5114/api E2E_EMAIL=… E2E_PASSWORD=… node browser/capped-lists.mjs
import { createRequire } from 'node:module'
import { API, WEB, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const token = await adminLogin(db)
const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
const q = async (sql, p = []) => (await db.query(sql, p)).rows
const call = async (method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
let pass = 0
let fail = 0
const check = (n, ok, extra) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 300)}` : ''}`)
}
const tidy = []
const errors = []
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1640, height: 950 } })
page.on('pageerror', (e) => errors.push(e.message))
await page.addInitScript((d) => {
  localStorage.setItem('access_token', d.accessToken)
  localStorage.setItem('refresh_token', d.refreshToken)
  localStorage.setItem('user', JSON.stringify(d.user))
  localStorage.setItem('theme', 'light')
}, session)

const worker = (await q(`SELECT id FROM suppliers WHERE name = 'ZZTEST JW Unit A'`))[0]
const emb = (await q(`SELECT id FROM operations WHERE code = 'ZZJWEMB'`))[0]
if (!worker || !emb) {
  console.log('setup failed: run tools/check-job-work-out.ts once first (it makes ZZTEST JW Unit A and ZZJWEMB)')
  await exit(1)
}

try {
  // ── B1: a draft job work order whose MO is past the first 200 open MOs keeps the customer's material theirs ──
  console.log('\nB1 — a draft whose MO is past the first 200')
  const first = new Set(((await call('GET', '/production/orders?open=1&limit=200')).body?.data ?? []).map((m) => m.id))
  const past = (
    await q(`SELECT m.id, m."moNumber", m."customerId" FROM manufacturing_orders m
             WHERE m."isJobWork" AND m."customerId" IS NOT NULL AND m.status::text IN ('DRAFT','RELEASED','IN_PROGRESS','ON_HOLD','PLANNED')
             ORDER BY m."createdAt" ASC LIMIT 400`)
  ).find((m) => !first.has(m.id))
  check('the demo has an open job-work MO past the first 200 open MOs', !!past && first.size === 200, { found: past?.moNumber, firstPage: first.size })
  if (past) {
    const item = (await q(`SELECT id FROM items WHERE name = 'ZZTEST P4 Panel' OR name = 'ZZTEST Front Panel' ORDER BY name LIMIT 1`))[0]
    const made = await call('POST', '/inventory/job-work/orders', {
      jobWorkerId: worker.id,
      operationId: emb.id,
      moId: past.id,
      lines: [{ inputItemId: item.id, plannedQty: 5, ownership: 'CUSTOMER_OWNED', ownerCustomerId: past.customerId }],
    })
    check(`a draft for ${past.moNumber}, the customer's material`, made.status === 201 && made.body?.data?.lines?.[0]?.ownership === 'CUSTOMER_OWNED', [made.status, made.body?.message])
    if (made.status === 201) {
      const id = made.body.data.id
      tidy.push(() => call('POST', `/inventory/job-work/orders/${id}/cancel`, { reason: 'ZZTEST capped-list check' }))
      await page.goto(`${WEB}/inventory/job-work/orders/${id}`, { waitUntil: 'domcontentloaded' })
      await page.getByRole('button', { name: 'Change' }).first().click({ timeout: 180000 })
      const save = page.getByRole('button', { name: /Save changes/ }).last()
      await save.waitFor({ timeout: 60000 }).catch(async () => {
        await page.screenshot({ path: 'shots/capped-b1.png' })
        throw new Error('The Change window did not open (see shots/capped-b1.png)')
      })
      await page.waitForTimeout(3000)
      await save.click()
      await page.waitForTimeout(3000)
      const after = (await call('GET', `/inventory/job-work/orders/${id}`)).body?.data
      check(`B1: saved through the window, the line is still the customer's (${past.moNumber} is past the first 200)`, after?.lines?.[0]?.ownership === 'CUSTOMER_OWNED' && after?.lines?.[0]?.ownerCustomer?.id === past.customerId, after?.lines?.[0])
    }
  }

  // ── B2: Send out from an order's page, when the order is not among the job worker's newest 100 open ones ──
  console.log('\nB2 — Send out from an order past the job worker\'s newest 100')
  const newest = new Set(((await call('GET', `/inventory/job-work/orders/sending?jobWorkerId=${worker.id}`)).body?.data?.orders ?? []).map((o) => o.id))
  const older = (
    await q(`SELECT id, "orderNumber" FROM job_work_orders WHERE "vendorId" = $1 AND source::text = 'STORE' AND status::text IN ('RELEASED','IN_PROGRESS') ORDER BY "createdAt" ASC LIMIT 300`, [worker.id])
  ).find((o) => !newest.has(o.id))
  check('Unit A has an open order past its newest 100', !!older && newest.size === 100, { found: older?.orderNumber, newest: newest.size })
  if (older) {
    const viaApi = ((await call('GET', `/inventory/job-work/orders/sending?jobWorkerId=${worker.id}&orderId=${older.id}`)).body?.data?.orders ?? []).some((o) => o.id === older.id)
    check(`the Send out list brings ${older.orderNumber} along when asked for it`, viaApi)
    await page.goto(`${WEB}/inventory/job-work/orders/${older.id}`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Send out' }).first().click({ timeout: 180000 })
    await page.waitForTimeout(5000)
    const shown = await page.getByRole('dialog').last().innerText().catch(() => '')
    check(`B2: Send out opened from ${older.orderNumber} keeps it picked`, shown.includes(older.orderNumber) && !/not open|no longer open|Pick the order/i.test(shown), shown.slice(0, 300))
    await page.keyboard.press('Escape')
  }

  // ── B3: a roll scanned that is not among the rolls listed (the oldest 500) is read on its own, not refused ──
  console.log('\nB3 — scanning a roll past the oldest 500 listed')
  const most = (
    await q(`SELECT p."itemId", p."warehouseId", w.name AS store, count(*)::int AS n FROM stock_packages p JOIN warehouses w ON w.id = p."warehouseId"
             WHERE p.status::text = 'IN_STOCK' AND p.grade NOT IN ('R','Q') AND p.ownership::text = 'OWNED' AND w."jobWorkerId" IS NULL
             GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 1`)
  )[0]
  const wash = (await q(`SELECT id FROM operations WHERE code = 'ZZJWWSH'`))[0]
  if (most && wash) {
    const o3 = await call('POST', '/inventory/job-work/orders', { jobWorkerId: worker.id, operationId: wash.id, release: true, lines: [{ inputItemId: most.itemId, plannedQty: 5 }] })
    if (o3.status === 201) {
      tidy.push(() => call('POST', `/inventory/job-work/orders/${o3.body.data.id}/cancel`, { reason: 'ZZTEST capped-list check' }))
      // The list as the window asks for it, cut so the newest roll is not on it — as a roll past the oldest 500 is not.
      const full = (await call('GET', `/inventory/job-work/rolls?warehouseId=${most.warehouseId}&itemId=${most.itemId}&ownership=OWNED`)).body?.data?.rolls ?? []
      const late = full[full.length - 1]
      await page.route('**/inventory/job-work/rolls?*', async (route) => {
        const url = new URL(route.request().url())
        if (url.searchParams.get('code')) return route.continue()
        const res = await route.fetch()
        const body = await res.json()
        body.data.rolls = body.data.rolls.filter((r) => r.id !== late.id)
        return route.fulfill({ response: res, json: body })
      })
      await page.goto(`${WEB}/inventory/job-work/orders/${o3.body.data.id}`, { waitUntil: 'domcontentloaded' })
      await page.getByRole('button', { name: 'Send out' }).first().click({ timeout: 180000 })
      const dlg = page.getByRole('dialog').last()
      await dlg.locator('[role=combobox][aria-label="Leaves from"]').click({ timeout: 60000 })
      await page.getByRole('option', { name: new RegExp('^' + most.store) }).first().click()
      const scanBox = dlg.getByLabel('Scan a roll').first()
      await scanBox.waitFor({ timeout: 60000 })
      check(`the list shown leaves ${late.code} off (as past the cap)`, (await dlg.getByLabel(`Send roll ${late.code}`).count()) === 0)
      await scanBox.fill(late.code)
      await scanBox.press('Enter')
      await page.waitForTimeout(3000)
      const tick = dlg.getByLabel(`Send roll ${late.code}`)
      const refused = /is not one of these rolls/.test(await dlg.innerText())
      check(`B3: ${late.code} scanned is read on its own and picked, not refused`, !refused && (await tick.count()) === 1 && (await tick.isChecked()), { refused })
      await page.unroute('**/inventory/job-work/rolls?*')
      await page.keyboard.press('Escape')
    } else check('B3: a test order for the rolls', false, o3.body?.message)
  } else check('B3: the demo has a store holding rolls', false)

  // ── B4: Receive back sets goods to come back into the store they left, even when it is past the first page of stores ──
  console.log('\nB4 — Receive back, the store left from past the first page of stores')
  const panel = (await q(`SELECT i.id FROM items i WHERE i.name = 'ZZTEST P4 Panel'`))[0]
  const fromStore = (await q(`SELECT id, name FROM warehouses WHERE name = 'Fabric Warehouse' AND "isActive"`))[0]
  if (panel && fromStore && wash) {
    const o4 = await call('POST', '/inventory/job-work/orders', { jobWorkerId: worker.id, operationId: wash.id, release: true, lines: [{ inputItemId: panel.id, plannedQty: 2 }] })
    const c4 = o4.status === 201 ? await call('POST', '/inventory/job-work', { jobWorkerId: worker.id, orderId: o4.body.data.id, fromWarehouseId: fromStore.id, lines: [{ itemId: panel.id, qty: 2 }] }) : null
    if (c4 && c4.status === 201) {
      tidy.push(() => call('POST', `/inventory/job-work/orders/${o4.body.data.id}/cancel`, { reason: 'ZZTEST capped-list check' }))
      tidy.push(() => call('PATCH', `/inventory/job-work/${c4.body.data.id}/cancel`, { reason: 'ZZTEST capped-list check' }))
      // The stores as the window asks for them: the store left from is off the first page, and on a second when asked.
      const allStores = (await call('GET', '/masters/warehouses?limit=200&active=true')).body?.data ?? []
      const theStore = allStores.find((w) => w.id === fromStore.id)
      await page.route('**/masters/warehouses?*', async (route) => {
        const url = new URL(route.request().url())
        const res = await route.fetch()
        const body = await res.json()
        if (url.searchParams.get('page') === '2') return route.fulfill({ response: res, json: { ...body, data: theStore ? [theStore] : [], pagination: { ...(body.pagination ?? {}), page: 2, pages: 2 } } })
        const rows = (body.data ?? []).filter((w) => w.id !== fromStore.id)
        return route.fulfill({ response: res, json: { ...body, data: rows, pagination: { ...(body.pagination ?? {}), total: rows.length + 1, pages: 2 } } })
      })
      await page.goto(`${WEB}/inventory/job-work/orders/${o4.body.data.id}`, { waitUntil: 'domcontentloaded' })
      await page.getByRole('button', { name: 'Receive back' }).first().click({ timeout: 180000 })
      const dlg = page.getByRole('dialog').last()
      // Until the line's store box has filled in (the stores are read page by page).
      const boxes = dlg.locator('[role=combobox][aria-label="Into store: ZZTEST P4 Panel"]')
      await boxes.first().waitFor({ timeout: 60000 })
      const filled = async () => (await boxes.evaluateAll((els) => els.every((e) => (e.textContent || '').trim().length > 0)))
      for (let t = 0; t < 40 && !(await filled()); t++) await page.waitForTimeout(500)
      await page.waitForTimeout(1500)
      const combos = await dlg.locator('[role=combobox]').evaluateAll((els) => els.map((e) => ({ label: e.getAttribute('aria-label') || '', text: (e.textContent || '').trim() })))
      // This order's line (the window lists every line still out at the job worker; others left from other stores).
      const storeBoxes = combos.filter((c) => c.label === 'Into store: ZZTEST P4 Panel')
      check(`B4: the goods are set to come back into ${fromStore.name}, the store they left (off the first page)`, storeBoxes.length > 0 && storeBoxes.every((c) => c.text.startsWith(fromStore.name)), combos)
      await page.unroute('**/masters/warehouses?*')
      await page.keyboard.press('Escape')
    } else check('B4: a test challan from the store', false, [o4.status, o4.body?.message, c4?.status, c4?.body?.message])
  } else check('B4: setup (ZZTEST P4 Panel in Fabric Warehouse)', false)

  // ── B5: a job worker's store past the first page of stores still shows on their supplier record ──
  console.log("\nB5 — a job worker's store past the first page")
  const ownStore = (await q(`SELECT id, name FROM warehouses WHERE "jobWorkerId" = $1 AND "isActive" ORDER BY code LIMIT 1`, [worker.id]))[0]
  if (ownStore) {
    const every = (await call('GET', '/masters/warehouses?limit=200&active=true')).body?.data ?? []
    const theirs = every.find((w) => w.id === ownStore.id)
    await page.route('**/masters/warehouses?*', async (route) => {
      const url = new URL(route.request().url())
      const res = await route.fetch()
      const body = await res.json()
      if (url.searchParams.get('page') === '2') return route.fulfill({ response: res, json: { ...body, data: theirs ? [theirs] : [], pagination: { ...(body.pagination ?? {}), page: 2, pages: 2 } } })
      const rows = (body.data ?? []).filter((w) => w.id !== ownStore.id)
      return route.fulfill({ response: res, json: { ...body, data: rows, pagination: { ...(body.pagination ?? {}), total: rows.length + 1, pages: 2 } } })
    })
    await page.goto(`${WEB}/masters/suppliers`, { waitUntil: 'domcontentloaded' })
    const search = page.getByPlaceholder(/Search/i).first()
    await search.waitFor({ timeout: 180000 })
    await search.fill('ZZTEST JW Unit A')
    await page.waitForTimeout(2500)
    const row = page.locator('tbody tr').filter({ hasText: 'ZZTEST JW Unit A' }).first()
    await row.waitFor({ timeout: 60000 })
    const editInRow = row.getByRole('button', { name: /Edit/i })
    if (await editInRow.count()) await editInRow.first().click()
    else await row.click()
    await page.waitForTimeout(4000)
    const text = await page.locator('body').innerText()
    check(`B5: ${ownStore.name} shows as their store, not "no store yet" (it is off the first page of stores)`, text.includes(ownStore.name) && !/They have no store yet/.test(text), text.match(/.{0,80}(no store yet|job work\)).{0,80}/)?.[0] ?? text.slice(0, 200))
    await page.unroute('**/masters/warehouses?*')
    await page.keyboard.press('Escape')
  } else check('B5: setup (ZZTEST JW Unit A has a store)', false)

  // ── High (capped-lists audit): Goods Receipt starts each line in the PO's delivery store, even past the first page of stores ──
  console.log('\nGoods Receipt — the PO delivery store past the first page of stores')
  const po = (
    await q(`SELECT o.id, o."poNumber", w.id AS "storeId", w.name AS store FROM purchase_orders o JOIN warehouses w ON w.id = o."deliveryWarehouseId"
             WHERE o.status::text IN ('SENT','PARTIALLY_RECEIVED') AND w."isActive" ORDER BY o."createdAt" DESC LIMIT 1`)
  )[0]
  if (po) {
    const allStores = (await call('GET', '/masters/warehouses?limit=200')).body?.data ?? []
    const theStore = allStores.find((w) => w.id === po.storeId)
    await page.route('**/masters/warehouses?*', async (route) => {
      const url = new URL(route.request().url())
      const res = await route.fetch()
      const body = await res.json()
      if (url.searchParams.get('page') === '2') return route.fulfill({ response: res, json: { ...body, data: theStore ? [theStore] : [], pagination: { ...(body.pagination ?? {}), page: 2, pages: 2 } } })
      const rows = (body.data ?? []).filter((w) => w.id !== po.storeId)
      return route.fulfill({ response: res, json: { ...body, data: rows, pagination: { ...(body.pagination ?? {}), total: rows.length + 1, pages: 2 } } })
    })
    await page.goto(`${WEB}/purchase/grn?receive=${po.id}`, { waitUntil: 'domcontentloaded' })
    const lineBoxes = page.locator('[role=combobox][aria-label^="Location for "]')
    await lineBoxes.first().waitFor({ timeout: 180000 })
    for (let t = 0; t < 40 && !(await lineBoxes.evaluateAll((els) => els.every((e) => (e.textContent || '').trim().length > 0))); t++) await page.waitForTimeout(500)
    await page.waitForTimeout(1500)
    const shown = await lineBoxes.evaluateAll((els) => els.map((e) => (e.textContent || '').trim()))
    check(`Goods Receipt: ${po.poNumber}'s lines start in ${po.store}, its delivery store (off the first page of stores)`, shown.length > 0 && shown.every((t) => t === po.store), shown)
    await page.unroute('**/masters/warehouses?*')
    await page.keyboard.press('Escape')
  } else check('Goods Receipt: the demo has an open PO with a delivery store', false)
  // ── M4 (capped-lists audit): a debit note's godown past the first page of stores is named, not "Not taken out of stock" ──
  console.log('\nM4 — a debit note from a receipt whose store is past the first page')
  // A draft debit note of the check's own that names a godown (the demo's have none), opened for correction (?review=).
  const p4panel = (await q(`SELECT id FROM items WHERE name = 'ZZTEST P4 Panel'`))[0]
  const fabricStore = (await q(`SELECT id, name FROM warehouses WHERE name = 'Fabric Warehouse' AND "isActive"`))[0]
  const madeNote = p4panel && fabricStore
    ? await call('POST', '/purchase/notes', {
        reason: 'PURCHASE_RETURN', issuedBy: 'OUR_COMPANY', docType: 'OUR_DEBIT_NOTE', supplierId: worker.id, warehouseId: fabricStore.id,
        withoutBillReason: 'ZZTEST capped-list check', noteDate: new Date().toISOString(), lines: [{ itemId: p4panel.id, qty: 1, unitPrice: 38, gstRate: 0 }],
      })
    : null
  if (madeNote && madeNote.status >= 400) console.log('M4 setup:', madeNote.status, madeNote.body?.message)
  const grn = madeNote?.body?.data?.id ? { grnNumber: madeNote.body.data.noteNumber, storeId: fabricStore.id, store: fabricStore.name } : null
  if (grn) tidy.push(() => call('DELETE', `/purchase/notes/${madeNote.body.data.id}`))
  if (grn) {
    const stores4 = (await call('GET', '/masters/warehouses?limit=200')).body?.data ?? []
    const its = stores4.find((w) => w.id === grn.storeId)
    await page.route('**/masters/warehouses?*', async (route) => {
      const url = new URL(route.request().url())
      const res = await route.fetch()
      const body = await res.json()
      if (url.searchParams.get('page') === '2') return route.fulfill({ response: res, json: { ...body, data: its ? [its] : [], pagination: { ...(body.pagination ?? {}), page: 2, pages: 2 } } })
      const rows = (body.data ?? []).filter((w) => w.id !== grn.storeId)
      return route.fulfill({ response: res, json: { ...body, data: rows, pagination: { ...(body.pagination ?? {}), total: rows.length + 1, pages: 2 } } })
    })
    await page.goto(`${WEB}/purchase/debit-notes?q=${grn.grnNumber}&review=${grn.grnNumber}`, { waitUntil: 'domcontentloaded' })
    // The draft opens with its Godown box.
    const box4 = page.locator('#note-warehouse')
    await box4.waitFor({ timeout: 90000 }).catch(async () => {
      await page.screenshot({ path: 'shots/capped-m4.png' })
      throw new Error(`The note window did not open for ${grn.grnNumber} (see shots/capped-m4.png)`)
    })
    for (let t = 0; t < 40 && !((await box4.textContent()) ?? '').trim(); t++) await page.waitForTimeout(500)
    await page.waitForTimeout(2500)
    const said = ((await box4.textContent()) ?? '').trim()
    check(`M4: debit note ${grn.grnNumber} names ${grn.store} as the godown they left (off the first page of stores)`, said.includes(grn.store) && !/Not taken out of stock/.test(said), said)
    await page.unroute('**/masters/warehouses?*')
    await page.keyboard.press('Escape')
  } else check('M4: the demo has a debit note naming a godown', false)

  // ── M3 (capped-lists audit): an open PO past the first page of open orders stays on the Goods Receipt queue ──
  console.log('\nM3 — an open PO past the first page of open orders')
  // The open PO that heads the queue, as the list itself gives it.
  const oldPo = ((await call('GET', '/purchase/orders?status=SENT&limit=100')).body?.data ?? [])[0]
  if (oldPo) {
    // The PO as the list gives it, kept from the first answer and served on a second page.
    let kept = null
    await page.route('**/purchase/orders?*', async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get('status') !== 'SENT') return route.continue()
      const res = await route.fetch()
      const body = await res.json()
      if (url.searchParams.get('page') === '2') {
        return route.fulfill({ response: res, json: { ...body, data: kept ? [kept] : [], pagination: { ...(body.pagination ?? {}), page: 2, pages: 2 } } })
      }
      kept = (body.data ?? []).find((o) => o.id === oldPo.id) ?? kept
      const rows = (body.data ?? []).filter((o) => o.id !== oldPo.id)
      return route.fulfill({ response: res, json: { ...body, data: rows, pagination: { ...(body.pagination ?? {}), total: rows.length + 1, pages: 2 } } })
    })
    await page.goto(`${WEB}/purchase/grn`, { waitUntil: 'domcontentloaded' })
    await page.getByText(/Waiting|Still due|Due to arrive|still due/i).first().waitFor({ timeout: 180000 }).catch(() => undefined)
    await page.waitForTimeout(6000)
    await page.screenshot({ path: 'shots/capped-m3.png' })
    const body3 = await page.locator('body').innerText()
    check(`M3: ${oldPo.poNumber}, open and past the first page of open orders, is still on the Goods Receipt queue`, body3.includes(oldPo.poNumber), body3.slice(0, 200))
    await page.unroute('**/purchase/orders?*')
  } else check('M3: the demo has an open PO', false)
  // ── M1 (capped-lists audit): "Expenses" past the first page of categories — the expense heads still show ──
  console.log('\nM1 — the Expenses category past the first page of categories')
  const cats = (await call('GET', '/masters/item-categories?limit=200')).body?.data ?? []
  const expensesCat = cats.find((c) => !c.parentId && /^expenses?$/i.test(c.name) && c.isActive !== false) ?? cats.find((c) => /expense/i.test(c.name))
  if (expensesCat) {
    // As a real cap would: the list, in its own order, cut just before "Expenses" — it and all after it on a second page.
    let after1 = []
    await page.route('**/masters/item-categories?*', async (route) => {
      const url = new URL(route.request().url())
      const res = await route.fetch()
      const body = await res.json()
      if (url.searchParams.get('page') === '2') return route.fulfill({ response: res, json: { ...body, data: after1, pagination: { ...(body.pagination ?? {}), page: 2, pages: 2 } } })
      const all = body.data ?? []
      const at = all.findIndex((c) => c.id === expensesCat.id)
      after1 = at >= 0 ? all.slice(at) : []
      const rows = at >= 0 ? all.slice(0, at) : all
      return route.fulfill({ response: res, json: { ...body, data: rows, pagination: { ...(body.pagination ?? {}), total: all.length, pages: 2 } } })
    })
    // Which category the page lists the heads of: it must be "Expenses" itself, found on the second page.
    const askedFor = new Set()
    const listen = (req) => {
      const u = new URL(req.url())
      if (u.pathname.endsWith('/masters/items') && u.searchParams.get('categoryId')) askedFor.add(u.searchParams.get('categoryId'))
    }
    page.on('request', listen)
    await page.goto(`${WEB}/masters/expense-heads`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(8000)
    page.off('request', listen)
    const text1 = await page.locator('body').innerText()
    check(
      `M1: with "${expensesCat.name}" off the first page of categories, Expense Heads lists the heads of "${expensesCat.name}" itself`,
      askedFor.has(expensesCat.id) && !/Add the first one/.test(text1),
      { askedFor: [...askedFor], expenses: expensesCat.id },
    )
    await page.unroute('**/masters/item-categories?*')
  } else check('M1: the demo has an Expenses category', false)
  // ── M2 (capped-lists audit): a credit note opened for an invoice past the newest 200 has it picked ──
  console.log('\nM2 — a credit note for an invoice past the first page of invoices')
  const invs = ((await call('GET', '/sales/invoices?limit=200')).body?.data ?? []).filter((i) => i.status !== 'CANCELLED')
  const inv = invs[Math.min(5, invs.length - 1)]
  if (inv) {
    let rest2 = []
    await page.route('**/sales/invoices?*', async (route) => {
      const url = new URL(route.request().url())
      const res = await route.fetch()
      const body = await res.json()
      if (url.searchParams.get('page') === '2') return route.fulfill({ response: res, json: { ...body, data: rest2, pagination: { ...(body.pagination ?? {}), page: 2, pages: 2 } } })
      const all = body.data ?? []
      const at = all.findIndex((i) => i.id === inv.id)
      rest2 = at >= 0 ? all.slice(at) : []
      return route.fulfill({ response: res, json: { ...body, data: at >= 0 ? all.slice(0, at) : all, pagination: { ...(body.pagination ?? {}), total: all.length, pages: 2 } } })
    })
    await page.goto(`${WEB}/sales/returns?invoice=${inv.id}`, { waitUntil: 'domcontentloaded' })
    const pick = page.locator('#cn-invoice')
    await pick.waitFor({ timeout: 180000 })
    await page.waitForTimeout(6000)
    const shown2 = ((await pick.textContent()) ?? '').trim()
    check(`M2: the credit note opened for ${inv.invoiceNumber} (past the first page of invoices) has it picked`, shown2.includes(inv.invoiceNumber) && !/Choose the invoice/.test(shown2), shown2)
    await page.unroute('**/sales/invoices?*')
    await page.keyboard.press('Escape')
  } else check('M2: the demo has sales invoices', false)
} finally {
  for (const t of tidy.reverse()) await t().catch(() => undefined)
  await browser.close()
}
if (errors.length) console.log('page errors:', errors.slice(0, 5).join(' | '))
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
