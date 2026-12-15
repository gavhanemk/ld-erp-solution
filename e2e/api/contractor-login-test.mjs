// Sticker tracking Phase 3 (docs/16 §5.2, R35–R38) on the DEMO API (E2E_API) and DEMO database
// (lderp_demo): a contractor's own login by phone and PIN, its lockout, and its scope enforced in
// the API. Two test contractors (ZZTEST) are made from the Contractors master. Rolls are issued to
// one of them by tools/e2e-floor-setup.ts. The demo's default country code is put back at the end.
//
// Checks: the PIN rules; sign-in by phone in any form; wrong PINs lock the login and an unlock opens
// it; the contractor sees My Work and its own stickers only (E28), counts in its own roll and not
// another's; no money comes back (E30, R38); a supervisor saves a lay for the contractor and the
// event records both (E29, R37); floor events carry the contractor; bundle stickers carry the link,
// count their prints and audit a reprint (R19, E20).
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { API, demoDb, adminLogin, exit } from '../lib/demo.mjs'

const db = await demoDb()
const q = async (sql, p = []) => (await db.query(sql, p)).rows
if ((await q(`SELECT current_database() d`))[0].d !== 'lderp_demo') { console.log('Refusing to run: not lderp_demo.'); process.exit(2) }
const call = (token) => async (m, p, b) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'content-type': 'application/json', connection: 'close', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: b ? JSON.stringify(b) : undefined })
  let j = null; try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
let pass = 0, fail = 0
const check = (id, name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(5)} ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const err = (r) => `${r.status} ${r.body?.code ?? ''} ${(r.body?.message ?? '').slice(0, 200)}`
const enc = encodeURIComponent
const stamp = Date.now().toString(36).toUpperCase()
const A = call(await adminLogin(db))
const anon = call(null)

try {
  // ── The country code: needed before any PIN ──
  const company = (await A('GET', '/settings/company')).body.data
  const hadCode = company.phoneCountryCode ?? null
  if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: '91' })
  check('P0', 'Settings → Company keeps the country code as +91', (await A('GET', '/settings/company')).body.data.phoneCountryCode === '+91')

  // ── Two contractors from the master ──
  const cutOp = (await q(`SELECT id FROM operations WHERE kind = 'CUTTING' AND "isActive" ORDER BY name LIMIT 1`))[0]
  const mk = async (n) => (await A('POST', '/masters/contractors', { name: `ZZTEST Cutter ${n} ${stamp}`, operationIds: [cutOp.id] })).body?.data
  const conA = await mk('A'), conB = await mk('B')
  check('P1', 'two test contractors in the master', !!conA?.id && !!conB?.id)
  const digits = (n) => `9${String(Date.now()).slice(-8)}${n}`
  const phoneA = digits(1), phoneB = digits(2)

  // ── Giving a login: the PIN rules ──
  const give = (c, phone, pin) => A('POST', '/settings/users/contractor-login', { contractorId: c.id, phone, pin })
  let r = await give(conA, phoneA, '1111111')
  check('P2', 'a PIN of the wrong length is refused', r.status === 400 && r.body?.code === 'BAD_PIN', err(r))
  r = await give(conA, phoneA, '111111')
  check('P3', 'a repeated PIN is refused', r.status === 400 && r.body?.code === 'WEAK_PIN', err(r))
  r = await give(conA, phoneA, '123456')
  check('P4', 'a running PIN is refused', r.status === 400 && r.body?.code === 'WEAK_PIN', err(r))
  r = await give(conA, `0${phoneA.slice(0, 5)} ${phoneA.slice(5)}`, '482913')
  const userA = r.body?.data
  check('P5', "a contractor's login is made: no email, the Contractor role, the phone in E.164", r.status === 201 && userA?.email === null && userA?.role?.name === 'Contractor' && userA?.pinPhone === `+91${phoneA}`, err(r))
  r = await give(conB, phoneA, '730518')
  check('P6', "another contractor cannot take the same phone", r.status === 409 && r.body?.code === 'PHONE_TAKEN', err(r))
  r = await give(conB, phoneB, '730518')
  check('P7', 'the second contractor gets its own login', r.status === 201, err(r))

  // ── Signing in ──
  const pinLogin = (phone, pin) => anon('POST', '/auth/pin-login', { phone, pin })
  r = await pinLogin(`+91 ${phoneA.slice(0, 5)} ${phoneA.slice(5)}`, '482913')
  check('L1', 'signs in with the phone written any way and the PIN', r.status === 200 && !!r.body?.accessToken && r.body?.user?.contractorId === conA.id, err(r))
  const CA = call(r.body?.accessToken)
  r = await pinLogin(phoneA, '000000')
  check('L2', 'a wrong PIN is refused without saying which part was wrong', r.status === 401 && r.body?.message === 'Wrong phone number or PIN.', err(r))
  r = await anon('POST', '/auth/login', { email: `${phoneA}@nowhere.invalid`, password: 'whatever1' })
  check('L3', 'email sign-in does not reach a contractor login', r.status === 401)

  // ── The lockout: 5 wrong in a row (the default) ──
  const tries = Number((await A('GET', '/settings/preferences')).body.data.contractorPinTries ?? 5)
  let last = null
  for (let i = 0; i < tries; i++) last = await pinLogin(phoneB, '999990')
  check('L4', `after ${tries} wrong PINs the login is locked`, last?.status === 429 && last?.body?.code === 'PIN_LOCKED', err(last ?? { status: 0 }))
  r = await pinLogin(phoneB, '730518')
  check('L5', 'locked, even the right PIN is refused', r.status === 429 && r.body?.code === 'PIN_LOCKED', err(r))
  const userB = (await q(`SELECT id, "pinLockedUntil" FROM users WHERE "contractorId" = $1`, [conB.id]))[0]
  check('L6', 'Settings → People shows it locked', !!userB?.pinLockedUntil)
  r = await A('POST', `/settings/users/${userB.id}/unlock-pin`, {})
  check('L7', 'an administrator unlocks it', r.status === 200, err(r))
  r = await pinLogin(phoneB, '730518')
  check('L8', 'then the right PIN signs in', r.status === 200, err(r))
  const CB = call(r.body?.accessToken)

  // ── Scope (R36): My Work and its own stickers; nothing of the office's ──
  r = await CA('GET', '/my-work')
  check('S1', 'My Work opens, on its own contractor', r.status === 200 && r.body?.data?.contractor?.id === conA.id && r.body?.data?.own === true, err(r))
  r = await CA('GET', `/my-work?contractorId=${conB.id}`)
  check('S2', "asking for another contractor's work still shows its own", r.status === 200 && r.body?.data?.contractor?.id === conA.id, err(r))
  for (const [path, what] of [['/inventory/requisitions', 'requisitions'], ['/masters/items', 'items'], ['/settings/users', 'people'], ['/production/orders', 'orders'], ['/reports', 'reports'], ['/dashboard', 'the dashboard']]) {
    r = await CA('GET', path)
    check('S3', `the office's ${what} are refused, with a plain message`, r.status === 403 && r.body?.code === 'NOT_FOR_CONTRACTORS', err(r))
  }
  r = await CA('GET', '/auth/me')
  check('S4', 'its own account still reads, with its contractor', r.status === 200 && r.body?.user?.contractorId === conA.id, err(r))
  const inStore = (await q(`SELECT code FROM stock_packages WHERE status = 'IN_STOCK' ORDER BY "createdAt" DESC LIMIT 1`))[0]
  r = await CA('GET', `/scan/${enc(inStore.code)}`)
  check('E28', `a sticker that is not with it (${inStore.code} in a store) is refused`, r.status === 403 && r.body?.code === 'NOT_YOURS', err(r))

  // ── Rolls on their way to contractor A (tools/e2e-floor-setup.ts) ──
  const here = dirname(fileURLToPath(import.meta.url))
  const repo = resolve(here, '..', '..')
  const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-floor-setup.ts')], {
    cwd: resolve(repo, 'apps/api'),
    env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA, FLOOR_TO_CONTRACTOR: conA.id },
    encoding: 'utf8',
  })
  const floor = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
  check('S5', 'two rolls issued to contractor A', !!floor?.held, (setup.stderr || '').slice(-300))
  if (floor) {
    r = await CA('GET', '/my-work')
    const coming = r.body?.data?.coming?.rolls ?? []
    check('S6', 'My Work shows both rolls coming to it, with who sent them', coming.length >= 2 && coming.some((x) => x.code === floor.held) && coming.every((x) => !!x.from && !!x.handoverId), JSON.stringify(coming).slice(0, 200))
    const json = JSON.stringify(r.body)
    check('E30', 'no rate, value, amount or cost comes back to a contractor (R38)', !/"(rate|unitRate|value|amount|cost|price|ratePerPiece)[A-Za-z]*"\s*:/.test(json), json.slice(0, 200))
    r = await CA('GET', `/scan/${enc(floor.held)}`)
    check('S7', 'its own roll on the way opens on a scan', r.status === 200 && r.body?.data?.status === 'In transit', err(r))
    r = await CB('GET', `/scan/${enc(floor.held)}`)
    check('E28', "the other contractor cannot open contractor A's roll", r.status === 403 && r.body?.code === 'NOT_YOURS', err(r))
    const hA = coming.find((x) => x.code === floor.held).handoverId
    r = await CB('POST', `/packages/handovers/${hA}/count-in`, { receivedQty: 60 })
    check('S8', "the other contractor cannot count in contractor A's roll", r.status === 403 && r.body?.code === 'NOT_YOURS', err(r))
    r = await CA('POST', `/packages/handovers/${hA}/count-in`, { receivedQty: 60, requestId: `zz-count-${stamp}` })
    check('S9', 'contractor A counts its own roll in, on its own login', r.status === 200, err(r))
    const h = (await q(`SELECT "receivedForContractorId", "receivedById", status FROM package_handovers WHERE id = $1`, [hA]))[0]
    check('S10', 'the hand-over records it was counted in for contractor A, by its own login', h?.status === 'COUNTED' && h.receivedForContractorId === conA.id && h.receivedById === userA.id)
    r = await CA('POST', `/packages/handovers/${hA}/count-in`, { receivedQty: 60, requestId: `zz-count-${stamp}` })
    check('S11', 'the same count-in sent again is counted once (R39)', r.status === 200 && r.body?.repeat === true, err(r))
    r = await CA('GET', '/my-work')
    check('S12', 'My Work now shows the roll with it', (r.body?.data?.withMe?.rolls ?? []).some((x) => x.code === floor.held))

    // ── A supervisor saves a lay for contractor A (E29, R37) ──
    const lay = {
      issueId: floor.layId,
      contractorId: conA.id,
      markerLength: 9.2,
      bundleSize: 12,
      sizes: [{ sizeId: (await q(`SELECT "sizeId" FROM mo_line_sizes WHERE "moLineId" = (SELECT "moLineId" FROM cutting_orders WHERE id = $1) LIMIT 1`, [floor.layId]))[0].sizeId, perPly: 1 }],
      rolls: [{ packageId: floor.heldId, plies: 6, endBit: 4.8, damage: 0, short: 0 }],
      clientKey: `zz-lay-${stamp}`,
    }
    r = await A('POST', `/production/cutting/${floor.moId}/lays`, lay)
    check('E29', 'the supervisor saves the lay for contractor A', r.status === 201, err(r))
    const ev = (await q(`SELECT "contractorId", "createdById", scanned FROM wip_events WHERE "cuttingOrderId" = $1 AND type = 'CUT'`, [floor.layId]))[0]
    const adminId = (await q(`SELECT id FROM users WHERE lower(email) = lower($1)`, [process.env.E2E_EMAIL]))[0].id
    check('E29', 'the cut records both: the contractor who did it and the user who saved it', ev?.contractorId === conA.id && ev?.createdById === adminId, JSON.stringify(ev))
    r = await CA('GET', '/my-work')
    check('S13', "the cut is in contractor A's Done today", (r.body?.data?.doneToday ?? []).some((e) => e.type === 'CUT' && e.pieces === 6), JSON.stringify(r.body?.data?.doneToday ?? []).slice(0, 200))

    // ── Bundle stickers: the link, the count, the audited reprint (R19, E20) ──
    r = await A('GET', `/production/orders/${floor.moId}/stickers?cutting=${floor.layId}`)
    const b = r.body?.data?.bundles?.[0]
    check('R19', 'a bundle sticker carries its plies and roll, and the link address for its QR', r.status === 200 && 'linkAddress' in (r.body?.data ?? {}) && b?.plyFrom === 1 && b?.plyTo === 6 && b?.rolls?.[0]?.code === floor.held, JSON.stringify(b).slice(0, 200))
    r = await A('POST', '/production/bundles/printed', { ids: [b.id] })
    check('R19', 'the first print is counted, not a reprint', r.status === 200 && (r.body?.reprinted ?? []).length === 0, err(r))
    r = await A('POST', '/production/bundles/printed', { ids: [b.id] })
    const audited = (await q(`SELECT 1 FROM audit_logs WHERE "entityType" = 'ProductionBundle' AND "entityId" = $1`, [b.id])).length
    check('E20', 'printed again: same code, counted, and the reprint is in the audit log', r.body?.reprinted?.[0] === b.code && audited >= 1 && (await q(`SELECT "printCount" FROM production_bundles WHERE id = $1`, [b.id]))[0].printCount === 2, err(r))
    r = await CA('GET', `/production/orders/${floor.moId}/stickers`)
    check('S14', "the contractor cannot print the office's stickers", r.status === 403, err(r))
  }

  // ── The demo's country code as it was ──
  if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: null })
} catch (e) {
  check('RUN', 'the run finished', false, String(e?.stack ?? e).slice(0, 400))
}
// The shared demo: other sessions' tests and screens expect every user to have an email, so the
// test contractor logins made here get a stand-in one now that the checks are done (demo only).
await q(`UPDATE users u SET email = 'zztest.contractor.' || lower(c.code) || '.' || u.id || '@example.com'
  FROM contractors c WHERE c.id = u."contractorId" AND u.email IS NULL AND c.name LIKE 'ZZTEST %'`)
console.log(`\n${pass} passed, ${fail} failed`)
await db.end()
await exit(fail ? 1 : 0)
