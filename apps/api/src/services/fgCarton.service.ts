import type { Prisma } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { lockedBalanceOf, balanceOf, transferStock } from './stock.service'
import { normaliseGarmentCode } from './garment.service'
import { movePieces } from './cartonSteps'
import { cartonCodeCandidates, looksLikeCarton } from './sticker/resolve'
import { dispatchChallan, loadOpenOrder, writeChallan } from '../routes/challan.routes'

/*
 * Finished-goods cartons: garments packed in the store, by item, size and
 * grade, under one carton sticker (CT-0001) — and then loaded onto a delivery
 * challan by scanning or picking the carton, the way tagged pieces are.
 *
 * The stock ledger stays the stock. A carton only says which of the store's
 * pieces are sealed in it, so it never holds more than the store has, and
 * pieces sealed in a carton do not leave the store any other way (see
 * recordMovement): they go with their carton, or the carton is opened first.
 */

/** CT-000045: the carton's sticker, read aloud or typed. Six digits from 23 Dec 2026; older cartons keep CT-0045. */
export async function nextCartonCode(tx: Prisma.TransactionClient): Promise<string> {
  const [row] = await tx.$queryRaw<Array<{ n: bigint }>>`SELECT nextval('ld_erp.fg_carton_code_seq') AS n`
  return `CT-${String(Number(row.n)).padStart(6, '0')}`
}

// The carton-code reader lives with the scan code reader; kept here too for the code that imports it from cartons.
export { cartonCodeCandidates, looksLikeCarton }

export const cartonInclude = {
  warehouse: { select: { id: true, name: true } },
  so: { select: { id: true, soNumber: true, customerPORef: true, customer: { select: { name: true } } } },
  dc: { select: { id: true, dcNumber: true, status: true } },
  createdBy: { select: { name: true } },
  lines: {
    select: {
      id: true,
      itemId: true,
      sizeId: true,
      grade: true,
      qty: true,
      outQty: true,
      item: { select: { code: true, name: true, description: true, color: true, style: { select: { code: true, name: true } } } },
      size: { select: { code: true, sequence: true } },
    },
    orderBy: [{ item: { code: 'asc' as const } }, { size: { sequence: 'asc' as const } }],
  },
} satisfies Prisma.FgCartonInclude
export type CartonFull = Prisma.FgCartonGetPayload<{ include: typeof cartonInclude }>

const spotKey = (itemId: string, warehouseId: string, sizeId: string, grade: string) => `${itemId}|${warehouseId}|${sizeId}|${grade}`

/** Whose goods a carton holds: ours, or one customer's (job work). */
export type CartonOwner = { ownership: 'OWNED' | 'CUSTOMER_OWNED'; ownerCustomerId: string | null }
export const OURS: CartonOwner = { ownership: 'OWNED', ownerCustomerId: null }

/**
 * Pieces sealed in cartons still in their store, by item, store, size and
 * grade: what is still inside cartons packed or open (packed less taken out),
 * of one owner — ours unless said. Cartons loaded on `exceptDcId` are left
 * out: they leave on it.
 */
export async function packedBySpot(tx: Prisma.TransactionClient, itemIds: string[], exceptDcId?: string | null, owner: CartonOwner = OURS) {
  if (!itemIds.length) return new Map<string, number>()
  const rows = await tx.$queryRaw<Array<{ itemId: string; warehouseId: string; sizeId: string; grade: string; brandId: string | null; qty: number }>>`
    SELECT l."itemId", c."warehouseId", l."sizeId", l.grade, c."brandId", SUM(l.qty - l."outQty")::float8 AS qty
    FROM ld_erp.fg_carton_lines l JOIN ld_erp.fg_cartons c ON c.id = l."cartonId"
    WHERE c.status::text IN ('PACKED', 'OPEN') AND l."itemId" = ANY(${itemIds}::text[])
      AND c.ownership::text = ${owner.ownership} AND c."ownerCustomerId" IS NOT DISTINCT FROM ${owner.ownerCustomerId}::text
      AND (c."dcId" IS NULL OR c."dcId" <> ${exceptDcId ?? ''})
    GROUP BY 1, 2, 3, 4, 5`
  // By spot, every share together; and by spot and share, as `${spotKey(...)}#${brandId}` (multi-brand phase 5).
  const out = new Map<string, number>()
  for (const r of rows) {
    const k = spotKey(r.itemId, r.warehouseId, r.sizeId, r.grade)
    out.set(k, (out.get(k) ?? 0) + Number(r.qty))
    const ks = `${k}#${r.brandId ?? ''}`
    out.set(ks, (out.get(ks) ?? 0) + Number(r.qty))
  }
  return out
}

export interface PackLine {
  itemId: string
  sizeId: string
  grade?: 'A' | 'B'
  qty: number
}

/**
 * A carton packed: from the store's finished pieces not already in a carton,
 * for an order when it is packed for one (its buyer and number go on the
 * sticker, and every item in it must be on that order).
 */
export async function packCarton(
  tx: Prisma.TransactionClient,
  input: { warehouseId: string; soId?: string | null; notes?: string | null; lines: PackLine[] },
  userId: string | null,
) {
  const store = await tx.warehouse.findUnique({ where: { id: input.warehouseId }, select: { name: true, isActive: true, departmentId: true } })
  if (!store) throw new AppError('That store does not exist.', 404, 'NOT_FOUND')
  if (!store.isActive) throw new AppError(`${store.name} is switched off.`, 400, 'INACTIVE')
  if (store.departmentId) throw new AppError(`${store.name} is a process floor: cartons are packed from finished goods in a store.`, 400, 'NOT_A_STORE')

  // One line a piece kind: the same item, size and grade typed twice is added up.
  const merged = new Map<string, PackLine & { grade: 'A' | 'B' }>()
  for (const l of input.lines) {
    if (!(l.qty > 0)) continue
    if (!Number.isInteger(l.qty)) throw new AppError('Pieces are counted whole.', 400, 'BAD_QTY')
    const grade = l.grade === 'B' ? 'B' : 'A'
    const k = `${l.itemId}|${l.sizeId}|${grade}`
    const had = merged.get(k)
    merged.set(k, { itemId: l.itemId, sizeId: l.sizeId, grade, qty: (had?.qty ?? 0) + l.qty })
  }
  if (!merged.size) throw new AppError('Put at least one piece in the carton.', 400, 'EMPTY')
  const lines = [...merged.values()]

  const [items, sizes] = await Promise.all([
    tx.item.findMany({
      where: { id: { in: [...new Set(lines.map((l) => l.itemId))] } },
      select: { id: true, code: true, name: true, type: true, isActive: true, style: { select: { code: true, sizeGroupId: true } } },
    }),
    tx.size.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.sizeId))] } }, select: { id: true, code: true, sizeGroupId: true } }),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const sizeOf = new Map(sizes.map((z) => [z.id, z]))
  for (const l of lines) {
    const it = itemOf.get(l.itemId)
    const sz = sizeOf.get(l.sizeId)
    if (!it) throw new AppError('One of those items does not exist.', 400, 'NO_ITEM')
    if (!sz) throw new AppError('One of those sizes does not exist.', 400, 'NO_SIZE')
    if (it.type !== 'FINISHED_GOOD') throw new AppError(`${it.code} is not a finished garment: only finished goods are packed in cartons.`, 400, 'NOT_FG')
    if (it.style?.sizeGroupId && sz.sizeGroupId !== it.style.sizeGroupId) throw new AppError(`Size ${sz.code} is not in ${it.style.code}'s size run.`, 400, 'WRONG_SIZE')
  }

  // Packed for an order: an order still open, with every item in the carton on it.
  let soNumber: string | null = null
  let orderBrand: string | null = null
  let owner: CartonOwner = OURS
  if (input.soId) {
    const order = await tx.salesOrder.findUnique({
      where: { id: input.soId },
      select: { soNumber: true, status: true, isJobWork: true, customerId: true, brand: { select: { id: true, type: true } }, lines: { select: { itemId: true } } },
    })
    if (!order) throw new AppError('That sales order does not exist.', 404, 'NOT_FOUND')
    if (!['CONFIRMED', 'IN_PRODUCTION', 'PARTIALLY_DISPATCHED'].includes(order.status)) {
      throw new AppError(`${order.soNumber} is ${order.status.toLowerCase().replace(/_/g, ' ')}: cartons are packed for an open order.`, 400, 'ORDER_NOT_OPEN')
    }
    const off = lines.find((l) => !order.lines.some((ol) => ol.itemId === l.itemId))
    if (off) throw new AppError(`${itemOf.get(off.itemId)!.code} is not on ${order.soNumber}.`, 400, 'NOT_ON_ORDER')
    soNumber = order.soNumber
    if (!order.isJobWork && order.brand && order.brand.type !== 'CUSTOM') orderBrand = order.brand.id
    // Job work (23 Dec 2026): the carton holds the customer's own goods, booked in as theirs.
    if (order.isJobWork) owner = { ownership: 'CUSTOMER_OWNED', ownerCustomerId: order.customerId }
  }

  // What is free to pack: the store's pieces under their stock lock, less those already sealed.
  for (const l of lines) {
    await lockedBalanceOf(tx, { itemId: l.itemId, warehouseId: input.warehouseId, sizeId: l.sizeId, grade: l.grade, ...owner })
  }
  const packed = await packedBySpot(tx, [...new Set(lines.map((l) => l.itemId))], undefined, owner)
  /*
   * Multi-brand phase 5: a carton seals one share's pieces. For an order, its
   * brand's own when they cover every line, else central stock's; for no
   * order, central's, else the one brand's that covers them all. Another
   * brand's earmark is never sealed for an order.
   */
  const freeIn = async (brandId: string | null, l: (typeof lines)[number]) => {
    const b = await balanceOf(tx, { itemId: l.itemId, warehouseId: input.warehouseId, sizeId: l.sizeId, grade: l.grade, ...owner, brandId })
    return Math.max(0, b.qty - (packed.get(`${spotKey(l.itemId, input.warehouseId, l.sizeId, l.grade)}#${brandId ?? ''}`) ?? 0))
  }
  const covers = async (brandId: string | null) => {
    for (const l of lines) if (l.qty > (await freeIn(brandId, l)) + 1e-9) return false
    return true
  }
  let share: string | null | undefined
  // A customer's goods are on no brand's share.
  if (owner.ownership === 'CUSTOMER_OWNED') share = null
  else if (orderBrand && (await covers(orderBrand))) share = orderBrand
  else if (await covers(null)) share = null
  else if (!input.soId) {
    for (const b of await tx.brand.findMany({ where: { type: { not: 'CUSTOM' } }, select: { id: true } })) {
      if (await covers(b.id)) {
        share = b.id
        break
      }
    }
  }
  for (const l of lines) {
    const k = spotKey(l.itemId, input.warehouseId, l.sizeId, l.grade)
    const have = (await balanceOf(tx, { itemId: l.itemId, warehouseId: input.warehouseId, sizeId: l.sizeId, grade: l.grade, ...owner })).qty
    const sealed = packed.get(k) ?? 0
    const free = share === undefined ? Math.max(0, have - sealed) : await freeIn(share, l)
    if (share === undefined && l.qty <= free + 1e-9) {
      const it = itemOf.get(l.itemId)!
      throw new AppError(
        `The ${it.code} pieces here are split between central stock and brands' shares, and no one share holds all this carton needs${soNumber ? ` for ${soNumber}` : ''}. Pack it from one share, or move it between the shares first (Inventory → Brand Stock).`,
        400,
        'SHARES_SPLIT',
      )
    }
    if (l.qty > free + 1e-9) {
      const it = itemOf.get(l.itemId)!
      const sz = sizeOf.get(l.sizeId)!
      throw new AppError(
        `Only ${free} pcs of ${it.code}${l.grade === 'B' ? ' B-grade' : ''} size ${sz.code} in ${store.name} are not already in a carton (${have} in stock, ${sealed} packed). You are packing ${l.qty}.`,
        400,
        'NOT_ENOUGH_FREE',
      )
    }
  }

  const code = await nextCartonCode(tx)
  const carton = await tx.fgCarton.create({
    data: {
      code,
      warehouseId: input.warehouseId,
      soId: input.soId ?? null,
      brandId: share ?? null,
      ownership: owner.ownership,
      ownerCustomerId: owner.ownerCustomerId,
      notes: input.notes?.trim() || null,
      createdById: userId,
      lines: { create: lines.map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, qty: l.qty })) },
    },
    include: cartonInclude,
  })
  return { carton, soNumber }
}

/** A carton opened: its pieces loose in the store again. Not one loaded on a challan. */
export async function openCarton(tx: Prisma.TransactionClient, id: string, reason: string, userId: string | null = null) {
  await tx.$queryRaw`SELECT id FROM ld_erp.fg_cartons WHERE id = ${id} FOR UPDATE`
  const c = await tx.fgCarton.findUnique({ where: { id }, select: { code: true, status: true, dcId: true, dc: { select: { dcNumber: true } } } })
  if (!c) throw new AppError('That carton does not exist.', 404, 'NOT_FOUND')
  if (c.status !== 'PACKED' && c.status !== 'OPEN') throw new AppError(`${c.code} is ${c.status === 'DISPATCHED' ? 'dispatched' : 'opened'} already.`, 409, 'NOT_PACKED')
  if (c.dcId) throw new AppError(`${c.code} is loaded on ${c.dc?.dcNumber ?? 'a challan'}: take it off the challan first.`, 409, 'ON_CHALLAN')
  // Every piece out, as recorded take-outs (barcodes Phase 3): its tags loose again, and scanning it says so.
  await takeAll(tx, id, reason.trim(), userId)
  return tx.fgCarton.update({ where: { id }, data: { status: 'OPENED', openedAt: new Date(), openReason: reason.trim() }, include: cartonInclude })
}

type TakeLine = { itemId: string; sizeId: string; grade: 'A' | 'B'; qty: number }

/** Everything still inside a carton counted out, its tags loose: today's Open, recorded as take-outs. */
async function takeAll(tx: Prisma.TransactionClient, id: string, note: string, userId: string | null) {
  const c = await tx.fgCarton.findUniqueOrThrow({
    where: { id },
    select: { code: true, warehouseId: true, lines: { select: { id: true, itemId: true, sizeId: true, grade: true, qty: true, outQty: true } }, garments: { where: { status: 'PACKED' }, select: { id: true, code: true } } },
  })
  const inside = c.lines.filter((l) => l.qty > l.outQty)
  if (!inside.length) return
  for (const l of inside) await tx.fgCartonLine.update({ where: { id: l.id }, data: { outQty: l.qty } })
  await tx.fgCartonMove.create({
    data: {
      cartonId: id,
      kind: 'TAKE_OUT',
      lines: inside.map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, qty: l.qty - l.outQty })),
      garmentCodes: c.garments.map((g) => g.code),
      fromWarehouseId: c.warehouseId,
      note: note || null,
      createdById: userId,
    },
  })
  await freeTags(tx, c.garments, { id, code: c.code }, note, userId)
}

/** Tags taken out of a carton: loose in the store again, with the event on each. */
async function freeTags(tx: Prisma.TransactionClient, tags: Array<{ id: string }>, carton: { id: string; code: string }, note: string | null, userId: string | null) {
  if (!tags.length) return
  await tx.garment.updateMany({ where: { id: { in: tags.map((t) => t.id) } }, data: { cartonId: null, status: 'IN_STOCK' } })
  await tx.garmentEvent.createMany({
    data: tags.map((t) => ({ garmentId: t.id, type: 'UNPACKED' as const, referenceType: 'FG_CARTON', referenceId: carton.id, referenceNumber: carton.code, notes: note || null, createdById: userId })),
  })
}

/**
 * Pieces taken out of a carton, loose in the same store (barcodes Phase 3, §8.5): a carton of tagged pieces by
 * their tags, a carton without tags (customers' goods) by how many of each. It is then Open, or Empty when nothing
 * is left inside. No stock moves: the pieces were in this store all along.
 */
export async function takeOut(
  tx: Prisma.TransactionClient,
  cartonId: string,
  input: { garmentCodes?: string[] | null; lines?: TakeLine[] | null; note?: string | null },
  userId: string | null,
): Promise<{ code: string; out: number; inside: number; status: 'OPEN' | 'EMPTY' }> {
  await tx.$queryRaw`SELECT id FROM ld_erp.fg_cartons WHERE id = ${cartonId} FOR UPDATE`
  const c = await tx.fgCarton.findUnique({
    where: { id: cartonId },
    select: {
      id: true,
      code: true,
      status: true,
      dcId: true,
      openedAt: true,
      warehouseId: true,
      dc: { select: { dcNumber: true } },
      lines: { select: { id: true, itemId: true, sizeId: true, grade: true, qty: true, outQty: true, item: { select: { code: true } }, size: { select: { code: true } } } },
      garments: { where: { status: 'PACKED' }, select: { id: true, code: true, itemId: true, sizeId: true, grade: true } },
    },
  })
  if (!c) throw new AppError('That carton does not exist.', 404, 'NOT_FOUND')
  if (c.status !== 'PACKED' && c.status !== 'OPEN') throw new AppError(`${c.code} is ${STATUS_WORDS[c.status] ?? c.status.toLowerCase()}: nothing can be taken out of it.`, 409, 'NOT_PACKED')
  if (c.dcId) throw new AppError(`${c.code} is loaded on ${c.dc?.dcNumber ?? 'a challan'}: take it off the challan first.`, 409, 'ON_CHALLAN')

  const codes = [...new Set((input.garmentCodes ?? []).map((x) => normaliseGarmentCode(x)).filter(Boolean))]
  const typed = (input.lines ?? []).filter((l) => l.qty > 0)
  const take = new Map<string, TakeLine>()
  const add = (l: TakeLine) => {
    const k = `${l.itemId}|${l.sizeId}|${l.grade}`
    take.set(k, { ...l, qty: (take.get(k)?.qty ?? 0) + l.qty })
  }
  let tags: Array<{ id: string }> = []
  if (c.garments.length) {
    // Tagged pieces come out by their tags, so every tag says where its piece is.
    if (typed.length) throw new AppError(`${c.code} holds tagged pieces: scan the tags of the pieces you take out.`, 400, 'SCAN_TAGS')
    if (!codes.length) throw new AppError('Scan the tags of the pieces you take out.', 400, 'EMPTY')
    const byCode = new Map(c.garments.map((g) => [g.code, g]))
    const off = codes.find((x) => !byCode.has(x))
    if (off) throw new AppError(`${off} is not in ${c.code}.`, 400, 'NOT_IN_CARTON')
    tags = codes.map((x) => byCode.get(x)!)
    for (const g of codes.map((x) => byCode.get(x)!)) add({ itemId: g.itemId, sizeId: g.sizeId ?? '', grade: g.grade === 'B' ? 'B' : 'A', qty: 1 })
  } else {
    if (codes.length) throw new AppError(`${codes[0]} is not in ${c.code}.`, 400, 'NOT_IN_CARTON')
    if (!typed.length) throw new AppError('Say how many pieces come out.', 400, 'EMPTY')
    for (const l of typed) {
      if (!Number.isInteger(l.qty)) throw new AppError('Pieces are counted whole.', 400, 'BAD_QTY')
      add({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade === 'B' ? 'B' : 'A', qty: l.qty })
    }
  }
  for (const t of take.values()) {
    const line = c.lines.find((l) => l.itemId === t.itemId && l.sizeId === t.sizeId && l.grade === t.grade)
    const inside = line ? line.qty - line.outQty : 0
    if (!line || t.qty > inside) {
      const what = line ? `${line.item.code} size ${line.size.code}` : 'those pieces'
      throw new AppError(`Only ${inside} pcs of ${what} are inside ${c.code}; ${t.qty} can't come out.`, 400, 'NOT_INSIDE')
    }
  }
  for (const t of take.values()) {
    const line = c.lines.find((l) => l.itemId === t.itemId && l.sizeId === t.sizeId && l.grade === t.grade)!
    await tx.fgCartonLine.update({ where: { id: line.id }, data: { outQty: { increment: t.qty } } })
    line.outQty += t.qty
  }
  const note = input.note?.trim() || null
  await tx.fgCartonMove.create({
    data: { cartonId: c.id, kind: 'TAKE_OUT', lines: [...take.values()], garmentCodes: codes, fromWarehouseId: c.warehouseId, note, createdById: userId },
  })
  await freeTags(tx, tags, c, note, userId)
  const inside = c.lines.reduce((s, l) => s + l.qty - l.outQty, 0)
  const status = inside > 0 ? 'OPEN' : 'EMPTY'
  // Its sticker shows the old contents: Reprint sticker until it is printed again (28 Dec 2026).
  await tx.fgCarton.update({ where: { id: c.id }, data: { status, openedAt: c.openedAt ?? new Date(), ...(inside > 0 ? { printCount: 0 } : {}) } })
  return { code: c.code, out: [...take.values()].reduce((s, t) => s + t.qty, 0), inside, status }
}

/**
 * A carton moved whole to another store, without opening it (barcodes Phase 3, §8.5): what is still inside moves
 * store with it, on the carton's own share and owner; pieces already taken out stay where they are.
 */
export async function moveCarton(
  tx: Prisma.TransactionClient,
  cartonId: string,
  input: { toWarehouseId: string; note?: string | null },
  userId: string | null,
): Promise<{ code: string; from: string; to: string; pieces: number }> {
  await tx.$queryRaw`SELECT id FROM ld_erp.fg_cartons WHERE id = ${cartonId} FOR UPDATE`
  const c = await tx.fgCarton.findUnique({
    where: { id: cartonId },
    select: {
      id: true,
      code: true,
      status: true,
      dcId: true,
      brandId: true,
      ownership: true,
      ownerCustomerId: true,
      warehouseId: true,
      warehouse: { select: { name: true } },
      dc: { select: { dcNumber: true } },
      lines: { select: { itemId: true, sizeId: true, grade: true, qty: true, outQty: true } },
    },
  })
  if (!c) throw new AppError('That carton does not exist.', 404, 'NOT_FOUND')
  if (c.status !== 'PACKED' && c.status !== 'OPEN') {
    if (c.status === 'EMPTY' || c.status === 'OPENED') throw new AppError(`${c.code} is empty: nothing to move.`, 400, 'EMPTY_CARTON')
    throw new AppError(`${c.code} is ${STATUS_WORDS[c.status] ?? c.status.toLowerCase()}: it can't be moved.`, 409, 'NOT_PACKED')
  }
  if (c.dcId) throw new AppError(`${c.code} is loaded on ${c.dc?.dcNumber ?? 'a challan'}: take it off the challan first.`, 409, 'ON_CHALLAN')
  const inside = c.lines.filter((l) => l.qty > l.outQty)
  if (!inside.length) throw new AppError(`${c.code} is empty: nothing to move.`, 400, 'EMPTY_CARTON')
  const to = await tx.warehouse.findUnique({ where: { id: input.toWarehouseId }, select: { id: true, name: true, isActive: true, departmentId: true } })
  if (!to) throw new AppError('That store does not exist.', 404, 'NOT_FOUND')
  if (!to.isActive) throw new AppError(`${to.name} is switched off.`, 400, 'INACTIVE')
  if (to.departmentId) throw new AppError(`${to.name} is a process floor: cartons go to a finished-goods store.`, 400, 'NOT_A_STORE')
  if (to.id === c.warehouseId) throw new AppError(`${c.code} is in ${to.name} already.`, 400, 'SAME_STORE')

  const note = input.note?.trim() || null
  const move = await tx.fgCartonMove.create({
    data: {
      cartonId: c.id,
      kind: 'MOVE',
      // What moved with it: the pieces still inside.
      lines: inside.map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, qty: l.qty - l.outQty })),
      fromWarehouseId: c.warehouseId,
      toWarehouseId: to.id,
      note,
      createdById: userId,
    },
    select: { id: true },
  })
  for (const l of inside) {
    await transferStock(tx, {
      itemId: l.itemId,
      fromWarehouseId: c.warehouseId,
      toWarehouseId: to.id,
      qty: l.qty - l.outQty,
      sizeId: l.sizeId,
      grade: l.grade,
      ownership: c.ownership,
      ownerCustomerId: c.ownerCustomerId,
      brandId: c.brandId,
      referenceType: 'FG_CARTON_MOVE',
      referenceId: move.id,
      notes: `${c.code} moved to ${to.name}${note ? `: ${note}` : ''}`,
      movingCarton: c.id,
    })
  }
  // Its tags inside go with it, and their history says so.
  const going = await tx.garment.findMany({ where: { cartonId: c.id, status: 'PACKED' }, select: { id: true } })
  await tx.garment.updateMany({ where: { cartonId: c.id, status: 'PACKED' }, data: { warehouseId: to.id } })
  if (going.length) {
    await tx.garmentEvent.createMany({
      data: going.map((g) => ({ garmentId: g.id, type: 'TRANSFERRED' as const, referenceType: 'FG_CARTON_MOVE', referenceId: move.id, referenceNumber: c.code, notes: `Moved in ${c.code} from ${c.warehouse.name} to ${to.name}`, createdById: userId })),
    })
  }
  await tx.fgCarton.update({ where: { id: c.id }, data: { warehouseId: to.id } })
  return { code: c.code, from: c.warehouse.name, to: to.name, pieces: inside.reduce((s, l) => s + l.qty - l.outQty, 0) }
}

/**
 * What scanning a carton shows (barcodes Phase 3, §8.6): style × colour × size of packed, taken out and still inside,
 * the totals, and what happened to it since it was packed.
 */
export async function cartonContents(db: Prisma.TransactionClient, cartonId: string) {
  const c = await db.fgCarton.findUniqueOrThrow({
    where: { id: cartonId },
    select: {
      lines: {
        select: { grade: true, qty: true, outQty: true, item: { select: { code: true, color: true, style: { select: { code: true } } } }, size: { select: { code: true, sequence: true } } },
        orderBy: [{ item: { code: 'asc' } }, { size: { sequence: 'asc' } }],
      },
      moves: {
        orderBy: { createdAt: 'asc' },
        select: { kind: true, createdAt: true, lines: true, createdBy: { select: { name: true } }, fromWarehouse: { select: { name: true } }, toWarehouse: { select: { name: true } } },
      },
    },
  })
  const rows = c.lines.map((l) => ({
    style: l.item.style?.code ?? '',
    itemCode: l.item.code,
    color: l.item.color,
    size: l.size.code,
    grade: l.grade,
    packed: l.qty,
    out: l.outQty,
    inside: l.qty - l.outQty,
  }))
  const sum = (k: 'packed' | 'out' | 'inside') => rows.reduce((s, r) => s + r[k], 0)
  return {
    rows,
    totals: { packed: sum('packed'), out: sum('out'), inside: sum('inside') },
    moves: c.moves.map((m) => ({
      kind: m.kind,
      at: m.createdAt,
      by: m.createdBy?.name ?? null,
      pieces: movePieces(m.lines),
      // Taken out: loose in the store it was in. Moved: the store it went to.
      to: m.kind === 'MOVE' ? (m.toWarehouse?.name ?? null) : (m.fromWarehouse?.name ?? null),
    })),
  }
}

const STATUS_WORDS: Record<string, string> = { DISPATCHED: 'dispatched', OPENED: 'opened', EMPTY: 'empty', OPEN: 'open', PACKED: 'packed' }

/** A carton by its scanned or typed code, locked for the rest of the transaction. */
async function lockCarton(tx: Prisma.TransactionClient, code: string): Promise<CartonFull> {
  const found = await tx.fgCarton.findFirst({ where: { code: { in: cartonCodeCandidates(code) } }, select: { id: true } })
  if (!found) throw new AppError(`No carton with the code ${code.trim().toUpperCase()}. Check the sticker.`, 404, 'NOT_FOUND')
  await tx.$queryRaw`SELECT id FROM ld_erp.fg_cartons WHERE id = ${found.id} FOR UPDATE`
  return tx.fgCarton.findUniqueOrThrow({ where: { id: found.id }, include: cartonInclude })
}

type Order = Awaited<ReturnType<typeof loadOpenOrder>>

/** Pieces as challan lines: one a line of the order and grade, by size (a piece with no size by quantity). */
function linesOf(order: Order, pieces: Array<{ itemId: string; sizeId: string | null; grade: string; qty: number }>) {
  const groups = new Map<string, { soLineId: string; grade: 'A' | 'B'; sizes: Map<string, number>; qty: number }>()
  for (const p of pieces) {
    const line = order.lines.find((l) => l.itemId === p.itemId)
    if (!line) throw new AppError(`That item is not on ${order.soNumber}.`, 400, 'NOT_ON_ORDER')
    const grade = p.grade === 'B' ? 'B' : 'A'
    const key = `${line.id}|${grade}`
    const g = groups.get(key) ?? { soLineId: line.id, grade, sizes: new Map<string, number>(), qty: 0 }
    if (p.sizeId) g.sizes.set(p.sizeId, (g.sizes.get(p.sizeId) ?? 0) + p.qty)
    else g.qty += p.qty
    groups.set(key, g)
  }
  return [...groups.values()].map((g) => ({
    soLineId: g.soLineId,
    grade: g.grade,
    ...(g.sizes.size ? { sizes: [...g.sizes].map(([sizeId, qty]) => ({ sizeId, qty })) } : { qty: g.qty }),
  }))
}

/**
 * What is loaded on a challan (barcodes Phase 4): what is still inside its cartons, packed or open, and its loose
 * tagged pieces scanned onto it.
 */
async function loadedOn(tx: Prisma.TransactionClient, dcId: string) {
  const [cartons, loose] = await Promise.all([
    tx.fgCarton.findMany({ where: { dcId, status: { in: ['PACKED', 'OPEN'] } }, select: { lines: { select: { itemId: true, sizeId: true, grade: true, qty: true, outQty: true } } } }),
    tx.garment.findMany({ where: { dcId, status: 'IN_STOCK' }, select: { itemId: true, sizeId: true, grade: true } }),
  ])
  const pieces = [
    ...cartons.flatMap((c) => c.lines.filter((l) => l.qty > l.outQty).map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, qty: l.qty - l.outQty }))),
    ...loose.map((g) => ({ itemId: g.itemId, sizeId: g.sizeId, grade: g.grade ?? 'A', qty: 1 })),
  ]
  return { cartons: cartons.length, loose: loose.length, pieces, total: pieces.reduce((t, p) => t + p.qty, 0) }
}

type Piece = { itemId: string; sizeId: string | null; grade: string; qty: number }
const pieceKey = (p: { itemId: string; sizeId: string | null; grade: string }) => `${p.itemId}|${p.sizeId ?? ''}|${p.grade === 'B' ? 'B' : 'A'}`

/** A challan's lines as pieces, by garment, size and grade. */
function piecesOnLines(lines: Array<{ itemId: string | null; grade: string; qty: unknown; sizes: Array<{ sizeId: string | null; qty: unknown }> }>) {
  const on = new Map<string, Piece>()
  for (const l of lines) {
    if (!l.itemId) continue
    const parts = l.sizes.length ? l.sizes.map((s) => ({ sizeId: s.sizeId, qty: Number(s.qty) })) : [{ sizeId: null, qty: Number(l.qty) }]
    for (const part of parts) {
      const p = { itemId: l.itemId, sizeId: part.sizeId, grade: l.grade === 'B' ? 'B' : 'A' }
      const hit = on.get(pieceKey(p)) ?? { ...p, qty: 0 }
      hit.qty += part.qty
      on.set(pieceKey(p), hit)
    }
  }
  return on
}

/**
 * What a challan carries beyond what is loaded on it — loose pieces typed beside its cartons on the sales order's
 * challan (28 Dec 2026) — and the notes on its lines. Read before a carton or a tag goes on or off, so writing it
 * again from what is loaded keeps them.
 */
export async function typedOn(tx: Prisma.TransactionClient, dcId: string) {
  const [dc, loaded] = await Promise.all([
    tx.deliveryChallan.findUniqueOrThrow({
      where: { id: dcId },
      select: { lines: { select: { itemId: true, soLineId: true, grade: true, qty: true, overNote: true, sizes: { select: { sizeId: true, qty: true } } } } },
    }),
    loadedOn(tx, dcId),
  ])
  const left = piecesOnLines(dc.lines)
  for (const p of loaded.pieces) {
    const hit = left.get(pieceKey(p))
    if (hit) hit.qty -= p.qty
  }
  const notes = new Map<string, string>()
  for (const l of dc.lines) if (l.soLineId && l.overNote) notes.set(`${l.soLineId}|${l.grade === 'B' ? 'B' : 'A'}`, l.overNote)
  return { pieces: [...left.values()].filter((p) => p.qty > 0.0005), notes }
}

/**
 * A draft challan's lines written again from everything loaded on it — cartons and loose pieces together — and
 * what was typed beside them (`typed`, read before the change). With nothing left on it, the empty draft is
 * cancelled rather than left sitting.
 */
export async function rebuildDispatchChallan(
  tx: Prisma.TransactionClient,
  dcId: string,
  userId: string,
  /** A carton was just taken off: with none left, its carton count no longer stands. */
  opts: { cartonOff?: boolean; typed?: Awaited<ReturnType<typeof typedOn>> } = {},
): Promise<{ cartons: number; loose: number; emptied: boolean }> {
  const dc = await tx.deliveryChallan.findUniqueOrThrow({ where: { id: dcId } })
  const loaded = await loadedOn(tx, dcId)
  const typed = opts.typed ?? { pieces: [], notes: new Map<string, string>() }
  if (!loaded.cartons && !loaded.loose && !typed.pieces.length) {
    await tx.deliveryChallanLine.deleteMany({ where: { dcId } })
    await tx.deliveryChallan.update({
      where: { id: dcId },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: userId, cancelReason: 'Everything was taken off' },
    })
    return { cartons: 0, loose: 0, emptied: true }
  }
  const order = await loadOpenOrder(tx, dc.soId)
  await writeChallan(
    tx,
    order,
    {
      soId: dc.soId,
      warehouseId: dc.warehouseId!,
      dcDate: dc.dcDate,
      deliveryAddress: dc.deliveryAddress,
      transporter: dc.transporter,
      vehicleNumber: dc.vehicleNumber,
      lrNumber: dc.lrNumber,
      eWayBillNumber: dc.eWayBillNumber,
      // Cartons loaded count themselves; a challan of loose pieces keeps the number typed for it, not one its cartons left.
      cartons: loaded.cartons || (opts.cartonOff ? null : dc.cartons),
      baleNumbers: dc.baleNumbers,
      packingListRef: dc.packingListRef,
      grossWeight: dc.grossWeight != null ? Number(dc.grossWeight) : null,
      packingNote: dc.packingNote,
      notes: dc.notes,
      lines: linesOf(order, [...loaded.pieces, ...typed.pieces]).map((l) => ({ ...l, overNote: typed.notes.get(`${l.soLineId}|${l.grade}`) ?? null })),
    },
    { id: dc.id },
    userId,
  )
  return { cartons: loaded.cartons, loose: loaded.loose, emptied: false }
}

/**
 * A challan about to go: everything loaded on it — what is inside its cartons, the tagged pieces scanned onto it — must
 * be on its lines. More on its lines is loose pieces typed beside the cartons on the sales order's challan (28 Dec
 * 2026), which the stock check holds to the store's loose pieces when it goes.
 */
export async function assertLoadedMatches(tx: Prisma.TransactionClient, dcId: string): Promise<void> {
  const dc = await tx.deliveryChallan.findUniqueOrThrow({
    where: { id: dcId },
    select: { dcNumber: true, lines: { select: { itemId: true, grade: true, qty: true, sizes: { select: { sizeId: true, qty: true } } } } },
  })
  const loaded = await loadedOn(tx, dcId)
  const on = piecesOnLines(dc.lines)
  const need = new Map<string, number>()
  for (const p of loaded.pieces) need.set(pieceKey(p), (need.get(pieceKey(p)) ?? 0) + p.qty)
  const short = [...need].reduce((t, [key, qty]) => t + Math.max(0, qty - (on.get(key)?.qty ?? 0)), 0)
  // And each line's count is still its sizes' count: what leaves the store and what the order is told went agree.
  const counted = dc.lines.reduce((t, l) => t + Number(l.qty), 0)
  const bySize = [...on.values()].reduce((t, p) => t + p.qty, 0)
  if (short > 0.0005 || Math.abs(counted - bySize) > 0.0005) {
    const onLines = Math.round(counted)
    throw new AppError(
      `${dc.dcNumber} lists ${onLines} pcs, but its cartons and scanned pieces hold ${loaded.total}. Take something off and scan it again.`,
      409,
      'COUNT_MISMATCH',
    )
  }
}

/**
 * A carton scanned or picked onto a challan. With no challan yet, the first
 * carton starts a draft for the order, from the carton's store. A carton
 * packed for an order goes only on that order's challan.
 */
export async function addCartonToChallan(tx: Prisma.TransactionClient, data: { soId: string; dcId?: string | null; code: string }, userId: string) {
  const c = await lockCarton(tx, data.code)
  // Sealed, or open with pieces still inside (barcodes Phase 4): it sends what is inside.
  if (c.status === 'DISPATCHED') throw new AppError(`${c.code} is dispatched already.`, 409, 'NOT_PACKED')
  const inside = c.lines.filter((l) => l.qty > l.outQty).map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, qty: l.qty - l.outQty }))
  if ((c.status !== 'PACKED' && c.status !== 'OPEN') || !inside.length) throw new AppError(`${c.code} has nothing inside.`, 409, 'EMPTY_CARTON')
  let dcId = data.dcId ?? null
  if (dcId) {
    await tx.$queryRaw`SELECT id FROM ld_erp.delivery_challans WHERE id = ${dcId} FOR UPDATE`
    const dc = await tx.deliveryChallan.findUnique({ where: { id: dcId }, select: { status: true, dcNumber: true, soId: true, warehouseId: true, _count: { select: { garments: true } } } })
    if (!dc) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
    if (dc.status !== 'DRAFT') throw new AppError(`${dc.dcNumber} is already ${dc.status.toLowerCase()}; start a new challan.`, 409, 'NOT_DRAFT')
    if (dc.soId !== data.soId) throw new AppError(`${dc.dcNumber} is for another order.`, 400, 'WRONG_ORDER')
    if (c.dcId === dcId) throw new AppError(`${c.code} is already on ${dc.dcNumber}.`, 409, 'ALREADY_ON')
    if (dc.warehouseId !== c.warehouseId) throw new AppError(`${c.code} is in ${c.warehouse.name}; ${dc.dcNumber} sends from another store.`, 400, 'WRONG_STORE')
  }
  if (c.dcId) throw new AppError(`${c.code} is already loaded on ${c.dc?.dcNumber ?? 'another challan'}.`, 409, 'ON_OTHER_CHALLAN')
  if (c.soId && c.soId !== data.soId) throw new AppError(`${c.code} was packed for ${c.so?.soNumber ?? 'another order'}.`, 400, 'OTHER_ORDER')

  const order = await loadOpenOrder(tx, data.soId)
  const off = c.lines.find((l) => !order.lines.some((ol) => ol.itemId === l.itemId))
  if (off) throw new AppError(`${c.code} holds ${off.item.code}, which is not on ${order.soNumber}.`, 400, 'NOT_ON_ORDER')
  // A job-work order sends only that customer's goods; an own order only ours.
  const theirs = order.isJobWork ? c.ownership === 'CUSTOMER_OWNED' && c.ownerCustomerId === order.customerId : c.ownership === 'OWNED'
  if (!theirs) throw new AppError(`${c.code} holds ${c.ownership === 'OWNED' ? 'our own goods' : "a customer's goods"}, not ${order.soNumber}'s.`, 400, 'WRONG_OWNER')

  // What was typed beside the cartons on the sales order's challan stays on it.
  const typed = dcId ? await typedOn(tx, dcId) : undefined
  if (!dcId) {
    const created = await writeChallan(tx, order, { soId: data.soId, warehouseId: c.warehouseId, cartons: 1, lines: linesOf(order, inside) }, null, userId)
    dcId = created.id
  }
  // Loaded now: its place on the packing list.
  await tx.fgCarton.update({ where: { id: c.id }, data: { dcId, loadedAt: new Date() } })
  await rebuildDispatchChallan(tx, dcId, userId, { typed })
  return { dcId, carton: c }
}

/** A carton taken back off a draft challan. The last one off cancels the empty draft. */
export async function removeCartonFromChallan(tx: Prisma.TransactionClient, dcId: string, cartonId: string, userId: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.delivery_challans WHERE id = ${dcId} FOR UPDATE`
  const dc = await tx.deliveryChallan.findUnique({ where: { id: dcId }, select: { status: true, dcNumber: true } })
  if (!dc) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
  if (dc.status !== 'DRAFT') throw new AppError(`${dc.dcNumber} is already ${dc.status.toLowerCase()}.`, 409, 'NOT_DRAFT')
  const c = await tx.fgCarton.findUnique({ where: { id: cartonId }, select: { id: true, code: true, dcId: true } })
  if (!c || c.dcId !== dcId) throw new AppError(`That carton is not on ${dc.dcNumber}.`, 400, 'NOT_ON')
  const typed = await typedOn(tx, dcId)
  await tx.fgCarton.update({ where: { id: c.id }, data: { dcId: null, loadedAt: null } })
  // The rest stays on it (cartons, loose pieces and what was typed beside them); with nothing left the draft goes.
  const { emptied } = await rebuildDispatchChallan(tx, dcId, userId, { cartonOff: true, typed })
  return { emptied, dcNumber: dc.dcNumber, code: c.code }
}

/**
 * The Cartons list (Inventory → Finished Goods → Cartons): by status, store and order, and a search that reaches the
 * carton, its order and customer, its owner (job work), its brand, its store, what is in it, and — a packing list's
 * number typed in any case — the cartons named on that list, whatever has happened to them since (barcodes Phase 5).
 */
export async function cartonListWhere(
  db: Prisma.TransactionClient,
  f: { status: string; q: string; warehouseId?: string; soId?: string },
): Promise<Prisma.FgCartonWhereInput> {
  const q = f.q.trim()
  const like = { contains: q, mode: 'insensitive' as const }
  const listed = q ? await db.packingList.findFirst({ where: { plNumber: { equals: q, mode: 'insensitive' } }, select: { snapshot: true } }) : null
  const onList = ((listed?.snapshot as { cartons?: Array<{ code: string }> } | null)?.cartons ?? []).map((c) => c.code)
  return {
    // In store: sealed, or open with pieces still inside (barcodes Phase 3).
    ...(f.status === 'PACKED' ? { status: { in: ['PACKED', 'OPEN'] } } : f.status !== 'ALL' ? { status: f.status as 'PACKED' } : {}),
    ...(f.warehouseId ? { warehouseId: f.warehouseId } : {}),
    ...(f.soId ? { soId: f.soId } : {}),
    ...(q
      ? {
          OR: [
            { code: { in: cartonCodeCandidates(q) } },
            { code: like },
            { so: { soNumber: like } },
            { so: { customer: { name: like } } },
            { ownerCustomer: { name: like } },
            { brand: { name: like } },
            { warehouse: { name: like } },
            { lines: { some: { item: { OR: [{ code: like }, { name: like }, { style: { code: like } }] } } } },
            ...(onList.length ? [{ code: { in: onList } }] : []),
          ],
        }
      : {}),
  }
}

/** How many cartons the search finds under each status ("In store" counts sealed and open), for the counts beside them. */
export async function cartonCounts(db: Prisma.TransactionClient, f: { q: string; warehouseId?: string; soId?: string }): Promise<Record<string, number>> {
  const groups = await db.fgCarton.groupBy({ by: ['status'], where: await cartonListWhere(db, { ...f, status: 'ALL' }), _count: { _all: true } })
  const by: Record<string, number> = Object.fromEntries(groups.map((g) => [g.status, g._count._all]))
  return { ...by, PACKED: (by.PACKED ?? 0) + (by.OPEN ?? 0) }
}

/**
 * Cartons free to load for an order (Cartons → Dispatch's pick list): packed for it, or for no order, holding only its
 * items and something still inside, and of its side — a job-work order that customer's goods, an own order ours.
 */
export async function cartonsFreeFor(db: Prisma.TransactionClient, soId: string) {
  const order = await db.salesOrder.findUnique({ where: { id: soId }, select: { isJobWork: true, customerId: true, lines: { select: { itemId: true } } } })
  if (!order) throw new AppError('Sales order not found', 404, 'NOT_FOUND')
  const onOrder = new Set(order.lines.map((l) => l.itemId).filter(Boolean) as string[])
  const side = order.isJobWork ? { ownership: 'CUSTOMER_OWNED' as const, ownerCustomerId: order.customerId } : { ownership: 'OWNED' as const }
  const rows = await db.fgCarton.findMany({
    where: { status: { in: ['PACKED', 'OPEN'] }, dcId: null, ...side, OR: [{ soId }, { soId: null }], lines: { some: { itemId: { in: [...onOrder] } } } },
    include: cartonInclude,
    orderBy: { code: 'asc' },
    take: 500,
  })
  return rows.filter((c) => c.lines.every((l) => onOrder.has(l.itemId)) && c.lines.some((l) => l.qty > l.outQty))
}

/**
 * Cartons the sales order's delivery challan can carry from one store (28 Dec 2026): free ones packed for the order or
 * for no order, holding only its items, of its side — and those already on this draft.
 */
export async function cartonsForChallan(db: Prisma.TransactionClient, soId: string, warehouseId: string, dcId: string | null) {
  const order = await db.salesOrder.findUnique({ where: { id: soId }, select: { isJobWork: true, customerId: true, lines: { select: { itemId: true } } } })
  if (!order) throw new AppError('Sales order not found', 404, 'NOT_FOUND')
  const onOrder = new Set(order.lines.map((l) => l.itemId).filter(Boolean) as string[])
  const side = order.isJobWork ? { ownership: 'CUSTOMER_OWNED' as const, ownerCustomerId: order.customerId } : { ownership: 'OWNED' as const }
  const rows = await db.fgCarton.findMany({
    where: {
      status: { in: ['PACKED', 'OPEN'] },
      warehouseId,
      ...side,
      AND: [{ OR: [{ soId }, { soId: null }] }, { OR: [{ dcId: null }, ...(dcId ? [{ dcId }] : [])] }],
      lines: { some: { itemId: { in: [...onOrder] } } },
    },
    include: cartonInclude,
    orderBy: { code: 'asc' },
    take: 500,
  })
  return rows.filter((c) => c.lines.every((l) => onOrder.has(l.itemId)) && c.lines.some((l) => l.qty > l.outQty))
}

/** What is still inside a carton, as pieces. */
const insideOf = (c: CartonFull): Piece[] => c.lines.filter((l) => l.qty > l.outQty).map((l) => ({ itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, qty: l.qty - l.outQty }))

/**
 * The cartons picked on the sales order's challan (28 Dec 2026), each locked and checked as a scan onto it is, and
 * what is inside them.
 */
export async function cartonsPicked(tx: Prisma.TransactionClient, order: Order, warehouseId: string, ids: string[], dcId: string | null) {
  const cartons: CartonFull[] = []
  for (const id of [...new Set(ids)].sort()) {
    await tx.$queryRaw`SELECT id FROM ld_erp.fg_cartons WHERE id = ${id} FOR UPDATE`
    const c = await tx.fgCarton.findUnique({ where: { id }, include: cartonInclude })
    if (!c) throw new AppError('A carton picked is no longer there. Open the challan again.', 404, 'NOT_FOUND')
    if (c.status === 'DISPATCHED') throw new AppError(`${c.code} is dispatched already.`, 409, 'NOT_PACKED')
    if ((c.status !== 'PACKED' && c.status !== 'OPEN') || !insideOf(c).length) throw new AppError(`${c.code} has nothing inside.`, 409, 'EMPTY_CARTON')
    if (c.dcId && c.dcId !== dcId) throw new AppError(`${c.code} is already loaded on ${c.dc?.dcNumber ?? 'another challan'}.`, 409, 'ON_OTHER_CHALLAN')
    if (c.soId && c.soId !== order.id) throw new AppError(`${c.code} was packed for ${c.so?.soNumber ?? 'another order'}.`, 400, 'OTHER_ORDER')
    if (c.warehouseId !== warehouseId) throw new AppError(`${c.code} is in ${c.warehouse.name}; this challan sends from another store.`, 400, 'WRONG_STORE')
    const off = c.lines.find((l) => !order.lines.some((ol) => ol.itemId === l.itemId))
    if (off) throw new AppError(`${c.code} holds ${off.item.code}, which is not on ${order.soNumber}.`, 400, 'NOT_ON_ORDER')
    const theirs = order.isJobWork ? c.ownership === 'CUSTOMER_OWNED' && c.ownerCustomerId === order.customerId : c.ownership === 'OWNED'
    if (!theirs) throw new AppError(`${c.code} holds ${c.ownership === 'OWNED' ? 'our own goods' : "a customer's goods"}, not ${order.soNumber}'s.`, 400, 'WRONG_OWNER')
    cartons.push(c)
  }
  return { cartons, pieces: cartons.flatMap(insideOf) }
}

type LineIn = { soLineId: string; grade?: 'A' | 'B'; sizes?: Array<{ sizeId: string; qty: number }>; qty?: number; overNote?: string | null }

/** The loose pieces typed on the challan with the picked cartons' pieces added: one line per order line and grade. */
export function withCartons(order: Order, typed: LineIn[], pieces: Piece[]): LineIn[] {
  const out: LineIn[] = typed.map((l) => ({ ...l, sizes: l.sizes?.map((s) => ({ ...s })) }))
  for (const c of linesOf(order, pieces) as LineIn[]) {
    const hit = out.find((l) => l.soLineId === c.soLineId && (l.grade ?? 'A') === (c.grade ?? 'A'))
    if (!hit) {
      out.push({ ...c, overNote: out.find((l) => l.soLineId === c.soLineId && l.overNote?.trim())?.overNote ?? null })
      continue
    }
    if (c.sizes) {
      const sizes = hit.sizes ?? []
      for (const s of c.sizes) {
        const z = sizes.find((x) => x.sizeId === s.sizeId)
        if (z) z.qty += s.qty
        else sizes.push({ ...s })
      }
      hit.sizes = sizes
    } else hit.qty = (hit.qty ?? 0) + (c.qty ?? 0)
  }
  return out
}

/** The loaded challan sent: its lines must still be what its cartons hold. */
export async function dispatchCartons(
  tx: Prisma.TransactionClient,
  dcId: string,
  data: { vehicleNumber?: string | null; transporter?: string | null; lrNumber?: string | null },
  userId: string,
) {
  await tx.$queryRaw`SELECT id FROM ld_erp.delivery_challans WHERE id = ${dcId} FOR UPDATE`
  const dc = await tx.deliveryChallan.findUnique({ where: { id: dcId }, include: { lines: { select: { qty: true } } } })
  if (!dc) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
  if (dc.status !== 'DRAFT') throw new AppError(`${dc.dcNumber} is already ${dc.status.toLowerCase()}.`, 409, 'NOT_DRAFT')
  const loaded = await loadedOn(tx, dcId)
  if (!loaded.cartons && !loaded.loose) throw new AppError(`Nothing is loaded on ${dc.dcNumber}.`, 400, 'NO_CARTONS')
  await assertLoadedMatches(tx, dcId)
  const cartons = { length: loaded.cartons }
  const pieces = loaded.total
  await tx.deliveryChallan.update({
    where: { id: dcId },
    data: {
      vehicleNumber: data.vehicleNumber?.trim().toUpperCase() || dc.vehicleNumber,
      transporter: data.transporter?.trim() || dc.transporter,
      lrNumber: data.lrNumber?.trim() || dc.lrNumber,
      // Blank for a challan of loose pieces only, not 0.
      cartons: cartons.length || dc.cartons || null,
    },
  })
  await dispatchChallan(tx, dcId, userId)
  return { dcNumber: dc.dcNumber, cartons: cartons.length, pieces }
}
