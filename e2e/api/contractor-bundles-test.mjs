// Sticker tracking Phase 3 (docs/16 §15, S5, E16–E18, E28–E30) on the DEMO API (E2E_API) and DEMO
// database (lderp_demo): contractors working their own bundles from their login, the floor's bundle
// scan, and the loss reasons a floor save names. Two test contractors (ZZTEST) from the Contractors
// master; bundles on their way to one's stitching step and in hand there, and one on its way to the
// other's (tools/e2e-bundle-setup.ts).
//
// Checks: My Work lists the bundles coming with their card and in hand with their step; the contractor
// counts in a bundle to their step (S5), and not another's (403); opening another's bundle is refused
// (E28); work recorded at their step needs a reason for damaged pieces, and is theirs, signed in; at
// another's step it is refused; the same count-in sent twice counts once (E18); a supervisor records
// work for a contractor and both are kept (E29); no money comes back (E30); the floor's bundle scan
// says where a bundle is (R21, E16) and refuses a code that is not a bundle; a contractor cannot call it.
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
const err = (r) => `${r.status} ${r.body?.code ?? ''} ${(r.body?.message ?? '').slice(0, 220)}`
const enc = encodeURIComponent
const stamp = Date.now().toString(36).toUpperCase()
const A = call(await adminLogin(db))
const anon = call(null)
const key = (s) => `zz-${s}-${stamp}`.toLowerCase()
/** Any key that carries money: a contractor never sees one (R38). */
const moneyKeys = (o) => JSON.stringify(o ?? {}).match(/"(rate|unitRate|value|amount|cost|price|chargeRate|avgRate)"\s*:\s*[^n]/gi) ?? []

try {
  const company = (await A('GET', '/settings/company')).body.data
  const hadCode = company.phoneCountryCode ?? null
  if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: '91' })

  // ── Two contractors, one with a login ──
  const sewOp = (await q(`SELECT id FROM operations WHERE kind = 'STITCHING' AND "isActive" ORDER BY name LIMIT 1`))[0]
  const mineC = (await A('POST', '/masters/contractors', { name: `ZZTEST Bundles ${stamp}`, operationIds: [sewOp.id] })).body.data
  const otherC = (await A('POST', '/masters/contractors', { name: `ZZTEST Other ${stamp}`, operationIds: [sewOp.id] })).body.data
  const phone = `7${String(Date.now()).slice(-9)}`
  await A('POST', '/settings/users/contractor-login', { contractorId: mineC.id, phone, pin: '715392' })
  const C = call((await anon('POST', '/auth/pin-login', { phone, pin: '715392' })).body?.accessToken)

  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-bundle-setup.ts')], {
    cwd: resolve(repo, 'apps/api'),
    env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA, BUNDLE_CONTRACTOR: mineC.id, BUNDLE_OTHER: otherC.id },
    encoding: 'utf8',
  })
  const f = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
  check('B0', 'bundles on their way to the contractor’s step, one in hand, one on its way to another’s', !!f?.transfer?.lines?.length, (setup.stderr || '').slice(-300))

  // ── My Work: the bundles coming with their card, and in hand with their step ──
  let r = await C('GET', '/my-work')
  const coming = r.body?.data?.coming?.bundles ?? []
  const withMe = r.body?.data?.withMe?.bundles ?? []
  check('B1', 'My Work lists each bundle coming with its card and line, to count in', f.transfer.lines.every((l) => coming.some((b) => b.code === l.code && b.transferId === f.transfer.id && b.lineId === l.id)), JSON.stringify(coming).slice(0, 300))
  check('B2', 'My Work lists the bundle in hand at their step, with the order and step to record work', withMe.some((b) => b.code === f.held.code && b.bucket === 'WIP' && b.stepId === f.stepId && b.order?.id === f.moId), JSON.stringify(withMe).slice(0, 300))
  check('B3', 'none of it is another contractor’s', !coming.some((b) => b.code === f.other.code))
  check('E30a', 'My Work carries no rate, value or cost', moneyKeys(r.body).length === 0, moneyKeys(r.body).join(', '))

  // ── S5: count in their own bundle; another's is refused ──
  const [l1, l2] = f.transfer.lines
  r = await C('POST', `/production/transfers/${f.transfer.id}/receive`, { lines: [{ lineId: l1.id, qty: l1.qty }], clientKey: key('in1'), scanned: true, capturedAt: new Date().toISOString() })
  check('S5a', 'the contractor counts in a bundle on its way to their step', r.status === 200 && /counted in/.test(r.body?.message ?? ''), err(r))
  check('E30b', '…and the answer carries the words only, no record', r.body?.data === undefined)
  const ev = (await q(`SELECT e."contractorId", e."contractorSource", e.scanned, e."capturedAt" FROM wip_events e WHERE e."transferId" = $1 AND e.type = 'RECEIVE' ORDER BY e."createdAt" DESC LIMIT 1`, [f.transfer.id]))[0]
  check('S5b', 'the count-in is theirs, signed in, scanned, with the phone’s clock', ev?.contractorId === mineC.id && ev?.contractorSource === 'SIGNED_IN' && ev?.scanned === true && !!ev?.capturedAt, JSON.stringify(ev))
  r = await C('POST', `/production/transfers/${f.transfer.id}/receive`, { lines: [{ lineId: l1.id, qty: l1.qty }], clientKey: key('in1') })
  const receives = (await q(`SELECT count(*)::int n FROM wip_events WHERE "transferId" = $1 AND type = 'RECEIVE'`, [f.transfer.id]))[0].n
  check('E18', 'the same count-in sent twice counts once', r.status === 200 && receives === 1, `${err(r)} · ${receives} count-ins`)
  r = await C('POST', `/production/transfers/${f.other.transferId}/receive`, { lines: [{ lineId: f.other.lineId, qty: 10 }], clientKey: key('other') })
  check('S5c', "counting in a bundle on its way to another contractor's step is refused (403)", r.status === 403 && r.body?.code === 'NOT_YOURS', err(r))
  r = await C('GET', `/scan/${enc(f.other.code)}`)
  check('E28', "opening another contractor's bundle is refused with a plain message", r.status === 403 && r.body?.code === 'NOT_YOURS', err(r))

  // ── Record work at their step: why damaged pieces are damaged ──
  r = await C('GET', '/production/loss-reasons')
  const reasons = r.body?.data ?? []
  check('B4', 'the contractor reads the loss reasons for pieces: names only', r.status === 200 && reasons.length > 0 && reasons.every((x) => Object.keys(x).sort().join() === 'id,name'), err(r))
  const required = r.body?.required === true
  r = await C('POST', `/production/orders/${f.moId}/steps/${f.stepId}/work`, { lines: [{ bundleId: f.held.bundleId, done: 7, damaged: 2 }], clientKey: key('w0') })
  check('B5', required ? 'damaged pieces with no reason are refused, naming the bundle' : 'damaged pieces with no words are refused', r.status === 400 && (required ? r.body?.code === 'NO_LOSS_REASON' && r.body.message.startsWith(`${f.held.code}: say why the 2 pieces are damaged`) : r.body?.code === 'NO_REASON'), err(r))
  r = await C('POST', `/production/orders/${f.moId}/steps/${f.stepId}/work`, { lines: [{ bundleId: f.held.bundleId, done: 7, damaged: 2, damagedReasonId: reasons[0]?.id }], reason: 'ZZTEST torn', clientKey: key('w1'), scanned: true })
  check('B6', 'the contractor records work on their bundle, with the reason', r.status === 201, err(r))
  const w = (await q(`SELECT e."contractorId", e."contractorSource", x."lossReasonId" FROM wip_events e JOIN wip_entries x ON x."eventId" = e.id WHERE e."moId" = $1 AND e.type = 'PROCESS' AND x.bucket = 'DAMAGED' ORDER BY e."createdAt" DESC LIMIT 1`, [f.moId]))[0]
  check('B7', 'the work is theirs, signed in, and the damaged row names the reason', w?.contractorId === mineC.id && w?.contractorSource === 'SIGNED_IN' && w?.lossReasonId === reasons[0]?.id, JSON.stringify(w))
  r = await C('POST', `/production/orders/${f.other.moId}/steps/${f.other.stepId}/work`, { lines: [{ bundleId: f.other.bundleId, done: 1 }], clientKey: key('w2') })
  check('B8', "recording work at another contractor's step is refused (403)", r.status === 403 && r.body?.code === 'NOT_YOURS', err(r))
  r = await C('POST', `/production/orders/${f.moId}/steps/${f.stepId}/decide`, { from: 'DAMAGED', to: 'REWORK', lines: [{ bundleId: f.held.bundleId, qty: 1 }], reason: 'ZZTEST try' })
  check('B9', 'deciding on damaged pieces stays with the office (403)', r.status === 403 && r.body?.code === 'NOT_FOR_CONTRACTORS', err(r))
  r = await C('GET', `/production/bundles/scan?code=${enc(f.held.code)}`)
  check('B10', "the floor's bundle scan is the office's (403)", r.status === 403, err(r))

  // ── E29: a supervisor records work for the contractor; both are kept ──
  r = await A('POST', `/production/orders/${f.moId}/steps/${f.stepId}/work`, { lines: [{ bundleId: f.held.bundleId, done: 1 }], contractorId: mineC.id, clientKey: key('w3') })
  const s = (await q(`SELECT e."contractorId", e."contractorSource", u.email FROM wip_events e JOIN users u ON u.id = e."createdById" WHERE e."moId" = $1 AND e.type = 'PROCESS' ORDER BY e."createdAt" DESC LIMIT 1`, [f.moId]))[0]
  check('E29', 'a supervisor records work for a contractor: the contractor (picked) and the supervisor are both kept', r.status === 201 && s?.contractorId === mineC.id && s?.contractorSource === 'PICKED' && s?.email === 'zztest.admin@ldcottonmills.com', `${err(r)} · ${JSON.stringify(s)}`)

  // ── The floor's bundle scan (R21, E16) ──
  r = await A('GET', `/production/bundles/scan?code=${enc(l2.code)}`)
  check('E16a', 'a bundle scanned says where it is: on its way to the step, not counted in', r.status === 200 && r.body.data.id === l2.bundleId && new RegExp(`^${l2.code} is on its way to ${f.step}`).test(r.body.data.where) && /not been counted in/.test(r.body.data.where), err(r) + ' ' + r.body?.data?.where)
  r = await A('GET', `/production/bundles/scan?code=${enc(`https://erp.example.com/s/${l1.code.toLowerCase()}`)}`)
  check('E27', 'a sticker link from a phone camera reads as the bundle', r.status === 200 && r.body.data.code === l1.code && /in hand at/.test(r.body.data.where), err(r))
  r = await A('GET', `/production/bundles/scan?code=ZZ-NOT-A-BUNDLE`)
  check('E16b', 'a code that is no bundle is refused, saying so', r.status === 404 && r.body?.code === 'NOT_A_BUNDLE', err(r))
  r = await A('GET', '/production/contractors?stepId=' + f.stepId)
  check('B11', "the step's contractor pick lists the process's contractors and the routing's own", r.status === 200 && r.body.planned?.id === mineC.id && r.body.data.some((c) => c.id === mineC.id), err(r))

  if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: null })
} catch (e) {
  check('RUN', 'the run finished', false, String(e?.stack ?? e).slice(0, 400))
}
// The shared demo: other sessions' tests and screens expect every user to have an email (demo only).
await q(`UPDATE users u SET email = 'zztest.contractor.' || lower(c.code) || '.' || u.id || '@example.com'
  FROM contractors c WHERE c.id = u."contractorId" AND u.email IS NULL AND c.name LIKE 'ZZTEST %'`)
console.log(`\n${pass} passed, ${fail} failed`)
await db.end()
await exit(fail ? 1 : 0)
