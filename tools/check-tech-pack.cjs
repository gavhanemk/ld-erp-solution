// A sample's tech pack (owner, 15 Dec 2026): the form's draft, saved apart from
// the sample, and its made versions — each a PDF kept in Files. Local
// lderp_sampling only, through the real routes; files go to a fresh local
// folder removed at the end.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Tech pack checks require local lderp_sampling')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.SAMPLING_ENABLED = 'true'
process.env.NODE_ENV = 'test'
const fs = require('node:fs')
const path = require('node:path')
const nodeCrypto = require('node:crypto')
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
process.env.STORAGE_DRIVER = 'local'
process.env.LOCAL_STORAGE_SECRET = 'check-tech-pack-only-' + nodeCrypto.randomBytes(24).toString('hex')
const checkFiles = path.join(__dirname, '..', '.local-sampling', 'check-files-tech-pack')
fs.mkdirSync(checkFiles, { recursive: true })
const fileRoot = fs.mkdtempSync(path.join(checkFiles, 'run-'))
process.env.LOCAL_STORAGE_DIR = fileRoot
require('./register-ts.cjs')
require('express-async-errors')
const express = require('express')
const { prisma: db } = require('../packages/database/src/index.ts')
const { Prisma } = require('@prisma/client')
const sampling = require('../apps/api/src/routes/sampling.routes.ts').default
const localFiles = require('../apps/api/src/routes/localFiles.routes.ts').default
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
  api.use('/api/local-files', localFiles)
  api.use(express.json({ limit: '5mb' }))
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
  process.env.LOCAL_STORAGE_BASE_URL = `${origin}/api/local-files`
  const call = async (method, p, body, perms) => {
    const r = await fetch(origin + '/sampling' + p, {
      method,
      headers: { 'content-type': 'application/json', ...(perms !== undefined ? { 'x-permissions': perms } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: r.status, body: await r.json() }
  }
  const viewer = 'sampling:view'
  const made = await call('POST', '', {
    clientKey: crypto.randomUUID(),
    title: 'ZZ tech pack check ' + Date.now(),
    customerId: 'sample-buyer',
    brandId: 'sample-brand',
    owner: 'Test manager',
    brief: 'Tech pack check.',
    buyerRef: 'ZZ-TP',
    requiredAt: null,
  })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  let doc = made.body.data
  const round = doc.rounds[0]

  // ── Drafts ──────────────────────────────────────────────────────────────────
  let r = await call('GET', `/${doc.id}/tech-packs`)
  check('a new sample has no tech pack yet', () => {
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.deepEqual(r.body.data, { draft: null, versions: [], lastContent: null, lastPrinted: null })
  })
  const content = {
    include: { cover: true, sketches: true, construction: true, materials: true, colourways: true, measurements: true },
    // 16 Dec 2026: the buyer's style ref and the construction are read from the sample, not kept here.
    cover: { madeBy: 'Priya', description: 'Camp shirt', frontSketch: null, backSketch: null },
    sketches: [],
    materials: [],
    colourways: [],
  }
  const saved = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, content, base: null })
  const versionAfter = (await db.sampleRequest.findUnique({ where: { id: doc.id } })).version
  r = await call('GET', `/${doc.id}/tech-packs`)
  check('a draft is saved and read back without changing the sample’s version', () => {
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(r.body.data.draft.content.cover.madeBy, 'Priya')
    assert.equal(r.body.data.draft.content.cover.description, 'Camp shirt')
    assert.equal(r.body.data.draft.roundId, round.id)
    assert.equal(versionAfter, doc.version)
  })
  const second = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, content, base: null })
  const again = await call('PUT', `/${doc.id}/tech-packs/draft`, {
    roundId: round.id,
    content: { ...content, cover: { ...content.cover, madeBy: 'Asha' } },
    base: saved.body.data.draft.updatedAt,
  })
  check('a second window’s save is refused', () => {
    assert.equal(second.status, 409, JSON.stringify(second.body))
    assert.equal(second.body.code, 'STALE_TECH_PACK')
    assert.equal(again.status, 200, JSON.stringify(again.body))
    assert.equal(again.body.data.draft.content.cover.madeBy, 'Asha')
  })
  const other = await db.sampleRound.findFirst({ where: { requestId: { not: doc.id } }, select: { id: true } })
  const wrongRound = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: other.id, content, base: again.body.data.draft.updatedAt })
  check('only the latest round’s tech pack is saved', () => {
    assert.equal(wrongRound.status, 409, JSON.stringify(wrongRound.body))
    assert.equal(wrongRound.body.code, 'SAMPLE_RULE')
  })
  const base = again.body.data.draft.updatedAt
  const sketch = (i) => ({ key: `s${i}`, attachmentId: 'x', view: 'FRONT', title: `Sketch ${i}`, callouts: [] })
  const tooMany = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, base, content: { ...content, sketches: Array.from({ length: 13 }, (_, i) => sketch(i)) } })
  const longCallout = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, base, content: { ...content, sketches: [{ ...sketch(1), callouts: ['x'.repeat(201)] }] } })
  // 16 Dec 2026: construction rows of its own are no longer the tech pack's; the specification has them.
  const ownRows = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, base, content: { ...content, construction: [{ key: 'c1', area: 'Collar', seam: '301', spi: 12, finish: '', notes: '' }] } })
  check('the form’s limits are kept', () => {
    assert.deepEqual([tooMany.status, longCallout.status, ownRows.status], [400, 400, 400])
  })
  const viewRead = await call('GET', `/${doc.id}/tech-packs`, undefined, viewer)
  const viewSave = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, content, base }, viewer)
  check('viewers read the tech pack but do not save it', () => {
    assert.equal(viewRead.status, 200)
    assert.equal(viewSave.status, 403)
  })
  const header = await call('GET', '/print-header', undefined, viewer)
  check('the print header is read with Sampling rights', () => {
    assert.equal(header.status, 200, JSON.stringify(header.body))
    assert.ok(header.body.data.company.name)
  })

  // ── Stage 2: artwork, labels and packing, revisions, quality ────────────────
  const fullContent = {
    ...content,
    include: { ...content.include, artwork: true, labels: true, revisions: true, quality: true },
    artwork: [{ key: 'a1', placement: 'Left chest', technique: 'EMBROIDERY', widthCm: 6, heightCm: 4.5, colours: 'Navy thread', attachmentId: null, notes: 'Logo' }],
    labels: {
      countryOfOrigin: 'India',
      mainLabel: { placement: 'Centre back neck', notes: '' },
      sizeLabel: { placement: 'Under main label', notes: '' },
      hangtag: { placement: 'Left sleeve', notes: 'With safety pin' },
      priceTicket: { placement: 'On hangtag', notes: '' },
      folding: 'Folded with board',
      polybag: 'Self-seal, warning printed',
      piecesPerPolybag: 1,
      cartonMarking: 'Buyer, style, colour, ratio',
      ratio: { 'sample-size-M': 2, 'sample-size-L': 1 },
    },
    revision: { changed: 'Sleeve shortened 1 cm' },
    log: [{ version: 1, date: '2026-12-15', revision: 1, changed: 'First version', by: 'Priya' }],
    quality: { shrinkagePct: 3, colourFastness: '4', aql: '2.5', otherTests: 'Seam strength', notes: '' },
  }
  const savedFull = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, content: fullContent, base: again.body.data.draft.updatedAt })
  const readFull = (await call('GET', `/${doc.id}/tech-packs`)).body.data.draft.content
  check('a draft keeps its artwork, labels and packing, revisions and quality', () => {
    assert.equal(savedFull.status, 200, JSON.stringify(savedFull.body))
    assert.deepEqual(readFull.artwork, fullContent.artwork)
    assert.deepEqual(readFull.labels, fullContent.labels)
    assert.deepEqual([readFull.revision, readFull.log, readFull.quality], [fullContent.revision, fullContent.log, fullContent.quality])
  })
  const fullBase = savedFull.body.data?.draft?.updatedAt ?? null
  const tryFull = (over) => call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, base: fullBase, content: { ...fullContent, ...over } })
  const tooManyArt = await tryFull({ artwork: Array.from({ length: 13 }, (_, i) => ({ ...fullContent.artwork[0], key: `a${i}` })) })
  const tooWide = await tryFull({ artwork: [{ ...fullContent.artwork[0], widthCm: 501 }] })
  const tooManyPieces = await tryFull({ labels: { ...fullContent.labels, piecesPerPolybag: 501 } })
  const badRatio = await tryFull({ labels: { ...fullContent.labels, ratio: { 'sample-size-M': -1 } } })
  const badShrink = await tryFull({ quality: { ...fullContent.quality, shrinkagePct: 101 } })
  check('the new sections’ limits are kept', () => {
    assert.deepEqual([tooManyArt.status, tooWide.status, tooManyPieces.status, badRatio.status, badShrink.status], [400, 400, 400, 400, 400])
  })
  const stageOne = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, content, base: fullBase })
  check('a tech pack saved without the new sections still saves, with them empty', () => {
    assert.equal(stageOne.status, 200, JSON.stringify(stageOne.body))
    assert.deepEqual(stageOne.body.data.draft.content.artwork, [])
    assert.equal(stageOne.body.data.draft.content.labels.countryOfOrigin, 'India')
    assert.equal(stageOne.body.data.draft.content.quality.aql, '2.5')
  })

  // ── Making a version ────────────────────────────────────────────────────────
  const uploadPdf = async (fileName, extra = {}, perms) => {
    const bytes = '%PDF-1.4 tech pack ' + fileName
    const link = await call('POST', `/${doc.id}/attachments/upload-url`, { fileName, sizeBytes: Buffer.byteLength(bytes), ...extra }, perms)
    if (link.status !== 200) return { link }
    const sent = await fetch(link.body.data.uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/pdf' }, body: bytes })
    assert.equal(sent.status, 200, await sent.text())
    return { link, storagePath: link.body.data.storagePath }
  }
  const act = async (action, data, version, perms) => {
    const now = (await call('GET', `/${doc.id}`)).body.data
    const res = await call('POST', `/${doc.id}/actions`, { version: version ?? now.version, roundId: round.id, action, data }, perms)
    if (res.status === 200) doc = res.body.data
    return res
  }
  // Every version made so far, as a made version's log carries them (stage 2).
  const logUpTo = (n) =>
    Array.from({ length: n }, (_, i) => ({ version: i + 1, date: '2026-12-15', revision: 1, changed: i ? `Change ${i + 1}` : 'First version', by: 'Priya' }))
  const makeVersion = async (n, perms, over = {}) => {
    const fileName = over.fileName ?? `Tech pack ${doc.number} R1 v${n} 15-Dec-2026.pdf`
    const up = await uploadPdf(fileName, { forTechPack: true }, perms)
    if (!up.storagePath) return up.link
    const made = { ...content, log: over.log ?? logUpTo(n) }
    return act('MAKE_TECH_PACK', { storagePath: up.storagePath, fileName, version: over.version ?? n, content: made, printed: { colours: [] } }, undefined, perms)
  }
  const v1 = await makeVersion(1)
  r = await call('GET', `/${doc.id}/tech-packs`)
  const v1File = doc.attachments?.find((f) => f.fileName.endsWith('v1 15-Dec-2026.pdf'))
  check('Make PDF files the PDF and numbers the version', () => {
    assert.equal(v1.status, 200, JSON.stringify(v1.body))
    assert.equal(r.body.data.draft, null)
    assert.equal(r.body.data.versions[0].version, 1)
    assert.equal(r.body.data.lastContent.cover.madeBy, 'Priya')
    assert.deepEqual(r.body.data.lastPrinted, { colours: [] })
    assert.equal(v1File.kind, 'TECH_PACK')
    assert.equal(v1File.roundId, round.id)
  })
  const v2 = await makeVersion(2)
  check('the next Make PDF is the next version', () => {
    assert.equal(v2.status, 200, JSON.stringify(v2.body))
  })
  r = await call('GET', `/${doc.id}/tech-packs`)
  check('versions are listed newest first with their files', () => {
    assert.deepEqual(r.body.data.versions.map((v) => [v.version, v.revision]), [[2, 1], [1, 1]])
    assert.match(r.body.data.versions[0].fileName, /^Tech pack .* R1 v2 /)
  })
  const notTechPack = await uploadPdf('Something else.pdf', { forTechPack: true })
  const wrongName = await act('MAKE_TECH_PACK', { storagePath: notTechPack.storagePath, fileName: 'Something else.pdf', version: 3, content, printed: {} })
  check('only a tech pack’s file is made into a version', () => {
    assert.equal(wrongName.status, 400, JSON.stringify(wrongName.body))
    assert.equal(wrongName.body.code, 'WRONG_DOCUMENT')
  })
  const detach = await act('DETACH', { attachmentId: v1File.id, reason: 'Trying to remove a made tech pack' })
  const listed = (await call('GET', `/${doc.id}`)).body.data.attachments.find((f) => f.id === v1File.id)
  check('a tech pack PDF is kept', () => {
    assert.equal(listed.removable, false)
    assert.match(listed.lockedReason, /tech pack v1/)
    assert.equal(detach.status, 409, JSON.stringify(detach.body))
    assert.equal(detach.body.code, 'FILE_KEPT')
  })
  const ordinary = await db.sampleAttachment.count({ where: { requestId: doc.id, techPack: null } })
  await db.sampleAttachment.createMany({
    data: Array.from({ length: 20 - ordinary }, (_, i) => ({
      requestId: doc.id,
      kind: 'OTHER',
      fileName: `ZZ filler ${i}.pdf`,
      storagePath: `samples/${doc.id}/zz${i}-filler.pdf`,
      sizeBytes: 10,
      uploadedById: 'sample-user',
    })),
  })
  const full = await uploadPdf('One more.pdf')
  const v3 = await makeVersion(3)
  check('a tech pack PDF does not count toward the 20 files', () => {
    assert.equal(full.link.status, 409, JSON.stringify(full.link.body))
    assert.equal(full.link.body.code, 'TOO_MANY_FILES')
    assert.equal(v3.status, 200, JSON.stringify(v3.body))
  })
  await db.sampleRound.update({ where: { id: round.id }, data: { handover: { at: new Date().toISOString() } } })
  const frozen = await uploadPdf('After handover.pdf')
  const v4 = await makeVersion(4)
  await db.sampleRound.update({ where: { id: round.id }, data: { handover: Prisma.JsonNull } })
  check('a tech pack is made after the handover', () => {
    assert.equal(frozen.link.status, 409, JSON.stringify(frozen.link.body))
    assert.equal(v4.status, 200, JSON.stringify(v4.body))
  })
  const before = await db.sampleTechPack.count({ where: { requestId: doc.id } })
  const staleUp = await uploadPdf(`Tech pack ${doc.number} R1 v5 15-Dec-2026.pdf`, { forTechPack: true })
  const stale = await act('MAKE_TECH_PACK', { storagePath: staleUp.storagePath, fileName: `Tech pack ${doc.number} R1 v5 15-Dec-2026.pdf`, version: 5, content, printed: {} }, doc.version - 1)
  const after = await db.sampleTechPack.count({ where: { requestId: doc.id } })
  check('a stale Make PDF is refused and files nothing', () => {
    assert.equal(stale.status, 409, JSON.stringify(stale.body))
    assert.equal(stale.body.code, 'STALE_SAMPLE')
    assert.equal(after, before)
  })

  // Review fixes (15 Dec 2026): only a tech pack's own file name, the version the browser printed, and Sampling create is enough.
  const looseName = await makeVersion(5, undefined, { fileName: 'Tech pack anything.pdf' })
  const wrongVersion = await makeVersion(5, undefined, { version: 9 })
  check('a version is only made from a tech pack’s own PDF name and the number it printed', () => {
    assert.equal(looseName.status, 400, JSON.stringify(looseName.body))
    assert.equal(looseName.body.code, 'WRONG_DOCUMENT')
    assert.equal(wrongVersion.status, 409, JSON.stringify(wrongVersion.body))
    assert.equal(wrongVersion.body.code, 'TECH_PACK_VERSION')
  })
  const creator = await makeVersion(5, 'sampling:view,sampling:create')
  check('whoever may make a sample makes its tech pack', () => {
    assert.equal(creator.status, 200, JSON.stringify(creator.body))
  })
  // Review (stage 2): a version's log carries every earlier line; one that lost a line is refused.
  const lostLine = await makeVersion(6, undefined, { log: logUpTo(6).filter((l) => l.version !== 1) })
  const lastLog = (await call('GET', `/${doc.id}/tech-packs`)).body.data.lastContent.log.map((l) => l.version)
  check('a version whose log has lost an earlier line is refused', () => {
    assert.equal(lostLine.status, 409, JSON.stringify(lostLine.body))
    assert.equal(lostLine.body.code, 'TECH_PACK_LOG')
    assert.deepEqual(lastLog, [1, 2, 3, 4, 5])
  })

  // A sample in the bin is deleted for good with its tech pack.
  const spare = (
    await call('POST', '', { clientKey: crypto.randomUUID(), title: 'ZZ tech pack bin ' + Date.now(), customerId: 'sample-buyer', brandId: 'sample-brand', owner: 'Test manager', brief: 'Bin check.', buyerRef: 'ZZ-TP', requiredAt: null })
  ).body.data
  await call('PUT', `/${spare.id}/tech-packs/draft`, { roundId: spare.rounds[0].id, content, base: null })
  const binned = await call('DELETE', `/${spare.id}`)
  const gone = await call('DELETE', `/${spare.id}?permanent=1`)
  const left = await db.sampleTechPack.count({ where: { requestId: spare.id } })
  check('a sample in the bin is deleted for good with its tech pack', () => {
    assert.equal(binned.status, 200, JSON.stringify(binned.body))
    assert.equal(gone.status, 200, JSON.stringify(gone.body))
    assert.equal(left, 0)
  })

  // A cancelled sample's tech pack is not saved (last: nothing after it changes this sample).
  doc = (await call('GET', `/${doc.id}`)).body.data
  const cancelled = await call('POST', `/${doc.id}/actions`, { version: doc.version, roundId: round.id, action: 'CANCEL', data: 'Tech pack check complete' })
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
  const afterCancel = await call('PUT', `/${doc.id}/tech-packs/draft`, { roundId: round.id, content, base })
  check('a cancelled sample’s tech pack is not saved', () => {
    assert.equal(afterCancel.status, 409, JSON.stringify(afterCancel.body))
    assert.equal(afterCancel.body.code, 'SAMPLE_RULE')
    assert.match(afterCancel.body.message, /cancelled/)
  })

  console.log(`\n${passed} tech pack checks passed on local lderp_sampling.`)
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
