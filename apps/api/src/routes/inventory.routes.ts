import { Router } from 'express'
import type { z } from 'zod'
import { prisma, Prisma } from '@ld-erp/database'
import type { ItemType, JobWorkByCountReason, LossPaidBy, MOStatus } from '@prisma/client'
import { AppError } from '../middleware/errorHandler'
import { isAdmin, requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { financialYearOf, nextDocumentNumber, peekDocumentNumber } from '../lib/docNumber'
import { rememberVehicle, vehiclesOf } from '../services/supplierVehicles.service'
import { getPrintHeader } from '../lib/printData'
import { assertStockUnused, balanceOf, lockBalances, lockedBalanceOf, onHand, partsForValue, recordMovement, reorderStatus, transferStock, sharesOf } from '../services/stock.service'
import { lockRow } from '../lib/lockRow'
import { stepBackDocumentNumber } from '../lib/numberSeries'
import { MOVEMENT_DOC_JOIN, movementDocs } from '../services/movementDocs.service'
import { approveRequisition, lockRequisition, refuseRequisition } from '../services/requisition.service'
import { approveAdjustment, rejectAdjustment, brandLosses } from '../services/stockAdjustment.service'
import { qcByGrnLine } from '../services/grnQc.service'
import { checkFifo, cutOffForMove, lockPackage, packageRule, packageRules, positionOf, recordPackageMove, stickerDefaultsFrom, takeFromPackage } from '../services/package.service'
import { getNumericPreference } from '../lib/preferences'
import { createPurchaseNoteIn } from './purchase-notes.routes'
import { assertNotCancelling, soOfMo } from '../services/orderCancel.service'
import { createNoteSchema } from '../schemas/purchase-note.schemas'
import * as customerMaterialImport from '../services/customerMaterialImport.service'
import * as openingStock from '../services/openingStock.service'
import * as countSheet from '../services/openingCountSheet.service'
import * as openingControl from '../services/openingControl.service'
import * as processStock from '../services/processStock.service'
import { processLadder } from '../services/processFloor.service'
import { trackedRoutings } from '../services/styleTrack.service'
import { z as zod } from 'zod'
import { inventoryDashboard } from '../services/inventoryDashboard.service'
import {
  stockInSchema,
  STOCK_IN_SOURCES,
  adjustmentSchema,
  cancelCustomerGrnSchema,
  deleteCustomerGrnSchema,
  postCustomerGrnSchema,
  postManyCustomerGrnSchema,
  inspectCustomerGrnSchema,
  sendBackCustomerGrnSchema,
  releaseCustomerGrnSchema,
  cancelCustomerReturnSchema,
  cancelJobWorkChallanSchema,
  closeJobWorkChallanSchema,
  cancelTransferSchema,
  createCustomerGrnSchema,
  createCustomerReturnSchema,
  createJobWorkChallanSchema,
  createJobWorkReturnSchema,
  approveRequisitionSchema,
  createRequisitionSchema,
  requisitionSourcingSchema,
  requisitionPlanSchema,
  issueAllSchema,
  issueRequisitionSchema,
  linkRequisitionMoSchema,
  rejectRequisitionSchema,
  rejectAdjustmentSchema,
  floorReturnSchema,
  closeRequisitionSchema,
  reserveRequisitionSchema,
  releaseReservationSchema,
  transferSchema,
  receiveTransferSchema,
  sendBackTransferSchema,
  writeOffTransferSchema,
} from '../schemas/inventory.schemas'
import * as transit from '../services/transitTransfer.service'
import { moveTags, tagPosition, tagsForTransferLine, transferTagsIn, type TagKey } from '../services/garmentTransfer.service'
import { autoStickers, stickersNote, withdrawStickers } from '../services/stickers.service'
import { assertOwnersFitOrder } from '../services/ownership.service'
import { firstChallanOf, markOrderSent, markOrderUnsent, orderForChallan, unitStoreFor } from '../services/jobWork/sendOut'
import { challanTracking } from '../services/jobWork/challanTracking.service'
import { cleanEWayNo, eWayFor } from '../services/jobWork/eway'
import { gstReturnByOf } from '../services/jobWork/figures'
import { isInspected } from '../services/jobWork/inspected'
import { assertOurStore } from '../services/jobWork/ourStore'
import { assertTheirChallanNew } from '../services/jobWork/theirChallan'
import { lockChallans } from '../services/jobWork/locks'
import { applyStickersBack, assertBalanceKept, BACK_REF, BY_COUNT_WORDS, closeSentOnByCount, emptyPlan, SENT_ON_BY_COUNT_REF, stickerLines, undoStickersBack, UNUSED_REF, type StickerLine, type StickerPlan } from '../services/jobWork/rollsBack.service'
import { kindOf as lossKindOf, namedReasons } from '../services/jobWork/lossReasons'
import { chargeFor, chargeTerms, earnsCharge, kgPerPieceOf, propose, recordCharge, undoChargesOf, type ChargeTerms } from '../services/jobWork/charges.service'
import { assertNotSavedAlready, createOnce, onceFor, requestIdOf } from '../lib/onceFor'
import { assertStoresOffer, offeredSql } from '../services/availability.service'
import { CGRN_STATUS_LABEL, HELD, heldByLine, lotsByItem, postGrnStock, releaseHeld, reverseGrnStock, takeHeldPackages } from '../services/customerGrn.service'
import { customerRollsOf, saveCustomerRollDetails } from '../services/customerRolls.service'
import { rollDetailsSchema } from '../schemas/grn.schemas'
import { fillJobCardBlanks } from '../services/jobCard.service'
import { syncMaterialPending } from '../services/materialReady.service'
import { assertGeneralStores } from '../lib/sampleStore'
import { assertLineQtyFitsUnits, assertQtyFitsUnits, assertRequisitionFitsUnits, otherUnitsOf } from '../services/unitQuantity.service'
import { orderBrand } from '../lib/orderBrand'
import { ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { AUTHORISED_MO_STATUSES, STATUS_WORDS, assertAutoAllowed, assertOwnBrand, autoForIssue, ownShare, returnShares, shareFree, shareName } from '../services/brandStock.service'
import { assertWithinPermitted } from '../services/materialExtra.service'
import { assertNoVariantParents } from '../lib/variants'
import { afterChallanRollsBack, afterChallanRollsSent, assertNoRollsOnFloor, onFloorRules, rollsSentOn, undoEndBitReturns } from '../services/sticker/custody.service'
import { lotTakenBy, moveBackMoved, PUT_BACK_REF, putBackOnStickers, takeBackPutBacks } from '../services/sticker/putBack.service'
import { assertNoExpenseItems } from '../services/itemGroups.service'
import { checkSticker, checkStickersInOrder, claimIssueList, issueAll, issueListsOf, issueTyped, readIssueList, recordIssueList, saveIssueList, stickerFacts } from '../services/requisitionIssue.service'
import { stickerAddress } from '../services/sticker/site'

/** The slip's pick list: each sticker going out, its quantity and its rack, as the store finds the boxes. */
function pickListOf(rows: Array<{ code: string; item?: string | null; qty?: number | null; unit?: string | null; rack?: string | null }>) {
  return rows.map((p) => ({ code: p.code, item: p.item ?? null, qty: p.qty ?? null, unit: p.unit ?? null, rack: p.rack ?? null }))
}
import { dryRun } from '../lib/dryRun'
import { receiveOf, unnumbered } from '../services/jobWork/receive.service'
import { PREVIEW_NUMBER } from '@ld-erp/shared'

/**
 * An item's design no. and colour, flat on a row the screens read (27 Nov
 * 2026): three "Cotton Twill" items differ only by these. A variant's size
 * too (1 Dec 2026), for the screens' Size column.
 */
const shadeOf = (i: { designNo: string | null; color: string | null; size?: string | null; styleId: string | null }) => ({
  designNo: i.designNo,
  color: i.color,
  size: i.size ?? null,
  styleId: i.styleId,
})

/** An item's name for a message or the trail, its design no. and colour beside it when it has them. */
const nameWithShade = (i: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }) => {
  const shade = itemShadeText(i)
  return shade ? `${i.name} (${shade})` : i.name
}

/** A customer's receipt's quantities, each against its item: what their challan said, what came, what was refused. */
const customerGrnQtys = (data: { lines: Array<{ itemId: string; challanQty?: number | null; receivedQty: number; rejectedQty?: number | null; rolls?: Array<{ meters?: number | null }> }> }) =>
  data.lines.flatMap((l) => [
    { itemId: l.itemId, qty: l.challanQty, what: 'On their challan' },
    { itemId: l.itemId, qty: l.receivedQty, what: 'Received' },
    { itemId: l.itemId, qty: l.rejectedQty, what: 'Rejected' },
    // What one package holds is counted in the item's unit too: whole pieces in a box of pcs.
    ...(l.rolls ?? []).map((r) => ({ itemId: l.itemId, qty: r.meters, what: 'In one package' })),
  ])

const router = Router()
const MODULE = 'inventory'

/** Quantities are stored to three decimals; money to two. */
const round3 = (n: number) => Math.round(n * 1000) / 1000
const round2 = (n: number) => Math.round(n * 100) / 100

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined

// ── What is on hand ─────────────────────────────────────────────────────────

/**
 * GET /api/inventory/held?warehouseId=
 *
 * What one store holds, item by item, split by whose it is and by size — the
 * choices a transfer, a count or a job-work challan offers for each line, so
 * a customer's cloth is picked as theirs and never taken for ours.
 */
router.get('/held', requirePermission(MODULE, 'view'), async (req, res) => {
  const warehouseId = str(req.query.warehouseId)
  if (!warehouseId) throw new AppError('Say which store', 400, 'NO_WAREHOUSE')
  // Good stock only, unless asked for every grade (a count or a move can take
  // B-grade or rejected stock, each as itself).
  const allGrades = str(req.query.grades) === 'all'
  // ?shares=1 (a move): each brand's earmark and central stock apart, as each
  // moves as itself. Otherwise every share together, the stock on the rack.
  const byShare = str(req.query.shares) === '1'
  const rows = await prisma.$queryRaw<
    Array<{ itemId: string; ownership: string; ownerCustomerId: string | null; ownerName: string | null; sizeId: string | null; sizeCode: string | null; sequence: number | null; grade: string; brandId: string | null; brandName: string | null; qty: number }>
  >`
    SELECT s."itemId", s."ownership"::text AS "ownership", s."ownerCustomerId", c.name AS "ownerName",
           s."sizeId", z.code AS "sizeCode", z.sequence AS "sequence", s.grade,
           CASE WHEN ${byShare} THEN s."brandId" END AS "brandId", CASE WHEN ${byShare} THEN b.name END AS "brandName",
           SUM(s."inQty" - s."outQty")::float8 AS "qty"
    FROM ld_erp.stock_ledger s
    LEFT JOIN ld_erp.customers c ON c.id = s."ownerCustomerId"
    LEFT JOIN ld_erp.sizes z ON z.id = s."sizeId"
    LEFT JOIN ld_erp.brands b ON b.id = s."brandId"
    WHERE s."warehouseId" = ${warehouseId} AND (${allGrades} OR s."grade" = 'A')
    GROUP BY s."itemId", s."ownership", s."ownerCustomerId", c.name, s."sizeId", z.code, z.sequence, s.grade, 9, 10
    HAVING SUM(s."inQty" - s."outQty") > 0
    ORDER BY s."itemId", s."ownership", c.name, z.sequence, s.grade, 10 NULLS FIRST`
  res.json({ success: true, data: rows.map((r) => ({ ...r, qty: Math.round(r.qty * 1000) / 1000 })) })
})

router.get('/stock', requirePermission(MODULE, 'view'), async (req, res) => {
  const [rows, reorder] = await Promise.all([onHand(prisma, {
    itemId: str(req.query.itemId),
    warehouseId: str(req.query.warehouseId),
    categoryId: str(req.query.categoryId),
    ownership: str(req.query.ownership) as never,
    lowOnly: req.query.low === 'true',
    search: str(req.query.q),
    // The Stock screen asks for a finished good size by size; every other caller gets one row per item and store.
    bySize: req.query.bySize === '1',
  }), reorderStatus(prisma)])

  // What each item is, for the screen's filters: its type, its main category
  // and sub-category, and the department that uses it. Read once for every
  // item on the list, the ones to reorder with nothing anywhere included.
  const itemIds = [...new Set([...rows.map((r) => r.itemId), ...reorder.map((r) => r.itemId)])]
  const items = await prisma.item.findMany({
    where: { id: { in: itemIds } },
    select: {
      id: true,
      type: true,
      category: { select: { id: true, name: true, parent: { select: { id: true, name: true } } } },
      department: { select: { id: true, name: true } },
    },
  })
  const about = new Map(
    items.map((i) => {
      // An item filed under a sub-category has its main category above it;
      // one filed straight under a main category has no sub-category.
      const main = i.category.parent ?? { id: i.category.id, name: i.category.name }
      const sub = i.category.parent ? { id: i.category.id, name: i.category.name } : null
      return [
        i.id,
        {
          itemType: i.type,
          mainCategoryId: main.id,
          mainCategoryName: main.name,
          subCategoryId: sub?.id ?? null,
          subCategoryName: sub?.name ?? null,
          departmentId: i.department?.id ?? null,
          departmentName: i.department?.name ?? null,
        },
      ]
    }),
  )

  res.json({
    success: true,
    data: rows.map((r) => ({ ...r, ...about.get(r.itemId) })),
    // Every item that needs reordering, so the screen can show one with
    // nothing in any store (it has no row above) and count them as it filters.
    reorder: reorder.filter((r) => r.isLow).map((r) => ({ ...r, ...about.get(r.itemId) })),
    summary: {
      lines: rows.length,
      // Only our own stock has a value to us. A customer's fabric sitting in
      // our godown is not an asset and must never reach the balance sheet.
      totalValue: rows
        .filter((r) => r.ownership === 'OWNED')
        .reduce((sum, r) => sum + r.value, 0),
      // Items, not rows: an item in two stores is one thing to reorder. The
      // same count the dashboard shows.
      lowCount: reorder.filter((r) => r.isLow).length,
    },
  })
})

/**
 * The items that need reordering, and how far below they are.
 *
 * The same rule as the stock screen and the dashboard (`reorderStatus`), for
 * any screen that only wants to mark them: the items master shows its warning
 * on these and no others.
 */
router.get('/reorder', requirePermission(MODULE, 'view'), async (_req, res) => {
  const rows = (await reorderStatus(prisma)).filter((r) => r.isLow)
  res.json({ success: true, data: rows })
})

/** One item: where it is, and what has happened to it lately. */
router.get('/stock/:itemId', requirePermission(MODULE, 'view'), async (req, res) => {
  const item = await prisma.item.findUnique({
    where: { id: req.params.itemId },
    include: { uom: true, category: true },
  })
  if (!item) throw new AppError('Item not found', 404, 'NOT_FOUND')

  const [byWarehouse, movements] = await Promise.all([
    onHand(prisma, { itemId: item.id }),
    prisma.stockLedger.findMany({
      where: { itemId: item.id },
      include: {
        warehouse: { select: { id: true, name: true } },
        ownerCustomer: { select: { id: true, name: true } },
      },
      orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    }),
  ])

  const owned = byWarehouse.filter((r) => r.ownership === 'OWNED')

  res.json({
    success: true,
    data: {
      item,
      byWarehouse,
      totals: {
        qty: owned.reduce((s, r) => s + r.qty, 0),
        value: owned.reduce((s, r) => s + r.value, 0),
      },
      movements,
    },
  })
})

// ── The dashboard ───────────────────────────────────────────────────────────

/** Stock, movement, requisitions and job work in one call, for the inventory dashboard. */
router.get('/dashboard', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await inventoryDashboard({
    warehouseId: str(req.query.warehouseId),
    days: Number(req.query.days) || 30,
  })
  res.json({ success: true, data })
})

// ── The ledger ──────────────────────────────────────────────────────────────

/*
 * The ledger's filters. Each is a column of the movement, or of the item it
 * moved, and several values of one mean "any of these". They are applied in
 * SQL rather than in the browser: the ledger only ever grows, and a year of a
 * running mill is far more rows than a page should ever read.
 */
const LEDGER_FILTERS = [
  'store', 'movement', 'document', 'direction', 'owner', 'category', 'sub', 'department', 'itemType',
  'customer', 'party', 'partyKind',
] as const
type LedgerFilter = (typeof LEDGER_FILTERS)[number]

/** What a movement is, for each filter. 'none' stands for "not set". */
const LEDGER_VALUE: Record<LedgerFilter, Prisma.Sql> = {
  store: Prisma.sql`s."warehouseId"`,
  movement: Prisma.sql`s."transactionType"::text`,
  document: Prisma.sql`COALESCE(s."referenceType", 'none')`,
  direction: Prisma.sql`CASE WHEN s."inQty" > 0 THEN 'in' ELSE 'out' END`,
  owner: Prisma.sql`s.ownership::text`,
  // An item filed under a sub-category belongs to that one's main category.
  category: Prisma.sql`COALESCE(c."parentId", c.id)`,
  sub: Prisma.sql`CASE WHEN c."parentId" IS NULL THEN 'none' ELSE c.id END`,
  department: Prisma.sql`COALESCE(i."departmentId", 'none')`,
  itemType: Prisma.sql`i.type::text`,
  // Whose material it is: a customer's, or 'none' for our own.
  customer: Prisma.sql`COALESCE(s."ownerCustomerId", 'none')`,
  // Who was on the other side: the supplier, customer, job worker, department or store.
  party: Prisma.sql`COALESCE(p."partyId", 'none')`,
  partyKind: Prisma.sql`COALESCE(p."partyKind", 'none')`,
}

/** The name to show for a value, where the database holds it. */
const LEDGER_LABEL: Partial<Record<LedgerFilter, Prisma.Sql>> = {
  store: Prisma.sql`w.name`,
  category: Prisma.sql`COALESCE(pc.name, c.name)`,
  sub: Prisma.sql`CASE WHEN c."parentId" IS NULL THEN NULL ELSE c.name END`,
  department: Prisma.sql`d.name`,
  customer: Prisma.sql`oc.name`,
  party: Prisma.sql`p."partyName" || ' (' || CASE p."partyKind" WHEN 'jobworker' THEN 'job worker' ELSE p."partyKind" END || ')'`,
}

const LEDGER_FROM = Prisma.sql`
  FROM ld_erp.stock_ledger s
  JOIN ld_erp.items i            ON i.id = s."itemId"
  JOIN ld_erp.item_categories c  ON c.id = i."categoryId"
  LEFT JOIN ld_erp.item_categories pc ON pc.id = c."parentId"
  LEFT JOIN ld_erp.departments d ON d.id = i."departmentId"
  JOIN ld_erp.warehouses w       ON w.id = s."warehouseId"
  LEFT JOIN ld_erp.customers oc  ON oc.id = s."ownerCustomerId"
  ${MOVEMENT_DOC_JOIN}`

/** A filter's picked values from the query string: `store=a,b` or `store=a&store=b`. */
const pickedOf = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v])
    .filter((x): x is string => typeof x === 'string')
    .flatMap((x) => x.split(','))
    .map((x) => x.trim())
    .filter(Boolean)

function ledgerQuery(query: Record<string, unknown>) {
  const base: Prisma.Sql[] = []
  const itemId = str(query.itemId)
  if (itemId) base.push(Prisma.sql`s."itemId" = ${itemId}`)
  // The old single-value names still work, for links made before the filters.
  const legacy: Partial<Record<LedgerFilter, unknown>> = { store: query.warehouseId, movement: query.type }

  const from = str(query.from)
  const to = str(query.to)
  if (from && !Number.isNaN(Date.parse(from))) base.push(Prisma.sql`s."transactionDate" >= ${new Date(from)}`)
  // An end date means the whole of that day, not midnight at its start.
  if (to && !Number.isNaN(Date.parse(to)))
    base.push(Prisma.sql`s."transactionDate" <= ${new Date(new Date(to).setHours(23, 59, 59, 999))}`)

  // Every word has to be somewhere: "tape fabric" finds tape in the fabric godown.
  for (const word of (str(query.search) ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)) {
    const like = `%${word}%`
    base.push(Prisma.sql`(
      i.name ILIKE ${like} OR i.code ILIKE ${like} OR w.name ILIKE ${like}
      OR COALESCE(i."designNo", '') ILIKE ${like} OR COALESCE(i.color, '') ILIKE ${like}
      OR COALESCE(s.notes, '') ILIKE ${like} OR COALESCE(oc.name, '') ILIKE ${like}
      OR c.name ILIKE ${like} OR COALESCE(pc.name, '') ILIKE ${like} OR COALESCE(d.name, '') ILIKE ${like}
      OR COALESCE(p.doc, '') ILIKE ${like} OR COALESCE(p."partyName", '') ILIKE ${like})`)
  }

  const picked = Object.fromEntries(
    LEDGER_FILTERS.map((k) => [k, pickedOf(query[k] ?? legacy[k])]),
  ) as Record<LedgerFilter, string[]>

  /** Every condition, bar the one filter a dropdown is counting for. */
  const where = (skip?: LedgerFilter) => {
    const parts = [...base]
    for (const k of LEDGER_FILTERS) {
      if (k === skip || !picked[k].length) continue
      parts.push(Prisma.sql`${LEDGER_VALUE[k]} IN (${Prisma.join(picked[k])})`)
    }
    return parts.length ? Prisma.sql`WHERE ${Prisma.join(parts, ' AND ')}` : Prisma.empty
  }
  return { where, picked }
}

/**
 * Every movement, newest first.
 *
 * This is the answer to "why does it say 340 when I counted 300". It is read
 * only and always will be: a ledger somebody can edit is not a ledger.
 *
 * Alongside the page it returns what the filters leave in total (movements,
 * value in and out), the value in and out by day, and for each filter how many
 * movements each of its values would leave given the others.
 */
router.get('/ledger', requirePermission(MODULE, 'view'), async (req, res) => {
  // An export takes every row at once, up to a sensible ceiling.
  const exporting = req.query.export === '1'
  const page = exporting ? 1 : Math.max(1, Number(req.query.page) || 1)
  const limit = exporting ? 10000 : Math.min(200, Math.max(1, Number(req.query.limit) || 50))
  const { where, picked } = ledgerQuery(req.query as Record<string, unknown>)
  const all = where()

  const idsQuery = prisma.$queryRaw<Array<{ id: string }>>`
    SELECT s.id ${LEDGER_FROM} ${all}
    ORDER BY s."transactionDate" DESC, s."createdAt" DESC
    LIMIT ${limit} OFFSET ${(page - 1) * limit}`

  /*
   * In and out are counted leaving the in/out filter aside, so picking "came
   * in" still says what went out; everything else is for what is on screen.
   */
  const dir = picked.direction.length
    ? Prisma.sql`${LEDGER_VALUE.direction} IN (${Prisma.join(picked.direction)})`
    : Prisma.sql`TRUE`
  const summaryQuery = prisma.$queryRaw<
    Array<{
      total: number; ins: number; outs: number; inValue: number; outValue: number
      items: number; stores: number; first: Date | null; last: Date | null
    }>
  >`
    SELECT
      COUNT(*) FILTER (WHERE ${dir})::int                            AS total,
      COUNT(*) FILTER (WHERE s."inQty" > 0)::int                     AS ins,
      COUNT(*) FILTER (WHERE s."inQty" <= 0)::int                    AS outs,
      COALESCE(SUM(s."inQty"  * COALESCE(s."unitRate", 0)), 0)::float8 AS "inValue",
      COALESCE(SUM(s."outQty" * COALESCE(s."unitRate", 0)), 0)::float8 AS "outValue",
      COUNT(DISTINCT s."itemId") FILTER (WHERE ${dir})::int          AS items,
      COUNT(DISTINCT s."warehouseId") FILTER (WHERE ${dir})::int     AS stores,
      MIN(s."transactionDate") FILTER (WHERE ${dir})                 AS first,
      MAX(s."transactionDate") FILTER (WHERE ${dir})                 AS last
    ${LEDGER_FROM} ${where('direction')}`

  if (exporting) {
    const [ids, [summary]] = await Promise.all([idsQuery, summaryQuery])
    res.json({ success: true, data: await ledgerRows(ids.map((r) => r.id)), summary })
    return
  }

  // By day, in India's day rather than the server's: a receipt at 1 am IST is
  // that day's receipt, not the day before's.
  const seriesQuery = prisma.$queryRaw<Array<{ day: string; inValue: number; outValue: number; moves: number }>>`
    SELECT
      to_char((s."transactionDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day,
      COALESCE(SUM(s."inQty"  * COALESCE(s."unitRate", 0)), 0)::float8 AS "inValue",
      COALESCE(SUM(s."outQty" * COALESCE(s."unitRate", 0)), 0)::float8 AS "outValue",
      COUNT(*)::int AS moves
    ${LEDGER_FROM} ${all}
    GROUP BY 1 ORDER BY 1`

  const facetQueries = LEDGER_FILTERS.map(
    (k) => prisma.$queryRaw<Array<{ value: string; label: string | null; count: number }>>`
      SELECT ${LEDGER_VALUE[k]} AS value, MAX(${LEDGER_LABEL[k] ?? Prisma.sql`NULL::text`}) AS label, COUNT(*)::int AS count
      ${LEDGER_FROM} ${where(k)}
      GROUP BY 1`,
  )

  const [ids, [summary], series, analysis, ...facetRows] = await Promise.all([
    idsQuery, summaryQuery, seriesQuery,
    req.query.analysis === '1' ? ledgerAnalysis(all) : Promise.resolve(undefined),
    ...facetQueries,
  ])
  const facets = Object.fromEntries(LEDGER_FILTERS.map((k, n) => [k, facetRows[n]]))

  res.json({
    success: true,
    data: await ledgerRows(ids.map((r) => r.id)),
    pagination: { page, limit, total: summary.total, pages: Math.ceil(summary.total / limit) || 1 },
    summary,
    series,
    facets,
    ...(analysis ? { analysis } : {}),
  })
})

type LedgerGroup = {
  value: string; label: string | null; moves: number; ins: number; outs: number; inValue: number; outValue: number
}

/**
 * For the ledger's dashboard: what the filters leave, cut by store, category,
 * department and document, and the items that moved the most value.
 */
async function ledgerAnalysis(all: Prisma.Sql) {
  const sums = Prisma.sql`
    COUNT(*)::int AS moves,
    COUNT(*) FILTER (WHERE s."inQty" > 0)::int AS ins,
    COUNT(*) FILTER (WHERE s."inQty" <= 0)::int AS outs,
    COALESCE(SUM(s."inQty"  * COALESCE(s."unitRate", 0)), 0)::float8 AS "inValue",
    COALESCE(SUM(s."outQty" * COALESCE(s."unitRate", 0)), 0)::float8 AS "outValue"`
  const moved = Prisma.sql`SUM((s."inQty" + s."outQty") * COALESCE(s."unitRate", 0))`
  const by = (k: LedgerFilter) => prisma.$queryRaw<LedgerGroup[]>`
    SELECT ${LEDGER_VALUE[k]} AS value, MAX(${LEDGER_LABEL[k] ?? Prisma.sql`NULL::text`}) AS label, ${sums}
    ${LEDGER_FROM} ${all}
    GROUP BY 1
    ORDER BY ${moved} DESC, moves DESC`
  const [byStore, byCategory, byDepartment, byDocument, topItems] = await Promise.all([
    by('store'), by('category'), by('department'), by('document'),
    prisma.$queryRaw<
      Array<LedgerGroup & { code: string; uom: string; inQty: number; outQty: number; designNo: string | null; color: string | null; size: string | null; styleId: string | null }>
    >`
      SELECT s."itemId" AS value, MAX(i.name) AS label, MAX(i.code) AS code, MAX(u.symbol) AS uom,
        MAX(i."designNo") AS "designNo", MAX(i.color) AS color, MAX(i.size) AS size, MAX(i."styleId") AS "styleId",
        COALESCE(SUM(s."inQty"), 0)::float8 AS "inQty", COALESCE(SUM(s."outQty"), 0)::float8 AS "outQty", ${sums}
      ${LEDGER_FROM}
      JOIN ld_erp.uom u ON u.id = i."uomId"
      ${all}
      GROUP BY 1
      ORDER BY ${moved} DESC, moves DESC
      LIMIT 10`,
  ])
  return { byStore, byCategory, byDepartment, byDocument, topItems }
}

/** The movements with these ids, in that order, with what each item is. */
async function ledgerRows(ids: string[]) {
  if (!ids.length) return []
  const rows = await prisma.stockLedger.findMany({
    where: { id: { in: ids } },
    include: {
      item: {
        select: {
          id: true, code: true, name: true, type: true, ...ITEM_SHADE,
          uom: { select: { symbol: true } },
          category: { select: { id: true, name: true, parent: { select: { id: true, name: true } } } },
          department: { select: { id: true, name: true } },
        },
      },
      warehouse: { select: { id: true, name: true } },
      ownerCustomer: { select: { id: true, name: true } },
      // Who made the movement; empty on rows from before this was kept.
      createdBy: { select: { id: true, name: true } },
      // A finished good's garment size on this movement (1 Dec 2026).
      size: { select: { code: true, label: true } },
    },
  })
  const byId = new Map(rows.map((r) => [r.id, r]))
  const docs = await movementDocs(ids)
  return ids.flatMap((id) => {
    const r = byId.get(id)
    if (!r) return []
    const d = docs.get(id)
    const cat = r.item.category
    const rate = r.unitRate === null ? null : Number(r.unitRate)
    const qty = Number(r.inQty) > 0 ? Number(r.inQty) : Number(r.outQty)
    return [{
      ...r,
      itemType: r.item.type,
      mainCategoryId: cat.parent?.id ?? cat.id,
      mainCategoryName: cat.parent?.name ?? cat.name,
      subCategoryId: cat.parent ? cat.id : null,
      subCategoryName: cat.parent ? cat.name : null,
      departmentId: r.item.department?.id ?? null,
      departmentName: r.item.department?.name ?? null,
      // What the movement was worth, at the rate it moved at.
      value: rate === null ? null : round2(qty * rate),
      // The document's own number, and who was on the other side of it. Very
      // old rows carry their number in place of an id.
      documentNumber: d?.doc ?? (r.referenceId && /^[A-Z]+-[\w-]+$/.test(r.referenceId) ? r.referenceId : null),
      party: d?.partyId ? { kind: d.partyKind, id: d.partyId, name: d.partyName } : null,
    }]
  })
}

/** Stock value, cut by warehouse and by category, for the accounts side. */
router.get('/valuation', requirePermission(MODULE, 'view'), async (_req, res) => {
  const rows = (await onHand(prisma)).filter((r) => r.ownership === 'OWNED')

  const group = (key: (r: (typeof rows)[number]) => string) => {
    const map = new Map<string, { name: string; qty: number; value: number; items: number }>()
    for (const r of rows) {
      const k = key(r)
      const cur = map.get(k) ?? { name: k, qty: 0, value: 0, items: 0 }
      cur.qty += r.qty
      cur.value += r.value
      cur.items += 1
      map.set(k, cur)
    }
    return [...map.values()].sort((a, b) => b.value - a.value)
  }

  res.json({
    success: true,
    data: {
      totalValue: rows.reduce((s, r) => s + r.value, 0),
      byWarehouse: group((r) => r.warehouseName),
      byCategory: group((r) => r.categoryName),
    },
  })
})

// ── Documents that move stock ───────────────────────────────────────────────

const itemSelect = {
  select: { id: true, code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } },
}

/** Whose stock a line moved, and its size, for every document that shows its lines. */
const whoseInclude = {
  ownerCustomer: { select: { id: true, name: true } },
  size: { select: { id: true, code: true } },
}

const transferInclude = {
  fromWarehouse: { select: { id: true, name: true } },
  toWarehouse: { select: { id: true, name: true } },
  transitWarehouse: { select: { id: true, name: true } },
  movedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  lines: { include: { item: itemSelect, ...whoseInclude } },
  /** What became of goods on the road, step by step. */
  receipts: { orderBy: { createdAt: 'asc' as const }, include: { by: { select: { id: true, name: true } }, lines: true } },
}

const adjustmentInclude = {
  warehouse: { select: { id: true, name: true } },
  madeBy: { select: { id: true, name: true } },
  approvedBy: { select: { id: true, name: true } },
  lines: { include: { item: itemSelect, ...whoseInclude } },
}

/**
 * A line's owner and size, made whole: our own stock carries no customer, and
 * a customer named must exist. Every stock document that moves a customer's
 * cloth goes through this, so a typo can never invent an owner.
 */
async function whoseStock(
  tx: Prisma.TransactionClient,
  l: { ownership?: 'OWNED' | 'CUSTOMER_OWNED'; ownerCustomerId?: string | null; sizeId?: string | null },
) {
  const ownership = l.ownership ?? 'OWNED'
  const ownerCustomerId = ownership === 'CUSTOMER_OWNED' ? (l.ownerCustomerId ?? null) : null
  if (ownerCustomerId) {
    const c = await tx.customer.findUnique({ where: { id: ownerCustomerId }, select: { id: true } })
    if (!c) throw new AppError('The customer this stock belongs to does not exist', 404, 'NOT_FOUND')
  }
  const sizeId = l.sizeId || null
  if (sizeId) {
    const sz = await tx.size.findUnique({ where: { id: sizeId }, select: { id: true } })
    if (!sz) throw new AppError('That size does not exist', 404, 'NOT_FOUND')
  }
  return { ownership, ownerCustomerId, sizeId } as const
}

/**
 * Refuses a count or an opening that lists the same item twice.
 *
 * Each line is set against the book figure as it stood before the document,
 * so two lines for one item were both applied: 500 on the book, two lines
 * of 400, and the book ended at 300. Adding the lines up would be a guess —
 * two racks of 400, or one rack counted twice? — so the person is asked to
 * enter the item once, with its total.
 */
async function refuseRepeatedItems(
  tx: Prisma.TransactionClient,
  keys: Array<string | { itemId: string; ownerCustomerId?: string | null; sizeId?: string | null; grade?: string | null }>,
) {
  const seen = new Map<string, number>()
  for (const [i, k] of keys.entries()) {
    // The same cloth twice is a repeat; ours and a customer's, or two sizes, are not.
    const itemId = typeof k === 'string' ? k : k.itemId
    const key = typeof k === 'string' ? k : [k.itemId, k.ownerCustomerId ?? '', k.sizeId ?? '', k.grade ?? 'A'].join('|')
    const first = seen.get(key)
    if (first !== undefined) {
      const item = await tx.item.findUnique({ where: { id: itemId }, select: { name: true, ...ITEM_SHADE } })
      throw new AppError(
        `${item ? nameWithShade(item) : 'An item'} is on lines ${first + 1} and ${i + 1}. Enter it once, with the total.`,
        400,
        'REPEATED_ITEM',
      )
    }
    seen.set(key, i)
  }
}

/**
 * The old way in for opening stock, from the Stock page (22 Dec 2026: retired). It gave no OPS number and no lot,
 * so its stock could not be told apart; opening stock now goes in only under Inventory → Opening Stock, where each
 * entry is numbered (OPS) and each material given its own lot (OPLOT). Refused, saying where to go, rather than
 * removed: an old screen or script still calling it hears why.
 */
router.post('/opening', requirePermission(MODULE, 'create'), async () => {
  throw new AppError(
    'Opening stock is entered under Inventory → Opening Stock, where each entry gets its own number and each material its own lot. Nothing was saved here.',
    410,
    'USE_OPENING_STOCK',
  )
})

/** The database half of the route below, so it can run inside any transaction (and a rolled-back test). */
export async function createAdjustment(tx: Prisma.TransactionClient, data: z.infer<typeof adjustmentSchema>, userId: string | null) {
  const when = data.adjustmentDate ?? new Date()

  const warehouse = await tx.warehouse.findUnique({ where: { id: data.warehouseId } })
  if (!warehouse) throw new AppError('That warehouse does not exist', 404, 'NOT_FOUND')
  refuseTransitStore(warehouse, 'counted')
  // A parent's stock is its colours' and sizes': each is counted as itself.
  await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))

  const whose: Array<Awaited<ReturnType<typeof whoseStock>>> = []
  for (const line of data.lines) whose.push(await whoseStock(tx, line))
  await refuseRepeatedItems(tx, data.lines.map((l, i) => ({ itemId: l.itemId, ...whose[i], grade: l.grade ?? 'A' })))

  const counted = []

  for (const [i, line] of data.lines.entries()) {
    // Each grade is its own balance: good, B-grade and rejected are counted apart.
    const grade = line.grade ?? 'A'
    const key = { itemId: line.itemId, warehouseId: data.warehouseId, ...whose[i], grade }
    const before = await lockedBalanceOf(tx, key)
    const difference = Number((line.countedQty - before.qty).toFixed(3))
    const customers = whose[i].ownership === 'CUSTOMER_OWNED'

    if (!customers && difference > 0 && before.qty === 0 && line.unitRate === undefined) {
      const item = await tx.item.findUnique({
        where: { id: line.itemId },
        select: { name: true, ...ITEM_SHADE },
      })
      throw new AppError(
        `${item ? nameWithShade(item) : 'That item'} has nothing on hand to take a rate from. Enter a rate so the stock found can be valued.`,
        400,
        'NO_RATE',
      )
    }

    counted.push({
      itemId: line.itemId,
      ...whose[i],
      grade,
      bookQty: before.qty,
      countedQty: line.countedQty,
      difference,
      unitRate: customers ? 0 : difference > 0 ? (line.unitRate ?? before.avgRate) : before.avgRate,
    })
  }

  const adjustmentNumber = await nextDocumentNumber(tx, 'ADJ', when)
  const anyDifference = counted.some((l) => l.difference !== 0)

  const created = await tx.stockAdjustment.create({
    data: {
      adjustmentNumber,
      warehouseId: data.warehouseId,
      adjustmentDate: when,
      reason: data.reason,
      madeById: userId,
      // Waits for a store manager when it would change stock.
      status: anyDifference ? 'PENDING' : 'APPROVED',
      // Every line that was counted is kept, including the ones that matched.
      // "We counted forty items and three were wrong" is the useful sentence
      // in a stock audit; recording only the three loses the forty.
      lines: { create: counted },
    },
  })

  return tx.stockAdjustment.findUniqueOrThrow({
    where: { id: created.id },
    include: adjustmentInclude,
  })
}

/**
 * Stock that came in without a purchase order: a sample, material from
 * another unit, a supplier's free replacement. Saved as an adjustment of its
 * own kind, so it goes to the same store manager and the same approvals
 * inbox as a count, and stock rises only when it is approved — at the rate
 * given here, not the rate the store happens to carry.
 */
export async function createStockIn(tx: Prisma.TransactionClient, data: z.infer<typeof stockInSchema>, userId: string | null) {
  const when = data.adjustmentDate ?? new Date()
  const warehouse = await tx.warehouse.findUnique({ where: { id: data.warehouseId }, select: { name: true, isActive: true, kind: true } })
  if (!warehouse) throw new AppError('That store does not exist', 404, 'NOT_FOUND')
  if (!warehouse.isActive) throw new AppError(`${warehouse.name} is switched off`, 400, 'INACTIVE')
  refuseTransitStore(warehouse, 'taken into stock')
  // Taken in by colour and size, never as the parent: it would only be refused at approval.
  await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))

  const lines = []
  for (const l of data.lines) {
    const before = await lockedBalanceOf(tx, { itemId: l.itemId, warehouseId: data.warehouseId })
    const qty = Number(l.qty.toFixed(3))
    lines.push({
      itemId: l.itemId,
      ownership: 'OWNED' as const,
      ownerCustomerId: null,
      sizeId: null,
      bookQty: before.qty,
      countedQty: Number((before.qty + qty).toFixed(3)),
      difference: qty,
      unitRate: l.unitRate,
    })
  }
  const label = STOCK_IN_SOURCES[data.source]
  const adjustmentNumber = await nextDocumentNumber(tx, 'ADJ', when)
  const created = await tx.stockAdjustment.create({
    data: {
      adjustmentNumber,
      warehouseId: data.warehouseId,
      adjustmentDate: when,
      kind: 'STOCK_IN',
      source: data.source,
      reason: `Stock in, ${label.toLowerCase()}${data.notes?.trim() ? `: ${data.notes.trim()}` : ''}`,
      madeById: userId,
      status: 'PENDING',
      lines: { create: lines },
    },
  })
  return tx.stockAdjustment.findUniqueOrThrow({ where: { id: created.id }, include: adjustmentInclude })
}

router.post('/stock-in', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = stockInSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Stock in' })))
  const userId = req.user?.id ?? null
  // A double click or a retry saves it once: the form sends one request id until it saves.
  const { doc: adj, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'STOCK_IN',
    userId,
    make: (tx) => createStockIn(tx, data, userId),
    load: (id) => prisma.stockAdjustment.findUniqueOrThrow({ where: { id }, include: adjustmentInclude }),
  })
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'StockAdjustment', entityId: adj.id, after: adj })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${adj.adjustmentNumber} saved: ${adj.lines.length} ${adj.lines.length === 1 ? 'item' : 'items'} waiting for a store manager's approval in Stock Documents → Adjustments. Stock goes up once it is approved.${repeat ? ' (That was the same request again: nothing more was saved.)' : ''}`,
    data: adj,
    repeat,
  })
})

/**
 * A correction after a physical count.
 *
 * The store keeper enters what is on the rack; the book figure and the
 * difference are worked out here and kept on the count. Nothing moves yet:
 * an adjustment says the book was wrong, so a store manager approves it
 * (POST /adjustments/:id/approve) before stock changes. A count where every
 * figure matched the book has nothing to approve and is approved as saved.
 *
 * Each line says whose stock it counts. A customer's fabric is counted
 * against that customer's balance, never ours, and a gain or loss on it
 * carries no value of ours.
 */
router.post('/adjustments', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = adjustmentSchema.parse(req.body)
  // The count itself must be whole for a whole-number item (0 or 1 carton, never 0.6);
  // the difference it books may still be a fraction, which is how an old 0.6 is put right.
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.countedQty, what: 'Counted' })))
  const userId = req.user?.id ?? null
  // A double click or a retry saves it once: the form sends one request id until it saves.
  const { doc: adjustment, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'STOCK_ADJUSTMENT',
    userId,
    make: (tx) => createAdjustment(tx, data, userId),
    load: (id) => prisma.stockAdjustment.findUniqueOrThrow({ where: { id }, include: adjustmentInclude }),
  })

  if (!repeat) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'StockAdjustment',
      entityId: adjustment.id,
      after: adjustment,
    })
  }

  const corrected = adjustment.lines.filter((l) => Number(l.difference) !== 0).length

  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      (corrected
        ? `${adjustment.adjustmentNumber} saved with ${corrected} ${corrected === 1 ? 'difference' : 'differences'}. It goes to a store manager; stock changes once it is approved.`
        : `${adjustment.adjustmentNumber} saved. Everything counted matched the book, so there is nothing to approve.`) +
      (repeat ? ' (That was the same request again: nothing more was saved.)' : ''),
    data: adjustment,
    repeat,
  })
})

/**
 * After a stock-in is approved, which of its items are kept in packages — so
 * their stickers are next — and which are not, so the screen can say why no
 * sticker is waiting instead of leaving somebody to look for one.
 */
async function stickersFor(lines: Array<{ itemId: string; difference: Prisma.Decimal | number }>) {
  const items = await prisma.item.findMany({
    where: { id: { in: lines.map((l) => l.itemId) } },
    select: { id: true, code: true, name: true, ...ITEM_SHADE, categoryId: true, category: { select: { name: true, parent: { select: { name: true } } } } },
  })
  type Shade = ReturnType<typeof shadeOf>
  const tracked: Array<{ itemId: string; code: string; name: string; qty: number } & Shade> = []
  const untracked: Array<{ itemId: string; code: string; name: string; category: string } & Shade> = []
  for (const it of items) {
    const rule = await packageRule(prisma, it.categoryId)
    const qty = Number(lines.find((l) => l.itemId === it.id)?.difference ?? 0)
    if (rule.tracked) tracked.push({ itemId: it.id, code: it.code, name: it.name, ...shadeOf(it), qty })
    // The main category is where "Track by package" is usually switched on.
    else untracked.push({ itemId: it.id, code: it.code, name: it.name, ...shadeOf(it), category: it.category.parent?.name ?? it.category.name })
  }
  return { tracked, untracked }
}

/** A store manager accepting a count: the differences go into stock now. */
router.post('/adjustments/:id/approve', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { before, after, stickers: made } = await approveAdjustment(req.params.id, req.user!.id, isAdmin(req.user))
  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'StockAdjustment', entityId: after.id, before, after })
  const stockIn = after.kind === 'STOCK_IN'
  res.json({
    success: true,
    message: `${after.adjustmentNumber} approved. ${stockIn ? 'It is added to stock.' : 'Stock is corrected.'}${stickersNote(made?.count ?? 0)}`,
    data: after,
    made,
    ...(stockIn ? { stickers: await stickersFor(after.lines) } : {}),
  })
})

/** A store manager turning a count down, with why. Stock is not touched. */
router.post('/adjustments/:id/reject', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { reason } = rejectAdjustmentSchema.parse(req.body ?? {})
  const { before, after } = await rejectAdjustment(req.params.id, req.user!.id, reason)
  await writeAuditLog(req, { module: MODULE, action: 'REJECT', entityType: 'StockAdjustment', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.adjustmentNumber} refused. Stock was not changed.`, data: after })
})

/**
 * Stock Documents' customer filter (1 Dec 2026): documents with a line of one
 * customer's material (?customer=<id>), or of any customer's (?customer=ANY).
 */
function customerLinesWhere(customer: string | undefined) {
  if (!customer) return null
  return { lines: { some: customer === 'ANY' ? { ownership: 'CUSTOMER_OWNED' as const } : { ownerCustomerId: customer } } }
}

router.get('/adjustments', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))

  const where: Record<string, unknown> = { ...customerLinesWhere(str(req.query.customer)) }
  if (str(req.query.warehouseId)) where.warehouseId = str(req.query.warehouseId)
  const status = str(req.query.status)
  if (status && ['PENDING', 'APPROVED', 'REJECTED'].includes(status)) where.status = status
  if (str(req.query.q)) {
    where.OR = [
      { adjustmentNumber: { contains: str(req.query.q), mode: 'insensitive' } },
      { reason: { contains: str(req.query.q), mode: 'insensitive' } },
    ]
  }

  const [rows, total] = await Promise.all([
    prisma.stockAdjustment.findMany({
      where,
      include: adjustmentInclude,
      orderBy: [{ adjustmentDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.stockAdjustment.count({ where }),
  ])

  res.json({
    success: true,
    data: rows,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

router.get('/adjustments/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const row = await prisma.stockAdjustment.findUnique({
    where: { id: req.params.id },
    include: adjustmentInclude,
  })
  if (!row) throw new AppError('That stock adjustment does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data: row })
})

/**
 * GET /api/inventory/adjustments/:id/brand-losses — what approving a count
 * would take out of each brand's earmark (multi-brand phase 5): shortages
 * come from central stock first, so a brand loses stock only where the count
 * found its own rolls or tagged pieces missing, or central has too little.
 */
router.get('/adjustments/:id/brand-losses', requirePermission(MODULE, 'view'), async (req, res) => {
  const losses = await prisma.$transaction((tx) => brandLosses(tx, req.params.id))
  const items = new Map(
    (await prisma.item.findMany({ where: { id: { in: [...new Set(losses.map((l) => l.itemId))] } }, select: { id: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } })).map((i) => [i.id, i]),
  )
  const sizes = new Map((await prisma.size.findMany({ where: { id: { in: losses.map((l) => l.sizeId).filter((x): x is string => !!x) } }, select: { id: true, code: true } })).map((z) => [z.id, z.code]))
  res.json({
    success: true,
    data: losses.map((l) => {
      const it = items.get(l.itemId)
      return { ...l, item: it ? nameWithShade(it) : '', unit: it?.uom?.symbol ?? '', size: l.sizeId ? (sizes.get(l.sizeId) ?? null) : null }
    }),
  })
})

/**
 * Goods on the road are counted at the other end, on their transfer: a count
 * or a stock-in in the transit store itself is refused when it is saved, not
 * only when it would be approved.
 */
function refuseTransitStore(w: { name: string; kind: string }, what: string) {
  if (w.kind !== 'TRANSIT') return
  throw new AppError(
    `${w.name} holds goods on the road: nothing is ${what} there. Receive them, send them back or write them off on their transfer in Stock Documents → Transfers.`,
    400,
    'TRANSIT_STORE',
  )
}

/** The database half of the route below, so it can run inside any transaction (and a rolled-back test). */
export async function createTransfer(
  tx: Prisma.TransactionClient,
  data: z.infer<typeof transferSchema>,
  userId: string | null,
  /** A scanned move has moved its own package; a typed one is put right in the labels window after. */
  opts: { stickers?: 'window' | 'caller' } = {},
) {
  const when = data.transferDate ?? new Date()
  const onTheRoad = data.mode === 'IN_TRANSIT'

  const [from, to] = await Promise.all([
    tx.warehouse.findUnique({ where: { id: data.fromWarehouseId } }),
    tx.warehouse.findUnique({ where: { id: data.toWarehouseId } }),
  ])
  if (!from || !to) throw new AppError('One of those warehouses does not exist', 404, 'NOT_FOUND')
  // A transit store is where goods wait on the road, on their own transfer:
  // never the store a transfer leaves or goes to.
  for (const w of [from, to]) {
    if (w.kind === 'TRANSIT') {
      throw new AppError(
        `${w.name} holds goods on the road. Pick the store it leaves and the store it goes to, and send it "In transit" to put it on the road.`,
        400,
        'TRANSIT_STORE',
      )
    }
  }
  // A job worker's store holds what is out on their challans: it comes and goes only on Send out and Receive back,
  // or a challan's balance and its stickers stop matching what is there.
  for (const w of [from, to]) {
    if (w.kind === 'JOB_WORK') {
      throw new AppError(`${w.name} is a job worker's store. Goods go there on Send out and come back on Receive back, not on a transfer.`, 400, 'JOB_WORK_STORE')
    }
  }
  if (from.id === to.id) throw new AppError('The two warehouses are the same, so nothing would move', 400, 'SAME_WAREHOUSE')
  const via = onTheRoad ? await transit.transitStoreFor(tx, data.transitWarehouseId) : null

  const whose: Array<Awaited<ReturnType<typeof whoseStock>>> = []
  for (const line of data.lines) whose.push(await whoseStock(tx, line))
  // Each line moves one share (multi-brand phase 5): a brand's earmark, or central.
  const shares: Array<string | null> = []
  for (const [i, line] of data.lines.entries()) {
    let b = line.brandId || null
    if (b && whose[i].ownership !== 'OWNED') throw new AppError('A customer’s material is never a brand’s: only our own stock moves as a brand’s.', 400, 'CUSTOMER_STOCK_NO_BRAND')
    if (b) await assertOwnBrand(tx, b)
    // Not said whose (a sender that names no share): central stock when it
    // covers the line, else the one brand's earmark that does. A transfer
    // moves a share as itself; it never changes whose the stock is.
    if (line.brandId === undefined && whose[i].ownership === 'OWNED') {
      const k = { itemId: line.itemId, warehouseId: data.fromWarehouseId, ownership: 'OWNED' as const, ownerCustomerId: null, sizeId: whose[i].sizeId ?? null, grade: line.grade ?? 'A' }
      const central = await balanceOf(tx, { ...k, brandId: null })
      if (central.qty + 1e-9 < line.qty) {
        const fits = (await sharesOf(tx, k)).filter((x) => x.brandId && x.qty + 1e-9 >= line.qty)
        if (fits.length === 1) b = fits[0].brandId
      }
    }
    shares.push(b)
  }

  // Tagged garments: each balance's tags checked against the store before
  // anything moves — lines of the same item, size, grade and owner together.
  const byBalance = new Map<string, { key: TagKey; qty: number; codes: string[] }>()
  data.lines.forEach((l, i) => {
    const key: TagKey = { itemId: l.itemId, sizeId: whose[i].sizeId ?? null, grade: l.grade ?? 'A', ownership: whose[i].ownership, ownerCustomerId: whose[i].ownerCustomerId ?? null, brandId: shares[i] }
    const k = [key.itemId, key.sizeId ?? '', key.grade, key.ownership, key.ownerCustomerId ?? '', key.brandId ?? ''].join('|')
    const g = byBalance.get(k) ?? { key, qty: 0, codes: [] }
    g.qty += l.qty
    g.codes.push(...(l.garmentCodes ?? []))
    byBalance.set(k, g)
  })

  const transferNumber = await nextDocumentNumber(tx, 'STN', when)

  // Every balance the transfer touches, both sides, locked at once in one
  // fixed order — after the number, as every document takes them — so two
  // transfers going opposite ways wait for each other instead of deadlocking.
  await lockBalances(
    tx,
    [...byBalance.values()].flatMap((g) => [
      { ...g.key, warehouseId: data.fromWarehouseId },
      { ...g.key, warehouseId: via?.id ?? data.toWarehouseId },
    ]),
  )
  const tags: Array<{ id: string }> = []
  for (const g of byBalance.values()) {
    tags.push(...(await tagsForTransferLine(tx, { fromWarehouseId: data.fromWarehouseId, fromName: from.name, key: g.key, qty: g.qty, codes: g.codes })))
  }

  const created = await tx.stockTransfer.create({
    data: {
      transferNumber,
      fromWarehouseId: data.fromWarehouseId,
      toWarehouseId: data.toWarehouseId,
      transferDate: when,
      notes: data.notes ?? null,
      movedById: userId,
      mode: onTheRoad ? 'IN_TRANSIT' : 'DIRECT',
      // Direct: there already. In transit: on the road until it is received.
      status: onTheRoad ? 'DISPATCHED' : 'RECEIVED',
      transitWarehouseId: via?.id ?? null,
      lines: { create: data.lines.map((l, i) => ({ itemId: l.itemId, qty: l.qty, ...whose[i], grade: l.grade ?? 'A', brandId: shares[i] })) },
    },
    include: { lines: true },
  })

  for (const line of created.lines) {
    // A grade moves as itself: rejects go to a reject store still rejected. So does a share.
    const key = { ownership: line.ownership, ownerCustomerId: line.ownerCustomerId, sizeId: line.sizeId, grade: line.grade, brandId: line.brandId }
    const moved = await transferStock(tx, {
      itemId: line.itemId,
      fromWarehouseId: data.fromWarehouseId,
      // In transit it waits in the transit store, still whoever's it was.
      toWarehouseId: via?.id ?? data.toWarehouseId,
      qty: Number(line.qty),
      ...key,
      referenceType: 'STOCK_TRANSFER',
      referenceId: created.id,
      transactionDate: when,
      notes: via ? `${transferNumber}: ${from.name} → on the road to ${to.name}` : `${transferNumber}: ${from.name} → ${to.name}`,
      stickers: opts.stickers ?? 'window',
    })

    // What it left at, which is what it arrived at (and, on the road, what it
    // will leave the transit store at): the rate the document remembers.
    await tx.stockTransferLine.update({
      where: { id: line.id },
      data: { unitRate: moved.unitRate },
    })
  }
  // The tags go with their pieces: to the other store, or on the road.
  await moveTags(
    tx,
    tags,
    via?.id ?? data.toWarehouseId,
    { transferId: created.id, transferNumber, notes: via ? `${from.name} → on the road to ${to.name}` : `${from.name} → ${to.name}` },
    userId,
  )

  return tx.stockTransfer.findUniqueOrThrow({
    where: { id: created.id },
    include: transferInclude,
  })
}

/**
 * Moving stock between two of our own stores.
 *
 * Value travels with it: cloth carried across the yard is worth what it was
 * worth on the other side. The rate each line left at is copied onto the
 * document so the note prints the same figure a year later.
 *
 * So does its owner: a customer's leftover fabric moved to the job-work
 * godown is still that customer's when it arrives, and is taken only from
 * their balance — never from ours of the same cloth.
 */
/**
 * POST /transfers/preview — the stock transfer note as it will print, before
 * it is saved (16 Dec 2026, preview before save): the form's own save runs and
 * is rolled back (lib/dryRun), so nothing is kept — no transfer, no stock
 * moved, no number. What the save would refuse is refused here, before the
 * preview. Its number reads "Assigned on save".
 */
router.post('/transfers/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = transferSchema.parse(req.body)
  await assertNotSavedAlready(req.body, 'STOCK_TRANSFER')
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Transfer' })))
  const sheet = await dryRun(async (tx) => stockTransferPrintData(tx, (await createTransfer(tx, data, req.user?.id ?? null)).id))
  if (!sheet) throw new AppError('The preview could not be prepared.', 500, 'NO_PREVIEW')
  res.json({ success: true, data: { ...sheet, transfer: { ...sheet.transfer, transferNumber: PREVIEW_NUMBER } } })
})

router.post('/transfers', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = transferSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Transfer' })))
  const userId = req.user?.id ?? null
  // A double click or a retry moves it once: the form sends one request id until it saves.
  const { doc: transfer, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'STOCK_TRANSFER',
    userId,
    make: (tx) => createTransfer(tx, data, userId),
    load: (id) => prisma.stockTransfer.findUniqueOrThrow({ where: { id }, include: transferInclude }),
  })

  if (!repeat) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'StockTransfer',
      entityId: transfer.id,
      after: transfer,
    })
  }

  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      transfer.mode === 'IN_TRANSIT'
        ? `${transfer.transferNumber} sent. ${transfer.lines.length} ${transfer.lines.length === 1 ? 'item is' : 'items are'} on the road from ${transfer.fromWarehouse.name} to ${transfer.toWarehouse.name}, held in ${transfer.transitWarehouse?.name ?? 'transit'} until ${transfer.toWarehouse.name} receives ${transfer.lines.length === 1 ? 'it' : 'them'}.${repeat ? ' (That was the same request again: nothing more was saved.)' : ''}`
        : `${transfer.transferNumber} saved. ${transfer.lines.length} ${transfer.lines.length === 1 ? 'item' : 'items'} moved from ${transfer.fromWarehouse.name} to ${transfer.toWarehouse.name}.${repeat ? ' (That was the same request again: nothing more was saved.)' : ''}`,
    data: transfer,
    repeat,
  })
})

router.get('/transfers', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))

  const where: Record<string, unknown> = { ...customerLinesWhere(str(req.query.customer)) }
  if (str(req.query.warehouseId)) {
    where.OR = [
      { fromWarehouseId: str(req.query.warehouseId) },
      { toWarehouseId: str(req.query.warehouseId) },
    ]
  }
  if (str(req.query.q)) where.transferNumber = { contains: str(req.query.q), mode: 'insensitive' }
  // ?open=1: transfers with something still on the road.
  if (str(req.query.open)) where.status = { in: transit.OPEN_TRANSIT }

  const [rows, total] = await Promise.all([
    prisma.stockTransfer.findMany({
      where,
      include: transferInclude,
      orderBy: [{ transferDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.stockTransfer.count({ where }),
  ])

  res.json({
    success: true,
    data: rows,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/**
 * GET /api/inventory/tags?warehouseId=&itemId=&sizeId=&grade=&ownership=&ownerCustomerId=
 *
 * One balance's garment tags in a store, for a transfer line: what the ledger
 * holds, how many of those pieces are tagged, and the tags that can move now
 * (in stock, not on a challan, not in a carton, not waiting for a write-off).
 */
router.get('/tags', requirePermission(MODULE, 'view'), async (req, res) => {
  const warehouseId = str(req.query.warehouseId)
  const itemId = str(req.query.itemId)
  if (!warehouseId || !itemId) throw new AppError('Say which store and item', 400, 'MISSING')
  const key: TagKey = {
    itemId,
    sizeId: str(req.query.sizeId) ?? null,
    grade: str(req.query.grade) ?? 'A',
    ownership: (str(req.query.ownership) as TagKey['ownership']) ?? 'OWNED',
    ownerCustomerId: str(req.query.ownerCustomerId) ?? null,
    // ?share=central or a brand's id: that share's pieces only. Left out, every share.
    ...(str(req.query.share) ? { brandId: str(req.query.share) === 'central' ? null : str(req.query.share)! } : {}),
  }
  const [pos, free] = await Promise.all([
    tagPosition(prisma, warehouseId, key),
    prisma.garment.findMany({
      where: { ...key, warehouseId, status: 'IN_STOCK', dcId: null, adjustmentId: null },
      select: { code: true },
      orderBy: { code: 'asc' },
      take: 1000,
    }),
  ])
  res.json({ success: true, data: { ...pos, codes: free.map((g) => g.code) } })
})

/** GET /api/inventory/transfers/:id/tags — each line's tags still on the road. */
router.get('/transfers/:id/tags', requirePermission(MODULE, 'view'), async (req, res) => {
  const t = await prisma.stockTransfer.findUnique({ where: { id: req.params.id }, include: { lines: true } })
  if (!t) throw new AppError('That stock transfer does not exist', 404, 'NOT_FOUND')
  const lines = []
  for (const l of t.lines) {
    const onRoad = t.transitWarehouseId
      ? await transferTagsIn(prisma as unknown as Prisma.TransactionClient, t.id, t.transitWarehouseId, { itemId: l.itemId, sizeId: l.sizeId, grade: l.grade, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId })
      : []
    lines.push({ lineId: l.id, onRoad: onRoad.map((g) => g.code) })
  }
  res.json({ success: true, data: { lines } })
})

router.get('/transfers/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const row = await prisma.stockTransfer.findUnique({
    where: { id: req.params.id },
    include: transferInclude,
  })
  if (!row) throw new AppError('That stock transfer does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data: row })
})

/**
 * Taking a transfer back out.
 *
 * The goods walk back the way they came, so the reversal is a transfer in the
 * other direction rather than a quiet deletion. If the stock has since moved on
 * from the destination the stock service refuses and says how much is actually
 * there — which is the right answer, because the goods have gone and pretending
 * otherwise would leave the rack and the book disagreeing.
 */
/** The database half of cancelling a transfer, so it runs inside any transaction (and a rolled-back test). */
export async function cancelTransfer(tx: Prisma.TransactionClient, id: string, reason: string, userId: string | null) {
  await lockRow(tx, 'stockTransfer', id)
  const before = await tx.stockTransfer.findUnique({
    where: { id },
    include: { lines: true, fromWarehouse: true, toWarehouse: true },
  })
  if (!before) throw new AppError('That stock transfer does not exist', 404, 'NOT_FOUND')

  if (before.cancelledAt) {
    throw new AppError(
      `${before.transferNumber} was already cancelled on ${before.cancelledAt.toLocaleDateString('en-IN')}.`,
      400,
      'ALREADY_CANCELLED',
    )
  }

  // Still on the road: it comes back from the transit store, before anything of it arrived.
  if (before.mode === 'IN_TRANSIT') {
    await transit.cancelInTransit(tx, before.id, reason, userId)
    return tx.stockTransfer.findUniqueOrThrow({ where: { id: before.id }, include: transferInclude })
  }

  // What has since been issued or sent on from where it went cannot walk back.
  await assertStockUnused(tx, {
    referenceId: before.id,
    label: before.transferNumber,
    suggestion: `Move back only what is still in ${before.toWarehouse.name}, with a new transfer.`,
  })
  // Its tags walk back with the pieces; a tag that has moved on since stops it.
  const movedTags = await tx.garmentEvent.findMany({ where: { referenceId: before.id, type: 'TRANSFERRED' }, select: { garmentId: true }, distinct: ['garmentId'] })
  const backTags: Array<{ id: string }> = []
  for (const line of before.lines) {
    const key: TagKey = { itemId: line.itemId, sizeId: line.sizeId, grade: line.grade, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId, brandId: line.brandId }
    for (const g of await transferTagsIn(tx, before.id, before.toWarehouseId, key)) if (!backTags.some((b) => b.id === g.id)) backTags.push(g)
  }
  if (backTags.length < movedTags.length) {
    throw new AppError(
      `${movedTags.length - backTags.length} of the tagged pieces that came on ${before.transferNumber} have moved on from ${before.toWarehouse.name}, so it cannot walk back. Move back what is still there with a new transfer.`,
      409,
      'TAGS_MOVED_ON',
    )
  }

  // Its own stickers walk back with it, as themselves, while still where it put them (22 Dec 2026).
  await moveBackMoved(tx, {
    movedBy: before.id,
    from: before.toWarehouseId,
    to: before.fromWarehouseId,
    by: { referenceType: 'STOCK_TRANSFER_CANCELLED', referenceId: before.id, referenceNumber: before.transferNumber, notes: `${before.transferNumber} cancelled: back to ${before.fromWarehouse.name}` },
    userId,
  })
  for (const line of before.lines) {
    await transferStock(tx, {
      itemId: line.itemId,
      // Back the way it came, still whoever's it was.
      fromWarehouseId: before.toWarehouseId,
      toWarehouseId: before.fromWarehouseId,
      qty: Number(line.qty),
      ownership: line.ownership,
      ownerCustomerId: line.ownerCustomerId,
      sizeId: line.sizeId,
      grade: line.grade,
      brandId: line.brandId,
      referenceType: 'STOCK_TRANSFER_CANCELLED',
      referenceId: before.id,
      transactionDate: new Date(),
      notes: `${before.transferNumber} cancelled: ${reason}`,
      earlierDate: 'move-up',
    })
  }
  await moveTags(tx, backTags, before.fromWarehouseId, { transferId: before.id, transferNumber: before.transferNumber, notes: `${before.transferNumber} cancelled: back to ${before.fromWarehouse.name}` }, userId)

  return tx.stockTransfer.update({
    where: { id: before.id },
    data: {
      cancelledAt: new Date(),
      cancelledById: userId,
      cancelReason: reason,
      status: 'CANCELLED',
    },
    include: transferInclude,
  })
}

router.patch(
  '/transfers/:id/cancel',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { reason } = cancelTransferSchema.parse(req.body ?? {})

    const after = await prisma.$transaction((tx) => cancelTransfer(tx, req.params.id, reason, req.user?.id ?? null))

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'StockTransfer',
      entityId: after.id,
      after,
    })

    res.json({
      success: true,
      message: `${after.transferNumber} cancelled and the stock moved back to ${after.fromWarehouse.name}.`,
      data: after,
    })
  },
)

/** "40 m arrived · 2 m damaged": what one step did, line by line, for its message. */
function stepWords(done: Array<{ line: { item: { name: string; uom: { symbol: string } | null } }; qty: number; damaged?: number }>) {
  return done
    .map((d) => {
      const unit = d.line.item.uom?.symbol ?? ''
      const parts = [d.qty > 0 ? `${round3(d.qty)} ${unit}` : null, d.damaged ? `${round3(d.damaged)} ${unit} damaged` : null].filter(Boolean)
      return `${d.line.item.name} ${parts.join(', ')}`.replace(/\s+/g, ' ')
    })
    .join('; ')
}

/** What is still on the road of a transfer, in words, or nothing when it is closed. */
function stillOnTheWay(t: { lines: Array<{ qty: unknown; receivedQty: unknown; damagedQty: unknown; returnedQty: unknown; lostQty: unknown; item: { uom: { symbol: string } | null } }> }) {
  const left = t.lines
    .map((l) => ({ n: transit.onTheWay(l as Parameters<typeof transit.onTheWay>[0]), unit: l.item.uom?.symbol ?? '' }))
    .filter((x) => x.n > 0.0005)
  if (!left.length) return ''
  const units = [...new Set(left.map((x) => x.unit))]
  return units.length === 1
    ? ` ${round3(left.reduce((s, x) => s + x.n, 0))} ${units[0]} still on the way.`
    : ` ${left.length} ${left.length === 1 ? 'line' : 'lines'} still on the way.`
}

/**
 * The store it went to says what arrived, of a transfer sent in transit: good,
 * damaged (taken in as rejected), all of it or part of it now.
 */
router.post('/transfers/:id/receive', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = receiveTransferSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'transferLine', data.lines.flatMap((l) => [
    { lineId: l.lineId, qty: l.qty, what: 'Arrived' },
    { lineId: l.lineId, qty: l.damagedQty, what: 'Damaged' },
  ]))
  const userId = req.user?.id ?? null
  let step: Awaited<ReturnType<typeof transit.receiveTransfer>> | null = null
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'STOCK_TRANSFER_RECEIPT',
    userId,
    make: async (tx) => (step = await transit.receiveTransfer(tx, req.params.id, data, userId)),
    load: (id) => prisma.stockTransferReceipt.findUniqueOrThrow({ where: { id }, select: { id: true } }),
  })
  const transfer = await prisma.stockTransfer.findUniqueOrThrow({ where: { id: req.params.id }, include: transferInclude })
  if (!repeat) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockTransfer', entityId: transfer.id, after: { received: doc.id, lines: data.lines, status: transfer.status } })
  }
  const done = step as Awaited<ReturnType<typeof transit.receiveTransfer>> | null
  const reprint = done?.reprint ?? []
  res.json({
    success: true,
    message: repeat
      ? `${transfer.transferNumber}: that was the same receipt again, so nothing more was received.`
      : `${transfer.transferNumber}: received at ${transfer.toWarehouse.name} — ${stepWords(done?.received ?? [])}.${done?.received.some((d) => d.damaged > 0) ? ' Damaged goods are held as rejected.' : ''}${stillOnTheWay(transfer)}${reprint.length ? ` ${reprint.length} new ${reprint.length === 1 ? 'sticker' : 'stickers'} to print (Stickers → Ready to print).` : ''}`,
    data: transfer,
    reprint,
    repeat,
  })
})

/** What did not arrive goes back to the store it left. */
router.post('/transfers/:id/send-back', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = sendBackTransferSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'transferLine', data.lines.map((l) => ({ lineId: l.lineId, qty: l.qty, what: 'Sent back' })))
  const userId = req.user?.id ?? null
  let step: Awaited<ReturnType<typeof transit.sendBackTransfer>> | null = null
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'STOCK_TRANSFER_RETURN',
    userId,
    make: async (tx) => (step = await transit.sendBackTransfer(tx, req.params.id, data, userId)),
    load: (id) => prisma.stockTransferReceipt.findUniqueOrThrow({ where: { id }, select: { id: true } }),
  })
  const transfer = await prisma.stockTransfer.findUniqueOrThrow({ where: { id: req.params.id }, include: transferInclude })
  if (!repeat) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockTransfer', entityId: transfer.id, after: { sentBack: doc.id, lines: data.lines, status: transfer.status } })
  }
  const done = step as Awaited<ReturnType<typeof transit.sendBackTransfer>> | null
  res.json({
    success: true,
    message: repeat
      ? `${transfer.transferNumber}: that was the same request again, so nothing more went back.`
      : `${transfer.transferNumber}: sent back to ${transfer.fromWarehouse.name} — ${stepWords(done?.settled ?? [])}.${stillOnTheWay(transfer)}`,
    data: transfer,
    reprint: done?.reprint ?? [],
    repeat,
  })
})

/** What was lost on the way, written off by a store manager with a reason. */
router.post('/transfers/:id/write-off', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const data = writeOffTransferSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'transferLine', data.lines.map((l) => ({ lineId: l.lineId, qty: l.qty, what: 'Lost' })))
  const userId = req.user?.id ?? null
  let step: Awaited<ReturnType<typeof transit.writeOffTransfer>> | null = null
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'STOCK_TRANSFER_WRITE_OFF',
    userId,
    make: async (tx) => (step = await transit.writeOffTransfer(tx, req.params.id, data, userId)),
    load: (id) => prisma.stockTransferReceipt.findUniqueOrThrow({ where: { id }, select: { id: true } }),
  })
  const transfer = await prisma.stockTransfer.findUniqueOrThrow({ where: { id: req.params.id }, include: transferInclude })
  if (!repeat) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StockTransfer', entityId: transfer.id, after: { writtenOff: doc.id, reason: data.reason, lines: data.lines, status: transfer.status } })
  }
  const done = step as Awaited<ReturnType<typeof transit.writeOffTransfer>> | null
  res.json({
    success: true,
    message: repeat
      ? `${transfer.transferNumber}: that was the same write-off again, so nothing more was written off.`
      : `${transfer.transferNumber}: written off as lost on the way — ${stepWords(done?.settled ?? [])}, worth ₹${(done?.value ?? 0).toLocaleString('en-IN')}.${stillOnTheWay(transfer)}`,
    data: transfer,
    repeat,
  })
})

// ── Material requisitions ───────────────────────────────────────────────────

/**
 * How much of a line is to be bought. Lines decided before the store could
 * set a quantity have none; there PURCHASE meant the whole line.
 */
const buyQtyOf = (l: { purchaseQty: Prisma.Decimal | null; fulfilment: string; requestedQty: Prisma.Decimal; issuedQty: Prisma.Decimal }) =>
  l.purchaseQty !== null
    ? Number(l.purchaseQty)
    : // Marked "buy" before a quantity could be set: what is still owed, so a
      // part handed over from the rack is not bought a second time.
      l.fulfilment === 'PURCHASE'
      ? Math.max(0, Number(l.requestedQty) - Number(l.issuedQty))
      : 0

const mrInclude = {
  department: { select: { id: true, name: true, code: true } },
  mo: { select: { id: true, moNumber: true, brand: { select: { name: true, type: true } } } },
  // The sales order the material is for, and its customer.
  so: { select: { id: true, soNumber: true, customer: { select: { id: true, name: true } } } },
  raisedBy: { select: { id: true, name: true } },
  approvedBy: { select: { id: true, name: true } },
  issuedBy: { select: { id: true, name: true } },
  closedBy: { select: { id: true, name: true } },
  lines: {
    include: {
      item: {
        select: {
          id: true, code: true, name: true, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } },
          // Same-name fabrics told apart on every requisition screen and the slip.
          ...ITEM_SHADE,
          // For the list's item panel: category and sub-category in their own columns.
          category: { select: { name: true, parent: { select: { name: true } } } },
        },
      },
      warehouse: { select: { id: true, name: true } },
      // Whose material the line draws, when it is a customer's.
      ownerCustomer: { select: { id: true, name: true } },
      // Who approved or refused this material (29 Dec 2026: a status on each material).
      decidedBy: { select: { id: true, name: true } },
      // Stock held on the rack for this line.
      reservations: { where: { status: 'ACTIVE' as const }, select: { id: true, warehouseId: true, qty: true } },
    },
  },
}


/**
 * What a requisition line could take from the stores now, for every screen
 * that shows "in stock": by the one rule (services/availability.service), the
 * good stock in stores that issue, our own less what is held for other lines,
 * or — for a customer's material — that customer's.
 */
async function availableFor(
  lines: Array<{ id: string; itemId: string; ownership: string; ownerCustomerId: string | null }>,
): Promise<Map<string, number>> {
  const itemIds = [...new Set(lines.map((l) => l.itemId))]
  if (!itemIds.length) return new Map()
  const [stock, held] = await Promise.all([
    prisma.$queryRaw<Array<{ itemId: string; ownership: string; ownerCustomerId: string | null; qty: number }>>`
      SELECT s."itemId", s.ownership::text AS "ownership", s."ownerCustomerId", SUM(s."inQty" - s."outQty")::float8 AS "qty"
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      WHERE s."itemId" IN (${Prisma.join(itemIds)})
        -- Good stock in stores that issue: not rejected or B-grade, not in a
        -- sample, QC hold, reject, scrap or in-transit store.
        AND ${offeredSql()}
      GROUP BY s."itemId", s.ownership, s."ownerCustomerId"`,
    prisma.$queryRaw<Array<{ itemId: string; mrLineId: string; qty: number }>>`
      SELECT "itemId", "mrLineId", qty::float8 AS "qty"
      FROM ld_erp.stock_reservations
      WHERE status::text = 'ACTIVE' AND "itemId" IN (${Prisma.join(itemIds)})`,
  ])
  const out = new Map<string, number>()
  for (const l of lines) {
    const theirs = l.ownership === 'CUSTOMER_OWNED'
    const onHand = stock
      .filter((s2) => s2.itemId === l.itemId && (theirs ? s2.ownership === 'CUSTOMER_OWNED' && s2.ownerCustomerId === l.ownerCustomerId : s2.ownership === 'OWNED'))
      .reduce((t, s2) => t + s2.qty, 0)
    const others = theirs ? 0 : held.filter((h) => h.itemId === l.itemId && h.mrLineId !== l.id).reduce((t, h) => t + h.qty, 0)
    out.set(l.id, round3(Math.max(0, onHand - others)))
  }
  return out
}

router.get('/requisitions', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))

  const where: Record<string, unknown> = {}
  const status = str(req.query.status)
  if (status) {
    // Where a requisition stands, which is more than its approval status: an
    // approved one may be waiting, part handed over, complete, or closed.
    const open = { closedAt: null, issuedAt: null }
    const stages: Record<string, Record<string, unknown>> = {
      // Anything with a material still waiting (29 Dec 2026): part approved ones as well as untouched ones.
      PENDING: { status: { not: 'REJECTED' }, closedAt: null, lines: { some: { approval: 'PENDING' } } },
      APPROVED: { status: 'APPROVED', ...open },
      PARTLY: { status: 'APPROVED', ...open, lines: { some: { issuedQty: { gt: 0 } } } },
      ISSUED: { issuedAt: { not: null } },
      CLOSED: { closedAt: { not: null } },
      REJECTED: { status: 'REJECTED' },
    }
    if (!stages[status]) {
      throw new AppError(`Unknown status '${status}'`, 400, 'INVALID_STATUS')
    }
    Object.assign(where, stages[status])
  }
  if (str(req.query.departmentId)) where.departmentId = str(req.query.departmentId)

  const q = str(req.query.q)
  if (q) {
    where.OR = [
      { mrNumber: { contains: q, mode: 'insensitive' } },
      { department: { name: { contains: q, mode: 'insensitive' } } },
      { so: { soNumber: { contains: q, mode: 'insensitive' } } },
      { so: { customer: { name: { contains: q, mode: 'insensitive' } } } },
    ]
  }

  const [rows, total] = await Promise.all([
    prisma.materialRequisition.findMany({
      where,
      include: mrInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.materialRequisition.count({ where }),
  ])

  // In stock for every line, so the list can say whether the store can cover it.
  const available = await availableFor(rows.flatMap((r) => r.lines))

  res.json({
    success: true,
    data: rows.map((r) => ({ ...r, lines: r.lines.map((l) => ({ ...l, available: available.get(l.id) ?? 0 })) })),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

router.get('/requisitions/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const mr = await prisma.materialRequisition.findUnique({
    where: { id: req.params.id },
    include: mrInclude,
  })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')

  // What is actually on the rack right now, so whoever approves it is not
  // approving an issue the store cannot fulfil.
  const available = await Promise.all(
    mr.lines.map(async (l) => ({
      lineId: l.id,
      available: (await balanceOf(prisma, { itemId: l.itemId, warehouseId: l.warehouseId })).qty,
    })),
  )

  res.json({ success: true, data: { ...mr, available, bought: await boughtFor(mr.lines) } })
})

/**
 * What has been ordered and received against each line's indent, so the
 * fulfil window can say what is already on its way.
 */
async function boughtFor(
  lines: Array<{ id: string; purchaseQty: Prisma.Decimal | null; fulfilment: string; requestedQty: Prisma.Decimal; issuedQty: Prisma.Decimal }>,
) {
  const orders = await prisma.purchaseOrderLine.findMany({
    where: { mrLineId: { in: lines.map((l) => l.id) }, po: { status: { not: 'CANCELLED' }, deletedAt: null } },
    select: {
      mrLineId: true,
      qty: true,
      po: { select: { poNumber: true } },
      grnLines: { select: { receivedQty: true, grn: { select: { status: true } } } },
    },
  })
  return lines.map((l) => {
    const mine = orders.filter((o) => o.mrLineId === l.id)
    return {
      lineId: l.id,
      buyQty: buyQtyOf(l),
      orderedQty: round3(mine.reduce((t, o) => t + Number(o.qty), 0)),
      receivedQty: round3(
        mine.reduce(
          (t, o) => t + o.grnLines.filter((g) => g.grn.status !== 'CANCELLED').reduce((n, g) => n + Number(g.receivedQty), 0),
          0,
        ),
      ),
      poNumbers: [...new Set(mine.map((o) => o.po.poNumber))],
    }
  })
}

/**
 * The live figures the fulfil window needs: every store's balance of this
 * requisition's items, what has been ordered and received against its lines,
 * and each line's latest issued and buy quantities.
 *
 * The window already has the requisition itself from the list, so this reads
 * only figures, in four small queries sent together. On a remote database
 * every trip costs close to half a second, and fetching the requisition again
 * with its people, items and categories was four or five trips in a row.
 */
router.get('/requisitions/:id/fulfil', requirePermission(MODULE, 'view'), async (req, res) => {
  const id = req.params.id
  const [lines, stock, orderRows, received, handovers, activity, receipts, itemOrders, reservations, packs] = await Promise.all([
    prisma.$queryRaw<
      Array<{ id: string; requestedQty: number; issuedQty: number; purchaseQty: number | null; fulfilment: string }>
    >`
      SELECT l.id, l."requestedQty"::float8 AS "requestedQty", l."issuedQty"::float8 AS "issuedQty",
             l."purchaseQty"::float8 AS "purchaseQty", l.fulfilment::text AS fulfilment
      FROM ld_erp.material_requisition_lines l
      WHERE l."mrId" = ${id}`,
    prisma.$queryRaw<
      Array<{ itemId: string; warehouseId: string; warehouseName: string; ownership: string; ownerCustomerId: string | null; qty: number }>
    >`
      SELECT s."itemId", s."warehouseId", w.name AS "warehouseName", s."ownership"::text AS "ownership",
             s."ownerCustomerId", SUM(s."inQty" - s."outQty")::float8 AS "qty"
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      WHERE s."itemId" IN (SELECT "itemId" FROM ld_erp.material_requisition_lines WHERE "mrId" = ${id})
        -- Good stock in stores that issue (services/availability.service).
        AND ${offeredSql()}
      GROUP BY s."itemId", s."warehouseId", w.name, s."ownership", s."ownerCustomerId"
      HAVING SUM(s."inQty" - s."outQty") > 0`,
    // Each order line raised against these lines. Cancelled orders have bought nothing.
    // Deleted orders are gone; their numbers are not offered as the order.
    // Rates per piece (an order in boxes of 20 at ₹99 reads ₹4.95), as the
    // store counts everything here in the item's own unit.
    prisma.$queryRaw<
      Array<{
        mrLineId: string; poLineId: string; poId: string; poNumber: string; poDate: Date; status: string
        deliveryDate: Date | null; supplierName: string; unitRate: number; qty: number; receivedQty: number
      }>
    >`
      SELECT pol."mrLineId", pol.id AS "poLineId", po.id AS "poId", po."poNumber", po."poDate", po.status::text AS "status",
             po."deliveryDate", sp.name AS "supplierName", (pol."unitRate" / COALESCE(NULLIF(pol."uomFactor", 0), 1))::float8 AS "unitRate",
             pol.qty::float8 AS "qty", pol."receivedQty"::float8 AS "receivedQty"
      FROM ld_erp.purchase_order_lines pol
      JOIN ld_erp.purchase_orders po ON po.id = pol."poId"
      JOIN ld_erp.suppliers sp ON sp.id = po."supplierId"
      WHERE pol."mrLineId" IN (SELECT id FROM ld_erp.material_requisition_lines WHERE "mrId" = ${id})
        AND po.status::text <> 'CANCELLED' AND po."deletedAt" IS NULL
      ORDER BY po."poDate"`,
    // Cancelled receipts booked nothing in.
    prisma.$queryRaw<Array<{ mrLineId: string; qty: number }>>`
      SELECT pol."mrLineId", SUM(gl."receivedQty")::float8 AS "qty"
      FROM ld_erp.grn_lines gl
      JOIN ld_erp.grn g ON g.id = gl."grnId"
      JOIN ld_erp.purchase_order_lines pol ON pol.id = gl."poLineId"
      JOIN ld_erp.purchase_orders po ON po.id = pol."poId"
      WHERE pol."mrLineId" IN (SELECT id FROM ld_erp.material_requisition_lines WHERE "mrId" = ${id})
        AND po.status::text <> 'CANCELLED' AND po."deletedAt" IS NULL AND g.status::text <> 'CANCELLED'
      GROUP BY pol."mrLineId"`,
    // Every hand-over against it, from whichever rack.
    prisma.$queryRaw<Array<{ itemId: string; ownership: string; ownerCustomerId: string | null; warehouseName: string; qty: number; at: Date }>>`
      SELECT s."itemId", s."ownership"::text AS "ownership", s."ownerCustomerId", w.name AS "warehouseName",
             (s."outQty" - s."inQty")::float8 AS "qty", s."transactionDate" AS "at"
      FROM ld_erp.stock_ledger s
      JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
      WHERE s."referenceType" = 'MATERIAL_REQUISITION' AND s."referenceId" = ${id}
      ORDER BY s."transactionDate", s."createdAt"`,
    // Who did what to it, and when, from the audit trail.
    prisma.$queryRaw<Array<{ at: Date; action: string; who: string; handedOver: unknown; plan: unknown; reservedNow: unknown; closeReason: string | null; linkedMo: string | null; toBuy: string[] | null }>>`
      SELECT a."createdAt" AS "at", a.action, u.name AS "who", a.after ->> 'linkedMo' AS "linkedMo",
             a.after -> 'handedOverNow' AS "handedOver", a.after -> 'plan' AS "plan",
             a.after -> 'reservedNow' AS "reservedNow",
             a.after ->> 'closeReason' AS "closeReason",
             -- The old issue-or-buy answer: which items it marked to be bought.
             (SELECT ARRAY_AGG(l -> 'item' ->> 'name') FROM jsonb_array_elements(a.after::jsonb -> 'lines') l
               WHERE l ->> 'fulfilment' = 'PURCHASE') AS "toBuy"
      FROM ld_erp.audit_logs a
      JOIN ld_erp.users u ON u.id = a."userId"
      WHERE a."entityType" = 'MaterialRequisition' AND a."entityId" = ${id}
      ORDER BY a."createdAt"`,
    // The goods receipts booked against those orders, one row per receipt line.
    prisma.$queryRaw<Array<{ grnLineId: string; poLineId: string; grnNumber: string; grnDate: Date; qty: number; refused: number }>>`
      SELECT gl.id AS "grnLineId", gl."poLineId", g."grnNumber", g."grnDate", gl."receivedQty"::float8 AS "qty",
             COALESCE(gl."rejectedQty", 0)::float8 AS "refused"
      FROM ld_erp.grn_lines gl
      JOIN ld_erp.grn g ON g.id = gl."grnId"
      JOIN ld_erp.purchase_order_lines pol ON pol.id = gl."poLineId"
      WHERE pol."mrLineId" IN (SELECT id FROM ld_erp.material_requisition_lines WHERE "mrId" = ${id})
        AND g.status::text <> 'CANCELLED'
      ORDER BY g."grnDate"`,
    // Every live order line for these items, whoever it was raised for: the
    // last price paid, and orders for the same item that are not linked here.
    prisma.$queryRaw<
      Array<{
        itemId: string; mrLineId: string | null; mrNumber: string | null; poNumber: string; poDate: Date; status: string
        supplierName: string; unitRate: number; qty: number; receivedQty: number; deliveryDate: Date | null
      }>
    >`
      SELECT pol."itemId", pol."mrLineId", m."mrNumber", po."poNumber", po."poDate", po.status::text AS "status",
             sp.name AS "supplierName", (pol."unitRate" / COALESCE(NULLIF(pol."uomFactor", 0), 1))::float8 AS "unitRate", pol.qty::float8 AS "qty",
             pol."receivedQty"::float8 AS "receivedQty", po."deliveryDate"
      FROM ld_erp.purchase_order_lines pol
      JOIN ld_erp.purchase_orders po ON po.id = pol."poId"
      JOIN ld_erp.suppliers sp ON sp.id = po."supplierId"
      LEFT JOIN ld_erp.material_requisition_lines ml ON ml.id = pol."mrLineId"
      LEFT JOIN ld_erp.material_requisitions m ON m.id = ml."mrId"
      WHERE pol."itemId" IN (SELECT "itemId" FROM ld_erp.material_requisition_lines WHERE "mrId" = ${id})
        AND po.status::text <> 'CANCELLED' AND po."deletedAt" IS NULL
      ORDER BY po."poDate" DESC, po."createdAt" DESC`,
    // Everything held on the racks for these items, by any requisition, with who it is for.
    prisma.$queryRaw<
      Array<{ id: string; itemId: string; warehouseId: string; mrLineId: string; mrId: string; mrNumber: string; qty: number; customerName: string | null; soNumber: string | null }>
    >`
      SELECT r.id, r."itemId", r."warehouseId", r."mrLineId", r."mrId", m."mrNumber", r.qty::float8 AS "qty",
             c.name AS "customerName", so."soNumber"
      FROM ld_erp.stock_reservations r
      JOIN ld_erp.material_requisitions m ON m.id = r."mrId"
      LEFT JOIN ld_erp.customers c ON c.id = r."customerId"
      LEFT JOIN ld_erp.sales_orders so ON so.id = r."soId"
      WHERE r.status::text = 'ACTIVE'
        AND r."itemId" IN (SELECT "itemId" FROM ld_erp.material_requisition_lines WHERE "mrId" = ${id})`,
    // The stickered rolls, boxes and bundles of these items on the racks, so the
    // window can say "3 rolls on rack B-3" rather than a code to look up — and
    // which one FIFO actually lets go out next (18 Dec 2026, the owner: visible
    // on the item table itself, not only after Details or the scan window).
    prisma.$queryRaw<
      Array<{
        itemId: string; warehouseId: string; ownership: string; ownerCustomerId: string | null
        packType: string; n: number; qty: number; racks: string[] | null
        oldestCode: string | null; oldestQty: number | null
      }>
    >`
      SELECT p."itemId", p."warehouseId", p.ownership::text AS "ownership", p."ownerCustomerId",
             MIN(p."packType"::text) AS "packType", COUNT(*)::int AS "n", SUM(p.qty)::float8 AS "qty",
             ARRAY_AGG(DISTINCT p.rack) FILTER (WHERE p.rack IS NOT NULL) AS "racks",
             (ARRAY_AGG(p.code ORDER BY p."createdAt" ASC, p.code ASC) FILTER (WHERE p.grade NOT IN ('R', 'Q') AND p.qty > 0))[1] AS "oldestCode",
             (ARRAY_AGG(p.qty ORDER BY p."createdAt" ASC, p.code ASC) FILTER (WHERE p.grade NOT IN ('R', 'Q') AND p.qty > 0))[1]::float8 AS "oldestQty"
      FROM ld_erp.stock_packages p
      WHERE p.status::text = 'IN_STOCK'
        AND p."itemId" IN (SELECT "itemId" FROM ld_erp.material_requisition_lines WHERE "mrId" = ${id})
      GROUP BY p."itemId", p."warehouseId", p.ownership, p."ownerCustomerId"`,
  ])
  if (!lines.length) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  // What each receipt's quality check passed and rejected.
  const qc = await qcByGrnLine(prisma, receipts.map((g) => g.grnLineId))

  const bought = lines.map((l) => {
    const mine = orderRows.filter((o) => o.mrLineId === l.id)
    return {
      lineId: l.id,
      // A quantity typed in stands; a line only marked "buy" means what is still owed.
      buyQty:
        l.purchaseQty !== null
          ? l.purchaseQty
          : l.fulfilment === 'PURCHASE'
            ? Math.max(round3(l.requestedQty - l.issuedQty), round3(mine.reduce((t, o) => t + o.qty, 0)))
            : 0,
      orderedQty: round3(mine.reduce((t, o) => t + o.qty, 0)),
      receivedQty: round3(received.find((r) => r.mrLineId === l.id)?.qty ?? 0),
      poNumbers: [...new Set(mine.map((o) => o.poNumber))],
      orders: mine.map((o) => ({
        poId: o.poId,
        poNumber: o.poNumber,
        poDate: o.poDate,
        status: o.status,
        deliveryDate: o.deliveryDate,
        supplierName: o.supplierName,
        unitRate: o.unitRate,
        qty: o.qty,
        receivedQty: o.receivedQty,
        receipts: receipts
          .filter((g) => g.poLineId === o.poLineId)
          .map((g) => ({ grnNumber: g.grnNumber, grnDate: g.grnDate, qty: g.qty, refused: g.refused, qc: qc.get(g.grnLineId) ?? null })),
      })),
    }
  })

  // For each item: the last price paid, and open orders for it that are not
  // tied to this requisition — often the reason a buyer thinks it is ordered.
  const myLineIds = new Set(lines.map((l) => l.id))
  const itemBuys = [...new Set(itemOrders.map((o) => o.itemId))].map((itemId) => {
    const all = itemOrders.filter((o) => o.itemId === itemId)
    const last = all[0]
    return {
      itemId,
      lastBuy: last
        ? { poNumber: last.poNumber, poDate: last.poDate, supplierName: last.supplierName, unitRate: last.unitRate }
        : null,
      otherOpen: all
        .filter((o) => !(o.mrLineId && myLineIds.has(o.mrLineId)) && o.status !== 'COMPLETED' && o.qty - o.receivedQty > 1e-9)
        .map((o) => ({
          poNumber: o.poNumber,
          poDate: o.poDate,
          status: o.status,
          supplierName: o.supplierName,
          qty: o.qty,
          receivedQty: o.receivedQty,
          deliveryDate: o.deliveryDate,
          forMr: o.mrNumber,
        })),
    }
  })

  // The trail in words: raised, approved, what was set to be bought, what was
  // handed over and by whom, closed. The plan is kept by line so the window
  // can name the item.
  const events = activity.map((a) => ({
    at: a.at,
    who: a.who,
    action: a.action,
    handedOver: Array.isArray(a.handedOver) ? (a.handedOver as string[]) : null,
    plan: Array.isArray(a.plan) ? (a.plan as Array<{ lineId: string; buyQty: number }>) : null,
    reservedNow: Array.isArray(a.reservedNow) ? (a.reservedNow as string[]) : null,
    closeReason: a.closeReason,
    linkedMo: a.linkedMo,
    toBuy: a.toBuy,
  }))

  // Which lines go by their sticker, and their stock with none yet: the window offers Make stickers for it (26 Dec 2026).
  const stickers = await stickerFacts(prisma, id)

  // Whether stock from the central pool moves to the MO's brand by itself (Released to Packing, not on hold): when it
  // does not, the Issue window says so before anything is typed, not only at Check slip (28 Dec 2026, the owner).
  const head = await prisma.materialRequisition.findUnique({
    where: { id },
    select: { mo: { select: { moNumber: true, status: true, heldAt: true, holdReason: true, brandId: true } } },
  })
  const mo = head?.mo
    ? {
        moNumber: head.mo.moNumber,
        status: head.mo.status as string,
        words: STATUS_WORDS[head.mo.status] ?? String(head.mo.status).toLowerCase(),
        onHold: !!head.mo.heldAt,
        holdReason: head.mo.holdReason ?? null,
        brand: await shareName(prisma as never, head.mo.brandId),
        autoMoves: (AUTHORISED_MO_STATUSES as readonly string[]).includes(head.mo.status) && !head.mo.heldAt,
      }
    : null

  // The phone's issue lists, in detail (29 Dec 2026).
  const issueLists = await issueListsOf(prisma, id)
  res.json({ success: true, data: { lines, bought, stock, handovers, events, itemBuys, reservations, packs, stickers, mo, issueLists } })
})

/**
 * Raises a requisition inside the caller's transaction. Shared by the store's
 * own form and by production, which raises them from a manufacturing order's
 * material plan, so both are checked and numbered the same way.
 */
export async function createRequisition(
  tx: Prisma.TransactionClient,
  data: z.infer<typeof createRequisitionSchema>,
  userId: string,
) {
  // Each line's store: its own, or the requisition's when the caller sent one for all.
  const storeOf = (l: (typeof data.lines)[number]) => (l.warehouseId || data.warehouseId)!
  const storeIds = [...new Set(data.lines.map(storeOf))]
  const [department, stores] = await Promise.all([
    tx.department.findUnique({ where: { id: data.departmentId } }),
    tx.warehouse.findMany({ where: { id: { in: storeIds } }, select: { id: true } }),
  ])
  if (!department) throw new AppError('That department does not exist', 404, 'NOT_FOUND')
  if (stores.length !== storeIds.length) throw new AppError('One of those stores does not exist', 404, 'NOT_FOUND')
  // A sample store's material is issued by Sampling to its own sample, never on a requisition.
  await assertGeneralStores(tx, storeIds, 'Ask for material from a general store; Sampling issues what it bought itself.')
  // No 2.5 cartons asked for, whichever screen (or the assistant) sent it.
  await assertQtyFitsUnits(tx, data.lines.map((l) => ({ itemId: l.itemId, qty: l.requestedQty, what: 'Asked for' })))
  // Asked for by colour and size: a parent holds no stock to issue.
  await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))

  const owners = [...new Set(data.lines.filter((l) => l.ownership === 'CUSTOMER_OWNED').map((l) => l.ownerCustomerId!))]
  if (owners.length) {
    const found = await tx.customer.count({ where: { id: { in: owners } } })
    if (found !== owners.length) throw new AppError('One of those customers does not exist', 404, 'NOT_FOUND')
  }

  // The order it is for — named, or its MO's — and every customer-owned line
  // that customer's, for a job-work order of theirs.
  const order = await assertOwnersFitOrder(tx, { soId: data.soId, moId: data.moId, doc: 'requisition' }, data.lines)

  // Sales order -> MO -> requisition -> issue. Material for a sales order is
  // asked for through its manufacturing order, so what the floor draws is
  // counted against the MO making it. One for no order at all (maintenance,
  // the office, samples) needs neither.
  if (data.soId && !data.moId) {
    throw new AppError(
      'Material for a sales order is asked for through its manufacturing order. Pick the MO (its sales order comes with it), or leave the order empty for general use.',
      400,
      'NEEDS_MO',
    )
  }
  // Material goes to an MO the floor has: released, with or without a sales order.
  if (data.moId) {
    const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: data.moId }, select: { moNumber: true, status: true } })
    if (!LIVE_MO.includes(mo.status)) {
      throw new AppError(
        mo.status === 'DRAFT' ? `${mo.moNumber} is not released yet. Release it first.` : `${mo.moNumber} is finished, so no more material goes to it.`,
        400,
        'MO_NOT_LIVE',
      )
    }
  }
  await assertNotCancelling(tx, data.soId ?? (await soOfMo(tx, data.moId)), 'no requisition is raised for it')

  // A style number that is exactly a style's code is linked to it; anything else is kept as typed.
  const typedStyles = [...new Set(data.lines.map((l) => l.styleNo?.trim()).filter((v): v is string => !!v))]
  const styleIdOf = new Map(
    (typedStyles.length
      ? await tx.style.findMany({ where: { code: { in: typedStyles, mode: 'insensitive' } }, select: { id: true, code: true } })
      : []
    ).map((st) => [st.code.toLowerCase(), st.id]),
  )

  const mrNumber = await nextDocumentNumber(tx, 'MR')

  return tx.materialRequisition.create({
    data: {
      mrNumber,
      departmentId: data.departmentId,
      moId: data.moId || null,
      // Its MO's order when only the MO was named, so what it draws counts
      // against that order everywhere the order is reconciled.
      soId: data.soId || order?.id || null,
      requiredDate: data.requiredDate ?? null,
      notes: data.notes ?? null,
      raisedById: userId,
      lines: {
        create: data.lines.map((l) => ({
          itemId: l.itemId,
          requestedQty: l.requestedQty,
          // Whose material this line draws. Without it a request for a
          // customer's fabric would be issued out of our own balance of the
          // same cloth.
          ownership: l.ownership ?? 'OWNED',
          ownerCustomerId: l.ownership === 'CUSTOMER_OWNED' ? l.ownerCustomerId : null,
          // The store this line is asked of. The form picks it per item,
          // from the stores that hold it; issuing and the slip read it here.
          warehouseId: storeOf(l),
          purpose: l.purpose ?? null,
          styleNo: l.styleNo?.trim() || null,
          styleId: (l.styleNo && styleIdOf.get(l.styleNo.trim().toLowerCase())) || null,
        })),
      },
    },
    include: mrInclude,
  })
}

/**
 * POST /requisitions/preview — the material issue slip of a new requisition as
 * it will print, before it is saved (16 Dec 2026, preview before save): the
 * form's own save runs and is rolled back (lib/dryRun), so nothing is kept and
 * no number is taken. What the save would refuse is refused here, before the
 * preview. Its number reads "Assigned on save".
 */
router.post('/requisitions/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createRequisitionSchema.parse(req.body)
  const sheet = await dryRun(async (tx) => requisitionPrintData(tx, (await createRequisition(tx, data, req.user!.id)).id))
  if (!sheet) throw new AppError('The preview could not be prepared.', 500, 'NO_PREVIEW')
  res.json({ success: true, data: { ...sheet, mr: { ...sheet.mr, mrNumber: PREVIEW_NUMBER } } })
})

router.post('/requisitions', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createRequisitionSchema.parse(req.body)

  const mr = await prisma.$transaction((tx) => createRequisition(tx, data, req.user!.id))

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'MaterialRequisition',
    entityId: mr.id,
    after: mr,
  })

  res.status(201).json({ success: true, data: mr })
})

/** Released and not finished: an MO the floor is still working on. */
const LIVE_MO: MOStatus[] = ['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING']

/**
 * The manufacturing orders a new requisition can be for: released and not
 * finished, newest first, with their sales order and styles. Under the
 * store's own permission, as the store and the departments raise these.
 */
router.get('/requisition-mos', requirePermission(MODULE, 'view'), async (_req, res) => {
  const data = await prisma.manufacturingOrder.findMany({
    where: { status: { in: LIVE_MO } },
    orderBy: { createdAt: 'desc' },
    take: 300,
    select: {
      id: true,
      moNumber: true,
      so: { select: { soNumber: true, customer: { select: { name: true } } } },
      lines: { select: { color: true, style: { select: { code: true } } } },
    },
  })
  res.json({ success: true, data })
})

/**
 * For a requisition raised against a sales order with no MO: that order's
 * manufacturing orders still being worked on, to link it to one.
 */
router.get('/requisitions/:id/mo-choices', requirePermission(MODULE, 'view'), async (req, res) => {
  const mr = await prisma.materialRequisition.findUnique({ where: { id: req.params.id }, select: { soId: true, moId: true } })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  const data =
    mr.soId && !mr.moId
      ? await prisma.manufacturingOrder.findMany({
          where: { soId: mr.soId, status: { in: LIVE_MO } },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            moNumber: true,
            status: true,
            totalPlannedQty: true,
            lines: { select: { color: true, style: { select: { code: true } } } },
          },
        })
      : []
  res.json({ success: true, data })
})

/**
 * Links a requisition raised against a sales order (before requisitions had
 * to come from an MO) to one of that order's live MOs. Until then nothing is
 * issued against it.
 */
router.patch('/requisitions/:id/link-mo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { moId } = linkRequisitionMoSchema.parse(req.body)
  const before = await prisma.materialRequisition.findUnique({ where: { id: req.params.id }, include: mrInclude })
  if (!before) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  if (before.moId) throw new AppError(`${before.mrNumber} is already for an MO.`, 409, 'ALREADY_LINKED')
  if (!before.soId) throw new AppError(`${before.mrNumber} is not for an order, so it needs no MO.`, 400, 'NO_ORDER')
  if (before.closedAt || before.status === 'REJECTED') {
    throw new AppError(`${before.mrNumber} is ${before.closedAt ? 'closed' : 'refused'}; nothing more is issued against it.`, 400, 'NOT_OPEN')
  }
  const mo = await prisma.manufacturingOrder.findUnique({ where: { id: moId }, select: { id: true, moNumber: true, soId: true, status: true } })
  if (!mo) throw new AppError('That manufacturing order does not exist', 404, 'NOT_FOUND')
  if (mo.soId !== before.soId) {
    throw new AppError(`${mo.moNumber} is for another sales order. Pick one of this order's MOs.`, 400, 'WRONG_MO')
  }
  if (!LIVE_MO.includes(mo.status)) {
    throw new AppError(
      mo.status === 'DRAFT' ? `${mo.moNumber} is not released yet. Release it first.` : `${mo.moNumber} is finished, so no more material goes to it.`,
      400,
      'MO_NOT_LIVE',
    )
  }

  const after = await prisma.$transaction(async (tx) => {
    await lockRequisition(tx, before.id)
    // A customer's material still has to belong to that customer's job-work order.
    await assertOwnersFitOrder(tx, { soId: before.soId, moId: mo.id, doc: 'requisition' }, before.lines)
    const n = await tx.materialRequisition.updateMany({ where: { id: before.id, moId: null }, data: { moId: mo.id } })
    if (n.count !== 1) throw new AppError(`${before.mrNumber} was linked to an MO a moment ago. Reopen it.`, 409, 'ALREADY_LINKED')
    return tx.materialRequisition.findUniqueOrThrow({ where: { id: before.id }, include: mrInclude })
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'MaterialRequisition',
    entityId: after.id,
    before,
    after: { ...after, linkedMo: mo.moNumber },
  })

  res.json({ success: true, message: `${after.mrNumber} is now for ${mo.moNumber}. It can be issued.`, data: after })
})

/**
 * The store's answer: which lines it will issue, and which have to be bought.
 *
 * Only on an approved requisition, and only until it is issued. Before approval
 * there is nothing to answer — the request may yet be refused. After issue the
 * stock has already moved, and saying a line should have been bought would be
 * rewriting what happened.
 *
 * A line marked PURCHASE is not issued by the store; it appears on the purchase
 * order form instead, and stays there until it has been ordered.
 */
router.patch(
  '/requisitions/:id/sourcing',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const data = requisitionSourcingSchema.parse(req.body)

    const after = await prisma.$transaction(async (tx) => {
      const mr = await tx.materialRequisition.findUnique({
        where: { id: req.params.id },
        include: { lines: true },
      })
      if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')

      if (mr.status !== 'APPROVED') {
        throw new AppError(
          mr.status === 'PENDING'
            ? 'This requisition has not been approved yet, so there is nothing for the store to answer.'
            : 'This requisition was refused.',
          400,
          'NOT_APPROVED',
        )
      }
      if (mr.issuedAt) {
        throw new AppError(
          `${mr.mrNumber} was already issued on ${mr.issuedAt.toLocaleDateString('en-IN')}, so how it was answered can no longer be changed.`,
          400,
          'ALREADY_ISSUED',
        )
      }
      if (mr.closedAt) {
        throw new AppError(
          `${mr.mrNumber} was closed, so how it was answered can no longer be changed.`,
          400,
          'CLOSED',
        )
      }

      const own = new Map(mr.lines.map((l) => [l.id, l]))
      for (const l of data.lines) {
        const line = own.get(l.lineId)
        if (!line) {
          throw new AppError(
            `One of those lines is not on ${mr.mrNumber}. Reopen the requisition and try again.`,
            400,
            'WRONG_LINE',
          )
        }
        assertLineApproved(mr.mrNumber, line, 'answered by the store')
        // Part of it has already left the rack, so it is the store's line now.
        if (l.fulfilment === 'PURCHASE' && Number(line.issuedQty) > 0) {
          throw new AppError(
            `Some of that line was already handed over from the store, so it cannot be switched to buying. Close the requisition and raise a new one for the rest.`,
            400,
            'PART_ISSUED',
          )
        }
      }

      /*
       * A line already ordered against cannot be handed back to the store.
       * The purchase order exists, the supplier may have despatched, and the
       * indent list would go on showing a request that has been placed.
       */
      const backToStock = data.lines.filter((l) => l.fulfilment === 'FROM_STOCK')
      if (backToStock.length) {
        const ordered = await tx.purchaseOrderLine.findMany({
          where: {
            mrLineId: { in: backToStock.map((l) => l.lineId) },
            po: { status: { not: 'CANCELLED' }, deletedAt: null },
          },
          select: { mrLineId: true, po: { select: { poNumber: true } } },
        })
        if (ordered.length) {
          throw new AppError(
            `That line is already on ${ordered[0].po.poNumber}. Cancel the order first if it is to come from the store instead.`,
            400,
            'ALREADY_ORDERED',
          )
        }
      }

      await Promise.all(
        data.lines.map((l) =>
          tx.materialRequisitionLine.update({
            where: { id: l.lineId },
            data: { fulfilment: l.fulfilment },
          }),
        ),
      )

      return tx.materialRequisition.findUnique({
        where: { id: mr.id },
        include: mrInclude,
      })
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'MaterialRequisition',
      entityId: req.params.id,
      after,
    })

    const buying = data.lines.filter((l) => l.fulfilment === 'PURCHASE').length
    res.json({
      success: true,
      data: after,
      message: buying
        ? `${buying} ${buying === 1 ? 'line goes' : 'lines go'} to the buyer. ${
            buying === 1 ? 'It is' : 'They are'
          } waiting on the purchase order screen.`
        : 'Every line will be issued from the store.',
    })
  },
)

/**
 * The store's plan: how much of each line to buy.
 *
 * Replaces the all-or-nothing issue-or-buy answer. A line can now be issued in
 * part and bought for the rest, bought whole, or bought over. The buy
 * quantity is what the buyer sees on the indent; it can never be set below
 * what has already been ordered against it, because that order exists.
 */
router.patch(
  '/requisitions/:id/plan',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const data = requisitionPlanSchema.parse(req.body)

    const after = await prisma.$transaction(async (tx) => {
      await lockRequisition(tx, req.params.id)
      const mr = await tx.materialRequisition.findUnique({
        where: { id: req.params.id },
        include: { lines: { include: { item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } } } },
      })
      if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
      if (mr.status !== 'APPROVED') {
        throw new AppError(
          mr.status === 'PENDING' ? 'This requisition has not been approved yet.' : 'This requisition was refused.',
          400,
          'NOT_APPROVED',
        )
      }
      if (mr.closedAt) throw new AppError(`${mr.mrNumber} was closed, so nothing more is bought for it.`, 400, 'CLOSED')

      const own = new Map(mr.lines.map((l) => [l.id, l]))
      const ordered = await tx.purchaseOrderLine.groupBy({
        by: ['mrLineId'],
        where: { mrLineId: { in: data.lines.map((l) => l.lineId) }, po: { status: { not: 'CANCELLED' }, deletedAt: null } },
        _sum: { qty: true },
      })
      const orderedOf = new Map(ordered.map((o) => [o.mrLineId, Number(o._sum.qty ?? 0)]))
      // Never 1.5 cartons on the indent.
      await assertQtyFitsUnits(
        tx,
        data.lines.filter((l) => own.has(l.lineId)).map((l) => ({ itemId: own.get(l.lineId)!.itemId, qty: l.buyQty, what: 'To buy' })),
      )

      for (const l of data.lines) {
        const line = own.get(l.lineId)
        if (!line) throw new AppError(`One of those lines is not on ${mr.mrNumber}. Reopen it and try again.`, 400, 'WRONG_LINE')
        if (l.buyQty > 0) assertLineApproved(mr.mrNumber, line, 'put on the indent')
        // A customer's cloth is theirs to send, never ours to buy.
        if (line.ownership === 'CUSTOMER_OWNED' && l.buyQty > 0) {
          throw new AppError(`${nameWithShade(line.item)} is a customer's material, so it cannot be bought. Ask them to send the rest.`, 400, 'CUSTOMER_MATERIAL')
        }
        const already = orderedOf.get(l.lineId) ?? 0
        if (l.buyQty + 1e-9 < already) {
          throw new AppError(
            `${nameWithShade(line.item)}: ${qtyText(already)} ${line.item.uom?.symbol ?? ''} is already ordered, so the quantity to buy cannot go below that. Cancel the order first to buy less.`.replace(/\s+/g, ' '),
            400,
            'ALREADY_ORDERED',
          )
        }
      }

      await Promise.all(
        data.lines.map((l) =>
          tx.materialRequisitionLine.update({
            where: { id: l.lineId },
            data: { purchaseQty: round3(l.buyQty), fulfilment: l.buyQty > 0 ? 'PURCHASE' : 'FROM_STOCK' },
          }),
        ),
      )
      return tx.materialRequisition.findUniqueOrThrow({ where: { id: mr.id }, include: mrInclude })
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'MaterialRequisition',
      entityId: req.params.id,
      after: { ...after, plan: data.lines },
    })

    const buying = data.lines.filter((l) => l.buyQty > 0).length
    res.json({
      success: true,
      data: after,
      message: buying
        ? `${buying} ${buying === 1 ? 'line is' : 'lines are'} on the indent for the buyer, under Select from indent on a new purchase order.`
        : 'Nothing to buy on this requisition.',
    })
  },
)

router.patch(
  '/requisitions/:id/approve',
  requirePermission(MODULE, 'approve'),
  async (req: AuthRequest, res) => {
    const body = approveRequisitionSchema.parse(req.body ?? {})
    const before = await prisma.materialRequisition.findUnique({
      where: { id: req.params.id },
      include: mrInclude,
    })
    if (!before) throw new AppError('Requisition not found', 404, 'NOT_FOUND')

    // Material by material (29 Dec 2026, the owner): what is approved, at what quantity, what is refused, and what
    // stays waiting on the same requisition — in one transaction, the requisition locked first. The rules (nobody
    // approves their own request except the Admin, whole units, still waiting) are the service's.
    const done = await prisma.$transaction((tx) => approveRequisition(tx, before.id, body, req.user!), { timeout: 30_000 })
    const after = await prisma.materialRequisition.findUniqueOrThrow({
      where: { id: before.id },
      include: mrInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'APPROVE',
      entityType: 'MaterialRequisition',
      entityId: after.id,
      before,
      after: done.selfApproved ? { ...after, note: 'Approved by the Admin who raised it' } : after,
    })

    res.json({ success: true, message: done.message, data: after })
  },
)

router.patch(
  '/requisitions/:id/reject',
  requirePermission(MODULE, 'approve'),
  async (req: AuthRequest, res) => {
    const { reason } = rejectRequisitionSchema.parse(req.body)

    const before = await prisma.materialRequisition.findUnique({
      where: { id: req.params.id },
      include: mrInclude,
    })
    if (!before) throw new AppError('Requisition not found', 404, 'NOT_FOUND')

    // Every material still waiting is refused with the reason; any already approved stay approved (29 Dec 2026).
    const done = await prisma.$transaction((tx) => refuseRequisition(tx, before.id, reason, req.user!), { timeout: 30_000 })
    const after = await prisma.materialRequisition.findUniqueOrThrow({
      where: { id: before.id },
      include: mrInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'REJECT',
      entityType: 'MaterialRequisition',
      entityId: after.id,
      before,
      after,
    })

    res.json({ success: true, message: done.message, data: after })
  },
)

/** A quantity as the store says it: 12.5, not 12.500. */
const qtyText = (n: number) => String(Number(n.toFixed(3)))

/**
 * What other requisitions hold of an item in a store. Reserved stock stays on
 * the rack and in the stock figure; it is only kept from being given to anyone else.
 */
async function heldForOthers(tx: Prisma.TransactionClient, itemId: string, warehouseId: string, mrLineId: string) {
  const rows = await tx.stockReservation.findMany({
    where: { itemId, warehouseId, status: 'ACTIVE', mrLineId: { not: mrLineId } },
    select: { qty: true, mr: { select: { mrNumber: true } }, customer: { select: { name: true } } },
  })
  return { qty: round3(rows.reduce((t, r) => t + Number(r.qty), 0)), rows }
}

/** Refuses to take stock that is held for another requisition, and says whose it is. */
async function refuseIfHeldForOthers(
  tx: Prisma.TransactionClient,
  a: { itemId: string; warehouseId: string; mrLineId: string; qty: number; what: string; unit: string },
) {
  const held = await heldForOthers(tx, a.itemId, a.warehouseId, a.mrLineId)
  if (held.qty <= 0) return
  const onRack = (await balanceOf(tx, { itemId: a.itemId, warehouseId: a.warehouseId })).qty
  const free = round3(Math.max(0, onRack - held.qty))
  if (a.qty > free + 1e-9) {
    const whose = held.rows
      .map((r) => `${qtyText(Number(r.qty))} ${a.unit} for ${r.mr.mrNumber}${r.customer ? ` (${r.customer.name})` : ''}`)
      .join(', ')
    throw new AppError(
      `${a.what}: only ${qtyText(free)} ${a.unit} is free. ${whose} is reserved. Release it on Inventory → Reservations, or take it from another store.`,
      400,
      'RESERVED_FOR_OTHERS',
    )
  }
}

/** Issuing against a line uses up what was held for it in that store; a line issued in full lets the rest go. */
async function useUpReservations(
  tx: Prisma.TransactionClient,
  mrLineId: string,
  parts: Array<{ qty: number; warehouseId: string }>,
  lineDone: boolean,
) {
  const active = await tx.stockReservation.findMany({ where: { mrLineId, status: 'ACTIVE' } })
  for (const r of active) {
    const used = round3(parts.filter((p) => p.warehouseId === r.warehouseId).reduce((t, p) => t + p.qty, 0))
    const left = lineDone ? 0 : round3(Math.max(0, Number(r.qty) - used))
    if (left === Number(r.qty)) continue
    await tx.stockReservation.update({
      where: { id: r.id },
      data: left > 0 ? { qty: left } : { qty: 0, status: 'CONSUMED' },
    })
  }
}

/**
 * The database half of the issue route below, so material can be issued by
 * scanning a package through exactly the same rules: approved, not closed,
 * not by whoever raised or approved it, not stock held for somebody else.
 */
/**
 * The share a job-work challan line's goods went out on (multi-brand phase
 * 5): read off the challan's own arrival at the unit. Central when there is
 * none (sent before shares existed).
 */
async function jobWorkShare(
  tx: Prisma.TransactionClient,
  challanId: string,
  unitWarehouseId: string,
  line: { itemId: string; sizeId: string | null; ownership: string },
): Promise<string | null> {
  if (line.ownership !== 'OWNED') return null
  const row = await tx.stockLedger.findFirst({
    where: { referenceType: 'JOB_WORK_CHALLAN', referenceId: challanId, warehouseId: unitWarehouseId, itemId: line.itemId, sizeId: line.sizeId, inQty: { gt: 0 } },
    select: { brandId: true },
  })
  return row?.brandId ?? null
}

/**
 * The store works only on approved materials (29 Dec 2026, the owner: a status on each material). A material still
 * waiting for approval, or refused, is refused by name for whatever the store was about to do with it.
 */
function assertLineApproved(mrNumber: string, line: { approval: string; item?: { name: string } | null }, doing: string) {
  if (line.approval === 'APPROVED') return
  const what = line.item?.name.trim() || 'That material'
  throw new AppError(
    line.approval === 'PENDING'
      ? `${what} on ${mrNumber} is still waiting for approval, so it cannot be ${doing} yet.`
      : `${what} on ${mrNumber} was refused, so it is not ${doing}.`,
    409,
    'LINE_NOT_APPROVED',
  )
}

export async function issueRequisition(
  tx: Prisma.TransactionClient,
  mrId: string,
  body: z.infer<typeof issueRequisitionSchema>,
  user: AuthRequest['user'],
  /** A scanned issue has taken its own package down; a typed one is put right in the labels window after. */
  opts: {
    stickers?: 'window' | 'caller'
    /**
     * A scanned roll's share (multi-brand phase 5): the brand's own roll issues
     * from the brand's share; a central roll moves to the brand for this issue,
     * under decision 7. Left out for a typed issue: own share first, then central.
     */
    fromShare?: string | null
  } = {},
) {
  const when = body.issueDate ?? new Date()

  // Held before anything is read. Three clicks at once (a double-click,
  // two tabs, a retried request) used to all read "not issued yet" and all
  // take stock: 2 metres asked for, 6 left the store. Now the second waits
  // here and then sees what the first issued.
  await lockRequisition(tx, mrId)

  const mr = await tx.materialRequisition.findUnique({
    where: { id: mrId },
    include: {
      lines: {
        include: { item: { select: { code: true, name: true, categoryId: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } }, ownerCustomer: { select: { name: true } } },
      },
      department: true,
      mo: { select: { id: true, moNumber: true, brandId: true, status: true, heldAt: true, holdReason: true } },
    },
  })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')

  if (mr.closedAt) {
    throw new AppError(
      `${mr.mrNumber} was closed on ${mr.closedAt.toLocaleDateString('en-IN')}, so nothing more can be issued against it.`,
      400,
      'CLOSED',
    )
  }
  if (mr.status !== 'APPROVED') {
    throw new AppError(
      mr.status === 'PENDING'
        ? 'This requisition has not been approved yet.'
        : 'This requisition was refused, so nothing can be issued against it.',
      400,
      'NOT_APPROVED',
    )
  }
  if (mr.issuedAt) {
    throw new AppError(
      `${mr.mrNumber} was issued in full on ${mr.issuedAt.toLocaleDateString('en-IN')}.`,
      409,
      'ALREADY_ISSUED',
    )
  }
  // Raised against a sales order before requisitions had to come from an MO:
  // linked to its MO first, so nothing is issued outside the MO flow.
  if (mr.soId && !mr.moId) {
    throw new AppError(
      `${mr.mrNumber} is for a sales order but no manufacturing order. Link it to its MO first (Process -> Link to MO); then it is issued as usual.`,
      409,
      'NEEDS_MO',
    )
  }
  // Its order's cancellation is waiting: nothing more goes out for it.
  await assertNotCancelling(tx, mr.soId ?? (await soOfMo(tx, mr.moId)), 'nothing more is issued for it')

  // docs/04-business-rules.md, section 7: raised, approved and issued by
  // three different people — except the Admin, as for approving; the
  // audit entry says so.
  const admin = isAdmin(user)
  if (!admin && mr.raisedById && mr.raisedById === user!.id) {
    throw new AppError(
      'You raised this requisition, so somebody else in the store has to hand the material over.',
      403,
      'SELF_ISSUE',
    )
  }
  if (!admin && mr.approvedById && mr.approvedById === user!.id) {
    throw new AppError(
      'You approved this requisition, so somebody else in the store has to hand the material over.',
      403,
      'SELF_ISSUE',
    )
  }

  /*
   * What to hand over, and from where. With no lines named, everything
   * still owed, from each line's own store. Named, only what is named: a
   * line may come once per store, to be made up from several racks.
   */
  const plan = new Map<string, Array<{ qty: number; warehouseId: string; why?: string | null }>>()
  if (body.lines) {
    for (const a of body.lines) {
      if (!(a.issueQty > 0)) continue
      const line = mr.lines.find((l) => l.id === a.lineId)
      if (!line) throw new AppError(`One of those lines is not on ${mr.mrNumber}. Reopen it and try again.`, 400, 'WRONG_LINE')
      assertLineApproved(mr.mrNumber, line, 'issued')
      // Nobody hands over what they approved themselves, except the Admin (as for the requisition as a whole).
      if (!admin && line.decidedById && line.decidedById === user!.id) {
        throw new AppError(`You approved ${line.item.name.trim()} on ${mr.mrNumber}, so somebody else in the store has to hand it over.`, 403, 'SELF_ISSUE')
      }
      const list = plan.get(a.lineId) ?? []
      list.push({ qty: a.issueQty, warehouseId: a.warehouseId || line.warehouseId, why: a.unscannedReason?.trim() || null })
      plan.set(a.lineId, list)
    }
  } else {
    for (const line of mr.lines) {
      // Only approved materials: one still waiting, or refused, is not the store's yet.
      if (line.approval !== 'APPROVED') continue
      const owed = Number((Number(line.requestedQty) - Number(line.issuedQty)).toFixed(3))
      if (owed > 0) plan.set(line.id, [{ qty: owed, warehouseId: line.warehouseId }])
    }
  }
  // Never 0.5 of a carton across the counter, typed or worked out.
  await assertQtyFitsUnits(
    tx,
    [...plan].flatMap(([lineId, parts]) => {
      const itemId = mr.lines.find((l) => l.id === lineId)!.itemId
      return parts.map((p) => ({ itemId, qty: p.qty, what: 'Issue' }))
    }),
  )

  // A customer's material goes only to that customer's job-work order:
  // checked again at the hand-over, whatever was true when it was raised —
  // the order may have been cancelled or changed since.
  await assertOwnersFitOrder(tx, { soId: mr.soId, moId: mr.moId, doc: 'requisition' }, mr.lines.filter((l) => plan.has(l.id)))

  const storeNames = new Map(
    (await tx.warehouse.findMany({
      where: { id: { in: [...new Set([...plan.values()].flat().map((a) => a.warehouseId))] } },
      select: { id: true, name: true },
    })).map((w) => [w.id, w.name]),
  )
  // A reject, QC hold, scrap or in-transit store's stock is counted, never issued.
  await assertStoresOffer(tx, [...storeNames.keys()], 'Move what can still be used to a store goods are issued from first.')
  const handedOver: string[] = []
  // Multi-brand phase 5: an MO's material comes out of its brand's share —
  // the brand's own earmark first, then free central stock moved to it by
  // itself, only as decision 7 allows. A general requisition takes central.
  const moBrand = mr.mo?.brandId ?? null
  const autoMoved: string[] = []
  const issuedThisCall = new Map<string, number>()
  // What this call has issued of each material and owner, for the MO's permitted quantity.
  const permittedSoFar = new Map<string, number>()
  // A stickered item — its category tracks packages, or it has packages in
  // the store — is issued by naming its sticker, every time (18 Dec 2026, the
  // owner: "never allow untracked material issuing"). A typed issue of it
  // (this, unless the caller named the package) is refused outright, even out
  // of stock not stickered yet: that is stickered first. Only an item the mill
  // keeps without stickers is still typed.
  const typed = (opts.stickers ?? 'window') !== 'caller'
  const stickerRule = typed ? await packageRules(tx) : null
  // Rolls kept tracked after issue (docs/16 R2) are always handed over by
  // scanning them: a typed quantity would say nothing of which roll went.
  const keptOnFloor = typed ? await onFloorRules(tx) : null

  for (const line of mr.lines) {
    const parts = plan.get(line.id)
    if (!parts?.length) continue

    // A line being bought is still owed to the department: what is bought
    // comes into the store and is handed over from there like the rest.
    const unit = line.item.uom?.symbol ?? ''
    const owed = Number((Number(line.requestedQty) - Number(line.issuedQty)).toFixed(3))
    const total = round3(parts.reduce((t, a) => t + a.qty, 0))
    if (total > owed + 1e-9) {
      throw new AppError(
        `${nameWithShade(line.item)}: only ${qtyText(owed)} ${unit} is still to be issued on this line, not ${qtyText(total)}. Raise a new requisition for more.`.replace(
          /\s+/g,
          ' ',
        ),
        400,
        'OVER_ISSUE',
      )
    }
    if (!storeNames.size || parts.some((a) => !storeNames.has(a.warehouseId))) {
      throw new AppError('One of those stores does not exist', 404, 'NOT_FOUND')
    }

    for (const a of parts) {
      // What the screen needs to show the packets of this line itself, so a
      // block below is not a dead end: AppError's `data` reaches the client as
      // `data` on the error, and from there straight into PickList/ScanIssue.
      const scanData = {
        lineId: line.id,
        mrId: mr.id,
        mrNumber: mr.mrNumber,
        department: mr.department.name,
        moNumber: mr.mo?.moNumber ?? null,
        owed,
        itemId: line.itemId,
        itemCode: line.item.code,
        itemName: line.item.name,
        shade: itemShadeText(line.item) || null,
        warehouseId: a.warehouseId,
        store: storeNames.get(a.warehouseId) ?? null,
        ownership: line.ownership,
        ownerCustomerId: line.ownerCustomerId ?? null,
        owner: line.ownerCustomer?.name ?? null,
        unit,
      }
      if (keptOnFloor?.(line.item.categoryId)) {
        const pos = await positionOf(tx, { itemId: line.itemId, warehouseId: a.warehouseId, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId ?? null })
        const loose = Math.max(0, pos.loose)
        if (pos.inPackages > 0 && a.qty > loose + 1e-9) {
          throw new AppError(
            `${nameWithShade(line.item)} is tracked roll by roll on the floor, so it is issued by scanning each roll: Issue by scan, then pick whom it goes to. ` +
              (loose > 0 ? `Only ${qtyText(loose)} ${unit} without a sticker can be typed.` : 'None of it in that store is without a sticker.'),
            400,
            'SCAN_ROLLS',
            scanData,
          )
        }
      }
      if (stickerRule) {
        const pos = await positionOf(tx, { itemId: line.itemId, warehouseId: a.warehouseId, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId ?? null })
        const r = line.item.categoryId ? stickerRule(line.item.categoryId) : null
        const tracked = pos.inPackages > 0 || !!r?.tracked
        // Issued by quantity (28 Dec 2026): typed, its stickers taken oldest first before this (issueTyped);
        // what reaches here is its stock without a sticker, and no more than that.
        const byQuantity = (r?.issueMode ?? 'QUANTITY') === 'QUANTITY'
        if (tracked && byQuantity && a.qty > Math.max(0, pos.loose) + 1e-9) {
          throw new AppError(
            `${nameWithShade(line.item)}: only ${qtyText(Math.max(0, pos.loose))} ${unit} of it in ${storeNames.get(a.warehouseId) ?? 'that store'} is without a sticker; the rest is on its stickers. Select them with Issue now (oldest first) and scan them, in the requisition window.`.replace(/\s+/g, ' '),
            400,
            'FROM_STICKERS',
            scanData,
          )
        }
        // Stock of an item kept on stickers that has none yet (31 Dec 2026, the owner: "no material should be issued
        // without valid scanning or authorised manual issue with a selected reason"): stickered first and scanned, or
        // issued as it is only with a reason, kept on the ledger.
        if (tracked && byQuantity && !a.why) {
          throw new AppError(
            `${nameWithShade(line.item)} in ${storeNames.get(a.warehouseId) ?? 'that store'} has no sticker. Make its stickers and scan them, or pick why it goes without a sticker.`.replace(/\s+/g, ' '),
            400,
            'NO_SCAN_REASON',
            scanData,
          )
        }
        if (tracked && !byQuantity) {
          const loose = Math.max(0, pos.loose)
          throw new AppError(
            `${nameWithShade(line.item)} is issued by its sticker, not a typed quantity: scan it, or pick the exact sticker from its list.` +
              (loose > 0
                ? ` ${qtyText(loose)} ${unit} of it in ${storeNames.get(a.warehouseId) ?? 'that store'} has no sticker yet — put stickers on it first (Stickers → Packaging pending).`
                : ''),
            400,
            'SCAN_TO_ISSUE',
            scanData,
          )
        }
      }
      // Stock held for other requisitions is not ours to give here.
      if (line.ownership !== 'CUSTOMER_OWNED') {
        await refuseIfHeldForOthers(tx, {
          itemId: line.itemId,
          warehouseId: a.warehouseId,
          mrLineId: line.id,
          qty: a.qty,
          what: `${nameWithShade(line.item)} in ${storeNames.get(a.warehouseId) ?? 'that store'}`,
          unit,
        })
      }
      // An MO is issued no more of a material than its plan and its approved
      // extras allow, whichever share it comes from: an earmark never permits
      // more (the user's rule, 28 Nov 2026).
      if (mr.mo) {
        const pk = `${line.itemId}|${line.ownership}|${line.ownerCustomerId ?? ''}`
        await assertWithinPermitted(tx, {
          mo: { id: mr.mo.id, moNumber: mr.mo.moNumber },
          itemId: line.itemId,
          ownership: line.ownership,
          ownerCustomerId: line.ownerCustomerId ?? null,
          qty: a.qty,
          alreadyThisIssue: permittedSoFar.get(pk) ?? 0,
          unit,
        })
        permittedSoFar.set(pk, round3((permittedSoFar.get(pk) ?? 0) + a.qty))
      }
      // The share it comes from: the MO's brand for our own material, else central.
      let share: string | null = null
      if (moBrand && line.ownership === 'OWNED') {
        share = moBrand
        const sofar = issuedThisCall.get(line.itemId) ?? 0
        let fromOwn: number
        if (opts.fromShare !== undefined) {
          if (opts.fromShare === moBrand) fromOwn = a.qty
          else if (opts.fromShare === null) fromOwn = 0
          else {
            throw new AppError(
              `That roll is assigned to ${await shareName(tx, opts.fromShare)}, not ${await shareName(tx, moBrand)}: it is not this order's to issue. Scan another, or move it between the brands first (approved).`,
              409,
              'OTHER_BRANDS_STOCK',
            )
          }
        } else {
          const own = await shareFree(tx, { itemId: line.itemId, warehouseId: a.warehouseId, ownership: 'OWNED', brandId: moBrand }, [line.id])
          fromOwn = round3(Math.min(a.qty, own.free))
        }
        const auto = round3(a.qty - fromOwn)
        if (auto > 0.0005) {
          await assertAutoAllowed(tx, {
            mo: { ...mr.mo!, brandId: moBrand },
            mrStatus: mr.status,
            itemId: line.itemId,
            itemName: nameWithShade(line.item),
            unit,
            autoQty: auto,
            alreadyThisIssue: round3(sofar + fromOwn),
          })
          const made = await autoForIssue(tx, {
            mo: { id: mr.mo!.id, moNumber: mr.mo!.moNumber, brandId: moBrand },
            mr: { id: mr.id, mrNumber: mr.mrNumber },
            itemId: line.itemId,
            warehouseId: a.warehouseId,
            qty: auto,
            reservedFor: [line.id],
            userId: user!.id,
            transactionDate: when,
            // A scanned central roll comes down with the issue; a typed one's rolls move with it, oldest first.
            stickers: opts.stickers === 'caller' ? 'leave' : 'oldest',
          })
          autoMoved.push(`${qtyText(auto)} ${unit} ${nameWithShade(line.item)} on ${made.number}`.replace(/\s+/g, ' '))
        }
        issuedThisCall.set(line.itemId, round3(sofar + a.qty))
      }
      // recordMovement refuses if that rack is short, and names the shortfall.
      await recordMovement(tx, {
        brandId: share,
        itemId: line.itemId,
        warehouseId: a.warehouseId,
        transactionType: 'ISSUE',
        direction: 'OUT',
        qty: a.qty,
        // Hand the ownership straight through. The stock service keeps a
        // customer's cloth and our own in separate balances, so issuing the
        // wrong one would take stock nobody asked for.
        ownership: line.ownership,
        ownerCustomerId: line.ownerCustomerId,
        referenceType: 'MATERIAL_REQUISITION',
        referenceId: mr.id,
        transactionDate: when,
        notes: `${mr.mrNumber} → ${mr.department.name}${a.warehouseId !== line.warehouseId ? ` (from ${storeNames.get(a.warehouseId)})` : ''}${a.why ? ` · issued without a sticker: ${a.why}` : ''}`,
        reservedFor: [line.id],
        stickers: opts.stickers ?? 'window',
      })
      handedOver.push(`${qtyText(a.qty)} ${unit} ${nameWithShade(line.item)}${a.warehouseId !== line.warehouseId ? ` from ${storeNames.get(a.warehouseId)}` : ''}`.replace(/\s+/g, ' '))
    }

    await tx.materialRequisitionLine.update({
      where: { id: line.id },
      data: { issuedQty: { increment: total } },
    })
    // What was held for this line is used up by issuing it.
    await useUpReservations(tx, line.id, parts, round3(owed - total) <= 1e-9)
  }

  if (handedOver.length === 0) {
    throw new AppError(
      'Nothing to hand over: enter a quantity on at least one line.',
      400,
      'NOTHING_TO_ISSUE',
    )
  }

  // Complete once every line from the store has been handed over in full.
  // issuedBy is whoever handed over the last of it; each part is in the
  // stock ledger with its own date, and in the audit trail with its person.
  const lines = await tx.materialRequisitionLine.findMany({ where: { mrId: mr.id } })
  // A material still waiting for approval keeps it open; a refused one is not owed (29 Dec 2026).
  const stillOwed = lines.filter((l) => l.approval === 'PENDING' || (l.approval === 'APPROVED' && Number(l.issuedQty) < Number(l.requestedQty) - 1e-9)).length
  if (stillOwed === 0) {
    await tx.materialRequisition.update({
      where: { id: mr.id },
      data: { issuedById: user!.id, issuedAt: when },
    })
  }

  const after = await tx.materialRequisition.findUniqueOrThrow({
    where: { id: mr.id },
    include: mrInclude,
  })
  // Material handed to an order: its job cards learn the fabric's lot.
  if (after.mo?.id) await fillJobCardBlanks(tx, after.mo.id)
  // …and any work allowed ahead of it (Material pending) that it now covers is cleared.
  if (after.mo?.id) await syncMaterialPending(tx, after.mo.id)
  return { after, handedOver, stillOwed, autoMoved }
}

/**
 * Handing the material over. This is the moment stock actually leaves.
 *
 * The store can hand over part of it now and the rest later: 30 of the 50
 * metres today because that is what is on the rack, the other 20 when the
 * next roll comes in. Each issue takes what is given on each line, up to what
 * is still owed, and leaves the rest open. Once every line from the store has
 * been handed over in full, the requisition is complete. If the rest is no
 * longer wanted, it is closed instead (see /close).
 *
 * Within one issue, if any line is short on the rack the whole issue is
 * refused rather than half-done, so what the person pressed is what happened.
 */
/**
 * POST /requisitions/:id/issue/preview — the material issue slip as it will
 * print once this hand-over is saved, before it is (16 Dec 2026, preview
 * before save): the issue runs and is rolled back (lib/dryRun), so no stock
 * leaves. What the issue would refuse (short on the rack, more than is owed) is
 * refused here, before the preview. The slip keeps the requisition's number.
 */
router.post('/requisitions/:id/issue/preview', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = issueRequisitionSchema.parse(req.body ?? {})
  await assertNotSavedAlready(req.body, 'MR_ISSUE')
  const sheet = await dryRun(async (tx) => {
    const { picked } = await issueTyped(tx, req.params.id, { lines: body.lines ?? [], ...(body.issueDate ? { issueDate: body.issueDate } : {}) }, req.user)
    const data = await requisitionPrintData(tx, req.params.id)
    return data ? { ...data, pickList: pickListOf(picked) } : null
  })
  if (!sheet) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: sheet })
})

router.post(
  '/requisitions/:id/issue',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const body = issueRequisitionSchema.parse(req.body ?? {})
    // An issue that names nothing issued nothing, yet said "Issued against …": refused instead, in words (31 Dec 2026).
    if (!(body.lines ?? []).some((l) => l.issueQty > 0)) throw new AppError('Nothing to issue: say how much of which material.', 400, 'NOTHING_TO_ISSUE')

    let first: { after: { id: string }; handedOver: string[] } | null = null
    const once = await prisma.$transaction((tx) =>
      onceFor(tx, body.requestId, 'MR_ISSUE', req.user?.id ?? null, async () => {
        // An item issued by quantity takes its stickers oldest first (28 Dec 2026); the rest as typed.
        const { typed, picked } = await issueTyped(tx, req.params.id, { lines: body.lines ?? [], ...(body.issueDate ? { issueDate: body.issueDate } : {}) }, req.user)
        const after = await tx.materialRequisition.findUniqueOrThrow({ where: { id: req.params.id }, include: mrInclude })
        const stillOwed = after.lines.filter((l) => Number(l.requestedQty) - Number(l.issuedQty) > 0.0005).length
        const handedOver = [...picked.flatMap((x) => (Array.isArray(x.audit.handedOver) ? (x.audit.handedOver as string[]) : [])), ...(typed?.handedOver ?? [])]
        const result = { after, handedOver, stillOwed }
        first = result
        return {
          message:
            result.stillOwed === 0
              ? `${result.after.mrNumber} issued in full.`
              : `Issued against ${result.after.mrNumber}: ${result.handedOver.join(', ')}. ${result.stillOwed} ${result.stillOwed === 1 ? 'line is' : 'lines are'} still to be handed over.`,
        }
      }),
    )

    if (first) {
      const r = first as { after: { id: string }; handedOver: string[] }
      await writeAuditLog(req, {
        module: MODULE,
        action: 'UPDATE',
        entityType: 'MaterialRequisition',
        entityId: r.after.id,
        after: { ...r.after, handedOverNow: r.handedOver },
      })
    }

    res.json({
      success: true,
      message: once.repeat ? `${once.result.message} (That was the same request again: nothing more was issued.)` : once.result.message,
      data: await prisma.materialRequisition.findUnique({ where: { id: req.params.id }, include: mrInclude }),
      repeat: once.repeat,
    })
  },
)

/**
 * The requisition window's one issue (26 Dec 2026, the owner: "scan, then
 * confirm once"): the stickers on its list and the typed quantities, together.
 * /preview runs it and rolls it back to draw the slip; the save runs it once
 * (a repeat of the same press issues nothing more). One refusal, nothing issued.
 */
router.post('/requisitions/:id/issue-all/preview', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = issueAllSchema.parse(req.body ?? {})
  await assertNotSavedAlready(req.body, 'MR_ISSUE_ALL')
  const sheet = await dryRun(async (tx) => {
    const r = await issueAll(tx, req.params.id, body, req.user)
    const data = await requisitionPrintData(tx, req.params.id)
    // Which stickers go — scanned, and taken by quantity — so the store hands over those boxes.
    return data ? { ...data, pickList: pickListOf(r.stickers.map((x) => ({ code: x.code, item: (x as { item?: string }).item ?? null, qty: (x as { qty?: number }).qty ?? null, unit: (x as { unit?: string }).unit ?? null, rack: (x as { rack?: string | null }).rack ?? null }))) } : null
  })
  if (!sheet) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: sheet })
})

router.post('/requisitions/:id/issue-all', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = issueAllSchema.parse(req.body ?? {})
  let first: Awaited<ReturnType<typeof issueAll>> | null = null
  const once = await prisma.$transaction(
    (tx) =>
      onceFor(tx, body.requestId, 'MR_ISSUE_ALL', req.user?.id ?? null, async () => {
        // The phone's issue list: issued once, with this issue.
        if (body.pickListId) await claimIssueList(tx, req.params.id, body.pickListId)
        const result = await issueAll(tx, req.params.id, body, req.user, { viaList: body.pickListId ?? null })
        // The list kept in detail: who issued it and what each sticker did.
        if (body.pickListId) await recordIssueList(tx, body.pickListId, req.user?.id ?? null, result.stickers)
        first = result
        return {
          message:
            result.stillOwed === 0
              ? `${result.mrNumber} issued in full.`
              : `Issued against ${result.mrNumber}: ${result.handedOver.join(', ')}. ${result.stillOwed} ${result.stillOwed === 1 ? 'line is' : 'lines are'} still to be handed over.`,
          mrNumber: result.mrNumber,
          stillOwed: result.stillOwed,
          // What each sticker did: what is left on it, a cut-off sticker to print, a roll handed onto the floor.
          issued: result.stickers.map(({ audit: _audit, ...x }) => x),
        }
      }),
    { timeout: 120_000, maxWait: 20_000 },
  )
  if (first) {
    const r = first as Awaited<ReturnType<typeof issueAll>>
    for (const x of r.stickers) {
      await writeAuditLog(req, {
        module: MODULE,
        action: 'UPDATE',
        entityType: 'StockPackage',
        entityId: x.scannedId ?? x.pkgId,
        after: { issued: true, against: x.mrNumber, issuedAs: x.issuedAs, left: x.left, newSticker: x.newSticker?.code ?? null, fifoReason: x.fifoReason ?? null },
      })
    }
    const mrAfter = await prisma.materialRequisition.findUnique({ where: { id: req.params.id }, include: mrInclude })
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'MaterialRequisition',
      entityId: req.params.id,
      after: { ...(mrAfter ?? {}), handedOverNow: r.handedOver, byScanOf: r.stickers.map((x) => x.code), ...(body.pickListId ? { viaIssueList: body.pickListId } : {}) },
    })
  }
  res.json({
    success: true,
    message: once.repeat ? `${once.result.message} (That was the same press again: nothing more was issued.)` : once.result.message,
    data: once.result,
    repeat: once.repeat,
  })
})

/**
 * The issue list for the store phone (29 Dec 2026, the owner: one consolidated Issue QR, a link to the selected
 * issue): POST keeps the desk's list and gives its id for the QR; GET is the phone reading it.
 */
router.post('/requisitions/:id/pick-lists', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = issueAllSchema.parse(req.body ?? {})
  res.json({ success: true, data: await saveIssueList(prisma, req.params.id, body, req.user!.id) })
})

router.get('/requisitions/:id/pick-lists/:pickId', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await readIssueList(prisma, req.params.id, req.params.pickId) })
})

const checkStickerSchema = zod.object({
  code: zod.string().trim().min(1, 'Scan a sticker, or type its code').max(400),
  picked: zod.array(zod.object({ packageId: zod.string().min(1), lineId: zod.string().min(1), qty: zod.number().min(0) })).max(200).default([]),
  fifoReason: zod.string().trim().max(200).nullish(),
})

const checkStickersSchema = zod.object({
  lineId: zod.string().min(1),
  qty: zod.number().positive(),
  candidates: zod.array(zod.string().min(1)).max(500),
  picked: zod.array(zod.object({ packageId: zod.string().min(1), lineId: zod.string().min(1), qty: zod.number().min(0) })).max(500).default([]),
})

/** POST /requisitions/:id/check-stickers — the oldest stickers for a quantity, all checked in one go; nothing is issued. */
router.post('/requisitions/:id/check-stickers', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = checkStickersSchema.parse(req.body ?? {})
  res.json({ success: true, data: await checkStickersInOrder(req.params.id, body, req.user) })
})

/** POST /requisitions/:id/check-sticker — a sticker scanned or picked in the window, checked at once; nothing is issued. */
router.post('/requisitions/:id/check-sticker', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = checkStickerSchema.parse(req.body ?? {})
  res.json({ success: true, data: await checkSticker(req.params.id, body, req.user) })
})

/**
 * Cancelling a requisition, or closing one that is part issued.
 *
 * Material that is no longer wanted should not sit on the list for ever as
 * "approved, not collected". Nothing issued yet: it is cancelled. Some of it
 * issued: it is closed, and what was handed over stays handed over.
 *
 * The person who raised it can withdraw it; the store, or anybody who can
 * approve requisitions, can close one that is no longer needed. A reason is
 * always asked for. Refused and fully issued requisitions are already over.
 */
router.post(
  '/requisitions/:id/close',
  requirePermission(MODULE, 'view'),
  async (req: AuthRequest, res) => {
    const { reason } = closeRequisitionSchema.parse(req.body ?? {})

    const result = await prisma.$transaction(async (tx) => {
      await lockRequisition(tx, req.params.id)
      const before = await tx.materialRequisition.findUnique({
        where: { id: req.params.id },
        include: { lines: true },
      })
      if (!before) throw new AppError('Requisition not found', 404, 'NOT_FOUND')

      const mine = before.raisedById === req.user!.id
      if (!mine && !userCan(req.user, MODULE, 'edit') && !userCan(req.user, MODULE, 'approve')) {
        throw new AppError(
          'Only the person who raised it, the store, or an approver can cancel a requisition.',
          403,
          'NOT_ALLOWED',
        )
      }
      if (before.closedAt) {
        throw new AppError(`${before.mrNumber} is already closed.`, 409, 'CLOSED')
      }
      if (before.status === 'REJECTED') {
        throw new AppError(
          `${before.mrNumber} was refused, so there is nothing to cancel.`,
          400,
          'REJECTED',
        )
      }
      if (before.issuedAt) {
        throw new AppError(
          `${before.mrNumber} was issued in full, so there is nothing left to close.`,
          400,
          'ALREADY_ISSUED',
        )
      }
      // Rolls issued on it and still on the floor (docs/16 E32) come back, are laid or are declared waste first.
      await assertNoRollsOnFloor(tx, { mrId: before.id }, before.mrNumber)

      await tx.materialRequisition.update({
        where: { id: before.id },
        data: { closedAt: new Date(), closedById: req.user!.id, closeReason: reason },
      })
      // Nothing more will be issued against it, so what was held for it goes back.
      await tx.stockReservation.updateMany({
        where: { mrId: before.id, status: 'ACTIVE' },
        data: { status: 'RELEASED', qty: 0, releasedAt: new Date(), releasedById: req.user!.id, releaseReason: `${before.mrNumber} closed: ${reason}` },
      })
      const after = await tx.materialRequisition.findUniqueOrThrow({
        where: { id: before.id },
        include: mrInclude,
      })
      const partly = before.lines.some((l) => Number(l.issuedQty) > 0)
      return { before, after, partly }
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'MaterialRequisition',
      entityId: result.after.id,
      before: result.before,
      after: result.after,
    })

    res.json({
      success: true,
      message: result.partly
        ? `${result.after.mrNumber} closed. What was handed over stays issued; the rest is no longer owed.`
        : `${result.after.mrNumber} cancelled.`,
      data: result.after,
    })
  },
)

/**
 * Sets what is held for an approved requisition's lines, store by store (0
 * lets it go), inside the caller's transaction: the reserve route's work.
 */
export async function reserveForRequisition(
  tx: Prisma.TransactionClient,
  mrId: string,
  body: z.infer<typeof reserveRequisitionSchema>,
  userId: string,
) {
  await lockRequisition(tx, mrId)
  const mr = await tx.materialRequisition.findUnique({
    where: { id: mrId },
    include: {
      so: { select: { id: true, customerId: true } },
      lines: {
        include: {
          item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
          reservations: { where: { status: 'ACTIVE' } },
        },
      },
    },
  })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  if (mr.closedAt) throw new AppError(`${mr.mrNumber} is closed, so nothing can be held for it.`, 400, 'CLOSED')
  if (mr.status !== 'APPROVED')
    throw new AppError('Stock can be reserved once the requisition is approved.', 400, 'NOT_APPROVED')
  if (mr.issuedAt) throw new AppError(`${mr.mrNumber} is issued in full; there is nothing left to hold.`, 400, 'ALREADY_ISSUED')
  // Material bought for a sample is not held for anybody else's work.
  await assertGeneralStores(
    tx,
    body.lines.filter((l) => l.qty > 0).map((l) => l.warehouseId),
    'Hold stock for a requisition in a general store.',
  )
  await assertStoresOffer(
    tx,
    body.lines.filter((l) => l.qty > 0).map((l) => l.warehouseId),
    'Hold stock in a store goods are issued from.',
  )

  const stores = new Map(
    (await tx.warehouse.findMany({
      where: { id: { in: [...new Set(body.lines.map((l) => l.warehouseId))] } },
      select: { id: true, name: true },
    })).map((w) => [w.id, w.name]),
  )
  const changed: string[] = []
  // Multi-brand phase 5: a hold sits on one share — the MO's brand's own
  // earmark when it covers it, else free central stock (which moves to
  // the brand by itself at the issue, under decision 7). Another brand's
  // earmark is never held for this order.
  const holdBrand = mr.moId ? await ownShare(tx, (await tx.manufacturingOrder.findUnique({ where: { id: mr.moId }, select: { brandId: true } }))?.brandId) : null
  // Never half a carton held on a rack.
  await assertQtyFitsUnits(
    tx,
    body.lines.flatMap((a) => {
      const line = mr.lines.find((l) => l.id === a.lineId)
      return line ? [{ itemId: line.itemId, qty: a.qty, what: 'Reserve' }] : []
    }),
  )

  // Every balance this reads is locked first, in one fixed order, the same
  // lock an issue or a transfer takes: two requisitions reserving at the
  // same moment cannot both count the same free stock.
  await lockBalances(
    tx,
    body.lines.flatMap((a) => {
      const line = mr.lines.find((l) => l.id === a.lineId)
      return line && a.qty > 0 ? [{ itemId: line.itemId, warehouseId: a.warehouseId }] : []
    }),
  )

  for (const a of body.lines) {
    const line = mr.lines.find((l) => l.id === a.lineId)
    if (!line) throw new AppError(`One of those lines is not on ${mr.mrNumber}. Reopen it and try again.`, 400, 'WRONG_LINE')
    if (a.qty > 0) assertLineApproved(mr.mrNumber, line, 'held in the store')
    const storeName = stores.get(a.warehouseId)
    if (!storeName) throw new AppError('One of those stores does not exist', 404, 'NOT_FOUND')
    const unit = line.item.uom?.symbol ?? ''
    if (line.ownership === 'CUSTOMER_OWNED' && a.qty > 0) {
      throw new AppError(
        `${nameWithShade(line.item)} is the customer's own material — it is already theirs, so it is not reserved.`,
        400,
        'CUSTOMER_MATERIAL',
      )
    }

    const current = line.reservations.find((r) => r.warehouseId === a.warehouseId)
    const qty = round3(a.qty)
    if (Number(current?.qty ?? 0) === qty) continue
    let holdOn: string | null = null

    if (qty > 0) {
      // Not more than the line still owes, counting what is held in other stores.
      const owed = round3(Number(line.requestedQty) - Number(line.issuedQty))
      const elsewhere = round3(
        line.reservations.filter((r) => r.warehouseId !== a.warehouseId).reduce((t, r) => t + Number(r.qty), 0),
      )
      if (qty + elsewhere > owed + 1e-9) {
        throw new AppError(
          `${nameWithShade(line.item)}: ${qtyText(owed)} ${unit} is still owed${elsewhere ? `, and ${qtyText(elsewhere)} is already held in another store` : ''}, so ${qtyText(qty)} cannot be held.`,
          400,
          'OVER_RESERVE',
        )
      }
      // Not more than the store has free.
      const onRack = (await balanceOf(tx, { itemId: line.itemId, warehouseId: a.warehouseId })).qty
      const held = await heldForOthers(tx, line.itemId, a.warehouseId, line.id)
      const free = round3(Math.max(0, onRack - held.qty))
      if (qty > free + 1e-9) {
        throw new AppError(
          `${nameWithShade(line.item)}: ${storeName} has ${qtyText(free)} ${unit} free${held.qty ? ` (${qtyText(held.qty)} is held for other requisitions)` : ''}, so ${qtyText(qty)} cannot be held.`,
          400,
          'NOT_ENOUGH_FREE',
        )
      }
      // …and not more than one usable share has free: the brand's own, or central.
      const k = { itemId: line.itemId, warehouseId: a.warehouseId, ownership: 'OWNED' as const }
      const ownFree = holdBrand ? (await shareFree(tx, { ...k, brandId: holdBrand }, [line.id])).free : 0
      const centralFree = (await shareFree(tx, { ...k, brandId: null }, [line.id])).free
      holdOn = holdBrand && qty <= ownFree + 1e-9 ? holdBrand : null
      if (!holdOn && qty > centralFree + 1e-9) {
        throw new AppError(
          holdBrand
            ? `${nameWithShade(line.item)}: in ${storeName}, ${await shareName(tx, holdBrand)} has ${qtyText(ownFree)} ${unit} free of its own and central stock ${qtyText(centralFree)} ${unit} free; a hold sits on one of them, so ${qtyText(qty)} cannot be held. Hold less, or assign more to the brand first (Inventory → Brand Stock).`
            : `${nameWithShade(line.item)}: central stock in ${storeName} has ${qtyText(centralFree)} ${unit} free — the rest is assigned to brands — so ${qtyText(qty)} cannot be held for a requisition with no MO.`,
          400,
          'NOT_ENOUGH_FREE',
        )
      }
    }

    if (current) {
      await tx.stockReservation.update({
        where: { id: current.id },
        data:
          qty > 0
            ? { qty, reservedQty: qty, reservedById: userId, brandId: holdOn }
            : { qty: 0, status: 'RELEASED', releasedAt: new Date(), releasedById: userId, releaseReason: 'Set to nothing in the fulfil window' },
      })
    } else if (qty > 0) {
      await tx.stockReservation.create({
        data: {
          mrId: mr.id,
          mrLineId: line.id,
          itemId: line.itemId,
          warehouseId: a.warehouseId,
          soId: mr.so?.id ?? null,
          customerId: mr.so?.customerId ?? null,
          reservedQty: qty,
          qty,
          reservedById: userId,
          brandId: holdOn,
        },
      })
    }
    changed.push(
      qty > 0
        ? `${qtyText(qty)} ${unit} ${nameWithShade(line.item)} in ${storeName}`.replace(/\s+/g, ' ')
        : `released ${nameWithShade(line.item)} in ${storeName}`,
    )
  }

  const after = await tx.materialRequisition.findUniqueOrThrow({ where: { id: mr.id }, include: mrInclude })
  return { after, changed }
}

/**
 * Holding stock on the rack for an approved requisition, so nobody else is
 * given it before this department collects it.
 *
 * Per line and store it sets the amount held (0 lets it go). It cannot hold
 * more than the line still owes, nor more than the store has free — what other
 * requisitions already hold is not free. The reservation carries the
 * requisition's sales order and its customer, so the Reservations list can say
 * who the material is held for.
 */
router.post(
  '/requisitions/:id/reserve',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const body = reserveRequisitionSchema.parse(req.body ?? {})

    const result = await prisma.$transaction((tx) => reserveForRequisition(tx, req.params.id, body, req.user!.id))

    if (result.changed.length) {
      await writeAuditLog(req, {
        module: MODULE,
        action: 'UPDATE',
        entityType: 'MaterialRequisition',
        entityId: result.after.id,
        after: { ...result.after, reservedNow: result.changed },
      })
    }

    res.json({
      success: true,
      message: result.changed.length
        ? `Held for ${result.after.mrNumber}${result.after.so ? ` (${result.after.so.customer.name}, ${result.after.so.soNumber})` : ''}: ${result.changed.join(', ')}.`
        : 'Nothing changed in what is held.',
      data: result.after,
    })
  },
)

/**
 * Everything held on the racks, with who it is for. Active by default;
 * ?status=all includes what was used up or released.
 */
/**
 * Every item still pending, across all open requisitions — waiting for
 * approval, to be issued, on the indent or on order: what is in stock, asked,
 * issued, reserved, to be bought, ordered and received, and on which POs. The
 * old system's indent screen in one place.
 */
router.get('/indents', requirePermission(MODULE, 'view'), async (_req, res) => {
  const rows = await prisma.$queryRaw<
    Array<{
      lineId: string; mrId: string; mrNumber: string; mrStatus: string; requestDate: Date; requiredDate: Date | null
      ownership: string; ownerCustomerId: string | null; fulfilment: string; reserved: number
      departmentId: string; departmentName: string; soNumber: string | null; customerId: string | null; customerName: string | null
      itemId: string; itemCode: string; itemName: string; uom: string | null; purpose: string | null; styleNo: string | null
      designNo: string | null; color: string | null; size: string | null; styleId: string | null
      asked: number; issued: number; purchaseQty: number | null
      ordered: number; received: number; poNumbers: string | null
    }>
  >`
    SELECT l.id AS "lineId", m.id AS "mrId", m."mrNumber", m.status::text AS "mrStatus", m."requestDate", m."requiredDate",
           l.ownership::text AS "ownership", l."ownerCustomerId", l.fulfilment::text AS "fulfilment",
           COALESCE((SELECT SUM(r.qty) FROM ld_erp.stock_reservations r WHERE r."mrLineId" = l.id AND r.status::text = 'ACTIVE'), 0)::float8 AS "reserved",
           d.id AS "departmentId", d.name AS "departmentName", so."soNumber", cu.id AS "customerId", cu.name AS "customerName",
           i.id AS "itemId", i.code AS "itemCode", i.name AS "itemName", u.symbol AS "uom", l.purpose, l."styleNo",
           i."designNo", i.color, i.size, i."styleId",
           l."requestedQty"::float8 AS "asked", l."issuedQty"::float8 AS "issued", l."purchaseQty"::float8 AS "purchaseQty",
           COALESCE(o.ordered, 0)::float8 AS "ordered", COALESCE(g.received, 0)::float8 AS "received", o."poNumbers"
    FROM ld_erp.material_requisition_lines l
    JOIN ld_erp.material_requisitions m ON m.id = l."mrId"
    JOIN ld_erp.departments d ON d.id = m."departmentId"
    JOIN ld_erp.items i ON i.id = l."itemId"
    LEFT JOIN ld_erp.uom u ON u.id = i."uomId"
    LEFT JOIN ld_erp.sales_orders so ON so.id = m."soId"
    LEFT JOIN ld_erp.customers cu ON cu.id = so."customerId"
    LEFT JOIN LATERAL (
      SELECT SUM(pol.qty) AS ordered, STRING_AGG(DISTINCT po."poNumber", ', ') AS "poNumbers"
      FROM ld_erp.purchase_order_lines pol
      JOIN ld_erp.purchase_orders po ON po.id = pol."poId"
      WHERE pol."mrLineId" = l.id AND po.status::text <> 'CANCELLED' AND po."deletedAt" IS NULL
    ) o ON TRUE
    LEFT JOIN LATERAL (
      SELECT SUM(gl."receivedQty") AS received
      FROM ld_erp.grn_lines gl
      JOIN ld_erp.grn gr ON gr.id = gl."grnId"
      JOIN ld_erp.purchase_order_lines pol ON pol.id = gl."poLineId"
      JOIN ld_erp.purchase_orders po ON po.id = pol."poId"
      WHERE pol."mrLineId" = l.id AND po.status::text <> 'CANCELLED' AND po."deletedAt" IS NULL AND gr.status::text <> 'CANCELLED'
    ) g ON TRUE
    WHERE m.status::text IN ('APPROVED', 'PENDING') AND m."closedAt" IS NULL
      AND (l."issuedQty" < l."requestedQty" OR COALESCE(o.ordered, 0) > COALESCE(g.received, 0))
    ORDER BY m."requestDate" DESC, m."mrNumber" DESC`
  const available = await availableFor(
    rows.map((r) => ({ id: r.lineId, itemId: r.itemId, ownership: r.ownership, ownerCustomerId: r.ownerCustomerId })),
  )
  res.json({
    success: true,
    data: rows.map((r) => {
      // A typed quantity stands; a line only marked "buy" means what is still owed, never below what is ordered.
      const toBuy = round3(
        r.purchaseQty !== null ? r.purchaseQty : r.fulfilment === 'PURCHASE' ? Math.max(r.asked - r.issued, r.ordered) : r.ordered,
      )
      return { ...r, uom: r.uom ?? '', toBuy, available: available.get(r.lineId) ?? 0, purchaseQty: undefined }
    }),
  })
})

router.get('/reservations', requirePermission(MODULE, 'view'), async (req, res) => {
  const all = str(req.query.status) === 'all'
  // One query: the include form took six round trips, nearly two seconds on the shared database.
  const rows = await prisma.$queryRaw<
    Array<{
      id: string; status: string; qty: number; reservedQty: number
      itemId: string; itemCode: string; itemName: string; uom: string | null
      designNo: string | null; color: string | null; size: string | null; styleId: string | null
      catName: string | null; parentName: string | null
      warehouseId: string; warehouseName: string
      mrId: string; mrNumber: string; neededBy: Date | null; departmentId: string; departmentName: string
      asked: number; issued: number; soNumber: string | null; customerId: string | null; customerName: string | null
      reservedBy: string | null; reservedAt: Date; updatedAt: Date
      releasedBy: string | null; releasedAt: Date | null; releaseReason: string | null
      onHand: number
    }>
  >`
    SELECT r.id, r.status::text AS "status", r.qty::float8 AS "qty", r."reservedQty"::float8 AS "reservedQty",
           i.id AS "itemId", i.code AS "itemCode", i.name AS "itemName", u.symbol AS "uom",
           i."designNo", i.color, i.size, i."styleId",
           c.name AS "catName", cp.name AS "parentName",
           w.id AS "warehouseId", w.name AS "warehouseName",
           m.id AS "mrId", m."mrNumber", m."requiredDate" AS "neededBy", d.id AS "departmentId", d.name AS "departmentName",
           ml."requestedQty"::float8 AS "asked", ml."issuedQty"::float8 AS "issued",
           so."soNumber", cu.id AS "customerId", cu.name AS "customerName",
           rb.name AS "reservedBy", r."createdAt" AS "reservedAt", r."updatedAt",
           xb.name AS "releasedBy", r."releasedAt", r."releaseReason",
           -- Our stock of the item in that store now, reserved or not.
           COALESCE((SELECT SUM(sl."inQty" - sl."outQty") FROM ld_erp.stock_ledger sl
                     WHERE sl."itemId" = r."itemId" AND sl."warehouseId" = r."warehouseId" AND sl.ownership::text = 'OWNED' AND sl.grade = 'A'), 0)::float8 AS "onHand"
    FROM ld_erp.stock_reservations r
    JOIN ld_erp.items i ON i.id = r."itemId"
    LEFT JOIN ld_erp.uom u ON u.id = i."uomId"
    LEFT JOIN ld_erp.item_categories c ON c.id = i."categoryId"
    LEFT JOIN ld_erp.item_categories cp ON cp.id = c."parentId"
    JOIN ld_erp.warehouses w ON w.id = r."warehouseId"
    JOIN ld_erp.material_requisitions m ON m.id = r."mrId"
    JOIN ld_erp.departments d ON d.id = m."departmentId"
    JOIN ld_erp.material_requisition_lines ml ON ml.id = r."mrLineId"
    LEFT JOIN ld_erp.sales_orders so ON so.id = r."soId"
    LEFT JOIN ld_erp.customers cu ON cu.id = r."customerId"
    LEFT JOIN ld_erp.users rb ON rb.id = r."reservedById"
    LEFT JOIN ld_erp.users xb ON xb.id = r."releasedById"
    WHERE ${all ? Prisma.sql`TRUE` : Prisma.sql`r.status::text = 'ACTIVE'`}
    ORDER BY (r.status::text = 'ACTIVE') DESC, r."createdAt" DESC
    LIMIT 2000`
  res.json({
    success: true,
    data: rows.map((r) => ({
      ...r,
      uom: r.uom ?? '',
      mainCategoryName: r.parentName ?? r.catName ?? '',
      subCategoryName: r.parentName ? r.catName : null,
      catName: undefined,
      parentName: undefined,
    })),
  })
})

/** Letting a reservation go: the stock is free for anyone again. */
router.patch(
  '/reservations/:id/release',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { reason } = releaseReservationSchema.parse(req.body ?? {})
    const before = await prisma.stockReservation.findUnique({
      where: { id: req.params.id },
      include: { mr: { select: { id: true, mrNumber: true } }, item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } },
    })
    if (!before) throw new AppError('Reservation not found', 404, 'NOT_FOUND')
    if (before.status !== 'ACTIVE') throw new AppError('That reservation is no longer held.', 409, 'NOT_ACTIVE')
    const after = await prisma.stockReservation.update({
      where: { id: before.id },
      data: { status: 'RELEASED', qty: 0, releasedAt: new Date(), releasedById: req.user!.id, releaseReason: reason },
    })
    const what = `released ${qtyText(Number(before.qty))} ${before.item.uom?.symbol ?? ''} ${nameWithShade(before.item)}`.replace(/\s+/g, ' ')
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'MaterialRequisition',
      entityId: before.mr.id,
      after: { reservedNow: [`${what}: ${reason}`] },
    })
    res.json({ success: true, message: `${before.mr.mrNumber}: ${what}. It is free for anyone again.`, data: after })
  },
)


// ── Printed store papers ────────────────────────────────────────────────────
//
// Three sheets the store works from on paper: the slip a department signs for
// what it was handed, the note that travels with goods between stores, and the
// sheet a keeper carries to the rack for a count. Each route gives the page
// everything it prints, letterhead included, in one call.

/**
 * The material issue slip as its page prints it, letterhead included: read by
 * the print route, and by the previews (`db` = their rolled-back transaction).
 * Null when there is no such requisition.
 */
async function requisitionPrintData(db: Prisma.TransactionClient | typeof prisma, id: string) {
  const mr = await db.materialRequisition.findUnique({
    where: { id },
    include: mrInclude,
  })
  if (!mr) return null

  // Each part handed over, with its date: the slip is signed for these.
  const handovers = await db.stockLedger.findMany({
    where: { referenceType: 'MATERIAL_REQUISITION', referenceId: mr.id, outQty: { gt: 0 } },
    select: {
      transactionDate: true,
      outQty: true,
      item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
      warehouse: { select: { name: true } },
    },
    orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }],
  })

  const header = await getPrintHeader('MR')
  // Its QR (28 Dec 2026): scanned, it opens the requisition to issue it.
  const company = await db.company.findFirst({ select: { stickerLinkAddress: true } })
  return { ...header, brand: await orderBrand(db, { moId: mr.moId, soId: mr.soId }), mr, handovers, linkAddress: stickerAddress(company?.stickerLinkAddress) }
}

/** The material issue slip for a requisition: what was asked, given and still owed. */
router.get('/requisitions/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await requisitionPrintData(prisma, req.params.id)
  if (!data) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  res.json({ success: true, data })
})

/**
 * The stock transfer note as its page prints it, letterhead included: read
 * by the print route, and by the preview (`db` = its rolled-back
 * transaction). Null when there is no such transfer.
 */
async function stockTransferPrintData(db: Prisma.TransactionClient | typeof prisma, id: string) {
  const transfer = await db.stockTransfer.findUnique({
    where: { id },
    include: {
      ...transferInclude,
      fromWarehouse: { select: { id: true, name: true, address: true } },
      toWarehouse: { select: { id: true, name: true, address: true } },
      lines: {
        include: {
          item: {
            select: {
              code: true,
              name: true,
              hsnCode: true,
              ...ITEM_SHADE,
              uom: { select: { symbol: true } },
            },
          },
        },
      },
    },
  })
  if (!transfer) return null
  const header = await getPrintHeader('STN')
  return { ...header, transfer }
}

/** The stock transfer note that goes with the goods. */
router.get('/transfers/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await stockTransferPrintData(prisma, req.params.id)
  if (!data) throw new AppError('Transfer not found', 404, 'NOT_FOUND')
  res.json({ success: true, data })
})

/**
 * The sheet a keeper takes to the rack.
 *
 * Every item in the store with its book figure, in category then name order so
 * the list follows the racks rather than the alphabet. `all=true` adds the
 * active items with nothing on the book there, so stock the book does not know
 * about has a line to be written on. The page decides whether to print the book
 * figure: a count made without seeing it is the honest one.
 */
router.get('/count-sheet', requirePermission(MODULE, 'view'), async (req, res) => {
  const warehouseId = str(req.query.warehouseId)
  if (!warehouseId) throw new AppError('Choose a store', 400, 'NO_STORE')
  const warehouse = await prisma.warehouse.findUnique({
    where: { id: warehouseId },
    select: { id: true, name: true, code: true, address: true },
  })
  if (!warehouse) throw new AppError('That store does not exist', 404, 'NOT_FOUND')

  const held = await onHand(prisma, { warehouseId, ownership: 'OWNED' })
  const rows = held.map((r) => ({
    itemId: r.itemId,
    code: r.itemCode,
    name: r.itemName,
    ...shadeOf(r),
    category: r.categoryName,
    uom: r.uom,
    bookQty: r.qty,
  }))

  if (req.query.all === 'true') {
    const shown = new Set(rows.map((r) => r.itemId))
    const others = await prisma.item.findMany({
      where: { isActive: true, id: { notIn: [...shown] } },
      select: {
        id: true,
        code: true,
        name: true,
        ...ITEM_SHADE,
        category: { select: { name: true } },
        uom: { select: { symbol: true } },
      },
    })
    for (const i of others) {
      rows.push({
        itemId: i.id,
        code: i.code,
        name: i.name,
        ...shadeOf(i),
        category: i.category.name,
        uom: i.uom.symbol,
        bookQty: 0,
      })
    }
  }

  // Same-name fabric one design after another, so the keeper finds each roll's line.
  rows.sort(
    (a, b) =>
      a.category.localeCompare(b.category) ||
      a.name.localeCompare(b.name) ||
      (a.designNo ?? '').localeCompare(b.designNo ?? '', undefined, { numeric: true }) ||
      (a.color ?? '').localeCompare(b.color ?? ''),
  )

  const header = await getPrintHeader('COUNT')
  res.json({ success: true, data: { ...header, warehouse, rows, printedAt: new Date() } })
})


// ── A customer's material, and fabric out at a job worker ───────────────────
//
// Two directions that look alike and are not. A customer's fabric is in our
// godown and is not ours: it is held apart from our own balance of the same
// cloth, carries no value, and never reaches the stock figure. Our fabric at a
// job worker is ours the whole time; it has simply moved to a store standing
// for their floor.

const partySelect = { select: { id: true, name: true, code: true } }
const itemLineSelect = {
  select: { id: true, code: true, name: true, hsnCode: true, ...ITEM_SHADE, uom: { select: { symbol: true } } },
}

const customerGrnInclude = {
  customer: partySelect,
  so: { select: { id: true, soNumber: true } },
  warehouse: { select: { id: true, name: true } },
  receivedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  submittedBy: { select: { id: true, name: true } },
  inspectedBy: { select: { id: true, name: true } },
  postedBy: { select: { id: true, name: true } },
  correctionOf: { select: { id: true, grnNumber: true } },
  corrections: { select: { id: true, grnNumber: true, status: true } },
  lines: {
    include: {
      item: itemLineSelect,
      packUom: { select: { id: true, name: true, symbol: true } },
      // nextRollNo: the key a package added to this lot will take, shown before saving.
      lot: { select: { id: true, lotNumber: true, nextRollNo: true } },
      rolls: { orderBy: { sortOrder: 'asc' as const } },
    },
  },
}

const jobWorkInclude = {
  jobWorker: partySelect,
  fromJobWorker: { select: { id: true, name: true } },
  processingBills: { select: { id: true, billNumber: true, totalAmount: true, status: true } },
  fromWarehouse: { select: { id: true, name: true } },
  toWarehouse: { select: { id: true, name: true } },
  sentBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  so: { select: { id: true, soNumber: true } },
  mo: { select: { id: true, moNumber: true } },
  order: { select: { id: true, orderNumber: true, expectedBy: true, operation: { select: { name: true } } } },
  lines: {
    include: {
      item: itemLineSelect,
      ...whoseInclude,
      rolls: { orderBy: { sortOrder: 'asc' as const }, select: { id: true, packageId: true, barcode: true, qty: true } },
    },
  },
  returns: {
    include: {
      receivedBy: { select: { id: true, name: true } },
      cancelledBy: { select: { id: true, name: true } },
      debitNotes: { where: { status: { notIn: ['CANCELLED', 'REJECTED'] as Array<'CANCELLED' | 'REJECTED'> } }, select: { id: true, noteNumber: true, status: true } },
      lines: {
        include: { item: itemLineSelect, warehouse: { select: { id: true, name: true } } },
      },
    },
    orderBy: { returnDate: 'asc' as const },
  },
}

/**
 * Booking in a customer's material.
 *
 * The rate is zero and that is the whole point. Rule 6.5 says a customer's
 * fabric in our godown is left out of the stock value, and a zero rate achieves
 * that everywhere the ledger is read rather than only on the two screens that
 * remember to filter. The quantity is real; the value is not ours to claim.
 */
/**
 * One customer receipt, written and put on the books: the document, its lines,
 * and a CUSTOMER_OWNED movement for each. Shared by the form and the import,
 * so a receipt from a spreadsheet is checked and booked exactly as one typed in.
 */
export async function createCustomerGrn(
  tx: Prisma.TransactionClient,
  input: ReturnType<typeof createCustomerGrnSchema.parse>,
  userId: string | null,
  /**
   * Posted unless said otherwise, as every receipt before drafts was. The
   * import makes them INSPECTED: no QC, waiting for stock approval.
   */
  status: 'DRAFT' | 'SUBMITTED' | 'INSPECTED' | 'POSTED' = 'POSTED',
  extra: { correctionOfId?: string; keptTransporterId?: string | null; keepLots?: KeptLots; keepReceiptLot?: ReceiptLot } = {},
) {
  const data = await withTransporterName(tx, input, extra.keptTransporterId ?? null)
  const when = data.receiptDate ?? new Date()
  const { customer } = await checkCustomerGrnParties(tx, data)
  await checkRollBarcodes(tx, data, null)
  await checkPackUnits(tx, data.lines)
  // Received by colour and size, so it can go into stock as that variant.
  await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))
  // Material only: an expense head (labour, repairs) never comes in as a customer's goods.
  await assertNoExpenseItems(tx, data.lines.map((l) => l.itemId), 'Job Work In')
  // Handed over for QC: its Lot Configuration is complete and adds up.
  if (status === 'SUBMITTED') await assertLotsComplete(tx, data.lines)

  const grnNumber = await nextDocumentNumber(tx, 'CGRN', when)
  const now = new Date()
  // The receipt's lot, each material's under it, and a key for each roll: a corrected copy keeps the original's.
  const { lines: lotted, receipt: lot } = await withLots(tx, data.lines, {
    customerId: data.customerId,
    when,
    userId,
    keep: extra.keepLots ?? new Map(),
    receipt: extra.keepReceiptLot ?? { lotNo: null, lotSeq: 0 },
  })
  // A corrected copy keeps the original's roll notes, as it keeps their keys.
  const notes = await rollNotesOf(tx, extra.correctionOfId)

  const created = await tx.customerGRN.create({
    data: {
      grnNumber,
      ...customerGrnHeader(data),
      receiptDate: when,
      receivedById: userId,
      status,
      submittedAt: status === 'DRAFT' ? null : now,
      submittedById: status === 'DRAFT' ? null : userId,
      postedAt: status === 'POSTED' ? now : null,
      postedById: status === 'POSTED' ? userId : null,
      inspectionNotes: data.inspectionNotes ?? null,
      correctionOfId: extra.correctionOfId ?? null,
      lotNo: lot.lotNo,
      lotSeq: lot.lotSeq,
      lines: { create: lotted.map((l) => customerGrnLine(l, notes)) },
    },
    include: { lines: true },
  })
  await lotsCameIn(tx, lotted, created.id)

  // Nothing reaches the books before it is posted.
  if (status === 'POSTED') await postGrnStock(tx, { ...created, receiptDate: when }, customer.name, false)

  return tx.customerGRN.findUniqueOrThrow({
    where: { id: created.id },
    include: customerGrnInclude,
  })
}

/**
 * A transporter picked from the Transport master: it has to be there, and its
 * name goes into the receipt's `transporter` too, so the print, the list and
 * the export read it as they always have. A switched-off one is refused unless
 * the receipt already names it (a draft saved again).
 */
async function withTransporterName<T extends { transporterId?: string | null; transporter?: string | null }>(
  tx: Prisma.TransactionClient,
  data: T,
  keptId: string | null = null,
): Promise<T> {
  if (!data.transporterId) return { ...data, transporterId: null }
  const t = await tx.transporter.findUnique({ where: { id: data.transporterId }, select: { id: true, name: true, isActive: true } })
  if (!t) throw new AppError('That transporter is not in the Transport master. Pick it again from the list.', 400, 'NO_SUCH_TRANSPORTER')
  if (!t.isActive && t.id !== keptId) throw new AppError(`${t.name} is switched off in the Transport master. Pick another, or reactivate it there.`, 400, 'TRANSPORTER_INACTIVE')
  return { ...data, transporter: t.name }
}

/** The receipt's own details, as saved: shared by a new receipt and an edited draft. */
function customerGrnHeader(data: ReturnType<typeof createCustomerGrnSchema.parse>) {
  return {
    customerId: data.customerId,
    soId: data.soId ?? null,
    warehouseId: data.warehouseId,
    challanNumber: data.challanNumber ?? null,
    challanDate: data.challanDate ?? null,
    gateEntryNumber: data.gateEntryNumber ?? null,
    gateEntryDate: data.gateEntryDate ?? null,
    billNumber: data.billNumber ?? null,
    billDate: data.billDate ?? null,
    vehicleNo: data.vehicleNo ?? null,
    transporter: data.transporter ?? null,
    transporterId: data.transporterId ?? null,
    notes: data.notes ?? null,
  }
}

type CustomerGrnLineInput = ReturnType<typeof createCustomerGrnSchema.parse>['lines'][number]
/** A line as saved: with its lot, and each roll's number and key in it. */
type LottedLine = Omit<CustomerGrnLineInput, 'rolls'> & {
  lotId: string
  rolls: Array<CustomerGrnLineInput['rolls'][number] & { rollNo: number; rollKey: string }>
}
/** The lots a receipt's lines already have, by item: a receipt holds each item once. */
type KeptLots = Map<string, { id: string; lotNumber: string; nextRollNo: number }>
/** A receipt's own lot and the last material number given under it; none before its first save. */
type ReceiptLot = { lotNo: string | null; lotSeq: number }

/** A number under another: JWLOT-2627-00001 and 2 → JWLOT-2627-00001-02. */
const under = (parent: string, n: number) => `${parent}-${String(n).padStart(2, '0')}`
/** A roll's key: its material's lot and its number in it, JWLOT-2627-00001-02-03. */
const rollKeyOf = under

/**
 * The notes on a receipt's rolls, by roll key (18 Dec 2026): a re-save rewrites
 * the rolls and a correction copies them, each keeping its key, so the note
 * goes across by that key rather than being lost with the old row.
 */
async function rollNotesOf(tx: Prisma.TransactionClient, grnId: string | null | undefined): Promise<Map<string, string>> {
  if (!grnId) return new Map()
  const rolls = await tx.customerGRNRoll.findMany({
    where: { line: { grnId }, note: { not: null }, rollKey: { not: null } },
    select: { rollKey: true, note: true },
  })
  return new Map(rolls.map((r) => [r.rollKey!, r.note!]))
}

/** The lots on a receipt's lines, to be kept when it is saved again or corrected. */
async function keptLotsOf(tx: Prisma.TransactionClient, grnId: string): Promise<KeptLots> {
  const lines = await tx.customerGRNLine.findMany({
    where: { grnId, lotId: { not: null } },
    select: { itemId: true, lot: { select: { id: true, lotNumber: true, nextRollNo: true } } },
  })
  return new Map(lines.flatMap((l) => (l.lot ? [[l.itemId, l.lot] as const] : [])))
}

/**
 * Lots and roll keys (5 Dec 2026, the owner's rules). The receipt has a lot
 * of its own, JWLOT-2627-00001, from the JWLOT series (its own count, a new
 * run each financial year, nothing to do with purchase receipts' LOT), given
 * on its first save. Each material on it is an inventory lot under that,
 * numbered in the order it is first saved: JWLOT-2627-00001-01, -02. Each
 * roll of a material is keyed under its lot: JWLOT-2627-00001-02-01.
 *
 * A material the receipt already had keeps its lot: its rolls keep the
 * numbers they were given, and a roll added gets the next one. A new
 * material gets the next number under the receipt's lot. Both counts only go
 * up (the receipt's lotSeq, the lot's nextRollNo), so nothing taken off ever
 * gives its number to another. Nothing given here is stepped back.
 */
async function withLots(
  tx: Prisma.TransactionClient,
  lines: CustomerGrnLineInput[],
  at: { customerId: string; when: Date; userId: string | null; keep: KeptLots; receipt: ReceiptLot },
): Promise<{ lines: LottedLine[]; receipt: ReceiptLot }> {
  let { lotNo, lotSeq } = at.receipt
  const out: LottedLine[] = []
  for (const l of lines) {
    const kept = at.keep.get(l.itemId)
    const rolls = l.rolls ?? []
    if (kept) {
      let next = kept.nextRollNo
      const used = new Set<number>()
      const numbered = rolls.map((r) => {
        // A number this lot gave, once; anything else is a new roll.
        const rollNo = r.rollNo && r.rollNo < kept.nextRollNo && !used.has(r.rollNo) ? r.rollNo : next++
        used.add(rollNo)
        return { ...r, rollNo, rollKey: rollKeyOf(kept.lotNumber, rollNo) }
      })
      await tx.lot.update({
        where: { id: kept.id },
        data: { qty: l.receivedQty, rollCount: rolls.length, nextRollNo: next, customerId: at.customerId },
      })
      out.push({ ...l, lotId: kept.id, rolls: numbered })
      continue
    }
    // The receipt's lot, the first time a material needs one under it.
    lotNo ??= await nextDocumentNumber(tx, 'JWLOT', at.when)
    lotSeq += 1
    const lotNumber = under(lotNo, lotSeq)
    const lot = await tx.lot.create({
      data: {
        lotNumber,
        itemId: l.itemId,
        qty: l.receivedQty,
        rollCount: rolls.length,
        nextRollNo: rolls.length + 1,
        // Set to the receipt once it is written (lotsCameIn).
        sourceType: 'CUSTOMER_GRN',
        sourceId: '',
        customerId: at.customerId,
        createdById: at.userId,
      },
      select: { id: true },
    })
    out.push({ ...l, lotId: lot.id, rolls: rolls.map((r, i) => ({ ...r, rollNo: i + 1, rollKey: rollKeyOf(lotNumber, i + 1) })) })
  }
  return { lines: out, receipt: { lotNo, lotSeq } }
}

/** The receipt the lots came in on: this one, now that it is written. */
async function lotsCameIn(tx: Prisma.TransactionClient, lines: LottedLine[], grnId: string) {
  const ids = [...new Set(lines.map((l) => l.lotId))]
  if (ids.length) await tx.lot.updateMany({ where: { id: { in: ids } }, data: { sourceId: grnId } })
}

/**
 * Lots no line points to any more (an item taken off a draft, a draft or a row
 * deleted) go; their numbers are not given again. One a cancelled original
 * still points to stays, and is traced back to that receipt.
 */
async function dropLooseLots(tx: Prisma.TransactionClient, lotIds: Array<string | null | undefined>) {
  const ids = [...new Set(lotIds.filter((x): x is string => !!x))]
  if (!ids.length) return
  const lots = await tx.lot.findMany({
    where: { id: { in: ids } },
    select: { id: true, sourceId: true, customerGrnLines: { select: { grnId: true, grn: { select: { createdAt: true } } } } },
  })
  for (const lot of lots) {
    if (!lot.customerGrnLines.length) {
      await tx.lot.delete({ where: { id: lot.id } })
      continue
    }
    if (lot.customerGrnLines.some((l) => l.grnId === lot.sourceId)) continue
    const latest = [...lot.customerGrnLines].sort((a, b) => b.grn.createdAt.getTime() - a.grn.createdAt.getTime())[0]
    await tx.lot.update({ where: { id: lot.id }, data: { sourceId: latest.grnId } })
  }
}

function customerGrnLine(l: LottedLine, notes: Map<string, string> = new Map()) {
  return {
    itemId: l.itemId,
    challanQty: l.challanQty,
    receivedQty: l.receivedQty,
    rejectedQty: l.rejectedQty ?? 0,
    rejectReason: (l.rejectedQty ?? 0) > 0 ? l.rejectReason?.trim() || null : null,
    batchNumber: l.batchNumber ?? null,
    markings: l.markings ?? null,
    declaredUnitValue: l.declaredUnitValue ?? null,
    // What it came packed in; its rolls are then one per package.
    packUomId: l.packUomId || null,
    lotId: l.lotId,
    rolls: l.rolls?.length
      ? {
          create: l.rolls.map((r, i) => ({
            barcode: r.barcode?.trim() || null,
            meters: r.meters ?? null,
            designNo: r.designNo?.trim() || null,
            lotNo: r.lotNo?.trim() || null,
            sortOrder: i,
            rollNo: r.rollNo,
            rollKey: r.rollKey,
            note: notes.get(r.rollKey) ?? null,
          })),
        }
      : undefined,
  }
}

/**
 * A roll's barcode is the customer's own and names one roll: the same
 * barcode already on another of their receipts (not cancelled) is the same
 * roll entered twice, and refused, so a challan can never count it twice.
 */
async function checkRollBarcodes(
  tx: Prisma.TransactionClient,
  data: { customerId: string; lines: Array<{ rolls?: Array<{ barcode?: string | null }> }> },
  exceptGrnId: string | null,
) {
  // Rolls listed without a barcode have nothing to compare.
  const barcodes = data.lines.flatMap((l) => (l.rolls ?? []).map((r) => r.barcode?.trim() ?? '')).filter(Boolean)
  if (!barcodes.length) return
  const clash = await tx.customerGRNRoll.findFirst({
    where: {
      barcode: { in: barcodes, mode: 'insensitive' },
      line: { grn: { customerId: data.customerId, status: { not: 'CANCELLED' }, ...(exceptGrnId ? { id: { not: exceptGrnId } } : {}) } },
    },
    select: { barcode: true, line: { select: { grn: { select: { grnNumber: true } } } } },
  })
  if (clash) {
    throw new AppError(`Roll ${clash.barcode} is already on ${clash.line.grn.grnNumber}. A roll comes in once; check the barcode.`, 400, 'ROLL_TWICE')
  }
}

/** What a line came packed in is a unit from Units of Measure: one that is not there is refused, not left to the database. */
async function checkPackUnits(tx: Prisma.TransactionClient, lines: Array<{ packUomId?: string | null }>) {
  const ids = [...new Set(lines.map((l) => l.packUomId).filter((x): x is string => !!x))]
  if (!ids.length) return
  const found = await tx.uOM.count({ where: { id: { in: ids } } })
  if (found !== ids.length) throw new AppError('That package unit is not in Units of Measure. Pick it again from the list.', 400, 'NO_SUCH_UNIT')
}

/**
 * Lot Configuration, checked when a receipt is handed over for QC (5 Dec
 * 2026), from the form or from the list: every line that received something
 * says what it came packed in and what each package holds, and the packages
 * add up to exactly what was received. A draft may be saved half done.
 */
async function assertLotsComplete(
  tx: Prisma.TransactionClient,
  lines: Array<{ itemId: string; receivedQty: unknown; packUomId?: string | null; rolls?: Array<{ meters?: unknown }> | null }>,
) {
  const open = lines.filter((l) => Number(l.receivedQty) > 0)
  if (!open.length) return
  const items = await tx.item.findMany({ where: { id: { in: open.map((l) => l.itemId) } }, select: { id: true, name: true, uom: { select: { symbol: true } } } })
  const itemOf = new Map(items.map((i) => [i.id, i]))
  for (const l of open) {
    const item = itemOf.get(l.itemId)
    const name = item?.name ?? 'An item'
    const unit = item?.uom?.symbol ?? ''
    const rolls = l.rolls ?? []
    const say = (m: string) => new AppError(`${name}: ${m} Fill in its Lot Configuration before handing it over for QC.`, 400, 'LOT_INCOMPLETE')
    if (!l.packUomId) throw say('say what it came packed in (rolls, boxes, packets).')
    if (!rolls.length) throw say('say how many packages came and what each holds.')
    if (rolls.some((r) => r.meters == null || !(Number(r.meters) > 0))) throw say('every package needs what it holds.')
    const total = round3(rolls.reduce((s, r) => s + Number(r.meters), 0))
    const received = Number(l.receivedQty)
    if (Math.abs(total - received) > 0.0005) {
      throw say(`the packages hold ${total} ${unit}, but ${received} ${unit} was received. Make the two agree.`.replace(/ {2,}/g, ' '))
    }
  }
}

/** Receiving records what came; what QC rejects is QC's to say, so a receiving save carries no rejects. */
function asReceived<T extends { lines: Array<{ rejectedQty?: number; rejectReason?: string | null }> }>(data: T): T {
  return { ...data, lines: data.lines.map((l) => ({ ...l, rejectedQty: 0, rejectReason: null })) }
}

/**
 * Whose material it is, where it went and what it is for: checked when a
 * receipt is saved, and again when it is posted — a customer switched off or
 * an order closed in between stops it reaching the books.
 */
async function checkCustomerGrnParties(
  tx: Prisma.TransactionClient,
  data: { customerId: string; warehouseId: string; soId?: string | null },
) {
  const [customer, warehouse] = await Promise.all([
    tx.customer.findUnique({ where: { id: data.customerId }, select: { id: true, name: true, isActive: true } }),
    tx.warehouse.findUnique({ where: { id: data.warehouseId }, select: { id: true, name: true, isActive: true } }),
  ])
  if (!customer) throw new AppError('That customer does not exist', 404, 'NOT_FOUND')
  if (!customer.isActive) throw new AppError(`${customer.name} is switched off. Reactivate them in Masters first.`, 400, 'INACTIVE')
  if (!warehouse) throw new AppError('That store does not exist', 404, 'NOT_FOUND')
  if (!warehouse.isActive) {
    throw new AppError(
      `${warehouse.name} is no longer in use. Pick another store for these goods.`,
      400,
      'WAREHOUSE_INACTIVE',
    )
  }

  if (data.soId) {
    const so = await tx.salesOrder.findUnique({
      where: { id: data.soId },
      select: { id: true, customerId: true, soNumber: true, isJobWork: true, status: true },
    })
    if (!so) throw new AppError('That sales order does not exist', 404, 'NOT_FOUND')
    if (so.customerId !== data.customerId) {
      throw new AppError(
        `${so.soNumber} belongs to a different customer. Pick the right order, or leave it blank.`,
        400,
        'ORDER_NOT_THEIRS',
      )
    }
    // The customer's material comes in for a job-work order still being made.
    if (!so.isJobWork) {
      throw new AppError(`${so.soNumber} is not a job-work order, so it takes none of the customer's material.`, 400, 'NOT_JOB_WORK')
    }
    if (['COMPLETED', 'CANCELLED'].includes(so.status)) {
      throw new AppError(`${so.soNumber} is ${so.status.toLowerCase()}, so nothing more comes in for it.`, 400, 'ORDER_NOT_OPEN')
    }
  }
  return { customer, warehouse }
}

/**
 * Approves a QC-checked receipt into stock, once.
 *
 * Only a receipt QC has checked is approved: until then the material is on
 * our floor but not in stock, and nothing can draw on it. The row is locked
 * and its status moved from INSPECTED to POSTED in one conditional update: a
 * second "Approve" — a double click, a retry, another approver at the same
 * moment — waits for the first, then finds it posted and books nothing.
 */
async function postCustomerGrn(tx: Prisma.TransactionClient, id: string, userId: string | null, inspectionNotes?: string | null) {
  await lockRow(tx, 'customerGrn', id)
  const grn = await tx.customerGRN.findUnique({ where: { id }, include: { lines: true } })
  if (!grn) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  if (grn.status === 'POSTED') {
    throw new AppError(`${grn.grnNumber} is already in stock${grn.postedAt ? ` (approved ${grn.postedAt.toLocaleDateString('en-IN')})` : ''}. Nothing was posted again.`, 409, 'ALREADY_POSTED')
  }
  if (grn.status === 'CANCELLED') throw new AppError(`${grn.grnNumber} was cancelled, so it cannot be approved.`, 409, 'CANCELLED')
  if (grn.status !== 'INSPECTED') {
    throw new AppError(
      grn.status === 'DRAFT'
        ? `${grn.grnNumber} is still being received. Hand it over for QC; it is approved into stock after QC has checked it.`
        : `QC has not checked ${grn.grnNumber} yet. It goes into stock only after QC has said what passed and what is rejected.`,
      409,
      'QC_FIRST',
    )
  }
  if (!grn.lines.some((l) => Number(l.receivedQty) > 0)) throw new AppError(`Nothing was received on ${grn.grnNumber}. Enter what arrived first.`, 400, 'NOTHING_RECEIVED')
  const noReason = grn.lines.find((l) => Number(l.rejectedQty) > 0 && !l.rejectReason?.trim())
  if (noReason) throw new AppError(`Say why the rejected material on ${grn.grnNumber} was rejected before approving it: send it back to QC for the reason.`, 400, 'REJECT_REASON')
  const { customer } = await checkCustomerGrnParties(tx, grn)

  const now = new Date()
  const moved = await tx.customerGRN.updateMany({
    where: { id, status: 'INSPECTED' },
    data: {
      status: 'POSTED',
      postedAt: now,
      postedById: userId,
      ...(inspectionNotes?.trim() ? { inspectionNotes: [grn.inspectionNotes, `Approval: ${inspectionNotes.trim()}`].filter(Boolean).join('\n') } : {}),
    },
  })
  if (moved.count !== 1) throw new AppError(`${grn.grnNumber} is already on the books. Nothing was posted again.`, 409, 'ALREADY_POSTED')
  await postGrnStock(tx, grn, customer.name, true)
  return grn
}

/** What a receipt's figures say, for the message after saving or posting it. */
function customerGrnMessage(grn: { grnNumber: string; status: string; customer: { name: string }; warehouse: { name: string }; lines: Array<{ receivedQty: unknown; challanQty: unknown; rejectedQty: unknown }> }, stickers: number) {
  if (grn.status === 'DRAFT') return `${grn.grnNumber} saved as a draft. Nothing is in stock until QC has checked it and it is approved.`
  if (grn.status === 'SUBMITTED') return `${grn.grnNumber} handed over for QC. The material stays on hold — not in stock — until QC has checked it and an approver approves it.`
  const rejected = grn.lines.filter((l) => Number(l.rejectedQty) > 0).length
  if (grn.status === 'INSPECTED') {
    return `QC recorded on ${grn.grnNumber}${rejected ? `: ${rejected} ${rejected === 1 ? 'line has' : 'lines have'} rejected material` : ': everything passed'}. It waits for stock approval; nothing is in stock yet.`
  }
  const short = grn.lines.reduce((n: number, l) => n + (Number(l.receivedQty) !== Number(l.challanQty) ? 1 : 0), 0)
  return [
    short
      ? `${grn.grnNumber} approved into stock. ${short} ${short === 1 ? 'line does' : 'lines do'} not match their challan — worth telling ${grn.customer.name}.`
      : `${grn.grnNumber} approved into stock. ${grn.customer.name}'s material is in ${grn.warehouse.name}.`,
    rejected
      ? `${rejected} ${rejected === 1 ? 'line has' : 'lines have'} rejected material: it is held apart and cannot be issued until it is released or sent back.`
      : '',
    stickersNote(stickers).trim(),
  ]
    .filter(Boolean)
    .join(' ')
}

/** Approving into stock needs an approver; anyone who may receive may keep a draft or hand one over. */
function assertMayPost(req: AuthRequest) {
  if (!userCan(req.user, MODULE, 'approve')) {
    throw new AppError('Approving puts the receipt into stock, which needs an approver.', 403, 'NEEDS_APPROVER')
  }
}

/** Receiving never puts material into stock: QC checks it first, then an approver approves it. */
function assertNotPostedOnReceipt(action: string) {
  if (action === 'POST') {
    throw new AppError('A receipt goes into stock only after QC has checked it and an approver has approved it. Hand it over for QC.', 400, 'QC_FIRST')
  }
}

router.post('/customer-grn', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createCustomerGrnSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, customerGrnQtys(data))
  const action = data.action ?? 'SUBMIT'
  assertNotPostedOnReceipt(action)
  const status = action === 'DRAFT' ? 'DRAFT' : 'SUBMITTED'
  const grn = await prisma.$transaction((tx) => createCustomerGrn(tx, asReceived(data), req.user?.id ?? null, status))

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'CustomerGRN',
    entityId: grn.id,
    after: grn,
  })

  res.status(201).json({ success: true, message: customerGrnMessage(grn, 0), data: grn, made: { count: 0, ids: [], sourceRef: null } })
})

/**
 * Changing what was received on a receipt QC has not checked yet, inside the
 * caller's transaction: the edit route's, and the preview's (16 Dec 2026,
 * moved here unchanged so both run the same save).
 */
async function editCustomerGrn(tx: Prisma.TransactionClient, id: string, data: z.infer<typeof createCustomerGrnSchema>, action: string, user: AuthRequest['user']) {
  const userId = user?.id ?? null
  await lockRow(tx, 'customerGrn', id)
  const was = await tx.customerGRN.findUnique({
    where: { id },
    select: { id: true, grnNumber: true, status: true, receivedById: true, transporterId: true, receiptDate: true, lotNo: true, lotSeq: true },
  })
  if (!was) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  if (was.status !== 'DRAFT' && was.status !== 'SUBMITTED') {
    throw new AppError(
      was.status === 'POSTED'
        ? `${was.grnNumber} is in stock, so it is not edited. Use "Cancel & correct" to replace it with a corrected copy.`
        : was.status === 'INSPECTED'
          ? `QC has already checked ${was.grnNumber}. Send it back to receiving first if the count is wrong.`
          : `${was.grnNumber} was cancelled, so it cannot be changed.`,
      409,
      'NOT_EDITABLE',
    )
  }
  if (was.status === 'SUBMITTED' && was.receivedById !== userId && !userCan(user, MODULE, 'approve')) {
    throw new AppError(`${was.grnNumber} is waiting for QC; only whoever entered it, or an approver, can change what was received now.`, 403, 'NOT_YOURS')
  }
  await checkCustomerGrnParties(tx, data)
  await checkRollBarcodes(tx, data, was.id)
  await checkPackUnits(tx, data.lines)
  const header = customerGrnHeader(await withTransporterName(tx, data, was.transporterId))
  await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))
  // Handed over now, or already waiting for QC: its Lot Configuration is complete and adds up.
  if (was.status === 'SUBMITTED' || action === 'SUBMIT') await assertLotsComplete(tx, data.lines)
  // Its lots stay with their items, and their rolls keep their keys.
  const keep = await keptLotsOf(tx, was.id)
  const { lines: lotted, receipt: lot } = await withLots(tx, data.lines, {
    customerId: data.customerId,
    when: data.receiptDate ?? was.receiptDate,
    userId,
    keep,
    receipt: { lotNo: was.lotNo, lotSeq: was.lotSeq },
  })
  // Read before the old rows go: each roll's note comes back on its key.
  const notes = await rollNotesOf(tx, was.id)
  await tx.customerGRNLine.deleteMany({ where: { grnId: was.id } })
  await tx.customerGRN.update({
    where: { id: was.id },
    data: {
      ...header,
      ...(data.receiptDate ? { receiptDate: data.receiptDate } : {}),
      ...(action === 'SUBMIT' && was.status === 'DRAFT' ? { status: 'SUBMITTED', submittedAt: new Date(), submittedById: userId } : {}),
      lotNo: lot.lotNo,
      lotSeq: lot.lotSeq,
      lines: { create: lotted.map((l) => customerGrnLine(l, notes)) },
    },
  })
  await lotsCameIn(tx, lotted, was.id)
  // An item taken off takes its lot with it.
  await dropLooseLots(tx, [...keep.values()].map((l) => l.id))
  return tx.customerGRN.findUniqueOrThrow({ where: { id: was.id }, include: customerGrnInclude })
}

/**
 * Changing what was received on a receipt QC has not checked yet: a draft by
 * whoever entered it, one waiting for QC by them or by someone who can
 * approve. With `action` SUBMIT it is handed over for QC in the same step.
 * Once QC has checked it, it is sent back before it is changed; once in
 * stock, it is never edited — it is cancelled and a corrected copy entered.
 */
router.patch('/customer-grn/:id', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = asReceived(createCustomerGrnSchema.parse(req.body))
  await assertQtyFitsUnits(prisma, customerGrnQtys(data))
  const action = data.action ?? 'DRAFT'
  assertNotPostedOnReceipt(action)

  const before = await prisma.customerGRN.findUnique({ where: { id: req.params.id }, include: { lines: true } })
  const grn = await prisma.$transaction((tx) => editCustomerGrn(tx, req.params.id, data, action, req.user))

  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CustomerGRN', entityId: grn.id, before, after: grn })
  res.json({ success: true, message: customerGrnMessage(grn, 0), data: grn, made: { count: 0, ids: [], sourceRef: null } })
})

/** Handing a draft over to QC. */
router.post('/customer-grn/:id/submit', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const grn = await prisma.$transaction(async (tx) => {
    await lockRow(tx, 'customerGrn', req.params.id)
    const was = await tx.customerGRN.findUnique({ where: { id: req.params.id }, include: { lines: { include: { rolls: { select: { meters: true } } } } } })
    if (!was) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
    if (was.status !== 'DRAFT') throw new AppError(`${was.grnNumber} is ${CGRN_STATUS_LABEL[was.status]?.toLowerCase() ?? was.status}, not a draft.`, 409, 'NOT_DRAFT')
    if (!was.lines.some((l) => Number(l.receivedQty) > 0)) throw new AppError('Enter what arrived on at least one line first.', 400, 'NOTHING_RECEIVED')
    // A draft saved half counted is finished in the form before it goes to QC.
    await assertLotsComplete(tx, was.lines)
    return tx.customerGRN.update({
      where: { id: was.id },
      data: { status: 'SUBMITTED', submittedAt: new Date(), submittedById: req.user?.id ?? null },
      include: customerGrnInclude,
    })
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CustomerGRN', entityId: grn.id, after: { status: grn.status } })
  res.json({ success: true, message: customerGrnMessage(grn, 0), data: grn })
})

/**
 * QC on a received receipt: for every line, how much is rejected and why —
 * the rest passes — and what QC found. It then waits for stock approval; an
 * approver may approve it in the same step. Done again while it waits, the
 * new check replaces the last. Nothing reaches the books here. Whoever
 * received it does not check it, unless they are an approver.
 */
router.post('/customer-grn/:id/inspect', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = inspectCustomerGrnSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'customerGrnLine', data.lines.map((l) => ({ lineId: l.lineId, qty: l.rejectedQty, what: 'Rejected' })))
  if (data.approve) assertMayPost(req)
  const userId = req.user?.id ?? null
  const before = await prisma.customerGRN.findUnique({ where: { id: req.params.id }, include: { lines: true } })
  const grn = await prisma.$transaction(async (tx) => {
    await lockRow(tx, 'customerGrn', req.params.id)
    const was = await tx.customerGRN.findUnique({ where: { id: req.params.id }, include: { lines: { include: { item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } } } } })
    if (!was) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
    if (was.status !== 'SUBMITTED' && was.status !== 'INSPECTED') {
      throw new AppError(
        was.status === 'DRAFT'
          ? `${was.grnNumber} is still being received. It comes to QC once it is handed over.`
          : was.status === 'POSTED'
            ? `${was.grnNumber} is already approved into stock. What is held there is released or sent back from the receipt.`
            : `${was.grnNumber} was cancelled.`,
        409,
        'NOT_FOR_QC',
      )
    }
    // A second pair of eyes: QC is someone other than whoever received it,
    // unless that person is an approver, who may check their own count.
    if (was.receivedById === userId && !userCan(req.user, MODULE, 'approve')) {
      throw new AppError(`You received ${was.grnNumber}, so someone else does its QC.`, 403, 'QC_NOT_RECEIVER')
    }
    const missing = was.lines.filter((l) => !data.lines.some((d) => d.lineId === l.id))
    if (missing.length) throw new AppError(`QC every line: ${missing.map((l) => nameWithShade(l.item)).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not checked.`, 400, 'QC_EVERY_LINE')
    for (const d of data.lines) {
      const line = was.lines.find((l) => l.id === d.lineId)
      if (!line) throw new AppError(`That line is not on ${was.grnNumber}.`, 400, 'WRONG_LINE')
      if (d.rejectedQty > Number(line.receivedQty) + 1e-9) {
        throw new AppError(`Only ${Number(line.receivedQty)} ${line.item.uom?.symbol ?? ''} of ${nameWithShade(line.item)} arrived, so ${d.rejectedQty} cannot be rejected.`.replace(/\s+/g, ' '), 400, 'OVER_REJECTED')
      }
      await tx.customerGRNLine.update({
        where: { id: line.id },
        data: { rejectedQty: d.rejectedQty, rejectReason: d.rejectedQty > 0 ? d.rejectReason?.trim() || null : null },
      })
    }
    await tx.customerGRN.update({
      where: { id: was.id },
      data: { status: 'INSPECTED', inspectedAt: new Date(), inspectedById: userId, inspectionNotes: data.inspectionNotes?.trim() || null },
    })
    if (data.approve) await postCustomerGrn(tx, was.id, userId)
    return tx.customerGRN.findUniqueOrThrow({ where: { id: was.id }, include: customerGrnInclude })
  })
  const made = grn.status === 'POSTED' ? await autoStickers({ sourceType: 'CUSTOMER_GRN', sourceId: grn.id }, userId) : { count: 0, ids: [], sourceRef: null }
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CustomerGRN', entityId: grn.id, before, after: { ...grn, qc: data.lines } })
  if (grn.status === 'POSTED') await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'CustomerGRN', entityId: grn.id, after: grn })
  res.json({ success: true, message: customerGrnMessage(grn, made.count), data: grn, made })
})

/** An approver approving a QC-checked receipt into stock: the stock and its stickers are made, once. */
router.post('/customer-grn/:id/post', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { inspectionNotes } = postCustomerGrnSchema.parse(req.body ?? {})
  const grn = await prisma.$transaction(async (tx) => {
    await postCustomerGrn(tx, req.params.id, req.user?.id ?? null, inspectionNotes)
    return tx.customerGRN.findUniqueOrThrow({ where: { id: req.params.id }, include: customerGrnInclude })
  })
  const made = await autoStickers({ sourceType: 'CUSTOMER_GRN', sourceId: grn.id }, req.user?.id ?? null)
  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'CustomerGRN', entityId: grn.id, after: grn })
  res.json({ success: true, message: customerGrnMessage(grn, made.count), data: grn, made })
})

/**
 * An approver approving several receipts into stock at once — a sheet's
 * worth, or every receipt waiting. Each is approved on its own, exactly as
 * one at a time: one that cannot be (its order closed, its customer switched
 * off, already approved) is reported and the rest still go in.
 */
router.post('/customer-grn/post-many', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { ids } = postManyCustomerGrnSchema.parse(req.body ?? {})
  const userId = req.user?.id ?? null
  const numbers = new Map(
    (await prisma.customerGRN.findMany({ where: { id: { in: ids } }, select: { id: true, grnNumber: true } })).map((g) => [g.id, g.grnNumber]),
  )
  const approved: Array<{ id: string; grnNumber: string; stickers: number }> = []
  const refused: Array<{ id: string; grnNumber: string; message: string }> = []
  for (const id of [...new Set(ids)]) {
    try {
      const grn = await prisma.$transaction(async (tx) => {
        await postCustomerGrn(tx, id, userId)
        return tx.customerGRN.findUniqueOrThrow({ where: { id }, include: customerGrnInclude })
      })
      const made = await autoStickers({ sourceType: 'CUSTOMER_GRN', sourceId: grn.id }, userId)
      await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'CustomerGRN', entityId: grn.id, after: grn })
      approved.push({ id, grnNumber: grn.grnNumber, stickers: made.count })
    } catch (err) {
      if (!(err instanceof AppError)) throw err
      refused.push({ id, grnNumber: numbers.get(id) ?? 'A receipt', message: err.message })
    }
  }
  const stickers = approved.reduce((n, a) => n + a.stickers, 0)
  res.json({
    success: true,
    message: [
      approved.length ? `${approved.length} ${approved.length === 1 ? 'receipt' : 'receipts'} approved into stock.` : 'Nothing was approved.',
      stickers ? `${stickers} ${stickers === 1 ? 'sticker is' : 'stickers are'} on Ready to print.` : '',
      refused.length ? `${refused.length} could not be: ${refused.map((r) => r.grnNumber).join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' '),
    data: { approved, refused },
  })
})

/**
 * Handing a receipt back a step. QC sends one waiting for it back to
 * receiving, to be counted again; an approver sends one waiting for approval
 * back to QC — or, with `to: RECEIVING`, to receiving. Going back clears the
 * QC it had; the audit trail keeps it.
 */
router.post('/customer-grn/:id/send-back', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason, to } = sendBackCustomerGrnSchema.parse(req.body ?? {})
  const grn = await prisma.$transaction(async (tx) => {
    await lockRow(tx, 'customerGrn', req.params.id)
    const was = await tx.customerGRN.findUnique({ where: { id: req.params.id }, select: { id: true, grnNumber: true, status: true } })
    if (!was) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
    if (was.status !== 'SUBMITTED' && was.status !== 'INSPECTED') {
      throw new AppError(`${was.grnNumber} is not waiting for QC or approval, so there is nothing to send back.`, 409, 'NOT_WAITING')
    }
    if (was.status === 'INSPECTED' && !userCan(req.user, MODULE, 'approve')) {
      throw new AppError(`${was.grnNumber} is waiting for stock approval; only an approver sends it back from there.`, 403, 'NEEDS_APPROVER')
    }
    const back = was.status === 'SUBMITTED' || to === 'RECEIVING' ? 'DRAFT' : 'SUBMITTED'
    return tx.customerGRN.update({
      where: { id: was.id },
      data: { status: back, inspectedAt: null, inspectedById: null, inspectionNotes: `Sent back to ${back === 'DRAFT' ? 'receiving' : 'QC'}: ${reason}` },
      include: customerGrnInclude,
    })
  })
  await writeAuditLog(req, { module: MODULE, action: 'REJECT', entityType: 'CustomerGRN', entityId: grn.id, after: { status: grn.status, reason } })
  res.json({
    success: true,
    message: grn.status === 'DRAFT' ? `${grn.grnNumber} sent back to receiving to be counted again: ${reason}` : `${grn.grnNumber} sent back to QC to be checked again: ${reason}`,
    data: grn,
  })
})

router.get('/customer-grn', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))

  const where: Record<string, unknown> = {}
  if (str(req.query.customerId)) where.customerId = str(req.query.customerId)
  if (str(req.query.warehouseId)) where.warehouseId = str(req.query.warehouseId)
  if (str(req.query.status)) where.status = { in: str(req.query.status)!.split(',') }
  if (str(req.query.q)) {
    where.OR = [
      { grnNumber: { contains: str(req.query.q), mode: 'insensitive' } },
      { challanNumber: { contains: str(req.query.q), mode: 'insensitive' } },
      { customer: { name: { contains: str(req.query.q), mode: 'insensitive' } } },
    ]
  }

  const [rows, total] = await Promise.all([
    prisma.customerGRN.findMany({
      where,
      include: customerGrnInclude,
      orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.customerGRN.count({ where }),
  ])

  res.json({
    success: true,
    data: rows,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/*
 * Every line of every receipt, one row each, with the receipt's own details
 * and what the item is — for the screen's table, filters, figures and export,
 * which all work on the same rows. Alongside, what of each customer's is still
 * in our stores now, from the ledger. Ahead of /customer-grn/:id.
 */
router.get('/customer-grn/lines', requirePermission(MODULE, 'view'), async (_req, res) => {
  const [receipts, held, onHold, rejectedBack] = await Promise.all([
    prisma.customerGRN.findMany({
      orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
      take: 2000,
      include: {
        customer: { select: { id: true, name: true } },
        so: { select: { id: true, soNumber: true } },
        warehouse: { select: { id: true, name: true } },
        receivedBy: { select: { id: true, name: true } },
        inspectedBy: { select: { id: true, name: true } },
        postedBy: { select: { id: true, name: true } },
        lines: {
          include: {
            item: {
              select: {
                id: true, code: true, name: true, type: true, ...ITEM_SHADE, uom: { select: { symbol: true } },
                category: { select: { id: true, name: true, parent: { select: { id: true, name: true } } } },
                department: { select: { id: true, name: true } },
              },
            },
            lot: { select: { lotNumber: true } },
            // How many packages it came in, and what: the list's "5 Rolls" (10 Dec 2026).
            packUom: { select: { name: true } },
            _count: { select: { rolls: true } },
          },
        },
      },
    }),
    onHand(prisma, { ownership: 'CUSTOMER_OWNED' }),
    // Of what each customer has with us, how much is held (rejected, not usable).
    prisma.stockLedger.groupBy({
      by: ['itemId', 'warehouseId', 'ownerCustomerId'],
      where: { ownership: 'CUSTOMER_OWNED', grade: HELD },
      _sum: { inQty: true, outQty: true },
    }),
    prisma.customerMaterialReturnLine.findMany({
      where: { return: { reason: 'REJECTED', cancelledAt: null, grnId: { not: null } } },
      select: { itemId: true, qty: true, return: { select: { grnId: true } } },
    }),
  ])
  const holdKey = (itemId: string, warehouseId: string, customerId: string | null) => `${itemId}|${warehouseId}|${customerId ?? ''}`
  const holdOf = new Map(onHold.map((h) => [holdKey(h.itemId, h.warehouseId, h.ownerCustomerId), Number(h._sum.inQty ?? 0) - Number(h._sum.outQty ?? 0)]))
  const backOf = new Map<string, number>()
  for (const b of rejectedBack) backOf.set(`${b.return.grnId}|${b.itemId}`, (backOf.get(`${b.return.grnId}|${b.itemId}`) ?? 0) + Number(b.qty))

  type ItemAbout = {
    type: string
    category: { id: string; name: string; parent: { id: string; name: string } | null }
    department: { id: string; name: string } | null
  }
  const about = (it: ItemAbout) => ({
    itemType: it.type,
    mainCategoryId: it.category.parent?.id ?? it.category.id,
    mainCategoryName: it.category.parent?.name ?? it.category.name,
    subCategoryId: it.category.parent ? it.category.id : null,
    subCategoryName: it.category.parent ? it.category.name : null,
    departmentId: it.department?.id ?? null,
    departmentName: it.department?.name ?? null,
  })

  const data = receipts.flatMap((r) =>
    r.lines.map((l) => ({
      id: l.id,
      receiptId: r.id,
      grnNumber: r.grnNumber,
      receiptDate: r.receiptDate,
      challanNumber: r.challanNumber,
      challanDate: r.challanDate,
      gateEntryNumber: r.gateEntryNumber,
      gateEntryDate: r.gateEntryDate,
      billNumber: r.billNumber,
      billDate: r.billDate,
      vehicleNo: r.vehicleNo,
      transporter: r.transporter,
      notes: r.notes,
      cancelledAt: r.cancelledAt,
      cancelReason: r.cancelReason,
      status: r.status,
      statusLabel: CGRN_STATUS_LABEL[r.status] ?? r.status,
      inspectedAt: r.inspectedAt,
      inspectedByName: r.inspectedBy?.name ?? null,
      postedAt: r.postedAt,
      postedByName: r.postedBy?.name ?? null,
      inspectionNotes: r.inspectionNotes,
      receivedById: r.receivedById,
      correctionOfId: r.correctionOfId,
      customerId: r.customer.id,
      customerName: r.customer.name,
      soNumber: r.so?.soNumber ?? null,
      warehouseId: r.warehouse.id,
      warehouseName: r.warehouse.name,
      receivedByName: r.receivedBy?.name ?? null,
      lineCount: r.lines.length,
      itemId: l.item.id,
      itemCode: l.item.code,
      itemName: l.item.name,
      ...shadeOf(l.item),
      uom: l.item.uom?.symbol ?? '',
      ...about(l.item),
      challanQty: Number(l.challanQty),
      receivedQty: Number(l.receivedQty),
      rejectedQty: Number(l.rejectedQty),
      rejectReason: l.rejectReason,
      releasedQty: Number(l.releasedQty),
      // Still held on this line: rejected, less released, less sent back as rejected.
      heldQty:
        r.status === 'POSTED'
          ? Math.max(0, Math.round((Number(l.rejectedQty) - Number(l.releasedQty) - (backOf.get(`${r.id}|${l.item.id}`) ?? 0)) * 1000) / 1000)
          : 0,
      batchNumber: l.batchNumber,
      markings: l.markings,
      /** The receipt's lot and this material's lot under it (5 Dec 2026). */
      receiptLotNo: r.lotNo,
      lotNumber: l.lot?.lotNumber ?? null,
      packageCount: l._count.rolls,
      packUnit: l.packUom?.name ?? null,
    })),
  )

  const heldIds = [...new Set(held.map((h) => h.itemId))]
  const heldItems = await prisma.item.findMany({
    where: { id: { in: heldIds } },
    select: {
      id: true, type: true,
      category: { select: { id: true, name: true, parent: { select: { id: true, name: true } } } },
      department: { select: { id: true, name: true } },
    },
  })
  const heldAbout = new Map(heldItems.map((i) => [i.id, about(i)]))

  res.json({
    success: true,
    data,
    held: held.map((h) => ({
      itemId: h.itemId,
      itemCode: h.itemCode,
      itemName: h.itemName,
      ...shadeOf(h),
      uom: h.uom,
      warehouseId: h.warehouseId,
      warehouseName: h.warehouseName,
      customerId: h.ownerCustomerId,
      customerName: h.ownerName,
      qty: h.qty,
      /** Of `qty`, what is held (rejected at receipt): on the rack, not usable. */
      onHold: Math.round((holdOf.get(holdKey(h.itemId, h.warehouseId, h.ownerCustomerId)) ?? 0) * 1000) / 1000,
      lastMovedAt: h.lastMovedAt,
      ...heldAbout.get(h.itemId),
    })),
  })
})

// ── Customer receipts from a spreadsheet ────────────────────────────────────

router.get('/customer-grn/import-template', requirePermission(MODULE, 'create'), async (req, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await customerMaterialImport.buildTemplate(withCurrent)
  const name = withCurrent ? 'customer-material-with-receipts.xlsx' : 'customer-material-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/customer-grn/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = customerMaterialImport.importBody.parse(req.body)
  const rows = await customerMaterialImport.readSheet(Buffer.from(file, 'base64'), fileName)
  const { plans, receipts } = await customerMaterialImport.planImport(rows)
  const summary = {
    rows: plans.length,
    receipts: receipts.length,
    lines: receipts.reduce((n, r) => n + (r.lines as unknown[]).length, 0),
    skipped: plans.filter((p) => p.skipped).length,
    problems: plans.filter((p) => p.problems.length > 0).length,
  }
  if (!confirm) return res.json({ success: true, data: { summary, rows: plans } })
  if (summary.problems) {
    throw new AppError('Some rows have problems. Fix them in the sheet and try again; nothing was imported.', 400, 'IMPORT_PROBLEMS')
  }
  // A sheet skips QC but not approval: its receipts wait for stock approval,
  // and nothing is in stock until an approver approves them, together or one
  // by one. So anyone who may receive may import.
  const note = `Imported from ${fileName}: no QC; waits for stock approval.`

  // All or nothing: one bad receipt and none of them are saved.
  const created = await prisma.$transaction(
    async (tx) => {
      const out: Array<{ id: string; code: string; name: string }> = []
      for (const r of receipts) {
        const grn = await createCustomerGrn(tx, createCustomerGrnSchema.parse({ ...r, inspectionNotes: note }), req.user?.id ?? null, 'INSPECTED')
        out.push({ id: grn.id, code: grn.grnNumber, name: `${grn.customer.name} · ${grn.lines.length} ${grn.lines.length === 1 ? 'item' : 'items'}` })
      }
      return out
    },
    { timeout: 120000, maxWait: 20000 },
  )

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'CustomerGRNImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { fileName, created },
  })
  res.status(201).json({
    success: true,
    message: created.length
      ? `Imported ${created.length} ${created.length === 1 ? 'receipt' : 'receipts'}. ${created.length === 1 ? 'It waits' : 'They wait'} for stock approval: nothing is in stock until an approver approves ${created.length === 1 ? 'it' : 'them'}.`
      : 'Nothing to import: every receipt in the sheet is already in the system.',
    data: { summary, created },
  })
})

/*
 * GET /customer-grn/next-numbers?date= — the receipt number and the lot a new
 * Job Work In would be given, for the window to show them (and its materials'
 * lots and keys) before saving, as the PO form shows its PO No (owner, 2 Jan
 * 2027). Read only, like /job-work/next-number: both are still given on save,
 * so a receipt saved in between takes them and this one the next. Ahead of
 * /customer-grn/:id.
 */
router.get('/customer-grn/next-numbers', requirePermission(MODULE, 'view'), async (req, res) => {
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? new Date(req.query.date) : new Date()
  const [grnNumber, lotNo] = await Promise.all([peekDocumentNumber(prisma, 'CGRN', date), peekDocumentNumber(prisma, 'JWLOT', date)])
  res.json({ success: true, data: { grnNumber, lotNo } })
})

router.get('/customer-grn/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const row = await prisma.customerGRN.findUnique({
    where: { id: req.params.id },
    include: customerGrnInclude,
  })
  if (!row) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  const [held, packages] = await Promise.all([
    row.status === 'POSTED' ? heldByLine(prisma, row.id) : Promise.resolve(new Map<string, { rejected: number; released: number; returned: number; held: number }>()),
    // Its own stickers and every piece split from them: they keep its id.
    prisma.stockPackage.findMany({
      where: { sourceId: row.id, sourceType: { in: ['CUSTOMER_GRN', 'SPLIT'] } },
      select: { id: true, code: true, itemId: true, packType: true, qty: true, initialQty: true, grade: true, status: true, lotNo: true, rack: true, printCount: true, parentId: true },
      orderBy: { createdAt: 'asc' },
    }),
  ])
  res.json({
    success: true,
    data: {
      ...row,
      statusLabel: CGRN_STATUS_LABEL[row.status] ?? row.status,
      lines: row.lines.map((l) => ({ ...l, hold: held.get(l.id) ?? null })),
      packages,
    },
  })
})

/** Roll details for Job Work In (18 Dec 2026): the receipt's rolls, item by item, with each roll's note. */
router.get('/customer-grn/:id/rolls', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await customerRollsOf(req.params.id)
  res.json({ success: true, data: { ...data, statusLabel: CGRN_STATUS_LABEL[data.status] ?? data.status } })
})

/** The notes on the receipt's rolls, changed at any time; each roll's sticker takes its note. */
router.patch('/customer-grn/:id/rolls', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = rollDetailsSchema.parse(req.body)
  const result = await prisma.$transaction((tx) => saveCustomerRollDetails(tx, req.params.id, data.rolls))
  if (result.changed.length) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'CustomerGRNRoll',
      entityId: req.params.id,
      // Each roll by its id and key too: two items on one receipt both have a roll 2.
      before: { grnNumber: result.grnNumber, rolls: result.changed.map((c) => ({ id: c.id, rollKey: c.rollKey, rollNo: c.rollNo, ...c.before })) },
      after: { grnNumber: result.grnNumber, rolls: result.changed.map((c) => ({ id: c.id, rollKey: c.rollKey, rollNo: c.rollNo, ...c.after })) },
    })
  }
  const n = result.changed.length
  res.json({
    success: true,
    message: n ? `${result.grnNumber}: ${n === 1 ? '1 roll' : `${n} rolls`} saved.` : 'Nothing changed.',
    data: { changed: n },
  })
})

/**
 * The receipt as a printed acknowledgement for the customer's driver and the
 * file: their challan beside what we counted, accepted and held, why, who
 * received and who approved it, and the sticker numbers on the rolls.
 */
router.get('/customer-grn/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await customerGrnPrintData(prisma, req.params.id)
  if (!data) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data })
})

/**
 * What a receipt prints, read through `db`: the print page's, and the
 * preview's inside the transaction its save runs in. Null when there is none.
 */
async function customerGrnPrintData(db: Prisma.TransactionClient | typeof prisma, id: string) {
  const doc = await db.customerGRN.findUnique({
    where: { id },
    include: {
      ...customerGrnInclude,
      customer: {
        select: {
          id: true, name: true, code: true, gstin: true, phone: true,
          billingAddress: true, billingCity: true, billingState: true, billingStateCode: true, billingPincode: true,
        },
      },
      warehouse: { select: { id: true, name: true, address: true } },
    },
  })
  if (!doc) return null
  const [header, packages] = await Promise.all([
    getPrintHeader('CGRN'),
    db.stockPackage.findMany({
      where: { sourceId: doc.id, sourceType: { in: ['CUSTOMER_GRN', 'SPLIT'] }, status: { not: 'VOID' } },
      select: { code: true, itemId: true, qty: true, initialQty: true, grade: true, status: true },
      orderBy: { createdAt: 'asc' },
    }),
  ])
  return { ...header, doc: { ...doc, statusLabel: CGRN_STATUS_LABEL[doc.status] ?? doc.status, packages } }
}

/**
 * POST /api/inventory/customer-grn/preview — the receipt as it will print,
 * before it is saved (16 Dec 2026, preview before save): the form's own save —
 * a new receipt, or the draft being changed (`id`) — runs and is rolled back
 * (lib/dryRun), so nothing is kept: no receipt, no lot, no number. What the
 * save would refuse is refused here, before the preview. Every number the save
 * would take — the receipt's, its lot's, a new item's lot — reads "Assigned on
 * save"; an edited receipt keeps its own and its lots'.
 */
router.post('/customer-grn/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  // `id`: the draft being changed; the rest is the save's own body.
  const { id: draft, ...body } = (req.body ?? {}) as Record<string, unknown>
  const id = typeof draft === 'string' && draft ? draft : undefined
  const data = asReceived(createCustomerGrnSchema.parse(body))
  await assertQtyFitsUnits(prisma, customerGrnQtys(data))
  const action = data.action ?? (id ? 'DRAFT' : 'SUBMIT')
  assertNotPostedOnReceipt(action)
  const had = id
    ? await prisma.customerGRN.findUnique({ where: { id }, select: { grnNumber: true, lotNo: true, lines: { select: { lot: { select: { lotNumber: true } } } } } })
    : null
  const kept = new Set([had?.grnNumber, had?.lotNo, ...(had?.lines ?? []).map((l) => l.lot?.lotNumber)].filter((n): n is string => !!n))
  const sheet = await dryRun(async (tx) => {
    const grn = id
      ? await editCustomerGrn(tx, id, data, action, req.user)
      : await createCustomerGrn(tx, data, req.user?.id ?? null, action === 'DRAFT' ? 'DRAFT' : 'SUBMITTED')
    return customerGrnPrintData(tx, grn.id)
  })
  if (!sheet) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  const given = <T extends string | null | undefined>(n: T) => (n && !kept.has(n) ? PREVIEW_NUMBER : n)
  res.json({
    success: true,
    data: {
      ...sheet,
      doc: {
        ...sheet.doc,
        grnNumber: given(sheet.doc.grnNumber),
        lotNo: given(sheet.doc.lotNo),
        lines: sheet.doc.lines.map((l) => (l.lot ? { ...l, lot: { ...l.lot, lotNumber: given(l.lot.lotNumber) } } : l)),
      },
    },
  })
})

/**
 * Sending a customer's material back out again because the receipt was wrong.
 *
 * If any of it has already been issued to the floor the stock service refuses
 * and says how much is actually left, which is the right answer: the cloth is
 * cut, and a tidy document would not put it back together.
 */
/**
 * Takes a receipt back. A draft or a submitted one never reached the books, so
 * it is only marked. A posted one comes off the books — usable and held stock
 * alike, as the ledger has it — unless any of it has gone back to the customer
 * or out to the floor: the cloth is cut, and a tidy document would not put it
 * back together.
 */
async function cancelCustomerGrn(tx: Prisma.TransactionClient, id: string, reason: string, userId: string | null) {
  await lockRow(tx, 'customerGrn', id)
  const before = await tx.customerGRN.findUnique({ where: { id }, include: { lines: true } })
  if (!before) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  if (before.cancelledAt || before.status === 'CANCELLED') {
    throw new AppError(
      `${before.grnNumber} was already cancelled${before.cancelledAt ? ` on ${before.cancelledAt.toLocaleDateString('en-IN')}` : ''}.`,
      400,
      'ALREADY_CANCELLED',
    )
  }

  if (before.status === 'POSTED') {
    // Material already sent back to the customer against it would be taken out a second time.
    const returns = await tx.customerMaterialReturn.findMany({ where: { grnId: before.id, cancelledAt: null }, select: { returnNumber: true } })
    if (returns.length) {
      throw new AppError(
        `${returns.map((r) => r.returnNumber).join(', ')} already sent material from ${before.grnNumber} back to the customer. Cancel ${returns.length === 1 ? 'that return' : 'those returns'} first, or leave the receipt as it is.`,
        409,
        'RETURNED_AGAINST',
      )
    }
    await assertStockUnused(tx, { referenceId: before.id, label: before.grnNumber, suggestion: 'Send what is left back to the customer with a return instead.' })

    // Its stickers come off with it, first, so taking the material out does
    // not take another receipt's stickers down in their place.
    await withdrawStickers(tx, { type: 'CUSTOMER_GRN', id: before.id, ref: before.grnNumber }, `${before.grnNumber} cancelled: ${reason}`, userId)
    await reverseGrnStock(tx, before, reason)
  }

  return tx.customerGRN.update({
    where: { id: before.id },
    data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: userId, cancelReason: reason },
    include: customerGrnInclude,
  })
}

router.patch(
  '/customer-grn/:id/cancel',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { reason } = cancelCustomerGrnSchema.parse(req.body ?? {})
    const wasPosted = (await prisma.customerGRN.findUnique({ where: { id: req.params.id }, select: { status: true } }))?.status === 'POSTED'
    const after = await prisma.$transaction((tx) => cancelCustomerGrn(tx, req.params.id, reason, req.user?.id ?? null), { timeout: 60_000 })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'CustomerGRN',
      entityId: after.id,
      after,
    })

    res.json({
      success: true,
      message: wasPosted ? `${after.grnNumber} cancelled and the material taken back off the books.` : `${after.grnNumber} cancelled. It was never on the books.`,
      data: after,
    })
  },
)

/**
 * Deleting a Job Work In receipt for good (2 Dec 2026): a test, or one made by
 * mistake, that never reached stock. Only such a receipt — draft, with QC,
 * waiting for approval, or cancelled before it was approved — has nothing
 * hanging off it: stock, stickers and packages are made when it is approved.
 * One that reached the books stays on record as cancelled, so the stock
 * history still adds up. Asked here, before anything goes, so the refusal can
 * name what stands in the way; nothing outside the receipt is touched.
 */
async function deletableCustomerGrn(tx: Prisma.TransactionClient, id: string) {
  await lockRow(tx, 'customerGrn', id)
  const grn = await tx.customerGRN.findUnique({
    where: { id },
    include: { lines: { include: { item: { select: { code: true, name: true } } } } },
  })
  if (!grn) throw new AppError('That receipt does not exist. It may have been deleted already.', 404, 'NOT_FOUND')
  const lineIds = grn.lines.map((l) => l.id)
  const [ledger, packages, returns, sentRolls, corrections] = await Promise.all([
    tx.stockLedger.count({ where: { referenceId: grn.id } }),
    tx.stockPackage.count({ where: { sourceId: grn.id } }),
    tx.customerMaterialReturn.findMany({ where: { grnId: grn.id }, select: { returnNumber: true } }),
    tx.jobWorkChallanRoll.count({ where: { OR: [{ customerGrnId: grn.id }, { roll: { lineId: { in: lineIds } } }] } }),
    tx.customerGRN.findMany({ where: { correctionOfId: grn.id }, select: { grnNumber: true } }),
  ])
  if (grn.postedAt || grn.status === 'POSTED' || ledger > 0 || packages > 0) {
    throw new AppError(
      `${grn.grnNumber} was approved into stock${grn.status === 'CANCELLED' ? ' before it was cancelled' : ''}, so it stays on record and cannot be deleted: the stock history has to add up. Only a receipt that never reached stock can be deleted.`,
      409,
      'WAS_IN_STOCK',
    )
  }
  if (returns.length) {
    throw new AppError(
      `${returns.map((r) => r.returnNumber).join(', ')} ${returns.length === 1 ? 'is a return' : 'are returns'} made against ${grn.grnNumber}, so it cannot be deleted.`,
      409,
      'RETURNED_AGAINST',
    )
  }
  if (sentRolls > 0) {
    throw new AppError(`Rolls from ${grn.grnNumber} are on a job work challan, so it cannot be deleted.`, 409, 'ROLLS_SENT')
  }
  if (corrections.length) {
    const names = corrections.map((c) => c.grnNumber).join(', ')
    throw new AppError(
      `${names} ${corrections.length === 1 ? 'was made as its corrected copy' : 'were made as its corrected copies'}. Delete ${corrections.length === 1 ? 'that' : 'those'} first, then ${grn.grnNumber}.`,
      409,
      'HAS_CORRECTION',
    )
  }
  return grn
}

/** The receipt and its rows and rolls (they go with it), and its number back when it was the newest. */
async function deleteWholeCustomerGrn(tx: Prisma.TransactionClient, grn: { id: string; grnNumber: string }) {
  const lots = await tx.customerGRNLine.findMany({ where: { grnId: grn.id }, select: { lotId: true } })
  await tx.customerGRN.delete({ where: { id: grn.id } })
  // Its lots go with it, unless a cancelled original still has them.
  await dropLooseLots(tx, lots.map((l) => l.lotId))
  // The newest receipt gives its number back, as every series does (lib/numberSeries).
  return stepBackDocumentNumber(tx, 'CGRN', grn.grnNumber)
}

router.delete('/customer-grn/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const { reason } = deleteCustomerGrnSchema.parse(req.body ?? {})
  const { before, released } = await prisma.$transaction(
    async (tx) => {
      const before = await deletableCustomerGrn(tx, req.params.id)
      const released = await deleteWholeCustomerGrn(tx, before)
      return { before, released }
    },
    { timeout: 60_000 },
  )
  await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'CustomerGRN', entityId: before.id, before: { ...before, deleteReason: reason } })
  res.json({
    success: true,
    message: `${before.grnNumber} deleted for good, with its ${before.lines.length} ${before.lines.length === 1 ? 'row' : 'rows'}.${released ? ` The next receipt takes ${before.grnNumber}.` : ''}`,
    data: { id: before.id, released },
  })
})

/** One row off a receipt that never reached stock. Its last row takes the receipt with it. */
router.delete('/customer-grn/:id/lines/:lineId', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const { reason } = deleteCustomerGrnSchema.parse(req.body ?? {})
  const result = await prisma.$transaction(
    async (tx) => {
      const before = await deletableCustomerGrn(tx, req.params.id)
      const line = before.lines.find((l) => l.id === req.params.lineId)
      if (!line) throw new AppError(`That row is not on ${before.grnNumber}. It may have been deleted already.`, 404, 'NOT_FOUND')
      if (before.lines.length === 1) return { before, line, whole: true, released: await deleteWholeCustomerGrn(tx, before) }
      await tx.customerGRNLine.delete({ where: { id: line.id } })
      await dropLooseLots(tx, [line.lotId])
      return { before, line, whole: false, released: false }
    },
    { timeout: 60_000 },
  )
  const { before, line, whole, released } = result
  const what = `${line.item.code} ${line.item.name}`
  await writeAuditLog(req, {
    module: MODULE,
    action: whole ? 'DELETE' : 'UPDATE',
    entityType: 'CustomerGRN',
    entityId: before.id,
    before: whole ? { ...before, deleteReason: reason } : { line, deleteReason: reason },
  })
  res.json({
    success: true,
    message: whole
      ? `${what} was the last row of ${before.grnNumber}, so the receipt is deleted for good.${released ? ` The next receipt takes ${before.grnNumber}.` : ''}`
      : `${what} deleted from ${before.grnNumber}.`,
    data: { id: before.id, whole, released },
  })
})

/**
 * A posted receipt that was wrong: it is cancelled — with every check a cancel
 * has — and a copy of it opened as a draft, linked to it, to be put right and
 * posted. Nothing posted is ever edited in place, so the books and the audit
 * trail show both the wrong receipt and the right one.
 */
router.post('/customer-grn/:id/correct', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = cancelCustomerGrnSchema.parse(req.body ?? {})
  const userId = req.user?.id ?? null
  const { was, copy } = await prisma.$transaction(
    async (tx) => {
      const was = await cancelCustomerGrn(tx, req.params.id, `Corrected: ${reason}`, userId)
      // The rolls come across too: the copy is the same receipt put right.
      const rollsOf = await tx.customerGRNRoll.findMany({ where: { lineId: { in: was.lines.map((l) => l.id) } }, orderBy: { sortOrder: 'asc' } })
      const draft = createCustomerGrnSchema.parse({
        customerId: was.customerId,
        soId: was.soId,
        warehouseId: was.warehouseId,
        receiptDate: was.receiptDate,
        challanNumber: was.challanNumber,
        challanDate: was.challanDate,
        gateEntryNumber: was.gateEntryNumber,
        gateEntryDate: was.gateEntryDate,
        billNumber: was.billNumber,
        billDate: was.billDate,
        vehicleNo: was.vehicleNo,
        transporter: was.transporter,
        transporterId: was.transporterId,
        notes: was.notes,
        action: 'DRAFT',
        lines: was.lines.map((l) => ({
          itemId: l.itemId,
          challanQty: Number(l.challanQty),
          receivedQty: Number(l.receivedQty),
          rejectedQty: Number(l.rejectedQty),
          rejectReason: l.rejectReason,
          batchNumber: l.batchNumber,
          markings: l.markings,
          // Their challan's rate comes across too (4 Dec 2026): it was left behind before.
          // Only a real value: the copy is checked as any receipt is, and that takes none or more than zero.
          declaredUnitValue: Number(l.declaredUnitValue ?? 0) > 0 ? Number(l.declaredUnitValue) : null,
          packUomId: l.packUomId,
          rolls: rollsOf
            .filter((r) => r.lineId === l.id)
            .map((r) => ({ barcode: r.barcode, meters: r.meters == null ? null : Number(r.meters), designNo: r.designNo, lotNo: r.lotNo, rollNo: r.rollNo })),
        })),
      })
      // The same lots and roll keys: its rolls are already labelled with them.
      const copy = await createCustomerGrn(tx, draft, userId, 'DRAFT', {
        correctionOfId: was.id,
        keptTransporterId: was.transporterId,
        keepLots: await keptLotsOf(tx, was.id),
        // The same receipt lot, its material numbers carrying on from the original's.
        keepReceiptLot: { lotNo: was.lotNo, lotSeq: was.lotSeq },
      })
      return { was, copy }
    },
    { timeout: 60_000 },
  )
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CustomerGRN', entityId: was.id, after: { status: was.status, correctedBy: copy.grnNumber, reason } })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'CustomerGRN', entityId: copy.id, after: copy })
  res.status(201).json({
    success: true,
    message: `${was.grnNumber} cancelled. ${copy.grnNumber} is its corrected copy, as a draft: put right what was wrong and post it.`,
    data: copy,
  })
})

/**
 * Rejected material passed for use after a second look, by an approver, with a
 * reason: it moves from held to usable, and its stickers with it.
 */
router.post('/customer-grn/:id/release', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const data = releaseCustomerGrnSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'customerGrnLine', [{ lineId: data.lineId, qty: data.qty, what: 'Released' }])
  const result = await prisma.$transaction(
    async (tx) => {
      await lockRow(tx, 'customerGrn', req.params.id)
      const grn = await tx.customerGRN.findUnique({
        where: { id: req.params.id },
        include: { lines: { include: { item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } } } },
      })
      if (!grn) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
      if (grn.status !== 'POSTED') throw new AppError(`${grn.grnNumber} is not on the books, so nothing on it is held.`, 409, 'NOT_POSTED')
      const line = grn.lines.find((l) => l.id === data.lineId)
      if (!line) throw new AppError(`That line is not on ${grn.grnNumber}.`, 404, 'NOT_FOUND')
      const unit = line.item.uom?.symbol ?? ''
      const done = await releaseHeld(tx, grn, { id: line.id, itemId: line.itemId, itemName: line.item.name, unit }, data.qty, data.reason, req.user?.id ?? null)
      return { grn, line, unit, done }
    },
    { timeout: 60_000 },
  )
  await writeAuditLog(req, {
    module: MODULE,
    action: 'APPROVE',
    entityType: 'CustomerGRN',
    entityId: result.grn.id,
    after: { released: data.qty, item: result.line.item.name, reason: data.reason, stickers: result.done.packages },
  })
  res.json({
    success: true,
    message: `${data.qty} ${result.unit} of ${nameWithShade(result.line.item)} on ${result.grn.grnNumber} released for use${result.done.packages.length ? ` (stickers ${result.done.packages.join(', ')})` : ''}.`,
    data: result.done,
  })
})

// ── A customer's material going back to them ────────────────────────────────

const RETURN_REASON_LABEL: Record<string, string> = {
  LEFTOVER: 'Left over after their order',
  REJECTED: 'Rejected at inspection',
  EXCESS: 'More than their challan',
  OTHER: 'Other',
}

/** The database half of the route below, so it can run inside any transaction (and a rolled-back test). */
export async function createCustomerReturn(tx: Prisma.TransactionClient, data: z.infer<typeof createCustomerReturnSchema>, userId: string | null) {
  const when = data.returnDate ?? new Date()

  const [customer, warehouse] = await Promise.all([
    tx.customer.findUnique({ where: { id: data.customerId }, select: { id: true, name: true } }),
    tx.warehouse.findUnique({ where: { id: data.warehouseId }, select: { id: true, name: true } }),
  ])
  if (!customer) throw new AppError('That customer does not exist', 404, 'NOT_FOUND')
  if (!warehouse) throw new AppError('That store does not exist', 404, 'NOT_FOUND')

  if (data.grnId) {
    const grn = await tx.customerGRN.findUnique({
      where: { id: data.grnId },
      select: { customerId: true, grnNumber: true, cancelledAt: true, status: true },
    })
    if (!grn) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
    if (grn.customerId !== data.customerId) {
      throw new AppError(`${grn.grnNumber} is a different customer's receipt.`, 400, 'RECEIPT_NOT_THEIRS')
    }
    if (grn.cancelledAt) {
      throw new AppError(`${grn.grnNumber} was cancelled, so nothing came in on it.`, 400, 'RECEIPT_CANCELLED')
    }
    if (grn.status !== 'POSTED') {
      throw new AppError(`${grn.grnNumber} is not on the books yet, so nothing can go back against it.`, 400, 'RECEIPT_NOT_POSTED')
    }
    // Against a receipt: only what came in on it, and no more than came in
    // less what has already gone back against it — the held part for a
    // "Rejected" return, the usable part for any other.
    const rejectedReturn = data.reason === 'REJECTED'
    const [gl, back] = await Promise.all([
      tx.customerGRNLine.findMany({ where: { grnId: data.grnId }, select: { itemId: true, receivedQty: true, rejectedQty: true, releasedQty: true, item: { select: { name: true, ...ITEM_SHADE } } } }),
      tx.customerMaterialReturnLine.findMany({ where: { return: { grnId: data.grnId, cancelledAt: null } }, select: { itemId: true, qty: true, return: { select: { reason: true } } } }),
    ])
    for (const l of data.lines) {
      const inLines = gl.filter((g) => g.itemId === l.itemId)
      if (!inLines.length) throw new AppError(`That item did not come in on ${grn.grnNumber}.`, 400, 'NOT_ON_RECEIPT')
      const held = inLines.reduce((s, g) => s + Number(g.rejectedQty) - Number(g.releasedQty), 0)
      const usable = inLines.reduce((s, g) => s + Number(g.receivedQty), 0) - held
      const came = rejectedReturn ? held : usable
      const gone = back.filter((b) => b.itemId === l.itemId && (b.return.reason === 'REJECTED') === rejectedReturn).reduce((s, b) => s + Number(b.qty), 0)
      if (l.qty > came - gone + 1e-9) {
        throw new AppError(
          rejectedReturn
            ? `${nameWithShade(inLines[0].item)}: ${Math.round(Math.max(0, came - gone) * 1000) / 1000} is still held as rejected on ${grn.grnNumber}, so ${l.qty} cannot go back as rejected.`
            : `${nameWithShade(inLines[0].item)}: ${Math.round(came * 1000) / 1000} usable came in on ${grn.grnNumber} and ${gone} has gone back, so ${l.qty} more is too much.`,
          400,
          'MORE_THAN_RECEIVED',
        )
      }
    }
  }
  // The manufacturing order it is left over from (job work Part 5): the customer's, a direct MO's or its sales order's.
  const mo = data.moId
    ? await tx.manufacturingOrder.findUnique({ where: { id: data.moId }, select: { id: true, moNumber: true, soId: true, customerId: true, so: { select: { customerId: true } } } })
    : null
  if (data.moId && (!mo || (mo.so?.customerId ?? mo.customerId) !== data.customerId)) throw new AppError("That manufacturing order is not this customer's", 400, 'MO_NOT_THEIRS')
  // Back from a job worker first: the receipt it came back on, on this order's challans when an order is named.
  if (data.jobWorkReturnId) {
    const jr = await tx.jobWorkReturn.findUnique({ where: { id: data.jobWorkReturnId }, select: { returnNumber: true, cancelledAt: true, challan: { select: { moId: true, order: { select: { moId: true } } } } } })
    if (!jr) throw new AppError('That job work receipt does not exist', 404, 'NOT_FOUND')
    if (jr.cancelledAt) throw new AppError(`${jr.returnNumber} was cancelled.`, 400, 'RECEIPT_CANCELLED')
    const its = jr.challan.moId ?? jr.challan.order?.moId ?? null
    if (mo && its && its !== mo.id) throw new AppError(`${jr.returnNumber} came back on another order's challan.`, 400, 'NOT_THIS_ORDER')
  }
  // The order the leftover is from: given, or the receipt's, or the manufacturing order's.
  const soId = data.soId ?? (data.grnId ? (await tx.customerGRN.findUnique({ where: { id: data.grnId }, select: { soId: true } }))?.soId ?? null : null) ?? mo?.soId ?? null
  if (data.soId) {
    const so = await tx.salesOrder.findUnique({ where: { id: data.soId }, select: { customerId: true, soNumber: true } })
    if (!so || so.customerId !== data.customerId) throw new AppError("That order is not this customer's", 400, 'ORDER_NOT_THEIRS')
    if (mo?.soId && mo.soId !== data.soId) throw new AppError(`${mo.moNumber} is another sales order's.`, 400, 'MO_NOT_ON_ORDER')
  }

  const items = await tx.item.findMany({
    where: { id: { in: data.lines.map((l) => l.itemId) } },
    select: { id: true, hsnCode: true },
  })
  const hsnOf = new Map(items.map((i) => [i.id, i.hsnCode]))

  const returnNumber = await nextDocumentNumber(tx, 'CMR', when)
  const doc = await tx.customerMaterialReturn.create({
    data: {
      returnNumber,
      customerId: data.customerId,
      grnId: data.grnId ?? null,
      soId,
      moId: mo?.id ?? null,
      jobWorkReturnId: data.jobWorkReturnId ?? null,
      warehouseId: data.warehouseId,
      returnDate: when,
      reason: data.reason,
      vehicleNo: data.vehicleNo ?? null,
      transporter: data.transporter ?? null,
      lrNumber: data.lrNumber ?? null,
      notes: data.notes ?? null,
      createdById: userId,
      lines: {
        create: data.lines.map((l) => ({
          itemId: l.itemId,
          qty: l.qty,
          hsnCode: hsnOf.get(l.itemId) ?? null,
          notes: l.notes ?? null,
        })),
      },
    },
    include: { lines: true },
  })

  // Rejected material goes back from the held stock, with its held stickers;
  // anything else from the usable stock, the labels window saying which rolls.
  const rejected = data.reason === 'REJECTED'
  // Against a receipt, each material goes back as its lot there (5 Dec 2026).
  const lotOf = data.grnId ? await lotsByItem(tx, data.grnId) : new Map<string, string>()
  for (const line of doc.lines) {
    if (rejected) {
      await takeHeldPackages(
        tx,
        { itemId: line.itemId, warehouseId: data.warehouseId, ownership: 'CUSTOMER_OWNED', ownerCustomerId: data.customerId },
        Number(line.qty),
        { type: 'CUSTOMER_RETURN', id: doc.id, number: returnNumber, grnId: data.grnId ?? null },
        userId,
      )
    }
    await recordMovement(tx, {
      itemId: line.itemId,
      warehouseId: data.warehouseId,
      transactionType: 'RETURN',
      direction: 'OUT',
      qty: Number(line.qty),
      ownership: 'CUSTOMER_OWNED',
      ownerCustomerId: data.customerId,
      grade: rejected ? HELD : 'A',
      batchNumber: lotOf.get(line.itemId) ?? null,
      referenceType: 'CUSTOMER_RETURN',
      referenceId: doc.id,
      transactionDate: when,
      notes: `${returnNumber}: back to ${customer.name} (${RETURN_REASON_LABEL[data.reason].toLowerCase()})`,
      stickers: rejected ? 'caller' : 'window',
    })
  }

  return { ...doc, customerName: customer.name }
}

/**
 * Sending a customer's own material back to them unworked.
 *
 * Every line moves CUSTOMER_OWNED stock of that customer out of the one store.
 * The stock service refuses more than their balance there and names what is
 * left, so a return can never take our own cloth, or another customer's.
 */
router.post('/customer-return', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createCustomerReturnSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Going back' })))

  const created = await prisma.$transaction((tx) => createCustomerReturn(tx, data, req.user?.id ?? null), { timeout: 60_000 })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'CustomerMaterialReturn',
    entityId: created.id,
    after: created,
  })

  res.status(201).json({
    success: true,
    message: `${created.returnNumber} saved. ${created.lines.length} ${created.lines.length === 1 ? 'item has' : 'items have'} gone back to ${created.customerName} and off our books.`,
    data: created,
  })
})

/*
 * Every line of every return, one row each, with the return's details and
 * what the item is — for the Returns tab, its filters, figures and export.
 */
router.get('/customer-return/lines', requirePermission(MODULE, 'view'), async (_req, res) => {
  const returns = await prisma.customerMaterialReturn.findMany({
    orderBy: [{ returnDate: 'desc' }, { createdAt: 'desc' }],
    take: 2000,
    include: {
      customer: { select: { id: true, name: true } },
      grn: { select: { id: true, grnNumber: true } },
      warehouse: { select: { id: true, name: true } },
      createdBy: { select: { id: true, name: true } },
      lines: {
        include: {
          item: {
            select: {
              id: true, code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } },
              category: { select: { id: true, name: true, parent: { select: { id: true, name: true } } } },
              department: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  })

  const data = returns.flatMap((r) =>
    r.lines.map((l) => ({
      id: l.id,
      returnId: r.id,
      returnNumber: r.returnNumber,
      returnDate: r.returnDate,
      reason: r.reason,
      reasonLabel: RETURN_REASON_LABEL[r.reason] ?? r.reason,
      grnNumber: r.grn?.grnNumber ?? null,
      vehicleNo: r.vehicleNo,
      transporter: r.transporter,
      lrNumber: r.lrNumber,
      notes: r.notes,
      cancelledAt: r.cancelledAt,
      cancelReason: r.cancelReason,
      customerId: r.customer.id,
      customerName: r.customer.name,
      warehouseId: r.warehouse.id,
      warehouseName: r.warehouse.name,
      createdByName: r.createdBy?.name ?? null,
      lineCount: r.lines.length,
      itemId: l.item.id,
      itemCode: l.item.code,
      itemName: l.item.name,
      ...shadeOf(l.item),
      uom: l.item.uom?.symbol ?? '',
      hsnCode: l.hsnCode,
      mainCategoryId: l.item.category.parent?.id ?? l.item.category.id,
      mainCategoryName: l.item.category.parent?.name ?? l.item.category.name,
      subCategoryName: l.item.category.parent ? l.item.category.name : null,
      departmentId: l.item.department?.id ?? null,
      departmentName: l.item.department?.name ?? null,
      qty: Number(l.qty),
      lineNotes: l.notes,
    })),
  )

  res.json({ success: true, data })
})

/**
 * The delivery challan that goes with the customer's material. Under Rule 55
 * a movement that is not a supply still travels on a challan naming both
 * parties, with each item's HSN and quantity.
 */
router.get('/customer-return/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await customerReturnPrintData(prisma, req.params.id)
  if (!data) throw new AppError('That return does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data })
})

/**
 * What a customer return prints, read through `db`: the print page's, and the
 * preview's inside the transaction its save runs in. Null when there is none.
 */
async function customerReturnPrintData(db: Prisma.TransactionClient | typeof prisma, id: string) {
  const doc = await db.customerMaterialReturn.findUnique({
    where: { id },
    include: {
      customer: {
        select: {
          id: true, name: true, code: true, gstin: true, phone: true,
          billingAddress: true, billingCity: true, billingState: true, billingStateCode: true, billingPincode: true,
          shippingAddress: true, shippingCity: true, shippingState: true, shippingStateCode: true, shippingPincode: true,
        },
      },
      grn: { select: { grnNumber: true, receiptDate: true, challanNumber: true, challanDate: true } },
      warehouse: { select: { id: true, name: true, address: true } },
      createdBy: { select: { id: true, name: true } },
      cancelledBy: { select: { id: true, name: true } },
      lines: { include: { item: itemLineSelect } },
    },
  })
  if (!doc) return null

  const header = await getPrintHeader('CMR')
  return { ...header, doc: { ...doc, reasonLabel: RETURN_REASON_LABEL[doc.reason] ?? doc.reason } }
}

/**
 * POST /api/inventory/customer-return/preview — the return's challan as it
 * will print, before it is saved (15 Dec 2026, preview before save): the
 * form's own save runs and is rolled back (lib/dryRun), so nothing is kept —
 * no return, no material off our books, no number. What the save would refuse
 * is refused here, before the preview. The number comes back empty: it is
 * given on save.
 */
router.post('/customer-return/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createCustomerReturnSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Going back' })))
  const sheet = await dryRun(async (tx) => customerReturnPrintData(tx, (await createCustomerReturn(tx, data, req.user?.id ?? null)).id))
  res.json({ success: true, data: sheet && { ...sheet, doc: { ...sheet.doc, returnNumber: null } } })
})

/**
 * Taking a return back: the lorry never left, or the customer sent it back.
 * The material comes back onto our racks under the customer's name.
 */
router.patch(
  '/customer-return/:id/cancel',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { reason } = cancelCustomerReturnSchema.parse(req.body ?? {})

    const after = await prisma.$transaction(async (tx) => {
      await lockRow(tx, 'customerReturn', req.params.id)
      const before = await tx.customerMaterialReturn.findUnique({
        where: { id: req.params.id },
        include: { lines: true },
      })
      if (!before) throw new AppError('That return does not exist', 404, 'NOT_FOUND')
      if (before.cancelledAt) {
        throw new AppError(
          `${before.returnNumber} was already cancelled on ${before.cancelledAt.toLocaleDateString('en-IN')}.`,
          400,
          'ALREADY_CANCELLED',
        )
      }

      // Back in the grade it left: rejected material comes back held.
      // And as the lot it left as.
      const went = await tx.stockLedger.groupBy({
        by: ['itemId', 'grade', 'batchNumber'],
        where: { referenceId: before.id, referenceType: 'CUSTOMER_RETURN' },
        _sum: { outQty: true },
      })
      for (const w of went) {
        const qty = Number(w._sum.outQty ?? 0)
        if (qty <= 0.0005) continue
        await recordMovement(tx, {
          itemId: w.itemId,
          warehouseId: before.warehouseId,
          transactionType: 'CUSTOMER_MATERIAL',
          direction: 'IN',
          qty,
          unitRate: 0,
          ownership: 'CUSTOMER_OWNED',
          ownerCustomerId: before.customerId,
          grade: w.grade,
          batchNumber: w.batchNumber,
          referenceType: 'CUSTOMER_RETURN_CANCELLED',
          referenceId: before.id,
          transactionDate: new Date(),
          notes: `${before.returnNumber} cancelled: ${reason}`,
          earlierDate: 'move-up',
        })
        // Back on the customer's own rolls it took down, with their code, barcode and lot (22 Dec 2026).
        await putBackOnStickers(tx, {
          takenBy: { referenceType: 'CUSTOMER_RETURN', referenceIds: [before.id] },
          itemId: w.itemId,
          ownership: 'CUSTOMER_OWNED',
          ownerCustomerId: before.customerId,
          brandId: null,
          grade: w.grade,
          warehouseId: before.warehouseId,
          qty,
          by: { referenceType: 'CUSTOMER_RETURN_CANCELLED', referenceId: before.id, referenceNumber: before.returnNumber, notes: `${before.returnNumber} cancelled: back on its own sticker` },
          userId: req.user?.id ?? null,
        })
      }

      return tx.customerMaterialReturn.update({
        where: { id: before.id },
        data: { cancelledAt: new Date(), cancelledById: req.user?.id ?? null, cancelReason: reason },
      })
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'CustomerMaterialReturn',
      entityId: after.id,
      after,
    })

    res.json({
      success: true,
      message: `${after.returnNumber} cancelled. The material is back on our racks under the customer's name.`,
      data: after,
    })
  },
)

/** A calendar year (or three) after a day: section 143's "within one year". */
function yearsAfter(d: Date, n: number) {
  const out = new Date(d)
  out.setFullYear(out.getFullYear() + n)
  return out
}

const round4 = (v: number) => Math.round(v * 10_000) / 10_000

/**
 * A roll picked to go out, traced back to where it came in: the sticker, the
 * customer's receipt and their own challan, the roll as their receipt listed
 * it, the value it gave, and the day the principal first sent it (`since`). A
 * sticker split off another is followed up to the one that came in; one that
 * came back from a job worker takes all of that from the challan line it went
 * out on — so sending it out again never restarts the section 143 clock.
 */
async function traceRoll(tx: Prisma.TransactionClient, packageId: string) {
  const fields = {
    id: true, code: true, barcode: true, lotNo: true, grade: true, status: true, qty: true, itemId: true,
    warehouseId: true, ownership: true, ownerCustomerId: true, sourceType: true, sourceId: true, sourceLineId: true, parentId: true,
  } as const
  const pkg = await tx.stockPackage.findUnique({ where: { id: packageId }, select: fields })
  if (!pkg) throw new AppError('One of the rolls picked does not exist.', 404, 'NOT_FOUND')
  let origin = pkg
  for (let hop = 0; hop < 8 && origin.sourceType !== 'CUSTOMER_GRN' && origin.parentId; hop++) {
    const up = await tx.stockPackage.findUnique({ where: { id: origin.parentId }, select: fields })
    if (!up) break
    origin = up
  }
  type Receipt = { id: string; grnNumber: string; challanNumber: string | null; challanDate: Date | null; receiptDate: Date }
  const none = { pkg, grn: null as Receipt | null, roll: null as { id: string; barcode: string; designNo: string | null; lotNo: string | null } | null, value: null as number | null, since: null as Date | null }
  if (origin.sourceType === 'JOB_WORK_RETURN' && origin.sourceId) {
    const back = await tx.jobWorkReturnLine.findFirst({
      where: { returnId: origin.sourceId, itemId: pkg.itemId },
      select: {
        challanLine: {
          select: {
            itemId: true,
            declaredUnitValue: true,
            gstBaseDate: true,
            rolls: {
              where: { customerGrnId: { not: null } },
              orderBy: { partyChallanDate: 'asc' },
              take: 1,
              select: { customerGrn: { select: { id: true, grnNumber: true, challanNumber: true, challanDate: true, receiptDate: true } } },
            },
          },
        },
      },
    })
    const cl = back?.challanLine
    if (!cl) return none
    return {
      ...none,
      grn: cl.rolls[0]?.customerGrn ?? null,
      // The same material back: its value as declared when it went; made into something else, not known.
      value: cl.itemId === pkg.itemId && cl.declaredUnitValue != null ? Number(cl.declaredUnitValue) : null,
      since: cl.gstBaseDate,
    }
  }
  if (origin.sourceType !== 'CUSTOMER_GRN' || !origin.sourceId) return none
  const grn = await tx.customerGRN.findUnique({
    where: { id: origin.sourceId },
    select: {
      id: true, grnNumber: true, challanNumber: true, challanDate: true, receiptDate: true,
      lines: {
        where: { itemId: pkg.itemId },
        select: { id: true, declaredUnitValue: true, rolls: { select: { id: true, barcode: true, designNo: true, lotNo: true } } },
      },
    },
  })
  if (!grn) return none
  const code = pkg.barcode ?? origin.barcode
  // A roll listed without a barcode is never matched by an empty one.
  const line = grn.lines.find((l) => l.id === origin.sourceLineId) ?? grn.lines.find((l) => l.rolls.some((r) => !!code && r.barcode === code)) ?? grn.lines[0]
  const roll = grn.lines.flatMap((l) => l.rolls).find((r) => !!code && r.barcode === code) ?? null
  return {
    pkg,
    grn: { id: grn.id, grnNumber: grn.grnNumber, challanNumber: grn.challanNumber, challanDate: grn.challanDate, receiptDate: grn.receiptDate },
    roll,
    value: line?.declaredUnitValue == null ? null : Number(line.declaredUnitValue),
    since: grn.challanDate ?? grn.receiptDate,
  }
}

/**
 * Rolls already on a job-work challan that is not cancelled while their
 * sticker still shows in a store — sent, but the sticker not moved yet
 * (first-in-first-out stopped it), or waiting for approval. Each is on that
 * challan: it cannot go out on another.
 */
export async function rollsOnChallans(db: Prisma.TransactionClient, pkgs: Array<{ id: string; warehouseId: string }>) {
  if (!pkgs.length) return new Map<string, string>()
  const rows = await db.jobWorkChallanRoll.findMany({
    where: { packageId: { in: pkgs.map((p) => p.id) }, line: { challan: { status: { not: 'CANCELLED' } } } },
    select: { packageId: true, line: { select: { challan: { select: { id: true, challanNumber: true, fromWarehouseId: true } } } } },
  })
  if (!rows.length) return new Map<string, string>()
  // A roll already back once under a challan has settled that challan's claim on it, even though it is
  // now, again, sitting in the store that challan sent it from (a whole round trip, normal work).
  const backMoves = await db.stockPackageMove.findMany({
    where: { packageId: { in: rows.map((r) => r.packageId!) }, type: 'RETURNED', referenceType: { in: [BACK_REF, UNUSED_REF] } },
    select: { packageId: true, referenceId: true },
  })
  const returnIds = [...new Set(backMoves.map((m) => m.referenceId).filter((x): x is string => !!x))]
  const challanOfReturn = new Map(
    (returnIds.length ? await db.jobWorkReturn.findMany({ where: { id: { in: returnIds }, cancelledAt: null }, select: { id: true, challanId: true } }) : []).map((r) => [r.id, r.challanId]),
  )
  const settled = new Set(backMoves.filter((m) => m.referenceId && challanOfReturn.has(m.referenceId)).map((m) => `${m.packageId}:${challanOfReturn.get(m.referenceId!)}`))
  // Only while it is still in the store that challan sent it from, and that challan has not already had it back.
  const whereNow = new Map(pkgs.map((p) => [p.id, p.warehouseId]))
  return new Map(
    rows
      .filter((r) => whereNow.get(r.packageId!) === r.line.challan.fromWarehouseId && !settled.has(`${r.packageId}:${r.line.challan.id}`))
      .map((r) => [r.packageId!, r.line.challan.challanNumber]),
  )
}

/**
 * A customer's material sent without picking rolls: the receipt it is taken to
 * have come in on — the oldest of theirs for that item (for that order, when
 * one is named), as first-in-first-out would take it — so the deadline is
 * never later than it should be.
 */
async function firstReceiptOf(tx: Prisma.TransactionClient, k: { customerId: string; itemId: string; soId: string | null }) {
  const find = (soId: string | null) =>
    tx.customerGRN.findFirst({
      where: { customerId: k.customerId, status: 'POSTED', ...(soId ? { soId } : {}), lines: { some: { itemId: k.itemId } } },
      orderBy: [{ receiptDate: 'asc' }, { createdAt: 'asc' }],
      select: { challanDate: true, receiptDate: true, lines: { where: { itemId: k.itemId }, select: { declaredUnitValue: true } } },
    })
  const grn = (k.soId ? await find(k.soId) : null) ?? (await find(null))
  if (!grn) return null
  const value = grn.lines.find((l) => l.declaredUnitValue != null)?.declaredUnitValue
  return { since: grn.challanDate ?? grn.receiptDate, value: value == null ? null : Number(value) }
}

/**
 * The stock half of sending: everything on the challan moves to the store
 * standing for the job worker's floor. Straight after saving, or when a
 * manager approves a value the sender typed.
 */
async function dispatchJobWorkChallan(
  tx: Prisma.TransactionClient,
  challanId: string,
  when: Date,
  by: { user: AuthRequest['user'] | undefined; fifoReason?: string | null },
) {
  const c = await tx.jobWorkChallan.findUniqueOrThrow({
    where: { id: challanId },
    include: {
      lines: {
        include: {
          rolls: { where: { packageId: { not: null } } },
          sources: { take: 1, select: { parentLine: { select: { challanId: true } } } },
        },
      },
      jobWorker: { select: { name: true } },
    },
  })
  // Multi-brand phase 5: our own goods go out on one share, and come back on
  // it — the MO's brand when it holds them, else central. Another brand's
  // earmark is never sent for this order.
  const moBrandId = c.moId ? ((await tx.manufacturingOrder.findUnique({ where: { id: c.moId }, select: { brandId: true } }))?.brandId ?? null) : null
  const moBrand = c.moId ? await ownShare(tx, moBrandId) : null
  // Sent from an order's own Job Work Out (job work Part 3): its window checked first-in-first-out among the order's
  // own shares only (its brand's and central, as a requisition does); the send checks the same.
  const fromMoPlan = !!c.orderId && (await tx.jobWorkOrder.findUnique({ where: { id: c.orderId }, select: { moScope: true } }))?.moScope != null
  for (const line of c.lines) {
    const key = { ownership: line.ownership, ownerCustomerId: line.ownerCustomerId, sizeId: line.sizeId }
    let share: string | null = null
    if (line.ownership === 'OWNED' && line.sources[0]) {
      // Sent on from a job worker: it stays on the share it went out on.
      share = await jobWorkShare(tx, line.sources[0].parentLine.challanId, c.fromWarehouseId, line)
    } else if (line.ownership === 'OWNED' && moBrand) {
      const own = await balanceOf(tx, { itemId: line.itemId, warehouseId: c.fromWarehouseId, ...key, brandId: moBrand })
      if (own.qty + 1e-9 >= Number(line.qty)) share = moBrand
    }
    const carried = await balanceOf(tx, {
      itemId: line.itemId,
      warehouseId: c.fromWarehouseId,
      ...key,
      brandId: share,
    })

    await transferStock(tx, {
      brandId: share,
      itemId: line.itemId,
      fromWarehouseId: c.fromWarehouseId,
      toWarehouseId: c.toWarehouseId,
      qty: Number(line.qty),
      ...key,
      referenceType: 'JOB_WORK_CHALLAN',
      referenceId: c.id,
      transactionDate: when,
      notes: `${c.challanNumber}: ${c.process} at ${c.jobWorker.name}`,
      // Rolls picked: their stickers go with them, below. Otherwise the labels window.
      stickers: line.rolls.length ? 'caller' : 'window',
    })

    await tx.jobWorkChallanLine.update({
      where: { id: line.id },
      data: { unitRate: carried.avgRate },
    })
    // Sent on from a job worker by count: their stickers on the lines it settles are closed for it (docs/15 §24 B12-1).
    if (c.fromJobWorkerId && !line.rolls.length) {
      const srcs = await tx.jobWorkChallanSource.findMany({ where: { lineId: line.id }, select: { parentLineId: true, qty: true } })
      if (srcs.length) {
        const fromName = (await tx.supplier.findUnique({ where: { id: c.fromJobWorkerId }, select: { name: true } }))?.name ?? 'the job worker'
        const before = await stickerLines(tx, srcs.map((x) => x.parentLineId))
        await closeSentOnByCount(tx, {
          challanId: c.id,
          challanNumber: c.challanNumber,
          fromName,
          toName: c.jobWorker.name,
          why: c.notes ?? 'sent on by count',
          userId: by.user?.id ?? c.sentById ?? '',
          sources: srcs.map((x) => ({ parentLineId: x.parentLineId, qty: Number(x.qty) })),
        })
        await assertBalanceKept(tx, before, fromName)
      }
    }

    // The picked rolls' stickers move to the job worker's store with the
    // stock — a whole roll keeps its sticker, part of one goes as a new one —
    // whatever else of the same cloth sits on the rack without a sticker.
    // First-in-first-out still holds: a newer roll needs the store manager.
    const whole: string[] = []
    for (const r of line.rolls) {
      const p = await tx.stockPackage.findUnique({ where: { id: r.packageId! }, select: { qty: true } })
      if (p && Number(r.qty) >= Number(p.qty) - 0.0005) whole.push(r.packageId!)
    }
    // Rolls held on another challan (waiting for approval) are spoken for:
    // first-in-first-out does not ask these to wait for them.
    const sameHere = await tx.stockPackage.findMany({
      where: { itemId: line.itemId, warehouseId: c.fromWarehouseId, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId, status: 'IN_STOCK', id: { notIn: line.rolls.map((r) => r.packageId!) } },
      select: { id: true },
    })
    const spoken = await tx.jobWorkChallanRoll.findMany({
      where: { packageId: { in: sameHere.map((x) => x.id) }, line: { challan: { id: { not: c.id }, status: { not: 'CANCELLED' }, fromWarehouseId: c.fromWarehouseId } } },
      select: { packageId: true },
    })
    whole.push(...spoken.map((x) => x.packageId!))
    for (const r of line.rolls) {
      const pkg = await lockPackage(tx, r.packageId!)
      const unit = pkg.item.uom?.symbol ?? ''
      if (pkg.status !== 'IN_STOCK' || pkg.warehouseId !== c.fromWarehouseId) {
        throw new AppError(`${pkg.barcode ?? pkg.code} is no longer in that store, so it cannot go on ${c.challanNumber}.`, 409, 'ROLL_GONE')
      }
      // Waiting for approval, a roll may have been rejected or put to inspection since it was picked.
      if (!c.fromJobWorkerId && (pkg.grade === 'R' || pkg.grade === 'Q')) {
        throw new AppError(`${pkg.barcode ?? pkg.code} is ${pkg.grade === 'R' ? 'on hold (rejected)' : 'waiting for inspection'} now, so it cannot go on ${c.challanNumber}.`, 409, pkg.grade === 'R' ? 'HELD' : 'TO_INSPECT')
      }
      if (Number(r.qty) > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.barcode ?? pkg.code} has only ${Number(pkg.qty)} ${unit} in it now.`, 409, 'OVER_PACKAGE')
      // First-in-first-out is the store's rule for its racks. Sent on from a
      // job worker's floor, the next unit takes what the first has finished.
      const fifo = c.fromJobWorkerId
        ? { fifoSkippedId: null, fifoReason: null }
        : await checkFifo(tx, pkg, by.user, by.fifoReason, unit, whole, fromMoPlan ? (line.ownership === 'OWNED' && moBrandId ? [moBrandId, null] : [null]) : undefined)
      const ref = { referenceType: 'JOB_WORK_CHALLAN', referenceId: c.id, referenceNumber: c.challanNumber }
      const cut = await cutOffForMove(tx, pkg, Number(r.qty), {
        notes: `to ${c.jobWorker.name} on ${c.challanNumber}`,
        userId: by.user?.id ?? null,
        unit,
        toWarehouseId: c.toWarehouseId,
        ...ref,
        ...fifo,
      })
      const part = cut ?? { id: pkg.id, code: pkg.code, qty: Number(pkg.qty) }
      await tx.stockPackage.update({ where: { id: part.id }, data: { warehouseId: c.toWarehouseId, rack: null } })
      await recordPackageMove(tx, {
        packageId: part.id,
        type: 'TRANSFERRED',
        qty: part.qty,
        balanceAfter: part.qty,
        warehouseId: pkg.warehouseId,
        toWarehouseId: c.toWarehouseId,
        notes: `To ${c.jobWorker.name}`,
        userId: by.user?.id ?? null,
        ...ref,
        ...(cut ? {} : fifo),
      })
      // The challan names the sticker that actually went: the cut piece, and its number. A customer's
      // roll keeps the customer's own barcode beside it (the print shows both, owner 16 Dec 2026).
      if (cut) await tx.jobWorkChallanRoll.update({ where: { id: r.id }, data: { packageId: cut.id, ...(r.customerGrnId ? {} : { barcode: cut.code }) } })
    }
  }
  // Sent on from another job worker: their challans count it as settled now.
  for (const parent of await parentChallansOf(tx, c.id)) await settleStatus(tx, parent)
  // The first goods have left on its order: released → in progress.
  if (c.orderId) await markOrderSent(tx, c.orderId)
  // Sticker tracking (docs/16 §7 rule 8, E35): the tracked rolls that went are the job worker's now.
  await afterChallanRollsSent(tx, { challanId: c.id, challanNumber: c.challanNumber, jobWorkerId: c.jobWorkerId, packageIds: await rollsSentOn(tx, c.id), userId: by.user?.id ?? null })
}

/** The database half of the route below, so it can run inside any transaction (and a rolled-back test). */
export async function createJobWorkChallan(
  tx: Prisma.TransactionClient,
  data: z.infer<typeof createJobWorkChallanSchema>,
  userId: string | null,
  user?: AuthRequest['user'],
) {
  const when = data.challanDate ?? new Date()

  const worker = await tx.supplier.findUnique({ where: { id: data.jobWorkerId }, select: { id: true, name: true, isActive: true, isJobWorker: true } })
  if (!worker) throw new AppError('That job worker does not exist', 404, 'NOT_FOUND')
  if (!worker.isActive) throw new AppError(`${worker.name} is no longer active, so nothing can be sent to them.`, 400, 'SUPPLIER_INACTIVE')
  if (!worker.isJobWorker) throw new AppError(`${worker.name} is not marked as a job worker. Switch on "Job worker" for them in Masters → Suppliers first.`, 400, 'NOT_JOB_WORKER')
  // Only to the job worker's own store, never another unit's (R8).
  const toWarehouseId = await unitStoreFor(tx, data.jobWorkerId, data.toWarehouseId, userId)
  if (toWarehouseId === data.fromWarehouseId) throw new AppError('The two stores are the same, so nothing would move.', 400, 'SAME_STORE')
  const [from, to] = await Promise.all([
    tx.warehouse.findUnique({ where: { id: data.fromWarehouseId }, select: { id: true, name: true, isActive: true } }),
    tx.warehouse.findUnique({
      where: { id: toWarehouseId },
      select: { id: true, name: true, isActive: true },
    }),
  ])
  if (!from || !to) throw new AppError('One of those stores does not exist', 404, 'NOT_FOUND')
  if (!to.isActive) {
    throw new AppError(`${to.name} is no longer in use.`, 400, 'WAREHOUSE_INACTIVE')
  }
  // A job worker's own store being switched off says nothing about sending on from it.
  if (!from.isActive && !data.fromJobWorkerId) throw new AppError(`${from.name} is no longer in use, so nothing leaves from it.`, 400, 'WAREHOUSE_INACTIVE')
  // Sent by colour and size: a parent has no stock of its own to send.
  await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))

  const whose: Array<Awaited<ReturnType<typeof whoseStock>>> = []
  for (const line of data.lines) whose.push(await whoseStock(tx, line))

  // Sent on straight from another job worker's floor (section 143(1)(a)).
  const fromWorker = data.fromJobWorkerId
    ? await tx.supplier.findUnique({ where: { id: data.fromJobWorkerId }, select: { id: true, name: true } })
    : null
  if (data.fromJobWorkerId && !fromWorker) throw new AppError('The job worker it is coming from does not exist', 404, 'NOT_FOUND')
  if (fromWorker && fromWorker.id === data.jobWorkerId) {
    throw new AppError(`It is already with ${fromWorker.name}: pick the other unit it goes on to.`, 400, 'SAME_JOB_WORKER')
  }
  // What it settles there: that unit's open challans at this store, locked first (one lock order).
  if (fromWorker) {
    const open = await tx.jobWorkChallan.findMany({ where: { toWarehouseId: data.fromWarehouseId, jobWorkerId: fromWorker.id, status: { in: ['SENT', 'PARTLY_BACK'] } }, select: { id: true } })
    await lockChallans(tx, open.map((c) => c.id))
  }

  // The job work order it goes out on: the one picked, or a Quick order made
  // now from these lines (docs/15, Phase 2). Its MO or sales order is the challan's.
  const jwo = await orderForChallan(
    tx,
    {
      orderId: data.orderId,
      operationId: data.operationId,
      process: data.process,
      jobWorkerId: data.jobWorkerId,
      moId: data.moId,
      soId: data.soId,
      expectedBackOn: data.expectedBackOn,
      challanDate: data.challanDate,
      stitchesPerPiece: data.stitchesPerPiece ?? null,
      lines: data.lines,
    },
    whose.map((w) => ({ ownership: w.ownership, ownerCustomerId: w.ownerCustomerId ?? null, sizeId: w.sizeId ?? null })),
    userId,
  )

  // The order it is for: a customer's material goes out only for one of
  // their own job-work orders, which has to be named — never against none.
  const order = await assertOwnersFitOrder(
    tx,
    { soId: jwo.soId, moId: jwo.moId, doc: 'job-work challan' },
    whose.map((w, i) => ({ ...w, itemId: data.lines[i].itemId })),
  )

  const challanNumber = await nextDocumentNumber(tx, 'JW', when)

  // The HSN is copied onto the line now. A job work challan has to carry it,
  // and correcting the item master next month must not change what a challan
  // already sent out says.
  const items = await tx.item.findMany({
    where: { id: { in: data.lines.map((l) => l.itemId) } },
    select: { id: true, name: true, hsnCode: true, type: true, isToolOrDie: true },
  })
  if (items.length !== new Set(data.lines.map((l) => l.itemId)).size) {
    throw new AppError('One of those items does not exist', 404, 'NOT_FOUND')
  }
  const hsnOf = new Map(items.map((i) => [i.id, i.hsnCode]))
  const itemOf = new Map(items.map((i) => [i.id, i]))

  // Each line's value, its section 143 deadline, and the rolls picked for it.
  // A customer's material counts from the day they first sent it — their own
  // challan — and keeps that day whoever sends it on; ours from today. Capital
  // goods (fixed assets) have three years, everything else one.
  const planned: Array<{
    value: number
    source: string
    asks: boolean
    base: Date
    returnBy: Date | null
    rolls: Prisma.JobWorkChallanRollCreateWithoutLineInput[]
    sources: Array<{ parentLineId: string; qty: number }>
  }> = []
  for (const [i, l] of data.lines.entries()) {
    const w = whose[i]
    const it = itemOf.get(l.itemId)!
    const theirs = w.ownership === 'CUSTOMER_OWNED'
    const rolls: Prisma.JobWorkChallanRollCreateWithoutLineInput[] = []
    const rollValues: Array<{ qty: number; value: number | null; since: Date | null }> = []
    for (const [n, r] of (l.rolls ?? []).entries()) {
      const traced = await traceRoll(tx, r.packageId)
      const pkg = traced.pkg
      if (
        pkg.itemId !== l.itemId ||
        pkg.warehouseId !== data.fromWarehouseId ||
        pkg.ownership !== w.ownership ||
        (pkg.ownerCustomerId ?? null) !== (w.ownerCustomerId ?? null)
      ) {
        throw new AppError(`${pkg.code} is not ${it.name} of that owner in ${from.name}, so it cannot go out on this line.`, 400, 'WRONG_ROLL')
      }
      if (pkg.status !== 'IN_STOCK') throw new AppError(`${pkg.code} is no longer in stock.`, 400, 'NOT_IN_STOCK')
      if (pkg.grade === 'R') throw new AppError(`${pkg.code} is on hold (rejected at receipt), so it cannot be sent.`, 409, 'HELD')
      if (pkg.grade === 'Q') throw new AppError(`${pkg.code} is To inspect: it came back from a job worker and waits for inspection, so it cannot be sent until it is inspected.`, 409, 'TO_INSPECT')
      if (r.qty > Number(pkg.qty) + 1e-9) throw new AppError(`${pkg.code} has only ${Number(pkg.qty)} in it.`, 400, 'OVER_PACKAGE')
      const onOther = (await rollsOnChallans(tx, [pkg])).get(pkg.id)
      if (onOther) {
        throw new AppError(
          `${pkg.barcode ?? pkg.code} is already on ${onOther}, and its sticker has not been moved yet. Scan it out on ${onOther} in the labels window first.`,
          409,
          'ROLL_ON_CHALLAN',
        )
      }
      rolls.push({
        packageId: pkg.id,
        ...(traced.roll ? { roll: { connect: { id: traced.roll.id } } } : {}),
        ...(traced.grn ? { customerGrn: { connect: { id: traced.grn.id } } } : {}),
        barcode: pkg.barcode ?? traced.roll?.barcode ?? pkg.code,
        qty: r.qty,
        lotNo: traced.roll?.lotNo ?? pkg.lotNo ?? null,
        designNo: traced.roll?.designNo ?? null,
        grade: pkg.grade,
        baleNo: r.baleNo?.trim() || null,
        partyChallanNo: traced.grn?.challanNumber ?? null,
        partyChallanDate: traced.grn?.challanDate ?? null,
        receiptNumber: traced.grn?.grnNumber ?? null,
        sortOrder: n,
        // How it was picked, for the challan (1 Jan 2027): scanned, or by hand with its reason; not said, not recorded.
        scanned: r.scanned ?? null,
        manualReason: r.scanned === false ? r.manualReason?.trim() || null : null,
      })
      rollValues.push({ qty: r.qty, value: traced.value, since: traced.since })
    }
    // A customer's fabric in stickered rolls goes out roll by roll, so each roll's own value and date go with it.
    // The same rolls Send out offers: in stock, not held or to inspect, not already on another challan.
    if (theirs && !fromWorker && !(l.rolls?.length)) {
      const here = await tx.stockPackage.findMany({ where: { itemId: l.itemId, warehouseId: data.fromWarehouseId, ownership: w.ownership, ownerCustomerId: w.ownerCustomerId ?? null, status: 'IN_STOCK', grade: { notIn: ['R', 'Q'] } }, select: { id: true }, take: 500 })
      const taken = await rollsOnChallans(tx, here.map((p) => ({ id: p.id, warehouseId: data.fromWarehouseId })))
      if (here.some((p) => !taken.has(p.id))) throw new AppError(`${it.name} is the customer's, in stickered rolls: pick the rolls going out — tick them or scan their barcodes.`, 400, 'PICK_ROLLS')
    }

    // Leaving a job worker's floor: it settles that unit's open challans,
    // oldest first, and carries their value and their section 143 date —
    // sending it on never restarts the clock.
    const openHere = await tx.jobWorkChallanLine.findMany({
      where: {
        itemId: l.itemId,
        ownership: w.ownership,
        ownerCustomerId: w.ownerCustomerId ?? null,
        sizeId: w.sizeId ?? null,
        challan: { toWarehouseId: data.fromWarehouseId, status: { in: ['SENT', 'PARTLY_BACK'] }, ...(fromWorker ? { jobWorkerId: fromWorker.id } : {}) },
      },
      orderBy: [{ challan: { challanDate: 'asc' } }, { challan: { challanNumber: 'asc' } }],
      select: {
        id: true, challanId: true, qty: true, unitRate: true, declaredUnitValue: true, gstBaseDate: true, ownership: true,
        challan: { select: { challanDate: true } },
      },
    })
    const sources: Array<{ parentLineId: string; qty: number; base: Date; value: number | null }> = []
    // Rolls picked: each settles the challan line it went out on, and its value and GST date
    // follow the same split (docs/15 §24 B12-1) — never the oldest challan first.
    const byRoll = new Map<string, number>()
    if (fromWorker && l.rolls?.length) {
      const rollRows = await tx.jobWorkChallanRoll.findMany({ where: { lineId: { in: openHere.map((x) => x.id) }, packageId: { not: null } }, select: { lineId: true, packageId: true } })
      for (const r of l.rolls) {
        const pkg = await tx.stockPackage.findUnique({ where: { id: r.packageId }, select: { id: true, parentId: true } })
        const row = rollRows.find((x) => x.packageId === pkg?.id) ?? rollRows.find((x) => pkg?.parentId != null && x.packageId === pkg.parentId)
        if (row) byRoll.set(row.lineId, round3((byRoll.get(row.lineId) ?? 0) + r.qty))
      }
    }
    if (fromWorker && !l.rolls?.length) {
      // A line that went to them on stickers goes on by its rolls, or by count with a reason.
      const onRolls = [...(await stickerLines(tx, openHere.map((p) => p.id))).values()].filter((x) => x.withStickers && x.open.length)
      if (onRolls.length && !l.byCountReason) {
        const codes = onRolls.flatMap((x) => x.open.map((s) => s.code))
        throw new AppError(
          `${it.name} went to ${fromWorker.name} on stickers (${codes.slice(0, 6).join(', ')}${codes.length > 6 ? ` and ${codes.length - 6} more` : ''}): pick the rolls going on, or send it on by count with a reason.`,
          400,
          'PICK_ROLLS_OR_BY_COUNT',
        )
      }
    }
    if (fromWorker) {
      const left = new Map<string, number>()
      for (const id of [...new Set(openHere.map((p) => p.challanId))]) {
        for (const o of await stillOut(tx, id)) left.set(o.line.id, o.outstanding)
      }
      let need = l.qty
      for (const p of openHere) {
        const t = byRoll.get(p.id) ?? 0
        if (t <= 1e-9) continue
        const out = left.get(p.id) ?? 0
        if (t > out + 1e-9) throw new AppError(`${it.name}: the rolls picked from one challan come to ${t}, but only ${out} of it is still out at ${fromWorker.name}.`, 400, 'NOT_AT_JOB_WORKER')
        sources.push({
          parentLineId: p.id,
          qty: t,
          base: p.gstBaseDate ?? p.challan.challanDate,
          value: p.declaredUnitValue != null ? Number(p.declaredUnitValue) : p.ownership === 'OWNED' && Number(p.unitRate ?? 0) > 0 ? Number(p.unitRate) : null,
        })
        left.set(p.id, round3(out - t))
        need = round3(need - t)
      }
      // What is left (no roll of theirs picked for it): their open challans, oldest first.
      for (const p of openHere) {
        if (need <= 1e-9) break
        const out = left.get(p.id) ?? 0
        if (out <= 1e-9) continue
        const take = round3(Math.min(out, need))
        sources.push({
          parentLineId: p.id,
          qty: take,
          base: p.gstBaseDate ?? p.challan.challanDate,
          value: p.declaredUnitValue != null ? Number(p.declaredUnitValue) : p.ownership === 'OWNED' && Number(p.unitRate ?? 0) > 0 ? Number(p.unitRate) : null,
        })
        need = round3(need - take)
      }
      if (need > 1e-9) {
        throw new AppError(
          `${it.name}: only ${round3(l.qty - need)} of it is still out at ${fromWorker.name} on open challans, and ${l.qty} is on this one.`,
          400,
          'NOT_AT_JOB_WORKER',
        )
      }
    } else if (openHere.length) {
      throw new AppError(
        `${from.name} is where ${it.name} sent to a job worker sits. Say which job worker it is being sent on from, so their challan counts it as settled.`,
        400,
        'SAY_FROM_JOB_WORKER',
      )
    }

    // The value: ours at what it is carried at, a customer's at what their
    // receipt gave. Unknown stays unknown — never zero.
    let value: number | null = null
    let source = ''
    let base = when
    if (sources.length) {
      value = sources.every((x) => x.value != null) ? round4(sources.reduce((t, x) => t + (x.value as number) * x.qty, 0) / l.qty) : null
      if (value != null) source = 'ONWARD'
      const since = [...sources.map((x) => new Date(x.base).getTime()), ...rollValues.map((r) => r.since?.getTime()).filter((t): t is number => t != null)]
      base = new Date(Math.min(...since))
    } else if (theirs) {
      if (rollValues.length) {
        value = rollValues.every((r) => r.value != null)
          ? round4(rollValues.reduce((t, r) => t + (r.value as number) * r.qty, 0) / l.qty)
          : null
        const since = rollValues.map((r) => r.since?.getTime()).filter((t): t is number => t != null)
        // A roll with no trace back counts from their oldest receipt: never from today.
        if (since.length < rollValues.length) {
          const first = await firstReceiptOf(tx, { customerId: w.ownerCustomerId!, itemId: l.itemId, soId: order?.id ?? null })
          if (first) since.push(first.since.getTime())
        }
        if (since.length) base = new Date(Math.min(...since))
      } else {
        const first = await firstReceiptOf(tx, { customerId: w.ownerCustomerId!, itemId: l.itemId, soId: order?.id ?? null })
        if (first) {
          value = first.value
          base = first.since
        }
      }
      if (value != null) source = 'RECEIPT'
    } else {
      const carried = await balanceOf(tx, { itemId: l.itemId, warehouseId: data.fromWarehouseId, ...w })
      if (carried.avgRate > 0) {
        value = round4(carried.avgRate)
        source = 'STOCK'
      }
    }
    // Typed by the sender — none was known, or the known one changed: a
    // manager approves it before anything leaves.
    const typed = l.declaredUnitValue ?? null
    let asks = false
    if (typed != null && (value == null || Math.abs(typed - value) > 0.00005)) {
      value = typed
      source = 'ENTERED'
      asks = true
    }
    if (value == null) {
      throw new AppError(
        `${it.name}: no value is known for it — ${theirs ? "the customer's receipt gives none" : 'our stock carries it at nothing'}. Type its material unit value; the challan will then wait for a manager to approve it before the goods leave.`,
        400,
        'VALUE_MISSING',
        // Which material, so a window can open the box for its value (the order's Job Work Out, 31 Dec 2026).
        { itemId: l.itemId, theirs },
      )
    }
    planned.push({
      value,
      source,
      asks,
      base,
      // Moulds, dies, screens and frames have no deadline (R11).
      returnBy: it.isToolOrDie ? null : yearsAfter(base, it.type === 'FIXED_ASSET' ? 3 : 1),
      rolls,
      sources: sources.map((x) => ({ parentLineId: x.parentLineId, qty: x.qty })),
    })
  }
  // More than the order plans, beyond the allowance: a manager approves first.
  const waits = planned.some((p) => p.asks) || jwo.overSend.length > 0

  // The e-way bill check (R12), on the consignment's value, frozen on the challan.
  const consignment = Math.round(planned.reduce((t, p, i) => t + p.value * data.lines[i].qty, 0) * 100) / 100
  const eWay = await eWayFor(tx, { jobWorkerId: data.jobWorkerId, toWarehouseId, value: consignment, itemIds: data.lines.map((l) => l.itemId) })
  const eWayNo = cleanEWayNo(data.eWayBillNo)
  if (eWayNo && !/^\d{12}$/.test(eWayNo)) throw new AppError(`${eWayNo} is not an e-way bill number: it is 12 digits.`, 400, 'EWAY_NO_BAD')
  if (eWay.required && eWay.blocks && !eWayNo) {
    throw new AppError(`${eWay.reason}. Type the e-way bill number to send it out.`, 400, 'EWAY_REQUIRED')
  }

  // Challans waiting for approval hold what they will send: it is spoken for, though it has not moved.
  // Waiting or not, what is here less what they hold has to cover this challan.
  for (const [i, l] of data.lines.entries()) {
    const have = await balanceOf(tx, { itemId: l.itemId, warehouseId: data.fromWarehouseId, ...whose[i] })
    const held = await tx.jobWorkChallanLine.aggregate({
      where: {
        itemId: l.itemId,
        ownership: whose[i].ownership,
        ownerCustomerId: whose[i].ownerCustomerId ?? null,
        sizeId: whose[i].sizeId ?? null,
        challan: { status: 'PENDING_APPROVAL', fromWarehouseId: data.fromWarehouseId },
      },
      _sum: { qty: true },
    })
    const waiting = Number(held._sum.qty ?? 0)
    const free = round3(have.qty - waiting)
    if (free + 1e-9 < l.qty) {
      throw new AppError(
        `${itemOf.get(l.itemId)!.name}: only ${Math.max(0, free)} is free in ${from.name}${waiting > 0 ? ` (${have.qty} there, ${waiting} held by challans waiting for approval)` : ''}, and ${l.qty} is on the challan.`,
        400,
        'INSUFFICIENT_STOCK',
      )
    }
  }

  const created = await tx.jobWorkChallan.create({
    data: {
      challanNumber,
      jobWorkerId: data.jobWorkerId,
      process: jwo.processName || data.process || '',
      orderId: jwo.orderId,
      eWayRequired: eWay.required,
      eWayReason: eWay.reason,
      fromWarehouseId: data.fromWarehouseId,
      toWarehouseId,
      challanDate: when,
      expectedBackOn: data.expectedBackOn ?? jwo.expectedBy ?? null,
      vehicleNo: data.vehicleNo ?? null,
      transporter: data.transporter ?? null,
      lrNumber: data.lrNumber ?? null,
      lrDate: data.lrDate ?? null,
      eWayBillNo: eWayNo,
      eWayBillDate: data.eWayBillDate ?? null,
      // Over the order: said on the challan, for the manager approving it. Sent on by count: why.
      notes:
        [
          jwo.overSend.length ? `Over the order: ${jwo.overSend.join('; ')}` : null,
          ...data.lines.filter((l) => fromWorker && !l.rolls?.length && l.byCountReason).map((l) => `Sent on by count (${BY_COUNT_WORDS[l.byCountReason!]})`),
          data.notes,
        ]
          .filter(Boolean)
          .join(' · ') || null,
      status: waits ? 'PENDING_APPROVAL' : 'SENT',
      fromJobWorkerId: fromWorker?.id ?? null,
      soId: order?.id ?? jwo.soId ?? null,
      moId: jwo.moId,
      sentById: userId,
      lines: {
        create: data.lines.map((l, i) => ({
          itemId: l.itemId,
          qty: l.qty,
          orderLineId: jwo.lineIds[i],
          hsnCode: hsnOf.get(l.itemId) ?? null,
          ...whose[i],
          declaredUnitValue: planned[i].value,
          valueSource: planned[i].source,
          gstBaseDate: planned[i].base,
          gstReturnBy: planned[i].returnBy,
          manualReason: l.manualReason?.trim() || null,
          ...(planned[i].rolls.length ? { rolls: { create: planned[i].rolls } } : {}),
          ...(planned[i].sources.length
            ? { sources: { create: planned[i].sources.map((x) => ({ qty: x.qty, parentLine: { connect: { id: x.parentLineId } } })) } }
            : {}),
        })),
      },
    },
  })
  // The vehicle kept against the job worker, offered next time on Send out (owner, 15 Dec 2026), as Purchase does.
  await rememberVehicle(tx, data.jobWorkerId, data.vehicleNo, userId)

  if (!waits) await dispatchJobWorkChallan(tx, created.id, when, { user, fifoReason: data.fifoReason ?? null })

  return tx.jobWorkChallan.findUniqueOrThrow({
    where: { id: created.id },
    include: jobWorkInclude,
  })
}

/**
 * Send out's own rule for stock kept on stickers (1 Jan 2027, the issue's rule — the owner, 31 Dec 2026: "no material
 * should be issued without valid scanning or authorised manual issue with a selected reason"): a line typed by
 * quantity that the stock with no sticker in that store cannot cover takes stickers down without their being scanned,
 * so it goes only with its reason. Lines sent on from a job worker (by count, with their own reason) and garments by
 * size (traced by their tags and bundles) are left as they were.
 */
async function assertWhyNotScanned(db: Prisma.TransactionClient, data: z.infer<typeof createJobWorkChallanSchema>) {
  if (data.fromJobWorkerId) return
  for (const l of data.lines) {
    if (l.rolls?.length || l.sizeId || (l.manualReason ?? '').trim().length >= 3) continue
    const pos = await positionOf(db, { itemId: l.itemId, warehouseId: data.fromWarehouseId, ownership: l.ownership ?? 'OWNED', ownerCustomerId: l.ownerCustomerId ?? null })
    if (!pos.packages || l.qty <= pos.loose + 0.0005) continue
    const item = await db.item.findUnique({ where: { id: l.itemId }, select: { name: true } })
    throw new AppError(
      `${item?.name ?? 'That item'} is kept on stickers here: scan or tick the rolls going out, or pick why it goes without scanning.`,
      400,
      'NO_SCAN_REASON',
    )
  }
}

/**
 * Sending material out to an outside unit.
 *
 * The stock does not leave the ledger — it moves to a store standing for that
 * unit's floor, because rule 6.5 says fabric at a job worker is still ours and
 * rule 6.4 says stock always lives in a warehouse. Which means the whole
 * existing machinery answers "how much of ours is sitting at Ritesh Enterprises"
 * with no new reporting at all.
 *
 * It may be a customer's material too — cut panels from their fabric going
 * out for embroidery. Each line says whose it is, is taken only from that
 * owner's balance, and stays theirs at the unit and on the way back.
 */
router.post('/job-work', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createJobWorkChallanSchema.parse(req.body)
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Sent' })))
  await assertWhyNotScanned(prisma, data)
  const userId = req.user?.id ?? null
  // For an MO (owner, 2 Jan 2027): on its Job Work Out request, approved first (loaded here: it reads this file too).
  const { orderForMoSend } = await import('../services/moJobWorkOut.service')
  let approvedOnSend: string | null = null
  // A double click or a retry sends it once: the form sends one request id until it saves.
  const { doc: challan, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'JOB_WORK_CHALLAN',
    userId,
    make: async (tx) => {
      const mo = await orderForMoSend(tx, data, req.user)
      approvedOnSend = mo.approved
      return createJobWorkChallan(tx, mo.data, userId, req.user)
    },
    load: (id) => prisma.jobWorkChallan.findUniqueOrThrow({ where: { id }, include: jobWorkInclude }),
  })
  if (approvedOnSend && !repeat && challan.orderId) {
    await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'JobWorkOrder', entityId: challan.orderId, after: { orderNumber: approvedOnSend, approvedOnSend: true, challan: challan.challanNumber } })
  }

  if (!repeat) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'JobWorkChallan',
      entityId: challan.id,
      after: challan,
    })
  }

  const onOrder = challan.order ? ` On ${challan.order.orderNumber}.` : ''
  const overOrder = challan.status === 'PENDING_APPROVAL' && (challan.notes ?? '').startsWith('Over the order')
  const eWayMissing = challan.eWayRequired && !challan.eWayBillNo ? ` E-way bill needed — ${challan.eWayReason?.replace(/^Needed: /, '')}. Add its number before the goods leave.` : ''
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      (challan.status === 'PENDING_APPROVAL'
        ? `${challan.challanNumber} saved and waiting for a manager to approve ${overOrder ? 'sending more than the order plans' : 'its value'}. Nothing has left yet — the goods go when it is approved.`
        : `${challan.challanNumber} saved. ${challan.lines.length} ${challan.lines.length === 1 ? 'item is' : 'items are'} now at ${challan.jobWorker.name}, still ${challan.lines.some((l) => l.ownership === 'CUSTOMER_OWNED') ? "the customer's" : 'ours'}.`) +
      onOrder +
      (approvedOnSend ? ` ${approvedOnSend} approved with it, in your name.` : '') +
      eWayMissing +
      (repeat ? ' (That was the same request again: nothing more was saved.)' : ''),
    data: challan,
    repeat,
  })
})

router.get('/job-work', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))

  const where: Record<string, unknown> = {}
  if (str(req.query.jobWorkerId)) where.jobWorkerId = str(req.query.jobWorkerId)
  if (str(req.query.status)) where.status = str(req.query.status)
  // One MO's (owner, 2 Jan 2027): on it, or on a job work order for it.
  if (str(req.query.moId)) where.AND = [{ OR: [{ moId: str(req.query.moId) }, { order: { moId: str(req.query.moId) } }] }]
  if (str(req.query.q)) {
    where.OR = [
      { challanNumber: { contains: str(req.query.q), mode: 'insensitive' } },
      { process: { contains: str(req.query.q), mode: 'insensitive' } },
      { jobWorker: { name: { contains: str(req.query.q), mode: 'insensitive' } } },
    ]
  }

  const [rows, total] = await Promise.all([
    prisma.jobWorkChallan.findMany({
      where,
      include: jobWorkInclude,
      orderBy: [{ challanDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.jobWorkChallan.count({ where }),
  ])

  res.json({
    success: true,
    data: rows,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/*
 * GET /job-work/vehicles/:jobWorkerId — the vehicles goods have gone to (or
 * come from) this job worker on before, most recent first, for Send out's
 * Vehicle number box (owner, 15 Dec 2026). The same list Purchase keeps per
 * supplier, read under the job work right. Ahead of /job-work/:id.
 */
router.get('/job-work/vehicles/:jobWorkerId', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ data: await vehiclesOf(prisma, req.params.jobWorkerId) })
})

/*
 * GET /job-work/next-number?date= — the challan number the next Send out will
 * take, for the form to show before saving (owner, 15 Dec 2026). Read only:
 * the number is still given on save, so a challan saved in between takes it
 * and this one the next. Ahead of /job-work/:id.
 */
router.get('/job-work/next-number', requirePermission(MODULE, 'view'), async (req, res) => {
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? new Date(req.query.date) : new Date()
  res.json({ success: true, data: { number: await peekDocumentNumber(prisma, 'JW', date) } })
})

/*
 * GET /job-work/mo-material?moId=&itemIds= — what of an MO's material has
 * already gone out, item by item: issued to its departments on requisitions,
 * and sent to job workers on challans (rework challans left out: the same
 * pieces again). Send out and the requisition issue windows warn with it
 * (owner, 15 Dec 2026): the same fabric going out both ways is sent twice.
 * A warning only; nothing is refused. Ahead of /job-work/:id.
 */
router.get('/job-work/mo-material', requirePermission(MODULE, 'view'), async (req, res) => {
  const moId = typeof req.query.moId === 'string' ? req.query.moId : ''
  const itemIds = [...new Set((typeof req.query.itemIds === 'string' ? req.query.itemIds : '').split(',').filter(Boolean))].slice(0, 200)
  if (!moId || !itemIds.length) return res.json({ success: true, data: [] })
  const item = { select: { name: true, uom: { select: { symbol: true } } } }
  const [issued, sent] = await Promise.all([
    prisma.materialRequisitionLine.findMany({
      where: { itemId: { in: itemIds }, issuedQty: { gt: 0 }, mr: { moId } },
      select: { itemId: true, issuedQty: true, item, mr: { select: { mrNumber: true, issuedAt: true, updatedAt: true } } },
    }),
    prisma.jobWorkChallanLine.findMany({
      where: { itemId: { in: itemIds }, challan: { status: { not: 'CANCELLED' }, reworkOfReturnId: null, OR: [{ moId }, { order: { moId } }] } },
      select: { itemId: true, qty: true, item, challan: { select: { challanNumber: true, challanDate: true, jobWorker: { select: { name: true } } } } },
    }),
  ])
  const data = itemIds
    .map((id) => {
      const mine = issued.filter((l) => l.itemId === id)
      const out = sent.filter((l) => l.itemId === id)
      const first = mine[0]?.item ?? out[0]?.item
      return {
        itemId: id,
        name: first?.name ?? '',
        unit: first?.uom?.symbol ?? '',
        requisitions: mine.map((l) => ({ number: l.mr.mrNumber, qty: Number(l.issuedQty), on: l.mr.issuedAt ?? l.mr.updatedAt })),
        challans: out.map((l) => ({ number: l.challan.challanNumber, qty: Number(l.qty), on: l.challan.challanDate, jobWorker: l.challan.jobWorker.name })),
      }
    })
    .filter((x) => x.requisitions.length || x.challans.length)
  res.json({ success: true, data })
})

/*
 * The job workers with material out on open challans in one store — the
 * store standing for their floor — for sending it on to another unit
 * (section 143(1)(a)). Empty for an ordinary store. Ahead of /job-work/:id.
 */
router.get('/job-work/at-store', requirePermission(MODULE, 'view'), async (req, res) => {
  const warehouseId = zod.string().min(1).parse(req.query.warehouseId)
  const challans = await prisma.jobWorkChallan.findMany({
    where: { toWarehouseId: warehouseId, status: { in: ['SENT', 'PARTLY_BACK'] } },
    select: { jobWorker: { select: { id: true, name: true } } },
  })
  const workers = new Map<string, { id: string; name: string; challans: number }>()
  for (const c of challans) {
    const w = workers.get(c.jobWorker.id) ?? { ...c.jobWorker, challans: 0 }
    w.challans += 1
    workers.set(w.id, w)
  }
  res.json({ success: true, data: [...workers.values()].sort((a, b) => a.name.localeCompare(b.name)) })
})

/*
 * Whether a consignment to this job worker needs an e-way bill (R12), for the
 * Send out box before it is saved: needed or not, why, and whether Send out
 * stops without the number. The challan works it out again when it is saved.
 * Ahead of /job-work/:id.
 */
router.get('/job-work/e-way-check', requirePermission(MODULE, 'view'), async (req, res) => {
  const q = zod
    .object({
      jobWorkerId: zod.string().min(1),
      toWarehouseId: zod.string().optional().nullable(),
      value: zod.coerce.number().min(0).max(1e12),
      itemIds: zod.string().default(''),
    })
    .parse(req.query)
  const check = await prisma.$transaction((tx) =>
    eWayFor(tx, { jobWorkerId: q.jobWorkerId, toWarehouseId: q.toWarehouseId || null, value: q.value, itemIds: q.itemIds.split(',').filter(Boolean) }),
  )
  res.json({ success: true, data: check })
})

/*
 * The rolls a store holds of one item and owner, for picking on a job-work
 * challan (the user's decision of 29 Nov 2026): each sticker with the
 * customer's own barcode, lot and design, the receipt and their challan it
 * came in on, and the value that receipt gave — oldest receipt first, as
 * first-in-first-out takes them. With them, the value a line takes when none
 * are picked. Held rolls are left out: they cannot go. Ahead of /job-work/:id.
 */
router.get('/job-work/rolls', requirePermission(MODULE, 'view'), async (req, res) => {
  const q = zod
    .object({
      warehouseId: zod.string().min(1),
      itemId: zod.string().min(1),
      ownership: zod.enum(['OWNED', 'CUSTOMER_OWNED']).default('OWNED'),
      ownerCustomerId: zod.string().optional().nullable(),
      sizeId: zod.string().optional().nullable(),
      soId: zod.string().optional().nullable(),
      /** One roll, by its barcode or code: a scan of a roll past the oldest 500 (docs/16 §16.5 #6). */
      code: zod.string().trim().min(1).max(100).optional(),
    })
    .parse(req.query)
  const spot = { itemId: q.itemId, warehouseId: q.warehouseId, ownership: q.ownership, ownerCustomerId: q.ownerCustomerId || null }
  const found = await prisma.stockPackage.findMany({
    where: { ...spot, status: 'IN_STOCK', grade: { notIn: ['R', 'Q'] }, ...(q.code ? { OR: [{ barcode: q.code }, { code: q.code }] } : {}) },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    take: 500,
    select: { id: true, code: true, barcode: true, qty: true, lotNo: true, createdAt: true, sourceType: true, sourceId: true },
  })
  // A roll already on a challan (its sticker not moved yet) is not offered again.
  const taken = await rollsOnChallans(prisma, found.map((p) => ({ id: p.id, warehouseId: q.warehouseId })))
  const pkgs = found.filter((p) => !taken.has(p.id))

  // Rolls straight off a customer's receipt, read together; one split off
  // another is followed back on its own.
  const straight = (p: (typeof pkgs)[number]) => p.sourceType === 'CUSTOMER_GRN' && Boolean(p.sourceId)
  const grnIds = [...new Set(pkgs.filter(straight).map((p) => p.sourceId!))]
  const grns = grnIds.length
    ? await prisma.customerGRN.findMany({
        where: { id: { in: grnIds } },
        select: {
          id: true, grnNumber: true, challanNumber: true, challanDate: true, receiptDate: true,
          lines: { where: { itemId: q.itemId }, select: { declaredUnitValue: true, rolls: { select: { barcode: true, designNo: true, lotNo: true } } } },
        },
      })
    : []
  const grnOf = new Map(grns.map((g) => [g.id, g]))
  const traced = new Map(
    await Promise.all(pkgs.filter((p) => !straight(p)).map(async (p) => [p.id, await traceRoll(prisma, p.id)] as const)),
  )

  const rolls = pkgs.map((p) => {
    let grn: { id: string; grnNumber: string; challanNumber: string | null; challanDate: Date | null } | null = null
    let roll: { barcode: string | null; designNo: string | null; lotNo: string | null } | null = null
    let value: number | null = null
    if (straight(p)) {
      const g = grnOf.get(p.sourceId!)
      if (g) {
        grn = g
        // A roll listed without a barcode is never matched by an empty one.
        const line = g.lines.find((l) => l.rolls.some((r) => !!p.barcode && r.barcode === p.barcode)) ?? g.lines[0]
        roll = g.lines.flatMap((l) => l.rolls).find((r) => !!p.barcode && r.barcode === p.barcode) ?? null
        value = line?.declaredUnitValue == null ? null : Number(line.declaredUnitValue)
      }
    } else {
      const t = traced.get(p.id)
      grn = t?.grn ?? null
      roll = t?.roll ?? null
      value = t?.value ?? null
    }
    return {
      id: p.id,
      code: p.code,
      barcode: p.barcode ?? roll?.barcode ?? p.code,
      qty: round3(Number(p.qty)),
      lotNo: roll?.lotNo ?? p.lotNo ?? null,
      designNo: roll?.designNo ?? null,
      receiptNumber: grn?.grnNumber ?? null,
      partyChallanNo: grn?.challanNumber ?? null,
      partyChallanDate: grn?.challanDate ?? null,
      receivedOn: p.createdAt,
      value,
      // Rolls off the same receipt are the same age for first-in-first-out.
      receipt: grn?.id ?? p.sourceId ?? p.id,
    }
  })

  // The value a line takes when no rolls are picked.
  let value: { value: number | null; source: 'STOCK' | 'RECEIPT' | null }
  if (q.ownership === 'OWNED') {
    const b = await balanceOf(prisma, { ...spot, ownerCustomerId: null, sizeId: q.sizeId || null })
    value = b.avgRate > 0 ? { value: round4(b.avgRate), source: 'STOCK' } : { value: null, source: null }
  } else {
    const first = q.ownerCustomerId ? await firstReceiptOf(prisma, { customerId: q.ownerCustomerId, itemId: q.itemId, soId: q.soId || null }) : null
    value = first?.value != null ? { value: first.value, source: 'RECEIPT' } : { value: null, source: null }
  }
  // The stock here with no sticker: what a quantity typed without picking rolls can take before it needs its
  // reason for going unscanned (1 Jan 2027, the rule Send out checks as it saves). None when nothing here is on a
  // sticker: then there is nothing to scan.
  const pos = q.code ? null : await positionOf(prisma, spot)
  const loose = pos?.packages ? Math.max(0, pos.loose) : null

  res.json({ success: true, data: { rolls, value, loose } })
})

/*
 * Every line of every job-work challan, one row each: the challan's details,
 * what the item is, and how much of it has been settled by returns, wasted,
 * and is still out. The screen's table, filters, figures, export and dashboard
 * all read these same rows. Ahead of /job-work/:id.
 */
router.get('/job-work/lines', requirePermission(MODULE, 'view'), async (_req, res) => {
  const challans = await prisma.jobWorkChallan.findMany({
    orderBy: [{ challanDate: 'desc' }, { createdAt: 'desc' }],
    take: 2000,
    include: {
      jobWorker: { select: { id: true, name: true, code: true, city: true } },
      fromJobWorker: { select: { id: true, name: true } },
      // What it went against: its job work order (and that order's MO or sales order), the
      // receipt a rework challan sent back, and the challans goods were sent on from.
      order: { select: { id: true, orderNumber: true, moId: true } },
      mo: { select: { moNumber: true } },
      so: { select: { soNumber: true } },
      reworkOfReturn: { select: { returnNumber: true, challan: { select: { challanNumber: true } } } },
      processingBills: { where: { status: { not: 'CANCELLED' } }, select: { id: true, billNumber: true, totalAmount: true } },
      fromWarehouse: { select: { id: true, name: true } },
      toWarehouse: { select: { id: true, name: true } },
      sentBy: { select: { id: true, name: true } },
      lines: {
        include: {
          // Sent on from another job worker's floor: the challans it came off.
          sources: { select: { parentLine: { select: { challan: { select: { challanNumber: true } } } } } },
          // Sent on from here to another job worker, once it has left.
          sentOnward: {
            where: { line: { challan: { status: { notIn: ['CANCELLED', 'PENDING_APPROVAL'] as Array<'CANCELLED' | 'PENDING_APPROVAL'> } } } },
            select: { qty: true, line: { select: { challan: { select: { challanNumber: true, jobWorker: { select: { name: true } } } } } } },
          },
          item: {
            select: {
              id: true, code: true, name: true, type: true, isToolOrDie: true, ...ITEM_SHADE, uom: { select: { symbol: true } },
              category: { select: { id: true, name: true, parent: { select: { id: true, name: true } } } },
              department: { select: { id: true, name: true } },
              // Shown, never charged: sending goods for job work is not a supply (owner, 12 Dec 2026).
              taxRate: { select: { rate: true } },
            },
          },
          returnLines: {
            where: { jobWorkReturn: { cancelledAt: null } },
            include: {
              // Damage the job worker pays for and not yet on a live debit note: open on the Settle list (or on a note since cancelled).
              proposals: { where: { kind: 'DAMAGED', OR: [{ status: 'OPEN' }, { status: 'RAISED', note: { status: { in: ['CANCELLED', 'REJECTED'] } } }] }, select: { qty: true } },
              item: { select: { id: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
              jobWorkReturn: { select: { id: true, returnNumber: true, receiveNumber: true, returnDate: true, _count: { select: { debitNotes: { where: { status: { notIn: ['CANCELLED', 'REJECTED'] as Array<'CANCELLED' | 'REJECTED'> } } } } } } },
            },
          },
        },
      },
    },
  })

  const r3 = (v: number) => Math.round(v * 1000) / 1000
  const data = challans.flatMap((c) =>
    c.lines.map((l) => {
      const it = l.item
      const sent = Number(l.qty)
      const onwardQty = l.sentOnward.reduce((t, x) => t + Number(x.qty), 0)
      const settled = l.returnLines.reduce((t, r) => t + Number(r.consumedQty), 0) + onwardQty
      const wasted = l.returnLines.reduce((t, r) => t + Number(r.wastedQty), 0)
      const damaged = l.returnLines.reduce((t, r) => t + Number(r.damagedQty), 0)
      // Damaged pieces the job worker pays for, not yet charged on a debit note (our own fault is never charged).
      const damagedUncharged = l.returnLines.reduce((t, r) => t + r.proposals.reduce((s, p) => s + Number(p.qty), 0), 0)
      // What came back as itself, and what came back made into something else.
      const madeBy = new Map<string, { itemName: string; uom: string; qty: number } & ReturnType<typeof shadeOf>>()
      for (const r of l.returnLines) {
        if (r.itemId === l.itemId) continue
        const cur = madeBy.get(r.itemId) ?? { itemName: r.item.name, ...shadeOf(r.item), uom: r.item.uom?.symbol ?? '', qty: 0 }
        cur.qty += Number(r.receivedQty)
        madeBy.set(r.itemId, cur)
      }
      const dates = l.returnLines.map((r) => r.jobWorkReturn.returnDate.getTime())
      return {
        id: l.id,
        challanId: c.id,
        challanNumber: c.challanNumber,
        challanDate: c.challanDate,
        process: c.process,
        status: c.status,
        // What the challan went against (the Challans list's "Against").
        orderId: c.order?.id ?? null,
        orderNumber: c.order?.orderNumber ?? null,
        moNumber: c.mo?.moNumber ?? null,
        // For the MO's own list (owner, 2 Jan 2027): on the challan, or on its job work order.
        moId: c.moId ?? c.order?.moId ?? null,
        soNumber: c.so?.soNumber ?? null,
        purpose: c.purpose,
        reworkOf: c.reworkOfReturn ? { challanNumber: c.reworkOfReturn.challan.challanNumber, returnNumber: c.reworkOfReturn.returnNumber } : null,
        sentOnFrom: [...new Set(c.lines.flatMap((x) => x.sources.map((s) => s.parentLine.challan.challanNumber)))],
        reworkRound: l.reworkRound,
        cancelReason: c.cancelReason,
        expectedBackOn: c.expectedBackOn,
        vehicleNo: c.vehicleNo,
        transporter: c.transporter,
        lrNumber: c.lrNumber,
        notes: c.notes,
        sentByName: c.sentBy?.name ?? null,
        lineCount: c.lines.length,
        jobWorkerId: c.jobWorker.id,
        jobWorkerName: c.jobWorker.name,
        jobWorkerCity: c.jobWorker.city,
        fromWarehouseId: c.fromWarehouse.id,
        fromWarehouseName: c.fromWarehouse.name,
        toWarehouseId: c.toWarehouse.id,
        toWarehouseName: c.toWarehouse.name,
        itemId: it.id,
        itemCode: it.code,
        itemName: it.name,
        ...shadeOf(it),
        itemType: it.type,
        uom: it.uom?.symbol ?? '',
        hsnCode: l.hsnCode,
        gstRate: it.taxRate ? Number(it.taxRate.rate) : null,
        mainCategoryId: it.category.parent?.id ?? it.category.id,
        mainCategoryName: it.category.parent?.name ?? it.category.name,
        subCategoryId: it.category.parent ? it.category.id : null,
        subCategoryName: it.category.parent ? it.category.name : null,
        departmentId: it.department?.id ?? null,
        departmentName: it.department?.name ?? null,
        sentQty: sent,
        unitRate: Number(l.unitRate ?? 0),
        declaredUnitValue: l.declaredUnitValue == null ? null : Number(l.declaredUnitValue),
        valueSource: l.valueSource,
        // Section 143, as stored when sent; a challan from before 29 Nov 2026 counts from its own date. Tools and dies have none.
        gstReturnBy: gstReturnByOf({ gstReturnBy: l.gstReturnBy, item: it }, c.challanDate),
        eWayBillNo: c.eWayBillNo,
        eWayBillDate: c.eWayBillDate,
        eWayRequired: c.eWayRequired,
        eWayReason: c.eWayReason,
        lrDate: c.lrDate,
        sentById: c.sentById,
        closeReason: c.closeReason,
        rejectedQty: r3(l.returnLines.reduce((t, r) => t + Number(r.rejectedQty), 0)),
        // Sent on to another job worker, and where this one came from.
        onwardQty: r3(onwardQty),
        onwardTo: l.sentOnward.map((x) => ({ challanNumber: x.line.challan.challanNumber, jobWorkerName: x.line.challan.jobWorker.name, qty: Number(x.qty) })),
        fromJobWorkerName: c.fromJobWorker?.name ?? null,
        // The job worker's processing bills for this challan.
        bills: c.processingBills.map((b) => ({ id: b.id, billNumber: b.billNumber, totalAmount: Number(b.totalAmount) })),
        settledQty: r3(settled),
        backSameQty: r3(l.returnLines.filter((r) => r.itemId === l.itemId).reduce((t, r) => t + Number(r.receivedQty), 0)),
        madeInto: [...madeBy.values()].map((m) => ({ ...m, qty: r3(m.qty) })),
        wastedQty: r3(wasted),
        damagedQty: r3(damaged),
        damagedUncharged: r3(damagedUncharged),
        // A cancelled challan brought everything back to the store it left;
        // one waiting for approval has not left at all.
        stillOutQty: c.status === 'CANCELLED' || c.status === 'PENDING_APPROVAL' ? 0 : Math.max(0, r3(sent - settled)),
        returnNumbers: [...new Set(l.returnLines.map((r) => r.jobWorkReturn.returnNumber))],
        // Each receipt once, for cancelling one entered by mistake.
        returns: [...new Map(l.returnLines.map((r) => [r.jobWorkReturn.id, { id: r.jobWorkReturn.id, returnNumber: r.jobWorkReturn.returnNumber, receiveNumber: r.jobWorkReturn.receiveNumber }])).values()],
        lastReturnAt: dates.length ? new Date(Math.max(...dates)) : null,
        // Each return on its own day, for charting what came back when.
        settledBy: l.returnLines.map((r) => ({ at: r.jobWorkReturn.returnDate, qty: Number(r.consumedQty) })),
      }
    }),
  )

  res.json({ success: true, data })
})

/**
 * The delivery challan that travels with our goods to a job worker.
 *
 * Rule 55 of the CGST Rules asks it to name both parties with their GSTIN and
 * address, and each item with its HSN, quantity and value — without it the
 * movement reads as a taxable sale. Everything the page prints comes in this
 * one call, letterhead included.
 */
router.get('/job-work/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await jobWorkChallanPrintData(prisma, req.params.id)
  if (!data) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data })
})

/**
 * What a job work challan prints, read through `db`: the print page's, and the
 * preview's inside the transaction its save runs in. Null when there is none.
 */
async function jobWorkChallanPrintData(db: Prisma.TransactionClient | typeof prisma, id: string) {
  const challan = await db.jobWorkChallan.findUnique({
    where: { id },
    include: {
      jobWorker: {
        select: {
          id: true, name: true, code: true, gstin: true, phone: true, address: true,
          city: true, state: true, stateCode: true, pincode: true,
        },
      },
      fromWarehouse: { select: { id: true, name: true, address: true } },
      toWarehouse: { select: { id: true, name: true } },
      sentBy: { select: { id: true, name: true } },
      cancelledBy: { select: { id: true, name: true } },
      valueApprovedBy: { select: { id: true, name: true } },
      closedBy: { select: { id: true, name: true } },
      fromJobWorker: {
        select: { id: true, name: true, gstin: true, address: true, city: true, state: true, stateCode: true, pincode: true },
      },
      so: { select: { id: true, soNumber: true, customerPORef: true } },
      mo: { select: { id: true, moNumber: true } },
      // The job work order it went out on (R49): its number, process and due back.
      order: { select: { orderNumber: true, expectedBy: true, operation: { select: { name: true } } } },
      lines: {
        include: {
          item: itemLineSelect,
          ...whoseInclude,
          // The material's owner — the principal — in full, for the challan.
          ownerCustomer: {
            select: {
              id: true, name: true, gstin: true, pan: true, phone: true, billingAddress: true, billingCity: true,
              billingState: true, billingStateCode: true, billingPincode: true,
            },
          },
          rolls: { orderBy: { sortOrder: 'asc' } },
          sources: {
            select: { qty: true, parentLine: { select: { challan: { select: { challanNumber: true, challanDate: true } } } } },
          },
        },
      },
    },
  })
  if (!challan) return null
  // A rework challan prints the first challan it is a rework of (docs/15 §9 E).
  const reworkOf = challan.purpose === 'REWORK' && challan.reworkOfReturnId ? (await firstChallanOf(db, challan.id)).challanNumber : null
  // Each roll's own sticker, read from the sticker that went (a part sent is its cut piece), so a
  // challan saved before the snapshot was put right still prints the right number (owner, 16 Dec 2026).
  // Read through `db`: inside a preview's dry run, a roll only partly sent gets a new sticker split
  // right there in the same transaction, and only `db` (not a separate `prisma` call) can see it yet.
  const packageIds = challan.lines.flatMap((l) => l.rolls.map((r) => r.packageId).filter((x): x is string => !!x))
  const packages = packageIds.length ? await db.stockPackage.findMany({ where: { id: { in: packageIds } }, select: { id: true, code: true, barcode: true } }) : []
  const byId = new Map(packages.map((p) => [p.id, p]))
  // A roll sent ahead of older ones on the rack: the store manager's reason, as its sticker's history keeps it (FIFO).
  const skipped = packageIds.length
    ? await db.stockPackageMove.findMany({ where: { packageId: { in: packageIds }, referenceId: challan.id, fifoReason: { not: null } }, select: { packageId: true, fifoReason: true } })
    : []
  const fifoOf = new Map(skipped.map((m) => [m.packageId, m.fifoReason]))
  const lines = challan.lines.map((l) => ({
    ...l,
    rolls: l.rolls.map((r) => {
      const p = r.packageId ? byId.get(r.packageId) : undefined
      return { ...r, packageCode: p?.code ?? null, ownBarcode: r.customerGrnId ? r.barcode : (p?.barcode ?? null), fifoReason: (r.packageId && fifoOf.get(r.packageId)) || null }
    }),
  }))
  // What has come back against it, line by line and sticker by sticker (1 Jan 2027); none on a challan with nothing back.
  const tracking = challan.status === 'CANCELLED' || challan.status === 'PENDING_APPROVAL' ? null : await challanTracking(db, challan)

  const header = await getPrintHeader('JW')
  return { ...header, challan: { ...challan, lines, reworkOf, tracking } }
}

/**
 * POST /api/inventory/job-work/preview — the challan as it will print, before
 * it is saved (16 Dec 2026, preview before save): the form's own save runs and
 * is rolled back (lib/dryRun), so nothing is kept — no challan, no order, no
 * job worker's store, no stock moved, no number. What the save would refuse
 * (stock, an older roll picked without a reason) is refused here, before the
 * preview. The challan's number reads "Assigned on save", and so does its
 * order's when the save would make the order. One known trace: a roll only
 * partly sent takes a new sticker code from a sequence a rollback does not
 * give back, so a preview of one leaves a gap in sticker codes.
 */
router.post('/job-work/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createJobWorkChallanSchema.parse(req.body)
  await assertNotSavedAlready(req.body, 'JOB_WORK_CHALLAN')
  await assertQtyFitsUnits(prisma, data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Sent' })))
  await assertWhyNotScanned(prisma, data)
  // For an MO: its request, as the save resolves it (owner, 2 Jan 2027).
  const { orderForMoSend } = await import('../services/moJobWorkOut.service')
  let onRequest = !!data.orderId
  const sheet = await dryRun(async (tx) => {
    const mo = await orderForMoSend(tx, data, req.user)
    onRequest = !!mo.data.orderId
    return jobWorkChallanPrintData(tx, (await createJobWorkChallan(tx, mo.data, req.user?.id ?? null, req.user)).id)
  })
  if (!sheet) throw new AppError('The preview could not be prepared.', 500, 'NO_PREVIEW')
  const order = sheet.challan.order && !onRequest ? { ...sheet.challan.order, orderNumber: PREVIEW_NUMBER } : sheet.challan.order
  res.json({ success: true, data: { ...sheet, challan: { ...sheet.challan, challanNumber: PREVIEW_NUMBER, order } } })
})

router.get('/job-work/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const row = await prisma.jobWorkChallan.findUnique({
    where: { id: req.params.id },
    include: jobWorkInclude,
  })
  if (!row) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
  res.json({ success: true, data: row })
})

/**
 * How much of each challan line is still out, counted from the returns rather
 * than kept as a running total on the line — the same reasoning as the purchase
 * order's received quantity. A counter and the documents it counts drift apart
 * the first time one is cancelled.
 */
export async function stillOut(tx: Prisma.TransactionClient, challanId: string) {
  const challan = await tx.jobWorkChallan.findUnique({
    where: { id: challanId },
    include: { lines: { include: { item: { select: { name: true, ...ITEM_SHADE } } } } },
  })
  if (!challan) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')

  const sums = await tx.jobWorkReturnLine.groupBy({
    by: ['challanLineId'],
    // A cancelled receipt settles nothing: what it said came back is out again.
    where: { challanLineId: { in: challan.lines.map((l) => l.id) }, jobWorkReturn: { cancelledAt: null } },
    _sum: { consumedQty: true },
  })
  // Sent on to another job worker counts as settled here — waiting or sent.
  const onward = await tx.jobWorkChallanSource.groupBy({
    by: ['parentLineId'],
    where: { parentLineId: { in: challan.lines.map((l) => l.id) }, line: { challan: { status: { not: 'CANCELLED' } } } },
    _sum: { qty: true },
  })
  const consumed = new Map(sums.map((s) => [s.challanLineId, Number(s._sum.consumedQty ?? 0)]))
  for (const o of onward) consumed.set(o.parentLineId, round3((consumed.get(o.parentLineId) ?? 0) + Number(o._sum.qty ?? 0)))

  return challan.lines.map((l) => ({
    line: l,
    consumed: consumed.get(l.id) ?? 0,
    outstanding: round3(Number(l.qty) - (consumed.get(l.id) ?? 0)),
  }))
}

/**
 * A challan's status from what is still out: after material on it was sent on
 * to another job worker, or that onward challan was cancelled. One closed by
 * hand, cancelled or still waiting keeps its status.
 */
async function settleStatus(tx: Prisma.TransactionClient, challanId: string) {
  const c = await tx.jobWorkChallan.findUnique({ where: { id: challanId }, select: { status: true, closedAt: true } })
  if (!c || c.status === 'CANCELLED' || c.status === 'PENDING_APPROVAL' || c.closedAt) return
  const after = await stillOut(tx, challanId)
  const anyOut = after.some((o) => o.outstanding > 0)
  const anyBack = after.some((o) => o.consumed > 0)
  await tx.jobWorkChallan.update({ where: { id: challanId }, data: { status: anyOut ? (anyBack ? 'PARTLY_BACK' : 'SENT') : 'CLOSED' } })
}

/** The challans the lines of an onward challan were sent on from. */
async function parentChallansOf(tx: Prisma.TransactionClient, challanId: string) {
  const rows = await tx.jobWorkChallanSource.findMany({
    where: { line: { challanId } },
    select: { parentLine: { select: { challanId: true } } },
  })
  return [...new Set(rows.map((r) => r.parentLine.challanId))]
}

/**
 * A receipt as the route's body says it, and what Receive back and Close by hand add that no
 * body may: each line's excess loss, why damaged, and what is written off as lost (D2).
 */
type JobWorkReturnIn = Omit<z.infer<typeof createJobWorkReturnSchema>, 'lines'> & {
  /** Booked by Settle (job work Part 5): what was used, returned, consumed beyond and lost — no goods arrived. */
  settlement?: boolean
  lines: Array<
    z.infer<typeof createJobWorkReturnSchema>['lines'][number] & {
      excessLossQty?: number
      damagedReasonId?: string | null
      damagedPaidBy?: LossPaidBy | null
      lostQty?: number
      lostReasonId?: string | null
      lostPaidBy?: LossPaidBy | null
      /** Rejected on Receive back (no inspection on the order): why, and who pays. */
      rejectReasonId?: string | null
      rejectPaidBy?: LossPaidBy | null
      /** What the pieces weighed, on an order priced per kg of pieces. */
      weightKg?: number | null
      /** Came back by sticker: each roll's damage and each short lost, with its own reason and so who pays. */
      claims?: Array<{ kind: 'DAMAGED' | 'LOST'; qty: number; reasonId: string; paidBy: LossPaidBy }>
      /** Received by count, and why (docs/15 §24 B11). */
      byCountQty?: number
      byCountReason?: JobWorkByCountReason | null
      /** Came back by sticker: what happens to the line's stickers, carried out after the stock is written. */
      stickerPlan?: { plan: StickerPlan; line: StickerLine }
      /** Counted in a pack (job work Part 4): the pack and what one holds, for the print. */
      uomId?: string | null
      uomFactor?: number | null
      /** Short in transit, and why (Part 4). */
      shortReasonId?: string | null
      /** Used in the pieces the job worker made and sent back, by the BOM (Settle, Part 5). */
      usedQty?: number
    }
  >
}

/** The database half of the route below, so it can run inside any transaction (and a rolled-back test). */
export async function createJobWorkReturn(tx: Prisma.TransactionClient, data: JobWorkReturnIn, userId: string | null) {
  const when = data.returnDate ?? new Date()

  // One return against a challan at a time: two saved together would each see
  // the same balance still out and settle more than was sent.
  await lockChallans(tx, [data.challanId])
  const challan = await tx.jobWorkChallan.findUnique({
    where: { id: data.challanId },
    include: { lines: { include: { item: { select: { name: true } } } }, jobWorker: true, order: { select: { inspectionRequired: true, moScope: true } } },
  })
  if (!challan) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
  // On an order that is inspected, what comes back waits in the hold — stock grade Q,
  // "To inspect" — until inspected (docs/15 §3, R24). Nothing issues, moves or sells it.
  // An order's own job work is always inspected (job work Part 4).
  const hold = isInspected(challan.order)
  if (challan.cancelledAt) {
    throw new AppError(
      `${challan.challanNumber} was cancelled, so nothing can come back against it.`,
      400,
      'CHALLAN_CANCELLED',
    )
  }
  if (challan.status === 'PENDING_APPROVAL') {
    throw new AppError(`${challan.challanNumber} is still waiting for approval — nothing has gone out on it yet.`, 400, 'NOT_SENT')
  }

  const outstanding = new Map(
    (await stillOut(tx, challan.id)).map((o) => [o.line.id, o]),
  )
  // Something other than what was sent came back: it comes into stock as a colour and size, not a parent.
  await assertNoVariantParents(tx, data.lines.filter((l) => l.itemId !== outstanding.get(l.challanLineId)?.line.itemId).map((l) => l.itemId))

  // Check every line before writing anything, so a return does not book
  // three lines in and then refuse the fourth. Two rows against the same
  // challan line are added up first: each alone may fit, together not.
  const settling = new Map<string, number>()
  for (const line of data.lines) settling.set(line.challanLineId, round3((settling.get(line.challanLineId) ?? 0) + line.consumedQty))
  for (const line of data.lines) {
    const o = outstanding.get(line.challanLineId)
    if (!o) {
      throw new AppError(
        `One of those lines is not on ${challan.challanNumber}.`,
        400,
        'LINE_NOT_ON_CHALLAN',
      )
    }
    // The same thing back: every piece settled is good, rejected, damaged,
    // wasted or lost. "600 sent, 597 back" must say where the other 3 went.
    if (line.itemId === o.line.itemId) {
      const accounted = round3(line.receivedQty + (line.unworkedQty ?? 0) + (line.rejectedQty ?? 0) + (line.damagedQty ?? 0) + (line.wastedQty ?? 0) + (line.lostQty ?? 0) + (line.usedQty ?? 0))
      if (accounted !== round3(line.consumedQty)) {
        throw new AppError(
          `${nameWithShade(o.line.item)}: ${line.usedQty ? `${line.usedQty} used + ` : ''}${line.receivedQty} good + ${line.rejectedQty ?? 0} rejected + ${line.damagedQty ?? 0} damaged + ${line.wastedQty ?? 0} wasted${line.lostQty ? ` + ${line.lostQty} lost` : ''} is ${accounted}, but ${line.consumedQty} is being settled. They have to add up.`,
          400,
          'RETURN_NOT_ACCOUNTED',
        )
      }
    }
    const total = settling.get(line.challanLineId) ?? 0
    if (total > o.outstanding) {
      throw new AppError(
        o.outstanding > 0
          ? `${nameWithShade(o.line.item)}: only ${o.outstanding} is still out at ${challan.jobWorker.name}, and you are settling ${total}.`
          : `${nameWithShade(o.line.item)}: everything sent has already come back.`,
        400,
        'OVER_RETURN',
      )
    }
  }

  const returnNumber = await nextDocumentNumber(tx, 'JWR', when)

  const created = await tx.jobWorkReturn.create({
    data: {
      returnNumber,
      challanId: challan.id,
      jobWorkerId: challan.jobWorkerId,
      noDocumentReason: data.noDocumentReason?.trim() || null,
      returnDate: when,
      vehicleNo: data.vehicleNo ?? null,
      lrNumber: data.lrNumber ?? null,
      theirChallanNo: data.theirChallanNo ?? null,
      theirChallanDate: data.theirChallanDate ?? null,
      eWayBillNo: data.eWayBillNo?.trim() || null,
      notes: data.notes ?? null,
      receivedById: userId,
      settlement: data.settlement ?? false,
      lines: {
        create: data.lines.map((l) => ({
          challanLineId: l.challanLineId,
          consumedQty: l.consumedQty,
          itemId: l.itemId,
          receivedQty: l.receivedQty,
          wastedQty: l.wastedQty ?? 0,
          usedQty: l.usedQty ?? 0,
          excessLossQty: l.excessLossQty ?? 0,
          damagedQty: l.damagedQty ?? 0,
          damagedReasonId: l.damagedReasonId ?? null,
          damagedPaidBy: l.damagedPaidBy ?? null,
          lostQty: l.lostQty ?? 0,
          lostReasonId: l.lostReasonId ?? null,
          lostPaidBy: l.lostPaidBy ?? null,
          rejectedQty: l.rejectedQty ?? 0,
          rejectReasonId: l.rejectReasonId ?? null,
          rejectPaidBy: l.rejectPaidBy ?? null,
          weightKg: l.weightKg ?? null,
          warehouseId: l.warehouseId,
          notes: l.notes ?? null,
          orderLineId: l.orderLineId ?? outstanding.get(l.challanLineId)?.line.orderLineId ?? null,
          theirQty: l.theirQty ?? null,
          unworkedQty: l.unworkedQty ?? 0,
          actualUseReason: l.actualUseReason?.trim() || null,
          inspectionStatus: hold && l.receivedQty > 0 ? 'TO_INSPECT' : 'NOT_REQUIRED',
          byCountQty: l.byCountQty ?? 0,
          byCountReason: l.byCountReason ?? null,
          uomId: l.uomId ?? null,
          uomFactor: l.uomFactor ?? null,
          shortReasonId: l.shortReasonId ?? null,
        })),
      },
    },
    include: { lines: true },
  })
  // Goods came back the old way (Part F): an order already filled in is to be checked again. Settle's bookings are not.
  if (!data.settlement && data.lines.some((l) => l.receivedQty > 0 || (l.rejectedQty ?? 0) > 0 || (l.damagedQty ?? 0) > 0)) {
    const { markReceivedOldWay } = await import('../services/jobWork/oldWay')
    await markReceivedOldWay(tx, challan.id)
  }

  // Each order line's terms for charging (Phase 4), read once.
  const termsOf = new Map<string, ChargeTerms>()
  const termsFor = async (orderLineId: string | null) => {
    if (!orderLineId) return null
    if (!termsOf.has(orderLineId)) termsOf.set(orderLineId, await chargeTerms(tx, orderLineId))
    return termsOf.get(orderLineId)!
  }
  for (const line of created.lines) {
    const o = outstanding.get(line.challanLineId)!
    // Came back by sticker (docs/15 §24): the stock moves leave the stickers to the plan, which moves exactly the ones named.
    const byRolls = data.lines.find((x) => x.challanLineId === line.challanLineId && x.stickerPlan)?.stickerPlan ?? null
    const consumed = Number(line.consumedQty)
    const received = Number(line.receivedQty)
    const damaged = Number(line.damagedQty)
    const lineTerms = await termsFor(line.orderLineId)
    // Washed by the kg: this line's pieces are charged at what they weighed.
    const terms = lineTerms ? { ...lineTerms, kgPerPiece: kgPerPieceOf(line) } : null
    // Whose it was going out is whose it is coming back: a customer's
    // panels return as theirs, at no value of ours.
    const owner = { ownership: o.line.ownership, ownerCustomerId: o.line.ownerCustomerId }
    const theirs = o.line.ownership === 'CUSTOMER_OWNED'
    // The share it went out on (multi-brand phase 5), both ways.
    const share = theirs ? null : await jobWorkShare(tx, challan.id, challan.toWarehouseId, o.line)

    /*
     * A line sent with its rolls picked and coming back by quantity (22 Dec 2026): what was used comes off those
     * rolls at the job worker's — not the oldest stickers there, which may be another challan's — so the rolls that
     * come back below are the ones that went. Left to the stock service as before when the rolls cannot cover it.
     */
    const sentRolls =
      !byRolls && !o.line.sizeId
        ? (await tx.jobWorkChallanRoll.findMany({ where: { lineId: o.line.id, packageId: { not: null } }, select: { packageId: true } })).map((r) => r.packageId!)
        : []
    const rollsThere = sentRolls.length
      ? await tx.stockPackage.findMany({
          where: { id: { in: sentRolls }, warehouseId: challan.toWarehouseId, status: 'IN_STOCK', itemId: o.line.itemId },
          orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
          select: { id: true },
        })
      : []
    const ownRolls = rollsThere.length > 0 && (await tx.stockPackage.aggregate({ where: { id: { in: rollsThere.map((r) => r.id) } }, _sum: { qty: true } }))._sum.qty?.toNumber()! + 0.0005 >= consumed

    // What was used up leaves the unit's floor. The stock service prices
    // this at the running average, which is what it left our store at.
    const out = await recordMovement(tx, {
      brandId: share,
      itemId: o.line.itemId,
      warehouseId: challan.toWarehouseId,
      ...owner,
      sizeId: o.line.sizeId,
      transactionType: 'PRODUCTION',
      direction: 'OUT',
      qty: consumed,
      referenceType: 'JOB_WORK_RETURN',
      referenceId: created.id,
      transactionDate: when,
      notes: `${returnNumber} against ${challan.challanNumber}`,
      ...(byRolls || ownRolls ? { stickers: 'caller' as const } : {}),
    })
    if (ownRolls) {
      let left = consumed
      for (const r of rollsThere) {
        if (left <= 0.0005) break
        const pkg = await lockPackage(tx, r.id)
        const take = round3(Math.min(Number(pkg.qty), left))
        if (take <= 0.0005) continue
        await takeFromPackage(tx, pkg, take, { referenceType: 'JOB_WORK_RETURN', referenceId: created.id, referenceNumber: returnNumber, notes: `${returnNumber}: used at ${challan.jobWorker.name} on ${challan.challanNumber}`, userId })
        left = round3(left - take)
      }
    }
    // What the input used was worth as it left the unit's floor, to the paisa: its parts, when the
    // movement out split (the last piece carrying the remainder), not just the first part's rate.
    const usedValue = out.parts.reduce((t, p) => t + p.qty * p.unitRate, 0)
    const usedRate = consumed > 0 ? usedValue / consumed : out.unitRate
    // What the job worker answers for: our goods at what they left at; a customer's — nothing of ours — at
    // the value their challan carried (rule 55), so their material spoiled or lost there is charged too.
    const claimRate = theirs ? Number(o.line.declaredUnitValue ?? 0) : usedRate
    // Excess loss, at the rate it left the unit's floor: frozen for the debit note, and proposed (R35, R37).
    if (Number(line.excessLossQty) > 0) {
      const excessValue = round2(Number(line.excessLossQty) * claimRate)
      await tx.jobWorkReturnLine.update({ where: { id: line.id }, data: { excessLossValue: excessValue } })
      if (terms && claimRate > 0) await propose(tx, { terms, kind: 'EXCESS_LOSS', qty: Number(line.excessLossQty), valuePerUnit: claimRate, amount: excessValue, returnLineId: line.id })
    }
    // By sticker, each roll's damage and each short lost carries its own reason: charged group by group
    // when they add up to the line, else by the line's one reason.
    const claims = data.lines.find((x) => x.challanLineId === line.challanLineId && x.claims)?.claims ?? []
    const groupsOf = (kind: 'DAMAGED' | 'LOST', total: number) => {
      const g = claims.filter((c) => c.kind === kind)
      return g.length && Math.abs(g.reduce((t, c) => t + c.qty, 0) - total) < 0.0005 ? g : null
    }
    // Written off as lost (close by hand, D2): the job worker pays when the reason says so.
    const lostGroups = groupsOf('LOST', Number(line.lostQty))
    if (Number(line.lostQty) > 0 && terms && claimRate > 0) {
      for (const g of lostGroups ?? [{ qty: Number(line.lostQty), reasonId: line.lostReasonId, paidBy: line.lostPaidBy }]) {
        if (g.paidBy === 'VENDOR') await propose(tx, { terms, kind: 'LOST', qty: g.qty, valuePerUnit: claimRate, returnLineId: line.id, reasonId: g.reasonId })
      }
    }

    const rejected = Number(line.rejectedQty)
    /*
     * The same material back by quantity goes back on the stickers it went out on (22 Dec 2026, the owner: same sticker
     * for life): the challan took them down, and each one's history names it. The last taken from first; what none can
     * take gets new stickers, on the lot it went out on. Not what came back by sticker (moved as itself), held to
     * inspect, or a garment by size (its tags and bundles trace it).
     */
    const sameBack = !byRolls && !o.line.sizeId
    // Taken down when it went (the challan's labels window), or at the job worker's by this return itself (rolls sent with it).
    const takenBy = [
      { referenceType: 'JOB_WORK_CHALLAN', referenceIds: [challan.id] },
      { referenceType: 'JOB_WORK_RETURN', referenceIds: [created.id] },
    ]
    const putBack = async (qty: number) =>
      sameBack
        ? putBackOnStickers(tx, {
            takenBy,
            itemId: o.line.itemId,
            ...owner,
            brandId: share,
            warehouseId: line.warehouseId,
            qty,
            by: { referenceType: PUT_BACK_REF.JOB_WORK_RETURN, referenceId: created.id, referenceNumber: returnNumber, notes: `${returnNumber}: back from ${challan.jobWorker.name} on ${challan.challanNumber}, on its own sticker` },
            userId,
          })
        : null
    const lotSent = sameBack ? await lotTakenBy(tx, takenBy, o.line.itemId) : null
    // Input back as itself, unworked: into our store as it went, at what it left at (R22).
    const unworked = Number(line.unworkedQty)
    if (unworked > 0) {
      await recordMovement(tx, {
        batchNumber: lotSent,
        brandId: share,
        itemId: o.line.itemId,
        warehouseId: line.warehouseId,
        ...owner,
        sizeId: o.line.sizeId,
        transactionType: 'PRODUCTION',
        direction: 'IN',
        qty: unworked,
        parts: theirs ? [{ qty: unworked, unitRate: 0 }] : partsForValue(unworked, round2(unworked * usedRate)),
        referenceType: 'JOB_WORK_RETURN',
        referenceId: created.id,
        transactionDate: when,
        notes: `${returnNumber}: back unworked from ${challan.jobWorker.name}`,
      })
      await putBack(unworked)
    }
    if (received > 0 || rejected > 0 || damaged > 0) {
    // Whatever arrived comes into our store, carrying the value of the
    // material it was made from. Forty metres at ₹200 returning as three
    // hundred panels makes each panel worth ₹26.6667 (to four places), and
    // they come in at ₹8,000.00 exactly — 299 at ₹26.67 and the last at
    // ₹25.67 — so the mill's stock value does not move because cloth was cut. Damaged pieces take their
    // share of that value with them — it is what the job worker is charged
    // for — rather than loading it onto the good ones. Process loss within
    // the norm is absorbed into the good pieces; loss above it (excess loss,
    // for the job worker's bill) takes its own value out, as damaged pieces do;
    // unworked input went back as itself above (R25).
    // Lost input (close by hand) is not in what came back either: it left as lost, not into the pieces.
    // What Settle booked as used went into the garments, not into these pieces.
    const intoOthers = Number(line.usedQty)
    const carriedValue = round2((consumed - unworked - Number(line.excessLossQty) - Number(line.lostQty) - intoOthers) * usedRate)
    const pieces = received + rejected + damaged
    // A customer's piece carries nothing of ours into stock, but what it is worth to them is what is charged for it.
    const each = theirs ? round4(((consumed - unworked - Number(line.excessLossQty) - Number(line.lostQty) - intoOthers) * claimRate) / pieces) : round4(carriedValue / pieces)
    // Each part that comes in takes exactly its share of the value, at ledger rates to the paisa.
    const partsOf = (q: number) => (theirs ? [{ qty: q, unitRate: 0 }] : partsForValue(q, round2((carriedValue * q) / pieces)))
    // What one piece that came back is worth, frozen on the line: the debit note
    // for a damaged one charges this, not the metre rate of the cloth (R25, D1).
    await tx.jobWorkReturnLine.update({ where: { id: line.id }, data: { valuePerUnit: each > 0 ? each : null } })
    // Damaged there and not returned, and the job worker pays: proposed at that value (D1).
    if (damaged > 0 && terms && each > 0) {
      for (const g of groupsOf('DAMAGED', damaged) ?? [{ qty: damaged, reasonId: line.damagedReasonId, paidBy: line.damagedPaidBy }]) {
        if (g.paidBy === 'VENDOR') await propose(tx, { terms, kind: 'DAMAGED', qty: g.qty, valuePerUnit: each, returnLineId: line.id, reasonId: g.reasonId })
      }
    }
    const back = {
      brandId: share,
      itemId: line.itemId,
      warehouseId: line.warehouseId,
      ...owner,
      sizeId: line.itemId === o.line.itemId ? o.line.sizeId : null,
      transactionType: 'PRODUCTION' as const,
      direction: 'IN' as const,
      referenceType: 'JOB_WORK_RETURN',
      referenceId: created.id,
      transactionDate: when,
    }

    if (received > 0) {
      // No inspection on the order: the good pieces earn the job worker's charge now, and
      // carry it into their stock value (owner, 12 Dec 2026). Inspected: at inspection.
      const charge = !hold && terms ? chargeFor(terms, received) : null
      const add = !theirs && charge?.amount != null ? charge.amount : 0
      await recordMovement(tx, {
        ...back,
        qty: received,
        parts: add > 0 ? partsForValue(received, round2((carriedValue * received) / pieces) + add) : partsOf(received),
        ...(hold ? { grade: 'Q' } : {}),
        // The same material back, processed (washed, checked): on the lot it went out on, held to inspect or not.
        ...(line.itemId === o.line.itemId ? { batchNumber: lotSent } : {}),
        notes: `${returnNumber}: ${challan.process} at ${challan.jobWorker.name}${hold ? ' — to inspect' : ''}${add > 0 ? ` + ₹${add.toFixed(2)} job work charge` : ''}`,
      })
      if (line.itemId === o.line.itemId && !hold) await putBack(received)
      if (charge && terms) await recordCharge(tx, { terms, source: 'RECEIPT', pieces: received, returnLineId: line.id, warehouseId: line.warehouseId, grade: 'A', chargeDate: when, valueAdded: add })
    }
    // Came back but not passed: into the same store, held apart (grade R)
    // until someone decides — rework, back to the job worker, or written off.
    if (rejected > 0) {
      // As at inspection: rejected where we pay still earns the job worker's charge; where they pay, a debit-note proposal.
      const theyPay = !earnsCharge(line.rejectPaidBy)
      const charge = !hold && !theyPay && terms ? chargeFor(terms, rejected) : null
      const add = !theirs && charge?.amount != null ? charge.amount : 0
      await recordMovement(tx, {
        ...back,
        qty: rejected,
        parts: add > 0 ? partsForValue(rejected, round2((carriedValue * rejected) / pieces) + add) : partsOf(rejected),
        grade: 'R',
        notes: `${returnNumber}: rejected on return from ${challan.jobWorker.name}${add > 0 ? ` + ₹${add.toFixed(2)} job work charge` : ''}`,
      })
      if (charge && terms) await recordCharge(tx, { terms, source: 'RECEIPT', pieces: rejected, returnLineId: line.id, warehouseId: line.warehouseId, grade: 'R', chargeDate: when, valueAdded: add })
      if (theyPay && terms && each > 0) {
        await propose(tx, { terms, kind: 'REJECTED', qty: rejected, valuePerUnit: each, returnLineId: line.id, reasonId: line.rejectReasonId, warehouseId: line.warehouseId, grade: 'R' })
      }
    }
    }

    // The line's stickers, now the stock is written: back as themselves, cut, closed, made new (docs/15 §24).
    if (byRolls) {
      const backItem = await tx.item.findUniqueOrThrow({ where: { id: line.itemId }, select: { uom: { select: { symbol: true } } } })
      const by = userId ?? challan.sentById
      if (!by) throw new AppError('Say who received it back.', 400, 'NO_USER')
      await applyStickersBack(
        tx,
        {
          returnId: created.id,
          returnNumber,
          returnLineId: line.id,
          line: byRolls.line,
          jobWorkerName: challan.jobWorker.name,
          storeId: line.warehouseId,
          grade: hold ? 'Q' : 'A',
          spot: { itemId: line.itemId, ownership: o.line.ownership, ownerCustomerId: o.line.ownerCustomerId, brandId: share },
          unit: backItem.uom?.symbol ?? '',
          userId: by,
        },
        byRolls.plan,
      )
    }
  }

  // Closed only when nothing is still out. Counted again after the writes
  // rather than worked out from what we just did.
  const after = await stillOut(tx, challan.id)
  const anyOut = after.some((o) => o.outstanding > 0)
  const anyBack = after.some((o) => o.consumed > 0)

  await tx.jobWorkChallan.update({
    where: { id: challan.id },
    data: { status: anyOut ? (anyBack ? 'PARTLY_BACK' : 'SENT') : 'CLOSED' },
  })

  return {
    challan: await tx.jobWorkChallan.findUniqueOrThrow({
      where: { id: challan.id },
      include: jobWorkInclude,
    }),
    returnNumber,
    returnId: created.id,
  }
}

/**
 * POST /api/inventory/job-work/:id/returns/preview — what receiving back on
 * one challan will print, before it is saved (16 Dec 2026, preview before
 * save): the save runs and is rolled back (lib/dryRun), so nothing is kept and
 * no stickers are made; its receipt number reads "Assigned on save".
 */
/**
 * The one-challan receive was made for challans from before job work orders. On one that went out on
 * an order it keeps Receive back's rules: the order still open, their challan (or why none), only our
 * own stores, the item that went out coming back, stickered goods by their stickers, a challan of
 * theirs entered once.
 */
async function assertOneChallanReceiveFits(tx: Prisma.TransactionClient, data: z.infer<typeof createJobWorkReturnSchema>) {
  const c = await tx.jobWorkChallan.findUnique({
    where: { id: data.challanId },
    select: { challanNumber: true, jobWorkerId: true, order: { select: { id: true, orderNumber: true, status: true, source: true, mode: true } }, lines: { select: { id: true, itemId: true, item: { select: { name: true } } } } },
  })
  if (!c?.order) return
  const o = c.order
  if (o.source !== 'STORE') throw new AppError(`${o.orderNumber} is the Production Floor's: take it back on the floor.`, 409, 'NOT_STORE_ORDER')
  if (!['RELEASED', 'IN_PROGRESS', 'OPEN'].includes(o.status)) throw new AppError(`${o.orderNumber} is ${o.status.toLowerCase().replace('_', ' ')}.`, 409, 'ORDER_NOT_OPEN')
  if (!data.theirChallanNo?.trim() && (data.noDocumentReason?.trim().length ?? 0) < 5) {
    throw new AppError("Type their challan number — or, for an unregistered unit with no paper, say why there is none.", 400, 'THEIR_CHALLAN')
  }
  for (const id of [...new Set(data.lines.map((l) => l.warehouseId))]) await assertOurStore(tx, id, 'Goods back from job work')
  for (const l of data.lines) {
    const sent = c.lines.find((x) => x.id === l.challanLineId)
    if (sent && o.mode === 'SAME_ITEM' && l.itemId !== sent.itemId) {
      throw new AppError(`${sent.item.name} went out on ${c.challanNumber}, so only it comes back on this line — not another item.`, 400, 'ITEM_DIFFERS')
    }
  }
  const onStickers = [...(await stickerLines(tx, data.lines.map((l) => l.challanLineId))).values()].filter((x) => x.withStickers && x.open.length)
  if (onStickers.length) throw new AppError(`${c.challanNumber} went out on stickers: receive it on Receive back, roll by roll.`, 400, 'STICKERS_EXPECTED')
  await assertTheirChallanNew(tx, { jobWorkerId: c.jobWorkerId, theirChallanNo: data.theirChallanNo, on: data.returnDate ?? new Date(), orderIds: [o.id] })
}

router.post('/job-work/:id/returns/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createJobWorkReturnSchema.parse({ ...req.body, challanId: req.params.id })
  await assertNotSavedAlready(req.body, 'JOB_WORK_RETURN')
  await assertLineQtyFitsUnits(prisma, 'jobWorkLine', data.lines.map((l) => ({ lineId: l.challanLineId, qty: l.consumedQty, what: 'Used' })))
  await assertQtyFitsUnits(
    prisma,
    data.lines.flatMap((l) => [
      { itemId: l.itemId, qty: l.receivedQty, what: 'Came back' },
      { itemId: l.itemId, qty: l.wastedQty, what: 'Wasted' },
      { itemId: l.itemId, qty: l.damagedQty, what: 'Damaged' },
    ]),
  )
  const receive = await dryRun(async (tx) => {
    await assertOneChallanReceiveFits(tx, data)
    return receiveOf(tx, (await createJobWorkReturn(tx, data, req.user?.id ?? null)).returnNumber)
  })
  const header = await getPrintHeader('JWB')
  res.json({ success: true, data: { ...header, receive: unnumbered(receive) } })
})

/**
 * Goods coming back from an outside unit.
 *
 * Two movements per line, not one, because what comes back is often not what
 * went out: forty metres of fabric return as three hundred cut panels. The
 * material consumed leaves the job worker's balance and whatever arrived comes
 * into ours, and the value of the one carries into the other so nothing is
 * created or destroyed by the conversion. What the unit could not return at all
 * is named as waste rather than quietly absorbed.
 */
router.post(
  '/job-work/:id/returns',
  requirePermission(MODULE, 'create'),
  async (req: AuthRequest, res) => {
    const data = createJobWorkReturnSchema.parse({ ...req.body, challanId: req.params.id })
    await assertLineQtyFitsUnits(prisma, 'jobWorkLine', data.lines.map((l) => ({ lineId: l.challanLineId, qty: l.consumedQty, what: 'Used' })))
    await assertQtyFitsUnits(
      prisma,
      data.lines.flatMap((l) => [
        { itemId: l.itemId, qty: l.receivedQty, what: 'Came back' },
        { itemId: l.itemId, qty: l.wastedQty, what: 'Wasted' },
        { itemId: l.itemId, qty: l.damagedQty, what: 'Damaged' },
      ]),
    )
    // A double click or a retry saves it once (D11): the repeat gets the same receipt back.
    const once = await prisma.$transaction(
      (tx) =>
        onceFor(tx, requestIdOf(req.body), 'JOB_WORK_RETURN', req.user?.id ?? null, async () => {
          await assertOneChallanReceiveFits(tx, data)
          const r = await createJobWorkReturn(tx, data, req.user?.id ?? null)
          return { returnId: r.returnId, returnNumber: r.returnNumber, challanId: r.challan.id }
        }),
      { timeout: 60_000, maxWait: 20_000 },
    )
    const result = {
      returnId: once.result.returnId,
      returnNumber: once.result.returnNumber,
      challan: await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: once.result.challanId }, include: jobWorkInclude }),
    }

    if (!once.repeat) {
      await writeAuditLog(req, {
        module: MODULE,
        action: 'CREATE',
        entityType: 'JobWorkReturn',
        entityId: result.returnId,
        after: result.challan,
      })
    }

    const made = await autoStickers({ sourceType: 'JOB_WORK_RETURN', sourceId: result.returnId }, req.user?.id ?? null)
    res.status(201).json({
      success: true,
      message:
        (result.challan.status === 'CLOSED'
          ? `${result.returnNumber} saved. Everything sent on ${result.challan.challanNumber} is now back.`
          : `${result.returnNumber} saved. Some of ${result.challan.challanNumber} is still out.`) + stickersNote(made.count),
      data: result.challan,
      made,
      // So the screen can offer stickers for what came back.
      returnId: result.returnId,
    })
  },
)

/**
 * Material back from the floor: what was issued on a requisition and not used.
 * Goes back into stock as whoever's it was, at the rate it left at, and is
 * kept on the line as returned so the order's issued figure is what it used.
 */
export async function returnFromFloor(
  tx: Prisma.TransactionClient,
  mrId: string,
  data: z.infer<typeof floorReturnSchema>,
  userId: string | null,
  /** putBack: false for an end-bit scanned back, which goes back on its own sticker by itself. */
  opts: { putBack?: boolean } = {},
) {
  await tx.$queryRaw`SELECT id FROM ld_erp.material_requisitions WHERE id = ${mrId} FOR UPDATE`
  const mr = await tx.materialRequisition.findUnique({
    where: { id: mrId },
    include: {
      lines: { include: { item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } } },
      department: { select: { name: true } },
      mo: { select: { brandId: true } },
    },
  })
  if (!mr) throw new AppError('Requisition not found', 404, 'NOT_FOUND')
  const back: string[] = []
  // Checked line by line first, then split by the share each part goes back
  // to (multi-brand phase 5): the shares it was issued from, the MO's brand
  // first, each at its own issue rate.
  type Part = { lineId: string; itemId: string; warehouseId: string; ownership: (typeof mr.lines)[number]['ownership']; ownerCustomerId: string | null; brandId: string | null; qty: number; rate: number }
  const parts: Part[] = []
  for (const r of data.lines) {
    const line = mr.lines.find((l) => l.id === r.lineId)
    if (!line) throw new AppError(`One of those lines is not on ${mr.mrNumber}`, 400, 'BAD_LINE')
    const open = round3(Number(line.issuedQty) - Number(line.returnedQty))
    if (r.qty > open + 1e-9) {
      throw new AppError(
        open > 0
          ? `${nameWithShade(line.item)}: only ${open} was issued and not yet returned, and ${r.qty} is coming back.`
          : `${nameWithShade(line.item)}: nothing issued on ${mr.mrNumber} is left to return.`,
        400,
        'MORE_THAN_ISSUED',
      )
    }
    const wh = await tx.warehouse.findUnique({ where: { id: r.warehouseId }, select: { isActive: true, name: true } })
    if (!wh?.isActive) throw new AppError('That store is not in use', 400, 'BAD_WAREHOUSE')
    // At the rate it went out at: what this requisition's issues of it, share by share, were carried at.
    const shares = await returnShares(tx, {
      mrId: mr.id,
      itemId: line.itemId,
      ownership: line.ownership,
      ownerCustomerId: line.ownerCustomerId,
      qty: r.qty,
      brandFirst: line.ownership === 'OWNED' ? (mr.mo?.brandId ?? null) : null,
    })
    for (const p of shares) {
      parts.push({
        lineId: line.id,
        itemId: line.itemId,
        warehouseId: r.warehouseId,
        ownership: line.ownership,
        ownerCustomerId: line.ownerCustomerId,
        brandId: line.ownership === 'OWNED' ? p.brandId : null,
        qty: p.qty,
        rate: line.ownership === 'CUSTOMER_OWNED' ? 0 : p.rate,
      })
    }
    back.push(`${round3(r.qty)} ${line.item.uom?.symbol ?? ''} ${nameWithShade(line.item)} into ${wh.name}`.replace(/\s+/g, ' '))
  }
  // A document of its own, so one return can be told from the next and cancelled alone.
  const returnNumber = await nextDocumentNumber(tx, 'FR', new Date())
  const doc = await tx.floorReturn.create({
    data: {
      returnNumber,
      mrId: mr.id,
      reason: data.reason ?? null,
      createdById: userId,
      lines: { create: parts.map((p) => ({ mrLineId: p.lineId, itemId: p.itemId, warehouseId: p.warehouseId, qty: p.qty, brandId: p.brandId })) },
    },
  })
  // What went back on the stickers it was issued from, and the lot each line's new stickers take for the rest.
  const putBack: Array<{ itemId: string; warehouseId: string; ownership: Part['ownership']; ownerCustomerId: string | null; put: number; codes: string[]; lotNo: string | null }> = []
  for (const p of parts) {
    await recordMovement(tx, {
      itemId: p.itemId,
      warehouseId: p.warehouseId,
      ownership: p.ownership,
      ownerCustomerId: p.ownerCustomerId,
      brandId: p.brandId,
      transactionType: 'RETURN',
      direction: 'IN',
      qty: p.qty,
      unitRate: Math.round(p.rate * 100) / 100,
      referenceType: 'MR_RETURN',
      referenceId: mr.id,
      notes: `${returnNumber}: back from ${mr.department.name} on ${mr.mrNumber}${data.reason ? `: ${data.reason}` : ''}`,
    })
    // Back on the stickers it was issued from, the last one taken from first (22 Dec 2026, the owner: same sticker for life).
    if (opts.putBack !== false) {
      const pb = await putBackOnStickers(tx, {
        takenBy: { referenceType: 'MATERIAL_REQUISITION', referenceIds: [mr.id] },
        itemId: p.itemId,
        ownership: p.ownership,
        ownerCustomerId: p.ownerCustomerId,
        brandId: p.brandId,
        warehouseId: p.warehouseId,
        qty: p.qty,
        by: { referenceType: PUT_BACK_REF.MR_RETURN, referenceId: doc.id, referenceNumber: returnNumber, notes: `${returnNumber}: back from ${mr.department.name} on ${mr.mrNumber}, on its own sticker` },
        userId,
      })
      putBack.push({ itemId: p.itemId, warehouseId: p.warehouseId, ownership: p.ownership, ownerCustomerId: p.ownerCustomerId, put: pb.put, codes: pb.codes, lotNo: pb.lotNo })
    }
  }
  for (const r of data.lines) {
    await tx.materialRequisitionLine.update({ where: { id: r.lineId }, data: { returnedQty: { increment: r.qty } } })
  }
  return {
    mrNumber: mr.mrNumber,
    back,
    returnNumber,
    returnId: doc.id,
    shares: parts.map((p) => ({ itemId: p.itemId, warehouseId: p.warehouseId, brandId: p.brandId, qty: p.qty })),
    putBack,
  }
}

/**
 * Takes back a floor return entered by mistake: what it put into the store
 * comes out again, its lines are no longer counted as returned, and its
 * stickers come off. Refused once what came back has been issued again or
 * sent on — the store would end up below what is on the rack.
 */
export async function cancelFloorReturn(tx: Prisma.TransactionClient, id: string, reason: string, userId: string | null) {
  await lockRow(tx, 'floorReturn', id)
  const fr = await tx.floorReturn.findUnique({
    where: { id },
    include: {
      lines: { include: { mrLine: { select: { id: true, ownership: true, ownerCustomerId: true, returnedQty: true, item: { select: { name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } } } } },
      mr: { select: { id: true, mrNumber: true } },
    },
  })
  if (!fr) throw new AppError('That floor return does not exist', 404, 'NOT_FOUND')
  if (fr.cancelledAt) throw new AppError(`${fr.returnNumber} is already cancelled.`, 400, 'ALREADY_CANCELLED')
  await lockRow(tx, 'requisition', fr.mrId)
  // End-bits that came back on their own sticker (docs/16 R15) go back on the floor with whoever returned them.
  await undoEndBitReturns(tx, { id: fr.id, returnNumber: fr.returnNumber }, reason, userId)
  // What it put back on the stickers it was issued from comes off them again (22 Dec 2026).
  await takeBackPutBacks(tx, { referenceType: PUT_BACK_REF.MR_RETURN, referenceId: fr.id, referenceNumber: fr.returnNumber }, { referenceType: 'MR_RETURN_CANCELLED', notes: `${fr.returnNumber} cancelled: ${reason}` }, userId)

  for (const l of fr.lines) {
    const qty = Number(l.qty)
    const ownership = l.mrLine.ownership
    const owner = l.mrLine.ownerCustomerId
    const unit = l.mrLine.item.uom?.symbol ?? ''
    // First in, first out: once more has gone out of the store since than it
    // held before this came back, what came back has been used.
    const [b] = await tx.$queryRaw<Array<{ before: number; outs: number }>>`
      SELECT
        COALESCE(SUM("inQty" - "outQty") FILTER (WHERE "createdAt" < ${fr.createdAt}), 0)::float8 AS before,
        COALESCE(SUM("outQty") FILTER (WHERE "createdAt" >= ${fr.createdAt}), 0)::float8 AS outs
      FROM ld_erp.stock_ledger
      WHERE "itemId" = ${l.itemId} AND "warehouseId" = ${l.warehouseId}
        AND ownership = ${ownership}::ld_erp."StockOwnership"
        AND "ownerCustomerId" IS NOT DISTINCT FROM ${owner}::text
        AND "brandId" IS NOT DISTINCT FROM ${l.brandId}::text
        AND "sizeId" IS NULL AND grade = 'A'`
    const used = round3(Math.min(qty, Math.max(0, Number(b.outs) - Number(b.before))))
    if (used > 0.0005) {
      throw new AppError(
        `${used} ${unit} of the ${nameWithShade(l.mrLine.item)} that came back on ${fr.returnNumber} has already gone out of the store again, so the return cannot be taken back. Correct the stock with a stock adjustment instead.`,
        409,
        'STOCK_ALREADY_USED',
      )
    }
    // Its own stickers come off first, whole ones made since it came back, so
    // taking the stock out does not take another roll's sticker down instead.
    const mine = await tx.stockPackage.findMany({
      where: {
        sourceType: 'MR_RETURN',
        sourceId: fr.mrId,
        itemId: l.itemId,
        warehouseId: l.warehouseId,
        ownership,
        ownerCustomerId: owner,
        status: 'IN_STOCK',
        brandId: l.brandId,
        createdAt: { gte: fr.createdAt },
      },
      select: { id: true, qty: true, initialQty: true, warehouseId: true },
      orderBy: { createdAt: 'asc' },
    })
    let left = qty
    for (const p of mine) {
      const q = Number(p.qty)
      if (Math.abs(q - Number(p.initialQty)) > 0.0005 || q > left + 0.0005) continue
      await tx.stockPackage.update({ where: { id: p.id }, data: { status: 'VOID', qty: 0 } })
      await tx.stockPackageMove.create({
        data: {
          packageId: p.id,
          type: 'VOIDED',
          qty: -q,
          balanceAfter: 0,
          warehouseId: p.warehouseId,
          referenceType: 'MR_RETURN_CANCELLED',
          referenceId: fr.mrId,
          referenceNumber: fr.returnNumber,
          notes: `${fr.returnNumber} cancelled: ${reason}`,
          createdById: userId,
        },
      })
      left = round3(left - q)
    }
    await recordMovement(tx, {
      itemId: l.itemId,
      warehouseId: l.warehouseId,
      ownership,
      ownerCustomerId: owner,
      transactionType: 'RETURN',
      direction: 'OUT',
      qty,
      referenceType: 'MR_RETURN_CANCELLED',
      referenceId: fr.mrId,
      notes: `${fr.returnNumber} cancelled: ${reason}`,
      earlierDate: 'move-up',
      brandId: l.brandId,
    })
    await tx.materialRequisitionLine.update({ where: { id: l.mrLineId }, data: { returnedQty: { decrement: qty } } })
  }
  return tx.floorReturn.update({
    where: { id: fr.id },
    data: { cancelledAt: new Date(), cancelledById: userId, cancelReason: reason },
    include: { mr: { select: { id: true, mrNumber: true } } },
  })
}

/** PATCH /api/inventory/floor-returns/:id/cancel — a floor return entered by mistake. */
router.patch('/floor-returns/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = cancelJobWorkChallanSchema.parse(req.body ?? {})
  const after = await prisma.$transaction((tx) => cancelFloorReturn(tx, req.params.id, reason, req.user?.id ?? null), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'FloorReturn', entityId: after.id, after })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'MaterialRequisition', entityId: after.mrId, after: { floorReturnCancelled: after.returnNumber, reason } })
  res.json({ success: true, message: `${after.returnNumber} cancelled: what it brought back is out of the store again, and ${after.mr.mrNumber} shows it as still with the floor.`, data: after })
})

/** GET /api/inventory/requisitions/:id/floor-returns — what has come back from the floor on it. */
router.get('/requisitions/:id/floor-returns', requirePermission(MODULE, 'view'), async (req, res) => {
  const rows = await prisma.floorReturn.findMany({
    where: { mrId: req.params.id },
    orderBy: { createdAt: 'desc' },
    include: {
      createdBy: { select: { name: true } },
      cancelledBy: { select: { name: true } },
      lines: { include: { mrLine: { select: { item: { select: { name: true, code: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } } } } } },
    },
  })
  const stores = new Map(
    (await prisma.warehouse.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => r.lines.map((l) => l.warehouseId)))] } }, select: { id: true, name: true } })).map((w) => [w.id, w.name]),
  )
  res.json({
    success: true,
    data: rows.map((r) => ({
      id: r.id,
      returnNumber: r.returnNumber,
      returnDate: r.returnDate,
      reason: r.reason,
      by: r.createdBy?.name ?? null,
      cancelledAt: r.cancelledAt,
      cancelledBy: r.cancelledBy?.name ?? null,
      cancelReason: r.cancelReason,
      lines: r.lines.map((l) => ({
        item: l.mrLine.item.name,
        code: l.mrLine.item.code,
        ...shadeOf(l.mrLine.item),
        unit: l.mrLine.item.uom?.symbol ?? '',
        qty: Number(l.qty),
        store: stores.get(l.warehouseId) ?? '',
      })),
    })),
  })
})

/**
 * PATCH /api/inventory/job-work/returns/:id/cancel
 *
 * A job-work receipt entered by mistake. What it brought into our store goes
 * out again, and what it settled is back at the job worker, still to come.
 * Refused once what came in has been used, or once the job worker has been
 * charged for damage on it — the debit note goes first.
 *
 * On a challan a manager closed by hand, any receipt cancelled (the one that
 * wrote the rest off, or an earlier one) opens it again: that undoes the
 * manager's close, so it takes the same right that closed it. Ordinary cancels
 * on an open challan stay with whoever may edit.
 */
export async function cancelJobWorkReturn(tx: Prisma.TransactionClient, id: string, reason: string, user: { id: string | null; canApprove: boolean }) {
  await lockRow(tx, 'jobWorkReturn', id)
  const before = await tx.jobWorkReturn.findUnique({
    where: { id },
    include: {
      lines: true,
      challan: {
        select: { id: true, challanNumber: true, closedAt: true, closedBy: { select: { name: true } }, jobWorker: { select: { name: true } } },
      },
      debitNotes: { where: { status: { notIn: ['CANCELLED', 'REJECTED'] } }, select: { noteNumber: true } },
    },
  })
  if (!before) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
  if (before.cancelledAt) throw new AppError(`${before.returnNumber} is already cancelled.`, 400, 'ALREADY_CANCELLED')
  const closedByHand = before.challan.closedAt
  if (closedByHand && !user.canApprove) {
    const day = closedByHand.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
    throw new AppError(
      `${before.challan.challanNumber} was closed by hand on ${day}${before.challan.closedBy ? ` by ${before.challan.closedBy.name}` : ''}. ` +
        `Cancelling ${before.returnNumber} would open it again, so it needs someone who may approve job work, as closing it did.`,
      403,
      'CLOSED_BY_HAND',
    )
  }
  if (before.debitNotes.length) {
    throw new AppError(
      `${before.debitNotes.map((d) => d.noteNumber).join(', ')} charges ${before.challan.jobWorker.name} for damage on ${before.returnNumber}. Cancel the debit note first.`,
      409,
      'CHARGED',
    )
  }
  // Inspected, it is no longer just a receipt (R26, E23): the inspection comes off first.
  const inspected = await tx.jobWorkInspection.findFirst({ where: { returnId: before.id, cancelledAt: null }, select: { inspectionNumber: true } })
  if (inspected) {
    throw new AppError(`${before.returnNumber} has been inspected (${inspected.inspectionNumber}), so it cannot be cancelled. Cancel the inspection first.`, 409, 'INSPECTED')
  }
  // Garments back from a complete outsource (job work Part 4): once through Incoming QC they are bundles on the floor.
  const onFloor = await tx.jobWorkPiecesLine.count({ where: { returnId: before.id, inspectionStatus: { not: 'TO_INSPECT' } } })
  if (onFloor) {
    throw new AppError(`The garments on ${before.returnNumber} have been through Incoming QC and are on the floor as bundles, so it cannot be cancelled.`, 409, 'INSPECTED')
  }
  const rework = await tx.jobWorkChallan.findFirst({ where: { reworkOfReturnId: before.id, status: { not: 'CANCELLED' } }, select: { challanNumber: true } })
  if (rework) throw new AppError(`Rework from ${before.returnNumber} went back on ${rework.challanNumber}. Cancel that challan first.`, 409, 'REWORK_SENT')
  // Its charges go with it, unless billed; its proposals too, unless a debit note was raised (Phase 4).
  await undoChargesOf(tx, { returnLineIds: before.lines.map((l) => l.id) }, before.returnNumber)
  // The challan's status is worked out again below: held while that happens (one lock order).
  await lockChallans(tx, [before.challanId])
  await assertStockUnused(tx, {
    referenceId: before.id,
    label: before.returnNumber,
    suggestion: 'Send what is left back on a new challan, or correct the stock with a stock adjustment.',
  })
  const why = `${before.returnNumber} cancelled: ${reason}`
  // Its stickers come off first, so taking the goods out does not take another receipt's down instead.
  await withdrawStickers(tx, { type: 'JOB_WORK_RETURN', id: before.id, ref: before.returnNumber }, why, user.id)
  // Rolls it took back by sticker go back as they were — at the job worker, closed ones open again,
  // pieces it cut put back (docs/15 §24 B6) — before the stock comes out, so nothing is taken oldest first.
  const balanceBefore = await stickerLines(tx, before.lines.map((l) => l.challanLineId))
  await undoStickersBack(tx, { returnId: before.id, returnNumber: before.returnNumber, userId: user.id })
  // What it put back on the stickers it went out on comes off them again (22 Dec 2026).
  await takeBackPutBacks(tx, { referenceType: PUT_BACK_REF.JOB_WORK_RETURN, referenceId: before.id, referenceNumber: before.returnNumber }, { referenceType: 'JOB_WORK_RETURN_CANCELLED', notes: why }, user.id)
  const rows = await tx.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: before.id }, orderBy: { createdAt: 'asc' } })
  // What came into our store goes out first; then what it settled is back on the unit's floor.
  for (const r of rows.filter((x) => Number(x.inQty) > 0)) {
    await recordMovement(tx, {
      brandId: r.brandId,
      itemId: r.itemId,
      warehouseId: r.warehouseId,
      sizeId: r.sizeId,
      grade: r.grade,
      ownership: r.ownership,
      ownerCustomerId: r.ownerCustomerId,
      transactionType: 'PRODUCTION',
      direction: 'OUT',
      qty: Number(r.inQty),
      referenceType: 'JOB_WORK_RETURN_CANCELLED',
      referenceId: before.id,
      notes: why,
      earlierDate: 'move-up',
    })
  }
  for (const r of rows.filter((x) => Number(x.outQty) > 0)) {
    await recordMovement(tx, {
      brandId: r.brandId,
      itemId: r.itemId,
      warehouseId: r.warehouseId,
      sizeId: r.sizeId,
      grade: r.grade,
      ownership: r.ownership,
      ownerCustomerId: r.ownerCustomerId,
      transactionType: 'PRODUCTION',
      direction: 'IN',
      qty: Number(r.outQty),
      unitRate: Number(r.unitRate ?? 0),
      referenceType: 'JOB_WORK_RETURN_CANCELLED',
      referenceId: before.id,
      notes: why,
      earlierDate: 'move-up',
    })
  }
  const cancelled = await tx.jobWorkReturn.update({
    where: { id: before.id },
    data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason: reason },
  })
  // Counted again without this receipt: the challan may be open again.
  const after = await stillOut(tx, before.challanId)
  const anyOut = after.some((o) => o.outstanding > 0)
  const anyBack = after.some((o) => o.consumed > 0)
  // Open again means no longer closed by hand: a challan that still says who closed
  // it and why would print as written off while it waits for goods.
  const reopened = anyOut && before.challan.closedAt != null
  await tx.jobWorkChallan.update({
    where: { id: before.challanId },
    data: {
      status: anyOut ? (anyBack ? 'PARTLY_BACK' : 'SENT') : 'CLOSED',
      ...(reopened ? { closedAt: null, closedById: null, closeReason: null } : {}),
    },
  })
  // A lump-sum order charged when it completed is not complete any more: its unbilled lump goes.
  const orderOf = (await tx.jobWorkChallan.findUnique({ where: { id: before.challanId }, select: { orderId: true } }))?.orderId
  if (orderOf) await (await import('../services/jobWork/settle.service')).undoLumpSumIfReopened(tx, orderOf)
  // The balance rule kept on its lines sent with stickers (docs/15 §24).
  await assertBalanceKept(tx, balanceBefore, before.challan.jobWorker.name)
  return { before, cancelled, reopened }
}

router.patch('/job-work/returns/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = cancelJobWorkChallanSchema.parse(req.body ?? {})
  const user = { id: req.user?.id ?? null, canApprove: userCan(req.user, MODULE, 'approve') }
  const result = await prisma.$transaction(
    async (tx) => {
      // The receipts one Receive back made share a receive number and are cancelled together,
      // in id order: all of them, or none when one cannot be.
      const one = await tx.jobWorkReturn.findUnique({ where: { id: req.params.id }, select: { id: true, receiveNumber: true, cancelledAt: true, challanId: true } })
      if (!one) throw new AppError('That receipt does not exist', 404, 'NOT_FOUND')
      const receipts =
        one.receiveNumber && !one.cancelledAt
          ? await tx.jobWorkReturn.findMany({ where: { receiveNumber: one.receiveNumber, cancelledAt: null }, orderBy: { id: 'asc' }, select: { id: true, challanId: true } })
          : [one]
      // Their challans and lines first, in id order, as every challan path does; then the receipts.
      await lockChallans(tx, receipts.map((r) => r.challanId))
      const together = receipts.map((r) => r.id)
      const done = []
      for (const id of together) done.push(await cancelJobWorkReturn(tx, id, reason, user))
      return { receiveNumber: one.receiveNumber, done }
    },
    { timeout: 60_000 },
  )
  for (const r of result.done) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkReturn', entityId: r.cancelled.id, before: r.before, after: { ...r.cancelled, cancelledWith: result.receiveNumber } })
    if (r.reopened) {
      await writeAuditLog(req, {
        module: MODULE,
        action: 'UPDATE',
        entityType: 'JobWorkChallan',
        entityId: r.before.challan.id,
        before: { closedAt: r.before.challan.closedAt, closedBy: r.before.challan.closedBy?.name ?? null },
        after: { closedAt: null, reopenedBy: r.before.returnNumber, reason },
      })
    }
  }
  const first = result.done[0]
  const challans = [...new Set(result.done.map((r) => r.before.challan.challanNumber))]
  const reopened = result.done.filter((r) => r.reopened).map((r) => r.before.challan.challanNumber)
  res.json({
    success: true,
    message:
      (result.done.length > 1
        ? `${result.receiveNumber} cancelled: ${result.done.map((r) => r.before.returnNumber).join(', ')}, saved together, are cancelled together. What they brought in is out of the store again, and ${challans.join(', ')} show it as still at ${first.before.challan.jobWorker.name}.`
        : `${first.before.returnNumber} cancelled. What it brought in is out of the store again, and ${first.before.challan.challanNumber} shows it as still at ${first.before.challan.jobWorker.name}.`) +
      (reopened.length ? ` ${reopened.join(', ')} ${reopened.length === 1 ? 'is' : 'are'} no longer closed by hand.` : ''),
    data: { ...first.cancelled, together: result.done.map((r) => r.before.returnNumber) },
  })
})

/** POST /api/inventory/requisitions/:id/return — leftover material back from the floor. */
router.post('/requisitions/:id/return', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = floorReturnSchema.parse(req.body)
  await assertLineQtyFitsUnits(prisma, 'mrLine', data.lines.map((l) => ({ lineId: l.lineId, qty: l.qty, what: 'Back from the floor' })))
  const result = await prisma.$transaction((tx) => returnFromFloor(tx, req.params.id, data, req.user?.id ?? null), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'MaterialRequisition', entityId: req.params.id, after: result })
  const mrLines = await prisma.materialRequisitionLine.findMany({
    where: { id: { in: data.lines.map((l) => l.lineId) } },
    select: { id: true, itemId: true, ownership: true, ownerCustomerId: true },
  })
  const lineOf = new Map(mrLines.map((l) => [l.id, l]))
  // Stickers are counted per requisition, so an earlier return's stickers
  // would use up this one's: each key is given what earlier returns already
  // have stickers for, plus what came back now.
  const back = new Map<string, { itemId: string; warehouseId: string; ownership: (typeof mrLines)[number]['ownership']; ownerCustomerId: string | null; qty: number; lotNo?: string | null }>()
  for (const l of data.lines) {
    const m = lineOf.get(l.lineId)
    if (!m) continue
    const k = [m.itemId, l.warehouseId, m.ownership, m.ownerCustomerId ?? ''].join('|')
    const had = back.get(k)
    if (had) had.qty = round3(had.qty + l.qty)
    else back.set(k, { itemId: m.itemId, warehouseId: l.warehouseId, ownership: m.ownership, ownerCustomerId: m.ownerCustomerId, qty: l.qty })
  }
  // What went back on its own sticker needs none; the rest takes the lot of the sticker it would have gone on.
  for (const pb of result.putBack) {
    const b = back.get([pb.itemId, pb.warehouseId, pb.ownership, pb.ownerCustomerId ?? ''].join('|'))
    if (!b) continue
    b.qty = round3(b.qty - pb.put)
    b.lotNo ??= pb.lotNo
  }
  for (const [k, b] of back) if (b.qty <= 0.0005) back.delete(k)
  for (const b of back.values()) {
    const before = await prisma.stockPackage.aggregate({
      where: { sourceType: 'MR_RETURN', sourceId: req.params.id, itemId: b.itemId, warehouseId: b.warehouseId, ownership: b.ownership, ownerCustomerId: b.ownerCustomerId, status: { not: 'VOID' } },
      _sum: { initialQty: true },
    })
    b.qty = round3(b.qty + Number(before._sum.initialQty ?? 0))
  }
  const made = await autoStickers({ sourceType: 'MR_RETURN', sourceId: req.params.id, lines: [...back.values()] }, req.user?.id ?? null)
  // Stickers for what went back into a brand's share are that brand's: where every
  // part of an item's return into a store went to one brand, its new stickers carry it.
  if (made.ids.length) {
    const byPlace = new Map<string, Set<string | null>>()
    for (const p of result.shares) {
      const k = `${p.itemId}|${p.warehouseId}`
      byPlace.set(k, (byPlace.get(k) ?? new Set()).add(p.brandId))
    }
    const fresh = await prisma.stockPackage.findMany({ where: { id: { in: made.ids } }, select: { id: true, itemId: true, warehouseId: true } })
    for (const pkg of fresh) {
      const said = byPlace.get(`${pkg.itemId}|${pkg.warehouseId}`)
      const only = said && said.size === 1 ? [...said][0] : null
      if (only) await prisma.stockPackage.update({ where: { id: pkg.id }, data: { brandId: only } })
    }
  }
  res.json({ success: true, message: `${result.returnNumber}: back from the floor on ${result.mrNumber}: ${result.back.join(', ')}.${stickersNote(made.count)}`, data: result, made })
})

// The damage debit note that took a receipt's challan-line rate is gone (Phase 4, D1): job workers are
// charged from the Settle list (services/jobWork/settle.service.ts), at the value frozen on the receipt.

/**
 * Transport and the e-way bill, added or put right after the challan was saved: the number often
 * comes after the lorry is booked. Kept in the history; never on a cancelled challan.
 */
router.patch('/job-work/:id/transport', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = zod
    .object({
      vehicleNo: zod.string().trim().max(20).optional().nullable(),
      transporter: zod.string().trim().max(120).optional().nullable(),
      lrNumber: zod.string().trim().max(50).optional().nullable(),
      lrDate: zod.coerce.date().optional().nullable(),
      eWayBillNo: zod.string().trim().max(20).optional().nullable(),
      eWayBillDate: zod.coerce.date().optional().nullable(),
    })
    .parse(req.body ?? {})
  const eWayNo = cleanEWayNo(data.eWayBillNo)
  if (eWayNo && !/^\d{12}$/.test(eWayNo)) throw new AppError(`${eWayNo} is not an e-way bill number: it is 12 digits.`, 400, 'EWAY_NO_BAD')
  const { before, after } = await prisma.$transaction(async (tx) => {
    await lockChallans(tx, [req.params.id])
    const before = await tx.jobWorkChallan.findUnique({
      where: { id: req.params.id },
      select: { id: true, challanNumber: true, status: true, jobWorkerId: true, vehicleNo: true, transporter: true, lrNumber: true, lrDate: true, eWayBillNo: true, eWayBillDate: true },
    })
    if (!before) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
    if (before.status === 'CANCELLED') throw new AppError(`${before.challanNumber} is cancelled.`, 400, 'CANCELLED')
    const after = await tx.jobWorkChallan.update({
      where: { id: before.id },
      data: {
        vehicleNo: data.vehicleNo || null,
        transporter: data.transporter || null,
        lrNumber: data.lrNumber || null,
        lrDate: data.lrDate ?? null,
        eWayBillNo: eWayNo,
        eWayBillDate: data.eWayBillDate ?? null,
      },
      select: { id: true, challanNumber: true, vehicleNo: true, transporter: true, lrNumber: true, lrDate: true, eWayBillNo: true, eWayBillDate: true },
    })
    await rememberVehicle(tx, before.jobWorkerId, data.vehicleNo ?? null, req.user?.id ?? null)
    return { before, after }
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkChallan', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.challanNumber}: transport saved.`, data: after })
})

/**
 * Cancel a job work challan inside the caller's transaction: its goods (and their rolls) back to the store they left,
 * its order back to released when nothing else is out on it. The route's, and the checks' that start from before a
 * send (2 Jan 2027).
 */
export async function cancelJobWorkChallan(tx: Prisma.TransactionClient, id: string, reason: string, userId: string | null) {
  // It, and any challan it was sent on from (their status is worked out again): one lock order.
  await lockChallans(tx, [id, ...(await parentChallansOf(tx, id))])
  const before = await tx.jobWorkChallan.findUnique({
    where: { id },
    include: { lines: { include: { rolls: { where: { packageId: { not: null } } } } } },
  })
  if (!before) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
  if (before.cancelledAt) {
    throw new AppError(`${before.challanNumber} is already cancelled.`, 400, 'ALREADY_CANCELLED')
  }

  const returned = await tx.jobWorkReturn.count({ where: { challanId: before.id, cancelledAt: null } })
  if (returned > 0) {
    throw new AppError(
      `Some of ${before.challanNumber} has already come back, so it cannot be cancelled. Record what is left as a return instead.`,
      400,
      'ALREADY_PARTLY_BACK',
    )
  }

  // Some of it went on to another job worker: that challan comes first.
  const onward = await tx.jobWorkChallanSource.findFirst({
    where: { parentLine: { challanId: before.id }, line: { challan: { status: { not: 'CANCELLED' } } } },
    select: { line: { select: { challan: { select: { challanNumber: true } } } } },
  })
  if (onward) {
    throw new AppError(
      `Some of ${before.challanNumber} went on to another job worker on ${onward.line.challan.challanNumber}. Cancel that one first.`,
      400,
      'SENT_ONWARD',
    )
  }
  // The job worker's bill for this challan stands on it: cancelled first, or it would bill work never sent.
  const bill = await tx.purchaseInvoice.findFirst({ where: { jobWorkChallanId: before.id, status: { not: 'CANCELLED' } }, select: { billNumber: true, supplierInvoiceNo: true } })
  if (bill) {
    throw new AppError(`${before.challanNumber} has the job worker's bill ${bill.billNumber}${bill.supplierInvoiceNo ? ` (their ${bill.supplierInvoiceNo})` : ''} booked on it. Cancel that bill first.`, 409, 'BILL_ON_CHALLAN')
  }

  // Waiting for approval, nothing left the store: nothing to bring back.
  for (const line of before.status === 'PENDING_APPROVAL' ? [] : before.lines) {
    // Rolls that went with it come back as themselves, stickers and all — every one, or the cancel waits:
    // bringing a line back by count would take down whichever stickers are oldest there, another challan's too.
    const rolls = []
    for (const r of line.rolls) {
      const pkg = await tx.stockPackage.findUnique({ where: { id: r.packageId! }, select: { id: true, code: true, qty: true, warehouseId: true, status: true } })
      if (pkg && pkg.status === 'IN_STOCK' && pkg.warehouseId === before.toWarehouseId) rolls.push(pkg)
      else {
        throw new AppError(`${r.barcode} on ${before.challanNumber} is no longer at the job worker's store, so the challan cannot be brought back whole. Receive it back instead.`, 409, 'ROLL_MOVED')
      }
    }
    const asRolls = line.rolls.length > 0 && rolls.length === line.rolls.length
    await transferStock(tx, {
      // Rework left the hold (grade Q): cancelled, it is back in the hold, to inspect.
      ...(before.purpose === 'REWORK' ? { toGrade: 'Q' } : {}),
      brandId: await jobWorkShare(tx, before.id, before.toWarehouseId, line),
      itemId: line.itemId,
      fromWarehouseId: before.toWarehouseId,
      toWarehouseId: before.fromWarehouseId,
      qty: Number(line.qty),
      ownership: line.ownership,
      ownerCustomerId: line.ownerCustomerId,
      sizeId: line.sizeId,
      referenceType: 'JOB_WORK_CHALLAN_CANCELLED',
      referenceId: before.id,
      transactionDate: new Date(),
      notes: `${before.challanNumber} cancelled: ${reason}`,
      earlierDate: 'move-up',
      ...(asRolls ? { stickers: 'caller' as const } : {}),
    })
    if (asRolls) {
      for (const pkg of rolls) {
        await tx.stockPackage.update({ where: { id: pkg.id }, data: { warehouseId: before.fromWarehouseId, rack: null, ...(before.purpose === 'REWORK' ? { grade: 'Q' as const } : {}) } })
        await recordPackageMove(tx, {
          packageId: pkg.id,
          type: 'TRANSFERRED',
          qty: Number(pkg.qty),
          balanceAfter: Number(pkg.qty),
          warehouseId: before.toWarehouseId,
          toWarehouseId: before.fromWarehouseId,
          referenceType: 'JOB_WORK_CHALLAN_CANCELLED',
          referenceId: before.id,
          referenceNumber: before.challanNumber,
          notes: `Back: ${before.challanNumber} cancelled`,
          userId,
        })
      }
    }
  }

  const updated = await tx.jobWorkChallan.update({
    where: { id: before.id },
    data: {
      status: 'CANCELLED',
      cancelledAt: new Date(),
      cancelledById: userId,
      cancelReason: reason,
    },
    include: jobWorkInclude,
  })
  // Sent on by count: the first job worker's stickers it closed are open again (docs/15 §24 B12-1).
  const parentLines = (await tx.jobWorkChallanSource.findMany({ where: { line: { challanId: before.id } }, select: { parentLineId: true } })).map((x) => x.parentLineId)
  if (parentLines.length) {
    await undoStickersBack(tx, { returnId: before.id, returnNumber: before.challanNumber, userId, refs: [SENT_ON_BY_COUNT_REF] })
  }
  // Sent on from another job worker: it is back at that unit, out on their challans again.
  for (const parent of await parentChallansOf(tx, before.id)) await settleStatus(tx, parent)
  // Nothing else out on its order: back to released.
  if (before.orderId) await markOrderUnsent(tx, before.orderId)
  // Sticker tracking (docs/16 §7 rule 8): its rolls' hand-overs to the job worker are cancelled.
  await afterChallanRollsBack(tx, { challanId: before.id, userId })
  return { ...updated, neverLeft: before.status === 'PENDING_APPROVAL' }
}

/**
 * Cancelling a challan walks the goods back from the job worker's floor.
 *
 * Refused once anything has come back against it: the consignment is part
 * finished, and unpicking it with one button would be a lie about what happened.
 */
router.patch(
  '/job-work/:id/cancel',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { reason } = cancelJobWorkChallanSchema.parse(req.body ?? {})

    const after = await prisma.$transaction((tx) => cancelJobWorkChallan(tx, req.params.id, reason, req.user?.id ?? null))

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'JobWorkChallan',
      entityId: after.id,
      after,
    })

    res.json({
      success: true,
      message: after.neverLeft
        ? `${after.challanNumber} cancelled before anything left. Nothing moved.`
        : `${after.challanNumber} cancelled and the goods brought back to ${after.fromWarehouse.name}.`,
      data: after,
    })
  },
)

/**
 * A manager approving the value a sender typed (or that was missing): the
 * goods leave now, and the challan is dated today. Never the person who typed
 * it — the same rule as stock adjustments.
 */
router.post('/job-work/:id/approve', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const fifoReason = zod.object({ fifoReason: zod.string().trim().max(200).optional().nullable() }).parse(req.body ?? {}).fifoReason ?? null
  const after = await prisma.$transaction(
    async (tx) => {
      await lockChallans(tx, [req.params.id])
      const c = await tx.jobWorkChallan.findUnique({
        where: { id: req.params.id },
        select: {
          id: true,
          challanNumber: true,
          challanDate: true,
          status: true,
          sentById: true,
          lines: { select: { id: true, ownership: true, item: { select: { type: true, isToolOrDie: true } }, _count: { select: { sources: true } } } },
        },
      })
      if (!c) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
      if (c.status !== 'PENDING_APPROVAL') throw new AppError(`${c.challanNumber} is not waiting for approval.`, 400, 'NOT_PENDING')
      if (c.sentById && c.sentById === req.user?.id) {
        throw new AppError('Someone other than the person who made the challan has to approve its value.', 403, 'SAME_PERSON')
      }
      const now = new Date()
      // Approving dates it the day it leaves; its number is of the year it was saved in. Across a year end
      // the two would disagree, so it is sent again in the new year's series instead.
      if (financialYearOf(c.challanDate) !== financialYearOf(now)) {
        throw new AppError(`${c.challanNumber} was saved last financial year and would leave in this one. Cancel it and send it out again, so it takes this year's number.`, 409, 'YEAR_CHANGED')
      }
      await tx.jobWorkChallan.update({
        where: { id: c.id },
        data: { status: 'SENT', challanDate: now, valueApprovedById: req.user?.id ?? null, valueApprovedAt: now },
      })
      // Our own goods count from the day they actually leave; a customer's keep their own day.
      // Goods sent on from another unit left us long ago: they keep the day their first
      // challan gave them (section 143), set when this challan was made.
      for (const l of c.lines.filter((x) => x.ownership === 'OWNED' && x._count.sources === 0)) {
        await tx.jobWorkChallanLine.update({
          where: { id: l.id },
          data: { gstBaseDate: now, gstReturnBy: l.item.isToolOrDie ? null : yearsAfter(now, l.item.type === 'FIXED_ASSET' ? 3 : 1) },
        })
      }
      await dispatchJobWorkChallan(tx, c.id, now, { user: req.user, fifoReason })
      return tx.jobWorkChallan.findUniqueOrThrow({ where: { id: c.id }, include: jobWorkInclude })
    },
    { timeout: 60_000, maxWait: 20_000 },
  )

  await writeAuditLog(req, { module: MODULE, action: 'APPROVE', entityType: 'JobWorkChallan', entityId: after.id, after })
  res.json({
    success: true,
    message: `${after.challanNumber} approved. The goods can leave for ${after.jobWorker.name} now — print the challan for the lorry.`,
    data: after,
  })
})

/**
 * Closing a challan by hand with material still out — the job worker will not
 * return the rest. What is left is written off as lost there, on a receipt of
 * its own, so the books say where every metre went; the reason, the manager
 * and the day stay on the challan.
 */
/**
 * Close by hand (D2; owner, 12 Dec 2026): what is still out is written off as
 * LOST — never as process loss — with a loss reason and so who pays. Someone
 * who approves stock, not the person who sent the challan; above the value
 * limit (a setting), only an Admin or Super Admin. When the job worker pays,
 * a debit-note proposal is made at the value it left at.
 */
router.post('/job-work/:id/close', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { reason, lossReasonId } = closeJobWorkChallanSchema.parse(req.body ?? {})
  const result = await prisma.$transaction(
    async (tx) => {
      // Locked before what is still out is counted, as every challan path does.
      await lockChallans(tx, [req.params.id])
      const c = await tx.jobWorkChallan.findUnique({
        where: { id: req.params.id },
        select: { id: true, challanNumber: true, status: true, fromWarehouseId: true, sentById: true, sentBy: { select: { name: true } } },
      })
      if (!c) throw new AppError('That challan does not exist', 404, 'NOT_FOUND')
      if (c.status === 'PENDING_APPROVAL') throw new AppError(`${c.challanNumber} has not gone out yet. Cancel it instead.`, 400, 'NOT_SENT')
      if (c.status === 'CANCELLED') throw new AppError(`${c.challanNumber} is cancelled.`, 400, 'CANCELLED')
      if (c.sentById && c.sentById === req.user?.id) {
        throw new AppError(`You sent ${c.challanNumber}, so someone else who approves stock has to write off what is still out.`, 403, 'SAME_PERSON')
      }
      const out = (await stillOut(tx, c.id)).filter((o) => o.outstanding > 0)
      if (!out.length) throw new AppError(`Nothing is still out on ${c.challanNumber}.`, 400, 'NOTHING_OUT')
      // Why it is lost, and so who pays: one reason for the challan, fit for each item's kind.
      const { reasons, check } = await namedReasons(tx, [lossReasonId])
      const cats = new Map(
        (await tx.item.findMany({ where: { id: { in: out.map((o) => o.line.itemId) } }, select: { id: true, category: { select: { name: true, parent: { select: { name: true } } } } } })).map((i) => [i.id, i]),
      )
      for (const o of out) check(lossReasonId, nameWithShade(o.line.item), lossKindOf(cats.get(o.line.itemId) ?? { category: null }), 'loss')
      const why = reasons.get(lossReasonId)!
      // Lines sent with stickers: every sticker still there is closed as lost, and the short held
      // cleared as lost, with the same reason (docs/15 §24 B11-6, B12-2) — no other roll touched.
      const onStickers = await stickerLines(tx, out.map((o) => o.line.id))
      const planFor = (lineId: string) => {
        const l = onStickers.get(lineId)
        if (!l?.withStickers || (!l.open.length && l.shortHeld <= 0)) return {}
        const plan = emptyPlan()
        plan.closures = l.open.map((s) => ({ packageId: s.id, code: s.code, qty: s.qty, outcome: 'LOST' as const, reasonId: why.id, why: `closed by hand: ${reason}` }))
        if (l.shortHeld > 0) plan.shortCleared = [{ qty: l.shortHeld, as: 'LOST', reasonId: why.id }]
        return { stickerPlan: { plan, line: l } }
      }
      const written = await createJobWorkReturn(
        tx,
        {
          challanId: c.id,
          returnDate: new Date(),
          notes: `Closed by hand: ${reason}`,
          lines: out.map((o) => ({
            ...planFor(o.line.id),
            challanLineId: o.line.id,
            consumedQty: o.outstanding,
            itemId: o.line.itemId,
            receivedQty: 0,
            wastedQty: 0,
            lostQty: o.outstanding,
            lostReasonId: why.id,
            lostPaidBy: why.paidBy,
            damagedQty: 0,
            rejectedQty: 0,
            warehouseId: c.fromWarehouseId,
          })),
        },
        req.user?.id ?? null,
      )
      // What went off as lost was worth what it left the unit's floor at — a customer's at the value their
      // challan carried, as nothing of ours is in it; above the limit, only someone given the right by name.
      const lostValue =
        Number(
          (await tx.$queryRaw<Array<{ v: number | null }>>`
          SELECT COALESCE(SUM("outQty" * COALESCE("unitRate", 0)), 0)::float8 AS v FROM ld_erp.stock_ledger
          WHERE "referenceType" = 'JOB_WORK_RETURN' AND "referenceId" = ${written.returnId} AND "outQty" > 0`)[0]?.v ?? 0,
        ) + out.filter((o) => o.line.ownership === 'CUSTOMER_OWNED').reduce((t, o) => t + o.outstanding * Number(o.line.declaredUnitValue ?? 0), 0)
      const limit = await getNumericPreference('jobWorkLostLimit', 25000)
      // Above the limit (a setting), only someone given "Write off large job work losses" by name (owner, 12 Dec 2026).
      if (lostValue > limit + 0.005 && !userCan(req.user, 'inventory.job-work-write-off', 'approve')) {
        throw new AppError(
          `What is still out on ${c.challanNumber} is worth ₹${lostValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, above the ₹${limit.toLocaleString('en-IN')} limit in Settings → Preferences → Job work. It needs someone with "Write off large job work losses" (Settings → People → Roles).`,
          403,
          'LOST_LIMIT',
        )
      }
      // The balance rule kept on its lines sent with stickers (docs/15 §24).
      await assertBalanceKept(tx, onStickers)
      const challan = await tx.jobWorkChallan.update({
        where: { id: c.id },
        data: { status: 'CLOSED', closedById: req.user?.id ?? null, closedAt: new Date(), closeReason: reason },
        include: jobWorkInclude,
      })
      // A lump-sum order charges once, when nothing is out and nothing waits for inspection (Phase 4).
      if (challan.orderId) await (await import('../services/jobWork/settle.service')).chargeLumpSumIfDone(tx, challan.orderId)
      return { ...written, challan, why, lostValue, written: out.map((o) => `${o.outstanding} ${nameWithShade(o.line.item)}`) }
    },
    { timeout: 60_000, maxWait: 20_000 },
  )

  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'JobWorkChallan', entityId: result.challan.id, after: { closeReason: reason, lossReason: result.why.name, paidBy: result.why.paidBy, lostValue: result.lostValue, returnNumber: result.returnNumber } })
  res.json({
    success: true,
    message: `${result.challan.challanNumber} closed. ${result.written.join(', ')} written off as lost at ${result.challan.jobWorker.name} on ${result.returnNumber} (${result.why.name})${result.why.paidBy === 'VENDOR' ? ' — the job worker pays: it is on the Settle list for a debit note' : ''}.`,
    data: result.challan,
  })
})

/*
 * Opening stock from the mill's 19-column sheet: the template, then check and
 * import (all or nothing), and the uploads with their lines.
 */
/** A kind: Finished Goods, Semi Finished Goods or Raw Materials; none is the 19-column sheet. */
const osKind = zod.enum(['FG', 'SFG', 'RM', 'FA'])
const kindOf = (v: unknown) => (osKind.safeParse(v).success ? (v as openingStock.OsKind) : undefined)

router.get('/opening-stock/import-template', requirePermission(MODULE, 'create'), async (req, res) => {
  const kind = kindOf(req.query.type)
  const buffer = await openingStock.buildTemplate(kind)
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="opening-stock-${kind ? kind.toLowerCase() : 'all'}-template.xlsx"`)
  res.send(buffer)
})

/*
 * A sheet: checked (nothing written), or with confirm brought in. A kind's
 * sheet takes its opening date from the screen. A save sent again with the
 * same key finds what it posted instead of posting twice.
 */
/** The template uploaded is the one for the kind picked: else say which it is. */
async function sheetIsFor(body: { file: string; fileName: string; kind?: openingStock.OsKind }) {
  const is = await openingStock.templateOf(Buffer.from(body.file, 'base64'), body.fileName)
  const want = body.kind ?? 'ALL'
  if (!is || is === want) return
  const name = (k: openingStock.OsKind | 'ALL') => (k === 'ALL' ? 'the 19-column opening stock sheet' : `the ${openingStock.KIND_LABEL[k]} template`)
  throw new AppError(`This file is ${name(is)}, but ${name(want)} was picked. Pick ${is === 'ALL' ? 'All in one sheet' : openingStock.KIND_LABEL[is]}, or download ${name(want)}.`, 400, 'WRONG_TEMPLATE')
}

/** How a line's stock goes on stickers, from the screen: see PackInput. */
const packInputSchema = zod.object({
  type: zod.enum(['BOX', 'ROLL', 'CARTON', 'BAG', 'BUNDLE', 'PACKET', 'OTHER']).nullish(),
  qtys: zod.array(zod.number().positive()).max(1000, 'At most 1000 packages on one line').nullish(),
  each: zod.number().positive().nullish(),
  count: zod.number().int().min(1).max(1000).nullish(),
  later: zod.boolean().nullish(),
  refs: zod.array(zod.string().trim().max(60).nullable()).max(1000).nullish(),
})
const openingImportBody = customerMaterialImport.importBody.extend({
  kind: osKind.optional(),
  openingDate: zod.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the opening date').optional(),
  requestKey: zod.string().min(8).max(100).optional(),
  /** Packing changed on the review, by sheet row: it replaces what the sheet's package columns say. */
  packs: zod.record(zod.string().regex(/^\d+$/), packInputSchema).optional(),
  /** What was decided for each new item on the review: 'NEW' to make it, or an item already there to use. */
  resolve: zod.record(zod.string().max(300), zod.string().max(60)).optional(),
  /** An HSN code typed on the review for a new item, by its key. */
  hsn: zod.record(zod.string().max(300), zod.string().trim().max(12)).optional(),
})
/** What a save put on the Production Floor, in a few words for its message (spec §5). */
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const onTheFloor = (done: { mos?: unknown[]; bundles?: unknown[]; stages?: number }) =>
  done.bundles?.length
    ? `. On the production floor: ${plural(done.mos?.length ?? 0, 'production order', 'production orders')}, ${plural(done.bundles.length, 'bundle', 'bundles')} at ${plural(done.stages ?? 0, 'stage', 'stages')}`
    : ''

async function readOpeningSheet(body: zod.infer<typeof openingImportBody>) {
  await sheetIsFor(body)
  const rows = await openingStock.readSheet(Buffer.from(body.file, 'base64'), body.fileName, body.kind)
  if (body.kind) {
    if (!body.openingDate) throw new AppError('Pick the opening date for the sheet.', 400, 'NEEDS_DATE')
    openingStock.asNineteen(rows, body.kind, body.openingDate)
  }
  const packs = body.packs ?? {}
  return openingStock.planImport(
    rows.map((r) => (packs[String(r.row)] ? { ...r, pack: packs[String(r.row)] } : r)),
    { kind: body.kind, labels: openingStock.labelsOf(body.kind), makeItems: true, resolve: body.resolve, hsn: body.hsn },
  )
}

router.post('/opening-stock/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const body = openingImportBody.parse(req.body)
  const { fileName, confirm } = body
  const again = confirm ? await openingStock.savedFor(body.requestKey) : null
  if (again) {
    res.json({ success: true, message: `${again.number}: already brought in — nothing posted twice.`, data: again })
    return
  }
  const resolved = await readOpeningSheet(body)
  const summary = openingStock.summarise(resolved)
  if (!confirm) {
    res.json({ success: true, data: { summary, rows: resolved.map((r) => r.plan) } })
    return
  }
  const done = await openingStock.runImport(resolved, { fileName, userId: req.user?.id ?? null, kind: body.kind ?? null, requestKey: body.requestKey ?? null })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'OpeningStock',
    entityId: done.id,
    after: { number: done.number, fileName, lines: done.lines, stickers: done.stickers, floorsMade: done.floorsMade, itemsMade: done.itemsMade, onFloor: done.mos.map((m) => m.moNumber), bundles: done.bundles.length },
  })
  res.status(201).json({
    success: true,
    message: `${done.number}: ${done.lines} ${done.lines === 1 ? 'line' : 'lines'} of opening stock brought in${
      done.stickers ? `, ${done.stickers} ${done.stickers === 1 ? 'sticker' : 'stickers'} ready to print` : ''
    }${onTheFloor(done)}${done.itemsMade.length ? `. ${done.itemsMade.length} new ${done.itemsMade.length === 1 ? 'item' : 'items'} made: ${done.itemsMade.map((i) => i.code).join(', ')}` : ''}${
      done.floorsMade.length ? `. Made ${done.floorsMade.join(', ')}` : ''
    }.`,
    data: { ...done, summary },
  })
})

/*
 * The sheet back as it came, with a Problems column: each row's problems
 * beside it, those rows shaded, so it can be put right and uploaded again.
 */
router.post('/opening-stock/import/report', requirePermission(MODULE, 'create'), async (req, res) => {
  const body = openingImportBody.parse(req.body)
  await sheetIsFor(body)
  const rows = await openingStock.readSheet(Buffer.from(body.file, 'base64'), body.fileName, body.kind)
  const raw = rows.map((r) => ({ row: r.row, raw: { ...r.raw } }))
  if (body.kind) {
    if (!body.openingDate) throw new AppError('Pick the opening date for the sheet.', 400, 'NEEDS_DATE')
    openingStock.asNineteen(rows, body.kind, body.openingDate)
  }
  const resolved = await openingStock.planImport(rows, { kind: body.kind, labels: openingStock.labelsOf(body.kind), makeItems: true, resolve: body.resolve, hsn: body.hsn })
  const buffer = await openingStock.errorReport(raw, resolved, body.kind)
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${body.fileName.replace(/\.xlsx?$/i, '').replace(/[^\w.-]+/g, '-')}-problems.xlsx"`)
  res.send(buffer)
})

/*
 * What the entry screens offer, joined up so a choice only leads to what
 * belongs to it: every style with its colours (each colour's finished item),
 * its size run and the processes on its route (its own, its category's, or
 * any style's — as an order's stages are offered); the size runs, to give a
 * style one; the stores; and the raw-material categories with their items
 * and units. Each style says the finished-goods sub-categories (Shirts,
 * Trousers…) its items are filed under, so the screens can narrow the styles
 * to one; ?subCategory=<id> gives only that sub-category's styles.
 */
// What has to be in the masters before semi-finished or finished stock can be entered.
router.get('/opening-stock/readiness', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await openingStock.readiness() })
})

router.get('/opening-stock/form', requirePermission(MODULE, 'view'), async (req, res) => {
  const [processes, stores, styles, sizeGroups, categories, items] = await Promise.all([
    processLadder(),
    prisma.warehouse.findMany({ where: { isActive: true, departmentId: null }, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } }),
    prisma.style.findMany({
      where: { isActive: true },
      select: {
        id: true,
        code: true,
        name: true,
        category: true,
        colors: true,
        sizeGroupId: true,
        items: { where: { isActive: true, type: 'FINISHED_GOOD', variants: { none: {} } }, select: { id: true, code: true, name: true, description: true, color: true, categoryId: true }, orderBy: { code: 'asc' } },
      },
      orderBy: { code: 'asc' },
    }),
    prisma.sizeGroup.findMany({
      where: { isActive: true },
      select: { id: true, name: true, sizes: { orderBy: { sequence: 'asc' }, select: { id: true, code: true } } },
      orderBy: { name: 'asc' },
    }),
    // Raw materials by their subcategory (Fabric, Thread, Buttons…).
    prisma.itemCategory.findMany({
      where: { isActive: true, itemGroup: 'RAW_MATERIALS', parentId: { not: null } },
      select: { id: true, name: true, parentId: true },
      orderBy: { name: 'asc' },
    }),
    prisma.item.findMany({
      where: { isActive: true, styleId: null, type: { notIn: ['FINISHED_GOOD', 'SEMI_FINISHED'] } },
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
        ...ITEM_SHADE,
        categoryId: true,
        decimalPlaces: true,
        packType: true,
        packQty: true,
        uomId: true,
        uom: { select: { symbol: true, name: true, decimalPlaces: true } },
        // Variants (lib/variants): a parent's grid of colours and sizes, each cell a variant.
        parentItemId: true,
        _count: { select: { variants: { where: { isActive: true } } } },
        parameterValues: {
          select: {
            parameter: { select: { id: true, code: true, name: true, sortOrder: true } },
            value: { select: { id: true, name: true, sortOrder: true } },
          },
        },
      },
      orderBy: { name: 'asc' },
    }),
  ])
  const ruleOf = await packageRules(prisma)
  const routes = await trackedRoutings(prisma, styles.map((st) => ({ id: st.id, category: st.category })))
  const sizesOf = new Map(sizeGroups.map((g) => [g.id, g.sizes]))
  // Fixed assets by their subcategory (Machines, Computers…), and the departments one may be installed at.
  const [assetCategories, departments, customers] = await Promise.all([
    prisma.itemCategory.findMany({ where: { isActive: true, itemGroup: 'FIXED_ASSETS', parentId: { not: null } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.department.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    // Whose material a line may be (1 Dec 2026): empty is our own stock.
    prisma.customer.findMany({ where: { isActive: true }, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } }),
  ])
  // Finished goods by their sub-category (Shirts, Trousers…); a variants grid by its category's parameters, in order;
  // and each item's other units, to enter it in (1 kg = 4.2 mtr): a variant's own, else its parent's.
  // And what each raw-material category comes in (1 Dec 2026), "Colour", "Colour · Size": a one-colour
  // item in one is told it can be given its colours. A category's own, else its main category's
  // (as lib/variants parametersOfCategory reads them), in one query.
  const [fg, paramOrder, otherUnits, categoryParams] = await Promise.all([
    openingStock.finishedSubCategories(),
    openingStock.parameterOrder(items.filter((i) => i.parameterValues.length).map((i) => i.categoryId)),
    otherUnitsOf(prisma, items.map((i) => i.id)),
    prisma.itemCategoryParameter.findMany({
      where: { categoryId: { in: [...new Set(categories.flatMap((c) => [c.id, c.parentId ?? c.id]))] }, parameter: { isActive: true } },
      orderBy: [{ sortOrder: 'asc' }, { parameter: { sortOrder: 'asc' } }],
      select: { categoryId: true, parameter: { select: { code: true, name: true } } },
    }),
  ])
  const paramsOf = (c: { id: string; parentId: string | null }) => {
    const own = categoryParams.filter((p) => p.categoryId === c.id)
    return (own.length || !c.parentId ? own : categoryParams.filter((p) => p.categoryId === c.parentId)).map((p) => p.parameter)
  }
  const styleList = styles.map((st) => {
    const r = routes.get(st.id)
    const route = new Map<string, string>()
    for (const step of r?.routing.steps ?? []) if (!route.has(step.departmentId)) route.set(step.departmentId, step.department.name)
    // Every finished item linked to the style, to pick by code, name or
    // description; each of its colours with the item made for it.
    const items = st.items.map((i) => ({ id: i.id, code: i.code, name: i.name, description: i.description, colour: i.color }))
    return {
      id: st.id,
      code: st.code,
      name: st.name,
      items,
      colours: st.colors.map((c) => ({ colour: c, item: items.find((i) => (i.colour ?? '').toLowerCase() === c.toLowerCase()) ?? null })),
      sizes: (st.sizeGroupId && sizesOf.get(st.sizeGroupId)) || [],
      route: r ? [...route.entries()].map(([id, name]) => ({ id, name })) : null,
      routeFrom: r ? { applies: r.applies, code: r.routing.code } : null,
      // The finished-goods sub-categories its items are filed under: a style with none shows under All only.
      subCategories: [...new Set(st.items.map((i) => fg.subOf(i.categoryId)).filter((id): id is string => !!id))],
    }
  })
  const subCategory = typeof req.query.subCategory === 'string' ? req.query.subCategory : ''
  res.json({
    success: true,
    data: {
      processes: processes.map((p) => ({ id: p.id, name: p.name, floor: p.floor?.name ?? null })),
      stores,
      sizeRuns: sizeGroups.map((g) => ({ id: g.id, name: g.name, sizes: g.sizes.map((z) => z.code) })),
      styles: subCategory ? styleList.filter((st) => st.subCategories.includes(subCategory)) : styleList,
      fgCategories: fg.list.map((c) => ({ ...c, styles: styleList.filter((st) => st.subCategories.includes(c.id)).length })),
      categories: categories.map((c) => ({ id: c.id, name: c.name, items: items.filter((i) => i.categoryId === c.id).length, parameters: paramsOf(c) })),
      assetCategories: assetCategories.map((c) => ({ id: c.id, name: c.name, items: items.filter((i) => i.categoryId === c.id).length })),
      departments,
      customers,
      items: items.map((i) => ({
        id: i.id,
        code: i.code,
        name: i.name,
        type: i.type,
        ...shadeOf(i),
        size: i.size,
        categoryId: i.categoryId,
        // A parent's stock is its variants': picking it opens their grid.
        parentItemId: i.parentItemId,
        variants: i._count.variants,
        // Every one of a variant's values (a third parameter too), in its category's order, each
        // with its parameter's code, so the grid puts Size across and the rest down.
        values: i.parameterValues
          .map((v) => {
            const at = (paramOrder.get(i.categoryId) ?? []).indexOf(v.parameter.id)
            return {
              parameterId: v.parameter.id,
              parameterCode: v.parameter.code,
              parameter: v.parameter.name,
              parameterOrder: at >= 0 ? at : 1000 + v.parameter.sortOrder,
              valueId: v.value.id,
              value: v.value.name,
              order: v.value.sortOrder,
            }
          })
          .sort((a, b) => a.parameterOrder - b.parameterOrder),
        unit: i.uom?.symbol ?? null,
        unitId: i.uomId,
        decimals: i.decimalPlaces ?? i.uom?.decimalPlaces ?? 0,
        // The other units it may be entered in, each with what one holds in its own.
        units: otherUnits.get(i.id) ?? [],
        // Its stickers as they come when nothing else is said.
        ...(() => {
          const d = stickerDefaultsFrom(i, ruleOf(i.categoryId))
          return { tracked: d.tracked, packType: d.packType, perPack: d.perPack }
        })(),
      })),
    },
  })
})

/*
 * A style with no size run yet: given one from the entry screen, so its
 * sizes can take pieces. Only a style without one — changing a run would
 * change what its items and orders mean — and it is a Masters job.
 */
const sizeRunBody = zod.object({ styleId: zod.string().min(1), sizeGroupId: zod.string().min(1) })
router.post('/opening-stock/style-size-run', requirePermission('masters', 'edit'), async (req: AuthRequest, res) => {
  const { styleId, sizeGroupId } = sizeRunBody.parse(req.body)
  const [style, run] = await Promise.all([
    prisma.style.findUnique({ where: { id: styleId }, select: { id: true, code: true, sizeGroupId: true } }),
    prisma.sizeGroup.findUnique({ where: { id: sizeGroupId }, select: { id: true, name: true, isActive: true } }),
  ])
  if (!style) throw new AppError('That style does not exist.', 404, 'NOT_FOUND')
  if (!run || !run.isActive) throw new AppError('Pick a size run that is in use.', 400, 'BAD_SIZE_RUN')
  if (style.sizeGroupId) throw new AppError(`${style.code} already has a size run. Change it in Masters → Styles.`, 400, 'HAS_SIZE_RUN')
  await prisma.style.update({ where: { id: style.id }, data: { sizeGroupId: run.id } })
  await writeAuditLog(req, { module: 'masters', action: 'UPDATE', entityType: 'Style', entityId: style.id, before: { sizeGroupId: null }, after: { sizeGroupId: run.id, from: 'Opening stock entry' } })
  res.json({ success: true, message: `${style.code} now has the ${run.name} size run.` })
})

/*
 * A style's colour with no finished item yet: made on the person's click,
 * like the style's other colours. Making an item is a Masters job, so it
 * needs Masters → create; when no category is plain, the choices come back.
 */
const colourItemBody = zod.object({
  styleId: zod.string().min(1),
  colour: zod.string().min(1).max(100),
  categoryId: zod.string().nullish(),
  /** Only say what the item would get; make nothing. */
  preview: zod.boolean().optional(),
  name: zod.string().trim().max(200).nullish(),
})
router.post('/opening-stock/colour-item', requirePermission('masters', 'create'), async (req: AuthRequest, res) => {
  const body = colourItemBody.parse(req.body)
  const out = await openingStock.colourItem(body)
  if ('needCategory' in out || 'preview' in out) {
    res.json({ success: true, data: out })
    return
  }
  if (out.made) {
    await writeAuditLog(req, { module: 'masters', action: 'CREATE', entityType: 'Item', entityId: out.item.id, after: { ...out.item, from: 'Opening stock entry' } })
  }
  res.status(out.made ? 201 : 200).json({ success: true, message: out.made ? `${out.item.name} added as ${out.item.code}.` : `${out.item.code} is already there.`, data: out })
})

/*
 * Stickers for an opening line made later: its sizes known now, or the rest
 * of its stock packed. Never more than the line has without stickers.
 */
router.post('/opening-stock/lines/:id/packages', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const pack = packInputSchema.parse(req.body?.pack ?? {})
  const done = await openingStock.packLine(req.params.id, pack, req.user?.id ?? null)
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'StockPackage', entityId: done.ids[0], after: { openingLine: req.params.id, packages: done.ids.length, said: done.said } })
  res.status(201).json({
    success: true,
    message: `${done.ids.length} ${done.ids.length === 1 ? 'sticker' : 'stickers'} made for ${done.number}: ${done.said}.${done.left > 0 ? ` ${done.left} ${done.unit} still without a sticker.` : ''}`,
    data: done,
  })
})

/**
 * An opening line's stickers still on stock, to print — and the ones still
 * whole as they were made (nothing issued, moved or split), which can be
 * changed: packed another way, or part of it left with packaging pending.
 */
router.get('/opening-stock/lines/:id/packages', requirePermission(MODULE, 'view'), async (req, res) => {
  const rows = await prisma.stockPackage.findMany({
    where: { sourceLineId: req.params.id, status: 'IN_STOCK' },
    select: { id: true, parentId: true, sourceType: true, qty: true, initialQty: true, packType: true, _count: { select: { children: true } } },
    orderBy: { code: 'asc' },
  })
  const whole = rows.filter((r) => !r.parentId && r.sourceType === 'OPENING' && !r._count.children && Math.abs(Number(r.qty) - Number(r.initialQty)) < 1e-9)
  res.json({
    success: true,
    data: {
      ids: rows.map((r) => r.id),
      change: whole.length ? { ids: whole.map((r) => r.id), qty: round3(whole.reduce((t, r) => t + Number(r.qty), 0)), packType: whole[0].packType } : null,
    },
  })
})

/*
 * Opening stock entered by hand: the same columns as the sheet, sent as
 * lines, so it is checked and brought in exactly as an upload is. Without
 * confirm it only checks; with it, everything goes in at once or nothing.
 */
/*
 * The count sheet for raw materials (26 Dec 2026, the owner's 12 points): the items to load by category (or one
 * search), the Excel count sheet to fill offline and its upload checked row by row, and drafts on the server.
 * None of these moves stock: the lines are saved through the entry below, as every entry is.
 */
const idList = (v: unknown) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 200)
router.get('/opening-stock/count-items', requirePermission(MODULE, 'create'), async (req, res) => {
  res.json({ success: true, data: await countSheet.countItems({ categoryIds: idList(req.query.categoryIds), q: typeof req.query.q === 'string' ? req.query.q : null, ids: idList(req.query.ids) }) })
})
router.get('/opening-stock/count-sheet', requirePermission(MODULE, 'create'), async (req, res) => {
  const store = typeof req.query.storeId === 'string' && req.query.storeId ? await prisma.warehouse.findUnique({ where: { id: req.query.storeId }, select: { name: true } }) : null
  const { items } = await countSheet.countItems({ categoryIds: idList(req.query.categoryIds) })
  const file = await countSheet.buildCountSheet(items, store?.name ?? '')
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="Opening stock count sheet ${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}.xlsx"`)
  res.send(file)
})
// The sheet of exactly the rows picked on screen (26 Dec 2026): their ids in the body, too many for an address.
router.post('/opening-stock/count-sheet', requirePermission(MODULE, 'create'), async (req, res) => {
  const { ids, storeId } = zod.object({ ids: zod.array(zod.string().min(1).max(40)).min(1).max(5000), storeId: zod.string().max(40).optional() }).parse(req.body)
  const store = storeId ? await prisma.warehouse.findUnique({ where: { id: storeId }, select: { name: true } }) : null
  const { items } = await countSheet.countItems({ ids })
  const file = await countSheet.buildCountSheet(items, store?.name ?? '')
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="Opening stock count sheet ${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}.xlsx"`)
  res.send(file)
})
router.post('/opening-stock/count-sheet/check', requirePermission(MODULE, 'create'), async (req, res) => {
  const { file } = zod.object({ file: zod.string().min(10).max(20_000_000), fileName: zod.string().max(200).optional() }).parse(req.body)
  res.json({ success: true, data: await countSheet.checkCountSheet(Buffer.from(file, 'base64')) })
})
/*
 * GET /opening-stock/preview-lots — the OPLOT numbers an entry's materials would be given if saved
 * right now (29 Dec 2026, the owner: write the real lot number on a roll while counting, not after).
 * Read only, like /job-work/next-number: nothing is taken, no year's series is opened, and the entry
 * saved first takes the number shown here — a second one saved after takes the next. `itemIds`, in the
 * order the sheet lists them, one per row: the same item on two rows (its two colours, say) is one
 * material and takes one number, in the order it is FIRST seen — matching lotsForInward exactly.
 */
router.get('/opening-stock/preview-lots', requirePermission(MODULE, 'create'), async (req, res) => {
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? new Date(`${req.query.date}T12:00:00`) : new Date()
  const itemIds = typeof req.query.itemIds === 'string' ? req.query.itemIds.split(',').filter(Boolean) : []
  const entryLot = await peekDocumentNumber(prisma, 'OPLOT', date)
  const lotOf: Record<string, string> = {}
  if (entryLot) {
    let seq = 0
    for (const itemId of itemIds) {
      if (lotOf[itemId]) continue
      seq += 1
      lotOf[itemId] = `${entryLot}-${String(seq).padStart(2, '0')}`
    }
  }
  res.json({ success: true, data: { entryLot, lotOf } })
})
const draftBody = zod.object({ kind: zod.enum(['RM']), data: zod.record(zod.string(), zod.unknown()) })
router.get('/opening-stock/drafts', requirePermission(MODULE, 'create'), async (req, res) => {
  res.json({ success: true, data: await countSheet.listDrafts(String(req.query.kind ?? 'RM')) })
})
router.post('/opening-stock/drafts', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { kind, data } = draftBody.parse(req.body)
  res.status(201).json({ success: true, data: await countSheet.createDraft(kind, data, req.user?.id ?? null) })
})
router.get('/opening-stock/drafts/:id', requirePermission(MODULE, 'create'), async (req, res) => {
  res.json({ success: true, data: await countSheet.getDraft(req.params.id) })
})
router.put('/opening-stock/drafts/:id', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { data, version } = zod.object({ data: zod.record(zod.string(), zod.unknown()), version: zod.number().int().min(1) }).parse(req.body)
  res.json({ success: true, data: await countSheet.saveDraft(req.params.id, data, version, req.user?.id ?? null) })
})
router.delete('/opening-stock/drafts/:id', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  await countSheet.closeDraft(req.params.id, req.user?.id ?? null)
  res.json({ success: true, message: 'Draft thrown away.' })
})

const openingEntryLine = zod.object({ pack: packInputSchema.nullish() }).catchall(zod.union([zod.string().max(300), zod.number(), zod.null()]))

const openingEntryBody = zod.object({
  confirm: zod.boolean().optional(),
  kind: osKind.optional(),
  requestKey: zod.string().min(8).max(100).optional(),
  /** The names the screen gives its boxes, for the problems. */
  labels: zod.record(zod.string(), zod.string().max(60)).optional(),
  notes: zod.string().max(500).nullish(),
  lines: zod.array(openingEntryLine).max(openingStock.MAX_ROWS),
  /** Counted, none found (the count sheet, 26 Dec 2026): a line of nought each, no stock. */
  zeros: zod.array(zod.object({ code: zod.string().min(1).max(80), location: zod.string().min(1).max(120), date: zod.string().min(1).max(20) })).max(openingStock.MAX_ROWS).optional(),
  /** The uploaded count sheet's fingerprint: the same file is not saved twice. */
  fileHash: zod.string().min(16).max(128).optional(),
  /** The draft on the server it was typed in: closed once it is saved. */
  draftId: zod.string().min(1).max(40).optional(),
})
router.post('/opening-stock/entry', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { lines, notes, confirm, kind, requestKey, labels, zeros, fileHash, draftId } = openingEntryBody.parse(req.body)
  if (!lines.length && !zeros?.length) throw new AppError('Add at least one line', 400, 'NO_LINES')
  const again = confirm ? await openingStock.savedFor(requestKey) : null
  if (again) {
    res.json({ success: true, message: `${again.number}: already saved — nothing posted twice.`, data: again })
    return
  }
  const resolved = lines.length ? await openingStock.planImport(openingStock.rowsFromEntry(lines), { rowWord: 'line', kind, labels: labels as Record<string, string> | undefined }) : []
  // More added to stock already counted in that store, on purpose: why, by line (rows are numbered from 1).
  const addMore = new Map(lines.flatMap((l, i) => (typeof l.addMore === 'string' && l.addMore.trim() ? [[i + 1, l.addMore.trim()] as [number, string]] : [])))
  await openingStock.refuseCountedAgain(resolved, addMore)
  const z = await openingStock.resolveZeros(zeros ?? [])
  const summary = openingStock.summarise(resolved)
  if (!confirm) {
    res.json({ success: true, data: { summary, rows: resolved.map((r) => r.plan), zeros: z.zeros.length, zeroProblems: z.problems } })
    return
  }
  if (z.problems.length) throw new AppError(`Some lines counted as nought have problems: ${z.problems.slice(0, 3).join(' ')}`, 400, 'ZERO_PROBLEMS')
  const done = await openingStock.runImport(resolved, {
    fileName: null,
    notes,
    userId: req.user?.id ?? null,
    kind: kind ?? null,
    requestKey: requestKey ?? null,
    zeros: z.zeros,
    addMore,
    fileHash: fileHash ?? null,
  })
  // Typed in a draft on the server: it is done now.
  if (draftId) await prisma.openingStockDraft.updateMany({ where: { id: draftId, closedAt: null }, data: { closedAt: new Date(), openingStockId: done.id, updatedById: req.user?.id ?? null } })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'OpeningStock',
    entityId: done.id,
    after: { number: done.number, byHand: true, lines: done.lines, stickers: done.stickers, floorsMade: done.floorsMade, onFloor: done.mos.map((m) => m.moNumber), bundles: done.bundles.length },
  })
  res.status(201).json({
    success: true,
    message: `${done.number}: ${done.lines} ${done.lines === 1 ? 'line' : 'lines'} of opening stock saved${
      done.stickers ? `, ${done.stickers} ${done.stickers === 1 ? 'sticker' : 'stickers'} ready to print` : ''
    }${onTheFloor(done)}${done.floorsMade.length ? `. Made ${done.floorsMade.join(', ')}` : ''}.`,
    data: { ...done, summary },
  })
})

/*
 * Every opening stock line, from every upload and hand entry: by kind (raw
 * materials in a store, work in progress on a process floor, finished goods
 * in a store), by place, by entry, or by a search over item, style, order,
 * lot and bundle. With the totals for the tiles and the places it is at.
 */
const FINISHED_KINDS: ItemType[] = ['FINISHED_GOOD', 'SEMI_FINISHED']

/**
 * The filters of the opening stock lines, all together: each takes several
 * values (?colour=Navy&colour=White) and a line must match every filter
 * given. Style and colour match what the line said or, left empty, what its
 * item is filed under; a process is a department or, for stock in a store,
 * the word the line gave (Store, Finished Goods).
 */
function openingLinesWhere(query: Record<string, unknown>): Prisma.OpeningStockLineWhereInput {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => String(x).trim()).filter(Boolean)
  const like = (v: string) => ({ contains: v, mode: 'insensitive' as const })
  const and: Prisma.OpeningStockLineWhereInput[] = []
  // Raw materials wherever they lie; semi-finished parts, and garments still at a
  // process; finished garments in a store.
  const group = text(query.group)
  if (group === 'RM') and.push({ item: { type: { notIn: [...FINISHED_KINDS, 'FIXED_ASSET'] } } })
  if (group === 'FA') and.push({ item: { type: 'FIXED_ASSET' } })
  if (group === 'SFG') and.push({ OR: [{ item: { type: 'SEMI_FINISHED' } }, { departmentId: { not: null }, item: { type: 'FINISHED_GOOD' } }] })
  if (group === 'FG') and.push({ departmentId: null, item: { type: 'FINISHED_GOOD' } })
  const entry = text(query.entry)
  if (entry) and.push({ openingStockId: entry })
  // Item Name and Item Code both pick items; given both, a line is one of each.
  for (const key of ['item', 'code']) {
    const ids = list(query[key])
    if (ids.length) and.push({ itemId: { in: ids } })
  }
  const categories = list(query.category)
  if (categories.length) and.push({ item: { categoryId: { in: categories } } })
  const styles = list(query.style)
  if (styles.length) and.push({ OR: [{ styleText: { in: styles } }, { styleText: null, item: { style: { code: { in: styles } } } }] })
  const colours = list(query.colour)
  if (colours.length) and.push({ OR: [{ colour: { in: colours } }, { colour: null, item: { color: { in: colours } } }] })
  // A garment's size from its run (by id), or a variant's own size ("i:24L", 1 Dec 2026).
  const sizes = list(query.size)
  if (sizes.length) {
    const runSizes = sizes.filter((s) => !s.startsWith('i:'))
    const itemSizes = sizes.filter((s) => s.startsWith('i:')).map((s) => s.slice(2))
    and.push({
      OR: [...(runSizes.length ? [{ sizeId: { in: runSizes } }] : []), ...(itemSizes.length ? [{ sizeId: null, item: { size: { in: itemSizes } } }] : [])],
    })
  }
  const processes = list(query.process)
  if (processes.length) {
    const departments = processes.filter((p) => p.startsWith('d:')).map((p) => p.slice(2))
    const words = processes.filter((p) => p.startsWith('t:')).map((p) => p.slice(2))
    and.push({
      OR: [
        ...(departments.length ? [{ departmentId: { in: departments } }] : []),
        ...(words.length ? [{ departmentId: null, processText: { in: words } }] : []),
        ...(words.includes('Store') ? [{ departmentId: null, processText: null }] : []),
      ],
    })
  }
  const places = list(query.place)
  if (places.length) and.push({ warehouseId: { in: places } })
  const orders = list(query.order)
  if (orders.length) and.push({ orderNo: { in: orders } })
  const lots = list(query.lot)
  if (lots.length) and.push({ lotNo: { in: lots } })
  // Whose (1 Dec 2026): OWN is our own stock; anything else a customer's id.
  const owners = list(query.customer)
  if (owners.length) {
    const theirs = owners.filter((o) => o !== 'OWN')
    and.push({ OR: [...(owners.includes('OWN') ? [{ ownership: 'OWNED' as const }] : []), ...(theirs.length ? [{ ownerCustomerId: { in: theirs } }] : [])] })
  }
  // Dates: the opening date, or the day the entry was saved (India's day).
  const from = text(query.from)
  const to = text(query.to)
  if (from || to) {
    const day = (d: string, end: boolean) => new Date(`${d}T${end ? '23:59:59.999' : '00:00:00'}+05:30`)
    if (text(query.dateOf) === 'entered') {
      and.push({ openingStock: { createdAt: { ...(from ? { gte: day(from, false) } : {}), ...(to ? { lte: day(to, true) } : {}) } } })
    } else {
      and.push({ openingDate: { ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}), ...(to ? { lte: new Date(`${to}T00:00:00Z`) } : {}) } })
    }
  }
  const q = text(query.q)
  if (q) {
    and.push({
      OR: [
        { orderNo: like(q) },
        { styleText: like(q) },
        { lotNo: like(q) },
        { bundleNo: like(q) },
        { colour: like(q) },
        { remarks: like(q) },
        { item: { OR: [{ code: like(q) }, { name: like(q) }, { designNo: like(q) }, { color: like(q) }, { style: { code: like(q) } }] } },
        { openingStock: { number: like(q) } },
      ],
    })
  }
  return and.length ? { AND: and } : {}
}

/*
 * What each filter can offer: every value the opening stock lines hold, with
 * how many lines have it — items by name and by code, categories, styles,
 * colours, sizes in run order, processes, locations, orders and lots.
 */
router.get('/opening-stock/filters', requirePermission(MODULE, 'view'), async (_req, res) => {
  type Opt = { value: string; label: string; sub?: string | null; lines: number }
  const [items, categories, styles, colours, sizes, processes, locations, orders, lots, owners, itemSizes] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string; code: string; name: string; designNo: string | null; color: string | null; styleId: string | null; lines: number }>>`
      SELECT i.id, i.code, i.name, i."designNo", i.color, i."styleId", COUNT(*)::int AS lines
      FROM ld_erp.opening_stock_lines l JOIN ld_erp.items i ON i.id = l."itemId"
      GROUP BY i.id, i.code, i.name, i."designNo", i.color, i."styleId" ORDER BY i.name`,
    prisma.$queryRaw<Array<{ id: string; name: string; lines: number }>>`
      SELECT c.id, c.name, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l JOIN ld_erp.items i ON i.id = l."itemId"
      JOIN ld_erp.item_categories c ON c.id = i."categoryId" GROUP BY c.id, c.name ORDER BY c.name`,
    prisma.$queryRaw<Array<{ value: string; lines: number }>>`
      SELECT COALESCE(l."styleText", s.code) AS value, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l
      JOIN ld_erp.items i ON i.id = l."itemId" LEFT JOIN ld_erp.styles s ON s.id = i."styleId"
      WHERE COALESCE(l."styleText", s.code) IS NOT NULL GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<Array<{ value: string; lines: number }>>`
      SELECT COALESCE(l.colour, i.color) AS value, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l
      JOIN ld_erp.items i ON i.id = l."itemId" WHERE COALESCE(l.colour, i.color) IS NOT NULL GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<Array<{ id: string; code: string; run: string | null; lines: number }>>`
      SELECT z.id, z.code, g.name AS run, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l JOIN ld_erp.sizes z ON z.id = l."sizeId"
      LEFT JOIN ld_erp.size_groups g ON g.id = z."sizeGroupId"
      GROUP BY z.id, z.code, z.sequence, g.name ORDER BY g.name, z.sequence, z.code`,
    prisma.$queryRaw<Array<{ value: string; label: string; lines: number }>>`
      SELECT CASE WHEN l."departmentId" IS NOT NULL THEN 'd:' || l."departmentId" ELSE 't:' || COALESCE(l."processText", 'Store') END AS value,
             COALESCE(d.name, l."processText", 'Store') AS label, COUNT(*)::int AS lines
      FROM ld_erp.opening_stock_lines l LEFT JOIN ld_erp.departments d ON d.id = l."departmentId"
      GROUP BY 1, 2 ORDER BY 2`,
    prisma.$queryRaw<Array<{ id: string; name: string; lines: number }>>`
      SELECT w.id, w.name, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l JOIN ld_erp.warehouses w ON w.id = l."warehouseId"
      GROUP BY w.id, w.name ORDER BY w.name`,
    prisma.$queryRaw<Array<{ value: string; lines: number }>>`
      SELECT l."orderNo" AS value, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l WHERE l."orderNo" IS NOT NULL GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<Array<{ value: string; lines: number }>>`
      SELECT l."lotNo" AS value, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l WHERE l."lotNo" IS NOT NULL GROUP BY 1 ORDER BY 1`,
    // Whose: our own stock, and each customer with material on the lines.
    prisma.$queryRaw<Array<{ value: string; label: string; lines: number }>>`
      SELECT COALESCE(l."ownerCustomerId", 'OWN') AS value, COALESCE(c.name, 'Our own stock') AS label, COUNT(*)::int AS lines
      FROM ld_erp.opening_stock_lines l LEFT JOIN ld_erp.customers c ON c.id = l."ownerCustomerId"
      GROUP BY 1, 2 ORDER BY (COALESCE(l."ownerCustomerId", 'OWN') <> 'OWN'), 2`,
    // A variant's own size (1 Dec 2026): raw materials in colours and sizes have no size run.
    prisma.$queryRaw<Array<{ value: string; lines: number }>>`
      SELECT i.size AS value, COUNT(*)::int AS lines FROM ld_erp.opening_stock_lines l JOIN ld_erp.items i ON i.id = l."itemId"
      WHERE l."sizeId" IS NULL AND i.size IS NOT NULL GROUP BY 1 ORDER BY 1`,
  ])
  const plain = (rows: Array<{ value: string; lines: number }>): Opt[] => rows.map((r) => ({ value: r.value, label: r.value, lines: r.lines }))
  res.json({
    success: true,
    data: {
      // Same-name fabrics told apart by their design no. and colour beside the code.
      item: items.map((i) => ({ value: i.id, label: i.name, sub: [i.code, itemShadeText(i)].filter(Boolean).join(' · '), lines: i.lines })),
      code: [...items]
        .sort((a, b) => a.code.localeCompare(b.code))
        .map((i) => ({ value: i.id, label: i.code, sub: [i.name, itemShadeText(i)].filter(Boolean).join(' · '), lines: i.lines })),
      category: categories.map((c) => ({ value: c.id, label: c.name, lines: c.lines })),
      style: plain(styles),
      colour: plain(colours),
      size: [
        ...sizes.map((z) => ({ value: z.id, label: z.code, sub: z.run, lines: z.lines })),
        ...itemSizes.map((z) => ({ value: `i:${z.value}`, label: z.value, sub: 'Item size', lines: z.lines })),
      ],
      process: processes.map((p) => ({ value: p.value, label: p.label, lines: p.lines })),
      place: locations.map((w) => ({ value: w.id, label: w.name, lines: w.lines })),
      order: plain(orders),
      lot: plain(lots),
      customer: owners.map((o) => ({ value: o.value, label: o.label, lines: o.lines })),
    },
  })
})

/*
 * The lines, style by style: a style's lines one after another (by item,
 * colour and size within it), then the lines with no style — fabric, trims,
 * packing.
 */
router.get('/opening-stock/lines', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100))
  const where = openingLinesWhere(req.query as Record<string, unknown>)
  const [keys, kinds] = await Promise.all([
    prisma.openingStockLine.findMany({
      where,
      select: {
        id: true,
        styleText: true,
        colour: true,
        rowNo: true,
        value: true,
        openingStock: { select: { createdAt: true } },
        item: { select: { name: true, designNo: true, color: true, style: { select: { code: true } } } },
        size: { select: { sequence: true } },
      },
    }),
    prisma.$queryRaw<Array<{ kind: string; lines: number; value: number }>>`
      SELECT CASE WHEN i.type = 'FIXED_ASSET' THEN 'FA'
                  WHEN i.type NOT IN ('FINISHED_GOOD', 'SEMI_FINISHED') THEN 'RM'
                  WHEN i.type = 'SEMI_FINISHED' OR l."departmentId" IS NOT NULL THEN 'SFG'
                  ELSE 'FG' END AS kind,
             COUNT(*)::int AS lines, COALESCE(SUM(l.value), 0)::float8 AS value
      FROM ld_erp.opening_stock_lines l JOIN ld_erp.items i ON i.id = l."itemId"
      GROUP BY 1`,
  ])
  const styleOf = (k: (typeof keys)[number]) => k.styleText ?? k.item.style?.code ?? null
  const colourOf = (k: (typeof keys)[number]) => k.colour ?? k.item.color ?? ''
  keys.sort((a, b) => {
    const sa = styleOf(a)
    const sb = styleOf(b)
    if (sa !== sb) return !sa ? 1 : !sb ? -1 : sa.localeCompare(sb, undefined, { numeric: true })
    return (
      a.item.name.localeCompare(b.item.name) ||
      // Same-name fabric, design by design.
      (a.item.designNo ?? '').localeCompare(b.item.designNo ?? '', undefined, { numeric: true }) ||
      colourOf(a).localeCompare(colourOf(b)) ||
      (a.size?.sequence ?? 0) - (b.size?.sequence ?? 0) ||
      b.openingStock.createdAt.getTime() - a.openingStock.createdAt.getTime() ||
      a.rowNo - b.rowNo
    )
  })

  const start = (page - 1) * limit
  const pageKeys = keys.slice(start, start + limit)
  const full = await prisma.openingStockLine.findMany({
    where: { id: { in: pageKeys.map((k) => k.id) } },
    include: {
      openingStock: { select: { id: true, number: true, fileName: true, reversedAt: true } },
      item: {
        select: {
          code: true,
          name: true,
          type: true,
          ...ITEM_SHADE,
          categoryId: true,
          packType: true,
          packQty: true,
          uom: { select: { symbol: true, name: true } },
          style: { select: { code: true } },
          // Its category and, above it, the main category (Raw Materials, Finished Goods…).
          category: { select: { name: true, parent: { select: { name: true } } } },
        },
      },
      warehouse: { select: { id: true, name: true } },
      department: { select: { name: true } },
      size: { select: { code: true } },
      // Whose (1 Dec 2026): a customer's material is named on its line.
      ownerCustomer: { select: { id: true, name: true } },
    },
  })
  const packing = await openingStock.linesPacking(full)
  // Taken back (spec §9), on its own row or with its entry: shown so, and no longer valued.
  const byId = new Map(full.map((l) => [l.id, { ...l, takenBack: l.dedupeKey.includes('|reversed:'), stickers: packing.get(l.id) ?? null }]))
  res.json({
    success: true,
    data: {
      lines: pageKeys.map((k) => byId.get(k.id)!).filter(Boolean),
      total: keys.length,
      value: keys.reduce((t, k) => t + Number(k.value), 0),
      page,
      limit,
      kinds: Object.fromEntries(kinds.map((k) => [k.kind, { lines: k.lines, value: Number(k.value) }])),
    },
  })
})

router.get('/opening-stock', requirePermission(MODULE, 'view'), async (_req, res) => {
  const docs = await prisma.openingStock.findMany({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, number: true, fileName: true, notes: true, kind: true, createdAt: true, createdBy: { select: { name: true } },
      // Taken back, and any correction or reversal still waiting for approval.
      reversedAt: true,
      changes: { where: { status: 'PENDING' }, select: { number: true, kind: true } },
    },
  })
  const totals = await prisma.openingStockLine.groupBy({
    by: ['openingStockId'],
    _count: { _all: true },
    _sum: { value: true },
    _min: { openingDate: true },
  })
  const byDoc = new Map(totals.map((t) => [t.openingStockId, t]))
  res.json({
    success: true,
    data: docs.map((d) => ({
      ...d,
      lines: byDoc.get(d.id)?._count._all ?? 0,
      value: Number(byDoc.get(d.id)?._sum.value ?? 0),
      openingDate: byDoc.get(d.id)?._min.openingDate ?? null,
    })),
  })
})

/*
 * Opening stock put right, never deleted: a line that came in without a rate
 * valued (Inventory → approve); a correction or a whole entry's reversal
 * asked for with a reason, and posted once approved by someone else with
 * Inventory → approve (an Admin may approve their own).
 */
const openingRateBody = zod.object({ rate: zod.number().positive('Give the rate: more than nought').max(10_000_000) })
router.post('/opening-stock/lines/:id/rate', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { rate } = openingRateBody.parse(req.body)
  const done = await openingControl.setOpeningRate(req.params.id, rate, req.user?.id ?? null)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'OpeningStockLine', entityId: req.params.id, before: { valuationPending: true }, after: { rate: done.rate, value: done.value, repriced: done.repriced } })
  const valued = `${done.number} row ${done.row} (${done.item}) valued at ₹${done.rate}: ₹${done.value.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
  res.json({
    success: true,
    message: done.onFloor
      ? `${valued}. Its pieces are on the production floor, so the value stays on the line: they carry no stock value until they are packed.`
      : `${valued} from the opening date.${done.repriced ? ` ${done.repriced} later ${done.repriced === 1 ? 'movement' : 'movements'} priced again.` : ''}`,
    data: done,
  })
})

/** "row 3" or "rows 3, 5". */
const rowWords = (rows: number[]) => `${rows.length === 1 ? 'row' : 'rows'} ${rows.join(', ')}`

const openingChangeBody = zod.object({
  kind: zod.enum(['CORRECTION', 'REVERSAL']),
  reason: zod.string().trim().min(3, 'Say why').max(500),
  lines: zod
    .array(zod.object({ lineId: zod.string().min(1), qty: zod.number().min(0).nullish(), rate: zod.number().min(0).nullish() }))
    .max(3000)
    .optional(),
})
router.post('/opening-stock/:id/changes', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const body = openingChangeBody.parse(req.body)
  const made = await openingControl.requestChange({ openingStockId: req.params.id, ...body }, req.user?.id ?? null)
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'OpeningStockChange', entityId: made.id, after: { number: made.number, kind: body.kind, reason: body.reason, lines: body.lines?.length ?? 0 } })
  // Rows taken back on their own (spec §9) are named; a whole entry's reversal and a correction read as before.
  const rows = body.kind === 'REVERSAL' && Array.isArray(made.lines) ? (made.lines as Array<{ row: number }>).map((l) => l.row) : []
  res.status(201).json({
    success: true,
    message: `${made.number}: ${rows.length ? `taking back ${rowWords(rows)}` : body.kind === 'REVERSAL' ? 'reversal' : 'correction'} asked for. It is posted once someone with Inventory → approve approves it.`,
    data: made,
  })
})

router.get('/opening-stock/changes', requirePermission(MODULE, 'view'), async (req, res) => {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  res.json({ success: true, data: await openingControl.listChanges({ openingStockId: text(req.query.entry), status: text(req.query.status) }) })
})

const openingDecisionBody = zod.object({ note: zod.string().trim().max(500).optional().nullable() })
router.post('/opening-stock/changes/:id/approve', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { note } = openingDecisionBody.parse(req.body ?? {})
  const done = await openingControl.approveChange(req.params.id, { id: req.user!.id, isAdmin: isAdmin(req.user) }, note)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'APPROVE',
    entityType: 'OpeningStockChange',
    entityId: done.id,
    after: { number: done.number, kind: done.kind, entry: done.entry, repriced: done.repriced, rows: done.rows, removedMos: done.removedMos, closedMos: done.closedMos },
  })
  // What a take-back did: stock out of its stores, pieces off the floor (spec §9), and the orders it made removed.
  const stockRows = done.rows.length - done.floor
  const what =
    done.kind !== 'REVERSAL'
      ? 'corrected'
      : !done.whole
        ? `${rowWords(done.rows)} taken back off the production floor`
        : `taken back — ${[stockRows || !done.floor ? 'its stock out again, its stickers voided' : null, done.floor ? 'its pieces off the production floor' : null].filter(Boolean).join('; ')}`
  const orders = [
    done.removedMos.length ? ` ${done.removedMos.join(', ')} removed: made for opening pieces only, and none are left on ${done.removedMos.length === 1 ? 'it' : 'them'}.` : '',
    done.closedMos.length ? ` ${done.closedMos.join(', ')} closed instead: something else still refers to ${done.closedMos.length === 1 ? 'it' : 'them'}.` : '',
  ].join('')
  res.json({
    success: true,
    message: `${done.number} approved: ${done.entry} ${what}.${orders}${done.repriced ? ` ${done.repriced} later ${done.repriced === 1 ? 'movement' : 'movements'} priced again.` : ''}`,
    data: done,
  })
})
router.post('/opening-stock/changes/:id/reject', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const note = zod.object({ note: zod.string().trim().min(3, 'Say why it is turned down').max(500) }).parse(req.body ?? {}).note
  const done = await openingControl.rejectChange(req.params.id, req.user!.id, note)
  await writeAuditLog(req, { module: MODULE, action: 'REJECT', entityType: 'OpeningStockChange', entityId: done.id, after: { number: done.number, note } })
  res.json({ success: true, message: `${done.number} turned down: nothing was posted.`, data: done })
})
router.post('/opening-stock/changes/:id/withdraw', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const done = await openingControl.withdrawChange(req.params.id, { id: req.user!.id, isAdmin: isAdmin(req.user) })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'OpeningStockChange', entityId: done.id, after: { number: done.number, status: done.status } })
  res.json({ success: true, message: `${done.number} withdrawn: nothing was posted.`, data: done })
})

router.get('/opening-stock/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const doc = await prisma.openingStock.findUnique({
    where: { id: req.params.id },
    include: {
      createdBy: { select: { name: true } },
      reversedBy: { select: { name: true } },
      changes: {
        orderBy: { requestedAt: 'desc' },
        select: {
          id: true, number: true, kind: true, status: true, reason: true, lines: true, requestedAt: true, decidedAt: true, decisionNote: true,
          requestedById: true, requestedBy: { select: { name: true } }, decidedBy: { select: { name: true } },
        },
      },
      lines: {
        orderBy: { rowNo: 'asc' },
        include: {
          item: {
            select: {
              code: true,
              name: true,
              type: true,
              ...ITEM_SHADE,
              uom: { select: { symbol: true } },
              style: { select: { code: true } },
              category: { select: { name: true } },
            },
          },
          warehouse: { select: { name: true } },
          department: { select: { name: true } },
          size: { select: { code: true } },
          // Placed on the Production Floor (spec §6, §7): the order and bundle it became.
          mo: { select: { moNumber: true } },
          bundle: { select: { code: true } },
        },
      },
    },
  })
  if (!doc) throw new AppError('That opening stock upload does not exist.', 404, 'NOT_FOUND')
  res.json({ success: true, data: { ...doc, lines: doc.lines.map((l) => ({ ...l, takenBack: l.dedupeKey.includes('|reversed:') })) } })
})

/*
 * Inventory → Process Stock: where every order's pieces are on the production
 * floor now, read from the floor ledger (docs/superpowers/specs/
 * 2026-12-15-opening-wip-on-floor-design.md §5). Read-only: pieces move only
 * on the Production Floor, so there is no move here.
 */
router.get('/process-stock', requirePermission(MODULE, 'view'), async (req, res) => {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const data = await processStock.processStock({
    q: text(req.query.q),
    stageId: text(req.query.stageId),
    brandId: text(req.query.brandId),
    withPieces: ['1', 'true'].includes(text(req.query.withPieces) ?? ''),
  })
  res.json({ success: true, data })
})

export default router
