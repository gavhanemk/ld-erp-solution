// The sample BOM is the Masters BOM (owner, 16 Dec 2026, part 2): a sample's
// materials are DRAFT BOMs of its development style, its rows are built from
// them, and handover hands them to Masters. Local lderp_sampling only, through
// the real routes; files go to a fresh local folder removed at the end.
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Sample BOM checks require local lderp_sampling')
process.env.DIRECT_URL = process.env.DATABASE_URL
process.env.SAMPLING_ENABLED = 'true'
process.env.NODE_ENV = 'test'
const fs = require('node:fs')
const path = require('node:path')
const nodeCrypto = require('node:crypto')
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
process.env.STORAGE_DRIVER = 'local'
process.env.LOCAL_STORAGE_SECRET = 'check-sample-bom-only-' + nodeCrypto.randomBytes(24).toString('hex')
const checkFiles = path.join(__dirname, '..', '.local-sampling', 'check-files-sample-bom')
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

// ── Avg / pc instead of Waste % on a sample's BOM (LD-559, owner 24 Dec 2026) ──
// Pure: no database. The helper is run; the screens are read as source text.
const readSrc = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')
// The text of every call of `name(` with its parentheses balanced; a `function name(` is not a call.
const callsOf = (src, name) => {
  const out = []
  for (let at = src.indexOf(name + '('); at >= 0; at = src.indexOf(name + '(', at + 1)) {
    if (/function\s+$/.test(src.slice(Math.max(0, at - 12), at))) continue
    let depth = 0
    let end = at + name.length
    for (; end < src.length; end++) {
      if (src[end] === '(') depth++
      else if (src[end] === ')' && --depth === 0) break
    }
    out.push(src.slice(at, end + 1))
  }
  return out
}
// A module-level function of a .tsx file, run on its own with `inject` in scope.
const functionOf = (src, name, inject) => {
  const found = src.match(new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n}\\r?\\n`))
  assert.ok(found, `${name} is a function of its own`)
  const js = require('typescript').transpileModule(found[0] + `\nmodule.exports = ${name}`, {
    compilerOptions: { module: require('typescript').ModuleKind.CommonJS, target: require('typescript').ScriptTarget.ES2022 },
  }).outputText
  const mod = { exports: {} }
  // Our own source, run alone in this realm (so its objects compare equal) with only what it is given in scope.
  require('node:vm').runInThisContext(`(function (module, ${Object.keys(inject).join(', ')}) {${js}\n})`)(mod, ...Object.values(inject))
  return mod.exports
}
const BOM_FORM = 'apps/web/src/components/masters/BomFormDialog.tsx'
function averageChecks() {
  const shared = require('@ld-erp/shared')
  const { perPieceAverage } = shared
  check('perPieceAverage: what one piece uses, wastage included, to 4 places', () => {
    assert.equal(typeof perPieceAverage, 'function')
    assert.equal(perPieceAverage(1.25, 8), 1.35)
    assert.equal(perPieceAverage(2, 0), 2)
    // 1.1 × 1.1 is 1.2100000000000002 in floating point.
    assert.equal(perPieceAverage(1.1, 10), 1.21)
    assert.equal(perPieceAverage(1, 33.3333), 1.3333)
    // 0.0128125 to four places.
    assert.equal(perPieceAverage(0.0125, 2.5), 0.0128)
  })
  check('perPieceAverage: a missing, negative or unreadable wastage is none, and it is never NaN', () => {
    for (const w of [undefined, null, -5, NaN, Infinity, '8x']) assert.equal(perPieceAverage(1, w), 1, String(w))
    for (const q of [undefined, null, NaN, Infinity]) {
      const got = perPieceAverage(q, 8)
      assert.equal(Number.isNaN(got), false)
      assert.equal(got, 0)
    }
    assert.equal(perPieceAverage(undefined, undefined), 0)
  })
  check('the shared average is the arithmetic the server plans a line with', () => {
    // 5 pieces of a line at 1.25 with 8% wastage need 6.75 either way: pieces × the average.
    const spec = { colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 5 }] }] }
    const line = { colour: null, qtyPerPiece: 1.25, wastagePct: 8 }
    assert.equal(Math.round(shared.piecesFor(spec, null) * perPieceAverage(1.25, 8) * 1000) / 1000, shared.lineRequiredQty(line, spec))
  })
  check('the BOM form: a sample BOM asks Avg / pc and no Waste %, a bulk BOM keeps Qty / pc and Waste %', () => {
    const src = readSrc(BOM_FORM)
    // A sample's BOM: opened for a sample, a released round's own record, or any BOM of a style still in sampling.
    const is = src.match(/\nfunction isSampleBomOf\([\s\S]*?\n}\r?\n/)
    assert.ok(is, 'isSampleBomOf says what a sample BOM is')
    assert.match(is[0], /forSample/)
    assert.match(is[0], /sampleRecord/)
    assert.match(is[0], /stage === 'DEVELOPMENT'/)
    assert.match(src, /const sampleBom = isSampleBomOf\(forSample, /)
    // Avg / pc where the quantity is asked: the all-colours card and the by-colour table.
    assert.ok((src.match(/sampleBom \? 'Avg \/ pc' : 'Qty \/ pc'/g) ?? []).length >= 2, 'Avg / pc in the card and the table')
    // What it means, for the merchandiser.
    assert.match(src, /What one piece uses, wastage included\./)
    // Waste % is still asked of a bulk BOM, in the card and the table, and only there.
    const spots = [...src.matchAll(/Waste %/g)]
    assert.ok(spots.length >= 2, 'a bulk BOM still has Waste %')
    for (const s of spots) assert.match(src.slice(Math.max(0, s.index - 260), s.index), /!sampleBom/, 'every Waste % is behind a sample check')
    const boxes = callsOf(src, 'wasteBox')
    assert.ok(boxes.length >= 2, 'the Waste box is used by the card and the table')
    for (const c of boxes) assert.match(src.slice(Math.max(0, src.indexOf(c) - 260), src.indexOf(c)), /!sampleBom/, 'every Waste box is behind a sample check')
    // No gap where it was: the table's column and its spans follow.
    assert.match(src, /!sampleBom && <col className="w-\[84px\]"/)
    assert.doesNotMatch(src, /colSpan=\{8\}/)
  })
  check('the BOM form folds waste into the average on every load into a sample BOM', () => {
    const src = readSrc(BOM_FORM)
    const loads = callsOf(src, 'toEditLines')
    assert.equal(loads.length, 3, 'the record, a BOM copied from, a copy window')
    for (const c of loads) assert.match(c, /\b(sampleBom|opening)\b/, c.slice(0, 80))
    const fold = functionOf(src, 'asAverageLine', { perPieceAverage })
    const line = (qty, waste, sizes = []) => ({
      rowKey: 1,
      wastageText: '8',
      qtyPerUnit: qty,
      unitCost: '90',
      colors: ['White'],
      carried: { component: 'Body', wastagePercent: waste, notes: 'n', sizes },
    })
    const old = fold(line('1.25', 8, [{ sizeId: 'l', qtyPerUnit: 1.5 }, { sizeId: 's', qtyPerUnit: 1 }]))
    assert.equal(old.qtyPerUnit, '1.35')
    assert.equal(old.carried.wastagePercent, 0)
    assert.deepEqual(old.carried.sizes, [{ sizeId: 'l', qtyPerUnit: 1.62 }, { sizeId: 's', qtyPerUnit: 1.08 }])
    assert.deepEqual([old.carried.component, old.carried.notes, old.unitCost, old.colors], ['Body', 'n', '90', ['White']])
    // The quantity the sample needs does not change: 1.25 × 1.08 is the average × 1.
    assert.equal(Number(old.qtyPerUnit), Number((1.25 * 1.08).toFixed(4)))
    // A line with no waste is left exactly as it was; a blank quantity has nothing to gross up.
    const plain = line('2', 0)
    assert.equal(fold(plain), plain)
    const blank = fold(line('', 8))
    assert.equal(blank.qtyPerUnit, '')
    assert.equal(blank.carried.wastagePercent, 0)
  })
  check('the sampling screens and prints show Avg / pc worked out by the shared helper, and no Wastage column', () => {
    const screens = {
      'Specification → Materials': 'apps/web/src/components/sampling/spec/MaterialsTab.tsx',
      'the read-only specification': 'apps/web/src/components/sampling/SampleWorkspace.tsx',
      'the tech pack table': 'apps/web/src/components/sampling/techPack.ts',
      'the tech pack PDF pages': 'apps/web/src/components/sampling/techPackPages.ts',
      'the printed sample record': 'apps/web/src/app/(print)/print/sample/[id]/page.tsx',
    }
    for (const [what, file] of Object.entries(screens)) {
      const src = readSrc(file)
      assert.match(src, /Avg \/ pc/, `${what} says Avg / pc`)
      assert.match(src, /perPieceAverage\(/, `${what} works the average out with the shared helper`)
      assert.doesNotMatch(src, /['">]Wastage( %)?['"<]/, `${what} has no Wastage column`)
    }
    // Record what was used: planned a piece is the average, older lines with waste included.
    assert.match(readSrc('apps/web/src/components/sampling/SampleMaterialBatch.tsx'), /planned \$\{perPieceAverage\(/)
  })
  check('the tech pack reads Avg / pc, with no Wastage column, in both its tables', () => {
    const techPack = require('../apps/web/src/components/sampling/techPack.ts')
    const pages = require('../apps/web/src/components/sampling/techPackPages.ts')
    const sizes = [{ id: 'm', code: 'M' }]
    const line = {
      component: 'Body', itemId: 'fab', colour: null, departmentId: null, qtyPerPiece: 1.25, wastagePct: 8,
      requiredQty: 0, requiredOverride: false, overrideReason: '', source: 'PURCHASE', estRate: null, remarks: '',
    }
    const specification = shared.normaliseSpec({ colours: [{ colour: 'White', sizes: [{ sizeId: 'm', qty: 2 }] }], materials: [line] })
    const lookups = { sizes, items: [{ id: 'fab', code: 'FAB-1', name: 'Poplin', uom: { symbol: 'm' } }], operations: [], departments: [], contractors: [], jobWorkers: [] }
    const request = { number: 'SMP-1', title: 'Shirt', customer: { name: 'Buyer' }, brand: { name: 'Brand' }, buyerRef: '', buyerStyleRef: '', season: '', garmentCategory: '', owner: '', requiredAt: null, style: null }
    const content = techPack.techPackContent({ request, round: { revision: 1, specification, materials: [] }, lookups, madeBy: 'A', madeOn: new Date(0) })
    const table = content.tables.find((t) => t.title === 'Materials and trims')
    assert.deepEqual(table.head, ['Part', 'Material', 'Colour', 'Avg / pc', 'Required', 'Source'])
    assert.equal(table.widths.length, table.head.length)
    assert.equal(table.rows[0].length, table.head.length)
    assert.equal(table.rows[0][3], '1.35')
    const section = pages
      .techPackPages({
        request,
        round: { revision: 1, specification },
        lookups,
        content: shared.emptyTechPackContent(),
        colours: [],
        materials: [{ revision: 1, line: specification.materials[0], colour: null }],
        pictures: {},
      })
      .find((p) => p.section === 'materials')
    const pageTable = section.tables[0]
    assert.equal(pageTable.head.includes('Wastage'), false)
    assert.equal(pageTable.head[4], 'Avg / pc')
    assert.equal(pageTable.widths.length, pageTable.head.length)
    assert.equal(pageTable.rows[0].length, pageTable.head.length)
    assert.equal(pageTable.rows[0][4], '1.35 m')
  })
}

async function main() {
  averageChecks()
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

  const M = 'sample-size-M'
  const sizeRun = (await db.size.findUniqueOrThrow({ where: { id: M } })).sizeGroupId
  const styled = async (colors = ['White', 'Navy']) => {
    const doc = await newRequest()
    const made = await act(doc.id, 'CREATE_STYLE', { name: zz('bom shirt'), category: 'Shirt', sizeGroupId: sizeRun, colors })
    assert.equal(made.status, 200, JSON.stringify(made.body))
    return made.body.data
  }
  // A Masters BOM, as the BOM form saves one.
  const bomLine = (componentItemId, qtyPerUnit, unitCost = 100, extra = {}) => ({ componentItemId, qtyPerUnit, unitCost, wastagePercent: 0, sortOrder: 0, ...extra })
  const bomFor = (styleId, colours, lines) =>
    call('POST', '/masters/bom', { styleId, color: colours[0] ?? null, colors: colours, notes: '', lines: lines.map((l, i) => ({ ...l, sortOrder: i })) })

  // ── Masters BOM rules for a style in sampling ───────────────────────────────
  const sample = await styled()
  const draftBom = await bomFor(sample.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5)])
  check('a draft BOM can be made for a style in sampling', () => {
    assert.equal(draftBom.status, 201, JSON.stringify(draftBom.body))
    assert.equal(draftBom.body.data.status, 'DRAFT')
    assert.equal(draftBom.body.data.sampleRecord, false)
  })
  const earlyApprove = draftBom.status === 201 ? await call('PATCH', `/masters/bom/${draftBom.body.data.id}/approve`, {}) : draftBom
  check('a BOM of a style still in sampling is not approved', () => {
    assert.equal(earlyApprove.status, 409, JSON.stringify(earlyApprove.body))
    assert.equal(earlyApprove.body.code, 'STYLE_IN_DEVELOPMENT')
    assert.match(earlyApprove.body.message, /approved after the handover/)
  })
  const prodStyle = await db.style.create({
    data: {
      code: `ZZSB-${stamp}`,
      name: zz('production shirt'),
      brandId: 'sample-brand',
      brandType: (await db.brand.findUniqueOrThrow({ where: { id: 'sample-brand' } })).type,
      category: 'Shirt',
      sizeGroupId: sizeRun,
      colors: ['Black'],
      stage: 'PRODUCTION',
    },
  })
  const prodBom = await bomFor(prodStyle.id, ['Black'], [bomLine('sample-fabric', 1.2)])
  const prodApprove = prodBom.status === 201 ? await call('PATCH', `/masters/bom/${prodBom.body.data.id}/approve`, {}) : prodBom
  check('a production style’s BOM still approves', () => {
    assert.equal(prodBom.status, 201, JSON.stringify(prodBom.body))
    assert.equal(prodApprove.status, 200, JSON.stringify(prodApprove.body))
  })

  // ── The round is made from its BOMs ─────────────────────────────────────────
  const opOf = Object.fromEntries((await db.operation.findMany({ where: { code: { in: ['EX-CUT', 'OP-STI', 'OP-FIN'] } } })).map((o) => [o.code, o]))
  const step = (op) => ({ operationId: op.id, name: '', kind: op.kind, departmentId: '', execution: 'IN_HOUSE', contractorId: null, vendorId: null, instructions: '' })
  const twoColours = [
    { colour: 'White', sizes: [{ sizeId: M, qty: 2 }] },
    { colour: 'Navy', sizes: [{ sizeId: M, qty: 1 }] },
  ]
  const ref = (bom, colours) => ({ bomId: bom.id, version: bom.version, colours })
  const bomA = draftBom.body.data
  const fromBom = await act(sample.id, 'SAVE_DRAFT', { colours: twoColours, boms: [ref(bomA, ['White', 'Navy'])] })
  check('a draft round takes its rows from its BOMs', () => {
    assert.equal(fromBom.status, 200, JSON.stringify(fromBom.body))
    const rows = newest(fromBom.body.data).materials
    assert.deepEqual(rows.map((r) => [r.itemId, r.colour, Number(r.qtyPerPiece), Number(r.plannedQty), r.bomId]), [['sample-fabric', null, 1.5, 4.5, bomA.id]])
  })
  const rowNow = newest(fromBom.body.data).specification.materials[0]
  await act(sample.id, 'SAVE_DRAFT', { materials: [{ ...rowNow, source: 'STORE' }] })
  const changed = await call('PATCH', `/masters/bom/${bomA.id}`, { lines: [{ ...bomLine('sample-fabric', 1.7), sortOrder: 0 }] })
  const followed = await act(sample.id, 'SAVE_DRAFT', {})
  check('a BOM changed in Masters is followed on the next save, row settings kept', () => {
    assert.equal(changed.status, 200, JSON.stringify(changed.body))
    const row = newest(followed.body.data).materials[0]
    assert.deepEqual([Number(row.qtyPerPiece), row.source, row.id], [1.7, 'STORE', rowNow.id])
  })
  const fullSpec = (styleId, over = {}) => ({
    milestone: 'Fit sample',
    styleId,
    construction: 'Straight seam.',
    techPackRef: '',
    patternRef: 'ZZ-PATTERN-v1',
    colours: twoColours,
    measurements: [{ name: 'Chest', sizeId: M, target: 50, tolerance: 0.5, unit: 'cm' }],
    route: [step(opOf['EX-CUT']), step(opOf['OP-STI']), step(opOf['OP-FIN'])],
    materials: [],
    notes: '',
    ...over,
  })
  const halfCovered = await styled()
  const whiteOnly = (await bomFor(halfCovered.styleId, ['White'], [bomLine('sample-fabric', 1.5)])).body.data
  const halfRelease = await act(halfCovered.id, 'RELEASE', fullSpec(halfCovered.styleId, { boms: [ref(whiteOnly, ['White'])] }))
  check('release needs every colour in exactly one BOM', () => {
    assert.notEqual(halfRelease.status, 200, JSON.stringify(halfRelease.body))
    assert.match(halfRelease.body.message, /Navy has no BOM yet/)
  })
  const released = await act(sample.id, 'RELEASE', fullSpec(sample.styleId, { boms: [ref(bomA, ['White', 'Navy'])] }))
  const releasedRows = released.status === 200 ? newest(released.body.data).materials.map((r) => [r.id, Number(r.qtyPerPiece)]) : []
  const recordEdit = await call('PATCH', `/masters/bom/${bomA.id}`, { lines: [{ ...bomLine('sample-fabric', 2), sortOrder: 0 }] })
  const nextVersion = await call('POST', `/masters/bom/${bomA.id}/copy`, { version: '1.1' })
  const afterCopy = await read(sample.id)
  check('a released round’s BOM is its record: changing it is refused, a new version is not', () => {
    assert.equal(released.status, 200, JSON.stringify(released.body))
    assert.equal(recordEdit.status, 409, JSON.stringify(recordEdit.body))
    assert.equal(recordEdit.body.code, 'BOM_SAMPLE_RECORD')
    assert.match(recordEdit.body.message, new RegExp(`record of sample ${sample.number} round 1`))
    assert.equal(nextVersion.status, 201, JSON.stringify(nextVersion.body))
    assert.equal(nextVersion.body.data.version, '1.1')
    assert.deepEqual(newest(afterCopy).materials.map((r) => [r.id, Number(r.qtyPerPiece)]), releasedRows)
  })
  // Review, 16 Dec 2026: only a draft round's BOM is held; a released round keeps its own rows.
  const draftUser = await styled()
  const draftUsed = (await bomFor(draftUser.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5)])).body.data
  await act(draftUser.id, 'SAVE_DRAFT', { colours: twoColours, boms: [ref(draftUsed, ['White', 'Navy'])] })
  const deleteRefused = await call('DELETE', `/masters/bom/${draftUsed.id}`)
  check('a BOM a draft round is made from is not deleted', () => {
    assert.equal(deleteRefused.status, 409, JSON.stringify(deleteRefused.body))
    assert.equal(deleteRefused.body.code, 'BOM_IN_SAMPLE')
  })
  await db.sampleRound.update({ where: { id: newest(afterCopy).id }, data: { state: 'CHANGES_REQUIRED' } })
  const round2 = await act(sample.id, 'NEW_ROUND', 'Sleeve shortened 1 cm')
  const r2Boms = round2.status === 200 ? newest(round2.body.data).specification.boms : null
  const moved = await act(sample.id, 'SAVE_DRAFT', { boms: [ref(nextVersion.body.data, ['White', 'Navy'])] })
  check('a new round starts on the same BOMs, and saving it with the new version moves it', () => {
    assert.equal(round2.status, 200, JSON.stringify(round2.body))
    assert.deepEqual(r2Boms.map((b) => b.bomId), [bomA.id])
    assert.equal(moved.status, 200, JSON.stringify(moved.body))
    const r = newest(moved.body.data)
    assert.equal(r.revision, 2)
    assert.ok(r.materials.length > 0 && r.materials.every((m) => m.bomId === nextVersion.body.data.id))
  })
  const retired = await call('DELETE', `/masters/bom/${bomA.id}`)
  check('a BOM only released rounds were made from can be retired', () => {
    assert.equal(retired.status, 200, JSON.stringify(retired.body))
  })
  // Review fix 3: a round moved to the next version keeps what was set for this sample.
  const movedOn = await styled()
  const mv1 = (await bomFor(movedOn.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5)])).body.data
  const mvSaved = await act(movedOn.id, 'SAVE_DRAFT', { colours: twoColours, boms: [ref(mv1, ['White', 'Navy'])] })
  const mvRow = newest(mvSaved.body.data).specification.materials[0]
  await act(movedOn.id, 'SAVE_DRAFT', { materials: [{ ...mvRow, source: 'STORE', remarks: 'Roll 7' }] })
  const mv2 = (await call('POST', `/masters/bom/${mv1.id}/copy`, { version: '1.1' })).body.data
  const mvMoved = await act(movedOn.id, 'SAVE_DRAFT', { boms: [ref(mv2, ['White', 'Navy'])] })
  check('a round moved to the next version keeps what was set for this sample', () => {
    assert.equal(mvMoved.status, 200, JSON.stringify(mvMoved.body))
    const row = newest(mvMoved.body.data).materials[0]
    assert.deepEqual([row.bomId, row.source, row.remarks, row.id], [mv2.id, 'STORE', 'Roll 7', mvRow.id])
  })
  // Review fix 6: taking the last BOM off clears its rows.
  const lastOff = await act(movedOn.id, 'SAVE_DRAFT', { boms: [] })
  check('taking the last BOM off a round clears its rows', () => {
    assert.equal(lastOff.status, 200, JSON.stringify(lastOff.body))
    assert.deepEqual(newest(lastOff.body.data).materials, [])
  })
  const foreign = await act(halfCovered.id, 'SAVE_DRAFT', { boms: [ref(prodBom.body.data, ['Black'])] })
  check('a BOM of another style is refused', () => {
    assert.equal(foreign.status, 409, JSON.stringify(foreign.body))
    assert.equal(foreign.body.code, 'BOM_NOT_STYLE')
  })
  const detail = await read(sample.id)
  check('the sample shows the BOMs its rounds are made from', () => {
    const b = detail.bomsById?.[bomA.id]
    assert.ok(b, JSON.stringify(Object.keys(detail.bomsById ?? {})))
    assert.equal(b.version, '1.0')
    assert.equal(b.sampleRecord, true)
    assert.equal(b.lines[0].itemName, 'Example Cotton')
  })

  // ── Handover hands the sample's own BOM to Masters ─────────────────────────
  const white = [{ colour: 'White', sizes: [{ sizeId: M, qty: 2 }] }]
  const toHand = await styled(['White'])
  const handBom = (await bomFor(toHand.styleId, ['White'], [bomLine('sample-fabric', 1.5)])).body.data
  const handRel = await act(toHand.id, 'RELEASE', fullSpec(toHand.styleId, { colours: white, boms: [ref(handBom, ['White'])] }))
  assert.equal(handRel.status, 200, JSON.stringify(handRel.body))
  // Judged and costed, straight in the database: the checks before this one cover those steps.
  const handRound = newest(handRel.body.data)
  await db.sampleRound.update({
    where: { id: handRound.id },
    data: { state: 'APPROVED', decision: { colours: { white: { colour: 'White', result: 'APPROVED', conditions: '', buyerName: 'Buyer', evidence: 'mail' } } } },
  })
  await db.sampleRequest.update({ where: { id: toHand.id }, data: { costFinalisedAt: new Date(), costSheet: { total: 0, perPiece: 0, pieces: 2, rounds: [] } } })
  const bomsBefore = await db.bOM.count({ where: { styleId: toHand.styleId } })
  const handed = await act(toHand.id, 'HANDOVER', { boms: [{ colour: 'White', bomId: null }], routingId: null, notes: 'Handed over in the sample BOM check' })
  const bomsAfter = await db.bOM.count({ where: { styleId: toHand.styleId } })
  check('handover links the sample’s own BOM and makes no copy', () => {
    assert.equal(handed.status, 200, JSON.stringify(handed.body))
    assert.equal(bomsAfter, bomsBefore)
    const record = newest(handed.body.data).handover
    assert.equal(record.boms[0].bomId, handBom.id)
    assert.equal(record.boms[0].made, false)
  })
  const rateFix = await call('PATCH', `/masters/bom/${handBom.id}`, { lines: [{ ...bomLine('sample-fabric', 1.5, 120), sortOrder: 0 }] })
  check('after handover Masters may change the sample’s BOM before approving it', () => {
    assert.equal(rateFix.status, 200, JSON.stringify(rateFix.body))
    assert.equal(rateFix.body.data.sampleRecord, false)
  })
  const earlyAccept = await act(toHand.id, 'ACCEPT_HANDOVER', { notes: 'Accept' })
  const lateApprove = await call('PATCH', `/masters/bom/${handBom.id}/approve`, {})
  const accepted = await act(toHand.id, 'ACCEPT_HANDOVER', { notes: 'Accept' })
  check('accept waits for that BOM, which approves once the style is in production', () => {
    assert.notEqual(earlyAccept.status, 200, JSON.stringify(earlyAccept.body))
    assert.equal(earlyAccept.body.code, 'BOM_NOT_APPROVED')
    assert.equal(lateApprove.status, 200, JSON.stringify(lateApprove.body))
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  })

  // ── Old typed lines become a BOM in one step ────────────────────────────────
  const typedLine = (itemId, component, qtyPerPiece, colour = null) => ({
    component, itemId, colour, departmentId: null, qtyPerPiece, wastagePct: 0, requiredQty: 0,
    requiredOverride: false, overrideReason: '', source: 'PURCHASE', estRate: 80, remarks: '',
  })
  const typedAll = await styled()
  await act(typedAll.id, 'SAVE_DRAFT', { colours: twoColours, materials: [typedLine('sample-fabric', 'Body', 1.5)] })
  const itemsOnly = await act(typedAll.id, 'MAKE_SAMPLE_BOM', {}, 'sampling:view,sampling:create,sampling:edit,masters.items:create')
  check('making the BOM from typed lines needs Masters → BOM rights, not any Masters screen', () => {
    assert.notEqual(itemsOnly.status, 200, JSON.stringify(itemsOnly.body))
    assert.match(itemsOnly.body.message, /Masters → BOM rights/)
  })
  const madeOne = await act(typedAll.id, 'MAKE_SAMPLE_BOM', {})
  check('old typed lines become a BOM in one step', () => {
    assert.equal(madeOne.status, 200, JSON.stringify(madeOne.body))
    const r = newest(madeOne.body.data)
    assert.equal(r.specification.boms.length, 1)
    assert.deepEqual(r.materials.map((m) => [m.itemId, m.colour, Number(m.qtyPerPiece), m.bomId]), [['sample-fabric', null, 1.5, r.specification.boms[0].bomId]])
  })
  const typedEach = await styled()
  await act(typedEach.id, 'SAVE_DRAFT', {
    colours: twoColours,
    materials: [typedLine('sample-fabric', 'Body', 1.5), typedLine('sample-button', 'Front', 6, 'Navy')],
  })
  const madeTwo = await act(typedEach.id, 'MAKE_SAMPLE_BOM', {})
  check('per-colour typed lines become a BOM per colour', () => {
    assert.equal(madeTwo.status, 200, JSON.stringify(madeTwo.body))
    const r = newest(madeTwo.body.data)
    assert.deepEqual(r.specification.boms.map((b) => b.colours.join(',')).sort(), ['Navy', 'White'])
    const navy = r.materials.filter((m) => m.colour === 'Navy').map((m) => m.itemId).sort()
    assert.deepEqual(navy, ['sample-button', 'sample-fabric'])
  })

  // ── Masters marks a sample's BOMs ────────────────────────────────────────────
  const listed = await call('GET', `/masters/bom?q=${encodeURIComponent(typedAll.style.code)}`)
  check('the Masters BOM list says a BOM is a sample’s', () => {
    assert.equal(listed.status, 200, JSON.stringify(listed.body))
    const row = listed.body.data.find((b) => b.styleId === typedAll.styleId)
    assert.ok(row, 'no row')
    assert.equal(row.style.stage, 'DEVELOPMENT')
  })

  // ── LD-547: the sample BOM gaps (handover of 16 Dec 2026, §8 items 1–7) ─────
  // 1. A colour in two BOMs: the draft saves, and release names the colour, not a line.
  const twice = await styled()
  const twiceAll = (await bomFor(twice.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5)])).body.data
  const twiceWhite = (await bomFor(twice.styleId, ['White'], [bomLine('sample-fabric', 1.4)])).body.data
  const twiceRefs = [ref(twiceAll, ['White', 'Navy']), ref(twiceWhite, ['White'])]
  const twiceSaved = await act(twice.id, 'SAVE_DRAFT', { colours: twoColours, boms: twiceRefs })
  const twiceRelease = await act(twice.id, 'RELEASE', fullSpec(twice.styleId, { boms: twiceRefs }))
  check('a colour in two BOMs saves as a draft, and release names the colour', () => {
    assert.equal(twiceSaved.status, 200, JSON.stringify(twiceSaved.body))
    assert.notEqual(twiceRelease.status, 200, JSON.stringify(twiceRelease.body))
    assert.match(twiceRelease.body.message, /White is in two BOMs/)
  })

  // 2. A row's expected rate is its BOM line's rate, however often the BOM changes.
  const rated = await styled()
  const ratedBom = (await bomFor(rated.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5, 100)])).body.data
  const ratedSaved = await act(rated.id, 'SAVE_DRAFT', { colours: twoColours, boms: [ref(ratedBom, ['White', 'Navy'])] })
  const ratedFirst = newest(ratedSaved.body.data).materials[0]
  await call('PATCH', `/masters/bom/${ratedBom.id}`, { lines: [{ ...bomLine('sample-fabric', 1.5, 125), sortOrder: 0 }] })
  const ratedFollowed = await act(rated.id, 'SAVE_DRAFT', {})
  const ratedTyped = await act(rated.id, 'SAVE_DRAFT', {
    materials: [{ ...newest(ratedFollowed.body.data).specification.materials[0], estRate: 90 }],
  })
  check('a row’s expected rate follows its BOM line’s rate', () => {
    assert.equal(Number(ratedFirst.estRate), 100)
    assert.equal(Number(newest(ratedFollowed.body.data).materials[0].estRate), 125)
    assert.equal(ratedTyped.status, 200, JSON.stringify(ratedTyped.body))
    assert.equal(Number(newest(ratedTyped.body.data).materials[0].estRate), 125)
  })

  // 3. A one-colour round's rows are for every colour; a second colour keeps what was set on them.
  const grown = await styled()
  const grownBom = (await bomFor(grown.styleId, ['White'], [bomLine('sample-fabric', 1.5)])).body.data
  const whiteMade = [
    { colour: 'White', sizes: [{ sizeId: M, qty: 2 }] },
    { colour: 'Navy', sizes: [{ sizeId: M, qty: 0 }] },
  ]
  const grownSaved = await act(grown.id, 'SAVE_DRAFT', { colours: whiteMade, boms: [ref(grownBom, ['White'])] })
  const grownRow = newest(grownSaved.body.data).specification.materials[0]
  await act(grown.id, 'SAVE_DRAFT', { materials: [{ ...grownRow, source: 'STORE', remarks: 'Roll 9' }] })
  const grownTwo = await act(grown.id, 'SAVE_DRAFT', { colours: twoColours })
  check('a second colour added to a one-colour round keeps its rows’ settings', () => {
    assert.equal(grownRow.colour, null)
    assert.equal(grownTwo.status, 200, JSON.stringify(grownTwo.body))
    const rows = newest(grownTwo.body.data).materials
    assert.deepEqual(rows.map((r) => [r.id, r.colour, r.source, r.remarks]), [[grownRow.id, 'White', 'STORE', 'Roll 9']])
  })

  // 4. Making the BOM from typed lines, as Masters makes one.
  const zeroed = await styled()
  await act(zeroed.id, 'SAVE_DRAFT', {
    colours: twoColours,
    materials: [typedLine('sample-fabric', 'Body', 1.5), typedLine('sample-button', 'Front', 0)],
  })
  const zeroMade = await act(zeroed.id, 'MAKE_SAMPLE_BOM', {})
  const zeroBoms = await db.bOM.count({ where: { styleId: zeroed.styleId } })
  check('a typed line with no quantity is named, and no BOM is made', () => {
    assert.notEqual(zeroMade.status, 200, JSON.stringify(zeroMade.body))
    assert.match(zeroMade.body.message, /Line 2/)
    assert.equal(zeroBoms, 0)
  })
  const clashing = await styled()
  const navyOwn = (await bomFor(clashing.styleId, ['Navy'], [bomLine('sample-fabric', 1.2)])).body.data
  await act(clashing.id, 'SAVE_DRAFT', { colours: twoColours, materials: [typedLine('sample-fabric', 'Body', 1.5)] })
  const clashMade = await act(clashing.id, 'MAKE_SAMPLE_BOM', {})
  const madeBom =
    clashMade.status === 200
      ? await db.bOM.findUnique({ where: { id: newest(clashMade.body.data).specification.boms[0].bomId } })
      : null
  check('a BOM made from typed lines takes a version no other BOM of its colours has', () => {
    assert.equal(clashMade.status, 200, JSON.stringify(clashMade.body))
    assert.notEqual(madeBom.version, navyOwn.version)
  })
  check('a BOM made from typed lines carries its cost, as Masters works it out', () => {
    assert.equal(Number(madeBom.totalCost), 120)
    assert.equal(Number(madeBom.costPerPiece), 120)
  })
  const madeAudit = madeBom ? await db.auditLog.count({ where: { entityType: 'BOM', entityId: madeBom.id } }) : 0
  check('a BOM made from typed lines is in the Masters audit', () => assert.ok(madeAudit > 0))
  const carried = await styled()
  await act(carried.id, 'SAVE_DRAFT', {
    colours: twoColours,
    materials: [
      { ...typedLine('sample-fabric', '', 1.5), source: 'STORE', remarks: 'Roll 4' },
      { ...typedLine('sample-button', 'Front', 6, 'Navy'), remarks: 'Horn' },
    ],
  })
  const carriedMade = await act(carried.id, 'MAKE_SAMPLE_BOM', {})
  check('what was set on typed lines stays on every row their BOMs give', () => {
    assert.equal(carriedMade.status, 200, JSON.stringify(carriedMade.body))
    const rows = newest(carriedMade.body.data).materials
      .map((r) => [r.itemId, r.colour, r.source, r.remarks])
      .sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`))
    assert.deepEqual(rows, [
      ['sample-button', 'Navy', 'PURCHASE', 'Horn'],
      ['sample-fabric', 'Navy', 'STORE', 'Roll 4'],
      ['sample-fabric', 'White', 'STORE', 'Roll 4'],
    ])
  })
  const unmade = await styled()
  await act(unmade.id, 'SAVE_DRAFT', {
    colours: whiteMade,
    materials: [typedLine('sample-fabric', 'Body', 1.5), typedLine('sample-button', 'Front', 6, 'Navy')],
  })
  const unmadeMade = await act(unmade.id, 'MAKE_SAMPLE_BOM', {})
  check('lines for a colour with no pieces are named when they are left out', () => {
    assert.equal(unmadeMade.status, 200, JSON.stringify(unmadeMade.body))
    assert.match((unmadeMade.body.warnings ?? []).join(' '), /Navy/)
  })

  // 5. A style change from the sample keeps its draft BOMs true, by the Masters rules.
  const sized = await styled()
  const sizedBom = await bomFor(sized.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5, 100, { sizes: [{ sizeId: M, qtyPerUnit: 1.6 }] })])
  const runMoved = await act(sized.id, 'UPDATE_STYLE', { sizeGroupId: 'sample-chest-sizes' })
  check('a size run is not changed under a BOM with quantities by size', () => {
    assert.equal(sizedBom.status, 201, JSON.stringify(sizedBom.body))
    assert.notEqual(runMoved.status, 200, JSON.stringify(runMoved.body))
    assert.equal(runMoved.body.code, 'STYLE_SIZE_RUN_IN_USE')
  })
  const coloured = await styled()
  await bomFor(coloured.styleId, ['Navy'], [bomLine('sample-fabric', 1.5)])
  const navyOff = await act(coloured.id, 'UPDATE_STYLE', { colors: ['White'] })
  check('a colour is not taken off the style while a BOM is for it', () => {
    assert.notEqual(navyOff.status, 200, JSON.stringify(navyOff.body))
    assert.equal(navyOff.body.code, 'STYLE_COLOUR_IN_USE')
  })

  // 6. The BOM form's new version is saved in one call (create from the version it revises),
  // so a refused save leaves no version behind; a BOM joins the round by saving the BOM list alone.
  const revised = await styled()
  const revBase = (await bomFor(revised.styleId, ['White', 'Navy'], [bomLine('sample-fabric', 1.5)])).body.data
  const revise = (lines) =>
    call('POST', '/masters/bom', { styleId: revised.styleId, copiedFromId: revBase.id, version: '1.1', color: 'White', colors: ['White', 'Navy'], notes: '', lines })
  const badRevise = await revise([{ ...bomLine('sample-fabric', 0), sortOrder: 0 }])
  const afterBad = await db.bOM.count({ where: { styleId: revised.styleId } })
  const goodRevise = await revise([{ ...bomLine('sample-fabric', 1.6), sortOrder: 0 }])
  check('a refused new version leaves no BOM behind; an accepted one names its source', () => {
    assert.notEqual(badRevise.status, 201, JSON.stringify(badRevise.body))
    assert.equal(afterBad, 1)
    assert.equal(goodRevise.status, 201, JSON.stringify(goodRevise.body))
    assert.deepEqual([goodRevise.body.data.version, goodRevise.body.data.copiedFromId], ['1.1', revBase.id])
  })
  const sizedSource = await call('POST', '/masters/bom', { styleId: revised.styleId, baseSizeId: M, color: 'White', colors: ['White'], notes: '', lines: [{ ...bomLine('sample-fabric', 1.5), sortOrder: 0 }] })
  const clearedCopy =
    sizedSource.status === 201
      ? await call('POST', '/masters/bom', { styleId: revised.styleId, copiedFromId: sizedSource.body.data.id, baseSizeId: null, routingId: null, color: 'White', colors: ['White'], notes: '', lines: [{ ...bomLine('sample-fabric', 1.5), sortOrder: 0 }] })
      : sizedSource
  const keptCopy =
    sizedSource.status === 201
      ? await call('POST', '/masters/bom', { styleId: revised.styleId, copiedFromId: sizedSource.body.data.id, color: 'White', colors: ['White'], notes: '', lines: [{ ...bomLine('sample-fabric', 1.5), sortOrder: 0 }] })
      : sizedSource
  check('a new version takes its source’s base size unless it is cleared', () => {
    assert.equal(clearedCopy.status, 201, JSON.stringify(clearedCopy.body))
    assert.equal(clearedCopy.body.data.baseSizeId, null)
    assert.equal(keptCopy.status, 201, JSON.stringify(keptCopy.body))
    assert.equal(keptCopy.body.data.baseSizeId, M)
  })
  await act(revised.id, 'SAVE_DRAFT', { colours: twoColours })
  const joined = goodRevise.status === 201 ? await act(revised.id, 'SAVE_DRAFT', { boms: [ref(goodRevise.body.data, ['White', 'Navy'])] }) : goodRevise
  check('a BOM joins the round by saving the BOM list alone', () => {
    assert.equal(joined.status, 200, JSON.stringify(joined.body))
    const rows = newest(joined.body.data).materials
    assert.ok(rows.length && rows.every((r) => r.bomId === goodRevise.body.data.id))
  })

  // 7. Handover says so when the BOM a colour was made from is obsolete in Masters.
  const retiredOwn = await styled(['White'])
  const retiredBom = (await bomFor(retiredOwn.styleId, ['White'], [bomLine('sample-fabric', 1.5)])).body.data
  const retRel = await act(retiredOwn.id, 'RELEASE', fullSpec(retiredOwn.styleId, { colours: white, boms: [ref(retiredBom, ['White'])] }))
  assert.equal(retRel.status, 200, JSON.stringify(retRel.body))
  await db.sampleRound.update({
    where: { id: newest(retRel.body.data).id },
    data: { state: 'APPROVED', decision: { colours: { white: { colour: 'White', result: 'APPROVED', conditions: '', buyerName: 'Buyer', evidence: 'mail' } } } },
  })
  await db.sampleRequest.update({ where: { id: retiredOwn.id }, data: { costFinalisedAt: new Date(), costSheet: { total: 0, perPiece: 0, pieces: 2, rounds: [] } } })
  const retire = await call('DELETE', `/masters/bom/${retiredBom.id}`)
  const retHand = await act(retiredOwn.id, 'HANDOVER', { boms: [{ colour: 'White', bomId: null }], routingId: null, notes: 'Handover with a retired BOM' })
  check('handover names the obsolete BOM a colour was made from', () => {
    assert.equal(retire.status, 200, JSON.stringify(retire.body))
    assert.notEqual(retHand.status, 200, JSON.stringify(retHand.body))
    assert.match(retHand.body.message, /White was made from v1\.0/)
    assert.match(retHand.body.message, /obsolete/)
  })

  console.log(`\n${passed} sample BOM checks passed on local lderp_sampling.`)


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
