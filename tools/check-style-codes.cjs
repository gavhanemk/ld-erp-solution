// LDCM style codes (12 Dec 2026): every new style gets LDCM-<garment>-<year><number>
// from a counter that is locked while a number is taken and never steps back.
// Local lderp_sampling only, through the real routes; leaves its rows.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Style code checks require local lderp_sampling')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.SAMPLING_ENABLED = 'true'
process.env.NODE_ENV = 'test'
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
require('./register-ts.cjs')
require('express-async-errors')
const express = require('express')
const { prisma: db } = require('../packages/database/src/index.ts')
const masters = require('../apps/api/src/routes/master.routes.ts').default
const settings = require('../apps/api/src/routes/settings.routes.ts').default
const { ZodError } = require('zod')

let passed = 0,
  server
const check = (label, fn) => {
  fn()
  passed++
  console.log('PASS ' + label)
}

async function main() {
  const [{ db: dbName }] = await db.$queryRaw`SELECT current_database() AS db`
  assert.equal(dbName, 'lderp_sampling')
  const api = express()
  api.use(express.json())
  api.use((req, res, next) => {
    req.user = { id: 'sample-user', name: 'Test manager', role: 'Super Admin', superAdmin: true, roleId: 'local', email: 'sampler@example.com' }
    next()
  })
  api.use('/masters', masters)
  api.use('/settings', settings)
  api.use((err, req, res, next) =>
    res.status(err.statusCode ?? (err instanceof ZodError ? 400 : 500)).json({ message: err.message, code: err.code })
  )
  server = api.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (method, url, body) => {
    const r = await fetch(origin + url, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: r.status, body: await r.json() }
  }
  const stamp = Date.now()
  let made = 0
  const style = (extra = {}) => ({
    name: `Code check shirt ${stamp} ${++made}`,
    brandId: 'sample-brand',
    category: 'Shirt',
    season: 'SS-27',
    sizeGroupId: 'sample-sizes',
    // No colours: the Colours master is not in the local test data, and the code does not use them.
    colors: [],
    ...extra,
  })
  const create = async (extra) => {
    const r = await call('POST', '/masters/styles', style(extra))
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body.data
  }
  const number = (code) => Number(code.match(/(\d{2})(\d+)$/)?.[2] ?? NaN)

  const existingBefore = await db.style.findUnique({ where: { id: 'sample-style' }, select: { code: true } })

  // ── A new style from Masters ───────────────────────────────────────────────
  const preview = await call('GET', '/masters/styles/next-code?brandId=sample-brand&category=Shirt&season=SS-27')
  const first = await create()
  check('a new style gets LDCM, its garment, the season year and a running number', () =>
    assert.match(first.code, /^LDCM-SH-27\d{2,}$/)
  )
  check('the code shown before saving is the code it is given', () => {
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.equal(preview.body.data.code, first.code)
  })

  // ── Two at once ────────────────────────────────────────────────────────────
  const [a, b] = await Promise.all([create(), create()])
  check('two styles saved at the same moment get different, consecutive numbers', () => {
    assert.notEqual(a.code, b.code)
    const ns = [number(a.code), number(b.code)].sort((x, y) => x - y)
    assert.equal(ns[0], number(first.code) + 1)
    assert.equal(ns[1], number(first.code) + 2)
  })

  // ── Never reused ───────────────────────────────────────────────────────────
  const newest = [a, b].sort((x, y) => number(y.code) - number(x.code))[0]
  const gone = await call('DELETE', `/masters/styles/${newest.id}?permanent=true`)
  assert.equal(gone.status, 200, JSON.stringify(gone.body))
  const after = await create()
  check('a style deleted for good does not give its number to the next one', () => {
    assert.notEqual(after.code, newest.code)
    assert.equal(number(after.code), number(newest.code) + 1)
  })

  // ── A code given (an import of existing styles) ───────────────────────────
  const given = `OLD-${stamp}`
  const imported = await create({ code: given })
  const next = await create()
  check('a style imported with its own code keeps it, and moves no counter', () => {
    assert.equal(imported.code, given)
    assert.equal(number(next.code), number(after.code) + 1)
  })

  // ── A code imported ahead of the counter ──────────────────────────────────
  const ahead = await create({ code: `LDCM-SH-27${String(number(next.code) + 5).padStart(2, '0')}` })
  const peek = await call('GET', '/masters/styles/next-code?brandId=sample-brand&category=Shirt&season=SS-27')
  const taken = await create()
  // Removed again, so the next run's counter does not step past it.
  const aheadGone = await call('DELETE', `/masters/styles/${ahead.id}?permanent=true`)
  assert.equal(aheadGone.status, 200, JSON.stringify(aheadGone.body))
  check('with a code imported ahead of the counter, the code shown is still the code given', () => {
    assert.equal(peek.status, 200, JSON.stringify(peek.body))
    assert.equal(number(taken.code), number(next.code) + 1)
    assert.equal(peek.body.data.code, taken.code)
  })

  // ── Settings and old styles ────────────────────────────────────────────────
  const series = await call('GET', '/settings/number-series')
  check('the style counters are not offered in Settings → Documents & numbering', () => {
    assert.equal(series.status, 200, JSON.stringify(series.body))
    const rows = series.body.data ?? []
    assert.ok(Array.isArray(rows))
    assert.ok(!rows.some((s) => String(s.docType).startsWith('STYLE-')), rows.map((s) => s.docType).join())
  })
  const existingAfter = await db.style.findUnique({ where: { id: 'sample-style' }, select: { code: true } })
  check('a style that already had a code keeps it', () => assert.deepEqual(existingAfter, existingBefore))

  console.log(`\n${passed} style code checks passed on local lderp_sampling. Shared database never accessed.`)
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
