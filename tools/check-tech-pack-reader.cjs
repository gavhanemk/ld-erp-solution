// Reading a buyer's tech pack with an AI model (LD-550): the reader's own
// settings (lib/aiConfig.ts) and its choice of model (services/techPackReader/
// models.ts), against a stub OpenRouter. Local lderp_sampling only; nothing here
// ever reaches the real OpenRouter, and no real key is used.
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
  db = require('../packages/database/src/index.ts').prisma
  const { getAiConfig, getReaderConfig, saveReaderConfig } = require('../apps/api/src/lib/aiConfig.ts')
  const { OPENROUTER_BASE, fetchReadingModels, resolveReaderModel } = require('../apps/api/src/services/techPackReader/models.ts')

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
  } finally {
    await clean()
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
  })
