import { prisma, Prisma } from '@ld-erp/database'
import { rollKeyOf } from '../lib/lotNumber'
import { logger } from '../utils/logger'
import { AppError } from '../middleware/errorHandler'

/**
 * Purchase rolls (owner, 10 Dec 2026; docs/superpowers/specs/2026-12-10-purchase-rolls-design.md).
 *
 * Each package listed on a purchase receipt line is a roll, numbered inside
 * its material lot: P015-G042-L001-01-26-27, roll 3, key
 * P015-G042-L001-01-03-26-27. The material lot is a `Lot` record
 * (sourceType 'GRN') holding the next roll number, which only goes up, so a
 * roll taken off never gives its number to another. The same rules as Job
 * Work In's lots (withLots in inventory.routes.ts).
 */

type Db = Prisma.TransactionClient

/** One roll as a receipt sends it: its number when it already has one. */
export type RollInput = { rollNo?: number | null; qty: number; designNo?: string | null; shadeLot?: string | null; note?: string | null }

/** A receipt line's rolls. `rolls: null` leaves the line's rolls as they are; `[]` means it has none. */
export type LineRolls = { lineId: string; itemId: string; lotNumber: string | null; accepted: number; rolls: RollInput[] | null }

const round3 = (n: number) => Math.round(n * 1000) / 1000
const clean = (v: string | null | undefined) => v?.trim() || null

/** A roll's details in words, for its sticker and the line's package note: "Design D-12 · Shade 4471 · torn edge". */
export function rollNote(r: { designNo?: string | null; shadeLot?: string | null; note?: string | null }): string | null {
  const parts = [clean(r.designNo) && `Design ${clean(r.designNo)}`, clean(r.shadeLot) && `Shade ${clean(r.shadeLot)}`, clean(r.note)].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/**
 * Writes a receipt's lot records and rolls. Lines are grouped by material lot
 * (one item across two stores is one lot); within a lot, rolls are numbered in
 * line order, then row order. A roll sent back with its number keeps it when
 * the number is one the lot already gave and is not used twice; any other
 * roll takes the lot's next number. Returns the ids of rolls added, removed
 * and kept with a new quantity.
 */
export async function saveGrnRolls(
  tx: Db,
  grn: { id: string },
  lines: LineRolls[],
  userId: string | null,
  /** Called with the rolls about to be taken off, while their stickers still point at them. */
  opts: { beforeRemove?: (rollIds: string[]) => Promise<void> } = {},
): Promise<{ added: string[]; removed: string[]; resized: string[]; detailsChanged: RollDetailsRow[] }> {
  const added: string[] = []
  const removed: string[] = []
  const resized: string[] = []
  const detailsChanged: RollDetailsRow[] = []

  const groups = new Map<string, LineRolls[]>()
  for (const l of lines) {
    if (!l.lotNumber) continue
    groups.set(l.lotNumber, [...(groups.get(l.lotNumber) ?? []), l])
  }

  for (const [lotNumber, group] of groups) {
    const writing = group.filter((l) => l.rolls !== null)
    // Nothing about this lot's packages changed (an older receipt corrected for its paperwork).
    if (!writing.length) continue
    const qty = round3(group.reduce((s, l) => s + l.accepted, 0))
    const lot =
      (await tx.lot.findUnique({ where: { lotNumber } })) ??
      (await tx.lot.create({
        data: { lotNumber, itemId: group[0].itemId, qty, rollCount: 0, nextRollNo: 1, sourceType: 'GRN', sourceId: grn.id, createdById: userId },
      }))

    const existing = await tx.gRNRoll.findMany({ where: { lineId: { in: group.map((l) => l.lineId) } } })
    const byNo = new Map(existing.map((r) => [r.rollNo, r]))
    // Rolls on lines left as they are stay theirs.
    const used = new Set(existing.filter((r) => !writing.some((l) => l.lineId === r.lineId)).map((r) => r.rollNo))
    let next = lot.nextRollNo

    /*
     * Written in as few statements as there are kinds of change, not one a
     * roll: the live database is far away and a receipt's whole save has 20
     * seconds (packages/database). A roll that did not change is not written.
     */
    const changed: RollRow[] = []
    const fresh: Array<Omit<RollRow, 'id'>> = []
    for (const line of writing) {
      for (const [i, r] of (line.rolls ?? []).entries()) {
        const sent = r.rollNo ?? null
        const keep = sent !== null && sent < lot.nextRollNo && byNo.has(sent) && !used.has(sent)
        const rollNo = keep ? sent : next++
        used.add(rollNo)
        const data = {
          lineId: line.lineId,
          rollNo,
          rollKey: rollKeyOf(lotNumber, rollNo),
          qty: round3(r.qty),
          designNo: clean(r.designNo),
          shadeLot: clean(r.shadeLot),
          note: clean(r.note),
          sortOrder: i,
        }
        if (!keep) {
          fresh.push(data)
          continue
        }
        const was = byNo.get(sent)!
        const sized = Math.abs(Number(was.qty) - data.qty) > 0.0005
        const detailed = was.designNo !== data.designNo || was.shadeLot !== data.shadeLot || was.note !== data.note
        if (sized) resized.push(was.id)
        if (detailed) detailsChanged.push({ id: was.id, designNo: data.designNo, shadeLot: data.shadeLot, note: data.note })
        if (sized || detailed || was.lineId !== data.lineId || was.sortOrder !== data.sortOrder || was.rollKey !== data.rollKey) changed.push({ id: was.id, ...data })
      }
    }
    await writeRolls(tx, changed)
    if (fresh.length) added.push(...(await tx.gRNRoll.createManyAndReturn({ data: fresh, select: { id: true } })).map((r) => r.id))

    const gone = existing.filter((r) => !used.has(r.rollNo))
    if (gone.length) {
      await opts.beforeRemove?.(gone.map((r) => r.id))
      await tx.gRNRoll.deleteMany({ where: { id: { in: gone.map((r) => r.id) } } })
      removed.push(...gone.map((r) => r.id))
    }
    await tx.gRNLine.updateMany({ where: { id: { in: writing.map((l) => l.lineId) } }, data: { lotId: lot.id } })
    const rollCount = await tx.gRNRoll.count({ where: { lineId: { in: group.map((l) => l.lineId) } } })
    await tx.lot.update({ where: { id: lot.id }, data: { qty, rollCount, nextRollNo: next } })
  }

  return { added, removed, resized, detailsChanged }
}

/** Takes away the lot records no receipt line points to any more (a receipt deleted, a line taken off). */
export async function dropLooseGrnLots(tx: Db, lotIds: string[]): Promise<void> {
  const ids = [...new Set(lotIds.filter(Boolean))]
  if (!ids.length) return
  await tx.lot.deleteMany({ where: { id: { in: ids }, sourceType: 'GRN', grnLines: { none: {} }, customerGrnLines: { none: {} } } })
}

/**
 * A receipt line left to the item's own rule ("1 sticker for all", or the
 * item's usual pack): the stickers made for it are its rolls, one each, in
 * code order, numbered in its lot (10 Dec 2026). The line's package sizes are
 * written from them, so a correction shows them as its rolls. Called after
 * the stickers are made; never throws, as making stickers never does.
 */
export async function rollsFromStickers(grnId: string, userId: string | null): Promise<number> {
  try {
    return await prisma.$transaction(async (tx) => {
      const lines = await tx.gRNLine.findMany({
        where: { grnId, lotId: { not: null }, rolls: { none: {} } },
        select: { id: true, lotId: true },
        orderBy: { id: 'asc' },
      })
      let made = 0
      for (const line of lines) {
        const packs = await tx.stockPackage.findMany({
          where: { grnLineId: line.id, parentId: null, status: { not: 'VOID' }, mergedFrom: { none: {} } },
          select: { id: true, initialQty: true, packType: true },
          orderBy: { code: 'asc' },
        })
        if (!packs.length) continue
        const lot = await tx.lot.findUniqueOrThrow({ where: { id: line.lotId! } })
        let next = lot.nextRollNo
        const numbered = packs.map((pk, i) => ({ packageId: pk.id, rollNo: next++, qty: round3(Number(pk.initialQty)), sortOrder: i }))
        const rolls = await tx.gRNRoll.createManyAndReturn({
          data: numbered.map((n) => ({ lineId: line.id, rollNo: n.rollNo, rollKey: rollKeyOf(lot.lotNumber, n.rollNo), qty: n.qty, sortOrder: n.sortOrder })),
          select: { id: true, rollNo: true },
        })
        const idOf = new Map(rolls.map((r) => [r.rollNo, r.id]))
        await linkPackages(tx, numbered.map((n) => ({ packageId: n.packageId, rollId: idOf.get(n.rollNo)! })))
        made += rolls.length
        await tx.gRNLine.update({
          where: { id: line.id },
          data: { packQtys: packs.map((p) => round3(Number(p.initialQty))), packType: packs[0].packType },
        })
        const rollCount = await tx.gRNRoll.count({ where: { line: { lotId: lot.id } } })
        await tx.lot.update({ where: { id: lot.id }, data: { nextRollNo: next, rollCount } })
      }
      return made
    })
  } catch (err) {
    logger.warn(`Rolls were not made from the stickers of GRN ${grnId}: ${err instanceof Error ? err.message : String(err)}`)
    return 0
  }
}

/**
 * Rolls that have been used in the store, each with why: a sticker issued
 * from, split, merged or moved to another store. Such a roll can no longer
 * change size or be taken off a receipt (owner, 10 Dec 2026); its design,
 * shade lot and note still can, in Roll details.
 */
export async function usedRolls(tx: Db, rollIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!rollIds.length) return out
  const rolls = await tx.gRNRoll.findMany({
    where: { id: { in: rollIds } },
    select: {
      id: true,
      line: { select: { warehouseId: true } },
      packages: {
        where: { status: { not: 'VOID' } },
        select: { status: true, qty: true, initialQty: true, warehouseId: true, warehouse: { select: { name: true } }, _count: { select: { children: true } } },
      },
    },
  })
  for (const r of rolls) {
    for (const p of r.packages) {
      const why =
        p.status === 'SPLIT' || p._count.children > 0
          ? 'split'
          : p.status === 'MERGED'
            ? 'merged'
            : p.status !== 'IN_STOCK' || Math.abs(Number(p.qty) - Number(p.initialQty)) > 0.0005
              ? 'issued from'
              : p.warehouseId !== r.line.warehouseId
                ? `moved to ${p.warehouse.name}`
                : null
      if (why) {
        out.set(r.id, why)
        break
      }
    }
  }
  return out
}

/** Refuses a correction that would resize or take off a roll already used in the store. */
export async function assertRollsUnused(tx: Db, rollIds: string[]): Promise<void> {
  const used = await usedRolls(tx, rollIds)
  if (!used.size) return
  const [id, why] = [...used][0]
  const roll = await tx.gRNRoll.findUnique({ where: { id }, select: { rollNo: true } })
  throw new AppError(
    `Roll ${roll?.rollNo ?? ''} has been ${why}, so its size can't change and it can't be removed. Change its design, shade lot or note in Roll details.`,
    400,
    'ROLL_USED',
  )
}

/**
 * Takes the stickers off rolls changed on a correction (a new size, or taken
 * off), so each gets a new one or none. Only stickers still whole on the rack:
 * a used roll is refused before this (assertRollsUnused).
 */
export async function withdrawRollStickers(tx: Db, grn: { id: string; grnNumber: string }, rollIds: string[], userId: string | null): Promise<number> {
  if (!rollIds.length) return 0
  const list = await tx.stockPackage.findMany({
    where: { grnRollId: { in: rollIds }, status: 'IN_STOCK' },
    select: { id: true, qty: true, warehouseId: true },
  })
  for (const p of list) {
    await tx.stockPackage.update({ where: { id: p.id }, data: { status: 'VOID', qty: 0 } })
    await tx.stockPackageMove.create({
      data: {
        packageId: p.id,
        type: 'VOIDED',
        qty: -Number(p.qty),
        balanceAfter: 0,
        warehouseId: p.warehouseId,
        referenceType: 'GRN',
        referenceId: grn.id,
        referenceNumber: grn.grnNumber,
        notes: `${grn.grnNumber} corrected: roll changed, sticker made again`,
        createdById: userId,
      },
    })
  }
  return list.length
}

/**
 * "Change stickers" on every sticker of a receipt line with rolls: the old
 * rolls go (their numbers are not given again) and each new sticker is a new
 * roll, numbered next in the lot. Its details can be filled in Roll details.
 */
export async function replaceRollsAfterRestick(tx: Db, grnLineId: string, newPackageIds: string[]): Promise<void> {
  const line = await tx.gRNLine.findUnique({ where: { id: grnLineId }, select: { id: true, lotId: true } })
  if (!line?.lotId) return
  const old = await tx.gRNRoll.findMany({
    where: { lineId: line.id },
    select: { id: true, packages: { where: { status: { not: 'VOID' } }, select: { id: true } } },
  })
  // The old rolls whose stickers have all come off.
  const gone = old.filter((r) => r.packages.length === 0)
  if (gone.length) await tx.gRNRoll.deleteMany({ where: { id: { in: gone.map((r) => r.id) } } })
  const lot = await tx.lot.findUniqueOrThrow({ where: { id: line.lotId } })
  const packs = await tx.stockPackage.findMany({ where: { id: { in: newPackageIds } }, select: { id: true, initialQty: true }, orderBy: { code: 'asc' } })
  let next = lot.nextRollNo
  const kept = await tx.gRNRoll.count({ where: { lineId: line.id } })
  const numbered = packs.map((pk, i) => ({ packageId: pk.id, rollNo: next++, qty: round3(Number(pk.initialQty)), sortOrder: kept + i }))
  const rolls = await tx.gRNRoll.createManyAndReturn({
    data: numbered.map((n) => ({ lineId: line.id, rollNo: n.rollNo, rollKey: rollKeyOf(lot.lotNumber, n.rollNo), qty: n.qty, sortOrder: n.sortOrder })),
    select: { id: true, rollNo: true },
  })
  const idOf = new Map(rolls.map((r) => [r.rollNo, r.id]))
  await linkPackages(tx, numbered.map((n) => ({ packageId: n.packageId, rollId: idOf.get(n.rollNo)! })))
  const rollCount = await tx.gRNRoll.count({ where: { line: { lotId: lot.id } } })
  await tx.lot.update({ where: { id: lot.id }, data: { nextRollNo: next, rollCount } })
}

type Details = { designNo: string | null; shadeLot: string | null; note: string | null }

/**
 * Roll details (owner, 10 Dec 2026): a receipt's rolls' design no., shade lot
 * and note, changed at any time — after QC, after issue — without touching a
 * quantity, stock, a bill or the QC. Each changed roll's live stickers take its
 * new details as their note. Refused on a cancelled receipt, and for a roll of
 * another receipt.
 */
export async function saveRollDetails(
  tx: Db,
  grnId: string,
  rolls: Array<{ id: string; designNo?: string | null; shadeLot?: string | null; note?: string | null }>,
): Promise<{ grnNumber: string; changed: Array<{ id: string; rollNo: number; rollKey: string; before: Details; after: Details }> }> {
  const grn = await tx.gRN.findUnique({ where: { id: grnId }, select: { id: true, grnNumber: true, status: true } })
  if (!grn) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')
  if (grn.status === 'CANCELLED') throw new AppError(`${grn.grnNumber} is cancelled: its rolls are no longer in stock.`, 409, 'GRN_CANCELLED')
  const saved = await tx.gRNRoll.findMany({
    where: { id: { in: rolls.map((r) => r.id) } },
    select: { id: true, rollNo: true, rollKey: true, designNo: true, shadeLot: true, note: true, line: { select: { grnId: true } } },
  })
  if (saved.length !== new Set(rolls.map((r) => r.id)).size || saved.some((r) => r.line.grnId !== grnId)) {
    throw new AppError('One of those rolls is not on this receipt. Reopen it and try again.', 400, 'ROLL_NOT_ON_RECEIPT')
  }
  const changed: Array<{ id: string; rollNo: number; rollKey: string; before: Details; after: Details }> = []
  for (const r of rolls) {
    const was = saved.find((x) => x.id === r.id)!
    const before: Details = { designNo: was.designNo, shadeLot: was.shadeLot, note: was.note }
    const after: Details = {
      designNo: r.designNo === undefined ? was.designNo : clean(r.designNo),
      shadeLot: r.shadeLot === undefined ? was.shadeLot : clean(r.shadeLot),
      note: r.note === undefined ? was.note : clean(r.note),
    }
    if (before.designNo === after.designNo && before.shadeLot === after.shadeLot && before.note === after.note) continue
    changed.push({ id: r.id, rollNo: was.rollNo, rollKey: was.rollKey, before, after })
  }
  // In two statements however many rolls changed (a far database: see saveGrnRolls).
  const rows = changed.map((c) => ({ id: c.id, ...c.after }))
  await writeRollDetails(tx, rows)
  await refreshRollNotes(tx, rows)
  return { grnNumber: grn.grnNumber, changed }
}

/** "Roll 2: shade 4471 → 4475; design — → D-14", for the history. */
export function rollChangesInWords(changes: Array<{ rollNo: number; before: Details; after: Details }>): string {
  const word: Record<keyof Details, string> = { designNo: 'design', shadeLot: 'shade', note: 'note' }
  return changes
    .map((c) => {
      const parts = (Object.keys(word) as Array<keyof Details>)
        .filter((k) => (c.before[k] ?? null) !== (c.after[k] ?? null))
        .map((k) => `${word[k]} ${c.before[k] || '—'} → ${c.after[k] || '—'}`)
      return `Roll ${c.rollNo}: ${parts.join(', ')}`
    })
    .join('; ')
}

/**
 * A line's rolls by shade lot, for the GRN print and the receipt history:
 * "Shade 4471: 2 rolls, 200 mtr". Rolls without a shade lot come last, together.
 */
export function shadeLotTotals(rolls: Array<{ qty: number; shadeLot: string | null }>): Array<{ shadeLot: string | null; rolls: number; qty: number }> {
  const by = new Map<string | null, { shadeLot: string | null; rolls: number; qty: number }>()
  for (const r of rolls) {
    const key = r.shadeLot?.trim() || null
    const t = by.get(key) ?? { shadeLot: key, rolls: 0, qty: 0 }
    t.rolls++
    t.qty = round3(t.qty + Number(r.qty))
    by.set(key, t)
  }
  return [...by.values()].sort((a, b) => (a.shadeLot === null ? 1 : b.shadeLot === null ? -1 : 0))
}

/** A line's rolls as the print and the history show them, with their shade-lot totals. */
export function rollsForPrint(rolls: Array<{ rollNo: number; qty: Prisma.Decimal | number; designNo: string | null; shadeLot: string | null; note: string | null }>) {
  const list = rolls.map((r) => ({ rollNo: r.rollNo, qty: Number(r.qty), designNo: r.designNo, shadeLot: r.shadeLot, note: r.note }))
  return { rolls: list, shades: list.some((r) => r.shadeLot) ? shadeLotTotals(list) : [] }
}

type RollRow = { id: string; lineId: string; rollNo: number; rollKey: string; qty: number; designNo: string | null; shadeLot: string | null; note: string | null; sortOrder: number }
export type RollDetailsRow = { id: string; designNo: string | null; shadeLot: string | null; note: string | null }

/** Rolls rewritten in one statement. */
async function writeRolls(tx: Db, rows: RollRow[]): Promise<void> {
  if (!rows.length) return
  const values = Prisma.join(
    rows.map((r) => Prisma.sql`(${r.id}, ${r.lineId}, ${r.rollNo}::int, ${r.rollKey}, ${r.qty}::numeric, ${r.designNo}::text, ${r.shadeLot}::text, ${r.note}::text, ${r.sortOrder}::int)`),
  )
  await tx.$executeRaw`
    UPDATE ld_erp.grn_rolls AS g
       SET "lineId" = v.line_id, "rollNo" = v.roll_no, "rollKey" = v.roll_key, qty = v.qty,
           "designNo" = v.design_no, "shadeLot" = v.shade_lot, note = v.note, "sortOrder" = v.sort_order, "updatedAt" = now()
      FROM (VALUES ${values}) AS v(id, line_id, roll_no, roll_key, qty, design_no, shade_lot, note, sort_order)
     WHERE g.id = v.id`
}

/** Rolls' design no., shade lot and note rewritten in one statement. */
async function writeRollDetails(tx: Db, rows: RollDetailsRow[]): Promise<void> {
  if (!rows.length) return
  const values = Prisma.join(rows.map((r) => Prisma.sql`(${r.id}, ${r.designNo}::text, ${r.shadeLot}::text, ${r.note}::text)`))
  await tx.$executeRaw`
    UPDATE ld_erp.grn_rolls AS g
       SET "designNo" = v.design_no, "shadeLot" = v.shade_lot, note = v.note, "updatedAt" = now()
      FROM (VALUES ${values}) AS v(id, design_no, shade_lot, note)
     WHERE g.id = v.id`
}

/**
 * The live stickers of rolls whose details changed take them as their note,
 * in one statement. Only those rolls: a correction of something else leaves
 * every sticker's note — one typed on it, a split's — as it is.
 */
export async function refreshRollNotes(tx: Db, rows: RollDetailsRow[]): Promise<void> {
  if (!rows.length) return
  const values = Prisma.join(rows.map((r) => Prisma.sql`(${r.id}, ${rollNote(r)}::text)`))
  await tx.$executeRaw`
    UPDATE ld_erp.stock_packages AS p
       SET notes = v.notes
      FROM (VALUES ${values}) AS v(roll_id, notes)
     WHERE p."grnRollId" = v.roll_id AND p.status <> 'VOID'`
}

/** Stickers linked to their rolls in one statement. */
async function linkPackages(tx: Db, pairs: Array<{ packageId: string; rollId: string }>): Promise<void> {
  if (!pairs.length) return
  const values = Prisma.join(pairs.map((x) => Prisma.sql`(${x.packageId}, ${x.rollId})`))
  await tx.$executeRaw`
    UPDATE ld_erp.stock_packages AS p
       SET "grnRollId" = v.roll_id
      FROM (VALUES ${values}) AS v(package_id, roll_id)
     WHERE p.id = v.package_id`
}

/**
 * Lines given rolls for the first time on a correction whose packages were
 * not remade (an older receipt with only a package note changed): its live
 * stickers are its rolls, in code order, when they match them one for one in
 * size. Otherwise the stickers are remade and linked as they are made.
 */
export async function linkStickersToRolls(tx: Db, lineIds: string[]): Promise<void> {
  for (const lineId of lineIds) {
    const [rolls, packs] = await Promise.all([
      tx.gRNRoll.findMany({ where: { lineId }, select: { id: true, qty: true }, orderBy: { sortOrder: 'asc' } }),
      tx.stockPackage.findMany({
        where: { grnLineId: lineId, parentId: null, status: { not: 'VOID' }, mergedFrom: { none: {} } },
        select: { id: true, initialQty: true, grnRollId: true },
        orderBy: { code: 'asc' },
      }),
    ])
    if (!rolls.length || packs.length !== rolls.length || packs.some((p) => p.grnRollId)) continue
    if (packs.some((p, i) => Math.abs(Number(p.initialQty) - Number(rolls[i].qty)) > 0.0005)) continue
    await linkPackages(tx, packs.map((p, i) => ({ packageId: p.id, rollId: rolls[i].id })))
  }
}

/**
 * A roll's place in its lot for a sticker or a screen: "Roll 2 of 3" while the
 * lot's rolls are numbered 1..M; once a number has been retired (a roll taken
 * off, stickers changed) "Roll 6 · 5 in lot", never "Roll 6 of 5".
 */
export function rollPlace(rollNo: number, lot: { rollCount: number; nextRollNo: number } | null) {
  if (!lot) return { no: rollNo, of: null as number | null, inLot: null as number | null }
  return { no: rollNo, of: lot.nextRollNo - 1 === lot.rollCount ? lot.rollCount : null, inLot: lot.rollCount }
}
