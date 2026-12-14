/**
 * Checks Book GRN — one goods receipt against several POs of one supplier
 * (design: docs/superpowers/specs/2026-12-11-book-grn-multi-po-design.md) — against a
 * running API and the private test copy `lderp_register` only. Refuses any other
 * database. Each run makes its own ZZTEST items, orders and receipts, named with the time.
 * From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_register?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *   npx tsx ../../tools/check-book-grn.ts [--only=schema,create,lots,challan,once,correct,reads,bills,chain]
 */
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5108/api').replace(/\/+$/, '')
const only = (process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? '').split(',').filter(Boolean)
const runs = (section: string) => !only.length || only.includes(section)
let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
export type Res = { status: number; body: any }
let token = ''
export async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
async function login(email: string, password: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const j: any = await r.json().catch(() => null)
  return (j?.accessToken ?? j?.data?.accessToken ?? '') as string
}
/** Runs `fn` inside a transaction that is always rolled back: what it writes never stays. */
async function rolledBack<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const SENTINEL = Symbol('rollback')
  let out: T | undefined
  try {
    await prisma.$transaction(async (tx) => {
      out = await fn(tx)
      throw SENTINEL
    })
  } catch (e) {
    if (e !== SENTINEL) throw e
  }
  return out as T
}
const n = (rows: Array<{ n: number | bigint }>) => Number(rows[0]?.n ?? -1)

// ── schema: the database change (Task 1) ─────────────────────────────────────

async function schemaSection() {
  console.log('\n── schema')
  try {
    const missing = n(await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ld_erp.grn WHERE "supplierId" IS NULL`))
    const differ = n(await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM ld_erp.grn g JOIN ld_erp.purchase_orders p ON p.id = g."poId" WHERE g."supplierId" IS DISTINCT FROM p."supplierId"`))
    check("every GRN has supplierId = its PO's supplierId", missing === 0 && differ === 0, { missing, differ })
  } catch (e) { check("every GRN has supplierId = its PO's supplierId", false, String(e).slice(0, 200)) }

  try {
    const po = (await prisma.$queryRawUnsafe<Array<{ id: string; supplierId: string }>>(
      `SELECT id, "supplierId" FROM ld_erp.purchase_orders WHERE "deletedAt" IS NULL LIMIT 1`))[0]
    const got = await rolledBack(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO ld_erp.grn (id, "grnNumber", "poId", "updatedAt") VALUES ('zztest-trigger', 'ZZTEST-TRIGGER', $1, now())`, po.id)
      return (await tx.$queryRawUnsafe(`SELECT "supplierId" FROM ld_erp.grn WHERE id = 'zztest-trigger'`))[0]?.supplierId as string | null
    })
    check("inserting a GRN without supplierId takes the PO's supplier", got === po.supplierId, { got, want: po.supplierId })
  } catch (e) { check("inserting a GRN without supplierId takes the PO's supplier", false, String(e).slice(0, 200)) }

  try {
    const sup = (await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM ld_erp.suppliers LIMIT 1`))[0]
    const got = await rolledBack(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO ld_erp.grn (id, "grnNumber", "poId", "supplierId", "updatedAt") VALUES ('zztest-nopo', 'ZZTEST-NOPO', NULL, $1, now())`, sup.id)
      return (await tx.$queryRawUnsafe(`SELECT "poId", "supplierId" FROM ld_erp.grn WHERE id = 'zztest-nopo'`))[0]
    })
    check('grn.poId accepts NULL', !!got && got.poId === null && got.supplierId === sup.id, got)
  } catch (e) { check('grn.poId accepts NULL', false, String(e).slice(0, 200)) }

  try {
    const unmatched = n(await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM ld_erp.grn g WHERE g."lotNo" IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM ld_erp.grn_po_lots l WHERE l."grnId" = g.id AND l."lotNo" = g."lotNo" AND l."poId" = g."poId" AND l."lotSeq" = g."lotSeq")`))
    check('every GRN with a lotNo has a grn_po_lots row with that lotNo and its poId and lotSeq', unmatched === 0, { unmatched })
  } catch (e) { check('every GRN with a lotNo has a grn_po_lots row with that lotNo and its poId and lotSeq', false, String(e).slice(0, 200)) }
}

// ── shared test data ─────────────────────────────────────────────────────────

const okay = (r: Res) => r.status >= 200 && r.status < 300
const stamp = Date.now().toString().slice(-6)
const today = new Date().toISOString().slice(0, 10)
const pad3 = (s: string) => String(Number(String(s).match(/(\d+)\D*$/)?.[1] ?? 0)).padStart(3, '0')
let ctx: { s1: string; s2: string; storeId: string; mtr: string; nos: string; fabricId: string; expensesId: string }
let itemNo = 0
let challanNo = 0
/** A challan number no other receipt in this run uses (one challan = one GRN, owner 11 Dec 2026). */
const nextChallan = () => `ZZBG-${stamp}-${++challanNo}`

async function setup() {
  const units = (await call('GET', '/masters/uoms?limit=100')).body.data as Array<{ id: string; symbol: string }>
  const unit = (s: RegExp) => units.find((x) => s.test(x.symbol))?.id ?? ''
  const cats = (await call('GET', '/masters/item-categories?limit=300')).body.data as Array<{ id: string; name: string; parentId: string | null; itemGroup?: string; isActive?: boolean }>
  const fabric = cats.find((c) => c.parentId && c.isActive !== false && (c.itemGroup ?? 'RAW_MATERIALS') === 'RAW_MATERIALS' && /fabric/i.test(c.name))
  const expenses = cats.find((c) => !c.parentId && /expense/i.test(c.name))
  if (!fabric || !expenses) throw new Error('The test copy needs a Fabric category and an Expenses category.')
  const store = ((await call('GET', '/masters/warehouses?limit=50')).body.data as Array<{ id: string; name: string }>).find((w) => w.name === 'Store')!
  const suppliers = (await call('GET', '/masters/suppliers?limit=5')).body.data as Array<{ id: string }>
  if (suppliers.length < 2) throw new Error('The test copy needs two suppliers.')
  ctx = { s1: suppliers[0].id, s2: suppliers[1].id, storeId: store.id, mtr: unit(/^mtr$/), nos: unit(/^(nos|no|pcs)$/i), fabricId: fabric.id, expensesId: expenses.id }
}

async function makeItem(label = 'Book GRN') {
  itemNo++
  const made = await call('POST', '/masters/items', { name: `ZZTEST ${label} ${stamp}-${itemNo}`, type: 'RAW_MATERIAL', categoryId: ctx.fabricId, uomId: ctx.mtr })
  if (!okay(made)) throw new Error(`item: ${JSON.stringify(made.body)}`)
  return made.body.data.id as string
}

type Order = { id: string; poNumber: string; lineIds: string[]; itemIds: string[] }
/** A sent goods PO of `supplierId`, one line per qty (each its own new item unless `items` says which). */
async function makeOrder(qtys: number[], opts: { supplierId?: string; items?: Array<string | undefined> } = {}): Promise<Order> {
  const itemIds: string[] = []
  for (let i = 0; i < qtys.length; i++) itemIds.push(opts.items?.[i] ?? (await makeItem()))
  const po = await call('POST', '/purchase/orders', {
    supplierId: opts.supplierId ?? ctx.s1,
    deliveryWarehouseId: ctx.storeId,
    lines: qtys.map((q, i) => ({ itemId: itemIds[i], qty: q, unitRate: 100, gstRate: 5 })),
  })
  if (!okay(po)) throw new Error(`order: ${JSON.stringify(po.body)}`)
  const sent = await call('PATCH', `/purchase/orders/${po.body.data.id}/send`)
  if (!okay(sent)) throw new Error(`send: ${JSON.stringify(sent.body)}`)
  return { id: po.body.data.id, poNumber: po.body.data.poNumber, lineIds: (po.body.data.lines as Array<{ id: string }>).map((l) => l.id), itemIds }
}

type Line = { poLineId: string; qty: number }
const wire = (lines: Line[]) => lines.map((l) => ({ poLineId: l.poLineId, warehouseId: ctx.storeId, receivedQty: l.qty }))
/** Book GRN: one receipt against the ticked POs. */
const bookGrn = (poIds: string[], lines: Line[], extra: Record<string, unknown> = {}) =>
  call('POST', '/purchase/grn', { poIds, challanNo: nextChallan(), challanDate: today, lines: wire(lines), ...extra })
/** Receive goods, as today: one PO. */
const receive = (poId: string, lines: Line[], extra: Record<string, unknown> = {}) =>
  call('POST', '/purchase/grn', { poId, challanNo: nextChallan(), challanDate: today, lines: wire(lines), ...extra })
const orderNow = async (id: string) => (await call('GET', `/purchase/orders/${id}`)).body.data as { status: string; lines: Array<{ id: string; receivedQty: unknown; pendingQty: unknown; shortClosed?: boolean }> }
const lineOf = (o: { lines: Array<{ id: string; receivedQty: unknown; pendingQty: unknown }> }, id: string) => {
  const l = o.lines.find((x) => x.id === id)
  return { rec: Number(l?.receivedQty ?? NaN), pend: Number(l?.pendingQty ?? NaN) }
}

// ── create: one receipt against several POs (Task 2) ─────────────────────────

async function createSection() {
  console.log('\n── create')
  const A = await makeOrder([100, 50])
  const B = await makeOrder([40])
  const made = await bookGrn([A.id, B.id], [{ poLineId: A.lineIds[0], qty: 60 }, { poLineId: A.lineIds[1], qty: 50 }, { poLineId: B.lineIds[0], qty: 40 }])
  const g = made.body?.data
  const orders = (g?.orders ?? []).map((o: { poNumber: string }) => o.poNumber)
  check('two POs on one receipt: saved once, poId empty, supplier its own, orders [A, B]',
    made.status === 201 && g?.poId === null && g?.supplierId === ctx.s1 && JSON.stringify(orders) === JSON.stringify([A.poNumber, B.poNumber].sort((x, y) => x.localeCompare(y, 'en', { numeric: true }))),
    { status: made.status, poId: g?.poId, supplierId: g?.supplierId, orders, body: made.status >= 300 ? made.body : undefined })
  const a = await orderNow(A.id), b = await orderNow(B.id)
  check('…each PO line counts only its own (A 60/40 and 50/0, B 40/0)',
    lineOf(a, A.lineIds[0]).rec === 60 && lineOf(a, A.lineIds[0]).pend === 40 && lineOf(a, A.lineIds[1]).pend === 0 && lineOf(b, B.lineIds[0]).rec === 40 && lineOf(b, B.lineIds[0]).pend === 0,
    { a: a.lines, b: b.lines })
  check('…A part received, B completed', a.status === 'PARTIALLY_RECEIVED' && b.status === 'COMPLETED', { a: a.status, b: b.status })

  const later = await bookGrn([A.id], [{ poLineId: A.lineIds[0], qty: 40 }])
  check('a second receipt on the same PO later: A completed', okay(later) && (await orderNow(A.id)).status === 'COMPLETED', later.body)

  const C = await makeOrder([10])
  const one = await bookGrn([C.id], [{ poLineId: C.lineIds[0], qty: 5 }])
  check('one PO via poIds sets poId', okay(one) && one.body.data.poId === C.id && one.body.data.supplierId === ctx.s1, one.body)
  const old = await receive(C.id, [{ poLineId: C.lineIds[0], qty: 2 }])
  check('the old payload {poId} still works', okay(old) && old.body.data.poId === C.id && old.body.data.supplierId === ctx.s1, old.body)

  const D = await makeOrder([10]), E = await makeOrder([10], { supplierId: ctx.s2 })
  const mixed = await bookGrn([D.id, E.id], [{ poLineId: D.lineIds[0], qty: 1 }, { poLineId: E.lineIds[0], qty: 1 }])
  check('mixed suppliers refused (PO_MIXED_SUPPLIERS)', mixed.body?.code === 'PO_MIXED_SUPPLIERS', mixed)

  const F = await makeOrder([10]), G = await makeOrder([10])
  const empty = await bookGrn([F.id, G.id], [{ poLineId: F.lineIds[0], qty: 3 }, { poLineId: G.lineIds[0], qty: 0 }])
  check('a ticked PO with nothing received refused, naming it (PO_NOTHING_RECEIVED)',
    empty.body?.code === 'PO_NOTHING_RECEIVED' && String(empty.body?.message ?? '').includes(G.poNumber), empty)
  check('…and nothing saved for the other PO', lineOf(await orderNow(F.id), F.lineIds[0]).rec === 0)

  const head = await call('POST', '/masters/items', { name: `ZZTEST Job charges ${stamp}`, type: 'CONSUMABLE', categoryId: ctx.expensesId, uomId: ctx.nos })
  const svc = await call('POST', '/purchase/orders', { supplierId: ctx.s1, deliveryWarehouseId: ctx.storeId, isService: true, lines: [{ itemId: head.body.data.id, qty: 1, unitRate: 500, gstRate: 18 }] })
  await call('PATCH', `/purchase/orders/${svc.body.data.id}/send`)
  const H = await makeOrder([10])
  const withSvc = await bookGrn([H.id, svc.body.data.id], [{ poLineId: H.lineIds[0], qty: 1 }, { poLineId: svc.body.data.lines[0].id, qty: 1 }])
  check('a service order refused (PO_IS_SERVICE)', withSvc.body?.code === 'PO_IS_SERVICE', withSvc)

  const many = await call('POST', '/purchase/grn', { poIds: Array.from({ length: 21 }, (_, i) => `zz-${i}`), challanNo: nextChallan(), challanDate: today, lines: wire([{ poLineId: H.lineIds[0], qty: 1 }]) })
  check('21 POs refused', many.status === 400, many)

  const I = await makeOrder([10]), J = await makeOrder([10])
  const stray = await bookGrn([I.id], [{ poLineId: I.lineIds[0], qty: 1 }, { poLineId: J.lineIds[0], qty: 1 }])
  check('a line not on the ticked POs refused (LINE_NOT_ON_ORDER)', stray.body?.code === 'LINE_NOT_ON_ORDER', stray)

  const K = await makeOrder([10]), L = await makeOrder([10])
  await receive(L.id, [{ poLineId: L.lineIds[0], qty: 10 }])
  const done = await bookGrn([K.id, L.id], [{ poLineId: K.lineIds[0], qty: 4 }, { poLineId: L.lineIds[0], qty: 1 }])
  check('a PO completed meanwhile refused, naming it (PO_DONE)', done.body?.code === 'PO_DONE' && String(done.body?.message ?? '').includes(L.poNumber), done)
  check('…and nothing saved for the other PO', lineOf(await orderNow(K.id), K.lineIds[0]).rec === 0)

  const M = await makeOrder([10]), N = await makeOrder([10])
  const closed = await bookGrn([M.id, N.id], [{ poLineId: M.lineIds[0], qty: 10 }, { poLineId: N.lineIds[0], qty: 6 }], { closeRest: [N.lineIds[0]], closeRestReason: 'ZZTEST rest not coming' })
  const nNow = await orderNow(N.id)
  check("close-rest works on the second PO's line", okay(closed) && nNow.status === 'COMPLETED' && lineOf(nNow, N.lineIds[0]).pend === 0 && nNow.lines[0].shortClosed === true, { closed: closed.status >= 300 ? closed.body : 'ok', n: nNow })
}

// ── lots: one receipt lot per PO (Task 2) ────────────────────────────────────

async function lotsOf(grnId: string) {
  const lines = await prisma.gRNLine.findMany({ where: { grnId }, select: { poLineId: true, itemId: true, batchNumber: true } })
  const poLots = await prisma.$queryRawUnsafe<Array<{ poId: string; lotNo: string; lotSeq: number }>>(`SELECT "poId", "lotNo", "lotSeq" FROM ld_erp.grn_po_lots WHERE "grnId" = $1`, grnId)
  const grn = (await prisma.$queryRawUnsafe<Array<{ lotNo: string | null; grnNumber: string }>>(`SELECT "lotNo", "grnNumber" FROM ld_erp.grn WHERE id = $1`, grnId))[0]
  return { lines, poLots, grn }
}

async function lotsSection() {
  console.log('\n── lots')
  const shared = await makeItem('Twill')
  const A = await makeOrder([30, 20, 10], { items: [undefined, undefined, shared] })
  const B = await makeOrder([15, 5], { items: [shared, undefined] })
  const made = await bookGrn([A.id, B.id], [
    { poLineId: A.lineIds[0], qty: 30 }, { poLineId: A.lineIds[1], qty: 20 }, { poLineId: A.lineIds[2], qty: 10 },
    { poLineId: B.lineIds[0], qty: 15 }, { poLineId: B.lineIds[1], qty: 5 },
  ])
  if (!okay(made)) { check('lots: the two-PO receipt saved', false, made.body); return }
  const { lines, poLots, grn } = await lotsOf(made.body.data.id)
  const lot = (poLineId: string) => lines.find((l) => l.poLineId === poLineId)?.batchNumber ?? ''
  const G = pad3(grn.grnNumber)
  const rA = new RegExp(`^P${pad3(A.poNumber)}-G${G}-L(\\d+)-(\\d{2})-\\d{2}-\\d{2}$`)
  const rB = new RegExp(`^P${pad3(B.poNumber)}-G${G}-L(\\d+)-(\\d{2})-\\d{2}-\\d{2}$`)
  const mA = A.lineIds.map((id) => lot(id).match(rA)), mB = B.lineIds.map((id) => lot(id).match(rB))
  check('two-PO receipt gets two receipt lots P{A}-G{n}-L{x} and P{B}-G{n}-L{x+1}',
    mA.every(Boolean) && mB.every(Boolean) && poLots.length === 2 && Number(mB[0]![1]) === Number(mA[0]![1]) + 1,
    { lots: lines.map((l) => l.batchNumber), poLots })
  check('materials -01,-02 restart under each PO lot', mA.map((m) => m?.[2]).join() === '01,02,03' && mB.map((m) => m?.[2]).join() === '01,02', lines.map((l) => l.batchNumber))
  check('the same fabric on both POs gets two different lots', lot(A.lineIds[2]) !== lot(B.lineIds[0]) && !!lot(B.lineIds[0]), [lot(A.lineIds[2]), lot(B.lineIds[0])])
  check('a multi-PO receipt keeps grn.lotNo empty', grn.lotNo === null, grn)

  const twice = await makeItem('Twice')
  const C = await makeOrder([10, 10], { items: [twice, twice] })
  const D = await makeOrder([5])
  const both = await bookGrn([C.id, D.id], [{ poLineId: C.lineIds[0], qty: 10 }, { poLineId: C.lineIds[1], qty: 4 }, { poLineId: D.lineIds[0], qty: 5 }])
  if (!okay(both)) { check('lots: same item twice on one PO saved', false, both.body); return }
  const t = await lotsOf(both.body.data.id)
  const l0 = t.lines.find((l) => l.poLineId === C.lineIds[0])?.batchNumber, l1 = t.lines.find((l) => l.poLineId === C.lineIds[1])?.batchNumber
  check('the same item twice on one PO shares one lot', !!l0 && l0 === l1, [l0, l1])
  const cNow = await orderNow(C.id)
  check('…and each of its lines keeps its own pending (0 and 6)', lineOf(cNow, C.lineIds[0]).pend === 0 && lineOf(cNow, C.lineIds[1]).pend === 6, cNow.lines)

  const E = await makeOrder([8])
  const single = await receive(E.id, [{ poLineId: E.lineIds[0], qty: 8 }])
  const s = await lotsOf(single.body.data.id)
  const material = s.lines[0]?.batchNumber ?? ''
  check('a single-PO receipt mirrors its one lot on grn.lotNo, in today\'s format',
    s.poLots.length === 1 && s.grn.lotNo === s.poLots[0].lotNo && material === s.grn.lotNo?.replace(/(-\d{2}-\d{2})$/, '-01$1'),
    { grn: s.grn, poLots: s.poLots, material })
}

// ── challan: one challan = one GRN (Task 2) ──────────────────────────────────

const ddmmyyyy = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10).split('-').reverse().join('-')

async function challanSection() {
  console.log('\n── challan')
  const A = await makeOrder([10]), B = await makeOrder([10])
  const no = `ZZCH-${stamp}`
  const first = await receive(A.id, [{ poLineId: A.lineIds[0], qty: 2 }], { challanNo: no })
  if (!okay(first)) { check('challan: first receipt saved', false, first.body); return }
  const firstNo = first.body.data.grnNumber as string
  const firstDate = ddmmyyyy(new Date(first.body.data.grnDate))
  const again = await receive(B.id, [{ poLineId: B.lineIds[0], qty: 2 }], { challanNo: no })
  const want = `Challan ${no} from this supplier is already booked on ${firstNo} (${firstDate}). One challan is booked on one GRN — if it covers more POs, cancel ${firstNo} (while unbilled) and book the whole challan with Book GRN.`
  check('the same challan from the same supplier refused, with the exact message', again.status === 409 && again.body?.code === 'CHALLAN_ALREADY_BOOKED' && again.body?.message === want, { got: again.body?.message, want })
  const viaBook = await bookGrn([B.id], [{ poLineId: B.lineIds[0], qty: 2 }], { challanNo: no })
  check('…through Book GRN too', viaBook.body?.code === 'CHALLAN_ALREADY_BOOKED', viaBook)
  const firstSpaced = await receive(A.id, [{ poLineId: A.lineIds[0], qty: 1 }], { challanNo: `ZZCH${stamp}X` })
  const spacedAgain = await receive(B.id, [{ poLineId: B.lineIds[0], qty: 1 }], { challanNo: ` zzch ${stamp}x` })
  check('" zzch 123x" matches "ZZCH123X" (capitals and spaces ignored)', okay(firstSpaced) && spacedAgain.body?.code === 'CHALLAN_ALREADY_BOOKED', { firstSpaced: firstSpaced.status, spacedAgain })
  const check1 = await call('GET', `/purchase/grn/challan-check?supplierId=${ctx.s1}&challanNo=${encodeURIComponent(no)}`)
  check('challan-check reports the first GRN', check1.body?.data?.grnNumber === firstNo, check1)
  const other = await makeOrder([10], { supplierId: ctx.s2 })
  const otherSup = await receive(other.id, [{ poLineId: other.lineIds[0], qty: 2 }], { challanNo: no })
  check('the same challan from another supplier is allowed', okay(otherSup), otherSup.body)
  const cancel = await call('PATCH', `/purchase/grn/${first.body.data.id}/cancel`, { reason: 'ZZTEST wrong challan' })
  const afterCancel = await receive(B.id, [{ poLineId: B.lineIds[0], qty: 2 }], { challanNo: no })
  check('after the first GRN is cancelled the challan is free again', okay(cancel) && okay(afterCancel), { cancel: cancel.body, afterCancel: afterCancel.body })
}

// ── once: a double press saves one receipt (Task 2) ──────────────────────────

async function onceSection() {
  console.log('\n── once')
  const A = await makeOrder([100])
  const requestId = `zztest-${stamp}-once-1`
  const body = { poIds: [A.id], challanNo: nextChallan(), challanDate: today, lines: wire([{ poLineId: A.lineIds[0], qty: 10 }]), requestId }
  const [r1, r2] = await Promise.all([call('POST', '/purchase/grn', body), call('POST', '/purchase/grn', body)])
  const r3 = await call('POST', '/purchase/grn', body)
  const ids = [r1, r2, r3].map((r) => r.body?.data?.id)
  check('the same requestId three times → one GRN, every answer the same receipt', [r1, r2, r3].every(okay) && new Set(ids).size === 1 && lineOf(await orderNow(A.id), A.lineIds[0]).rec === 10, { ids, s: [r1.status, r2.status, r3.status], b: [r1, r2, r3].filter((r) => !okay(r)).map((r) => r.body) })
  const B = await makeOrder([100])
  const par = await Promise.all([1, 2, 3].map(() => bookGrn([B.id], [{ poLineId: B.lineIds[0], qty: 7 }])))
  const bNow = lineOf(await orderNow(B.id), B.lineIds[0])
  check('three different receipts at once on one PO: all saved, pending exact (79)', par.every(okay) && bNow.rec === 21 && bNow.pend === 79, { s: par.map((r) => r.status), b: bNow, bodies: par.filter((r) => !okay(r)).map((r) => r.body) })
}

// ── correct: correct, cancel, delete a receipt across its POs (Task 3) ───────

const fixGrn = (id: string, challan: string, lines: Line[], extra: Record<string, unknown> = {}) =>
  call('PATCH', `/purchase/grn/${id}`, { challanNo: challan, challanDate: today, editReason: 'ZZTEST recount', lines: wire(lines), ...extra })

async function correctSection() {
  console.log('\n── correct')
  const A = await makeOrder([100, 50]), B = await makeOrder([40])
  const made = await bookGrn([A.id, B.id], [{ poLineId: A.lineIds[0], qty: 60 }, { poLineId: A.lineIds[1], qty: 50 }, { poLineId: B.lineIds[0], qty: 40 }])
  if (!okay(made)) { check('correct: the two-PO receipt saved', false, made.body); return }
  const id = made.body.data.id as string, challan = made.body.data.challanNo as string

  const ed = (await call('GET', `/purchase/grn/${id}?view=editing`)).body?.data
  const edOrders = (ed?.orders ?? []) as Array<{ id: string; lines: Array<{ id: string }> }>
  check('editing view lists both POs and their lines',
    edOrders.length === 2 && edOrders.some((o) => o.id === A.id && o.lines.length === 2) && edOrders.some((o) => o.id === B.id && o.lines.length === 1),
    edOrders.map((o) => ({ id: o.id, lines: o.lines?.length })))

  const fix = await fixGrn(id, challan, [{ poLineId: A.lineIds[0], qty: 70 }, { poLineId: A.lineIds[1], qty: 50 }, { poLineId: B.lineIds[0], qty: 30 }])
  const a = await orderNow(A.id), b = await orderNow(B.id)
  check('correct quantities on both POs → both POs\' pending exact (A 70/30, B 30/10)',
    okay(fix) && lineOf(a, A.lineIds[0]).rec === 70 && lineOf(a, A.lineIds[0]).pend === 30 && lineOf(b, B.lineIds[0]).rec === 30 && lineOf(b, B.lineIds[0]).pend === 10 && b.status === 'PARTIALLY_RECEIVED',
    { fix: okay(fix) ? 'ok' : fix.body, a: a.lines.map((l) => [l.receivedQty, l.pendingQty]), b: [b.status, b.lines.map((l) => [l.receivedQty, l.pendingQty])] })
  check('a correction keeps its own challan', okay(fix), fix.body)

  const empty = await fixGrn(id, challan, [{ poLineId: A.lineIds[0], qty: 70 }, { poLineId: A.lineIds[1], qty: 50 }, { poLineId: B.lineIds[0], qty: 0 }])
  check('emptying a PO refused (PO_NOTHING_RECEIVED), naming it', empty.body?.code === 'PO_NOTHING_RECEIVED' && String(empty.body?.message ?? '').includes(B.poNumber), empty)
  check('…and its pending is untouched (10)', lineOf(await orderNow(B.id), B.lineIds[0]).pend === 10)

  const C = await makeOrder([5])
  const stray = await fixGrn(id, challan, [{ poLineId: A.lineIds[0], qty: 70 }, { poLineId: A.lineIds[1], qty: 50 }, { poLineId: B.lineIds[0], qty: 30 }, { poLineId: C.lineIds[0], qty: 1 }])
  check('a line of a PO not on the receipt refused (LINE_NOT_ON_ORDER)', stray.body?.code === 'LINE_NOT_ON_ORDER', stray)

  const D = await makeOrder([5])
  const elsewhere = await receive(D.id, [{ poLineId: D.lineIds[0], qty: 1 }])
  const moved = await fixGrn(id, elsewhere.body?.data?.challanNo, [{ poLineId: A.lineIds[0], qty: 70 }, { poLineId: A.lineIds[1], qty: 50 }, { poLineId: B.lineIds[0], qty: 30 }])
  check('a correction to a challan booked on another GRN refused', moved.body?.code === 'CHALLAN_ALREADY_BOOKED', moved)

  // Lots: a material taken off and put back never gets a number given before.
  const E = await makeOrder([10, 10]), F = await makeOrder([10])
  const g2 = await bookGrn([E.id, F.id], [{ poLineId: E.lineIds[0], qty: 10 }, { poLineId: E.lineIds[1], qty: 10 }, { poLineId: F.lineIds[0], qty: 10 }])
  const c2 = g2.body?.data?.challanNo as string
  const off = await fixGrn(g2.body.data.id, c2, [{ poLineId: E.lineIds[0], qty: 10 }, { poLineId: F.lineIds[0], qty: 10 }])
  const back = await fixGrn(g2.body.data.id, c2, [{ poLineId: E.lineIds[0], qty: 10 }, { poLineId: E.lineIds[1], qty: 10 }, { poLineId: F.lineIds[0], qty: 10 }])
  const l2 = await lotsOf(g2.body.data.id)
  const e1 = l2.lines.find((l) => l.poLineId === E.lineIds[1])?.batchNumber ?? ''
  check('a material taken off and put back gets a new number (-03), never -02 again', okay(off) && okay(back) && /-03-\d{2}-\d{2}$/.test(e1), { off: off.status, back: okay(back) ? 'ok' : back.body, e1 })

  const cancel = await call('PATCH', `/purchase/grn/${id}/cancel`, { reason: 'ZZTEST wrong delivery' })
  const a2 = await orderNow(A.id), b2 = await orderNow(B.id)
  check('cancel → both POs\' pending restored and back to sent',
    okay(cancel) && lineOf(a2, A.lineIds[0]).rec === 0 && lineOf(b2, B.lineIds[0]).pend === 40 && a2.status === 'SENT' && b2.status === 'SENT',
    { cancel: okay(cancel) ? 'ok' : cancel.body, a: a2.status, b: b2.status })

  const reopen = await call('PATCH', `/purchase/orders/${B.id}/reopen`, { reason: 'ZZTEST' })
  check('PO reopen refused while a multi-PO receipt (even cancelled) holds its line', reopen.status >= 400 && /goods receipt/.test(String(reopen.body?.message ?? '')), reopen)

  const G = await makeOrder([10]), H = await makeOrder([10])
  const g3 = await bookGrn([G.id, H.id], [{ poLineId: G.lineIds[0], qty: 4 }, { poLineId: H.lineIds[0], qty: 6 }])
  const del = await call('DELETE', `/purchase/grn/${g3.body?.data?.id}`, { reason: 'ZZTEST' })
  const g = await orderNow(G.id), h = await orderNow(H.id)
  check('delete (never billed) → both POs synced back to sent',
    okay(del) && lineOf(g, G.lineIds[0]).rec === 0 && lineOf(h, H.lineIds[0]).rec === 0 && g.status === 'SENT' && h.status === 'SENT',
    { del: okay(del) ? 'ok' : del.body, g: g.status, h: h.status })
}

// ── reads: every reader of a receipt shows all its POs and its own supplier (Task 4) ──

const has = (r: Res, ...words: string[]) => okay(r) && words.every((w) => JSON.stringify(r.body).includes(w))

async function readsSection() {
  console.log('\n── reads')
  const A = await makeOrder([30]), B = await makeOrder([20])
  const sup = (await call('GET', `/masters/suppliers/${ctx.s1}`)).body?.data as { name: string }
  // Packed in rolls so its stickers exist for the sticker and Track & Trace readers.
  const made = await call('POST', '/purchase/grn', {
    poIds: [A.id, B.id], challanNo: nextChallan(), challanDate: today,
    lines: [
      { poLineId: A.lineIds[0], warehouseId: ctx.storeId, receivedQty: 30, packType: 'ROLL', packQtys: [15, 15] },
      { poLineId: B.lineIds[0], warehouseId: ctx.storeId, receivedQty: 20, packType: 'ROLL', packQtys: [20] },
    ],
  })
  if (!okay(made)) { check('reads: the two-PO receipt saved', false, made.body); return }
  const g = made.body.data as { id: string; grnNumber: string }
  const pa = A.poNumber, pb = B.poNumber

  const byA = await call('GET', `/purchase/grn?poId=${A.id}&limit=20`), byB = await call('GET', `/purchase/grn?poId=${B.id}&limit=20`)
  check('GRN list ?poId= finds it for either PO', has(byA, g.grnNumber) && has(byB, g.grnNumber), { a: byA.status, b: byB.status })
  check('GRN list ?supplierId= finds it', has(await call('GET', `/purchase/grn?supplierId=${ctx.s1}&limit=100`), g.grnNumber))
  check("GRN list search by the second PO's number finds it", has(await call('GET', `/purchase/grn?q=${encodeURIComponent(pb)}&limit=20`), g.grnNumber))
  const one = await call('GET', `/purchase/grn/${g.id}`)
  check('GRN detail carries both POs and the supplier', has(one, pa, pb, sup.name) && Array.isArray(one.body?.data?.orders) && one.body.data.orders.length === 2, one.body?.data?.orders)
  check('filter options include the supplier', has(await call('GET', '/purchase/grn/filter-options'), ctx.s1))
  check('print carries both POs, a PO per line, and the supplier', has(await call('GET', `/purchase/grn/${g.id}/print`), pa, pb, sup.name))

  const qcView = await call('GET', `/purchase/qc/grn/${g.id}`)
  check('QC view of the receipt: both POs and the supplier', has(qcView, pa, pb, sup.name), qcView.status >= 300 ? qcView.body : undefined)
  const lines = await prisma.gRNLine.findMany({ where: { grnId: g.id }, select: { id: true, poLineId: true } })
  const qc = await call('POST', '/purchase/qc', {
    grnId: g.id,
    lines: lines.map((l) => ({ grnLineId: l.id, rejectedQty: l.poLineId === B.lineIds[0] ? 2 : 0, ...(l.poLineId === B.lineIds[0] ? { reasonCode: 'QUALITY_REJECTION' } : {}) })),
  })
  // Its answer is the check itself; both POs show on the QC view above and the Rejected Goods row below.
  check('a QC on the receipt saves', okay(qc), qc.status >= 300 ? qc.body : undefined)
  const rejected = await call('GET', `/purchase/qc/rejected?q=${encodeURIComponent(g.grnNumber)}`)
  check('Rejected Goods row shows both POs and the supplier', has(rejected, g.grnNumber, pb, sup.name), rejected.status >= 300 ? rejected.body : undefined)

  check('debit note from the receipt: the supplier and the lines\' POs', has(await call('GET', `/purchase/notes/from-grn/${g.id}`), sup.name, pa, pb))
  const reg = await call('GET', `/reports/goods-receipt-register/run?supplierId=${ctx.s1}&q=${encodeURIComponent(g.grnNumber)}`)
  check('goods receipt register: found by supplier, row shows both POs', has(reg, g.grnNumber, pa, pb), reg.status >= 300 ? reg.body : undefined)
  const qcReg = await call('GET', `/reports/grn-qc-register/run?supplierId=${ctx.s1}&q=${encodeURIComponent(g.grnNumber)}`)
  check('GRN QC register: found by supplier, row shows both POs', has(qcReg, g.grnNumber, pa, pb), qcReg.status >= 300 ? qcReg.body : undefined)
  check("global search finds it by the second PO's number", has(await call('GET', `/search?q=${encodeURIComponent(pb)}`), g.grnNumber))

  const lineOfPkg = new Map(lines.map((l) => [l.id, l.poLineId]))
  const pkgs = await prisma.stockPackage.findMany({ where: { grnLineId: { in: lines.map((l) => l.id) } }, select: { id: true, code: true, grnLineId: true } })
  const bPkg = pkgs.find((p) => lineOfPkg.get(p.grnLineId ?? '') === B.lineIds[0])
  check('stickers were made for both lines', pkgs.length >= 3 && !!bPkg, pkgs.length)
  if (bPkg) {
    check("sticker search: a sticker of the second PO's line shows its PO and the supplier", has(await call('GET', `/packages/find?q=${encodeURIComponent(bPkg.code)}`), pb, sup.name))
    check("Track & Trace: the sticker's receipt step names its own PO and the supplier", has(await call('GET', `/trace/package/${bPkg.id}`), `PO ${pb}`, sup.name))
    // The stickers were made on saving, so "to label" is empty; the printed labels carry the line's PO.
    const lab = await call('GET', `/packages/labels?ids=${pkgs.map((p) => p.id).join(',')}`)
    check("printed labels: each sticker its own line's PO, and the supplier", has(lab, pa, pb, sup.name), lab.status >= 300 ? lab.body : undefined)
  }

  const histA = await call('GET', `/purchase/orders/${A.id}/history`), histB = await call('GET', `/purchase/orders/${B.id}/history`)
  check('GRN history of each PO lists the receipt', has(histA, g.grnNumber) && has(histB, g.grnNumber), { a: histA.status, b: histB.status })

  const ledger = await call('GET', `/inventory/ledger?itemId=${B.itemIds[0]}&limit=20`)
  check("stock ledger: the receipt's movement shows the supplier as party", has(ledger, g.grnNumber, sup.name), ledger.status >= 300 ? ledger.body : undefined)
}

// ── bills: no duplicates, multi-PO receipts (Task 5) ─────────────────────────

let invoiceNo = 0
type BillLine = { itemId: string; grnLineId?: string; poLineId?: string; qty: number }
const billBody = (lines: BillLine[], extra: Record<string, unknown> = {}) => ({
  supplierId: ctx.s1,
  supplierInvoiceNo: `ZZBG-INV-${stamp}-${++invoiceNo}`,
  supplierInvoiceDate: today,
  lines: lines.map((l) => ({ unitPrice: 100, gstRate: 5, ...l })),
  ...extra,
})
const receiptLines = (grnId: string) => prisma.gRNLine.findMany({ where: { grnId }, select: { id: true, poLineId: true, itemId: true }, orderBy: { id: 'asc' } })

async function billsSection() {
  console.log('\n── bills')
  // Two bills for the same receipt at the same moment, three times over: one wins each time.
  let rounds = 0
  const seen: unknown[] = []
  for (let i = 0; i < 3; i++) {
    const C = await makeOrder([5])
    const gc = await bookGrn([C.id], [{ poLineId: C.lineIds[0], qty: 5 }])
    const [gl] = await receiptLines(gc.body.data.id)
    const line = { itemId: gl.itemId, grnLineId: gl.id, qty: 5 }
    const both = await Promise.all([call('POST', '/purchase/bills', billBody([line])), call('POST', '/purchase/bills', billBody([line]))])
    const won = both.filter(okay).length
    const lost = both.find((r) => !okay(r))
    if (won === 1 && lost?.body?.code === 'GRN_ALREADY_BILLED') rounds++
    seen.push({ won, lost: lost?.body?.code ?? null })
  }
  check('two bills for the same receipt at once: exactly one saved, the other GRN_ALREADY_BILLED (3 of 3)', rounds === 3, seen)

  const D = await makeOrder([5])
  const gd = await bookGrn([D.id], [{ poLineId: D.lineIds[0], qty: 5 }])
  const [dl] = await receiptLines(gd.body.data.id)
  const once = billBody([{ itemId: dl.itemId, grnLineId: dl.id, qty: 5 }], { requestId: `zztest-${stamp}-bill-1` })
  const [b1, b2] = await Promise.all([call('POST', '/purchase/bills', once), call('POST', '/purchase/bills', once)])
  const b3 = await call('POST', '/purchase/bills', once)
  const ids = [b1, b2, b3].map((r) => r.body?.data?.id)
  const onLine = await prisma.purchaseInvoiceLine.count({ where: { grnLineId: dl.id, bill: { status: { not: 'CANCELLED' } } } })
  check('the same requestId three times → one bill, every answer the same bill', [b1, b2, b3].every(okay) && new Set(ids).size === 1 && onLine === 1, { ids, s: [b1.status, b2.status, b3.status], onLine })

  const E = await makeOrder([10])
  const ge1 = await bookGrn([E.id], [{ poLineId: E.lineIds[0], qty: 4 }])
  const ge2 = await bookGrn([E.id], [{ poLineId: E.lineIds[0], qty: 4 }])
  const [e1] = await receiptLines(ge1.body.data.id), [e2] = await receiptLines(ge2.body.data.id)
  const first = await call('POST', '/purchase/bills', billBody([{ itemId: e1.itemId, grnLineId: e1.id, qty: 4 }]))
  const invNo = first.body?.data?.supplierInvoiceNo as string
  const dup = await call('POST', '/purchase/bills', billBody([{ itemId: e2.itemId, grnLineId: e2.id, qty: 4 }], { supplierInvoiceNo: invNo }))
  check('the same supplier invoice number refused (DUPLICATE_SUPPLIER_INVOICE)', okay(first) && dup.body?.code === 'DUPLICATE_SUPPLIER_INVOICE', { first: okay(first) ? 'ok' : first.body, dup })
  const ic = await call('GET', `/purchase/bills/invoice-check?supplierId=${ctx.s1}&invoiceNo=${encodeURIComponent(invNo)}`)
  check('invoice-check reports the bill that has the number', ic.body?.data?.billNumber === first.body?.data?.billNumber, ic)
  const icFree = await call('GET', `/purchase/bills/invoice-check?supplierId=${ctx.s1}&invoiceNo=${encodeURIComponent(invNo + '-not')}`)
  check('…and nothing for a number not booked', okay(icFree) && icFree.body?.data === null, icFree)

  const A = await makeOrder([10]), B = await makeOrder([10])
  const g = await bookGrn([A.id, B.id], [{ poLineId: A.lineIds[0], qty: 10 }, { poLineId: B.lineIds[0], qty: 10 }])
  const gl = await receiptLines(g.body.data.id)
  const match = await call('GET', `/purchase/bills/match/${g.body.data.id}`)
  check('bills/match of a two-PO receipt: its supplier, both POs, a PO per line',
    okay(match) && match.body?.data?.supplier?.id === ctx.s1 && (match.body?.data?.orders ?? []).length === 2 && JSON.stringify(match.body).includes(A.poNumber) && JSON.stringify(match.body).includes(B.poNumber),
    okay(match) ? { supplier: match.body?.data?.supplier, orders: match.body?.data?.orders } : match.body)
  const two = await call('POST', '/purchase/bills', billBody(gl.map((l) => ({ itemId: l.itemId, grnLineId: l.id, qty: 10 }))))
  // A bill line points at its receipt line; its PO comes through it (shown on Book Payment below).
  check('a two-PO receipt billed once: saved with no single PO, holding both receipt lines',
    okay(two) && two.body?.data?.poId === null && new Set((two.body?.data?.lines ?? []).map((l: { grnLineId: string }) => l.grnLineId)).size === 2,
    okay(two) ? { poId: two.body?.data?.poId, lines: (two.body?.data?.lines ?? []).map((l: { grnLineId: string }) => l.grnLineId) } : two.body)
  const owed = await call('GET', `/purchase/payments/outstanding?supplierId=${ctx.s1}`)
  const row = (owed.body?.data ?? []).find((b: { id: string }) => b.id === two.body?.data?.id)
  check('…and Book Payment\'s list shows both POs for that bill', !!row && JSON.stringify(row).includes(A.poNumber) && JSON.stringify(row).includes(B.poNumber), row ? undefined : owed.status)
  const unbilled = await call('GET', `/purchase/grn?unbilled=1&supplierId=${ctx.s1}&limit=100`)
  check('a fully billed receipt is not offered for billing again', okay(unbilled) && !JSON.stringify(unbilled.body).includes(g.body.data.grnNumber), unbilled.status)

  const H = await makeOrder([10]), I = await makeOrder([10])
  const gh = await bookGrn([H.id, I.id], [{ poLineId: H.lineIds[0], qty: 10 }, { poLineId: I.lineIds[0], qty: 10 }])
  const hl = await receiptLines(gh.body.data.id)
  const hLine = hl.find((l) => l.poLineId === H.lineIds[0])!
  await call('POST', '/purchase/bills', billBody([{ itemId: hLine.itemId, grnLineId: hLine.id, qty: 10 }]))
  const left = await call('GET', `/purchase/bills/match/${gh.body.data.id}`)
  const pend = (id: string) => Number((left.body?.data?.lines ?? []).find((l: { grnLineId: string }) => l.grnLineId === id)?.pendingQty ?? NaN)
  const iLine = hl.find((l) => l.poLineId === I.lineIds[0])!
  check('a receipt with one PO billed in full offers only the other PO\'s line (0 and 10)', pend(hLine.id) === 0 && pend(iLine.id) === 10, left.body?.data?.lines)

  // An expense bill line needs its cost centre: the head's usual department.
  const dept = ((await call('GET', '/masters/departments?limit=50&active=true')).body?.data ?? [])[0] as { id: string } | undefined
  const head = await call('POST', '/masters/items', { name: `ZZTEST Service ${stamp}`, type: 'CONSUMABLE', categoryId: ctx.expensesId, uomId: ctx.nos, ...(dept ? { departmentId: dept.id } : {}) })
  const svc = await call('POST', '/purchase/orders', { supplierId: ctx.s1, deliveryWarehouseId: ctx.storeId, isService: true, lines: [{ itemId: head.body.data.id, qty: 1, unitRate: 500, gstRate: 18 }] })
  await call('PATCH', `/purchase/orders/${svc.body.data.id}/send`)
  const over = await call('POST', '/purchase/bills', billBody([{ itemId: head.body.data.id, poLineId: svc.body.data.lines[0].id, qty: 2 }], { poId: svc.body.data.id }))
  check('a service order cannot be billed past what is left (BILLED_MORE_THAN_ORDERED)', over.body?.code === 'BILLED_MORE_THAN_ORDERED', over)
}

// ── chain: one two-PO receipt through everything after it (Task 8) ───────────

async function chainSection() {
  console.log('\n── chain')
  const A = await makeOrder([30]), B = await makeOrder([20])
  const made = await call('POST', '/purchase/grn', {
    poIds: [A.id, B.id], challanNo: nextChallan(), challanDate: today,
    lines: [
      { poLineId: A.lineIds[0], warehouseId: ctx.storeId, receivedQty: 30, packType: 'ROLL', packQtys: [15, 15] },
      { poLineId: B.lineIds[0], warehouseId: ctx.storeId, receivedQty: 20, packType: 'ROLL', packQtys: [20] },
    ],
  })
  check('chain: a two-PO receipt with rolls saves', okay(made), made.body)
  if (!okay(made)) return
  const g = made.body.data as { id: string; grnNumber: string }
  const lines = await receiptLines(g.id)
  const aL = lines.find((l) => l.poLineId === A.lineIds[0])!, bL = lines.find((l) => l.poLineId === B.lineIds[0])!

  const qc = await call('POST', '/purchase/qc', { grnId: g.id, lines: [{ grnLineId: aL.id, rejectedQty: 0 }, { grnLineId: bL.id, rejectedQty: 2, reasonCode: 'QUALITY_REJECTION' }] })
  check('chain: QC rejects 2 of the second PO\'s goods', okay(qc), qc.body)

  const pkgs = await prisma.stockPackage.findMany({ where: { grnLineId: { in: [aL.id, bL.id] } }, select: { id: true, grnLineId: true } })
  check('chain: stickers made for both POs\' lines (3 rolls)', pkgs.filter((p) => p.grnLineId === aL.id).length === 2 && pkgs.some((p) => p.grnLineId === bL.id), pkgs.length)

  const bill = await call('POST', '/purchase/bills', billBody([{ itemId: aL.itemId, grnLineId: aL.id, qty: 30 }, { itemId: bL.itemId, grnLineId: bL.id, qty: 20 }]))
  check('chain: one bill for both POs, no single PO on it', okay(bill) && bill.body?.data?.poId === null, okay(bill) ? bill.body?.data?.poId : bill.body)
  if (!okay(bill)) return
  const billLines = bill.body.data.lines as Array<{ id: string; grnLineId: string }>
  const bBill = billLines.find((l) => l.grnLineId === bL.id)!, aBill = billLines.find((l) => l.grnLineId === aL.id)!

  const note = await call('POST', '/purchase/notes', {
    reason: 'QUALITY_REJECTION', issuedBy: 'OUR_COMPANY', docType: 'OUR_DEBIT_NOTE',
    supplierId: ctx.s1, billId: bill.body.data.id, grnId: g.id, noteDate: today,
    lines: [{ itemId: bL.itemId, billLineId: bBill.id, grnLineId: bL.id, qty: 2, unitPrice: 100, gstRate: 5 }],
  })
  check('chain: a debit note on the reject saves against the two-PO receipt', okay(note), note.body)

  const ret = await call('POST', '/purchase/returns', { billId: bill.body.data.id, returnDate: today, reasonNote: 'ZZTEST chain', lines: [{ billLineId: aBill.id, warehouseId: ctx.storeId, qty: 3, reason: 'QUALITY_REJECTION' }] })
  check('chain: a return of the first PO\'s goods saves', okay(ret), ret.body)
  if (okay(ret)) {
    const rid = ret.body?.data?.id
    const printed = rid ? await call('GET', `/purchase/returns/${rid}`) : null
    check('chain: the return names the PO its goods came on', !!printed && JSON.stringify(printed.body).includes(A.poNumber), printed?.status)
  }

  for (const [po, line] of [[A, aL], [B, bL]] as const) {
    const pk = pkgs.find((p) => p.grnLineId === line.id)
    const tr = pk ? await call('GET', `/trace/package/${pk.id}`) : null
    check(`chain: Track & Trace of a ${po === A ? 'first' : 'second'}-PO sticker names its own PO`, !!tr && JSON.stringify(tr.body).includes(`PO ${po.poNumber}`), tr?.status)
    const hist = await call('GET', `/purchase/orders/${po.id}/history`)
    check(`chain: GRN history of the ${po === A ? 'first' : 'second'} PO lists the receipt`, okay(hist) && JSON.stringify(hist.body).includes(g.grnNumber), hist.status)
  }
  const a = await orderNow(A.id), b = await orderNow(B.id)
  check('chain: both POs end received in full (30 and 20)', lineOf(a, A.lineIds[0]).rec === 30 && lineOf(b, B.lineIds[0]).rec === 20 && a.status === 'COMPLETED' && b.status === 'COMPLETED', { a: a.status, b: b.status })
}

// ── fixes: the final review's findings (12 Dec 2026) ─────────────────────────

async function fixesSection() {
  console.log('\n── fixes')
  // Review 2: a bill and a receipt on the same PO at the same moment must not deadlock.
  let fives = 0
  const seen: unknown[] = []
  for (let i = 0; i < 6; i++) {
    const P = await makeOrder([100])
    const g1 = await bookGrn([P.id], [{ poLineId: P.lineIds[0], qty: 10 }])
    const [l1] = await receiptLines(g1.body.data.id)
    const [b, r] = await Promise.all([
      call('POST', '/purchase/bills', billBody([{ itemId: l1.itemId, grnLineId: l1.id, qty: 10 }])),
      bookGrn([P.id], [{ poLineId: P.lineIds[0], qty: 5 }]),
    ])
    for (const x of [b, r]) if (x.status >= 500) { fives++; seen.push(String(x.body?.message ?? '').slice(0, 120)) }
  }
  check('a bill and a receipt on the same PO at the same moment: no deadlock (0 of 12 failed)', fives === 0, seen)

  // Review 3: a correction keeping a challan an OLDER receipt shares (booked before the rule) is allowed.
  const A = await makeOrder([20]), B = await makeOrder([20])
  const shared = `ZZOLD-${stamp}`
  const gA = await receive(A.id, [{ poLineId: A.lineIds[0], qty: 5 }], { challanNo: shared })
  const gB = await receive(B.id, [{ poLineId: B.lineIds[0], qty: 5 }])
  // The pair as live has it from before the rule: both on one challan.
  await prisma.$executeRawUnsafe(`UPDATE ld_erp.grn SET "challanNo" = $1 WHERE id = $2`, shared, gB.body.data.id)
  const fixB = await call('PATCH', `/purchase/grn/${gB.body.data.id}`, { challanNo: shared, challanDate: today, editReason: 'ZZTEST recount', lines: wire([{ poLineId: B.lineIds[0], qty: 6 }]) })
  check('a correction keeping its own challan, shared with an older receipt, is allowed', okay(fixB), fixB.body)
  void gA

  // Review 4a: a receipt saved by the old code (no grn_po_lots row) keeps its lot when a correction adds a material.
  const C = await makeOrder([10, 10])
  const gC = await receive(C.id, [{ poLineId: C.lineIds[0], qty: 10 }])
  const before = (await prisma.$queryRawUnsafe<Array<{ lotNo: string; lotSeq: number }>>(`SELECT "lotNo", "lotSeq" FROM ld_erp.grn WHERE id = $1`, gC.body.data.id))[0]
  await prisma.$executeRawUnsafe(`DELETE FROM ld_erp.grn_po_lots WHERE "grnId" = $1`, gC.body.data.id)
  const addC = await call('PATCH', `/purchase/grn/${gC.body.data.id}`, { challanNo: gC.body.data.challanNo, challanDate: today, editReason: 'ZZTEST add line', lines: wire([{ poLineId: C.lineIds[0], qty: 10 }, { poLineId: C.lineIds[1], qty: 4 }]) })
  const cLots = await lotsOf(gC.body.data.id)
  const cNew = cLots.lines.find((l) => l.poLineId === C.lineIds[1])?.batchNumber ?? ''
  check("an old-code receipt keeps its lot: the added material goes under it as -02", okay(addC) && cLots.grn.lotNo === before.lotNo && cNew === before.lotNo.replace(/(-\d{2}-\d{2})$/, '-02$1'), { add: okay(addC) ? 'ok' : addC.body, was: before.lotNo, now: cLots.grn.lotNo, cNew })

  // Review 4b: a receipt the old code corrected (grn.lotSeq ahead of grn_po_lots) never reuses a material number.
  const D = await makeOrder([10, 10, 10])
  const gD = await receive(D.id, [{ poLineId: D.lineIds[0], qty: 10 }])
  // The old code gave -02 to a material since taken off: grn.lotSeq is 2, grn_po_lots still says 1.
  await prisma.$executeRawUnsafe(`UPDATE ld_erp.grn SET "lotSeq" = 2 WHERE id = $1`, gD.body.data.id)
  const addD = await call('PATCH', `/purchase/grn/${gD.body.data.id}`, { challanNo: gD.body.data.challanNo, challanDate: today, editReason: 'ZZTEST add line', lines: wire([{ poLineId: D.lineIds[0], qty: 10 }, { poLineId: D.lineIds[2], qty: 3 }]) })
  const dLots = await lotsOf(gD.body.data.id)
  const dNew = dLots.lines.find((l) => l.poLineId === D.lineIds[2])?.batchNumber ?? ''
  check('an old-code correction is respected: the next material is -03, never -02 again', okay(addD) && /-03-\d{2}-\d{2}$/.test(dNew), { add: okay(addD) ? 'ok' : addD.body, dNew })

  // Review 7 (raised): every lot of a multi-PO receipt on its print, and each PO's own lot in its history.
  const E = await makeOrder([10]), F = await makeOrder([10])
  const gEF = await bookGrn([E.id, F.id], [{ poLineId: E.lineIds[0], qty: 4 }, { poLineId: F.lineIds[0], qty: 4 }])
  const efLots = await lotsOf(gEF.body.data.id)
  const lotOf = (poId: string) => efLots.poLots.find((l) => l.poId === poId)?.lotNo ?? '?'
  const pr = await call('GET', `/purchase/grn/${gEF.body.data.id}/print`)
  check('the print carries every receipt lot of a multi-PO receipt', JSON.stringify(pr.body).includes(lotOf(E.id)) && JSON.stringify(pr.body).includes(lotOf(F.id)), efLots.poLots)
  const hF = await call('GET', `/purchase/orders/${F.id}/history`)
  check("each PO's history shows its own receipt lot", JSON.stringify(hF.body).includes(lotOf(F.id)) && !JSON.stringify(hF.body).includes(lotOf(E.id)), lotOf(F.id))
}

// ── minors: the review's deferred items, fixed on the owner's word (12 Dec 2026) ──

async function minorsSection() {
  console.log('\n── minors')
  // A cancel racing a new receipt on the same PO leaves the PO's figures right.
  const wrong: unknown[] = []
  for (let i = 0; i < 20; i++) {
    const P = await makeOrder([100])
    const g = await bookGrn([P.id], [{ poLineId: P.lineIds[0], qty: 5 }])
    await Promise.all([
      call('PATCH', `/purchase/grn/${g.body.data.id}/cancel`, { reason: 'ZZTEST race' }),
      bookGrn([P.id], [{ poLineId: P.lineIds[0], qty: 3 }]),
    ])
    const live = await prisma.gRNLine.aggregate({ where: { poLineId: P.lineIds[0], grn: { status: { not: 'CANCELLED' } } }, _sum: { receivedQty: true } })
    const now = lineOf(await orderNow(P.id), P.lineIds[0])
    if (now.rec !== Number(live._sum.receivedQty ?? 0)) wrong.push({ po: now.rec, receipts: Number(live._sum.receivedQty ?? 0) })
  }
  check('a cancel racing a new receipt on the same PO: the PO adds up (20 of 20)', wrong.length === 0, wrong)

  // "Closed short" names the PO the line is on.
  // B keeps a second line open, so B stays open and its closed line is what refuses.
  const A = await makeOrder([10]), B = await makeOrder([10, 10])
  await receive(B.id, [{ poLineId: B.lineIds[0], qty: 4 }], { closeRest: [B.lineIds[0]], closeRestReason: 'ZZTEST rest not coming' })
  const closed = await bookGrn([A.id, B.id], [{ poLineId: A.lineIds[0], qty: 2 }, { poLineId: B.lineIds[0], qty: 1 }])
  check('"closed short" names the PO its line is on', closed.body?.code === 'LINE_SHORT_CLOSED' && String(closed.body?.message ?? '').includes(B.poNumber), closed.body)

  // A retried save whose first stickers failed makes them on the retry.
  const C = await makeOrder([20])
  const requestId = `zztest-${stamp}-stickers`
  const body = { poIds: [C.id], challanNo: nextChallan(), challanDate: today, requestId, lines: [{ poLineId: C.lineIds[0], warehouseId: ctx.storeId, receivedQty: 20, packType: 'ROLL', packQtys: [10, 10] }] }
  const first = await call('POST', '/purchase/grn', body)
  const lineIds = (await receiptLines(first.body.data.id)).map((l) => l.id)
  const ids = (await prisma.stockPackage.findMany({ where: { grnLineId: { in: lineIds } }, select: { id: true } })).map((p) => p.id)
  // As if the stickers had failed after the receipt saved.
  await prisma.$executeRawUnsafe(`DELETE FROM ld_erp.stock_package_moves WHERE "packageId" = ANY($1::text[])`, ids)
  await prisma.$executeRawUnsafe(`DELETE FROM ld_erp.stock_packages WHERE id = ANY($1::text[])`, ids)
  const again = await call('POST', '/purchase/grn', body)
  const after = await prisma.stockPackage.count({ where: { grnLineId: { in: lineIds } } })
  check('a retried save makes the stickers the first one did not', okay(again) && again.body?.data?.id === first.body.data.id && ids.length === 2 && after === 2, { had: ids.length, after, again: again.status })

  // A return challan's preview names each line's PO: the returnable lines carry their receipt line,
  // and the receipt carries each line's PO.
  const P = await makeOrder([10]), Q = await makeOrder([10])
  const two = await bookGrn([P.id, Q.id], [{ poLineId: P.lineIds[0], qty: 10 }, { poLineId: Q.lineIds[0], qty: 10 }])
  const gl = await receiptLines(two.body.data.id)
  const bill = await call('POST', '/purchase/bills', billBody(gl.map((l) => ({ itemId: l.itemId, grnLineId: l.id, qty: 10 }))))
  const returnable = okay(bill) ? await call('GET', `/purchase/returns/returnable/${bill.body.data.id}`) : null
  const receipt = await call('GET', `/purchase/grn/${two.body.data.id}`)
  const poOfLine = new Map((receipt.body?.data?.lines ?? []).map((l: { id: string; poLine?: { po?: { poNumber: string } } }) => [l.id, l.poLine?.po?.poNumber]))
  const named = ((returnable?.body?.data?.lines ?? []) as Array<{ grnLineId?: string | null }>).map((l) => (l.grnLineId ? poOfLine.get(l.grnLineId) : undefined))
  check("a return challan's lines can name their PO (both POs of a two-PO receipt)", named.includes(P.poNumber) && named.includes(Q.poNumber), { named, bill: bill.status })
}

// ── drafts: Save draft for Receive goods and Book GRN (owner, 14 Dec 2026; plan 2026-12-14-grn-drafts) ──

/** Calls the API as another signed-in person, then goes back to the tester. */
async function asToken<T>(tok: string, fn: () => Promise<T>): Promise<T> {
  const mine = token
  token = tok
  try {
    return await fn()
  } finally {
    token = mine
  }
}

/** A person who may only view Goods Receipt: a ZZTEST role (kept, reused) and a ZZTEST user (deleted after). */
async function viewOnlyUser(): Promise<{ token: string; userId: string }> {
  const roles = (await call('GET', '/settings/roles')).body?.data as Array<{ id: string; name: string }>
  let role = roles.find((r) => r.name === 'ZZTEST GRN Viewer')
  if (!role) {
    const made = await call('POST', '/settings/roles', { name: 'ZZTEST GRN Viewer', description: 'Book GRN drafts check: view only', permissions: ['purchase.grn:view'] })
    if (!okay(made)) throw new Error(`role: ${JSON.stringify(made.body)}`)
    role = made.body.data
  }
  const email = `zztest.grnviewer.${stamp}@ldcottonmills.com`
  const password = `Zz${stamp}view1`
  const user = await call('POST', '/settings/users', { name: `ZZTEST GRN Viewer ${stamp}`, email, password, roleId: role!.id })
  if (!okay(user)) throw new Error(`user: ${JSON.stringify(user.body)}`)
  return { token: await login(email, password), userId: user.body.data.id }
}

const draftBody = (poIds: string[], extra: Record<string, unknown> = {}) => ({
  kind: 'BOOK',
  supplierId: ctx.s1,
  poIds,
  challanNo: `ZZDR-${stamp}`,
  payload: { v: 1, entries: { someLine: [{ key: 'b1', warehouseId: ctx.storeId, received: '4' }] }, vehicleNo: 'MH04ZZ1234', notes: 'ZZTEST draft' },
  ...extra,
})

async function draftsSection() {
  console.log('\n── drafts')
  const A = await makeOrder([10]), B = await makeOrder([10])
  const before = {
    a: lineOf(await orderNow(A.id), A.lineIds[0]),
    b: lineOf(await orderNow(B.id), B.lineIds[0]),
    grns: await prisma.gRN.count({ where: { supplierId: ctx.s1 } }),
    packages: await prisma.stockPackage.count(),
  }

  const saved = await call('POST', '/purchase/grn-drafts', draftBody([A.id, B.id]))
  check('save a Book GRN draft (2 POs): 201 with an id', saved.status === 201 && typeof saved.body?.data?.id === 'string', saved)
  const id = saved.body?.data?.id as string | undefined

  const list = (await call('GET', '/purchase/grn-drafts')).body?.data as Array<any> | undefined
  const row = list?.find((d) => d.id === id)
  check(
    'the list shows it: supplier, both POs, the challan, who saved it',
    !!row && row.kind === 'BOOK' && row.supplier?.id === ctx.s1 && JSON.stringify((row.orders ?? []).map((o: any) => o.poNumber).sort()) === JSON.stringify([A.poNumber, B.poNumber].sort()) && row.challanNo === `ZZDR-${stamp}` && !!row.createdBy?.name,
    row,
  )

  const opened = await call('GET', `/purchase/grn-drafts/${id}`)
  // The database keeps JSON with its keys sorted: compared by content, not key order.
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v)
  check('opening it gives the payload back as saved', opened.status === 200 && JSON.stringify(sorted(opened.body?.data?.payload)) === JSON.stringify(sorted(draftBody([]).payload)), opened.body?.data?.payload)
  // The windows decide "still waiting" from this, not from their capped picker lists (final review, 14 Dec 2026).
  check(
    'opening it names each PO with its status',
    (opened.body?.data?.orders ?? []).length === 2 && (opened.body?.data?.orders ?? []).every((o: any) => o.status === 'SENT'),
    opened.body?.data?.orders,
  )

  const after = {
    a: lineOf(await orderNow(A.id), A.lineIds[0]),
    b: lineOf(await orderNow(B.id), B.lineIds[0]),
    grns: await prisma.gRN.count({ where: { supplierId: ctx.s1 } }),
    packages: await prisma.stockPackage.count(),
  }
  check('a draft moves nothing: PO figures, receipts, packages unchanged', JSON.stringify(after) === JSON.stringify(before), { before, after })

  await new Promise((r) => setTimeout(r, 20))
  const again = await call('PATCH', `/purchase/grn-drafts/${id}`, draftBody([A.id, B.id], { challanNo: `ZZDR-${stamp}-2` }))
  const reread = (await call('GET', `/purchase/grn-drafts/${id}`)).body?.data
  check(
    'saving again updates the same draft',
    again.status === 200 && again.body?.data?.id === id && reread?.challanNo === `ZZDR-${stamp}-2` && new Date(reread?.updatedAt).getTime() > new Date(row?.updatedAt ?? 0).getTime(),
    { again: again.body, challan: reread?.challanNo },
  )

  const two = await call('POST', '/purchase/grn-drafts', draftBody([A.id, B.id], { kind: 'RECEIVE' }))
  const C = await makeOrder([5], { supplierId: ctx.s2 })
  const other = await call('POST', '/purchase/grn-drafts', draftBody([A.id, C.id]))
  const head = await call('POST', '/masters/items', { name: `ZZTEST Draft service ${stamp}`, type: 'CONSUMABLE', categoryId: ctx.expensesId, uomId: ctx.nos })
  const svc = await call('POST', '/purchase/orders', { supplierId: ctx.s1, deliveryWarehouseId: ctx.storeId, isService: true, lines: [{ itemId: head.body.data.id, qty: 1, unitRate: 500, gstRate: 18 }] })
  await call('PATCH', `/purchase/orders/${svc.body.data.id}/send`)
  const service = await call('POST', '/purchase/grn-drafts', draftBody([A.id, svc.body.data.id]))
  check(
    'refusals: RECEIVE with 2 POs, another supplier\'s PO, a service PO',
    two.body?.code === 'DRAFT_ONE_PO' && other.body?.code === 'DRAFT_PO_OTHER_SUPPLIER' && service.body?.code === 'DRAFT_PO_SERVICE',
    { two: two.body?.code, other: other.body?.code, service: service.body?.code },
  )

  const big = await call('POST', '/purchase/grn-drafts', draftBody([A.id], { payload: { v: 1, rolls: 'x'.repeat(1_000_001) } }))
  check('a draft over 1 MB is refused', big.status === 400 && big.body?.code === 'DRAFT_TOO_BIG', { status: big.status, code: big.body?.code })

  const viewer = await viewOnlyUser()
  const denied = await asToken(viewer.token, () => call('POST', '/purchase/grn-drafts', draftBody([A.id])))
  const listed = await asToken(viewer.token, () => call('GET', '/purchase/grn-drafts'))
  await call('DELETE', `/settings/users/${viewer.userId}`)
  check('a view-only user cannot save a draft (but may see the list)', denied.status === 403 && listed.status === 200, { denied: denied.status, listed: listed.status })

  const gone = await call('DELETE', `/purchase/grn-drafts/${id}`)
  const missing = await call('GET', `/purchase/grn-drafts/${id}`)
  check('delete: gone (404 after)', okay(gone) && missing.status === 404 && missing.body?.code === 'DRAFT_NOT_FOUND', { gone: gone.status, missing: missing.status })

  // Booking a draft is the ordinary save; it removes the draft, once (plan Task 3).
  const D = await makeOrder([10]), E = await makeOrder([10])
  const d1 = (await call('POST', '/purchase/grn-drafts', draftBody([D.id, E.id]))).body?.data?.id
  const booked = await bookGrn([D.id, E.id], [{ poLineId: D.lineIds[0], qty: 10 }, { poLineId: E.lineIds[0], qty: 10 }], { draftId: d1 })
  const afterBook = await call('GET', `/purchase/grn-drafts/${d1}`)
  check("booking with the draft's id saves the receipt and removes the draft", booked.status === 201 && afterBook.status === 404, { booked: booked.status, draft: afterBook.status })

  const F = await makeOrder([10]), G = await makeOrder([10])
  const taken = nextChallan()
  await bookGrn([G.id], [{ poLineId: G.lineIds[0], qty: 1 }], { challanNo: taken })
  const d2 = (await call('POST', '/purchase/grn-drafts', draftBody([F.id]))).body?.data?.id
  const refused = await bookGrn([F.id], [{ poLineId: F.lineIds[0], qty: 5 }], { draftId: d2, challanNo: taken })
  const kept = await call('GET', `/purchase/grn-drafts/${d2}`)
  check('a booking refused (challan taken) keeps the draft', refused.status === 409 && kept.status === 200, { refused: refused.body?.code, draft: kept.status })
  await call('DELETE', `/purchase/grn-drafts/${d2}`)

  const H = await makeOrder([10])
  const d3 = (await call('POST', '/purchase/grn-drafts', draftBody([H.id]))).body?.data?.id
  const both = await Promise.all([
    bookGrn([H.id], [{ poLineId: H.lineIds[0], qty: 4 }], { draftId: d3, requestId: `zztest-${stamp}-d3a` }),
    bookGrn([H.id], [{ poLineId: H.lineIds[0], qty: 4 }], { draftId: d3, requestId: `zztest-${stamp}-d3b` }),
  ])
  const codes = both.map((r) => (r.status === 201 ? 201 : r.body?.code)).sort()
  const hNow = lineOf(await orderNow(H.id), H.lineIds[0])
  check('two bookings of one draft: one receipt', JSON.stringify(codes) === JSON.stringify([201, 'DRAFT_GONE'].sort()) && hNow.rec === 4, { codes, received: hNow.rec })
}

async function main() {
  const db = process.env.DATABASE_URL ?? ''
  if (!/localhost:5433\/lderp_register\b/.test(db)) { console.error('Refusing to run: DATABASE_URL is not the private test copy lderp_register.'); process.exitCode = 2; return }
  if (!['localhost', '127.0.0.1'].includes(new URL(API).hostname)) { console.error(`Refusing to run: ${API} is not a local test API.`); process.exitCode = 2; return }
  token = await login(process.env.E2E_EMAIL ?? '', process.env.E2E_PASSWORD ?? '')
  if (!token) throw new Error('login failed')

  if (runs('schema')) await schemaSection()
  await setup()
  if (runs('create')) await createSection()
  if (runs('lots')) await lotsSection()
  if (runs('challan')) await challanSection()
  if (runs('once')) await onceSection()
  if (runs('correct')) await correctSection()
  if (runs('reads')) await readsSection()
  if (runs('bills')) await billsSection()
  if (runs('chain')) await chainSection()
  if (runs('fixes')) await fixesSection()
  if (runs('minors')) await minorsSection()
  if (runs('drafts')) await draftsSection()

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())

void call
