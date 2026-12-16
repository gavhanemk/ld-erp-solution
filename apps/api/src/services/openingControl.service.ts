import type { Prisma, StockOwnership } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { nextDocumentNumber } from '../lib/docNumber'
import { lockedBalanceOf, recordMovement, stockLockedUpTo } from './stock.service'
import { withdrawStickers } from './stickers.service'
import { assertCanTakeBack, takeBackOpening } from './openingFloor.service'

/*
 * Opening stock put right after it is in, never by deleting it:
 *
 *  - A line that came in without a rate (valuation pending) has its rate set
 *    by someone with Inventory → approve. It is valued from the opening date:
 *    the opening movement takes the rate, and every issue from that stock
 *    since is priced again at the average it would have had.
 *  - Any other change — a line's quantity or rate — or taking a whole entry
 *    back is asked for with a reason, and posted only once someone with
 *    Inventory → approve, not the one who asked (unless an Admin), approves
 *    it. A correction posts the difference; a reversal posts the stock out
 *    again and voids its stickers. The entry and its lines stay, as history.
 *  - Garments placed on the Production Floor (docs/superpowers/specs/
 *    2026-12-15-opening-wip-on-floor-design.md §9) have no stock movement:
 *    their rate is set or corrected on the line alone, their quantity is not
 *    changed in place, and taking them back — the whole entry, or chosen rows
 *    on their own — takes their bundles off the floor (openingFloor.service
 *    takeBackOpening), never stock out of a store.
 */

/** A line placed on the Production Floor: the MO and bundle it became, in place of a stock movement. */
const onFloor = (l: { moId: string | null; bundleId: string | null }) => !!(l.moId || l.bundleId)
/** Taken back, on its own or with its whole entry: marked so the same stock may be brought in again. */
const takenBack = (l: { dedupeKey: string }) => l.dedupeKey.includes('|reversed:')
const FLOOR_QTY = 'Pieces on the floor are not changed in place: take the row back and enter it again.'

const round2 = (n: number) => Math.round(n * 100) / 100
const round3 = (n: number) => Math.round(n * 1000) / 1000
const IMPORT_REF = 'OPENING_IMPORT'

/** A balance's share (multi-brand phase 5): each share keeps its own average, so each is priced on its own. */
type Key = { itemId: string; warehouseId: string; ownership: StockOwnership; ownerCustomerId: string | null; sizeId: string | null; grade: string; brandId: string | null }
const keyOf = (r: Key): Key => ({ itemId: r.itemId, warehouseId: r.warehouseId, ownership: r.ownership, ownerCustomerId: r.ownerCustomerId, sizeId: r.sizeId, grade: r.grade, brandId: r.brandId ?? null })
const keyText = (k: Key) => [k.itemId, k.warehouseId, k.ownership, k.ownerCustomerId ?? '', k.sizeId ?? '', k.grade, k.brandId ?? ''].join('|')

/**
 * Every issue from this stock priced again, in the order the movements were
 * written: each at the average of what was there just before it, as it would
 * have been had the stock come in at its corrected rate. A transfer's other
 * half takes the new price in the store it went to, and that store is priced
 * again in turn. Returns how many movements changed.
 *
 * Costs worked out from an issue elsewhere (a cut panel, a job worker's
 * return) keep what they were given at the time.
 */
async function repriceFrom(tx: Prisma.TransactionClient, first: Key): Promise<number> {
  const queue = [first]
  const seen = new Set<string>()
  let changed = 0
  // Goods on the road leave a transit store at what their own transfer put
  // them in at, never at the store's blended average (stock.service `atRate`).
  const kinds = new Map<string, string>()
  const kindOf = async (warehouseId: string) => {
    if (!kinds.has(warehouseId)) {
      const w = await tx.warehouse.findUnique({ where: { id: warehouseId }, select: { kind: true } })
      kinds.set(warehouseId, w?.kind ?? 'GENERAL')
    }
    return kinds.get(warehouseId)!
  }
  // A closed period's stock is what its books closed on: never priced again.
  const lock = await stockLockedUpTo(tx)
  const closed = (d: Date) => lock !== null && new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10) <= lock
  const refuseClosed = () => {
    throw new AppError(
      `Pricing this opening stock would change stock already moved in the closed period, up to ${lock}. Reopen the period in Accounts first.`,
      409,
      'PERIOD_LOCKED',
    )
  }
  while (queue.length && seen.size < 50) {
    const key = queue.shift()!
    if (seen.has(keyText(key))) continue
    seen.add(keyText(key))
    await lockedBalanceOf(tx, key)
    const rows = await tx.stockLedger.findMany({
      where: { itemId: key.itemId, warehouseId: key.warehouseId, ownership: key.ownership, ownerCustomerId: key.ownerCustomerId, sizeId: key.sizeId, grade: key.grade, brandId: key.brandId },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, inQty: true, outQty: true, unitRate: true, transactionType: true, referenceType: true, referenceId: true, transactionDate: true },
    })
    const transit = (await kindOf(key.warehouseId)) === 'TRANSIT'
    /** In a transit store: the rate each transfer's goods came in at. */
    const cameInAt = new Map<string, number>()
    let qty = 0
    let value = 0
    for (const r of rows) {
      const inQ = Number(r.inQty)
      const outQ = Number(r.outQty)
      if (inQ > 0) {
        qty = round3(qty + inQ)
        value += inQ * Number(r.unitRate ?? 0)
        if (transit && r.referenceId) cameInAt.set(r.referenceId, Number(r.unitRate ?? 0))
      }
      if (!(outQ > 0)) continue
      const own = transit && r.referenceId ? cameInAt.get(r.referenceId) : undefined
      const rate = own !== undefined ? own : qty > 0.0005 ? round2(value / qty) : Number(r.unitRate ?? 0)
      if (Math.abs(rate - Number(r.unitRate ?? 0)) > 0.004) {
        if (closed(r.transactionDate)) refuseClosed()
        await tx.stockLedger.update({ where: { id: r.id }, data: { unitRate: rate } })
        changed++
        if (r.transactionType === 'TRANSFER') {
          // The same transfer's arrival in the other store: the same price, and that store priced again.
          // Out of a transit store, goods that arrived damaged came in as R: any grade.
          // Each share moves as itself: the arrival is on the same share.
          const halves = await tx.stockLedger.findMany({
            where: { referenceType: r.referenceType, referenceId: r.referenceId, itemId: key.itemId, sizeId: key.sizeId, brandId: key.brandId, ...(transit ? {} : { grade: key.grade }), inQty: { gt: 0 }, NOT: { warehouseId: key.warehouseId } },
            select: { id: true, unitRate: true, itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, sizeId: true, grade: true, transactionDate: true, brandId: true },
          })
          for (const h of halves) {
            if (Math.abs(Number(h.unitRate ?? 0) - rate) <= 0.004) continue
            if (closed(h.transactionDate)) refuseClosed()
            await tx.stockLedger.update({ where: { id: h.id }, data: { unitRate: rate } })
            changed++
            queue.push(keyOf(h))
            // Goods put on the road: their transfer's line says what they travel at.
            if (r.referenceType === 'STOCK_TRANSFER' && r.referenceId && (await kindOf(h.warehouseId)) === 'TRANSIT') {
              await tx.stockTransferLine.updateMany({
                where: { transferId: r.referenceId, itemId: h.itemId, sizeId: h.sizeId, grade: h.grade, ownership: h.ownership, ownerCustomerId: h.ownerCustomerId },
                data: { unitRate: rate },
              })
            }
          }
        }
        if (r.transactionType === 'REALLOCATION') {
          // Stock earmarked, moved or released from this share: its other half,
          // in the same store on the receiving share, at the same price, and
          // that share priced again in turn.
          const halves = (
            await tx.stockLedger.findMany({
              where: { referenceType: r.referenceType, referenceId: r.referenceId, itemId: key.itemId, warehouseId: key.warehouseId, sizeId: key.sizeId, grade: key.grade, inQty: { gt: 0 } },
              select: { id: true, unitRate: true, itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, sizeId: true, grade: true, transactionDate: true, brandId: true },
            })
          ).filter((h) => (h.brandId ?? null) !== key.brandId)
          for (const h of halves) {
            if (Math.abs(Number(h.unitRate ?? 0) - rate) <= 0.004) continue
            if (closed(h.transactionDate)) refuseClosed()
            await tx.stockLedger.update({ where: { id: h.id }, data: { unitRate: rate } })
            changed++
            queue.push(keyOf(h))
            await tx.stockReallocationLine.updateMany({
              where: { reallocationId: r.referenceId ?? '', itemId: h.itemId, sizeId: h.sizeId },
              data: { unitRate: rate },
            })
          }
        }
      }
      qty = round3(qty - outQ)
      value -= outQ * rate
    }
  }
  return changed
}

/** The movement an opening line posted: kept on the line, or found by the note it was written with. */
async function openingMovementOf(tx: Prisma.TransactionClient, line: { id: string; ledgerId: string | null; openingStockId: string; itemId: string; warehouseId: string; sizeId: string | null; grade: string; rowNo: number }, number: string) {
  const select = { id: true, itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, sizeId: true, grade: true, unitRate: true, brandId: true } as const
  if (line.ledgerId) {
    const row = await tx.stockLedger.findUnique({ where: { id: line.ledgerId }, select })
    if (row) return row
  }
  const said = [`${number} row ${line.rowNo}`, `${number} line ${line.rowNo}`]
  const row = await tx.stockLedger.findFirst({
    where: {
      referenceType: IMPORT_REF,
      referenceId: line.openingStockId,
      itemId: line.itemId,
      warehouseId: line.warehouseId,
      sizeId: line.sizeId,
      grade: line.grade,
      OR: said.flatMap((t) => [{ notes: t }, { notes: { startsWith: `${t} ·` } }]),
    },
    select,
  })
  if (!row) throw new AppError(`The stock movement of ${number} row ${line.rowNo} could not be found.`, 404, 'NO_MOVEMENT')
  return row
}

/** A line's own stickers that are still around (not voided): what stops its quantity being changed. */
async function stickersOf(tx: Prisma.TransactionClient, lineId: string) {
  return tx.stockPackage.findMany({
    where: { sourceLineId: lineId, status: { not: 'VOID' } },
    select: { id: true, code: true, status: true, qty: true, initialQty: true, _count: { select: { children: true } } },
  })
}

/**
 * The rate of a line that came in without one: set by someone with
 * Inventory → approve, valued from the opening date.
 */
export async function setOpeningRate(lineId: string, rate: number, userId: string | null) {
  return prisma.$transaction((tx) => setOpeningRateIn(tx, lineId, rate, userId), { timeout: 120_000, maxWait: 20_000 })
}

/** The same, inside the caller's transaction. Exported for the checks that roll it back. */
export async function setOpeningRateIn(tx: Prisma.TransactionClient, lineId: string, rate: number, userId: string | null) {
  if (!(rate > 0)) throw new AppError('Give the rate the stock is valued at: more than nought.', 400, 'BAD_RATE')
  const line = await tx.openingStockLine.findUnique({ where: { id: lineId }, include: { openingStock: { select: { number: true, reversedAt: true } }, item: { select: { code: true } } } })
  if (!line) throw new AppError('That opening stock line does not exist.', 404, 'NOT_FOUND')
  if (line.openingStock.reversedAt) throw new AppError(`${line.openingStock.number} was reversed: its stock is no longer in.`, 400, 'REVERSED')
  if (takenBack(line)) throw new AppError(`${line.openingStock.number} row ${line.rowNo} was taken back: it is no longer in.`, 400, 'TAKEN_BACK')
  // A customer's material (1 Dec 2026) is theirs, at nought: never valued by us.
  if (line.ownership === 'CUSTOMER_OWNED') throw new AppError("This line is a customer's material: it stays at nought and is never valued.", 400, 'CUSTOMER_STOCK_NO_RATE')
  if (!line.valuationPending) {
    throw new AppError(`This line is valued already, at ₹${Number(line.unitRate)}. A different rate is a correction: ask for one with a reason.`, 400, 'ALREADY_VALUED')
  }
  if (onFloor(line)) {
    // Pieces on the floor carry no stock value until packed (§8): the rate and value are the line's alone.
    const value = round2(Number(line.qty) * rate)
    await tx.openingStockLine.update({ where: { id: line.id }, data: { unitRate: round2(rate), value, valuationPending: false } })
    return { number: line.openingStock.number, row: line.rowNo, item: line.item.code, rate: round2(rate), value, repriced: 0, onFloor: true, userId }
  }
  const moved = await openingMovementOf(tx, line, line.openingStock.number)
  await tx.stockLedger.update({ where: { id: moved.id }, data: { unitRate: round2(rate) } })
  const repriced = await repriceFrom(tx, keyOf(moved))
  const value = round2(Number(line.qty) * rate)
  await tx.openingStockLine.update({ where: { id: line.id }, data: { unitRate: round2(rate), value, valuationPending: false, ledgerId: moved.id } })
  return { number: line.openingStock.number, row: line.rowNo, item: line.item.code, rate: round2(rate), value, repriced, onFloor: false, userId }
}

export type ChangeLine = { lineId: string; qty?: number | null; rate?: number | null }

/** A correction or a reversal asked for, with its reason: nothing is posted until it is approved. */
export async function requestChange(
  input: { openingStockId: string; kind: 'CORRECTION' | 'REVERSAL'; reason: string; lines?: ChangeLine[] },
  userId: string | null,
) {
  // A large entry's take-back checks every floor row is still where it was placed, on a remote database:
  // Prisma's default 5 s is too short (as for setOpeningRate and approveChange).
  return prisma.$transaction((tx) => requestChangeIn(tx, input, userId), { timeout: 120_000, maxWait: 20_000 })
}

/** The same, inside the caller's transaction. Exported for the checks that roll it back. */
export async function requestChangeIn(
  tx: Prisma.TransactionClient,
  input: { openingStockId: string; kind: 'CORRECTION' | 'REVERSAL'; reason: string; lines?: ChangeLine[] },
  userId: string | null,
) {
  const reason = input.reason.trim()
  if (reason.length < 3) throw new AppError('Say why: the reason is kept with the request.', 400, 'NO_REASON')
  const doc = await tx.openingStock.findUnique({
    where: { id: input.openingStockId },
    select: {
      id: true,
      number: true,
      reversedAt: true,
      lines: { select: { id: true, rowNo: true, qty: true, unitRate: true, ownership: true, moId: true, bundleId: true, dedupeKey: true, bundle: { select: { code: true } } } },
    },
  })
  if (!doc) throw new AppError('That opening stock entry does not exist.', 404, 'NOT_FOUND')
  if (doc.reversedAt) throw new AppError(`${doc.number} is reversed already.`, 400, 'REVERSED')
  const waiting = await tx.openingStockChange.findFirst({ where: { openingStockId: doc.id, status: 'PENDING' }, select: { number: true } })
  if (waiting) throw new AppError(`${waiting.number} is already waiting on ${doc.number}: it is approved or withdrawn first.`, 400, 'PENDING_CHANGE')
  const byId = new Map(doc.lines.map((l) => [l.id, l]))
  const asked = [...new Map((input.lines ?? []).map((l) => [l.lineId, l])).values()]

  let lines: Array<{ lineId: string; qty: number; rate: number; was: { qty: number; rate: number }; row: number }> | Array<{ lineId: string; row: number; bundle: string | null; qty: number }> | null = null
  if (input.kind === 'REVERSAL' && asked.length) {
    // Rows taken back on their own (spec §9): only rows placed on the Production Floor, not taken back already.
    lines = asked.map((a) => {
      const l = byId.get(a.lineId)
      if (!l) throw new AppError(`A line asked for is not part of ${doc.number}.`, 400, 'NOT_ITS_LINE')
      if (takenBack(l)) throw new AppError(`Row ${l.rowNo} is taken back already.`, 400, 'TAKEN_BACK')
      if (!onFloor(l)) {
        throw new AppError(`Row ${l.rowNo} is not on the production floor: only rows placed there are taken back on their own. Correct its quantity instead, or take the whole entry back.`, 400, 'NOT_ON_FLOOR')
      }
      return { lineId: l.id, row: l.rowNo, bundle: l.bundle?.code ?? null, qty: Number(l.qty) }
    })
    lines.sort((a, b) => a.row - b.row)
  }
  if (input.kind === 'REVERSAL') {
    // Pieces on the floor that have moved on can never be taken back: refused now, naming the bundle, rather
    // than left waiting for an approval that would refuse it (checked again when it is approved).
    const floor = asked.length ? asked.map((a) => a.lineId) : doc.lines.filter((l) => onFloor(l) && !takenBack(l)).map((l) => l.id)
    if (floor.length) await assertCanTakeBack(tx, floor, { whole: !asked.length })
  }
  if (input.kind === 'CORRECTION') {
    const corrections: Array<{ lineId: string; qty: number; rate: number; was: { qty: number; rate: number }; row: number }> = []
    for (const a of asked) {
      const l = byId.get(a.lineId)
      if (!l) throw new AppError(`A line asked for is not part of ${doc.number}.`, 400, 'NOT_ITS_LINE')
      if (takenBack(l)) throw new AppError(`Row ${l.rowNo} was taken back: it is no longer in, so it is not corrected.`, 400, 'TAKEN_BACK')
      const qty = a.qty ?? Number(l.qty)
      const rate = a.rate ?? Number(l.unitRate)
      if (!(qty >= 0) || !(rate >= 0)) throw new AppError(`Row ${l.rowNo}: quantity and rate are nought or more.`, 400, 'BAD_FIGURE')
      if (l.ownership === 'CUSTOMER_OWNED' && rate > 0) throw new AppError(`Row ${l.rowNo} is a customer's material: its quantity may be corrected, but it has no rate.`, 400, 'CUSTOMER_STOCK_NO_RATE')
      if (Math.abs(qty - Number(l.qty)) < 0.0005 && Math.abs(rate - Number(l.unitRate)) < 0.005) continue
      // Its pieces are bundles on the floor: a different count is taken back and entered again.
      if (onFloor(l) && Math.abs(qty - Number(l.qty)) >= 0.0005) throw new AppError(FLOOR_QTY, 400, 'FLOOR_QTY')
      if (Math.abs(qty - Number(l.qty)) >= 0.0005) {
        const own = await stickersOf(tx, l.id)
        if (own.length) {
          throw new AppError(
            `Row ${l.rowNo} is on ${own.length} ${own.length === 1 ? 'sticker' : 'stickers'} (${own.slice(0, 3).map((p) => p.code).join(', ')}${own.length > 3 ? '…' : ''}). Take them off first (Change → packaging pending), then correct its quantity.`,
            400,
            'ON_STICKERS',
          )
        }
      }
      corrections.push({ lineId: l.id, qty: round3(qty), rate: round2(rate), was: { qty: Number(l.qty), rate: Number(l.unitRate) }, row: l.rowNo })
    }
    if (!corrections.length) throw new AppError('Nothing to correct: give a line a different quantity or rate.', 400, 'NO_CHANGE')
    lines = corrections
  }
  const number = await nextDocumentNumber(tx, 'OSC', new Date())
  return tx.openingStockChange.create({
    data: { number, openingStockId: doc.id, kind: input.kind, reason, lines: lines ?? undefined, requestedById: userId },
    select: { id: true, number: true, kind: true, status: true, lines: true },
  })
}

/** Approved by someone with Inventory → approve, not the one who asked unless an Admin: then posted. */
export async function approveChange(id: string, user: { id: string; isAdmin: boolean }, note?: string | null) {
  return prisma.$transaction((tx) => approveChangeIn(tx, id, user, note), { timeout: 300_000, maxWait: 20_000 })
}

/** The same, inside the caller's transaction. Exported for the checks that roll it back. */
export async function approveChangeIn(tx: Prisma.TransactionClient, id: string, user: { id: string; isAdmin: boolean }, note?: string | null) {
  await tx.$queryRaw`SELECT id FROM ld_erp.opening_stock_changes WHERE id = ${id} FOR UPDATE`
  const change = await tx.openingStockChange.findUnique({ where: { id }, include: { openingStock: { select: { id: true, number: true, reversedAt: true } } } })
  if (!change) throw new AppError('That request does not exist.', 404, 'NOT_FOUND')
  if (change.status !== 'PENDING') throw new AppError(`${change.number} is ${change.status.toLowerCase()} already.`, 400, 'NOT_PENDING')
  if (change.requestedById === user.id && !user.isAdmin) {
    throw new AppError('You asked for this one: someone else with Inventory → approve approves it.', 403, 'OWN_REQUEST')
  }
  const doc = change.openingStock
  if (doc.reversedAt) throw new AppError(`${doc.number} is reversed already.`, 400, 'REVERSED')
  let repriced = 0
  /** Rows taken back, how many of them were on the floor, and the MOs their taking back removed (or closed). */
  const took = { rows: [] as number[], floor: 0, removedMos: [] as string[], closedMos: [] as string[] }
  const why = `${change.number}: ${change.reason}`
  const rowLines = change.kind === 'REVERSAL' ? ((change.lines ?? []) as Array<{ lineId: string; row: number }>) : []

  if (change.kind === 'CORRECTION') {
    for (const c of (change.lines ?? []) as Array<{ lineId: string; qty: number; rate: number; row: number }>) {
      const line = await tx.openingStockLine.findUnique({ where: { id: c.lineId } })
      if (!line) throw new AppError(`Row ${c.row} of ${doc.number} no longer exists.`, 404, 'NOT_FOUND')
      if (takenBack(line)) throw new AppError(`Row ${c.row} was taken back since: it is no longer in, so it is not corrected.`, 400, 'TAKEN_BACK')
      const diff = round3(c.qty - Number(line.qty))
      const rateChanged = Math.abs(c.rate - Number(line.unitRate)) >= 0.005
      if (onFloor(line)) {
        // No stock movement to put right: the rate and value are the line's alone (§8, §9).
        if (Math.abs(diff) >= 0.0005) throw new AppError(FLOOR_QTY, 400, 'FLOOR_QTY')
        if (rateChanged) {
          await tx.openingStockLine.update({
            where: { id: line.id },
            data: { unitRate: c.rate, value: round2(Number(line.qty) * c.rate), valuationPending: c.rate > 0 ? false : line.valuationPending },
          })
        }
        continue
      }
      const moved = await openingMovementOf(tx, line, doc.number)
      if (rateChanged) {
        // From the opening date: the opening movement at the corrected rate, and what was issued from it since.
        await tx.stockLedger.update({ where: { id: moved.id }, data: { unitRate: c.rate } })
      }
      if (Math.abs(diff) >= 0.0005) {
        if ((await stickersOf(tx, line.id)).length) {
          throw new AppError(`Row ${c.row} is on stickers now: take them off first (Change → packaging pending), then approve.`, 400, 'ON_STICKERS')
        }
        await recordMovement(tx, {
          // On the share the line came in on (multi-brand phase 5), and its owner (1 Dec 2026).
          brandId: line.brandId,
          ownership: line.ownership,
          ownerCustomerId: line.ownerCustomerId,
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          transactionType: 'OPENING',
          direction: diff > 0 ? 'IN' : 'OUT',
          qty: Math.abs(diff),
          unitRate: diff > 0 ? c.rate : undefined,
          referenceType: 'OPENING_CORRECTION',
          referenceId: change.id,
          batchNumber: line.lotNo,
          orderNo: line.orderNo,
          sizeId: line.sizeId,
          grade: line.grade,
          transactionDate: line.openingDate,
          earlierDate: 'move-up',
          notes: `${change.number}: ${doc.number} row ${c.row} ${Number(line.qty)} → ${c.qty}`.slice(0, 500),
          stickers: 'caller',
        })
      }
      if (rateChanged || Math.abs(diff) >= 0.0005) repriced += await repriceFrom(tx, keyOf(moved))
      await tx.openingStockLine.update({
        where: { id: line.id },
        data: { qty: c.qty, unitRate: c.rate, value: round2(c.qty * c.rate), valuationPending: c.rate > 0 ? false : line.valuationPending, ledgerId: moved.id },
      })
    }
  } else if (rowLines.length) {
    // Rows taken back on their own (spec §9): their bundles off the floor, while their pieces have not moved on.
    const lines = await tx.openingStockLine.findMany({ where: { id: { in: rowLines.map((r) => r.lineId) }, openingStockId: doc.id }, orderBy: { rowNo: 'asc' } })
    for (const r of rowLines) {
      const line = lines.find((l) => l.id === r.lineId)
      if (!line) throw new AppError(`Row ${r.row} of ${doc.number} no longer exists.`, 404, 'NOT_FOUND')
      if (takenBack(line)) throw new AppError(`Row ${r.row} is taken back already.`, 400, 'TAKEN_BACK')
      if (!onFloor(line)) throw new AppError(`Row ${r.row} is not on the production floor: only rows placed there are taken back on their own.`, 400, 'NOT_ON_FLOOR')
    }
    const off = await takeBackOpening(tx, lines.map((l) => l.id), why, user.id)
    Object.assign(took, { rows: lines.map((l) => l.rowNo), floor: lines.length, removedMos: off.removedMos, closedMos: off.closedMos })
    for (const line of lines) await tx.openingStockLine.update({ where: { id: line.id }, data: { dedupeKey: `${line.dedupeKey}|reversed:${change.id}` } })
    // Every row of it taken back now: the entry is, as a whole.
    const left = await tx.openingStockLine.count({ where: { openingStockId: doc.id, NOT: { dedupeKey: { contains: '|reversed:' } } } })
    if (!left) await tx.openingStock.update({ where: { id: doc.id }, data: { reversedAt: new Date(), reversedById: user.id } })
  } else {
    // The whole entry taken back: every line's stock out again, its stickers voided; its rows on the floor
    // taken off it (never stock out of the floor's store: they have none). Rows taken back on their own
    // before are left as they are.
    const all = await tx.openingStockLine.findMany({ where: { openingStockId: doc.id }, orderBy: { rowNo: 'asc' } })
    const lines = all.filter((l) => !takenBack(l))
    const stock = lines.filter((l) => !onFloor(l))
    const floor = lines.filter(onFloor)
    for (const line of stock) {
      const used = (await stickersOf(tx, line.id)).find((p) => p.status !== 'IN_STOCK' || Math.abs(Number(p.qty) - Number(p.initialQty)) > 1e-9 || p._count.children)
      if (used) {
        throw new AppError(`${used.code} (row ${line.rowNo}) has been issued from, moved or split since: the entry can no longer be taken back whole. Correct its lines instead.`, 400, 'USED')
      }
    }
    if (floor.length) {
      const off = await takeBackOpening(tx, floor.map((l) => l.id), why, user.id, { whole: true })
      Object.assign(took, { floor: floor.length, removedMos: off.removedMos, closedMos: off.closedMos })
    }
    took.rows = lines.map((l) => l.rowNo)
    for (const line of stock) {
      if (!(Number(line.qty) > 0)) continue
      try {
        await recordMovement(tx, {
          brandId: line.brandId,
          ownership: line.ownership,
          ownerCustomerId: line.ownerCustomerId,
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          transactionType: 'OPENING',
          direction: 'OUT',
          qty: Number(line.qty),
          referenceType: 'OPENING_REVERSAL',
          referenceId: change.id,
          batchNumber: line.lotNo,
          orderNo: line.orderNo,
          sizeId: line.sizeId,
          grade: line.grade,
          earlierDate: 'move-up',
          notes: `${change.number}: ${doc.number} row ${line.rowNo} reversed`.slice(0, 500),
          stickers: 'caller',
        })
      } catch (err) {
        if (err instanceof AppError && ['INSUFFICIENT_STOCK', 'RESERVED_STOCK', 'PACKED_IN_CARTONS', 'STOCK_EARMARKED'].includes(err.code ?? '')) {
          throw new AppError(`Row ${line.rowNo}: ${err.message} Some of it has been used since, so the entry cannot be taken back whole. Correct its lines instead.`, 400, 'USED')
        }
        throw err
      }
    }
    await withdrawStickers(tx, { type: 'OPENING', id: doc.id, ref: doc.number }, `${change.number}: ${doc.number} reversed`, user.id)
    // Taken back: the same stock may be brought in again, correctly.
    for (const line of lines) await tx.openingStockLine.update({ where: { id: line.id }, data: { dedupeKey: `${line.dedupeKey}|reversed:${change.id}` } })
    await tx.openingStock.update({ where: { id: doc.id }, data: { reversedAt: new Date(), reversedById: user.id } })
  }

  const done = await tx.openingStockChange.update({
    where: { id },
    data: { status: 'APPROVED', decidedById: user.id, decidedAt: new Date(), decisionNote: note?.trim() || null },
    select: { id: true, number: true, kind: true, status: true },
  })
  return { ...done, entry: doc.number, repriced, whole: change.kind === 'REVERSAL' && !rowLines.length, ...took }
}

/** Turned down by an approver, with why; nothing posted. */
export async function rejectChange(id: string, userId: string, note: string) {
  if (note.trim().length < 3) throw new AppError('Say why it is turned down.', 400, 'NO_REASON')
  const change = await prisma.openingStockChange.findUnique({ where: { id }, select: { status: true, number: true } })
  if (!change) throw new AppError('That request does not exist.', 404, 'NOT_FOUND')
  if (change.status !== 'PENDING') throw new AppError(`${change.number} is ${change.status.toLowerCase()} already.`, 400, 'NOT_PENDING')
  return prisma.openingStockChange.update({ where: { id }, data: { status: 'REJECTED', decidedById: userId, decidedAt: new Date(), decisionNote: note.trim() }, select: { id: true, number: true, status: true } })
}

/** Taken back by the one who asked (or an Admin) before it is decided. */
export async function withdrawChange(id: string, user: { id: string; isAdmin: boolean }) {
  const change = await prisma.openingStockChange.findUnique({ where: { id }, select: { status: true, number: true, requestedById: true } })
  if (!change) throw new AppError('That request does not exist.', 404, 'NOT_FOUND')
  if (change.status !== 'PENDING') throw new AppError(`${change.number} is ${change.status.toLowerCase()} already.`, 400, 'NOT_PENDING')
  if (change.requestedById !== user.id && !user.isAdmin) throw new AppError('Only the one who asked can withdraw it.', 403, 'NOT_YOURS')
  return prisma.openingStockChange.update({ where: { id }, data: { status: 'WITHDRAWN', decidedAt: new Date() }, select: { id: true, number: true, status: true } })
}

/** An entry's requests, newest first, or every request still waiting. */
export async function listChanges(filter: { openingStockId?: string; status?: string }) {
  return prisma.openingStockChange.findMany({
    where: { ...(filter.openingStockId ? { openingStockId: filter.openingStockId } : {}), ...(filter.status ? { status: filter.status } : {}) },
    orderBy: { requestedAt: 'desc' },
    take: 200,
    select: {
      id: true,
      number: true,
      kind: true,
      status: true,
      reason: true,
      lines: true,
      requestedAt: true,
      decidedAt: true,
      decisionNote: true,
      requestedById: true,
      requestedBy: { select: { name: true } },
      decidedBy: { select: { name: true } },
      openingStock: { select: { id: true, number: true } },
    },
  })
}
