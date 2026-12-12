/**
 * Fills trace_links from what is already on file (docs/16 §3.3), by the same
 * rules the code now follows when it makes a sticker, a bundle or a tag:
 *
 *   inward document → package     packages labelled on a GRN, CGRN, stock in, opening stock, job-work return, floor return
 *   package → package             splits (parentId) and merges (mergedIntoId)
 *   package → document            stock issued out of a sticker on a numbered document
 *   lay → bundle                  bundles made at cutting (a cancelled lay's links are kept, marked undone)
 *   bundle → bundle               bundle splits made before 12 Nov 2026
 *   bundle → garment              tags made from a bundle
 *   garment / carton → challan    pieces and cartons that left on a dispatched challan
 *
 * Prints what it would write, by kind, and writes only with --apply. Running it
 * again writes nothing new: a link already there is left as it is. From
 * apps/api, with the database in DATABASE_URL:
 *
 *   npx tsx ../../tools/backfill-trace-links.ts            # dry run
 *   npx tsx ../../tools/backfill-trace-links.ts --apply    # write
 *
 * The address is never printed.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '../packages/database/src/index'
import { DOCUMENT_SOURCE_EVENT, writeLinks, type LinkInput } from '../apps/api/src/services/sticker/traceLinks.service'

type Row = Record<string, unknown>
const num = (v: unknown) => Number(v ?? 0)
const str = (v: unknown) => String(v ?? '')

/**
 * The links the records on file call for. `db` is the database to read: the
 * whole of it by default, or a transaction, which also sees what it has made
 * itself (the check tool's own chain, rolled back).
 */
export async function plannedLinks(db: Pick<Prisma.TransactionClient, '$queryRawUnsafe'> = prisma): Promise<Array<LinkInput & { reversedAt?: Date | null }>> {
  const out: Array<LinkInput & { reversedAt?: Date | null }> = []
  const docTypes = Object.keys(DOCUMENT_SOURCE_EVENT)

  // Inward document → package: stickers born on a document, not cut from or merged out of another.
  const born = await db.$queryRawUnsafe<Row[]>(
    `SELECT p.id, p.code, p."sourceType", p."sourceRef", p."initialQty", u.symbol
       FROM ld_erp.stock_packages p
       JOIN ld_erp.items i ON i.id = p."itemId" JOIN ld_erp.uom u ON u.id = i."uomId"
      WHERE p."parentId" IS NULL AND p."sourceRef" IS NOT NULL AND p."sourceRef" <> ''
        AND p."sourceType" = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM ld_erp.stock_packages m WHERE m."mergedIntoId" = p.id)`,
    docTypes,
  )
  for (const r of born) {
    out.push({ parentKind: 'DOCUMENT', parentCode: str(r.sourceRef), childKind: 'PACKAGE', childCode: str(r.code), qty: num(r.initialQty), uom: str(r.symbol), eventType: DOCUMENT_SOURCE_EVENT[str(r.sourceType)], eventId: str(r.id) })
  }

  // Package → package: a piece cut from a sticker.
  const pieces = await db.$queryRawUnsafe<Row[]>(
    `SELECT c.id, c.code, c."initialQty", p.code AS "parentCode", u.symbol
       FROM ld_erp.stock_packages c JOIN ld_erp.stock_packages p ON p.id = c."parentId"
       JOIN ld_erp.items i ON i.id = c."itemId" JOIN ld_erp.uom u ON u.id = i."uomId"`,
  )
  for (const r of pieces) {
    out.push({ parentKind: 'PACKAGE', parentCode: str(r.parentCode), childKind: 'PACKAGE', childCode: str(r.code), qty: num(r.initialQty), uom: str(r.symbol), eventType: 'SPLIT', eventId: str(r.id) })
  }

  // Package → package: stickers put together, each with what it held when it went in.
  const merged = await db.$queryRawUnsafe<Row[]>(
    `SELECT p.id, p.code, m.code AS "intoCode", u.symbol,
            COALESCE((SELECT ABS(mv.qty) FROM ld_erp.stock_package_moves mv WHERE mv."packageId" = p.id AND mv.type = 'MERGED_INTO' ORDER BY mv."createdAt" DESC LIMIT 1), p."initialQty") AS qty
       FROM ld_erp.stock_packages p JOIN ld_erp.stock_packages m ON m.id = p."mergedIntoId"
       JOIN ld_erp.items i ON i.id = p."itemId" JOIN ld_erp.uom u ON u.id = i."uomId"`,
  )
  for (const r of merged) {
    out.push({ parentKind: 'PACKAGE', parentCode: str(r.code), childKind: 'PACKAGE', childCode: str(r.intoCode), qty: num(r.qty), uom: str(r.symbol), eventType: 'MERGE', eventId: str(r.id) })
  }

  // Package → document: stock issued out of a sticker on a numbered document.
  const issued = await db.$queryRawUnsafe<Row[]>(
    `SELECT mv.id, ABS(mv.qty) AS qty, mv."referenceNumber", p.code, u.symbol
       FROM ld_erp.stock_package_moves mv JOIN ld_erp.stock_packages p ON p.id = mv."packageId"
       JOIN ld_erp.items i ON i.id = p."itemId" JOIN ld_erp.uom u ON u.id = i."uomId"
      WHERE mv.type = 'ISSUED' AND mv."referenceNumber" IS NOT NULL AND mv."referenceNumber" <> ''
        -- Part of a roll issued to the floor as a sticker of its own (docs/16 R3): that sticker carries the link.
        AND NOT EXISTS (SELECT 1 FROM ld_erp.package_handovers h
                         WHERE h."packageId" = mv."relatedPackageId" AND h."referenceType" = 'MATERIAL_REQUISITION' AND h."referenceId" = mv."referenceId")`,
  )
  for (const r of issued) {
    out.push({ parentKind: 'PACKAGE', parentCode: str(r.code), childKind: 'DOCUMENT', childCode: str(r.referenceNumber), qty: num(r.qty), uom: str(r.symbol), eventType: 'ISSUE', eventId: str(r.id) })
  }

  // Package → requisition: a roll issued to the floor and kept tracked (docs/16 R2), by its hand-over.
  const toFloor = await db.$queryRawUnsafe<Row[]>(
    `SELECT h.id, h."sentQty" AS qty, h."referenceNumber", p.code, u.symbol
       FROM ld_erp.package_handovers h JOIN ld_erp.stock_packages p ON p.id = h."packageId"
       JOIN ld_erp.items i ON i.id = p."itemId" JOIN ld_erp.uom u ON u.id = i."uomId"
      WHERE h."referenceType" = 'MATERIAL_REQUISITION' AND h."referenceNumber" IS NOT NULL`,
  )
  for (const r of toFloor) {
    out.push({ parentKind: 'PACKAGE', parentCode: str(r.code), childKind: 'DOCUMENT', childCode: str(r.referenceNumber), qty: num(r.qty), uom: str(r.symbol), eventType: 'ISSUE', eventId: str(r.id) })
  }

  // Roll → lay (metres used) and roll → bundle (plies), on lays recorded roll by roll (docs/16 R14). Undone with the lay.
  const layRolls = await db.$queryRawUnsafe<Row[]>(
    `SELECT r.id, r."usedQty" AS qty, p.code, c."cutOrderNumber", c.status, c."updatedAt", u.symbol
       FROM ld_erp.cutting_lay_rolls r JOIN ld_erp.stock_packages p ON p.id = r."packageId" JOIN ld_erp.cutting_orders c ON c.id = r."cuttingOrderId"
       JOIN ld_erp.items i ON i.id = p."itemId" JOIN ld_erp.uom u ON u.id = i."uomId"`,
  )
  for (const r of layRolls) {
    out.push({
      parentKind: 'PACKAGE', parentCode: str(r.code), childKind: 'LAY', childCode: str(r.cutOrderNumber), qty: num(r.qty), uom: str(r.symbol), eventType: 'LAY', eventId: str(r.id),
      reversedAt: str(r.status) === 'CANCELLED' ? (r.updatedAt as Date) : null,
    })
  }
  const plies = await db.$queryRawUnsafe<Row[]>(
    `SELECT b.id, b.code, p.code AS "rollCode", LEAST(b."plyTo", r."plyTo") - GREATEST(b."plyFrom", r."plyFrom") + 1 AS plies, c.status, c."updatedAt"
       FROM ld_erp.production_bundles b JOIN ld_erp.cutting_orders c ON c.id = b."cuttingOrderId"
       JOIN ld_erp.cutting_lay_rolls r ON r."cuttingOrderId" = c.id JOIN ld_erp.stock_packages p ON p.id = r."packageId"
      WHERE c."rollsRecorded" AND b."plyFrom" IS NOT NULL AND r."plyFrom" <= b."plyTo" AND r."plyTo" >= b."plyFrom"`,
  )
  for (const r of plies) {
    out.push({
      parentKind: 'PACKAGE', parentCode: str(r.rollCode), childKind: 'BUNDLE', childCode: str(r.code), qty: num(r.plies), uom: 'ply', eventType: 'PLY', eventId: str(r.id),
      reversedAt: str(r.status) === 'CANCELLED' ? (r.updatedAt as Date) : null,
    })
  }

  // Lay → bundle. A cancelled lay's bundles hold nothing: their links are written already undone.
  const bundles = await db.$queryRawUnsafe<Row[]>(
    `SELECT b.id, b.code, b.qty, c."cutOrderNumber", c.status, c."updatedAt"
       FROM ld_erp.production_bundles b JOIN ld_erp.cutting_orders c ON c.id = b."cuttingOrderId"
      WHERE b."parentId" IS NULL AND b."washLotId" IS NULL`,
  )
  for (const r of bundles) {
    out.push({
      parentKind: 'LAY', parentCode: str(r.cutOrderNumber), childKind: 'BUNDLE', childCode: str(r.code), qty: num(r.qty), uom: 'pcs', eventType: 'BUNDLE', eventId: str(r.id),
      reversedAt: str(r.status) === 'CANCELLED' ? (r.updatedAt as Date) : null,
    })
  }

  // Bundle → bundle: splits made before 12 Nov 2026 (size jumps), and a manager's split (docs/16 R24),
  // undone when the split that made it was.
  const splits = await db.$queryRawUnsafe<Row[]>(
    `SELECT c.id, c.code, c.qty, p.code AS "parentCode",
            (SELECT e."reversedAt" FROM ld_erp.wip_entries x JOIN ld_erp.wip_events e ON e.id = x."eventId"
              WHERE x."bundleId" = c.id AND x."eventType" = 'SPLIT' AND x.qty > 0 ORDER BY x."createdAt" LIMIT 1) AS "undoneAt"
       FROM ld_erp.production_bundles c JOIN ld_erp.production_bundles p ON p.id = c."parentId"`,
  )
  for (const r of splits) {
    out.push({ parentKind: 'BUNDLE', parentCode: str(r.parentCode), childKind: 'BUNDLE', childCode: str(r.code), qty: num(r.qty), uom: 'pcs', eventType: 'BUNDLE_SPLIT', eventId: str(r.id), reversedAt: (r.undoneAt as Date | null) ?? null })
  }

  // Wash lot → bundle: bundles made out of a lot when the washer mixed them (docs/16 §4.0), with the
  // pieces the re-bundling put in each; undone when it was. A bundle's links into a lot are the lot's
  // own record of what went into it, and have no other source.
  const regrouped = await db.$queryRawUnsafe<Row[]>(
    `SELECT b.code, l.code AS "lotCode", x."eventId", SUM(x.qty)::int AS qty, e."reversedAt"
       FROM ld_erp.production_bundles b
       JOIN ld_erp.wash_lots l ON l.id = b."washLotId"
       JOIN ld_erp.wip_entries x ON x."bundleId" = b.id AND x."eventType" = 'REGROUP' AND x.qty > 0
       JOIN ld_erp.wip_events e ON e.id = x."eventId"
      GROUP BY b.code, l.code, x."eventId", e."reversedAt"`,
  )
  for (const r of regrouped) {
    out.push({ parentKind: 'WASH_LOT', parentCode: str(r.lotCode), childKind: 'BUNDLE', childCode: str(r.code), qty: num(r.qty), uom: 'pcs', eventType: 'REGROUP', eventId: str(r.eventId), reversedAt: (r.reversedAt as Date | null) ?? null })
  }

  // End-bit → bundle: a damaged panel recut from it (docs/16 §22, P12), with the fabric it used; undone when it was.
  const recuts = await prisma.$queryRawUnsafe<Row[]>(
    `SELECT p.code, m."referenceNumber", m."referenceId", -m.qty AS qty, COALESCE(u.symbol, 'm') AS symbol, e."reversedAt"
       FROM ld_erp.stock_package_moves m
       JOIN ld_erp.stock_packages p ON p.id = m."packageId"
       JOIN ld_erp.items i ON i.id = p."itemId"
       LEFT JOIN ld_erp.uom u ON u.id = i."uomId"
       JOIN ld_erp.wip_events e ON e.id = m."referenceId"
      WHERE m."referenceType" = 'RECUT' AND m.type = 'CONSUMED'`,
  )
  for (const r of recuts) {
    out.push({ parentKind: 'PACKAGE', parentCode: str(r.code), childKind: 'BUNDLE', childCode: str(r.referenceNumber), qty: num(r.qty), uom: str(r.symbol), eventType: 'RECUT', eventId: str(r.referenceId), reversedAt: (r.reversedAt as Date | null) ?? null })
  }

  // Bundle → garment.
  const tags = await db.$queryRawUnsafe<Row[]>(
    `SELECT g.id, g.code, b.code AS "bundleCode" FROM ld_erp.garments g JOIN ld_erp.production_bundles b ON b.id = g."bundleId"`,
  )
  for (const r of tags) {
    out.push({ parentKind: 'BUNDLE', parentCode: str(r.bundleCode), childKind: 'GARMENT', childCode: str(r.code), qty: 1, uom: 'pcs', eventType: 'TAG', eventId: str(r.id) })
  }

  // Garment and carton → the challan they left on: dispatched challans only, as the code writes them.
  const gone = await db.$queryRawUnsafe<Row[]>(
    `SELECT g.code, d.id AS "dcId", d."dcNumber"
       FROM ld_erp.garments g JOIN ld_erp.delivery_challans d ON d.id = g."dcId"
      WHERE g.status = 'DISPATCHED' AND d."dispatchedAt" IS NOT NULL AND d."cancelledAt" IS NULL`,
  )
  for (const r of gone) {
    out.push({ parentKind: 'GARMENT', parentCode: str(r.code), childKind: 'DOCUMENT', childCode: str(r.dcNumber), qty: 1, uom: 'pcs', eventType: 'DISPATCH', eventId: str(r.dcId) })
  }
  const cartons = await db.$queryRawUnsafe<Row[]>(
    `SELECT c.code, d.id AS "dcId", d."dcNumber", COALESCE((SELECT SUM(l.qty) FROM ld_erp.fg_carton_lines l WHERE l."cartonId" = c.id), 0) AS qty
       FROM ld_erp.fg_cartons c JOIN ld_erp.delivery_challans d ON d.id = c."dcId"
      WHERE c.status = 'DISPATCHED' AND d."dispatchedAt" IS NOT NULL`,
  )
  for (const r of cartons) {
    out.push({ parentKind: 'CARTON', parentCode: str(r.code), childKind: 'DOCUMENT', childCode: str(r.dcNumber), qty: num(r.qty), uom: 'pcs', eventType: 'DISPATCH', eventId: str(r.dcId) })
  }
  return out
}

async function main() {
  const apply = process.argv.includes('--apply')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  const planned = await plannedLinks()
  const have = new Set(
    (await prisma.traceLink.findMany({ select: { eventType: true, eventId: true, parentCode: true, childCode: true } })).map((l) => `${l.eventType}|${l.eventId}|${l.parentCode}|${l.childCode}`),
  )
  const missing = planned.filter((l) => !have.has(`${l.eventType}|${l.eventId}|${l.parentCode}|${l.childCode}`))
  const byKind = new Map<string, { planned: number; missing: number; undone: number }>()
  for (const l of planned) {
    const k = `${l.parentKind} → ${l.childKind} (${l.eventType})`
    const c = byKind.get(k) ?? { planned: 0, missing: 0, undone: 0 }
    c.planned++
    if (!have.has(`${l.eventType}|${l.eventId}|${l.parentCode}|${l.childCode}`)) c.missing++
    if (l.reversedAt) c.undone++
    byKind.set(k, c)
  }
  console.log(`${apply ? 'Writing' : 'Dry run on'} ${db}: ${planned.length} links from what is on file, ${missing.length} not written yet.`)
  for (const [k, c] of [...byKind].sort()) console.log(`  ${k.padEnd(42)} ${String(c.planned).padStart(7)}   to write ${String(c.missing).padStart(7)}${c.undone ? `   (${c.undone} undone)` : ''}`)
  if (!apply) {
    console.log('\nNothing written. Run with --apply to write them.')
    return
  }
  let written = 0
  for (let i = 0; i < missing.length; i += 1000) {
    const chunk = missing.slice(i, i + 1000)
    written += await prisma.$transaction(async (tx) => {
      const n = await writeLinks(tx, chunk)
      const undone = chunk.filter((l) => l.reversedAt)
      for (const l of undone) {
        await tx.traceLink.updateMany({ where: { eventType: l.eventType, eventId: l.eventId, parentCode: l.parentCode, childCode: l.childCode, reversedAt: null }, data: { reversedAt: l.reversedAt! } })
      }
      return n
    })
  }
  console.log(`\n${written} links written.`)
}

if (process.argv[1]?.includes('backfill-trace-links')) {
  main()
    .catch((e) => {
      console.error(String((e as Error).message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
