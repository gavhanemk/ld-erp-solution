// Opening work in progress on the production floor (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §5),
// in a browser, on the DEMO only (E2E_WEB, E2E_API, lderp_demo). Inventory → Process Stock is read-only, built
// from the Production Floor: its title and subtitle, no "Move pieces", a row opens its sizes and "Open on
// Production Floor", which lands on that order's job card at the stage holding its pieces; a phone has no
// sideways scroll (the table scrolls in its own box); the old "Move pieces" route is gone (404).
// Task 7: the bundle sticker of an opening bundle prints with "Opening" and the old references; a bundle no longer
// there gets a plain line; the MO list, the MO window and the job card's sheet show the old order reference; a
// failed first load of Process Stock shows the error, not "no pieces"; once the entry is taken back (which removes
// the order it made — and cleans up this run), its stickers page says so in words.
// Final review: the Correct dialog's "Ask for the correction" stays on and says what is missing beside it (red once
// clicked), sending nothing until it is there; the cutting sheet's day-by-day grid counts opening pieces placed at
// cutting as "in", signed "Opening stock" (a second entry, at Cutting, also taken back at the end).
//
// Writes one ZZTEST opening entry by hand (5 of one size and 2 of another, at Stitching, on a new opening
// order) on the ZZTEST-SH-OFI style that tools/check-opening-floor-import.ts makes: run that check once first.
// Screenshots to E2E_SHOTS.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { WEB, API, demoDb, adminLogin, exit } from '../lib/demo.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const TITLE = 'Process Stock'
const SUBTITLE = "Where every order's pieces are on the production floor now"

const db = await demoDb()
await adminLogin(db) // refuses an API that is not on the demo database: this run writes
const SHOTS = process.env.E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && !ok ? `  — ${typeof extra === 'string' ? extra : JSON.stringify(extra).slice(0, 500)}` : ''}`) }

const session = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
const auth = session.data ?? session
const call = async (method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.accessToken}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const office = async ({ theme = 'dark', width = 1366 } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height: 860 }, ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) })
  await ctx.addInitScript(([s, t]) => {
    localStorage.setItem('access_token', s.accessToken)
    localStorage.setItem('refresh_token', s.refreshToken)
    localStorage.setItem('user', JSON.stringify(s.user))
    localStorage.setItem('theme', t)
  }, [auth, theme])
  return ctx.newPage()
}
const visible = (loc, timeout = 120_000) => loc.first().waitFor({ timeout }).then(() => true, () => false)
const shot = async (page, name) => SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }))
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

try {
  // ── Setup: one opening entry by hand, on a new opening order with an old reference of this run. ──
  const style = (await db.query(`SELECT id, code, colors, "sizeGroupId" FROM styles WHERE code = 'ZZTEST-SH-OFI'`)).rows[0]
  if (!style?.colors?.length) throw new Error('No ZZTEST-SH-OFI style with a colour: run tools/check-opening-floor-import.ts on the demo first.')
  const colour = style.colors[0]
  const item = (await db.query(`SELECT code FROM items WHERE "styleId" = $1 AND color = $2 LIMIT 1`, [style.id, colour])).rows[0]
  const [S, M] = (await db.query(`SELECT code FROM sizes WHERE "sizeGroupId" = $1 ORDER BY sequence`, [style.sizeGroupId])).rows
  const stamp = Date.now().toString(36).toUpperCase().slice(-6)
  const ref = `ZZ-PSB-${stamp}`
  const today = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10)
  const line = { date: today, process: 'Stitching', location: '', order: ref, style: style.code, code: item.code, colour, rate: 40 }
  const saved = await call('POST', '/inventory/opening-stock/entry', {
    kind: 'SFG',
    labels: { process: 'Process', location: 'Location', qty: 'Pieces' },
    confirm: true,
    requestKey: `zz-ps-browser-${stamp}`,
    lines: [{ ...line, size: S.code, qty: 5, bundle: `OLD-${stamp}-1` }, { ...line, size: M.code, qty: 2, bundle: `OLD-${stamp}-2` }],
  })
  check('setup: a ZZTEST opening entry at Stitching, on a new opening order', saved.status === 201 && saved.body?.data?.mos?.length === 1, saved.body)
  const moId = saved.body?.data?.mos?.[0]?.id
  const mo = (await db.query(`SELECT "moNumber" FROM manufacturing_orders WHERE id = $1`, [moId])).rows[0]
  const card = (await db.query(`SELECT "jobCardNumber" FROM job_cards WHERE "moId" = $1`, [moId])).rows[0]
  const stage = (await db.query(`SELECT s.name FROM mo_steps s JOIN wip_entries e ON e."stepId" = s.id WHERE e."moId" = $1 LIMIT 1`, [moId])).rows[0]
  check('setup: its order, job card and stage', Boolean(mo && card && stage), { mo, card, stage })

  // ── The page: read-only, its words, a row, its sizes, its link. ──
  {
    const page = await office()
    await page.goto(`${WEB}/inventory/process-stock`)
    check('the page title', await visible(page.getByRole('heading', { name: TITLE, exact: true })))
    check('the subtitle, word for word', await visible(page.getByText(SUBTITLE, { exact: true })))
    await page.getByRole('textbox', { name: 'Search process stock' }).fill(ref)
    const row = page.getByRole('row', { name: new RegExp(`${mo.moNumber}.*${ref}`) })
    check('a row for the order, with its old reference beside the number', await visible(row))
    check('no "Move pieces" anywhere on the page', (await page.getByText(/move pieces/i).count()) === 0 && (await page.getByRole('button', { name: /move pieces/i }).count()) === 0)
    await shot(page, 'process-stock')
    await row.first().click()
    const sizeRow = (code, qty) => page.getByRole('row', { name: new RegExp(`^Size ${code}\\b.*\\b${qty}\\b`) })
    check('the row opens its sizes, stage by stage', (await visible(sizeRow(S.code, 5), 30_000)) && (await visible(sizeRow(M.code, 2), 30_000)))
    const link = page.getByRole('link', { name: 'Open on Production Floor' })
    check('and an "Open on Production Floor" link', await visible(link, 30_000))
    await shot(page, 'process-stock-row')
    await link.first().click()
    await page.waitForURL(/\/production\/floor/, { timeout: 120_000 }).catch(() => {})
    const sheet = page.getByRole('dialog')
    check(
      'the link lands on that order\'s job card, at the stage holding its pieces',
      new URL(page.url()).pathname === '/production/floor' &&
        (await visible(sheet.getByText(`${stage.name} sheet`, { exact: true }))) &&
        (await visible(sheet.getByText(new RegExp(`${card.jobCardNumber}.*${mo.moNumber}`)))),
      page.url(),
    )
    check("the job card's sheet shows the order's old reference beside its number", await visible(sheet.getByText(new RegExp(`${mo.moNumber} · old ref ${ref}`)), 30_000))
    await shot(page, 'process-stock-landing')
    await page.context().close()
  }

  // ── The bundle sticker of an opening bundle (Task 7, spec §7): it prints, saying "Opening" and its date, the
  // order's old reference and the bundle's own; a bundle asked for that is no longer there gets a plain line. ──
  const cuts = saved.body?.data?.mos?.[0]?.cuttings ?? []
  const bundles = saved.body?.data?.bundles ?? []
  {
    const page = await office({ theme: 'light' })
    await page.goto(`${WEB}/print/bundles?mo=${moId}&cutting=${cuts.join(',')}`)
    const printed = await visible(page.locator('.sticker'), 60_000)
    const text = printed ? await page.locator('.sticker').first().innerText() : await page.locator('body').innerText()
    check(
      'the bundle sticker of an opening bundle prints, with "Opening" and the old references',
      printed && /Opening \d{2} \w{3}/.test(text) && text.includes(`OLD-${stamp}-1`) && text.includes(ref) && !/Could not load/.test(text),
      text,
    )
    await shot(page, 'opening-sticker')
    await page.goto(`${WEB}/print/bundles?mo=${moId}&ids=${bundles[0]?.id},zzgone${stamp}`)
    check(
      'a bundle asked for that is no longer there: the others print, with a plain line for it',
      (await visible(page.locator('.sticker'), 60_000)) && (await page.locator('.sticker').count()) === 1 && (await visible(page.getByText(/1 bundle asked for is no longer there/), 30_000)),
    )
    await shot(page, 'opening-sticker-gone')
    await page.context().close()
  }

  // ── The MO list and the MO window show the old order reference beside the number (spec §6). ──
  {
    const page = await office()
    await page.goto(`${WEB}/production/orders`)
    await page.getByRole('textbox', { name: 'Search manufacturing orders' }).fill(ref)
    const listed = page.getByRole('row', { name: new RegExp(`${mo.moNumber}.*${ref}`) })
    check('the MO list finds the order by its old reference and shows it beside the number', await visible(listed, 60_000))
    await shot(page, 'mo-list')
    await page.goto(`${WEB}/production/orders?open=${moId}`)
    const header = page.locator('#mo-detail-title').locator('..')
    check('the MO window shows the old reference beside the number', await visible(header.getByText(`old ref ${ref}`, { exact: true }), 60_000))
    await shot(page, 'mo-window')
    await page.context().close()
  }

  // ── Process Stock: a failed first load shows the error, not "no pieces on the floor". ──
  {
    const page = await office()
    // The API's own address only (the page's address has the same path).
    await page.route((url) => url.href.startsWith(`${API}/inventory/process-stock`), (r) => r.abort())
    await page.goto(`${WEB}/inventory/process-stock`)
    const failed = await visible(page.getByText(/Could not load process stock/), 60_000)
    check('a failed first load of Process Stock shows the error and no "nothing here" note', failed && (await page.getByText(/No pieces on the production floor now|No production order is on the floor now/).count()) === 0)
    await shot(page, 'process-stock-failed')
    await page.context().close()
  }

  // ── A phone: no sideways scroll, closed and with a row open, dark and light. ──
  for (const theme of ['dark', 'light']) {
    const page = await office({ theme, width: 360 })
    await page.goto(`${WEB}/inventory/process-stock`)
    await visible(page.getByRole('heading', { name: TITLE, exact: true }))
    await page.getByRole('textbox', { name: 'Search process stock' }).fill(ref)
    const row = page.getByRole('row', { name: new RegExp(mo.moNumber) })
    const listed = await visible(row)
    const closed = await noSideways(page)
    if (listed) await row.first().click()
    const opened = listed && (await visible(page.getByRole('link', { name: 'Open on Production Floor' }), 30_000))
    check(`${theme}: a phone has no sideways scroll`, listed && opened && closed && (await noSideways(page)))
    await shot(page, `process-stock-phone-${theme}`)
    await page.context().close()
  }

  // ── The old "Move pieces" route is gone: pieces move only on the Production Floor. ──
  const moved = await call('POST', '/inventory/process-stock/move', {})
  check('the move route is gone', moved.status === 404 && moved.body?.error === 'Route not found', moved)

  // ── Final review (the owner's rule): "Ask for the correction" is never silently off. What is missing is said beside it,
  // red once clicked, and nothing is sent until it is there; then it is sent, and withdrawn again so the take-back below runs. ──
  {
    const entryId = saved.body?.data?.id
    const changesOf = async () => (await db.query(`SELECT count(*)::int AS n FROM opening_stock_changes WHERE "openingStockId" = $1`, [entryId])).rows[0].n
    const red = (loc) => loc.evaluate((el) => el.classList.contains('text-red-400')).catch(() => false)
    const page = await office()
    await page.goto(`${WEB}/inventory/opening-stock?entry=${entryId}`)
    const asking = page.getByRole('button', { name: 'Request correction' })
    check('the saved entry shows "Request correction"', await visible(asking, 60_000))
    await asking.first().click()
    const dlg = page.getByRole('dialog', { name: `Correct ${saved.body?.data?.number}` })
    const send = dlg.getByRole('button', { name: 'Ask for the correction' })
    const noChange = dlg.getByText('Change a quantity or a rate.', { exact: true })
    const shown = (await visible(send, 30_000)) && (await send.isEnabled()) && (await visible(noChange, 10_000)) && !(await red(noChange))
    // A button switched off would not take the click: tried briefly, so the run carries on and says so.
    await send.click({ timeout: 10_000 }).catch(() => {})
    const saysChange = (await visible(noChange, 10_000)) && (await red(noChange)) && (await changesOf()) === 0
    check('"Ask for the correction" stays on: with nothing changed it says so beside it, red once clicked, and sends nothing', shown && saysChange, { shown, saysChange })
    await dlg.getByRole('textbox', { name: 'Right rate, row 1' }).fill('41')
    const noReason = dlg.getByText('Say why it is corrected.', { exact: true })
    // Once clicked, what is still missing stays red (as on "Ask for the take-back").
    const nextMissing = await visible(noReason, 10_000)
    await send.click({ timeout: 10_000 }).catch(() => {})
    const saysWhy = nextMissing && (await red(noReason)) && (await send.isEnabled()) && (await changesOf()) === 0
    check('… with a rate changed and no reason, it asks why, still sending nothing', saysWhy)
    await shot(page, 'opening-correct-missing')
    await dlg.getByRole('textbox', { name: 'Why it is corrected' }).fill('ZZTEST browser check: the rate on the sheet')
    await send.click()
    const sent = await visible(page.getByText('Correction waiting', { exact: true }), 30_000)
    const pending = (await db.query(`SELECT id FROM opening_stock_changes WHERE "openingStockId" = $1 AND status = 'PENDING'`, [entryId])).rows[0]
    check('… and once both are there, it is sent', sent && !!pending && (await changesOf()) === 1, { sent, pending })
    if (pending) await call('POST', `/inventory/opening-stock/changes/${pending.id}/withdraw`, {})
    await page.context().close()
  }

  // ── Final review: the cutting sheet's day-by-day grid counts opening pieces placed at cutting as "in" on their opening
  // date, signed "Opening stock" — not sent on with nothing in. Its own entry and order, taken back at the end. ──
  const cutRef = `ZZ-PSC-${stamp}`
  const savedCut = await call('POST', '/inventory/opening-stock/entry', {
    kind: 'SFG',
    labels: { process: 'Process', location: 'Location', qty: 'Pieces' },
    confirm: true,
    requestKey: `zz-ps-cutting-${stamp}`,
    lines: [{ ...line, process: 'Cutting', order: cutRef, size: S.code, qty: 3, bundle: `OLD-${stamp}-C` }],
  })
  check('setup: a ZZTEST opening row at Cutting, on its own new opening order', savedCut.status === 201 && savedCut.body?.data?.mos?.length === 1, savedCut.body)
  {
    const cutMoId = savedCut.body?.data?.mos?.[0]?.id
    const cutCard = (await db.query(`SELECT id FROM job_cards WHERE "moId" = $1`, [cutMoId])).rows[0]
    const cutStep = (await db.query(`SELECT id, name FROM mo_steps WHERE "moId" = $1 ORDER BY sequence LIMIT 1`, [cutMoId])).rows[0]
    const page = await office()
    await page.goto(`${WEB}/production/floor?tab=stages&card=${cutCard?.id}&step=${cutStep?.id}`)
    const sheet = page.getByRole('dialog')
    const title = 'Day by day: in (cut, or opening stock) and out (sent on)'
    const grid = sheet.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) })
    const found = await visible(grid, 120_000)
    check(
      'the cutting sheet counts opening pieces placed there as "in" on their day, signed "Opening stock"',
      found && (await visible(grid.getByRole('row', { name: new RegExp(`^${S.code}\\b.*\\b3\\b`) }), 30_000)) && (await visible(grid.getByRole('row', { name: /^Sign\b.*Opening stock/ }), 10_000)),
      { found, step: cutStep?.name, text: found ? (await grid.innerText()).slice(0, 300) : (await sheet.innerText().catch(() => '')).slice(0, 300) },
    )
    await shot(page, 'opening-cutting-sheet')
    // The printed cutting sheet's grid says the same.
    await page.goto(`${WEB}/print/sheet/${cutCard?.id}?step=${cutStep?.id}`)
    check('… and so does the printed cutting sheet', await visible(page.getByText('Opening stock', { exact: true }), 60_000), (await page.locator('body').innerText().catch(() => '')).slice(0, 300))
    await shot(page, 'opening-cutting-sheet-print')
    await page.context().close()
  }
  const cutBack = await call('POST', `/inventory/opening-stock/${savedCut.body?.data?.id}/changes`, { kind: 'REVERSAL', reason: 'ZZTEST browser check done' })
  await call('POST', `/inventory/opening-stock/changes/${cutBack.body?.data?.id}/approve`, {})

  // ── Taken back: the order the entry made is removed, and its stickers page says so in words (no crash). ──
  const asked = await call('POST', `/inventory/opening-stock/${saved.body?.data?.id}/changes`, { kind: 'REVERSAL', reason: 'ZZTEST browser check done' })
  const approved = await call('POST', `/inventory/opening-stock/changes/${asked.body?.data?.id}/approve`, {})
  {
    const page = await office()
    await page.goto(`${WEB}/print/bundles?mo=${moId}&cutting=${cuts.join(',')}`)
    check(
      "once taken back, the removed order's stickers page says in words there is nothing to print",
      approved.status === 200 && (await visible(page.getByText(/no longer there/), 60_000)) && (await page.locator('.sticker').count()) === 0,
      { asked: asked.body?.message, approved: approved.body?.message },
    )
    await shot(page, 'opening-sticker-removed')
    await page.context().close()
  }
} catch (e) {
  check('the run finished', false, String(e?.message ?? e).split(/\r?\n/)[0])
} finally {
  await browser.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  await db.end()
  await exit(fail ? 1 : 0)
}
