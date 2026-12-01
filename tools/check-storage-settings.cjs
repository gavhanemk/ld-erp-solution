// File storage set from Settings (lib/storageConfig.ts, PATCH /settings/storage),
// and Sampling on unless switched off (lib/pilot.ts).
// Runs on a local scratch database beside the sampling pilot, never the shared
// one, and answers Supabase itself: no request leaves this machine.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling_live?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || !target.pathname.startsWith('/lderp_sampling'))
  throw Error('Storage settings checks require a local lderp_sampling database')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.NODE_ENV = 'test'
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
delete process.env.STORAGE_DRIVER

require('./register-ts.cjs')
require('express-async-errors')
const express = require('express')
const { ZodError } = require('zod')
const { prisma: db } = require('../packages/database/src/index.ts')
const settings = require('../apps/api/src/routes/settings.routes.ts').default
const storage = require('../apps/api/src/lib/storage.ts')
const { getStorageConfig, invalidateStorageConfig } = require('../apps/api/src/lib/storageConfig.ts')
const { samplingEnabled } = require('../apps/api/src/lib/pilot.ts')

let passed = 0
function check(label, fn) {
  fn()
  passed++
  console.log('PASS ' + label)
}

async function withEnv(changes, fn) {
  const saved = {}
  for (const k of Object.keys(changes)) {
    saved[k] = process.env[k]
    if (changes[k] === undefined) delete process.env[k]
    else process.env[k] = changes[k]
  }
  try {
    return await fn()
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

// Supabase, answered here. Any other address is refused, so nothing is sent anywhere.
const PROJECT = 'https://checkproject.supabase.co'
const GOOD_KEY = 'sb_secret_storagecheck_' + 'k'.repeat(20) + 'Z9q4'
const realFetch = globalThis.fetch
const seen = []
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  seen.push({ host: u.host, path: u.pathname, apikey: init.headers?.apikey })
  if (u.origin !== PROJECT) throw new TypeError('fetch failed')
  const good = init.headers?.apikey === GOOD_KEY
  if (u.pathname === '/storage/v1/bucket/ld-erp-documents')
    return new Response(JSON.stringify(good ? { id: 'ld-erp-documents' } : { message: 'Invalid key' }), {
      status: good ? 200 : 403,
    })
  if (good && u.pathname.startsWith('/storage/v1/object/upload/sign/ld-erp-documents/'))
    return new Response(JSON.stringify({ url: u.pathname.slice('/storage/v1'.length) + '?token=t' }), { status: 200 })
  return new Response('{}', { status: 404 })
}

const USERS = {
  super: { id: 'storage-check-user', name: 'Storage check', email: 'storage-check@example.com', role: 'Super Admin', roleId: 'role-super-admin', superAdmin: true, permissions: [] },
  editor: { id: 'storage-check-user', name: 'Storage check', email: 'storage-check@example.com', role: 'Settings editor', roleId: 'x', superAdmin: false, permissions: ['settings:view', 'settings:edit'] },
  viewer: { id: 'storage-check-user', name: 'Storage check', email: 'storage-check@example.com', role: 'Settings viewer', roleId: 'x', superAdmin: false, permissions: ['settings:view'] },
}

async function main() {
  const [{ db: dbName }] = await db.$queryRaw`SELECT current_database() AS db`
  if (!dbName.startsWith('lderp_sampling')) throw Error('Refusing to run on ' + dbName)

  // What the settings routes need: a company and a person for the audit trail.
  await db.company.upsert({
    where: { id: 'storage-check-co' },
    update: {},
    create: { id: 'storage-check-co', name: 'Storage check workshop', currentFY: '2627' },
  })
  const superRole = await db.role.findFirst({ where: { name: 'Super Admin' }, select: { id: true } })
  await db.user.upsert({
    where: { id: 'storage-check-user' },
    update: {},
    create: { id: 'storage-check-user', name: 'Storage check', email: 'storage-check@example.com', passwordHash: 'x', roleId: superRole.id },
  })
  await db.appSetting.deleteMany({ where: { key: { startsWith: 'storage.' } } })
  invalidateStorageConfig()

  const api = express()
  api.use(express.json())
  api.use((req, res, next) => {
    req.user = USERS[req.headers['x-as'] ?? 'super']
    next()
  })
  api.use('/settings', settings)
  api.use((err, req, res, next) =>
    res.status(err.statusCode ?? (err instanceof ZodError ? 400 : 500)).json({ message: err.message, code: err.code })
  )
  const server = api.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}/settings`
  const call = async (method, path, body, as = 'super') => {
    const r = await realFetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-as': as },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const text = await r.text()
    return { status: r.status, text, body: JSON.parse(text) }
  }

  try {
    await withEnv({ SAMPLING_ENABLED: undefined }, async () =>
      check('Sampling runs on a server that sets nothing', () => assert.equal(samplingEnabled(), true))
    )
    await withEnv({ SAMPLING_ENABLED: 'false' }, async () =>
      check('SAMPLING_ENABLED=false switches it off', () => assert.equal(samplingEnabled(), false))
    )

    // Nothing anywhere: not set up, and saying where to set it.
    let r = await call('GET', '/storage', undefined, 'viewer')
    const refusedUpload = await storage.signedUploadUrl('checks/one.pdf').catch((e) => e)
    const nothing = await storage.storageConfigured()
    check('with nothing saved, storage is not set up and says where to set it', () => {
      assert.equal(r.status, 200)
      assert.deepEqual(r.body.data, { configured: false, source: 'none', url: null, keyHint: null, canChange: false })
      assert.equal(nothing, false)
      assert.equal(refusedUpload.code, 'STORAGE_NOT_CONFIGURED')
      assert.match(refusedUpload.message, /Settings → System → File storage/)
    })

    // Only a Super Admin saves it; Settings rights alone are not enough.
    const asViewer = await call('PATCH', '/storage', { url: PROJECT, serviceKey: GOOD_KEY }, 'viewer')
    const asEditor = await call('PATCH', '/storage', { url: PROJECT, serviceKey: GOOD_KEY }, 'editor')
    check('only a Super Admin can save it', () => {
      assert.equal(asViewer.status, 403)
      assert.equal(asEditor.status, 403)
      assert.match(asEditor.body.message, /Only a Super Admin/)
    })

    // Only a Supabase project over https; refused before the key is sent anywhere.
    seen.length = 0
    const plain = await call('PATCH', '/storage', { url: 'http://checkproject.supabase.co', serviceKey: GOOD_KEY })
    const elsewhere = await call('PATCH', '/storage', { url: 'https://files.example.com', serviceKey: GOOD_KEY })
    const withPath = await call('PATCH', '/storage', { url: PROJECT + '/storage/v1', serviceKey: GOOD_KEY })
    const noKey = await call('PATCH', '/storage', { url: PROJECT, serviceKey: '' })
    check('only a Supabase project address over https, and never sent the key first', () => {
      assert.equal(plain.body.code, 'BAD_STORAGE_URL')
      assert.equal(elsewhere.body.code, 'BAD_STORAGE_URL')
      assert.equal(withPath.body.code, 'BAD_STORAGE_URL')
      assert.equal(noKey.status, 400)
      assert.deepEqual(seen, [])
    })

    // A key the bucket refuses is never saved.
    const wrong = await call('PATCH', '/storage', { url: PROJECT, serviceKey: 'sb_publishable_' + 'p'.repeat(30) })
    const savedAfterWrong = await db.appSetting.count({ where: { key: { startsWith: 'storage.' } } })
    check('a key the bucket refuses is turned away and nothing is saved', () => {
      assert.equal(wrong.status, 400)
      assert.equal(wrong.body.code, 'STORAGE_CHECK_FAILED')
      assert.match(wrong.body.message, /service \(secret\) key/)
      assert.equal(savedAfterWrong, 0)
    })

    // The right key: checked, saved, and never sent back or written to the trail.
    seen.length = 0
    const saved = await call('PATCH', '/storage', { url: PROJECT + '/', serviceKey: GOOD_KEY })
    const rows = await db.appSetting.findMany({ where: { key: { startsWith: 'storage.' } }, orderBy: { key: 'asc' } })
    const trail = await db.auditLog.findFirst({ where: { entityType: 'FileStorageSettings' }, orderBy: { createdAt: 'desc' } })
    check('the right key is checked against the bucket, then saved', () => {
      assert.equal(saved.status, 200, saved.text)
      assert.deepEqual(seen.map((s) => s.path), ['/storage/v1/bucket/ld-erp-documents'])
      assert.deepEqual(
        rows.map((x) => [x.key, x.value]),
        [
          ['storage.serviceKey', GOOD_KEY],
          ['storage.supabaseUrl', PROJECT],
        ]
      )
      assert.deepEqual(saved.body.data, { configured: true, source: 'settings', url: PROJECT, keyHint: '••••••••Z9q4', canChange: true })
    })
    check('the key never comes back in the answer or the audit trail', () => {
      assert.ok(!saved.text.includes(GOOD_KEY))
      assert.ok(trail, 'an audit row for the change')
      assert.ok(!JSON.stringify(trail).includes(GOOD_KEY))
      assert.equal(trail.after.serviceKeyChanged, true)
    })

    // Uploads use it straight away.
    seen.length = 0
    const link = await storage.signedUploadUrl('checks/two.pdf')
    const configured = await storage.storageConfigured()
    check('uploads use the saved project and key at once', () => {
      assert.equal(configured, true)
      assert.equal(link.uploadUrl, `${PROJECT}/storage/v1/object/upload/sign/ld-erp-documents/checks/two.pdf?token=t`)
      assert.deepEqual(seen.map((s) => s.apikey), [GOOD_KEY])
    })

    r = await call('GET', '/storage', undefined, 'editor')
    const system = await call('GET', '/system')
    check('others see that it is set up, not the key, and cannot change it', () => {
      assert.equal(r.body.data.configured, true)
      assert.equal(r.body.data.canChange, false)
      assert.ok(!r.text.includes(GOOD_KEY))
      const files = system.body.data.connections.find((c) => c.key === 'files')
      assert.deepEqual(files, { key: 'files', name: 'File storage (attachments)', connected: true, detail: 'Set in Settings' })
      assert.ok(!system.text.includes(GOOD_KEY))
    })

    // The server's own settings still come first, and then Settings cannot change it.
    await withEnv({ SUPABASE_URL: 'https://envproject.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'env-service-key-1234567890' }, async () => {
      const fromEnv = await getStorageConfig()
      const refused = await call('PATCH', '/storage', { url: PROJECT, serviceKey: GOOD_KEY })
      const shown = await call('GET', '/storage')
      check('the server’s own settings win, and Settings then cannot change it', () => {
        assert.equal(fromEnv.source, 'environment')
        assert.equal(fromEnv.url, 'https://envproject.supabase.co')
        assert.equal(refused.status, 409)
        assert.equal(refused.body.code, 'STORAGE_FROM_ENVIRONMENT')
        assert.equal(shown.body.data.source, 'environment')
        assert.equal(shown.body.data.canChange, false)
      })
    })
  } finally {
    await db.appSetting.deleteMany({ where: { key: { startsWith: 'storage.' } } })
    server.close()
    globalThis.fetch = realFetch
  }
  console.log(`${passed} storage settings checks passed on local ${dbName}. Nothing left this machine.`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => db.$disconnect())
