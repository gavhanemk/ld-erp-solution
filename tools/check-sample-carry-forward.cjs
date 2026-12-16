// Sampling: enter once, carry forward (owner, 16 Dec 2026): what a sample
// already knows fills the next step — the standard measurement points, the
// colours, the route, the construction table, the tech pack reference, and the
// style as the one home of season and garment type. Local lderp_sampling only,
// through the real routes; files go to a fresh local folder removed at the end,
// and the master rows it adds are removed.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Carry-forward checks require local lderp_sampling')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.SAMPLING_ENABLED = 'true'
process.env.NODE_ENV = 'test'
const fs = require('node:fs')
const path = require('node:path')
const nodeCrypto = require('node:crypto')
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
process.env.STORAGE_DRIVER = 'local'
process.env.LOCAL_STORAGE_SECRET = 'check-carry-forward-only-' + nodeCrypto.randomBytes(24).toString('hex')
const checkFiles = path.join(__dirname, '..', '.local-sampling', 'check-files-carry-forward')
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

  // ── Measurement points: the master starts with the standard ones ────────────
  const points = (await lookups()).measurementPoints
  check('the master starts with the standard shirt and T-shirt points', () => {
    const byName = new Map(points.map((p) => [p.name, p]))
    for (const n of ['Chest ½', 'Bottom ½', 'Front length from HPS', 'Across shoulder', 'Sleeve length', 'Armhole (straight)'])
      assert.deepEqual([...(byName.get(n)?.garmentTypes ?? [])].sort(), ['Shirt', 'T-Shirt'], n)
    for (const n of ['Waist ½', 'Back length (centre back)', 'Collar length (neckband)', 'Cuff length (buttoned)'])
      assert.deepEqual(byName.get(n)?.garmentTypes, ['Shirt'], n)
    for (const n of ['Neck width', 'Front neck drop', 'Sleeve opening ½'])
      assert.deepEqual(byName.get(n)?.garmentTypes, ['T-Shirt'], n)
    assert.equal(Number(byName.get('Chest ½').tolerance), 1)
    assert.equal(byName.get('Chest ½').unit, 'cm')
    assert.ok(byName.get('Chest ½').howToMeasure.length > 10)
  })

  // A releasable specification for a style, as the screen sends one.
  const M = 'sample-size-M'
  const sizeRun = (await db.size.findUniqueOrThrow({ where: { id: M } })).sizeGroupId
  const opOf = Object.fromEntries(
    (await db.operation.findMany({ where: { code: { in: ['EX-CUT', 'OP-STI', 'OP-FIN'] } } })).map((o) => [o.code, o])
  )
  const step = (op) => ({ operationId: op.id, name: '', kind: op.kind, departmentId: '', execution: 'IN_HOUSE', contractorId: null, vendorId: null, instructions: '' })
  const line = (itemId, component, qtyPerPiece, colour = null) => ({
    component, itemId, colour, departmentId: null, qtyPerPiece, wastagePct: 0, requiredQty: 0,
    requiredOverride: false, overrideReason: '', source: 'PURCHASE', estRate: null, remarks: '',
  })
  const releasable = (styleId, over = {}) => ({
    milestone: 'Fit sample',
    styleId,
    construction: 'Straight seam.',
    techPackRef: '',
    patternRef: 'ZZ-PATTERN-v1',
    colours: [{ colour: 'White', sizes: [{ sizeId: M, qty: 2 }] }],
    measurements: [{ name: 'Chest', sizeId: M, target: 50, tolerance: 0.5, unit: 'cm' }],
    route: [step(opOf['EX-CUT']), step(opOf['OP-STI']), step(opOf['OP-FIN'])],
    materials: [line('sample-fabric', 'Body', 2.5)],
    notes: '',
    ...over,
  })
  const styled = async (colors = ['White', 'Navy'], extra = {}) => {
    const doc = await newRequest()
    const made = await act(doc.id, 'CREATE_STYLE', { name: zz('shirt'), category: 'Shirt', sizeGroupId: sizeRun, colors, ...extra })
    assert.equal(made.status, 200, JSON.stringify(made.body))
    return made.body.data
  }

  // ── The specification's new fields ──────────────────────────────────────────
  const fresh = await newRequest()
  check('a new request’s round 1 starts with the construction table', () => {
    const s = fresh.rounds[0].specification
    assert.deepEqual(s.constructionRows.map((r) => r.area), ['Collar', 'Sleeve', 'Cuff', 'Placket', 'Pocket'])
    assert.equal(s.reason, '')
    assert.equal(s.routeFrom, null)
  })
  const bare = await styled()
  const emptyRows = bare.rounds[0].specification.constructionRows
  const noHow = await act(bare.id, 'RELEASE', releasable(bare.styleId, { construction: '', constructionRows: emptyRows }))
  const filledRow = [{ area: 'Collar', seam: '301 lockstitch', spi: 12, finish: '', notes: '' }]
  const saveRows = await act(bare.id, 'SAVE_DRAFT', { constructionRows: filledRow })
  const withRow = await act(bare.id, 'RELEASE', releasable(bare.styleId, { construction: '', constructionRows: filledRow, materials: [] }))
  check('release needs a construction row or notes, not the old instructions text', () => {
    assert.equal(noHow.status, 400, JSON.stringify(noHow.body))
    assert.equal(noHow.body.code, 'SPEC_INCOMPLETE')
    assert.match(noHow.body.message, /Fill in how the sample is made: a construction row, or notes\./)
    assert.doesNotMatch(noHow.body.message, /tech pack reference/i)
    assert.equal(saveRows.status, 200, JSON.stringify(saveRows.body))
    assert.equal(newest(saveRows.body.data).specification.constructionRows[0].spi, 12)
    // Refused for its missing materials only: the construction row answers how it is made.
    assert.notEqual(withRow.status, 200)
    assert.doesNotMatch(withRow.body.message, /how the sample is made/)
  })
  const badSpi = await act(bare.id, 'SAVE_DRAFT', { constructionRows: [{ ...filledRow[0], spi: 31 }] })
  check('a construction row’s stitches per inch is 30 at most', () => {
    assert.equal(badSpi.status, 400, JSON.stringify(badSpi.body))
  })
  const { normaliseSpec } = require('../packages/shared/src/sampling.ts')
  check('an old saved spec reads with the new fields empty', () => {
    assert.deepEqual(
      [normaliseSpec({ construction: 'Old text' }).constructionRows, normaliseSpec({}).reason, normaliseSpec({}).routeFrom],
      [[], '', null]
    )
  })
  // A round released, judged as changes required, then a new round with its reason.
  const judged = await styled(['White'])
  const rel = await act(judged.id, 'RELEASE', releasable(judged.styleId))
  assert.equal(rel.status, 200, JSON.stringify(rel.body))
  await db.sampleRound.update({ where: { id: judged.rounds[0].id }, data: { state: 'CHANGES_REQUIRED' } })
  const next = await act(judged.id, 'NEW_ROUND', 'Sleeve shortened 1 cm')
  const afterSave = next.status === 200 ? await act(judged.id, 'SAVE_DRAFT', { notes: 'x' }) : next
  check('a new round keeps why it was started', () => {
    assert.equal(next.status, 200, JSON.stringify(next.body))
    assert.equal(newest(next.body.data).specification.reason, 'Sleeve shortened 1 cm')
    assert.equal(afterSave.status, 200, JSON.stringify(afterSave.body))
    assert.equal(newest(afterSave.body.data).specification.reason, 'Sleeve shortened 1 cm')
  })

  // ── Colours fill from the style; 0 pieces is not made ──────────────────────
  const three = await styled(['White', 'Navy', 'Teal'])
  check('a new style’s colours are all in the grid, with no pieces', () => {
    const grid = newest(three).specification.colours
    assert.deepEqual(grid.map((r) => r.colour), ['White', 'Navy', 'Teal'])
    assert.ok(grid.every((r) => r.sizes.length === 0))
  })
  // Teal taken off the grid by hand, then a colour added to the style.
  const gridOf = async (id) => newest(await read(id)).specification.colours
  await act(three.id, 'SAVE_DRAFT', { colours: (await gridOf(three.id)).filter((r) => r.colour !== 'Teal') })
  const plusSky = await act(three.id, 'UPDATE_STYLE', { colors: ['White', 'Navy', 'Teal', 'Sky'] })
  check('a colour added to the style joins the draft’s grid; one taken off by hand stays off', () => {
    assert.equal(plusSky.status, 200, JSON.stringify(plusSky.body))
    assert.deepEqual(newest(plusSky.body.data).specification.colours.map((r) => r.colour), ['White', 'Navy', 'Sky'])
  })
  // A production style with colours, linked to an empty grid and to one with rows.
  const prodStyle = await db.style.create({
    data: { code: `ZZCF-${stamp}`, name: zz('production shirt'), brandId: 'sample-brand', brandType: (await db.brand.findUniqueOrThrow({ where: { id: 'sample-brand' } })).type, category: 'Shirt', sizeGroupId: sizeRun, colors: ['Black', 'Grey'], stage: 'PRODUCTION' },
  })
  const linkEmpty = await newRequest()
  const linked = await act(linkEmpty.id, 'LINK_STYLE', { styleId: prodStyle.id })
  check('linking a style fills an empty grid with its colours', () => {
    assert.equal(linked.status, 200, JSON.stringify(linked.body))
    assert.deepEqual(newest(linked.body.data).specification.colours.map((r) => r.colour), ['Black', 'Grey'])
  })
  const linkRows = await newRequest()
  await act(linkRows.id, 'SAVE_DRAFT', { colours: [{ colour: '', sizes: [] }] })
  const linkedRows = await act(linkRows.id, 'LINK_STYLE', { styleId: prodStyle.id })
  check('linking a style leaves a grid that already has rows', () => {
    assert.equal(linkedRows.status, 200, JSON.stringify(linkedRows.body))
    assert.deepEqual(newest(linkedRows.body.data).specification.colours.map((r) => r.colour), [''])
  })
  const { sampleSpecGaps } = require('../packages/shared/src/sampling.ts')
  const zeroGaps = sampleSpecGaps(
    normaliseSpec(releasable('x', { colours: [{ colour: 'White', sizes: [] }, { colour: 'Navy', sizes: [{ sizeId: M, qty: 0 }] }] })),
    {}
  ).map((g) => g.message)
  check('0 pieces means not made: the gap asks for pieces of at least one colour', () => {
    assert.ok(zeroGaps.includes('Enter the pieces of at least one colour.'), zeroGaps.join(' | '))
    assert.ok(!zeroGaps.some((m) => /has no pieces/.test(m)), zeroGaps.join(' | '))
  })
  const partly = await styled(['White', 'Navy', 'Teal'])
  const partlyGrid = [
    { colour: 'White', sizes: [{ sizeId: M, qty: 2 }] },
    { colour: 'Navy', sizes: [] },
    { colour: 'Teal', sizes: [{ sizeId: M, qty: 0 }] },
  ]
  const releasedPartly = await act(partly.id, 'RELEASE', releasable(partly.styleId, { colours: partlyGrid }))
  check('release keeps only the colours with pieces', () => {
    assert.equal(releasedPartly.status, 200, JSON.stringify(releasedPartly.body))
    assert.deepEqual(newest(releasedPartly.body.data).specification.colours.map((r) => r.colour), ['White'])
  })
  const orphan = await styled(['White', 'Navy'])
  const orphanRelease = await act(
    orphan.id,
    'RELEASE',
    releasable(orphan.styleId, {
      colours: [{ colour: 'White', sizes: [{ sizeId: M, qty: 2 }] }, { colour: 'Navy', sizes: [] }],
      materials: [line('sample-fabric', 'Body', 2.5), line('sample-button', 'Front', 6, 'Navy')],
    })
  )
  check('a material for a colour left at 0 still stops release', () => {
    assert.notEqual(orphanRelease.status, 200, JSON.stringify(orphanRelease.body))
    assert.match(orphanRelease.body.message, /Navy is not made in this round/)
  })
  // Review, 16 Dec 2026: a quantity typed by hand for that colour must not slip through either.
  const typedOrphan = await styled(['White', 'Navy'])
  const typedLine = { ...line('sample-button', 'Front', 6, 'Navy'), requiredOverride: true, requiredQty: 5, overrideReason: 'Buyer asked for spares' }
  const typedRelease = await act(
    typedOrphan.id,
    'RELEASE',
    releasable(typedOrphan.styleId, {
      colours: [{ colour: 'White', sizes: [{ sizeId: M, qty: 2 }] }, { colour: 'Navy', sizes: [] }],
      materials: [line('sample-fabric', 'Body', 2.5), typedLine],
    })
  )
  check('a material typed by hand for a colour left at 0 stops release too', () => {
    assert.notEqual(typedRelease.status, 200, JSON.stringify(typedRelease.body))
    assert.match(typedRelease.body.message, /Navy is not made in this round/)
  })

  // ── Release records the newest tech pack ────────────────────────────────────
  const uploadPdf = async (doc, fileName, extra = {}) => {
    const bytes = '%PDF-1.4 carry forward ' + fileName
    const link = await call('POST', `/sampling/${doc.id}/attachments/upload-url`, { fileName, sizeBytes: Buffer.byteLength(bytes), ...extra })
    assert.equal(link.status, 200, JSON.stringify(link.body))
    const sent = await fetch(link.body.data.uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/pdf' }, body: bytes })
    assert.equal(sent.status, 200, await sent.text())
    return link.body.data.storagePath
  }
  const packContent = {
    include: {},
    cover: { madeBy: 'Priya', description: '', frontSketch: null, backSketch: null },
    sketches: [],
    materials: [],
    colourways: [],
    log: [{ version: 1, date: '2026-12-16', revision: 1, changed: 'First version', by: 'Priya' }],
  }
  const withPack = await styled(['White'])
  const packName = `Tech pack ${withPack.number} R1 v1 16-Dec-2026.pdf`
  const packPath = await uploadPdf(withPack, packName, { forTechPack: true })
  const madePack = await act(withPack.id, 'MAKE_TECH_PACK', { storagePath: packPath, fileName: packName, version: 1, content: packContent, printed: { colours: [] } })
  assert.equal(madePack.status, 200, JSON.stringify(madePack.body))
  const relPack = await act(withPack.id, 'RELEASE', releasable(withPack.styleId, { techPackRef: 'typed long ago' }))
  const withUpload = await styled(['White'])
  const upPath = await uploadPdf(withUpload, 'buyer-pack.pdf')
  await act(withUpload.id, 'ATTACH', { fileName: 'buyer-pack.pdf', storagePath: upPath, kind: 'TECH_PACK' })
  const relUpload = await act(withUpload.id, 'RELEASE', releasable(withUpload.styleId))
  const withTyped = await styled(['White'])
  const relTyped = await act(withTyped.id, 'RELEASE', releasable(withTyped.styleId, { techPackRef: 'BY-TP-7' }))
  check('release records the newest tech pack: made, else uploaded, else what was typed', () => {
    for (const r of [relPack, relUpload, relTyped]) assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(newest(relPack.body.data).specification.techPackRef, packName)
    assert.equal(newest(relUpload.body.data).specification.techPackRef, 'buyer-pack.pdf')
    assert.equal(newest(relTyped.body.data).specification.techPackRef, 'BY-TP-7')
  })

  // ── The route fills from the routing the style already has ──────────────────
  // A garment of the check's own, so no other check's styles take its routing.
  await db.routing.updateMany({ where: { code: { startsWith: 'ZZCF-' } }, data: { isActive: false } })
  const garment = `Zz Kurta ${stamp}`
  await db.dropdownValue.create({ data: { list: 'GARMENT_TYPE', label: garment, behavesAs: 'ZK' } })
  const routeOps = [opOf['EX-CUT'], opOf['OP-STI'], opOf['OP-FIN']]
  const routingFor = (code, data) =>
    db.routing.create({
      data: {
        code,
        name: zz(code),
        ...data,
        steps: { create: routeOps.map((op, i) => ({ sequence: i + 1, operationId: op.id, departmentId: op.departmentId, execution: 'IN_HOUSE' })) },
      },
    })
  const garmentRouting = await routingFor(`ZZCF-G-${stamp}`, { category: garment })
  const kurta = await newRequest()
  const autoRoute = await act(kurta.id, 'CREATE_STYLE', { name: zz('kurta'), category: garment, sizeGroupId: sizeRun, colors: ['White'] })
  check('a new style with no routing picked takes its garment type’s routing', () => {
    assert.equal(autoRoute.status, 200, JSON.stringify(autoRoute.body))
    const s = newest(autoRoute.body.data).specification
    assert.deepEqual(s.route.map((x) => x.operationId), routeOps.map((o) => o.id))
    assert.equal(s.routeFrom, garmentRouting.id)
  })
  const typedFirst = await newRequest()
  await act(typedFirst.id, 'SAVE_DRAFT', { route: [step(opOf['EX-CUT']), step(opOf['OP-STI'])] })
  const keptRoute = await act(typedFirst.id, 'CREATE_STYLE', { name: zz('kurta 2'), category: garment, sizeGroupId: sizeRun, colors: ['White'] })
  check('a route already changed is not replaced', () => {
    assert.equal(keptRoute.status, 200, JSON.stringify(keptRoute.body))
    const s = newest(keptRoute.body.data).specification
    assert.deepEqual(s.route.map((x) => x.operationId), [opOf['EX-CUT'].id, opOf['OP-STI'].id])
    assert.equal(s.routeFrom, null)
  })
  const ownRouting = await routingFor(`ZZCF-S-${stamp}`, { styleId: prodStyle.id })
  const linkOwn = await newRequest()
  const linkedOwn = await act(linkOwn.id, 'LINK_STYLE', { styleId: prodStyle.id })
  check('linking a production style takes its own routing', () => {
    assert.equal(linkedOwn.status, 200, JSON.stringify(linkedOwn.body))
    const s = newest(linkedOwn.body.data).specification
    assert.deepEqual(s.route.map((x) => x.operationId), routeOps.map((o) => o.id))
    assert.equal(s.routeFrom, ownRouting.id)
  })
  const routingLookups = (await lookups()).routings
  check('lookups carry each routing’s steps', () => {
    const r = routingLookups.find((x) => x.id === garmentRouting.id)
    assert.deepEqual(r.steps, routeOps.map((o) => ({ operationId: o.id, execution: 'IN_HOUSE' })))
  })
  // Review, 16 Dec 2026: the usual route with who does it or instructions added is a changed route.
  const usualTold = await newRequest()
  const usualRoute = usualTold.rounds[0].specification.route
  await act(usualTold.id, 'SAVE_DRAFT', { route: usualRoute.map((st, i) => (i === 0 ? { ...st, instructions: 'Cut on the bias' } : st)) })
  const toldKept = await act(usualTold.id, 'CREATE_STYLE', { name: zz('kurta told'), category: garment, sizeGroupId: sizeRun, colors: ['White'] })
  check('the usual route with instructions added is not replaced', () => {
    assert.equal(toldKept.status, 200, JSON.stringify(toldKept.body))
    const s = newest(toldKept.body.data).specification
    assert.equal(s.route[0].instructions, 'Cut on the bias')
    assert.equal(s.routeFrom, null)
  })
  // Review, 16 Dec 2026: a routing that can no longer be used never stops the style being made.
  const tunic = `Zz Tunic ${stamp}`
  await db.dropdownValue.create({ data: { list: 'GARMENT_TYPE', label: tunic, behavesAs: 'ZT' } })
  const offOp = await db.operation.create({
    data: { code: `ZZCF-OFF-${stamp}`, name: zz('old process'), kind: 'STITCHING', departmentId: opOf['OP-STI'].departmentId, isActive: false },
  })
  await db.routing.create({
    data: {
      code: `ZZCF-T-${stamp}`,
      name: zz('tunic routing'),
      category: tunic,
      steps: {
        create: [
          { sequence: 1, operationId: opOf['EX-CUT'].id, departmentId: opOf['EX-CUT'].departmentId, execution: 'IN_HOUSE' },
          { sequence: 2, operationId: offOp.id, departmentId: offOp.departmentId, execution: 'IN_HOUSE' },
        ],
      },
    },
  })
  const tunicReq = await newRequest()
  const tunicMade = await act(tunicReq.id, 'CREATE_STYLE', { name: zz('tunic'), category: tunic, sizeGroupId: sizeRun, colors: ['White'] })
  check('a routing that can no longer be used leaves the route as it is, and the style is made', () => {
    assert.equal(tunicMade.status, 200, JSON.stringify(tunicMade.body))
    const s = newest(tunicMade.body.data).specification
    assert.deepEqual(s.route.map((x) => x.operationId), usualRoute.map((x) => x.operationId))
    assert.equal(s.routeFrom, null)
  })
  await db.dropdownValue.updateMany({ where: { list: 'GARMENT_TYPE', label: tunic }, data: { isActive: false } })

  // Out of the way of the other checks.
  await db.routing.updateMany({ where: { code: { startsWith: 'ZZCF-' } }, data: { isActive: false } })
  await db.dropdownValue.updateMany({ where: { list: 'GARMENT_TYPE', label: garment }, data: { isActive: false } })

  // ── The style is the one home of season and garment type ────────────────────
  const fabricItem = await db.item.findUniqueOrThrow({ where: { id: 'sample-fabric' }, select: { id: true, name: true } })
  // The style's lists hold the words it is made with (Masters → Dropdown Lists).
  const listed = await Promise.all(
    [['COLLAR_TYPE', zz('Button-down')], ['SLEEVE_TYPE', zz('Full sleeve')], ['FIT', zz('Relaxed')]].map(([list, label]) =>
      db.dropdownValue.create({ data: { list, label } })
    )
  )
  const homed = await newRequest({ season: 'SS-26', garmentCategory: 'Shirt' })
  const homedStyle = await act(homed.id, 'CREATE_STYLE', {
    name: zz('homed shirt'),
    category: 'Shirt',
    season: 'SS-27',
    sizeGroupId: sizeRun,
    colors: ['White'],
    collarType: zz('Button-down'),
    sleeveType: zz('Full sleeve'),
    fit: zz('Relaxed'),
    gsm: 120,
    fabricItemId: fabricItem.id,
  })
  const reseasoned = await act(homed.id, 'UPDATE_STYLE', { season: 'AW-27' })
  check('the request follows its style’s season and garment type', () => {
    assert.equal(homedStyle.status, 200, JSON.stringify(homedStyle.body))
    assert.equal(homedStyle.body.data.season, 'SS-27')
    assert.equal(homedStyle.body.data.garmentCategory, 'Shirt')
    assert.equal(reseasoned.status, 200, JSON.stringify(reseasoned.body))
    assert.equal(reseasoned.body.data.season, 'AW-27')
  })
  const editOf = (doc, over) => ({
    title: doc.title,
    customerId: doc.customerId,
    brandId: doc.brandId,
    buyerRef: doc.buyerRef ?? '',
    owner: doc.owner,
    brief: doc.brief,
    requiredAt: null,
    buyerStyleRef: doc.buyerStyleRef ?? '',
    season: doc.season ?? '',
    garmentCategory: doc.garmentCategory ?? '',
    reason: 'Carry-forward check edit',
    ...over,
  })
  const homedNow = await read(homed.id)
  const otherSeason = await act(homed.id, 'UPDATE_REQUEST', editOf(homedNow, { season: 'XX-99' }))
  const sameSeason = await act(homed.id, 'UPDATE_REQUEST', editOf(homedNow, { title: zz('homed, renamed') }))
  check('editing the request cannot change what the style holds', () => {
    assert.notEqual(otherSeason.status, 200, JSON.stringify(otherSeason.body))
    assert.match(otherSeason.body.message, new RegExp(`${homedNow.style.code}.*Edit style`))
    assert.equal(sameSeason.status, 200, JSON.stringify(sameSeason.body))
    assert.equal(sameSeason.body.data.season, 'AW-27')
  })
  const kurtaType = await db.dropdownValue.create({ data: { list: 'GARMENT_TYPE', label: zz('Kaftan'), behavesAs: 'ZF' } })
  const offType = await db.dropdownValue.create({ data: { list: 'GARMENT_TYPE', label: zz('Cape'), behavesAs: 'ZC', isActive: false } })
  const typeLookups = (await lookups()).garmentTypes
  check('lookups offer the garment types of Dropdown Lists', () => {
    assert.ok(Array.isArray(typeLookups), JSON.stringify(typeLookups))
    assert.ok(typeLookups.includes(kurtaType.label))
    assert.ok(!typeLookups.includes(offType.label))
  })
  await db.dropdownValue.deleteMany({ where: { id: { in: [kurtaType.id, offType.id] } } })
  check('the request’s style carries its construction facts', () => {
    const st = homedStyle.body.data.style
    assert.deepEqual(
      [st.collarType, st.sleeveType, st.fit, st.gsm, st.fabricItem?.name],
      [zz('Button-down'), zz('Full sleeve'), zz('Relaxed'), 120, fabricItem.name]
    )
  })
  await db.dropdownValue.deleteMany({ where: { id: { in: listed.map((x) => x.id) } } })

  console.log(`\n${passed} carry-forward checks passed on local lderp_sampling.`)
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
