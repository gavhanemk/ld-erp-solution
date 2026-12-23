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
// The reader's time limit is read once, when its module loads: 300 ms here, so the
// timeout check needs only a stub that waits a second. Every other stub answers at once.
process.env.TECH_PACK_READ_TIMEOUT_MS = '300'
process.env.FRONTEND_URL = 'https://erp.example.test'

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
  // $0.30 and $1.20 per million: under Auto's ceiling, so Auto may take any of them.
  pricing: { prompt: '0.0000003', completion: '0.0000012' },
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
  // The reader's settings as they were before the checks (a key someone typed into the
  // pilot, say), put back as they were at the end, whatever the checks did meanwhile.
  const settingsBefore = await db.appSetting.findMany({ where: { key: { in: KEYS } } })
  const putSettingsBack = async () => {
    await clean()
    for (const row of settingsBefore) await db.appSetting.create({ data: row })
  }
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

    await check('reader config: a malformed env key counts as none', async () => {
      process.env.OPENROUTER_API_KEY = 'sk or env'
      try {
        assert.deepEqual(await getReaderConfig(true), { apiKey: null, source: 'none', pinned: null, auto: null, enabled: true })
        process.env.OPENROUTER_API_KEY = 'sk-or-env\nsecond'
        assert.equal((await getReaderConfig(true)).apiKey, null)
        process.env.OPENROUTER_API_KEY = 'sk-or-clé'
        assert.equal((await getReaderConfig(true)).source, 'none')

        // A saved one that was stored badly (before the rule, or by hand) is no key either, and the env key then serves.
        process.env.OPENROUTER_API_KEY = 'sk-or-env'
        await saveReaderConfig(companyId, { apiKey: 'sk-or saved' })
        const stored = await getReaderConfig(true)
        assert.equal(stored.apiKey, 'sk-or-env')
        assert.equal(stored.source, 'environment')
      } finally {
        delete process.env.OPENROUTER_API_KEY
        await saveReaderConfig(companyId, { apiKey: null })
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
      assert.deepEqual(r.model, { id: 'zeta/best-reader', name: 'Name of zeta/best-reader', promptPrice: 0.0000003, completionPrice: 0.0000012 })
      const row = await savedRow('ai.techPackAutoModel')
      assert.equal(row.value.id, 'zeta/best-reader')
      assert.ok(Number.isFinite(Date.parse(row.value.checkedAt)), 'checkedAt is a date')
      assert.ok(Date.now() - Date.parse(row.value.checkedAt) < 60_000, 'checkedAt is now')
      const calls = asked('/models')
      assert.equal(calls.length, 2, 'the list best reader first, then the same list fastest first')
      assert.equal(calls[0].query.sort, 'intelligence-high-to-low')
      assert.equal(calls[1].query.sort, 'throughput-high-to-low')
      assert.equal(calls[0].headers.authorization, undefined, 'the list needs no key, so none is sent')
      assert.equal(calls[1].headers.authorization, undefined)
    })

    await check('model choice: auto takes a cheap, fast reader over a dearer or slower one', async () => {
      const dear = listed('dear/top-reader', { pricing: { prompt: '0.000004', completion: '0.00002' } })
      const slow = listed('slow/clever-reader')
      const fast = listed('fast/good-reader')
      const quickest = listed('quick/plain-reader')
      stubReplies((seen, res) =>
        sendJson(res, 200, {
          data: seen.query.sort === 'throughput-high-to-low' ? [quickest, dear, fast, slow] : [dear, slow, fast, quickest],
        }),
      )
      requests.length = 0
      const r = await resolveReaderModel({ recheck: true })
      assert.equal(r.how, 'auto')
      assert.equal(r.model.id, 'fast/good-reader')
      assert.equal((await savedRow('ai.techPackAutoModel')).value.id, 'fast/good-reader')

      // Without the speed order Auto still reads: with the best cheap reader.
      stubReplies((seen, res) =>
        seen.query.sort === 'throughput-high-to-low' ? sendJson(res, 400, { error: { message: 'unknown sort' } }) : sendJson(res, 200, { data: [dear, slow, fast] }),
      )
      const noSpeed = await resolveReaderModel({ recheck: true })
      assert.equal(noSpeed.model.id, 'slow/clever-reader')

      // Nothing cheap enough is said in the reader's words, and nothing is kept.
      stubReplies(modelsReply([dear]))
      await assert.rejects(resolveReaderModel({ recheck: true }), (e) => {
        assert.equal(e.name, 'AppError')
        assert.equal(e.message, 'OpenRouter lists no model that can read a tech pack for $0.50 or less per million tokens')
        return true
      })
      assert.equal((await savedRow('ai.techPackAutoModel')).value.id, 'slow/clever-reader')
    })

    await check('model choice: a kept answer Auto would no longer take is picked again within 24 h', async () => {
      await saveReaderConfig(companyId, {
        auto: { id: 'dear/top-reader', name: 'Dear', promptPrice: 0.000004, completionPrice: 0.00002, checkedAt: new Date().toISOString() },
      })
      stubReplies(modelsReply([listed('zeta/best-reader')]))
      requests.length = 0
      const r = await resolveReaderModel()
      assert.equal(r.how, 'auto')
      assert.equal(r.model.id, 'zeta/best-reader')
      assert.ok(asked('/models').length > 0, 'the list was asked again')

      await saveReaderConfig(companyId, {
        auto: { id: 'zeta/best-reader:batch', name: 'Queued', promptPrice: 0.0000001, completionPrice: 0.0000004, checkedAt: new Date().toISOString() },
      })
      const again = await resolveReaderModel()
      assert.equal(again.model.id, 'zeta/best-reader')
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
      assert.equal(asked('/models').length, 2)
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
      assert.equal(asked('/models').length, 2)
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
      assert.deepEqual(pinned.model, { id: 'acme/second-reader', name: 'Name of acme/second-reader', promptPrice: 0.0000003, completionPrice: 0.0000012 })

      // A pin the reader may not use (cannot read files) is no pin at all.
      await saveReaderConfig(companyId, { pinned: 'yank/no-files' })
      const unfit = await resolveReaderModel()
      assert.equal(unfit.how, 'auto')
      assert.match(unfit.note, /yank\/no-files/)
    })

    await check('model choice: a pin is used as it is while the list is down, never swapped for the kept Auto model', async () => {
      stubReplies((seen, res) => sendJson(res, 503, {}))
      await saveReaderConfig(companyId, { pinned: 'acme/second-reader' })
      assert.equal((await getReaderConfig(true)).auto.id, 'zeta/best-reader', 'an Auto answer is kept, and is not what is used')
      const r = await resolveReaderModel()
      assert.equal(r.how, 'pinned')
      assert.equal(r.model.id, 'acme/second-reader')
      assert.equal(r.note, "OpenRouter's model list could not be reached, so the pinned model was used without checking it again.")
      // Still the pin with nothing kept at all: the list is not needed to use a model that was validated when saved.
      await saveReaderConfig(companyId, { auto: null })
      const bare = await resolveReaderModel()
      assert.equal(bare.how, 'pinned')
      assert.equal(bare.model.id, 'acme/second-reader')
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
    const price = 0.0108 // 20,000 tokens in at $0.30 per million + 4,000 out at $1.20 per million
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

    await check('reader settings: a key with a space or line break is refused', async () => {
      const bad = ['sk-or v1', 'sk-or-\nv1', ' sk-or-\tv1-x ', 'sk-or-v1-clé', 'sk-or-v1-\u0436', 'sk-or-v1\u00a0x']
      const before = await rows()
      const trailBefore = (await newestAudit())?.id
      for (const apiKey of bad) {
        // enabled: false travels with it, to show that a refused save changes nothing at all.
        const r = await call('PATCH', '/ai/reader', { apiKey, enabled: false })
        assert.equal(r.status, 400, JSON.stringify(apiKey))
        assert.equal(r.body.code, 'INVALID_KEY', JSON.stringify(apiKey))
        assert.equal(r.body.message, 'An OpenRouter key has only letters, numbers and symbols, with no spaces.')
        assert.ok(!r.text.includes('sk-or'), 'the answer does not repeat the key')
        assert.ok(!r.text.includes('v1'), 'nor any part of it')
      }
      assert.deepEqual(await rows(), before, 'nothing was saved')
      assert.equal((await savedRow('ai.openrouterApiKey')).value, KEY, 'the key that was there is still there')
      assert.equal((await newestAudit())?.id, trailBefore, 'and nothing was audited')
      // A key that only needs trimming is fine, and an empty one still clears.
      const padded = await call('PATCH', '/ai/reader', { apiKey: '\n  sk-or-v1-abcd1234  \r\n' })
      assert.equal(padded.status, 200, padded.text)
      assert.equal((await savedRow('ai.openrouterApiKey')).value, KEY)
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
      assert.equal(r.body.data.pinNote, 'gone/model can no longer read a tech pack, so Auto is used.')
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
    /** One call to the sampling routes, as the browser makes it; `perms` is a comma list for a person who is not Super Admin. */
    const callSampling = async (method, p, body, perms) => {
      const r = await fetch(origin + '/sampling' + p, {
        method,
        headers: { 'content-type': 'application/json', ...(perms !== undefined ? { 'x-permissions': perms } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const text = await r.text()
      let json = null
      try {
        json = JSON.parse(text)
      } catch {} // a missing route answers in HTML; the check then fails on the status
      return { status: r.status, body: json, text }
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

    // ---- reading a file ----
    const { checkReading, TECH_PACK_READING_JSON_SCHEMA, TECH_PACK_READING_PROMPT } = require('../packages/shared/src/techPackReading.ts')
    // The reader logs each failed read; nothing here is for the console or a log file, and the checks that care capture it.
    const { logger } = require('../apps/api/src/utils/logger.ts')
    logger.silent = true
    const READ_KEY = 'sk-or-v1-readkey9z'
    const MODEL = 'read/model-one'
    const MB = 1024 * 1024
    const PDF_BYTES = Buffer.from('%PDF-1.4 buyer tech pack')
    // What a model answers with: values with their pages, as the schema asks.
    const ANSWER = {
      styleRef: { value: 'VH-FT26A', page: 1 },
      season: null,
      garmentCategory: null,
      description: { value: 'Oversized drop-shoulder tee', page: 1 },
      construction: [{ area: 'Collar', seam: '1x1 rib, round neck', finish: '', notes: '', spi: null, page: 2 }],
      washAndFinish: null,
      artwork: [],
      labels: {},
      qualityNotes: null,
      specialInstructions: null,
      masters: { colours: [{ value: 'Black 4C', page: 1 }], sizes: [], measurements: [], materials: [], buyerName: null, brandName: null },
      flags: [{ text: 'No measurement sheet', pages: [] }],
    }
    const READING = checkReading(ANSWER)
    assert.equal(READING.construction.length, 1, 'the canned answer is one the check accepts')

    /** What OpenRouter answers a chat request with. */
    const chatOk = (content, over = {}) => (seen, res) =>
      sendJson(res, 200, {
        id: 'gen-check',
        model: seen.json?.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 20000, completion_tokens: 4000, total_tokens: 24000, cost: 0.0412 },
        ...over,
      })
    const chatFails = (status, message) => (seen, res) => sendJson(res, status, { error: { message, code: status } })
    /** The reader as an admin leaves it: a key saved, Auto on, and a stub that offers one model and answers chat as given. */
    const readerWith = async (chat, saved = {}) => {
      await reset()
      await saveReaderConfig(companyId, { apiKey: READ_KEY, ...saved })
      stubPaths({ '/models': modelsReply([listed(MODEL), listed('read/model-two')]), '/chat/completions': chat })
    }
    const chatCalls = () => asked('/chat/completions')

    // A sample made through the real routes, with a file filed on it as the Files box files one.
    const newSample = async (label) => {
      const made = await callSampling('POST', '', {
        clientKey: nodeCrypto.randomUUID(),
        title: `ZZ tech pack read check ${label} ${Date.now()}`,
        customerId: 'sample-buyer',
        brandId: 'sample-brand',
        owner: 'Test manager',
        brief: 'Reading check.',
        buyerRef: 'ZZ-TPR',
        requiredAt: null,
      })
      assert.equal(made.status, 201, made.text)
      return made.body.data
    }
    const fileOn = async (sample, fileName, bytes, contentType) => {
      const link = await callSampling('POST', `/${sample.id}/attachments/upload-url`, { fileName, sizeBytes: bytes.length })
      assert.equal(link.status, 200, link.text)
      const sent = await fetch(link.body.data.uploadUrl, { method: 'PUT', headers: { 'content-type': contentType }, body: bytes })
      assert.equal(sent.status, 200, await sent.text())
      const now = (await callSampling('GET', `/${sample.id}`)).body.data
      const attached = await callSampling('POST', `/${sample.id}/actions`, {
        version: now.version,
        roundId: sample.rounds[0].id,
        action: 'ATTACH',
        data: { fileName, storagePath: link.body.data.storagePath, kind: 'TECH_PACK' },
      })
      assert.equal(attached.status, 200, attached.text)
      return attached.body.data.attachments.find((f) => f.fileName === fileName)
    }
    const readUrl = (sample, file) => `/${sample.id}/attachments/${file.id}/reads`
    const readOf = (sample, file, perms) => callSampling('POST', readUrl(sample, file), undefined, perms)
    const latestOf = (sample, file, perms) => callSampling('GET', readUrl(sample, file) + '/latest', undefined, perms)
    const rowsOf = (sample) => db.sampleTechPackRead.count({ where: { requestId: sample.id } })
    const tidy = async (sample) => {
      assert.equal((await callSampling('DELETE', `/${sample.id}`)).status, 200)
      assert.equal((await callSampling('DELETE', `/${sample.id}?permanent=1`)).status, 200)
    }
    /** A read that is turned away or fails: its status and code, no key in the answer, and no row kept. */
    const turnedAway = async (sample, file, status, code, perms) => {
      const before = await rowsOf(sample)
      const r = await readOf(sample, file, perms)
      assert.equal(r.status, status, r.text)
      if (code) assert.equal(r.body.code, code, r.text)
      assert.ok(!r.text.includes(READ_KEY), 'the key is in no answer')
      assert.equal(await rowsOf(sample), before, 'no row is kept')
      return r.body
    }

    const sample = await newSample('main')
    const pdf = await fileOn(sample, 'Buyer tech pack.pdf', PDF_BYTES, 'application/pdf')
    const jpg = await fileOn(sample, 'Front view.jpg', Buffer.from('jpeg bytes'), 'image/jpeg')

    await check('lookups: readerOn true once a key is saved', async () => {
      // The Read button shows from this, so it follows the reader exactly: on, and a key to read with.
      const readerOn = async () => {
        const r = await callSampling('GET', '/lookups')
        assert.equal(r.status, 200, r.text)
        assert.equal(typeof r.body.data.readerOn, 'boolean', 'lookups say whether the reader is on')
        assert.ok(!r.text.includes(READ_KEY), 'the key is in no answer')
        return r.body.data.readerOn
      }
      await reset()
      assert.equal(await readerOn(), false, 'no key, no Read')
      await saveReaderConfig(companyId, { apiKey: READ_KEY })
      assert.equal(await readerOn(), true, 'a key is saved')
      await saveReaderConfig(companyId, { enabled: false })
      assert.equal(await readerOn(), false, 'switched off, key kept')
      await saveReaderConfig(companyId, { enabled: true, apiKey: null })
      assert.equal(await readerOn(), false, 'the key cleared')
      // The server's own key (.env) serves as well as a saved one.
      process.env.OPENROUTER_API_KEY = READ_KEY
      try {
        await saveReaderConfig(companyId, { apiKey: null })
        assert.equal(await readerOn(), true, 'the .env key')
      } finally {
        delete process.env.OPENROUTER_API_KEY
        await saveReaderConfig(companyId, { apiKey: null })
      }
      assert.equal(await readerOn(), false)
      await reset()
    })

    await check('read: request sent as the spec says', async () => {
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const r = await readOf(sample, pdf)
      assert.equal(r.status, 201, r.text)
      assert.equal(r.body.success, true)
      assert.equal(chatCalls().length, 1)
      const sent = chatCalls()[0]
      assert.equal(sent.method, 'POST')
      assert.equal(sent.headers.authorization, 'Bearer ' + READ_KEY)
      assert.equal(sent.headers['x-openrouter-title'], 'LD ERP')
      assert.equal(sent.headers['http-referer'], 'https://erp.example.test')
      const b = sent.json
      assert.equal(b.model, MODEL)
      assert.equal(b.max_tokens, 8000)
      assert.equal(b.response_format.type, 'json_schema')
      assert.equal(b.response_format.json_schema.name, 'tech_pack')
      assert.equal(b.response_format.json_schema.strict, true)
      assert.deepEqual(b.response_format.json_schema.schema, JSON.parse(JSON.stringify(TECH_PACK_READING_JSON_SCHEMA)))
      assert.equal(b.provider.data_collection, 'deny')
      assert.equal(b.provider.require_parameters, true)
      assert.deepEqual(b.provider, { require_parameters: true, data_collection: 'deny' })
      assert.equal(b.plugins[0].pdf.engine, 'native')
      assert.deepEqual(b.plugins, [{ id: 'file-parser', pdf: { engine: 'native' } }])
      assert.deepEqual(b.usage, { include: true })
      assert.equal(b.messages.length, 1)
      assert.equal(b.messages[0].role, 'user')
      const parts = b.messages[0].content
      const files = parts.filter((p) => p.type === 'file')
      assert.equal(files.length, 1)
      assert.ok(files[0].file.file_data.startsWith('data:application/pdf;base64,'))
      assert.equal(files[0].file.filename, 'Buyer tech pack.pdf')
      assert.deepEqual(Buffer.from(files[0].file.file_data.split(',')[1], 'base64'), PDF_BYTES, 'the stored bytes are what was sent')
      assert.deepEqual(parts.filter((p) => p.type === 'text'), [{ type: 'text', text: TECH_PACK_READING_PROMPT }])
      assert.equal(parts.length, 2)
      assert.ok(!r.text.includes(READ_KEY), 'the key is in no answer')
    })

    await check('read: a JPG goes as an image', async () => {
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const r = await readOf(sample, jpg)
      assert.equal(r.status, 201, r.text)
      const b = chatCalls()[0].json
      const images = b.messages[0].content.filter((p) => p.type === 'image_url')
      assert.equal(images.length, 1)
      assert.ok(images[0].image_url.url.startsWith('data:image/jpeg;base64,'))
      assert.equal(b.messages[0].content.filter((p) => p.type === 'file').length, 0)
      assert.equal(b.plugins, undefined, 'a picture needs no file parser')
      assert.equal(b.provider.data_collection, 'deny', 'a picture is held to the same privacy rule')
      assert.equal(b.max_tokens, 8000)
    })

    await check('read: file type comes from the stored type, else from the name', async () => {
      const typed = await newSample('types')
      const png = await fileOn(typed, 'art.png', Buffer.from('png bytes'), 'image/png')
      const loose = await fileOn(typed, 'SCAN.PDF', PDF_BYTES, 'application/octet-stream')
      const looseJpeg = await fileOn(typed, 'photo.JPEG', Buffer.from('jpeg bytes'), 'application/octet-stream')
      const looseDoc = await fileOn(typed, 'notes.DOCX', Buffer.from('docx bytes'), 'application/octet-stream')
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      assert.equal((await readOf(typed, png)).status, 201)
      assert.ok(chatCalls()[0].json.messages[0].content.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,')))
      assert.equal((await readOf(typed, loose)).status, 201)
      assert.ok(chatCalls()[1].json.messages[0].content.some((p) => p.type === 'file' && p.file.file_data.startsWith('data:application/pdf;base64,')))
      assert.equal((await readOf(typed, looseJpeg)).status, 201)
      assert.ok(chatCalls()[2].json.messages[0].content.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/jpeg;base64,')))
      await turnedAway(typed, looseDoc, 400, 'NOT_READABLE')
      assert.equal(chatCalls().length, 3, 'a Word file is not sent anywhere')
      await tidy(typed)
    })

    await check('read: stored with model, cost and time', async () => {
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const r = await readOf(sample, pdf)
      assert.equal(r.status, 201, r.text)
      const v = r.body.data
      assert.equal(v.model, MODEL)
      assert.equal(v.attachmentId, pdf.id)
      assert.equal(v.costUsd, 0.0412)
      assert.ok(Number.isInteger(v.seconds) && v.seconds >= 0 && v.seconds < 30, 'whole seconds')
      assert.equal(v.readByName, 'Reader check', 'by the person who pressed Read')
      assert.deepEqual(v.reading, READING)
      assert.deepEqual(v.checklistDone, [])
      assert.equal(v.applied, null)
      assert.equal(v.appliedAt, null)
      assert.equal(v.appliedByName, null)
      assert.ok(Number.isFinite(Date.parse(v.createdAt)))
      const row = await db.sampleTechPackRead.findUniqueOrThrow({ where: { id: v.id } })
      assert.equal(row.model, MODEL)
      assert.equal(Number(row.costUsd), 0.0412)
      assert.equal(row.seconds, v.seconds)
      assert.equal(row.readById, CHECK_USER)
      assert.equal(row.readByName, 'Reader check')
      assert.equal(row.requestId, sample.id)
      assert.equal(row.attachmentId, pdf.id)
      assert.deepEqual(row.result, JSON.parse(JSON.stringify(READING)), 'the checked answer is what is kept')

      // No cost in the answer: kept as unknown, not as nothing spent.
      await readerWith(chatOk(JSON.stringify(ANSWER), { usage: { prompt_tokens: 1, completion_tokens: 1 } }))
      const free = await readOf(sample, pdf)
      assert.equal(free.status, 201, free.text)
      assert.equal(free.body.data.costUsd, null)
      assert.equal((await db.sampleTechPackRead.findUniqueOrThrow({ where: { id: free.body.data.id } })).costUsd, null)

      // The model that reads is the one the reader chose: a pin is used when it is on the list.
      await readerWith(chatOk(JSON.stringify(ANSWER)), { pinned: 'read/model-two' })
      const pinned = await readOf(sample, pdf)
      assert.equal(pinned.status, 201, pinned.text)
      assert.equal(pinned.body.data.model, 'read/model-two')
      assert.equal(chatCalls()[0].json.model, 'read/model-two')
    })

    await check('read: Read again keeps the earlier read', async () => {
      const again = await newSample('again')
      const file = await fileOn(again, 'Buyer tech pack.pdf', PDF_BYTES, 'application/pdf')
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const none = await latestOf(again, file)
      assert.equal(none.status, 200, none.text)
      assert.deepEqual(none.body, { success: true, data: null }, 'nothing read yet')

      const first = await readOf(again, file)
      assert.equal(first.status, 201, first.text)
      const second = await readOf(again, file)
      assert.equal(second.status, 201, second.text)
      assert.notEqual(first.body.data.id, second.body.data.id)
      assert.equal(await db.sampleTechPackRead.count({ where: { attachmentId: file.id } }), 2, 'Read again adds a row')
      const latest = await latestOf(again, file)
      assert.equal(latest.status, 200, latest.text)
      assert.equal(latest.body.data.id, second.body.data.id, 'the newer read opens')
      assert.deepEqual(latest.body.data, second.body.data)

      // A different file of the same request has its own reads.
      const other = await fileOn(again, 'Back view.png', Buffer.from('png bytes'), 'image/png')
      assert.equal((await latestOf(again, other)).body.data, null)
      await tidy(again)
    })

    await check('read: an old or odd stored read opens safely', async () => {
      const odd = await newSample('odd')
      const file = await fileOn(odd, 'Buyer tech pack.pdf', PDF_BYTES, 'application/pdf')
      const keep = (over) =>
        db.sampleTechPackRead.create({
          data: { requestId: odd.id, attachmentId: file.id, model: 'old/model', result: {}, seconds: 3, readById: CHECK_USER, readByName: 'Reader check', ...over },
        })
      // A stored answer is checked again on its way out; a tick list that is not a list is none.
      await keep({
        result: { styleRef: { value: 'X'.repeat(500), page: 1 }, season: { value: 'no page' }, construction: [{ area: 'Moon', seam: 'a', page: 1 }] },
        checklistDone: { not: 'a list' },
        costUsd: 0.5,
      })
      const view = (await latestOf(odd, file)).body.data
      assert.equal(view.reading.styleRef.value.length, 100, 'cut to the field again')
      assert.equal(view.reading.season, null, 'a value with no page is still dropped')
      assert.deepEqual(view.reading.construction, [], 'an area that is not ours is still dropped')
      assert.deepEqual(view.checklistDone, [])
      assert.equal(view.costUsd, 0.5)
      await keep({ checklistDone: ['colours', 7, 'sizes'], applied: { request: { buyerStyleRef: 'X' } }, appliedAt: new Date(), appliedByName: 'Reader check' })
      const filled = (await latestOf(odd, file)).body.data
      assert.deepEqual(filled.checklistDone, ['colours', 'sizes'])
      assert.deepEqual(filled.applied, { request: { buyerStyleRef: 'X' } })
      assert.equal(filled.appliedByName, 'Reader check')
      assert.ok(Number.isFinite(Date.parse(filled.appliedAt)))
      await tidy(odd)
    })

    await check('read: refusals', async () => {
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const base = await rowsOf(sample)

      // Over 20 MB: refused before the file is fetched or anything is sent.
      const big = await fileOn(sample, '21 MB scan.pdf', Buffer.alloc(21 * MB, 0x25), 'application/pdf')
      const tooBig = await turnedAway(sample, big, 400, 'FILE_TOO_BIG')
      assert.equal(tooBig.message, 'Files over 20 MB cannot be read.')

      // Not a PDF, JPG or PNG.
      const docx = await fileOn(
        sample,
        'Tech pack.docx',
        Buffer.from('docx bytes'),
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      )
      await turnedAway(sample, docx, 400, 'NOT_READABLE')
      const sheet = await fileOn(sample, 'Measurements.xlsx', Buffer.from('xlsx bytes'), 'application/octet-stream')
      await turnedAway(sample, sheet, 400, 'NOT_READABLE')

      // A file that is not on this request.
      const elsewhere = await turnedAway(sample, { id: 'no-such-file' }, 404)
      assert.equal(elsewhere.message, 'That file is no longer on this request.')
      const stranger = await newSample('stranger')
      const strangers = await fileOn(stranger, 'Other buyer.pdf', PDF_BYTES, 'application/pdf')
      const wrongRequest = await turnedAway(sample, strangers, 404)
      assert.equal(wrongRequest.message, 'That file is no longer on this request.')
      await tidy(stranger)

      // The reader switched off, or with no key.
      const off = await (async () => {
        await saveReaderConfig(companyId, { enabled: false })
        return turnedAway(sample, pdf, 409, 'READER_OFF')
      })()
      assert.equal(off.message, 'The tech pack reader is not set up. An admin adds an OpenRouter key in Settings → Assistant.')
      await saveReaderConfig(companyId, { enabled: true, apiKey: null })
      const keyless = await turnedAway(sample, pdf, 409, 'READER_OFF')
      assert.equal(keyless.message, off.message)

      assert.equal(requests.length, 0, 'none of these reached OpenRouter, not even for its list of models')
      assert.equal(await rowsOf(sample), base, 'and none kept a row')
      await db.sampleAttachment.deleteMany({ where: { id: { in: [big.id, docx.id, sheet.id] } } })
    })

    await check('read: a cancelled or binned request is refused', async () => {
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const cancelled = await newSample('cancelled')
      const cancelledFile = await fileOn(cancelled, 'Buyer tech pack.pdf', PDF_BYTES, 'application/pdf')
      const now = (await callSampling('GET', `/${cancelled.id}`)).body.data
      const done = await callSampling('POST', `/${cancelled.id}/actions`, {
        version: now.version,
        roundId: cancelled.rounds[0].id,
        action: 'CANCEL',
        data: 'Buyer withdrew the order',
      })
      assert.equal(done.status, 200, done.text)
      const refusal = await turnedAway(cancelled, cancelledFile, 409, 'SAMPLE_RULE')
      assert.equal(refusal.message, 'This request is cancelled.')

      const binned = await newSample('binned')
      const binnedFile = await fileOn(binned, 'Buyer tech pack.pdf', PDF_BYTES, 'application/pdf')
      assert.equal((await callSampling('DELETE', `/${binned.id}`)).status, 200)
      const gone = await turnedAway(binned, binnedFile, 404, 'SAMPLE_BINNED')
      assert.equal(gone.message, `${binned.number} is in the recycle bin.`)

      assert.equal(requests.length, 0, 'nothing reached OpenRouter')
      assert.equal((await callSampling('DELETE', `/${binned.id}?permanent=1`)).status, 200)
      assert.equal((await callSampling('DELETE', `/${cancelled.id}`)).status, 200)
      assert.equal((await callSampling('DELETE', `/${cancelled.id}?permanent=1`)).status, 200)

      // A request that is not there.
      const missing = await callSampling('POST', `/no-such-request/attachments/${pdf.id}/reads`)
      assert.equal(missing.status, 404, missing.text)
    })

    await check('read: provider errors become sentences', async () => {
      const upstream = `Insufficient credits for key ${READ_KEY}: raw upstream text`
      const sentence = async (status, expected) => {
        await readerWith(chatFails(status, upstream))
        const body = await turnedAway(sample, pdf, 502)
        assert.equal(body.message, `${expected} (model: ${MODEL})`, String(status))
        assert.equal(chatCalls().length, 1, `one press is one call, never retried (${status})`)
        assert.ok(!body.message.includes('raw upstream text'), `nothing OpenRouter said is passed on (${status})`)
      }
      await sentence(402, 'The OpenRouter key is out of credit.')
      await sentence(403, 'OpenRouter is limiting requests. Try again in a minute.')
      await sentence(429, 'OpenRouter is limiting requests. Try again in a minute.')
      await sentence(401, 'OpenRouter did not accept the key. An admin can replace it in Settings → Assistant.')
      await sentence(500, 'OpenRouter answered with an error (500). Try Read again in a minute.')
      await sentence(422, 'OpenRouter refused the request (error 422). Try Read again, or pin another model.')

      // The model's own provider says no endpoint is left once data collection is refused.
      const noProvider = `No provider of ${MODEL} promises not to keep the file, so it was not sent. Pin another model in Settings → Assistant.`
      await readerWith(chatFails(404, 'No endpoints found matching your data policy'))
      assert.equal((await turnedAway(sample, pdf, 502)).message, noProvider)
      assert.equal(chatCalls().length, 1, 'no second try with data collection allowed')
      assert.equal(chatCalls()[0].json.provider.data_collection, 'deny')
      await readerWith(chatFails(400, 'Bad request. Your data policy says no.'))
      assert.equal((await turnedAway(sample, pdf, 502)).message, noProvider)
      // Whatever the status: it is the words about the data policy that say so.
      await readerWith(chatFails(503, 'No endpoints found matching your data policy'))
      assert.equal((await turnedAway(sample, pdf, 502)).message, noProvider)
      assert.equal(chatCalls().length, 1, 'a 503 is not tried again either')
      await readerWith(chatFails(404, 'No allowed providers: your privacy settings exclude all of them'))
      assert.equal((await turnedAway(sample, pdf, 502)).message, noProvider)
      // A 404 that says nothing about endpoints or a data policy is a model OpenRouter does not know.
      await readerWith(chatFails(404, 'Model not found'))
      assert.equal((await turnedAway(sample, pdf, 502)).message, `OpenRouter does not know ${MODEL}. Pin another model in Settings → Assistant.`)

      // The line is dropped before an answer.
      await readerWith((seen, res) => res.destroy())
      assert.equal((await turnedAway(sample, pdf, 502)).message, `Could not reach OpenRouter. Try Read again in a minute. (model: ${MODEL})`)
      assert.equal(chatCalls().length, 1)

      // Nothing back in time: 300 ms here, 150 s on a real server.
      await readerWith((seen, res) => setTimeout(() => !res.destroyed && sendJson(res, 200, {}), 1000))
      const slow = await turnedAway(sample, pdf, 504, 'READ_TIMEOUT')
      assert.equal(slow.message, `The model took longer than 2 minutes and was stopped. (model: ${MODEL})`)
      assert.equal(chatCalls().length, 1, 'a timeout is not tried again either')
    })

    await check('read: a parameter refusal is not called a privacy refusal', async () => {
      // With require_parameters on, OpenRouter also refuses when no provider takes strict JSON or a PDF as sent.
      // That says nothing about privacy, and must not be reported as if it did.
      const noCapable = `No provider of ${MODEL} can read this file with the settings the reader needs. Pin another model in Settings → Assistant.`
      const privacy = `No provider of ${MODEL} promises not to keep the file, so it was not sent. Pin another model in Settings → Assistant.`
      for (const [status, message] of [
        [404, 'No endpoints found that support the requested parameters'],
        [400, 'Provider routing: no endpoints available for this request'],
        [503, 'No available provider supports response_format json_schema'],
        [404, 'No provider found for this model with these parameters'],
      ]) {
        await readerWith(chatFails(status, message))
        const body = await turnedAway(sample, pdf, 502, 'READ_NO_CAPABLE_PROVIDER')
        assert.equal(body.message, noCapable, `${status} ${message}`)
        assert.notEqual(body.message, privacy)
        assert.equal(chatCalls().length, 1, 'never tried again, with data collection allowed or otherwise')
        assert.equal(chatCalls()[0].json.provider.data_collection, 'deny')
      }
      // The same refusal worded about the data policy is the privacy one, at any status.
      for (const status of [404, 400, 503]) {
        await readerWith(chatFails(status, 'No endpoints found matching your data policy'))
        const body = await turnedAway(sample, pdf, 502, 'READ_NO_PROVIDER')
        assert.equal(body.message, privacy, String(status))
        assert.equal(chatCalls().length, 1)
      }
      // A 503 that is only an outage stays an outage.
      await readerWith(chatFails(503, 'Service unavailable'))
      assert.match((await turnedAway(sample, pdf, 502, 'READ_PROVIDER_ERROR')).message, /^OpenRouter answered with an error \(503\)/)
    })

    const SERVER_SENTENCE = `The read failed on the server. It has been logged; tell the admin if it happens again. (model: ${MODEL})`
    await check('read: an unexpected failure is not "try again"', async () => {
      // Not OpenRouter's doing: the SDK call itself blows up with a plain TypeError, as an invalid-header error
      // does, and that kind quotes the Authorization value, key and all.
      const { Completions } = require('openai/resources/chat/completions/completions')
      const was = Completions.prototype.create
      const lines = []
      const wasLog = logger.error
      logger.error = (line) => lines.push(String(line))
      Completions.prototype.create = function () {
        throw new TypeError(`Bearer ${READ_KEY} is an invalid header value`)
      }
      try {
        await readerWith(chatOk(JSON.stringify(ANSWER)))
        const body = await turnedAway(sample, pdf, 500, 'READ_SERVER_ERROR')
        assert.equal(body.message, SERVER_SENTENCE, 'our own sentence, never the error\'s own words')
        assert.notEqual(body.code, 'READ_FAILED')
        assert.ok(!/Try Read again|invalid header/.test(body.message))
        assert.equal(chatCalls().length, 0)
        assert.equal(lines.length, 1, 'one line, for whoever has to fix it')
        assert.ok(lines[0].includes('[key]'), lines[0])
        assert.ok(!lines[0].includes(READ_KEY), 'the key is not in the log')
        assert.ok(lines[0].includes(`model=${MODEL}`) && lines[0].includes('error=TypeError'), lines[0])
        assert.ok(lines[0].includes('stack=') && lines[0].includes('read.ts'), 'where it broke, from the stack: ' + lines[0].slice(0, 300))
        assert.ok(!lines[0].includes('Bearer sk-'), 'not even as the start of the header')
      } finally {
        Completions.prototype.create = was
        logger.error = wasLog
      }
      // A plain failure while fetching the file is no different.
      const storage = require('../apps/api/src/lib/storage.ts')
      const wasRead = storage.readObjectBytes
      storage.readObjectBytes = async () => {
        throw new Error('disk exploded')
      }
      try {
        await readerWith(chatOk(JSON.stringify(ANSWER)))
        const body = await turnedAway(sample, pdf, 500)
        assert.equal(body.message, 'disk exploded')
        assert.equal(chatCalls().length, 0)
      } finally {
        storage.readObjectBytes = wasRead
      }
    })

    await check('read: a garbled answer body is a server error, not a leak', async () => {
      const lines = []
      const wasLog = logger.error
      logger.error = (line) => lines.push(String(line))
      try {
        // A 200 that says it is JSON and is not: here it is the key itself, as a proxy that echoes headers would send it.
        // The parser's SyntaxError quotes the start of the body, and the SDK does not wrap it as one of its own errors.
        // V8 quotes only about ten characters of a long body, so a whole-key match cannot take that piece out: it is
        // never logged. A key this long is what makes the check see it (a short one is quoted whole and replaced).
        const LONG_KEY = 'sk-or-v1-' + 'longkeyabcdefghijklmnopqrstuvwxyz0123456789'.repeat(2)
        assert.ok(LONG_KEY.length >= 60)
        await readerWith((seen, res) => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(LONG_KEY)
        }, { apiKey: LONG_KEY })
        const body = await turnedAway(sample, pdf, 500, 'READ_SERVER_ERROR')
        assert.equal(body.message, SERVER_SENTENCE)
        assert.equal(chatCalls().length, 1, 'not tried again')
        assert.equal(lines.length, 1, lines.join('\n'))
        assert.ok(lines[0].includes('error=SyntaxError'), lines[0])
        // V8 quotes the first ten characters of the body, so those are what a log that kept the message would leak.
        assert.ok(!lines[0].includes(LONG_KEY.slice(0, 20)) && !lines[0].includes(LONG_KEY.slice(0, 10)), 'no part of the key is in the log: ' + lines[0])
        assert.ok(!lines[0].includes('message=') && !lines[0].includes('stack='), 'the class alone is logged: ' + lines[0])

        // A body that is not JSON at all comes back as text, and is only an answer that cannot be used.
        lines.length = 0
        await readerWith((seen, res) => {
          res.writeHead(200, { 'content-type': 'text/plain' })
          res.end('Gateway says hello ' + READ_KEY)
        })
        const text = await turnedAway(sample, pdf, 502, 'READ_UNUSABLE')
        assert.equal(text.message, `The model's answer could not be used. Try Read again, or pin another model. (model: ${MODEL})`)
        assert.ok(!lines.join('').includes(READ_KEY))
      } finally {
        logger.error = wasLog
      }
    })

    await check('read: the log line takes the key out before it cuts anything short', async () => {
      const { logFailedRead } = require('../apps/api/src/services/techPackReader/read.ts')
      const lines = []
      const wasLog = logger.error
      logger.error = (line) => lines.push(String(line))
      try {
        // The key sits across the 500th character of the message, where a cut made first would leave part of it.
        logFailedRead(new TypeError('x'.repeat(490) + READ_KEY + ' trailing'), MODEL, READ_KEY)
        assert.equal(lines.length, 1)
        assert.ok(lines[0].includes('[key]'))
        assert.ok(!lines[0].includes(READ_KEY.slice(0, 8)), 'no part of the key is left: ' + lines[0].slice(0, 120))

        // A key with a space in it is also taken out in the pieces it can be quoted in (6 characters or more).
        lines.length = 0
        logFailedRead(new Error('refused abc def-ghijkl mnopqrs and again mnopqrs'), MODEL, 'abc def-ghijkl mnopqrs')
        assert.ok(!lines[0].includes('def-ghijkl') && !lines[0].includes('mnopqrs'), lines[0])
        assert.ok(lines[0].includes('[key]'))
        // Not an Error at all, and no key given: still one line.
        lines.length = 0
        logFailedRead('plain text thrown', MODEL, '')
        assert.equal(lines.length, 1)
        assert.ok(lines[0].includes('message=plain text thrown'))
      } finally {
        logger.error = wasLog
      }
    })

    await check('read: a failed read is logged without the key', async () => {
      const lines = []
      const wasLog = logger.error
      logger.error = (line) => lines.push(String(line))
      try {
        // OpenRouter's message echoes the key; its body also carries more than the message.
        await readerWith((seen, res) =>
          sendJson(res, 402, { error: { message: `Insufficient credits for key ${READ_KEY}`, code: 402, metadata: { raw: 'BODY-ONLY-MARKER' } } }),
        )
        const body = await turnedAway(sample, pdf, 502, 'READ_NO_CREDIT')
        assert.equal(lines.length, 1, 'one line for one failed read')
        const line = lines[0]
        assert.ok(line.includes(`model=${MODEL}`), line)
        assert.ok(line.includes('status=402'), line)
        assert.ok(line.includes('error=APIError'), line)
        assert.ok(line.includes('code=402'), line)
        assert.ok(line.includes('Insufficient credits for key [key]'), 'what OpenRouter said, with the key taken out: ' + line)
        assert.ok(!line.includes(READ_KEY), 'the key is not in the log')
        assert.ok(!line.includes('BODY-ONLY-MARKER'), 'nor is the rest of OpenRouter\'s body')
        assert.ok(!line.includes('base64') && !line.includes(PDF_BYTES.toString('base64')), 'nor the file or the request')
        assert.ok(!body.message.includes('Insufficient'), 'and the screen still gets only our sentence')

        // A dropped line names its class and says nothing more than the SDK knows.
        lines.length = 0
        await readerWith((seen, res) => res.destroy())
        await turnedAway(sample, pdf, 502, 'READ_UNREACHABLE')
        assert.equal(lines.length, 1)
        assert.ok(lines[0].includes('status=none') && lines[0].includes('error=APIConnectionError'), lines[0])
        assert.ok(!lines[0].includes(READ_KEY))

        // A refusal that never reached OpenRouter has nothing of OpenRouter's to log.
        lines.length = 0
        await readerWith(chatOk(JSON.stringify(ANSWER)))
        await saveReaderConfig(companyId, { enabled: false })
        await turnedAway(sample, pdf, 409, 'READER_OFF')
        assert.deepEqual(lines, [])
      } finally {
        logger.error = wasLog
      }
    })

    await check('read: cut-off and unusable answers', async () => {
      const cutOff = `The model's answer was cut off. Try Read again, or pin another model. (model: ${MODEL})`
      const unusable = `The model's answer could not be used. Try Read again, or pin another model. (model: ${MODEL})`

      // Review Focus 1: a long scan whose answer ran out of room. Nothing is kept or filled.
      await readerWith(chatOk(JSON.stringify(ANSWER).slice(0, 200), { choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: JSON.stringify(ANSWER).slice(0, 200) } }] }))
      assert.equal((await turnedAway(sample, pdf, 502, 'READ_CUT_OFF')).message, cutOff)
      // Even a whole answer is not trusted when the model says it was stopped short.
      await readerWith(chatOk(JSON.stringify(ANSWER), { choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: JSON.stringify(ANSWER) } }] }))
      assert.equal((await turnedAway(sample, pdf, 502, 'READ_CUT_OFF')).message, cutOff)

      // Review Focus 2: prose with no JSON in it, or nothing at all.
      for (const content of ['Sorry, I cannot.', '', null, '[1, 2, 3]', '{"styleRef": ']) {
        await readerWith(chatOk(content))
        assert.equal((await turnedAway(sample, pdf, 502, 'READ_UNUSABLE')).message, unusable, JSON.stringify(content))
      }
      await readerWith((seen, res) => sendJson(res, 200, { id: 'gen-check', choices: [] }))
      assert.equal((await turnedAway(sample, pdf, 502, 'READ_UNUSABLE')).message, unusable, 'no choice at all')
      await readerWith((seen, res) => sendJson(res, 200, { error: { message: 'Provider returned error', code: 502 } }))
      assert.equal((await turnedAway(sample, pdf, 502, 'READ_UNUSABLE')).message, unusable, 'an error inside a 200')

      // A model that ignored the schema: an object with none of its keys, such as the whole answer under a name of its own.
      // It is paid for and not used, and not unwrapped: turnedAway shows that no row was kept for it.
      for (const content of [JSON.stringify({ tech_pack: ANSWER }), '```json\n' + JSON.stringify({ result: ANSWER }) + '\n```', '{}', '{"style_ref": "VH-FT26A", "pages": 5}']) {
        await readerWith(chatOk(content))
        assert.equal((await turnedAway(sample, pdf, 502, 'READ_UNUSABLE')).message, unusable, content.slice(0, 40))
      }

      // A provider that ignores strict mode: fences, or a sentence around the JSON, are stripped.
      const fenced = '```json\n' + JSON.stringify(ANSWER, null, 2) + '\n```'
      const wrapped = 'Here is the tech pack you asked for:\n' + JSON.stringify(ANSWER) + '\nLet me know if you need more.'
      for (const content of [fenced, wrapped]) {
        await readerWith(chatOk(content))
        const before = await rowsOf(sample)
        const r = await readOf(sample, pdf)
        assert.equal(r.status, 201, r.text)
        assert.deepEqual(r.body.data.reading, READING)
        assert.equal(await rowsOf(sample), before + 1, 'the fenced answer is kept')
      }

      // An answer that is JSON but is not as asked is kept as far as it can be used, never as it came.
      await readerWith(chatOk(JSON.stringify({ styleRef: { value: '<script>alert(1)</script>', page: 1 }, season: { value: 'SS27' }, construction: 'nope' })))
      const partial = await readOf(sample, pdf)
      assert.equal(partial.status, 201, partial.text)
      assert.equal(partial.body.data.reading.styleRef.value, '<script>alert(1)</script>', 'markup is kept as text, for the screen to show as text')
      assert.equal(partial.body.data.reading.season, null, 'a value with no page is dropped')
      assert.deepEqual(partial.body.data.reading.construction, [])
    })

    await check('read: needs sampling edit', async () => {
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const before = await rowsOf(sample)
      const refused = await readOf(sample, pdf, 'sampling:view')
      assert.equal(refused.status, 403, refused.text)
      assert.equal(requests.length, 0, 'a refused person starts nothing at OpenRouter')
      assert.equal(await rowsOf(sample), before)
      // Looking at the kept read is for anyone who may view the sample.
      const seen = await latestOf(sample, pdf, 'sampling:view')
      assert.equal(seen.status, 200, seen.text)
      assert.equal(seen.body.success, true)
      assert.ok(seen.body.data && seen.body.data.attachmentId === pdf.id, 'the newest read of the file')
      assert.equal(requests.length, 0, 'looking costs nothing')
      // And no view right at all is no look.
      assert.equal((await latestOf(sample, pdf, 'purchase:view')).status, 403)
      // The edit right opens Read.
      const ok = await readOf(sample, pdf, 'sampling:view,sampling:edit')
      assert.equal(ok.status, 201, ok.text)
    })

    await check('read: a file gone from storage is said so, and nothing is sent', async () => {
      const lost = await newSample('lost')
      const file = await fileOn(lost, 'Buyer tech pack.pdf', PDF_BYTES, 'application/pdf')
      const { removeObject } = require('../apps/api/src/lib/storage.ts')
      await removeObject(file.storagePath)
      await readerWith(chatOk(JSON.stringify(ANSWER)))
      const body = await turnedAway(lost, file, 404, 'FILE_NOT_FOUND')
      assert.equal(body.message, 'That file is no longer in storage.')
      assert.equal(chatCalls().length, 0)
      await tidy(lost)
    })

    await check('storage: the bucket file is fetched with the service key', async () => {
      const { readObjectBytes } = require('../apps/api/src/lib/storage.ts')
      const was = { driver: process.env.STORAGE_DRIVER, url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
      process.env.STORAGE_DRIVER = ''
      process.env.SUPABASE_URL = `http://127.0.0.1:${stub.address().port}/`
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key-check'
      resetStub()
      try {
        stubReplies((seen, res) => {
          res.writeHead(200, { 'content-type': 'application/pdf' })
          res.end(PDF_BYTES)
        })
        const got = await readObjectBytes('sample-files/req1/ab12cd34-a#b?c.pdf')
        assert.deepEqual(got.bytes, PDF_BYTES)
        assert.equal(got.mimeType, 'application/pdf')
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'GET')
        assert.equal(requests[0].path, '/storage/v1/object/ld-erp-documents/sample-files/req1/ab12cd34-a%23b%3Fc.pdf', 'each part of the path is encoded')
        assert.equal(requests[0].headers.authorization, 'Bearer service-key-check')
        assert.equal(requests[0].headers.apikey, 'service-key-check')

        // A file the bucket does not have is a storage error, not a crash and not an empty file.
        stubReplies((seen, res) => sendJson(res, 404, { message: 'Object not found' }))
        await assert.rejects(readObjectBytes('sample-files/req1/missing.pdf'), (e) => {
          assert.equal(e.name, 'AppError')
          assert.equal(e.code, 'STORAGE_FAILED')
          return true
        })
      } finally {
        for (const [name, value] of [['STORAGE_DRIVER', was.driver], ['SUPABASE_URL', was.url], ['SUPABASE_SERVICE_ROLE_KEY', was.key]]) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      }
    })

    await check('read: the key is in nothing that was kept', async () => {
      const kept = JSON.stringify(await db.sampleTechPackRead.findMany({ where: { requestId: sample.id } }))
      assert.ok(kept.length > 2 && !kept.includes(READ_KEY))
    })

    // ---- Fill: the ticked values go to the request, the specification and the tech pack form, all or nothing ----
    // The model is not asked here: a read is stored directly, as Read leaves it, and Fill works from the stored row.
    const { emptyTechPackContent } = require('../packages/shared/src/techPack.ts')
    const { normaliseSpec, startingConstruction } = require('../packages/shared/src/sampling.ts')
    const { Prisma } = require('@prisma/client')
    const pv = (value, page = 1) => ({ value, page })
    // The Vhagar tech pack, as the design's sketch has it: 11 values start ticked on a fresh sample.
    const VHAGAR_DESCRIPTION = 'Oversized drop-shoulder crew neck T-shirt in plain knit, with a front slogan and a back clock graphic.'
    const VHAGAR_RAW = {
      styleRef: pv('VH-FT26A'),
      season: null,
      garmentCategory: pv('Oversized T-shirt'),
      description: pv(VHAGAR_DESCRIPTION),
      construction: [
        { area: 'Collar', seam: '1x1 rib', finish: '', notes: 'round neck', spi: null, page: 2 },
        { area: 'Sleeve', seam: '', finish: 'flat-lock end finish', notes: '', spi: null, page: 2 },
        { area: 'Hem', seam: '', finish: 'flat-lock', notes: 'straight', spi: null, page: 2 },
        { area: 'Other', seam: '', finish: '', notes: 'drop shoulder, oversized', spi: null, page: 2 },
      ],
      washAndFinish: pv('Silicon / softener wash', 5),
      artwork: [
        { placement: 'Front', technique: 'PRINT', colours: 'Black 4C', widthCm: 20, heightCm: 12, notes: 'slogan', page: 3 },
        { placement: 'Back', technique: 'PRINT', colours: 'Blue 072C', widthCm: null, heightCm: null, notes: 'clock graphic, glow effect', page: 3 },
      ],
      labels: {},
      qualityNotes: pv('Take paper print approval.', 5),
      specialInstructions: pv('Refer to the PSD file.', 5),
      masters: {
        colours: [pv('Black 4C'), pv('Blue 072C', 3)],
        sizes: [],
        measurements: [],
        materials: [pv('plain knit', 5), pv('DTM black and blue thread', 5)],
        buyerName: null,
        brandName: pv('Vhagar'),
      },
      flags: [{ text: 'No measurement sheet', pages: [] }],
    }
    const VHAGAR = checkReading(VHAGAR_RAW)
    assert.equal(VHAGAR.construction.length, 4, 'the Vhagar answer is one the check accepts')
    const BUYER_FILE = 'Buyer tech pack.pdf'
    const FROZEN_TEXT = 'This request has a production handover. Its details are now frozen.'
    const FILLED_TWICE = 'This read was already filled. Read again to fill once more.'
    const FILE_GONE = 'That file is no longer on this request.'
    const STALE_TEXT = 'This sample changed in another window. Refresh it before saving.'

    /** A fresh sample with the buyer's file and a kept read of it. */
    const readSample = async (label, reading = VHAGAR) => {
      const s = await newSample('fill ' + label)
      const file = await fileOn(s, BUYER_FILE, PDF_BYTES, 'application/pdf')
      const kept = await db.sampleTechPackRead.create({
        data: { requestId: s.id, attachmentId: file.id, model: 'acme/reader', result: reading, seconds: 12, readById: CHECK_USER, readByName: 'Reader check' },
      })
      return { s, file, kept }
    }
    const readPath = (s, kept, what) => `/${s.id}/tech-pack-reads/${kept.id}/${what}`
    const planOf = (s, kept, start = null, perms) => callSampling('POST', readPath(s, kept, 'plan'), { techPackStart: start }, perms)
    const fillOf = (s, kept, body, perms) => callSampling('POST', readPath(s, kept, 'fill'), body, perms)
    const tickOf = (plan) => plan.body.data.rows.filter((r) => r.ticked).map((r) => r.key)
    const versionOf = async (s) => (await db.sampleRequest.findUniqueOrThrow({ where: { id: s.id }, select: { version: true } })).version
    const doAct = async (s, action, data, roundId = s.rounds[0].id) =>
      callSampling('POST', `/${s.id}/actions`, { version: await versionOf(s), roundId, action, data })
    /** Everything Fill can touch, as the database holds it: the request, its rounds, the tech pack draft, the read and the activity. */
    const held = async (s, kept) => {
      const [request, rounds, draft, read, events] = await Promise.all([
        db.sampleRequest.findUniqueOrThrow({ where: { id: s.id } }),
        db.sampleRound.findMany({ where: { requestId: s.id }, orderBy: { revision: 'asc' } }),
        db.sampleTechPack.findUnique({ where: { requestId_version: { requestId: s.id, version: 0 } } }),
        db.sampleTechPackRead.findUnique({ where: { id: kept.id } }),
        db.sampleEvent.findMany({ where: { requestId: s.id }, orderBy: { version: 'asc' } }),
      ])
      return JSON.parse(JSON.stringify({ request, rounds, draft, read, events }))
    }
    /** A Fill that is turned away: its status, code and sentence, and nothing written anywhere. */
    const refusedFill = async (s, kept, body, status, code, sentence, perms) => {
      const before = await held(s, kept)
      const r = await fillOf(s, kept, body, perms)
      assert.equal(r.status, status, r.text)
      if (code) assert.equal(r.body.code, code, r.text)
      if (sentence) assert.ok(String(r.body.message).includes(sentence), r.text)
      assert.deepEqual(await held(s, kept), before, 'nothing is written')
      return r.body
    }
    const fresh = (s) => ({ version: s.version, techPackBase: null, techPackStart: emptyTechPackContent() })

    let filled // the sample, file and read of the first Fill, which later checks go back to
    await check('fill: writes request, specification and tech pack in one go', async () => {
      filled = await readSample('main')
      const { s, file, kept } = filled
      const plan = await planOf(s, kept)
      assert.equal(plan.status, 200, plan.text)
      assert.equal(plan.body.success, true)
      assert.equal(plan.body.data.frozen, null)
      const ticked = tickOf(plan)
      assert.equal(ticked.length, 11, 'the Vhagar sketch starts with 11 ticks')
      // The garment is not an exact Garment Type, so it is on the checklist and never written.
      assert.ok(plan.body.data.checklist.some((c) => c.key === 'masters.garmentType'))

      const version = await versionOf(s)
      const done = await fillOf(s, kept, { version, ticked, techPackBase: null, techPackStart: emptyTechPackContent() })
      assert.equal(done.status, 200, done.text)
      assert.equal(done.body.success, true)
      const { request, read } = done.body.data
      // The request, then the specification: two actions on the sample, two events.
      assert.equal(request.version, version + 2)
      assert.equal(request.buyerStyleRef, 'VH-FT26A')
      assert.ok(request.brief.startsWith('Reading check.'), 'the brief is added to, never replaced')
      assert.ok(request.brief.endsWith(VHAGAR_DESCRIPTION), 'the brief ends with the description')
      assert.equal(read.id, kept.id)
      assert.ok(read.appliedAt, 'the read says it was filled')
      assert.equal(read.appliedByName, 'Reader check')
      assert.equal(read.applied.length, ticked.length)
      assert.deepEqual(read.applied.map((a) => a.key).sort(), [...ticked].sort())

      // As the database holds it.
      const row = await db.sampleRequest.findUniqueOrThrow({ where: { id: s.id } })
      assert.equal(row.buyerStyleRef, 'VH-FT26A')
      assert.ok(row.brief.endsWith(VHAGAR_DESCRIPTION))
      assert.equal(row.version, version + 2)
      const round = await db.sampleRound.findFirstOrThrow({ where: { requestId: s.id } })
      const spec = normaliseSpec(round.specification)
      const rows = spec.constructionRows
      assert.equal(rows.length, 7, 'Hem and Other were added; no row was removed')
      assert.deepEqual(rows.slice(0, 5).map((r) => r.area), startingConstruction().map((r) => r.area), 'the starting rows keep their places')
      assert.deepEqual(rows[0], { area: 'Collar', seam: '1x1 rib', spi: null, finish: '', notes: 'round neck' }, 'Collar is filled in place')
      assert.equal(rows[1].finish, 'flat-lock end finish', 'Sleeve is filled in place')
      assert.deepEqual(rows.slice(2, 5), startingConstruction().slice(2), 'Cuff, Placket and Pocket are left alone')
      assert.deepEqual(rows.slice(5).map((r) => [r.area, r.finish, r.notes]), [['Hem', 'flat-lock', 'straight'], ['Other', '', 'drop shoulder, oversized']])
      assert.equal(spec.construction, 'Silicon / softener wash')
      const draft = await db.sampleTechPack.findUniqueOrThrow({ where: { requestId_version: { requestId: s.id, version: 0 } } })
      assert.equal(draft.roundId, round.id)
      assert.equal(draft.content.cover.description, VHAGAR_DESCRIPTION)
      assert.equal(draft.content.artwork.length, 2)
      assert.deepEqual(draft.content.artwork.map((a) => [a.placement, a.technique]), [['Front', 'PRINT'], ['Back', 'PRINT']])
      assert.equal(draft.content.quality.notes, 'Take paper print approval.\n\nRefer to the PSD file.')
      const kept2 = await db.sampleTechPackRead.findUniqueOrThrow({ where: { id: kept.id } })
      assert.ok(kept2.appliedAt instanceof Date)
      assert.equal(kept2.applied.length, ticked.length)

      // The request's activity says it, naming the file; the specification's save is there too.
      const events = await db.sampleEvent.findMany({ where: { requestId: s.id }, orderBy: { version: 'asc' } })
      assert.deepEqual(events.slice(-2).map((e) => e.action), ['UPDATE_REQUEST', 'SAVE_DRAFT'])
      const edit = events.find((e) => e.action === 'UPDATE_REQUEST')
      assert.equal(edit.detail.data.reason, `Filled from the buyer’s tech pack ${file.fileName}`)
      assert.equal(edit.detail.data.after.buyerStyleRef, 'VH-FT26A')
      assert.equal(edit.detail.data.before.buyerStyleRef, null)

      // Audited like /actions, and once more for the read.
      const lines = await db.auditLog.findMany({ where: { entityId: s.id, module: 'sampling' } })
      assert.deepEqual(lines.filter((l) => ['UPDATE_REQUEST', 'SAVE_DRAFT'].includes(l.after?.action)).sort((a, b) => a.after.version - b.after.version).map((l) => [l.entityType, l.action, l.after.action, l.after.version]), [
        ['SampleRequest', 'UPDATE', 'UPDATE_REQUEST', version + 1],
        ['SampleRequest', 'UPDATE', 'SAVE_DRAFT', version + 2],
      ])
      const readLines = await db.auditLog.findMany({ where: { entityType: 'SampleTechPackRead', entityId: kept.id } })
      assert.equal(readLines.length, 1)
      assert.deepEqual(readLines[0].after, { appliedCount: ticked.length, attachmentId: file.id })
    })

    await check('fill: once per read', async () => {
      const { s, kept } = filled
      const r = await refusedFill(s, kept, { ...fresh({ version: await versionOf(s) }), ticked: ['request.buyerStyleRef'] }, 409, null, FILLED_TWICE)
      assert.ok(r.message.startsWith(FILLED_TWICE))
      // Said even when the sample has moved on since, so the person is told the true reason.
      await refusedFill(s, kept, { ...fresh({ version: 0 }), ticked: ['request.buyerStyleRef'] }, 409, null, FILLED_TWICE)
    })

    await check('fill: all or nothing', async () => {
      const { s, kept } = await readSample('all or nothing')
      // Another window saved the tech pack form after this one opened it.
      const saved = await callSampling('PUT', `/${s.id}/tech-packs/draft`, { roundId: s.rounds[0].id, content: emptyTechPackContent(), base: null })
      assert.equal(saved.status, 200, saved.text)
      const plan = await planOf(s, kept)
      assert.equal(plan.status, 200, plan.text)
      const ticked = tickOf(plan)
      assert.equal(ticked.length, 11)
      const version = await versionOf(s)
      const before = await held(s, kept)
      assert.equal(before.request.buyerStyleRef, null)
      assert.equal(before.read.appliedAt, null)

      // The request and the specification are written first; the tech pack refuses; none of it stays.
      await refusedFill(s, kept, { version, ticked, techPackBase: null, techPackStart: null }, 409, 'STALE_TECH_PACK', 'changed in another window')
      const after = await held(s, kept)
      assert.equal(after.request.buyerStyleRef, null)
      assert.equal(after.request.version, version, 'the request version has not moved')
      assert.deepEqual(after.rounds, before.rounds, 'the round is as it was')
      assert.equal(after.read.appliedAt, null)
      assert.equal(after.read.applied, null)
      assert.equal(after.events.length, before.events.length)

      // The same press with the right time goes through, so the refusal was the stale time and nothing else;
      // the draft that exists is used, so the start content sent is ignored.
      const good = await fillOf(s, kept, { version, ticked, techPackBase: saved.body.data.draft.updatedAt, techPackStart: null }, 'sampling:view,sampling:edit')
      assert.equal(good.status, 200, good.text)
      assert.equal(good.body.data.request.buyerStyleRef, 'VH-FT26A')
      const draft = await db.sampleTechPack.findUniqueOrThrow({ where: { requestId_version: { requestId: s.id, version: 0 } } })
      assert.equal(draft.content.artwork.length, 2)
      assert.notEqual(draft.updatedAt.toISOString(), saved.body.data.draft.updatedAt)
      await tidy(s)
    })

    await check('fill: stale sample refused', async () => {
      const { s, kept } = await readSample('stale')
      const plan = await planOf(s, kept)
      const ticked = tickOf(plan)
      const seen = await versionOf(s)
      // Another window saves the request while the review window is open.
      const other = await doAct(s, 'UPDATE_REQUEST', {
        title: s.title, customerId: s.customerId, brandId: s.brandId, buyerRef: 'ZZ-TPR', owner: s.owner,
        brief: 'Changed in another window.', requiredAt: null, reason: 'Another window',
      })
      assert.equal(other.status, 200, other.text)
      const body = await refusedFill(s, kept, { version: seen, ticked, techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'STALE_SAMPLE', STALE_TEXT)
      assert.equal(body.message, STALE_TEXT)
      // Even a Fill that would write only the tech pack form has no right to act on a sample that moved.
      const packOnly = ticked.filter((k) => k.startsWith('pack.'))
      assert.ok(packOnly.length > 0)
      await refusedFill(s, kept, { version: seen, ticked: packOnly, techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'STALE_SAMPLE', STALE_TEXT)
      assert.equal(await db.sampleTechPack.count({ where: { requestId: s.id } }), 0, 'no draft was started')
      // With the version it has now it goes through.
      const now = await fillOf(s, kept, { version: await versionOf(s), ticked, techPackBase: null, techPackStart: emptyTechPackContent() })
      assert.equal(now.status, 200, now.text)
      await tidy(s)
    })

    await check('fill: file removed meanwhile', async () => {
      const { s, file, kept } = await readSample('file removed')
      const plan = await planOf(s, kept)
      const ticked = tickOf(plan)
      const seen = await versionOf(s)
      // The file is removed while the review window is open; its reads go with it.
      const gone = await doAct(s, 'DETACH', { attachmentId: file.id, reason: 'Wrong file' })
      assert.equal(gone.status, 200, gone.text)
      assert.equal(await db.sampleTechPackRead.count({ where: { requestId: s.id } }), 0)
      const before = JSON.stringify(await db.sampleRequest.findUniqueOrThrow({ where: { id: s.id } }))
      const r = await fillOf(s, kept, { version: seen, ticked, techPackBase: null, techPackStart: emptyTechPackContent() })
      assert.equal(r.status, 404, r.text)
      assert.equal(r.body.message, FILE_GONE)
      // Nothing was written, and the sample is as the removal left it.
      assert.equal(JSON.stringify(await db.sampleRequest.findUniqueOrThrow({ where: { id: s.id } })), before)
      assert.equal((await db.sampleRequest.findUniqueOrThrow({ where: { id: s.id } })).buyerStyleRef, null)
      assert.equal(await db.sampleTechPack.count({ where: { requestId: s.id } }), 0)
      // The plan and the ticks say the same.
      const again = await planOf(s, kept)
      assert.equal(again.status, 404, again.text)
      assert.equal(again.body.message, FILE_GONE)
      const tick = await callSampling('PUT', readPath(s, kept, 'checklist'), { done: [] })
      assert.equal(tick.status, 404, tick.text)
      assert.equal(tick.body.message, FILE_GONE)
      await tidy(s)
    })

    await check('fill: a read of another request is not found', async () => {
      const { kept } = filled
      const other = await readSample('other request')
      const r = await callSampling('POST', `/${other.s.id}/tech-pack-reads/${kept.id}/plan`, { techPackStart: null })
      assert.equal(r.status, 404, r.text)
      const before = await held(other.s, other.kept)
      const f = await fillOf(other.s, { id: kept.id }, { version: other.s.version, ticked: ['request.buyerStyleRef'], techPackBase: null, techPackStart: emptyTechPackContent() })
      assert.equal(f.status, 404, f.text)
      assert.deepEqual(await held(other.s, other.kept), before)
      await tidy(other.s)
    })

    await check('fill: style-owned fields', async () => {
      const reading = checkReading({ ...VHAGAR_RAW, season: pv('SS27'), garmentCategory: pv('Shirt') })
      const { s, kept } = await readSample('style', reading)
      // The request has its style: the style holds the season and garment type.
      await db.sampleRequest.update({ where: { id: s.id }, data: { styleId: 'sample-style' } })
      const plan = await planOf(s, kept)
      assert.equal(plan.status, 200, plan.text)
      const row = (k) => plan.body.data.rows.find((r) => r.key === k)
      for (const key of ['request.season', 'request.garmentCategory']) {
        assert.equal(row(key).ticked, false)
        assert.equal(row(key).blocked, 'From style EX-SH-2601. Change them with Edit style.')
      }
      assert.equal(row('request.buyerStyleRef').blocked, null)
      const version = await versionOf(s)
      for (const key of ['request.season', 'request.garmentCategory']) {
        const body = await refusedFill(s, kept, { version, ticked: ['request.buyerStyleRef', key], techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'FILL_REFUSED', key)
        assert.ok(body.message.includes('From style EX-SH-2601. Change them with Edit style.'), body.message)
      }
      // The rest of the same Fill is not stopped: the request is not changed on those two fields.
      const ok = await fillOf(s, kept, { version, ticked: tickOf(plan), techPackBase: null, techPackStart: emptyTechPackContent() })
      assert.equal(ok.status, 200, ok.text)
      const now = await db.sampleRequest.findUniqueOrThrow({ where: { id: s.id } })
      assert.equal(now.buyerStyleRef, 'VH-FT26A')
      assert.equal(now.season, null)
      assert.equal(now.garmentCategory, null)
      await db.sampleRequest.update({ where: { id: s.id }, data: { styleId: null } })
      await tidy(s)
    })

    await check('fill: released round', async () => {
      const { s, kept } = await readSample('released')
      const plan = await planOf(s, kept)
      const version = await versionOf(s)
      // A released round is frozen: its state is set directly, as a release would leave it.
      const round = await db.sampleRound.findFirstOrThrow({ where: { requestId: s.id } })
      await db.sampleRound.update({ where: { id: round.id }, data: { state: 'RELEASED' } })
      try {
        const blocked = await planOf(s, kept)
        const row0 = blocked.body.data.rows.find((r) => r.key === 'spec.row.0')
        assert.equal(row0.blocked, 'Round R1 is released. Make a new round to change it.')
        assert.equal(row0.ticked, false)
        const body = await refusedFill(s, kept, { version, ticked: ['request.buyerStyleRef', 'spec.row.0'], techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'FILL_REFUSED', 'spec.row.0')
        assert.ok(body.message.includes('Round R1 is released. Make a new round to change it.'), body.message)
        assert.ok(tickOf(plan).includes('spec.row.0'), 'the plan before the release had it ticked')
      } finally {
        await db.sampleRound.update({ where: { id: round.id }, data: { state: 'DRAFT' } })
      }
      await tidy(s)
    })

    await check('fill: handover, cancelled, binned', async () => {
      const ticked = ['request.buyerStyleRef', 'request.brief']
      // A production handover: set directly, as the tech pack checks do.
      const handed = await readSample('handover')
      const round = await db.sampleRound.findFirstOrThrow({ where: { requestId: handed.s.id } })
      await db.sampleRound.update({ where: { id: round.id }, data: { handover: { at: new Date().toISOString() } } })
      try {
        const plan = await planOf(handed.s, handed.kept)
        assert.equal(plan.status, 200, plan.text)
        assert.equal(plan.body.data.frozen, FROZEN_TEXT)
        assert.ok(plan.body.data.rows.every((r) => !r.ticked && r.blocked === FROZEN_TEXT))
        const v = await versionOf(handed.s)
        await refusedFill(handed.s, handed.kept, { version: v, ticked, techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'FILL_REFUSED', FROZEN_TEXT)
        const none = await refusedFill(handed.s, handed.kept, { version: v, ticked: [], techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'FILL_REFUSED', FROZEN_TEXT)
        assert.equal(none.message, FROZEN_TEXT)
      } finally {
        await db.sampleRound.update({ where: { id: round.id }, data: { handover: Prisma.JsonNull } })
      }
      await tidy(handed.s)

      const cancelled = await readSample('cancelled')
      const cv = await versionOf(cancelled.s)
      const done = await doAct(cancelled.s, 'CANCEL', 'Buyer withdrew the order')
      assert.equal(done.status, 200, done.text)
      const cplan = await planOf(cancelled.s, cancelled.kept)
      assert.equal(cplan.body.data.frozen, 'This request is cancelled.')
      const cfill = await refusedFill(cancelled.s, cancelled.kept, { version: cv + 1, ticked, techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'FILL_REFUSED', 'This request is cancelled.')
      assert.ok(cfill.message.includes('request.buyerStyleRef'))
      const ctick = await callSampling('PUT', readPath(cancelled.s, cancelled.kept, 'checklist'), { done: ['masters.colours.0'] })
      assert.equal(ctick.status, 409, ctick.text)
      assert.equal(ctick.body.message, 'This request is cancelled.')
      assert.deepEqual((await db.sampleTechPackRead.findUniqueOrThrow({ where: { id: cancelled.kept.id } })).checklistDone, [])
      await tidy(cancelled.s)

      const binned = await readSample('binned')
      assert.equal((await callSampling('DELETE', `/${binned.s.id}`)).status, 200)
      const sentence = `${binned.s.number} is in the recycle bin.`
      const bplan = await planOf(binned.s, binned.kept)
      assert.equal(bplan.status, 404, bplan.text)
      assert.equal(bplan.body.code, 'SAMPLE_BINNED')
      assert.equal(bplan.body.message, sentence)
      const bfill = await refusedFill(binned.s, binned.kept, { version: binned.s.version, ticked, techPackBase: null, techPackStart: emptyTechPackContent() }, 404, 'SAMPLE_BINNED', sentence)
      assert.equal(bfill.message, sentence)
      const btick = await callSampling('PUT', readPath(binned.s, binned.kept, 'checklist'), { done: [] })
      assert.equal(btick.status, 404, btick.text)
      assert.equal(btick.body.code, 'SAMPLE_BINNED')
      assert.equal((await callSampling('DELETE', `/${binned.s.id}?permanent=1`)).status, 200)
    })

    await check('fill: the tech pack start, a nothing-ticked press and a key with no row', async () => {
      const { s, kept } = await readSample('start')
      const plan = await planOf(s, kept)
      const ticked = tickOf(plan)
      const version = await versionOf(s)
      // No draft and no start content: the browser must say where the form starts from.
      const body = await refusedFill(s, kept, { version, ticked, techPackBase: null, techPackStart: null }, 400, 'TECH_PACK_START_NEEDED')
      assert.equal(body.message, 'Open the tech pack once, then Fill again.')
      // Nothing ticked is no Fill: the read is not used up.
      const none = await refusedFill(s, kept, { version, ticked: [], techPackBase: null, techPackStart: emptyTechPackContent() }, 400, 'NOTHING_TO_FILL')
      assert.ok(none.message)
      const unknown = await refusedFill(s, kept, { version, ticked: ['request.buyerStyleRef', 'request.nothing'], techPackBase: null, techPackStart: emptyTechPackContent() }, 409, 'FILL_REFUSED', 'request.nothing')
      assert.ok(unknown.message)
      // Needed even when only the request is ticked: the screen's list was built from it.
      const only = await fillOf(s, kept, { version, ticked: ['request.buyerStyleRef'], techPackBase: null, techPackStart: null })
      assert.equal(only.status, 400, only.text)
      const withStart = await fillOf(s, kept, { version, ticked: ['request.buyerStyleRef'], techPackBase: null, techPackStart: emptyTechPackContent() })
      assert.equal(withStart.status, 200, withStart.text)
      assert.equal(await db.sampleTechPack.count({ where: { requestId: s.id } }), 0, 'no tech pack draft was started for a request-only Fill')
      assert.equal(withStart.body.data.request.version, version + 1)
      assert.equal(withStart.body.data.read.applied.length, 1)
      // The body is the three fields and no more.
      const extra = await fillOf(s, kept, { ...fresh({ version }), ticked: [], surprise: true })
      assert.equal(extra.status, 400, extra.text)
      await tidy(s)
    })

    await check('checklist: ticks kept', async () => {
      const { s, file, kept } = filled
      const put = (done, perms) => callSampling('PUT', readPath(s, kept, 'checklist'), { done }, perms)
      // The read was already filled, and its list can still be ticked.
      const one = await put(['masters.colours.0'])
      assert.equal(one.status, 200, one.text)
      assert.deepEqual(one.body.data.checklistDone, ['masters.colours.0'])
      const latest = await latestOf(s, file)
      assert.deepEqual(latest.body.data.checklistDone, ['masters.colours.0'])
      assert.equal(latest.body.data.id, kept.id)
      assert.ok(latest.body.data.appliedAt, 'its filled state is untouched')
      assert.equal((await db.sampleTechPackRead.findUniqueOrThrow({ where: { id: kept.id } })).applied.length, 11)

      // More, repeated and in any order: each kept once.
      const more = await put(['masters.materials.1', 'masters.colours.0', 'masters.materials.1', 'masters.garmentType'])
      assert.equal(more.status, 200, more.text)
      assert.deepEqual(more.body.data.checklistDone, ['masters.materials.1', 'masters.colours.0', 'masters.garmentType'])

      // A key the read has no checklist line for.
      for (const done of [['masters.colours.9'], ['request.buyerStyleRef'], ['masters.colours.0', 'nonsense']]) {
        const bad = await put(done)
        assert.equal(bad.status, 400, bad.text)
        assert.equal(bad.body.code, 'UNKNOWN_CHECKLIST_KEY')
        assert.equal(bad.body.message, "That line is no longer on this read's checklist. Open the read again.")
        assert.ok(!bad.text.includes(done[done.length - 1]), 'the internal key is not in the sentence: ' + bad.text)
      }
      assert.deepEqual((await latestOf(s, file)).body.data.checklistDone, ['masters.materials.1', 'masters.colours.0', 'masters.garmentType'], 'a refused list changes nothing')

      // Cleared, and the body is only the list.
      const cleared = await put([])
      assert.equal(cleared.status, 200, cleared.text)
      assert.deepEqual(cleared.body.data.checklistDone, [])
      const extra = await callSampling('PUT', readPath(s, kept, 'checklist'), { done: [], extra: 1 })
      assert.equal(extra.status, 400, extra.text)
      const tooMany = await put(Array.from({ length: 201 }, (_, i) => 'masters.colours.' + i))
      assert.equal(tooMany.status, 400, tooMany.text)

      // Ticking is for whoever may edit; no tick is written for a view-only person.
      const viewer = await put(['masters.colours.0'], 'sampling:view')
      assert.equal(viewer.status, 403, viewer.text)
      assert.deepEqual((await latestOf(s, file)).body.data.checklistDone, [])
      const editor = await put(['masters.colours.0'], 'sampling:view,sampling:edit')
      assert.equal(editor.status, 200, editor.text)
    })

    await check('checklist: a tick still saves after the garment type is added to Dropdown Lists', async () => {
      const { s, file, kept } = await readSample('late garment type')
      const put = (done) => callSampling('PUT', readPath(s, kept, 'checklist'), { done })
      const savedTicks = async () => (await db.sampleTechPackRead.findUniqueOrThrow({ where: { id: kept.id } })).checklistDone
      const listed = async () => (await planOf(s, kept)).body.data.checklist.map((c) => c.key)
      assert.ok((await listed()).includes('masters.garmentType'), 'the Garment Type is not in Dropdown Lists yet')

      // 1. The merchandiser ticks it.
      const first = await put(['masters.garmentType'])
      assert.equal(first.status, 200, first.text)
      assert.deepEqual(first.body.data.checklistDone, ['masters.garmentType'])

      // 2. Then does what it says: adds the type, active, matching what the PDF called the garment.
      const label = VHAGAR.garmentCategory.value
      assert.equal(await db.dropdownValue.count({ where: { list: 'GARMENT_TYPE', label } }), 0)
      const added = await db.dropdownValue.create({ data: { list: 'GARMENT_TYPE', label, isActive: true } })
      try {
        assert.ok(!(await listed()).includes('masters.garmentType'), 'the line left the checklist with its work done')

        // 3. The next tick, as a window that still holds the old list sends it.
        const next = await put(['masters.garmentType', 'masters.colours.0'])
        // 4. Saved: the new key is there, and the one that left the list is dropped, not refused.
        assert.equal(next.status, 200, next.text)
        assert.deepEqual(next.body.data.checklistDone, ['masters.colours.0'])
        assert.deepEqual(await savedTicks(), ['masters.colours.0'])
        assert.deepEqual((await latestOf(s, file)).body.data.checklistDone, ['masters.colours.0'])

        // A key that is new and not listed is still refused, in a sentence that does not name it, and nothing changes.
        for (const key of ['masters.garmentType', 'masters.sizes.9']) {
          const bad = await put(['masters.colours.0', key])
          assert.equal(bad.status, 400, bad.text)
          assert.equal(bad.body.code, 'UNKNOWN_CHECKLIST_KEY')
          assert.equal(bad.body.message, "That line is no longer on this read's checklist. Open the read again.")
          assert.ok(!bad.text.includes(key), 'the body does not carry the key: ' + bad.text)
        }
        assert.deepEqual(await savedTicks(), ['masters.colours.0'], 'a refused list changes nothing')
      } finally {
        await db.dropdownValue.delete({ where: { id: added.id } })
      }
      assert.equal(await db.dropdownValue.count({ where: { list: 'GARMENT_TYPE', label } }), 0, 'the Dropdown List is as it was')
      await tidy(s)
    })

    await check('fill: needs sampling edit', async () => {
      const { s, kept } = await readSample('rights')
      const plan = await planOf(s, kept, null, 'sampling:view')
      assert.equal(plan.status, 200, plan.text)
      const ticked = tickOf(plan)
      const version = await versionOf(s)
      await refusedFill(s, kept, { version, ticked, techPackBase: null, techPackStart: emptyTechPackContent() }, 403, null, null, 'sampling:view')
      assert.equal((await planOf(s, kept, null, 'purchase:view')).status, 403, 'no view right is no plan')
      const ok = await fillOf(s, kept, { version, ticked, techPackBase: null, techPackStart: emptyTechPackContent() }, 'sampling:view,sampling:edit')
      assert.equal(ok.status, 200, ok.text)
      await tidy(s)
    })

    await tidy(filled.s)
    await tidy(sample)
  } finally {
    await putSettingsBack()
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
