// Reading a buyer's tech pack with an AI model (LD-550): the reader's own
// settings (lib/aiConfig.ts), its choice of model (services/techPackReader/
// models.ts) and the Settings routes that edit them (/settings/ai/reader),
// against a stub OpenRouter; and the reads it keeps (sample_tech_pack_reads),
// against samples made through the real sampling routes. Local lderp_sampling
// only; nothing here ever reaches the real OpenRouter, and no real key is used.
//
// The stub is started first and its address is put in OPENROUTER_BASE_URL
// before any API module is loaded, because the reader reads it once, at load.
// Later checks reuse the same stub: set a handler with `stubReplies(fn)`, and
// look at what was asked with `asked('/models')`.
const assert = require('node:assert/strict')
const http = require('node:http')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (target.hostname !== '127.0.0.1' || target.port !== '55439' || target.pathname !== '/lderp_sampling')
  throw Error('Tech pack reader checks require local lderp_sampling on 127.0.0.1:55439')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.NODE_ENV = 'test'
// A key from the shell must not change what these checks see.
delete process.env.OPENROUTER_API_KEY
// The kept reads belong to a sample's files, so samples are made through the real
// routes, with their files in a fresh local folder that is removed at the end.
process.env.SAMPLING_ENABLED = 'true'
const fs = require('node:fs')
const path = require('node:path')
const nodeCrypto = require('node:crypto')
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
process.env.STORAGE_DRIVER = 'local'
process.env.LOCAL_STORAGE_SECRET = 'check-tech-pack-reader-only-' + nodeCrypto.randomBytes(24).toString('hex')
const checkFiles = path.join(__dirname, '..', '.local-sampling', 'check-files-tech-pack-reader')
fs.mkdirSync(checkFiles, { recursive: true })
const fileRoot = fs.mkdtempSync(path.join(checkFiles, 'run-'))
process.env.LOCAL_STORAGE_DIR = fileRoot

let passed = 0
let db // the local database, once loaded
async function check(label, fn) {
  await fn()
  passed++
  console.log('PASS ' + label)
}

// ---- the stub OpenRouter ----------------------------------------------------

/** Every request the stub saw, oldest first, with the /api/v1 prefix taken off the path. */
const requests = []
/** What answers right now. Reset between checks; the default says 404. */
let reply = null
const stubReplies = (fn) => {
  reply = fn
}
const asked = (path) => requests.filter((r) => r.path === path)
const resetStub = () => {
  requests.length = 0
  reply = null
}
const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const stub = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const url = new URL(req.url, 'http://stub')
    const text = Buffer.concat(chunks).toString('utf8')
    let json = null
    try {
      json = JSON.parse(text)
    } catch {}
    const seen = {
      method: req.method,
      path: url.pathname.replace(/^\/api\/v1/, ''),
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      json,
    }
    requests.push(seen)
    try {
      if (reply) reply(seen, res)
      else sendJson(res, 404, { error: { message: 'stub has no answer for ' + seen.path } })
    } catch (e) {
      sendJson(res, 500, { error: { message: String(e) } })
    }
  })
})

// A model as OpenRouter's /models lists it.
const listed = (id, over = {}) => ({
  id,
  name: 'Name of ' + id,
  pricing: { prompt: '0.000003', completion: '0.000012' },
  architecture: { input_modalities: ['text', 'image', 'file'] },
  supported_parameters: ['max_tokens', 'structured_outputs'],
  expiration_date: null,
  ...over,
})
const withIndex = (id, intelligence_index) => listed(id, { benchmarks: { artificial_analysis: { intelligence_index } } })
const modelsReply = (data) => (seen, res) => sendJson(res, 200, { data })

// ---- the checks -------------------------------------------------------------

const KEYS = ['ai.openrouterApiKey', 'ai.techPackModel', 'ai.techPackAutoModel', 'ai.techPackEnabled']
const HOUR = 60 * 60 * 1000

async function main() {
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve))
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${stub.address().port}/api/v1`

  // Loaded only now, so the reader sees the stub's address.
  require('./register-ts.cjs')
  require('express-async-errors')
  const express = require('express')
  const { ZodError } = require('zod')
  db = require('../packages/database/src/index.ts').prisma
  const { getAiConfig, getReaderConfig, saveReaderConfig } = require('../apps/api/src/lib/aiConfig.ts')
  const { OPENROUTER_BASE, fetchReadingModels, resolveReaderModel } = require('../apps/api/src/services/techPackReader/models.ts')
  const settings = require('../apps/api/src/routes/settings.routes.ts').default
  const sampling = require('../apps/api/src/routes/sampling.routes.ts').default
  const localFiles = require('../apps/api/src/routes/localFiles.routes.ts').default

  const [{ db: dbName }] = await db.$queryRaw`SELECT current_database() AS db`
  assert.equal(dbName, 'lderp_sampling')
  assert.equal(OPENROUTER_BASE, process.env.OPENROUTER_BASE_URL, 'the reader must talk to the stub')

  // Settings are kept against the company; make sure there is one, then use the
  // one the reader will find (an install has exactly one).
  await db.company.upsert({
    where: { id: 'tech-pack-reader-check-co' },
    update: {},
    create: { id: 'tech-pack-reader-check-co', name: 'Tech pack reader check workshop', currentFY: '2627' },
  })
  const { id: companyId } = await db.company.findFirst({ select: { id: true } })
  const clean = () => db.appSetting.deleteMany({ where: { key: { in: KEYS } } })
  const savedRow = (key) => db.appSetting.findUnique({ where: { companyId_key: { companyId, key } } })
  /** Pretend the kept answer was made `hours` ago. */
  const ageKept = async (hours) => {
    const row = await savedRow('ai.techPackAutoModel')
    await db.appSetting.update({
      where: { id: row.id },
      data: { value: { ...row.value, checkedAt: new Date(Date.now() - hours * HOUR).toISOString() } },
    })
  }
  const reset = async () => {
    await clean()
    resetStub()
  }

  // The Settings routes as the ERP mounts them, with a person for the audit
  // trail. Super Admin unless an x-permissions header names what the person may do.
  const superRole = await db.role.findFirst({ where: { name: 'Super Admin' }, select: { id: true } })
  const CHECK_USER = 'tech-pack-reader-check-user'
  await db.user.upsert({
    where: { id: CHECK_USER },
    update: {},
    create: { id: CHECK_USER, name: 'Tech pack reader check', email: 'tech-pack-reader-check@example.com', passwordHash: 'x', roleId: superRole.id },
  })
  const api = express()
  api.use('/api/local-files', localFiles)
  api.use(express.json())
  api.use((req, res, next) => {
    req.user = { id: CHECK_USER, name: 'Reader check', email: 'tech-pack-reader-check@example.com', role: 'Super Admin', superAdmin: true, roleId: superRole.id }
    if (req.headers['x-permissions'] !== undefined)
      req.user = { ...req.user, role: 'Settings viewer', superAdmin: false, permissions: String(req.headers['x-permissions']).split(',') }
    next()
  })
  api.use('/settings', settings)
  api.use('/sampling', sampling)
  api.use((err, req, res, next) => res.status(err.statusCode ?? (err instanceof ZodError ? 400 : 500)).json({ message: err.message, code: err.code }))
  const server = api.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  process.env.LOCAL_STORAGE_BASE_URL = `${origin}/api/local-files`
  const base = `${origin}/settings`
  /** One call to the Settings routes; `perms` is a comma list for a person who is not Super Admin. */
  const call = async (method, path, body, perms) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(perms !== undefined ? { 'x-permissions': perms } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await r.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {} // a missing route answers in HTML; the check then fails on the status
    return { status: r.status, text, body: json }
  }
  /** Answer each OpenRouter path with its own handler; any other path is a 404. */
  const stubPaths = (routes) =>
    stubReplies((seen, res) => (routes[seen.path] ?? ((s, r) => sendJson(r, 404, { error: { message: 'no such path' } })))(seen, res))

  try {
    await clean()

    // ---- settings ----
    await check('reader config: env key used when none saved', async () => {
      process.env.OPENROUTER_API_KEY = 'sk-or-env'
      try {
        const c = await getReaderConfig(true)
        assert.deepEqual(c, { apiKey: 'sk-or-env', source: 'environment', pinned: null, auto: null, enabled: true })
      } finally {
        delete process.env.OPENROUTER_API_KEY
      }
      assert.deepEqual(await getReaderConfig(true), { apiKey: null, source: 'none', pinned: null, auto: null, enabled: true })
    })

    await check('reader config: a saved key is trimmed, wins over the env key, and an empty one clears it', async () => {
      process.env.OPENROUTER_API_KEY = 'sk-or-env'
      try {
        await saveReaderConfig(companyId, { apiKey: '  sk-or-saved\r\n' })
        const saved = await getReaderConfig(true)
        assert.equal(saved.apiKey, 'sk-or-saved')
        assert.equal(saved.source, 'settings')
        assert.equal((await savedRow('ai.openrouterApiKey')).value, 'sk-or-saved')
        // The chat assistant has its own key and must not pick this one up.
        assert.notEqual((await getAiConfig(true)).apiKey, 'sk-or-saved')

        await saveReaderConfig(companyId, { apiKey: '   ' })
        const cleared = await getReaderConfig(true)
        assert.equal(cleared.apiKey, 'sk-or-env')
        assert.equal(cleared.source, 'environment')
        assert.equal((await savedRow('ai.openrouterApiKey')).value, null)
      } finally {
        delete process.env.OPENROUTER_API_KEY
      }
    })

    await check('reader config: the pin, the kept answer and the switch are saved and read back', async () => {
      const kept = { id: 'acme/reader', name: 'Reader', promptPrice: 0.000003, completionPrice: 0.000012, checkedAt: '2026-12-22T09:10:00.000Z' }
      await saveReaderConfig(companyId, { pinned: 'acme/pinned', auto: kept, enabled: false })
      assert.deepEqual(await getReaderConfig(true), { apiKey: null, source: 'none', pinned: 'acme/pinned', auto: kept, enabled: false })
      // Auto is the default: no pin is stored as "auto", and reads back as null.
      await saveReaderConfig(companyId, { pinned: null, auto: null, enabled: true })
      assert.equal((await savedRow('ai.techPackModel')).value, 'auto')
      assert.deepEqual(await getReaderConfig(true), { apiKey: null, source: 'none', pinned: null, auto: null, enabled: true })
    })

    // ---- choosing a model ----
    // OpenRouter answers in the order that `sort` asks for, so best is first here.
    const catalogue = () => [
      listed('zeta/best-reader'),
      listed('yank/no-files', { architecture: { input_modalities: ['text', 'image'] } }),
      listed('acme/second-reader'),
    ]

    await reset()
    await check('model choice: auto picks the first reading model and keeps it', async () => {
      stubReplies(modelsReply(catalogue()))
      const r = await resolveReaderModel()
      assert.equal(r.how, 'auto')
      assert.equal(r.note, null)
      assert.deepEqual(r.model, { id: 'zeta/best-reader', name: 'Name of zeta/best-reader', promptPrice: 0.000003, completionPrice: 0.000012 })
      const row = await savedRow('ai.techPackAutoModel')
      assert.equal(row.value.id, 'zeta/best-reader')
      assert.ok(Number.isFinite(Date.parse(row.value.checkedAt)), 'checkedAt is a date')
      assert.ok(Date.now() - Date.parse(row.value.checkedAt) < 60_000, 'checkedAt is now')
      const calls = asked('/models')
      assert.equal(calls.length, 1)
      assert.equal(calls[0].query.sort, 'intelligence-high-to-low')
      assert.equal(calls[0].headers.authorization, undefined, 'the list needs no key, so none is sent')
    })

    await check('model choice: kept answer used within 24 h', async () => {
      stubReplies(modelsReply([listed('other/should-not-be-asked')]))
      requests.length = 0
      await ageKept(23)
      const r = await resolveReaderModel()
      assert.equal(r.how, 'auto')
      assert.equal(r.model.id, 'zeta/best-reader')
      assert.equal(asked('/models').length, 0)
    })

    await check('model choice: re-check after 24 h', async () => {
      stubReplies(modelsReply([listed('newer/best-reader'), listed('zeta/best-reader')]))
      requests.length = 0
      await ageKept(25)
      const r = await resolveReaderModel()
      assert.equal(r.how, 'auto')
      assert.equal(r.model.id, 'newer/best-reader')
      assert.equal(asked('/models').length, 1)
      const row = await savedRow('ai.techPackAutoModel')
      assert.equal(row.value.id, 'newer/best-reader')
      assert.ok(Date.now() - Date.parse(row.value.checkedAt) < 60_000, 'the kept answer is stamped again')
    })

    await check('model choice: Check again looks at the list even within 24 h', async () => {
      stubReplies(modelsReply([listed('latest/best-reader')]))
      requests.length = 0
      const r = await resolveReaderModel({ recheck: true })
      assert.equal(r.how, 'auto')
      assert.equal(r.model.id, 'latest/best-reader')
      assert.equal(asked('/models').length, 1)
    })

    await check('model choice: list down uses the kept answer', async () => {
      stubReplies((seen, res) => sendJson(res, 500, { error: { message: 'down' } }))
      requests.length = 0
      await ageKept(25)
      const r = await resolveReaderModel()
      assert.equal(r.how, 'kept')
      assert.equal(r.model.id, 'latest/best-reader')
      assert.equal(asked('/models').length, 1, 'a 500 is not a reason to ask again')

      // With nothing kept there is nothing to fall back on, and the reader says so.
      await clean()
      await assert.rejects(resolveReaderModel(), (e) => {
        assert.equal(e.name, 'AppError')
        assert.equal(e.message, 'Could not reach OpenRouter to choose a model')
        return true
      })
    })

    await reset()
    await check('model choice: a pin not in the list falls back to Auto', async () => {
      stubReplies(modelsReply(catalogue()))
      await saveReaderConfig(companyId, { pinned: 'gone/model' })
      const gone = await resolveReaderModel()
      assert.equal(gone.how, 'auto')
      assert.equal(gone.model.id, 'zeta/best-reader')
      assert.match(gone.note, /gone\/model/)

      await saveReaderConfig(companyId, { pinned: 'acme/second-reader' })
      const pinned = await resolveReaderModel()
      assert.equal(pinned.how, 'pinned')
      assert.equal(pinned.note, null)
      assert.deepEqual(pinned.model, { id: 'acme/second-reader', name: 'Name of acme/second-reader', promptPrice: 0.000003, completionPrice: 0.000012 })

      // A pin the reader may not use (cannot read files) is no pin at all.
      await saveReaderConfig(companyId, { pinned: 'yank/no-files' })
      const unfit = await resolveReaderModel()
      assert.equal(unfit.how, 'auto')
      assert.match(unfit.note, /yank\/no-files/)
    })

    await check('model choice: a pin that cannot be checked while the list is down uses the kept answer and says so', async () => {
      stubReplies((seen, res) => sendJson(res, 503, {}))
      await saveReaderConfig(companyId, { pinned: 'acme/second-reader' })
      const r = await resolveReaderModel()
      assert.equal(r.how, 'kept')
      assert.equal(r.model.id, 'zeta/best-reader')
      assert.match(r.note, /acme\/second-reader/)
    })

    // ---- the list itself ----
    await reset()
    await check('models: falls back to index order when sort is refused', async () => {
      stubReplies((seen, res) => {
        if (seen.query.sort !== undefined) return sendJson(res, 400, { error: { message: 'unknown sort' } })
        sendJson(res, 200, {
          data: [listed('m/no-index-first'), withIndex('m/mid', 60), withIndex('m/top', 80), listed('m/no-index-second'), withIndex('m/low', 40)],
        })
      })
      const list = await fetchReadingModels()
      assert.deepEqual(list.map((m) => m.id), ['m/top', 'm/mid', 'm/low', 'm/no-index-first', 'm/no-index-second'])
      const calls = asked('/models')
      assert.equal(calls.length, 2)
      assert.equal(calls[0].query.sort, 'intelligence-high-to-low')
      assert.equal(calls[1].query.sort, undefined)
    })

    await check("models: the list's own order is used when OpenRouter sorts it", async () => {
      resetStub()
      stubReplies(modelsReply([withIndex('s/first-but-lower', 50), withIndex('s/second-but-higher', 90)]))
      const list = await fetchReadingModels()
      assert.deepEqual(list.map((m) => m.id), ['s/first-but-lower', 's/second-but-higher'])
      assert.equal(asked('/models').length, 1)
    })

    // ---- the Settings card: /settings/ai/reader ----
    const KEY = 'sk-or-v1-abcd1234'
    const price = 0.108 // 20,000 tokens in at $3 per million + 4,000 out at $12 per million
    const rows = () => db.appSetting.findMany({ where: { key: { in: KEYS } }, orderBy: { key: 'asc' } })
    const newestAudit = () =>
      db.auditLog.findFirst({ where: { entityType: 'TechPackReaderSettings', userId: CHECK_USER }, orderBy: { createdAt: 'desc' } })

    await reset()
    await check('reader settings: opening the card shows the state and writes nothing', async () => {
      stubPaths({ '/models': modelsReply(catalogue()) })
      const before = await db.appSetting.count()
      const r = await call('GET', '/ai/reader', undefined, 'settings:view')
      assert.equal(r.status, 200, r.text)
      assert.equal(r.body.success, true)
      assert.deepEqual(r.body.data, {
        configured: false,
        keyHint: null,
        source: 'none',
        enabled: true,
        pinned: null,
        auto: null,
        pinNote: null,
        // Only models that can read a tech pack; the one that cannot take files is not offered.
        models: [
          { id: 'zeta/best-reader', name: 'Name of zeta/best-reader', perTechPackUsd: price },
          { id: 'acme/second-reader', name: 'Name of acme/second-reader', perTechPackUsd: price },
        ],
      })
      assert.equal(await db.appSetting.count(), before, 'looking at the card saves nothing')
      assert.equal(await savedRow('ai.techPackAutoModel'), null, 'and does not pick Auto behind the scenes')
    })

    await check('reader settings: key is trimmed, masked, never returned', async () => {
      stubPaths({ '/models': modelsReply(catalogue()) })
      const r = await call('PATCH', '/ai/reader', { apiKey: '  sk-or-v1-abcd1234\n' })
      assert.equal(r.status, 200, r.text)
      assert.equal((await savedRow('ai.openrouterApiKey')).value, KEY)
      assert.equal(r.body.data.keyHint, '••••••••1234')
      assert.equal(r.body.data.configured, true)
      assert.equal(r.body.data.source, 'settings')
      assert.ok(!r.text.includes('abcd1234'), 'the answer to the save holds no part of the key')
      const again = await call('GET', '/ai/reader', undefined, 'settings:view')
      assert.equal(again.body.data.keyHint, '••••••••1234')
      assert.ok(!again.text.includes('abcd1234'), 'nor does the card when it is opened again')
    })

    await check('reader settings: audit never holds the key', async () => {
      const trail = await newestAudit()
      assert.ok(trail, 'the save is in the audit trail')
      assert.equal(trail.after.apiKeyChanged, true)
      assert.ok(!JSON.stringify(trail).includes('abcd1234'))
      // A save that leaves the key alone says so.
      const off = await call('PATCH', '/ai/reader', { enabled: false })
      assert.equal(off.status, 200, off.text)
      assert.equal(off.body.data.enabled, false)
      assert.deepEqual((await newestAudit()).after, { apiKeyChanged: false, pinned: null, enabled: false })
      await call('PATCH', '/ai/reader', { enabled: true })
    })

    await check('reader settings: pin must be a reading model', async () => {
      stubPaths({ '/models': modelsReply(catalogue()) })
      for (const bad of ['not/a-model', 'yank/no-files']) {
        const r = await call('PATCH', '/ai/reader', { pinned: bad })
        assert.equal(r.status, 400, bad)
        assert.equal(r.body.code, 'INVALID_MODEL', bad)
      }
      assert.equal(await savedRow('ai.techPackModel'), null, 'a refused pin is not saved')
      // The refusal comes before anything is saved, so a good key sent with it is not saved either.
      const mixed = await call('PATCH', '/ai/reader', { apiKey: 'sk-or-v1-other0000', pinned: 'not/a-model' })
      assert.equal(mixed.status, 400)
      assert.equal((await savedRow('ai.openrouterApiKey')).value, KEY)

      const ok = await call('PATCH', '/ai/reader', { pinned: 'acme/second-reader' })
      assert.equal(ok.status, 200, ok.text)
      assert.equal(ok.body.data.pinned, 'acme/second-reader')
      assert.equal(ok.body.data.pinNote, null)
      assert.equal((await savedRow('ai.techPackModel')).value, 'acme/second-reader')
      assert.equal((await newestAudit()).after.pinned, 'acme/second-reader')

      // null is Auto, and needs no model to check against.
      const auto = await call('PATCH', '/ai/reader', { pinned: null })
      assert.equal(auto.status, 200, auto.text)
      assert.equal(auto.body.data.pinned, null)
      assert.equal((await savedRow('ai.techPackModel')).value, 'auto')
    })

    await check('reader settings: a pin that left OpenRouter says so', async () => {
      await saveReaderConfig(companyId, { pinned: 'gone/model' })
      stubPaths({ '/models': modelsReply(catalogue()) })
      const r = await call('GET', '/ai/reader', undefined, 'settings:view')
      assert.equal(r.status, 200, r.text)
      assert.equal(r.body.data.pinned, 'gone/model', 'the pin is still shown, so it can be changed')
      assert.equal(r.body.data.pinNote, 'gone/model is no longer on OpenRouter, so Auto is used.')
      assert.equal(await savedRow('ai.techPackAutoModel'), null, 'saying so picks nothing')

      // With the list out of reach nothing is known about the pin, so nothing is claimed.
      stubPaths({ '/models': (seen, res) => sendJson(res, 503, {}) })
      const down = await call('GET', '/ai/reader', undefined, 'settings:view')
      assert.equal(down.status, 200, down.text)
      assert.equal(down.body.data.pinned, 'gone/model')
      assert.equal(down.body.data.pinNote, null)
      assert.deepEqual(down.body.data.models, [])
      await saveReaderConfig(companyId, { pinned: null })
    })

    await check('reader settings: env key shows its source', async () => {
      await reset()
      stubPaths({ '/models': modelsReply(catalogue()) })
      process.env.OPENROUTER_API_KEY = 'sk-or-env-keyZ9q4'
      try {
        const r = await call('GET', '/ai/reader', undefined, 'settings:view')
        assert.equal(r.status, 200, r.text)
        assert.equal(r.body.data.source, 'environment')
        assert.equal(r.body.data.configured, true)
        assert.equal(r.body.data.keyHint, '••••••••Z9q4')
        assert.ok(!r.text.includes('sk-or-env-keyZ9q4'))
      } finally {
        delete process.env.OPENROUTER_API_KEY
      }
      const none = await call('GET', '/ai/reader', undefined, 'settings:view')
      assert.equal(none.body.data.source, 'none')
      assert.equal(none.body.data.configured, false)
    })

    await check('reader settings: test reports credit', async () => {
      await reset()
      await saveReaderConfig(companyId, { apiKey: KEY })
      stubPaths({ '/key': (seen, res) => sendJson(res, 200, { data: { label: 'ld-erp', limit: 10, limit_remaining: 8.12, usage: 1.88 } }) })
      const r = await call('POST', '/ai/reader/test', {})
      assert.equal(r.status, 200, r.text)
      assert.equal(r.body.success, true)
      assert.equal(r.body.creditUsd, 8.12)
      assert.match(r.body.message, /\$8\.12 left/)
      assert.ok(!r.text.includes('abcd1234'))
      const seen = asked('/key')
      assert.equal(seen.length, 1)
      assert.equal(seen[0].method, 'GET')
      assert.equal(seen[0].headers.authorization, 'Bearer ' + KEY)

      // A key with no spending limit works and has no figure to show.
      stubPaths({ '/key': (seen, res) => sendJson(res, 200, { data: { limit: null, limit_remaining: null, usage: 3 } }) })
      const open = await call('POST', '/ai/reader/test', {})
      assert.equal(open.body.success, true)
      assert.equal(open.body.creditUsd, null)

      // Out of credit is not a pass, even though the key is accepted.
      stubPaths({ '/key': (seen, res) => sendJson(res, 200, { data: { limit: 10, limit_remaining: 0 } }) })
      const spent = await call('POST', '/ai/reader/test', {})
      assert.equal(spent.body.success, false)
      assert.equal(spent.body.creditUsd, 0)

      // Refused: said in a sentence, with nothing of what OpenRouter sent back, which may echo the key.
      for (const [status, message] of [
        [401, /did not accept/],
        [402, /^The OpenRouter key is out of credit\.$/],
        [403, /^OpenRouter is limiting requests\. Try again in a minute\.$/],
        [429, /^OpenRouter is limiting requests\. Try again in a minute\.$/],
        [500, /error \(500\)/],
      ]) {
        stubPaths({ '/key': (seen, res) => sendJson(res, status, { error: { message: `Invalid key ${seen.headers.authorization.slice(7)}` } }) })
        const bad = await call('POST', '/ai/reader/test', {})
        assert.equal(bad.status, 200, String(status))
        assert.equal(bad.body.success, false, String(status))
        assert.equal(bad.body.creditUsd, null, String(status))
        assert.match(bad.body.message, message, String(status))
        assert.ok(!bad.text.includes('abcd1234') && !bad.text.includes('Invalid key'), `no part of the key or of what OpenRouter said, for ${status}`)
      }

      // Out of reach.
      stubReplies((seen, res) => seen.path === '/key' && res.destroy())
      const gone = await call('POST', '/ai/reader/test', {})
      assert.equal(gone.body.success, false)
      assert.match(gone.body.message, /Could not reach OpenRouter/)

      // No key at all: said so, and nothing is sent anywhere.
      await clean()
      resetStub()
      stubPaths({ '/key': (seen, res) => sendJson(res, 200, { data: { limit_remaining: 1 } }) })
      const nothing = await call('POST', '/ai/reader/test', {})
      assert.deepEqual(nothing.body, { success: false, message: 'No OpenRouter key is saved.', creditUsd: null })
      assert.equal(requests.length, 0)

      // The server's own key is the one tested when none is saved.
      process.env.OPENROUTER_API_KEY = 'sk-or-env-keyZ9q4'
      try {
        const env = await call('POST', '/ai/reader/test', {})
        assert.equal(env.body.success, true)
        assert.equal(asked('/key')[0].headers.authorization, 'Bearer sk-or-env-keyZ9q4')
      } finally {
        delete process.env.OPENROUTER_API_KEY
      }
    })

    await check('reader settings: needs Settings edit to change', async () => {
      await reset()
      await saveReaderConfig(companyId, { apiKey: KEY })
      stubPaths({ '/models': modelsReply(catalogue()), '/key': (seen, res) => sendJson(res, 200, { data: { limit_remaining: 1 } }) })
      const before = JSON.stringify(await rows())
      for (const [method, path, body] of [
        ['PATCH', '/ai/reader', { enabled: false }],
        ['POST', '/ai/reader/check', {}],
        ['POST', '/ai/reader/test', {}],
      ]) {
        const r = await call(method, path, body, 'settings:view')
        assert.equal(r.status, 403, `${method} ${path}`)
      }
      assert.equal(requests.length, 0, 'a refused person starts nothing at OpenRouter')
      assert.equal(JSON.stringify(await rows()), before, 'and changes nothing')
      // Looking is allowed with the view right alone, and the edit right opens the rest.
      assert.equal((await call('GET', '/ai/reader', undefined, 'settings:view')).status, 200)
      assert.equal((await call('PATCH', '/ai/reader', { enabled: false }, 'settings:view,settings:edit')).status, 200)
    })

    await check('reader settings: a pin cannot be checked while OpenRouter is down, but Auto and the rest still save', async () => {
      await reset()
      stubPaths({ '/models': (seen, res) => sendJson(res, 503, {}) })
      const pin = await call('PATCH', '/ai/reader', { pinned: 'acme/second-reader' })
      assert.equal(pin.status, 502)
      assert.equal(pin.body.code, 'OPENROUTER_UNREACHABLE')
      assert.match(pin.body.message, /A pin cannot be checked while OpenRouter is unreachable\./)
      assert.equal(await savedRow('ai.techPackModel'), null)

      // Auto is not a model to check, so it saves; the card is told the list is out of reach.
      const auto = await call('PATCH', '/ai/reader', { pinned: null })
      assert.equal(auto.status, 200, auto.text)
      assert.deepEqual(auto.body.data.models, [])
      assert.equal((await savedRow('ai.techPackModel')).value, 'auto')
      const off = await call('PATCH', '/ai/reader', { enabled: false })
      assert.equal(off.status, 200, off.text)
      assert.equal(off.body.data.enabled, false)
    })

    await check('reader settings: only the three fields, and a key of sensible length', async () => {
      stubPaths({ '/models': modelsReply(catalogue()) })
      for (const [label, body] of [
        ['an unknown field', { enabled: true, model: 'x' }],
        ['a key of 201 characters', { apiKey: 'k'.repeat(201) }],
        ['a switch that is not on or off', { enabled: 'yes' }],
        ['a pin that is not text', { pinned: 5 }],
      ]) {
        const r = await call('PATCH', '/ai/reader', body)
        assert.equal(r.status, 400, label)
      }
      const longest = await call('PATCH', '/ai/reader', { apiKey: 'k'.repeat(200) })
      assert.equal(longest.status, 200, 'a key of 200 characters is allowed')
      const cleared = await call('PATCH', '/ai/reader', { apiKey: '' })
      assert.equal(cleared.body.data.configured, false, 'an empty key clears it')
    })

    await check('reader settings: Check again re-picks Auto now and answers with the fresh card', async () => {
      await reset()
      stubPaths({ '/models': modelsReply([listed('first/pick')]) })
      const one = await call('POST', '/ai/reader/check', {})
      assert.equal(one.status, 200, one.text)
      assert.equal(one.body.success, true)
      assert.equal(one.body.data.auto.id, 'first/pick')
      assert.equal(one.body.data.auto.name, 'Name of first/pick')
      assert.equal(one.body.data.auto.perTechPackUsd, price)
      assert.ok(Date.now() - Date.parse(one.body.data.auto.checkedAt) < 60_000, 'checked just now')
      assert.deepEqual(one.body.data.models.map((m) => m.id), ['first/pick'])

      // A day has not passed, but the press looks again all the same.
      stubPaths({ '/models': modelsReply([listed('second/pick'), listed('first/pick')]) })
      const two = await call('POST', '/ai/reader/check', {})
      assert.equal(two.body.data.auto.id, 'second/pick')
      assert.equal((await savedRow('ai.techPackAutoModel')).value.id, 'second/pick')

      // Nothing reachable and nothing kept: said in words, not as a card with an empty Auto.
      await clean()
      stubPaths({ '/models': (seen, res) => sendJson(res, 503, {}) })
      const lost = await call('POST', '/ai/reader/check', {})
      assert.equal(lost.status, 502)
      assert.equal(lost.body.message, 'Could not reach OpenRouter to choose a model')
    })

    // ---- the kept reads (sample_tech_pack_reads) ----
    /** One call to the sampling routes, as the browser makes it. */
    const callSampling = async (method, p, body) => {
      const r = await fetch(origin + '/sampling' + p, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      return { status: r.status, body: await r.json() }
    }

    await check('reads: every read kept, all go when the file is detached', async () => {
      // A sample, as the New sample request window sends one.
      const made = await callSampling('POST', '', {
        clientKey: nodeCrypto.randomUUID(),
        title: 'ZZ tech pack reader check ' + Date.now(),
        customerId: 'sample-buyer',
        brandId: 'sample-brand',
        owner: 'Test manager',
        brief: 'Kept reads check.',
        buyerRef: 'ZZ-TPR',
        requiredAt: null,
      })
      assert.equal(made.status, 201, JSON.stringify(made.body))
      const sample = made.body.data
      const roundId = sample.rounds[0].id
      /** An action on the sample, at the version it has now. */
      const act = async (action, data) => {
        const now = (await callSampling('GET', `/${sample.id}`)).body.data
        return callSampling('POST', `/${sample.id}/actions`, { version: now.version, roundId, action, data })
      }

      // The buyer's tech pack, as the Files box files it: the bytes go to storage, then ATTACH.
      const fileName = 'Buyer tech pack.pdf'
      const bytes = '%PDF-1.4 buyer tech pack'
      const link = await callSampling('POST', `/${sample.id}/attachments/upload-url`, { fileName, sizeBytes: Buffer.byteLength(bytes) })
      assert.equal(link.status, 200, JSON.stringify(link.body))
      const sent = await fetch(link.body.data.uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/pdf' }, body: bytes })
      assert.equal(sent.status, 200, await sent.text())
      const attached = await act('ATTACH', { fileName, storagePath: link.body.data.storagePath, kind: 'TECH_PACK' })
      assert.equal(attached.status, 200, JSON.stringify(attached.body))
      const file = attached.body.data.attachments.find((f) => f.fileName === fileName)
      assert.ok(file, 'the file is on the sample')

      // Two reads of the one file: both are kept.
      const keep = (over = {}) =>
        db.sampleTechPackRead.create({
          data: { requestId: sample.id, attachmentId: file.id, model: 'acme/second-reader', result: { fields: {} }, seconds: 31, readById: CHECK_USER, readByName: 'Reader check', ...over },
        })
      const first = await keep()
      await keep({ model: 'zeta/best-reader', seconds: 44, costUsd: 0.043 })
      assert.equal(await db.sampleTechPackRead.count({ where: { attachmentId: file.id } }), 2)
      // What a read starts with: nothing ticked, nothing filled, and a time of its own.
      assert.deepEqual(first.checklistDone, [])
      assert.equal(first.applied, null)
      assert.equal(first.costUsd, null)
      assert.equal(first.appliedAt, null)
      assert.equal(first.appliedByName, null)
      assert.ok(first.createdAt instanceof Date)
      const priced = await db.sampleTechPackRead.findFirstOrThrow({ where: { attachmentId: file.id, model: 'zeta/best-reader' } })
      assert.equal(Number(priced.costUsd), 0.043)

      // Detaching the file takes all of its reads with it.
      const detached = await act('DETACH', { attachmentId: file.id, reason: 'Wrong file' })
      assert.equal(detached.status, 200, JSON.stringify(detached.body))
      assert.equal(await db.sampleTechPackRead.count({ where: { requestId: sample.id } }), 0)

      // Tidy: this sample was only for the check (a request never released is deleted for good).
      assert.equal((await callSampling('DELETE', `/${sample.id}`)).status, 200)
      assert.equal((await callSampling('DELETE', `/${sample.id}?permanent=1`)).status, 200)
    })
  } finally {
    await clean()
    server.close()
    server.closeAllConnections?.()
  }
  console.log(`${passed} tech pack reader checks passed on local ${dbName}. Nothing left this machine.`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    stub.close()
    stub.closeAllConnections?.()
    await db?.$disconnect()
    fs.rmSync(fileRoot, { recursive: true, force: true })
  })
