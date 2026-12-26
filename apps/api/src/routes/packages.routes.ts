import { assertLineQtyFitsUnits, assertQtyFitsUnits } from '../services/unitQuantity.service'
import { Router } from 'express'
import { z } from 'zod'
import { prisma, type Prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import type { NextFunction, Response } from 'express'

/**
 * A guard for work that belongs to another screen as well as this one: allowed
 * with the action on any of the screens named. Issuing a roll by scan is an
 * issue against a requisition, so a store keeper who may issue requisitions
 * (Material Requisitions: Edit) may issue by scan too, and one who may only
 * label stock (Stickers & Scan: Edit) may not issue by it; the labels window
 * after an issue, a transfer or a return is part of that document's work.
 */
const allowedOnAnyOf =
  (screens: string[], action: string, what: string) => (req: AuthRequest, res: Response, next: NextFunction) => {
    if (screens.some((k) => userCan(req.user, k, action))) return next()
    return res.status(403).json({
      success: false,
      message: `Your role does not allow you to ${what}. Ask an administrator to change it in Settings → People.`,
      code: 'FORBIDDEN',
      required: screens.map((k) => `${k}:${action}`).join(' or '),
    })
  }
import { writeAuditLog } from '../lib/audit'
import { createTransfer, issueRequisition, returnFromFloor } from './inventory.routes'
import {
  assertHeld,
  countIn,
  declareWaste,
  endBitBack,
  handOn,
  issueOf,
  floorState,
  issueToFloor,
  keepsOnFloor,
  onFloorRules,
  receiverChoices,
  receiverFor,
  settleHandover,
} from '../services/sticker/custody.service'
import { NOT_YOURS } from '../services/sticker/scope'
import {
  changedSincePrint,
  checkFifo,
  createPackages,
  editPackage,
  isReceivedLot,
  mergePackages,
  scanWhere,
  cutOffForMove,
  lockPackage,
  normaliseCode,
  normaliseRack,
  packageRule,
  peekPackageCodes,
  positionOf,
  recordPackageMove,
  round3,
  packageRules,
  positionsOf,
  racksIn,
  replacementsOf,
  setRack,
  sharePositions,
  stickerDefaultsFrom,
  suggestQtys,
  takeFromPackage,
  trackedCategoryIds,
  type PackageSource,
} from '../services/package.service'
import { printedQr } from '../services/sticker/resolve'
import { stickerAddress } from '../services/sticker/site'
import { OUTWARD, OUTWARD_TYPES, loadOutward } from '../services/outward.service'
import { INWARD_SOURCES, autoStickers, labelGroup, planStickers, restickStickers, sourceRefOf } from '../services/stickers.service'
import { balanceOf, lockedBalanceOf } from '../services/stock.service'
import { lotsByItem } from '../services/customerGrn.service'
import { onceFor } from '../lib/onceFor'
import { demandByItemOwner, findOptions, findPackages, findSchema } from '../services/packageFind.service'
import { customerRollOfPackage } from '../services/customerRolls.service'
import { fillJobCardBlanks } from '../services/jobCard.service'
import { ITEM_SHADE } from '../lib/fabric'
import { rollPlace } from '../services/purchaseRolls.service'

/*
 * Labelled packages of stock and what is done to them by scanning.
 *
 * Every action that moves stock goes through the same code as the screens
 * that do it without a scanner — an issue is a requisition issue, a move is a
 * stock transfer — so a scan can never do what the store could not.
 */

const router = Router()
const MODULE = 'inventory'

const PACK_TYPES = ['BOX', 'ROLL', 'CARTON', 'BAG', 'BUNDLE', 'PACKET', 'OTHER'] as const
const qty = z.number({ invalid_type_error: 'Quantity has to be a number' }).positive('Quantity has to be more than nought')

/** One item's stickers in one store. */
const groupSchema = z.object({
  itemId: z.string().min(1, 'Choose the item'),
  warehouseId: z.string().min(1, 'Choose the store'),
  ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).default('OWNED'),
  ownerCustomerId: z.string().optional().nullable(),
  packType: z.enum(PACK_TYPES),
  qtys: z.array(qty).min(1, 'Enter at least one package').max(500, 'Up to 500 packages at a time'),
  lotNo: z.string().max(50).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
  /** A note on each package, in the order of `qtys`: "short width". */
  notesEach: z.array(z.string().trim().max(120)).max(500).optional(),
  grnLineId: z.string().optional().nullable(),
  /** Keep this pack type and quantity as the item's own, for next time. */
  remember: z.boolean().optional().default(false),
})

const planSchema = z.object({
  sourceType: z.enum(INWARD_SOURCES),
  sourceId: z.string().min(1),
  /**
   * What came in, when the document alone cannot say: a requisition can be
   * returned to more than once, and its ledger rows share its id.
   */
  lines: z
    .array(
      z.object({
        itemId: z.string().min(1),
        warehouseId: z.string().min(1),
        ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).default('OWNED'),
        ownerCustomerId: z.string().optional().nullable(),
        qty,
        lotNo: z.string().max(50).optional().nullable(),
      }),
    )
    .max(200)
    .optional(),
})
const batchSchema = z
  .object({
    sourceType: z.enum(INWARD_SOURCES),
    sourceId: z.string().min(1),
    groups: z.array(groupSchema).min(1, 'Choose at least one item to label').max(100),
  })
  .refine((d) => d.groups.reduce((s, g) => s + g.qtys.length, 0) <= 500, { message: 'Up to 500 stickers at a time', path: ['groups'] })
/** Stock that went out: the document, and for an issue made more than once, what this one handed over. */
const outwardSchema = z.object({
  type: z.enum(OUTWARD_TYPES),
  id: z.string().min(1),
  q: z.string().max(4000).optional().nullable(),
})
/** Why a newer package goes before an older one: the store manager's reason, asked only when FIFO is broken. */
const fifoReason = z.string().trim().max(200).optional().nullable()
const outwardApplySchema = outwardSchema.extend({
  takes: z.array(z.object({ packageId: z.string().min(1), qty })).max(200),
  fifoReason,
})
const issueSchema = z.object({
  mrId: z.string().min(1, 'Choose the requisition'),
  lineId: z.string().min(1, 'Choose the requisition line'),
  qty,
  /** The screen's id for this one press of Issue: a repeat of it issues nothing more. */
  requestId: z.string().min(8).max(100).optional(),
  fifoReason,
  /** "To whom" (docs/16 R2): a contractor from the master, for a roll kept tracked on the floor. */
  toContractorId: z.string().nullish(),
})
const holderSchema = z.object({ kind: z.enum(['DEPARTMENT', 'CONTRACTOR']), id: z.string().min(1, 'Say who it goes to') })
const handOnSchema = z.object({ to: holderSchema, scanned: z.boolean().optional(), notes: z.string().trim().max(500).nullish(), requestId: z.string().min(8).max(100).optional() })
const countInSchema = z.object({
  /** What the receiver counted; what was sent when left out. */
  receivedQty: z.number().min(0).max(9_999_999).nullish(),
  scanned: z.boolean().optional(),
  notes: z.string().trim().max(500).nullish(),
  /** The scan's own key: a double Enter or a phone's retry counts it in once (R39). */
  requestId: z.string().min(8).max(100).optional(),
})
const settleSchema = z.object({
  action: z.enum(['FOUND', 'CLAIM', 'WRITE_OFF', 'KEEP']),
  qty: z.number().positive().max(9_999_999).nullish(),
  lossReasonId: z.string().nullish(),
  notes: z.string().trim().max(500).nullish(),
})
const endBitReturnSchema = z.object({
  /** What was measured coming back. */
  qty: z.number().positive('Enter what came back').max(9_999_999),
  warehouseId: z.string().min(1, 'Choose the store it goes back to'),
  rack: z.string().trim().max(40).nullish(),
  reason: z.string().trim().max(500).nullish(),
  scanned: z.boolean().optional(),
  requestId: z.string().min(8).max(100).optional(),
})
const wasteSchema = z.object({ lossReasonId: z.string().min(1, 'Pick the loss reason'), notes: z.string().trim().max(500).nullish(), requestId: z.string().min(8).max(100).optional() })
const transferSchema = z.object({ toWarehouseId: z.string().min(1, 'Choose the store it goes to'), qty, fifoReason })
const splitSchema = z.object({ qtys: z.array(qty).min(1, 'Enter at least one new package').max(200) })
const correctSchema = z.object({
  qty: z.number().min(0, 'Quantity cannot be negative'),
  reason: z.string().trim().min(3, 'Say why the quantity is being corrected'),
})
const voidSchema = z.object({ reason: z.string().trim().min(3, 'Say why the label is being withdrawn') })
const rackSchema = z.object({ rack: z.string().max(40).nullable() })
const putAwaySchema = z.object({
  code: z.string().trim().min(1, 'Scan a sticker, or type its number').max(120),
  rack: z.string().trim().min(1, 'Type the rack first').max(40),
})
const restickSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  qtys: z.array(qty).max(500, 'That is more than 500 stickers'),
  /** Stickers for part of it, or none: what they do not cover stays in the store without a sticker, to label later. */
  leaveLoose: z.boolean().optional(),
  packType: z.enum(PACK_TYPES).optional().nullable(),
  /** A note on each new sticker, in the order of `qtys`: "short width". */
  notes: z.array(z.string().trim().max(120, 'A package note is 120 characters at most')).max(500).optional(),
})

const pkgInclude = {
  item: {
    select: {
      id: true,
      code: true,
      name: true,
      categoryId: true,
      contentQty: true,
      contentUnit: true,
      labelCopies: true,
      ...ITEM_SHADE,
      uom: { select: { symbol: true } },
      category: { select: { name: true } },
    },
  },
  warehouse: { select: { id: true, name: true } },
  ownerCustomer: { select: { id: true, name: true } },
  // The share it is on (multi-brand phase 5): a brand's earmark, or central stock.
  brand: { select: { id: true, name: true } },
} satisfies Prisma.StockPackageInclude

/** Everything the scan screen shows about one package, and what can be done with it. */
/** A retired sticker scanned again: what took its place, so the right roll is picked up. */
async function retiredMessage(tx: Prisma.TransactionClient, pkg: { id: string; code: string; status?: string }, unit: string, outcome: string) {
  const now = await replacementsOf(tx, pkg.id)
  const list = now.map((n) => `${n.code} (${n.qty} ${unit})`.replace(' )', ')')).join(', ')
  if (pkg.status === 'MERGED') {
    return now.length
      ? `Sticker ${pkg.code} was retired when its package was put together with others. It is now ${list}: scan that sticker instead. ${outcome}`
      : `Sticker ${pkg.code} was retired when its package was put together with others, and nothing of it is left in stock. ${outcome}`
  }
  return now.length
    ? `Sticker ${pkg.code} was retired when part of its roll went out. What is left of it is now ${list}: scan that sticker instead. ${outcome}`
    : `Sticker ${pkg.code} was retired when its roll was split, and nothing of it is left in stock. ${outcome}`
}

async function detail(id: string) {
  const pkg = await prisma.stockPackage.findUnique({
    where: { id },
    include: {
      ...pkgInclude,
      parent: { select: { id: true, code: true } },
      children: { select: { id: true, code: true, qty: true, status: true }, orderBy: { createdAt: 'asc' } },
      moves: { orderBy: { createdAt: 'desc' }, take: 50, include: { createdBy: { select: { name: true } } } },
    },
  })
  if (!pkg) throw new AppError('That package does not exist', 404, 'NOT_FOUND')

  const spot = { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId }
  const [position, stores, grn, wanting, racks, company] = await Promise.all([
    positionOf(prisma, spot),
    prisma.warehouse.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    pkg.sourceType === 'GRN' && pkg.sourceId
      ? prisma.gRN.findUnique({
          where: { id: pkg.sourceId },
          // The receipt's own supplier: the same for one PO or several (Book GRN, 11 Dec 2026).
          select: { grnNumber: true, grnDate: true, po: { select: { supplier: { select: { name: true } } } }, supplier: { select: { name: true } } },
        })
      : null,
    // Requisitions this package could be issued against: approved, open, and
    // still owed this item from the same owner's stock.
    prisma.materialRequisitionLine.findMany({
      where: {
        itemId: pkg.itemId,
        ownership: pkg.ownership,
        ownerCustomerId: pkg.ownerCustomerId,
        mr: { status: 'APPROVED', closedAt: null, issuedAt: null },
      },
      select: {
        id: true,
        requestedQty: true,
        issuedQty: true,
        styleNo: true,
        purpose: true,
        warehouseId: true,
        mr: {
          select: {
            id: true,
            mrNumber: true,
            requiredDate: true,
            department: { select: { name: true } },
            mo: { select: { moNumber: true } },
            so: { select: { soNumber: true, customer: { select: { name: true } } } },
          },
        },
      },
      orderBy: { mr: { requestDate: 'asc' } },
      take: 30,
    }),
    // The racks already in use in its store, for the rack box to offer.
    racksIn(prisma, pkg.warehouseId),
    prisma.company.findFirst({ select: { stickerLinkAddress: true } }),
  ])
  // A retired sticker: the stickers now on what is left of its roll, or the package it was put into.
  const [replacedBy, changed, mergedInto, mergedFrom] = await Promise.all([
    pkg.status === 'SPLIT' || pkg.status === 'MERGED' ? replacementsOf(prisma, pkg.id) : Promise.resolve([]),
    changedSincePrint(prisma, [pkg.id]),
    pkg.mergedIntoId ? prisma.stockPackage.findUnique({ where: { id: pkg.mergedIntoId }, select: { id: true, code: true } }) : Promise.resolve(null),
    prisma.stockPackage.findMany({ where: { mergedIntoId: pkg.id }, select: { id: true, code: true }, orderBy: { code: 'asc' } }),
  ])

  // What else is spoken for of this item in this store, and what is actually
  // free to issue once that is set aside (owner, 17 Dec 2026) — "Keep aside"
  // isn't per package, it's per item and store, so this reads that way too.
  // A customer's own material is never reserved this way: it can only ever go
  // to that one customer's order, so there is nothing else to be "free" of.
  const reservation =
    pkg.ownership === 'OWNED'
      ? await (async () => {
          const [rows, ledger] = await Promise.all([
            prisma.stockReservation.findMany({ where: { itemId: pkg.itemId, warehouseId: pkg.warehouseId, status: 'ACTIVE' }, select: { qty: true } }),
            balanceOf(prisma, spot),
          ])
          const reservedQty = round3(rows.reduce((t, r) => t + Number(r.qty), 0))
          return { reservedQty, freeQty: round3(Math.max(0, ledger.qty - reservedQty)) }
        })()
      : null

  const storeName = new Map(stores.map((s) => [s.id, s.name]))
  // The purchase roll it is (10 Dec 2026): "Roll 2 of 3", and its receipt for Roll details.
  const rollRow = pkg.grnRollId
    ? await prisma.gRNRoll.findUnique({ where: { id: pkg.grnRollId }, select: { id: true, rollNo: true, rollKey: true, line: { select: { grnId: true, lot: { select: { rollCount: true, nextRollNo: true } } } } } })
    : null
  const place = rollRow ? rollPlace(rollRow.rollNo, rollRow.line.lot) : null
  // Or the Job Work In roll it is (18 Dec 2026): found by the barcode it was made with.
  const customerRoll = rollRow ? null : await customerRollOfPackage(pkg)
  return {
    ...pkg,
    /** What its printed sticker's QR carries, word for word — as it was printed: the one drawn on screen scans the same. */
    qr: printedQr(pkg, company?.stickerLinkAddress),
    roll: rollRow
      ? { id: rollRow.id, kind: 'PURCHASE' as const, grnId: rollRow.line.grnId, rollNo: rollRow.rollNo, rollKey: rollRow.rollKey, of: place?.of ?? null, inLot: place?.inLot ?? null }
      : customerRoll,
    qty: Number(pkg.qty),
    initialQty: Number(pkg.initialQty),
    unit: pkg.item.uom?.symbol ?? '',
    grn,
    position,
    reservation,
    stores,
    replacedBy,
    mergedInto,
    mergedFrom,
    held: pkg.grade === 'R' || pkg.grade === 'Q',
    /** Off the rack on the floor (docs/16 Phase 2): who has it, a hand-over waiting, what is still to settle. */
    floor: await floorState(prisma, pkg),
    keepsOnFloor: await keepsOnFloor(prisma, pkg.itemId),
    /** Its lot was given at Job Work In receiving, so it is not edited (5 Dec 2026). */
    lotLocked: await isReceivedLot(prisma, pkg.lotNo),
    /** Printed, then changed: why its sticker no longer says what it is. */
    changedSincePrint: changed.get(pkg.id) ?? [],
    racks: racks.map((r) => r.rack),
    requisitions: wanting
      .map((l) => ({
        lineId: l.id,
        mrId: l.mr.id,
        mrNumber: l.mr.mrNumber,
        department: l.mr.department?.name ?? '',
        owed: round3(Number(l.requestedQty) - Number(l.issuedQty)),
        requiredDate: l.mr.requiredDate,
        styleNo: l.styleNo,
        purpose: l.purpose,
        moNumber: l.mr.mo?.moNumber ?? null,
        soNumber: l.mr.so?.soNumber ?? null,
        customer: l.mr.so?.customer?.name ?? null,
        sameStore: l.warehouseId === pkg.warehouseId,
      }))
      .filter((r) => r.owed > 0),
    moves: pkg.moves.map((m) => ({
      ...m,
      qty: Number(m.qty),
      balanceAfter: Number(m.balanceAfter),
      store: storeName.get(m.warehouseId) ?? '',
      toStore: m.toWarehouseId ? (storeName.get(m.toWarehouseId) ?? '') : null,
      by: m.createdBy?.name ?? null,
    })),
  }
}

/** A search term read as a rack, "rack b3" as B3; never refused, as a search is not a rack being set. */
const rackOf = (q: string) => q.trim().toUpperCase().replace(/\s+/g, ' ').replace(/^RACK[\s:.-]*/, '').trim() || q

/** The filters the list and the item view share, from the query string. */
function listWhere(query: Record<string, unknown>): Prisma.StockPackageWhereInput {
  const str = (k: string) => (typeof query[k] === 'string' ? (query[k] as string).trim() : '')
  const q = str('q')
  const status = str('status') || 'IN_STOCK'
  const owner = str('owner')
  return {
    ...(status !== 'ALL' ? { status: status as 'IN_STOCK' } : {}),
    ...(str('warehouseId') ? { warehouseId: str('warehouseId') } : {}),
    ...(str('itemId') ? { itemId: str('itemId') } : {}),
    ...(str('sourceId') ? { sourceId: str('sourceId') } : {}),
    // 'OWNED' for our own; otherwise the customer whose material it is.
    ...(owner ? (owner === 'OWNED' ? { ownership: 'OWNED' as const } : { ownerCustomerId: owner }) : {}),
    ...(q
      ? {
          OR: [
            { code: { contains: normaliseCode(q).replace(/^PK-0*/, ''), mode: 'insensitive' as const } },
            { lotNo: { contains: q, mode: 'insensitive' as const } },
            { rack: { equals: rackOf(q), mode: 'insensitive' as const } },
            { item: { name: { contains: q, mode: 'insensitive' as const } } },
            { item: { code: { contains: q, mode: 'insensitive' as const } } },
            // A fabric by its design number or colour: "1164", "navy".
            { item: { designNo: { contains: q, mode: 'insensitive' as const } } },
            { item: { color: { contains: q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  }
}

/** The tiles: packages on the racks, and item-store pairs that no longer match the stock. */
async function summaryOf() {
  const groups = await prisma.stockPackage.groupBy({
    by: ['itemId', 'warehouseId', 'ownership', 'ownerCustomerId'],
    where: { status: 'IN_STOCK' },
    _sum: { qty: true },
    _count: true,
  })
  // Packages claiming more than the store holds: stock left without its
  // package being scanned.
  let mismatches = 0
  for (const g of groups) {
    const pos = await positionOf(prisma, { itemId: g.itemId, warehouseId: g.warehouseId, ownership: g.ownership, ownerCustomerId: g.ownerCustomerId })
    if (pos.loose < -0.0005) mismatches += 1
  }
  return {
    packages: groups.reduce((s, g) => s + g._count, 0),
    items: new Set(groups.map((g) => g.itemId)).size,
    stores: new Set(groups.map((g) => g.warehouseId)).size,
    mismatches,
  }
}

/** The packages themselves. One item's, oldest code first, when an item is named. */
router.get('/', requirePermission(MODULE, 'view'), async (req, res) => {
  const where = listWhere(req.query)
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 50))
  const [total, rows, summary] = await Promise.all([
    prisma.stockPackage.count({ where }),
    prisma.stockPackage.findMany({
      where,
      include: pkgInclude,
      orderBy: req.query.itemId ? [{ code: 'asc' }] : [{ createdAt: 'desc' }, { code: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    summaryOf(),
  ])
  res.json({
    success: true,
    data: rows.map((r) => ({ ...r, qty: Number(r.qty), initialQty: Number(r.initialQty), unit: r.item.uom?.symbol ?? '' })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    summary,
  })
})

const pickSchema = z.object({
  itemId: z.string().min(1),
  warehouseId: z.string().min(1),
  ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).optional(),
  ownerCustomerId: z.string().optional().nullable(),
  /** Picking for this requisition: only the rolls it may take (its MO's brand and central), as the issue itself checks. */
  mrId: z.string().optional(),
})

/**
 * The pick list for one item in one store, ours or one customer's: its
 * packages in the order first-in-first-out takes them, where each sits, and
 * how much of the stock has no sticker. What the requisition window shows
 * under each line, so the store knows which packet to take before scanning.
 *
 * Packages off the same receipt are the same age, so all of the oldest
 * receipt's are "take first"; an opened one among them is listed first, to be
 * used up before a full one is broken into. Held packages (rejected at
 * receipt) are counted apart: they cannot be issued.
 */
router.get('/pick', requirePermission(MODULE, 'view'), async (req, res) => {
  const q = pickSchema.parse(req.query)
  const spot = { itemId: q.itemId, warehouseId: q.warehouseId, ownership: q.ownership ?? 'OWNED', ownerCustomerId: q.ownerCustomerId || null }
  const [rows, pos, company, forMr] = await Promise.all([
    prisma.stockPackage.findMany({
      where: { ...spot, status: 'IN_STOCK' },
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
      take: 500,
      select: {
        id: true, code: true, qty: true, initialQty: true, rack: true, lotNo: true, sourceRef: true, sourceType: true, createdAt: true, grade: true, notes: true, packType: true, brandId: true,
        printCount: true, printedLinkAddress: true,
      },
    }),
    positionOf(prisma, spot),
    prisma.company.findFirst({ select: { stickerLinkAddress: true } }),
    q.mrId ? prisma.materialRequisition.findUnique({ where: { id: q.mrId }, select: { mo: { select: { brandId: true } } } }) : null,
  ])
  // For a requisition, the shares its issue may take — the same rule as POST /:id/issue: an MO's own
  // brand's rolls and central ones for our stock, central alone otherwise. Another brand's earmarked
  // roll is neither offered nor counted first, so "use first" is always one that can actually go.
  const shares: Array<string | null> | null = q.mrId ? (spot.ownership === 'OWNED' && forMr?.mo?.brandId ? [forMr.mo.brandId, null] : [null]) : null
  // Rejected (R) and waiting for inspection (Q) are held: never offered to take.
  const usable = rows.filter((r) => r.grade !== 'R' && r.grade !== 'Q' && (!shares || shares.includes(r.brandId ?? null)))
  const held = rows.filter((r) => r.grade === 'R' || r.grade === 'Q')
  // Oldest first, exactly as FIFO itself enforces it (olderPackage): received
  // time, then package number for two off the same receipt at the same instant
  // (18 Dec 2026, the owner — a receipt is no longer permission to go out of
  // turn, and an already-opened packet no longer jumps the queue for it).
  usable.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.code.localeCompare(b.code))
  const opened = (r: (typeof usable)[number]) => Number(r.qty) < Number(r.initialQty) - 0.0005
  // The one packet due now — the only one FIFO lets go out before the rest.
  const first = usable[0]?.id ?? null
  const now = Date.now()
  res.json({
    success: true,
    data: {
      packages: usable.map((r) => ({
        id: r.id,
        code: r.code,
        // What its printed sticker's QR carries, word for word, as it was printed: the sticker
        // shown on a screen scans exactly as the one on the roll (owner, 19 Dec 2026).
        qr: printedQr(r, company?.stickerLinkAddress),
        qty: round3(Number(r.qty)),
        initialQty: round3(Number(r.initialQty)),
        packType: r.packType,
        rack: r.rack,
        lotNo: r.lotNo,
        sourceRef: r.sourceRef,
        receivedOn: r.createdAt,
        days: Math.max(0, Math.floor((now - r.createdAt.getTime()) / 86_400_000)),
        // The receipt's own note on it ("torn bag"); not the system's notes on a split.
        note: r.sourceType === 'GRN' ? r.notes : null,
        opened: opened(r),
        takeFirst: r.id === first,
      })),
      inPackages: round3(usable.reduce((t, r) => t + Number(r.qty), 0)),
      held: { packages: held.length, qty: round3(held.reduce((t, r) => t + Number(r.qty), 0)) },
      loose: round3(Math.max(0, pos.loose)),
      inStore: pos.inStore,
    },
  })
})

/**
 * One line per item in a store: how many packages, how much is in them, which
 * lots. Fifty boxes of one button read as one line, opened to see the boxes.
 */
router.get('/groups', requirePermission(MODULE, 'view'), async (req, res) => {
  const rows = await prisma.stockPackage.findMany({
    where: listWhere(req.query),
    select: { id: true, itemId: true, warehouseId: true, ownerCustomerId: true, packType: true, lotNo: true, rack: true, qty: true, createdAt: true },
    take: 50_000,
  })
  const changed = await changedSincePrint(prisma)
  const byKey = new Map<
    string,
    { itemId: string; warehouseId: string; ownerCustomerId: string | null; packages: number; qty: number; changed: number; types: Map<string, number>; lots: Set<string>; racks: Set<string>; lastAt: Date }
  >()
  for (const r of rows) {
    const key = `${r.itemId}|${r.warehouseId}|${r.ownerCustomerId ?? ''}`
    let g = byKey.get(key)
    if (!g) {
      g = { itemId: r.itemId, warehouseId: r.warehouseId, ownerCustomerId: r.ownerCustomerId, packages: 0, qty: 0, changed: 0, types: new Map(), lots: new Set(), racks: new Set(), lastAt: r.createdAt }
      byKey.set(key, g)
    }
    if (changed.has(r.id)) g.changed += 1
    g.packages += 1
    g.qty += Number(r.qty)
    g.types.set(r.packType, (g.types.get(r.packType) ?? 0) + 1)
    if (r.lotNo) g.lots.add(r.lotNo)
    if (r.rack) g.racks.add(r.rack)
    if (r.createdAt > g.lastAt) g.lastAt = r.createdAt
  }
  const groups = [...byKey.values()]
  const [items, stores, owners, summary] = await Promise.all([
    prisma.item.findMany({
      where: { id: { in: [...new Set(groups.map((g) => g.itemId))] } },
      select: { id: true, code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } }, category: { select: { name: true } } },
    }),
    prisma.warehouse.findMany({ where: { id: { in: [...new Set(groups.map((g) => g.warehouseId))] } }, select: { id: true, name: true } }),
    prisma.customer.findMany({
      where: { id: { in: [...new Set(groups.map((g) => g.ownerCustomerId).filter((x): x is string => Boolean(x)))] } },
      select: { id: true, name: true },
    }),
    summaryOf(),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const storeOf = new Map(stores.map((s) => [s.id, s.name]))
  const ownerOf = new Map(owners.map((c) => [c.id, c.name]))
  // What of each item in each store is still without a sticker.
  const position = await positionsOf(
    prisma,
    groups.map((g) => ({ itemId: g.itemId, warehouseId: g.warehouseId, ownership: g.ownerCustomerId ? 'CUSTOMER_OWNED' : 'OWNED', ownerCustomerId: g.ownerCustomerId })),
  )
  // What is still wanted of each item, by an approved requisition not yet fully issued.
  const demandOf = await demandByItemOwner([...new Set(groups.map((g) => g.itemId))])
  res.json({
    success: true,
    data: groups
      .map((g) => {
        const item = itemOf.get(g.itemId)
        const pos = position({ itemId: g.itemId, warehouseId: g.warehouseId, ownership: g.ownerCustomerId ? 'CUSTOMER_OWNED' : 'OWNED', ownerCustomerId: g.ownerCustomerId })
        return {
          key: `${g.itemId}|${g.warehouseId}|${g.ownerCustomerId ?? ''}`,
          itemId: g.itemId,
          itemCode: item?.code ?? '',
          item: item?.name ?? '',
          designNo: item?.designNo ?? null,
          color: item?.color ?? null,
          styleId: item?.styleId ?? null,
          category: item?.category?.name ?? '',
          unit: item?.uom?.symbol ?? '',
          warehouseId: g.warehouseId,
          store: storeOf.get(g.warehouseId) ?? '',
          ownerCustomerId: g.ownerCustomerId,
          owner: g.ownerCustomerId ? (ownerOf.get(g.ownerCustomerId) ?? 'Customer') : null,
          packages: g.packages,
          qty: round3(g.qty),
          /** In the store but on no sticker: to label from No stickers. */
          loose: Math.max(0, pos.loose),
          /** Printed, then changed since. */
          changed: g.changed,
          packTypes: [...g.types].sort((a, b) => b[1] - a[1]).map(([t]) => t),
          lots: [...g.lots].sort(),
          racks: [...g.racks].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
          lastAt: g.lastAt,
          demand: demandOf.get(`${g.itemId}|${g.ownerCustomerId ?? ''}`) ?? [],
        }
      })
      .sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime()),
    summary,
  })
})

/**
 * What can be labelled: GRN lines of packaged items not yet in packages, and
 * stock of those items already on the racks with no sticker.
 */
router.get('/to-label', requirePermission(MODULE, 'view'), async (req, res) => {
  const cats = await trackedCategoryIds(prisma)
  if (!cats.length) {
    res.json({ success: true, data: { tracked: false, grns: [], lines: [], loose: [] } })
    return
  }
  const grnId = typeof req.query.grnId === 'string' ? req.query.grnId : ''

  const grnLines = await prisma.gRNLine.findMany({
    where: {
      item: { categoryId: { in: cats } },
      acceptedQty: { gt: 0 },
      grn: { status: { notIn: ['DRAFT', 'CANCELLED'] }, ...(grnId ? { id: grnId } : { grnDate: { gte: new Date(Date.now() - 90 * 86_400_000) } }) },
    },
    select: {
      id: true,
      itemId: true,
      warehouseId: true,
      acceptedQty: true,
      batchNumber: true,
      item: { select: { code: true, name: true, ...ITEM_SHADE, categoryId: true, uom: { select: { symbol: true } } } },
      warehouse: { select: { name: true } },
      grn: { select: { id: true, grnNumber: true, grnDate: true, supplier: { select: { name: true } } } },
    },
    orderBy: { grn: { grnDate: 'desc' } },
  })
  const labelled = await prisma.stockPackage.groupBy({
    by: ['grnLineId'],
    where: { grnLineId: { in: grnLines.map((l) => l.id) }, status: { not: 'VOID' } },
    _sum: { initialQty: true },
  })
  const doneOf = new Map(labelled.map((l) => [l.grnLineId, Number(l._sum.initialQty ?? 0)]))

  // Stock of packaged items on the racks with no sticker yet, what came in
  // last at the top: stock just added is what somebody is looking for.
  const loose = await prisma.$queryRaw<
    Array<{
      itemId: string
      itemCode: string
      item: string
      designNo: string | null
      color: string | null
      styleId: string | null
      categoryId: string
      unit: string
      warehouseId: string
      store: string
      ownership: string
      ownerCustomerId: string | null
      owner: string | null
      qty: number
      lastIn: Date | null
    }>
  >`
    SELECT s."itemId", i.code AS "itemCode", i.name AS item, i."designNo", i.color, i."styleId", i."categoryId", u.symbol AS unit,
           s."warehouseId", w.name AS store, s.ownership::text AS ownership, s."ownerCustomerId", c.name AS owner,
           MAX(s."createdAt") FILTER (WHERE s."inQty" > 0) AS "lastIn",
           (SUM(s."inQty" - s."outQty") - COALESCE((
              SELECT SUM(p.qty) FROM ld_erp.stock_packages p
              WHERE p."itemId" = s."itemId" AND p."warehouseId" = s."warehouseId" AND p.ownership = s.ownership
                AND p."ownerCustomerId" IS NOT DISTINCT FROM s."ownerCustomerId" AND p.status = 'IN_STOCK'), 0))::float8 AS qty
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.items i ON i.id = s."itemId"
    JOIN ld_erp.uom u ON u.id = i."uomId"
    JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
    LEFT JOIN ld_erp.customers c ON c.id = s."ownerCustomerId"
    WHERE i."categoryId" = ANY(${cats}::text[]) AND s."sizeId" IS NULL
    GROUP BY s."itemId", i.code, i.name, i."designNo", i.color, i."styleId", i."categoryId", u.symbol, s."warehouseId", w.name, s.ownership, s."ownerCustomerId", c.name
    HAVING SUM(s."inQty" - s."outQty") - COALESCE((
              SELECT SUM(p.qty) FROM ld_erp.stock_packages p
              WHERE p."itemId" = s."itemId" AND p."warehouseId" = s."warehouseId" AND p.ownership = s.ownership
                AND p."ownerCustomerId" IS NOT DISTINCT FROM s."ownerCustomerId" AND p.status = 'IN_STOCK'), 0) > 0.0005
    ORDER BY "lastIn" DESC NULLS LAST, i.name, w.name
  `
  // How each item's stickers start out — its remembered setting, or one per
  // roll or box — and how much of each GRN line is still loose: read for all
  // the items at once. One query an item made this list take half a minute.
  const itemIds = [...new Set([...grnLines.map((l) => l.itemId), ...loose.map((r) => r.itemId)])]
  const [ruleOf, items, positionOf] = await Promise.all([
    packageRules(prisma),
    prisma.item.findMany({
      where: { id: { in: itemIds } },
      select: { id: true, categoryId: true, packType: true, packQty: true, uom: { select: { symbol: true, name: true } } },
    }),
    positionsOf(
      prisma,
      grnLines.map((l) => ({ itemId: l.itemId, warehouseId: l.warehouseId, ownership: 'OWNED' as const, ownerCustomerId: null })),
    ),
  ])
  const defaults = new Map(items.map((i) => [i.id, stickerDefaultsFrom(i, ruleOf(i.categoryId))]))
  const defaultsOf = (itemId: string) => defaults.get(itemId) ?? { packType: 'BOX' as const, perPack: null }

  const lines = []
  for (const l of grnLines) {
    const remaining = round3(Number(l.acceptedQty) - (doneOf.get(l.id) ?? 0))
    if (remaining <= 0) continue
    const pos = positionOf({ itemId: l.itemId, warehouseId: l.warehouseId, ownership: 'OWNED', ownerCustomerId: null })
    lines.push({
      grnLineId: l.id,
      grnId: l.grn.id,
      grnNumber: l.grn.grnNumber,
      grnDate: l.grn.grnDate,
      supplier: l.grn.supplier?.name ?? '',
      itemId: l.itemId,
      itemCode: l.item.code,
      item: l.item.name,
      designNo: l.item.designNo,
      color: l.item.color,
      styleId: l.item.styleId,
      unit: l.item.uom?.symbol ?? '',
      warehouseId: l.warehouseId,
      store: l.warehouse.name,
      lotNo: l.batchNumber,
      accepted: Number(l.acceptedQty),
      toLabel: Math.max(0, Math.min(remaining, pos.loose)),
      packType: defaultsOf(l.itemId).packType,
      perPack: defaultsOf(l.itemId).perPack,
    })
  }

  const looseRows = loose.map((r) => ({ ...r, qty: round3(r.qty), packType: defaultsOf(r.itemId).packType, perPack: defaultsOf(r.itemId).perPack }))

  const grns = [...new Map(lines.map((l) => [l.grnId, { id: l.grnId, grnNumber: l.grnNumber, grnDate: l.grnDate, supplier: l.supplier }])).values()]
  res.json({ success: true, data: { tracked: true, grns, lines, loose: looseRows } })
})

/** For printing: the stickers for the packages named. */
router.get('/labels', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = String(req.query.ids ?? '').split(',').filter(Boolean).slice(0, 500)
  if (!ids.length) throw new AppError('Choose the packages to print', 400, 'NO_IDS')
  const [company, rows, templates] = await Promise.all([
    prisma.company.findFirst({ select: { name: true, logoUrl: true, stickerLinkAddress: true } }),
    // Only stickers still on stock: a used-up, split or withdrawn code is
    // never printed again, so it can never end up on another roll.
    prisma.stockPackage.findMany({
      where: { id: { in: ids }, status: 'IN_STOCK' },
      // A purchase roll's number in its lot (10 Dec 2026): "Lot … · Roll 2 of 3".
      include: { ...pkgInclude, grnRoll: { select: { rollNo: true, line: { select: { lot: { select: { lotNumber: true, rollCount: true, nextRollNo: true } } } } } } },
      orderBy: { code: 'asc' },
    }),
    stickerTemplates(),
  ])
  // A GRN's stickers, and the ones split from them, which keep its id.
  const fromGrn = (r: (typeof rows)[number]) => (r.sourceType === 'GRN' || r.grnLineId) && r.sourceId
  const grnIds = [...new Set(rows.filter(fromGrn).map((r) => r.sourceId as string))]
  const lineIds = [...new Set(rows.map((r) => r.grnLineId).filter((x): x is string => !!x))]
  const openingLineIds = [...new Set(rows.map((r) => r.sourceLineId).filter((x): x is string => !!x))]
  const [grns, lines, siblings, openingSiblings] = await Promise.all([
    prisma.gRN.findMany({
      where: { id: { in: grnIds } },
      select: { id: true, grnNumber: true, grnDate: true, challanNo: true, po: { select: { poNumber: true } }, supplier: { select: { name: true } } },
    }),
    // The style the goods were bought for, off the order line.
    prisma.gRNLine.findMany({
      where: { id: { in: lineIds } },
      // With its PO: a sticker prints the PO its own line came on (a Book GRN receipt has several).
      select: { id: true, poLine: { select: { styleNo: true, style: { select: { code: true } }, po: { select: { poNumber: true } } } } },
    }),
    // "Bundle 2 of 5": every sticker a receipt line was given, in order.
    prisma.stockPackage.findMany({
      where: { grnLineId: { in: lineIds }, parentId: null, status: { not: 'VOID' } },
      select: { id: true, grnLineId: true },
      orderBy: { code: 'asc' },
    }),
    // The same for an opening stock line packed in several.
    prisma.stockPackage.findMany({
      where: { sourceLineId: { in: openingLineIds }, parentId: null, status: { notIn: ['VOID', 'MERGED'] } },
      select: { id: true, sourceLineId: true },
      orderBy: { code: 'asc' },
    }),
  ])
  const grnOf = new Map(grns.map((g) => [g.id, g]))
  const styleOf = new Map(lines.map((l) => [l.id, l.poLine?.style?.code ?? l.poLine?.styleNo ?? null]))
  const poOfLine = new Map(lines.map((l) => [l.id, l.poLine?.po?.poNumber ?? null]))
  const seqOf = new Map<string, { n: number; of: number }>()
  const byLine = new Map<string, string[]>()
  for (const p of siblings) byLine.set(p.grnLineId!, [...(byLine.get(p.grnLineId!) ?? []), p.id])
  for (const p of openingSiblings) byLine.set(`o:${p.sourceLineId}`, [...(byLine.get(`o:${p.sourceLineId}`) ?? []), p.id])
  for (const ids of byLine.values()) if (ids.length > 1) ids.forEach((id, i) => seqOf.set(id, { n: i + 1, of: ids.length }))
  res.json({
    success: true,
    data: {
      company: company?.name ?? '',
      // The company logo, for the kinds of sticker set to carry it.
      logo: company?.logoUrl ?? null,
      // Where the QR points (docs/16 §9): <address>/s/<code>; empty, the bare code.
      linkAddress: stickerAddress(company?.stickerLinkAddress),
      templates,
      packages: rows.map((r) => {
        const g = fromGrn(r) ? grnOf.get(r.sourceId as string) : undefined
        return {
          id: r.id,
          code: r.code,
          packType: r.packType,
          packUnit: r.packUnit,
          qty: Number(r.qty),
          unit: r.item.uom?.symbol ?? '',
          // What is inside, when the item says: 2 box of 144 is 288 pcs.
          content: r.item.contentQty && Number(r.item.contentQty) > 0 ? { qty: round3(Number(r.qty) * Number(r.item.contentQty)), unit: r.item.contentUnit || 'pcs' } : null,
          itemCode: r.item.code,
          item: r.item.name,
          // A fabric's design and colour, a thread's colour: a line of their own on the roll's sticker.
          designNo: r.item.designNo,
          color: r.item.color,
          styleId: r.item.styleId,
          // The brand the roll is earmarked for, printed beside its design and colour; central stock prints none.
          brand: r.brand?.name ?? null,
          category: r.item.category?.name ?? '',
          store: r.warehouse.name,
          lotNo: r.lotNo,
          // The receipt's note on this package ("torn bag"), or an opening roll's own reference.
          note: fromGrn(r) || r.sourceType === 'OPENING' ? (r.notes ?? null) : null,
          rack: r.rack,
          // Its item's own number of copies, when not its kind's usual.
          copies: r.item.labelCopies ?? null,
          owner: r.ownerCustomer?.name ?? null,
          // The document it came in on: a GRN, or a stock-in, a customer's receipt…
          grnNumber: g?.grnNumber ?? r.sourceRef ?? null,
          supplier: g?.supplier?.name ?? null,
          date: g?.grnDate ?? r.createdAt,
          challanNo: g?.challanNo ?? null,
          poNumber: (r.grnLineId ? poOfLine.get(r.grnLineId) : null) ?? g?.po?.poNumber ?? null,
          styleNo: r.grnLineId ? (styleOf.get(r.grnLineId) ?? null) : null,
          seq: seqOf.get(r.id) ?? null,
          roll: r.grnRoll?.line.lot ? { ...rollPlace(r.grnRoll.rollNo, r.grnRoll.line.lot), lot: r.grnRoll.line.lot.lotNumber } : null,
          // Rejected at receipt: printed HOLD, so nobody takes it to the floor.
          held: r.grade === 'R' || r.grade === 'Q',
        }
      }),
      // Asked for but not printed: used up, split or withdrawn.
      skipped: ids.length - rows.length,
    },
  })
})

/**
 * Labels for stock going out: one for each line of an issue, a job-work
 * challan, a return or a transfer, with the document number as its QR, who it
 * went to, and how much. Stuck on what leaves, so the floor, the job worker or
 * the supplier can tell which document it came on.
 */
router.get('/outward-labels', requirePermission(MODULE, 'view'), async (req, res) => {
  const type = z.enum(OUTWARD_TYPES).parse(req.query.type)
  const id = z.string().min(1).parse(req.query.id)
  const doc = await loadOutward(type, id, typeof req.query.q === 'string' ? req.query.q : null)
  const company = await prisma.company.findFirst({ select: { name: true } })
  res.json({
    success: true,
    data: {
      company: company?.name ?? '',
      labels: doc.lines.map((l) => ({
        key: l.key,
        tag: OUTWARD[type].tag,
        docNumber: doc.number,
        item: l.item,
        itemCode: l.itemCode,
        designNo: l.designNo,
        color: l.color,
        styleId: l.styleId,
        qty: round3(l.qty),
        unit: l.unit,
        to: doc.to,
        from: l.from,
        owner: l.owner,
        date: new Date(),
      })),
    },
  })
})

/** What went out, and — where it left labelled stock without a scan — the packages it could have come from. */
async function outwardSpots(doc: Awaited<ReturnType<typeof loadOutward>>) {
  const seen = new Set<string>()
  const spots = []
  const positionOf = await positionsOf(
    prisma,
    doc.lines.map((l) => ({ itemId: l.itemId, warehouseId: l.warehouseId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId })),
  )
  for (const l of doc.lines) {
    const place = [l.itemId, l.warehouseId, l.ownership, l.ownerCustomerId ?? ''].join('|')
    if (seen.has(place)) continue
    seen.add(place)
    const whole = { itemId: l.itemId, warehouseId: l.warehouseId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId }
    if (positionOf(whole).loose >= -0.0005 && !(await sharePositions(prisma, whole)).some((x) => x.loose < -0.0005)) continue
    // Share by share: a brand's stickers answer for its own metres, central's for central's.
    for (const share of await sharePositions(prisma, whole)) {
    if (share.loose >= -0.0005) continue
    const key = `${place}|${share.brandId ?? ''}`
    const spot = { ...whole, brandId: share.brandId }
    // Packages claiming more than the share now holds: what went out came from them.
    const over = round3(-share.loose)
    // Held rolls (rejected at receipt) never leave on an outward like this: not suggested.
    const packages = await prisma.stockPackage.findMany({
      where: { ...spot, status: 'IN_STOCK', grade: { notIn: ['R', 'Q'] } },
      select: { id: true, code: true, qty: true, lotNo: true, packType: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    })
    // Stock below nothing with no stickers on it at all is a count to make, not a package to pick.
    if (!packages.length) continue
    // The oldest first, as a store issues: a suggestion the person can change.
    let left = over
    spots.push({
      key,
      itemId: l.itemId,
      item: l.item,
      itemCode: l.itemCode,
      designNo: l.designNo,
      color: l.color,
      styleId: l.styleId,
      unit: l.unit,
      warehouseId: l.warehouseId,
      store: l.from,
      ownership: l.ownership,
      ownerCustomerId: l.ownerCustomerId,
      over,
      brandId: share.brandId,
      packages: packages.map((p) => {
        const take = round3(Math.max(0, Math.min(Number(p.qty), left)))
        left = round3(left - take)
        return { id: p.id, code: p.code, qty: Number(p.qty), lotNo: p.lotNo, packType: p.packType, take }
      }),
    })
    }
  }
  return spots
}

/**
 * The window after stock goes out: its lines, for their labels, and the rolls
 * or boxes it must have come from where it was not scanned out.
 */
router.post('/outward/plan', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = outwardSchema.parse(req.body)
  const doc = await loadOutward(data.type, data.id, data.q)
  res.json({
    success: true,
    data: {
      type: data.type,
      number: doc.number,
      to: doc.to,
      moves: OUTWARD[data.type].moves,
      lines: doc.lines.map((l) => ({
        key: l.key,
        item: l.item,
        itemCode: l.itemCode,
        designNo: l.designNo,
        color: l.color,
        styleId: l.styleId,
        qty: round3(l.qty),
        unit: l.unit,
        from: l.from,
        owner: l.owner,
      })),
      spots: await outwardSpots(doc),
    },
  })
})

/**
 * Takes what went out off the packages it came from, so their stickers say
 * what is really in them. Stock that left us empties or shrinks its package;
 * stock that only moved takes its package along — a whole roll moves, part of
 * one becomes a new roll in the other store. A package keeps its code for
 * what stays in it. Returns the new packages, to print.
 */
router.post('/outward/apply', allowedOnAnyOf(['inventory.stickers', 'inventory.requisitions', 'inventory.documents'], 'edit', 'say which stickers went out'), async (req: AuthRequest, res) => {
  const data = outwardApplySchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'package', data.takes.map((t) => ({ lineId: t.packageId, qty: t.qty, what: 'Taken' })))
  const doc = await loadOutward(data.type, data.id, data.q)
  const { moves } = OUTWARD[data.type]
  if (moves && !doc.toWarehouseId) throw new AppError('Where it went is not on the document.', 400, 'NO_DESTINATION')
  const spots = new Set(doc.lines.map((l) => [l.itemId, l.warehouseId, l.ownership, l.ownerCustomerId ?? ''].join('|')))

  const result = await prisma.$transaction(
    async (tx) => {
      const reprint: string[] = []
      const taken = new Map<string, number>()
      // Packages going out in full on this document: FIFO does not ask them
      // to wait for each other, only for older ones left on the rack.
      const whole: string[] = []
      for (const t of data.takes) {
        const p = await tx.stockPackage.findUnique({ where: { id: t.packageId }, select: { qty: true } })
        if (p && t.qty >= Number(p.qty) - 0.0005) whole.push(t.packageId)
      }
      for (const t of data.takes) {
        const pkg = await lockPackage(tx, t.packageId)
        const place = [pkg.itemId, pkg.warehouseId, pkg.ownership, pkg.ownerCustomerId ?? ''].join('|')
        // Taken share by share: a roll answers only for its own share's metres.
        const key = `${place}|${pkg.brandId ?? ''}`
        const unit = pkg.item.uom?.symbol ?? ''
        if (!spots.has(place)) throw new AppError(`${pkg.code} is not stock that went out on ${doc.number}.`, 400, 'WRONG_PACKAGE')
        if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} is no longer in stock.`, 400, 'NOT_IN_STOCK')
        if (pkg.grade === 'R') throw new AppError(`${pkg.code} is on hold (rejected at receipt), so it did not go out on ${doc.number}. Pick the roll that did.`, 409, 'HELD')
        if (pkg.grade === 'Q') throw new AppError(`${pkg.code} is To inspect: it came back from a job worker and waits for inspection, so it did not go out on ${doc.number}. Pick the roll that did.`, 409, 'TO_INSPECT')
        if (t.qty > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} has only ${Number(pkg.qty)} ${unit} in it.`, 400, 'OVER_PACKAGE')

        // No more off the packages than left without a scan: the rest of the
        // labelled stock is still on the rack.
        if (!taken.has(key)) {
          // Locked first: two people bringing the same packages up to date at
          // once must not both take the same boxes off.
          await lockedBalanceOf(tx, { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId })
          const pos = await positionOf(tx, { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId, brandId: pkg.brandId })
          taken.set(key, round3(Math.max(0, -pos.loose)))
        }
        const room = taken.get(key)!
        if (t.qty > room + 1e-6) {
          throw new AppError(`Only ${room} ${unit} of ${pkg.item.name} went out without a scan${pkg.brandId ? ' from that brand’s stock' : ''}, so ${t.qty} cannot come off ${pkg.code}.`, 400, 'OVER_OUTWARD')
        }
        taken.set(key, round3(room - t.qty))
        // FIFO: a newer package taken while an older one stays on the rack
        // needs the store manager's reason. Within its own share: an older roll
        // of central stock or another brand did not go out for this share.
        const fifo = await checkFifo(tx, pkg, req.user, data.fifoReason, unit, whole, [pkg.brandId ?? null])

        const ref = { referenceType: OUTWARD[data.type].ledger, referenceId: doc.id, referenceNumber: doc.number, userId: req.user?.id ?? null }
        if (!moves) {
          // Part of a packet: it keeps its code and sticker, and only what it holds goes down.
          await takeFromPackage(tx, pkg, t.qty, { notes: `To ${doc.to}`, ...ref, ...fifo })
        } else {
          // What went keeps a sticker, now in the other store, off its old rack.
          // Part of a packet goes as a new one, printed for the store it went
          // to; this one keeps its code for what stays.
          const cut = await cutOffForMove(tx, pkg, t.qty, { notes: `to ${doc.to} on ${doc.number}`, unit, toWarehouseId: doc.toWarehouseId!, ...ref, ...fifo })
          const part = cut ?? { id: pkg.id, code: pkg.code, qty: round3(Number(pkg.qty)) }
          await tx.stockPackage.update({ where: { id: part.id }, data: { warehouseId: doc.toWarehouseId!, rack: null } })
          await recordPackageMove(tx, {
            packageId: part.id,
            type: 'TRANSFERRED',
            qty: part.qty,
            balanceAfter: part.qty,
            warehouseId: pkg.warehouseId,
            toWarehouseId: doc.toWarehouseId,
            notes: `To ${doc.to}`,
            ...ref,
            ...(cut ? {} : fifo),
          })
          if (cut) reprint.push(cut.id)
        }
      }
      return reprint
    },
    { timeout: 60_000, maxWait: 20_000 },
  )
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'StockPackage',
    entityId: data.takes[0]?.packageId ?? doc.id,
    after: { outward: doc.number, takes: data.takes, ...(data.fifoReason ? { fifoReason: data.fifoReason } : {}) },
  })
  // The rolls now say which order they went to: its job cards can take their lot.
  if (data.type === 'MR' && data.takes.length) {
    const mr = await prisma.materialRequisition.findUnique({ where: { id: data.id }, select: { moId: true } })
    if (mr?.moId) await prisma.$transaction((tx) => fillJobCardBlanks(tx, mr.moId!), { timeout: 30_000 })
  }
  res.json({
    success: true,
    message: data.takes.length ? `Packages brought up to date with ${doc.number}.` : `Labels for ${doc.number}.`,
    data: { reprint: result },
  })
})

/**
 * Stickers made and never printed, a group a document and item, what came in
 * last first. With `sourceType` and `sourceId`, only that document's.
 */
router.get('/ready', requirePermission(MODULE, 'view'), async (req, res) => {
  const sourceType = typeof req.query.sourceType === 'string' ? req.query.sourceType : ''
  const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId : ''
  const rows = await prisma.stockPackage.findMany({
    where: { status: 'IN_STOCK', printCount: 0, ...(sourceType && sourceId ? { sourceType, sourceId } : {}) },
    select: {
      id: true,
      qty: true,
      packType: true,
      sourceType: true,
      sourceId: true,
      sourceRef: true,
      grnLineId: true,
      sourceLineId: true,
      lotNo: true,
      createdAt: true,
      item: { select: { id: true, code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
      warehouse: { select: { name: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { code: 'asc' }],
  })
  // The PO each receipt line was on, so a Book GRN receipt's rows say whose stickers they are.
  const grnLineIds = [...new Set(rows.map((r) => r.grnLineId).filter((id): id is string => Boolean(id)))]
  const poOfLine = new Map(
    grnLineIds.length
      ? (
          await prisma.gRNLine.findMany({ where: { id: { in: grnLineIds } }, select: { id: true, poLine: { select: { po: { select: { poNumber: true } } } } } })
        ).map((l) => [l.id, l.poLine?.po?.poNumber ?? null])
      : [],
  )
  // `each`: what every sticker in the group holds, when they all hold the same.
  // One group per line of the document (a GRN line, an opening stock line), so
  // Change remakes one line's stickers.
  const groups = new Map<
    string,
    {
      key: string
      sourceRef: string | null
      poNumber: string | null
      date: Date
      itemCode: string
      item: string
      designNo: string | null
      color: string | null
      styleId: string | null
      store: string
      unit: string
      qty: number
      each: number | null
      packType: string
      lots: string[]
      ids: string[]
    }
  >()
  for (const r of rows) {
    const key = [r.sourceType, r.sourceId ?? '', r.item.id, r.warehouse.name, r.grnLineId ?? '', r.sourceLineId ?? ''].join('|')
    const q = Number(r.qty)
    const g = groups.get(key) ?? {
      key,
      sourceRef: r.sourceRef,
      poNumber: r.grnLineId ? (poOfLine.get(r.grnLineId) ?? null) : null,
      date: r.createdAt,
      itemCode: r.item.code,
      item: r.item.name,
      designNo: r.item.designNo,
      color: r.item.color,
      styleId: r.item.styleId,
      store: r.warehouse.name,
      unit: r.item.uom?.symbol ?? '',
      qty: 0,
      each: q,
      packType: r.packType,
      lots: [],
      ids: [],
    }
    if (g.each !== null && Math.abs(g.each - q) > 1e-9) g.each = null
    g.qty = round3(g.qty + q)
    if (r.lotNo && !g.lots.includes(r.lotNo)) g.lots.push(r.lotNo)
    g.ids.push(r.id)
    groups.set(key, g)
  }
  res.json({ success: true, data: { count: rows.length, groups: [...groups.values()] } })
})

/**
 * Stickers found by what people remember of them — item, lot, rack, the GRN,
 * challan, PO or supplier it came on, the requisition, MO or order it went
 * to — typed as one line, or picked detail by detail.
 */
router.get('/find', requirePermission(MODULE, 'view'), async (req, res) => {
  const out = await findPackages(findSchema.parse(req.query))
  res.json({ success: true, data: out.rows, total: out.total, inStock: out.inStock })
})

/** What the find-by-details dropdowns offer. */
router.get('/find/options', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await findOptions() })
})

/** The racks in use, in one store or all of them, for the rack box to offer. */
router.get('/racks', requirePermission(MODULE, 'view'), async (req, res) => {
  const warehouseId = typeof req.query.warehouseId === 'string' ? req.query.warehouseId : null
  res.json({ success: true, data: await racksIn(prisma, warehouseId) })
})

/**
 * The sticker number each package being typed out now would get, shown
 * before anything is saved (owner, 18 Dec 2026) — same idea as a GRN number
 * preview. Nothing is reserved: saving still hands them out for real, so two
 * windows previewing at once can show the same numbers, and whichever saves
 * first takes them.
 */
router.get('/next-codes', requirePermission(MODULE, 'view'), async (req, res) => {
  const itemCode = typeof req.query.itemCode === 'string' ? req.query.itemCode.trim() : ''
  const count = Math.max(0, Math.min(1000, Number(req.query.count) || 0))
  if (!itemCode || !count) return res.json({ success: true, data: { codes: [] } })
  const codes = await prisma.$transaction((tx) => peekPackageCodes(tx, { code: itemCode }, count))
  res.json({ success: true, data: { codes } })
})

/**
 * Putting stock away: the rack is typed once, then each sticker scanned goes
 * on it. Only packages in stock; the rack is within the package's own store.
 */
router.post('/put-away', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = putAwaySchema.parse(req.body)
  const rack = normaliseRack(data.rack)
  if (!rack) throw new AppError('Type the rack first', 400, 'NO_RACK')
  const code = normaliseCode(data.code)
  const out = await prisma.$transaction(async (tx) => {
    const found = await tx.stockPackage.findFirst({ where: await scanWhere(tx, data.code), select: { id: true, item: { select: ITEM_SHADE } } })
    if (!found) throw new AppError(`No package with the code ${code}. Check the sticker, or type the number under the QR.`, 404, 'NOT_FOUND')
    const pkg = await lockPackage(tx, found.id)
    if (pkg.status !== 'IN_STOCK') {
      throw new AppError(
        `${pkg.code} is ${pkg.status === 'EMPTY' ? 'empty' : pkg.status === 'SPLIT' ? 'split into other packages' : pkg.status === 'MERGED' ? 'put together into another package' : 'withdrawn'}, so it is not on any rack.`,
        400,
        'NOT_IN_STOCK',
      )
    }
    const was = pkg.rack
    const changed = await setRack(tx, pkg, rack, { userId: req.user?.id ?? null })
    return { pkg, was, changed, shade: found.item }
  })
  const p = out.pkg
  res.json({
    success: true,
    message: out.changed ? `${p.code} put on rack ${rack}${out.was ? ` (was ${out.was})` : ''}.` : `${p.code} is already on rack ${rack}.`,
    data: { id: p.id, code: p.code, item: p.item.name, ...out.shade, qty: Number(p.qty), unit: p.item.uom?.symbol ?? '', store: p.warehouse.name, rack, was: out.was, changed: out.changed },
  })
})

/** A scanned or typed code: the package behind it. */
/**
 * Stickers printed, then changed: issued from, moved, corrected, taken off
 * hold. Each with what changed and when it was printed — to print again, or
 * leave (scanning always shows what a package holds now).
 */
router.get('/changed', requirePermission(MODULE, 'view'), async (_req, res) => {
  const changed = await changedSincePrint(prisma)
  const rows = changed.size
    ? await prisma.stockPackage.findMany({ where: { id: { in: [...changed.keys()] } }, include: pkgInclude, orderBy: [{ lastPrintedAt: 'asc' }, { code: 'asc' }], take: 2000 })
    : []
  res.json({
    success: true,
    data: rows.map((p) => ({ ...p, qty: Number(p.qty), initialQty: Number(p.initialQty), unit: p.item.uom?.symbol ?? '', changed: changed.get(p.id) ?? [] })),
  })
})

/*
 * How each kind of package's sticker looks: its size, its codes, what it
 * shows, how big, the company logo or not, how many copies. One for rolls,
 * one for boxes, bundles, cartons…; anything not set follows "Any package".
 */
const TEMPLATE_KEY = 'stickerTemplates'
const STICKER_FIELDS = ['itemCode', 'style', 'qty', 'contents', 'lot', 'challan', 'document', 'po', 'supplier', 'store', 'rack', 'notes', 'packNo'] as const
const templateSchema = z.object({
  size: z.enum(['sheet', 'roll', 'small', 'custom']),
  width: z.number().min(20).max(150).optional().nullable(),
  height: z.number().min(15).max(150).optional().nullable(),
  codes: z.enum(['both', 'qr', 'barcode']),
  fields: z.array(z.enum(STICKER_FIELDS)).max(STICKER_FIELDS.length),
  font: z.enum(['S', 'M', 'L']),
  logo: z.boolean(),
  copies: z.number().int().min(1).max(5),
})
const TEMPLATE_KINDS = ['DEFAULT', ...PACK_TYPES] as const
const templatesSchema = z.record(z.enum(TEMPLATE_KINDS), templateSchema)
type StickerTemplate = z.infer<typeof templateSchema>
const EVERY_FIELD = STICKER_FIELDS.filter((f) => f !== 'rack')
export const DEFAULT_TEMPLATES: Record<(typeof TEMPLATE_KINDS)[number], StickerTemplate> = {
  DEFAULT: { size: 'sheet', codes: 'both', fields: [...EVERY_FIELD], font: 'M', logo: false, copies: 1 },
  ROLL: { size: 'roll', codes: 'both', fields: [...EVERY_FIELD], font: 'M', logo: false, copies: 1 },
  BOX: { size: 'sheet', codes: 'both', fields: [...EVERY_FIELD], font: 'M', logo: false, copies: 1 },
  CARTON: { size: 'roll', codes: 'both', fields: [...EVERY_FIELD], font: 'L', logo: true, copies: 1 },
  BAG: { size: 'sheet', codes: 'both', fields: [...EVERY_FIELD], font: 'M', logo: false, copies: 1 },
  BUNDLE: { size: 'small', codes: 'barcode', fields: ['itemCode', 'qty', 'lot', 'packNo'], font: 'S', logo: false, copies: 1 },
  PACKET: { size: 'small', codes: 'barcode', fields: ['itemCode', 'qty', 'lot'], font: 'S', logo: false, copies: 1 },
  OTHER: { size: 'sheet', codes: 'both', fields: [...EVERY_FIELD], font: 'M', logo: false, copies: 1 },
}
// Read straight from its setting row: the preferences list keeps only the
// settings it defines.
export async function stickerTemplates() {
  const row = await prisma.appSetting.findFirst({ where: { key: TEMPLATE_KEY }, select: { value: true } })
  const saved = templatesSchema.safeParse(row?.value ?? {})
  return { ...DEFAULT_TEMPLATES, ...(saved.success ? saved.data : {}) }
}
router.get('/templates', requirePermission(MODULE, 'view'), async (_req, res) => {
  const company = await prisma.company.findFirst({ select: { logoUrl: true } })
  res.json({ success: true, data: { templates: await stickerTemplates(), fields: STICKER_FIELDS, hasLogo: Boolean(company?.logoUrl) } })
})
router.patch('/templates', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const templates = templatesSchema.parse(req.body?.templates)
  const company = await prisma.company.findFirst({ select: { id: true } })
  if (!company) throw new AppError('Company profile is not set up yet.', 409, 'NO_COMPANY')
  const before = await stickerTemplates()
  await prisma.appSetting.upsert({
    where: { companyId_key: { companyId: company.id, key: TEMPLATE_KEY } },
    update: { value: templates as never },
    create: { companyId: company.id, key: TEMPLATE_KEY, value: templates as never },
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StickerTemplates', entityId: TEMPLATE_KEY, before, after: templates })
  res.json({ success: true, message: 'Sticker settings saved.', data: { templates: await stickerTemplates() } })
})

/**
 * Packages of the same stock put together into one with its own sticker:
 * the old stickers are retired and, scanned again, name the new one.
 */
const mergeSchema = z.object({
  ids: z.array(z.string().min(1)).min(2, 'Pick at least two stickers').max(200),
  packType: z.enum(PACK_TYPES).optional().nullable(),
  notes: z.string().trim().max(120).optional().nullable(),
})
router.post('/merge', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = mergeSchema.parse(req.body)
  const result = await prisma.$transaction((tx) => mergePackages(tx, { ...data, userId: req.user?.id ?? null }), { timeout: 60_000, maxWait: 20_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: result.merged.id, before: { codes: result.codes }, after: { code: result.merged.code, qty: Number(result.merged.qty) } })
  res.status(201).json({
    success: true,
    message: `${result.codes.join(', ')} put together as ${result.merged.code}: ${Number(result.merged.qty)} ${result.unit}, ready to print.`,
    data: await detail(result.merged.id),
  })
})

/** A package's lot, kind or note put right; its quantity is corrected with Correct the quantity. */
const editSchema = z.object({
  lotNo: z.string().trim().max(60).optional().nullable(),
  packType: z.enum(PACK_TYPES).optional().nullable(),
  notes: z.string().trim().max(120).optional().nullable(),
})
router.post('/:id/edit', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = editSchema.parse(req.body)
  const result = await prisma.$transaction((tx) => editPackage(tx, { id: req.params.id, ...data, userId: req.user?.id ?? null }))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: result.pkg.id, after: { changed: result.said } })
  res.json({ success: true, message: `${result.pkg.code}: ${result.said.join('; ')}.${result.pkg.printCount ? ' Its sticker no longer says the same: print it again.' : ''}`, data: await detail(result.pkg.id) })
})

router.get('/scan/:code', requirePermission(MODULE, 'view'), async (req, res) => {
  const raw = decodeURIComponent(req.params.code)
  const code = normaliseCode(raw)
  const pkg = await prisma.stockPackage.findFirst({ where: await scanWhere(prisma, raw), select: { id: true } })
  if (!pkg) throw new AppError(`No package with the code ${code}. Check the sticker, or type the number under the QR.`, 404, 'NOT_FOUND')
  res.json({ success: true, data: await detail(pkg.id) })
})

router.get('/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await detail(req.params.id) })
})

const labelledMessage = (created: Array<{ code: string }>) =>
  `${created.length} ${created.length === 1 ? 'package' : 'packages'} labelled: ${created[0].code}${created.length > 1 ? ` to ${created[created.length - 1].code}` : ''}.`

/** Labelling stock: one package per quantity given. */
router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = groupSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, data.qtys.map((q) => ({ itemId: data.itemId, qty: q, what: 'One package' })))
  const created = await prisma.$transaction((tx) => labelGroup(tx, data, { type: 'STOCK', id: null, ref: null }, req.user?.id ?? null), {
    timeout: 60_000,
    maxWait: 20_000,
  })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'StockPackage', entityId: created[0].id, after: { codes: created.map((c) => c.code) } })
  res.status(201).json({ success: true, message: labelledMessage(created), data: created.map((c) => ({ id: c.id, code: c.code, qty: Number(c.qty) })) })
})

/**
 * Every sticker from the window at once: one transaction, so a GRN of five
 * items either gets all its stickers or none, and one print tab for them all.
 */
router.post('/plan', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await planStickers(planSchema.parse(req.body)) })
})

/**
 * "Print stickers" on a document: makes any of its stickers not made yet, by
 * the item rules, and hands back every sticker it has, to print.
 */
router.post('/auto', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = planSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, (data.lines ?? []).map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'To sticker' })))
  const made = await autoStickers(data, req.user?.id ?? null)
  const all = await prisma.stockPackage.findMany({
    where: { sourceType: data.sourceType, sourceId: data.sourceId, status: 'IN_STOCK' },
    select: { id: true },
    orderBy: { code: 'asc' },
  })
  res.json({ success: true, message: made.count ? `${made.count} new stickers made.` : '', data: { made: made.count, ids: all.map((p) => p.id) } })
})

/**
 * The stickers of one line made again in the number and sizes chosen — before
 * printing, or any time while they are still whole on the rack.
 */
router.post('/restick', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = restickSchema.parse(req.body)
  if (!data.qtys.length && !data.leaveLoose) throw new AppError('Make at least one sticker.', 400, 'NO_PACKAGES')
  await assertLineQtyFitsUnits(prisma, 'package', data.qtys.map((q) => ({ lineId: data.ids[0], qty: q, what: 'One sticker' })))
  const result = await prisma.$transaction((tx) => restickStickers(tx, data.ids, data.qtys, data.packType ?? null, req.user?.id ?? null, data.notes, Boolean(data.leaveLoose)), {
    timeout: 60_000,
    maxWait: 20_000,
  })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'StockPackage',
    entityId: result.created[0]?.id ?? data.ids[0],
    before: { codes: result.before },
    after: { codes: result.created.map((c) => c.code), qtys: data.qtys, leftLoose: result.leftLoose },
  })
  const n = result.created.length
  const loose = result.leftLoose > 0 ? ` ${result.leftLoose} ${result.unit} stays without a sticker, to label later.` : ''
  res.json({
    success: true,
    message: n
      ? `${n} ${n === 1 ? 'sticker' : 'stickers'} made in place of ${result.before.length}, ready to print.${loose}`
      : `${result.before.length} ${result.before.length === 1 ? 'sticker' : 'stickers'} taken off.${loose}`,
    data: { ids: result.created.map((c) => c.id), leftLoose: result.leftLoose },
  })
})

/** Counted once the print box opens on them: that is a print, opening the page is not. */
router.post('/printed', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const { ids, linkAddress } = z
    .object({
      ids: z.array(z.string().min(1)).min(1).max(500),
      /** The sticker link address the label page drew the QRs with ("" for the bare code). */
      linkAddress: z.string().max(500).nullish(),
    })
    .parse(req.body)
  // What the QRs on this print carry (19 Dec 2026), so the sticker drawn on a screen stays the one on
  // the roll. The page's own word is taken when it is the bare code or today's address — a page opened
  // before the address changed printed the old way; anything else, today's address. Never a link of
  // the page's own making.
  const current = (stickerAddress((await prisma.company.findFirst({ select: { stickerLinkAddress: true } }))?.stickerLinkAddress) ?? '').trim()
  const said = linkAddress == null ? null : linkAddress.trim()
  const printedWith = said !== null && (said === '' || said === current) ? said : current
  const updated = await prisma.$transaction(async (tx) => {
    const live = await tx.stockPackage.findMany({ where: { id: { in: ids }, status: 'IN_STOCK' }, select: { id: true, warehouseId: true, qty: true, printCount: true } })
    if (!live.length) return 0
    await tx.stockPackage.updateMany({ where: { id: { in: live.map((p) => p.id) } }, data: { printCount: { increment: 1 }, lastPrintedAt: new Date(), printedLinkAddress: printedWith } })
    // The same code every time: a reprint is logged against it, never a new sticker.
    await tx.stockPackageMove.createMany({
      data: live.map((p) => ({
        packageId: p.id,
        type: 'PRINTED' as const,
        qty: 0,
        balanceAfter: p.qty,
        warehouseId: p.warehouseId,
        notes: p.printCount > 0 ? `Reprint ${p.printCount + 1}` : 'First print',
        createdById: req.user?.id ?? null,
      })),
    })
    return live.length
  })
  res.json({ success: true, data: { updated } })
})

router.post('/batch', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = batchSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, data.groups.flatMap((g) => g.qtys.map((q) => ({ itemId: g.itemId, qty: q, what: 'One package' }))))
  const sourceRef = await sourceRefOf(data.sourceType, data.sourceId)
  if (!sourceRef) throw new AppError('That document does not exist', 404, 'NOT_FOUND')
  const created = await prisma.$transaction(
    async (tx) => {
      const all = []
      // A Job Work In receipt's material is labelled with its own lot, whatever was sent (5 Dec 2026).
      const lotOf = data.sourceType === 'CUSTOMER_GRN' ? await lotsByItem(tx, data.sourceId) : new Map<string, string>()
      for (const g of data.groups) {
        const group = lotOf.has(g.itemId) ? { ...g, lotNo: lotOf.get(g.itemId) } : g
        all.push(...(await labelGroup(tx, group, { type: data.sourceType, id: data.sourceId, ref: sourceRef }, req.user?.id ?? null)))
      }
      return all
    },
    { timeout: 120_000, maxWait: 20_000 },
  )
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'StockPackage',
    entityId: created[0].id,
    after: { from: sourceRef, codes: created.map((c) => c.code) },
  })
  res.status(201).json({ success: true, message: labelledMessage(created), data: created.map((c) => ({ id: c.id, code: c.code, qty: Number(c.qty) })) })
})

/** Putting one package on a rack, or taking it off (rack null). */
router.post('/:id/rack', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const rack = normaliseRack(rackSchema.parse(req.body).rack)
  const pkg = await prisma.$transaction(async (tx) => {
    const p = await lockPackage(tx, req.params.id)
    if (p.status !== 'IN_STOCK') throw new AppError(`${p.code} has nothing in it, so it is not on any rack.`, 400, 'NOT_IN_STOCK')
    await setRack(tx, p, rack, { userId: req.user?.id ?? null })
    return p
  })
  res.json({
    success: true,
    message: rack ? `${pkg.code} is on rack ${rack}.` : `${pkg.code} is no longer on a rack.`,
    data: await detail(pkg.id),
  })
})

/** Issuing from a scanned package against a requisition. The rest stays in the package. */
router.post('/:id/issue', allowedOnAnyOf(['inventory.requisitions'], 'edit', 'issue material against a requisition'), async (req: AuthRequest, res) => {
  const data = issueSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'package', [{ lineId: req.params.id, qty: data.qty, what: 'From the package' }])
  // Kept for the audit trail of a first issue; a repeat writes none.
  let audit: { mr: unknown; handedOver: unknown } | null = null
  const result = await prisma.$transaction(
    async (tx) => onceFor(tx, data.requestId, 'PACKAGE_ISSUE', req.user?.id ?? null, async () => {
      const pkg = await lockPackage(tx, req.params.id)
      const unit = pkg.item.uom?.symbol ?? ''
      if (pkg.status === 'EMPTY') {
        // Already used up: say where it went, so nobody hunts for the roll.
        const last = await tx.stockPackageMove.findFirst({ where: { packageId: pkg.id, type: 'ISSUED' }, orderBy: { createdAt: 'desc' } })
        throw new AppError(
          last
            ? `Sticker ${pkg.code} was already issued on ${last.createdAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} to ${last.referenceNumber ?? 'a requisition'}${last.notes ? ` (${last.notes})` : ''}. No second issue was posted.`
            : `Sticker ${pkg.code} is empty; nothing can be issued from it. No issue was posted.`,
          409,
          'ALREADY_ISSUED',
        )
      }
      if (pkg.status === 'SPLIT' || pkg.status === 'MERGED') throw new AppError(await retiredMessage(tx, pkg, unit, 'Nothing was issued.'), 409, 'STICKER_RETIRED')
      if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} is withdrawn; nothing can be issued from it.`, 400, 'NOT_IN_STOCK')
      // A machine is not used up: it moves to the department it works at.
      if (pkg.item.type === 'FIXED_ASSET') {
        throw new AppError(`${pkg.code} is a fixed asset (${pkg.item.code}). It is not issued: move it to the department it goes to, with Move.`, 400, 'FIXED_ASSET')
      }
      // A held roll stays on the rack until an approver releases it or it goes back to the customer.
      if (pkg.grade === 'R') {
        throw new AppError(`${pkg.code} is on hold: rejected at receipt${pkg.sourceRef ? ` on ${pkg.sourceRef}` : ''}. It cannot be issued until an approver releases it.`, 409, 'HELD')
      }
      if (pkg.grade === 'Q') throw new AppError(`${pkg.code} is To inspect: it came back from a job worker and waits for inspection. It cannot be issued until it is inspected.`, 409, 'TO_INSPECT')
      if (data.qty > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} has only ${Number(pkg.qty)} ${unit} in it.`, 400, 'OVER_PACKAGE')
      const line = await tx.materialRequisitionLine.findUnique({ where: { id: data.lineId }, select: { mrId: true, itemId: true, ownership: true, ownerCustomerId: true } })
      if (!line || line.mrId !== data.mrId) throw new AppError('That line is not on this requisition.', 400, 'WRONG_LINE')
      if (line.itemId !== pkg.itemId) throw new AppError(`That requisition line is not for ${pkg.item.name}.`, 400, 'WRONG_ITEM')
      if (line.ownership !== pkg.ownership || (line.ownerCustomerId ?? null) !== (pkg.ownerCustomerId ?? null)) {
        throw new AppError("That requisition wants a different owner's stock than this package holds.", 400, 'WRONG_OWNER')
      }

      // Whose roll it is (multi-brand phase 5): an MO's issue may take its own
      // brand's rolls and central ones; another brand's earmark is not its to take.
      const forMo = await tx.materialRequisition.findUnique({ where: { id: data.mrId }, select: { mo: { select: { brandId: true } } } })
      const usable: Array<string | null> = line.ownership === 'OWNED' && forMo?.mo?.brandId ? [forMo.mo.brandId, null] : [null]
      if (!usable.includes(pkg.brandId ?? null)) {
        const whose = pkg.brandId ? (await tx.brand.findUnique({ where: { id: pkg.brandId }, select: { name: true } }))?.name : null
        throw new AppError(`${pkg.code} is assigned to ${whose ?? 'another brand'}: it is not this requisition's to issue. Scan another roll, or move it between the brands first (approved).`, 409, 'OTHER_BRANDS_STOCK')
      }

      // FIFO: an older package of the same item in this store goes first,
      // unless the store manager lets this one go, with a reason.
      const fifo = await checkFifo(tx, pkg, req.user, data.fifoReason, unit, [], usable)

      // The issue itself, with every rule the Issue screen has.
      // The scanned package comes down below, by itself: no other sticker is touched.
      const issued = await issueRequisition(tx, data.mrId, { lines: [{ lineId: data.lineId, issueQty: data.qty, warehouseId: pkg.warehouseId }] }, req.user, { stickers: 'caller', fromShare: pkg.brandId ?? null })

      // A roll kept tracked after issue (docs/16 R2, R3): it goes on the floor
      // to the receiver, whole or as a sticker of its own for the part issued.
      const category = (await tx.item.findUnique({ where: { id: pkg.itemId }, select: { categoryId: true } }))?.categoryId
      if ((await onFloorRules(tx))(category)) {
        const mr = { id: issued.after.id, mrNumber: issued.after.mrNumber, moId: issued.after.moId ?? null }
        const to = await receiverFor(tx, { moId: mr.moId, departmentId: issued.after.departmentId }, data.toContractorId)
        const went = await issueToFloor(tx, pkg, data.qty, { mr, to, userId: req.user!.id, unit, scanned: true, fifo })
        audit = { mr: issued.after, handedOver: issued.handedOver }
        const stays = went.cutOff ? round3(Number(pkg.qty) - data.qty) : 0
        return {
          pkgId: pkg.id,
          scannedId: pkg.id,
          code: pkg.code,
          mrId: issued.after.id,
          mrNumber: issued.after.mrNumber,
          left: stays,
          issuedAs: went.code,
          newSticker: went.cutOff ? { id: went.id, code: went.code, qty: went.qty } : null,
          fifoReason: fifo.fifoReason,
          onFloor: { handoverId: went.handoverId, to: went.to.name } as { handoverId: string; to: string } | null,
          message: went.cutOff
            ? `${data.qty} ${unit} of ${pkg.code} issued on ${issued.after.mrNumber} as ${went.code}, to ${went.to.name}: print its sticker. It is theirs once they count it in; ${stays} ${unit} stays on ${pkg.code}.`
            : `${pkg.code} (${data.qty} ${unit}) issued on ${issued.after.mrNumber} to ${went.to.name}. It stays tracked on the floor and is theirs once they count it in.`,
        }
      }

      // Part of a packet: it keeps its code and its sticker, and only what it
      // holds goes down — 50, then 40, then 35. All of it: the packet is empty.
      const ref = { referenceType: 'MATERIAL_REQUISITION', referenceId: data.mrId, referenceNumber: issued.after.mrNumber }
      const { left } = await takeFromPackage(tx, pkg, data.qty, {
        ...ref,
        ...fifo,
        notes: `To ${issued.after.department?.name ?? 'production'}`,
        userId: req.user?.id ?? null,
      })
      audit = { mr: issued.after, handedOver: issued.handedOver }
      return {
        pkgId: pkg.id,
        scannedId: pkg.id,
        code: pkg.code,
        mrId: issued.after.id,
        mrNumber: issued.after.mrNumber,
        left,
        issuedAs: pkg.code,
        // A part issued no longer makes a new sticker; kept for a repeat of an issue from before.
        newSticker: null as { id: string; code: string; qty: number } | null,
        fifoReason: fifo.fifoReason,
        onFloor: null as { handoverId: string; to: string } | null,
        message:
          left > 0
            ? `${data.qty} ${unit} issued from ${pkg.code} against ${issued.after.mrNumber}. ${left} ${unit} left on the same sticker.`
            : `${data.qty} ${unit} issued from ${pkg.code} against ${issued.after.mrNumber}. The package is now empty.`,
      }
    }),
    { timeout: 60_000, maxWait: 20_000 },
  )
  const done = result.result
  if (audit) {
    const a = audit as { mr: Record<string, unknown>; handedOver: unknown }
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'StockPackage',
      entityId: done.scannedId ?? done.pkgId,
      after: { issued: data.qty, against: done.mrNumber, issuedAs: done.issuedAs, left: done.left, newSticker: done.newSticker?.code ?? null, fifoReason: done.fifoReason ?? null },
    })
    // The requisition's own history shows the issue too, as a typed one would.
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'MaterialRequisition',
      entityId: done.mrId,
      after: { ...a.mr, handedOverNow: a.handedOver, byScanOf: done.code },
    })
  }
  res.json({
    success: true,
    message: result.repeat ? `${done.message} (That was the same scan again: nothing more was issued.)` : done.message,
    data: { ...(await detail(done.pkgId)), newSticker: done.newSticker ?? null, onFloor: done.onFloor ?? null },
    repeat: result.repeat,
  })
})

// ─── Rolls on the floor (docs/16 Phase 2) ───────────────────────────────────

/** GET /requisitions/:mrId/receivers — whom a requisition's rolls may go to: "To whom". */
router.get('/requisitions/:mrId/receivers', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await prisma.$transaction((tx) => receiverChoices(tx, req.params.mrId)) })
})

/** POST /:id/hand-over — a roll on the floor handed on to another holder (R7). */
router.post('/:id/hand-over', allowedOnAnyOf(['inventory.stickers', 'production.floor'], 'edit', 'hand a roll on'), async (req: AuthRequest, res) => {
  const data = handOnSchema.parse(req.body)
  const result = await prisma.$transaction(
    (tx) =>
      onceFor(tx, data.requestId, 'PACKAGE_HAND_ON', req.user!.id, async () => {
        const r = await handOn(tx, req.params.id, { to: data.to, scanned: data.scanned, notes: data.notes }, req.user!.id)
        return { handoverId: r.handover.id, code: r.code, message: r.message }
      }),
    { timeout: 60_000, maxWait: 20_000 },
  )
  if (!result.repeat) await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: req.params.id, after: { handedOn: data.to, handoverId: result.result.handoverId } })
  res.json({ success: true, message: result.result.message, data: await detail(req.params.id), repeat: result.repeat })
})

/** POST /handovers/:id/count-in — the receiver's count (R4): the roll is theirs from now. */
/**
 * Who may count a roll in: the production floor, or the contractor it is on its
 * way to, on their own login (docs/16 R36) — nobody else's.
 */
const mayCountIn = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (userCan(req.user, 'production.floor', 'create')) return next()
  const mine = req.user?.contractorId
  if (!mine) return allowedOnAnyOf(['production.floor'], 'create', 'count in a roll')(req, res, next)
  prisma.packageHandover
    .findUnique({ where: { id: req.params.id }, select: { toKind: true, toId: true } })
    .then((h) => (h?.toKind === 'CONTRACTOR' && h.toId === mine ? next() : res.status(403).json({ success: false, message: NOT_YOURS, code: 'NOT_YOURS' })))
    .catch(next)
}

router.post('/handovers/:id/count-in', mayCountIn, async (req: AuthRequest, res) => {
  const data = countInSchema.parse(req.body ?? {})
  const result = await prisma.$transaction(
    (tx) => countIn(tx, req.params.id, { receivedQty: data.receivedQty, scanned: data.scanned, notes: data.notes, clientKey: data.requestId ?? null }, req.user!.id),
    { timeout: 60_000, maxWait: 20_000 },
  )
  if (!result.repeat) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PackageHandover',
      entityId: result.handover.id,
      after: { countedIn: Number(result.handover.receivedQty), short: Number(result.handover.shortQty), excess: Number(result.handover.excessQty) },
    })
  }
  res.json({
    success: true,
    message: result.repeat ? `${result.message} (That was the same count again: nothing more was recorded.)` : result.message,
    data: await detail(result.handover.packageId),
    repeat: result.repeat,
  })
})

/** POST /handovers/:id/settle — a hand-over's short or excess settled (R6), never by who counted it in. */
router.post('/handovers/:id/settle', allowedOnAnyOf(['inventory.stickers'], 'approve', 'settle a difference on a roll'), async (req: AuthRequest, res) => {
  const data = settleSchema.parse(req.body)
  const before = await prisma.packageHandover.findUnique({ where: { id: req.params.id } })
  const result = await prisma.$transaction((tx) => settleHandover(tx, req.params.id, data, req.user!.id), { timeout: 60_000, maxWait: 20_000 })
  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'PackageHandover', entityId: req.params.id, before, after: { ...result.handover, settled: data } })
  res.json({ success: true, message: result.message, data: await detail(result.handover.packageId) })
})

/**
 * POST /:id/return — an end-bit back in a store on its own sticker (R15): the
 * floor return is written for what was measured, against the requisition it
 * was issued on, and the same code goes back in stock. No new sticker.
 */
router.post('/:id/return', allowedOnAnyOf(['inventory.stickers', 'inventory.requisitions'], 'edit', 'take a roll back into the store'), async (req: AuthRequest, res) => {
  const data = endBitReturnSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'package', [{ lineId: req.params.id, qty: data.qty, what: 'Back from the floor' }])
  const result = await prisma.$transaction(
    (tx) =>
      onceFor(tx, data.requestId, 'PACKAGE_END_BIT_RETURN', req.user!.id, async () => {
        const pkg = await lockPackage(tx, req.params.id)
        await assertHeld(tx, pkg)
        const on = await issueOf(tx, pkg)
        if (!on) throw new AppError(`${pkg.code} was not issued on a requisition, so it cannot come back against one.`, 400, 'NO_REQUISITION')
        const fr = await returnFromFloor(
          tx,
          on.mrId,
          { reason: data.reason || `End-bit of ${pkg.code}, on its own sticker`, lines: [{ lineId: on.lineId, qty: data.qty, warehouseId: data.warehouseId }] },
          req.user!.id,
          // Its own sticker comes back by itself, just below: nothing else is put back for it.
          { putBack: false },
        )
        const back = await endBitBack(
          tx,
          pkg,
          { qty: data.qty, warehouseId: data.warehouseId, rack: normaliseRack(data.rack), floorReturn: { id: fr.returnId, returnNumber: fr.returnNumber }, scanned: data.scanned },
          req.user!.id,
        )
        return { mrId: on.mrId, returnNumber: fr.returnNumber, handoverId: back.handover.id, message: `${fr.returnNumber}: ${back.message}` }
      }),
    { timeout: 60_000, maxWait: 20_000 },
  )
  if (!result.repeat) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: req.params.id, after: { returnedOn: result.result.returnNumber, qty: data.qty, warehouseId: data.warehouseId } })
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'MaterialRequisition', entityId: result.result.mrId, after: { floorReturn: result.result.returnNumber, endBitOf: req.params.id } })
  }
  res.json({ success: true, message: result.result.message, data: await detail(req.params.id), repeat: result.repeat })
})

/** POST /:id/declare-waste — an end-bit declared waste (R15): above the threshold, by an approver. */
router.post('/:id/declare-waste', allowedOnAnyOf(['inventory.stickers', 'production.floor'], 'edit', 'declare a roll waste'), async (req: AuthRequest, res) => {
  const data = wasteSchema.parse(req.body)
  const result = await prisma.$transaction(
    (tx) =>
      onceFor(tx, data.requestId, 'PACKAGE_WASTE', req.user!.id, async () => {
        const r = await declareWaste(tx, req.params.id, { lossReasonId: data.lossReasonId, notes: data.notes, mayApprove: userCan(req.user, 'inventory.stickers', 'approve') }, req.user!.id)
        return { code: r.code, message: r.message }
      }),
    { timeout: 60_000, maxWait: 20_000 },
  )
  if (!result.repeat) await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: req.params.id, after: { declaredWaste: true, lossReasonId: data.lossReasonId } })
  res.json({ success: true, message: result.result.message, data: await detail(req.params.id), repeat: result.repeat })
})

/**
 * Moving a package to another store. The whole of it moves with its label;
 * part of it moves as a new package with its own label, which needs printing,
 * and this one keeps its code for what stays on its rack.
 */
router.post('/:id/transfer', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = transferSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'package', [{ lineId: req.params.id, qty: data.qty, what: 'From the package' }])
  const result = await prisma.$transaction(
    async (tx) => {
      const pkg = await lockPackage(tx, req.params.id)
      const unit = pkg.item.uom?.symbol ?? ''
      if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} has nothing in it to move.`, 400, 'NOT_IN_STOCK')
      if (pkg.grade === 'R') throw new AppError(`${pkg.code} is on hold (rejected at receipt), so it stays where it is until it is released or sent back.`, 409, 'HELD')
      if (pkg.grade === 'Q') throw new AppError(`${pkg.code} is To inspect: it came back from a job worker and waits for inspection, so it stays where it is until it is inspected.`, 409, 'TO_INSPECT')
      if (data.toWarehouseId === pkg.warehouseId) throw new AppError(`${pkg.code} is already in ${pkg.warehouse.name}.`, 400, 'SAME_STORE')
      if (data.qty > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} has only ${Number(pkg.qty)} ${unit} in it.`, 400, 'OVER_PACKAGE')
      // FIFO: an older package of the same item in this store, of the same
      // share, goes first, unless the store manager lets this one go, with a reason.
      const fifo = await checkFifo(tx, pkg, req.user, data.fifoReason, unit, [], [pkg.brandId ?? null])

      const note = await createTransfer(
        tx,
        {
          fromWarehouseId: pkg.warehouseId,
          toWarehouseId: data.toWarehouseId,
          notes: `Package ${pkg.code}`,
          lines: [{ itemId: pkg.itemId, qty: data.qty, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId }],
        },
        req.user?.id ?? null,
        // The scanned package moves itself below.
        { stickers: 'caller' },
      )
      // Part of it: the part that goes gets a sticker of its own in the other
      // store, and this one keeps its code for what stays here.
      const ref = { referenceType: 'STOCK_TRANSFER', referenceId: note.id, referenceNumber: note.transferNumber }
      const cut = await cutOffForMove(tx, pkg, data.qty, {
        notes: `moved to ${note.toWarehouse.name} on ${note.transferNumber}`,
        userId: req.user?.id ?? null,
        unit,
        toWarehouseId: data.toWarehouseId,
        ...ref,
        ...fifo,
      })
      const part = cut ?? { id: pkg.id, code: pkg.code, qty: round3(Number(pkg.qty)) }
      // A rack belongs to the store it is in: put away again on arrival.
      await tx.stockPackage.update({ where: { id: part.id }, data: { warehouseId: data.toWarehouseId, rack: null } })
      await recordPackageMove(tx, {
        packageId: part.id,
        type: 'TRANSFERRED',
        qty: 0,
        balanceAfter: part.qty,
        warehouseId: pkg.warehouseId,
        toWarehouseId: data.toWarehouseId,
        ...ref,
        // A whole package moving carries its own FIFO reason; a part's is on the package it came from.
        ...(cut ? {} : fifo),
        userId: req.user?.id ?? null,
      })
      return { pkg, note, part, cut, left: cut ? round3(Number(pkg.qty) - data.qty) : 0, unit, to: note.toWarehouse.name, fifo }
    },
    { timeout: 60_000, maxWait: 20_000 },
  )
  const { pkg, part, cut } = result
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'StockPackage',
    entityId: pkg.id,
    after: { moved: data.qty, to: result.to, note: result.note.transferNumber, movedAs: part.code, left: result.left, fifoReason: result.fifo.fifoReason },
  })
  res.json({
    success: true,
    message: cut
      ? `${data.qty} ${result.unit} moved to ${result.to} as ${cut.code}; ${result.left} ${result.unit} stays here on ${pkg.code}. Print the sticker for ${cut.code} and stick it on.`
      : `${pkg.code} moved to ${result.to} on ${result.note.transferNumber}.`,
    data: { ...(await detail(pkg.id)), newPackage: cut ? { id: cut.id, code: cut.code } : null, newPackages: cut ? [cut] : [] },
  })
})

/**
 * Splitting or repacking: new packages cut from this one, each with its own
 * label. Whatever is not cut off goes on a new label too, and this one is
 * retired — a sticker never stays on a roll holding less than it says.
 */
router.post('/:id/split', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = splitSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'package', data.qtys.map((q) => ({ lineId: req.params.id, qty: q, what: 'One new package' })))
  const result = await prisma.$transaction(
    async (tx) => {
      const pkg = await lockPackage(tx, req.params.id)
      const unit = pkg.item.uom?.symbol ?? ''
      if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} has nothing in it to split.`, 400, 'NOT_IN_STOCK')
      const total = round3(data.qtys.reduce((s, q) => s + q, 0))
      if (total > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} has ${Number(pkg.qty)} ${unit}; the new packages add up to ${total}.`, 400, 'OVER_PACKAGE')
      const left = round3(Number(pkg.qty) - total)
      const children = await createPackages(tx, {
        spot: { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId },
        packType: pkg.packType,
        packUnit: pkg.packUnit,
        qtys: left > 0.0005 ? [...data.qtys, left] : data.qtys,
        lotNo: pkg.lotNo,
        supplierLot: pkg.supplierLot,
        rack: pkg.rack,
        notes: `Split from ${pkg.code}`,
        sourceType: 'SPLIT',
        sourceId: pkg.sourceId,
        sourceRef: pkg.sourceRef,
        grnLineId: pkg.grnLineId,
        parentId: pkg.id,
        userId: req.user?.id ?? null,
        fromPackage: true,
        unit,
        itemName: pkg.item.name,
        // A held roll's pieces are held too.
        grade: pkg.grade,
      })
      await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: 0, status: 'SPLIT' } })
      await recordPackageMove(tx, {
        packageId: pkg.id,
        type: 'SPLIT',
        qty: -Number(pkg.qty),
        balanceAfter: 0,
        warehouseId: pkg.warehouseId,
        notes: `Sticker retired: into ${children.map((c) => c.code).join(', ')}${left > 0.0005 ? ` (${children[children.length - 1].code} is the ${left} ${unit} that was left)` : ''}`,
        userId: req.user?.id ?? null,
      })
      return { pkg, children, left, unit }
    },
    { timeout: 60_000, maxWait: 20_000 },
  )
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: result.pkg.id, after: { splitInto: result.children.map((c) => c.code) } })
  const rest = result.left > 0.0005 ? result.children[result.children.length - 1] : null
  res.json({
    success: true,
    message: `${result.pkg.code} split into ${result.children.length} new ${result.children.length === 1 ? 'package' : 'packages'}${rest ? `, ${rest.code} being the ${result.left} ${result.unit} that was left` : ''}. ${result.pkg.code} is retired: print the new labels.`,
    data: { ...(await detail(result.pkg.id)), newPackages: result.children.map((c) => ({ id: c.id, code: c.code, qty: Number(c.qty) })) },
  })
})

/**
 * Setting a package's quantity to what is actually in it. The store's stock is
 * not changed here — that is a stock count — so a package can be brought down
 * to match, or up only as far as loose stock allows.
 */
router.post('/:id/correct', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = correctSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'package', [{ lineId: req.params.id, qty: data.qty, what: 'From the package' }])
  const result = await prisma.$transaction(async (tx) => {
    const pkg = await lockPackage(tx, req.params.id)
    const unit = pkg.item.uom?.symbol ?? ''
    if (pkg.status === 'VOID') throw new AppError(`${pkg.code} was withdrawn.`, 400, 'VOID')
    // An emptied or split sticker stays dead: bringing its code back would let
    // a roll that already went to the floor be issued a second time. A roll
    // found again is put on the books by a stock count, with a fresh sticker.
    if (pkg.status !== 'IN_STOCK') {
      throw new AppError(
        `${pkg.code} is ${pkg.status === 'EMPTY' ? 'used up' : pkg.status === 'MERGED' ? 'put together into another package' : 'split into other packages'}, and a used sticker is never brought back. If the roll is really on the rack, record it in a stock count: it gets a new sticker.`,
        409,
        'STICKER_USED',
      )
    }
    const change = round3(data.qty - Number(pkg.qty))
    if (change > 0) {
      // The same lock every movement of this stock takes, so the loose figure cannot change under us.
      await lockedBalanceOf(tx, { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId })
      const pos = await positionOf(tx, { itemId: pkg.itemId, warehouseId: pkg.warehouseId, ownership: pkg.ownership, ownerCustomerId: pkg.ownerCustomerId })
      if (change > pos.loose + 1e-9) {
        throw new AppError(
          `${pkg.warehouse.name} has only ${Math.max(0, pos.loose)} ${unit} of ${pkg.item.name} outside packages, so this one cannot go up by ${change}. If there is more on the rack than the books say, record a stock count first.`,
          400,
          'NOT_ENOUGH_LOOSE',
        )
      }
    }
    await tx.stockPackage.update({ where: { id: pkg.id }, data: { qty: data.qty, status: data.qty > 0 ? 'IN_STOCK' : 'EMPTY' } })
    await recordPackageMove(tx, { packageId: pkg.id, type: 'CORRECTED', qty: change, balanceAfter: data.qty, warehouseId: pkg.warehouseId, notes: data.reason, userId: req.user?.id ?? null })
    return { pkg, unit, change }
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: result.pkg.id, before: { qty: Number(result.pkg.qty) }, after: { qty: data.qty, reason: data.reason } })
  res.json({ success: true, message: `${result.pkg.code} now holds ${data.qty} ${result.unit}.`, data: await detail(result.pkg.id) })
})

/** Withdrawing a label: printed by mistake, or the package is not on the rack. Stock is not touched. */
router.post('/:id/void', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = voidSchema.parse(req.body)
  const pkg = await prisma.$transaction(async (tx) => {
    const p = await lockPackage(tx, req.params.id)
    if (p.status === 'VOID') throw new AppError(`${p.code} is already withdrawn.`, 400, 'VOID')
    await tx.stockPackage.update({ where: { id: p.id }, data: { qty: 0, status: 'VOID' } })
    await recordPackageMove(tx, { packageId: p.id, type: 'VOIDED', qty: -Number(p.qty), balanceAfter: 0, warehouseId: p.warehouseId, notes: data.reason, userId: req.user?.id ?? null })
    return p
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockPackage', entityId: pkg.id, before: { status: pkg.status, qty: Number(pkg.qty) }, after: { status: 'VOID', reason: data.reason } })
  res.json({ success: true, message: `${pkg.code} withdrawn. Its stock is now loose in ${pkg.warehouse.name}; label it again if needed.`, data: await detail(pkg.id) })
})

export default router
