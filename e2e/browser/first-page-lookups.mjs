// Records past the first page of a list (12 Dec 2026), in Chrome, on the DEMO web (E2E_WEB) → DEMO API
// (E2E_API) → lderp_demo. The masters' list gives at most 200 rows, by name; a window that looked the
// chosen record up in that list lost it past row 200.
//
// - Purchase bill: two suppliers past row 200, set by a service order (not picked from the list):
//   one registered in another state, with TDS — IGST, its payment terms and due date, its TDS section,
//   no PAN warning; one unregistered with no PAN, with TDS — no GST, its TDS section, the PAN warning.
// - Customer-material receipt: a customer past row 200, reopened — the customer box names it.
//
// Makes 200 "ZZTEST Filler" suppliers and 200 "ZZTEST Filler" customers (names that sort after every
// demo name, so the test ones sort past them) and deletes them at the end; the test suppliers and
// customer are switched off at the end. Never saves a bill.
//
//   E2E_WEB=http://localhost:3312 E2E_API=http://localhost:5112/api E2E_EMAIL=… E2E_PASSWORD=… node browser/first-page-lookups.mjs
import { createRequire } from 'node:module'
import { API, WEB, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const token = await adminLogin(db)
const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
const q = async (sql, p = []) => (await db.query(sql, p)).rows
const call = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, connection: 'close' }, body: b ? JSON.stringify(b) : undefined })
  let j = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
let pass = 0, fail = 0
const check = (n, ok, extra) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${String(extra).slice(0, 300)}` : ''}`) }
const stamp = Date.now().toString(36).toUpperCase()
const pad = (n) => String(n).padStart(3, '0')
const SHOTS = process.env.E2E_SHOTS ?? '.'

/** 200 fillers of a master, by name, made if missing and switched on. */
async function fillers(kind, table) {
  const names = Array.from({ length: 200 }, (_, i) => `ZZTEST Filler ${kind === 'suppliers' ? 'Supplier' : 'Customer'} ${pad(i + 1)}`)
  const have = new Map((await q(`SELECT id, name FROM ${table} WHERE name = ANY($1)`, [names])).map((r) => [r.name, r.id]))
  await q(`UPDATE ${table} SET "isActive" = true WHERE name = ANY($1)`, [names])
  const missing = names.filter((n) => !have.has(n))
  // Each with its own code: twenty made at once would race for the next automatic one.
  const codeOf = (name) => `ZZF${kind === 'suppliers' ? 'S' : 'C'}${name.slice(-3)}`
  for (let i = 0; i < missing.length; i += 20) {
    const made = await Promise.all(
      missing.slice(i, i + 20).map((name) => call('POST', `/masters/${kind}`, kind === 'suppliers' ? { name, code: codeOf(name), category: 'OTHER' } : { name, code: codeOf(name), type: 'DOMESTIC' })),
    )
    for (const [j, r] of made.entries()) {
      if (r.status === 201 || r.status === 200) have.set(missing[i + j], r.body.data.id)
      else throw new Error(`could not make ${missing[i + j]}: ${r.status} ${r.body?.message}`)
    }
  }
  return [...have.values()]
}

const made = { supplierFillers: [], customerFillers: [], suppliers: [], customers: [], orders: [] }
const errors = []
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  // ── Data ──
  const company = (await call('GET', '/settings/company')).body.data
  const ours = company.stateCode
  const theirs = ours === '24' ? '27' : '24'
  const tds = (await call('GET', '/masters/tds-sections')).body.data[0]
  const head = (await q(`SELECT i.id FROM items i JOIN item_categories c ON c.id = i."categoryId" WHERE i."isActive" AND c."itemGroup" = 'EXPENSES' ORDER BY i.name LIMIT 1`))[0]
  if (!ours || !tds || !head) throw new Error(`setup: company state ${ours}, TDS section ${tds?.section}, expense head ${head?.id}`)
  made.supplierFillers = await fillers('suppliers', 'suppliers')
  const digits = String(Date.now()).slice(-4)
  const mk = async (body) => {
    const r = await call('POST', '/masters/suppliers', body)
    if (r.status !== 201 && r.status !== 200) throw new Error(`supplier: ${r.status} ${r.body?.message}`)
    made.suppliers.push(r.body.data.id)
    return r.body.data
  }
  const inter = await mk({ name: `ZZTEST Zz Interstate ${stamp}`, category: 'SERVICE', gstin: `${theirs}ZZTPA${digits}F1Z5`, paymentTerms: '30 days', creditDays: 30, tdsSectionId: tds.id })
  const noPan = await mk({ name: `ZZTEST Zz No PAN ${stamp}`, category: 'SERVICE', paymentTerms: '15 days', creditDays: 15, tdsSectionId: tds.id })
  // The list the bill window loads: the first 200 active, by name.
  const listed = (await call('GET', '/masters/suppliers?limit=500&active=true')).body
  check(
    'both test suppliers are past the first 200 the bill window lists',
    listed.data.length === 200 && !listed.data.some((s) => s.id === inter.id || s.id === noPan.id) && listed.pagination.total > 200,
    `${listed.data.length} listed of ${listed.pagination.total}`,
  )
  // A service order for each, sent, so its bill opens with the supplier set.
  const order = async (supplierId) => {
    const r = await call('POST', '/purchase/orders', { supplierId, poType: 'NONE', isService: true, lines: [{ itemId: head.id, qty: 1, unitRate: 10000, gstRate: 18 }] })
    if (r.status !== 201 && r.status !== 200) throw new Error(`service order: ${r.status} ${r.body?.message}`)
    const s = await call('PATCH', `/purchase/orders/${r.body.data.id}/send`)
    if (s.status !== 200) throw new Error(`send: ${s.status} ${s.body?.message}`)
    made.orders.push(r.body.data.id)
    return r.body.data.poNumber
  }
  const poInter = await order(inter.id)
  const poNoPan = await order(noPan.id)

  const page = await browser.newPage({ viewport: { width: 1640, height: 950 } })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript((d) => { localStorage.setItem('access_token', d.accessToken); localStorage.setItem('refresh_token', d.refreshToken); localStorage.setItem('user', JSON.stringify(d.user)); localStorage.setItem('theme', 'light') }, session.data ?? session)

  /** The service order's Book bill: the bill window, with its supplier set by the order. */
  const openBill = async (poNumber) => {
    await page.goto(`${WEB}/purchase/service-orders`, { waitUntil: 'domcontentloaded' })
    // Newest first: the test's own orders are on the first page.
    const row = page.locator('tr', { hasText: poNumber }).first()
    await row.waitFor({ timeout: 180000 })
    await row.getByRole('button', { name: /Book bill/ }).click()
    // A service order's bill is titled "Bill PO-…": found by its Bill Details.
    const form = page.getByRole('dialog').filter({ hasText: 'Bill Details' }).last()
    await form.waitFor({ timeout: 60000 })
    await page.waitForTimeout(3000)
    return form
  }

  // ── Registered, another state, with TDS ──
  {
    const form = await openBill(poInter)
    const supplierBox = (await form.locator('#bill-supplier').innerText()).replace(/\s+/g, ' ')
    check('inter-state supplier past row 200: the supplier box names it', supplierBox.includes(inter.name), supplierBox)
    const text = await form.innerText()
    check('…IGST, not CGST + SGST (another state)', /IGST/.test(text) && !/CGST/.test(text), text.match(/(IGST|CGST|SGST)[^\n]*/g)?.join(' | '))
    const terms = (await form.locator('#bill-terms').innerText()).replace(/\s+/g, ' ')
    check('…its payment terms, from the supplier', /30 days/.test(terms), terms)
    await form.locator('#bill-supplier-date').fill('2026-12-01')
    await page.waitForTimeout(300)
    check('…the due date worked out from them (their bill date + 30)', (await form.locator('#bill-due').inputValue()) === '2026-12-31', await form.locator('#bill-due').inputValue())
    check('…its TDS section, from the supplier', (await form.innerText()).includes(tds.section), tds.section)
    check('…and no PAN warning: its PAN is on file (from its GSTIN)', !/No PAN on this supplier/.test(await form.innerText()))
    await page.screenshot({ path: `${SHOTS}/bill-supplier-past-200-interstate.png` }).catch(() => {})
    await form.getByRole('button', { name: 'Cancel' }).click().catch(() => {})
  }

  // ── Unregistered, no PAN, with TDS ──
  {
    const form = await openBill(poNoPan)
    const supplierBox = (await form.locator('#bill-supplier').innerText()).replace(/\s+/g, ' ')
    check('unregistered supplier past row 200: the supplier box names it', supplierBox.includes(noPan.name), supplierBox)
    const text = await form.innerText()
    check('…no GST: neither IGST nor CGST + SGST', !/IGST/.test(text) && !/CGST/.test(text), text.match(/(IGST|CGST|SGST)[^\n]*/g)?.join(' | '))
    check('…its payment terms, from the supplier', /15 days/.test((await form.locator('#bill-terms').innerText()).replace(/\s+/g, ' ')))
    check('…its TDS section, from the supplier', text.includes(tds.section), tds.section)
    check('…and the PAN check: "No PAN on this supplier"', /No PAN on this supplier/.test(text))
    await page.screenshot({ path: `${SHOTS}/bill-supplier-past-200-no-pan.png` }).catch(() => {})
    await form.getByRole('button', { name: 'Cancel' }).click().catch(() => {})
  }

  // ── Customer-material receipt, reopened, for a customer past row 200 ──
  made.customerFillers = await fillers('customers', 'customers')
  const cust = await call('POST', '/masters/customers', { name: `ZZTEST Zz Customer ${stamp}`, type: 'JOB_WORK' })
  if (cust.status !== 201 && cust.status !== 200) throw new Error(`customer: ${cust.status} ${cust.body?.message}`)
  made.customers.push(cust.body.data.id)
  const custListed = (await call('GET', '/masters/customers?limit=300')).body
  check('the test customer is past the first 200 the receipt window lists', custListed.data.length === 200 && !custListed.data.some((c) => c.id === cust.body.data.id), `${custListed.data.length} of ${custListed.pagination.total}`)
  const fab = (await q(`SELECT id FROM items WHERE "isActive" AND type = 'RAW_MATERIAL' ORDER BY (name = 'ZZTEST Poplin Fabric') DESC, name LIMIT 1`))[0]
  const store = (await q(`SELECT id FROM warehouses WHERE "isActive" AND kind::text <> 'JOB_WORK' AND "departmentId" IS NULL ORDER BY name LIMIT 1`))[0]
  // A draft: reopened from its row with Edit (handing over for QC would ask for the packing first).
  const grn = await call('POST', '/inventory/customer-grn', { action: 'DRAFT', customerId: cust.body.data.id, warehouseId: store.id, challanNumber: `ZZ-${stamp}`, lines: [{ itemId: fab.id, challanQty: 10, receivedQty: 10 }] })
  check('a receipt saved for that customer', grn.status === 201 || grn.status === 200, `${grn.status} ${grn.body?.message}`)
  if (grn.body?.data?.id) {
    await page.goto(`${WEB}/inventory/customer-material`, { waitUntil: 'domcontentloaded' })
    const search = page.getByPlaceholder('Search receipt, challan, item...').first()
    await search.waitFor({ timeout: 180000 })
    await search.fill(grn.body.data.grnNumber)
    // Reopened from its row's actions: Edit (a draft).
    const actions = page.getByRole('button', { name: `Actions for ${grn.body.data.grnNumber}` }).first()
    await actions.waitFor({ timeout: 60000 })
    await actions.click()
    await page.getByRole('menuitem', { name: 'Edit' }).or(page.getByRole('button', { name: 'Edit', exact: true })).first().click()
    const dialog = page.getByRole('dialog').last()
    await dialog.waitFor({ timeout: 60000 })
    await page.waitForTimeout(3000)
    check('reopened, the receipt names its customer past row 200 (not blank)', (await dialog.innerText()).includes(`ZZTEST Zz Customer ${stamp}`), (await dialog.innerText()).slice(0, 300))
    await page.screenshot({ path: `${SHOTS}/customer-material-past-200.png` }).catch(() => {})
  }
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
  const open = browser.contexts().flatMap((c) => c.pages())[0]
  if (open) await open.screenshot({ path: `${SHOTS}/first-page-lookups-failed.png` }).catch(() => {})
} finally {
  await browser.close().catch(() => {})
  // The test's service orders are cancelled (never billed).
  for (const id of made.orders) await call('PATCH', `/purchase/orders/${id}/cancel`, { reason: 'ZZTEST first-page check' })
  // The fillers go for good (every one, this run's or one left by an earlier run): first the empty
  // ledger the accounts made for each, then the filler itself through the masters' own delete.
  // The test suppliers and customer are switched off (they have an order and a receipt).
  for (const [kind, table, col] of [['suppliers', 'suppliers', 'supplierId'], ['customers', 'customers', 'customerId']]) {
    const ids = (await q(`SELECT id FROM ${table} WHERE name LIKE $1`, [`ZZTEST Filler ${kind === 'suppliers' ? 'Supplier' : 'Customer'} %`])).map((r) => r.id)
    if (!ids.length) continue
    await q(
      `DELETE FROM ledgers l WHERE l."${col}" = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM acc_voucher_lines v WHERE v."ledgerId" = l.id)
         AND NOT EXISTS (SELECT 1 FROM acc_bill_refs b WHERE b."ledgerId" = l.id)
         AND NOT EXISTS (SELECT 1 FROM acc_allocation_run_lines a WHERE a."ledgerId" = l.id)`,
      [ids],
    )
    const refused = []
    for (const id of ids) {
      const r = await call('DELETE', `/masters/${kind}/${id}?permanent=true`)
      if (r.status !== 200) refused.push(r.body?.message)
    }
    if (refused.length) console.log(`${refused.length} ${kind} fillers not deleted: ${refused[0]}`)
  }
  if (made.suppliers.length) await q(`UPDATE suppliers SET "isActive" = false WHERE id = ANY($1)`, [made.suppliers])
  if (made.customers.length) await q(`UPDATE customers SET "isActive" = false WHERE id = ANY($1)`, [made.customers])
  const left = (await q(`SELECT (SELECT count(*)::int FROM suppliers WHERE name LIKE 'ZZTEST Filler Supplier %') s, (SELECT count(*)::int FROM customers WHERE name LIKE 'ZZTEST Filler Customer %') c`))[0]
  console.log(`fillers left after the clean-up: ${left.s} suppliers, ${left.c} customers`)
}
console.log(`\n${pass} passed, ${fail} failed`)
await db.end()
await exit(fail ? 1 : 0)
