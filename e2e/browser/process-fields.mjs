// Sticker tracking Phase 4 screens in a browser, on the DEMO (E2E_WEB, E2E_API, lderp_demo). Docs: docs/16 R31, R32, S8.
// Data from tools/e2e-process-fields-setup.ts: a ZZTEST washing process (recipe, load no., shrinkage with the work;
// "Dried" when sent on) and an order with three bundles of 10 in hand at washing; washing is a test contractor's step.
//
// Process Master: the editor lists the fields, the phone preview shows them by when they are asked, and a count
// ("Damaged") is refused as a field. Record work at washing: the fields are asked; shrinkage 20 is refused (S8); a
// short asks why; each bundle shows its stage sum live (R32); the save keeps the fields. "Load no." renamed "Batch
// no." in Process Master: the day-by-day log still reads "Load no." for the old entry (S8). The short is decided
// (found). Send on asks "Dried". The contractor, on a phone: My Work asks the fields with Record work. Dark and
// light; nothing spills sideways. Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const adminToken = await adminLogin(db)
const A = async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` }, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const stamp = Date.now().toString(36).toUpperCase()

// ── A test contractor with a login, and the washing order ──
const hadCode = (await A('GET', '/settings/company')).body.data.phoneCountryCode ?? null
if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: '+91' })
const sewOp = (await q(`SELECT id FROM operations WHERE kind = 'STITCHING' AND "isActive" ORDER BY name LIMIT 1`))[0]
const washer = (await A('POST', '/masters/contractors', { name: `ZZTEST Washer ${stamp}`, operationIds: [sewOp.id] })).body.data
const phone = `7${String(Date.now()).slice(-9)}`
const PIN = '590372'
await A('POST', '/settings/users/contractor-login', { contractorId: washer.id, phone, pin: PIN })
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-process-fields-setup.ts')], {
  cwd: resolve(repo, 'apps/api'),
  env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA, PROCESS_CONTRACTOR: washer.id },
  encoding: 'utf8',
})
const f = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
check('a washing order with three bundles in hand at washing', f?.bundles?.length === 3 && !!f.jobCardId, (setup.stderr || '').slice(-300))
const [B1, B2, B3] = f?.bundles ?? []
// A reason for short pieces, when the master has any.
const reason = (await q(`SELECT id, name FROM loss_reasons WHERE "isActive" AND "appliesTo" IN ('PIECES','BOTH') ORDER BY name LIMIT 1`))[0] ?? null

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const office = async ({ theme = 'dark' } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } })
  await ctx.addInitScript(([s, t]) => {
    localStorage.setItem('access_token', s.accessToken)
    localStorage.setItem('refresh_token', s.refreshToken)
    localStorage.setItem('user', JSON.stringify(s.user))
    localStorage.setItem('theme', t)
  }, [session.data ?? session, theme])
  return ctx.newPage()
}
const phoneFor = async (theme) => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true })
  await ctx.addInitScript((t) => localStorage.setItem('theme', t), theme)
  return ctx.newPage()
}
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const visible = (loc, timeout = 60_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
/** Any of the matches on screen: a window draws its rows twice (phone cards, desk table), one of them hidden. */
const shown = async (loc, timeout = 30_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await loc.evaluateAll((els) => els.some((e) => (e.checkVisibility ? e.checkVisibility() : e.offsetParent !== null))).catch(() => false)) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}
/** The one on screen of several matches. */
const onScreen = async (loc) => {
  const n = await loc.count()
  for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i)
  return loc.first()
}
const pick = async (page, label, text) => {
  await (await onScreen(page.getByLabel(label, { exact: true }))).click()
  await page.waitForTimeout(250)
  await page.getByRole('option').filter({ hasText: text }).first().click()
  await page.waitForTimeout(250)
}
const type = async (page, label, value) => (await onScreen(page.getByLabel(label, { exact: true }))).fill(value)
const editProcess = async (page) => {
  await page.goto(`${WEB}/masters/processes`)
  await page.getByPlaceholder('Search process name or code...').fill(f.operation)
  await page.waitForTimeout(1200)
  const row = page.getByRole('row').filter({ hasText: f.operation })
  const listed = await visible(row.getByText(/\d+ fields/))
  await row.getByRole('button', { name: 'Edit process' }).click({ timeout: 120_000 })
  return { listed, opened: await visible(page.locator('[data-fields-editor]')) }
}

try {
  // ── Process Master: the editor and its phone preview ──
  {
    const page = await office()
    const { listed, opened } = await editProcess(page)
    check('the Processes list shows how many fields a process records', listed)
    check('Process Master opens the washing process with its fields editor', opened)
    check('…listing its five fields', (await page.locator('[data-field-row]').count()) === 5)
    const preview = page.locator('[data-phone-preview]')
    check('the phone preview shows the fields by when they are asked', (await visible(preview.getByText('Recorded with the work'))) && (await visible(preview.getByText('Recorded when sent on'))) && (await visible(preview.getByText('Shrinkage length (%)'))))
    await page.getByRole('button', { name: 'Add a field' }).click()
    await page.getByLabel('Field 6 name').fill('Damaged')
    check('a count is refused as a field, saying why', await visible(page.getByText(/"Damaged" is a count the floor keeps already/)))
    await shot(page, 'p4-process-master-editor')
    await page.getByRole('button', { name: 'Remove field 6' }).click()
    check('…and removed', (await page.locator('[data-field-row]').count()) === 5)
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await page.context().close()
  }

  // ── Record work at washing: fields, shrinkage 20 refused, a short, the stage sum ──
  {
    const page = await office()
    await page.goto(`${WEB}/production/floor?card=${f.jobCardId}&step=${f.washStepId}`)
    await page.getByRole('button', { name: /Record work \/ damaged/ }).first().click({ timeout: 120_000 })
    check('Record work asks the washing fields', await visible(page.getByText(`${f.washStep} records`)) && (await shown(page.getByLabel('Recipe', { exact: true }))) && (await shown(page.getByLabel('Load no.', { exact: true }))))
    await type(page, `${B1.code} Done`, '6')
    await type(page, `${B1.code} Short`, '1')
    const sum = page.locator('[data-stage-sum]').filter({ hasText: 'Received 10' })
    check('the stage sum shows live: received 10 = 6 done + 1 short + 3 in hand (R32)', await shown(sum.filter({ hasText: '6 done + 1 short + 3 in hand' })))
    if (reason) {
      check('a short asks why (§4.4)', await shown(page.getByLabel(`${B1.code} short: why`)))
      await pick(page, `${B1.code} short: why`, reason.name)
    } else {
      await page.getByPlaceholder('Needle holes on the collar').fill('Missing from the bundle')
    }
    check('the recipe is asked once pieces are done', await visible(page.getByText('Fill in Recipe.')))
    await pick(page, 'Recipe', 'Stone')
    await type(page, 'Load no.', 'L-17')
    await type(page, 'Shrinkage length', '20')
    check('S8: shrinkage 20 is refused, saying the range', await visible(page.getByText('Shrinkage length is 0 to 15 %, not 20.')))
    check('…and Record waits', await page.getByRole('button', { name: /^Record/ }).last().isDisabled())
    await shot(page, 'p4-record-work-fields')
    await type(page, 'Shrinkage length', '3')
    await type(page, 'Shrinkage width', '1.5')
    await page.getByRole('button', { name: /^Record/ }).last().click()
    check('the work is recorded', await visible(page.getByText(/Recorded: 6 done, 1 short/)))
    const ev = (await q(`SELECT data FROM wip_events WHERE "moId" = $1 AND type = 'PROCESS' AND "stepId" = $2 ORDER BY "createdAt" DESC LIMIT 1`, [f.moId, f.washStepId]))[0]
    const words = (ev?.data ?? []).map((x) => `${x.label}: ${x.value}${x.unit ? ` ${x.unit}` : ''}`).join(' · ')
    check('…keeping each field with its label and unit', words === 'Recipe: Stone · Load no.: L-17 · Shrinkage length: 3 % · Shrinkage width: 1.5 %', words)
    const api20 = await A('POST', `/production/orders/${f.moId}/steps/${f.washStepId}/work`, { lines: [{ bundleId: B2.id, done: 1 }], data: { recipe: 'Stone', load_no: 'L-18', shrink_length: 20 } })
    check('S8 on the server: a save with shrinkage 20 is refused', api20.status === 400 && /Shrinkage length is 0 to 15 %, not 20\./.test(api20.body?.message ?? api20.body?.error?.message ?? ''), JSON.stringify(api20.body).slice(0, 200))
    await page.context().close()
  }

  // ── S8: "Load no." renamed; the old entry still reads "Load no." ──
  {
    const page = await office({ theme: 'light' })
    await editProcess(page)
    const row = page.locator('[data-field-row]').filter({ has: page.locator('input[value="Load no."]') })
    await row.getByRole('textbox').first().fill('Batch no.')
    await page.getByRole('button', { name: /^(Save|Update)/ }).last().click()
    await page.waitForTimeout(1500)
    const op = (await q(`SELECT "captureFields" FROM operations WHERE id = $1`, [f.operationId]))[0]
    const renamed = (op?.captureFields ?? []).find((x) => x.key === 'load_no')
    check('Process Master saves the rename, keeping the field’s key', renamed?.label === 'Batch no.', JSON.stringify(renamed))
    await page.goto(`${WEB}/production/floor?card=${f.jobCardId}&step=${f.washStepId}`)
    await page.getByRole('button', { name: /Day by day/ }).first().click({ timeout: 120_000 })
    check('S8: the day-by-day log still reads "Load no." for the old entry', await shown(page.getByText(/Load no\.: L-17/)) && !(await page.getByText(/Batch no\.: L-17/).count()))
    await shot(page, 'p4-log-old-label-light')
    // ── The short at washing: found ──
    check('the stage asks for the short to be decided', await visible(page.getByText(/1 pcs short when counted here/)))
    await page.getByRole('button', { name: 'Decide', exact: true }).first().click()
    check('Decide opens on the short, found or written off', await shown(page.getByText('Short when received here', { exact: true })) && (await shown(page.getByText('Found: back in hand'))))
    await shot(page, 'p4-decide-short-light')
    await type(page, `${B1.code} Pieces`, '1')
    await page.getByPlaceholder('Found under the table').fill('Found under the table')
    await page.getByRole('button', { name: /^Decide 1/ }).last().click()
    check('…and found, it is back in hand', await visible(page.getByText(/1 piece found and back in hand/)))
    const left = (await q(`SELECT COALESCE(SUM(qty),0)::int n FROM wip_entries WHERE "bundleId" = $1 AND "stepId" = $2 AND bucket = 'SHORT'`, [B1.id, f.washStepId]))[0].n
    check('…leaving nothing short there', left === 0, String(left))
    // ── Send on asks "Dried" ──
    await page.getByRole('button', { name: new RegExp(`Send to ${f.nextStep}`) }).first().click()
    await page.getByRole('button', { name: 'Send all' }).last().click()
    check('Send on asks what washing records when sent on', await visible(page.getByText('Fill in Dried.')))
    check('…and who the bundles are given to at the next stage (docs/16 §22.3)', await visible(page.getByText(`Given to (at ${f.nextStep})`)))
    await (await onScreen(page.getByRole('group', { name: 'Dried' }))).getByRole('button', { name: 'Yes' }).click()
    check('…and with "Dried" answered, it no longer asks', !(await page.getByText('Fill in Dried.').count()))
    await shot(page, 'p4-send-on-dried-light')
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    check('nothing spills sideways at a desk', await noSideways(page))
    await page.context().close()
  }

  // ── The contractor, on a phone: My Work asks the fields ──
  for (const theme of ['dark', 'light']) {
    const page = await phoneFor(theme)
    await page.goto(`${WEB}/login`)
    await page.getByRole('button', { name: /Contractor\? Sign in with your phone and PIN/ }).click()
    await page.getByLabel('Phone number').fill(phone)
    await page.getByLabel('PIN').fill(PIN)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    check(`${theme}: My Work opens on the phone`, await visible(page.getByRole('heading', { name: 'My Work' })))
    // The dark pass records B3 in full; the light pass opens B2, still in hand.
    const card = page.locator(`[data-my-bundle="${(theme === 'dark' ? B3 : B2).code}"]`).first()
    await card.getByRole('button', { name: /Record work/ }).click({ timeout: 60_000 })
    check(`${theme}: Record work on the phone asks the washing fields`, await visible(card.locator('[data-process-fields]')) && (await visible(card.getByText('Fill in Recipe.'))))
    check(`${theme}: nothing spills sideways at 360 px`, await noSideways(page))
    await shot(page, `p4-my-work-fields-${theme}`)
    if (theme === 'dark') {
      await card.getByLabel('Recipe', { exact: true }).click()
      await page.getByRole('option').filter({ hasText: 'Enzyme' }).first().click()
      await shot(page, 'p4-my-work-recipe-picked')
      // Renamed above: the form asks it by its new name.
      await card.getByLabel('Batch no.', { exact: true }).fill('L-21')
      await card.getByRole('button', { name: /^Record/ }).click()
      check('…and the work is recorded from My Work with its fields', await visible(page.getByText(/Recorded/)))
      const ev = (await q(`SELECT data, "contractorSource" FROM wip_events WHERE "moId" = $1 AND type = 'PROCESS' ORDER BY "createdAt" DESC LIMIT 1`, [f.moId]))[0]
      check('…saved as theirs, reading "Batch no.: L-21"', ev?.contractorSource === 'SIGNED_IN' && (ev?.data ?? []).some((x) => x.label === 'Batch no.' && x.value === 'L-21'), JSON.stringify(ev))
    }
    await page.context().close()
  }
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
} finally {
  await browser.close()
  if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: null })
  // The shared demo: other sessions' tests and screens expect every user to have an email (demo only).
  await q(`UPDATE users u SET email = 'zztest.contractor.' || lower(c.code) || '.' || u.id || '@example.com'
    FROM contractors c WHERE c.id = u."contractorId" AND u.email IS NULL AND c.name LIKE 'ZZTEST %'`)
  console.log(`\n${pass} passed, ${fail} failed`)
  await db.end()
  await exit(fail ? 1 : 0)
}
