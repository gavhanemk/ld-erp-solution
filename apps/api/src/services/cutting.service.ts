import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../middleware/errorHandler'
import { ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { recordMovement } from './stock.service'
import { ownShare } from './brandStock.service'
import { lockMo, postEvent, reverseEvent } from './wip.service'
import { nextChallanNo } from './challanNo'
import { syncProgress } from './floor.service'
import { reverseLinks, writeLinks } from './sticker/traceLinks.service'
import { captureFields, captureOf } from './sticker/floorCapture'
import { bomByColour, linesForColour } from '../lib/bomColours'
import { giveRolls, rollsGivenOn, rollsToGive, takeRollsBack } from './sticker/cuttingRolls.service'
import { getNumericPreference } from '../lib/preferences'
import { linkReplacement, replacementFor } from './sticker/replaceCut.service'

/**
 * Cutting, recorded against a manufacturing order — the cutting document.
 *
 * The store issues fabric to the cutting floor on a requisition; a cutting
 * says what happened to it there: the fabric used and the cut waste, against
 * one line of the order (a style in one colour), lay by lay — lot, marker
 * ratio, layers, who cut it — and the pieces cut by size, planned against
 * actual. Whatever is left goes back to the store on a floor return.
 *
 * On an order with a route the cutting sheet works in two steps, as the
 * cutting department does: sizes are issued to a cutting contractor (a lay,
 * with its lot, ratio and fabric), and what comes back cut is received
 * against that issue. The pieces received are tied into bundles of a chosen
 * size, each with its own number for the sticker, and go on the production
 * ledger as done at the cutting step, ready to send on. Nothing is issued for
 * cutting before the order's materials have been issued to it. On an order
 * without a route pieces are counted as before, and can be put into a store
 * as semi-finished panels.
 *
 * Numbered from the order (MO-2627-0001-C1, -C2). Cancelling takes the pieces
 * back — refused once any of them has moved on.
 */

type Db = Prisma.TransactionClient

const round3 = (n: number) => Math.round(n * 1000) / 1000
const round2 = (n: number) => Math.round(n * 100) / 100
const isFabric = (cat: { name: string; parent: { name: string } | null } | null) =>
  /fabric/i.test(cat?.name ?? '') || /fabric/i.test(cat?.parent?.name ?? '')
/** A fabric as a message names it: with its design and colour, as two of one name can be issued to an order. */
const fabricWords = (f: { name: string; designNo: string | null; color: string | null; styleId: string | null }) => {
  const shade = itemShadeText(f)
  return shade ? `${f.name} (${shade})` : f.name
}

/** Pieces to a bundle when nothing else is said and the setting cannot be read. */
export const DEFAULT_BUNDLE_SIZE = 10

/** A last bundle this small or smaller joins the one before it (Settings → Stickers and floor, 24 Dec 2026). */
export async function smallLastBundleQty(): Promise<number> {
  const n = Math.floor(await getNumericPreference('stickerSmallLastBundle', 3))
  return n >= 0 ? n : 3
}

/** Receive cut warns when fabric per piece is more than this % above the BOM (Settings → Stickers and floor). */
export async function fabricOverBomPct(): Promise<number> {
  const n = await getNumericPreference('stickerFabricOverBomPct', 3)
  return n >= 0 ? n : 3
}

/** India's calendar day of a moment: what "today" and an issue's date mean on the floor. */
const indiaDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)

/**
 * What Receive cut's Pieces per bundle starts with: the number saved in Settings → Stickers and floor, or 0 to start
 * empty (the owner, 24 Dec 2026: "if the user filled it in settings then it comes pre-filled").
 */
export async function presetBundleQty(): Promise<number> {
  const n = Math.floor(await getNumericPreference('stickerStandardBundleQty', 0))
  return n >= 1 ? n : 0
}

/** Pieces to a bundle when nothing else is said: the standard set in Settings → Stickers and floor (24 Dec 2026). */
export async function standardBundleQty(): Promise<number> {
  const n = Math.floor(await getNumericPreference('stickerStandardBundleQty', DEFAULT_BUNDLE_SIZE))
  return n >= 1 ? n : DEFAULT_BUNDLE_SIZE
}

const sizeQty = z.array(z.object({ sizeId: z.string().min(1), qty: z.number().int().min(0).max(1_000_000) }))

export const cuttingSchema = z.object({
  // Who cut it, scanned or not, the phone's clock (docs/16 R23).
  ...captureFields,
  cutDate: z.coerce.date().optional(),
  /** The order line cut: one style in one colour. */
  moLineId: z.string().optional().nullable(),
  fabricItemId: z.string().min(1, 'Say which fabric was cut'),
  /**
   * The fabric given to the contractor for the lay, as received — set when it
   * was left off at issue, or put right. Left out, the issue's stays.
   */
  fabricGiven: z.number().min(0, 'Fabric given cannot be negative').max(9_999_999).optional().nullable(),
  fabricUsed: z.number().min(0, 'Fabric used cannot be negative').max(9_999_999),
  wastage: z.number().min(0, 'Waste cannot be negative').max(9_999_999).optional(),
  // Part layers allowed (0.1, 2.5), kept to two decimal places like the column.
  noOfLayers: z.number().min(0, 'Layers cannot be negative').max(10_000).transform((n) => Math.round(n * 100) / 100).optional().nullable(),
  lotNo: z.string().trim().max(60).optional().nullable(),
  ratio: z.string().trim().max(120).optional().nullable(),
  cutterName: z.string().trim().max(120).optional().nullable(),
  /** Pieces to a bundle; 0 or empty ties each size into one bundle. */
  bundleSize: z.number().int().min(0).max(10_000).optional().nullable(),
  /** What the lay was planned to give, by size. */
  planned: sizeQty.optional(),
  /** Pieces cut by size, for a line with sizes. */
  sizes: sizeQty.optional(),
  /** Pieces cut, for a line without sizes. */
  pieces: z.number().int().min(0).optional(),
  /** Cut more than the order plans — an allowance — with a manager's say-so. */
  allowExcess: z.boolean().optional(),
  /** A colour cut from a fabric not its own on a colour-wise BOM: a production manager's reason, kept on the lay. */
  fabricOverrideReason: z.string().trim().max(300).optional().nullable(),
  /** Put the cut panels into a store, as this semi-finished item (orders without a route only). */
  panelItemId: z.string().optional().nullable(),
  panelWarehouseId: z.string().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  clientKey: z.string().trim().min(8).max(80).optional().nullable(),
  /**
   * Received against an issue, and more is still to come from the contractor (23 Dec 2026): this batch is
   * saved as a cutting of its own, linked to the issue, and the issue stays open with the rest. Left out or
   * false, or when the batch brings all the rest, the issue is completed as before.
   */
  moreToCome: z.boolean().optional(),
  /**
   * The bundles as tied, size by size (24 Dec 2026, the owner: "pieces per bundle is not fixed"): each size's
   * bundles add up to its good pieces, and are made as given, in this order. Left out, each size is split into
   * bundles of bundleSize as before.
   */
  bundles: z.array(z.object({ sizeId: z.string().nullable(), qty: z.number().int().min(1).max(100_000) })).max(2000).optional(),
})

type Breakup = Record<string, number>
export const breakupOf = (v: unknown): Breakup => (v && typeof v === 'object' ? (v as Breakup) : {})

/** Everything the cutting form needs for one order. */
export async function cuttingPrep(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      status: true,
      heldAt: true,
      totalPlannedQty: true,
      totalCutQty: true,
      isJobWork: true,
      customerId: true,
      makeMode: true,
      so: { select: { id: true, soNumber: true, isJobWork: true, customerId: true, customer: { select: { name: true } } } },
      lines: {
        select: {
          id: true,
          color: true,
          totalQty: true,
          style: { select: { code: true, name: true } },
          sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } },
          // Its BOM's lines and their colours: on a colour-wise BOM a colour is cut from its own fabric.
          bom: { select: { lines: { select: { componentItemId: true, colors: true, componentItem: { select: { code: true, category: { select: { name: true, parent: { select: { name: true } } } } } } } } } },
        },
      },
      steps: { orderBy: { sequence: 'asc' }, select: { id: true, name: true, kind: true, execution: true, operationId: true, jobWorker: { select: { id: true, name: true } } } },
      cuttingOrders: {
        where: { status: { not: 'CANCELLED' } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          cutOrderNumber: true,
          cutDate: true,
          moLineId: true,
          fabricItemId: true,
          fabricIssued: true,
          fabricUsed: true,
          wastage: true,
          actualPieces: true,
          plannedPieces: true,
          sizeBreakup: true,
          plannedBreakup: true,
          lotNo: true,
          ratio: true,
          cutterName: true,
          noOfLayers: true,
          bundleSize: true,
          status: true,
          notes: true,
          jobWorkOrderId: true,
          fabricItem: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
          panelItem: { select: { code: true, name: true } },
          panelWarehouse: { select: { name: true } },
          createdBy: { select: { name: true } },
          _count: { select: { bundles: true } },
        },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')

  // What was issued to this order, item by item, less what came back.
  const issued = await db.materialRequisitionLine.findMany({
    where: { mr: { moId: mo.id }, issuedQty: { gt: 0 } },
    select: {
      itemId: true,
      issuedQty: true,
      returnedQty: true,
      ownership: true,
      ownerCustomerId: true,
      ownerCustomer: { select: { name: true } },
      item: {
        select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } },
      },
    },
  })
  type Owner = { ownerCustomerId: string | null; name: string; issued: number }
  const byItem = new Map<
    string,
    {
      itemId: string
      code: string
      name: string
      designNo: string | null
      color: string | null
      styleId: string | null
      uom: string | null
      fabric: boolean
      issued: number
      owners: Map<string, Owner>
    }
  >()
  for (const l of issued) {
    const row = byItem.get(l.itemId) ?? {
      itemId: l.itemId,
      code: l.item.code,
      name: l.item.name,
      // Its design and colour, so two fabrics of one name issued to the order are told apart.
      designNo: l.item.designNo,
      color: l.item.color,
      styleId: l.item.styleId,
      uom: l.item.uom?.symbol ?? null,
      fabric: isFabric(l.item.category),
      issued: 0,
      owners: new Map<string, Owner>(),
    }
    const net = round3(Number(l.issuedQty) - Number(l.returnedQty))
    row.issued = round3(row.issued + net)
    // Whose cloth it is, owner by owner: the panels cut from it are theirs.
    const theirs = l.ownership === 'CUSTOMER_OWNED' ? l.ownerCustomerId : null
    const o = row.owners.get(theirs ?? '') ?? { ownerCustomerId: theirs, name: theirs ? (l.ownerCustomer?.name ?? 'the customer') : 'ours', issued: 0 }
    o.issued = round3(o.issued + net)
    row.owners.set(theirs ?? '', o)
    byItem.set(l.itemId, row)
  }
  const fabrics = [...byItem.values()]
    .map((f) => {
      // Cuts by a job worker (Part 6) used the fabric on their challan, not this: left out.
      const ours = mo.cuttingOrders.filter((c) => c.fabricItemId === f.itemId && !c.jobWorkOrderId)
      const accounted = round3(ours.reduce((s, c) => s + Number(c.fabricUsed ?? 0) + Number(c.wastage ?? 0), 0))
      // Who the fabric still on the floor belongs to. One owner: the panels
      // are theirs. More than one — ours and a customer's, or two customers'
      // — and nobody can say whose a cut panel is, so cutting is refused
      // until one of them goes back to the store.
      const owners = [...f.owners.values()].filter((o) => o.issued > 0.0005)
      const only = owners.length === 1 ? owners[0] : null
      // Given to cutters on lays still out (not yet used or wasted): not free to give again.
      const withCutters = round3(ours.filter((c) => c.status === 'IN_PROGRESS').reduce((s, c) => s + Number(c.fabricIssued ?? 0), 0))
      return {
        itemId: f.itemId,
        code: f.code,
        name: f.name,
        designNo: f.designNo,
        color: f.color,
        styleId: f.styleId,
        uom: f.uom,
        fabric: f.fabric,
        issued: f.issued,
        theirs: !!only?.ownerCustomerId,
        ownerCustomerId: only?.ownerCustomerId ?? null,
        mixed: owners.length > 1 ? owners.map((o) => o.name) : null,
        accounted,
        left: round3(f.issued - accounted),
        withCutters,
        free: round3(f.issued - accounted - withCutters),
      }
    })
    // Same-name fabrics (one per design and colour) side by side, in code order.
    .sort((a, b) => Number(b.fabric) - Number(a.fabric) || a.name.localeCompare(b.name) || a.code.localeCompare(b.code))

  // Pieces by size, for the whole order (cuttings made before lines were
  // recorded count here) and line by line.
  const planned = new Map<string, { sizeId: string; code: string; sequence: number; planned: number; cut: number }>()
  for (const l of mo.lines) {
    for (const z of l.sizes) {
      const row = planned.get(z.sizeId) ?? { sizeId: z.sizeId, code: z.size.code, sequence: z.size.sequence, planned: 0, cut: 0 }
      row.planned += z.qty
      planned.set(z.sizeId, row)
    }
  }
  for (const c of mo.cuttingOrders) {
    for (const [sizeId, qty] of Object.entries(breakupOf(c.sizeBreakup))) {
      const row = planned.get(sizeId)
      if (row) row.cut += Number(qty)
    }
  }
  const sizes = [...planned.values()].sort((a, b) => a.sequence - b.sequence)

  const lines = mo.lines.map((l) => {
    const mine = mo.cuttingOrders.filter((c) => c.moLineId === l.id)
    const cutBySize = new Map<string, number>()
    for (const c of mine) for (const [sizeId, qty] of Object.entries(breakupOf(c.sizeBreakup))) cutBySize.set(sizeId, (cutBySize.get(sizeId) ?? 0) + Number(qty))
    // A colour-wise BOM (21 Dec 2026): this colour's own fabrics, what it is cut from. Null: any fabric issued, as before.
    const own = l.bom && bomByColour(l.bom.lines) ? linesForColour(l.bom.lines, l.color).filter((b) => isFabric(b.componentItem.category)) : null
    return {
      id: l.id,
      style: l.style,
      color: l.color,
      totalQty: l.totalQty,
      ownFabrics: own ? [...new Set(own.map((b) => b.componentItemId))] : null,
      ownFabricCodes: own ? [...new Set(own.map((b) => b.componentItem.code))] : [],
      cut: mine.reduce((s, c) => s + c.actualPieces, 0),
      sizes: [...l.sizes]
        .sort((a, b) => a.size.sequence - b.size.sequence)
        .map((z) => ({ sizeId: z.sizeId, code: z.size.code, planned: z.qty, cut: cutBySize.get(z.sizeId) ?? 0 })),
    }
  })

  const [panelItems, warehouses, lastBundle] = await Promise.all([
    // Never a parent with colour and size variants: it holds no stock of its
    // own, so panels go in as one of its variants, named with their shade.
    db.item
      .findMany({
        where: { type: 'SEMI_FINISHED', isActive: true, variants: { none: {} } },
        select: { id: true, code: true, name: true, ...ITEM_SHADE },
        orderBy: { name: 'asc' },
      })
      .then((items) => items.map((i) => ({ ...i, shade: itemShadeText(i) }))),
    db.warehouse.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.productionBundle.aggregate({ where: { moId: mo.id }, _max: { bundleNo: true } }),
  ])
  const cuttingStep = mo.steps.find((s) => s.kind === 'CUTTING') ?? null
  // Cutting done by a job worker (job work Part 6), with our stitching next: issued and received on this sheet like
  // any lay, against the order's Job Work Out order for its cutting. Not for a complete outsource: its garments come
  // back made (Part 4).
  const outside = cuttingStep?.execution === 'OUTSOURCED' && mo.makeMode !== 'COMPLETE_OUTSOURCE' ? await outsideCutting(db, mo.id, cuttingStep, mo.cuttingOrders) : null

  return {
    mo: {
      id: mo.id,
      moNumber: mo.moNumber,
      status: mo.status,
      held: !!mo.heldAt,
      totalPlannedQty: mo.totalPlannedQty,
      totalCutQty: mo.totalCutQty,
      so: mo.so,
      isJobWork: mo.isJobWork,
      customerId: mo.customerId,
      routed: mo.steps.length > 0,
      cuttingStep,
      nextBundleNo: (lastBundle._max.bundleNo ?? 0) + 1,
    },
    defaultBundleSize: await standardBundleQty(),
    fabrics,
    sizes,
    lines,
    cuttings: mo.cuttingOrders,
    panelItems,
    warehouses,
    outside,
  }
}

/** The order's Job Work Out orders that can be cut on: approved, not closed or cancelled. */
const CUT_ON: Prisma.JobWorkOrderWhereInput['status'] = { notIn: ['DRAFT', 'CANCELLED', 'CLOSED', 'SHORT_CLOSED'] }

/**
 * Cutting by a job worker (job work Part 6): the MO's Job Work Out orders for its cutting, each with the fabric its
 * challans took to the job worker — sent, less what came back, less what the cuts on it used and wasted — in the
 * shape of the sheet's own fabrics, so a lay is checked against it as one of ours is against the fabric issued to us.
 */
async function outsideCutting(
  db: Db,
  moId: string,
  step: { operationId: string; jobWorker: { id: string; name: string } | null },
  cuts: Array<{ jobWorkOrderId: string | null; fabricItemId: string | null; fabricUsed: Prisma.Decimal | null; wastage: Prisma.Decimal | null; fabricIssued: Prisma.Decimal | null; status: string }>,
) {
  const orders = await db.jobWorkOrder.findMany({
    where: { moId, source: 'STORE', moScope: 'PROCESS', operationId: step.operationId, status: CUT_ON },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      vendor: { select: { id: true, name: true } },
      challans: {
        where: { cancelledAt: null, status: { in: ['SENT', 'PARTLY_BACK', 'CLOSED'] } },
        select: {
          lines: {
            select: {
              itemId: true,
              qty: true,
              ownership: true,
              ownerCustomerId: true,
              ownerCustomer: { select: { name: true } },
              item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } }, category: { select: { name: true, parent: { select: { name: true } } } } } },
              returnLines: { where: { jobWorkReturn: { cancelledAt: null } }, select: { receivedQty: true } },
            },
          },
        },
      },
    },
  })
  return {
    jobWorker: step.jobWorker,
    orders: orders.map((o) => {
      const byItem = new Map<string, { line: (typeof o.challans)[number]['lines'][number]; sent: number; owners: Map<string, { ownerCustomerId: string | null; name: string; qty: number }> }>()
      for (const l of o.challans.flatMap((c) => c.lines)) {
        if (!isFabric(l.item.category)) continue
        const net = round3(Number(l.qty) - l.returnLines.reduce((s, r) => s + Number(r.receivedQty), 0))
        const row = byItem.get(l.itemId) ?? { line: l, sent: 0, owners: new Map() }
        row.sent = round3(row.sent + net)
        const theirs = l.ownership === 'CUSTOMER_OWNED' ? l.ownerCustomerId : null
        const w = row.owners.get(theirs ?? '') ?? { ownerCustomerId: theirs, name: theirs ? (l.ownerCustomer?.name ?? 'the customer') : 'ours', qty: 0 }
        w.qty = round3(w.qty + net)
        row.owners.set(theirs ?? '', w)
        byItem.set(l.itemId, row)
      }
      const fabrics = [...byItem.entries()].map(([itemId, { line, sent, owners }]) => {
        const mine = cuts.filter((c) => c.jobWorkOrderId === o.id && c.fabricItemId === itemId)
        const accounted = round3(mine.reduce((s, c) => s + Number(c.fabricUsed ?? 0) + Number(c.wastage ?? 0), 0))
        const withCutters = round3(mine.filter((c) => c.status === 'IN_PROGRESS').reduce((s, c) => s + Number(c.fabricIssued ?? 0), 0))
        const live = [...owners.values()].filter((w) => w.qty > 0.0005)
        const only = live.length === 1 ? live[0] : null
        return {
          itemId,
          code: line.item.code,
          name: line.item.name,
          designNo: line.item.designNo,
          color: line.item.color,
          styleId: line.item.styleId,
          uom: line.item.uom?.symbol ?? null,
          fabric: true,
          issued: sent,
          theirs: !!only?.ownerCustomerId,
          ownerCustomerId: only?.ownerCustomerId ?? null,
          mixed: live.length > 1 ? live.map((w) => w.name) : null,
          accounted,
          left: round3(sent - accounted),
          withCutters,
          free: round3(sent - accounted - withCutters),
        }
      })
      return { id: o.id, orderNumber: o.orderNumber, status: o.status, jobWorker: o.vendor, fabrics }
    }),
  }
}

/** Splits pieces into bundles of `size`: 45 in 20s is 20, 20, 5. */
export function bundleSplit(pieces: number, size: number | null | undefined, smallLast = 0) {
  if (pieces <= 0) return []
  if (!size || size <= 0 || size >= pieces) return [pieces]
  const out: number[] = []
  for (let left = pieces; left > 0; left -= size) out.push(Math.min(size, left))
  // A last bundle of a few pieces is added to the one before it (24 Dec 2026): 23 at 10 is 10 + 13. Not when the
  // limit is half a bundle or more, where it would make one bundle too big.
  if (out.length > 1 && smallLast > 0 && smallLast < size / 2 && out[out.length - 1] <= smallLast) {
    const last = out.pop()!
    out[out.length - 1] += last
  }
  return out
}

export const cutterIssueSchema = z.object({
  /** The job card cut: one style in one colour. */
  moLineId: z.string().min(1, 'Say which colour is being cut'),
  cutterName: z.string().trim().min(1, 'Name the cutting contractor').max(120),
  issuedOn: z.coerce.date().optional(),
  lotNo: z.string().trim().max(60).optional().nullable(),
  ratio: z.string().trim().max(120).optional().nullable(),
  // Part layers allowed (0.1, 2.5), kept to two decimal places like the column.
  noOfLayers: z.number().min(0, 'Layers cannot be negative').max(10_000).transform((n) => Math.round(n * 100) / 100).optional().nullable(),
  /** The fabric given to the contractor for the lay, and how much of it. */
  fabricItemId: z.string().optional().nullable(),
  fabricGiven: z.number().min(0).max(9_999_999).optional().nullable(),
  /** Pieces to cut, by size. */
  planned: sizeQty.optional(),
  /** Pieces to cut, for a line without sizes. */
  pieces: z.number().int().min(0).optional(),
  allowExcess: z.boolean().optional(),
  /** A replacement cut (Step 6): a bundle's rejected pieces cut again — its size only, a production manager's. */
  replaces: z.object({ bundleId: z.string().min(1), qty: z.number().int().min(1) }).nullish(),
  /** A colour given a fabric not its own on a colour-wise BOM: a production manager's reason, kept on the lay. */
  fabricOverrideReason: z.string().trim().max(300).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  /** The rolls handed to the contractor with the lay, ticked (22 Dec 2026): whole rolls, their metres the fabric given. */
  packageIds: z.array(z.string().min(1)).max(200).optional(),
  /** Cut by a job worker (job work Part 6): the order's Job Work Out order for its cutting; picked when there is one. */
  jobWorkOrderId: z.string().min(1).optional().nullable(),
})

/**
 * Sizes issued to a cutting contractor — the first entry on a cutting sheet.
 * Refused before the order's materials have been issued to it, and for more
 * than is left to cut of each size, counting what other contractors already
 * have in hand.
 */
/**
 * A contractor's name as it was first written. "ramesh cutting works" and
 * "Ramesh  Cutting Works" are one person, and two spellings split what they
 * cut and what they are paid, so a name typed again is matched ignoring case
 * and spacing and saved the way it was first written.
 */
export async function canonicalCutter(db: Db, typed: string) {
  const clean = typed.trim().replace(/\s+/g, ' ')
  if (!clean) return clean
  // Spelt as in the Contractors master when they are in it.
  const listed = await db.contractor.findFirst({ where: { name: { equals: clean, mode: 'insensitive' } }, select: { name: true } })
  if (listed) return listed.name
  const first = await db.cuttingOrder.findFirst({
    where: { cutterName: { equals: clean, mode: 'insensitive' } },
    select: { cutterName: true },
    orderBy: { createdAt: 'asc' },
  })
  return first?.cutterName ?? clean
}

/**
 * Every cutting contractor for the pick list: those named on any order, latest
 * first, and the active ones in the Contractors master who take on cutting —
 * so one added under Routing Masters, or from a routing, is offered at once.
 */
export async function cuttingContractors(db: Db) {
  const [rows, cutOps] = await Promise.all([
    db.cuttingOrder.groupBy({
      by: ['cutterName'],
      where: { cutterName: { not: null } },
      _count: { _all: true },
      _max: { cutDate: true },
    }),
    db.operation.findMany({ where: { kind: 'CUTTING' }, select: { id: true } }),
  ])
  const listed = cutOps.length
    ? await db.contractor.findMany({ where: { isActive: true, operationIds: { hasSome: cutOps.map((o) => o.id) } }, select: { name: true }, orderBy: { name: 'asc' } })
    : []
  const used = rows
    .filter((r) => r.cutterName?.trim())
    .map((r) => ({ name: r.cutterName as string, cuts: r._count._all, lastCut: r._max.cutDate, inMaster: false }))
    .sort((a, b) => (b.lastCut?.getTime() ?? 0) - (a.lastCut?.getTime() ?? 0))
  const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
  const inMaster = new Set(listed.map((c) => key(c.name)))
  for (const u of used) u.inMaster = inMaster.has(key(u.name))
  const seen = new Set(used.map((u) => key(u.name)))
  return [...used, ...listed.filter((c) => !seen.has(key(c.name))).map((c) => ({ name: c.name, cuts: 0, lastCut: null, inMaster: true }))]
}

/** The active contractors in the Contractors master who take on a process, for a "Done by" pick list. */
export async function contractorsFor(db: Db, operationId: string) {
  return db.contractor.findMany({ where: { isActive: true, operationIds: { has: operationId } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
}

type PrepLine = Awaited<ReturnType<typeof cuttingPrep>>['lines'][number]
type PrepFabric = Awaited<ReturnType<typeof cuttingPrep>>['fabrics'][number]

/**
 * A colour is cut from its own fabric (colour-wise BOM, 21 Dec 2026): another
 * fabric only with a production manager's reason, which is kept on the lay's
 * note. Returns that note, or null. A line whose BOM is not colour-wise may be
 * cut from any fabric issued to the order, as before.
 */
/**
 * The Job Work Out order a job worker's cut is on (job work Part 6). Null when the order's cutting is ours. Named,
 * it must be one of the order's for its cutting; not named, the only one there is.
 */
function outsideOrderFor(prep: Awaited<ReturnType<typeof cuttingPrep>>, id: string | null | undefined) {
  if (!prep.outside) {
    if (id) throw new AppError(`${prep.mo.moNumber}'s cutting is done here, not by a job worker.`, 400, 'NOT_OUTSIDE')
    return null
  }
  const { orders, jobWorker } = prep.outside
  if (id) {
    const o = orders.find((x) => x.id === id)
    if (!o) throw new AppError(`That is not an open Job Work Out order for ${prep.mo.moNumber}'s cutting.`, 400, 'NOT_THIS_ORDER')
    return o
  }
  if (!orders.length) {
    throw new AppError(
      `${prep.mo.moNumber}'s cutting is done outside${jobWorker ? ` by ${jobWorker.name}` : ''}. Send the fabric on Job Work Out (the order's Job work tab) first; the cut pieces are then received here.`,
      409,
      'NO_JOB_WORK_OUT',
    )
  }
  if (orders.length > 1) throw new AppError('Say which Job Work Out order this cutting is on.', 400, 'PICK_ORDER')
  return orders[0]
}

function colourFabricNote(line: PrepLine, fabric: Pick<PrepFabric, 'itemId' | 'code'> | undefined, reason: string | null | undefined, mayApprove: boolean): string | null {
  if (!line.ownFabrics || !fabric || line.ownFabrics.includes(fabric.itemId)) return null
  const own = line.ownFabricCodes.join(' or ')
  if (!reason?.trim()) {
    throw new AppError(`${line.color} is cut from its own fabric, ${own}: ${fabric.code} is not ${line.color}'s. A production manager can allow it with a reason.`, 400, 'WRONG_COLOUR_FABRIC')
  }
  if (!mayApprove) throw new AppError(`Cutting ${line.color} from ${fabric.code} instead of its own fabric needs a production manager.`, 403, 'NEEDS_APPROVAL')
  return `Cut from ${fabric.code} instead of ${line.color}'s own fabric (${own}): ${reason.trim()}`
}

/**
 * The fabric given to a cutter on a colour-wise BOM's line: no more than is
 * left of it — issued to the order, less what lays used and wasted, less what
 * other cutters still hold (`alsoFree`: this lay's own, when it is changed).
 */
function checkFabricGiven(line: PrepLine, fabric: PrepFabric | undefined, given: number | null | undefined, moNumber: string, alsoFree = 0) {
  if (!line.ownFabrics || !fabric || !given) return
  const free = round3(fabric.free + alsoFree)
  if (given > free + 1e-9) {
    const unit = fabric.uom ? ` ${fabric.uom}` : ''
    throw new AppError(
      `${fabric.issued}${unit} of ${fabricWords(fabric)} issued to ${moNumber}: ${fabric.accounted}${unit} used and wasted, ${round3(fabric.withCutters - alsoFree)}${unit} with cutters on other lays, so ${free}${unit} is left. ${given}${unit} is more than that.`,
      400,
      'MORE_THAN_LEFT',
    )
  }
}

/**
 * The pieces on one lay, by size, checked against what is left of each size:
 * the order's pieces, less what is cut, less what the other lays still with
 * contractors have (`others`). More than that only with `excessOk` — a
 * production manager's allowance. Used when a lay is issued, and when a lay
 * still with its contractor has its pieces changed.
 */
function layPieces(
  line: PrepLine,
  others: Array<{ plannedBreakup: Prisma.JsonValue | null; plannedPieces: number }>,
  d: { planned?: Array<{ sizeId: string; qty: number }>; pieces?: number },
  excessOk: boolean,
) {
  const withCutters = (sizeId: string) => others.reduce((s, c) => s + Number(breakupOf(c.plannedBreakup)[sizeId] ?? 0), 0)
  const planned: Breakup = {}
  if (line.sizes.length) {
    for (const z of d.planned ?? []) {
      if (z.qty <= 0) continue
      const own = line.sizes.find((x) => x.sizeId === z.sizeId)
      if (!own) throw new AppError(`That size is not on ${line.style.code} ${line.color}`, 400, 'BAD_SIZE')
      const out = withCutters(z.sizeId)
      if (!excessOk && own.cut + out + (planned[z.sizeId] ?? 0) + z.qty > own.planned) {
        throw new AppError(
          `${line.style.code} ${line.color}, size ${own.code}: ${own.planned} to make, ${own.cut} cut and ${out} out on other lays, so ${z.qty} is too many.`,
          400,
          'MORE_THAN_PLANNED',
        )
      }
      planned[z.sizeId] = (planned[z.sizeId] ?? 0) + z.qty
    }
  }
  const pieces = line.sizes.length ? Object.values(planned).reduce((s, n) => s + n, 0) : d.pieces ?? 0
  if (pieces <= 0) throw new AppError('Enter how many pieces of each size are issued for cutting.', 400, 'NOTHING_ISSUED')
  if (!line.sizes.length && !excessOk) {
    const out = others.reduce((s, c) => s + c.plannedPieces, 0)
    if (line.cut + out + pieces > line.totalQty) throw new AppError(`${line.totalQty} to make, ${line.cut} cut and ${out} out on other lays, so ${pieces} is too many.`, 400, 'MORE_THAN_PLANNED')
  }
  return { planned, pieces }
}

export async function issueToCutter(tx: Db, moId: string, d: z.infer<typeof cutterIssueSchema>, userId: string, opts: { mayApprove?: boolean; mayReplace?: boolean } = {}) {
  await lockMo(tx, moId)
  const prep = await cuttingPrep(tx, moId)
  const { mo } = prep
  if (mo.status === 'DRAFT' || mo.status === 'CLOSED' || mo.status === 'COMPLETED') {
    throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}, so nothing is being cut for it`, 409, 'NOT_OPEN')
  }
  if (mo.held) throw new AppError(`${mo.moNumber} is on hold. Resume it before issuing anything for cutting.`, 409, 'ON_HOLD')
  if (!mo.routed) throw new AppError(`Load ${mo.moNumber}'s stages first: the cutting sheet comes from them.`, 409, 'NO_ROUTE')
  // Cutting done by a job worker (job work Part 6): on the order's Job Work Out order, against the fabric its challans
  // took to them — never the fabric issued to our floor.
  const away = outsideOrderFor(prep, d.jobWorkOrderId)
  const fabrics = away ? away.fabrics : prep.fabrics
  if (away && !away.fabrics.some((f) => f.issued > 0)) {
    throw new AppError(`${away.orderNumber} has taken no fabric to ${away.jobWorker.name} yet. Send it on Job Work Out first; the cut pieces are then received here.`, 409, 'NOTHING_SENT')
  }
  if (!away && !prep.fabrics.some((f) => f.issued > 0)) {
    throw new AppError(`${mo.moNumber}'s materials have not been issued yet. Raise its requisition and have the store issue it before cutting starts.`, 409, 'MATERIALS_NOT_ISSUED')
  }
  const line = prep.lines.find((l) => l.id === d.moLineId)
  if (!line) throw new AppError(`That colour is not on ${mo.moNumber}`, 400, 'BAD_LINE')
  // A replacement cut is more than the order plans by its nature: checked against the bundle's rejected pieces instead.
  const replacing = await replacementFor(tx as Prisma.TransactionClient, moId, line, d, !!(opts.mayApprove || opts.mayReplace))
  if (d.fabricItemId && !fabrics.some((f) => f.itemId === d.fabricItemId)) {
    throw new AppError(
      away ? `That fabric has not gone to ${away.jobWorker.name} on ${away.orderNumber}.` : `That fabric has not been issued to ${mo.moNumber}. Issue it on the order's requisition first.`,
      400,
      'FABRIC_NOT_ISSUED',
    )
  }
  if (d.allowExcess && !opts.mayApprove) throw new AppError('Cutting more than the order plans needs a production manager.', 403, 'NEEDS_APPROVAL')
  const excessOk = !!(d.allowExcess && opts.mayApprove)
  // A colour-wise BOM: nothing goes to a cutter for a colour until its own fabric is issued (or another is allowed).
  if (line.ownFabrics && !fabrics.some((f) => line.ownFabrics!.includes(f.itemId) && f.issued > 0) && !(d.fabricItemId && d.fabricOverrideReason?.trim())) {
    throw new AppError(
      `${line.color}'s fabric (${line.ownFabricCodes.join(', ')}) has not been issued to ${mo.moNumber} yet. Have the store issue it on the order's requisition before cutting ${line.color}.`,
      409,
      'COLOUR_FABRIC_NOT_ISSUED',
    )
  }
  const fabric = fabrics.find((f) => f.itemId === d.fabricItemId)
  const override = colourFabricNote(line, fabric, d.fabricOverrideReason, !!opts.mayApprove)
  /*
   * The rolls handed over with the lay (22 Dec 2026, the owner): ticked — scanned once already, at the store's
   * issue, not again — whenever the order has stickered rolls
   * of the fabric with the cutting department or this contractor, so each roll's holder is always known. Whole
   * rolls: the metres given are theirs. Typed metres stay for fabric with no stickers on the floor.
   */
  const rollIds = [...new Set(d.packageIds ?? [])]
  // A job worker's rolls went on the challan, scanned there: none are handed over from our floor.
  if (away && rollIds.length) throw new AppError(`The rolls went to ${away.jobWorker.name} on ${away.orderNumber}'s challan: none are handed over here.`, 400, 'ROLLS_ON_CHALLAN')
  const canGive = away ? [] : await rollsToGive(tx, moId, { fabricItemId: d.fabricItemId, cutterName: d.cutterName })
  if (!rollIds.length && canGive.length) {
    const codes = [...new Set(canGive.map((r) => r.itemCode))].join(', ')
    throw new AppError(
      `Tick the rolls given to ${d.cutterName.trim()}: ${canGive.length} ${canGive.length === 1 ? 'roll' : 'rolls'} of ${codes} ${canGive.length === 1 ? 'is' : 'are'} on the floor for ${mo.moNumber}.`,
      400,
      'PICK_ROLLS',
    )
  }
  if (rollIds.length && !d.fabricItemId) throw new AppError('Pick the fabric the rolls are of.', 400, 'NO_FABRIC')
  const given = rollIds.length ? round3(canGive.filter((r) => rollIds.includes(r.id)).reduce((s, r) => s + r.qty, 0)) : d.fabricGiven
  checkFabricGiven(line, fabric, given, mo.moNumber)

  // With the contractors still: issued and not yet received back.
  const open = prep.cuttings.filter((c) => c.moLineId === line.id && c.status === 'IN_PROGRESS')
  const { planned, pieces } = layPieces(line, open, d, excessOk || !!replacing)

  const created = await tx.cuttingOrder.create({
    data: {
      // The cutting department's challan on this order, e.g. CUT/2627-0002/01.
      cutOrderNumber: await nextChallanNo(tx, { id: moId, moNumber: mo.moNumber }, { kind: 'CUTTING' }),
      moId,
      moLineId: line.id,
      cutDate: d.issuedOn ?? new Date(),
      fabricItemId: d.fabricItemId || null,
      fabricIssued: given ?? null,
      noOfLayers: d.noOfLayers ?? null,
      lotNo: d.lotNo || null,
      ratio: d.ratio || null,
      cutterName: away ? away.jobWorker.name : await canonicalCutter(tx, d.cutterName),
      jobWorkOrderId: away?.id ?? null,
      ...(replacing ?? {}),
      plannedBreakup: Object.keys(planned).length ? planned : undefined,
      plannedPieces: pieces,
      actualPieces: 0,
      status: 'IN_PROGRESS',
      notes: [d.notes, override].filter(Boolean).join(' · ') || null,
      createdById: userId,
    },
  })
  if (!rollIds.length) return { ...created, rollsGiven: 0 }
  // Each roll to the contractor, counted in at once; the lay holds what they hold, and the rolls' lot.
  const rolls = await giveRolls(tx, { id: created.id, moId, cutOrderNumber: created.cutOrderNumber, fabricItemId: created.fabricItemId, cutterName: created.cutterName }, rollIds, userId)
  const after = await tx.cuttingOrder.update({
    where: { id: created.id },
    data: { fabricIssued: rolls.total, ...(!created.lotNo && rolls.lots.length ? { lotNo: rolls.lots.join(', ').slice(0, 60) } : {}) },
  })
  return { ...after, rollsGiven: rolls.count }
}

/**
 * The details of a lay still with its cutting contractor — who has it, the
 * day it went, its lot, ratio, layers, the fabric given, and its pieces by
 * size — that can be put right until the cut comes back. Nothing has moved
 * yet while a lay is out (no stock, no floor entries: those come when it is
 * received), so its pieces change in place, checked the way an issue is.
 */
export const cutterIssueDetailsSchema = cutterIssueSchema
  .pick({
    cutterName: true,
    issuedOn: true,
    lotNo: true,
    ratio: true,
    noOfLayers: true,
    fabricItemId: true,
    fabricGiven: true,
    notes: true,
    planned: true,
    pieces: true,
    allowExcess: true,
    fabricOverrideReason: true,
  })
  .extend({ id: z.string().min(1) })

type LayHolding = { plannedBreakup: Breakup | null; plannedPieces: number }

/**
 * What each lay in one save will hold once it is saved — only the lays whose
 * pieces change. Each lay is checked against the others at these figures, so
 * pieces can move from one lay to another in a single save, whatever order
 * the lays come in.
 */
export function piecesBeingSaved(issues: Array<z.infer<typeof cutterIssueDetailsSchema>>) {
  const out = new Map<string, LayHolding>()
  for (const i of issues) {
    if (i.planned) {
      const b: Breakup = {}
      for (const z of i.planned) if (z.qty > 0) b[z.sizeId] = (b[z.sizeId] ?? 0) + z.qty
      out.set(i.id, { plannedBreakup: b, plannedPieces: Object.values(b).reduce((s, n) => s + n, 0) })
    } else if (i.pieces !== undefined) {
      out.set(i.id, { plannedBreakup: null, plannedPieces: i.pieces })
    }
  }
  return out
}

export async function updateCutterIssue(
  tx: Db,
  moId: string,
  d: z.infer<typeof cutterIssueDetailsSchema>,
  opts: { mayApprove?: boolean; saving?: Map<string, LayHolding> } = {},
) {
  const issue = await tx.cuttingOrder.findUnique({ where: { id: d.id }, select: { id: true, moId: true, moLineId: true, status: true, cutOrderNumber: true, fabricItemId: true, fabricIssued: true, cutterName: true, replacesBundleId: true, plannedBreakup: true, plannedPieces: true } })
  if (!issue || issue.moId !== moId) throw new AppError('That issue to a cutting contractor is not on this order', 404, 'NOT_FOUND')
  if (issue.status !== 'IN_PROGRESS') {
    throw new AppError(`${issue.cutOrderNumber} is ${issue.status === 'CANCELLED' ? 'cancelled' : 'already received'}, so it can no longer be changed.`, 409, 'NOT_WITH_CUTTER')
  }
  // Its rolls were handed over with it (22 Dec 2026): who has them, which fabric and how much stay as given.
  if (await rollsGivenOn(tx, issue.id)) {
    const cutter = await canonicalCutter(tx, d.cutterName)
    if (cutter.toLowerCase() !== (issue.cutterName ?? '').toLowerCase()) {
      throw new AppError(`${issue.cutOrderNumber}'s rolls are with ${issue.cutterName}: to give it to someone else, cancel the lay (its rolls come back) and issue it again.`, 409, 'ROLLS_WITH_CUTTER')
    }
    if (d.fabricItemId && d.fabricItemId !== issue.fabricItemId) {
      throw new AppError(`${issue.cutOrderNumber}'s rolls were handed over with it: its fabric stays theirs. Cancel the lay and issue it again to change it.`, 409, 'ROLLS_WITH_CUTTER')
    }
    if (d.fabricGiven != null && Math.abs(d.fabricGiven - Number(issue.fabricIssued ?? 0)) > 0.0005) {
      throw new AppError(`${issue.cutOrderNumber}'s fabric given is its rolls' metres, ${Number(issue.fabricIssued ?? 0)}. It is not typed.`, 409, 'ROLLS_WITH_CUTTER')
    }
  }
  const changingPieces = d.planned !== undefined || d.pieces !== undefined
  // Pieces are checked against the other lays, so the order is locked first, as an issue does.
  if (changingPieces) await lockMo(tx, moId)
  const prep = d.fabricItemId || changingPieces || d.fabricGiven ? await cuttingPrep(tx, moId) : null
  if (prep && d.fabricItemId && !prep.fabrics.some((f) => f.itemId === d.fabricItemId && f.issued > 0)) {
    throw new AppError(`That fabric has not been issued to ${prep.mo.moNumber}. Issue it on the order's requisition first.`, 400, 'FABRIC_NOT_ISSUED')
  }
  // A colour-wise BOM's line: its own fabric, or another with a manager's reason; no more than is left of it.
  let override: string | null = null
  const layLine = prep ? prep.lines.find((l) => l.id === issue.moLineId) : undefined
  if (prep && layLine) {
    const fabric = prep.fabrics.find((f) => f.itemId === (d.fabricItemId || issue.fabricItemId))
    if (d.fabricItemId && d.fabricItemId !== issue.fabricItemId) override = colourFabricNote(layLine, fabric, d.fabricOverrideReason, !!opts.mayApprove)
    // This lay's own given counts back in when its fabric stays the same.
    checkFabricGiven(layLine, fabric, d.fabricGiven, prep.mo.moNumber, fabric && fabric.itemId === issue.fabricItemId ? Number(issue.fabricIssued ?? 0) : 0)
  }
  let pieces: { plannedBreakup?: Breakup; plannedPieces: number } | null = null
  if (prep && changingPieces) {
    const line = prep.lines.find((l) => l.id === issue.moLineId)
    if (!line) throw new AppError(`${issue.cutOrderNumber} is not for a colour on ${prep.mo.moNumber}`, 400, 'BAD_LINE')
    if (d.allowExcess && !opts.mayApprove) throw new AppError('Cutting more than the order plans needs a production manager.', 403, 'NEEDS_APPROVAL')
    // A replacement cut (Step 6): its pieces stay as issued — they were checked against the bundle's rejected pieces then.
    if (issue.replacesBundleId) {
      const was = breakupOf(issue.plannedBreakup)
      const asked = Object.fromEntries((d.planned ?? []).filter((z) => z.qty > 0).map((z) => [z.sizeId, z.qty]))
      const same = d.planned !== undefined ? Object.keys(was).length === Object.keys(asked).length && Object.entries(asked).every(([k, q]) => Number(was[k] ?? 0) === q) : d.pieces === issue.plannedPieces
      if (!same) throw new AppError(`${issue.cutOrderNumber} replaces rejected pieces: its pieces stay as issued. Cancel it and issue it again to change them.`, 409, 'REPLACEMENT_FIXED')
    }
    // The colour's other lays still out, each at what it will hold if it is in this same save.
    const others = prep.cuttings
      .filter((c) => c.moLineId === line.id && c.status === 'IN_PROGRESS' && c.id !== issue.id)
      .map((c) => opts.saving?.get(c.id) ?? c)
    const shaped = layPieces(line, others, d, !!(d.allowExcess && opts.mayApprove) || !!issue.replacesBundleId)
    pieces = { ...(line.sizes.length ? { plannedBreakup: shaped.planned } : {}), plannedPieces: shaped.pieces }
  }
  return tx.cuttingOrder.update({
    where: { id: issue.id },
    data: {
      ...(pieces ?? {}),
      cutterName: await canonicalCutter(tx, d.cutterName),
      ...(d.issuedOn ? { cutDate: d.issuedOn } : {}),
      lotNo: d.lotNo || null,
      ratio: d.ratio || null,
      noOfLayers: d.noOfLayers ?? null,
      fabricItemId: d.fabricItemId || null,
      fabricIssued: d.fabricGiven ?? null,
      notes: [d.notes, override].filter(Boolean).join(' · ') || null,
    },
  })
}

/**
 * The opening cut record of an order (spec 2026-12-15 §7: `isOpening`, OPEN/<order>/<nn>) is no lay: it only
 * gives opening bundles the cutting link every bundle needs. It is never cancelled, received or given fabric
 * here — its pieces come off the floor by taking the opening rows back.
 */
async function refuseOpeningCut(tx: Db, cut: { isOpening: boolean; cutOrderNumber: string; moId: string }, what: 'cancel' | 'lay') {
  if (!cut.isOpening) return
  const mo = await tx.manufacturingOrder.findUnique({ where: { id: cut.moId }, select: { moNumber: true } })
  // Garments made by a job worker hang from a record of their own (job work Part 4): no lay either.
  const outside = (await tx.cuttingOrder.findFirst({ where: { cutOrderNumber: cut.cutOrderNumber }, select: { madeOutside: true } }))?.madeOutside
  if (outside) {
    throw new AppError(`${cut.cutOrderNumber} is the record of garments the job worker made for ${mo?.moNumber ?? 'its order'}: it is not cut or given fabric here.`, 409, 'MADE_OUTSIDE')
  }
  const record = `${cut.cutOrderNumber} is the opening stock record of ${mo?.moNumber ?? 'its order'}.`
  throw new AppError(
    what === 'cancel' ? `${record} Take the opening rows back on the Opening Stock page instead.` : `${record} Opening stock is not cut or given fabric.`,
    409,
    'OPENING_CUT',
  )
}

/** A received lay's fabric, put right: what was given, used and wasted. */
export const layFabricSchema = z.object({
  fabricGiven: z.number().min(0, 'Fabric given cannot be negative').max(9_999_999).nullable(),
  fabricUsed: z.number().min(0, 'Fabric used cannot be negative').max(9_999_999),
  wastage: z.number().min(0, 'Waste cannot be negative').max(9_999_999),
})

/**
 * Puts right the fabric on a lay that has come back cut — given, used and
 * wasted — so what is left over with its contractor reads true. Only the
 * record changes: its pieces and bundles stay as they are. Used with waste
 * still cannot come to more of the fabric than the order has had issued, and
 * a lay whose panels went into a store keeps its used and waste, which
 * valued them.
 */
export async function correctLayFabric(tx: Db, id: string, d: z.infer<typeof layFabricSchema>) {
  const head = await tx.cuttingOrder.findUnique({ where: { id }, select: { moId: true } })
  if (!head) throw new AppError('That cutting was not found', 404, 'NOT_FOUND')
  await lockMo(tx, head.moId)
  const before = await tx.cuttingOrder.findUniqueOrThrow({ where: { id } })
  await refuseOpeningCut(tx, before, 'lay')
  if (before.status === 'CANCELLED') throw new AppError(`${before.cutOrderNumber} is cancelled.`, 409, 'CANCELLED')
  // Its fabric figures come from its rolls (docs/16 R14): undo the lay to change them.
  if (before.rollsRecorded) throw new AppError(`${before.cutOrderNumber} was recorded roll by roll: its fabric comes from the rolls. Undo the lay to change it.`, 409, 'ROLLS_RECORDED')
  if (before.status !== 'COMPLETED') {
    throw new AppError(`${before.cutOrderNumber} has not come back cut yet: change the fabric given on its Edit.`, 409, 'NOT_RECEIVED')
  }
  const prep = await cuttingPrep(tx, head.moId)
  if (prep.mo.status === 'CLOSED') throw new AppError(`${prep.mo.moNumber} is closed.`, 409, 'CLOSED')
  const wasUsed = Number(before.fabricUsed ?? 0)
  const wasWaste = Number(before.wastage ?? 0)
  const changesUse = round3(d.fabricUsed) !== round3(wasUsed) || round3(d.wastage) !== round3(wasWaste)
  if (changesUse && before.panelItemId) {
    throw new AppError(`${before.cutOrderNumber}'s panels went into the store at the value of the fabric used, so its used and waste stay as they are.`, 409, 'PANELS_IN_STORE')
  }
  const fabric = prep.fabrics.find((f) => f.itemId === before.fabricItemId)
  if (changesUse && fabric) {
    // This lay's own use is counted back in: what else is left is all it may take.
    const room = round3(fabric.left + wasUsed + wasWaste)
    const now = round3(d.fabricUsed + d.wastage)
    if (now > room + 1e-9) {
      throw new AppError(`Only ${room} ${fabric.uom ?? ''} of ${fabricWords(fabric)} issued to ${prep.mo.moNumber} is free for this lay; used with waste come to ${now}.`.replace(/\s+/g, ' '), 400, 'MORE_THAN_ISSUED')
    }
  }
  const after = await tx.cuttingOrder.update({
    where: { id },
    data: { fabricIssued: d.fabricGiven, fabricUsed: d.fabricUsed, wastage: d.wastage },
    include: { fabricItem: { select: { uom: { select: { symbol: true } } } } },
  })
  return { before, after }
}

/** Records one cutting against an order, inside the caller's transaction. */
export async function createCutting(
  tx: Db,
  moId: string,
  data: z.infer<typeof cuttingSchema>,
  userId: string,
  opts: {
    mayApprove?: boolean
    /** Received back against this issue to a contractor. */
    issueId?: string
    /**
     * A lay with its rolls recorded (docs/16 R13): its bundles by ply range,
     * in order, in place of each size tied into bundles of bundleSize. Every
     * size's pieces must add up to what was cut of it.
     */
    bundlePlan?: Array<{ sizeId: string | null; qty: number; plyFrom?: number; plyTo?: number }>
    /** A receipt with its rolls recorded (a lay): its fabric given is the rolls' metres. */
    rolls?: boolean
  } = {},
) {
  await lockMo(tx, moId)
  if (data.clientKey) {
    const dup = await tx.wipEvent.findUnique({ where: { clientKey: data.clientKey }, select: { cuttingOrderId: true } })
    if (dup?.cuttingOrderId) return tx.cuttingOrder.findUniqueOrThrow({ where: { id: dup.cuttingOrderId } })
  }
  // Received against an issue: the lay is the issue's, and it is completed
  // rather than a new cutting made.
  const issue = opts.issueId ? await tx.cuttingOrder.findUnique({ where: { id: opts.issueId } }) : null
  if (opts.issueId && (!issue || issue.moId !== moId)) throw new AppError('That issue to a cutting contractor was not found', 404, 'NOT_FOUND')
  if (issue) await refuseOpeningCut(tx, issue, 'lay')
  if (issue && issue.status !== 'IN_PROGRESS') {
    throw new AppError(`${issue.cutOrderNumber} is ${issue.status === 'CANCELLED' ? 'cancelled' : 'already received'}.`, 409, 'NOT_WITH_CUTTER')
  }
  if (issue) {
    data = {
      ...data,
      moLineId: issue.moLineId,
      cutterName: data.cutterName || issue.cutterName,
      lotNo: data.lotNo || issue.lotNo,
      ratio: data.ratio || issue.ratio,
      noOfLayers: data.noOfLayers ?? (issue.noOfLayers == null ? null : Number(issue.noOfLayers)),
      fabricItemId: data.fabricItemId || issue.fabricItemId || '',
      planned: data.planned ?? Object.entries(breakupOf(issue.plannedBreakup)).map(([sizeId, qty]) => ({ sizeId, qty: Number(qty) })),
    }
    // Received on (24 Dec 2026, the owner): not a day still to come, and not before the issue's own day — in India.
    if (data.cutDate) {
      const day = indiaDay(data.cutDate)
      if (day > indiaDay(new Date())) throw new AppError('Received on cannot be a future date.', 400, 'BAD_DATE')
      const issued = indiaDay(issue.cutDate)
      if (day < issued) {
        const text = new Date(`${issued}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
        throw new AppError(`Received on cannot be before the issue date, ${text}.`, 400, 'BAD_DATE')
      }
    }
  }
  const prep = await cuttingPrep(tx, moId)
  const { mo } = prep
  if (mo.status === 'DRAFT' || mo.status === 'CLOSED' || mo.status === 'COMPLETED') {
    throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}, so nothing is being cut for it`, 409, 'NOT_OPEN')
  }
  if (mo.held) throw new AppError(`${mo.moNumber} is on hold. Resume it before recording a cutting.`, 409, 'ON_HOLD')

  // Cut by a job worker (job work Part 6): checked against the fabric on their challan, never the fabric issued to us.
  const away = issue?.jobWorkOrderId ? prep.outside?.orders.find((o) => o.id === issue.jobWorkOrderId) : null
  if (issue?.jobWorkOrderId && !away) {
    throw new AppError(`${issue.cutOrderNumber} is on a Job Work Out order that is no longer open. Reopen or settle it under the order's Job work tab.`, 409, 'ORDER_NOT_OPEN')
  }
  const fabric = (away ? away.fabrics : prep.fabrics).find((f) => f.itemId === data.fabricItemId)
  if (!data.fabricItemId) throw new AppError('Say which fabric was cut', 400, 'NO_FABRIC')
  if (!fabric) {
    throw new AppError(
      away ? `That fabric has not gone to ${away.jobWorker.name} on ${away.orderNumber}.` : `That fabric has not been issued to ${mo.moNumber}. Issue it on the order's requisition first.`,
      400,
      'FABRIC_NOT_ISSUED',
    )
  }
  if (away && (data.panelItemId || data.panelWarehouseId)) {
    throw new AppError('Pieces cut by a job worker come onto the floor as bundles, not into a store as panels.', 400, 'PANELS_OUTSIDE')
  }
  if (fabric.mixed) {
    throw new AppError(
      `${fabricWords(fabric)} issued to ${mo.moNumber} is partly ${fabric.mixed.map((n) => (n === 'ours' ? 'ours' : `${n}'s`)).join(' and partly ')}, so a panel cut from it cannot be booked to one owner. Return one of them to the store before recording this cutting.`,
      409,
      'MIXED_OWNERS',
    )
  }
  // A customer's fabric is cut only on that customer's job-work order — from
  // its sales order or a direct job-work MO — so what is made from it stays theirs.
  const jobWorkFor = mo.isJobWork ? (mo.so?.customerId ?? mo.customerId) : null
  if (fabric.theirs && jobWorkFor !== fabric.ownerCustomerId) {
    throw new AppError(
      `${fabricWords(fabric)} issued to ${mo.moNumber} is a customer's fabric, but ${mo.so ? `${mo.so.soNumber} is not their job-work order` : `${mo.moNumber} is not a job-work order of theirs`}. Return it to the store; it cannot be cut here.`,
      409,
      'WRONG_OWNER',
    )
  }
  const wastage = data.wastage ?? 0
  if (round3(data.fabricUsed + wastage) > fabric.left + 1e-9) {
    throw new AppError(
      `Only ${fabric.left} ${fabric.uom ?? ''} of ${fabricWords(fabric)} issued to ${mo.moNumber} is not yet accounted for; this cutting uses ${round3(data.fabricUsed + wastage)} with the waste.`.replace(/\s+/g, ' '),
      400,
      'MORE_THAN_ISSUED',
    )
  }

  // Which line: an order with a route cuts one colour at a time.
  let line = data.moLineId ? prep.lines.find((l) => l.id === data.moLineId) : undefined
  if (data.moLineId && !line) throw new AppError(`That line is not on ${mo.moNumber}`, 400, 'BAD_LINE')
  if (!line && mo.routed) {
    if (prep.lines.length !== 1) throw new AppError('Say which line — style and colour — was cut.', 400, 'NO_LINE')
    line = prep.lines[0]
  }
  // A colour-wise BOM: cut from the colour's own fabric, or another with a manager's reason (the
  // reason given at issue stands when the fabric is the one it was issued with).
  if (line && !(issue && issue.fabricItemId === fabric.itemId)) {
    const override = colourFabricNote(line, fabric, data.fabricOverrideReason, !!opts.mayApprove)
    if (override) data = { ...data, notes: [data.notes, override].filter(Boolean).join(' · ') }
  }
  const excessOk = !!(data.allowExcess && opts.mayApprove)
  if (data.allowExcess && !opts.mayApprove) throw new AppError('Cutting more than the order plans needs a production manager.', 403, 'NEEDS_APPROVAL')
  // Received against a replacement cut (Step 6): the manager allowed it over the plan when it was issued; what is
  // still with the cutter stays the limit.
  const planOk = excessOk || !!issue?.replacesBundleId

  // Pieces: by size when there are sizes, never more than planned unless allowed.
  let pieces: number
  const breakup: Breakup = {}
  const sized = line ? line.sizes.length > 0 : prep.sizes.length > 0
  if (sized) {
    for (const z of data.sizes ?? []) {
      if (z.qty <= 0) continue
      const pooled = prep.sizes.find((x) => x.sizeId === z.sizeId)
      const own = line?.sizes.find((x) => x.sizeId === z.sizeId)
      if (!pooled || (line && !own)) throw new AppError(`That size is not on ${line ? `${line.style.code} ${line.color}` : mo.moNumber}`, 400, 'BAD_SIZE')
      if (!planOk) {
        if (own && own.cut + z.qty > own.planned) {
          throw new AppError(`${line!.style.code} ${line!.color}, size ${own.code}: ${own.planned} planned and ${own.cut} already cut, so ${z.qty} more is too many.`, 400, 'MORE_THAN_PLANNED')
        }
        if (pooled.cut + z.qty > pooled.planned) {
          throw new AppError(`Size ${pooled.code}: ${pooled.planned} planned and ${pooled.cut} already cut, so ${z.qty} more is too many`, 400, 'MORE_THAN_PLANNED')
        }
      }
      breakup[z.sizeId] = (breakup[z.sizeId] ?? 0) + z.qty
    }
    pieces = Object.values(breakup).reduce((s, n) => s + n, 0)
  } else {
    pieces = data.pieces ?? 0
    const plannedHere = line ? line.totalQty : mo.totalPlannedQty
    const cutHere = line ? line.cut : mo.totalCutQty
    if (!planOk && cutHere + pieces > plannedHere) {
      throw new AppError(`${plannedHere} planned and ${cutHere} already cut, so ${pieces} more is too many`, 400, 'MORE_THAN_PLANNED')
    }
  }
  if (pieces <= 0 && data.fabricUsed <= 0) throw new AppError('Enter the pieces cut and the fabric used', 400, 'NOTHING_CUT')
  if (mo.routed && pieces <= 0) throw new AppError('Enter the pieces cut: they become the bundles that go on to the next step.', 400, 'NOTHING_CUT')

  // Panels into a store, to go out for outside work — only without a route;
  // with one, outside work goes on a job work order.
  if (mo.routed && (data.panelItemId || data.panelWarehouseId)) {
    throw new AppError(`${mo.moNumber} has a route: send the bundles to an outside step on a job work order instead of putting panels into a store.`, 400, 'ROUTED')
  }
  const panelsIn = !!(data.panelItemId && data.panelWarehouseId && pieces > 0)
  if (data.panelItemId || data.panelWarehouseId) {
    if (!data.panelItemId || !data.panelWarehouseId) throw new AppError('Say both the panel item and the store to put them in', 400, 'PANELS_INCOMPLETE')
    const item = await tx.item.findUnique({ where: { id: data.panelItemId }, select: { type: true, code: true, isActive: true } })
    if (!item || item.type !== 'SEMI_FINISHED' || !item.isActive) {
      throw new AppError('Cut panels go into stock as an active semi-finished item. Make one in Masters → Items.', 400, 'NOT_SEMI_FINISHED')
    }
  }
  const plannedBreakup: Breakup = {}
  for (const z of data.planned ?? []) if (z.qty > 0) plannedBreakup[z.sizeId] = z.qty

  /*
   * A batch, more to come (23 Dec 2026, the owner: "users enter quantities one by one as they are received
   * against the quantity sent"): a cutting of its own, numbered on from the issue (CUT/…/01-1) and linked to
   * it, while the issue stays with the contractor holding what is still to come. A batch that brings all the
   * rest is the last, and completes the issue as before. A batch gives each size at most what the issue
   * still has of it; the last batch may differ by size, as a receipt in one go may.
   */
  const issueLeft = issue ? Number(issue.plannedPieces) : 0
  const batch = !!(issue && data.moreToCome && pieces < issueLeft)
  // Each size at most what is still with the cutter, in a batch or the last receipt alike (24 Dec 2026, the owner:
  // "block saving unless Allow more than the order is ticked; only the production manager").
  if (issue && !excessOk) {
    const owed = breakupOf(issue.plannedBreakup)
    if (Object.keys(owed).length) {
      for (const [sizeId, q] of Object.entries(breakup)) {
        const has = Number(owed[sizeId] ?? 0)
        if (q > has) {
          const code = (line?.sizes.find((x) => x.sizeId === sizeId) ?? prep.sizes.find((x) => x.sizeId === sizeId))?.code ?? 'this size'
          throw new AppError(
            `Size ${code}: ${has} pending on ${issue.cutOrderNumber}, ${q} received. More needs a production manager, with "Allow more than the order" ticked.`,
            400,
            'MORE_THAN_WITH_CUTTER',
          )
        }
      }
    }
  }

  // Bundles as typed (24 Dec 2026): each size's add up to its pieces, checked before anything is written. A lay's
  // own plan is worked out from its plies, so it always does.
  if (data.bundles?.length && !opts.bundlePlan && mo.routed) {
    const parts = sized ? Object.entries(breakup).map(([sizeId, qty]) => ({ sizeId: sizeId as string | null, qty })) : [{ sizeId: null as string | null, qty: pieces }]
    for (const part of parts) {
      const typed = data.bundles.filter((b) => (b.sizeId ?? '') === (part.sizeId ?? '')).reduce((s, b) => s + b.qty, 0)
      if (typed !== part.qty) {
        const code = (line?.sizes.find((x) => x.sizeId === part.sizeId) ?? prep.sizes.find((x) => x.sizeId === part.sizeId))?.code
        throw new AppError(`${code ? `Size ${code}` : 'The pieces'}: bundles add up to ${typed}, good pieces are ${part.qty}.`, 400, 'BUNDLES_DO_NOT_ADD_UP')
      }
    }
    if (data.bundles.some((b) => !parts.some((part) => (part.sizeId ?? '') === (b.sizeId ?? '')))) {
      throw new AppError('A bundle is for a size nothing was received of.', 400, 'BUNDLES_DO_NOT_ADD_UP')
    }
  }

  const cutOrderNumber = batch
    ? `${issue!.cutOrderNumber}-${(await tx.cuttingOrder.count({ where: { receiptOfId: issue!.id } })) + 1}`
    : issue?.cutOrderNumber ?? (await nextChallanNo(tx, { id: moId, moNumber: mo.moNumber }, { kind: 'CUTTING' }))
  const bundleSize = mo.routed ? (data.bundleSize ?? (await standardBundleQty())) : null
  const fields = {
      moLineId: line?.id ?? null,
      cutDate: data.cutDate ?? new Date(),
      fabricItemId: data.fabricItemId,
      // What this lay's contractor was given — never the order's whole issue,
      // which would show fabric left over that was never theirs.
      fabricIssued: data.fabricGiven !== undefined ? data.fabricGiven : (issue?.fabricIssued ?? null),
      fabricUsed: data.fabricUsed,
      wastage,
      noOfLayers: data.noOfLayers ?? null,
      lotNo: data.lotNo || null,
      ratio: data.ratio || null,
      cutterName: data.cutterName ? await canonicalCutter(tx, data.cutterName) : null,
      bundleSize,
      plannedBreakup: Object.keys(plannedBreakup).length ? plannedBreakup : undefined,
      plannedPieces: Object.keys(plannedBreakup).length ? Object.values(plannedBreakup).reduce((s, n) => s + n, 0) : line?.totalQty ?? mo.totalPlannedQty,
      actualPieces: pieces,
      sizeBreakup: Object.keys(breakup).length ? breakup : undefined,
      status: 'COMPLETED' as const,
      notes: [issue?.notes, data.notes].filter(Boolean).join(' · ') || null,
      panelItemId: panelsIn ? data.panelItemId : null,
      panelWarehouseId: panelsIn ? data.panelWarehouseId : null,
  }
  const created = batch
    ? await tx.cuttingOrder.create({
        data: {
          ...fields,
          // What this batch brought and used: a lay with rolls, the rolls' metres (their end-bits stay theirs);
          // else what it used and wasted, the rest of the fabric staying on the issue.
          fabricIssued: opts.rolls || opts.bundlePlan ? (data.fabricGiven ?? null) : round3(data.fabricUsed + wastage),
          plannedBreakup: Object.keys(breakup).length ? breakup : undefined,
          plannedPieces: pieces,
          notes: data.notes || null,
          receiptOfId: issue!.id,
          // A job worker's batch stays on their Job Work Out order (Part 6).
          jobWorkOrderId: issue!.jobWorkOrderId,
          cutOrderNumber,
          moId,
          createdById: userId,
        },
      })
    : issue
      ? await tx.cuttingOrder.update({ where: { id: issue.id }, data: fields })
      : await tx.cuttingOrder.create({ data: { ...fields, cutOrderNumber, moId, createdById: userId } })
  if (batch) {
    // The issue keeps what is still to come: its sizes less this batch's, its fabric less what this batch used and wasted.
    const left: Breakup = { ...breakupOf(issue!.plannedBreakup) }
    for (const [sizeId, q] of Object.entries(breakup)) {
      const now = Number(left[sizeId] ?? 0) - q
      if (now > 0) left[sizeId] = now
      else delete left[sizeId]
    }
    await tx.cuttingOrder.update({
      where: { id: issue!.id },
      data: {
        ...(Object.keys(breakup).length ? { plannedBreakup: left } : {}),
        plannedPieces: Object.keys(breakup).length ? Object.values(left).reduce((s, n) => s + Number(n), 0) : Math.max(0, issueLeft - pieces),
        fabricIssued: issue!.fabricIssued == null ? null : Math.max(0, round3(Number(issue!.fabricIssued) - data.fabricUsed - wastage)),
      },
    })
  }
  await tx.manufacturingOrder.update({ where: { id: moId }, data: { totalCutQty: { increment: pieces } } })

  if (mo.routed) {
    // Bundles: each size tied into bundles of bundleSize, numbered on from the
    // order's last, and the pieces done at the cutting step.
    const cuttingStep = mo.cuttingStep
    if (!cuttingStep) throw new AppError(`${mo.moNumber}'s route has no cutting step.`, 409, 'NO_CUTTING_STEP')
    const order = line!.sizes.length ? line!.sizes.filter((z) => breakup[z.sizeId]).map((z) => ({ sizeId: z.sizeId as string | null, qty: breakup[z.sizeId] })) : [{ sizeId: null, qty: pieces }]
    const smallLast = await smallLastBundleQty()
    // The bundles: a lay's worked-out plan, else the ones typed, else each size split into bundles of bundleSize.
    const plan = opts.bundlePlan ?? (data.bundles?.length ? data.bundles.map((b) => ({ sizeId: b.sizeId, qty: b.qty })) : undefined)
    const tied: Array<{ sizeId: string | null; qty: number; plyFrom?: number; plyTo?: number }> =
      plan ?? order.flatMap((part) => bundleSplit(part.qty, bundleSize, smallLast).map((qty) => ({ sizeId: part.sizeId, qty })))
    if (plan) {
      const inPlan = new Map<string, number>()
      for (const b of plan) inPlan.set(b.sizeId ?? '', (inPlan.get(b.sizeId ?? '') ?? 0) + b.qty)
      if (order.some((part) => (inPlan.get(part.sizeId ?? '') ?? 0) !== part.qty) || inPlan.size !== order.length) {
        throw new AppError('The bundles do not add up to the pieces cut.', 500, 'UNBALANCED')
      }
    }
    if (tied.length > 2000) throw new AppError('That makes more than 2,000 bundles; tie bigger bundles.', 400, 'TOO_MANY_BUNDLES')
    await tx.productionBundle.createMany({
      data: tied.map((b, i) => {
        const no = mo.nextBundleNo + i
        return {
          code: `${mo.moNumber}-B${String(no).padStart(3, '0')}`,
          bundleNo: no,
          moId,
          moLineId: line!.id,
          cuttingOrderId: created.id,
          sizeId: b.sizeId,
          qty: b.qty,
          plyFrom: b.plyFrom ?? null,
          plyTo: b.plyTo ?? null,
        }
      }),
    })
    const bundles = await tx.productionBundle.findMany({ where: { cuttingOrderId: created.id }, select: { id: true, code: true, qty: true } })
    // Each bundle was made on this lay (docs/16 §2.2): the first link of a bundle's story.
    await writeLinks(
      tx,
      bundles.map((b) => ({ parentKind: 'LAY' as const, parentCode: created.cutOrderNumber, childKind: 'BUNDLE' as const, childCode: b.code, qty: b.qty, uom: 'pcs', eventType: 'BUNDLE', eventId: b.id })),
    )
    // A replacement cut's bundles: linked to the bundle whose rejected pieces they replace (Step 6).
    if (issue?.replacesBundleId) await linkReplacement(tx as Prisma.TransactionClient, issue, bundles)
    await postEvent(tx, {
      moId,
      type: 'CUT',
      stepId: cuttingStep.id,
      cuttingOrderId: created.id,
      eventDate: created.cutDate,
      personName: data.cutterName ?? null,
      ...captureOf(data),
      clientKey: data.clientKey ?? null,
      createdById: userId,
      moves: bundles.map((b) => ({ stepId: cuttingStep.id, bundleId: b.id, bucket: 'DONE' as const, qty: b.qty })),
    })
    await syncProgress(tx, moId)
  }

  if (panelsIn) {
    // The customer's panels on a job-work order (their fabric), at no value
    // of ours; our own at the value of the fabric that went into them.
    // Whose they are follows the fabric itself, checked above to be one owner.
    const theirs = fabric.theirs
    let rate = 0
    if (!theirs) {
      const issues = await tx.stockLedger.findMany({
        where: { referenceType: 'MATERIAL_REQUISITION', itemId: data.fabricItemId, outQty: { gt: 0 }, referenceId: { in: (await tx.materialRequisition.findMany({ where: { moId }, select: { id: true } })).map((m) => m.id) } },
        select: { outQty: true, unitRate: true },
      })
      const qty = issues.reduce((s, r) => s + Number(r.outQty), 0)
      const value = issues.reduce((s, r) => s + Number(r.outQty) * Number(r.unitRate ?? 0), 0)
      rate = qty > 0 && pieces > 0 ? round2(((value / qty) * data.fabricUsed) / pieces) : 0
    }
    const parts = Object.keys(breakup).length ? Object.entries(breakup).map(([sizeId, qty]) => ({ sizeId, qty })) : [{ sizeId: null as string | null, qty: pieces }]
    // Multi-brand phase 5: our own panels are the MO's brand's, like the fabric they were cut from.
    const panelShare = theirs ? null : await ownShare(tx, (await tx.manufacturingOrder.findUnique({ where: { id: moId }, select: { brandId: true } }))?.brandId)
    for (const p of parts) {
      await recordMovement(tx, {
        brandId: panelShare,
        itemId: data.panelItemId!,
        warehouseId: data.panelWarehouseId!,
        sizeId: p.sizeId,
        ...(theirs ? { ownership: 'CUSTOMER_OWNED' as const, ownerCustomerId: fabric.ownerCustomerId } : {}),
        transactionType: 'PRODUCTION',
        direction: 'IN',
        qty: p.qty,
        unitRate: rate,
        referenceType: 'CUTTING',
        referenceId: created.id,
        transactionDate: created.cutDate,
        notes: `Cut on ${cutOrderNumber}`,
      })
    }
  }
  return created
}

/** Takes a cutting back: its pieces off the order, its bundles or panels with them. */
/** A batch of an issue: what is still with the contractor on it, said after a save's message (23 Dec 2026). */
export async function stillWithCutter(db: Db, cut: { receiptOfId: string | null; cutterName: string | null }) {
  if (!cut.receiptOfId) return ''
  const issue = await db.cuttingOrder.findUnique({ where: { id: cut.receiptOfId }, select: { cutOrderNumber: true, plannedPieces: true, status: true } })
  if (!issue || issue.status !== 'IN_PROGRESS') return ''
  return ` ${issue.plannedPieces.toLocaleString('en-IN')} pieces are still with ${cut.cutterName ?? 'the contractor'} on ${issue.cutOrderNumber}.`
}

export async function cancelCutting(tx: Db, id: string, reason: string, userId: string) {
  const head = await tx.cuttingOrder.findUnique({ where: { id }, select: { moId: true } })
  if (!head) throw new AppError('Cutting not found', 404, 'NOT_FOUND')
  await lockMo(tx, head.moId)
  const before = await tx.cuttingOrder.findUniqueOrThrow({ where: { id } })
  await refuseOpeningCut(tx, before, 'cancel')
  if (before.status === 'CANCELLED') throw new AppError(`${before.cutOrderNumber} is already cancelled`, 409, 'ALREADY_CANCELLED')

  // Its bundles off the floor — refused if any piece has moved on.
  const cut = await tx.wipEvent.findFirst({ where: { cuttingOrderId: id, type: 'CUT', reversedAt: null }, select: { id: true } })
  if (cut) {
    try {
      await reverseEvent(tx, cut.id, `Cancelled ${before.cutOrderNumber}: ${reason}`, userId)
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_ENOUGH_PIECES') {
        throw new AppError(`${before.cutOrderNumber} cannot be cancelled: some of its bundles have already been sent on. Cancel that transfer first.`, 409, 'MOVED_ON')
      }
      throw err
    }
  }

  const ins = await tx.stockLedger.findMany({ where: { referenceType: 'CUTTING', referenceId: id, inQty: { gt: 0 } } })
  for (const row of ins) {
    await recordMovement(tx, {
      brandId: row.brandId,
      itemId: row.itemId,
      warehouseId: row.warehouseId,
      sizeId: row.sizeId,
      grade: row.grade,
      ownership: row.ownership,
      ownerCustomerId: row.ownerCustomerId,
      transactionType: 'ADJUSTMENT',
      direction: 'OUT',
      qty: Number(row.inQty),
      referenceType: 'CUTTING_CANCEL',
      referenceId: id,
      notes: `Cancelled ${before.cutOrderNumber}: ${reason}`,
    })
  }
  await tx.manufacturingOrder.update({ where: { id: before.moId }, data: { totalCutQty: { decrement: before.actualPieces } } })
  // Its bundles hold nothing now: their links to the lay are kept, marked undone (R41).
  const bundleIds = (await tx.productionBundle.findMany({ where: { cuttingOrderId: id }, select: { id: true } })).map((b) => b.id)
  await reverseLinks(tx, 'BUNDLE', bundleIds)
  // Cancelled before it came back cut: the rolls handed over with it go back to the cutting department.
  if (before.status === 'IN_PROGRESS') await takeRollsBack(tx, before, reason, userId)
  const after = await tx.cuttingOrder.update({
    where: { id },
    data: { status: 'CANCELLED', notes: [before.notes, `Cancelled: ${reason}`].filter(Boolean).join(' · ') },
  })
  // A batch taken back while its issue is still open (23 Dec 2026): its pieces and the fabric it used are the
  // contractor's again, on the issue. Once the issue is complete or closed, they are left to issue, as any cut taken back.
  if (before.receiptOfId && before.status === 'COMPLETED') {
    const parent = await tx.cuttingOrder.findUnique({ where: { id: before.receiptOfId } })
    if (parent?.status === 'IN_PROGRESS') {
      const back: Breakup = { ...breakupOf(parent.plannedBreakup) }
      for (const [sizeId, q] of Object.entries(breakupOf(before.plannedBreakup))) back[sizeId] = Number(back[sizeId] ?? 0) + Number(q)
      await tx.cuttingOrder.update({
        where: { id: parent.id },
        data: {
          ...(Object.keys(back).length ? { plannedBreakup: back } : {}),
          plannedPieces: parent.plannedPieces + before.plannedPieces,
          fabricIssued: parent.fabricIssued == null ? null : round3(Number(parent.fabricIssued) + Number(before.fabricUsed ?? 0) + Number(before.wastage ?? 0)),
        },
      })
    }
  }
  if (cut) await syncProgress(tx, before.moId)
  return after
}
