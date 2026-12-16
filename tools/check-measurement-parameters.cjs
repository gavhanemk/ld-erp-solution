// Masters → Measurement Parameters (owner, 15 Dec 2026): the points a sample's
// Measurements part picks from, with their garment types, default tolerance,
// unit and how to measure; and a point added from a sample. Local
// lderp_sampling only, through the real routes; removes its own rows.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Measurement parameter checks require local lderp_sampling')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.SAMPLING_ENABLED = 'true'
process.env.NODE_ENV = 'test'
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
require('./register-ts.cjs')
require('express-async-errors')
const express = require('express')
const { prisma: db } = require('../packages/database/src/index.ts')
const sampling = require('../apps/api/src/routes/sampling.routes.ts').default
const masters = require('../apps/api/src/routes/master.routes.ts').default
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
  api.use(express.json())
  api.use((req, res, next) => {
    req.user = { id: 'sample-user', name: 'Test manager', role: 'Super Admin', superAdmin: true, roleId: 'local', email: 'sampler@example.com' }
    if (req.headers['x-permissions'] !== undefined)
      req.user = {
        ...req.user,
        role: 'Test operator',
        superAdmin: false,
        permissions: String(req.headers['x-permissions']).split(','),
      }
    next()
  })
  api.use('/sampling', sampling)
  api.use('/masters', masters)
  api.use((err, req, res, next) =>
    res
      .status(err.statusCode ?? (err instanceof ZodError ? 400 : 500))
      .json({ message: err.message, code: err.code })
  )
  server = api.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (method, path, body, perms) => {
    const r = await fetch(origin + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(perms !== undefined ? { 'x-permissions': perms } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: r.status, body: await r.json() }
  }
  const sampler = 'sampling:view,sampling:create,sampling:edit'
  const master = '/masters/measurement-parameters'

  // ── The master ──────────────────────────────────────────────────────────────
  const chest = await call('POST', master, {
    name: `ZZ ${stamp}  Chest ½`,
    garmentTypes: ['Shirt'],
    tolerance: 1,
    unit: 'cm',
    howToMeasure: '1 cm below armhole',
  })
  check('masters adds a point with its garment types, tolerance, unit and note', () => {
    assert.equal(chest.status, 201, JSON.stringify(chest.body))
    const p = chest.body.data
    assert.deepEqual(
      [p.name, p.garmentTypes, Number(p.tolerance), p.unit, p.howToMeasure],
      [zz('Chest ½'), ['Shirt'], 1, 'cm', '1 cm below armhole']
    )
  })
  const again = await call('POST', master, { name: `zz ${stamp} CHEST ½` })
  check('the same name in other capitals is refused', () => {
    assert.equal(again.status, 400, JSON.stringify(again.body))
    assert.match(again.body.message, /already exists/)
  })
  const badUnit = await call('POST', master, { name: zz('Hip'), unit: 'mm' })
  const badTolerance = await call('POST', master, { name: zz('Hip'), tolerance: 101 })
  const badName = await call('POST', master, { name: 'x' })
  check('a unit, tolerance or name out of range is refused', () => {
    assert.deepEqual([badUnit.status, badTolerance.status, badName.status], [400, 400, 400])
  })
  // Two decimals are two decimals, whatever the computer's sums make of 1.1 or 2.3 (review, 15 Dec 2026).
  const tolerances = []
  for (const [i, tolerance] of [1.1, 2.3, 0.29, 4.35].entries())
    tolerances.push((await call('POST', master, { name: zz(`Tolerance ${i}`), tolerance })).status)
  const threeDecimals = await call('POST', master, { name: zz('Tolerance x'), tolerance: 1.234 })
  check('a tolerance to two decimals is taken, and one to three is refused', () => {
    assert.deepEqual(tolerances, [201, 201, 201, 201])
    assert.equal(threeDecimals.status, 400)
  })
  const tidy = await call('POST', master, {
    name: zz('Length'),
    garmentTypes: [' Shirt ', '', 'shirt', 'Trouser'],
    howToMeasure: '  ',
  })
  check('garment types are tidied and an empty note is saved as none', () => {
    assert.equal(tidy.status, 201, JSON.stringify(tidy.body))
    assert.deepEqual([tidy.body.data.garmentTypes, tidy.body.data.howToMeasure, tidy.body.data.unit], [['Shirt', 'Trouser'], null, 'cm'])
  })
  const read = await call('GET', `${master}?q=${encodeURIComponent(`ZZ ${stamp}`)}`, undefined, sampler)
  const write = await call('POST', master, { name: zz('Hip') }, sampler)
  check('sample makers read the master but cannot change it', () => {
    assert.equal(read.status, 200, JSON.stringify(read.body))
    assert.ok(read.body.data.some((p) => p.name === zz('Chest ½')))
    assert.equal(write.status, 403)
  })

  // ── What a sample sees ──────────────────────────────────────────────────────
  await call('PATCH', `${master}/${tidy.body.data.id}`, { isActive: false })
  const lookups = (await call('GET', '/sampling/lookups', undefined, sampler)).body.data
  check('the sample lookups carry the active points', () => {
    const p = lookups.measurementPoints.find((x) => x.name === zz('Chest ½'))
    assert.ok(p, 'the point is offered')
    assert.equal(p.tolerance, 1)
    assert.deepEqual(p.garmentTypes, ['Shirt'])
    assert.equal(p.howToMeasure, '1 cm below armhole')
    assert.ok(!lookups.measurementPoints.some((x) => x.name === zz('Length')), 'a switched-off point is not offered')
  })

  // ── A point added from a sample ─────────────────────────────────────────────
  const waist = await call(
    'POST',
    '/sampling/measurement-points',
    { name: zz('Waist'), tolerance: 0.5, unit: 'in', garmentType: 'Shirt' },
    sampler
  )
  check('a new point is added from a sample with its garment type', () => {
    assert.equal(waist.status, 201, JSON.stringify(waist.body))
    assert.deepEqual(
      [waist.body.data.name, waist.body.data.garmentTypes, waist.body.data.tolerance, waist.body.data.unit],
      [zz('Waist'), ['Shirt'], 0.5, 'in']
    )
  })
  const countBefore = await db.measurementParameter.count()
  const waistAgain = await call('POST', '/sampling/measurement-points', { name: `zz ${stamp}  WAIST` }, sampler)
  const countAfter = await db.measurementParameter.count()
  check('a point already in the master is returned, not added again', () => {
    assert.equal(waistAgain.status, 200, JSON.stringify(waistAgain.body))
    assert.equal(waistAgain.body.data.name, zz('Waist'))
    assert.equal(countAfter, countBefore)
  })
  const viewer = await call('POST', '/sampling/measurement-points', { name: zz('Hem') }, 'sampling:view')
  check('only sample makers add a point from a sample', () => assert.equal(viewer.status, 403))
  // A switched-off point is given back as switched off, not as one offered on every sample (review, 15 Dec 2026).
  const offBefore = await db.measurementParameter.count()
  const off = await call('POST', '/sampling/measurement-points', { name: zz('length') }, sampler)
  const offAfter = await db.measurementParameter.count()
  check('+ New point on a switched-off name says it is switched off, and adds nothing', () => {
    assert.equal(off.status, 200, JSON.stringify(off.body))
    assert.equal(off.body.data.name, zz('Length'))
    assert.equal(off.body.isActive, false)
    assert.equal(waistAgain.body.isActive, true)
    assert.equal(offAfter, offBefore)
  })
  const audit = await db.auditLog.findFirst({ where: { entityType: 'MeasurementParameter', entityId: waist.body.data.id } })
  check('a point added from a sample is in the audit trail', () => {
    assert.ok(audit)
    assert.equal(audit.module, 'masters')
    assert.equal(audit.after.from, 'sample measurements')
  })

  await db.auditLog.deleteMany({ where: { entityType: 'MeasurementParameter', after: { path: ['name'], string_starts_with: `ZZ ${stamp}` } } })
  await db.measurementParameter.deleteMany({ where: { name: { startsWith: `ZZ ${stamp}` } } })
  console.log(`\n${passed} measurement parameter checks passed on local lderp_sampling.`)
}
main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    if (server) await new Promise((resolve) => server.close(resolve))
    await db.$disconnect()
  })
