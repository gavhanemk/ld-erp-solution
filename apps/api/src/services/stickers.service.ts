import { prisma, type Prisma } from '@ld-erp/database'
import type { PackType } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { ITEM_SHADE } from '../lib/fabric'
import { logger } from '../utils/logger'
import { lockedBalanceOf } from './stock.service'
import { replaceRollsAfterRestick, rollNote } from './purchaseRolls.service'
import { customerRollStickerNote } from './customerRolls.service'
import { PUT_BACK_REF } from './sticker/putBack.service'
import {
  createPackages,
  packageRule,
  packageRules,
  positionsOf,
  sharePositions,
  round3,
  stickerDefaultsFrom,
  suggestQtys,
  packTypeOfUnit,
  unitOfPackType,
  looksLikeSystemLot,
  type PackageSource,
} from './package.service'

/*
 * Stickers for stock coming in, made by themselves.
 *
 * The moment a GRN is saved or a stock-in approved, each item's stickers are
 * worked out from the item — its own "qty per sticker", one a roll or box, or
 * one for the lot — and made, ready to print. Nobody has to remember to go and
 * make them; printing happens from "Ready to print" whenever the storekeeper
 * is at the printer.
 */

/** The inward documents stickers are made for. */
// A supplier's replacement goods, on their debit note, since 22 Dec 2026.
export const INWARD_SOURCES = ['GRN', 'STOCK_IN', 'OPENING', 'CUSTOMER_GRN', 'JOB_WORK_RETURN', 'MR_RETURN', 'SUPPLIER_REPLACEMENT'] as const
export type InwardSource = (typeof INWARD_SOURCES)[number]
/** What each one writes on the stock ledger. */
const LEDGER_REF: Record<InwardSource, string> = {
  GRN: 'GRN',
  STOCK_IN: 'STOCK_IN',
  OPENING: 'OPENING_STOCK',
  CUSTOMER_GRN: 'CUSTOMER_GRN',
  JOB_WORK_RETURN: 'JOB_WORK_RETURN',
  MR_RETURN: 'MR_RETURN',
  SUPPLIER_REPLACEMENT: 'PurchaseNote',
}

/** One item's stickers in one store. */
export interface StickerGroup {
  itemId: string
  warehouseId: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId?: string | null
  packType: PackType
  qtys: number[]
  /** A note for each package, in the order of `qtys`: "short width". */
  notesEach?: Array<string | null>
  /** The barcode each package already carries (a customer's roll), in the order of `qtys`. */
  barcodesEach?: Array<string | null>
  /** The purchase roll each package is, in the order of `qtys` (10 Dec 2026). */
  rollIdsEach?: Array<string | null>
  lotNo?: string | null
  notes?: string | null
  grnLineId?: string | null
  /** Keep this pack type and quantity as the item's own, for next time. */
  remember?: boolean
  /** 'R': held stock, rejected at receipt; its stickers are held too. */
  grade?: string
  /**
   * The share it labels (multi-brand phase 5): a brand's earmark, or null
   * for central stock. Left out, the share whose loose stock covers it.
   */
  brandId?: string | null
}

/** An inward document, and — when the document alone cannot say — what came in on it. */
export interface InwardQuery {
  sourceType: InwardSource
  sourceId: string
  /** A requisition can be returned to more than once, and its ledger rows share its id. */
  lines?: Array<{
    itemId: string
    warehouseId: string
    ownership: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId?: string | null
    qty: number
    lotNo?: string | null
  }>
}

/**
 * The share a group of stickers labels (multi-brand phase 5): the one it
 * names; a GRN line's own; else the share whose loose stock covers them,
 * central first. Stickers answer for their own share's stock, so loose stock
 * split between shares is labelled share by share.
 */
async function shareToLabel(
  tx: Prisma.TransactionClient,
  base: { itemId: string; warehouseId: string; ownership: 'OWNED' | 'CUSTOMER_OWNED'; ownerCustomerId: string | null },
  g: StickerGroup,
): Promise<string | null> {
  if (g.brandId !== undefined) return g.brandId
  if (g.grnLineId) return (await tx.gRNLine.findUnique({ where: { id: g.grnLineId }, select: { brandId: true } }))?.brandId ?? null
  if (base.ownership !== 'OWNED') return null
  const total = round3(g.qtys.reduce((s, q) => s + q, 0))
  const fits = (await sharePositions(tx, base))
    .filter((x) => x.loose + 1e-9 >= total)
    .sort((a, b) => Number(b.brandId === null) - Number(a.brandId === null) || b.loose - a.loose)
  // None covers them: central, and the loose check says what is loose there.
  return fits[0]?.brandId ?? null
}

/**
 * Labels one item's stock in one store: the checks every way of making
 * stickers shares. A GRN line may not be labelled past what it brought in;
 * anything else may not be labelled past what is loose.
 */
export async function labelGroup(
  tx: Prisma.TransactionClient,
  g: StickerGroup,
  source: { type: InwardSource | 'STOCK'; id: string | null; ref: string | null },
  userId: string | null,
) {
  const item = await tx.item.findUnique({
    where: { id: g.itemId },
    select: { name: true, categoryId: true, packType: true, packUnit: true, packQty: true, uom: { select: { symbol: true, name: true } } },
  })
  if (!item) throw new AppError('That item does not exist', 404, 'NOT_FOUND')
  const rule = await packageRule(tx, item.categoryId)
  if (!rule.tracked) {
    throw new AppError(
      `${item.name} is not kept in packages: "Track by package" is switched off for ${rule.category} in Masters → Item Categories.`,
      400,
      'NOT_TRACKED',
    )
  }
  const base = {
    itemId: g.itemId,
    warehouseId: g.warehouseId,
    ownership: g.ownership,
    ownerCustomerId: g.ownership === 'CUSTOMER_OWNED' ? (g.ownerCustomerId ?? null) : null,
  }
  // Held to the end of the transaction, before anything is counted: what a
  // GRN line has had stickered, and what is loose, cannot change under us.
  await lockedBalanceOf(tx, base)
  const spot = { ...base, brandId: await shareToLabel(tx, base, g) }
  let sourceType: PackageSource = source.type
  let sourceId = source.id
  let sourceRef = source.ref
  let packUnit: string | null = null
  /*
   * The lot a sticker made by hand carries (22 Dec 2026, the owner: no two inwards share a lot). A lot the system
   * gave goes only onto its own material; one in the system's form that it never gave cannot be typed at all.
   */
  let lotNo = (g.lotNo ?? '').trim() || null
  if (lotNo && !g.grnLineId) {
    const given = await tx.lot.findFirst({ where: { lotNumber: { equals: lotNo, mode: 'insensitive' } }, select: { lotNumber: true, itemId: true } })
    if (given && given.itemId !== g.itemId) {
      throw new AppError(`${given.lotNumber} is a lot the system gave to other material when it came in, so it cannot go on ${item.name}.`, 400, 'LOT_LOCKED')
    }
    if (!given && looksLikeSystemLot(lotNo)) {
      throw new AppError(`${lotNo} is in the form of a lot the system gives, but it never gave it, so it cannot be typed. Leave the lot to the system.`, 400, 'LOT_LOCKED')
    }
    if (given) lotNo = given.lotNumber
  }
  if (g.grnLineId) {
    const line = await tx.gRNLine.findUnique({
      where: { id: g.grnLineId },
      select: { grnId: true, itemId: true, warehouseId: true, acceptedQty: true, batchNumber: true, packType: true, packUnit: true, grn: { select: { grnNumber: true } } },
    })
    if (!line || line.itemId !== g.itemId || line.warehouseId !== g.warehouseId) {
      throw new AppError('That GRN line is not for this item in this store.', 400, 'WRONG_LINE')
    }
    // A receipt line's stickers carry its own lot, whatever was typed (22 Dec 2026).
    if (line.batchNumber) {
      if (lotNo && lotNo.toLowerCase() !== line.batchNumber.toLowerCase()) {
        throw new AppError(`${line.grn.grnNumber}'s ${item.name} is lot ${line.batchNumber}, given when it came in, so its stickers carry that lot, not ${lotNo}.`, 400, 'LOT_LOCKED')
      }
      lotNo = line.batchNumber
    }
    // Each roll once: not the parts split off it, nor one made by putting rolls together.
    const done = await tx.stockPackage.aggregate({ where: { grnLineId: g.grnLineId, parentId: null, status: { not: 'VOID' }, mergedFrom: { none: {} } }, _sum: { initialQty: true } })
    const left = round3(Number(line.acceptedQty) - Number(done._sum.initialQty ?? 0))
    const total = round3(g.qtys.reduce((s, q) => s + q, 0))
    if (total > left + 1e-9) {
      throw new AppError(`Only ${left} ${item.uom?.symbol ?? ''} of ${item.name} on this GRN is still to be labelled, not ${total}.`, 400, 'OVER_GRN')
    }
    sourceType = 'GRN'
    sourceId = line.grnId
    sourceRef = line.grn.grnNumber
    // Packed as the receipt said: its stickers carry the unit's name ("Lump").
    if (line.packType === g.packType) packUnit = line.packUnit
  }
  // Else packed as the item usually is: the unit's name its item or category picked.
  if (!packUnit) {
    const usual = stickerDefaultsFrom(item, rule)
    if (usual.packType === g.packType) packUnit = usual.packUnit
  }
  const created = await createPackages(tx, {
    spot,
    packType: g.packType,
    packUnit,
    qtys: g.qtys,
    notesEach: g.notesEach,
    barcodesEach: g.barcodesEach,
    rollIdsEach: g.rollIdsEach,
    lotNo,
    notes: g.notes,
    sourceType,
    sourceId,
    sourceRef,
    grnLineId: g.grnLineId ?? null,
    userId,
    unit: item.uom?.symbol ?? '',
    itemName: item.name,
    grade: g.grade ?? 'A',
  })
  // "Remember for this item": what one package is, and — when they were all
  // the same, give or take a smaller last one — how much a sticker holds.
  if (g.remember) {
    const head = g.qtys.slice(0, -1)
    const same = head.every((q) => q === g.qtys[0]) && g.qtys[g.qtys.length - 1] <= g.qtys[0]
    await tx.item.update({
      where: { id: g.itemId },
      data: { packType: g.packType, packUnit: packUnit ?? unitOfPackType(g.packType), packQty: same && g.qtys.length > 1 ? g.qtys[0] : null },
    })
  }
  return created
}

/**
 * Keeps how an item came packed — 10 packets of 50, give or take a smaller
 * last one — as its own qty per sticker and pack type, where it has none
 * yet. What the item already has is never changed: that is set on purpose.
 */
export async function learnPackSize(tx: Prisma.TransactionClient, itemId: string, qtys: number[], packType: PackType, packUnit?: string | null) {
  if (qtys.length < 2) return
  const first = qtys[0]
  const same = qtys.slice(0, -1).every((q) => q === first) && qtys[qtys.length - 1] <= first
  if (!same || !(first > 0)) return
  await tx.item.updateMany({ where: { id: itemId, packQty: null }, data: { packQty: first } })
  await tx.item.updateMany({ where: { id: itemId, packType: null }, data: { packType, packUnit: packUnit || unitOfPackType(packType) } })
}

/** The number printed on a sticker for the document its stock came in on. */
export async function sourceRefOf(type: InwardSource, id: string): Promise<string | null> {
  switch (type) {
    case 'GRN':
      return (await prisma.gRN.findUnique({ where: { id }, select: { grnNumber: true } }))?.grnNumber ?? null
    case 'STOCK_IN':
      return (await prisma.stockAdjustment.findUnique({ where: { id }, select: { adjustmentNumber: true } }))?.adjustmentNumber ?? null
    case 'OPENING':
      return 'Opening stock'
    case 'CUSTOMER_GRN':
      return (await prisma.customerGRN.findUnique({ where: { id }, select: { grnNumber: true } }))?.grnNumber ?? null
    case 'JOB_WORK_RETURN':
      return (await prisma.jobWorkReturn.findUnique({ where: { id }, select: { returnNumber: true } }))?.returnNumber ?? null
    case 'MR_RETURN':
      return (await prisma.materialRequisition.findUnique({ where: { id }, select: { mrNumber: true } }))?.mrNumber ?? null
    case 'SUPPLIER_REPLACEMENT':
      return (await prisma.purchaseNote.findUnique({ where: { id }, select: { noteNumber: true } }))?.noteNumber ?? null
  }
}

type Came = {
  itemId: string
  warehouseId: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  qty: number
  lotNo: string | null
  grnLineId: string | null
  /** How a GRN line came packed — 5 bundles of 100 — when the receipt said. */
  packType?: PackType | null
  packQtys?: number[]
  /** A note on each of those packages, in the same order. */
  packNotes?: string[]
  /** The barcode each of those packages already carries (a customer's roll), in the same order. */
  barcodesEach?: Array<string | null>
  /** The purchase roll each of those packages is (10 Dec 2026), in the same order. */
  rollIdsEach?: string[]
  /** 'R' for what came in held (rejected at a customer's receipt). */
  grade?: string
  /** The share it came in on: a brand's, or null for central. */
  brandId?: string | null
}

/** What came in on one inward document: its GRN lines, the lines given, or its rows on the stock ledger. */
async function whatCameIn(data: InwardQuery): Promise<Came[]> {
  if (data.sourceType === 'GRN') {
    const lines = await prisma.gRNLine.findMany({
      where: { grnId: data.sourceId, acceptedQty: { gt: 0 } },
      select: {
        id: true,
        itemId: true,
        warehouseId: true,
        acceptedQty: true,
        batchNumber: true,
        packType: true,
        packQtys: true,
        packNotes: true,
        brandId: true,
        // Its rolls, and whether each already has a sticker (10 Dec 2026).
        rolls: {
          orderBy: { sortOrder: 'asc' },
          select: { id: true, qty: true, note: true, _count: { select: { packages: { where: { status: { not: 'VOID' } } } } } },
        },
      },
      orderBy: { id: 'asc' },
    })
    return lines.map((l) => {
      // A line with rolls: a sticker for each roll that has none yet, linked to it.
      const waiting = l.rolls.filter((r) => r._count.packages === 0)
      return {
        brandId: l.brandId,
        itemId: l.itemId,
        warehouseId: l.warehouseId,
        ownership: 'OWNED' as const,
        ownerCustomerId: null,
        qty: Number(l.acceptedQty),
        lotNo: l.batchNumber,
        grnLineId: l.id,
        packType: l.packType,
        ...(l.rolls.length
          ? { packQtys: waiting.map((r) => Number(r.qty)), packNotes: waiting.map((r) => rollNote(r) ?? ''), rollIdsEach: waiting.map((r) => r.id) }
          : { packQtys: l.packQtys.map(Number), packNotes: l.packNotes }),
      }
    })
  }
  if (data.lines?.length) {
    return data.lines.map((l) => ({ ...l, ownerCustomerId: l.ownerCustomerId ?? null, lotNo: l.lotNo ?? null, grnLineId: null }))
  }
  // Every inward writes its rows on the ledger, so that is where to read it.
  const rows = await prisma.stockLedger.findMany({
    where: { referenceType: LEDGER_REF[data.sourceType], referenceId: data.sourceId, inQty: { gt: 0 }, sizeId: null },
    select: { itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, inQty: true, batchNumber: true, grade: true, brandId: true },
    orderBy: { createdAt: 'asc' },
  })
  const byKey = new Map<string, Came>()
  for (const r of rows) {
    const key = [r.itemId, r.warehouseId, r.ownership, r.ownerCustomerId ?? '', r.batchNumber ?? '', r.grade, r.brandId ?? ''].join('|')
    const had = byKey.get(key)
    if (had) had.qty = round3(had.qty + Number(r.inQty))
    else
      byKey.set(key, {
        itemId: r.itemId,
        warehouseId: r.warehouseId,
        ownership: r.ownership,
        ownerCustomerId: r.ownerCustomerId,
        qty: Number(r.inQty),
        lotNo: r.batchNumber,
        grnLineId: null,
        grade: r.grade,
        brandId: r.brandId,
      })
  }
  const came = [...byKey.values()]
  if (data.sourceType === 'CUSTOMER_GRN') await withCustomerRolls(data.sourceId, came)
  return came
}

/**
 * A customer's receipt with its rolls listed (28 Nov 2026): a sticker a roll,
 * carrying the customer's own barcode and the roll's metres, with its design
 * and lot as the note — so scanning their barcode finds the roll. A line with
 * part of it rejected keeps the usual stickers: which rolls were rejected is
 * not recorded, so its rolls cannot be told apart. Since 3 Dec 2026 a roll may
 * be listed without its barcode (it gets our own code) or its metres (then the
 * whole line keeps the usual stickers, to be split into rolls in the store).
 */
async function withCustomerRolls(grnId: string, came: Came[]) {
  const lines = await prisma.customerGRNLine.findMany({
    where: { grnId, rolls: { some: {} } },
    select: {
      itemId: true,
      rejectedQty: true,
      packUom: { select: { name: true } },
      rolls: { orderBy: { sortOrder: 'asc' }, select: { barcode: true, meters: true, designNo: true, lotNo: true, rollKey: true, note: true } },
    },
  })
  if (!lines.length) return
  // Two packages cannot share a barcode: one already on a package stays off this one.
  const taken = new Set(
    (
      await prisma.stockPackage.findMany({
        where: { barcode: { in: lines.flatMap((l) => l.rolls.flatMap((r) => [r.barcode, r.rollKey]).filter((b): b is string => !!b)) } },
        select: { barcode: true },
      })
    ).map((p) => p.barcode),
  )
  for (const line of lines) {
    if (Number(line.rejectedQty) > 0) continue
    if (line.rolls.some((r) => r.meters == null)) continue
    const c = came.find((x) => x.itemId === line.itemId && (x.grade ?? 'A') === 'A')
    if (!c) continue
    // What it came packed in, where receiving said (5 Dec 2026): a box gets box stickers. Rolls before that.
    c.packType = line.packUom ? packTypeOfUnit(line.packUom.name) : 'ROLL'
    c.packQtys = line.rolls.map((r) => Number(r.meters))
    // The customer's own barcode where the roll has one; otherwise its key from
    // receiving (JWLOT-2627-00001-02-01, 5 Dec 2026), so scanning the sticker finds the
    // roll. A key under the customer's barcode goes in the note instead.
    const barcodeOf = (r: (typeof line.rolls)[number]) =>
      r.barcode && !taken.has(r.barcode) ? r.barcode : r.rollKey && !taken.has(r.rollKey) ? r.rollKey : null
    // Design, lot, the key when not its barcode, then the roll's own note (18 Dec 2026): one rule with Roll details.
    c.packNotes = line.rolls.map((r) => customerRollStickerNote(r, barcodeOf(r)) ?? '')
    c.barcodesEach = line.rolls.map(barcodeOf)
  }
}

/**
 * What came in on one inward document, as stickers: one row per item and
 * store, with how much can still have stickers and the stickers it gets — the
 * item's own setting, or one a roll or box, or one for the lot.
 */
export async function planStickers(data: InwardQuery) {
  const sourceRef = await sourceRefOf(data.sourceType, data.sourceId)
  if (!sourceRef) throw new AppError('That document does not exist', 404, 'NOT_FOUND')
  const came = await whatCameIn(data)

  const [items, stores, owners] = await Promise.all([
    prisma.item.findMany({
      where: { id: { in: [...new Set(came.map((c) => c.itemId))] } },
      select: { id: true, code: true, name: true, ...ITEM_SHADE, categoryId: true, packType: true, packQty: true, contentQty: true, contentUnit: true, uom: { select: { symbol: true, name: true } } },
    }),
    prisma.warehouse.findMany({ where: { id: { in: [...new Set(came.map((c) => c.warehouseId))] } }, select: { id: true, name: true } }),
    prisma.customer.findMany({
      where: { id: { in: came.map((c) => c.ownerCustomerId).filter((x): x is string => !!x) } },
      select: { id: true, name: true },
    }),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const storeOf = new Map(stores.map((w) => [w.id, w.name]))
  const ownerOf = new Map(owners.map((c) => [c.id, c.name]))
  const spotOf = (c: Came) => ({ itemId: c.itemId, warehouseId: c.warehouseId, ownership: c.ownership, ownerCustomerId: c.ownerCustomerId, brandId: c.brandId ?? null })
  // Read for every line at once: rules, positions, and what this document has
  // had labelled already — a second look at the same GRN offers only the rest.
  const [ruleOf, positionOf, byLine, bySpot] = await Promise.all([
    packageRules(prisma),
    positionsOf(prisma, came.map(spotOf)),
    prisma.stockPackage.groupBy({
      by: ['grnLineId'],
      where: { grnLineId: { in: came.map((c) => c.grnLineId).filter((x): x is string => !!x) }, parentId: null, status: { not: 'VOID' }, mergedFrom: { none: {} } },
      _sum: { initialQty: true },
    }),
    prisma.stockPackage.groupBy({
      by: ['itemId', 'warehouseId', 'ownership', 'ownerCustomerId', 'grade', 'brandId'],
      where: { sourceType: data.sourceType, sourceId: data.sourceId, status: { not: 'VOID' } },
      _sum: { initialQty: true },
    }),
  ])
  const doneByLine = new Map(byLine.map((r) => [r.grnLineId, Number(r._sum.initialQty ?? 0)]))
  const spotKey = (x: { itemId: string; warehouseId: string; ownership: string; ownerCustomerId: string | null; grade?: string; brandId?: string | null }) =>
    [x.itemId, x.warehouseId, x.ownership, x.ownerCustomerId ?? '', x.grade ?? 'A', x.brandId ?? ''].join('|')
  const doneBySpot = new Map(bySpot.map((r) => [spotKey(r), Number(r._sum.initialQty ?? 0)]))
  // What this document put back on the stickers it went out on (22 Dec 2026) is labelled already: not stickered again.
  const putBackRef = (PUT_BACK_REF as Record<string, string>)[data.sourceType]
  if (putBackRef) {
    const back = await prisma.stockPackageMove.findMany({
      where: { type: 'RETURNED', referenceType: putBackRef, referenceId: data.sourceId },
      select: { qty: true, package: { select: { itemId: true, warehouseId: true, ownership: true, ownerCustomerId: true, grade: true, brandId: true } } },
    })
    for (const m of back) doneBySpot.set(spotKey(m.package), round3((doneBySpot.get(spotKey(m.package)) ?? 0) + Number(m.qty)))
  }

  // Lots Job Work In receiving gave: shown, not edited (5 Dec 2026).
  const wanted = [...new Set(came.map((c) => c.lotNo).filter((x): x is string => !!x))]
  const received = new Set(wanted.length ? (await prisma.lot.findMany({ where: { lotNumber: { in: wanted } }, select: { lotNumber: true } })).map((l) => l.lotNumber) : [])

  const targets = []
  const untracked: Array<{ itemId: string; code: string; name: string; category: string }> = []
  for (const c of came) {
    const item = itemOf.get(c.itemId)
    if (!item) continue
    const d = stickerDefaultsFrom(item, ruleOf(item.categoryId))
    if (!d.tracked) {
      if (!untracked.some((u) => u.itemId === item.id)) untracked.push({ itemId: item.id, code: item.code, name: item.name, category: d.category })
      continue
    }
    const done = c.grnLineId ? (doneByLine.get(c.grnLineId) ?? 0) : (doneBySpot.get(spotKey(c)) ?? 0)
    const pos = positionOf(spotOf(c))
    const max = round3(Math.min(c.qty - done, pos.loose))
    if (max <= 0.0005) continue
    // "5 bundles of 100" typed on the receipt: a sticker a bundle, as long as
    // none has one yet and they add up to what is to be stickered. A line's
    // rolls list only the rolls still without one, so those go on regardless.
    const packs =
      c.packQtys?.length && (done <= 0.0005 || c.rollIdsEach?.length) && Math.abs(round3(c.packQtys.reduce((x, q) => x + q, 0)) - max) <= 0.0005
        ? c.packQtys
        : null
    targets.push({
      key: c.grnLineId ?? [c.itemId, c.warehouseId, c.ownership, c.ownerCustomerId ?? '', c.lotNo ?? '', c.grade ?? 'A', c.brandId ?? ''].join('|'),
      grade: c.grade ?? 'A',
      brandId: c.brandId ?? null,
      itemId: c.itemId,
      itemCode: item.code,
      item: item.name,
      designNo: item.designNo,
      color: item.color,
      styleId: item.styleId,
      unit: item.uom?.symbol ?? '',
      warehouseId: c.warehouseId,
      store: storeOf.get(c.warehouseId) ?? '',
      ownership: c.ownership,
      ownerCustomerId: c.ownerCustomerId,
      owner: c.ownerCustomerId ? (ownerOf.get(c.ownerCustomerId) ?? null) : null,
      lotNo: c.lotNo,
      lotLocked: !!c.lotNo && received.has(c.lotNo),
      grnLineId: c.grnLineId,
      max,
      packType: (packs && c.packType) || d.packType,
      perPack: d.perPack,
      remembered: item.packType != null || item.packQty != null,
      /** Packed as typed on the receipt, for an item with no qty per sticker yet: kept on the item after (see autoStickers). */
      learnPack: Boolean(packs) && !(item.packQty != null && Number(item.packQty) > 0),
      /** What the document brought in, before any stickers: rechecked under the lock. */
      came: c.qty,
      // What one unit holds, for the sentence: "1 box on each (144 pcs)".
      content: item.contentQty && Number(item.contentQty) > 0 ? { each: Number(item.contentQty), unit: item.contentUnit || 'pcs' } : null,
      qtys: packs ?? suggestQtys(max, d.perPack),
      /** Each package's note, when the receipt gave its sizes. */
      notesEach: packs ? (c.packNotes ?? []) : undefined,
      /** Each package's own barcode, when the receipt listed the customer's rolls. */
      barcodesEach: packs ? c.barcodesEach : undefined,
      /** Each package's purchase roll, when the receipt listed its rolls. */
      rollIdsEach: packs ? c.rollIdsEach : undefined,
    })
  }
  return { sourceType: data.sourceType, sourceId: data.sourceId, sourceRef, targets, untracked }
}

/**
 * Makes the stickers for what came in on a document, by the item rules, with
 * nobody asked. Called straight after a GRN is saved, a stock-in approved and
 * the rest. Never throws: the stock is in whatever happens here, and anything
 * missed still shows under "No stickers".
 */
export async function autoStickers(query: InwardQuery, userId: string | null): Promise<{ count: number; ids: string[]; sourceRef: string | null }> {
  try {
    const plan = await planStickers(query)
    const targets = plan.targets.filter((t) => t.qtys.length)
    if (!targets.length) return { count: 0, ids: [], sourceRef: plan.sourceRef }
    const created = await prisma.$transaction(
      async (tx) => {
        const all = []
        for (const t of targets) {
          // Counted again now the stock is locked: a second "Print stickers"
          // pressed at the same moment has to see the first one's stickers,
          // or the same 12 rolls get 24.
          const spot = { itemId: t.itemId, warehouseId: t.warehouseId, ownership: t.ownership, ownerCustomerId: t.ownerCustomerId }
          await lockedBalanceOf(tx, spot)
          const done = await tx.stockPackage.aggregate({
            where: t.grnLineId
              ? { grnLineId: t.grnLineId, parentId: null, status: { not: 'VOID' }, mergedFrom: { none: {} } }
              : { ...spot, brandId: t.brandId, grade: t.grade, sourceType: query.sourceType, sourceId: query.sourceId, status: { not: 'VOID' }, mergedFrom: { none: {} } },
            _sum: { initialQty: true },
          })
          const remaining = round3(t.came - Number(done._sum.initialQty ?? 0))
          if (remaining <= 0.0005) continue
          const planned = round3(t.qtys.reduce((s, q) => s + q, 0))
          if (remaining < planned - 1e-9) {
            t.qtys = suggestQtys(remaining, t.perPack)
            // Sizes worked out again no longer line up with the receipt's notes, nor its rolls.
            t.notesEach = undefined
            t.barcodesEach = undefined
            t.rollIdsEach = undefined
          }
          all.push(
            ...(await labelGroup(
              tx,
              {
                itemId: t.itemId,
                warehouseId: t.warehouseId,
                ownership: t.ownership,
                ownerCustomerId: t.ownerCustomerId,
                packType: t.packType,
                qtys: t.qtys,
                notesEach: t.notesEach,
                barcodesEach: t.barcodesEach,
                rollIdsEach: t.rollIdsEach,
                lotNo: t.lotNo,
                grnLineId: t.grnLineId,
                grade: t.grade,
                brandId: t.brandId,
              },
              { type: query.sourceType, id: query.sourceId, ref: plan.sourceRef },
              userId,
            )),
          )
          // "10 packets of 50" typed on the receipt, for an item with no qty
          // per sticker yet: the item keeps it, so the next receipt of it is
          // stickered a packet each by itself.
          if (t.learnPack) {
            // With the unit's name the receipt gave it ("Lump"), when it was packed as that.
            const line = t.grnLineId ? await tx.gRNLine.findUnique({ where: { id: t.grnLineId }, select: { packType: true, packUnit: true } }) : null
            await learnPackSize(tx, t.itemId, t.qtys, t.packType, line?.packType === t.packType ? line.packUnit : null)
          }
        }
        return all
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
    return { count: created.length, ids: created.map((c) => c.id), sourceRef: plan.sourceRef }
  } catch (err) {
    logger.warn(`Stickers were not made for ${query.sourceType} ${query.sourceId}: ${err instanceof Error ? err.message : String(err)}`)
    return { count: 0, ids: [], sourceRef: null }
  }
}

/** " 12 stickers made, ready to print." — added to the message of whatever brought the stock in. */
export const stickersNote = (count: number) => (count > 0 ? ` ${count} ${count === 1 ? 'sticker' : 'stickers'} made, ready to print.` : '')

/**
 * A document's stock going out again — a GRN cancelled or deleted, a
 * customer's receipt cancelled: its stickers still in stock are withdrawn, so
 * none is left on the books for goods that are not there. Inside the cancel's
 * own transaction, so the two cannot come apart.
 */
export async function withdrawStickers(
  tx: Prisma.TransactionClient,
  source: { type: InwardSource; id: string; ref: string },
  reason: string,
  userId: string | null,
): Promise<number> {
  // Its own stickers, and every one split from them since: a roll cut in two
  // is still the receipt's goods, and must not stay on the rack without them.
  // Only in the stores it came into: the cancel takes stock out of those, and
  // a piece already sent on to another store is not part of it.
  const [own, came] = await Promise.all([
    tx.stockPackage.findMany({ where: { sourceType: source.type, sourceId: source.id }, select: { id: true } }),
    tx.stockLedger.findMany({ where: { referenceId: source.id, inQty: { gt: 0 } }, select: { warehouseId: true }, distinct: ['warehouseId'] }),
  ])
  const stores = came.map((r) => r.warehouseId)
  const family = new Set(own.map((p) => p.id))
  for (let parents = [...family]; parents.length; ) {
    const children = await tx.stockPackage.findMany({ where: { parentId: { in: parents } }, select: { id: true } })
    parents = children.map((c) => c.id).filter((id) => !family.has(id))
    parents.forEach((id) => family.add(id))
  }
  // Locked, then read: a roll being scanned out at this moment either goes
  // first and is not withdrawn, or waits and finds it withdrawn.
  if (family.size) await tx.$queryRaw`SELECT id FROM ld_erp.stock_packages WHERE id = ANY(${[...family]}::text[]) FOR UPDATE`
  const live = await tx.stockPackage.findMany({
    where: { id: { in: [...family] }, status: 'IN_STOCK', warehouseId: { in: stores } },
    select: { id: true, qty: true, warehouseId: true, barcode: true },
  })
  // A customer's receipt cancelled (22 Dec 2026): the barcodes on their rolls are freed with it, so the receipt that
  // puts it right labels the same rolls under the same barcodes, and a scan finds the live sticker, not this one.
  const freeBarcodes = source.type === 'CUSTOMER_GRN'
  for (const p of live) {
    await tx.stockPackage.update({ where: { id: p.id }, data: { status: 'VOID', qty: 0, ...(freeBarcodes && p.barcode ? { barcode: null } : {}) } })
    await tx.stockPackageMove.create({
      data: {
        packageId: p.id,
        type: 'VOIDED',
        qty: -Number(p.qty),
        balanceAfter: 0,
        warehouseId: p.warehouseId,
        referenceType: source.type,
        referenceId: source.id,
        referenceNumber: source.ref,
        notes: freeBarcodes && p.barcode ? `${reason} (its barcode ${p.barcode} freed for the receipt that puts it right)` : reason,
        createdById: userId,
      },
    })
  }
  return live.length
}

/**
 * What each item's stickers will be when it comes in, for the receipt form to
 * say before saving: whether it gets stickers at all, what one package is, and
 * how much one holds by the item's rule.
 */
export async function packDefaults(itemIds: string[]) {
  const ids = [...new Set(itemIds)]
  const [items, ruleOf] = await Promise.all([
    prisma.item.findMany({
      where: { id: { in: ids } },
      select: { id: true, categoryId: true, packType: true, packUnit: true, packQty: true, uom: { select: { symbol: true, name: true } } },
    }),
    packageRules(prisma),
  ])
  return new Map(
    items.map((i) => {
      const d = stickerDefaultsFrom(i, ruleOf(i.categoryId))
      return [i.id, { tracked: d.tracked, packType: d.packType, packUnit: d.packUnit, perPack: d.perPack }]
    }),
  )
}

/**
 * GRN lines whose packages were changed on a correction — 1 sticker for 500
 * becomes 5 bundles of 100: their stickers come off, to be made again from the
 * new packages, as long as every one is still whole on the rack. Once one has
 * been issued from or split, the stock has moved on and they are left alone.
 */
export async function repackGrnStickers(
  tx: Prisma.TransactionClient,
  grn: { id: string; grnNumber: string },
  lineIds: string[],
  userId: string | null,
): Promise<number> {
  let withdrawn = 0
  for (const lineId of lineIds) {
    const list = await tx.stockPackage.findMany({
      where: { grnLineId: lineId, status: { not: 'VOID' } },
      select: { id: true, qty: true, initialQty: true, status: true, warehouseId: true, children: { select: { id: true } } },
    })
    const whole = list.every((p) => p.status === 'IN_STOCK' && Math.abs(Number(p.qty) - Number(p.initialQty)) < 1e-9 && !p.children.length)
    if (!list.length || !whole) continue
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
          notes: `${grn.grnNumber} corrected: packed differently, stickers made again`,
          createdById: userId,
        },
      })
      withdrawn++
    }
  }
  return withdrawn
}

/**
 * Stickers made again in the sizes somebody chose: 1 sticker of 500 mtr
 * becomes 3 of 200, 150 and 150, or 7 bundles of whatever they hold. The old
 * ones come off and new ones go on for exactly the same stock, so nothing in
 * the store changes — only how it is labelled. Only stickers still whole on the
 * rack can be changed: once one has been issued from or split, the stock has
 * moved on. When they were all a GRN line's stickers, the line's packages are
 * corrected to match.
 */
export async function restickStickers(
  tx: Prisma.TransactionClient,
  ids: string[],
  qtys: number[],
  packType: PackType | null,
  userId: string | null,
  /** A note on each new sticker, in the order of `qtys`. */
  notes?: string[],
  /**
   * Stickers for part of the stock, or none: what they do not cover stays in
   * the store without a sticker (loose), to label later from No stickers.
   */
  leaveLoose = false,
) {
  const list = await tx.stockPackage.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      code: true,
      brandId: true,
      itemId: true,
      warehouseId: true,
      ownership: true,
      ownerCustomerId: true,
      qty: true,
      initialQty: true,
      status: true,
      packType: true,
      packUnit: true,
      lotNo: true,
      supplierLot: true,
      rack: true,
      notes: true,
      sourceType: true,
      sourceId: true,
      sourceRef: true,
      grnLineId: true,
      sourceLineId: true,
      grnRollId: true,
      children: { select: { id: true } },
      item: { select: { name: true, uom: { select: { symbol: true } } } },
    },
    orderBy: { code: 'asc' },
  })
  if (list.length !== new Set(ids).size) throw new AppError('Some of those stickers no longer exist. Refresh and try again.', 404, 'NOT_FOUND')
  const first = list[0]
  const sameGroup = (p: (typeof list)[number]) =>
    p.itemId === first.itemId &&
    p.warehouseId === first.warehouseId &&
    p.ownership === first.ownership &&
    (p.ownerCustomerId ?? null) === (first.ownerCustomerId ?? null) &&
    p.sourceType === first.sourceType &&
    (p.sourceId ?? null) === (first.sourceId ?? null) &&
    (p.grnLineId ?? null) === (first.grnLineId ?? null) &&
    (p.sourceLineId ?? null) === (first.sourceLineId ?? null) &&
    (p.brandId ?? null) === (first.brandId ?? null)
  if (!list.every(sameGroup)) throw new AppError('Those stickers are not all the same item from the same delivery. Change them one line at a time.', 400, 'MIXED')

  // Labelled again on the share they are on (multi-brand phase 5).
  const spot = { itemId: first.itemId, warehouseId: first.warehouseId, ownership: first.ownership, ownerCustomerId: first.ownerCustomerId, brandId: first.brandId }
  await lockedBalanceOf(tx, spot)
  // Read again under the lock: nothing may have been issued from them meanwhile.
  const now = await tx.stockPackage.findMany({ where: { id: { in: ids } }, select: { code: true, qty: true, initialQty: true, status: true, children: { select: { id: true } } } })
  const used = now.find((p) => p.status !== 'IN_STOCK' || Math.abs(Number(p.qty) - Number(p.initialQty)) > 1e-9 || p.children.length)
  if (used) throw new AppError(`${used.code} has already been issued from, moved or split, so these stickers can no longer be changed.`, 400, 'USED')

  const unit = first.item.uom?.symbol ?? ''
  const total = round3(now.reduce((s, p) => s + Number(p.qty), 0))
  const wanted = qtys.map(round3)
  const sum = round3(wanted.reduce((s, q) => s + q, 0))
  // Opening stock is packed in full or not at all: new stickers for all of it, or all taken off.
  if (first.sourceType === 'OPENING' && leaveLoose && sum > 0.0005 && Math.abs(sum - total) > 0.0005) {
    throw new AppError(
      `Opening stock is packed in full or not at all: the new stickers add up to ${sum} ${unit}, but these hold ${total} ${unit}. Make them match, or take the stickers off (packaging pending).`,
      400,
      'NOT_MATCHING',
    )
  }
  if (leaveLoose ? sum > total + 0.0005 : Math.abs(sum - total) > 0.0005) {
    throw new AppError(
      leaveLoose
        ? `The new stickers add up to ${sum} ${unit}, more than the ${total} ${unit} these hold.`
        : `The new stickers add up to ${sum} ${unit}, but these hold ${total} ${unit}. Make them match.`,
      400,
      'NOT_MATCHING',
    )
  }

  // The unit's name stays while the kind of package does; a new kind prints its own word.
  const packUnit = !packType || packType === first.packType ? first.packUnit : null
  // The new stickers first, so each old one can say what replaced it.
  const created = wanted.length ? await createPackages(tx, {
    spot,
    packType: packType ?? first.packType,
    packUnit,
    qtys: wanted,
    notesEach: notes,
    lotNo: first.lotNo,
    supplierLot: list.every((p) => p.supplierLot === first.supplierLot) ? first.supplierLot : null,
    // Still on the rack the old stickers were on, when they were all on one.
    rack: list.every((p) => p.rack === first.rack) ? first.rack : null,
    notes: first.notes,
    sourceType: first.sourceType as PackageSource,
    sourceId: first.sourceId,
    sourceRef: first.sourceRef,
    grnLineId: first.grnLineId,
    sourceLineId: first.sourceLineId,
    userId,
    // The same stock, labelled again: it is not loose, it was in the old stickers.
    fromPackage: true,
    unit,
    itemName: first.item.name,
  }) : []
  const leftLoose = round3(total - sum)
  const into = created.length ? `${created.length} new: ${created.map((c) => c.code).join(', ')}` : 'none'
  for (const p of list) {
    await tx.stockPackage.update({ where: { id: p.id }, data: { status: 'VOID', qty: 0 } })
    await tx.stockPackageMove.create({
      data: {
        packageId: p.id,
        type: 'VOIDED',
        qty: -Number(p.qty),
        balanceAfter: 0,
        warehouseId: p.warehouseId,
        referenceType: p.sourceType,
        referenceId: p.sourceId,
        referenceNumber: p.sourceRef,
        notes: `Stickers changed: ${list.length} made into ${into}${leftLoose > 0 ? `; ${leftLoose} ${unit} left without a sticker` : ''}`,
        createdById: userId,
      },
    })
  }

  // Every sticker of a GRN line changed: the receipt says how it came packed.
  if (first.grnLineId) {
    const line = await tx.gRNLine.findUnique({ where: { id: first.grnLineId }, select: { acceptedQty: true } })
    const others = await tx.stockPackage.count({ where: { grnLineId: first.grnLineId, status: { not: 'VOID' }, id: { notIn: created.map((c) => c.id) } } })
    if (line && !others && Math.abs(Number(line.acceptedQty) - sum) <= 0.0005) {
      await tx.gRNLine.update({ where: { id: first.grnLineId }, data: { packQtys: wanted, packType: packType ?? first.packType, packUnit, packNotes: notes?.some((n) => n.trim()) ? wanted.map((_, n) => notes[n]?.trim() ?? '') : [] } })
      // Its rolls are the new stickers now, numbered next in the lot (10 Dec 2026).
      await replaceRollsAfterRestick(tx, first.grnLineId, created.map((c) => c.id))
      // And the item keeps it, where it has no qty per sticker yet.
      await learnPackSize(tx, first.itemId, wanted, packType ?? first.packType, packUnit)
    } else if (created.length && first.grnRollId && list.every((p) => p.grnRollId === first.grnRollId)) {
      // One roll's stickers changed, not the line's: the new ones are still that roll, as a split's pieces are.
      await tx.stockPackage.updateMany({ where: { id: { in: created.map((c) => c.id) } }, data: { grnRollId: first.grnRollId } })
    }
  }
  return { created, before: list.map((p) => p.code), unit, leftLoose }
}

/**
 * A GRN corrected: no line may keep stickers for more than it now brought in.
 * The newest stickers still whole come off first, until what is stickered
 * fits; the automatic stickers afterwards make any the line is now short of.
 */
export async function trimGrnStickers(tx: Prisma.TransactionClient, grn: { id: string; grnNumber: string }, userId: string | null): Promise<number> {
  const lines = await tx.gRNLine.findMany({ where: { grnId: grn.id }, select: { id: true, acceptedQty: true } })
  const accepted = new Map(lines.map((l) => [l.id, Number(l.acceptedQty)]))
  const stickers = await tx.stockPackage.findMany({
    where: { sourceType: 'GRN', sourceId: grn.id, status: { not: 'VOID' } },
    select: { id: true, grnLineId: true, initialQty: true, qty: true, status: true, warehouseId: true },
    orderBy: { createdAt: 'desc' },
  })
  let withdrawn = 0
  const byLine = new Map<string, typeof stickers>()
  for (const p of stickers) byLine.set(p.grnLineId ?? '', [...(byLine.get(p.grnLineId ?? '') ?? []), p])
  for (const [lineId, list] of byLine) {
    // A line taken off the receipt brought in nothing.
    const allowed = accepted.get(lineId) ?? 0
    let stickered = round3(list.reduce((s, p) => s + Number(p.initialQty), 0))
    for (const p of list) {
      if (stickered <= allowed + 1e-9) break
      // Only a whole one: a sticker already issued from is stock that moved on.
      if (p.status !== 'IN_STOCK' || Number(p.qty) < Number(p.initialQty) - 1e-9) continue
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
          notes: `${grn.grnNumber} corrected to less than its stickers held`,
          createdById: userId,
        },
      })
      stickered = round3(stickered - Number(p.initialQty))
      withdrawn++
    }
  }
  return withdrawn
}
