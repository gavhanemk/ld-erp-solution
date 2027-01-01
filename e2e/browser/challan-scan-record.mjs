// Send out on its own (Inventory → Job Work Out → Send out), in Chrome, on the DEMO web (E2E_WEB) → DEMO API
// (E2E_API) → lderp_demo (1 Jan 2027): how each roll went is kept and printed.
//   · our own poplin kept on stickers, typed past what has no sticker: the line asks why it goes without scanning;
//   · a roll ticked, not scanned, says "Ticked" and asks why; Send out stops until a reason is picked;
//   · a roll scanned says "Scanned"; scanning a ticked roll confirms it;
//   · the preview and the saved challan say Scanned / By hand with the reason, roll by roll; the list says Sent.
// It sends two of the poplin rolls tools/seed-job-work-demo.ts (set H) leaves in WH-FAB, for real.
//
//   E2E_WEB=http://localhost:3301 E2E_API=http://localhost:5101/api E2E_EMAIL=… E2E_PASSWORD=… node browser/challan-scan-record.mjs
import { createRequire } from 'node:module'
import { API, WEB, demoDb, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const session = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) }).then((r) => r.json())
const q = async (sql, p = []) => (await db.query(sql, p)).rows
let pass = 0
let fail = 0
const check = (n, ok, extra) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 300)}` : ''}`)
}
const SHOTS = process.env.E2E_SHOTS || null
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
const shot = async (name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 20_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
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

// The newest set's poplin rolls, free in the fabric godown: the oldest two.
const rolls = await q(
  `SELECT p.id, p.code, COALESCE(p.barcode, p.code) AS barcode, p.qty::float AS qty FROM stock_packages p JOIN items i ON i.id = p."itemId" JOIN warehouses w ON w.id = p."warehouseId"
    WHERE i.code = 'FAB-COT-001' AND w.code = 'WH-FAB' AND p.status = 'IN_STOCK' AND p.ownership = 'OWNED' AND p.grade = 'A'
      AND NOT EXISTS (SELECT 1 FROM job_work_challan_rolls r JOIN job_work_challan_lines l ON l.id = r."lineId" JOIN job_work_challans c ON c.id = l."challanId" WHERE r."packageId" = p.id AND c.status = 'PENDING_APPROVAL')
    ORDER BY p."createdAt" ASC, p.code ASC LIMIT 2`,
)
if (rolls.length < 2) {
  console.log('setup failed: run tools/seed-job-work-demo.ts first (set H leaves poplin rolls in WH-FAB)')
  await exit(1)
}
const [ticked, scanned] = rolls
let challanId = null

try {
  await page.goto(`${WEB}/inventory/job-work`)
  await page.getByRole('button', { name: 'Send out' }).first().click({ timeout: 120_000 })
  const dlg = page.locator('[role=dialog]').filter({ hasText: 'Send out for job work' }).last()
  await visible(dlg)
  await pick(dlg.getByRole('combobox', { name: 'Job worker' }), 'Shree Button')
  await page.waitForTimeout(1500)
  await pick(dlg.getByRole('combobox', { name: 'Process' }), 'Washing')
  await pick(dlg.getByRole('combobox', { name: 'Leaves from' }), 'Fabric Godown')
  await pick(dlg.getByRole('combobox', { name: 'Item on line 1' }), 'FAB-COT-001')
  check('the poplin line shows its rolls to scan or tick', await visible(dlg.getByText(/Rolls going out/)), null)

  // Typed past what has no sticker: the line asks why.
  const loose = Number((await fetch(`${API}/inventory/job-work/rolls?${new URLSearchParams({ warehouseId: (await q(`SELECT id FROM warehouses WHERE code = 'WH-FAB'`))[0].id, itemId: (await q(`SELECT id FROM items WHERE code = 'FAB-COT-001'`))[0].id })}`, { headers: { authorization: `Bearer ${session.accessToken}` } }).then((r) => r.json())).data.loose)
  const qtyBox = await onScreen(dlg.getByLabel('Quantity on line 1'))
  await qtyBox.fill(String(Math.round((loose + 5) * 1000) / 1000))
  await page.waitForTimeout(600)
  const box = dlg.locator('[data-no-scan-line="0"]')
  check(`typed ${loose + 5} m with only ${loose} m on no sticker: the line asks why it goes without scanning`, (await visible(box, 5_000)) && /has no sticker/.test(await box.innerText()), await box.innerText().catch(() => null))
  await qtyBox.fill('')
  await page.waitForTimeout(400)

  // Ticked: "Ticked", and a reason asked.
  await dlg.getByLabel(`Send roll ${ticked.barcode}`).check()
  await page.waitForTimeout(400)
  check('a roll ticked says Ticked, not Scanned', (await dlg.locator('[data-roll-way="ticked"]').count()) === 1 && (await dlg.locator('[data-roll-way="scanned"]').count()) === 0)
  check('…and the line asks why it goes without scanning', (await visible(box, 5_000)) && /ticked, not scanned/.test(await box.innerText()), await box.innerText().catch(() => null))
  await shot('send-out-ticked')
  await dlg.getByRole('button', { name: 'Send out' }).last().click()
  check('Send out stops until a reason is picked, and says so', await visible(dlg.getByText(/ticked, not scanned\. Scan it, or pick why/), 8_000))

  // Scanned: the second roll by its barcode; then scanning the ticked one would confirm it — kept ticked here.
  const scanBox = dlg.getByLabel('Scan a roll')
  await scanBox.fill(scanned.barcode)
  await scanBox.press('Enter')
  await page.waitForTimeout(500)
  check('a roll scanned says Scanned', (await dlg.locator('[data-roll-way="scanned"]').count()) === 1 && (await dlg.locator('[data-roll-way="ticked"]').count()) === 1)
  await dlg.locator('[data-why-pick="send-0"]').selectOption('Scanner not working')
  await shot('send-out-reason')

  // The preview: roll by roll.
  await dlg.getByRole('button', { name: 'Send out' }).last().click()
  const preview = page.locator('[role=dialog]').filter({ hasText: 'DELIVERY CHALLAN' }).last()
  check('the preview opens with the challan', await visible(preview, 60_000))
  const sheet = await preview.innerText()
  check('…its stickers say how each went: Scanned, and By hand with the reason', /Scanned/.test(sheet) && /By hand/.test(sheet) && /Scanner not working/.test(sheet), sheet.slice(0, 600))
  await shot('send-out-preview')
  await preview.getByRole('button', { name: /Confirm & Save/ }).click()
  await page.waitForTimeout(3000)

  const saved = await q(
    `SELECT c.id, c."challanNumber", c.status::text AS status, r."packageId", r.scanned, r."manualReason" FROM job_work_challan_rolls r JOIN job_work_challan_lines l ON l.id = r."lineId" JOIN job_work_challans c ON c.id = l."challanId"
      WHERE r."packageId" = ANY($1) AND c.status::text <> 'CANCELLED' ORDER BY c."createdAt" DESC`,
    [[ticked.id, scanned.id]],
  )
  challanId = saved[0]?.id ?? null
  const t = saved.find((r) => r.packageId === ticked.id)
  const s = saved.find((r) => r.packageId === scanned.id)
  check('saved: the ticked roll by hand with its reason, the scanned one scanned', t?.scanned === false && t?.manualReason === 'Scanner not working' && s?.scanned === true && s?.manualReason === null, saved)

  // The list says Sent; the print says it too.
  if (challanId) {
    await page.goto(`${WEB}/inventory/job-work`)
    const row = page.locator('tr').filter({ hasText: saved[0].challanNumber }).first()
    check(`${saved[0].challanNumber} is listed as Sent`, (await visible(row, 60_000)) && /\bSent\b/.test(await row.innerText()), await row.innerText().catch(() => null))
    await page.goto(`${WEB}/print/job-work/${challanId}`)
    await page.getByText('DELIVERY CHALLAN').first().waitFor({ timeout: 60_000 })
    const printed = await page.locator('body').innerText()
    check('the printed challan says Scanned / By hand, the reason, and the summary', /By hand/.test(printed) && /Scanner not working/.test(printed) && /Total rolls \/ stickers/.test(printed) && /Received by job worker/.test(printed), printed.slice(0, 400))
    await shot('send-out-print')
  }
  check('no page errors', errors.length === 0, errors)
} catch (e) {
  check('the walk ran to the end', false, String(e?.message ?? e))
  await shot('send-out-stopped')
} finally {
  console.log(`\n${pass} passed, ${fail} failed${challanId ? ` (challan kept on the test copy)` : ''}`)
  await browser.close()
  await exit(fail ? 1 : 0)
}
