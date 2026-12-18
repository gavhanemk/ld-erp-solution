import { prisma, Prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { rollPlace } from './purchaseRolls.service'
import { packTypeOfUnit } from './package.service'

/**
 * Roll details for Job Work In (18 Dec 2026, the owner: "with notes"): a
 * customer's receipt's rolls, each with its key, the customer's own barcode,
 * metres, design, lot, and a note changed at any time — as purchase rolls
 * have (purchaseRolls.service). Only the note changes here: what came in is a
 * correction of the receipt.
 *
 * A roll's sticker is found by the barcode it was made with: the customer's
 * own where the roll had one, else the roll's key (stickers.service
 * withCustomerRolls). A line whose rolls could not be told apart (part of it
 * rejected, or a roll without its metres) has no sticker per roll, so none of
 * its stickers is matched to a roll — rightly.
 */

type Db = Prisma.TransactionClient
type Details = { note: string | null }

const clean = (v: string | null | undefined) => v?.trim() || null

/** The sticker's note for a roll: what receiving gave it (design, lot, the key when not its barcode), then the roll's own note. */
export function customerRollStickerNote(
  r: { designNo: string | null; lotNo: string | null; rollKey: string | null; note: string | null },
  packageBarcode: string | null,
): string | null {
  return (
    [r.designNo && `Design ${r.designNo}`, r.lotNo && `Lot ${r.lotNo}`, r.rollKey && packageBarcode !== r.rollKey && `Key ${r.rollKey}`, clean(r.note)]
      .filter(Boolean)
      .join(' · ') || null
  )
}

/** The Job Work In roll a sticker is, if it is one: "Roll 2 of 3" on the sticker page, and its receipt for Roll details. */
export async function customerRollOfPackage(pkg: { sourceType: string; sourceId: string | null; barcode: string | null }) {
  if (pkg.sourceType !== 'CUSTOMER_GRN' || !pkg.sourceId || !pkg.barcode) return null
  const roll = await prisma.customerGRNRoll.findFirst({
    where: { line: { grnId: pkg.sourceId }, OR: [{ barcode: pkg.barcode }, { rollKey: pkg.barcode }] },
    select: { id: true, rollNo: true, rollKey: true, line: { select: { grnId: true, lot: { select: { rollCount: true, nextRollNo: true } } } } },
  })
  if (!roll || roll.rollNo == null) return null
  const place = rollPlace(roll.rollNo, roll.line.lot)
  return {
    id: roll.id,
    kind: 'CUSTOMER' as const,
    grnId: roll.line.grnId,
    rollNo: roll.rollNo,
    rollKey: roll.rollKey ?? '',
    of: place?.of ?? null,
    inLot: place?.inLot ?? null,
  }
}

/** A customer's receipt and its rolls, item by item, for Roll details. */
export async function customerRollsOf(grnId: string) {
  const grn = await prisma.customerGRN.findUnique({
    where: { id: grnId },
    select: {
      grnNumber: true,
      status: true,
      receiptDate: true,
      challanNumber: true,
      customer: { select: { name: true } },
      so: { select: { soNumber: true } },
      warehouse: { select: { name: true } },
      lines: {
        where: { rolls: { some: {} } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          batchNumber: true,
          packUom: { select: { name: true } },
          lot: { select: { lotNumber: true } },
          item: { select: { code: true, name: true, uom: { select: { symbol: true } } } },
          rolls: {
            orderBy: { sortOrder: 'asc' },
            select: { id: true, rollNo: true, rollKey: true, barcode: true, meters: true, designNo: true, lotNo: true, note: true },
          },
        },
      },
    },
  })
  if (!grn) throw new AppError('That customer receipt does not exist', 404, 'NOT_FOUND')
  return {
    kind: 'CUSTOMER' as const,
    grnNumber: grn.grnNumber,
    status: grn.status,
    grnDate: grn.receiptDate,
    challanNo: grn.challanNumber,
    customer: grn.customer.name,
    soNumber: grn.so?.soNumber ?? null,
    lines: grn.lines.map((l) => ({
      lineId: l.id,
      item: { code: l.item.code, name: l.item.name, uom: l.item.uom?.symbol ?? '' },
      store: grn.warehouse.name,
      lot: l.lot?.lotNumber ?? l.batchNumber,
      // What its packages are, by the rule its stickers were made with: the unit it came packed in, else rolls.
      packType: l.packUom ? packTypeOfUnit(l.packUom.name) : 'ROLL',
      rolls: l.rolls.map((r, i) => ({
        id: r.id,
        rollNo: r.rollNo ?? i + 1,
        rollKey: r.rollKey ?? '',
        qty: r.meters == null ? 0 : Number(r.meters),
        note: r.note,
        barcode: r.barcode,
        designNo: r.designNo,
        lotNo: r.lotNo,
      })),
    })),
  }
}

/**
 * The notes on a customer's receipt's rolls, changed at any time — after QC,
 * after issue — without touching a quantity, stock or the QC. Each changed
 * roll's live sticker takes the new note after what receiving gave it.
 * Refused on a cancelled receipt, and for a roll of another receipt.
 */
export async function saveCustomerRollDetails(
  tx: Db,
  grnId: string,
  rolls: Array<{ id: string; note?: string | null }>,
): Promise<{ grnNumber: string; changed: Array<{ id: string; rollNo: number | null; rollKey: string | null; before: Details; after: Details }> }> {
  const grn = await tx.customerGRN.findUnique({ where: { id: grnId }, select: { id: true, grnNumber: true, status: true } })
  if (!grn) throw new AppError('That customer receipt does not exist', 404, 'NOT_FOUND')
  if (grn.status === 'CANCELLED') throw new AppError(`${grn.grnNumber} is cancelled: its rolls are no longer in stock.`, 409, 'GRN_CANCELLED')
  const saved = await tx.customerGRNRoll.findMany({
    where: { id: { in: rolls.map((r) => r.id) } },
    select: { id: true, rollNo: true, rollKey: true, barcode: true, designNo: true, lotNo: true, note: true, line: { select: { grnId: true } } },
  })
  if (saved.length !== new Set(rolls.map((r) => r.id)).size || saved.some((r) => r.line.grnId !== grnId)) {
    throw new AppError('One of those rolls is not on this receipt. Reopen it and try again.', 400, 'ROLL_NOT_ON_RECEIPT')
  }
  const changed: Array<{ id: string; rollNo: number | null; rollKey: string | null; before: Details; after: Details }> = []
  for (const r of rolls) {
    const was = saved.find((x) => x.id === r.id)!
    const before: Details = { note: was.note }
    const after: Details = { note: r.note === undefined ? was.note : clean(r.note) }
    if (before.note === after.note) continue
    changed.push({ id: r.id, rollNo: was.rollNo, rollKey: was.rollKey, before, after })
  }
  for (const c of changed) {
    await tx.customerGRNRoll.update({ where: { id: c.id }, data: { note: c.after.note } })
    // Its live sticker: the one made with the roll's barcode, or its key.
    const roll = saved.find((x) => x.id === c.id)!
    const marks = [roll.barcode, roll.rollKey].filter((b): b is string => !!b)
    if (!marks.length) continue
    const stickers = await tx.stockPackage.findMany({
      where: { sourceType: 'CUSTOMER_GRN', sourceId: grnId, barcode: { in: marks }, status: { not: 'VOID' } },
      select: { id: true, barcode: true },
    })
    for (const s of stickers) {
      await tx.stockPackage.update({ where: { id: s.id }, data: { notes: customerRollStickerNote({ ...roll, note: c.after.note }, s.barcode) } })
    }
  }
  return { grnNumber: grn.grnNumber, changed }
}
