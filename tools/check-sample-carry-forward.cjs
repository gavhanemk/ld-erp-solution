// Sampling: enter once, carry forward (owner, 16 Dec 2026): what a sample
// already knows fills the next step — the standard measurement points, the
// colours, the route, the construction table, the tech pack reference, and the
// style as the one home of season and garment type. Local lderp_sampling only,
// through the real routes; files go to a fresh local folder removed at the end,
// and the master rows it adds are removed.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Carry-forward checks require local lderp_sampling')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.SAMPLING_ENABLED = 'true'
process.env.NODE_ENV = 'test'
const fs = require('node:fs')
const path = require('node:path')
const nodeCrypto = require('node:crypto')
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
process.env.STORAGE_DRIVER = 'local'
process.env.LOCAL_STORAGE_SECRET = 'check-carry-forward-only-' + nodeCrypto.randomBytes(24).toString('hex')
const checkFiles = path.join(__dirname, '..', '.local-sampling', 'check-files-carry-forward')
fs.mkdirSync(checkFiles, { recursive: true })
const fileRoot = fs.mkdtempSync(path.join(checkFiles, 'run-'))
process.env.LOCAL_STORAGE_DIR = fileRoot
require('./register-ts.cjs')
require('express-async-errors')
const express = require('express')
const { prisma: db } = require('../packages/database/src/index.ts')
const sampling = require('../apps/api/src/routes/sampling.routes.ts').default
const masters = require('../apps/api/src/routes/master.routes.ts').default
const localFiles = require('../apps/api/src/routes/localFiles.routes.ts').default
const { ZodError } = require('zod')

let passed = 0,
  server
const check = (label, fn) => {
  fn()
  passed++
  console.log('PASS ' + label)
}
const stamp = String(Date.now()).slice(-6)
const zz = (name) => `ZZ ${stamp} ${name}`

async function main() {
  const [{ db: dbName }] = await db.$queryRaw`SELECT current_database() AS db`
  assert.equal(dbName, 'lderp_sampling')
  const api = express()
  api.use('/api/local-files', localFiles)
  api.use(express.json({ limit: '5mb' }))
  api.use((req, res, next) => {
    req.user = { id: 'sample-user', name: 'Test manager', role: 'Super Admin', superAdmin: true, roleId: 'local', email: 'sampler@example.com' }
    if (req.headers['x-permissions'] !== undefined)
      req.user = { ...req.user, role: 'Test operator', superAdmin: false, permissions: String(req.headers['x-permissions']).split(',') }
    next()
  })
  api.use('/sampling', sampling)
  api.use('/masters', masters)
  api.use((err, req, res, next) =>
    res.status(err.statusCode ?? (err instanceof ZodError ? 400 : 500)).json({ message: err.message, code: err.code })
  )
  server = api.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  process.env.LOCAL_STORAGE_BASE_URL = `${origin}/api/local-files`
  const call = async (method, p, body, perms) => {
    const r = await fetch(origin + p, {
      method,
      headers: { 'content-type': 'application/json', ...(perms !== undefined ? { 'x-permissions': perms } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: r.status, body: await r.json() }
  }
  // A new request, as the New sample request window sends one.
  const newRequest = async (fields = {}) => {
    const made = await call('POST', '/sampling', {
      clientKey: crypto.randomUUID(),
      title: zz('carry forward'),
      customerId: 'sample-buyer',
      brandId: 'sample-brand',
      owner: 'Test manager',
      brief: 'Carry-forward check.',
      buyerRef: 'ZZ-CF',
      requiredAt: null,
      ...fields,
    })
    assert.equal(made.status, 201, JSON.stringify(made.body))
    return made.body.data
  }
  // An action on a request's newest round, at its current version.
  const act = async (requestId, action, data, perms) => {
    const now = (await call('GET', `/sampling/${requestId}`)).body.data
    const roundId = [...now.rounds].sort((a, b) => b.revision - a.revision)[0].id
    return call('POST', `/sampling/${requestId}/actions`, { version: now.version, roundId, action, data }, perms)
  }
  const read = async (requestId) => (await call('GET', `/sampling/${requestId}`)).body.data
  const newest = (doc) => [...doc.rounds].sort((a, b) => b.revision - a.revision)[0]
  const lookups = async () => (await call('GET', '/sampling/lookups')).body.data

  // ── Measurement points: the master starts with the standard ones ────────────
  const points = (await lookups()).measurementPoints
  check('the master starts with the standard shirt and T-shirt points', () => {
    const byName = new Map(points.map((p) => [p.name, p]))
    for (const n of ['Chest ½', 'Bottom ½', 'Front length from HPS', 'Across shoulder', 'Sleeve length', 'Armhole (straight)'])
      assert.deepEqual([...(byName.get(n)?.garmentTypes ?? [])].sort(), ['Shirt', 'T-Shirt'], n)
    for (const n of ['Waist ½', 'Back length (centre back)', 'Collar length (neckband)', 'Cuff length (buttoned)'])
      assert.deepEqual(byName.get(n)?.garmentTypes, ['Shirt'], n)
    for (const n of ['Neck width', 'Front neck drop', 'Sleeve opening ½'])
      assert.deepEqual(byName.get(n)?.garmentTypes, ['T-Shirt'], n)
    assert.equal(Number(byName.get('Chest ½').tolerance), 1)
    assert.equal(byName.get('Chest ½').unit, 'cm')
    assert.ok(byName.get('Chest ½').howToMeasure.length > 10)
  })

  // ── Later checks go here (tasks 2–5) ────────────────────────────────────────

  console.log(`\n${passed} carry-forward checks passed on local lderp_sampling.`)
}
main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    if (server) await new Promise((resolve) => server.close(resolve))
    await db.$disconnect()
    fs.rmSync(fileRoot, { recursive: true, force: true })
  })
