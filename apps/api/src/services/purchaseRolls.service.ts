import type { Prisma } from '@prisma/client'
import { rollKeyOf } from '../lib/lotNumber'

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
): Promise<{ added: string[]; removed: string[]; resized: string[] }> {
  const added: string[] = []
  const removed: string[] = []
  const resized: string[] = []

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
        if (keep) {
          const was = byNo.get(sent)!
          await tx.gRNRoll.update({ where: { id: was.id }, data })
          if (Math.abs(Number(was.qty) - data.qty) > 0.0005) resized.push(was.id)
        } else {
          added.push((await tx.gRNRoll.create({ data, select: { id: true } })).id)
        }
      }
    }

    const gone = existing.filter((r) => !used.has(r.rollNo))
    if (gone.length) {
      await tx.gRNRoll.deleteMany({ where: { id: { in: gone.map((r) => r.id) } } })
      removed.push(...gone.map((r) => r.id))
    }
    await tx.gRNLine.updateMany({ where: { id: { in: writing.map((l) => l.lineId) } }, data: { lotId: lot.id } })
    const rollCount = await tx.gRNRoll.count({ where: { lineId: { in: group.map((l) => l.lineId) } } })
    await tx.lot.update({ where: { id: lot.id }, data: { qty, rollCount, nextRollNo: next } })
  }

  return { added, removed, resized }
}

/** Takes away the lot records no receipt line points to any more (a receipt deleted, a line taken off). */
export async function dropLooseGrnLots(tx: Db, lotIds: string[]): Promise<void> {
  const ids = [...new Set(lotIds.filter(Boolean))]
  if (!ids.length) return
  await tx.lot.deleteMany({ where: { id: { in: ids }, sourceType: 'GRN', grnLines: { none: {} }, customerGrnLines: { none: {} } } })
}
