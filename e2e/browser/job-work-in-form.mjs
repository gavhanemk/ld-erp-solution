// Job Work In form tidy (owner, 2 Jan 2027), on the TEST COPY only (lderp_restore_production; web E2E_WEB, API E2E_API).
// Docs: docs/superpowers/specs/2027-01-02-job-work-in-form-design.md.
//
// New Job Work In: a customer; BUT-001 in two colours, FAB-026 in one, THR-002 in two (the second left without a
// quantity), the plain THR-001, and an empty line. Checks: the Lot No. column shows each saved line's lot before
// saving, in save order, under the receipt's lot shown in Lot Configuration; a line with no quantity shows none;
// Add item sits right under the item table, as on the PO, and Alt+A adds a line; every package key is shown
// (no "given on save"). Then Save draft, and the saved receipt's lots and keys are read back: they must be the ones
// shown. The draft is then deleted for good (its own row only). Screenshots to E2E_SHOTS.
//
//   E2E_WEB=http://localhost:3362 E2E_API=http://localhost:5162/api E2E_EMAIL=… E2E_PASSWORD=… \
//     NODE_PATH=<an e2e node_modules with playwright> node e2e/browser/job-work-in-form.mjs
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const WEB = (process.env.E2E_WEB || 'http://localhost:3362').replace(/\/+$/, '')
const API = (process.env.E2E_API || 'http://localhost:5162/api').replace(/\/+$/, '')
const EMAIL = process.env.E2E_EMAIL
const PASSWORD = process.env.E2E_PASSWORD
if (!EMAIL || !PASSWORD) {
  console.log('Set E2E_EMAIL and E2E_PASSWORD (a test copy login).')
  process.exit(2)
}
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const challanNo = `ZZJWIN-${Date.now().toString(36).toUpperCase()}`

// The API, as this login, for reading the saved receipt back and deleting it.
const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) })).json()
const token = login.accessToken
const api = async (path, init = {}) => (await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) } })).json()

const browser = await chromium.launch({ channel: 'chrome' })
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1040 } })
const p = await ctx.newPage()
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
await p.goto(`${WEB}/login`)
await p.getByLabel(/email/i).fill(EMAIL)
await p.getByLabel(/password/i).fill(PASSWORD)
await p.locator('#login-btn').click()
await p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 120000 })
await p.goto(`${WEB}/inventory/customer-material`)
await p.getByRole('button', { name: /Receive material/ }).click({ timeout: 120000 })
const dlg = p.locator('form').filter({ hasText: 'New Job Work In' })
await dlg.waitFor({ timeout: 60000 })

const pick = async (box, text) => {
  await box.click()
  // A long list opens with a search box: wait for it, so the option is in the (filtered) list.
  const search = p.getByRole('textbox', { name: 'Search the list' })
  if (await search.waitFor({ timeout: 5000 }).then(() => true).catch(() => false)) await search.fill(text)
  await p.getByRole('option').filter({ hasText: text }).first().click()
}
/** Tick colours by their codes in a line's colour picker, then close it. */
const colours = async (line, codes) => {
  await dlg.locator('[role="button"][aria-label*=": "]').nth(line).click()
  for (const code of codes) await p.locator('[data-pick-list] [role="option"]').filter({ hasText: code }).first().click()
  await dlg.getByText('Item Details', { exact: true }).click()
}
const qty = async (no, received, packs) => {
  await dlg.getByRole('textbox', { name: `Challan quantity on line ${no}` }).fill(String(received))
  await dlg.getByRole('textbox', { name: `Received quantity on line ${no}` }).fill(String(received))
  if (packs) await dlg.getByRole('textbox', { name: `Number of packages, line ${no}` }).fill(String(packs))
}
const addItemButtons = () => dlg.locator('[data-grid-add]')

await pick(dlg.getByRole('combobox', { name: /Customer/ }), 'DEMO')
await dlg.getByPlaceholder('As on their paperwork').fill(challanNo)
await dlg.locator('label').filter({ hasText: /^Challan date/ }).locator('input[type="date"]').fill(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))
// A store for it: the first one offered.
await dlg.getByRole('combobox', { name: /Location/ }).click()
await p.getByRole('option').filter({ hasNotText: /Choose/ }).first().click()
await pick(dlg.getByRole('combobox', { name: 'Item on line 1' }), 'BUT-001')
await colours(0, ['BUT-001/14L-BLK', 'BUT-001/14L-NY'])
await qty('1.1', 100, 20)
await qty('1.2', 60, 3)

// The Purchase Order form's layout (owner, 2 Jan 2027).
check('one Add item row button', (await addItemButtons().count()) === 1 && /Add item row/.test(await addItemButtons().innerText()))
const addUnderTable = await addItemButtons().evaluate((b) => {
  const wrap = document.querySelector('[data-item-table]')
  return !!wrap && !wrap.contains(b) && !!(wrap.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && b.getBoundingClientRect().top - wrap.getBoundingClientRect().bottom < 40
})
check('Add item row sits right under the item table', addUnderTable)
check('the item table has the PO’s border and headings', await dlg.locator('[data-item-table] table.sheet-table').count() === 1)
const titles = await dlg.locator('.form-section-title').allInnerTexts()
check('section titles as on the PO, without numbers', JSON.stringify(titles.slice(0, 3)) === JSON.stringify(['Receipt Details', 'Item Details', 'Lot Configuration']), JSON.stringify(titles))
check('Hand over for QC only in the footer', (await dlg.getByRole('button', { name: /Hand over for QC/ }).count()) === 1)
const details = dlg.locator('[data-receipt-details]')
const shownGrn = await details.getByLabel('Receipt No').inputValue().catch(() => '')
const shownLot = await details.getByLabel('Lot No').inputValue().catch(() => '')
check('Receipt Details shows the Receipt No it would take, read only', /^CGRN-2627-\d+$/.test(shownGrn) && (await details.getByLabel('Receipt No').getAttribute('readonly')) !== null, shownGrn)
check('Receipt Details says the numbers are allocated when you save', (await details.getByText('Allocated when you save.').count()) >= 1)
for (const f of ['Customer', 'Against order', 'Customer challan no.', 'Challan date', 'Location', 'Received on', 'Transport', 'Notes']) {
  // The whole label ("Customer", or "Customer *" when it must be filled in), not one that starts the same.
  check(`Receipt Details holds ${f}`, (await details.locator('.form-label').filter({ hasText: new RegExp(`^${f.replace(/\./g, '\\.')}\\s*\\*?$`) }).count()) === 1)
}
await addItemButtons().click()
await pick(dlg.getByRole('combobox', { name: 'Item on line 2' }), 'FAB-026')
await colours(1, ['FAB-026/NY'])
await qty('2.1', 50, 2)
await p.keyboard.press('Alt+a')
check('Alt+A adds a line under the last one', await dlg.getByRole('combobox', { name: 'Item on line 3' }).isVisible().catch(() => false))
await pick(dlg.getByRole('combobox', { name: 'Item on line 3' }), 'THR-002')
await colours(2, ['THR-002/BLK', 'THR-002/WT'])
await qty('3.1', 10, 1)
await addItemButtons().click()
await pick(dlg.getByRole('combobox', { name: 'Item on line 4' }), 'THR-001')
await qty('4', 5, 0)

// Arrow keys move like a spreadsheet (owner, 2 Jan 2027): ↑ ↓ down a column, colour rows included and a line
// with no box in that column passed over; ← → along the line once the cursor is at the end; ↓ past the last line adds one.
const focused = () => p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')
const box = (name) => dlg.getByRole('textbox', { name })
await box('Received quantity on line 1.1').focus()
await p.keyboard.press('ArrowDown')
check('↓ goes to the same box on the next colour row', (await focused()) === 'Received quantity on line 1.2', await focused())
await p.keyboard.press('ArrowDown')
check('↓ passes over the item row (a total, no box) to the next colour row', (await focused()) === 'Received quantity on line 2.1', await focused())
await p.keyboard.press('ArrowUp')
check('↑ goes back up the column', (await focused()) === 'Received quantity on line 1.2', await focused())
check('the arrows did not change the quantity', (await box('Received quantity on line 1.2').inputValue()) === '60', await box('Received quantity on line 1.2').inputValue())
await box('Challan quantity on line 1.1').focus()
await box('Challan quantity on line 1.1').evaluate((el) => el.setSelectionRange(1, 1))
await p.keyboard.press('ArrowRight')
check('→ inside a typed number moves the cursor, not the box', (await focused()) === 'Challan quantity on line 1.1', await focused())
await box('Challan quantity on line 1.1').evaluate((el) => el.select())
await p.keyboard.press('ArrowRight')
check('→ with the number selected goes to the box beside', (await focused()) === 'Received quantity on line 1.1', await focused())
await box('Received quantity on line 4').focus()
await p.keyboard.press('ArrowDown')
check('↓ on the last line adds a line', await dlg.getByRole('combobox', { name: 'Item on line 5' }).isVisible().catch(() => false))

const receiptText = (await dlg.locator('[data-receipt-lot-preview]').innerText().catch(() => '')).replace(/\s+/g, ' ')
const R = (receiptText.match(/JWLOT-\d{4}-\d{5}/) || [''])[0]
check('Lot Configuration shows the receipt lot before saving', /^JWLOT-\d{4}-\d{5}$/.test(R) && /given on save/.test(receiptText), receiptText)
const lots = await dlg.locator('[data-lot-cell]').evaluateAll((els) => els.map((e) => e.getAttribute('data-lot-cell')))
const want = [`${R}-01`, `${R}-02`, `${R}-03`, `${R}-04`, '', `${R}-05`, '']
check('Lot No. column: each saved line in order; none for a line with no quantity or no item', JSON.stringify(lots) === JSON.stringify(want), `${JSON.stringify(lots)} want ${JSON.stringify(want)}`)
const cardLots = await dlg.locator('[data-lot-preview]').allInnerTexts()
check('each Lot Configuration card shows its lot', cardLots.length === 5 && cardLots[0].includes(`${R}-01`) && cardLots[4].includes(`${R}-05`), JSON.stringify(cardLots))
const keys = await dlg.locator('td[title^="JWLOT-"] span.font-mono').allInnerTexts()
check('every package key is shown before saving', keys.includes(`${R}-01-01`) && keys.includes(`${R}-01-02`) && keys.includes(`${R}-02-03`) && keys.includes(`${R}-03-02`) && keys.includes(`${R}-04-01`), JSON.stringify(keys))
check('no package says "given on save"', (await dlg.getByText('given on save', { exact: true }).count()) === 0)
// Lot Configuration: ↑ ↓ walk a card's boxes in order, from the tenth on to the eleventh in the block beside.
const rollBox = () => p.evaluate(() => `${document.activeElement?.getAttribute('data-roll') ?? ''}|${document.activeElement?.getAttribute('aria-label') ?? ''}`)
const firstCard = dlg.locator('input[data-roll]')
await firstCard.nth(0).focus()
await p.keyboard.press('ArrowDown')
check('Lot Configuration: ↓ goes to the next box', /^1\|.*line 1\.1$/.test(await rollBox()), await rollBox())
await firstCard.nth(9).focus()
await p.keyboard.press('ArrowDown')
check('Lot Configuration: ↓ from the tenth box goes on to the eleventh', /^10\|.*line 1\.1$/.test(await rollBox()), await rollBox())
await p.keyboard.press('ArrowUp')
check('Lot Configuration: ↑ goes back', /^9\|.*line 1\.1$/.test(await rollBox()), await rollBox())
if (SHOTS) {
  await p.screenshot({ path: `${SHOTS}/job-work-in-top.png` })
  await dlg.getByText('Item Details', { exact: true }).scrollIntoViewIfNeeded()
  await p.screenshot({ path: `${SHOTS}/job-work-in-items.png` })
  await dlg.getByText('Lot Configuration', { exact: true }).scrollIntoViewIfNeeded()
  await p.screenshot({ path: `${SHOTS}/job-work-in-lots.png` })
}
const fitsAcross = await dlg.locator('table.line-table').evaluate((t) => t.parentElement.scrollWidth <= t.parentElement.clientWidth + 1)
check('the table fits the window at 1920 px, no side-scrolling', fitsAcross)

// Save a draft, then read it back: the lots and keys must be the ones shown.
await dlg.getByRole('button', { name: /Save draft/ }).last().click()
// The preview document is drawn on the server first; Confirm & Save saves it.
const confirm = p.getByRole('button', { name: /Confirm & Save/ }).last()
await confirm.waitFor({ timeout: 90000 }).catch(() => undefined)
if (await confirm.isVisible().catch(() => false)) await confirm.click()
const closed = await dlg.waitFor({ state: 'detached', timeout: 60000 }).then(() => true).catch(() => false)
if (!closed) {
  // Still open: say what the window says, and keep a picture of it.
  console.log('window still open:', (await dlg.locator('[role="alert"], .text-destructive, .text-red-400').allInnerTexts()).join(' | ').slice(0, 400))
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/job-work-in-save.png` })
}
const list = await api(`/inventory/customer-grn?q=${encodeURIComponent(challanNo)}&limit=5`)
// Only this check's own receipt: found by the challan number it typed, never anything else.
const mine = (Array.isArray(list.data) ? list.data : []).filter((r) => r.challanNumber === challanNo)
const saved = mine.length === 1 ? (await api(`/inventory/customer-grn/${mine[0].id}`)).data : null
check('the draft was saved', !!saved, JSON.stringify(list).slice(0, 300))
if (saved) {
  check('saving gave the receipt lot that was shown', saved.lotNo === R && shownLot === R, `${saved.lotNo} shown ${R} / ${shownLot}`)
  check('saving gave the Receipt No that was shown', saved.grnNumber === shownGrn, `${saved.grnNumber} shown ${shownGrn}`)
  const savedLots = saved.lines.map((l) => l.lot?.lotNumber).sort()
  check('saving gave each material the lot that was shown', JSON.stringify(savedLots) === JSON.stringify([`${R}-01`, `${R}-02`, `${R}-03`, `${R}-04`, `${R}-05`]), JSON.stringify(savedLots))
  const savedKeys = saved.lines.flatMap((l) => (l.rolls || []).map((r) => r.rollKey)).sort()
  check('saving gave each package the key that was shown', JSON.stringify(savedKeys) === JSON.stringify([...keys].sort()), `${JSON.stringify(savedKeys)} shown ${JSON.stringify(keys)}`)
  if (saved.challanNumber === challanNo && saved.status === 'DRAFT') {
    const gone = await api(`/inventory/customer-grn/${saved.id}`, { method: 'DELETE', body: JSON.stringify({ reason: 'test entry: Job Work In form check' }) })
    check('the check’s own draft is deleted', gone.success === true, JSON.stringify(gone).slice(0, 200))
  } else check('the check’s own draft is deleted', false, `not deleted: ${saved.challanNumber} ${saved.status}`)
}
check('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
