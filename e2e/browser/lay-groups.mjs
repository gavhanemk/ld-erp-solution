// Sticker tracking Phase 9 in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 §23.
// Data from tools/e2e-lay-group-setup.ts: an order of one style in two colours, each issued to one cutter from its
// own fabric, and a roll of each fabric with the cutter.
//
// The cutting sheet's "With other colours" opens Lay of several colours; the second colour is ticked; each colour
// gets its own ratio (and Blue its own marker) and its roll scanned with plies and end-bit; the lay sheet prints
// both colours; the save makes both colours' cuts under one lay and opens their stickers; the cut says it was laid
// with other colours. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { WEB, API, demoDb, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-lay-group-setup.ts')], {
  cwd: resolve(repo, 'apps/api'),
  env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA },
  encoding: 'utf8',
})
const f = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
check('an order of one style in two colours, each with the cutter, a roll of each fabric', f?.issues?.length === 2 && f?.rolls?.length === 2 && !!f.jobCardId, (setup.stderr || '').slice(-300))
const [white, blue] = f?.colours ?? []
const [SA, SB] = f?.sizes ?? []
const [rollA, rollB] = f?.rolls ?? []

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const office = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.addInitScript(([s]) => {
    localStorage.setItem('access_token', s.accessToken)
    localStorage.setItem('refresh_token', s.refreshToken)
    localStorage.setItem('user', JSON.stringify(s.user))
    localStorage.setItem('theme', 'dark')
  }, [session.data ?? session])
  return ctx.newPage()
}
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 60_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const popup = async (page, act, selector) => {
  const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 60_000 }), act()])
  const ok = await tab.locator(selector).first().waitFor({ timeout: 120_000 }).then(() => true, () => false)
  const colours = ok ? await tab.locator('[data-lay-colour]').count() : 0
  if (SHOTS && ok) await tab.screenshot({ path: `${SHOTS}/p9-print-${Date.now()}.png`, fullPage: true })
  await tab.close()
  return { ok, colours }
}

try {
  const page = await office()
  await page.goto(`${WEB}/production/floor?card=${f.jobCardId}&step=${f.cutStepId}`)
  const open = page.getByRole('button', { name: 'With other colours' }).first()
  check('the cutting sheet offers "With other colours" on an issue with the cutter', await visible(open, 120_000))
  await open.click()
  check('Lay of several colours opens, offering the other colour', await visible(page.getByLabel(`Lay ${blue} too`)))
  // The lay and the first colour first: White gives 2 of size A and 1 of size B a ply, on a 2.50 m marker.
  await page.getByLabel('Marker length', { exact: true }).fill('2.5')
  await page.getByLabel('Pieces to a bundle', { exact: true }).fill('5')
  await page.getByLabel(`${white} size ${SA} a ply`, { exact: true }).fill('2')
  await page.getByLabel(`${white} size ${SB} a ply`, { exact: true }).fill('1')
  await page.getByLabel(`Lay ${blue} too`).check()
  const bluePart = page.locator(`[data-lay-part="${blue}"]`)
  check('… both colours get a section', await visible(page.locator(`[data-lay-part="${white}"]`)) && (await visible(bluePart)))
  // The same: a colour added starts with the first colour's ratio and marker length, and has no note.
  const blueA = await page.getByLabel(`${blue} size ${SA} a ply`, { exact: true }).inputValue()
  const blueB = await page.getByLabel(`${blue} size ${SB} a ply`, { exact: true }).inputValue()
  const blueMarker = await page.getByLabel(`${blue} marker length`, { exact: true }).inputValue()
  check('the same: Blue starts with White’s ratio (2 and 1) and marker', blueA === '2' && blueB === '1' && blueMarker === '', JSON.stringify([blueA, blueB, blueMarker]))
  check('the same: no note beside Blue', (await bluePart.locator('[data-lay-different]').count()) === 0)
  const sheet = await popup(page, () => page.getByRole('button', { name: 'Lay sheet, all colours' }).click(), '[data-lay-sheet]')
  check('the lay sheet prints both colours, each its own section', sheet.ok && sheet.colours === 2, JSON.stringify(sheet))

  // Different: Blue's own ratio, 1 A and 2 B, and its own 3.00 m marker.
  await page.getByLabel(`${blue} size ${SA} a ply`, { exact: true }).fill('1')
  await page.getByLabel(`${blue} size ${SB} a ply`, { exact: true }).fill('2')
  check('different ratio: the note shows beside Blue', await visible(bluePart.getByText('Different marker: only possible as a step lay on a longer table'), 10_000))
  await page.getByLabel(`${blue} size ${SA} a ply`, { exact: true }).fill('2')
  await page.getByLabel(`${blue} size ${SB} a ply`, { exact: true }).fill('1')
  check('… back to White’s ratio, the note goes', (await bluePart.locator('[data-lay-different]').count()) === 0)
  await page.getByLabel(`${blue} marker length`, { exact: true }).fill('3')
  check('different marker length alone: the note shows', await visible(bluePart.locator('[data-lay-different]'), 10_000))
  await page.getByLabel(`${blue} size ${SA} a ply`, { exact: true }).fill('1')
  await page.getByLabel(`${blue} size ${SB} a ply`, { exact: true }).fill('2')
  check('… and White shows no note: it is the first colour', (await page.locator(`[data-lay-part="${white}"] [data-lay-different]`).count()) === 0)
  for (const [colour, code, plies, endBit] of [[white, rollA, '5', '17.5'], [blue, rollB, '4', '18']]) {
    const box = page.getByLabel(`Scan a roll of ${colour}`, { exact: true })
    await box.fill(code)
    await box.press('Enter')
    await visible(page.getByLabel(`${code} plies`, { exact: true }))
    await page.getByLabel(`${code} plies`, { exact: true }).fill(plies)
    await page.getByLabel(`${code} end-bit`, { exact: true }).fill(endBit)
  }
  const wrong = page.getByLabel(`Scan a roll of ${blue}`, { exact: true })
  await wrong.fill(rollA)
  await wrong.press('Enter')
  check('a roll already on the lay as the other colour is refused at the scan', await visible(page.getByText(new RegExp(`${rollA} is already on this lay as ${white}`))))
  check('the issue’s own cutter is picked to start with', (await page.getByLabel('Cutting contractor', { exact: true }).innerText().catch(() => '')).includes(f.cutter.code) || (await page.locator('[aria-label="Cutting contractor"]').first().textContent().catch(() => ''))?.includes(f.cutter.code))
  const save = page.getByRole('button', { name: /^Save the lay · 27 pcs/ }).first()
  check('the server’s figures: 27 pieces from both colours, nothing stopping the save', (await visible(save, 60_000)) && (await save.isEnabled().catch(() => false)) && !(await page.locator('[data-lay-problems]').count()))
  check('… White by its own ratio, Blue by its own marker: each roll balances', (await page.locator(`[data-lay-part="${white}"]`).innerText()).includes('17.50 end-bit') && (await page.locator(`[data-lay-part="${blue}"]`).innerText()).includes('12.00 used'))
  await shot(page, 'p9-lay-filled')
  const stickers = await popup(page, () => save.click(), '.sticker')
  check('saved: the stickers of both colours open to print', stickers.ok)
  const cuts = await q(`SELECT "cutOrderNumber" n, status, "layGroup" g, "actualPieces" p FROM cutting_orders WHERE id = ANY($1) ORDER BY "cutOrderNumber"`, [f.issues.map((i) => i.id)])
  check('both colours received under one lay: White 15 pieces, Blue 12', cuts.length === 2 && cuts.every((c) => c.status === 'COMPLETED' && c.g === f.issues[0].number) && cuts[0].p === 15 && cuts[1].p === 12, JSON.stringify(cuts))
  check('the cutting sheet says the cut was laid with other colours', await visible(page.getByText(new RegExp(`laid with other colours, lay ${f.issues[0].number.replace(/[/-]/g, '.')}`)), 60_000))
  await shot(page, 'p9-sheet-after')
  await page.context().close()
} catch (err) {
  console.log(err)
  fail++
} finally {
  await browser.close()
}
console.log(`\n${pass} passed, ${fail} failed`)
await exit(fail ? 1 : 0)
