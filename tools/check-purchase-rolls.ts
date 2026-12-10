/**
 * Checks purchase rolls (design: docs/superpowers/specs/2026-12-10-purchase-rolls-design.md,
 * plan: docs/superpowers/plans/2026-12-10-purchase-rolls.md) against a running API and the private
 * test copy `lderp_register` only. Refuses any other database. Each run makes its own ZZTEST items,
 * orders and receipts, named with the time. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_register?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *   npx tsx ../../tools/check-purchase-rolls.ts [--only=key,save,sum,edit,split,old,untracked,delete]
 */
import { prisma } from '../packages/database/src/index'
import * as lotNumber from '../apps/api/src/lib/lotNumber'

const API = (process.env.E2E_API || 'http://localhost:5108/api').replace(/\/+$/, '')
const only = (process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? '').split(',').filter(Boolean)
const runs = (section: string) => !only.length || only.includes(section)

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}

type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const stamp = Date.now().toString().slice(-6)
const today = new Date().toISOString().slice(0, 10)

async function login(email: string, password: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const j: any = await r.json().catch(() => null)
  return (j?.accessToken ?? j?.data?.accessToken ?? '') as string
}

// ── Test data ────────────────────────────────────────────────────────────────

let ctx: { supplierId: string; storeId: string; otherStoreId: string; mtr: string; trackedCategoryId: string; untrackedItemId: string }

async function setup() {
  const units = (await call('GET', '/masters/uoms?limit=100')).body.data as Array<{ id: string; symbol: string }>
  const cats = (await call('GET', '/masters/item-categories?limit=200')).body.data as Array<{ id: string; name: string; parentId: string | null; itemGroup?: string; isActive?: boolean; trackPackages?: boolean }>
  const raw = cats.filter((c) => c.parentId && c.isActive !== false && (c.itemGroup ?? 'RAW_MATERIALS') === 'RAW_MATERIALS' && c.trackPackages !== false)
  const tracked = raw.find((c) => /fabric/i.test(c.name)) ?? raw[0]
  // An item not kept in packages: "Track by package" passes down from the main
  // category, so it has to be off on the whole chain (a ZZTEST item first, never VHAGAR).
  const untracked = await prisma.item.findMany({
    where: {
      isActive: true,
      variants: { none: {} },
      category: { trackPackages: false, OR: [{ parentId: null }, { parent: { trackPackages: false, parentId: null } }], itemGroup: { not: 'EXPENSES' } },
      NOT: { name: { contains: 'VHAGAR', mode: 'insensitive' } },
    },
    select: { id: true, name: true },
  })
  const untrackedItem = untracked.find((i) => i.name.startsWith('ZZTEST')) ?? untracked[0]
  if (!untrackedItem) throw new Error('The test copy needs an item whose category does not track packages.')
  const stores = (await call('GET', '/masters/warehouses?limit=100')).body.data as Array<{ id: string; name: string; isActive?: boolean; purpose?: string | null; departmentId?: string | null; kind?: string | null }>
  const store = stores.find((w) => w.name === 'Store')!
  const other = stores.find((w) => w.id !== store.id && w.isActive !== false && w.purpose !== 'SAMPLING' && !w.departmentId && (w.kind ?? 'GENERAL') === 'GENERAL')
  if (!other) throw new Error('The test copy needs a second ordinary store.')
  const supplier = ((await call('GET', '/masters/suppliers?limit=5')).body.data as Array<{ id: string }>)[0]
  ctx = {
    supplierId: supplier.id,
    storeId: store.id,
    otherStoreId: other.id,
    mtr: units.find((u) => u.symbol === 'mtr')!.id,
    trackedCategoryId: tracked.id,
    untrackedItemId: untrackedItem.id,
  }
}

let itemNo = 0
/** A sent order for one fresh ZZTEST item in metres. */
async function makeOrder(qty: number, opts: { untracked?: boolean } = {}) {
  itemNo++
  const itemId = opts.untracked
    ? ctx.untrackedItemId
    : ((await call('POST', '/masters/items', { name: `ZZTEST Rolls ${stamp}-${itemNo}`, type: 'RAW_MATERIAL', categoryId: ctx.trackedCategoryId, uomId: ctx.mtr })).body?.data?.id as string)
  if (!itemId) throw new Error('item could not be made')
  const po = await call('POST', '/purchase/orders', {
    supplierId: ctx.supplierId,
    deliveryWarehouseId: ctx.storeId,
    lines: [{ itemId, qty, unitRate: 100, gstRate: 5 }],
  })
  if (!okay(po)) throw new Error(`order: ${JSON.stringify(po.body)}`)
  const sent = await call('PATCH', `/purchase/orders/${po.body.data.id}/send`)
  if (!okay(sent)) throw new Error(`send: ${JSON.stringify(sent.body)}`)
  return { poId: po.body.data.id as string, poLineId: po.body.data.lines[0].id as string, itemId }
}

type RollIn = { rollNo?: number; qty: number; designNo?: string | null; shadeLot?: string | null; note?: string | null }
type LineIn = { warehouseId?: string; qty: number; rolls?: RollIn[] }

const lineBody = (poLineId: string, l: LineIn) => ({
  poLineId,
  warehouseId: l.warehouseId ?? ctx.storeId,
  receivedQty: l.qty,
  ...(l.rolls ? { packType: 'ROLL', rolls: l.rolls } : {}),
})

async function receive(poId: string, poLineId: string, lines: LineIn[]) {
  return call('POST', '/purchase/grn', { poId, challanNo: `ZZ-${stamp}`, challanDate: today, lines: lines.map((l) => lineBody(poLineId, l)) })
}

async function correct(grnId: string, poLineId: string, lines: LineIn[], extra: Record<string, unknown> = {}) {
  return call('PATCH', `/purchase/grn/${grnId}`, {
    challanNo: `ZZ-${stamp}`,
    challanDate: today,
    editReason: 'ZZTEST rolls check',
    lines: lines.map((l) => ({ ...lineBody(poLineId, l), inStockUnit: true })),
    ...extra,
  })
}

/** A receipt's lines with their rolls and lot, store by store. */
async function linesOf(grnId: string) {
  return prisma.gRNLine.findMany({
    where: { grnId },
    include: { rolls: { orderBy: { sortOrder: 'asc' } }, lot: true },
    orderBy: { id: 'asc' },
  })
}
const rollNos = (l: { rolls: Array<{ rollNo: number }> }) => l.rolls.map((r) => r.rollNo)

// ── Sections ─────────────────────────────────────────────────────────────────

async function keySection() {
  const rollKeyOf = (lotNumber as any).rollKeyOf as ((lot: string, n: number) => string) | undefined
  check('rollKeyOf is exported from lib/lotNumber', typeof rollKeyOf === 'function')
  if (typeof rollKeyOf !== 'function') return
  check('roll 3 goes before the year: P015-G042-L001-01-03-26-27', rollKeyOf('P015-G042-L001-01-26-27', 3) === 'P015-G042-L001-01-03-26-27', rollKeyOf('P015-G042-L001-01-26-27', 3))
  check('roll 100 takes three digits', rollKeyOf('P015-G042-L001-01-26-27', 100) === 'P015-G042-L001-01-100-26-27', rollKeyOf('P015-G042-L001-01-26-27', 100))
  check('a lot without a year part gets the number on the end', rollKeyOf('ABC', 2) === 'ABC-02', rollKeyOf('ABC', 2))
}

const THREE: RollIn[] = [
  { qty: 100, designNo: 'D-12', shadeLot: '4471' },
  { qty: 100, shadeLot: '4471' },
  { qty: 100, shadeLot: '4472', note: 'torn edge' },
]

/** One receipt of 300 mtr in three rolls; used by save and edit. */
async function threeRollReceipt() {
  const o = await makeOrder(1000)
  const g = await receive(o.poId, o.poLineId, [{ qty: 300, rolls: THREE }])
  return { ...o, g }
}

async function saveSection() {
  const { g } = await threeRollReceipt()
  check('a receipt with three rolls saves', okay(g), g.body)
  if (!okay(g)) return
  const [line] = await linesOf(g.body.data.id)
  check('the line is linked to its lot', !!line.lotId, line.lotId)
  const lot = line.lot
  check('the lot is a GRN lot named as the line\'s material lot', lot?.sourceType === 'GRN' && lot?.lotNumber === line.batchNumber && lot?.sourceId === g.body.data.id, lot)
  check('the lot holds 300 in 3 rolls, next roll 4', Number(lot?.qty) === 300 && lot?.rollCount === 3 && lot?.nextRollNo === 4, lot && { qty: lot.qty, rollCount: lot.rollCount, nextRollNo: lot.nextRollNo })
  check('the rolls are numbered 1, 2, 3', same(rollNos(line), [1, 2, 3]), rollNos(line))
  const key = (lotNumber as any).rollKeyOf as (lot: string, n: number) => string
  check('each roll\'s key is its lot with its number', line.rolls.every((r) => r.rollKey === key(line.batchNumber!, r.rollNo)), line.rolls.map((r) => r.rollKey))
  check('the rolls keep design, shade lot and note', line.rolls[0].designNo === 'D-12' && line.rolls[1].shadeLot === '4471' && line.rolls[2].note === 'torn edge', line.rolls)
  check('the line\'s package sizes follow the rolls', same(line.packQtys.map(Number), [100, 100, 100]), line.packQtys)
  check('the line\'s package notes are the rolls\' details in words', same(line.packNotes, ['Design D-12 · Shade 4471', 'Shade 4471', 'Shade 4472 · torn edge']), line.packNotes)
}

async function sumSection() {
  const o = await makeOrder(1000)
  const g = await receive(o.poId, o.poLineId, [{ qty: 300, rolls: [{ qty: 100 }, { qty: 150 }] }])
  check('rolls that add up to 250 when 300 arrived are refused', g.status === 400, g)
  check('…saying the packages add up to 250', /add up to 250/.test(JSON.stringify(g.body)), g.body)
}

async function editSection() {
  const { g, poLineId } = await threeRollReceipt()
  if (!okay(g)) return check('edit: the receipt to correct saves', false, g.body)
  const id = g.body.data.id
  const c1 = await correct(id, poLineId, [{ qty: 300, rolls: [{ rollNo: 1, qty: 150 }, { rollNo: 3, qty: 150 }] }])
  check('a correction leaving roll 2 out saves', okay(c1), c1.body)
  let [line] = await linesOf(id)
  check('rolls 1 and 3 keep their numbers', same(rollNos(line), [1, 3]), rollNos(line))
  check('the next roll is still 4', line.lot?.nextRollNo === 4 && line.lot?.rollCount === 2, line.lot)
  const c2 = await correct(id, poLineId, [{ qty: 300, rolls: [{ rollNo: 1, qty: 100 }, { rollNo: 3, qty: 100 }, { qty: 100 }] }])
  check('a correction adding a roll saves', okay(c2), c2.body)
  ;[line] = await linesOf(id)
  check('the added roll is 4, never the removed 2', same(rollNos(line), [1, 3, 4]), rollNos(line))
  check('the next roll is 5', line.lot?.nextRollNo === 5, line.lot?.nextRollNo)
  const c3 = await correct(id, poLineId, [{ qty: 300, rolls: [{ rollNo: 1, qty: 100 }, { rollNo: 2, qty: 100 }, { rollNo: 3, qty: 50 }, { rollNo: 4, qty: 50 }] }])
  check('a correction sending back the removed number saves', okay(c3), c3.body)
  ;[line] = await linesOf(id)
  check('roll number 2 sent back is a new roll: 5', same(rollNos(line), [1, 5, 3, 4]), rollNos(line))
  check('the next roll is 6', line.lot?.nextRollNo === 6 && line.lot?.rollCount === 4, line.lot)
}

async function splitSection() {
  const o = await makeOrder(1000)
  const g = await receive(o.poId, o.poLineId, [
    { qty: 300, rolls: [{ qty: 100 }, { qty: 100 }, { qty: 100 }] },
    { qty: 200, warehouseId: ctx.otherStoreId, rolls: [{ qty: 100 }, { qty: 100 }] },
  ])
  check('one order line into two stores with rolls saves', okay(g), g.body)
  if (!okay(g)) return
  const lines = await linesOf(g.body.data.id)
  const a = lines.find((l) => l.warehouseId === ctx.storeId)!
  const b = lines.find((l) => l.warehouseId === ctx.otherStoreId)!
  check('both lines share one lot', !!a.lotId && a.lotId === b.lotId, [a.lotId, b.lotId])
  check('rolls 1–3 in the first store, 4–5 in the second', same(rollNos(a), [1, 2, 3]) && same(rollNos(b), [4, 5]), [rollNos(a), rollNos(b)])
  check('the lot holds 500 in 5 rolls, next 6', Number(a.lot?.qty) === 500 && a.lot?.rollCount === 5 && a.lot?.nextRollNo === 6, a.lot)
  const c = await correct(g.body.data.id, o.poLineId, [
    { qty: 300, rolls: [1, 2, 3].map((n) => ({ rollNo: n, qty: 100 })) },
    { qty: 200, warehouseId: ctx.otherStoreId, rolls: [4, 5].map((n) => ({ rollNo: n, qty: 100 })) },
  ])
  check('the same rolls sent back save', okay(c), c.body)
  const after = await linesOf(g.body.data.id)
  check('their numbers do not change', same(rollNos(after.find((l) => l.warehouseId === ctx.storeId)!), [1, 2, 3]) && same(rollNos(after.find((l) => l.warehouseId === ctx.otherStoreId)!), [4, 5]))
}

async function oldSection() {
  const { g, poLineId } = await threeRollReceipt()
  if (!okay(g)) return check('old: the receipt saves', false, g.body)
  const id = g.body.data.id
  // Made to look like a receipt from before rolls: no lot link, no rolls.
  const [line] = await linesOf(id)
  await prisma.gRNRoll.deleteMany({ where: { lineId: line.id } })
  await prisma.gRNLine.update({ where: { id: line.id }, data: { lotId: null } })
  const stickers = async () => (await prisma.stockPackage.findMany({ where: { grnLineId: line.id, status: { not: 'VOID' } }, select: { id: true }, orderBy: { id: 'asc' } })).map((p) => p.id)
  const before = await stickers()
  // The new form sends the sizes it loaded as rolls without numbers.
  const c = await correct(id, poLineId, [{ qty: 300, rolls: THREE }], { vehicleNo: 'MH01ZZ9999' })
  check('an old receipt corrected for its vehicle number saves', okay(c), c.body)
  const [after] = await linesOf(id)
  check('it still has no rolls', after.rolls.length === 0, rollNos(after))
  check('…and no lot link', after.lotId === null, after.lotId)
  check('…and its package sizes are the same', same(after.packQtys.map(Number), [100, 100, 100]), after.packQtys)
  check('…and its stickers are the same', same(await stickers(), before))
}

async function untrackedSection() {
  const o = await makeOrder(1000, { untracked: true })
  const g = await receive(o.poId, o.poLineId, [{ qty: 300, rolls: [{ qty: 150 }, { qty: 150 }] }])
  check('an item without "Track by package" received with rolls saves', okay(g), g.body)
  if (!okay(g)) return
  const [line] = await linesOf(g.body.data.id)
  check('no rolls are kept for it', line.rolls.length === 0, rollNos(line))
  check('no package sizes are kept for it', line.packQtys.length === 0, line.packQtys)
  check('its lot is still a lot record', !!line.lot && line.lot.lotNumber === line.batchNumber, line.lot)
}

async function deleteSection() {
  const { g } = await threeRollReceipt()
  if (!okay(g)) return check('delete: the receipt saves', false, g.body)
  const [line] = await linesOf(g.body.data.id)
  const del = await call('DELETE', `/purchase/grn/${g.body.data.id}`)
  check('a fresh receipt with rolls can be deleted', okay(del), del.body)
  check('its rolls are gone', (await prisma.gRNRoll.count({ where: { lineId: line.id } })) === 0)
  check('its lot record is gone', (await prisma.lot.count({ where: { lotNumber: line.batchNumber ?? '-' } })) === 0)
}

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_register') { console.error(`Refusing to run: ${dbName} is not lderp_register.`); process.exitCode = 2; return }
  if (!['localhost', '127.0.0.1'].includes(new URL(API).hostname)) { console.error(`Refusing to run: ${API} is not a local test API.`); process.exitCode = 2; return }
  token = await login(email, password)
  if (!token) throw new Error('login failed')
  await setup()

  const sections: Array<[string, () => Promise<void>]> = [
    ['key', keySection], ['save', saveSection], ['sum', sumSection], ['edit', editSection],
    ['split', splitSection], ['old', oldSection], ['untracked', untrackedSection], ['delete', deleteSection],
  ]
  for (const [name, fn] of sections) {
    if (!runs(name)) continue
    try { await fn() } catch (e) { check(`${name}: ran without an error`, false, String((e as Error).message ?? e)) }
  }

  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
