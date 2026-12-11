// The recycle bin for sample requests (11 Dec 2026): only a request never
// released can be deleted, to the bin or for good; a binned one is out of the
// register and cannot be opened or changed until it is restored.
// Local lderp_sampling only, through the real routes; leaves its rows (Prepare clears them).
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Recycle bin checks require local lderp_sampling')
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
// Everything a merchandiser may do except approve: no cancelling, no deleting.
const NO_APPROVE = 'sampling:view,sampling:create,sampling:edit'

async function main() {
  const [{ db: dbName }] = await db.$queryRaw`SELECT current_database() AS db`
  assert.equal(dbName, 'lderp_sampling')
  const api = express()
  api.use(express.json())
  api.use((req, res, next) => {
    req.user = { id: 'sample-user', name: 'Test manager', role: 'Super Admin', superAdmin: true, roleId: 'local', email: 'sampler@example.com' }
    if (req.headers['x-permissions'] !== undefined)
      req.user = { ...req.user, role: 'Test operator', superAdmin: false, permissions: String(req.headers['x-permissions']).split(',') }
    next()
  })
  api.use('/sampling', sampling)
  api.use((err, req, res, next) =>
    res.status(err.statusCode ?? (err instanceof ZodError ? 400 : 500)).json({ message: err.message, code: err.code })
  )
  server = api.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (method, url, body, perms) => {
    const r = await fetch(origin + url, {
      method,
      headers: { 'content-type': 'application/json', ...(perms !== undefined ? { 'x-permissions': perms } : {}) },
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
      owner: 'Bin check',
      buyerRef: '',
      brief: 'Recycle bin check',
      requiredAt: null,
    })
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body.data
  }
  const act = async (id, action, data) => {
    const now = (await call('GET', `/sampling/${id}`)).body.data
    return call('POST', `/sampling/${id}/actions`, { version: now.version, roundId: now.rounds[0].id, action, data })
  }
  const rowOf = async (id) =>
    (await call('GET', `/sampling?view=Requests&limit=100&q=${stamp}`)).body.data.find((r) => r.id === id)

  const a = await create('Bin A')
  const fresh = await rowOf(a.id)
  check('a request never released can be deleted: nothing greys Delete on its row', () => {
    assert.equal(fresh.deleteBlock, null)
  })
  // Its page address takes the number however it is typed: smp-2627-0001 opens SMP-2627-0001.
  const typedSmall = await call('GET', `/sampling/${a.number.toLowerCase()}`)
  check('a request opens by its number in small letters too', () => {
    assert.equal(typedSmall.status, 200, JSON.stringify(typedSmall.body))
    assert.equal(typedSmall.body.data.id, a.id)
  })
  const refused = await call('DELETE', `/sampling/${a.id}`, null, NO_APPROVE)
  check('deleting needs the sampling approve right, as cancelling does', () => {
    assert.equal(refused.status, 403)
  })

  const binned = await call('DELETE', `/sampling/${a.id}`)
  check('into the recycle bin, its number kept', () => {
    assert.equal(binned.status, 200, JSON.stringify(binned.body))
    assert.match(binned.body.message, /recycle bin/)
  })
  const [opened, changed, upload, bin, twice] = [
    await call('GET', `/sampling/${a.id}`),
    await call('POST', `/sampling/${a.id}/actions`, { version: a.version + 1, roundId: a.rounds[0].id, action: 'UPDATE_REQUEST', data: {} }),
    await call('POST', `/sampling/${a.id}/attachments/upload-url`, { fileName: 'tech.pdf', sizeBytes: 1024, kind: 'TECH_PACK' }),
    await call('GET', '/sampling/recycle-bin'),
    await call('DELETE', `/sampling/${a.id}`),
  ]
  const listed = await rowOf(a.id)
  check('a binned request is out of the register', () => assert.equal(listed, undefined))
  check('a binned request cannot be opened, changed or given files', () => {
    assert.equal(opened.status, 404)
    assert.equal(opened.body.code, 'SAMPLE_BINNED')
    assert.equal(changed.status, 404)
    assert.equal(upload.status, 404)
  })
  check('the bin lists it, with who deleted it', () => {
    const row = bin.body.data.find((r) => r.id === a.id)
    assert.ok(row)
    assert.equal(row.number, a.number)
    assert.ok(row.deletedBy)
  })
  check('binning it twice is refused', () => assert.equal(twice.status, 409))

  const restored = await call('POST', `/sampling/${a.id}/restore`)
  const back = await call('GET', `/sampling/${a.id}`)
  check('restored whole, and its history says so', () => {
    assert.equal(restored.status, 200)
    assert.equal(back.status, 200)
    assert.equal(back.body.data.number, a.number)
    const actions = back.body.data.events.map((e) => e.action)
    assert.ok(actions.includes('BIN') && actions.includes('RESTORE'), actions.join())
  })
  const notBinned = await call('POST', `/sampling/${a.id}/restore`)
  check('restoring one not in the bin is refused', () => assert.equal(notBinned.status, 409))

  const gone = await call('DELETE', `/sampling/${a.id}?permanent=1`)
  const after = await call('GET', `/sampling/${a.id}`)
  const leftRounds = await db.sampleRound.count({ where: { requestId: a.id } })
  const leftEvents = await db.sampleEvent.count({ where: { requestId: a.id } })
  check('deleted for good, rounds and history with it', () => {
    assert.equal(gone.status, 200, JSON.stringify(gone.body))
    assert.equal(after.status, 404)
    assert.equal(after.body.code, 'NOT_FOUND')
    assert.equal(leftRounds, 0)
    assert.equal(leftEvents, 0)
  })
  const b = await create('Bin B')
  check('its number is freed: the next request takes it', () => assert.equal(b.number, a.number))

  // A charge stands on it: kept until the charge is taken off.
  const charged = await act(b.id, 'ADD_CHARGE', {
    kind: 'TESTING',
    description: 'Lab test',
    amount: 100,
    chargedOn: new Date().toISOString().slice(0, 10),
  })
  assert.equal(charged.status, 200, JSON.stringify(charged.body))
  const chargedRow = await rowOf(b.id)
  const chargedDelete = await call('DELETE', `/sampling/${b.id}`)
  check('a request with a charge on it is not deleted, and says why', () => {
    assert.match(chargedRow.deleteBlock, /charge/)
    assert.equal(chargedDelete.status, 409)
    assert.equal(chargedDelete.body.code, 'SAMPLE_NOT_DELETABLE')
  })
  const chargeId = charged.body.data.charges.find((c) => !c.removedAt).id
  const removed = await act(b.id, 'REMOVE_CHARGE', { chargeId, reason: 'Put in for the bin check' })
  assert.equal(removed.status, 200, JSON.stringify(removed.body))
  const unblocked = await rowOf(b.id)
  check('with the charge taken off, it can be deleted again', () => assert.equal(unblocked.deleteBlock, null))

  // Released once: cancelled, never deleted, from the register or the bin.
  const c = await create('Bin C')
  await db.sampleRound.update({ where: { id: c.rounds[0].id }, data: { releasedAt: new Date(), state: 'RELEASED' } })
  await db.sampleRequest.update({ where: { id: c.id }, data: { state: 'RELEASED' } })
  const releasedRow = await rowOf(c.id)
  const releasedBin = await call('DELETE', `/sampling/${c.id}`)
  const releasedGone = await call('DELETE', `/sampling/${c.id}?permanent=1`)
  check('a released request is cancelled instead, never deleted', () => {
    assert.match(releasedRow.deleteBlock, /never released/)
    assert.equal(releasedBin.status, 409)
    assert.equal(releasedGone.status, 409)
    assert.match(releasedGone.body.message, /Cancel this one instead/)
  })

  await call('DELETE', `/sampling/${b.id}?permanent=1`)
  await act(c.id, 'CANCEL', 'Recycle bin check complete')
  console.log(`\n${passed} recycle bin checks passed on local lderp_sampling. Shared database never accessed.`)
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
