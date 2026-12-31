// BOM Part 1 of Job Work (docs/superpowers/plans/2026-12-30-job-work-part1-bom.md) in a browser, on the DEMO only
// (E2E_WEB, E2E_API, lderp_demo). Signs in as E2E_EMAIL / E2E_PASSWORD.
//
// A new BOM for LD-SH-2605 Indigo (a style with a route and no BOM): a material's rate and process start empty;
// Use from Item puts in the Item Master's rate; a material left without a rate is named. On costing, a job work row
// takes a process and a job worker; Complete outsource replaces it with one row, and the Job Work section shows what
// goes out and what stays with us (Final QC and Packing). The BOM's detail and print show the job worker and a dash
// for the material with no rate; approving it is refused. An approved demo BOM still shows its own rates.
//
// It marks one demo supplier Job worker for the run and puts it back after; the draft BOM it makes is deleted.
// Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const STYLE = 'LD-SH-2605'
const COLOUR = 'Indigo'
const FABRIC = 'FAB-DEN-001'
const SNAP = 'BTN-SNP-001'

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const token = await adminLogin(db)
const A = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}

const style = (await q(`SELECT id FROM styles WHERE code = $1`, [STYLE]))[0]
if (!style) { console.log(`Style ${STYLE} is not in the demo database (seed it with "pnpm --filter @ld-erp/database seed:demo").`); await exit(2) }
if ((await q(`SELECT 1 FROM bom WHERE "styleId" = $1 AND color = $2`, [style.id, COLOUR])).length) {
  console.log(`${STYLE} ${COLOUR} already has a BOM; this check makes a new one. Delete it or reset the demo first.`)
  await exit(2)
}
const snap = (await q(`SELECT "standardRate"::float AS rate FROM items WHERE code = $1`, [SNAP]))[0]
// The demo's own suppliers, their state set (the e-way bill reads it): not one added by hand while testing.
const worker = (await q(`SELECT id, name, "isJobWorker" FROM suppliers WHERE "isActive" AND state IS NOT NULL ORDER BY code LIMIT 1`))[0]
await q(`UPDATE suppliers SET "isJobWorker" = true WHERE id = $1`, [worker.id])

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
const confirms = []
page.on('dialog', (d) => { confirms.push(d.message()); d.accept().catch(() => {}) })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const shot = async (name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 30_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const dlg = () => page.locator('[role=dialog]').filter({ has: page.locator('h1,h2,h3') }).last()
// A search dropdown: click it, type, pick the option that starts with (or holds) the text.
/** The one on screen of several matches (a form can draw a control twice, one of them hidden). */
const onScreen = async (loc) => {
  const n = await loc.count()
  for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i)
  return loc.first()
}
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
let bomId = null
let newWorker = null

try {
  // ── New BOM: materials ──
  await page.goto(`${WEB}/masters/bom`)
  await page.getByRole('button', { name: 'New BOM' }).first().click({ timeout: 120_000 })
  const d = dlg()
  await pick(d.locator('#bom-style'), STYLE)
  // A style with one colour ticks it by itself; otherwise tick it.
  const chip = d.locator('#bom-colour').getByRole('button', { name: COLOUR })
  await chip.waitFor({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  // The style's own routing, opened over the BOM to change, and closed again with the BOM as it was (30 Dec 2026).
  const editRouting = d.getByRole('button', { name: 'Edit routing' })
  check('the style’s own routing can be edited from the BOM', await visible(editRouting))
  await editRouting.click()
  const routingTitle = page.getByRole('heading', { name: /^Edit Denim shirt/ })
  check('…it opens over the BOM', await visible(routingTitle))
  await page.waitForTimeout(1200)
  const routingName = await page.locator('#routing-name').inputValue().catch(() => '')
  check('…keeping the routing’s own name', routingName === 'Denim shirt — washed after stitching', routingName)
  await shot('bom0-edit-routing')
  await page.getByRole('dialog').filter({ has: routingTitle }).getByRole('button', { name: 'Cancel', exact: true }).last().click()
  check('…and closes back to the BOM, still open', (await visible(d.locator('#bom-style'))) && !(await routingTitle.count()))
  // Line 1, the snap button: its rate and process start empty; Use from Item gives the rate.
  await pick(d.locator('[aria-label="New material item"]'), SNAP)
  const snapName = (await q(`SELECT name FROM items WHERE code = $1`, [SNAP]))[0].name
  const rate1 = await onScreen(d.locator(`[aria-label^="${snapName} rate"]`))
  check('a material picked: its rate box stays empty', (await rate1.inputValue()) === '', await rate1.inputValue())
  const proc1 = await (await onScreen(d.locator(`[aria-label="${snapName} process"]`))).innerText().catch(() => '')
  check('…and its process is not filled in', !/cutting|stitching|kaj|finishing|washing|packing/i.test(proc1), proc1)
  const useItem = d.getByRole('button', { name: 'Use from Item' })
  check('…with Use from Item under the rate', await visible(useItem))
  await shot('bom1-new-line-empty-rate')
  await (await onScreen(useItem)).click()
  check('Use from Item puts in the Item Master’s rate', Number(await rate1.inputValue()) === snap.rate, `${await rate1.inputValue()} vs ${snap.rate}`)
  check('…and the link goes once the box holds that rate', !(await d.getByRole('button', { name: 'Use from Item' }).count()))
  await (await onScreen(d.locator(`[aria-label^="${snapName} quantity per piece"]`))).fill('8')
  // Line 2, the denim: left without a rate.
  await d.getByRole('button', { name: 'Add material' }).first().click()
  await page.waitForTimeout(500)
  await pick(d.locator('[aria-label="New material category"]'), 'Fabric')
  await pick(d.locator('[aria-label="New material item"]'), FABRIC)
  const fabName = (await q(`SELECT name FROM items WHERE code = $1`, [FABRIC]))[0].name
  await (await onScreen(d.locator(`[aria-label^="${fabName} quantity per piece"]`))).fill('1.6')
  check('a material left without a rate is named, with what to do', await visible(d.getByText(/no rate yet — type one, or use Use from Item/)))
  await shot('bom2-materials')
  await d.getByRole('button', { name: 'Save and continue' }).click()
  check('the materials save and the costing step opens', await visible(dlg().getByRole('button', { name: 'Add job work' })))
  for (let i = 0; i < 40 && !bomId; i++) {
    bomId = (await q(`SELECT id FROM bom WHERE "styleId" = $1 AND color = $2`, [style.id, COLOUR]))[0]?.id ?? null
    if (!bomId) await page.waitForTimeout(500)
  }
  const lines = bomId ? await q(`SELECT i.code, l."unitCost"::float AS rate FROM bom_lines l JOIN items i ON i.id = l."componentItemId" WHERE l."bomId" = $1`, [bomId]) : []
  check('…the snap button keeps the rate Use from Item gave', lines.find((l) => l.code === SNAP)?.rate === snap.rate, JSON.stringify(lines))
  check('…and the denim is stored with no rate, not the item’s', lines.some((l) => l.code === FABRIC) && lines.find((l) => l.code === FABRIC).rate === null, JSON.stringify(lines))

  // ── Costing: a job work row, then Complete outsource ──
  const c = dlg()
  await c.getByRole('button', { name: 'Add job work' }).first().click()
  await pick(c.locator('[aria-label="Job work process"]').first(), 'Kaj Button')
  const workerBox = c.locator('[aria-label="Job worker for Kaj Button"]')
  check('a job work row asks for its job worker', await visible(workerBox))
  await pick(workerBox, worker.name.slice(0, 12), worker.name)
  await c.locator('[aria-label="Kaj Button rate for one piece"]').fill('2.5')
  await shot('bom3-job-work-row')
  await c.getByRole('button', { name: 'Complete outsource' }).click()
  check('Complete outsource asks before replacing the process rows', confirms.some((m) => /Replace the 1 job work row/.test(m)), confirms.join(' | '))
  check('…leaving one Complete outsource row', (await c.locator('[aria-label="Job work process"]').count()) === 0 && (await visible(c.getByText('Complete outsource', { exact: true }))))
  const kept = await (await onScreen(c.locator('[aria-label="Job worker for Complete outsource"]'))).evaluate((el) => ('value' in el ? `${el.value} ${el.innerText ?? ''}` : el.innerText)).catch(() => '')
  check('…keeping the one job worker the rows named', kept.includes(worker.id) || kept.includes(worker.name), kept)
  // A new job worker, added from the row without leaving the BOM (30 Dec 2026, the owner).
  const newName = `ZZTEST Job Worker ${Date.now().toString(36).toUpperCase()}`
  const completeWorker = await onScreen(c.locator('[aria-label="Job worker for Complete outsource"]'))
  await completeWorker.click()
  await page.keyboard.type(newName)
  await page.getByRole('button', { name: /as a new job worker/ }).first().click({ timeout: 10_000 })
  const supplierForm = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /Job worker/i }) }).last()
  check('Add a job worker opens the supplier form over the BOM', await visible(supplierForm.getByRole('button', { name: /^Save/ })))
  check('…with Job worker ticked', await supplierForm.getByRole('checkbox', { name: /Job Worker/i }).first().isChecked().catch(() => false))
  await shot('bom3b-add-job-worker')
  await supplierForm.getByRole('button', { name: /^Save/ }).last().click()
  let added = null
  for (let i = 0; i < 30 && !added; i++) {
    added = (await q(`SELECT id, name, "isJobWorker", "isActive" FROM suppliers WHERE name = $1`, [newName]))[0] ?? null
    if (!added) await page.waitForTimeout(500)
  }
  check('…saved as an active job worker', !!added && added.isJobWorker && added.isActive, JSON.stringify(added))
  if (added) newWorker = added
  await page.waitForTimeout(800)
  const nowPicked = await completeWorker.evaluate((el) => ('value' in el ? `${el.value} ${el.innerText ?? ''}` : el.innerText)).catch(() => '')
  check('…and picked on the row, the BOM still open', !!added && (nowPicked.includes(added.id) || nowPicked.includes(newName)), nowPicked)
  const cover = (await c.getByText('Goes out:').first().locator('..').innerText().catch(() => '')) + ' | ' + (await c.getByText('Stays with us:').first().locator('..').innerText().catch(() => ''))
  check('the section shows what goes out: cutting to finishing', /Goes out:.*Cutting.*Stitching.*Washing.*Kaj Button.*Finishing/.test(cover), cover)
  check('…and what stays with us: Final QC and Packing', /Stays with us:\s*Final QC, Packing/.test(cover), cover)
  await c.locator('[aria-label="Complete outsource rate for one piece"]').fill('95')
  await shot('bom4-complete-outsource')
  await c.getByRole('button', { name: 'Save and continue' }).click()
  await page.waitForTimeout(2000)
  const rows = bomId ? await q(`SELECT name, kind::text, "supplierId", "operationId", "completeOutsource" c, value::float v FROM bom_cost_lines WHERE "bomId" = $1`, [bomId]) : []
  const jw = rows.filter((r) => r.kind === 'JOB_WORK')
  check('the costing saves one Complete outsource row with its job worker and rate', jw.length === 1 && jw[0].c && jw[0].supplierId === (newWorker ?? worker).id && jw[0].v === 95 && jw[0].operationId === null, JSON.stringify(rows))

  // ── Detail and print ──
  await page.keyboard.press('Escape').catch(() => {})
  await page.goto(`${WEB}/print/bom/${bomId}`)
  const printed = await page.locator('body').innerText({ timeout: 60_000 }).catch(() => '')
  await page.waitForTimeout(2500)
  const printText = await page.locator('body').innerText()
  check('the print shows the Complete outsource row and its job worker', /Complete outsource/.test(printText) && printText.includes(`Job work · ${(newWorker ?? worker).name}`), printText.slice(0, 300) || printed.slice(0, 300))
  await shot('bom5-print')

  await page.goto(`${WEB}/masters/bom`)
  const row = page.getByRole('row').filter({ hasText: COLOUR }).filter({ hasText: /Draft/ }).first()
  await row.waitFor({ timeout: 120_000 })
  await row.locator('td').first().locator('button').first().click()
  await page.waitForTimeout(1500)
  const detail = page.getByText('Labour, Job Work and Overheads', { exact: false }).first()
  check('the BOM’s detail opens', await visible(detail))
  const detailText = await page.locator('main').innerText()
  check('…its job work row reads “Complete outsource · <job worker>”', detailText.includes(`Complete outsource · ${(newWorker ?? worker).name}`), '')
  await shot('bom6-detail')

  // ── Approve refused while a material has no rate ──
  const ap = await A('PATCH', `/masters/bom/${bomId}/approve`, {})
  check('approving it is refused while the denim has no rate', ap.status === 409 && /Use from Item/.test(JSON.stringify(ap.body)), `${ap.status} ${JSON.stringify(ap.body).slice(0, 200)}`)

  // ── An approved demo BOM keeps its own rates ──
  const old = (await q(`SELECT b.id FROM bom b JOIN styles s ON s.id = b."styleId" WHERE s.code = 'LD-SH-2601' AND b.color = 'White' AND b.status = 'APPROVED' LIMIT 1`))[0]
  if (old) {
    const before = (await q(`SELECT "unitCost"::float r FROM bom_lines WHERE "bomId" = $1`, [old.id])).map((b) => b.r).sort((a, b) => a - b)
    const got = await A('GET', `/masters/bom/${old.id}`)
    const after = (got.body?.data?.lines ?? []).map((l) => (l.unitCost == null ? null : Number(l.unitCost))).sort((a, b) => a - b)
    check('an approved demo BOM still reads its own stored rates', before.length > 0 && JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} / ${JSON.stringify(after)}`)
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300))
} catch (e) {
  check('the walk ran to the end', false, e.message.split('\n')[0])
  await shot('bom-failed').catch(() => {})
} finally {
  await browser.close().catch(() => {})
  if (bomId) {
    const del = await A('DELETE', `/masters/bom/${bomId}?permanent=true`)
    if (del.status >= 300) console.log(`(could not delete the draft BOM ${bomId}: ${del.status})`)
  }
  await q(`UPDATE suppliers SET "isJobWorker" = $2 WHERE id = $1`, [worker.id, worker.isJobWorker])
  // The job worker this run added: removed, or switched off if something now points at it.
  // Saving a job worker also makes its store (Masters → Warehouses); that goes first.
  if (newWorker) {
    await q(`DELETE FROM warehouses WHERE "jobWorkerId" = $1`, [newWorker.id])
      .then(() => q(`DELETE FROM suppliers WHERE id = $1`, [newWorker.id]))
      .catch(() => q(`UPDATE suppliers SET "isActive" = false WHERE id = $1`, [newWorker.id]))
  }
  await db.end()
}
console.log(`DONE: ${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
