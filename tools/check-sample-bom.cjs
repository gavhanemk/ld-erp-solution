// The sample BOM is the Masters BOM (owner, 16 Dec 2026, part 2): a sample's
// materials are DRAFT BOMs of its development style, its rows are built from
// them, and handover hands them to Masters. Local lderp_sampling only, through
// the real routes; files go to a fresh local folder removed at the end.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Sample BOM checks require local lderp_sampling')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.SAMPLING_ENABLED = 'true'
process.env.NODE_ENV = 'test'
const fs = require('node:fs')
const path = require('node:path')
const nodeCrypto = require('node:crypto')
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
process.env.STORAGE_DRIVER = 'local'
process.env.LOCAL_STORAGE_SECRET = 'check-sample-bom-only-' + nodeCrypto.randomBytes(24).toString('hex')
const checkFiles = path.join(__dirname, '..', '.local-sampling', 'check-files-sample-bom')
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

  const M = 'sample-size-M'
  const sizeRun = (await db.size.findUniqueOrThrow({ where: { id: M } })).sizeGroupId
  const styled = async (colors = ['White', 'Navy']) => {
    const doc = await newRequest()
    const made = await act(doc.id, 'CREATE_STYLE', { name: zz('bom shirt'), category: 'Shirt', sizeGroupId: sizeRun, colors })
    assert.equal(made.status, 200, JSON.stringify(made.body))
    return made.body.data
  }
  // A Masters BOM, as the BOM form saves one.
  const bomLine = (componentItemId, qtyPerUnit, unitCost = 100, extra = {}) => ({ componentItemId, qtyPerUnit, unitCost, wastagePercent: 0, sortOrder: 0, ...extra })
  const bomFor = (styleId, colours, lines) =>
    call('POST', '/masters/bom', { styleId, color: colours[0] ?? null, colors: colours, notes: '', lines: lines.map((l, i) => ({ ...l, sortOrder: i })) })

  // ── Masters BOM rules for a style in sampling ───────────────────────────────
  const sample = await styled()
  const draftBom = await bomFor(sample.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5)])
  check('a draft BOM can be made for a style in sampling', () => {
    assert.equal(draftBom.status, 201, JSON.stringify(draftBom.body))
    assert.equal(draftBom.body.data.status, 'DRAFT')
    assert.equal(draftBom.body.data.sampleRecord, false)
  })
  const earlyApprove = draftBom.status === 201 ? await call('PATCH', `/masters/bom/${draftBom.body.data.id}/approve`, {}) : draftBom
  check('a BOM of a style still in sampling is not approved', () => {
    assert.equal(earlyApprove.status, 409, JSON.stringify(earlyApprove.body))
    assert.equal(earlyApprove.body.code, 'STYLE_IN_DEVELOPMENT')
    assert.match(earlyApprove.body.message, /approved after the handover/)
  })
  const prodStyle = await db.style.create({
    data: {
      code: `ZZSB-${stamp}`,
      name: zz('production shirt'),
      brandId: 'sample-brand',
      brandType: (await db.brand.findUniqueOrThrow({ where: { id: 'sample-brand' } })).type,
      category: 'Shirt',
      sizeGroupId: sizeRun,
      colors: ['Black'],
      stage: 'PRODUCTION',
    },
  })
  const prodBom = await bomFor(prodStyle.id, ['Black'], [bomLine('sample-fabric', 1.2)])
  const prodApprove = prodBom.status === 201 ? await call('PATCH', `/masters/bom/${prodBom.body.data.id}/approve`, {}) : prodBom
  check('a production style’s BOM still approves', () => {
    assert.equal(prodBom.status, 201, JSON.stringify(prodBom.body))
    assert.equal(prodApprove.status, 200, JSON.stringify(prodApprove.body))
  })

  // ── Later checks (tasks 3, 6, 7) ────────────────────────────────────────────

  console.log(`\n${passed} sample BOM checks passed on local lderp_sampling.`)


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
