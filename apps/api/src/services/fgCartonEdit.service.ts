import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { balanceOf, lockedBalanceOf } from './stock.service'
import { nextCartonCode, packedBySpot, rebuildDispatchChallan, typedOn, type CartonOwner } from './fgCarton.service'
import { refreshPackingList } from './packingList.service'

/*
 * Cartons stay flexible until the invoice (28 Dec 2026, the owner: "add, edit, split, merge or adjust cartons until
 * invoicing … do not enforce a fixed carton quantity or size-wise packing rule"):
 *
 *   - in the store, or on a draft challan: a carton's contents edited (pieces in from the store's loose stock, pieces
 *     out to it), part of it split into a new carton, or one carton merged into another. A draft challan's lines
 *     follow its cartons, keeping the loose pieces typed beside them;
 *   - once its challan is dispatched, until the invoice: the challan's cartons re-packed — pieces moved between them,
 *     cartons added or emptied — with each size's total unchanged, as the stock has left. Its packing list is drawn
 *     again under the same number. To change the totals, the challan is cancelled, as before;
 *   - after the invoice: final.
 *
 * Any sizes and any number in a carton. Pieces with our tags move by their tags (Take out), not by number.
 */

type Tx = Prisma.TransactionClient
export interface CartonLineIn {
  itemId: string
  sizeId: string
  grade: 'A' | 'B'
  qty: number
}

const gradeOf = (g: string | null | undefined): 'A' | 'B' => (g === 'B' ? 'B' : 'A')
const keyOf = (l: { itemId: string; sizeId: string | null; grade: string | null }) => `${l.itemId}|${l.sizeId ?? ''}|${gradeOf(l.grade)}`
const pcs = (n: number) => `${n} ${n === 1 ? 'pc' : 'pcs'}`

const fullSelect = {
  id: true,
  code: true,
  status: true,
  warehouseId: true,
  soId: true,
  dcId: true,
  moId: true,
  brandId: true,
  ownership: true,
  ownerCustomerId: true,
  warehouse: { select: { name: true } },
  so: { select: { soNumber: true } },
  dc: { select: { id: true, dcNumber: true, status: true } },
  lines: { select: { id: true, itemId: true, sizeId: true, grade: true, qty: true, outQty: true, item: { select: { code: true } }, size: { select: { code: true } } } },
  garments: { where: { status: { in: ['PACKED', 'DISPATCHED'] } }, select: { id: true, itemId: true, sizeId: true, grade: true } },
} satisfies Prisma.FgCartonSelect
type Full = Prisma.FgCartonGetPayload<{ select: typeof fullSelect }>

async function lock(tx: Tx, id: string): Promise<Full> {
  await tx.$queryRaw`SELECT id FROM ld_erp.fg_cartons WHERE id = ${id} FOR UPDATE`
  const c = await tx.fgCarton.findUnique({ where: { id }, select: fullSelect })
  if (!c) throw new AppError('That carton does not exist.', 404, 'NOT_FOUND')
  return c
}

/** What is inside, by item, size and grade. */
function insideOf(c: Pick<Full, 'lines'>) {
  const m = new Map<string, number>()
  for (const l of c.lines) if (l.qty > l.outQty) m.set(keyOf(l), (m.get(keyOf(l)) ?? 0) + l.qty - l.outQty)
  return m
}
const tagsOf = (c: Pick<Full, 'garments'>) => {
  const m = new Map<string, number>()
  for (const g of c.garments) m.set(keyOf(g), (m.get(keyOf(g)) ?? 0) + 1)
  return m
}
const total = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0)

/** The words for an item and size of a carton: "SHI-001/WT size 40". */
async function namesFor(tx: Tx, keys: string[]) {
  const ids = [...new Set(keys.map((k) => k.split('|')[0]))]
  const sizeIds = [...new Set(keys.map((k) => k.split('|')[1]).filter(Boolean))]
  const [items, sizes] = await Promise.all([
    tx.item.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } }),
    tx.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true } }),
  ])
  return (k: string) => {
    const [itemId, sizeId, grade] = k.split('|')
    return `${items.find((i) => i.id === itemId)?.code ?? 'that item'}${grade === 'B' ? ' B-grade' : ''} size ${sizes.find((z) => z.id === sizeId)?.code ?? '?'}`
  }
}

/** Lines typed in, added up by item, size and grade; whole pieces only. */
function wanted(lines: CartonLineIn[]) {
  const m = new Map<string, CartonLineIn>()
  for (const l of lines) {
    if (!Number.isInteger(l.qty) || l.qty < 0) throw new AppError('Pieces are counted whole.', 400, 'BAD_QTY')
    const k = keyOf(l)
    const had = m.get(k)
    m.set(k, { itemId: l.itemId, sizeId: l.sizeId, grade: gradeOf(l.grade), qty: (had?.qty ?? 0) + l.qty })
  }
  return m
}

/** A carton edited in the store or on a draft challan; one dispatched is re-packed from its challan. */
function refuseUnlessInStore(c: Full, what: string) {
  if (c.status === 'DISPATCHED') {
    throw new AppError(
      `${c.code} went on ${c.dc?.dcNumber ?? 'its challan'}: until its invoice is made, re-pack it from the challan (Sales → Delivery Challan → Re-pack cartons).`,
      409,
      'DISPATCHED',
    )
  }
  if (c.status !== 'PACKED' && c.status !== 'OPEN') throw new AppError(`${c.code} is ${c.status === 'OPENED' ? 'opened' : 'empty'}: there is nothing in it to ${what}.`, 409, 'NOT_PACKED')
  if (c.dcId && c.dc?.status !== 'DRAFT') throw new AppError(`${c.code} is on ${c.dc?.dcNumber ?? 'a challan'}, which is ${c.dc?.status.toLowerCase()}.`, 409, 'ON_CHALLAN')
}

/** Garments, sizes and order: what any carton of finished goods may hold, and a carton for an order only its items. */
async function checkItems(tx: Tx, c: { code: string; soId: string | null }, lines: CartonLineIn[]) {
  if (!lines.length) return
  const [items, sizes, order] = await Promise.all([
    tx.item.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.itemId))] } }, select: { id: true, code: true, type: true, style: { select: { code: true, sizeGroupId: true } } } }),
    tx.size.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.sizeId))] } }, select: { id: true, code: true, sizeGroupId: true } }),
    c.soId ? tx.salesOrder.findUnique({ where: { id: c.soId }, select: { soNumber: true, lines: { select: { itemId: true } } } }) : null,
  ])
  for (const l of lines) {
    const it = items.find((i) => i.id === l.itemId)
    const sz = sizes.find((z) => z.id === l.sizeId)
    if (!it) throw new AppError('One of those items does not exist.', 400, 'NO_ITEM')
    if (!sz) throw new AppError('One of those sizes does not exist.', 400, 'NO_SIZE')
    if (it.type !== 'FINISHED_GOOD') throw new AppError(`${it.code} is not a finished garment: only finished goods go in cartons.`, 400, 'NOT_FG')
    if (it.style?.sizeGroupId && sz.sizeGroupId !== it.style.sizeGroupId) throw new AppError(`Size ${sz.code} is not in ${it.style.code}'s size run.`, 400, 'WRONG_SIZE')
    if (order && !order.lines.some((ol) => ol.itemId === l.itemId)) throw new AppError(`${it.code} is not on ${order.soNumber}, which ${c.code} is packed for.`, 400, 'NOT_ON_ORDER')
  }
}

/** Pieces put in must be loose in the carton's store, on its owner's and share's stock, and not in another carton. */
async function refuseUnlessLoose(tx: Tx, c: Full, adds: CartonLineIn[]) {
  if (!adds.length) return
  const owner: CartonOwner = { ownership: c.ownership, ownerCustomerId: c.ownerCustomerId }
  for (const l of adds) await lockedBalanceOf(tx, { itemId: l.itemId, warehouseId: c.warehouseId, sizeId: l.sizeId, grade: l.grade, ...owner })
  const packed = await packedBySpot(tx, [...new Set(adds.map((l) => l.itemId))], undefined, owner)
  const name = await namesFor(tx, adds.map(keyOf))
  for (const l of adds) {
    const b = await balanceOf(tx, { itemId: l.itemId, warehouseId: c.warehouseId, sizeId: l.sizeId, grade: l.grade, ...owner, brandId: c.brandId })
    const free = Math.max(0, b.qty - (packed.get(`${l.itemId}|${c.warehouseId}|${l.sizeId}|${l.grade}#${c.brandId ?? ''}`) ?? 0))
    if (l.qty > free + 1e-9) {
      throw new AppError(`Only ${pcs(free)} of ${name(keyOf(l))} are loose in ${c.warehouse.name}; ${c.code} needs ${l.qty} more.`, 400, 'NOT_ENOUGH_FREE')
    }
  }
}

/** Pieces with our tags stay put unless their tags are scanned out. */
async function refuseTagged(tx: Tx, c: Full, after: Map<string, number>) {
  const tags = tagsOf(c)
  const short = [...tags].filter(([k, n]) => (after.get(k) ?? 0) < n)
  if (!short.length) return
  const name = await namesFor(tx, short.map(([k]) => k))
  const [k, n] = short[0]
  throw new AppError(`${n} of ${name(k)} in ${c.code} carry tags: take those out by scanning their tags (Take out).`, 400, 'SCAN_TAGS')
}

/**
 * A carton's contents set to `want` (re-packed, not opened): fewer pieces come off its lines' packed quantity, more are
 * added to it, so the carton's pieces and its sticker read what is in it now. Pieces taken out earlier (Take out) stay
 * counted as taken out. Returns what moved.
 */
async function setContents(tx: Tx, c: Full, want: Map<string, number>) {
  const now = insideOf(c)
  const out: CartonLineIn[] = []
  const inn: CartonLineIn[] = []
  for (const [k, have] of now) {
    let less = have - (want.get(k) ?? 0)
    if (less <= 0) continue
    const [itemId, sizeId, grade] = k.split('|')
    out.push({ itemId, sizeId, grade: gradeOf(grade), qty: less })
    for (const l of c.lines.filter((x) => keyOf(x) === k && x.qty > x.outQty)) {
      const take = Math.min(less, l.qty - l.outQty)
      // A size gone from the carton altogether, with nothing ever taken out of it, leaves no empty line behind.
      if (l.qty - take === 0 && l.outQty === 0) await tx.fgCartonLine.delete({ where: { id: l.id } })
      else await tx.fgCartonLine.update({ where: { id: l.id }, data: { qty: { decrement: take } } })
      l.qty -= take
      less -= take
      if (less <= 0) break
    }
  }
  for (const [k, n] of want) {
    const more = n - (now.get(k) ?? 0)
    if (more <= 0) continue
    const [itemId, sizeId, grade] = k.split('|')
    inn.push({ itemId, sizeId, grade: gradeOf(grade), qty: more })
    const line = c.lines.find((x) => keyOf(x) === k)
    if (line) {
      await tx.fgCartonLine.update({ where: { id: line.id }, data: { qty: { increment: more } } })
      line.qty += more
    } else {
      const made = await tx.fgCartonLine.create({ data: { cartonId: c.id, itemId, sizeId, grade: gradeOf(grade), qty: more }, select: { id: true } })
      c.lines.push({ id: made.id, itemId, sizeId, grade: gradeOf(grade), qty: more, outQty: 0, item: { code: '' }, size: { code: '' } })
    }
  }
  return { out, inn }
}

const moveLines = (l: CartonLineIn[]) => l.map((x) => ({ itemId: x.itemId, sizeId: x.sizeId, grade: x.grade, qty: x.qty }))

/**
 * A carton's contents changed (28 Dec 2026): each item and size to how many there should be — more from the store's
 * loose stock, fewer back to it, new sizes or items added, any size dropped. Nothing left makes it Empty (and takes
 * it off its draft challan). On a draft challan the challan follows, keeping the loose pieces typed beside.
 */
export async function editCarton(tx: Tx, id: string, input: { lines: CartonLineIn[]; note?: string | null }, userId: string) {
  const c = await lock(tx, id)
  refuseUnlessInStore(c, 'change')
  const want = new Map([...wanted(input.lines)].map(([k, l]) => [k, l.qty]))
  for (const k of insideOf(c).keys()) if (!want.has(k)) want.set(k, 0)
  await refuseTagged(tx, c, want)
  await checkItems(tx, c, [...wanted(input.lines).values()].filter((l) => l.qty > 0))
  const now = insideOf(c)
  const adds = [...wanted(input.lines).values()].map((l) => ({ ...l, qty: l.qty - (now.get(keyOf(l)) ?? 0) })).filter((l) => l.qty > 0)
  await refuseUnlessLoose(tx, c, adds)
  const typed = c.dcId ? await typedOn(tx, c.dcId) : undefined
  const { out, inn } = await setContents(tx, c, want)
  if (!out.length && !inn.length) throw new AppError(`Nothing in ${c.code} changed.`, 400, 'NOTHING_CHANGED')
  const note = input.note?.trim() || null
  if (out.length) await tx.fgCartonMove.create({ data: { cartonId: c.id, kind: 'TAKE_OUT', lines: moveLines(out), fromWarehouseId: c.warehouseId, note: note ?? 'Edited: loose in the store again', createdById: userId } })
  if (inn.length) await tx.fgCartonMove.create({ data: { cartonId: c.id, kind: 'PUT_IN', lines: moveLines(inn), toWarehouseId: c.warehouseId, note: note ?? 'Edited: put in from the store', createdById: userId } })
  const inside = total(insideOf(c))
  // Edited and closed again: sealed with its new contents; nothing left, Empty and off its challan.
  // Its sticker shows the old contents: Reprint sticker until it is printed again (printCount 0 after a print).
  await tx.fgCarton.update({ where: { id: c.id }, data: inside ? { status: 'PACKED', printCount: 0 } : { status: 'EMPTY', dcId: null, loadedAt: null } })
  if (c.dcId) await rebuildDispatchChallan(tx, c.dcId, userId, { typed, cartonOff: !inside })
  return { code: c.code, inside, putIn: inn.reduce((s, l) => s + l.qty, 0), takenOut: out.reduce((s, l) => s + l.qty, 0), challan: c.dc?.dcNumber ?? null }
}

/**
 * Part of a carton moved into a new one (28 Dec 2026): same store, order, owner and share, and on the same draft
 * challan when it is on one, with its own CT number and sticker.
 */
export async function splitCarton(tx: Tx, id: string, input: { lines: CartonLineIn[]; note?: string | null }, userId: string) {
  const c = await lock(tx, id)
  refuseUnlessInStore(c, 'split')
  const move = [...wanted(input.lines).values()].filter((l) => l.qty > 0)
  if (!move.length) throw new AppError('Say which pieces go into the new carton.', 400, 'EMPTY')
  const now = insideOf(c)
  const name = await namesFor(tx, move.map(keyOf))
  for (const l of move) {
    const have = now.get(keyOf(l)) ?? 0
    if (l.qty > have) throw new AppError(`Only ${pcs(have)} of ${name(keyOf(l))} are inside ${c.code}.`, 400, 'NOT_INSIDE')
  }
  const after = new Map(now)
  for (const l of move) after.set(keyOf(l), (after.get(keyOf(l)) ?? 0) - l.qty)
  if (total(after) === 0) throw new AppError(`That is everything in ${c.code}: leave some pieces in it, or simply re-print its sticker.`, 400, 'ALL_OF_IT')
  await refuseTagged(tx, c, after)
  const typed = c.dcId ? await typedOn(tx, c.dcId) : undefined
  await setContents(tx, c, after)
  const code = await nextCartonCode(tx)
  const made = await tx.fgCarton.create({
    data: {
      code,
      warehouseId: c.warehouseId,
      soId: c.soId,
      moId: c.moId,
      brandId: c.brandId,
      ownership: c.ownership,
      ownerCustomerId: c.ownerCustomerId,
      dcId: c.dcId,
      loadedAt: c.dcId ? new Date() : null,
      notes: `Split from ${c.code}`,
      createdById: userId,
      lines: { create: move.map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, qty: l.qty })) },
    },
    select: { id: true, code: true },
  })
  const note = input.note?.trim() || null
  await tx.fgCartonMove.createMany({
    data: [
      { cartonId: c.id, kind: 'SPLIT', lines: moveLines(move), note: `Into ${code}${note ? `: ${note}` : ''}`, createdById: userId },
      { cartonId: made.id, kind: 'SPLIT', lines: moveLines(move), note: `From ${c.code}${note ? `: ${note}` : ''}`, createdById: userId },
    ],
  })
  await tx.fgCarton.update({ where: { id: c.id }, data: { status: 'PACKED', printCount: 0 } })
  if (c.dcId) await rebuildDispatchChallan(tx, c.dcId, userId, { typed })
  return { from: c.code, to: made.code, toId: made.id, moved: move.reduce((s, l) => s + l.qty, 0) }
}

/**
 * Everything in one carton moved into another (28 Dec 2026): same store, owner and share, the same order (or one of
 * them for no order), both in the store or both on the same draft challan. The emptied carton is Empty, off its
 * challan; tagged pieces go with their carton.
 */
export async function mergeCartons(tx: Tx, fromId: string, intoId: string, input: { note?: string | null }, userId: string) {
  if (fromId === intoId) throw new AppError('Pick another carton to merge it into.', 400, 'SAME_CARTON')
  const [first, second] = [fromId, intoId].sort()
  const a = await lock(tx, first)
  const b = await lock(tx, second)
  const from = a.id === fromId ? a : b
  const into = a.id === intoId ? a : b
  refuseUnlessInStore(from, 'merge')
  refuseUnlessInStore(into, 'merge')
  if (from.warehouseId !== into.warehouseId) throw new AppError(`${from.code} is in ${from.warehouse.name} and ${into.code} in ${into.warehouse.name}: move one to the other's store first.`, 400, 'WRONG_STORE')
  if (from.ownership !== into.ownership || from.ownerCustomerId !== into.ownerCustomerId) throw new AppError(`${from.code} and ${into.code} hold different owners' goods.`, 400, 'WRONG_OWNER')
  if (from.brandId !== into.brandId) throw new AppError(`${from.code} and ${into.code} are on different brands' stock: they cannot share a carton.`, 400, 'WRONG_SHARE')
  if (from.soId && into.soId && from.soId !== into.soId) throw new AppError(`${from.code} is packed for ${from.so?.soNumber} and ${into.code} for ${into.so?.soNumber}.`, 400, 'OTHER_ORDER')
  if ((from.dcId ?? null) !== (into.dcId ?? null)) throw new AppError(`Put ${from.code} and ${into.code} on the same challan, or take both off it, first.`, 400, 'ON_CHALLAN')
  const soId = into.soId ?? from.soId
  // Into a carton for an order: what it already holds must be on that order too.
  if (soId && !into.soId) {
    await checkItems(tx, { code: into.code, soId }, [...insideOf(into)].map(([k, qty]) => ({ itemId: k.split('|')[0], sizeId: k.split('|')[1], grade: gradeOf(k.split('|')[2]), qty })))
  }
  const moving = insideOf(from)
  if (!moving.size) throw new AppError(`${from.code} has nothing inside.`, 400, 'EMPTY_CARTON')
  const typed = into.dcId ? await typedOn(tx, into.dcId) : undefined
  const lines = [...moving].map(([k, qty]) => ({ itemId: k.split('|')[0], sizeId: k.split('|')[1], grade: gradeOf(k.split('|')[2]), qty }))
  await setContents(tx, from, new Map())
  const want = insideOf(into)
  for (const l of lines) want.set(keyOf(l), (want.get(keyOf(l)) ?? 0) + l.qty)
  await setContents(tx, into, want)
  if (from.garments.length) await tx.garment.updateMany({ where: { id: { in: from.garments.map((g) => g.id) } }, data: { cartonId: into.id } })
  const note = input.note?.trim() || null
  await tx.fgCartonMove.createMany({
    data: [
      { cartonId: from.id, kind: 'MERGE', lines: moveLines(lines), note: `Into ${into.code}${note ? `: ${note}` : ''}`, createdById: userId },
      { cartonId: into.id, kind: 'MERGE', lines: moveLines(lines), note: `From ${from.code}${note ? `: ${note}` : ''}`, createdById: userId },
    ],
  })
  await tx.fgCarton.update({ where: { id: from.id }, data: { status: 'EMPTY', dcId: null, loadedAt: null } })
  await tx.fgCarton.update({ where: { id: into.id }, data: { status: 'PACKED', soId, printCount: 0 } })
  if (into.dcId) await rebuildDispatchChallan(tx, into.dcId, userId, { typed })
  return { from: from.code, into: into.code, moved: lines.reduce((s, l) => s + l.qty, 0), inside: total(insideOf(into)) }
}

/** A dispatched challan's cartons, for its Re-pack window: each carton's pieces, the challan's totals, whether it is billed. */
export async function repackView(db: Tx, dcId: string) {
  const dc = await db.deliveryChallan.findUnique({
    where: { id: dcId },
    select: {
      id: true,
      dcNumber: true,
      status: true,
      so: { select: { soNumber: true, customer: { select: { name: true } } } },
      invoices: { where: { status: { not: 'CANCELLED' } }, select: { invoiceNumber: true } },
      packingList: { select: { plNumber: true, status: true } },
    },
  })
  if (!dc) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
  const cartons = await db.fgCarton.findMany({
    where: { dcId, status: 'DISPATCHED' },
    orderBy: [{ loadedAt: { sort: 'asc', nulls: 'last' } }, { code: 'asc' }],
    select: { id: true, code: true, lines: { select: { itemId: true, sizeId: true, grade: true, qty: true, outQty: true, item: { select: { code: true, name: true } }, size: { select: { code: true, sequence: true } } } }, _count: { select: { garments: true } } },
  })
  const rowsByKey = new Map<string, { key: string; itemId: string; sizeId: string; grade: 'A' | 'B'; item: string; name: string; size: string; sequence: number; total: number }>()
  for (const c of cartons)
    for (const l of c.lines) {
      const n = l.qty - l.outQty
      if (n <= 0) continue
      const k = keyOf(l)
      const r = rowsByKey.get(k) ?? { key: k, itemId: l.itemId, sizeId: l.sizeId, grade: gradeOf(l.grade), item: l.item.code, name: l.item.name, size: l.size.code, sequence: l.size.sequence, total: 0 }
      r.total += n
      rowsByKey.set(k, r)
    }
  return {
    dcId: dc.id,
    dcNumber: dc.dcNumber,
    status: dc.status,
    order: dc.so ? { soNumber: dc.so.soNumber, customer: dc.so.customer?.name ?? null } : null,
    invoices: dc.invoices.map((i) => i.invoiceNumber),
    packingList: dc.packingList?.status === 'ISSUED' ? dc.packingList.plNumber : null,
    rows: [...rowsByKey.values()].sort((x, y) => x.item.localeCompare(y.item) || x.sequence - y.sequence || x.grade.localeCompare(y.grade)),
    cartons: cartons.map((c) => ({
      id: c.id,
      code: c.code,
      tags: c._count.garments,
      inside: Object.fromEntries([...insideOf(c as unknown as Full)]),
    })),
  }
}

/**
 * A dispatched challan's cartons re-packed before its invoice (28 Dec 2026): pieces moved between them, new cartons
 * added, cartons emptied — every size's total as dispatched. Nothing moves in stock; the packing list is drawn again
 * under its own number. `cartons`: every carton as it should be (`id` null for a new one).
 */
export async function repackChallan(
  tx: Tx,
  dcId: string,
  input: { cartons: Array<{ id: string | null; lines: CartonLineIn[] }>; note?: string | null },
  userId: string,
) {
  await tx.$queryRaw`SELECT id FROM ld_erp.delivery_challans WHERE id = ${dcId} FOR UPDATE`
  const dc = await tx.deliveryChallan.findUnique({
    where: { id: dcId },
    select: { id: true, dcNumber: true, status: true, dispatchedAt: true, warehouseId: true, invoices: { where: { status: { not: 'CANCELLED' } }, select: { invoiceNumber: true } } },
  })
  if (!dc) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
  if (dc.status === 'DRAFT') throw new AppError(`${dc.dcNumber} is still a draft: change its cartons on the challan itself.`, 409, 'NOT_DISPATCHED')
  if (dc.status !== 'DISPATCHED' && dc.status !== 'DELIVERED') throw new AppError(`${dc.dcNumber} is ${dc.status.toLowerCase()}: its cartons cannot be re-packed.`, 409, 'NOT_DISPATCHED')
  if (dc.invoices.length) {
    throw new AppError(`${dc.dcNumber} is billed on ${dc.invoices.map((i) => i.invoiceNumber).join(', ')}: its cartons are final. Cancel the invoice first to re-pack.`, 409, 'BILLED')
  }
  const ids = (await tx.fgCarton.findMany({ where: { dcId, status: 'DISPATCHED' }, select: { id: true }, orderBy: { id: 'asc' } })).map((c) => c.id)
  if (!ids.length) throw new AppError(`${dc.dcNumber} has no cartons to re-pack.`, 400, 'NO_CARTONS')
  const current: Full[] = []
  for (const cid of ids) current.push(await lock(tx, cid))
  const off = input.cartons.find((x) => x.id && !ids.includes(x.id))
  if (off) throw new AppError(`One of those cartons is not on ${dc.dcNumber}.`, 400, 'NOT_ON')

  // Every size's total stays as dispatched.
  const before = new Map<string, number>()
  for (const c of current) for (const [k, n] of insideOf(c)) before.set(k, (before.get(k) ?? 0) + n)
  const plans = input.cartons.map((x) => ({ id: x.id, want: new Map([...wanted(x.lines)].map(([k, l]) => [k, l.qty])) }))
  const after = new Map<string, number>()
  for (const p of plans) for (const [k, n] of p.want) after.set(k, (after.get(k) ?? 0) + n)
  const keys = [...new Set([...before.keys(), ...after.keys()])].filter((k) => (before.get(k) ?? 0) !== (after.get(k) ?? 0))
  if (keys.length) {
    const name = await namesFor(tx, keys)
    const k = keys[0]
    throw new AppError(
      `${name(k)}: ${before.get(k) ?? 0} went on ${dc.dcNumber}, ${after.get(k) ?? 0} are in the cartons. Re-packing moves pieces between cartons; to change what went, cancel the challan.`,
      400,
      'REPACK_TOTALS',
    )
  }
  const note = input.note?.trim() || null
  const made: string[] = []
  let changed = 0
  for (const c of current) {
    const want = plans.find((p) => p.id === c.id)?.want ?? new Map<string, number>()
    for (const k of insideOf(c).keys()) if (!want.has(k)) want.set(k, 0)
    await refuseTagged(tx, c, want)
    const { out, inn } = await setContents(tx, c, want)
    if (!out.length && !inn.length) continue
    changed++
    await tx.fgCartonMove.create({ data: { cartonId: c.id, kind: 'REPACK', lines: moveLines([...inn, ...out.map((l) => ({ ...l, qty: -l.qty }))]), note: note ?? `Re-packed on ${dc.dcNumber}`, createdById: userId } })
    // Emptied by the re-pack: off the challan, so its packing list no longer names it; else a new sticker is due.
    await tx.fgCarton.update({ where: { id: c.id }, data: total(insideOf(c)) ? { printCount: 0 } : { status: 'EMPTY', dcId: null, loadedAt: null } })
  }
  const like = current[0]
  for (const p of plans.filter((x) => !x.id && total(x.want) > 0)) {
    const code = await nextCartonCode(tx)
    const lines = [...p.want].filter(([, n]) => n > 0).map(([k, qty]) => ({ itemId: k.split('|')[0], sizeId: k.split('|')[1], grade: gradeOf(k.split('|')[2]), qty }))
    const c = await tx.fgCarton.create({
      data: {
        code,
        warehouseId: like.warehouseId,
        status: 'DISPATCHED',
        soId: like.soId,
        brandId: like.brandId,
        ownership: like.ownership,
        ownerCustomerId: like.ownerCustomerId,
        dcId,
        loadedAt: new Date(),
        dispatchedAt: dc.dispatchedAt ?? new Date(),
        notes: `Re-packed on ${dc.dcNumber}`,
        createdById: userId,
        lines: { create: lines },
      },
      select: { id: true },
    })
    await tx.fgCartonMove.create({ data: { cartonId: c.id, kind: 'REPACK', lines: moveLines(lines), note: note ?? `Re-packed on ${dc.dcNumber}`, createdById: userId } })
    made.push(code)
    changed++
  }
  if (!changed) throw new AppError(`Nothing in ${dc.dcNumber}'s cartons changed.`, 400, 'NOTHING_CHANGED')
  const count = await tx.fgCarton.count({ where: { dcId, status: 'DISPATCHED' } })
  await tx.deliveryChallan.update({ where: { id: dcId }, data: { cartons: count || null } })
  const pl = await refreshPackingList(tx, dcId)
  return { dcNumber: dc.dcNumber, cartons: count, made, packingList: pl?.plNumber ?? null }
}
