// Material "From our store" (1 Dec 2026): a sample line taken from what a main
// store already holds, at that store's rate, with no purchase order.
// Local lderp_sampling only, through the real routes; leaves its rows (Prepare clears them).
const assert = require('node:assert/strict')
process.env.DATABASE_URL ||= 'postgresql://postgres@127.0.0.1:55439/lderp_sampling?schema=ld_erp'
const target = new URL(process.env.DATABASE_URL)
if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/lderp_sampling')
  throw Error('Store material checks require local lderp_sampling')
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
const { assertSampleLines } = require('../apps/api/src/services/sampleSourcing.service.ts')
const { balanceOf } = require('../apps/api/src/services/stock.service.ts')
const { ZodError } = require('zod')

let passed = 0,
  server
const check = (label, fn) => {
  fn()
  passed++
  console.log('PASS ' + label)
}
const SAMPLE_STORE = 'sample-room-store'
const GENERAL_STORE = 'sample-store'
// Sampling rights alone, as the merchandiser holds them: no inventory rights.
const MERCH = 'sampling:view,sampling:create,sampling:edit'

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
  const M = 'sample-size-M'
  // An item of its own, so no other check's stock of it is on the rack.
  const brandButton = await db.item.create({
    data: {
      code: 'EX-BRB-' + stamp,
      name: 'Brand-only button ' + stamp,
      type: 'TRIM',
      categoryId: 'sample-category-trims',
      uomId: 'sample-uom-pcs',
      // Counted whole, as pieces are.
      decimalPlaces: 0,
    },
  })
  const opOf = Object.fromEntries(
    (await db.operation.findMany({ where: { code: { in: ['EX-CUT', 'OP-STI'] } } })).map((o) => [o.code, o])
  )
  const step = (op) => ({ operationId: op.id, name: '', kind: op.kind, departmentId: '', execution: 'IN_HOUSE', contractorId: null, vendorId: null, instructions: '' })
  const line = (component, itemId, qtyPerPiece, source) => ({
    component,
    itemId,
    colour: null,
    departmentId: null,
    qtyPerPiece,
    wastagePct: 0,
    requiredQty: 0,
    requiredOverride: false,
    overrideReason: '',
    source,
    estRate: null,
    remarks: '',
  })
  const spec = {
    milestone: 'Fit sample',
    styleId: 'sample-style',
    construction: 'Straight seam.',
    techPackRef: 'EXAMPLE-TECH-v1',
    patternRef: 'EXAMPLE-PATTERN-v1',
    colours: [{ colour: 'White', sizes: [{ sizeId: M, qty: 2 }] }],
    measurements: [{ name: 'Chest', sizeId: M, target: 50, tolerance: 0.5, unit: 'cm' }],
    route: [step(opOf['EX-CUT']), step(opOf['OP-STI'])],
    materials: [
      line('Body', 'sample-fabric', 2.5, 'PURCHASE'),
      // A similar poplin already on the main store's rack: 1 m a piece, 2 m in all.
      line('Facing', 'sample-fabric-2', 1, 'STORE'),
      // Buttons on the rack, all of them assigned to our own brand: none central.
      line('Front', brandButton.id, 8, 'STORE'),
    ],
    notes: 'Fictional store material check',
  }

  // What the main store holds: 10 m of poplin, central, at ₹80; 20 buttons, all assigned to a brand.
  const rack = (itemId, qty, rate, brandId) =>
    db.stockLedger.create({
      data: {
        itemId,
        warehouseId: GENERAL_STORE,
        transactionType: 'OPENING',
        referenceType: 'STORE_MATERIAL_CHECK',
        referenceId: 'rack-' + stamp,
        inQty: qty,
        outQty: 0,
        closingStock: qty,
        unitRate: rate,
        brandId,
      },
    })
  const central = async (itemId) =>
    (await db.$transaction((tx) => balanceOf(tx, { itemId, warehouseId: GENERAL_STORE, brandId: null }))).qty
  const poplinBefore = await central('sample-fabric-2')
  await rack('sample-fabric-2', 10, 80, null)
  await rack(brandButton.id, 20, 2, 'sample-own-brand')

  let doc = (
    await call('POST', '/sampling', {
      clientKey: crypto.randomUUID(),
      title: `Store material ${stamp}`,
      customerId: 'sample-buyer',
      brandId: 'sample-brand',
      owner: 'Test manager',
      brief: 'Two sample shirts, facing from the store.',
      buyerRef: 'EXAMPLE-REF',
      requiredAt: null,
    })
  ).body.data
  const act = async (action, data = {}, status = 200, perms) => {
    const r = await call('POST', `/sampling/${doc.id}/actions`, { version: doc.version, roundId: doc.rounds[0].id, action, data }, perms)
    assert.equal(r.status, status, JSON.stringify(r.body))
    if (status === 200) doc = r.body.data
    return r
  }
  await act('LINK_STYLE', { styleId: 'sample-style' })
  await act('RELEASE', spec)
  const mat = (itemId) => doc.rounds[0].materials.find((m) => m.itemId === itemId)
  const poplin = mat('sample-fabric-2')
  const buttons = mat(brandButton.id)
  const fabric = mat('sample-fabric')

  const row = await db.sampleMaterial.findUnique({ where: { id: poplin.id }, select: { source: true, ownership: true, plannedQty: true } })
  check('a spec line can say From our store', () => {
    assert.equal(poplin.source, 'STORE')
    assert.equal(row.source, 'STORE')
    assert.equal(row.ownership, 'OWNED')
    assert.equal(Number(row.plannedQty), 2)
  })

  const needs = await call('GET', `/sampling/needs?requestId=${doc.id}`)
  const link = await db
    .$transaction((tx) => assertSampleLines(tx, [{ sampleMaterialId: poplin.id, qty: 2, itemId: 'sample-fabric-2' }], { isService: false }))
    .catch((e) => e)
  check('a store line is not something to buy', () => {
    assert.equal(needs.status, 200)
    const ids = needs.body.data.needs.map((n) => n.sampleMaterialId)
    assert.ok(ids.includes(fabric.id), 'the bought line is a need')
    assert.ok(!ids.includes(poplin.id) && !ids.includes(buttons.id), 'store lines are not needs')
    assert.equal(link.code, 'SAMPLE_FROM_STORE')
    assert.match(link.message, /comes from our store/)
  })

  const stock = await call('GET', `/sampling/${doc.id}/store-stock?itemId=sample-fabric-2`, undefined, MERCH)
  check('free stock per store', () => {
    assert.equal(stock.status, 200, JSON.stringify(stock.body))
    const main = stock.body.data.find((s) => s.id === GENERAL_STORE)
    assert.deepEqual(main, { id: GENERAL_STORE, name: 'Example Store', qty: poplinBefore + 10, held: 0, free: poplinBefore + 10 })
    assert.ok(!stock.body.data.some((s) => s.id === SAMPLE_STORE), 'sample stores are not offered')
  })

  const fromSampleStore = await act('MATERIAL', { materialId: poplin.id, kind: 'ISSUE', qty: 1.5, reason: 'Facing', warehouseId: SAMPLE_STORE }, 409, MERCH)
  const boughtFromMain = await act('MATERIAL', { materialId: fabric.id, kind: 'ISSUE', qty: 1, reason: 'Body', warehouseId: GENERAL_STORE }, 409, MERCH)
  await act('MATERIAL', { materialId: poplin.id, kind: 'ISSUE', qty: 1.5, reason: 'Facing', warehouseId: GENERAL_STORE }, 200, MERCH)
  const issued = mat('sample-fabric-2')
  check('issued from a main store, not a sample store; a bought line the other way round', () => {
    assert.equal(fromSampleStore.body.code, 'NOT_GENERAL_STORE')
    assert.match(fromSampleStore.body.message, /main store/)
    assert.equal(boughtFromMain.body.code, 'NOT_SAMPLE_STORE')
    assert.equal(Number(issued.issuedQty), 1.5)
    assert.equal(issued.warehouseId, GENERAL_STORE)
  })

  const overPlan = await act('MATERIAL', { materialId: poplin.id, kind: 'ISSUE', qty: 1, reason: 'More', warehouseId: GENERAL_STORE }, 409, MERCH)
  check('no more than the line plans', () => {
    assert.equal(overPlan.body.code, 'STORE_PLAN')
    assert.match(overPlan.body.message, /0\.5/)
  })

  // Everything else on the rack kept aside for a requisition: nothing free for the sample.
  const dept = await db.department.findUnique({ where: { code: 'FIN' } })
  const mr = await db.materialRequisition.create({ data: { mrNumber: 'MR-STORE-CHECK-' + stamp, departmentId: dept.id } })
  const free = (await call('GET', `/sampling/${doc.id}/store-stock?itemId=sample-fabric-2`)).body.data.find((s) => s.id === GENERAL_STORE).free
  const mrLine = await db.materialRequisitionLine.create({ data: { mrId: mr.id, itemId: 'sample-fabric-2', requestedQty: free, warehouseId: GENERAL_STORE } })
  const hold = await db.stockReservation.create({
    data: { mrId: mr.id, mrLineId: mrLine.id, itemId: 'sample-fabric-2', warehouseId: GENERAL_STORE, reservedQty: free, qty: free },
  })
  const heldOut = await act('MATERIAL', { materialId: poplin.id, kind: 'ISSUE', qty: 0.5, reason: 'Rest', warehouseId: GENERAL_STORE }, 400, MERCH)
  const shown = (await call('GET', `/sampling/${doc.id}/store-stock?itemId=sample-fabric-2`)).body.data.find((s) => s.id === GENERAL_STORE)
  await db.stockReservation.delete({ where: { id: hold.id } })
  await act('MATERIAL', { materialId: poplin.id, kind: 'ISSUE', qty: 0.5, reason: 'Rest', warehouseId: GENERAL_STORE }, 200, MERCH)
  check('stock kept aside is not taken', () => {
    assert.equal(heldOut.body.code, 'RESERVED_STOCK')
    assert.equal(shown.held, free)
    assert.equal(shown.free, 0)
  })

  const brandOnly = await act('MATERIAL', { materialId: buttons.id, kind: 'ISSUE', qty: 4, reason: 'Buttons', warehouseId: GENERAL_STORE }, 400, MERCH)
  check('a brand’s share is not taken', () => {
    assert.match(brandOnly.body.message, /central/)
  })

  const elsewhere = await act('MATERIAL', { materialId: poplin.id, kind: 'RETURN', qty: 0.5, reason: 'Left', warehouseId: SAMPLE_STORE }, 409, MERCH)
  const beforeReturn = await central('sample-fabric-2')
  await act('MATERIAL', { materialId: poplin.id, kind: 'RETURN', qty: 0.5, reason: 'Left over', warehouseId: GENERAL_STORE }, 200, MERCH)
  const afterReturn = await central('sample-fabric-2')
  check('returned to the same store with sampling rights', () => {
    assert.equal(elsewhere.body.code, 'OTHER_STORE')
    assert.equal(Math.round((afterReturn - beforeReturn) * 1000) / 1000, 0.5)
    assert.equal(Number(mat('sample-fabric-2').returnedQty), 0.5)
  })

  await act('MATERIAL', { materialId: poplin.id, kind: 'USE', qty: 1.5, reason: 'Facing cut' }, 200, MERCH)
  const cost = await call('GET', `/sampling/${doc.id}/cost`)
  check('store material on the cost sheet at the store’s rate', () => {
    assert.equal(cost.status, 200, JSON.stringify(cost.body))
    const sheet = cost.body.data.live
    const costed = sheet.rounds[0].materials.find((m) => m.materialId === poplin.id)
    assert.equal(costed.basis, 'STORE')
    assert.equal(costed.rate, 80)
    assert.equal(costed.amount, 120)
  })

  // Pieces are whole: a main store's buttons are never left at 18.5.
  await rack(brandButton.id, 5, 2, null)
  const halfOut = await act('MATERIAL', { materialId: buttons.id, kind: 'ISSUE', qty: 1.5, reason: 'Half', warehouseId: GENERAL_STORE }, 400, MERCH)
  await act('MATERIAL', { materialId: buttons.id, kind: 'ISSUE', qty: 2, reason: 'Two', warehouseId: GENERAL_STORE }, 200, MERCH)
  const halfBack = await act('MATERIAL', { materialId: buttons.id, kind: 'RETURN', qty: 0.5, reason: 'Half back' }, 400, MERCH)
  check('pieces from our store are whole', () => {
    assert.equal(halfOut.body.code, 'QTY_NOT_IN_UNIT')
    assert.equal(halfBack.body.code, 'QTY_NOT_IN_UNIT')
  })

  // ── The two-person path: a draft saved, then released as the screen shows it ──
  // The same fabric twice: bought for the body, a similar length from our store for the facing.
  let two = (
    await call('POST', '/sampling', {
      clientKey: crypto.randomUUID(),
      title: `Store material draft ${stamp}`,
      customerId: 'sample-buyer',
      brandId: 'sample-brand',
      owner: 'Test manager',
      brief: 'Saved as a draft first.',
      buyerRef: 'EXAMPLE-REF',
      requiredAt: null,
    })
  ).body.data
  const act2 = async (action, data = {}, status = 200, perms) => {
    const r = await call('POST', `/sampling/${two.id}/actions`, { version: two.version, roundId: two.rounds[0].id, action, data }, perms)
    assert.equal(r.status, status, JSON.stringify(r.body))
    if (status === 200) two = r.body.data
    return r
  }
  await act2('LINK_STYLE', { styleId: 'sample-style' })
  await act2('SAVE_DRAFT', {
    ...spec,
    materials: [line('Body', 'sample-fabric', 2.5, 'PURCHASE'), line('Facing', 'sample-fabric', 1, 'STORE')],
  })
  const drafted = two.rounds[0].specification.materials.map((m) => [m.component, m.source])
  // The approver opens the draft as saved and releases it.
  await act2('RELEASE', two.rounds[0].specification)
  const released = await db.sampleMaterial.findMany({
    where: { roundId: two.rounds[0].id },
    orderBy: { sequence: 'asc' },
    select: { component: true, source: true },
  })
  check('a store line stays From our store through a saved draft and its release', () => {
    assert.deepEqual(drafted, [
      ['Body', 'PURCHASE'],
      ['Facing', 'STORE'],
    ])
    assert.deepEqual(
      released.map((m) => [m.component, m.source]),
      [
        ['Body', 'PURCHASE'],
        ['Facing', 'STORE'],
      ]
    )
    assert.deepEqual(
      two.rounds[0].specification.materials.map((m) => m.source),
      ['PURCHASE', 'STORE']
    )
  })

  const facing = two.rounds[0].materials.find((m) => m.component === 'Facing')
  const body = two.rounds[0].materials.find((m) => m.component === 'Body')
  check('a store line takes nothing of the purchase cover', () => {
    assert.deepEqual(two.pool.lines[facing.id], { remaining: 2, fromPool: 0, awaited: 0, toBuy: 0 })
    assert.equal(two.pool.lines[body.id].toBuy, 5)
  })

  // ── Only a main store: never QC hold, rejects, scrap, transit, a floor or an outside unit ──
  const shutStore = async (kind) => {
    const w = await db.warehouse.create({
      data: { code: `EX-${kind}-${stamp}`.slice(0, 30), name: `Example ${kind} ${stamp}`, companyId: 'sample-company', kind },
    })
    await db.stockLedger.create({
      data: { itemId: 'sample-fabric', warehouseId: w.id, transactionType: 'OPENING', referenceType: 'STORE_MATERIAL_CHECK', referenceId: 'shut-' + stamp, inQty: 10, outQty: 0, closingStock: 10, unitRate: 70 },
    })
    return w
  }
  const qcHold = await shutStore('QC_HOLD')
  const floor = await shutStore('WIP')
  const offered = (await call('GET', `/sampling/${two.id}/store-stock?itemId=sample-fabric`)).body.data.map((s) => s.id)
  const fromQc = await act2('MATERIAL', { materialId: facing.id, kind: 'ISSUE', qty: 1, reason: 'Facing', warehouseId: qcHold.id }, 409, MERCH)
  const fromFloor = await act2('MATERIAL', { materialId: facing.id, kind: 'ISSUE', qty: 1, reason: 'Facing', warehouseId: floor.id }, 409, MERCH)
  check('only a main store gives material from our store', () => {
    assert.ok(offered.includes(GENERAL_STORE), 'the main store is offered')
    assert.ok(!offered.includes(qcHold.id) && !offered.includes(floor.id), 'QC hold and floors are not offered')
    assert.equal(fromQc.body.code, 'STORE_NOT_OFFERED')
    assert.equal(fromFloor.body.code, 'NOT_GENERAL_STORE')
    assert.match(fromFloor.body.message, /production/)
  })

  // ── Several lines in one go: issue the round's material, then record what was used ──
  const snap = await db.item.create({
    data: {
      code: 'EX-SNP-' + stamp,
      name: 'Snap button ' + stamp,
      type: 'TRIM',
      categoryId: 'sample-category-trims',
      uomId: 'sample-uom-pcs',
      decimalPlaces: 0,
    },
  })
  await rack(snap.id, 20, 2, null)
  let bulk = (
    await call('POST', '/sampling', {
      clientKey: crypto.randomUUID(),
      title: `Material in one go ${stamp}`,
      customerId: 'sample-buyer',
      brandId: 'sample-brand',
      owner: 'Test manager',
      brief: 'Everything issued in one save.',
      buyerRef: 'EXAMPLE-REF',
      requiredAt: null,
    })
  ).body.data
  const act3 = async (action, data = {}) => {
    const r = await call('POST', `/sampling/${bulk.id}/actions`, { version: bulk.version, roundId: bulk.rounds[0].id, action, data })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    bulk = r.body.data
  }
  await act3('LINK_STYLE', { styleId: 'sample-style' })
  await act3('RELEASE', {
    ...spec,
    materials: [line('Facing', 'sample-fabric-2', 1, 'STORE'), { ...line('Placket', snap.id, 3, 'STORE'), colour: 'White' }],
  })
  const lineOf = (component) => bulk.rounds[0].materials.find((m) => m.component === component)
  const facingLine = lineOf('Facing')
  const snapLine = lineOf('Placket')
  check('a line says how finely its material is counted, so the screen fills in whole pieces', () => {
    assert.equal(snapLine.item.decimalPlaces, 0)
    assert.ok('decimalPlaces' in facingLine.item.uom)
  })
  const batch = async (lines, status, version = bulk.version, note) => {
    const r = await call(
      'POST',
      `/sampling/${bulk.id}/materials`,
      { version, roundId: bulk.rounds[0].id, lines, ...(note ? { note } : {}) },
      MERCH
    )
    assert.equal(r.status, status, JSON.stringify(r.body))
    if (status === 200) bulk = r.body.data
    return r
  }
  const issueAll = (snaps) => [
    { materialId: facingLine.id, kind: 'ISSUE', qty: 2, warehouseId: GENERAL_STORE },
    { materialId: snapLine.id, kind: 'ISSUE', qty: snaps, warehouseId: GENERAL_STORE },
  ]

  const versionBefore = bulk.version
  const tooMany = await batch(issueAll(7), 409)
  const untouched = await db.sampleMaterial.findMany({
    where: { id: { in: [facingLine.id, snapLine.id] } },
    select: { issuedQty: true },
  })
  check('one line wrong: nothing is issued, and the message names the line', () => {
    assert.equal(tooMany.body.code, 'STORE_PLAN')
    assert.match(tooMany.body.message, /^Placket \(White\): /)
    assert.deepEqual(untouched.map((m) => Number(m.issuedQty)), [0, 0])
    assert.equal(bulk.version, versionBefore)
  })

  const stale = await batch(issueAll(6), 409, versionBefore - 1)
  check('a batch on an old copy of the sample is refused', () => {
    assert.equal(stale.body.code, 'STALE_SAMPLE')
  })

  await batch(issueAll(6), 200)
  const issuedEvents = await db.sampleEvent.findMany({
    where: { requestId: bulk.id, action: 'MATERIAL' },
    orderBy: { version: 'asc' },
  })
  check('every line issued in one save, each recorded as usual', () => {
    assert.equal(Number(lineOf('Facing').issuedQty), 2)
    assert.equal(Number(lineOf('Placket').issuedQty), 6)
    assert.equal(lineOf('Placket').warehouseId, GENERAL_STORE)
    assert.equal(bulk.version, versionBefore + 2)
    assert.deepEqual(issuedEvents.map((e) => [e.detail.data.kind, e.detail.data.reason]), [
      ['ISSUE', 'Issued for the sample'],
      ['ISSUE', 'Issued for the sample'],
    ])
  })

  await batch(
    [
      { materialId: facingLine.id, kind: 'USE', qty: 1.8 },
      { materialId: facingLine.id, kind: 'WASTE', qty: 0.2 },
      { materialId: snapLine.id, kind: 'USE', qty: 6 },
    ],
    200,
    bulk.version,
    'Cut and stitched'
  )
  const useEvents = await db.sampleEvent.findMany({
    where: { requestId: bulk.id, action: 'MATERIAL', version: { gt: versionBefore + 2 } },
    orderBy: { version: 'asc' },
  })
  check('what was used and wasted, for every line in one save', () => {
    assert.equal(Number(lineOf('Facing').usedQty), 1.8)
    assert.equal(Number(lineOf('Facing').wasteQty), 0.2)
    assert.equal(Number(lineOf('Placket').usedQty), 6)
    assert.deepEqual(useEvents.map((e) => e.detail.data.reason), ['Cut and stitched', 'Cut and stitched', 'Cut and stitched'])
  })

  const empty = await batch([], 400)
  const huge = await batch(Array.from({ length: 101 }, () => ({ materialId: facingLine.id, kind: 'USE', qty: 0.001 })), 400)
  check('an empty batch, or one of over 100 entries, is refused', () => {
    assert.equal(empty.status, 400)
    assert.equal(huge.status, 400)
  })

  server.close()
  console.log(`${passed} store material checks passed on local lderp_sampling. Shared database never accessed.`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
    server?.close()
  })
  .finally(() => db.$disconnect())
