import { Prisma, type HolderKind, type PackType, type PackageMoveType, type StockOwnership } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { userCan, type AuthRequest } from '../middleware/auth'
import { balanceOf, lockedBalanceOf } from './stock.service'
import { DOCUMENT_SOURCE_EVENT, writeLinks, type LinkInput } from './sticker/traceLinks.service'
import { financialYearOf } from '../lib/docNumber'

/*
 * Labelled packages of stock: rolls, boxes, cartons with a QR sticker each.
 *
 * The stock ledger stays the record of how much of an item a store holds.
 * Packages say how that stock sits on the rack. The one rule that keeps the
 * two honest: the packages of an item in a store never add up to more than
 * the ledger holds there. What is not in a package is "loose".
 */

export const round3 = (n: number) => Math.round(n * 1000) / 1000

/** The shared count every new sticker's serial is given from (nextPackageCode). */
export const PACKAGE_DOC_TYPE = 'PACKAGE'

/**
 * ITEMCODE-FY-SERIAL (the owner, 17 Dec 2026): FAB-COT-004-2627-00001. The
 * item's own code says what a sticker is at a glance; the financial year and
 * a five-digit running number make it unique and never repeated — one shared
 * count for every item, resetting each year exactly as every other document
 * number does (lib/docNumber.ts). The item code is what makes the number
 * read, not what makes it unique, the same idea as a brand's prefix on a
 * shared count (lib/brandNumber.ts).
 *
 * Bumped with an atomic increment inside the caller's transaction, so two
 * rolls labelled at the same moment are never given the same serial — as
 * every other document number here. Not run through `checkedNumber`
 * (lib/docNumber.ts): that is the GST invoice-number length rule, and a
 * sticker is not a tax document.
 *
 * Stickers already out carry the old PK-0001 shape (four digits, short
 * enough to say aloud; six on one printed before that). They are never
 * renamed, and still scan exactly as they did — this only changes what a NEW
 * package is given. See codeCandidates.
 */
export async function nextPackageCode(tx: Prisma.TransactionClient, item: { code: string }, date: Date = new Date()): Promise<string> {
  const company = await tx.company.findFirst({ select: { id: true, fyStartMonth: true } })
  if (!company) throw new AppError('Company profile is not set up yet', 409, 'NO_COMPANY')
  const fy = financialYearOf(date, company.fyStartMonth ?? 4)
  // Opened by the first sticker of the year that needs it; a second at the same moment finds it made.
  await tx.numberSeries.createMany({
    data: [{ companyId: company.id, docType: PACKAGE_DOC_TYPE, financialYear: fy, prefix: '', separator: '-', padding: 5, lastNumber: 0 }],
    skipDuplicates: true,
  })
  const series = await tx.numberSeries.update({
    where: { companyId_docType_financialYear: { companyId: company.id, docType: PACKAGE_DOC_TYPE, financialYear: fy } },
    data: { lastNumber: { increment: 1 } },
    select: { lastNumber: true },
  })
  return `${item.code}-${fy}-${String(series.lastNumber).padStart(5, '0')}`
}

/**
 * The codes the next `count` packages of this item would be given, as a
 * preview while someone is still typing out a roll-wise or box-wise entry
 * (opening stock, the owner, 18 Dec 2026) — before anything is saved. Nothing
 * is taken: the shared count is only read, never opened or bumped, so a
 * package stickered elsewhere in between takes the number shown here, and
 * this one the next. Same shape as `nextPackageCode` (one shared count for
 * every item, item code only for how it reads), kept apart so looking does
 * not cost what saving does.
 */
export async function peekPackageCodes(tx: Prisma.TransactionClient, item: { code: string }, count: number, date: Date = new Date()): Promise<string[]> {
  if (!(count > 0)) return []
  const company = await tx.company.findFirst({ select: { id: true, fyStartMonth: true } })
  if (!company) return []
  const fy = financialYearOf(date, company.fyStartMonth ?? 4)
  const series = await tx.numberSeries.findUnique({
    where: { companyId_docType_financialYear: { companyId: company.id, docType: PACKAGE_DOC_TYPE, financialYear: fy } },
    select: { lastNumber: true },
  })
  const start = series?.lastNumber ?? 0
  return Array.from({ length: Math.min(count, 1000) }, (_, i) => `${item.code}-${fy}-${String(start + i + 1).padStart(5, '0')}`)
}

/**
 * The code at the end of a link a phone's camera hands over — a sticker link
 * (`…/s/<code>`, decoded) or any other web address (its last part). Text
 * that is not a link comes back as it was, slashes and all.
 */
export function linkTail(raw: string): string {
  let s = raw.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !s.startsWith('/s/')) return s
  s = s.split(/[?#]/)[0]
  const at = s.lastIndexOf('/s/')
  const tail = at >= 0 ? s.slice(at + 3) : (s.split('/').filter(Boolean).pop() ?? s)
  try {
    return decodeURIComponent(tail).trim()
  } catch {
    return tail.trim()
  }
}

/**
 * What a scanner or a person typed, as a package code.
 *
 * A handheld scanner types exactly what the sticker holds; a phone's own
 * camera app may hand over a link. Both are taken, and so is "pk 123" typed by
 * hand at the desk.
 *
 * Only a link is cut down to its last part (11 Dec 2026): a floor challan's
 * number has slashes of its own (CUT/2627-0001/01), and cut down it read as
 * "01", which is PK-0001.
 */
export function normaliseCode(raw: string): string {
  let s = linkTail(raw)
  s = s.toUpperCase().replace(/\s+/g, '')
  // "PK-0057", "pk57", or the bare number under the QR: "57".
  const digits = s.match(/^(?:PK-?)?(\d{1,9})$/)
  if (digits) return `PK-${String(Number(digits[1])).padStart(4, '0')}`
  return s
}

/**
 * The codes a scanned or typed sticker number can be on: PK-0123 now, or
 * PK-000123 on a sticker printed before codes were shortened. One number is
 * only ever one of the two — the count behind them never goes back.
 */
export function codeCandidates(raw: string): string[] {
  const code = normaliseCode(raw)
  const m = code.match(/^PK-(\d+)$/)
  if (!m) return [code]
  const n = String(Number(m[1]))
  return [...new Set([`PK-${n.padStart(4, '0')}`, `PK-${n.padStart(6, '0')}`])]
}

/**
 * The package a scanned or typed code is: its own sticker's code, short or
 * long, or the barcode it already carried when it came in.
 */
export function scannedWhere(raw: string): Prisma.StockPackageWhereInput {
  const typed = raw.trim()
  return { OR: [{ code: { in: codeCandidates(raw) } }, ...(typed ? [{ barcode: { equals: typed, mode: 'insensitive' as const } }] : [])] }
}

/**
 * scannedWhere, and a Job Work roll's key as well (5 Dec 2026). A roll that
 * came with the customer's own barcode keeps that barcode on its package, and
 * a package holds one barcode; so its key, JWLOT-2627-00001-01-03, is found
 * through the receipt's rolls. Either one scanned finds the roll.
 *
 * The key is cleaned as a sticker code is (normaliseCode): typed with spaces,
 * in small letters or inside a phone's link, it is the same key.
 */
export async function scanWhere(
  db: Pick<Prisma.TransactionClient, 'customerGRNRoll' | 'gRNRoll' | 'stockPackage'>,
  raw: string,
): Promise<Prisma.StockPackageWhereInput> {
  const where = scannedWhere(raw)
  const key = normaliseCode(raw)
  if (!key || /^PK-\d+$/.test(key)) return where
  const [rolls, ours] = await Promise.all([
    db.customerGRNRoll.findMany({
      where: { rollKey: { equals: key, mode: 'insensitive' } },
      select: { barcode: true, rollKey: true },
    }),
    // A purchase roll's key (10 Dec 2026): P015-G042-L001-01-03-26-27.
    db.gRNRoll.findMany({ where: { rollKey: { equals: key, mode: 'insensitive' } }, select: { id: true } }),
  ])
  const or = [...((where.OR as Prisma.StockPackageWhereInput[]) ?? [])]
  // The roll's package holds the customer's barcode when it came with one, else its key.
  const theirs = [...new Set(rolls.map((r) => r.barcode ?? r.rollKey).filter((b): b is string => !!b))]
  if (theirs.length) or.push({ barcode: { in: theirs } })
  if (ours.length) {
    // Its sticker, or after a split its pieces: one still in stock when there is one.
    const rollIds = ours.map((r) => r.id)
    const live = await db.stockPackage.findMany({ where: { grnRollId: { in: rollIds }, status: 'IN_STOCK' }, select: { id: true }, orderBy: { code: 'asc' } })
    or.push(live.length ? { id: { in: live.map((p) => p.id) } } : { grnRollId: { in: rollIds } })
  }
  return or.length > ((where.OR as unknown[]) ?? []).length ? { OR: or } : where
}

/**
 * A rack as typed or scanned, tidied so "b-3", "B 3" and "Rack B-3" are one
 * rack: capitals, single spaces, no leading "Rack". Blank is no rack.
 */
export function normaliseRack(raw: string | null | undefined): string | null {
  const s = (raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .replace(/^RACK[\s:.-]*/, '')
    .trim()
  if (!s) return null
  if (s.length > 20) throw new AppError('A rack name is at most 20 letters, like B-3 or SHELF 12.', 400, 'BAD_RACK')
  return s
}

/**
 * Puts a package on a rack, or takes it off one (null), and notes it in the
 * package's history. Nothing happens when it is already there.
 */
export async function setRack(
  tx: Prisma.TransactionClient,
  pkg: { id: string; rack: string | null; qty: Prisma.Decimal | number; warehouseId: string },
  rack: string | null,
  by: { userId: string | null; referenceType?: string | null; referenceId?: string | null; referenceNumber?: string | null },
) {
  if ((pkg.rack ?? null) === rack) return false
  await tx.stockPackage.update({ where: { id: pkg.id }, data: { rack } })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'RACKED',
    qty: 0,
    balanceAfter: Number(pkg.qty),
    warehouseId: pkg.warehouseId,
    notes: rack ? (pkg.rack ? `Rack ${pkg.rack} → ${rack}` : `Put on rack ${rack}`) : `Taken off rack ${pkg.rack}`,
    referenceType: by.referenceType ?? null,
    referenceId: by.referenceId ?? null,
    referenceNumber: by.referenceNumber ?? null,
    userId: by.userId,
  })
  return true
}

/** The racks in use in a store, for the rack box to offer. */
export async function racksIn(tx: Prisma.TransactionClient, warehouseId?: string | null) {
  const rows = await tx.stockPackage.groupBy({
    by: ['rack'],
    where: { status: 'IN_STOCK', rack: { not: null }, ...(warehouseId ? { warehouseId } : {}) },
    _count: true,
    orderBy: { rack: 'asc' },
  })
  return rows.map((r) => ({ rack: r.rack as string, packages: r._count }))
}

/** Held for the rest of the transaction, so two scans of one box cannot both take from it. */
export async function lockPackage(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM ld_erp.stock_packages WHERE id = ${id} FOR UPDATE`
  const pkg = await tx.stockPackage.findUnique({
    where: { id },
    include: { item: { select: { name: true, code: true, type: true, uom: { select: { symbol: true } } } }, warehouse: { select: { name: true } } },
  })
  if (!pkg) throw new AppError('That package does not exist', 404, 'NOT_FOUND')
  return pkg
}

/** What a package was labelled from: a GRN, stock already on the rack, a split, or another inward. */
export type PackageSource = 'GRN' | 'STOCK' | 'SPLIT' | 'STOCK_IN' | 'OPENING' | 'CUSTOMER_GRN' | 'JOB_WORK_RETURN' | 'MR_RETURN' | 'MERGE' | 'SUPPLIER_REPLACEMENT'

export interface StockSpot {
  itemId: string
  warehouseId: string
  ownership: StockOwnership
  ownerCustomerId: string | null
  /** One share only (a brand's, or null for central); left out, every share together. */
  brandId?: string | null
}

/**
 * Each share of an item's stock in a store, ledger against stickers: central
 * stock and each brand's earmark, usable and held together as the sticker
 * sync counts them. Stickers answer for their own share's metres only.
 */
export async function sharePositions(tx: Prisma.TransactionClient, spot: StockSpot) {
  const [ledger, packed] = await Promise.all([
    tx.$queryRaw<Array<{ brandId: string | null; qty: number }>>`
      SELECT "brandId", COALESCE(SUM("inQty" - "outQty"), 0)::float8 AS qty
      FROM ld_erp.stock_ledger
      WHERE "itemId" = ${spot.itemId} AND "warehouseId" = ${spot.warehouseId}
        AND ownership = ${spot.ownership}::ld_erp."StockOwnership" AND "ownerCustomerId" IS NOT DISTINCT FROM ${spot.ownerCustomerId}::text
        AND "sizeId" IS NULL AND grade IN ('A', 'R', 'Q')
      GROUP BY "brandId"`,
    tx.stockPackage.groupBy({
      by: ['brandId'],
      where: { itemId: spot.itemId, warehouseId: spot.warehouseId, ownership: spot.ownership, ownerCustomerId: spot.ownerCustomerId, status: 'IN_STOCK' },
      _sum: { qty: true },
    }),
  ])
  const shares = new Set<string | null>([...ledger.map((r) => r.brandId), ...packed.map((p) => p.brandId)])
  return [...shares].map((brandId) => {
    const inStore = round3(Number(ledger.find((r) => r.brandId === brandId)?.qty ?? 0))
    const inPackages = round3(Number(packed.find((p) => p.brandId === brandId)?._sum.qty ?? 0))
    return { brandId, inStore, inPackages, loose: round3(inStore - inPackages) }
  })
}

/**
 * The stock of an item in one store, and how much of it is in packages.
 *
 * `loose` is what can still be labelled. Negative means the packages claim
 * more than the store holds: something left without being scanned.
 */
export async function positionOf(tx: Prisma.TransactionClient, spot: StockSpot) {
  // Usable and held together, as `positionsOf` and the sticker sync count
  // them: a held roll — rejected, or waiting for inspection — is still a roll
  // on the rack with its sticker.
  // One share when the spot names one (null is central); else every share together.
  const key = { itemId: spot.itemId, warehouseId: spot.warehouseId, ownership: spot.ownership, ownerCustomerId: spot.ownerCustomerId, brandId: spot.brandId }
  const [ledger, held, toInspect, packed] = await Promise.all([
    balanceOf(tx, key),
    balanceOf(tx, { ...key, grade: 'R' }),
    balanceOf(tx, { ...key, grade: 'Q' }),
    tx.stockPackage.aggregate({
      where: {
        itemId: spot.itemId,
        warehouseId: spot.warehouseId,
        ownership: spot.ownership,
        ownerCustomerId: spot.ownerCustomerId,
        status: 'IN_STOCK',
        ...(spot.brandId !== undefined ? { brandId: spot.brandId } : {}),
      },
      _sum: { qty: true },
      _count: true,
    }),
  ])
  const inPackages = round3(Number(packed._sum.qty ?? 0))
  const inStore = round3(ledger.qty + held.qty + toInspect.qty)
  return {
    inStore,
    inPackages,
    packages: packed._count,
    loose: round3(inStore - inPackages),
    avgRate: ledger.avgRate,
  }
}

/**
 * A spot's stock with no sticker yet, by the lot it came in with (26 Dec 2026,
 * the owner: every inward gives its own lot, so a sticker never asks for one).
 * Each lot of the spot's receipts that is in the lots register, newest first,
 * is what came in on it less the stickers ever made with it; the stock without
 * a sticker is spread over them newest first, and what is left — stock from
 * before lots, or a lot not in the register — has no lot. `loose`: the spot's
 * stock without a sticker, when the caller has it already.
 */
export async function looseByLot(db: Prisma.TransactionClient, spot: StockSpot, loose?: number): Promise<Array<{ lotNo: string | null; qty: number }>> {
  let left = round3(loose ?? (await positionOf(db, spot)).loose)
  if (left <= 0.0005) return []
  const [came, made] = await Promise.all([
    db.$queryRaw<Array<{ lot: string; qty: number; last: Date }>>`
      SELECT l."batchNumber" AS lot, SUM(l."inQty")::float8 AS qty, MAX(l."createdAt") AS last
      FROM ld_erp.stock_ledger l
      JOIN ld_erp.lots r ON r."lotNumber" = l."batchNumber" AND r."itemId" = l."itemId"
      WHERE l."itemId" = ${spot.itemId} AND l."warehouseId" = ${spot.warehouseId}
        AND l.ownership = ${spot.ownership}::ld_erp."StockOwnership" AND l."ownerCustomerId" IS NOT DISTINCT FROM ${spot.ownerCustomerId}::text
        AND l."sizeId" IS NULL AND l."inQty" > 0
      GROUP BY l."batchNumber"`,
    db.stockPackage.groupBy({
      by: ['lotNo'],
      where: {
        itemId: spot.itemId,
        warehouseId: spot.warehouseId,
        ownership: spot.ownership,
        ownerCustomerId: spot.ownerCustomerId,
        lotNo: { not: null },
        parentId: null,
        status: { not: 'VOID' },
        mergedFrom: { none: {} },
      },
      _sum: { initialQty: true },
    }),
  ])
  const out: Array<{ lotNo: string | null; qty: number }> = []
  for (const c of [...came].sort((a, b) => +new Date(b.last) - +new Date(a.last))) {
    const stickered = Number(made.find((m) => (m.lotNo ?? '').toLowerCase() === c.lot.toLowerCase())?._sum.initialQty ?? 0)
    const take = round3(Math.min(left, Math.max(0, Number(c.qty) - stickered)))
    if (take <= 0.0005) continue
    out.push({ lotNo: c.lot, qty: take })
    left = round3(left - take)
    if (left <= 0.0005) break
  }
  if (left > 0.0005) out.push({ lotNo: null, qty: left })
  return out
}

/**
 * A package picked from Units of Measure, and the kind it is: Roll, Box,
 * Carton, Bag, Bundle and Packet keep their own rules, anything else ("Lump")
 * is OTHER. The same table as the screens' (web components/packages/packUnits.ts).
 */
const PACK_OF_UNIT: Record<string, PackType> = {
  roll: 'ROLL', rolls: 'ROLL', box: 'BOX', boxes: 'BOX', carton: 'CARTON', cartons: 'CARTON',
  bag: 'BAG', bags: 'BAG', bundle: 'BUNDLE', bundles: 'BUNDLE', packet: 'PACKET', packets: 'PACKET',
}
export const packTypeOfUnit = (name: string): PackType => PACK_OF_UNIT[name.trim().toLowerCase()] ?? 'OTHER'
/** The unit's name a kind of package goes by when none was picked: BOX → "Box"; OTHER has none. */
export const unitOfPackType = (t: PackType | null | undefined) => (t && t !== 'OTHER' ? t.charAt(0) + t.slice(1).toLowerCase() : null)

/**
 * An item's "Sticker package" or a category's "Usual package" as the form
 * sends it: the unit's name, with packType worked out from it. Untouched when
 * not sent. Blank where it was blank before changes nothing, so an old
 * "Other" with no unit's name keeps working as it did.
 */
export function packUnitOnSave(data: Record<string, unknown>, before?: Record<string, unknown>) {
  if (data.packUnit === undefined) return data
  const unit = typeof data.packUnit === 'string' ? data.packUnit.trim() : ''
  if (unit) return { ...data, packUnit: unit, packType: packTypeOfUnit(unit) }
  if (before && !before.packUnit) return { ...data, packUnit: null }
  return { ...data, packUnit: null, packType: null }
}

/** oneEach: a fixed asset — always tagged, one tag (sticker) for each unit. */
type PackageRule = {
  tracked: boolean
  packType: PackType | null
  packUnit?: string | null
  category: string
  oneEach?: boolean
  /** How it is handed over on a requisition: typed (stickers taken oldest first) or each sticker scanned. */
  issueMode?: 'QUANTITY' | 'SCAN'
}

type RuleCategory = { id: string; name: string; parentId: string | null; trackPackages: boolean; packType: PackType | null; packUnit: string | null; itemGroup: string | null }
/** Whether a category is under Fixed Assets: its own group or any above it. */
function underFixedAssets(byId: Map<string, RuleCategory>, categoryId: string) {
  for (let c = byId.get(categoryId), i = 0; c && i < 10; c = c.parentId ? byId.get(c.parentId) : undefined, i++) {
    if (c.itemGroup === 'FIXED_ASSETS') return true
  }
  return false
}

/**
 * Every category's rule from one read, for a screen that asks about dozens of
 * items: one query rather than one an item.
 */
export async function packageRules(tx: Prisma.TransactionClient): Promise<(categoryId: string) => PackageRule> {
  const all = await tx.itemCategory.findMany({ select: { id: true, name: true, parentId: true, trackPackages: true, packType: true, packUnit: true, itemGroup: true, issueMode: true } })
  const byId = new Map<string, RuleCategory>(all.map((c) => [c.id, c]))
  const memo = new Map<string, PackageRule>()
  return (categoryId) => {
    const had = memo.get(categoryId)
    if (had) return had
    let c = byId.get(categoryId)
    const own = c?.name ?? ''
    let packType: PackType | null = null
    let packUnit: string | null = null
    let rule: PackageRule = { tracked: false, packType: null, category: own }
    for (let i = 0; c && i < 10; i++) {
      // The unit's name from the same category the kind of package came from.
      if (!packType && c.packType) [packType, packUnit] = [c.packType, c.packUnit]
      if (c.trackPackages) {
        rule = { tracked: true, packType: packType ?? null, packUnit, category: own }
        break
      }
      c = c.parentId ? byId.get(c.parentId) : undefined
    }
    if (!rule.tracked) rule = { tracked: false, packType, packUnit, category: own }
    // A fixed asset is tagged one by one, whatever the category's switch says.
    if (underFixedAssets(byId, categoryId)) rule = { tracked: true, packType: rule.packType ?? 'OTHER', packUnit: rule.packUnit, category: own, oneEach: true }
    // How it is handed over: its own category's setting; a fixed asset is always its own tag.
    rule.issueMode = rule.oneEach ? 'SCAN' : ((byId.get(categoryId) as { issueMode?: 'QUANTITY' | 'SCAN' } | undefined)?.issueMode ?? 'QUANTITY')
    memo.set(categoryId, rule)
    return rule
  }
}

/**
 * A category saved: a new sub-category is handed over as its main category is
 * (28 Dec 2026) — a shirting under Fabric is scanned roll by roll — unless the
 * person set it themselves.
 */
export async function issueModeOnSave<T extends object>(db: Pick<Prisma.TransactionClient, 'itemCategory'>, data: T, before?: unknown): Promise<T> {
  const d = data as { parentId?: string | null; issueMode?: 'QUANTITY' | 'SCAN' | null }
  if (before || d.issueMode || !d.parentId) return data
  const parent = await db.itemCategory.findUnique({ where: { id: d.parentId }, select: { issueMode: true } })
  return parent ? { ...data, issueMode: parent.issueMode } : data
}

const spotKey = (s: StockSpot) => [s.itemId, s.warehouseId, s.ownership, s.ownerCustomerId ?? ''].join('|')

/**
 * `positionOf` for many spots in two queries: the ledger and the packages,
 * each summed per item, store and owner. The same figures — our own grade A
 * stock with no size, as a package holds.
 */
export async function positionsOf(tx: Prisma.TransactionClient, spots: StockSpot[]) {
  const itemIds = [...new Set(spots.map((s) => s.itemId))]
  const [ledger, packed] = itemIds.length
    ? await Promise.all([
        tx.$queryRaw<Array<{ itemId: string; warehouseId: string; ownership: StockOwnership; ownerCustomerId: string | null; brandId: string | null; qty: number }>>`
          SELECT "itemId", "warehouseId", ownership::text AS ownership, "ownerCustomerId", "brandId", COALESCE(SUM("inQty" - "outQty"), 0)::float8 AS qty
          FROM ld_erp.stock_ledger
          WHERE "itemId" = ANY(${itemIds}::text[]) AND "sizeId" IS NULL AND grade IN ('A', 'R', 'Q')
          GROUP BY 1, 2, 3, 4, 5`,
        tx.stockPackage.groupBy({
          by: ['itemId', 'warehouseId', 'ownership', 'ownerCustomerId', 'brandId'],
          where: { itemId: { in: itemIds }, status: 'IN_STOCK' },
          _sum: { qty: true },
        }),
      ])
    : [[], []]
  // By spot and share (multi-brand phase 5): a spot naming a share reads that
  // share's; one naming none reads every share together.
  const add = (m: Map<string, number>, k: string, q: number) => m.set(k, round3((m.get(k) ?? 0) + q))
  const inStore = new Map<string, number>()
  const inPackages = new Map<string, number>()
  for (const r of ledger) {
    add(inStore, spotKey(r), Number(r.qty))
    add(inStore, `${spotKey(r)}#${r.brandId ?? ''}`, Number(r.qty))
  }
  for (const r of packed) {
    add(inPackages, spotKey(r), Number(r._sum.qty ?? 0))
    add(inPackages, `${spotKey(r)}#${r.brandId ?? ''}`, Number(r._sum.qty ?? 0))
  }
  return (s: StockSpot) => {
    const k = s.brandId === undefined ? spotKey(s) : `${spotKey(s)}#${s.brandId ?? ''}`
    const store = inStore.get(k) ?? 0
    const pk = inPackages.get(k) ?? 0
    return { inStore: store, inPackages: pk, loose: round3(store - pk) }
  }
}

/**
 * Whether an item's stock is kept in packages, and what one usually is.
 *
 * Switched on per category. A sub-category without its own setting follows
 * the category it sits under, so turning on "Fabric" covers every fabric.
 */
export async function packageRule(
  tx: Prisma.TransactionClient,
  categoryId: string,
): Promise<PackageRule> {
  const all = await tx.itemCategory.findMany({ select: { id: true, name: true, parentId: true, trackPackages: true, packType: true, packUnit: true, itemGroup: true, issueMode: true } })
  const byId = new Map<string, RuleCategory>(all.map((c) => [c.id, c]))
  let c = byId.get(categoryId)
  // A fixed asset is tagged one by one, whatever the category's switch says.
  if (underFixedAssets(byId, categoryId)) {
    let type: PackType | null = null
    let unit: string | null = null
    for (let k = byId.get(categoryId), i = 0; k && i < 10 && !type; k = k.parentId ? byId.get(k.parentId) : undefined, i++) [type, unit] = [k.packType, k.packUnit]
    return { tracked: true, packType: type ?? 'OTHER', packUnit: unit, category: c?.name ?? '', oneEach: true }
  }
  const own = c?.name ?? ''
  let packType: PackType | null = null
  let packUnit: string | null = null
  for (let i = 0; c && i < 10; i++) {
    // The unit's name from the same category the kind of package came from.
    if (!packType && c.packType) [packType, packUnit] = [c.packType, c.packUnit]
    if (c.trackPackages) return { tracked: true, packType: packType ?? null, packUnit, category: own }
    c = c.parentId ? byId.get(c.parentId) : undefined
  }
  return { tracked: false, packType, packUnit, category: own }
}

/** Units that are themselves a package: 12 rolls are 12 stickers, not one. */
const UNIT_PACK: Array<[RegExp, PackType]> = [
  [/^(roll|rolls|rl|rls|than|thans|reel|reels)$/, 'ROLL'],
  [/^(box|boxes|bx)$/, 'BOX'],
  [/^(carton|cartons|ctn|ctns)$/, 'CARTON'],
  [/^(bag|bags)$/, 'BAG'],
  [/^(bundle|bundles|bdl|bdls)$/, 'BUNDLE'],
  [/^(packet|packets|pkt|pkts|pack|packs)$/, 'PACKET'],
  [/^(cone|cones|spool|spools|tube|tubes|drum|drums|can|cans)$/, 'OTHER'],
]

/**
 * How an item's stickers start out in the sticker window: what one package is
 * and how much one sticker holds.
 *
 * The item's own remembered setting first. Without one, a unit that is itself
 * a package — rolls, boxes — gets a sticker each; anything measured — metres,
 * kilos, pieces — one sticker for the lot, which the person splits if it came
 * in several. The window always lets them change it.
 */
type StickerItem = { categoryId: string; packType: PackType | null; packUnit?: string | null; packQty: Prisma.Decimal | number | null; uom: { symbol: string; name?: string | null } | null }
/** packUnit: the unit's name picked for that package on the item or its category ("Lump"), if any. */
export type StickerDefaults = { packType: PackType; packUnit: string | null; perPack: number | null; tracked: boolean; category: string }

export async function stickerDefaults(tx: Prisma.TransactionClient, item: StickerItem): Promise<StickerDefaults> {
  return stickerDefaultsFrom(item, await packageRule(tx, item.categoryId))
}

/** The same, from a rule already in hand: see `packageRules`. */
export function stickerDefaultsFrom(item: StickerItem, rule: PackageRule): StickerDefaults {
  const unit = [item.uom?.symbol, item.uom?.name].map((u) => (u ?? '').trim().toLowerCase())
  const byUnit = UNIT_PACK.find(([re]) => unit.some((u) => re.test(u)))?.[1] ?? null
  const remembered = item.packQty != null && Number(item.packQty) > 0 ? Number(item.packQty) : null
  // The unit's name goes with the kind of package it was picked for: the item's own, else its category's.
  const unitOf = (t: PackType) => (item.packType ? (item.packUnit ?? null) : t === rule.packType ? (rule.packUnit ?? null) : null)
  // A fixed asset: one tag for each machine, computer or chair.
  if (rule.oneEach) {
    const packType = item.packType ?? rule.packType ?? 'OTHER'
    return { packType, packUnit: unitOf(packType), perPack: 1, tracked: true, category: rule.category }
  }
  const packType = item.packType ?? (byUnit && byUnit !== 'OTHER' ? byUnit : null) ?? rule.packType ?? byUnit ?? 'BOX'
  return {
    packType,
    packUnit: unitOf(packType),
    perPack: remembered ?? (byUnit ? 1 : null),
    tracked: rule.tracked,
    category: rule.category,
  }
}

/** 12 at 1 a sticker → twelve 1s; 25 at 10 → 10, 10, 5; nothing to go by → one for the lot. */
export function suggestQtys(total: number, perPack: number | null): number[] {
  const t = round3(total)
  if (!(t > 0)) return []
  if (!perPack || perPack >= t) return [t]
  const n = Math.floor(t / perPack + 1e-9)
  if (n > 500) return [t]
  const rest = round3(t - n * perPack)
  return [...Array.from({ length: n }, () => perPack), ...(rest > 0.0005 ? [rest] : [])]
}

/** Every category whose items are kept in packages, including sub-categories that inherit it. */
export async function trackedCategoryIds(tx: Prisma.TransactionClient): Promise<string[]> {
  const all = await tx.itemCategory.findMany({ select: { id: true, parentId: true, trackPackages: true } })
  const byId = new Map(all.map((c) => [c.id, c]))
  return all
    .filter((c) => {
      let x: typeof c | undefined = c
      for (let i = 0; x && i < 10; i++) {
        if (x.trackPackages) return true
        x = x.parentId ? byId.get(x.parentId) : undefined
      }
      return false
    })
    .map((c) => c.id)
}

export async function recordPackageMove(
  tx: Prisma.TransactionClient,
  m: {
    packageId: string
    type: PackageMoveType
    qty: number
    balanceAfter: number
    warehouseId: string
    toWarehouseId?: string | null
    referenceType?: string | null
    referenceId?: string | null
    referenceNumber?: string | null
    relatedPackageId?: string | null
    notes?: string | null
    userId?: string | null
    /** FIFO: the older package this one went before, and the store manager's reason. */
    fifoSkippedId?: string | null
    fifoReason?: string | null
    /** Who held it when this happened (docs/16 R33): where a difference was found. */
    holderKind?: HolderKind | null
    holderId?: string | null
    /** Why it was lost, damaged or short (R6, R33). */
    lossReasonId?: string | null
    /** False: an issue whose metres went on as a new sticker, which carries the link itself. */
    link?: boolean
  },
) {
  const move = await tx.stockPackageMove.create({
    data: {
      packageId: m.packageId,
      type: m.type,
      qty: round3(m.qty),
      balanceAfter: round3(m.balanceAfter),
      warehouseId: m.warehouseId,
      toWarehouseId: m.toWarehouseId ?? null,
      referenceType: m.referenceType ?? null,
      referenceId: m.referenceId ?? null,
      referenceNumber: m.referenceNumber ?? null,
      relatedPackageId: m.relatedPackageId ?? null,
      fifoSkippedId: m.fifoSkippedId ?? null,
      fifoReason: m.fifoReason ?? null,
      notes: m.notes ?? null,
      createdById: m.userId ?? null,
      holderKind: m.holderKind ?? null,
      holderId: m.holderId ?? null,
      lossReasonId: m.lossReasonId ?? null,
    },
  })
  // Where it went (docs/16 §3.3): stock taken out of a sticker on a document
  // is that document's, so the sticker's story carries on past the issue.
  if (m.type === 'ISSUED' && m.referenceNumber && m.link !== false) {
    const pkg = await tx.stockPackage.findUnique({ where: { id: m.packageId }, select: { code: true, item: { select: { uom: { select: { symbol: true } } } } } })
    if (pkg) {
      await writeLinks(tx, [
        { parentKind: 'PACKAGE', parentCode: pkg.code, childKind: 'DOCUMENT', childCode: m.referenceNumber, qty: Math.abs(round3(m.qty)), uom: pkg.item.uom.symbol, eventType: 'ISSUE', eventId: move.id },
      ])
    }
  }
  return move
}

/**
 * New packages for stock already in a store: one per quantity given.
 *
 * Refused if they would take more than is loose — labelled stock cannot be
 * labelled twice, and a sticker for stock the store does not have would send
 * somebody looking for a box that is not there.
 */
export async function createPackages(
  tx: Prisma.TransactionClient,
  input: {
    spot: StockSpot
    packType: PackType
    /** The unit its receipt named ("Lump"), printed in place of packType's word. */
    packUnit?: string | null
    qtys: number[]
    /** A note for each package, in the order of `qtys`; `notes` where it has none. */
    notesEach?: Array<string | null>
    lotNo?: string | null
    /** The supplier's (or an old ERP's) lot, beside the system lot (22 Dec 2026): copied as the lot is. */
    supplierLot?: string | null
    /** The rack it sits on: a split keeps the rack of the package it was cut from. */
    rack?: string | null
    notes?: string | null
    sourceType: PackageSource
    sourceId?: string | null
    /** The document's number, printed on the sticker. */
    sourceRef?: string | null
    grnLineId?: string | null
    /** The line of the document it is labelled from, where not a GRN line: an opening stock line. */
    sourceLineId?: string | null
    /**
     * The barcode each package already carries, in the order of `qtys`: it
     * stays its identity (scanning it finds the package), and the package is
     * labelled already — nothing to print.
     */
    barcodesEach?: Array<string | null>
    /** The purchase roll each package is, in the order of `qtys` (10 Dec 2026). Not a label: it still prints. */
    rollIdsEach?: Array<string | null>
    parentId?: string | null
    userId: string | null
    /** Skip the loose check: a split re-labels stock that is already in a package. */
    fromPackage?: boolean
    unit: string
    itemName: string
    /** 'R' for held stock (rejected at receipt): never issued until released. */
    grade?: string
  },
) {
  const qtys = input.qtys.map(round3)
  if (!qtys.length) throw new AppError('Enter at least one package.', 400, 'NO_PACKAGES')
  if (qtys.some((q) => !(q > 0))) throw new AppError('Every package needs a quantity above nought.', 400, 'BAD_QTY')
  const total = round3(qtys.reduce((s, q) => s + q, 0))

  if (!input.fromPackage) {
    // The same lock every stock movement of this item and store takes: two
    // people stickering the same stock at once wait for each other, so the
    // second sees what the first made and cannot sticker it again.
    await lockedBalanceOf(tx, input.spot)
    const pos = await positionOf(tx, input.spot)
    if (total > pos.loose + 1e-9) {
      throw new AppError(
        pos.loose > 0
          ? `Only ${pos.loose} ${input.unit} of ${input.itemName} in this store is not yet in a package, so ${total} ${input.unit} cannot be labelled.`
          : `All the ${input.itemName} in this store is already in packages (${pos.inPackages} ${input.unit} in ${pos.packages}).`,
        400,
        'NOT_ENOUGH_LOOSE',
      )
    }
  }

  // The share its stock is on (multi-brand phase 5): the one named, else a
  // part keeps its roll's, else central.
  let brandId: string | null = input.spot.brandId ?? null
  if (input.spot.brandId === undefined && input.parentId) {
    brandId = (await tx.stockPackage.findUnique({ where: { id: input.parentId }, select: { brandId: true } }))?.brandId ?? null
  }

  // Its own code goes on every sticker this call makes (nextPackageCode); one read for the whole batch.
  const item = await tx.item.findUniqueOrThrow({ where: { id: input.spot.itemId }, select: { code: true } })
  const created = []
  const links: LinkInput[] = []
  // Where each new sticker came from (docs/16 §2.2): the package it was cut
  // from, or the inward document it was labelled on.
  const parentCode = input.parentId ? ((await tx.stockPackage.findUnique({ where: { id: input.parentId }, select: { code: true } }))?.code ?? null) : null
  const documentEvent = !input.parentId && input.sourceRef ? (DOCUMENT_SOURCE_EVENT[input.sourceType] ?? null) : null
  // Pieces of a purchase roll's sticker stay that roll (10 Dec 2026).
  const inheritedRoll =
    input.parentId && !input.rollIdsEach ? ((await tx.stockPackage.findUnique({ where: { id: input.parentId }, select: { grnRollId: true } }))?.grnRollId ?? null) : null
  for (const [i, q] of qtys.entries()) {
    const note = input.notesEach?.[i]?.trim() || input.notes || null
    const barcode = input.barcodesEach?.[i]?.trim() || null
    // A piece cut from a roll's sticker is still that roll (10 Dec 2026).
    const grnRollId = input.rollIdsEach?.[i] ?? inheritedRoll
    const code = await nextPackageCode(tx, item)
    const pkg = await tx.stockPackage.create({
      data: {
        code,
        itemId: input.spot.itemId,
        warehouseId: input.spot.warehouseId,
        ownership: input.spot.ownership,
        ownerCustomerId: input.spot.ownerCustomerId,
        packType: input.packType,
        packUnit: input.packUnit || null,
        initialQty: q,
        qty: q,
        lotNo: input.lotNo || null,
        supplierLot: input.supplierLot || null,
        rack: input.rack || null,
        notes: note,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? null,
        sourceRef: input.sourceRef ?? null,
        grnLineId: input.grnLineId ?? null,
        sourceLineId: input.sourceLineId ?? null,
        parentId: input.parentId ?? null,
        grade: input.grade ?? 'A',
        brandId,
        createdById: input.userId,
        // Its own barcode is already on it: labelled, nothing to print.
        ...(barcode ? { barcode, printCount: 1, lastPrintedAt: new Date() } : {}),
        ...(grnRollId ? { grnRollId } : {}),
      },
    })
    await recordPackageMove(tx, {
      packageId: pkg.id,
      type: input.parentId ? 'SPLIT_FROM' : 'CREATED',
      qty: q,
      balanceAfter: q,
      warehouseId: pkg.warehouseId,
      relatedPackageId: input.parentId ?? null,
      notes: note,
      userId: input.userId,
    })
    created.push(pkg)
    if (parentCode) links.push({ parentKind: 'PACKAGE', parentCode, childKind: 'PACKAGE', childCode: code, qty: q, uom: input.unit, eventType: 'SPLIT', eventId: pkg.id })
    else if (documentEvent) links.push({ parentKind: 'DOCUMENT', parentCode: input.sourceRef!, childKind: 'PACKAGE', childCode: code, qty: q, uom: input.unit, eventType: documentEvent, eventId: pkg.id })
  }
  await writeLinks(tx, links)
  return created
}

export type Splittable = {
  id: string
  code: string
  qty: Prisma.Decimal | number
  itemId: string
  warehouseId: string
  ownership: StockOwnership
  ownerCustomerId: string | null
  packType: PackType
  /** Its parts keep the unit's name ("Lump") when the caller read it. */
  packUnit?: string | null
  lotNo: string | null
  supplierLot?: string | null
  rack: string | null
  sourceId: string | null
  sourceRef: string | null
  grnLineId: string | null
  /** The opening stock line it was first labelled for: its parts keep it. */
  sourceLineId?: string | null
  grade: string
}

/**
 * Part of a roll cut off as a package of its own, and the rest put on a new
 * sticker too: the old one is retired (SPLIT, nothing in it) — scanned again,
 * it names what replaced it. Taking all of it splits nothing: the package
 * itself is the part.
 *
 * Only where the part and the rest can no longer share a sticker: part of a
 * held roll released for use, while the rest stays held. Stock going out uses
 * `takeFromPackage` and stock moving uses `cutOffForMove`; both keep the
 * package's own code for what stays in it.
 *
 * Returns the part, for the caller to issue, move, release or send back, and
 * the rest, which stays on the same rack waiting on "Ready to print".
 */
export async function splitOff(
  tx: Prisma.TransactionClient,
  pkg: Splittable,
  take: number,
  why: { notes: string; userId: string | null; unit?: string; referenceType?: string | null; referenceId?: string | null; referenceNumber?: string | null },
): Promise<{ part: { id: string; code: string; qty: number }; rest: { id: string; code: string; qty: number } | null }> {
  const has = round3(Number(pkg.qty))
  const t = round3(take)
  if (t >= has - 0.0005) return { part: { id: pkg.id, code: pkg.code, qty: has }, rest: null }
  const left = round3(has - t)
  const unit = why.unit ? ` ${why.unit}` : ''
  const from = {
    spot: { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId },
    packType: pkg.packType,
    packUnit: pkg.packUnit ?? null,
    lotNo: pkg.lotNo,
    supplierLot: pkg.supplierLot ?? null,
    rack: pkg.rack,
    sourceType: 'SPLIT' as const,
    sourceId: pkg.sourceId,
    sourceRef: pkg.sourceRef,
    grnLineId: pkg.grnLineId,
    sourceLineId: pkg.sourceLineId ?? null,
    parentId: pkg.id,
    userId: why.userId,
    fromPackage: true,
    unit: why.unit ?? '',
    itemName: '',
    grade: pkg.grade,
  }
  const [part] = await createPackages(tx, { ...from, qtys: [t], notes: `${t}${unit} of ${pkg.code}: ${why.notes}` })
  const [rest] = await createPackages(tx, { ...from, qtys: [left], notes: `The rest of ${pkg.code} after ${t}${unit} went (${why.notes})` })
  await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: 0, status: 'SPLIT' } })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'SPLIT',
    qty: -has,
    balanceAfter: 0,
    warehouseId: pkg.warehouseId,
    referenceType: why.referenceType ?? null,
    referenceId: why.referenceId ?? null,
    referenceNumber: why.referenceNumber ?? null,
    relatedPackageId: rest.id,
    notes: `Sticker retired: ${t}${unit} became ${part.code} (${why.notes}); the ${left}${unit} left became ${rest.code}`,
    userId: why.userId,
  })
  return { part: { id: part.id, code: part.code, qty: t }, rest: { id: rest.id, code: rest.code, qty: left } }
}

/**
 * Part of a package leaving stock — issued, sent back, written off — and the
 * rest staying in it. The package keeps its code and its sticker; only what
 * it holds goes down, and its history says where the part went: 50 in, 10
 * issued, 40 on the same sticker. Taking all of it empties it.
 *
 * The caller has checked the package is in stock and holds at least `take`.
 */
export async function takeFromPackage(
  tx: Prisma.TransactionClient,
  pkg: { id: string; qty: Prisma.Decimal | number; warehouseId: string },
  take: number,
  move: {
    notes?: string | null
    userId?: string | null
    referenceType?: string | null
    referenceId?: string | null
    referenceNumber?: string | null
    fifoSkippedId?: string | null
    fifoReason?: string | null
  },
): Promise<{ left: number; empty: boolean }> {
  const t = round3(take)
  const left = round3(Math.max(0, Number(pkg.qty) - t))
  const empty = left <= 0.0005
  await tx.stockPackage.update({ where: { id: pkg.id }, data: empty ? { qty: 0, status: 'EMPTY' } : { qty: left } })
  await recordPackageMove(tx, { packageId: pkg.id, type: 'ISSUED', qty: -t, balanceAfter: empty ? 0 : left, warehouseId: pkg.warehouseId, ...move })
  return { left: empty ? 0 : left, empty }
}

/**
 * Part of a package moving to another store, where it stays in stock. The
 * package keeps its code for what is left on its rack; the part that moves
 * becomes a package of its own with its own sticker, because one sticker
 * cannot be on two racks. Moving all of it moves the package itself, which
 * the caller does: this then returns null.
 *
 * The part is made in this store; the caller moves it, as with a whole one.
 */
export async function cutOffForMove(
  tx: Prisma.TransactionClient,
  pkg: Splittable,
  take: number,
  why: {
    notes: string
    userId: string | null
    unit?: string
    toWarehouseId: string
    referenceType?: string | null
    referenceId?: string | null
    referenceNumber?: string | null
    fifoSkippedId?: string | null
    fifoReason?: string | null
  },
): Promise<{ id: string; code: string; qty: number } | null> {
  const has = round3(Number(pkg.qty))
  const t = round3(take)
  if (t >= has - 0.0005) return null
  const left = round3(has - t)
  const unit = why.unit ? ` ${why.unit}` : ''
  const [part] = await createPackages(tx, {
    spot: { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId },
    packType: pkg.packType,
    packUnit: pkg.packUnit ?? null,
    qtys: [t],
    lotNo: pkg.lotNo,
    supplierLot: pkg.supplierLot ?? null,
    rack: pkg.rack,
    notes: `${t}${unit} of ${pkg.code}: ${why.notes}`,
    sourceType: 'SPLIT',
    sourceId: pkg.sourceId,
    sourceRef: pkg.sourceRef,
    grnLineId: pkg.grnLineId,
    sourceLineId: pkg.sourceLineId ?? null,
    parentId: pkg.id,
    userId: why.userId,
    fromPackage: true,
    unit: why.unit ?? '',
    itemName: '',
    grade: pkg.grade,
  })
  await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: left } })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'TRANSFERRED',
    qty: -t,
    balanceAfter: left,
    warehouseId: pkg.warehouseId,
    toWarehouseId: why.toWarehouseId,
    referenceType: why.referenceType ?? null,
    referenceId: why.referenceId ?? null,
    referenceNumber: why.referenceNumber ?? null,
    relatedPackageId: part.id,
    fifoSkippedId: why.fifoSkippedId ?? null,
    fifoReason: why.fifoReason ?? null,
    notes: `${t}${unit} moved as ${part.code} (${why.notes}); ${left}${unit} left on this sticker`,
    userId: why.userId,
  })
  return { id: part.id, code: part.code, qty: t }
}

/**
 * FIFO: the oldest package of the same item, store and owner that came in
 * before this one and still has stock, if there is one. Packages off the same
 * receipt no longer tie: when two came in at the same instant, the one with
 * the earlier package number counts as older, so ten packets off one GRN keep
 * a fixed, predictable order — never "any order" (18 Dec 2026, the owner: a
 * receipt is not permission to go out of turn; it reversed the 27 Oct
 * decision that packages off one receipt were the same age). Held packages
 * (rejected at receipt) never count: they cannot go out. `exclude` leaves out
 * packages going out in full alongside this one.
 */
export async function olderPackage(
  tx: Prisma.TransactionClient,
  pkg: {
    id: string
    code: string
    itemId: string
    warehouseId: string
    ownership: StockOwnership
    ownerCustomerId: string | null
    createdAt: Date
  },
  exclude: string[] = [],
  /** Only stickers of these shares (a brand's id, null for central): what this issue may take. Left out, every share. */
  shares?: Array<string | null>,
) {
  // A fixed asset is one particular machine, not stock used oldest first: no FIFO.
  const item = await tx.item.findUnique({ where: { id: pkg.itemId }, select: { type: true } })
  if (item?.type === 'FIXED_ASSET') return null
  return tx.stockPackage.findFirst({
    where: {
      itemId: pkg.itemId,
      warehouseId: pkg.warehouseId,
      ownership: pkg.ownership,
      ownerCustomerId: pkg.ownerCustomerId,
      status: 'IN_STOCK',
      grade: { notIn: ['R', 'Q'] },
      qty: { gt: 0 },
      id: { notIn: [pkg.id, ...exclude] },
      // Came in earlier; or at the same instant (one receipt, several packets made
      // together) and goes first by its package number — the GRN's own sequence.
      AND: [{ OR: [{ createdAt: { lt: pkg.createdAt } }, { createdAt: pkg.createdAt, code: { lt: pkg.code } }] }],
      // Another brand's earmarked roll is not this issue's to take, so it is not first in line either.
      ...(shares
        ? {
            OR: [
              ...(shares.includes(null) ? [{ brandId: null }] : []),
              ...(shares.some(Boolean) ? [{ brandId: { in: shares.filter((x): x is string => !!x) } }] : []),
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    select: { id: true, code: true, qty: true, rack: true, sourceRef: true, createdAt: true },
  })
}

/** The reasons a store manager can give for letting a newer package go first. */
export const FIFO_REASONS = ['Older package damaged', 'Matching lot or shade', 'Customer asked for this lot', 'Older package cannot be reached'] as const

/**
 * FIFO on a package going out: refused while an older one of the same item,
 * store and owner still has stock, naming that one and where it sits. Only
 * the store manager (inventory approve) may let it go first, with a reason;
 * what is returned is kept on the package's move for the exceptions report.
 */
export async function checkFifo(
  tx: Prisma.TransactionClient,
  pkg: Parameters<typeof olderPackage>[1] & { code: string },
  user: AuthRequest['user'],
  reason: string | null | undefined,
  unit: string,
  exclude: string[] = [],
  shares?: Array<string | null>,
): Promise<{ fifoSkippedId: string | null; fifoReason: string | null }> {
  const older = await olderPackage(tx, pkg, exclude, shares)
  if (!older) return { fifoSkippedId: null, fifoReason: null }
  const when = older.createdAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
  const where =
    `${older.code} came in on ${when}${older.sourceRef ? ` (${older.sourceRef})` : ''}, has ${round3(Number(older.qty))}${unit ? ` ${unit}` : ''}` +
    (older.rack ? ` and is on rack ${older.rack}` : '')
  const said = (reason ?? '').trim()
  if (!said) {
    throw new AppError(`${pkg.code} is newer. Take ${older.code} first: ${where}.`, 409, 'FIFO_OLDER')
  }
  if (!userCan(user, 'inventory', 'approve')) {
    throw new AppError(`Only the store manager can let ${pkg.code} go before the older ${older.code}. ${where}.`, 403, 'FIFO_NEEDS_MANAGER')
  }
  return { fifoSkippedId: older.id, fifoReason: said.slice(0, 200) }
}

/**
 * What took over from a retired sticker: the packages cut from it that are
 * still on stock, followed through later splits.
 */
export async function replacementsOf(tx: Prisma.TransactionClient, id: string) {
  // Down the line of splits and merges, to the stickers still in stock: a
  // split's pieces, and the package a merged one went into.
  const found = new Map<string, { code: string; qty: number }>()
  const pick = { id: true, code: true, qty: true, status: true } as const
  const seen = new Set<string>([id])
  for (let frontier = [id], i = 0; frontier.length && i < 20; i++) {
    const [children, merged] = await Promise.all([
      tx.stockPackage.findMany({ where: { parentId: { in: frontier } }, select: pick, orderBy: { code: 'asc' } }),
      tx.stockPackage.findMany({ where: { id: { in: frontier }, status: 'MERGED' }, select: { mergedInto: { select: pick } } }),
    ])
    const next = [...children, ...merged.flatMap((m) => (m.mergedInto ? [m.mergedInto] : []))].filter((c) => !seen.has(c.id))
    next.forEach((c) => seen.add(c.id))
    next.filter((c) => c.status === 'IN_STOCK').forEach((c) => found.set(c.code, { code: c.code, qty: Number(c.qty) }))
    frontier = next.filter((c) => c.status === 'SPLIT' || c.status === 'MERGED').map((c) => c.id)
  }
  return [...found.values()].sort((a, b) => a.code.localeCompare(b.code))
}

/**
 * Packages of the same stock put together into one, with a label of its own:
 * two half-rolls wound onto one, loose boxes into a carton. The old ones are
 * retired (MERGED) and each names the one that holds its contents now, so
 * scanned again it says where they went. Only what can share a sticker — the
 * same item, store, owner, lot and hold, every one in stock. The stock does
 * not change, only how it is packed; the new package keeps the age of the
 * oldest, so first-in-first-out still goes by when the stock came in.
 */
export async function mergePackages(
  tx: Prisma.TransactionClient,
  input: { ids: string[]; packType?: PackType | null; notes?: string | null; userId: string | null },
) {
  const ids = [...new Set(input.ids)]
  if (ids.length < 2) throw new AppError('Pick at least two stickers to put together.', 400, 'MERGE_NEEDS_TWO')
  // Locked in one order, so two merges at once never wait on each other.
  const pkgs: Array<Awaited<ReturnType<typeof lockPackage>>> = []
  for (const id of [...ids].sort()) pkgs.push(await lockPackage(tx, id))
  pkgs.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
  const out = pkgs.filter((p) => p.status !== 'IN_STOCK')
  if (out.length) {
    throw new AppError(`${out.map((p) => p.code).join(', ')} ${out.length === 1 ? 'is' : 'are'} no longer in stock, so cannot be put together.`, 400, 'NOT_IN_STOCK')
  }
  const first = pkgs[0]
  const differs = (key: (p: (typeof pkgs)[number]) => string, what: string) => (new Set(pkgs.map(key)).size > 1 ? what : null)
  const why = [
    differs((p) => p.itemId, 'item'),
    differs((p) => p.warehouseId, 'store'),
    differs((p) => `${p.ownership}|${p.ownerCustomerId ?? ''}`, 'whose stock it is'),
    differs((p) => (p.lotNo ?? '').trim().toUpperCase(), 'lot'),
    differs((p) => p.grade, 'hold'),
    // A brand's earmark and central stock stay on stickers of their own.
    differs((p) => p.brandId ?? '', 'brand'),
  ].filter(Boolean)
  if (why.length) {
    throw new AppError(`Only stickers of the same item, store, lot, hold and brand can be put together: these differ in ${why.join(', ')}.`, 400, 'MERGE_MIXED')
  }
  const unit = first.item.uom?.symbol ?? ''
  const qty = round3(pkgs.reduce((t, p) => t + Number(p.qty), 0))
  const codes = pkgs.map((p) => p.code)
  const oneOf = <T,>(key: (p: (typeof pkgs)[number]) => T) => (new Set(pkgs.map(key)).size === 1 ? key(first) : null)
  const sameSource = oneOf((p) => `${p.sourceType}|${p.sourceId ?? ''}`) !== null
  const code = await nextPackageCode(tx, first.item)
  const merged = await tx.stockPackage.create({
    data: {
      code,
      itemId: first.itemId,
      warehouseId: first.warehouseId,
      ownership: first.ownership,
      ownerCustomerId: first.ownerCustomerId,
      packType: input.packType ?? first.packType,
      initialQty: qty,
      qty,
      lotNo: first.lotNo,
      // The same lot on every sticker put together; their supplier lot when they share one.
      supplierLot: oneOf((p) => p.supplierLot ?? '') || null,
      rack: oneOf((p) => p.rack ?? '') || null,
      notes: input.notes?.trim() || `Put together from ${codes.join(', ')}`,
      sourceType: sameSource ? first.sourceType : 'MERGE',
      sourceId: sameSource ? first.sourceId : null,
      sourceRef: sameSource ? first.sourceRef : null,
      grnLineId: oneOf((p) => p.grnLineId ?? '') || null,
      sourceLineId: oneOf((p) => p.sourceLineId ?? '') || null,
      grade: first.grade,
      brandId: first.brandId,
      createdById: input.userId,
      // As old as the oldest it holds: first in, first out still goes by it.
      createdAt: pkgs.reduce((d, p) => (p.createdAt < d ? p.createdAt : d), first.createdAt),
    },
  })
  for (const p of pkgs) {
    await tx.stockPackage.update({ where: { id: p.id }, data: { status: 'MERGED', qty: 0, mergedIntoId: merged.id } })
    await recordPackageMove(tx, {
      packageId: p.id,
      type: 'MERGED_INTO',
      qty: -Number(p.qty),
      balanceAfter: 0,
      warehouseId: p.warehouseId,
      relatedPackageId: merged.id,
      notes: `Put into ${code} with ${codes.filter((c) => c !== p.code).join(', ')}`,
      userId: input.userId,
    })
  }
  await recordPackageMove(tx, {
    packageId: merged.id,
    type: 'MERGED_FROM',
    qty,
    balanceAfter: qty,
    warehouseId: merged.warehouseId,
    notes: `From ${codes.map((c, i) => `${c} (${round3(Number(pkgs[i].qty))} ${unit})`).join(', ')}`,
    userId: input.userId,
  })
  // Where the new sticker came from: each package put into it, with what it held (docs/16 §2.2).
  await writeLinks(
    tx,
    pkgs.map((p): LinkInput => ({ parentKind: 'PACKAGE', parentCode: p.code, childKind: 'PACKAGE', childCode: code, qty: round3(Number(p.qty)), uom: unit, eventType: 'MERGE', eventId: p.id })),
  )
  return { merged, codes, unit }
}

/**
 * Whether a lot is one the system gave when the material came in — on a
 * purchase receipt (P015-G042-L001-01-26-27), Job Work In (JWLOT-2627-00001-02),
 * opening stock (OPLOT-2627-00001-01), a stock-in (SILOT-2627-00001-01) or a
 * supplier's replacement goods (RPLOT-2627-00001-01) — all in the lots register
 * since 22 Dec 2026. Such a lot is fixed for good: it is not edited on a
 * package, and not typed onto another one.
 */
/** A lot number in a form only the system gives: P015-G042-L001…, JWLOT-…, OPLOT-…, SILOT-…, RPLOT-…. */
export const looksLikeSystemLot = (lotNo: string | null | undefined) => /^\s*(P\d+-G\d+-L\d+|JWLOT-|OPLOT-|SILOT-|RPLOT-)/i.test(lotNo ?? '')

export async function isReceivedLot(db: Pick<Prisma.TransactionClient, 'lot'>, lotNo: string | null | undefined) {
  const v = (lotNo ?? '').trim()
  if (!v) return false
  return !!(await db.lot.findFirst({ where: { lotNumber: { equals: v, mode: 'insensitive' } }, select: { id: true } }))
}

/**
 * A package's details put right — its lot, what kind of package it is, its
 * note — never its quantity (Correct the quantity does that, against the
 * stock). Kept in its history with what it was before; a sticker already
 * printed no longer says the same, so it shows as changed since printed.
 */
export async function editPackage(
  tx: Prisma.TransactionClient,
  input: { id: string; lotNo?: string | null; packType?: PackType | null; notes?: string | null; userId: string | null },
) {
  const pkg = await lockPackage(tx, input.id)
  if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} is no longer in stock, so its details stay as they were.`, 400, 'NOT_IN_STOCK')
  const clean = (v: string | null | undefined) => (v ?? '').trim() || null
  const change: Prisma.StockPackageUpdateInput = {}
  const said: string[] = []
  if (input.lotNo !== undefined && clean(input.lotNo) !== clean(pkg.lotNo)) {
    // A lot given when it came in stays as it was given (5 Dec 2026; every inward since 22 Dec 2026).
    if (await isReceivedLot(tx, pkg.lotNo)) {
      throw new AppError(`${pkg.code} is lot ${pkg.lotNo}, given by the system when it came in. That lot does not change.`, 400, 'LOT_LOCKED')
    }
    if (await isReceivedLot(tx, input.lotNo)) {
      throw new AppError(`${clean(input.lotNo)} is a lot the system gave to other material when it came in, so it cannot be typed onto ${pkg.code}.`, 400, 'LOT_LOCKED')
    }
    // No lot number is ever two lots (22 Dec 2026): one in the system's own form is only ever given by it.
    if (looksLikeSystemLot(input.lotNo)) {
      throw new AppError(`${clean(input.lotNo)} is in the form of a lot the system gives (purchase, Job Work In, opening stock, stock in, replacement goods), so it cannot be typed. Leave the lot to the system.`, 400, 'LOT_LOCKED')
    }
    change.lotNo = clean(input.lotNo)
    said.push(`lot ${pkg.lotNo ?? '—'} → ${clean(input.lotNo) ?? '—'}`)
  }
  if (input.packType && input.packType !== pkg.packType) {
    change.packType = input.packType
    said.push(`${pkg.packType.toLowerCase()} → ${input.packType.toLowerCase()}`)
  }
  if (input.notes !== undefined && clean(input.notes) !== clean(pkg.notes)) {
    change.notes = clean(input.notes)
    said.push(`note ${clean(input.notes) ? `"${clean(input.notes)}"` : 'taken off'}`)
  }
  if (!said.length) throw new AppError('Nothing was changed.', 400, 'NO_CHANGE')
  const updated = await tx.stockPackage.update({ where: { id: pkg.id }, data: change })
  await recordPackageMove(tx, {
    packageId: pkg.id,
    type: 'EDITED',
    qty: 0,
    balanceAfter: Number(pkg.qty),
    warehouseId: pkg.warehouseId,
    notes: said.join('; '),
    userId: input.userId,
  })
  return { pkg: updated, said }
}

/**
 * What a printed sticker no longer says: since it was last printed, its
 * quantity went down or was corrected, it moved store, its lot or kind was
 * corrected, or it came off hold. Each package so changed, with why — to be
 * reprinted, or left as it is (scanning always shows what it holds now).
 */
export const CHANGED_BY: Partial<Record<PackageMoveType, string>> = {
  ISSUED: 'issued from',
  TRANSFERRED: 'moved',
  CORRECTED: 'quantity corrected',
  EDITED: 'details corrected',
  RELEASED: 'taken off hold',
}
export async function changedSincePrint(tx: Prisma.TransactionClient, ids?: string[]): Promise<Map<string, string[]>> {
  if (ids && !ids.length) return new Map()
  const rows = await tx.$queryRaw<Array<{ id: string; type: string }>>`
    SELECT DISTINCT p.id, m.type::text AS type
    FROM ld_erp.stock_packages p
    JOIN ld_erp.stock_package_moves m ON m."packageId" = p.id
    WHERE p.status = 'IN_STOCK' AND p."printCount" > 0 AND m."createdAt" > p."lastPrintedAt"
      AND m.type::text IN ('ISSUED', 'TRANSFERRED', 'CORRECTED', 'EDITED', 'RELEASED')
      ${ids ? Prisma.sql`AND p.id = ANY(${ids})` : Prisma.empty}`
  const out = new Map<string, string[]>()
  for (const r of rows) out.set(r.id, [...(out.get(r.id) ?? []), CHANGED_BY[r.type as PackageMoveType] ?? r.type])
  return out
}
