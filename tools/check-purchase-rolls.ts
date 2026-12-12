/**
 * Checks purchase rolls (design: docs/superpowers/specs/2026-12-10-purchase-rolls-design.md,
 * plan: docs/superpowers/plans/2026-12-10-purchase-rolls.md) against a running API and the private
 * test copy `lderp_register` only. Refuses any other database. Each run makes its own ZZTEST items,
 * orders and receipts, named with the time. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_register?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *   npx tsx ../../tools/check-purchase-rolls.ts [--only=key,save,sum,edit,split,old,untracked,delete,stickers,correct,restick,details,scan,print,trace,scale,review]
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

let ctx: { supplierId: string; storeId: string; otherStoreId: string; mtr: string; pcs: string; box: string; trackedCategoryId: string; untrackedItemId: string }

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
  let untrackedItem: { id: string; name: string } | undefined = untracked.find((i) => i.name.startsWith('ZZTEST'))
  if (!untrackedItem) {
    // None of its own left (the test data is cleaned up after each run): make one, never borrow a real item.
    // A sub-category off "Track by package" on its whole chain: raw materials first, else finished goods.
    const cats = await prisma.itemCategory.findMany({
      where: { isActive: true, trackPackages: false, parentId: { not: null }, itemGroup: { in: ['RAW_MATERIALS', 'FINISHED_GOODS'] }, parent: { trackPackages: false } },
      select: { id: true, itemGroup: true },
    })
    const cat = cats.find((c) => c.itemGroup === 'RAW_MATERIALS') ?? cats[0]
    const pcs = units.find((u) => u.symbol === 'pcs')
    if (!cat || !pcs) throw new Error('The test copy needs a category that does not track packages.')
    // Straight into the test copy (main() refuses any other): a finished good would otherwise need a
    // style, which this check does not care about. Named ZZTEST, so the run's clean-up takes it away.
    untrackedItem = await prisma.item.create({
      data: { code: `ZZT-UNTR-${stamp}`, name: `ZZTEST Untracked ${stamp}`, type: cat.itemGroup === 'FINISHED_GOODS' ? 'FINISHED_GOOD' : 'RAW_MATERIAL', categoryId: cat.id, uomId: pcs.id },
      select: { id: true, name: true },
    })
  }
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
    pcs: units.find((u) => u.symbol === 'pcs')!.id,
    box: units.find((u) => u.symbol === 'box')!.id,
    trackedCategoryId: tracked.id,
    untrackedItemId: untrackedItem.id,
  }
}

let itemNo = 0
/** A sent order for one fresh ZZTEST item in metres. */
async function makeOrder(qty: number, opts: { untracked?: boolean; packOf?: number } = {}) {
  itemNo++
  const itemId = opts.untracked
    ? ctx.untrackedItemId
    : ((await call('POST', '/masters/items', { name: `ZZTEST Rolls ${stamp}-${itemNo}`, type: 'RAW_MATERIAL', categoryId: ctx.trackedCategoryId, uomId: opts.packOf ? ctx.pcs : ctx.mtr })).body?.data?.id as string)
  if (!itemId) throw new Error('item could not be made')
  // Bought in boxes of `packOf`: the order line is in boxes, stock in pieces.
  if (opts.packOf) await call('PATCH', `/masters/items/${itemId}/buy-units`, { units: [{ uomId: ctx.box, factor: opts.packOf, isDefault: true }] })
  const po = await call('POST', '/purchase/orders', {
    supplierId: ctx.supplierId,
    deliveryWarehouseId: ctx.storeId,
    lines: [{ itemId, qty, unitRate: 100, gstRate: 5, ...(opts.packOf ? { uomId: ctx.box } : {}) }],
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
  return call('POST', '/purchase/grn', { poId, challanNo: `ZZ-${stamp}-${Math.random().toString(36).slice(2, 7)}`, challanDate: today, lines: lines.map((l) => lineBody(poLineId, l)) })
}

async function correct(grnId: string, poLineId: string, lines: LineIn[], extra: Record<string, unknown> = {}) {
  return call('PATCH', `/purchase/grn/${grnId}`, {
    challanNo: `ZZ-${stamp}-${Math.random().toString(36).slice(2, 7)}`,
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
  { qty: 100, note: 'first in' },
  { qty: 100 },
  { qty: 100, note: 'torn edge' },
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
  check('the rolls keep their notes', line.rolls[0].note === 'first in' && line.rolls[1].note === null && line.rolls[2].note === 'torn edge', line.rolls.map((r) => r.note))
  check('the line\'s package sizes follow the rolls', same(line.packQtys.map(Number), [100, 100, 100]), line.packQtys)
  check('the line\'s package notes are the rolls\' notes', same(line.packNotes, ['first in', '', 'torn edge']), line.packNotes)

  // Design no. and shade lot are no longer used (owner, 10 Dec 2026): sent by an old screen, they are not kept.
  const o = await makeOrder(1000)
  const old = await receive(o.poId, o.poLineId, [{ qty: 200, rolls: [{ qty: 100, designNo: 'D-12', shadeLot: '4471', note: 'n1' }, { qty: 100, shadeLot: '4472' }] }])
  check('a receipt sent with a design no. and shade lot still saves', okay(old), old.body)
  if (okay(old)) {
    const [ol] = await linesOf(old.body.data.id)
    check('…without keeping the design no. or shade lot', ol.rolls.every((r) => r.designNo === null && r.shadeLot === null), ol.rolls.map((r) => [r.designNo, r.shadeLot]))
    check('…and its package notes are the notes alone', same(ol.packNotes, ['n1', '']), ol.packNotes)
  }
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

  // The first store's line written again (the database may then hand it back last): a correction still opens in the saved order.
  await prisma.gRNLine.update({ where: { id: a.id }, data: { lotId: null } })
  await prisma.gRNLine.update({ where: { id: a.id }, data: { lotId: a.lotId } })
  const view = await call('GET', `/purchase/grn/${g.body.data.id}?view=editing`)
  const order = ((view.body?.data?.lines ?? []) as Array<{ id: string }>).map((l) => l.id)
  check('a correction opens with the lines in the order they were received', same(order, [a.id, b.id]), { order, saved: [a.id, b.id] })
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

/** A line's live stickers, oldest code first. */
const stickersOf = (lineId: string) =>
  prisma.stockPackage.findMany({ where: { grnLineId: lineId, status: { not: 'VOID' } }, orderBy: { code: 'asc' } })

async function stickersSection() {
  const { g } = await threeRollReceipt()
  if (!okay(g)) return check('stickers: the receipt saves', false, g.body)
  const [line] = await linesOf(g.body.data.id)
  const packs = await stickersOf(line.id)
  check('three rolls make three stickers', packs.length === 3, packs.length)
  check('each sticker is its roll, in roll order', same(packs.map((p) => p.grnRollId), line.rolls.map((r) => r.id)), packs.map((p) => p.grnRollId))
  check("each sticker holds its roll’s quantity", packs.every((p, i) => Number(p.initialQty) === Number(line.rolls[i]?.qty)), packs.map((p) => p.initialQty))
  check("each sticker’s note is its roll’s note", same(packs.map((p) => p.notes ?? ''), ['first in', '', 'torn edge']), packs.map((p) => p.notes))
  check('none is marked printed', packs.every((p) => p.printCount === 0), packs.map((p) => p.printCount))
  const ready = await call('GET', `/packages/ready?sourceType=GRN&sourceId=${g.body.data.id}`)
  check('all three wait in Ready to print', ready.body?.data?.count === 3, ready.body?.data?.count)

  const label = await call('GET', `/packages/labels?ids=${packs[1]?.id}`)
  const roll = label.body?.data?.packages?.[0]?.roll
  check("roll 2’s sticker prints Lot … · Roll 2 of 3", roll?.no === 2 && roll?.of === 3 && roll?.inLot === 3 && roll?.lot === line.batchNumber, roll ?? label.body)

  // Left on "1 sticker for all": the stickers the item's rule makes are its rolls.
  const o = await makeOrder(1000)
  const plain = await receive(o.poId, o.poLineId, [{ qty: 250 }])
  check('a receipt with no packages listed saves', okay(plain), plain.body)
  if (okay(plain)) {
    const [pl] = await linesOf(plain.body.data.id)
    const pp = await stickersOf(pl.id)
    check('its stickers became numbered rolls', pp.length > 0 && same(rollNos(pl), pp.map((_, i) => i + 1)), [rollNos(pl), pp.length])
    check('…each sticker linked to its roll', pp.every((p, i) => p.grnRollId === pl.rolls[i]?.id), pp.map((p) => p.grnRollId))
    check('…and its lot counts them', pl.lot?.rollCount === pp.length && pl.lot?.nextRollNo === pp.length + 1, pl.lot)
  }

  // Ordered in boxes of 20, received as 2 boxes in two rolls of one box each.
  const b = await makeOrder(5, { packOf: 20 })
  const boxed = await receive(b.poId, b.poLineId, [{ qty: 2, rolls: [{ qty: 1, note: 'B1' }, { qty: 1, note: 'B2' }] }])
  check('rolls on a line ordered in boxes save', okay(boxed), boxed.body)
  if (okay(boxed)) {
    const [bl] = await linesOf(boxed.body.data.id)
    const bp = await stickersOf(bl.id)
    check('the line holds 40 pieces in two packages of 20', Number(bl.acceptedQty) === 40 && same(bl.packQtys.map(Number), [20, 20]), [bl.acceptedQty, bl.packQtys])
    check('its rolls hold 20 pieces each, like the packages', same(bl.rolls.map((r) => Number(r.qty)), [20, 20]), bl.rolls.map((r) => r.qty))
    check('two stickers of 20, each its roll', bp.length === 2 && bp.every((p, i) => Number(p.initialQty) === 20 && p.grnRollId === bl.rolls[i]?.id), bp.map((p) => [p.initialQty, p.grnRollId]))
  }
}

async function correctSection() {
  const { g, poLineId } = await threeRollReceipt()
  if (!okay(g)) return check('correct: the receipt saves', false, g.body)
  const id = g.body.data.id
  let [line] = await linesOf(id)
  const codeOf = async (rollId: string) => (await prisma.stockPackage.findFirst({ where: { grnRollId: rollId, status: { not: 'VOID' } } }))?.code ?? null
  const before = await Promise.all(line.rolls.map((r) => codeOf(r.id)))
  check('correct: each roll starts with its sticker', before.every(Boolean), before)

  // Roll 2 resized: only its sticker is made again.
  const c1 = await correct(id, poLineId, [{ qty: 350, rolls: [{ rollNo: 1, qty: 100 }, { rollNo: 2, qty: 150 }, { rollNo: 3, qty: 100 }] }])
  check('a correction resizing roll 2 saves', okay(c1), c1.body)
  ;[line] = await linesOf(id)
  const after = await Promise.all(line.rolls.map((r) => codeOf(r.id)))
  check('rolls 1 and 3 keep their stickers', after[0] === before[0] && after[2] === before[2], [before, after])
  check('roll 2 gets a new sticker', !!after[1] && after[1] !== before[1], [before[1], after[1]])
  const r2 = await prisma.stockPackage.findFirst({ where: { grnRollId: line.rolls[1].id, status: { not: 'VOID' } } })
  check('…of 150', Number(r2?.initialQty) === 150, r2?.initialQty)
  check('…and its old one is withdrawn', (await prisma.stockPackage.findFirst({ where: { code: before[1]! } }))?.status === 'VOID')

  // A roll added: one new sticker for it.
  const c2 = await correct(id, poLineId, [{ qty: 450, rolls: [{ rollNo: 1, qty: 100 }, { rollNo: 2, qty: 150 }, { rollNo: 3, qty: 100 }, { qty: 100, note: 'added' }] }])
  check('a correction adding a roll saves', okay(c2), c2.body)
  ;[line] = await linesOf(id)
  const added = line.rolls.find((r) => r.rollNo === 4)
  check('the added roll is 4 and has its own sticker', !!added && !!(await codeOf(added.id)), rollNos(line))
  check('the other three keep theirs', (await codeOf(line.rolls[0].id)) === before[0] && (await codeOf(line.rolls[2].id)) === before[2])

  // Roll 3 removed: its sticker comes off.
  const c3 = await correct(id, poLineId, [{ qty: 350, rolls: [{ rollNo: 1, qty: 100 }, { rollNo: 2, qty: 150 }, { rollNo: 4, qty: 100 }] }])
  check('a correction removing roll 3 saves', okay(c3), c3.body)
  check('roll 3’s sticker is withdrawn', (await prisma.stockPackage.findFirst({ where: { code: before[2]! } }))?.status === 'VOID')
  ;[line] = await linesOf(id)
  check('rolls 1, 2, 4 remain', same(rollNos(line), [1, 2, 4]), rollNos(line))
  const live = await stickersOf(line.id)
  check('one live sticker a roll', live.length === 3 && same(live.map((p) => p.grnRollId).sort(), line.rolls.map((r) => r.id).sort()), live.map((p) => p.grnRollId))

  // Roll 1 split in the store: it can no longer change size or go.
  const r1 = await prisma.stockPackage.findFirst({ where: { grnRollId: line.rolls[0].id, status: 'IN_STOCK' } })
  const split = await call('POST', `/packages/${r1?.id}/split`, { qtys: [40, 60] })
  check('roll 1’s sticker can be split in the store', okay(split), split.body)
  const c4 = await correct(id, poLineId, [{ qty: 360, rolls: [{ rollNo: 1, qty: 110 }, { rollNo: 2, qty: 150 }, { rollNo: 4, qty: 100 }] }])
  check('resizing a split roll is refused', c4.status === 400 && c4.body?.code === 'ROLL_USED', c4.body)
  check('…saying which roll and why', /Roll 1 has been split/.test(c4.body?.message ?? ''), c4.body?.message)
  const c5 = await correct(id, poLineId, [{ qty: 250, rolls: [{ rollNo: 2, qty: 150 }, { rollNo: 4, qty: 100 }] }])
  check('removing a split roll is refused', c5.status === 400 && c5.body?.code === 'ROLL_USED', c5.body)
  ;[line] = await linesOf(id)
  check('…and nothing changed', same(rollNos(line), [1, 2, 4]) && Number(line.receivedQty) === 350, [rollNos(line), line.receivedQty])
  const view = await call('GET', `/purchase/grn/${id}?view=editing`)
  const locked = (view.body?.data?.lines?.[0]?.rolls ?? []).map((r: any) => r.locked)
  check('the correction view shows roll 1 locked as split, the others free', same(locked, ['split', null, null]), locked)
}

async function restickSection() {
  const { g } = await threeRollReceipt()
  if (!okay(g)) return check('restick: the receipt saves', false, g.body)
  let [line] = await linesOf(g.body.data.id)
  const ids = (await stickersOf(line.id)).map((p) => p.id)
  const r = await call('POST', '/packages/restick', { ids, qtys: [150, 150], packType: 'ROLL' })
  check('"Change stickers" on all three rolls into 2 of 150 works', okay(r), r.body)
  ;[line] = await linesOf(g.body.data.id)
  check('rolls 1–3 are gone, 4 and 5 are new', same(rollNos(line), [4, 5]), rollNos(line))
  check('the lot’s next roll is 6, with 2 rolls', line.lot?.nextRollNo === 6 && line.lot?.rollCount === 2, line.lot)
  check('the line now came packed as 150, 150', same(line.packQtys.map(Number), [150, 150]), line.packQtys)
  const live = await stickersOf(line.id)
  check('each new sticker is its new roll', live.length === 2 && same(live.map((p) => p.grnRollId), line.rolls.map((x) => x.id)), live.map((p) => p.grnRollId))
}

async function detailsSection() {
  const { g, poId, poLineId } = await threeRollReceipt()
  if (!okay(g)) return check('details: the receipt saves', false, g.body)
  const id = g.body.data.id
  let [line] = await linesOf(id)
  const view = await call('GET', `/purchase/grn/${id}/rolls`)
  check('Roll details lists the receipt\u2019s rolls with their lot', view.body?.data?.lines?.[0]?.lot === line.batchNumber && same((view.body?.data?.lines?.[0]?.rolls ?? []).map((r: any) => r.rollNo), [1, 2, 3]), view.body)

  // QC recorded: a correction is refused, roll details still save.
  const qc = await call('POST', '/purchase/qc', { grnId: id, lines: [{ grnLineId: line.id, rejectedQty: 0 }] })
  check('QC can be recorded on the receipt', okay(qc), qc.body)
  const fix = await correct(id, poLineId, [{ qty: 300, rolls: [{ rollNo: 1, qty: 100 }, { rollNo: 2, qty: 100 }, { rollNo: 3, qty: 100 }] }])
  check('after QC a correction is still refused', fix.status === 409, fix.status)
  const save = await call('PATCH', `/purchase/grn/${id}/rolls`, { rolls: [{ id: line.rolls[1].id, designNo: 'D-14', shadeLot: '4475', note: 'checked at cutting' }] })
  check('after QC roll 2\u2019s note saves', okay(save), save.body)
  ;[line] = await linesOf(id)
  check('roll 2 has its new note', line.rolls[1].note === 'checked at cutting', line.rolls[1].note)
  check('…and no design no. or shade lot (no longer used)', line.rolls[1].designNo === null && line.rolls[1].shadeLot === null, [line.rolls[1].designNo, line.rolls[1].shadeLot])
  check('the others are unchanged', line.rolls[0].note === 'first in' && line.rolls[2].note === 'torn edge', line.rolls.map((r) => r.note))
  const pk = await prisma.stockPackage.findFirst({ where: { grnRollId: line.rolls[1].id, status: { not: 'VOID' } } })
  check('roll 2\u2019s sticker carries the new note', pk?.notes === 'checked at cutting', pk?.notes)
  const audit = await prisma.auditLog.findFirst({ where: { entityType: 'GRNRoll', entityId: id }, orderBy: { createdAt: 'desc' } })
  check('the change is in the audit log', !!audit && audit.action === 'UPDATE', audit)

  const hist = await call('GET', `/purchase/orders/${poId}/history`)
  const act = (hist.body?.data?.activity ?? []).find((a: any) => a.what === 'Roll details changed')
  check('Goods receipt history shows "Roll details changed"', !!act && /^Roll 2: note — → checked at cutting$/.test(act.details ?? ''), act ?? hist.body?.data?.activity?.slice(0, 3))

  const scan = await call('GET', `/packages/scan/${pk?.code}`)
  check('the sticker\u2019s details name its roll', scan.body?.data?.roll?.rollNo === 2 && scan.body?.data?.roll?.grnId === id && scan.body?.data?.roll?.of === 3, scan.body?.data?.roll)

  // Another receipt's roll, and a cancelled receipt.
  const other = await threeRollReceipt()
  const [otherLine] = await linesOf(other.g.body.data.id)
  const wrong = await call('PATCH', `/purchase/grn/${id}/rolls`, { rolls: [{ id: otherLine.rolls[0].id, note: 'X' }] })
  check('a roll of another receipt is refused', wrong.status === 400 && wrong.body?.code === 'ROLL_NOT_ON_RECEIPT', wrong.body)
  const cancel = await call('PATCH', `/purchase/grn/${other.g.body.data.id}/cancel`, { reason: 'ZZTEST wrong receipt' })
  check('a receipt can be cancelled', okay(cancel), cancel.body)
  const late = await call('PATCH', `/purchase/grn/${other.g.body.data.id}/rolls`, { rolls: [{ id: otherLine.rolls[0].id, note: 'X' }] })
  check('a cancelled receipt\u2019s rolls are refused', late.status === 409 && late.body?.code === 'GRN_CANCELLED', late.body)
}

async function scanSection() {
  const { g } = await threeRollReceipt()
  if (!okay(g)) return check('scan: the receipt saves', false, g.body)
  const [line] = await linesOf(g.body.data.id)
  const r2 = line.rolls[1]
  const pk = await prisma.stockPackage.findFirst({ where: { grnRollId: r2.id, status: 'IN_STOCK' } })
  const byKey = await call('GET', `/packages/scan/${encodeURIComponent(r2.rollKey)}`)
  check('scanning roll 2\u2019s key finds its sticker', byKey.body?.data?.id === pk?.id, byKey.body?.data?.code ?? byKey.body)
  const messy = r2.rollKey.toLowerCase().split('-').join(' - ')
  const byMessy = await call('GET', `/packages/scan/${encodeURIComponent(messy)}`)
  check('…typed in small letters with spaces too', byMessy.body?.data?.id === pk?.id, [messy, byMessy.body?.data?.code ?? byMessy.body])
  const byCode = await call('GET', `/packages/scan/${pk?.code}`)
  check('scanning its PK code still works', byCode.body?.data?.id === pk?.id, byCode.body?.data?.code)

  // Split in the store: the key finds a live piece of the roll.
  const split = await call('POST', `/packages/${pk?.id}/split`, { qtys: [40] })
  check('roll 2\u2019s sticker can be split', okay(split), split.body)
  const pieces = await prisma.stockPackage.findMany({ where: { parentId: pk?.id } })
  check('its pieces stay roll 2', pieces.length > 0 && pieces.every((p) => p.grnRollId === r2.id), pieces.map((p) => p.grnRollId))
  const afterSplit = await call('GET', `/packages/scan/${encodeURIComponent(r2.rollKey)}`)
  check('after the split the key finds a live piece of roll 2', afterSplit.body?.data?.status === 'IN_STOCK' && pieces.some((p) => p.id === afterSplit.body?.data?.id), afterSplit.body?.data && { code: afterSplit.body.data.code, status: afterSplit.body.data.status })

  // A Job Work roll's key still finds its package.
  const jw = await prisma.customerGRNRoll.findFirst({ where: { rollKey: { not: null } }, orderBy: { id: 'desc' } })
  if (!jw?.rollKey) console.log('NOTE  no Job Work roll on the test copy: its key is not checked')
  else {
    const jwPkg = await prisma.stockPackage.findFirst({ where: { barcode: jw.barcode ?? jw.rollKey } })
    if (!jwPkg) console.log('NOTE  the Job Work roll found has no sticker: its key is not checked')
    else {
      const byJw = await call('GET', `/packages/scan/${encodeURIComponent(jw.rollKey)}`)
      check('a Job Work roll\u2019s key still finds its package', byJw.body?.data?.id === jwPkg.id, byJw.body?.data?.code ?? byJw.body)
    }
  }
}

async function printSection() {
  const { g, poId } = await threeRollReceipt()
  if (!okay(g)) return check('print: the receipt saves', false, g.body)
  const [line] = await linesOf(g.body.data.id)
  // A roll saved before 10 Dec with a design no. and shade lot: they stay in the database, unshown.
  await prisma.gRNRoll.update({ where: { id: line.rolls[0].id }, data: { designNo: 'D-12', shadeLot: '4471' } })
  const pr = await call('GET', `/purchase/grn/${g.body.data.id}/print`)
  const pl = pr.body?.data?.grn?.lines?.[0]
  check('the GRN print has the receipt lot', !!pr.body?.data?.grn?.lotNo && pr.body.data.grn.lotNo === (await prisma.gRN.findUnique({ where: { id: g.body.data.id } }))?.lotNo, pr.body?.data?.grn?.lotNo)
  check('…each line its material lot', pl?.lot === line.batchNumber, pl?.lot)
  const keys = line.rolls.map((r) => [r.rollNo, r.rollKey, 100, r.note])
  check('…and its three rolls, each with its Lot No and note', same((pl?.rolls ?? []).map((r: any) => [r.rollNo, r.rollKey, r.qty, r.note]), keys), pl?.rolls)
  const unshown = (x: unknown) => !/D-12|4471|shadeLot|designNo|shades/.test(JSON.stringify(x ?? null))
  check('…and no design no., shade lot or shade totals', unshown({ rolls: pl?.rolls, shades: pl?.shades }), { rolls: pl?.rolls, shades: pl?.shades })
  const hist = await call('GET', `/purchase/orders/${poId}/history`)
  const hl = hist.body?.data?.receipts?.[0]?.lines?.[0]
  check('Goods receipt history lists the rolls with their Lot No', same((hl?.rolls ?? []).map((r: any) => [r.rollNo, r.rollKey, r.qty, r.note]), keys), hl?.rolls)
  check('…and no design no., shade lot or shade totals', unshown({ rolls: hl?.rolls, shades: hl?.shades }), { rolls: hl?.rolls, shades: hl?.shades })
}

async function traceSection() {
  const { g } = await threeRollReceipt()
  if (!okay(g)) return check('trace: the receipt saves', false, g.body)
  const [line] = await linesOf(g.body.data.id)
  const r2 = line.rolls[1]
  const pk = await prisma.stockPackage.findFirst({ where: { grnRollId: r2.id, status: 'IN_STOCK' } })
  const byKey = await call('GET', `/trace/search?q=${encodeURIComponent(r2.rollKey)}`)
  const hit = (byKey.body?.data ?? []).find((h: any) => h.kind === 'PACKAGE')
  check('Track & Trace finds roll 2 by its key', hit?.id === pk?.id, byKey.body?.data)
  check('…named by its sticker code, roll and lot', hit?.title === pk?.code && /Roll 2 of 3/.test(hit?.sub ?? '') && (hit?.sub ?? '').includes(line.batchNumber!), hit)
  const byCode = await call('GET', `/trace/search?q=${pk?.code}`)
  check('…and by its PK code', (byCode.body?.data ?? []).some((h: any) => h.kind === 'PACKAGE' && h.id === pk?.id), byCode.body?.data)
  const byLot = await call('GET', `/trace/search?q=${encodeURIComponent(line.batchNumber!)}`)
  const lotHits = (byLot.body?.data ?? []).filter((h: any) => h.kind === 'PACKAGE')
  check('searching the lot lists its three rolls', lotHits.length === 3, lotHits.map((h: any) => h.title))

  await prisma.gRNRoll.update({ where: { id: r2.id }, data: { designNo: 'D-12', shadeLot: '4471' } })
  await call('PATCH', `/purchase/grn/${g.body.data.id}/rolls`, { rolls: [{ id: r2.id, note: 'kept for cutting' }] })
  const tr = await call('GET', `/trace/package/${pk?.id}`)
  const steps = (tr.body?.data?.steps ?? []) as Array<{ title: string; detail?: string }>
  check('its timeline starts with the receipt', /^Received on GRN-/.test(steps[0]?.title ?? '') && /Roll 2 of 3/.test(steps[0]?.detail ?? ''), steps[0])
  check('…then its sticker being made', steps.some((s) => s.title === 'Sticker made'), steps.map((s) => s.title))
  check('…and the roll details being changed', steps.some((s) => s.title === 'Roll details changed' && /note — → kept for cutting/.test(s.detail ?? '')), steps.map((s) => [s.title, s.detail]))
  check('the trace names the roll', tr.body?.data?.roll?.rollNo === 2 && tr.body?.data?.roll?.note === 'kept for cutting', tr.body?.data?.roll)
  check('…with no design no. or shade lot, even one saved before', !/D-12|4471|Design|Shade|shadeLot|designNo/.test(JSON.stringify([tr.body?.data?.roll, steps])), [tr.body?.data?.roll, steps[0]])
}

/** Queries the test API has run so far (it logs each one): to see what a request costs. */
const QUERY_LOG = process.env.QUERY_LOG ?? ''
async function queriesSoFar(): Promise<number> {
  if (!QUERY_LOG) return NaN
  const { readFileSync } = await import('fs')
  return (readFileSync(QUERY_LOG, 'utf8').match(/^prisma:query /gm) ?? []).length
}
async function costOf(fn: () => Promise<unknown>): Promise<number> {
  const before = await queriesSoFar()
  await fn()
  await new Promise((r) => setTimeout(r, 1500))
  return (await queriesSoFar()) - before
}

async function scaleSection() {
  if (!QUERY_LOG) return console.log('NOTE  QUERY_LOG not set: the scale checks need the test API\u2019s log')
  const small = await makeOrder(1000)
  const big = await makeOrder(1000)
  const rollsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ qty: 10, note: i % 2 ? 'odd' : 'even' }))
  const gs = await receive(small.poId, small.poLineId, [{ qty: 30, rolls: rollsOf(3) }])
  const gb = await receive(big.poId, big.poLineId, [{ qty: 600, rolls: rollsOf(60) }])
  check('a receipt of 60 rolls saves', okay(gb), gb.body)
  if (!okay(gs) || !okay(gb)) return
  const sameRolls = (n: number) => Array.from({ length: n }, (_, i) => ({ rollNo: i + 1, qty: 10, note: i % 2 ? 'odd' : 'even' }))
  const cs = await costOf(() => correct(gs.body.data.id, small.poLineId, [{ qty: 30, rolls: sameRolls(3) }], { vehicleNo: 'MH01ZZ0001' }))
  const cb = await costOf(() => correct(gb.body.data.id, big.poLineId, [{ qty: 600, rolls: sameRolls(60) }], { vehicleNo: 'MH01ZZ0001' }))
  check('correcting the vehicle no. of 60 rolls costs about the same queries as of 3', cb - cs < 15, { three: cs, sixty: cb })
  const [ls] = await linesOf(gs.body.data.id)
  const [lb] = await linesOf(gb.body.data.id)
  const ds = await costOf(() => call('PATCH', `/purchase/grn/${gs.body.data.id}/rolls`, { rolls: ls.rolls.map((r) => ({ id: r.id, note: 'S9' })) }))
  const db = await costOf(() => call('PATCH', `/purchase/grn/${gb.body.data.id}/rolls`, { rolls: lb.rolls.map((r) => ({ id: r.id, note: 'S9' })) }))
  check('saving the note of 60 rolls costs about the same queries as of 3', db - ds < 15, { three: ds, sixty: db })
  const [lb2] = await linesOf(gb.body.data.id)
  check('…and all 60 are saved', lb2.rolls.every((r) => r.note === 'S9'))
}

async function reviewSection() {
  // I2: two tracked items on one receipt each have a roll 2; a change to one is not the other's.
  itemNo++
  const mk = async () => (await call('POST', '/masters/items', { name: `ZZTEST Rolls ${stamp}-${++itemNo}`, type: 'RAW_MATERIAL', categoryId: ctx.trackedCategoryId, uomId: ctx.mtr })).body.data.id as string
  const [ia, ib] = [await mk(), await mk()]
  const po = await call('POST', '/purchase/orders', { supplierId: ctx.supplierId, deliveryWarehouseId: ctx.storeId, lines: [ia, ib].map((itemId) => ({ itemId, qty: 1000, unitRate: 100, gstRate: 5 })) })
  await call('PATCH', `/purchase/orders/${po.body.data.id}/send`)
  const [la, lb] = po.body.data.lines as Array<{ id: string; itemId: string }>
  const two = await call('POST', '/purchase/grn', {
    poId: po.body.data.id, challanNo: `ZZ-${stamp}-${Math.random().toString(36).slice(2, 7)}`, challanDate: today,
    lines: [la, lb].map((l) => ({ poLineId: l.id, warehouseId: ctx.storeId, receivedQty: 200, packType: 'ROLL', rolls: [{ qty: 100, note: 'A1' }, { qty: 100, note: 'A2' }] })),
  })
  check('a receipt of two tracked items saves', okay(two), two.body)
  if (okay(two)) {
    const lines = await linesOf(two.body.data.id)
    const fa = lines.find((l) => l.itemId === la.itemId)!
    const fb = lines.find((l) => l.itemId === lb.itemId)!
    await call('PATCH', `/purchase/grn/${two.body.data.id}/rolls`, { rolls: [{ id: fa.rolls[1].id, note: 'A9' }] })
    const pb = await prisma.stockPackage.findFirst({ where: { grnRollId: fb.rolls[1].id, status: 'IN_STOCK' } })
    const tb = await call('GET', `/trace/package/${pb?.id}`)
    check('a change to the first item\u2019s roll 2 is not on the second item\u2019s roll 2', !(tb.body?.data?.steps ?? []).some((s: any) => s.title === 'Roll details changed'), (tb.body?.data?.steps ?? []).map((s: any) => s.title))
    const pa = await prisma.stockPackage.findFirst({ where: { grnRollId: fa.rolls[1].id, status: 'IN_STOCK' } })
    const ta = await call('GET', `/trace/package/${pa?.id}`)
    check('…and is on its own', (ta.body?.data?.steps ?? []).some((s: any) => s.title === 'Roll details changed' && /A2 → A9/.test(s.detail ?? '')))
  }

  // I1: after "Change stickers" the rolls are 4 and 5 of a lot of 2: no "Roll 4 of 2".
  {
    const { g } = await threeRollReceipt()
    const [line] = await linesOf(g.body.data.id)
    await call('POST', '/packages/restick', { ids: (await stickersOf(line.id)).map((p) => p.id), qtys: [150, 150], packType: 'ROLL' })
    const [after] = await linesOf(g.body.data.id)
    const pk4 = await prisma.stockPackage.findFirst({ where: { grnRollId: after.rolls[0].id, status: 'IN_STOCK' } })
    const lab = (await call('GET', `/packages/labels?ids=${pk4?.id}`)).body?.data?.packages?.[0]?.roll
    check('after Change stickers roll 4 does not say "of 2"', lab?.no === 4 && lab?.of === null && lab?.inLot === 2, lab)
  }

  // I3a: one roll's sticker changed into two: both pieces stay that roll.
  {
    const { g } = await threeRollReceipt()
    const [line] = await linesOf(g.body.data.id)
    const p2 = await prisma.stockPackage.findFirst({ where: { grnRollId: line.rolls[1].id, status: 'IN_STOCK' } })
    const r = await call('POST', '/packages/restick', { ids: [p2!.id], qtys: [40, 60], packType: 'ROLL' })
    check('"Change stickers" on roll 2 alone works', okay(r), r.body)
    const live = await prisma.stockPackage.findMany({ where: { grnLineId: line.id, status: 'IN_STOCK' } })
    const r2 = live.filter((p) => p.grnRollId === line.rolls[1].id)
    check('…its two new stickers are still roll 2', r2.length === 2, live.map((p) => [Number(p.initialQty), p.grnRollId]))
    const scan = await call('GET', `/packages/scan/${encodeURIComponent(line.rolls[1].rollKey)}`)
    check('…and roll 2\u2019s key finds one of them', scan.body?.data?.status === 'IN_STOCK' && r2.some((p) => p.id === scan.body?.data?.id), scan.body?.data?.code)
  }

  // I3b: a correction leaving the sizes to the item's rule: its stickers are rolls again.
  {
    const { g, poLineId } = await threeRollReceipt()
    const c = await correct(g.body.data.id, poLineId, [{ qty: 300 }])
    check('a correction clearing the package sizes saves', okay(c), c.body)
    const [line] = await linesOf(g.body.data.id)
    const live = await stickersOf(line.id)
    check('…its new stickers are numbered rolls', live.length > 0 && live.every((p) => !!p.grnRollId && line.rolls.some((r) => r.id === p.grnRollId)), { rolls: rollNos(line), stickers: live.map((p) => p.grnRollId) })
  }

  // I3c: an older receipt corrected with only a package note changed: its stickers are its rolls.
  {
    const { g, poLineId } = await threeRollReceipt()
    const [line] = await linesOf(g.body.data.id)
    await prisma.gRNRoll.deleteMany({ where: { lineId: line.id } })
    await prisma.gRNLine.update({ where: { id: line.id }, data: { lotId: null } })
    const c = await correct(g.body.data.id, poLineId, [{ qty: 300, rolls: [{ qty: 100, note: 'checked' }, THREE[1], THREE[2]] }])
    check('an older receipt with one note changed saves', okay(c), c.body)
    const [after] = await linesOf(g.body.data.id)
    const live = await stickersOf(after.id)
    check('…its stickers are linked to its new rolls, in order', after.rolls.length === 3 && same(live.map((p) => p.grnRollId), after.rolls.map((r) => r.id)), { rolls: after.rolls.map((r) => r.id), stickers: live.map((p) => p.grnRollId) })
  }

  // I4: a note typed on a sticker survives a correction of the vehicle no.
  {
    const { g, poLineId } = await threeRollReceipt()
    const [line] = await linesOf(g.body.data.id)
    const p1 = await prisma.stockPackage.findFirst({ where: { grnRollId: line.rolls[0].id, status: 'IN_STOCK' } })
    await call('POST', `/packages/${p1!.id}/edit`, { notes: 'kept for sample' })
    await correct(g.body.data.id, poLineId, [{ qty: 300, rolls: THREE.map((r, i) => ({ ...r, rollNo: i + 1 })) }], { vehicleNo: 'MH01ZZ7777' })
    const after = await prisma.stockPackage.findUnique({ where: { id: p1!.id } })
    check('a note typed on a sticker survives a correction of the vehicle no.', after?.notes === 'kept for sample', after?.notes)
  }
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
    ['stickers', stickersSection], ['correct', correctSection], ['restick', restickSection], ['details', detailsSection], ['scan', scanSection], ['print', printSection], ['trace', traceSection], ['scale', scaleSection], ['review', reviewSection],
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
