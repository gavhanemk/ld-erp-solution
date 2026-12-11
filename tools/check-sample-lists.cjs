// The lists behind Sampling's menu tabs (11 Dec 2026): what each tab shows,
// across all samples, and that a request in the recycle bin is in none of them.
// Later phases add their tabs here. Local lderp_sampling only, through the real
// routes; leaves its rows (Prepare clears them).
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Sample list checks require local lderp_sampling')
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
  api.use('/sampling', sampling)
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
  const create = async (title) => {
    const r = await call('POST', '/sampling', {
      clientKey: crypto.randomUUID(),
      title: `${title} ${stamp}`,
      customerId: null,
      brandId: 'sample-brand',
      owner: 'List check',
      buyerRef: '',
      brief: 'Sample list check',
      requiredAt: null,
    })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body.data
  }
  const live = await create('Live')
  const cancelled = await create('Cancelled')
  const binned = await create('Binned')
  const cancel = await call('POST', `/sampling/${cancelled.id}/actions`, {
    version: cancelled.version,
    roundId: cancelled.rounds[0].id,
    action: 'CANCEL',
    data: 'List check, cancelled on purpose',
  })
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body))
  assert.equal((await call('DELETE', `/sampling/${binned.id}`)).status, 200)
  const list = async (query) => (await call('GET', `/sampling?view=Requests&limit=100&q=${stamp}${query}`)).body.data

  // Sample Requests · All
  const all = await list('')
  const hidden = await list('&cancelled=hide')
  check('All shows cancelled requests unless asked to hide them', () => {
    assert.ok(all.some((r) => r.id === cancelled.id))
    assert.ok(!hidden.some((r) => r.id === cancelled.id))
    assert.ok(hidden.some((r) => r.id === live.id))
  })
  check('a binned request is in no list', () => {
    assert.ok(![...all, ...hidden].some((r) => r.id === binned.id))
  })

  // A sample's own address names it by its number.
  const byNumber = await call('GET', `/sampling/${encodeURIComponent(live.number)}`)
  const unknown = await call('GET', '/sampling/SMP-9999-9999')
  const binnedByNumber = await call('GET', `/sampling/${encodeURIComponent(binned.number)}`)
  check('a sample opens by its number as well as its id', () => {
    assert.equal(byNumber.status, 200)
    assert.equal(byNumber.body.data.id, live.id)
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body.code, 'NOT_FOUND')
    assert.equal(binnedByNumber.status, 404)
    assert.equal(binnedByNumber.body.code, 'SAMPLE_BINNED')
  })

  console.log(`\n${passed} sample list checks passed on local lderp_sampling. Shared database never accessed.`)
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
