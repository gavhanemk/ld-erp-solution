// users.email is optional (docs/16 §5.2, Phase 3): every screen and report that shows users still
// opens with an email-less contractor login present and active. On the DEMO API (E2E_API) and DEMO
// database (lderp_demo). A test contractor (ZZTEST) gets a login with no email, counts a roll in on
// it (so the audit log, a package's history and Track & trace name it), and then, as the
// administrator: the user list and its search, the person's records, the activity (audit) log, its
// filter by that person, system status, notifications, a package's card and trace, a manufacturing
// order's history and a purchase order's history. At the end the test login gets a stand-in demo
// address, because other sessions' tests on the shared demo expect every user to have an email.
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
const check = (id, name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(4)} ${name}${extra && !ok ? `  — ${extra}` : ''}`) }
const err = (r) => `${r.status} ${r.body?.code ?? ''} ${(r.body?.message ?? '').slice(0, 200)}`
const ok200 = (r) => r.status === 200 && r.body?.success !== false
const stamp = Date.now().toString(36).toUpperCase()
const A = call(await adminLogin(db))

try {
  // ── An email-less contractor login, active, that has done something ──
  const hadCode = (await A('GET', '/settings/company')).body.data.phoneCountryCode ?? null
  if (!hadCode) await A('PATCH', '/settings/company', { phoneCountryCode: '+91' })
  const cutOp = (await q(`SELECT id FROM operations WHERE kind = 'CUTTING' AND "isActive" ORDER BY name LIMIT 1`))[0]
  const con = (await A('POST', '/masters/contractors', { name: `ZZTEST NoEmail ${stamp}`, operationIds: [cutOp.id] })).body.data
  const phone = `8${String(Date.now()).slice(-9)}`
  let r = await A('POST', '/settings/users/contractor-login', { contractorId: con.id, phone, pin: '604281' })
  const user = r.body?.data
  check('U0', 'an email-less contractor login is made', r.status === 201 && user?.email === null, err(r))
  const C = call((await call(null)('POST', '/auth/pin-login', { phone, pin: '604281' })).body?.accessToken)
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const setup = spawnSync(process.execPath, [resolve(repo, 'node_modules/tsx/dist/cli.mjs'), resolve(repo, 'tools/e2e-floor-setup.ts')], {
    cwd: resolve(repo, 'apps/api'),
    env: { ...process.env, DATABASE_URL: process.env.E2E_DB_PRISMA, DIRECT_URL: process.env.E2E_DB_PRISMA, FLOOR_TO_CONTRACTOR: con.id },
    encoding: 'utf8',
  })
  const floor = JSON.parse((setup.stdout || '').trim().split('\n').pop() || 'null')
  const coming = (await C('GET', '/my-work')).body?.data?.coming?.rolls ?? []
  r = await C('POST', `/packages/handovers/${coming.find((x) => x.code === floor?.held)?.handoverId}/count-in`, {})
  check('U1', 'it counts a roll in, so its name is in the audit log and the roll’s history', r.status === 200, err(r))

  // ── Every screen and report that shows users ──
  r = await A('GET', '/settings/users')
  check('U2', 'People: the user list opens, with the login and no email', ok200(r) && r.body.data.some((u) => u.id === user.id && u.email === null && u.pinPhone === `+91${phone}`), err(r))
  r = await A('GET', `/settings/users?q=${encodeURIComponent(con.name)}`)
  check('U3', 'People: searching by its name finds it', ok200(r) && r.body.data.some((u) => u.id === user.id), err(r))
  r = await A('GET', '/settings/users?q=zz')
  check('U4', 'People: a search that also looks at emails still answers', ok200(r), err(r))
  r = await A('GET', `/settings/users/${user.id}/records`)
  check('U5', "People: what the ERP holds with its name on opens", ok200(r) && r.body.data.total >= 1, err(r))
  r = await A('GET', '/settings/activity')
  check('U6', 'the activity (audit) log opens, naming it with no email', ok200(r) && r.body.data.some((e) => e.user?.id === user.id && e.user.email === null), err(r))
  r = await A('GET', `/settings/activity?userId=${user.id}`)
  check('U7', 'the activity log filtered by that person opens', ok200(r) && r.body.data.length >= 1 && r.body.data.every((e) => e.user?.id === user.id), err(r))
  r = await A('GET', '/settings/system')
  check('U8', 'system status, which counts active users, opens', ok200(r), err(r))
  r = await A('GET', '/notifications?limit=10')
  check('U9', "the administrator's notifications open", ok200(r), err(r))
  r = await C('GET', '/notifications?limit=10')
  check('U10', "the contractor's own notifications open", ok200(r), err(r))
  r = await C('GET', '/auth/me')
  check('U11', 'its own account reads, with no email', ok200(r) && r.body.user?.email === null, err(r))
  r = await A('GET', `/packages/${floor.heldId}`)
  check('U12', "the roll's card names it in the history", ok200(r) && (r.body.data?.moves ?? []).some((m) => m.by === user.name), err(r))
  r = await A('GET', `/trace/package/${floor.heldId}`)
  check('U13', "the roll's Track & trace story opens", ok200(r) && JSON.stringify(r.body).includes(user.name), err(r))
  r = await A('GET', `/production/orders/${floor.moId}/history`)
  check('U14', "the order's history opens", ok200(r), err(r))
  const po = (await q(`SELECT id FROM purchase_orders ORDER BY "createdAt" DESC LIMIT 1`))[0]
  if (po) {
    r = await A('GET', `/purchase/orders/${po.id}/history`)
    check('U15', "a purchase order's history (who did what, by login) opens", ok200(r), err(r))
  }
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
