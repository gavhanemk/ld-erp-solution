import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { userCan, type AuthRequest } from '../middleware/auth'
import { dryRun } from '../lib/dryRun'
import { ITEM_SHADE } from '../lib/fabric'
import { lockRowNoKey } from '../lib/lockRow'
import { createJobWorkChallan, rollsOnChallans } from '../routes/inventory.routes'
import { createJobWorkChallanSchema } from '../schemas/inventory.schemas'
import { cleanEWayNo, eWayFor } from './jobWork/eway'
import { createOrder, loadOrder, releaseOrder } from './jobWork/order.service'
import { ensureServicePo, sendServicePo } from './jobWork/servicePo.service'
import { materialPlan } from './manufacturing.service'
import { plannedRoute, type MoRouteStage } from './moJobWork.service'
import { assertNotCancelling } from './orderCancel.service'
import { checkFifo, lockPackage, packageRules, positionOf, round3, scanWhere } from './package.service'
import { guessProcess, processesForMo } from './processGuess.service'
import { assertShare, assertStickerGoes, listRef, usableShares, type StickerCheck } from './requisitionIssue.service'
import { printedQr } from './sticker/resolve'
import { bomWasteItems, wastageFor } from './jobWork/wastage'

/**
 * An order's Job Work Out (job work design Part 3, 31 Dec 2026, the owner: "no internal requisition for outsourced
 * processes"): the materials of its outside processes — or of its complete outsource — go to the job worker on the
 * existing Job Work Out challan, picked in the requisition issue window itself. This file is the server's half:
 *
 * - what can go out: one outside process at a time, or the complete outsource as one;
 * - each one's lines, from the order's material plan: required for this order, already sent, still to send, free
 *   stock store by store, and whether it goes by its stickers — in the very shapes the issue window reads;
 * - every sticker scanned, checked at once by the issue's own rules (used up, retired, held, to inspect, more than
 *   it holds, another item or owner, another brand's share, first in first out) and the challan's (on another
 *   challan, not in one of our stores);
 * - Confirm: the order's job work order (made the first time, for this order, process and job worker), then one
 *   existing Job Work Out challan per store it leaves from — value, e-way bill, approval, stock moved to the job
 *   worker's store and the stickers with it, exactly as the hub's Send out does.
 */

type Db = PrismaClient | Prisma.TransactionClient
type User = AuthRequest['user']

export interface JobWorkOutTarget {
  /** `complete`, or `op:<process id>`. */
  key: string
  complete: boolean
  /** The process the job work order is for: the outside process, or the complete outsource's main one (stitching). */
  operationId: string
  /** In words: "Kaj Button", "Complete outsource". */
  process: string
  /** The order's stages it covers. */
  stages: string[]
  /** Who the order names for it, and the ₹ per piece. Another job worker may be picked (a split). */
  jobWorker: { id: string; name: string } | null
  rate: number | null
}

/** What can go out on this order: each outside process, or the complete outsource as one. */
export async function jobWorkOutTargets(db: Db, moId: string) {
  const r = await plannedRoute(db, moId)
  const out = r.route.filter((s) => s.execution === 'OUTSOURCED')
  const targets: JobWorkOutTarget[] = []
  if (r.mode === 'COMPLETE_OUTSOURCE') {
    const block = out.filter((s) => s.role === 'COMPLETE')
    if (block.length) {
      const main = block.find((s) => s.kind === 'STITCHING') ?? block.find((s) => !s.isQc) ?? block[0]
      targets.push({
        key: 'complete',
        complete: true,
        operationId: main.operationId,
        process: 'Complete outsource',
        stages: block.map((s) => s.name),
        jobWorker: r.outsourceJobWorker ?? block[0].jobWorker,
        rate: r.outsourceRate,
      })
    }
  } else {
    for (const s of out) {
      const at = targets.find((t) => t.operationId === s.operationId)
      if (at) at.stages.push(s.name)
      else targets.push({ key: `op:${s.operationId}`, complete: false, operationId: s.operationId, process: s.name, stages: [s.name], jobWorker: s.jobWorker, rate: s.rate })
    }
  }
  return { mode: r.mode, route: r.route, targets }
}

/** One material going out, as the window shows it: the requisition window's line, keyed by item and owner. */
interface OutLine {
  key: string
  itemId: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  required: number
  /** Gone already on a Job Work Out challan: this window's, or the hub's for this order and process. */
  sent: number
  /** Asked for on the order's requisitions before it went outside (an open one at what it asks, a closed one at what it issued). */
  onRequisitions: number
  owed: number
  /** On the order's open requests and not sent yet (waiting or approved). */
  onRequest: number
  /** What may go now: still owed, and no more than the approved request leaves (its materials, picked when asked). */
  sendable: number
  /**
   * What can still be requested (owner, 2 Jan 2027: "request button active until items and qty are remaining, but no
   * duplicate"): still owed, less what the open requests already ask and have not sent.
   */
  toRequest: number
}

const keyOf = (itemId: string, ownership: string, ownerCustomerId: string | null | undefined) => `${itemId}|${ownership}|${ownerCustomerId ?? ''}`

/** Where the order's own job work orders for a target are: this order, from the store, made by its Job Work Out. */
const ordersOf = (moId: string, t: JobWorkOutTarget): Prisma.JobWorkOrderWhereInput => ({
  moId,
  source: 'STORE',
  moScope: t.complete ? 'COMPLETE' : 'PROCESS',
  ...(t.complete ? {} : { operationId: t.operationId }),
  status: { not: 'CANCELLED' },
})

/**
 * Every order whose challans have sent a target's materials already: the window's own, and any the hub made by hand
 * for this order and process (no Job Work Out scope), so nothing goes twice whichever screen sent it. For the
 * complete outsource, every store order of this order.
 */
const sentOrdersOf = (moId: string, t: JobWorkOutTarget): Prisma.JobWorkOrderWhereInput => ({
  moId,
  source: 'STORE',
  status: { not: 'CANCELLED' },
  ...(t.complete ? {} : { operationId: t.operationId, OR: [{ moScope: 'PROCESS' }, { moScope: null }] }),
})

/**
 * Which of the order's materials a target sends: the materials whose process (the one chosen on the Materials tab,
 * else the one it is guessed for there) is that outside process; for the complete outsource, all but those of the
 * stages we keep (Final QC, Packing). A material marked not needed goes nowhere.
 */
type Plan = Awaited<ReturnType<typeof materialPlan>>
type Processes = Awaited<ReturnType<typeof processesForMo>>

export async function materialsFor(db: Db, moId: string, target: JobWorkOutTarget, route: MoRouteStage[], pre?: { plan: Plan; processes: Processes }) {
  const [plan, processes] = pre ? [pre.plan, pre.processes] : await Promise.all([materialPlan(db, moId), processesForMo(db, moId)])
  const oursOps = new Set(route.filter((s) => s.execution !== 'OUTSOURCED').map((s) => s.operationId))
  const rows = plan.rows.filter((r) => {
    if (r.notNeeded) return false
    const op = r.processId ?? guessProcess(r, processes)
    return target.complete ? !op || !oursOps.has(op) : op === target.operationId
  })
  return { plan, rows }
}

/** A plan row's place, whoever owns it: its material, the BOM's department and its style. */
export const outsideKey = (r: { baseKey: string; styleId: string | null }) => `${r.baseKey}|${r.styleId ?? ''}`

/**
 * Which of an order's materials stay off its requisitions (Part 3): those of its outside processes and its complete
 * outsource, keyed by `outsideKey`, with the target each goes on. `plan`: the order's plan, when already read.
 */
export async function outsideMaterials(db: Db, moId: string, plan?: Plan) {
  const { targets, route } = await jobWorkOutTargets(db, moId)
  const out = new Map<string, JobWorkOutTarget>()
  if (!targets.length) return out
  const pre = { plan: plan ?? (await materialPlan(db, moId)), processes: await processesForMo(db, moId) }
  for (const t of targets) for (const r of (await materialsFor(db, moId, t, route, pre)).rows) out.set(outsideKey(r), t)
  return out
}

/** Whether anything has left on this order's Job Work Out: for the floor's "materials are with the floor" gate. */
export async function jobWorkOutSent(db: Db, moId: string) {
  return (await db.jobWorkChallan.count({ where: { moId, status: { in: ['SENT', 'PARTLY_BACK', 'CLOSED'] }, order: { moScope: { not: null } } } })) > 0
}

/**
 * What has gone out so far on the order's Job Work Out, for the Materials tab (Part 3): by outside process and
 * material (item and owner), keyed `<target key>#<item|ownership|owner>`.
 */
export async function outsideSent(db: Db, moId: string, targets: JobWorkOutTarget[]) {
  const by = new Map<string, number>()
  for (const t of new Map(targets.map((x) => [x.key, x])).values()) for (const [k, q] of await sentFor(db, moId, t)) by.set(`${t.key}#${k}`, q)
  return by
}
export const sentKey = (targetKey: string, r: { item: { id: string }; ownership: string; ownerCustomerId: string | null }) => `${targetKey}#${keyOf(r.item.id, r.ownership, r.ownerCustomerId)}`

/** Already sent for a target: the challan lines on its orders and the hub's for it, not cancelled, by item and owner. */
async function sentFor(db: Db, moId: string, t: JobWorkOutTarget) {
  const lines = await db.jobWorkChallanLine.findMany({
    where: { challan: { status: { not: 'CANCELLED' }, order: sentOrdersOf(moId, t) } },
    select: { itemId: true, ownership: true, ownerCustomerId: true, qty: true },
  })
  const by = new Map<string, number>()
  for (const l of lines) {
    const k = keyOf(l.itemId, l.ownership, l.ownerCustomerId)
    by.set(k, round3((by.get(k) ?? 0) + Number(l.qty)))
  }
  return by
}

/**
 * One target's lines, in the shapes the requisition issue window reads (`ProcessLine`, `FulfilData`): required for
 * this order, already sent as "issued", free stock store by store, the stickered packages on the racks, and which
 * go by their stickers. Reads only.
 */
export async function jobWorkOutPlan(db: Db, moId: string, targetKey?: string | null, opts: { forSend?: boolean } = {}) {
  const { mode, route, targets } = await jobWorkOutTargets(db, moId)
  const target = targets.find((t) => t.key === targetKey) ?? (targetKey ? null : targets[0] ?? null)
  if (!target) {
    if (targetKey) throw new AppError('That process is no longer done outside on this order. Close the window and open it again.', 409, 'NOT_OUTSIDE')
    return { mode, targets, target: null, lines: [] as OutLine[], view: null }
  }
  const { plan, rows } = await materialsFor(db, moId, target, route)
  const sent = await sentFor(db, moId, target)
  // One line per material and owner: the plan has one row per style and department.
  const grouped = new Map<string, { line: OutLine; stores: Array<{ id: string; name: string; qty: number }>; defaultStoreId: string | null; styles: Set<string> }>()
  for (const r of rows) {
    const k = keyOf(r.item.id, r.ownership, r.ownerCustomerId)
    const g = grouped.get(k) ?? {
      line: { key: k, itemId: r.item.id, ownership: r.ownership, ownerCustomerId: r.ownerCustomerId, required: 0, sent: sent.get(k) ?? 0, onRequisitions: 0, owed: 0, onRequest: 0, sendable: 0, toRequest: 0 },
      stores: r.stores,
      defaultStoreId: r.defaultStoreId,
      styles: new Set<string>(),
    }
    g.line.required = round3(g.line.required + r.required + r.extra)
    g.line.onRequisitions = round3(g.line.onRequisitions + r.requested)
    if (r.styleCode) g.styles.add(r.styleCode)
    grouped.set(k, g)
  }
  // Asked for on a requisition already (before the process went outside): the store issues that, so it is not sent too.
  for (const g of grouped.values()) g.line.owed = round3(Math.max(0, g.line.required - g.line.sent - g.line.onRequisitions))
  const lines = [...grouped.values()].map((g) => g.line)
  /*
   * What the open requests ask for and have not sent yet, material by material (31 Dec 2026, the owner: "select which
   * materials they want to send"): a send goes no further than the approved request, so picking some materials, or
   * part of one, holds the rest back until it is asked for. With no approved request the send is refused anyway.
   */
  const open = await db.jobWorkOrder.findMany({
    where: { ...ordersOf(moId, target), status: { in: [...APPROVED, 'DRAFT'] } },
    select: {
      status: true,
      lines: { select: { inputItemId: true, ownership: true, ownerCustomerId: true, plannedQty: true } },
      challans: { where: { status: { not: 'CANCELLED' } }, select: { lines: { select: { itemId: true, ownership: true, ownerCustomerId: true, qty: true } } } },
    },
  })
  const askedLeft = new Map<string, number>()
  const approvedLeft = new Map<string, number>()
  for (const o of open) {
    const gone = new Map<string, number>()
    for (const l of o.challans.flatMap((c) => c.lines)) {
      const k = keyOf(l.itemId, l.ownership, l.ownerCustomerId)
      gone.set(k, round3((gone.get(k) ?? 0) + Number(l.qty)))
    }
    for (const l of o.lines) {
      const k = keyOf(l.inputItemId, l.ownership, l.ownerCustomerId)
      const left = Math.max(0, round3(Number(l.plannedQty) - (gone.get(k) ?? 0)))
      askedLeft.set(k, round3((askedLeft.get(k) ?? 0) + left))
      if (o.status !== 'DRAFT') approvedLeft.set(k, round3((approvedLeft.get(k) ?? 0) + left))
    }
  }
  const anyApproved = open.some((o) => o.status !== 'DRAFT')
  for (const l of lines) {
    l.onRequest = askedLeft.get(l.key) ?? 0
    l.sendable = anyApproved ? round3(Math.min(l.owed, approvedLeft.get(l.key) ?? 0)) : l.owed
    l.toRequest = round3(Math.max(0, l.owed - l.onRequest))
  }
  // The send window reads "still to send" as asked − gone: for it, what is asked is what the approved request lets go.
  const askedShown = (l: OutLine) => (opts.forSend ? round3(l.sent + l.onRequisitions + l.sendable) : l.required)
  const itemIds = [...new Set(lines.map((l) => l.itemId))]
  const [items, packs, stickered, rule] = await Promise.all([
    db.item.findMany({
      where: { id: { in: itemIds } },
      select: {
        id: true,
        code: true,
        name: true,
        ...ITEM_SHADE,
        decimalPlaces: true,
        categoryId: true,
        uom: { select: { symbol: true, decimalPlaces: true } },
        category: { select: { name: true, parent: { select: { name: true } } } },
      },
    }),
    itemIds.length
      ? db.$queryRaw<
          Array<{ itemId: string; warehouseId: string; ownership: string; ownerCustomerId: string | null; packType: string; n: number; qty: number; racks: string[] | null; oldestCode: string | null; oldestQty: number | null }>
        >`
          SELECT p."itemId", p."warehouseId", p.ownership::text AS "ownership", p."ownerCustomerId",
                 MIN(p."packType"::text) AS "packType", COUNT(*)::int AS "n", SUM(p.qty)::float8 AS "qty",
                 ARRAY_AGG(DISTINCT p.rack) FILTER (WHERE p.rack IS NOT NULL) AS "racks",
                 (ARRAY_AGG(p.code ORDER BY p."createdAt" ASC, p.code ASC) FILTER (WHERE p.grade NOT IN ('R', 'Q') AND p.qty > 0))[1] AS "oldestCode",
                 (ARRAY_AGG(p.qty ORDER BY p."createdAt" ASC, p.code ASC) FILTER (WHERE p.grade NOT IN ('R', 'Q') AND p.qty > 0))[1]::float8 AS "oldestQty"
          FROM ld_erp.stock_packages p
          WHERE p.status::text = 'IN_STOCK' AND p."itemId" = ANY(${itemIds})
          GROUP BY p."itemId", p."warehouseId", p.ownership, p."ownerCustomerId"`
      : Promise.resolve([]),
    db.stockPackage.groupBy({ by: ['itemId'], where: { itemId: { in: itemIds }, status: 'IN_STOCK' }, _count: true }),
    packageRules(db as Prisma.TransactionClient),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  // By its stickers, as the issue window decides it (stickerFacts): the category tracks them, or it has some in stock.
  const hasStickers = new Set(stickered.map((s) => s.itemId))
  const byQuantity: string[] = []
  const bySticker: string[] = []
  for (const l of lines) {
    const it = itemOf.get(l.itemId)
    const r = it?.categoryId ? rule(it.categoryId) : null
    if (!hasStickers.has(l.itemId) && !r?.tracked) continue
    if ((r?.issueMode ?? 'QUANTITY') === 'QUANTITY') byQuantity.push(l.key)
    else bySticker.push(l.key)
  }
  const owner = plan.mo.owner
  const storeName = new Map(plan.warehouses.map((w) => [w.id, w.name]))
  const view = {
    lines: [...grouped.values()].map((g) => {
      const it = itemOf.get(g.line.itemId)!
      const storeId = g.defaultStoreId ?? plan.warehouses[0]?.id ?? ''
      return {
        id: g.line.key,
        requestedQty: askedShown(g.line),
        issuedQty: round3(g.line.sent + g.line.onRequisitions),
        // The request window's figures for it (Request Job Work Out).
        need: { required: g.line.required, sent: g.line.sent, onRequisitions: g.line.onRequisitions, owed: g.line.owed, onRequest: g.line.onRequest, sendable: g.line.sendable, toRequest: g.line.toRequest },
        purpose: null,
        styleNo: [...g.styles].join(', ') || null,
        ownership: g.line.ownership,
        ownerCustomer: g.line.ownerCustomerId ? { id: g.line.ownerCustomerId, name: owner?.id === g.line.ownerCustomerId ? owner.name : 'the customer' } : null,
        item: { id: it.id, code: it.code, name: it.name, designNo: it.designNo, color: it.color, styleId: it.styleId, decimalPlaces: it.decimalPlaces, uom: it.uom ?? { symbol: '', decimalPlaces: 3 }, category: it.category },
        warehouse: { id: storeId, name: storeName.get(storeId) ?? 'Store' },
      }
    }),
    data: {
      lines: lines.map((l) => ({ id: l.key, requestedQty: askedShown(l), issuedQty: round3(l.sent + l.onRequisitions), purchaseQty: null, fulfilment: 'PENDING' })),
      bought: [],
      events: [],
      reservations: [],
      stock: [...grouped.values()].flatMap((g) =>
        g.stores.map((s) => ({ itemId: g.line.itemId, warehouseId: s.id, warehouseName: s.name, ownership: g.line.ownership, ownerCustomerId: g.line.ownerCustomerId, qty: s.qty })),
      ),
      packs: packs.filter((p) => storeName.has(p.warehouseId)),
      stickers: { bySticker, byQuantity, loose: [] },
    },
  }
  return { mode, targets, target, lines, view }
}

// ── The checks at scan time ──────────────────────────────────────────────────

/** A line of the window, as the scan is checked against it: what it is for and how much is still to send. */
const lineIn = z.object({
  id: z.string().min(1),
  itemId: z.string().min(1),
  ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']),
  ownerCustomerId: z.string().nullable().optional(),
  owed: z.number().min(0),
})
const pickedIn = z.object({ packageId: z.string().min(1), lineId: z.string().min(1), qty: z.number().min(0) })
export const checkSendStickerSchema = z.object({
  code: z.string().trim().max(200),
  picked: z.array(pickedIn).max(500).default([]),
  fifoReason: z.string().trim().max(200).optional().nullable(),
  lines: z.array(lineIn).max(200),
})
export const checkSendStickersSchema = z.object({
  lineId: z.string().min(1),
  qty: z.number().positive(),
  candidates: z.array(z.string().min(1)).max(500),
  picked: z.array(pickedIn).max(500).default([]),
  lines: z.array(lineIn).max(200),
})

type Locked = Awaited<ReturnType<typeof lockPackage>>

/** Run and rolled back: in a transaction of its own, or on a savepoint of the caller's (a check's own walk). */
async function rolledBack<T>(on: Prisma.TransactionClient | undefined, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if (!on) return dryRun(work)
  await on.$executeRawUnsafe('SAVEPOINT send_check')
  try {
    return await work(on)
  } finally {
    await on.$executeRawUnsafe('ROLLBACK TO SAVEPOINT send_check')
  }
}

/**
 * Every rule a sticker meets to go out on this order's challan: the issue's own (assertStickerGoes, the brand
 * share, first in first out) and the challan's (one of our stores, not on another challan yet). `exclude`: the
 * other stickers in this go, which do not count as older stock left on the rack.
 */
async function assertSends(
  tx: Prisma.TransactionClient,
  pkg: Locked,
  want: { itemId: string; ownership: string; ownerCustomerId: string | null; qty: number },
  ctx: { moNumber: string; moBrandId: string | null; user: User; fifoReason?: string | null; exclude: string[] },
) {
  await assertStickerGoes(tx, pkg, want.qty, { send: true })
  if (pkg.itemId !== want.itemId) throw new AppError(`${pkg.code} is ${pkg.item.name}, which is not on this line.`, 400, 'WRONG_ITEM')
  if (pkg.ownership !== want.ownership || (pkg.ownerCustomerId ?? null) !== (want.ownerCustomerId ?? null)) {
    const theirs = pkg.ownership === 'CUSTOMER_OWNED'
    throw new AppError(`${pkg.code} is ${theirs ? "the customer's own" : 'our own'} stock; this line sends ${theirs ? 'our own' : "the customer's own"}.`, 400, 'WRONG_OWNER')
  }
  const store = await tx.warehouse.findUnique({ where: { id: pkg.warehouseId }, select: { name: true, kind: true, isActive: true } })
  if (!store || store.kind === 'JOB_WORK') throw new AppError(`${pkg.code} is at a job worker's (${store?.name ?? 'their store'}), not in one of our stores.`, 409, 'NOT_IN_OUR_STORE')
  const onOther = (await rollsOnChallans(tx, [{ id: pkg.id, warehouseId: pkg.warehouseId }])).get(pkg.id)
  if (onOther) throw new AppError(`${pkg.code} is already on ${onOther}, waiting to go. It cannot go on a second challan.`, 409, 'ROLL_ON_CHALLAN')
  const usable = usableShares(want.ownership, ctx.moBrandId)
  await assertShare(tx, pkg, usable, `${ctx.moNumber}'s to send`)
  // Rolls already on another challan, waiting to go, are spoken for: first in first out does not ask this one to wait
  // for them (as the challan's own dispatch counts them).
  const older = await tx.stockPackage.findMany({
    where: {
      itemId: pkg.itemId,
      warehouseId: pkg.warehouseId,
      ownership: pkg.ownership,
      ownerCustomerId: pkg.ownerCustomerId,
      status: 'IN_STOCK',
      createdAt: { lte: pkg.createdAt },
      id: { notIn: [pkg.id, ...ctx.exclude] },
    },
    select: { id: true, warehouseId: true },
  })
  const spoken = [...(await rollsOnChallans(tx, older)).keys()]
  return checkFifo(tx, pkg, ctx.user, ctx.fifoReason, pkg.item.uom?.symbol ?? '', [...ctx.exclude, ...spoken], usable)
}

async function moFor(db: Db, moId: string) {
  const mo = await db.manufacturingOrder.findUnique({ where: { id: moId }, select: { id: true, moNumber: true, status: true, soId: true, brandId: true, totalPlannedQty: true } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  return mo
}

/**
 * A sticker scanned or picked in the window, checked at once: the line it is for (its item and owner, the one with
 * most still to send after the list), how much of it goes, and every rule above — run and rolled back. Nothing is
 * sent here.
 */
export async function checkSendSticker(moId: string, input: z.infer<typeof checkSendStickerSchema>, user: User, on?: Prisma.TransactionClient): Promise<StickerCheck> {
  const db = on ?? prisma
  const raw = input.code.trim()
  const no = (code: string, message: string, extra: { packageId?: string | null; lineId?: string | null; code?: string } = {}): StickerCheck => ({
    ok: false,
    packageId: extra.packageId ?? null,
    code: extra.code ?? raw,
    lineId: extra.lineId ?? null,
    problem: { code, message },
  })
  const found = raw ? await db.stockPackage.findFirst({ where: await scanWhere(db, raw), select: { id: true } }) : null
  if (!found) return no('NOT_FOUND', `No sticker with the code ${raw || '(nothing)'}. Check the sticker, or type the number under the QR.`)
  const mo = await moFor(db, moId)
  const pkg = await db.stockPackage.findUniqueOrThrow({
    where: { id: found.id },
    select: { id: true, code: true, qty: true, itemId: true, ownership: true, ownerCustomerId: true, item: { select: { name: true } }, warehouse: { select: { name: true } } },
  })
  const at = { packageId: pkg.id, code: pkg.code }
  if (input.picked.some((p) => p.packageId === pkg.id)) return no('SAME_STICKER_TWICE', `${pkg.code} is already on the list. Change its quantity there instead.`, at)
  const ofItem = input.lines.filter((l) => l.itemId === pkg.itemId)
  if (!ofItem.length) return no('NOT_ON_CHALLAN', `${pkg.code} is ${pkg.item.name}, which this job work does not send for ${mo.moNumber}.`, at)
  const mine = ofItem.filter((l) => l.ownership === pkg.ownership && (l.ownerCustomerId ?? null) === (pkg.ownerCustomerId ?? null))
  if (!mine.length) {
    const theirs = pkg.ownership === 'CUSTOMER_OWNED'
    return no('WRONG_OWNER', `${pkg.code} is ${theirs ? "the customer's own" : 'our own'} stock; ${mo.moNumber} sends ${theirs ? 'our own' : "the customer's own"}.`, at)
  }
  const owed = (l: (typeof mine)[number]) => round3(l.owed - input.picked.filter((p) => p.lineId === l.id).reduce((t, p) => t + p.qty, 0))
  const line = [...mine].sort((a, b) => owed(b) - owed(a))[0]
  if (owed(line) <= 0.0005) return no('NOTHING_OWED', `${pkg.item.name} is already covered on the list: nothing more of it is still to send for ${mo.moNumber}.`, { ...at, lineId: line.id })
  const qty = round3(Math.min(Number(pkg.qty), owed(line)))
  try {
    await rolledBack(on, async (tx) =>
      assertSends(tx, await lockPackage(tx, pkg.id), { itemId: line.itemId, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId ?? null, qty }, {
        moNumber: mo.moNumber,
        moBrandId: mo.brandId,
        user,
        fifoReason: input.fifoReason,
        exclude: input.picked.map((p) => p.packageId),
      }),
    )
  } catch (e) {
    if (e instanceof AppError) return no(e.code ?? 'REFUSED', e.message, { ...at, lineId: line.id })
    throw e
  }
  const p = await db.stockPackage.findUniqueOrThrow({ where: { id: pkg.id }, select: { item: { select: { uom: { select: { symbol: true } } } } } })
  return { ok: true, ...at, lineId: line.id, qty, max: Number(pkg.qty), unit: p.item.uom?.symbol ?? '', item: pkg.item.name, store: pkg.warehouse?.name ?? '', onFloor: false }
}

/** Several stickers onto the list in one go, oldest first, each through the check above, until the quantity is covered. */
export async function checkSendStickersInOrder(moId: string, input: z.infer<typeof checkSendStickersSchema>, user: User, on?: Prisma.TransactionClient): Promise<StickerCheck[]> {
  const mo = await moFor(on ?? prisma, moId)
  const line = input.lines.find((l) => l.id === input.lineId)
  if (!line) return [{ ok: false, packageId: null, code: '', lineId: input.lineId, problem: { code: 'WRONG_LINE', message: 'That material is not on this job work.' } }]
  return rolledBack(on, async (tx) => {
    const onList = input.picked.filter((p) => p.lineId === input.lineId).reduce((t, p) => t + p.qty, 0)
    let left = round3(Math.min(input.qty, line.owed - onList))
    const taken = new Set(input.picked.map((p) => p.packageId))
    const out: StickerCheck[] = []
    const select = { id: true, code: true, qty: true, warehouseId: true, item: { select: { name: true, uom: { select: { symbol: true } } } }, warehouse: { select: { name: true } } } as const
    const found = new Map((await tx.stockPackage.findMany({ where: { id: { in: input.candidates } }, select })).map((p) => [p.id, p]))
    // A roll already on another challan, waiting to go, is not this one's to take: the next one is.
    const spoken = await rollsOnChallans(tx, [...found.values()].map((p) => ({ id: p.id, warehouseId: p.warehouseId })))
    for (const id of input.candidates) {
      if (left <= 0.0005) break
      if (taken.has(id) || spoken.has(id)) continue
      const pkg = found.get(id)
      if (!pkg) continue
      const qty = round3(Math.min(left, Number(pkg.qty)))
      if (!(qty > 0)) continue
      await tx.$executeRawUnsafe('SAVEPOINT send_one')
      try {
        await assertSends(tx, await lockPackage(tx, pkg.id), { itemId: line.itemId, ownership: line.ownership, ownerCustomerId: line.ownerCustomerId ?? null, qty }, {
          moNumber: mo.moNumber,
          moBrandId: mo.brandId,
          user,
          exclude: [...taken],
        })
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT send_one')
      } catch (e) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT send_one')
        if (!(e instanceof AppError)) throw e
        out.push({ ok: false, packageId: pkg.id, code: pkg.code, lineId: input.lineId, problem: { code: e.code ?? 'REFUSED', message: e.message } })
        break
      }
      taken.add(pkg.id)
      out.push({ ok: true, packageId: pkg.id, code: pkg.code, lineId: input.lineId, qty, max: Number(pkg.qty), unit: pkg.item.uom?.symbol ?? '', item: pkg.item.name, store: pkg.warehouse?.name ?? '', onFloor: false })
      left = round3(left - qty)
    }
    return out
  })
}

// ── Confirm ──────────────────────────────────────────────────────────────────

const optText = (max: number) => z.string().trim().max(max).optional().nullable()
export const sendJobWorkOutSchema = z.object({
  target: z.string().min(1, 'Pick what goes out'),
  jobWorkerId: z.string({ required_error: 'Pick the job worker' }).min(1, 'Pick the job worker'),
  stickers: z
    .array(
      z.object({
        packageId: z.string().min(1),
        lineId: z.string().min(1),
        qty: z.number().positive('A sticker sends more than nothing'),
        fifoReason: optText(200),
        /** Added without scanning (picked off the screen by hand), and why: the issue window's own rule. */
        unscanned: z.boolean().optional(),
        unscannedReason: optText(200),
      }),
    )
    .max(500)
    .default([]),
  lines: z
    .array(
      z.object({
        lineId: z.string().min(1),
        warehouseId: z.string().min(1),
        issueQty: z.number().positive('A quantity is more than nothing'),
        /** Why stock of an item kept on stickers goes with none (31 Dec 2026, the owner): needed for that stock. */
        unscannedReason: optText(200),
      }),
    )
    .max(200)
    .default([]),
  /**
   * A material's value per unit, typed where none is known (a customer's receipt gave none, or ours is carried at
   * nothing): the challan's own rule — it then waits for a manager to approve it before the goods leave.
   */
  values: z
    .array(z.object({ lineId: z.string().min(1), unitValue: z.number().positive('A value is more than zero').max(99_999_999, 'That value looks like a typo') }))
    .max(200)
    .default([]),
  challanDate: z.coerce.date().optional(),
  expectedBackOn: z.coerce.date().optional().nullable(),
  vehicleNo: optText(20),
  transporter: optText(120),
  lrNumber: optText(50),
  lrDate: z.coerce.date().optional().nullable(),
  eWayBillNo: optText(20),
  eWayBillDate: z.coerce.date().optional().nullable(),
  /** Each store's challan is a consignment of its own, with its own e-way bill where one is needed. */
  eWayBills: z
    .array(z.object({ warehouseId: z.string().min(1), eWayBillNo: optText(20), eWayBillDate: z.coerce.date().optional().nullable() }))
    .max(20)
    .default([]),
  notes: optText(1000),
  requestId: z.string().optional(),
  /** Sent from the store phone: the desk's send list it sends, once (One QR for all, 31 Dec 2026). */
  pickListId: z.string().min(1).max(40).optional(),
})
export type SendJobWorkOut = z.infer<typeof sendJobWorkOutSchema>

/** Approved: goods go out on it. A draft is a request still waiting for approval (31 Dec 2026, the owner). */
const APPROVED = ['RELEASED', 'IN_PROGRESS', 'OPEN'] as const
/** What the request asks of a material: what the order needs, less what its requisitions already ask for. */
const needOf = (l: OutLine) => round3(Math.max(0, l.required - l.onRequisitions))

/** The open request for a target and job worker — approved first, else one waiting — with its lines. */
const openRequest = (tx: Db, moId: string, target: JobWorkOutTarget, jobWorkerId: string) =>
  tx.jobWorkOrder.findMany({
    where: { ...ordersOf(moId, target), vendorId: jobWorkerId, status: { in: [...APPROVED, 'DRAFT'] } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, orderNumber: true, status: true, lines: { select: { id: true, lineNo: true, inputItemId: true, ownership: true, ownerCustomerId: true, plannedQty: true } } },
  }).then((all) => all.find((o) => (APPROVED as readonly string[]).includes(o.status)) ?? all[0] ?? null)

/**
 * A request's lines brought up to what is asked now: a material it lacks added, one asking more raised — to what has
 * gone on it plus what is asked now, never lowered. `askOf` is what is asked of a material now (picked, or all owed).
 */
async function topUp(tx: Prisma.TransactionClient, order: NonNullable<Awaited<ReturnType<typeof openRequest>>>, lines: OutLine[], askOf: (l: OutLine) => number, w: { moId: string; workType: JobWorkKind | null }) {
  let no = Math.max(0, ...order.lines.map((l) => l.lineNo))
  const gone = new Map<string, number>()
  for (const l of await tx.jobWorkChallanLine.findMany({ where: { challan: { orderId: order.id, status: { not: 'CANCELLED' } } }, select: { itemId: true, ownership: true, ownerCustomerId: true, qty: true } })) {
    const k = keyOf(l.itemId, l.ownership, l.ownerCustomerId)
    gone.set(k, round3((gone.get(k) ?? 0) + Number(l.qty)))
  }
  for (const l of lines) {
    const ask = askOf(l)
    if (ask <= 0.0005 || needOf(l) <= 0) continue
    // What is asked now is only what no request asks yet (toRequest): it goes on top of what this line asks.
    const need = round3((gone.get(l.key) ?? 0) + ask)
    const have = order.lines.find((x) => keyOf(x.inputItemId, x.ownership, x.ownerCustomerId) === l.key)
    if (have) {
      const more = round3(Math.max(Number(have.plannedQty), gone.get(l.key) ?? 0) + ask)
      await tx.jobWorkOrderLine.update({ where: { id: have.id }, data: { plannedQty: more, expectedOutputQty: more } })
      continue
    }
    await tx.jobWorkOrderLine.create({
      data: {
        orderId: order.id,
        lineNo: ++no,
        inputItemId: l.itemId,
        ownership: l.ownership,
        ownerCustomerId: l.ownerCustomerId,
        plannedQty: need,
        outputItemId: l.itemId,
        yieldPerInput: 1,
        expectedOutputQty: need,
        allowedWastagePct: await wastageFor(tx, { moId: w.moId, itemId: l.itemId, workType: w.workType }),
      },
    })
  }
}

/** The approved request a send goes on (31 Dec 2026, the owner: the MO asks, the store approves, then sends). */
async function approvedOrderFor(tx: Prisma.TransactionClient, mo: Awaited<ReturnType<typeof moFor>>, target: JobWorkOutTarget, jobWorkerId: string) {
  const found = await openRequest(tx, mo.id, target, jobWorkerId)
  if (!found) {
    throw new AppError(`Nothing is requested for ${target.process} of ${mo.moNumber} to this job worker. Raise the Job Work Out request on the order's Job work tab first.`, 409, 'NOT_REQUESTED')
  }
  if (found.status === 'DRAFT') throw new AppError(`${found.orderNumber} waits for approval. Approve it first, then send.`, 409, 'NOT_APPROVED')
  // Never grown here: what goes is what was asked for and approved (the send is checked against it above).
  return found.id
}

export const requestJobWorkOutSchema = z.object({
  target: z.string().min(1, 'Pick what goes out'),
  jobWorkerId: z.string({ required_error: 'Pick the job worker' }).min(1, 'Pick the job worker'),
  notes: optText(1000),
  requestId: z.string().optional(),
  /** The materials picked to send, each with how much (31 Dec 2026, the owner): left out, everything still owed. */
  lines: z
    .array(z.object({ key: z.string().min(1), qty: z.number().positive('A quantity is more than nothing') }))
    .max(200)
    .optional(),
  /** What must come back, by colour and size (Part A, 2 Jan 2027): left out on a new request, what no other job worker's order has. */
  outputs: z.lazy(() => piecesIn).optional(),
})

/**
 * The MO's Job Work Out request (31 Dec 2026, the owner: "From the MO, generate a Job Work Out request for the materials
 * that need to be sent … review and approve the request, scan materials and process the Send Out"): the order's job
 * work order for this process and job worker, as a draft — for this order's pieces, at the order's rate, every receipt
 * held for QC, no loss norm on top of the BOM's waste (decision 14). Asked again, the open one is brought up to date.
 */
export async function requestJobWorkOut(tx: Prisma.TransactionClient, moId: string, body: z.infer<typeof requestJobWorkOutSchema>, user: NonNullable<User>) {
  await lockRowNoKey(tx, 'manufacturingOrder', moId)
  const mo = await moFor(tx, moId)
  if (mo.status === 'DRAFT') throw new AppError(`Release ${mo.moNumber} before sending anything out for it.`, 409, 'NOT_RELEASED')
  if (mo.status === 'CLOSED' || mo.status === 'COMPLETED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}, so nothing more goes out for it.`, 409, 'NOT_OPEN')
  await assertNotCancelling(tx, mo.soId, 'nothing more goes out for it')
  const { target, lines, view } = await jobWorkOutPlan(tx, moId, body.target)
  if (!target) throw new AppError(`Nothing of ${mo.moNumber} is done outside.`, 409, 'NOT_OUTSIDE')
  // Picked materials and quantities: each still owed, none over what is still to send. Not picked: all that is owed.
  const nameOf = (key: string) => view?.lines.find((v) => v.id === key)?.item.name.trim() ?? 'A material'
  const picks = body.lines ? new Map<string, number>() : null
  for (const p of body.lines ?? []) {
    const l = lines.find((x) => x.key === p.key)
    if (!l || l.toRequest <= 0.0005) {
      throw new AppError(
        l && l.owed > 0.0005
          ? `${nameOf(p.key)} is requested already for ${mo.moNumber}: nothing more of it is left to request. Edit that request to change it.`
          : `${nameOf(p.key)} has nothing left to send for ${mo.moNumber}. Close the window and open it again.`,
        409,
        l && l.owed > 0.0005 ? 'ALREADY_REQUESTED' : 'NOTHING_OWED',
      )
    }
    const qty = round3((picks!.get(p.key) ?? 0) + p.qty)
    if (qty > l.toRequest + 1e-6) {
      throw new AppError(
        `${nameOf(p.key)}: only ${l.toRequest} is still to request for ${mo.moNumber}${l.onRequest > 0 ? ` (${l.onRequest} is on a request already)` : ''}, and ${qty} is asked.`,
        400,
        'MORE_THAN_OWED',
      )
    }
    picks!.set(p.key, qty)
  }
  if (picks && !picks.size) throw new AppError('Pick at least one material to send.', 400, 'NOTHING_PICKED')
  const askOf = (l: OutLine) => (picks ? (picks.get(l.key) ?? 0) : l.toRequest)
  if (!lines.some((l) => askOf(l) > 0.0005 && needOf(l) > 0)) {
    throw new AppError(`Everything still to send for ${target.process} of ${mo.moNumber} is requested already. Edit the request to change it.`, 409, 'ALREADY_REQUESTED')
  }
  const worker = await tx.supplier.findUnique({ where: { id: body.jobWorkerId }, select: { isActive: true, isJobWorker: true } })
  if (!worker?.isActive || !worker.isJobWorker) throw new AppError('Pick an active job worker.', 400, 'BAD_JOB_WORKER')
  // A line the order no longer needs (its material changed, say), with nothing sent: removed before anything is added.
  await dropStaleLines(tx, mo.id, target, lines)
  const open = await openRequest(tx, mo.id, target, body.jobWorkerId)
  if (open) {
    const kind = (await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: open.id }, select: { workType: true } })).workType
    await topUp(tx, open, lines, askOf, { moId: mo.id, workType: kind })
    // What must come back, changed with it when asked (Part A).
    if (body.outputs && kind !== 'FABRIC_PROCESS') await setPieceOutputs(tx, open.id, mo.id, body.outputs)
    return { id: open.id, orderNumber: open.orderNumber, status: open.status, isNew: false, warning: await splitWarning(tx, mo.id, target) }
  }
  const asked = lines.filter((l) => askOf(l) > 0.0005 && needOf(l) > 0)
  if (!asked.length) throw new AppError(`Everything for ${target.process} of ${mo.moNumber} has gone out already, or is on a requisition.`, 409, 'NOTHING_OWED')
  const made = await createOrder(
    tx,
    {
      jobWorkerId: body.jobWorkerId,
      operationId: target.operationId,
      moId: mo.id,
      soId: mo.soId,
      mode: 'SAME_ITEM',
      lossNormPct: 0,
      inspectionRequired: true,
      notes: body.notes?.trim() || `${target.process} for ${mo.moNumber}, requested from its Job work tab`,
      release: false,
      lines: asked.map((l) => ({ inputItemId: l.itemId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId, plannedQty: askOf(l) })),
    },
    user.id,
    { fromMoPlan: true },
  )
  const rate = target.rate != null && target.rate > 0 && (body.jobWorkerId === target.jobWorker?.id || !target.jobWorker) ? target.rate : null
  await tx.jobWorkOrder.update({
    where: { id: made.id },
    data: {
      moScope: target.complete ? 'COMPLETE' : 'PROCESS',
      plannedQty: mo.totalPlannedQty || null,
      // The order's own rate (from its BOM, or set on the MO), ₹ per piece: what was agreed for this work.
      ...(rate != null ? { rate, rateBasis: 'PER_PIECE', rateCardId: null, rateSource: `${mo.moNumber}'s job work rate, ₹${rate} a piece` } : {}),
    },
  })
  // Part A (owner, 2 Jan 2027): its type, the wastage each material is allowed (copied now from the BOM and Settings),
  // and what must come back — the pieces asked of this job worker, by colour and size (by default, what no other job
  // worker's order for this work has), or for a fabric process, the processed fabric.
  const workType = await workTypeFor(tx, target)
  await tx.jobWorkOrder.update({ where: { id: made.id }, data: { workType } })
  const madeLines = await tx.jobWorkOrderLine.findMany({ where: { orderId: made.id }, select: { id: true, inputItemId: true, outputItemId: true, expectedOutputQty: true } })
  for (const l of madeLines) {
    await tx.jobWorkOrderLine.update({ where: { id: l.id }, data: { allowedWastagePct: await wastageFor(tx, { moId: mo.id, itemId: l.inputItemId, workType }) } })
  }
  if (workType === 'FABRIC_PROCESS') {
    let no = 0
    for (const l of madeLines) await tx.jobWorkOrderOutput.create({ data: { orderId: made.id, lineNo: ++no, itemId: l.outputItemId, qty: l.expectedOutputQty } })
  } else {
    await setPieceOutputs(tx, made.id, mo.id, body.outputs ?? (await remainingPieces(tx, mo.id, target, made.id)))
  }
  // Its Service Purchase Order, made with it (Part 5): the process as the service, the order's pieces at its rate.
  await ensureServicePo(tx, made.id, user.id)
  const order = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: made.id }, select: { id: true, orderNumber: true, status: true } })
  return { ...order, isNew: true, warning: await splitWarning(tx, mo.id, target) }
}

// ─── Part A (owner, 2 Jan 2027): the job work type, what must come back, the wastage allowed ───

export type JobWorkKind = 'COMPLETE_GARMENT' | 'CUTTING' | 'STITCHING' | 'PIECE_PROCESS' | 'FABRIC_PROCESS'

/** An MO's job work's type: the complete outsource a complete garment; an outside process by its kind. */
export async function workTypeFor(db: Db, target: JobWorkOutTarget): Promise<JobWorkKind> {
  if (target.complete) return 'COMPLETE_GARMENT'
  const op = await db.operation.findUnique({ where: { id: target.operationId }, select: { kind: true, jobWorkMode: true } })
  if (op?.kind === 'CUTTING') return 'CUTTING'
  if (op?.kind === 'STITCHING') return 'STITCHING'
  if (op?.jobWorkMode === 'CONVERTS') return 'FABRIC_PROCESS'
  return 'PIECE_PROCESS'
}

/** Pieces of what must come back, as a request or an edit gives them: an MO line (its colour) and a size. */
export const piecesIn = z
  .array(z.object({ moLineId: z.string().min(1), sizeId: z.string().min(1).nullable().optional(), qty: z.number().int('Pieces are whole').min(0).max(9_999_999) }))
  .max(500)

const pieceKey = (moLineId: string | null, sizeId: string | null | undefined) => `${moLineId ?? ''}|${sizeId ?? ''}`

/** An MO's pieces, by colour and size: what its job work brings back. A line without sizes is one row. */
export async function moPieces(db: Db, moId: string) {
  const lines = await db.mOLine.findMany({
    where: { moId },
    orderBy: [{ color: 'asc' }, { id: 'asc' }],
    select: { id: true, color: true, totalQty: true, style: { select: { code: true } }, sizes: { select: { sizeId: true, qty: true, size: { select: { code: true, sequence: true } } } } },
  })
  return lines.flatMap((l) =>
    l.sizes.length
      ? [...l.sizes]
          .sort((a, b) => a.size.sequence - b.size.sequence)
          .map((z) => ({ moLineId: l.id, style: l.style.code, color: l.color, sizeId: z.sizeId as string | null, size: z.size.code as string | null, qty: z.qty }))
      : [{ moLineId: l.id, style: l.style.code, color: l.color, sizeId: null as string | null, size: null as string | null, qty: l.totalQty }],
  )
}

/** The pieces of an MO that its other job work orders for this work ask for, by colour and size. */
async function piecesAsked(db: Db, moId: string, target: JobWorkOutTarget, exceptOrderId?: string) {
  const rows = await db.jobWorkOrderOutput.findMany({
    where: { moLineId: { not: null }, order: { ...ordersOf(moId, target), ...(exceptOrderId ? { id: { not: exceptOrderId } } : {}) } },
    select: { moLineId: true, sizeId: true, qty: true },
  })
  const by = new Map<string, number>()
  for (const r of rows) by.set(pieceKey(r.moLineId, r.sizeId), round3((by.get(pieceKey(r.moLineId, r.sizeId)) ?? 0) + Number(r.qty)))
  return by
}

/** The MO's pieces by colour and size, with what its job work orders for this work ask of each (the request window). */
export async function piecesOnOrders(db: Db, moId: string, target: JobWorkOutTarget) {
  const [all, asked] = await Promise.all([moPieces(db, moId), piecesAsked(db, moId, target)])
  return all.map((p) => ({ ...p, onOrders: asked.get(pieceKey(p.moLineId, p.sizeId)) ?? 0 }))
}

/** What a new order for this work takes by default: the MO's pieces no other order for it asks for. */
async function remainingPieces(db: Db, moId: string, target: JobWorkOutTarget, exceptOrderId?: string) {
  const [all, asked] = await Promise.all([moPieces(db, moId), piecesAsked(db, moId, target, exceptOrderId)])
  return all.map((p) => ({ moLineId: p.moLineId, sizeId: p.sizeId, qty: Math.max(0, p.qty - (asked.get(pieceKey(p.moLineId, p.sizeId)) ?? 0)) }))
}

/** An order's "What must come back" set to these pieces, each an MO line and size of its MO. */
export async function setPieceOutputs(tx: Prisma.TransactionClient, orderId: string, moId: string, rows: z.infer<typeof piecesIn>) {
  const valid = await moPieces(tx, moId)
  const sum = new Map<string, number>()
  for (const r of rows) {
    const v = valid.find((x) => x.moLineId === r.moLineId && (x.sizeId ?? null) === (r.sizeId ?? null))
    if (!v) throw new AppError('A colour or size asked for is not on this MO. Close the window and open it again.', 400, 'NOT_ON_MO')
    sum.set(pieceKey(r.moLineId, r.sizeId), (sum.get(pieceKey(r.moLineId, r.sizeId)) ?? 0) + r.qty)
  }
  await tx.jobWorkOrderOutput.deleteMany({ where: { orderId } })
  let no = 0
  for (const v of valid) {
    const qty = sum.get(pieceKey(v.moLineId, v.sizeId)) ?? 0
    if (qty > 0) await tx.jobWorkOrderOutput.create({ data: { orderId, lineNo: ++no, moLineId: v.moLineId, color: v.color, sizeId: v.sizeId, qty } })
  }
}

/**
 * All of an MO's job work orders for one work together asking more pieces than it makes (owner, 2 Jan 2027: "must not
 * exceed the MO quantity without a warning"): said in words, colour and size by colour and size; nothing refused.
 */
export async function splitWarning(db: Db, moId: string, target: JobWorkOutTarget): Promise<string | null> {
  const [all, asked, mo] = await Promise.all([moPieces(db, moId), piecesAsked(db, moId, target), moFor(db, moId)])
  const over = all.filter((p) => (asked.get(pieceKey(p.moLineId, p.sizeId)) ?? 0) > p.qty)
  if (!over.length) return null
  const onOrders = [...asked.values()].reduce((t, q) => t + q, 0)
  const makes = all.reduce((t, p) => t + p.qty, 0)
  const slots = over.slice(0, 4).map((p) => `${p.color}${p.size ? ` ${p.size}` : ''} ${asked.get(pieceKey(p.moLineId, p.sizeId))} of ${p.qty}`).join(', ')
  return `${mo.moNumber}'s job work orders for ${target.process} ask ${onOrders.toLocaleString('en-IN')} pieces against the ${makes.toLocaleString('en-IN')} it makes (${slots}${over.length > 4 ? ', …' : ''}).`
}

// The wastage a material starts at: services/jobWork/wastage.ts (shared with the hub's own orders).
export { bomWasteItems, wastageFor }

/**
 * Lines of the open requests the order no longer needs — its material changed from ours to the customer's, say — with
 * nothing sent on them: removed, so they are never sent and never asked twice (owner, 2 Jan 2027: LDCM-2627-MO0004's
 * request held its three materials as ours and as the customer's). Says how many went.
 */
async function dropStaleLines(tx: Prisma.TransactionClient, moId: string, target: JobWorkOutTarget, lines: OutLine[], orderId?: string) {
  const wanted = new Set(lines.filter((l) => needOf(l) > 0).map((l) => l.key))
  const orders = await tx.jobWorkOrder.findMany({
    where: { ...ordersOf(moId, target), ...(orderId ? { id: orderId } : {}), status: { in: [...APPROVED, 'DRAFT'] } },
    select: { lines: { select: { id: true, inputItemId: true, ownership: true, ownerCustomerId: true, plannedQty: true, _count: { select: { challanLines: { where: { challan: { status: { not: 'CANCELLED' } } } } } } } } },
  })
  const off = orders
    .flatMap((o) => o.lines)
    .filter((l) => !wanted.has(keyOf(l.inputItemId, l.ownership, l.ownerCustomerId)) && l._count.challanLines === 0 && Number(l.plannedQty) > 0.0005)
  await takeOffLines(tx, off.map((l) => l.id))
  return off.length
}

/**
 * A request's lines taken off: deleted, or — a line a cancelled challan still names, which keeps its order line for
 * good (2 Jan 2027: the edit failed with a foreign key error) — left asking nothing, which reads as taken off.
 */
async function takeOffLines(tx: Prisma.TransactionClient, ids: string[]) {
  if (!ids.length) return
  const named = new Set((await tx.jobWorkChallanLine.findMany({ where: { orderLineId: { in: ids } }, select: { orderLineId: true } })).map((l) => l.orderLineId))
  const gone = ids.filter((id) => !named.has(id))
  const kept = ids.filter((id) => named.has(id))
  if (gone.length) await tx.jobWorkOrderLine.deleteMany({ where: { id: { in: gone } } })
  if (kept.length) await tx.jobWorkOrderLine.updateMany({ where: { id: { in: kept } }, data: { plannedQty: 0, expectedOutputQty: 0 } })
}

/** A line asking nothing with nothing gone on it: taken off, though a cancelled challan keeps it (takeOffLines). */
const takenOff = (l: { plannedQty: unknown }, sent: number) => Number(l.plannedQty) <= 0.0005 && sent <= 0.0005

/** The Job Work Out request an MO's order is, with its target: refused when it is not this MO's or is closed. */
async function requestOf(db: Db, moId: string, orderId: string) {
  const order = await db.jobWorkOrder.findFirst({
    where: { id: orderId, moId, source: 'STORE', moScope: { not: null } },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      moScope: true,
      operationId: true,
      expectedBy: true,
      rate: true,
      rateBasis: true,
      createdById: true,
      workType: true,
      outputs: { orderBy: { lineNo: 'asc' }, select: { moLineId: true, sizeId: true, itemId: true, qty: true } },
      lines: { orderBy: { lineNo: 'asc' }, select: { id: true, lineNo: true, inputItemId: true, ownership: true, ownerCustomerId: true, plannedQty: true } },
    },
  })
  if (!order) throw new AppError('That Job Work Out request is not on this order.', 404, 'NOT_FOUND')
  if (!['DRAFT', ...APPROVED].includes(order.status)) throw new AppError(`${order.orderNumber} is ${order.status.toLowerCase()}: it cannot be changed.`, 409, 'NOT_OPEN')
  const { targets } = await jobWorkOutTargets(db, moId)
  const target = targets.find((t) => (order.moScope === 'COMPLETE' ? t.complete : !t.complete && t.operationId === order.operationId)) ?? null
  if (!target) throw new AppError(`Nothing of ${order.orderNumber}'s work is done outside on this order any more. Cancel it instead.`, 409, 'NOT_OUTSIDE')
  return { order, target }
}

/**
 * Lines of an MO's open requests it no longer needs and nothing has gone on (its material changed from ours to the
 * customer's, say): taken off when the MO is saved (owner, 2 Jan 2027: "3 rows are deleted but in Items & Quantities
 * all rows are there"). A request every line of which would go is left for someone to cancel; its page says so.
 */
export async function dropStaleRequestLinesOfMo(tx: Prisma.TransactionClient, moId: string) {
  const open = { moId, source: 'STORE' as const, moScope: { not: null }, status: { in: [...APPROVED, 'DRAFT'] as Array<'RELEASED' | 'IN_PROGRESS' | 'OPEN' | 'DRAFT'> } }
  if (!(await tx.jobWorkOrder.count({ where: open }))) return 0
  const { targets } = await jobWorkOutTargets(tx, moId)
  let gone = 0
  for (const t of new Map(targets.map((x) => [x.key, x])).values()) {
    const { lines } = await jobWorkOutPlan(tx, moId, t.key)
    const wanted = new Set(lines.filter((l) => needOf(l) > 0).map((l) => l.key))
    const orders = await tx.jobWorkOrder.findMany({
      where: { ...ordersOf(moId, t), status: { in: [...APPROVED, 'DRAFT'] } },
      select: { lines: { select: { id: true, inputItemId: true, ownership: true, ownerCustomerId: true, plannedQty: true, _count: { select: { challanLines: { where: { challan: { status: { not: 'CANCELLED' } } } } } } } } },
    })
    for (const o of orders) {
      const live = o.lines.filter((l) => Number(l.plannedQty) > 0.0005 || l._count.challanLines > 0)
      const off = live.filter((l) => !wanted.has(keyOf(l.inputItemId, l.ownership, l.ownerCustomerId)) && l._count.challanLines === 0)
      if (!off.length || off.length === live.length) continue
      await takeOffLines(tx, off.map((l) => l.id))
      gone += off.length
    }
  }
  return gone
}

/** A request's lines the MO no longer needs and nothing has gone on, by line: flagged on its page (none when it cannot be read). */
export async function staleRequestLines(db: Db, moId: string, orderId: string) {
  try {
    const { order } = await requestOf(db, moId, orderId)
    const view = await readJobWorkOutRequest(db, moId, orderId)
    const stale = new Set(view.lines.filter((l) => l.stale && !l.locked).map((l) => l.key))
    return order.lines.filter((l) => stale.has(keyOf(l.inputItemId, l.ownership, l.ownerCustomerId))).map((l) => l.id)
  } catch (e) {
    if (e instanceof AppError) return []
    throw e
  }
}

/** What has gone on one order, by material and owner (its challans, not cancelled). */
async function goneOn(db: Db, orderId: string) {
  const gone = new Map<string, number>()
  for (const l of await db.jobWorkChallanLine.findMany({ where: { challan: { orderId, status: { not: 'CANCELLED' } } }, select: { itemId: true, ownership: true, ownerCustomerId: true, qty: true } })) {
    const k = keyOf(l.itemId, l.ownership, l.ownerCustomerId)
    gone.set(k, round3((gone.get(k) ?? 0) + Number(l.qty)))
  }
  return gone
}

/**
 * A Job Work Out request as its Edit window reads it (owner, 2 Jan 2027: "allow users to edit the request until it is
 * actually sent"): each line with what it asks, what has gone, the most it may ask (what it asks plus what is still to
 * request), whether it can still change (nothing sent on it), and whether the order still needs it at all.
 */
export async function readJobWorkOutRequest(db: Db, moId: string, orderId: string) {
  const { order, target } = await requestOf(db, moId, orderId)
  const [{ lines }, gone, items] = await Promise.all([
    jobWorkOutPlan(db, moId, target.key),
    goneOn(db, order.id),
    db.item.findMany({ where: { id: { in: order.lines.map((l) => l.inputItemId) } }, select: { id: true, code: true, name: true, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } } } }),
  ])
  const owners = await db.customer.findMany({ where: { id: { in: order.lines.map((l) => l.ownerCustomerId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })
  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      // Changed here too (owner, 2 Jan 2027: one button, not Amend and Edit request).
      expectedBy: order.expectedBy,
      rate: order.rate == null ? null : Number(order.rate),
      rateBasis: order.rateBasis,
      createdById: order.createdById,
      workType: order.workType,
    },
    target: { key: target.key, process: target.process },
    /**
     * What must come back (Part A): the MO's pieces by colour and size, what this order asks of each, and what its
     * other job work orders for this work ask (so the MO's pieces are not asked twice). None on a fabric process.
     */
    pieces:
      order.workType === 'FABRIC_PROCESS'
        ? []
        : await (async () => {
            const [all, others] = await Promise.all([moPieces(db, moId), piecesAsked(db, moId, target, order.id)])
            return all.map((p) => ({
              ...p,
              asked: Number(order.outputs.find((o) => o.moLineId === p.moLineId && (o.sizeId ?? null) === (p.sizeId ?? null))?.qty ?? 0),
              others: others.get(pieceKey(p.moLineId, p.sizeId)) ?? 0,
            }))
          })(),
    lines: order.lines.filter((l) => !takenOff(l, gone.get(keyOf(l.inputItemId, l.ownership, l.ownerCustomerId)) ?? 0)).map((l) => {
      const key = keyOf(l.inputItemId, l.ownership, l.ownerCustomerId)
      const plan = lines.find((x) => x.key === key)
      const sent = gone.get(key) ?? 0
      const planned = Number(l.plannedQty)
      const it = items.find((i) => i.id === l.inputItemId)
      return {
        key,
        item: { id: l.inputItemId, code: it?.code ?? '', name: it?.name ?? '', unit: it?.uom?.symbol ?? '', places: it?.decimalPlaces ?? it?.uom?.decimalPlaces ?? 3 },
        ownership: l.ownership,
        owner: l.ownerCustomerId ? (owners.find((c) => c.id === l.ownerCustomerId)?.name ?? 'Customer') : null,
        planned,
        sent,
        /** What the BOM needs of it for the MO's pieces of this work (Part A point 10: compared with what is asked). */
        required: plan ? plan.required : null,
        max: round3(planned + (plan?.toRequest ?? 0)),
        locked: sent > 0.0005,
        stale: !plan || needOf(plan) <= 0,
      }
    }),
  }
}

/**
 * For the MO's Job work tab (owner, 2 Jan 2027: "Request Job Work Out stays active while items and qty remain"): per
 * outside process, how many materials still have something to request, and its open requests with whether each can
 * still be edited (a line nothing has gone on, or one the order no longer needs).
 */
export async function jobWorkOutRequestState(db: Db, moId: string) {
  const { targets } = await jobWorkOutTargets(db, moId)
  const out: Array<{ target: string; process: string; toRequest: number; requests: Array<{ id: string; orderNumber: string; status: string; editable: boolean; sentAny: boolean }> }> = []
  for (const t of new Map(targets.map((x) => [x.key, x])).values()) {
    const { lines } = await jobWorkOutPlan(db, moId, t.key)
    const wanted = new Set(lines.filter((l) => needOf(l) > 0).map((l) => l.key))
    const orders = await db.jobWorkOrder.findMany({
      where: { ...ordersOf(moId, t), status: { in: [...APPROVED, 'DRAFT'] } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, orderNumber: true, status: true, lines: { select: { inputItemId: true, ownership: true, ownerCustomerId: true, _count: { select: { challanLines: { where: { challan: { status: { not: 'CANCELLED' } } } } } } } } },
    })
    out.push({
      target: t.key,
      process: t.process,
      toRequest: lines.filter((l) => l.toRequest > 0.0005).length,
      requests: orders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        editable: o.lines.some((l) => l._count.challanLines === 0 || !wanted.has(keyOf(l.inputItemId, l.ownership, l.ownerCustomerId))),
        sentAny: o.lines.some((l) => l._count.challanLines > 0),
      })),
    })
  }
  return out
}

export const editJobWorkOutRequestSchema = z.object({
  /** Each line kept, at what it now asks; a line left out is taken off (only one nothing has gone on). */
  lines: z.array(z.object({ key: z.string().min(1), qty: z.number().min(0, 'A quantity cannot be less than nothing') })).max(200),
  /** What must come back, by colour and size (Part A): left out, as it is. */
  outputs: z.lazy(() => piecesIn).optional(),
  /** Its due back and rate, as Amend changes them (Amend's own rules for the rate): left out, kept. */
  expectedBy: z.coerce.date().optional().nullable(),
  rate: z.number({ invalid_type_error: 'The rate has to be a number' }).positive('A rate is more than zero').max(999_999, 'That rate looks like a typo').optional(),
  rateReason: z.string().trim().max(300).optional(),
  rateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the day the new rate starts').optional(),
})

/**
 * Edit a Job Work Out request until it is sent (owner, 2 Jan 2027): a line nothing has gone on is changed or taken off;
 * one something has gone on cannot go below what went; none asks more than it asks now plus what is still to request.
 * Lines the order no longer needs and nothing went on go. Saved on the same order number; adding a material is
 * Request Job Work Out, which tops this request up.
 */
export async function editJobWorkOutRequest(tx: Prisma.TransactionClient, moId: string, orderId: string, body: z.infer<typeof editJobWorkOutRequestSchema>) {
  await lockRowNoKey(tx, 'manufacturingOrder', moId)
  const { order, target } = await requestOf(tx, moId, orderId)
  const view = await readJobWorkOutRequest(tx, moId, orderId)
  const wanted = new Map(body.lines.map((l) => [l.key, round3(l.qty)]))
  // Every line checked first, then saved: a refusal changes nothing.
  const plan = view.lines.map((l) => {
    const row = order.lines.find((x) => keyOf(x.inputItemId, x.ownership, x.ownerCustomerId) === l.key)!
    // A line no longer needed comes off; one something went on stays as it is (its challans are cancelled to redo it).
    if (l.stale) return { row, l, qty: l.sent > 0.0005 ? l.planned : 0 }
    const qty = wanted.get(l.key) ?? 0
    if (qty < l.sent - 1e-6) {
      throw new AppError(`${l.item.name.trim()}: ${l.sent} ${l.item.unit} has gone already, so it cannot ask less than that. To redo it, cancel its challans first.`, 400, 'BELOW_SENT')
    }
    if (qty > l.max + 1e-6) throw new AppError(`${l.item.name.trim()}: it can ask at most ${l.max} ${l.item.unit} (what the order still needs).`, 400, 'MORE_THAN_OWED')
    return { row, l, qty }
  })
  if (!plan.some((p) => p.qty > 0.0005 || p.l.sent > 0.0005)) throw new AppError(`Nothing would be left on ${order.orderNumber}. Cancel it instead.`, 409, 'NOTHING_LEFT')
  for (const { row, l, qty } of plan) {
    if (qty <= 0.0005 && l.sent <= 0.0005) await takeOffLines(tx, [row.id])
    else if (Math.abs(qty - l.planned) > 0.0005) await tx.jobWorkOrderLine.update({ where: { id: row.id }, data: { plannedQty: qty, expectedOutputQty: qty } })
  }
  await dropStaleLines(tx, moId, target, (await jobWorkOutPlan(tx, moId, target.key)).lines, order.id)
  if (body.outputs && order.workType !== 'FABRIC_PROCESS') await setPieceOutputs(tx, order.id, moId, body.outputs)
  return { ...order, warning: await splitWarning(tx, moId, target) }
}

/**
 * Approve a Job Work Out request: Inventory's approve right. Whoever raised it may approve it too (owner, 2 Jan 2027:
 * "remove this rule, user can approve their own order"). Then it is released: goods can go out on it.
 */
export async function approveJobWorkOutRequest(tx: Prisma.TransactionClient, orderId: string, user: NonNullable<User>) {
  const o = await tx.jobWorkOrder.findUnique({ where: { id: orderId }, select: { orderNumber: true, moScope: true, createdById: true } })
  if (!o) throw new AppError('That job work order does not exist', 404, 'NOT_FOUND')
  if (o.moScope) {
    if (!userCan(user, 'inventory', 'approve')) throw new AppError(`Approving ${o.orderNumber} needs Inventory's approve right.`, 403, 'FORBIDDEN')
  } else if (!userCan(user, 'inventory', 'edit')) {
    // The hub's own order: released by whoever may change job work orders, as before.
    throw new AppError(`Releasing ${o.orderNumber} needs Inventory's edit right.`, 403, 'FORBIDDEN')
  }
  const released = await releaseOrder(tx, orderId, user.id)
  // The job worker is given the work: its Service Purchase Order goes out with it (Part 5) — the hub's own order's
  // too, now that every order is confirmed before its challan (Part A, 2 Jan 2027).
  await ensureServicePo(tx, orderId, user.id)
  await sendServicePo(tx, orderId)
  return loadOrder(tx, released.id)
}

/**
 * What an MO's outside process (or its complete outsource) can send to one job worker now (owner, 2 Jan 2027: Send
 * out from Inventory fills from the MO, option C). Per material: what is left on this job worker's open request
 * (`onRequest`, approved or waiting), of that what is approved, what nobody has asked for yet, and so what can go —
 * never what another job worker's request asks. Reads only.
 */
export async function moSendNeed(db: Db, moId: string, targetKey: string | null, jobWorkerId: string | null) {
  const { target, targets, lines, view } = await jobWorkOutPlan(db, moId, targetKey)
  if (!target) throw new AppError('Nothing of that order is done outside.', 409, 'NOT_OUTSIDE')
  const req = jobWorkerId ? await openRequest(db, moId, target, jobWorkerId) : null
  const left = new Map<string, number>()
  if (req) {
    const gone = await goneOn(db, req.id)
    for (const l of req.lines) {
      const k = keyOf(l.inputItemId, l.ownership, l.ownerCustomerId)
      left.set(k, round3((left.get(k) ?? 0) + Math.max(0, Number(l.plannedQty) - (gone.get(k) ?? 0))))
    }
  }
  const approved = !!req && (APPROVED as readonly string[]).includes(req.status)
  const shown = new Map((view?.lines ?? []).map((v) => [v.id, v]))
  return {
    target,
    targets,
    request: req ? { id: req.id, orderNumber: req.orderNumber, status: req.status } : null,
    lines: lines
      .filter((l) => l.owed > 0.0005)
      .map((l) => {
        const mine = round3(Math.min(l.owed, left.get(l.key) ?? 0))
        const v = shown.get(l.key)
        return {
          key: l.key,
          itemId: l.itemId,
          ownership: l.ownership,
          ownerCustomerId: l.ownerCustomerId,
          item: { code: v?.item.code ?? '', name: v?.item.name.trim() ?? '', unit: v?.item.uom.symbol ?? '', places: v?.item.decimalPlaces ?? v?.item.uom.decimalPlaces ?? 3 },
          owner: v?.ownerCustomer?.name ?? null,
          owed: l.owed,
          onRequest: mine,
          approved: approved ? mine : 0,
          toRequest: l.toRequest,
          canGo: round3(Math.min(l.owed, mine + l.toRequest)),
        }
      }),
  }
}

type ChallanIn = z.infer<typeof createJobWorkChallanSchema>

/**
 * A send from Inventory's Send out for an MO's outside process or complete outsource (owner, 2 Jan 2027, option C:
 * "No material can be dispatched without the required approval. All dispatches must update the same MO-wise material
 * balance"). It goes on the MO's request for that job worker, never a Quick order of its own: within what the
 * approved request still has to send, as it is; beyond it, only an Inventory approver — the request topped up and
 * approved with the challan, in their name, said on the order. A job worker other than the one the MO names (from its
 * BOM) needs confirming, and is written on the challan. Any other send is left as it is.
 */
export async function orderForMoSend(tx: Prisma.TransactionClient, data: ChallanIn, user: User) {
  const asIs = { data, approved: null as string | null }
  if (data.orderId || !data.moId) return asIs
  const { targets } = await jobWorkOutTargets(tx, data.moId)
  const target = targets.find((t) => t.complete || t.operationId === data.operationId)
  if (!target) return asIs
  if (!user) throw new AppError('Sign in again: the send is made in your name.', 401, 'NO_USER')
  await lockRowNoKey(tx, 'manufacturingOrder', data.moId)
  const mo = await moFor(tx, data.moId)
  const workerName = (await tx.supplier.findUnique({ where: { id: data.jobWorkerId }, select: { name: true } }))?.name ?? 'That job worker'
  let notes = data.notes ?? null
  if (target.jobWorker && target.jobWorker.id !== data.jobWorkerId) {
    if (!data.jobWorkerOverride) {
      throw new AppError(`${mo.moNumber} gives ${target.process} to ${target.jobWorker.name} (from its BOM). Send it to them, or confirm ${workerName}.`, 409, 'NOT_BOM_JOB_WORKER')
    }
    const said = `Job worker changed from ${target.jobWorker.name} (the MO's, from its BOM) to ${workerName} by ${user.name}.`
    notes = notes ? `${notes} · ${said}` : said
  }

  // Every line checked first: a refusal changes nothing.
  const need = await moSendNeed(tx, mo.id, target.key, data.jobWorkerId)
  const wanted = new Map<string, { itemId: string; qty: number }>()
  for (const l of data.lines) {
    const k = keyOf(l.itemId, l.ownership ?? 'OWNED', l.ownerCustomerId ?? null)
    wanted.set(k, { itemId: l.itemId, qty: round3((wanted.get(k)?.qty ?? 0) + l.qty) })
  }
  const asks: Array<{ key: string; qty: number }> = []
  const unapproved: string[] = []
  for (const [k, w] of wanted) {
    const row = need.lines.find((x) => x.key === k)
    if (!row) {
      const it = await tx.item.findUnique({ where: { id: w.itemId }, select: { name: true } })
      throw new AppError(`${it?.name.trim() ?? 'That item'} (for that owner) is not one of ${mo.moNumber}'s materials for ${target.process}, or has all gone. Take it off, or send it for another order.`, 400, 'NOT_MO_MATERIAL')
    }
    if (w.qty > row.canGo + 1e-6) {
      throw new AppError(
        `${row.item.name}: only ${row.canGo} ${row.item.unit} can go to ${workerName} for ${mo.moNumber}${row.owed > row.canGo + 1e-6 ? ` (the rest, ${round3(row.owed - row.canGo)}, is on another job worker's request)` : ''}, and ${w.qty} is sent.`,
        400,
        'MORE_THAN_LEFT',
      )
    }
    if (w.qty > row.approved + 1e-6) unapproved.push(`${row.item.name} ${round3(w.qty - row.approved)} ${row.item.unit}`)
    const ask = round3(w.qty - row.onRequest)
    if (ask > 0.0005) asks.push({ key: k, qty: ask })
  }
  if (unapproved.length && !userCan(user, 'inventory', 'approve')) {
    throw new AppError(`Not approved yet for ${workerName}: ${unapproved.join(', ')}. Press Request approval: the approver signs it off, then it can be sent.`, 403, 'NEEDS_APPROVAL')
  }
  let orderId = need.request?.id ?? null
  let approved: string | null = null
  if (unapproved.length) {
    if (asks.length) orderId = (await requestJobWorkOut(tx, mo.id, { target: target.key, jobWorkerId: data.jobWorkerId, lines: asks, notes }, user)).id
    const o = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId! }, select: { id: true, orderNumber: true, status: true, notes: true } })
    // The approver's own send (owner, 2 Jan 2027: "Users with Inventory approval rights can approve and send directly").
    if (o.status === 'DRAFT') {
      await releaseOrder(tx, o.id, user.id)
      await ensureServicePo(tx, o.id, user.id)
      await sendServicePo(tx, o.id)
    }
    const said = `Approved on Send out by ${user.name} (${new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}): ${unapproved.join(', ')}.`
    await tx.jobWorkOrder.update({ where: { id: o.id }, data: { notes: o.notes ? `${o.notes}\n${said}` : said } })
    approved = o.orderNumber
  }
  if (!orderId) throw new AppError(`Nothing is approved to send for ${target.process} of ${mo.moNumber} to ${workerName}.`, 409, 'NOT_REQUESTED')
  return { data: { ...data, orderId, operationId: null, soId: null, notes }, approved }
}

/**
 * Confirm: every sticker through the rules again, typed quantities of an item with stickers taken from its oldest
 * stickers first (as the issue does), then the order's job work order and one existing Job Work Out challan per store
 * it leaves from. Inside the caller's transaction: one refusal leaves nothing sent.
 */
export async function sendJobWorkOut(tx: Prisma.TransactionClient, moId: string, body: SendJobWorkOut, user: NonNullable<User>) {
  // Two sends of one order at once (two people, two tabs): the second waits here, then reads what the first sent.
  await lockRowNoKey(tx, 'manufacturingOrder', moId)
  const mo = await moFor(tx, moId)
  if (mo.status === 'DRAFT') throw new AppError(`Release ${mo.moNumber} before sending anything out for it.`, 409, 'NOT_RELEASED')
  if (mo.status === 'CLOSED' || mo.status === 'COMPLETED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}, so nothing more goes out for it.`, 409, 'NOT_OPEN')
  await assertNotCancelling(tx, mo.soId, 'nothing more goes out for it')
  const { target, lines, view } = await jobWorkOutPlan(tx, moId, body.target)
  if (!target || !view) throw new AppError(`Nothing of ${mo.moNumber} is done outside.`, 409, 'NOT_OUTSIDE')
  if (!body.stickers.length && !body.lines.length) throw new AppError('Pick what goes out: scan its stickers or type its quantity.', 400, 'NOTHING_TO_SEND')
  const lineOf = new Map(lines.map((l) => [l.key, l]))
  const names = new Map(view.lines.map((l) => [l.id, l.item.name.trim()]))
  const bySticker = new Set(view.data.stickers.bySticker)
  const byQuantity = new Set(view.data.stickers.byQuantity)
  for (const x of [...body.stickers.map((s) => s.lineId), ...body.lines.map((l) => l.lineId)]) {
    if (!lineOf.has(x)) throw new AppError(`One of those materials is no longer sent for ${target.process}. Close the window and open it again.`, 409, 'NOT_ON_CHALLAN')
  }
  const ids = body.stickers.map((s) => s.packageId)
  const twice = ids.find((id, i) => ids.indexOf(id) !== i)
  if (twice) throw new AppError('The same sticker is on the list twice. Take one off.', 400, 'SAME_STICKER_TWICE')
  for (const t of body.lines) {
    if (bySticker.has(t.lineId)) throw new AppError(`${names.get(t.lineId)} goes by its stickers: scan or pick them.`, 400, 'SCAN_STICKERS')
  }
  // Added without scanning: an emergency only, and always with a reason, whatever the item (31 Dec 2026, the owner).
  // Asked after the request and the quantities are checked, so those, which no reason mends, are said first.
  let noWhy: string | null = null
  for (const s of body.stickers) {
    if (s.unscanned && !(s.unscannedReason ?? '').trim()) noWhy ??= `${names.get(s.lineId)}: pick why a sticker is added without scanning.`
  }

  // What goes, store by store and material by material: its stickers, and what goes with no sticker.
  // Each sticker with how it went (scanned, or by hand and why) and the reason for what went with none (1 Jan 2027),
  // for the challan to print.
  type Going = {
    rolls: Array<{ packageId: string; qty: number; scanned: boolean; manualReason: string | null }>
    loose: number
    reasons: string[]
    unscanned: string[]
    looseWhy: string[]
  }
  const byStore = new Map<string, Map<string, Going>>()
  const goingOf = (storeId: string, lineId: string) => {
    const store = byStore.get(storeId) ?? new Map<string, Going>()
    byStore.set(storeId, store)
    const g = store.get(lineId) ?? { rolls: [], loose: 0, reasons: [], unscanned: [], looseWhy: [] }
    store.set(lineId, g)
    return g
  }
  const total = new Map<string, number>()
  const add = (lineId: string, qty: number) => total.set(lineId, round3((total.get(lineId) ?? 0) + qty))
  for (const s of body.stickers) {
    const l = lineOf.get(s.lineId)!
    const pkg = await lockPackage(tx, s.packageId)
    await assertSends(tx, pkg, { itemId: l.itemId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId, qty: s.qty }, {
      moNumber: mo.moNumber,
      moBrandId: mo.brandId,
      user,
      fifoReason: s.fifoReason,
      exclude: ids.filter((id) => id !== s.packageId),
    })
    const g = goingOf(pkg.warehouseId, s.lineId)
    g.rolls.push({ packageId: pkg.id, qty: s.qty, scanned: !s.unscanned, manualReason: s.unscanned ? s.unscannedReason?.trim() || null : null })
    if (s.fifoReason?.trim()) g.reasons.push(s.fifoReason.trim())
    if (s.unscanned) g.unscanned.push(`${pkg.code}${s.unscannedReason?.trim() ? ` (${s.unscannedReason.trim()})` : ''}`)
    add(s.lineId, s.qty)
  }
  // Typed: stock with no sticker only (31 Dec 2026, the owner: "no material should be issued without valid scanning or
  // authorised manual issue with a selected reason"). Stickers are selected with Send now and scanned, never taken by a
  // typed quantity; an item kept on stickers goes with none only with a reason, kept on the challan's note.
  for (const t of body.lines) {
    const left = round3(t.issueQty)
    if (byQuantity.has(t.lineId)) {
      const why = t.unscannedReason?.trim()
      if (!why) noWhy ??= `${names.get(t.lineId)} has no sticker on this stock: make its stickers and scan them, or pick why it goes without one.`
      const unit = view.lines.find((x) => x.id === t.lineId)?.item.uom.symbol ?? ''
      goingOf(t.warehouseId, t.lineId).unscanned.push(`${left} ${unit} ${names.get(t.lineId)} with no sticker (${why})`.replace(/\s+/g, ' '))
      if (why) goingOf(t.warehouseId, t.lineId).looseWhy.push(why)
    }
    if (left > 0.0005) goingOf(t.warehouseId, t.lineId).loose = round3(goingOf(t.warehouseId, t.lineId).loose + left)
    add(t.lineId, t.issueQty)
  }
  for (const [lineId, qty] of total) {
    const l = lineOf.get(lineId)!
    if (qty > l.owed + 1e-6) {
      throw new AppError(
        l.owed > 0 ? `${names.get(lineId)}: only ${l.owed} is still to send for ${mo.moNumber}, and this sends ${qty}.` : `${names.get(lineId)} has already gone in full for ${mo.moNumber}.`,
        409,
        'MORE_THAN_NEEDED',
      )
    }
    // No further than the approved request: a material not picked, or more than was asked, is asked for first.
    if (qty > l.sendable + 1e-6) {
      throw new AppError(
        l.sendable > 0
          ? `${names.get(lineId)}: the approved request lets only ${l.sendable} more go, and this sends ${qty}. Ask for the rest with Request Job Work Out on the order's Job work tab.`
          : `${names.get(lineId)} is not on the approved request. Ask for it with Request Job Work Out on the order's Job work tab, and have it approved.`,
        409,
        'MORE_THAN_REQUESTED',
      )
    }
  }

  // What goes with no sticker comes from the stock there that has none: stickers and stock move together.
  for (const [storeId, going] of byStore) {
    for (const [lineId, g] of going) {
      if (g.loose <= 0.0005) continue
      const l = lineOf.get(lineId)!
      const pos = await positionOf(tx, { itemId: l.itemId, warehouseId: storeId, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId })
      if (!pos.packages) continue
      const store = (await tx.warehouse.findUnique({ where: { id: storeId }, select: { name: true } }))?.name ?? 'that store'
      const unit = view.lines.find((x) => x.id === lineId)?.item.uom.symbol ?? ''
      if (l.ownership === 'CUSTOMER_OWNED' && g.rolls.length) {
        throw new AppError(`${names.get(lineId)} is the customer's: it goes roll by roll, and its stickers in ${store} cover only ${round3(g.rolls.reduce((t, r) => t + r.qty, 0))} ${unit}. Make stickers for the rest first, or send less.`, 409, 'NOT_ENOUGH_STICKERS')
      }
      if (g.loose > pos.loose + 0.0005) {
        throw new AppError(
          `${names.get(lineId)}: only ${Math.max(0, pos.loose)} ${unit} of it in ${store} has no sticker; the rest is on its stickers. Select them with Send now and scan them, or send less.`,
          409,
          'NOT_ENOUGH_LOOSE',
        )
      }
    }
  }

  const orderId = await approvedOrderFor(tx, mo, target, body.jobWorkerId)
  if (noWhy) throw new AppError(noWhy, 400, 'NO_SCAN_REASON')
  const eWayOf = (storeId: string) => body.eWayBills.find((w) => w.warehouseId === storeId)
  const challans = []
  for (const [fromWarehouseId, going] of byStore) {
    // One line an item (the challan's rule): its stickers, and with them what goes from the stock with none.
    const challanLines = [...going.entries()].map(([lineId, g]) => {
      const l = lineOf.get(lineId)!
      const typed = body.values.find((v) => v.lineId === lineId)?.unitValue
      return {
        itemId: l.itemId,
        qty: round3(g.rolls.reduce((t, r) => t + r.qty, 0) + g.loose),
        ownership: l.ownership,
        ownerCustomerId: l.ownerCustomerId,
        ...(typed != null ? { declaredUnitValue: typed } : {}),
        rolls: g.rolls.length ? g.rolls : undefined,
        manualReason: [...new Set(g.looseWhy)].join('; ').slice(0, 200) || null,
        loose: g.loose,
      }
    })
    const reasons = [...new Set([...going.values()].flatMap((g) => g.reasons))]
    // Sent without scanning, and why: kept on the challan's note, as the issue keeps it on the sticker's move.
    const unscanned = [...going.values()].flatMap((g) => g.unscanned)
    const note = [body.notes?.trim(), unscanned.length ? `Sent without scanning: ${unscanned.join(', ')}` : null].filter(Boolean).join(' · ').slice(0, 1000) || null
    // The challan's form asks its rolls to add up to the line; here a line may carry stock with no sticker beside them.
    const parsed = createJobWorkChallanSchema.parse({
      jobWorkerId: body.jobWorkerId,
      orderId,
      fromWarehouseId,
      moId: mo.id,
      soId: mo.soId,
      fifoReason: reasons.join('; ').slice(0, 200) || null,
      challanDate: body.challanDate,
      expectedBackOn: body.expectedBackOn ?? null,
      vehicleNo: body.vehicleNo ?? null,
      transporter: body.transporter ?? null,
      lrNumber: body.lrNumber ?? null,
      lrDate: body.lrDate ?? null,
      eWayBillNo: eWayOf(fromWarehouseId)?.eWayBillNo || body.eWayBillNo || null,
      eWayBillDate: eWayOf(fromWarehouseId)?.eWayBillDate ?? body.eWayBillDate ?? null,
      notes: note,
      lines: challanLines.map(({ loose, ...x }) => (loose > 0.0005 ? { ...x, rolls: undefined } : x)),
    })
    const data = { ...parsed, lines: parsed.lines.map((x, i) => ({ ...x, rolls: challanLines[i].rolls })) }
    challans.push(await createJobWorkChallan(tx, data, user.id, user))
  }
  const order = await tx.jobWorkOrder.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, orderNumber: true, vendor: { select: { name: true } } } })
  return {
    id: order.id,
    order,
    target: { key: target.key, process: target.process },
    challans: challans.map((c) => ({ id: c.id, challanNumber: c.challanNumber, status: c.status, from: c.fromWarehouse?.name ?? null, lines: c.lines.length })),
  }
}

/** Stands in for an e-way bill number not typed yet, in the preview only: the check below says whether one is needed. */
const NOT_TYPED_YET = '000000000000'

/**
 * Check challan (the window's second step): the send itself, run and rolled back, so the person sees exactly what
 * the challans will carry — store by store, each line's stickers and value, whether a manager approves it first, and
 * whether its e-way bill is needed — before anything leaves. Nothing is saved; no number is taken.
 */
export async function previewJobWorkOut(moId: string, body: SendJobWorkOut, user: NonNullable<User>, on?: Prisma.TransactionClient) {
  return rolledBack(on, async (tx) => {
    const mo = await moFor(tx, moId)
    const { target } = await jobWorkOutPlan(tx, moId, body.target)
    const before = target ? await tx.jobWorkOrder.findFirst({ where: { ...ordersOf(moId, target), vendorId: body.jobWorkerId, status: { in: [...APPROVED] } }, select: { orderNumber: true } }) : null
    const typed = new Set(body.eWayBills.filter((w) => cleanEWayNo(w.eWayBillNo)).map((w) => w.warehouseId))
    const sent = await sendJobWorkOut(tx, moId, { ...body, eWayBillNo: cleanEWayNo(body.eWayBillNo) || NOT_TYPED_YET }, user)
    const challans = []
    for (const c of sent.challans) {
      const ch = await tx.jobWorkChallan.findUniqueOrThrow({
        where: { id: c.id },
        select: {
          status: true,
          fromWarehouseId: true,
          toWarehouseId: true,
          eWayBillNo: true,
          fromWarehouse: { select: { name: true } },
          toWarehouse: { select: { name: true } },
          lines: { select: { qty: true, declaredUnitValue: true, ownership: true, itemId: true, item: { select: { code: true, name: true, uom: { select: { symbol: true } } } }, _count: { select: { rolls: true } } } },
        },
      })
      const value = Math.round(ch.lines.reduce((t, l) => t + Number(l.qty) * Number(l.declaredUnitValue ?? 0), 0) * 100) / 100
      const eWay = await eWayFor(tx, { jobWorkerId: body.jobWorkerId, toWarehouseId: ch.toWarehouseId, value, itemIds: ch.lines.map((l) => l.itemId) })
      challans.push({
        warehouseId: ch.fromWarehouseId,
        from: ch.fromWarehouse.name,
        to: ch.toWarehouse.name,
        waitsForApproval: ch.status === 'PENDING_APPROVAL',
        value,
        eWay: { ...eWay, typed: typed.has(ch.fromWarehouseId) || !!cleanEWayNo(body.eWayBillNo) },
        lines: ch.lines.map((l) => ({ code: l.item.code, item: l.item.name.trim(), qty: Number(l.qty), unit: l.item.uom?.symbol ?? '', stickers: l._count.rolls, theirs: l.ownership === 'CUSTOMER_OWNED' })),
      })
    }
    return { moNumber: mo.moNumber, process: target?.process ?? '', jobWorker: sent.order.vendor.name, order: before ? { number: before.orderNumber, isNew: false } : { number: null, isNew: true }, challans }
  })
}

// ── One QR for all: the send list for the store phone ────────────────────────

/*
 * One QR for all on a Job Work Out (31 Dec 2026, the owner: "Generate one combined QR. Scanning it should process all
 * selected stickers together, just like scanning each sticker individually"). The desk keeps its checked send — the
 * process, the job worker, each sticker and typed quantity, and the dispatch — as a list on the server, the
 * requisition's own issue list; the QR carries only its id. On the phone each box is checked (scanned, or ticked by
 * hand with a reason) and Send is pressed: the send runs then, with every rule above, and the list sends once.
 * Whether the desk scanned a sticker is not kept: the phone checks each box itself.
 */
interface SendListBody {
  kind: 'JOB_WORK_OUT'
  target: string
  jobWorkerId: string
  stickers: Array<{ packageId: string; lineId: string; qty: number; fifoReason: string | null }>
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number; unscannedReason: string | null }>
  /** Values typed at the desk for materials with none known: the phone sends them as the desk typed them. */
  values?: Array<{ lineId: string; unitValue: number }>
  dispatch: Pick<SendJobWorkOut, 'challanDate' | 'expectedBackOn' | 'vehicleNo' | 'transporter' | 'lrNumber' | 'lrDate' | 'eWayBillNo' | 'eWayBillDate' | 'eWayBills' | 'notes'>
}

/** The desk's send, checked in full (run and rolled back), kept for the phone. A send the phone could not make is refused here. */
export async function saveSendList(moId: string, body: SendJobWorkOut, user: NonNullable<User>) {
  const checked = await previewJobWorkOut(moId, body, user)
  const kept: SendListBody = {
    kind: 'JOB_WORK_OUT',
    target: body.target,
    jobWorkerId: body.jobWorkerId,
    stickers: body.stickers.map((s) => ({ packageId: s.packageId, lineId: s.lineId, qty: s.qty, fifoReason: s.fifoReason ?? null })),
    lines: body.lines.map((l) => ({ lineId: l.lineId, warehouseId: l.warehouseId, issueQty: l.issueQty, unscannedReason: l.unscannedReason ?? null })),
    values: body.values,
    dispatch: {
      challanDate: body.challanDate,
      expectedBackOn: body.expectedBackOn ?? null,
      vehicleNo: body.vehicleNo ?? null,
      transporter: body.transporter ?? null,
      lrNumber: body.lrNumber ?? null,
      lrDate: body.lrDate ?? null,
      eWayBillNo: body.eWayBillNo ?? null,
      eWayBillDate: body.eWayBillDate ?? null,
      eWayBills: body.eWayBills,
      notes: body.notes ?? null,
    },
  }
  const list = await prisma.issuePickList.create({ data: { moId, body: kept as unknown as Prisma.InputJsonValue, createdById: user.id }, select: { id: true } })
  // What each sticker's label carries, so the desk can show it on the screen exactly as printed.
  const [labels, company] = await Promise.all([
    prisma.stockPackage.findMany({ where: { id: { in: kept.stickers.map((s) => s.packageId) } }, select: { id: true, code: true, printedLinkAddress: true, printCount: true } }),
    prisma.company.findFirst({ select: { stickerLinkAddress: true } }),
  ])
  const qr = Object.fromEntries(labels.map((p) => [p.id, printedQr(p, company?.stickerLinkAddress)]))
  return { id: list.id, ref: listRef(list.id), moNumber: checked.moNumber, stickers: kept.stickers.length, lines: kept.lines.length, qr }
}

/** What the phone's Send of a list did: its job work order and challans, once sent. */
type SendListResult = { order: { id: string; orderNumber: string; vendor: { name: string } }; challans: Array<{ id: string; challanNumber: string; status: string; from: string | null; lines: number }> }

/** Whether the phone has sent the list yet, for the desk's QR window to watch. */
export async function sendListState(db: Db, moId: string, id: string) {
  const list = await db.issuePickList.findFirst({ where: { id, moId }, select: { issuedAt: true, result: true } })
  if (!list) throw new AppError('This send list was not found. Make a new QR on the desk.', 404, 'NOT_FOUND')
  return { issuedAt: list.issuedAt, result: (list.result as SendListResult | null) ?? null }
}

/** The list as the phone reads it: each sticker with its code, rack and store; each material's name; the dispatch. */
export async function readSendList(db: Db, moId: string, id: string) {
  const list = await db.issuePickList.findFirst({ where: { id, moId } })
  if (!list) throw new AppError('This send list was not found. Scan the QR on the desk again.', 404, 'NOT_FOUND')
  const body = list.body as unknown as SendListBody
  const lineIds = [...new Set([...body.stickers.map((s) => s.lineId), ...body.lines.map((l) => l.lineId)])]
  const [mo, packs, people, worker, items, stores] = await Promise.all([
    db.manufacturingOrder.findUnique({ where: { id: moId }, select: { moNumber: true, so: { select: { customer: { select: { name: true } } } } } }),
    db.stockPackage.findMany({ where: { id: { in: body.stickers.map((s) => s.packageId) } }, select: { id: true, code: true, rack: true, warehouse: { select: { name: true } } } }),
    db.user.findMany({ where: { id: { in: [list.createdById, list.issuedById].filter((x): x is string => !!x) } }, select: { id: true, name: true } }),
    db.supplier.findUnique({ where: { id: body.jobWorkerId }, select: { id: true, name: true } }),
    db.item.findMany({ where: { id: { in: lineIds.map((k) => k.split('|')[0]) } }, select: { id: true, code: true, name: true, uom: { select: { symbol: true } } } }),
    db.warehouse.findMany({ where: { id: { in: body.lines.map((l) => l.warehouseId) } }, select: { id: true, name: true } }),
  ])
  // Which materials go by quantity (checked in one tap) and the process's name, read as the phone opens the list.
  const plan = list.issuedAt ? null : await jobWorkOutPlan(db, moId, body.target).catch(() => null)
  const who = new Map(people.map((u) => [u.id, u.name]))
  const pack = new Map(packs.map((p) => [p.id, p]))
  const item = new Map(items.map((i) => [i.id, i]))
  const store = new Map(stores.map((w) => [w.id, w.name]))
  return {
    id: list.id,
    ref: listRef(list.id),
    moId,
    moNumber: mo?.moNumber ?? '',
    customer: mo?.so?.customer.name ?? null,
    process: plan?.target?.process ?? null,
    target: body.target,
    jobWorker: worker ?? { id: body.jobWorkerId, name: '' },
    createdAt: list.createdAt,
    createdBy: who.get(list.createdById) ?? null,
    issuedAt: list.issuedAt,
    issuedBy: list.issuedById ? (who.get(list.issuedById) ?? null) : null,
    result: (list.result as SendListResult | null) ?? null,
    stickers: body.stickers.map((s) => ({ ...s, code: pack.get(s.packageId)?.code ?? '', rack: pack.get(s.packageId)?.rack ?? null, store: pack.get(s.packageId)?.warehouse.name ?? null })),
    lines: body.lines.map((l) => ({ ...l, store: store.get(l.warehouseId) ?? null })),
    items: Object.fromEntries(
      lineIds.map((k) => {
        const it = item.get(k.split('|')[0])
        return [k, { code: it?.code ?? '', name: it?.name.trim() ?? '', unit: it?.uom?.symbol ?? '', theirs: k.split('|')[1] === 'CUSTOMER_OWNED' }]
      }),
    ),
    byQuantity: plan?.view?.data.stickers.byQuantity ?? [],
    dispatch: body.dispatch,
  }
}

const stickerSig = (xs: Array<{ packageId: string; lineId: string; qty: number }>) => xs.map((s) => `${s.packageId}:${s.lineId}:${round3(s.qty)}`).sort().join(',')
const lineSig = (xs: Array<{ lineId: string; warehouseId: string; issueQty: number }>) => xs.map((l) => `${l.lineId}:${l.warehouseId}:${round3(l.issueQty)}`).sort().join(',')

/**
 * The phone's Send of a list: sent once, and only the desk's list — the same stickers and quantities, to the same job
 * worker. Inside the send's own transaction, so a refused send leaves the list open to send again.
 */
export async function claimSendList(tx: Prisma.TransactionClient, moId: string, id: string, sent: SendJobWorkOut) {
  await tx.$queryRaw`SELECT id FROM ld_erp.issue_pick_lists WHERE id = ${id} FOR UPDATE`
  const list = await tx.issuePickList.findUnique({ where: { id }, select: { moId: true, issuedAt: true, body: true } })
  if (!list || list.moId !== moId) throw new AppError('This send list was not found. Scan the QR on the desk again.', 404, 'NOT_FOUND')
  if (list.issuedAt) {
    const when = list.issuedAt.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
    throw new AppError(`This list was already sent, on ${when}. Nothing more went out.`, 409, 'LIST_ISSUED')
  }
  const kept = list.body as unknown as SendListBody
  if (kept.target !== sent.target || kept.jobWorkerId !== sent.jobWorkerId || stickerSig(kept.stickers) !== stickerSig(sent.stickers) || lineSig(kept.lines) !== lineSig(sent.lines)) {
    throw new AppError("That is not the desk's list as it was made. Scan the QR on the desk again.", 409, 'LIST_CHANGED')
  }
  await tx.issuePickList.update({ where: { id }, data: { issuedAt: new Date() } })
  return { values: kept.values ?? [] }
}

/** What the phone's Send made, kept on the list with who pressed it: the desk's window reads it to show the challans. */
export async function recordSendList(tx: Prisma.TransactionClient, id: string, userId: string, sent: Awaited<ReturnType<typeof sendJobWorkOut>>) {
  const result: SendListResult = { order: { id: sent.order.id, orderNumber: sent.order.orderNumber, vendor: { name: sent.order.vendor.name } }, challans: sent.challans }
  await tx.issuePickList.update({ where: { id }, data: { issuedById: userId, result: result as unknown as Prisma.InputJsonValue } })
}
