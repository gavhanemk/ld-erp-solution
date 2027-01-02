import { Router } from 'express'
import { nextBrandDocumentNumber, peekBrandDocumentNumber, rebrandDraftMos } from '../lib/brandNumber'
import type { MOStatus, Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { assertOneBrand } from '../lib/brandRules'
import { isAdmin, maySeeCosts, requireAnyPermission, requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { moCostSheet } from '../services/moCostSheet.service'
import { assertNotSavedAlready, createOnce, onceFor, requestIdOf } from '../lib/onceFor'
import { dryRun } from '../lib/dryRun'
import { lockRowNoKey } from '../lib/lockRow'
import { PREVIEW_NUMBER } from '@ld-erp/shared'
import { approveExtra, listExtras, raiseExtra, rejectExtra, withdrawExtra } from '../services/materialExtra.service'
import { writeAuditLog } from '../lib/audit'
import { nextDocumentNumber } from '../lib/docNumber'
import { assertStylesInProduction } from '../lib/styleStage'
import { ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { createRequisitionSchema } from '../schemas/inventory.schemas'
import { createRequisition } from './inventory.routes'
import { ensureJobCards, jobCardSchema, updateJobCard } from '../services/jobCard.service'
import { outsideBrand } from '../lib/outsideBrand'
import { attachLateBoms, findBom, findDraftBom, materialPlan, MO_STAGES, moStages, orderForPlanning, PLANNABLE_ORDER_STATUSES, stageWhere, standardUseByColour, workStarted, type MoStage } from '../services/manufacturing.service'
import { garmentTemplate } from '../services/openingStock.service'
import { breakupOf, cancelCutting, createCutting, cuttingPrep, cuttingSchema, cutterIssueDetailsSchema, piecesBeingSaved, stillWithCutter, updateCutterIssue } from '../services/cutting.service'
import { applyRouting, routingProblem, stylesOfMo } from '../services/route.service'
import { applyMakePlan, assertHowMadeOpen, assertJobWorkers, bomJobWorkPlan, howMadeBlock, moJobWorkPlan, readAgainstRoute, setOutsideProcesses } from '../services/moHowMade.service'
import { moJobWork } from '../services/moJobWork.service'
import {
  checkSendSticker,
  checkSendStickerSchema,
  checkSendStickersInOrder,
  checkSendStickersSchema,
  claimSendList,
  jobWorkOutPlan,
  jobWorkOutSent,
  jobWorkOutRequestState,
  moSendNeed,
  piecesOnOrders,
  workTypeFor,
  dropStaleRequestLinesOfMo,
  type JobWorkOutTarget,
  readJobWorkOutRequest,
  editJobWorkOutRequest,
  editJobWorkOutRequestSchema,
  outsideKey,
  outsideMaterials,
  outsideSent,
  previewJobWorkOut,
  readSendList,
  recordSendList,
  requestJobWorkOut,
  requestJobWorkOutSchema,
  saveSendList,
  sendJobWorkOut,
  sendJobWorkOutSchema,
  sendListState,
  sentKey,
} from '../services/moJobWorkOut.service'
import { amendOrder } from '../services/jobWork/order.service'
import { rerateOrder } from '../services/jobWork/settle.service'
import { bomLabourPerPiece, routeForBom, routeForMo, routeForStyles, type RoutePreview } from '../services/moRoutePreview.service'
import { garmentsBackPlan, inspectGarments, inspectGarmentsSchema, receiveGarments, receiveGarmentsSchema } from '../services/moGarmentsBack.service'
import { lossReasonsFor } from '../services/jobWork/lossReasons'
import { orderSettleView, settleOrder, settleSchema } from '../services/jobWork/moSettle.service'
import { moCustomerMaterial } from '../services/jobWork/moCustomerMaterial.service'
import floorRoutes from './productionFloor.routes'
import washLotRoutes from './washLots.routes'
import paperCardRoutes from './paperCards.routes'
import layGroupRoutes from './layGroups.routes'
import { assertNotCancelling } from '../services/orderCancel.service'
import { moChanges, moHistory, orderJourney } from '../services/moHistory.service'
import { laySchema, previewLay, saveLay, undoLay } from '../services/sticker/lay.service'
import { assertNoRollsOnFloor } from '../services/sticker/custody.service'
import { assertNoMaterialPending } from '../services/materialReady.service'
import { changeMaterialProcess, changeProcessSchema, processChangePreview } from '../services/materialProcess.service'
import { markNotNeeded, notNeededSchema, undoNotNeeded } from '../services/materialNotNeeded.service'
import { guessProcess, processesForMo, type ProcessOption } from '../services/processGuess.service'
import { binMo, binnedMos, deleteMoForGood, restoreMo, undoCancelMo } from '../services/moBin.service'
import { applyTagRule, ownBrandOrder } from '../services/garment.service'
import { bomFiguresFor, COLOUR_FIGURES } from '../lib/bomColours'

/**
 * Manufacturing orders: what the factory is to make — for a sales order, or,
 * direct, for stock or samples (style, colour and sizes picked on the form,
 * linked to a sales order later if one comes for them).
 *
 * Raised from a confirmed order — its lines, by style, colour and size, with
 * what is still to plan filled in — as a draft, then released to the floor.
 * Releasing puts the sales order In production. Each line carries the
 * approved BOM it will be made to, and the material plan multiplies that out:
 * every material the order needs, against what is in the stores and what has
 * already been asked for. One press raises the requisitions, one per
 * department the BOM gives the materials to, into the store's ordinary
 * approve-issue-or-buy flow.
 *
 * Packed pieces are the finished goods booked in against the order (see
 * finishedGoods.routes), never typed. A manufacturing order is closed with a
 * reason, never deleted.
 */

const router = Router()
const MODULE = 'production'

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** A yyyy-mm-dd query value as a date, refusing anything else. */
function dateParam(v: unknown, name: string): Date | undefined {
  const s = text(v)
  if (!s) return undefined
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) throw new AppError(`'${name}' is not a date`, 400, 'BAD_DATE')
  return d
}

/** Midnight today on the server's clock: a finish date is stored as a date, not a moment. */
function startOfToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

function addDays(d: Date, days: number): Date {
  const out = new Date(d)
  out.setDate(out.getDate() + days)
  return out
}

const MO_STATUSES: MOStatus[] = ['DRAFT', 'RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING', 'COMPLETED', 'CLOSED']
/** Released and not finished: work the floor has in hand. */
export const LIVE: MOStatus[] = ['RELEASED', 'CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING']

const pieces = z.number().int('Pieces are whole numbers').min(0, 'Pieces cannot be less than nothing').max(1_000_000)

const moLineSchema = z.object({
  /** The sales order line it makes; left out on a direct order. */
  soLineId: z.string().min(1).optional(),
  /** A direct order's line: the style and colour it makes. */
  styleId: z.string().min(1).optional(),
  color: z.string().trim().max(60).optional().nullable(),
  sizes: z.array(z.object({ sizeId: z.string().min(1), qty: pieces })).optional(),
  qty: pieces.optional(),
})

/** What a direct order is made for: stock, samples, or a customer whose order is not raised (yet). */
const directPurpose = z.enum(['STOCK', 'SAMPLE', 'CUSTOMER'])
/** Whose material (31 Dec 2026, the owner): the customer's, ours, or mixed. */
const materialSourceIn = z.enum(['CUSTOMER', 'OURS', 'MIXED']).optional().nullable()

const moFields = {
  plannedStartDate: z.coerce.date().optional().nullable(),
  plannedEndDate: z.coerce.date().optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  /** The routing whose steps the order takes. Needed before it is released. */
  routingId: z.string().optional().nullable(),
  /** A customer's brand the garments are made under (Masters → Outside Brands); none clears it, left out keeps it. */
  outsideBrandId: z.string().min(1).optional().nullable(),
  /**
   * How it's made (job work design Part 2, 30 Dec 2026): our factory, some processes outside, or a complete
   * outsource. Left out keeps what the order has (an order made before it has none: read from its stages).
   */
  makeMode: z.enum(['IN_HOUSE', 'SOME_OUTSIDE', 'COMPLETE_OUTSOURCE']).optional(),
  /** Complete outsource: the job worker it goes to, and the ₹ per piece agreed for the whole garment. */
  outsourceJobWorkerId: z.string().min(1).optional().nullable(),
  outsourceRate: z.number().min(0).max(100_000).optional().nullable(),
  /**
   * Some processes outside (31 Dec 2026): the processes this order sends out, each with its job worker and ₹ per
   * piece, filled from the BOM. Left out keeps what the order has; a rate left out keeps the order's or the BOM's.
   */
  outsideProcesses: z
    .array(
      z.object({
        operationId: z.string().min(1),
        jobWorkerId: z.string().min(1).optional().nullable(),
        rate: z.number().min(0).max(100_000).optional().nullable(),
      }),
    )
    .max(60)
    .optional(),
  lines: z.array(moLineSchema).min(1, 'Put at least one line on it'),
}

/**
 * How it's made, as it is written on the order; nothing when it was left out. The job worker is checked only when
 * newly picked, so an order whose job worker was since switched off still saves its other changes. The rate left
 * out (the form of someone who may not see costs) keeps the order's, or on a new order takes the BOM's (below).
 */
async function howMadeData(
  tx: Prisma.TransactionClient,
  data: { makeMode?: 'IN_HOUSE' | 'SOME_OUTSIDE' | 'COMPLETE_OUTSOURCE'; outsourceJobWorkerId?: string | null; outsourceRate?: number | null },
  had?: { makeMode: string | null; outsourceJobWorkerId: string | null; outsourceRate: Prisma.Decimal | null },
): Promise<{ makeMode?: 'IN_HOUSE' | 'SOME_OUTSIDE' | 'COMPLETE_OUTSOURCE'; outsourceJobWorkerId?: string | null; outsourceRate?: number | null }> {
  if (!data.makeMode) return {}
  const complete = data.makeMode === 'COMPLETE_OUTSOURCE'
  const outsourceJobWorkerId = complete ? (data.outsourceJobWorkerId ?? null) : null
  if (outsourceJobWorkerId !== (had?.outsourceJobWorkerId ?? null)) await assertJobWorkers(tx, [outsourceJobWorkerId])
  if (!complete) return { makeMode: data.makeMode, outsourceJobWorkerId, outsourceRate: null }
  if (data.outsourceRate !== undefined) return { makeMode: data.makeMode, outsourceJobWorkerId, outsourceRate: data.outsourceRate }
  return { makeMode: data.makeMode, outsourceJobWorkerId, ...(had?.makeMode === 'COMPLETE_OUTSOURCE' && had.outsourceRate != null ? { outsourceRate: Number(had.outsourceRate) } : {}) }
}

/**
 * A complete outsource whose job worker or ₹ per piece is still empty takes the BOM's (owner, 2 Jan 2027: "If Job
 * Work Charges are entered in the BOM, they should automatically be prefilled ... without requiring manual
 * re-entry"; live's LDCM-2627-MO0005 was saved with neither though its BOM names both). Whatever the form sent or
 * left out: a value on the order is never replaced. The BOM's Complete outsource row first, else its job work
 * rows as one pair (one job worker, their charges together). Says whether it filled anything.
 */
async function bomJobWorkIfEmpty(tx: Prisma.TransactionClient, moId: string): Promise<boolean> {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, select: { makeMode: true, outsourceRate: true, outsourceJobWorkerId: true } })
  if (mo.makeMode !== 'COMPLETE_OUTSOURCE' || (mo.outsourceRate != null && mo.outsourceJobWorkerId)) return false
  const plan = await moJobWorkPlan(tx, moId)
  const from = plan.bom?.mode === 'COMPLETE_OUTSOURCE' ? plan.bom : (plan.bom?.pair ?? null)
  if (!from) return false
  const data: { outsourceRate?: number; outsourceJobWorkerId?: string } = {}
  if (mo.outsourceRate == null && from.rate != null) data.outsourceRate = from.rate
  if (!mo.outsourceJobWorkerId && from.jobWorkerId) data.outsourceJobWorkerId = from.jobWorkerId
  if (!Object.keys(data).length) return false
  await tx.manufacturingOrder.update({ where: { id: moId }, data })
  return true
}

/** Job work rates are costs: shown only to those who may see costs, as a BOM's costing is (masters.costing). */
const planForViewer = <T extends { rate: number | null; rows: Array<{ rate: number | null }>; pair?: { rate: number | null } }>(req: AuthRequest, plan: T): T =>
  maySeeCosts(req.user)
    ? plan
    : { ...plan, rate: null, rows: plan.rows.map((r) => ({ ...r, rate: null })), ...(plan.pair ? { pair: { ...plan.pair, rate: null } } : {}) }

/** A route's stage rates are costs too: blank for those who may not see them. */
const routeForViewer = (req: AuthRequest, route: RoutePreview): RoutePreview =>
  maySeeCosts(req.user) ? route : { ...route, stages: route.stages.map((s) => ({ ...s, ratePerPiece: null, jobWorkRate: null })) }

type MoLineInput = z.infer<typeof moLineSchema>

function checkMo(d: { plannedStartDate?: Date | null; plannedEndDate?: Date | null; lines: MoLineInput[] }, ctx: z.RefinementCtx) {
  if (d.plannedStartDate && d.plannedEndDate && d.plannedEndDate < d.plannedStartDate) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['plannedEndDate'], message: 'It cannot finish before it starts' })
  }
  // A line is an order line, or on a direct order a style and colour: the same one twice is a slip.
  const ids = d.lines.map((l) => l.soLineId ?? `${l.styleId}|${(l.color ?? '').trim().toLowerCase()}`)
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'The same line appears twice' })
}

const moBodySchema = z
  .object({
    ...moFields,
    /** A direct order's brand (one of our own) and what it is for: kept as they are when left out. */
    brandId: z.string().min(1).optional(),
    purpose: directPurpose.optional(),
    /** A direct order for a customer: who it is for. */
    customerId: z.string().min(1).optional().nullable(),
    /** A direct order for a customer, made from the customer's own material. */
    isJobWork: z.boolean().optional(),
    /** A direct order for a customer: whose material (31 Dec 2026). Sets isJobWork; left out, kept. */
    materialSource: materialSourceIn,
  })
  .superRefine(checkMo)

/** Only an order made for a customer can be made from the customer's material. */
function checkJobWork(d: { soId?: string | null; purpose?: string; isJobWork?: boolean; materialSource?: string | null }, ctx: z.RefinementCtx) {
  if (!d.soId && (d.isJobWork || (d.materialSource && d.materialSource !== 'OURS')) && d.purpose !== 'CUSTOMER') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['isJobWork'], message: "Only an order made for a customer can be made from the customer's material" })
  }
}

export const createMoSchema = z
  .object({
    ...moFields,
    /** The sales order it makes; left out for a direct order (stock or samples). */
    soId: z.string().min(1).optional().nullable(),
    /** A direct order: the brand it is made under (one of our own), and what it is for. */
    brandId: z.string().min(1).optional(),
    purpose: directPurpose.optional(),
    /** A direct order for a customer: who it is for. */
    customerId: z.string().min(1).optional().nullable(),
    /**
     * A direct order for a customer, made from the customer's own material.
     * Raised from a sales order, it is the order's and this is ignored.
     */
    isJobWork: z.boolean().optional(),
    /** A direct order for a customer: whose material (31 Dec 2026). Raised from a sales order, the order's. */
    materialSource: materialSourceIn,
    /** Release to the floor on saving, rather than keep it as a draft. */
    release: z.boolean().optional(),
  })
  .superRefine(checkMo)
  .superRefine(checkJobWork)
  .superRefine((d, ctx) => {
    if (d.soId) {
      if (d.lines.some((l) => !l.soLineId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'Say which order line each line makes' })
      return
    }
    if (!d.brandId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['brandId'], message: 'Pick the brand it is made under' })
    if (d.purpose === 'CUSTOMER' && !d.customerId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customerId'], message: 'Pick the customer it is made for' })
    if (d.lines.some((l) => !l.styleId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'Pick the style of each line' })
  })

const reasonSchema = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words').max(500) })

/**
 * The lines of a manufacturing order, checked against the order they make:
 * each must be one of its lines, with a style to make it to, and sizes the
 * order line carries. Lines with nothing to make are left off.
 */
async function shapeLines(tx: Prisma.TransactionClient, soId: string, input: z.infer<typeof moBodySchema>, exceptMoId?: string) {
  await assertNotCancelling(tx, soId, 'nothing more is planned for it')
  const { so, lines } = await orderForPlanning(tx, soId, exceptMoId)
  if (!(PLANNABLE_ORDER_STATUSES as readonly string[]).includes(so.status)) {
    throw new AppError(
      so.status === 'DRAFT'
        ? `${so.soNumber} is still a draft. Confirm it before planning production.`
        : `${so.soNumber} is ${so.status.toLowerCase().replace(/_/g, ' ')}, so nothing more is to be made for it`,
      409,
      'ORDER_NOT_OPEN',
    )
  }
  const byId = new Map(lines.map((l) => [l.soLineId, l]))
  const shaped = input.lines
    .map((l, i) => {
      const line = l.soLineId ? byId.get(l.soLineId) : undefined
      if (!line) throw new AppError(`Line ${i + 1} is not on ${so.soNumber}`, 400, 'BAD_LINE')
      const known = new Set(line.sizes.map((s) => s.sizeId))
      const sizes = line.sizes.length ? (l.sizes ?? []).filter((s) => s.qty > 0) : []
      for (const s of sizes) {
        if (!known.has(s.sizeId)) throw new AppError(`${line.item.code}: one of the sizes is not on the order line`, 400, 'BAD_SIZE')
      }
      const total = line.sizes.length ? sizes.reduce((t, s) => t + s.qty, 0) : l.qty ?? 0
      if (total <= 0) return null
      if (!line.style) throw new AppError(line.problem ?? `${line.item.code} has no style`, 400, 'NO_STYLE')
      return { line, sizes, total }
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
  if (!shaped.length) throw new AppError('Put the pieces to make against at least one line', 400, 'NOTHING_TO_MAKE')
  // Nothing goes to the floor in a style still being sampled.
  await assertStylesInProduction(tx, shaped.map((s) => s.line.style!.id))

  return {
    so,
    total: shaped.reduce((t, s) => t + s.total, 0),
    create: shaped.map((s) => ({
      styleId: s.line.style!.id,
      color: s.line.color ?? '',
      totalQty: s.total,
      soLineId: s.line.soLineId,
      bomId: s.line.bom?.id ?? null,
      sizes: s.sizes.length ? { create: s.sizes.map((z) => ({ sizeId: z.sizeId, qty: z.qty })) } : undefined,
    })),
  }
}

/**
 * A direct order's lines: a style, one of its colours, and the pieces by
 * size of its size run (or a total for a style without one). The finished
 * item for that style and colour must be in Items & Products — the pieces
 * are booked in as it when packed — and the line takes the style's approved
 * BOM for the colour, as an order's line does. Lines with nothing to make
 * are left off.
 */
async function shapeDirectLines(tx: Prisma.TransactionClient, input: { lines: MoLineInput[] }) {
  const ids = [...new Set(input.lines.map((l) => l.styleId).filter((x): x is string => !!x))]
  const styles = await tx.style.findMany({
    where: { id: { in: ids } },
    select: { id: true, code: true, isActive: true, colors: true, sizeGroupId: true },
  })
  const byId = new Map(styles.map((st) => [st.id, st]))
  const groups = [...new Set(styles.map((st) => st.sizeGroupId).filter((x): x is string => !!x))]
  const sizes = groups.length ? await tx.size.findMany({ where: { sizeGroupId: { in: groups } }, select: { id: true, sizeGroupId: true } }) : []
  const shaped: Array<{ styleId: string; color: string; total: number; sizes: Array<{ sizeId: string; qty: number }>; bomId: string | null }> = []
  for (const [i, l] of input.lines.entries()) {
    const st = l.styleId ? byId.get(l.styleId) : undefined
    if (!st) throw new AppError(`Line ${i + 1}: pick the style to make.`, 400, 'BAD_LINE')
    if (!st.isActive) throw new AppError(`${st.code} is switched off in Masters → Styles, so nothing is made in it.`, 400, 'INACTIVE')
    const typed = (l.color ?? '').trim()
    const color = st.colors.find((c) => c.trim().toLowerCase() === typed.toLowerCase()) ?? null
    if (st.colors.length && !color) {
      throw new AppError(typed ? `${st.code} does not come in ${typed}. Its colours: ${st.colors.join(', ')}.` : `${st.code}: pick the colour to make.`, 400, 'BAD_COLOUR')
    }
    const known = new Set(sizes.filter((z) => z.sizeGroupId === st.sizeGroupId).map((z) => z.id))
    const picked = known.size ? (l.sizes ?? []).filter((z) => z.qty > 0) : []
    for (const z of picked) if (!known.has(z.sizeId)) throw new AppError(`${st.code}: one of the sizes is not in its size run.`, 400, 'BAD_SIZE')
    const total = known.size ? picked.reduce((t, z) => t + z.qty, 0) : l.qty ?? 0
    if (total <= 0) continue
    const item = await tx.item.findFirst({
      where: { styleId: st.id, type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, ...(color ? { color: { equals: color, mode: 'insensitive' } } : {}) },
      select: { id: true },
    })
    if (!item) {
      throw new AppError(`${st.code}${color ? ` ${color}` : ''} has no finished item yet, to book its pieces in as: add it first (Add item, on the line, or Masters → Items & Products).`, 400, 'NO_ITEM')
    }
    const bom = await findBom(tx, st.id, color)
    shaped.push({ styleId: st.id, color: color ?? '', total, sizes: picked, bomId: bom?.id ?? null })
  }
  if (!shaped.length) throw new AppError('Put the pieces to make on at least one line', 400, 'NOTHING_TO_MAKE')
  // Nothing goes to the floor in a style still being sampled.
  await assertStylesInProduction(tx, shaped.map((x) => x.styleId))
  return {
    total: shaped.reduce((t, x) => t + x.total, 0),
    create: shaped.map((x) => ({
      styleId: x.styleId,
      color: x.color,
      totalQty: x.total,
      soLineId: null,
      bomId: x.bomId,
      sizes: x.sizes.length ? { create: x.sizes.map((z) => ({ sizeId: z.sizeId, qty: z.qty })) } : undefined,
    })),
  }
}

/** The finished item a direct line's pieces are booked in as — the one `shapeDirectLines` itself picked it against. */
async function directFinishedItem(db: Prisma.TransactionClient | typeof prisma, styleId: string, color: string | null) {
  return db.item.findFirst({
    where: { styleId, type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, ...(color ? { color: { equals: color, mode: 'insensitive' } } : {}) },
    select: { id: true, code: true, name: true },
  })
}

/** One of our own brands, switched on: what a direct order is made under. */
async function ownBrand(tx: Prisma.TransactionClient, brandId: string) {
  const brand = await tx.brand.findUnique({ where: { id: brandId }, select: { id: true, name: true, isActive: true, type: true } })
  if (!brand) throw new AppError('That brand does not exist', 400, 'BAD_BRAND')
  if (!brand.isActive) throw new AppError(`The brand ${brand.name} is switched off`, 400, 'INACTIVE')
  if (brand.type === 'CUSTOM') throw new AppError(`${brand.name} is a customer's brand. Pick one of your own, from Masters → In House Brands.`, 400, 'NOT_OWN_BRAND')
  return brand
}

/** A customer a direct order is made for: there, and switched on. */
async function directCustomer(tx: Prisma.TransactionClient, customerId: string) {
  const c = await tx.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, isActive: true } })
  if (!c) throw new AppError('That customer does not exist', 400, 'BAD_CUSTOMER')
  if (!c.isActive) throw new AppError(`${c.name} is switched off in Masters → Customers`, 400, 'INACTIVE')
  return c
}

/** What a manufacturing order is made for, in a few words: its sales order, or stock, samples, or the customer. */
const madeFor = (mo: { purpose: string; so?: { soNumber: string } | null; customer?: { name: string } | null }) =>
  mo.so ? mo.so.soNumber : mo.purpose === 'SAMPLE' ? 'samples' : mo.purpose === 'CUSTOMER' ? (mo.customer?.name ?? 'a customer') : 'stock'

/**
 * Every line of an MO going to the floor is made to an approved BOM (12 Dec
 * 2026, the owner): its materials, requisitions and finished-goods value come
 * from it. A line whose BOM was replaced while the MO was a draft, or that had
 * none, takes the one approved now; a line with none approved stops the
 * release, named. From here the version stays as it is through production.
 */
async function lockBoms(tx: Prisma.TransactionClient, moId: string) {
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({
    where: { id: moId },
    select: { moNumber: true, lines: { select: { id: true, styleId: true, color: true, bomId: true, style: { select: { code: true } }, bom: { select: { status: true } } } } },
  })
  const missing: string[] = []
  for (const l of mo.lines) {
    if (l.bomId && l.bom?.status === 'APPROVED') continue
    const bom = await findBom(tx, l.styleId, l.color || null)
    if (!bom) {
      missing.push(`${l.style.code}${l.color ? ` in ${l.color}` : ''}`)
      continue
    }
    await tx.mOLine.update({ where: { id: l.id }, data: { bomId: bom.id } })
  }
  if (missing.length) {
    const named = [...new Set(missing)]
    throw new AppError(
      `${mo.moNumber} cannot be released: ${named.join(', ')} ${named.length === 1 ? 'has' : 'have'} no approved BOM. Approve one in Masters → Bill of Materials, then release.`,
      409,
      'NO_APPROVED_BOM',
    )
  }
}

/** Released: the floor has it, and the sales order is in production. */
async function release(tx: Prisma.TransactionClient, moId: string) {
  await lockBoms(tx, moId)
  const mo = await tx.manufacturingOrder.update({
    where: { id: moId },
    data: { status: 'RELEASED' },
    select: { soId: true },
  })
  if (mo.soId) await tx.salesOrder.updateMany({ where: { id: mo.soId, status: 'CONFIRMED' }, data: { status: 'IN_PRODUCTION' } })
  // One job card per colour, for the floor's sheets.
  await ensureJobCards(tx, moId)
}

/** The order as its window reads it. Exported for the checks that roll it back. */
export const moInclude = {
  brand: { select: { id: true, name: true, type: true } },
  // The customer's brand it is made under, when there is one.
  outsideBrand: { select: { id: true, name: true } },
  // A direct order made for a customer: who.
  customer: { select: { id: true, name: true } },
  so: {
    select: {
      id: true,
      soNumber: true,
      status: true,
      isJobWork: true,
      deliveryDate: true,
      customerPORef: true,
      customer: { select: { id: true, name: true } },
      // Short-closed or cancelled: when and why, for an order still open under it.
      shortClosedAt: true,
      shortCloseReason: true,
      cancelledAt: true,
      cancelReason: true,
    },
  },
  lines: {
    include: {
      style: { select: { id: true, code: true, name: true } },
      sizes: { include: { size: { select: { id: true, code: true, sequence: true } } }, orderBy: { size: { sequence: 'asc' } } },
      soLine: { select: { id: true, item: { select: { id: true, code: true, name: true } } } },
      bom: { select: { id: true, version: true, color: true, status: true } },
    },
  },
  materialRequisitions: {
    select: {
      id: true,
      mrNumber: true,
      status: true,
      requestDate: true,
      issuedAt: true,
      closedAt: true,
      department: { select: { name: true } },
      _count: { select: { lines: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
  fgReceipts: {
    select: { id: true, fgrNumber: true, receiptDate: true, cancelledAt: true, lines: { select: { qty: true } } },
    orderBy: { receiptDate: 'asc' },
  },
  // Its lays: not an opening cut record, which only ties opening pieces to the order (no lay was made).
  cuttingOrders: {
    where: { isOpening: false },
    select: {
      id: true,
      cutOrderNumber: true,
      cutDate: true,
      status: true,
      fabricUsed: true,
      wastage: true,
      actualPieces: true,
      lotNo: true,
      ratio: true,
      cutterName: true,
      noOfLayers: true,
      bundleSize: true,
      sizeBreakup: true,
      moLine: { select: { color: true, style: { select: { code: true } } } },
      fabricItem: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
      panelItem: { select: { code: true } },
      _count: { select: { bundles: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
  routing: { select: { id: true, code: true, name: true, version: true } },
  // Complete outsource: who it goes to (job work design Part 2).
  outsourceJobWorker: { select: { id: true, code: true, name: true } },
  steps: {
    orderBy: { sequence: 'asc' },
    select: {
      id: true,
      sequence: true,
      name: true,
      kind: true,
      operationId: true,
      execution: true,
      isQcStep: true,
      skippedAt: true,
      ratePerPiece: true,
      jobWorker: { select: { id: true, name: true } },
      department: { select: { name: true } },
    },
  },
  heldBy: { select: { name: true } },
  createdBy: { select: { id: true, name: true } },
  closedBy: { select: { id: true, name: true } },
} satisfies Prisma.ManufacturingOrderInclude

// GET /api/production/orders — filters: q, status, stage (see moStages), soId, brandId, customerId, type (own|job-work), from, to (createdAt range), due (overdue|week|month, on plannedEndDate), open=1, page, limit.
router.get('/orders', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  // Orders in the recycle bin are only in Settings → Recycle bin.
  const and: Prisma.ManufacturingOrderWhereInput[] = [{ deletedAt: null }]
  const status = text(req.query.status)
  if (status) {
    if (!MO_STATUSES.includes(status as MOStatus)) throw new AppError(`Unknown status '${status}'`, 400, 'BAD_STATUS')
    and.push({ status: status as MOStatus })
  }
  // cancelled=1 (the MO list): cancelled ones stay in sight, struck through, until they are deleted.
  if (req.query.open === '1') and.push({ status: { in: ['DRAFT', ...LIVE, ...(req.query.cancelled === '1' ? (['CLOSED'] as MOStatus[]) : [])] } })
  // One order by its id, in the list's own shape: a screen's saved pick that is not on its first page.
  const oneId = text(req.query.id)
  if (oneId) and.push({ id: oneId })
  const brandId = text(req.query.brandId)
  if (brandId) and.push({ brandId })
  const soId = text(req.query.soId)
  if (soId) and.push({ soId })
  // direct=1: made with no sales order, for stock or samples.
  if (text(req.query.direct) === '1') and.push({ soId: null })
  // Whose it is made for — a direct order's own customerId, or its sales order's.
  const customerId = text(req.query.customerId)
  if (customerId) and.push({ OR: [{ customerId }, { so: { customerId } }] })
  const type = text(req.query.type)
  if (type === 'own') and.push({ isJobWork: false })
  else if (type === 'job-work') and.push({ isJobWork: true })
  // How it's made (owner, 2 Jan 2027): the orders a job worker makes whole, or some of whose processes go outside.
  else if (type === 'complete') and.push({ makeMode: 'COMPLETE_OUTSOURCE' })
  else if (type === 'some-outside') and.push({ makeMode: 'SOME_OUTSIDE' })
  else if (type) throw new AppError(`Unknown order type '${type}'`, 400, 'BAD_TYPE')
  const from = dateParam(req.query.from, 'from')
  const to = dateParam(req.query.to, 'to')
  // `to` is a whole day: an order made that day is in.
  if (from || to) and.push({ createdAt: { ...(from && { gte: from }), ...(to && { lt: addDays(to, 1) }) } })
  // Late or due soon only means something for an order still to finish.
  const due = text(req.query.due)
  if (due) {
    const today = startOfToday()
    const window =
      due === 'overdue'
        ? { lt: today }
        : due === 'week'
          ? { gte: today, lt: addDays(today, 7) }
          : due === 'month'
            ? { gte: new Date(today.getFullYear(), today.getMonth(), 1), lt: new Date(today.getFullYear(), today.getMonth() + 1, 1) }
            : null
    if (!window) throw new AppError(`Unknown finish-date filter '${due}'`, 400, 'BAD_DUE')
    and.push({ status: { in: LIVE }, plannedEndDate: window })
  }
  const q = text(req.query.q)
  if (q) {
    and.push({
      OR: [
        { moNumber: { contains: q, mode: 'insensitive' } },
        // An opening order by the old order reference it came in with.
        { openingRef: { contains: q, mode: 'insensitive' } },
        { so: { soNumber: { contains: q, mode: 'insensitive' } } },
        { so: { customer: { name: { contains: q, mode: 'insensitive' } } } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { lines: { some: { style: { code: { contains: q, mode: 'insensitive' } } } } },
      ],
    })
  }
  // Lines planned before their BOM was approved pick it up, so "without a BOM" is true.
  await attachLateBoms(prisma)
  // Where the work stands: the list's Status filter.
  const stage = text(req.query.stage)
  if (stage) {
    if (!(MO_STAGES as readonly string[]).includes(stage)) throw new AppError(`Unknown stage '${stage}'`, 400, 'BAD_STAGE')
    and.push(await stageWhere(prisma, stage as MoStage, { AND: [...and] }))
  }
  const where: Prisma.ManufacturingOrderWhereInput = and.length ? { AND: and } : {}

  const [orders, total] = await Promise.all([
    prisma.manufacturingOrder.findMany({
      where,
      include: {
        brand: { select: { id: true, name: true, type: true } },
        outsideBrand: { select: { id: true, name: true } },
        so: { select: { id: true, soNumber: true, status: true, shortClosedAt: true, deliveryDate: true, customerId: true, isJobWork: true, customer: { select: { name: true } } } },
        // A direct order made for a customer: who.
        customer: { select: { name: true } },
        lines: {
          select: {
            id: true,
            color: true,
            totalQty: true,
            bomId: true,
            style: {
              select: {
                code: true,
                name: true,
                // Its finished-good items, one per colour: matched to this line's own colour below.
                items: { where: { type: 'FINISHED_GOOD' }, select: { code: true, name: true, color: true } },
              },
            },
            // The sales order line this makes, when there is one: its own item, which can differ
            // from the style's by colour where a buyer's item code is kept on the order instead.
            soLine: { select: { item: { select: { code: true, name: true } } } },
            bom: { select: { status: true } },
            sizes: { select: { qty: true, size: { select: { code: true } } }, orderBy: { size: { sequence: 'asc' } } },
          },
        },
        routing: { select: { code: true } },
        _count: { select: { materialRequisitions: true, steps: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.manufacturingOrder.count({ where }),
  ])
  // Which of them work has started on (material issued, cutting recorded, packed): not to be edited.
  const blocks = await moListBlocks(prisma, orders)
  const blockOf = (mo: (typeof orders)[number]) => blocks.get(mo.id) ?? null
  const stages = await moStages(prisma, orders.map((o) => ({ ...o, soStatus: o.so?.status ?? null })))

  res.json({
    success: true,
    data: orders.map((mo) => ({
      id: mo.id,
      moNumber: mo.moNumber,
      // The old order reference an opening gave it, shown beside its number.
      openingRef: mo.openingRef,
      status: mo.status,
      // Where the work stands (materials asked, issued, in production, packing): its status says only "released".
      stage: stages.get(mo.id)?.stage ?? mo.status,
      materialItems: stages.get(mo.id)?.materialItems ?? null,
      materialItemsInFull: stages.get(mo.id)?.materialItemsInFull ?? null,
      // Its plan can still be changed (nothing issued to it, cut or packed; it and its order open), and if not, why.
      editable: blockOf(mo) === null,
      editBlock: blockOf(mo),
      brand: mo.brand,
      outsideBrand: mo.outsideBrand,
      soId: mo.so?.id ?? null,
      customer: mo.so?.customer.name ?? mo.customer?.name ?? null,
      // Whose material it is made from, for pickers that offer the customer's (Job Work Out).
      customerId: mo.so?.customerId ?? mo.customerId ?? null,
      isJobWork: mo.isJobWork,
      // For the row's tags (owner, 2 Jan 2027): the customer's material, on the order or its sales order, and how it's made.
      customersMaterial: mo.isJobWork || !!mo.so?.isJobWork,
      makeMode: mo.makeMode,
      soNumber: mo.so?.soNumber ?? null,
      purpose: mo.purpose,
      deliveryDate: mo.so?.deliveryDate ?? null,
      // A manufacturing order can cover several styles, so the list gets every
      // style's own code, once each — not once per colour: colour is what the
      // row opens to show, under "Styles on this order" (the owner, 18 Dec 2026).
      styles: [...new Set(mo.lines.map((l) => l.style.code))],
      // Its own lines, for the list's row that opens under it (style, colour, item, sizes, BOM).
      lines: mo.lines.map((l) => {
        const item = l.soLine?.item ?? l.style.items.find((i) => i.color === l.color) ?? null
        return {
          id: l.id,
          style: l.style.code,
          styleName: l.style.name,
          color: l.color,
          itemCode: item?.code ?? null,
          itemName: item?.name ?? null,
          totalQty: l.totalQty,
          sizes: l.sizes.map((z) => ({ code: z.size.code, qty: z.qty })),
          bomStatus: l.bom?.status ?? null,
        }
      }),
      withoutBom: mo.lines.filter((l) => !l.bomId).length,
      requisitions: mo._count.materialRequisitions,
      plannedStartDate: mo.plannedStartDate,
      plannedEndDate: mo.plannedEndDate,
      createdAt: mo.createdAt,
      closeReason: mo.closeReason,
      totalPlannedQty: mo.totalPlannedQty,
      totalCutQty: mo.totalCutQty,
      totalStitchedQty: mo.totalStitchedQty,
      totalFinishedQty: mo.totalFinishedQty,
      totalPackedQty: mo.totalPackedQty,
      // Where the work stands across its route, and whether it has one.
      progress: mo.progress,
      routing: mo.routing?.code ?? null,
      routed: mo._count.steps > 0,
      held: !!mo.heldAt,
      holdReason: mo.holdReason,
    })),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/**
 * Why each order's plan can no longer be changed, in a few words — null while
 * it can: it is completed or closed, its sales order is over, the store has
 * issued material to it, cutting is recorded on it, opening stock is on the
 * floor for it (opening cut records only), or pieces of it are packed. The
 * MO list's lock, read four ways whatever the number of orders. Exported for
 * the checks that roll it back.
 */
export async function moListBlocks(
  db: Prisma.TransactionClient | typeof prisma,
  orders: Array<{ id: string; moNumber: string; status: MOStatus; so: { soNumber: string; status: string; shortClosedAt: Date | null } | null }>,
): Promise<Map<string, string | null>> {
  const ids = orders.map((o) => o.id)
  const [issuedTo, cutOn, packedOn] = ids.length
    ? await Promise.all([
        db.materialRequisition.findMany({ where: { moId: { in: ids }, lines: { some: { issuedQty: { gt: 0 } } } }, select: { moId: true }, distinct: ['moId'] }),
        db.cuttingOrder.findMany({ where: { moId: { in: ids }, status: { not: 'CANCELLED' } }, select: { moId: true, isOpening: true, madeOutside: true }, distinct: ['moId', 'isOpening', 'madeOutside'] }),
        db.manufacturingOrder.findMany({ where: { id: { in: ids }, fgReceipts: { some: { cancelledAt: null } } }, select: { id: true } }),
      ])
    : [[], [], []]
  const issued = new Set(issuedTo.map((m) => m.moId))
  const cut = new Set(cutOn.filter((c) => !c.isOpening).map((c) => c.moId))
  const opened = new Set(cutOn.filter((c) => c.isOpening && !c.madeOutside).map((c) => c.moId))
  // Garments a job worker made, on the floor after Incoming QC (job work Part 4).
  const outside = new Set(cutOn.filter((c) => c.madeOutside).map((c) => c.moId))
  const packed = new Set(packedOn.map((m) => m.id))
  return new Map(
    orders.map((mo) => [
      mo.id,
      mo.status === 'COMPLETED' || mo.status === 'CLOSED'
        ? `${mo.moNumber} is ${mo.status.toLowerCase()}`
        : mo.so && !(PLANNABLE_ORDER_STATUSES as readonly string[]).includes(mo.so.status)
          ? `${mo.so.soNumber} is ${mo.so.shortClosedAt ? 'short-closed' : mo.so.status.toLowerCase().replace(/_/g, ' ')}, so nothing more is planned for it`
          : issued.has(mo.id)
            ? 'The store has issued material to it'
            : cut.has(mo.id)
              ? 'Cutting is recorded on it'
              : opened.has(mo.id)
                ? 'Opening stock is on the floor for it'
                : outside.has(mo.id)
                  ? 'Garments back from its job worker are on the floor'
                  : packed.has(mo.id)
                    ? 'Pieces of it are packed'
                    : null,
    ]),
  )
}

/**
 * GET /api/production/plan?soId=&moId=
 *
 * A sales order as the manufacturing-order form plans it: each line's style,
 * colour and BOM, and by size what is ordered, already planned and left.
 * `moId` leaves out a draft being edited, so its own pieces count as left.
 */
router.get('/plan', requirePermission(MODULE, 'view'), async (req, res) => {
  const soId = text(req.query.soId)
  if (!soId) throw new AppError('Pick the sales order', 400, 'NO_ORDER')
  const { so, lines } = await orderForPlanning(prisma, soId, text(req.query.moId))
  // The order lines' job work charges are costs.
  const shown = maySeeCosts((req as AuthRequest).user) ? lines : lines.map((l) => ({ ...l, jobWork: l.jobWork ? { ...l.jobWork, rate: null } : null }))
  res.json({ success: true, data: { order: { ...so, lines: so.lines.map(({ jobWorkRate: _rate, jobWorker: _worker, ...l }) => l) }, lines: shown } })
})

/** GET /api/production/plannable — sales orders with pieces still to plan, for the picker. */
router.get('/plannable', requirePermission(MODULE, 'view'), async (_req, res) => {
  const orders = await prisma.salesOrder.findMany({
    where: { status: { in: [...PLANNABLE_ORDER_STATUSES] } },
    select: {
      id: true,
      soNumber: true,
      deliveryDate: true,
      customer: { select: { id: true, name: true } },
      lines: { select: { totalQty: true, moLines: { where: { mo: { status: { not: 'CLOSED' } } }, select: { totalQty: true } } } },
    },
    orderBy: [{ deliveryDate: { sort: 'asc', nulls: 'last' } }, { orderDate: 'asc' }],
    // Every open order (16 Dec 2026): a cap of 300 left the newest off the picker once more were open.
  })
  res.json({
    success: true,
    data: orders
      .map((o) => {
        const ordered = o.lines.reduce((s, l) => s + Number(l.totalQty), 0)
        const planned = o.lines.reduce((s, l) => s + l.moLines.reduce((t, m) => t + m.totalQty, 0), 0)
        return { id: o.id, soNumber: o.soNumber, deliveryDate: o.deliveryDate, customerId: o.customer.id, customer: o.customer.name, ordered, planned, toPlan: Math.max(0, ordered - planned) }
      })
      .filter((o) => o.toPlan > 0),
  })
})

/**
 * GET /orders/next-number?brandId= — the number the next MO under a brand will
 * take, for the form to show before saving (16 Dec 2026, the owner), as the
 * sales order and quotation show theirs. Read only: the number is given on
 * save, so an MO saved in between takes it and this one the next.
 */
router.get('/orders/next-number', requirePermission(MODULE, 'view'), async (req, res) => {
  const brandId = text(req.query.brandId) || null
  res.json({ success: true, data: { number: await peekBrandDocumentNumber(prisma, 'MO', brandId, new Date()) } })
})

// ─── Cancelled orders: undo, delete, recycle bin (owner, 16 Dec 2026) ───

/** GET /orders/recycle-bin — cancelled orders deleted to the bin, for Settings → Recycle bin. */
router.get('/orders/recycle-bin', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await prisma.$transaction((tx) => binnedMos(tx)) })
})

/** POST /orders/recycle-bin/:id/restore — back to the MO list, still cancelled. */
router.post('/orders/recycle-bin/:id/restore', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const message = await prisma.$transaction((tx) => restoreMo(tx, req.params.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: req.params.id, after: { restoredFromBin: true } })
  res.json({ success: true, message })
})

/** DELETE /orders/recycle-bin/:id — deleted for good from the bin. */
router.delete('/orders/recycle-bin/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const done = await prisma.$transaction((tx) => deleteMoForGood(tx, req.params.id))
  await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'ManufacturingOrder', entityId: req.params.id, before: { moNumber: done.moNumber } })
  res.json({ success: true, message: done.message })
})

/**
 * DELETE /orders/:id?mode=bin|permanent — a cancelled order, two ways: to the
 * recycle bin (its number kept), or permanently (its number free when it was
 * the newest).
 */
router.delete('/orders/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  if (req.query.mode === 'permanent') {
    const done = await prisma.$transaction((tx) => deleteMoForGood(tx, req.params.id))
    await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'ManufacturingOrder', entityId: req.params.id, before: { moNumber: done.moNumber } })
    return res.json({ success: true, message: done.message })
  }
  const message = await prisma.$transaction((tx) => binMo(tx, req.params.id, req.user!.id))
  await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'ManufacturingOrder', entityId: req.params.id, after: { movedToBin: true } })
  res.json({ success: true, message })
})

/** POST /orders/:id/undo-cancel — a cancelled order back as it was. */
router.post('/orders/:id/undo-cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const done = await prisma.$transaction((tx) => undoCancelMo(tx, req.params.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: req.params.id, after: { status: done.back, undoCancel: true } })
  res.json({ success: true, message: done.message })
})

// GET /api/production/orders/:id
/**
 * GET /orders/:id/cost-sheet — the MO's BOM against what it actually cost, by
 * heading (docs/15 §8.1 decision 1). Money: for those who may see purchase costs.
 */
/**
 * GET /api/production/orders/job-work-plan?bomId= — what a BOM's costing says about job work, for the New MO form's
 * How it's made (job work design Part 2): its Complete outsource row, its process rows, or none.
 * ?styleId= instead, for a style with no approved BOM yet (31 Dec 2026): no plan, but its routing's stages, so the
 * form still shows where they come from and lets them be changed.
 */
router.get('/orders/job-work-plan', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const styleId = typeof req.query.styleId === 'string' && req.query.styleId ? req.query.styleId : null
  if (!req.query.bomId && styleId) {
    if (!(await prisma.style.count({ where: { id: styleId } }))) throw new AppError('Style not found', 404, 'NOT_FOUND')
    const route = await routeForStyles(prisma, [styleId])
    res.json({ success: true, data: { mode: null, jobWorkerId: null, jobWorkerName: null, rate: null, rows: [], route: routeForViewer(req, route), labour: null } })
    return
  }
  const bomId = z.string().min(1, 'Say which BOM').parse(req.query.bomId)
  if (!(await prisma.bOM.count({ where: { id: bomId } }))) throw new AppError('BOM not found', 404, 'NOT_FOUND')
  const [bomPlan, route, labour] = await Promise.all([bomJobWorkPlan(prisma, bomId), routeForBom(prisma, bomId), bomLabourPerPiece(prisma, bomId)])
  // Job work on processes the route has no stage for is the whole garment at the job worker (31 Dec 2026).
  const plan = readAgainstRoute(bomPlan, route.stages.map((s) => s.operationId))
  res.json({ success: true, data: { ...planForViewer(req, plan), route: routeForViewer(req, route), labour: maySeeCosts(req.user) ? labour : null } })
})

/** GET /api/production/orders/:id/job-work-plan — the order's choice with its BOM's job work rows, for Set up stages. */
router.get('/orders/:id/job-work-plan', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const found = await prisma.manufacturingOrder.count({ where: { id: req.params.id } })
  if (!found) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const [plan, route] = await Promise.all([moJobWorkPlan(prisma, req.params.id), routeForMo(prisma, req.params.id)])
  const labour = await bomLabourPerPiece(prisma, plan.bomId)
  res.json({
    success: true,
    data: { ...planForViewer(req, plan), bom: plan.bom ? planForViewer(req, plan.bom) : null, route: routeForViewer(req, route), labour: maySeeCosts(req.user) ? labour : null },
  })
})

/**
 * GET /api/production/orders/:id/job-work — the order's job work, one row per outside process and job worker
 * (job work design Part 2, the MO's Job Work tab): its orders, challans and figures. Reads only.
 */
router.get('/orders/:id/job-work', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const [data, requestState] = await Promise.all([moJobWork(prisma, req.params.id), jobWorkOutRequestState(prisma, req.params.id)])
  // Rates and costs only for those who may see costs.
  const shown = maySeeCosts(req.user)
    ? data
    : { ...data, labour: null, rows: data.rows.map((r) => ({ ...r, rate: null })), route: data.route.map((s) => ({ ...s, rate: null })) }
  res.json({ success: true, data: { ...shown, requestState, seesCosts: maySeeCosts(req.user) } })
})

/*
 * The order's Job Work Out (job work design Part 3, 31 Dec 2026): the materials of its outside processes go to the
 * job worker on the existing Job Work Out challan, picked in the requisition issue window itself. What can go out and
 * each one's lines; each sticker checked as it is scanned; and Confirm, which makes the order's job work order (the
 * first time) and one challan per store. The store sends it, so sending needs Inventory's create.
 */
router.get('/orders/:id/job-work-out', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req: AuthRequest, res) => {
  const target = typeof req.query.target === 'string' && req.query.target ? req.query.target : null
  await attachLateBoms(prisma, req.params.id)
  const [plan, jobWorkers, mo] = await Promise.all([
    jobWorkOutPlan(prisma, req.params.id, target, { forSend: req.query.for === 'send' }),
    prisma.supplier.findMany({ where: { isJobWorker: true, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.manufacturingOrder.findUnique({ where: { id: req.params.id }, select: { id: true, moNumber: true, status: true, totalPlannedQty: true, so: { select: { soNumber: true, customer: { select: { name: true } } } } } }),
  ])
  const seesCosts = maySeeCosts(req.user)
  res.json({
    success: true,
    data: {
      mo,
      mode: plan.mode,
      targets: plan.targets.map((t) => ({ ...t, rate: seesCosts ? t.rate : null })),
      target: plan.target ? { ...plan.target, rate: seesCosts ? plan.target.rate : null } : null,
      lines: plan.view?.lines ?? [],
      fulfil: plan.view?.data ?? null,
      // What must come back, by colour and size, and what the MO's orders for this work ask already (Part A).
      pieces: plan.target ? await piecesOnOrders(prisma, req.params.id, plan.target) : [],
      workType: plan.target ? await workTypeFor(prisma, plan.target) : null,
      jobWorkers,
      maySend: userCan(req.user, 'inventory', 'create'),
    },
  })
})

/*
 * Inventory's Send out for an MO (owner, 2 Jan 2027, option C): its outside processes, and per material what can go to
 * the job worker picked — approved on their request, not asked for by anyone yet — and whether this user may approve.
 */
router.get('/orders/:id/job-work-out/for-send', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req: AuthRequest, res) => {
  const pick = (v: unknown) => (typeof v === 'string' && v ? v : null)
  await attachLateBoms(prisma, req.params.id)
  const [need, mo] = await Promise.all([
    moSendNeed(prisma, req.params.id, pick(req.query.target), pick(req.query.jobWorkerId)),
    prisma.manufacturingOrder.findUnique({ where: { id: req.params.id }, select: { id: true, moNumber: true } }),
  ])
  const shown = (t: JobWorkOutTarget) => ({ key: t.key, process: t.process, operationId: t.operationId, stages: t.stages, jobWorker: t.jobWorker })
  res.json({ success: true, data: { mo, target: shown(need.target), targets: need.targets.map(shown), request: need.request, lines: need.lines, mayApprove: userCan(req.user, 'inventory', 'approve') } })
})

router.post('/orders/:id/job-work-out/check-sticker', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await checkSendSticker(req.params.id, checkSendStickerSchema.parse(req.body), req.user) })
})

router.post('/orders/:id/job-work-out/check-stickers', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await checkSendStickersInOrder(req.params.id, checkSendStickersSchema.parse(req.body), req.user) })
})

/*
 * The Job Work Out request (31 Dec 2026, the owner: the requisition's way): the MO asks for its outside process's
 * materials to go; the store approves it in Inventory → Job Work Out, then sends it in one lot or several. Asked by
 * production or the store; asked again, the open request is brought up to date.
 */
router.post('/orders/:id/job-work-out/request', requireAnyPermission([[MODULE, 'create'], ['inventory', 'create']]), async (req: AuthRequest, res) => {
  const body = requestJobWorkOutSchema.parse(req.body)
  const load = async (id: string) => {
    const o = await prisma.jobWorkOrder.findUniqueOrThrow({ where: { id }, select: { id: true, orderNumber: true, status: true } })
    return { ...o, isNew: false, warning: null as string | null }
  }
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'MO_JOB_WORK_OUT_REQUEST',
    userId: req.user!.id,
    make: (tx) => requestJobWorkOut(tx, req.params.id, body, req.user!),
    load,
  })
  if (!repeat) await writeAuditLog(req, { module: 'inventory', action: doc.isNew ? 'CREATE' : 'UPDATE', entityType: 'JobWorkOrder', entityId: doc.id, after: { ...doc, moId: req.params.id, target: body.target } })
  res.status(doc.isNew ? 201 : 200).json({
    success: true,
    message:
      (doc.status === 'DRAFT'
        ? `${doc.orderNumber} ${doc.isNew ? 'requested' : 'brought up to date'}: it waits for approval in Inventory → Job Work Out.`
        : `${doc.orderNumber} is approved already and brought up to date: send it from Inventory → Job Work Out.`) +
      // More pieces on the MO's orders for this work than it makes (Part A): said, not refused.
      (doc.warning ? ` Note: ${doc.warning}` : ''),
    data: doc,
  })
})

/*
 * A Job Work Out request, to change until it is sent (owner, 2 Jan 2027): its lines as the Edit window reads them,
 * and saved on the same order number. Asked by production or the store, as the request is.
 */
router.get('/orders/:id/job-work-out/request/:orderId', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await readJobWorkOutRequest(prisma, req.params.id, req.params.orderId) })
})

router.patch('/orders/:id/job-work-out/request/:orderId', requireAnyPermission([[MODULE, 'create'], ['inventory', 'create']]), async (req: AuthRequest, res) => {
  const body = editJobWorkOutRequestSchema.parse(req.body)
  // Its due back and rate too (owner, 2 Jan 2027: one button on an MO's request), by Amend's own rules.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const fromDay = body.rateFrom ?? today
  if (body.rate !== undefined && fromDay > today) throw new AppError('A new rate starts today at the latest: pieces passed from then on take it anyway.', 400, 'RATE_FROM_FUTURE')
  const me = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { id: true, name: true } })
  const before = await prisma.jobWorkOrder.findUnique({ where: { id: req.params.orderId }, select: { rate: true } })
  const order = await prisma.$transaction(
    async (tx) => {
      const o = await editJobWorkOutRequest(tx, req.params.id, req.params.orderId, body)
      if (body.expectedBy !== undefined || body.rate !== undefined) {
        await amendOrder(tx, o.id, { expectedBy: body.expectedBy, rate: body.rate, rateReason: body.rateReason }, { ...me, mayApproveRates: userCan(req.user, 'purchase', 'approve') })
        if (body.rate !== undefined) await rerateOrder(tx, o.id, me.name, { from: before?.rate != null ? new Date(`${fromDay}T00:00:00+05:30`) : null })
      }
      return o
    },
    { timeout: 60_000 },
  )
  await writeAuditLog(req, { module: 'inventory', action: 'UPDATE', entityType: 'JobWorkOrder', entityId: order.id, after: { orderNumber: order.orderNumber, moId: req.params.id, lines: body.lines, expectedBy: body.expectedBy, rate: body.rate, rateReason: body.rateReason } })
  res.json({ success: true, message: `${order.orderNumber} saved.${order.warning ? ` Note: ${order.warning}` : ''}`, data: { id: order.id, orderNumber: order.orderNumber } })
})

// Check challan: the send run and rolled back, to show what each challan will carry. Nothing is saved.
router.post('/orders/:id/job-work-out/preview', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await previewJobWorkOut(req.params.id, sendJobWorkOutSchema.parse(req.body), req.user!) })
})

/*
 * One QR for all (31 Dec 2026, the owner): the desk's checked send kept as a list for the store phone. The QR opens it;
 * the phone checks each box and sends it with the route below, once. The desk's window watches its state.
 */
router.post('/orders/:id/job-work-out/pick-lists', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await saveSendList(req.params.id, sendJobWorkOutSchema.parse(req.body), req.user!) })
})

router.get('/orders/:id/job-work-out/pick-lists/:pickId', requirePermission('inventory', 'view'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await readSendList(prisma, req.params.id, req.params.pickId) })
})

router.get('/orders/:id/job-work-out/pick-lists/:pickId/state', requirePermission('inventory', 'view'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await sendListState(prisma, req.params.id, req.params.pickId) })
})

router.post('/orders/:id/job-work-out', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  const body = sendJobWorkOutSchema.parse(req.body)
  const loadSent = async (orderId: string) => {
    const o = await prisma.jobWorkOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: { id: true, orderNumber: true, vendor: { select: { name: true } }, challans: { where: { status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' }, select: { id: true, challanNumber: true, status: true, fromWarehouse: { select: { name: true } }, _count: { select: { lines: true } } } } },
    })
    return { id: o.id, order: { id: o.id, orderNumber: o.orderNumber, vendor: o.vendor }, target: { key: body.target, process: '' }, challans: o.challans.map((c) => ({ id: c.id, challanNumber: c.challanNumber, status: c.status, from: c.fromWarehouse?.name ?? null, lines: c._count.lines })) }
  }
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'MO_JOB_WORK_OUT',
    userId: req.user!.id,
    // From the phone: its list claimed first (sent once, and only as the desk made it), and what it made kept on it.
    make: async (tx) => {
      // The values the desk typed go as it typed them: the phone has no box for them.
      const kept = body.pickListId ? await claimSendList(tx, req.params.id, body.pickListId, body) : null
      const sent = await sendJobWorkOut(tx, req.params.id, kept?.values.length ? { ...body, values: kept.values } : body, req.user!)
      if (body.pickListId) await recordSendList(tx, body.pickListId, req.user!.id, sent)
      return sent
    },
    load: loadSent,
    timeout: 120_000,
  })
  if (!repeat) {
    for (const c of doc.challans) {
      await writeAuditLog(req, { module: 'inventory', action: 'CREATE', entityType: 'JobWorkChallan', entityId: c.id, after: { ...c, orderId: doc.order.id, moId: req.params.id, ...(body.pickListId ? { viaSendList: body.pickListId } : {}) } })
    }
  }
  const waiting = doc.challans.filter((c) => c.status === 'PENDING_APPROVAL')
  const sent = doc.challans.filter((c) => c.status !== 'PENDING_APPROVAL')
  const list = (cs: typeof doc.challans) => cs.map((c) => c.challanNumber).join(', ')
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      [
        sent.length ? `${list(sent)} ${sent.length === 1 ? 'is' : 'are'} out to ${doc.order.vendor.name} on ${doc.order.orderNumber}: the stock is at their store now, still ours.` : null,
        waiting.length ? `${list(waiting)} ${waiting.length === 1 ? 'waits' : 'wait'} for a manager to approve ${waiting.length === 1 ? 'it' : 'them'}; nothing on ${waiting.length === 1 ? 'it' : 'them'} has left yet.` : null,
        repeat ? '(That was the same request again: nothing more was saved.)' : null,
      ]
        .filter(Boolean)
        .join(' '),
    data: doc,
    repeat,
  })
})

/*
 * Garments back from the order's complete outsource (job work design Part 4, 31 Dec 2026): counted at the gate onto
 * a receipt against its challan, held at Incoming QC, then onto our floor at the stage after the outside work (Final
 * QC). The store takes them in, so both need Inventory's create, as Receive back and inspection do.
 */
router.get('/orders/:id/job-work/garments', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req: AuthRequest, res) => {
  const [plan, reasons] = await Promise.all([garmentsBackPlan(prisma, req.params.id), lossReasonsFor(prisma, 'PIECES')])
  res.json({ success: true, data: { ...plan, reasons, mayReceive: userCan(req.user, 'inventory', 'create') } })
})

const runLong = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn, { timeout: 120_000, maxWait: 20_000 })

router.post('/orders/:id/job-work/garments', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  const data = receiveGarmentsSchema.parse(req.body)
  const userId = req.user?.id ?? null
  const { result, repeat } = await runLong((tx) =>
    onceFor(tx, requestIdOf(req.body), 'MO_GARMENTS_BACK', userId, async () => (await receiveGarments(tx, req.params.id, data, userId)) as unknown as Prisma.InputJsonValue),
  )
  const r = result as unknown as Awaited<ReturnType<typeof receiveGarments>>
  if (!repeat) await writeAuditLog(req, { module: 'inventory', action: 'CREATE', entityType: 'JobWorkReturn', entityId: r.id, after: { ...r, moId: req.params.id, lines: data.lines } })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      `${r.returnNumber}: ${r.pieces.toLocaleString('en-IN')} pcs back from ${r.jobWorker}, against ${r.challanNumber}. They wait at Incoming QC before they go onto the floor.` +
      (r.short.length ? ` ${r.short.join('; ')}: the rest is still due from them.` : '') +
      (repeat ? ' (That was the same request again: nothing more was saved.)' : ''),
    data: r,
    repeat,
  })
})

/*
 * Settle an order's job work (job work design Part 5): per material, Sent · Used · Returned · Left to explain, and
 * what is left split into returned, consumed beyond the allowance and short. The store books it, so Inventory's create;
 * consumed and short write material off, so they need its approve right too (checked in the service).
 */
router.get('/orders/:id/job-work/settle/:orderId', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req: AuthRequest, res) => {
  const view = await orderSettleView(prisma, req.params.orderId)
  if (view.mo.id !== req.params.id) throw new AppError('That job work is not this order’s.', 404, 'NOT_FOUND')
  const [reasons, stores] = await Promise.all([
    lossReasonsFor(prisma),
    prisma.warehouse.findMany({ where: { isActive: true, kind: { not: 'JOB_WORK' } }, orderBy: { name: 'asc' }, select: { id: true, code: true, name: true } }),
  ])
  res.json({
    success: true,
    data: { ...view, reasons, stores, maySettle: userCan(req.user, 'inventory', 'create'), mayWriteOff: userCan(req.user, 'inventory', 'approve') },
  })
})

/** The customer's material on this order (Part 5): issued, sent to job workers, used, returned, short, back to them. */
router.get('/orders/:id/customer-material', requireAnyPermission([[MODULE, 'view'], ['inventory', 'view']]), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await moCustomerMaterial(prisma, req.params.id) })
})

router.post('/orders/:id/job-work/settle/:orderId', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  const body = settleSchema.parse(req.body ?? {})
  const user = req.user!
  const { result, repeat } = await runLong((tx) =>
    onceFor(tx, requestIdOf(req.body), 'MO_JOB_WORK_SETTLE', user.id, async () => {
      const r = await settleOrder(tx, req.params.orderId, body, user)
      if (r.moId !== req.params.id) throw new AppError('That job work is not this order’s.', 404, 'NOT_FOUND')
      return r as unknown as Prisma.InputJsonValue
    }),
  )
  const r = result as unknown as Awaited<ReturnType<typeof settleOrder>>
  if (!repeat) await writeAuditLog(req, { module: 'inventory', action: 'UPDATE', entityType: 'JobWorkOrder', entityId: req.params.orderId, after: { settled: r, lines: body.lines } })
  const words = (xs: Array<{ name: string; uom: string; qty: number }>) => xs.map((x) => `${x.qty.toLocaleString('en-IN')} ${x.uom} ${x.name}`).join(', ')
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      [
        `${r.written.map((w) => w.returnNumber).join(', ')}: settled with ${r.jobWorker}.`,
        r.used.length ? `Used in the pieces back: ${words(r.used)}.` : null,
        r.returned.length ? `Returned: ${words(r.returned)}.` : null,
        r.consumed.length ? `Consumed beyond the allowance: ${words(r.consumed)}.` : null,
        r.lost.length ? `Short: ${words(r.lost)}${r.theyPay ? ' — the job worker pays: it is on the Settle list for a debit note' : ''}.` : null,
        repeat ? '(That was the same request again: nothing more was saved.)' : null,
      ]
        .filter(Boolean)
        .join(' '),
    data: r,
    repeat,
  })
})

router.post('/orders/:id/job-work/garments/inspect', requirePermission('inventory', 'create'), async (req: AuthRequest, res) => {
  const data = inspectGarmentsSchema.parse(req.body)
  const userId = req.user!.id
  const { result, repeat } = await runLong((tx) =>
    onceFor(tx, requestIdOf(req.body), 'MO_GARMENTS_QC', userId, async () => (await inspectGarments(tx, req.params.id, data, userId)) as unknown as Prisma.InputJsonValue),
  )
  const q = result as unknown as Awaited<ReturnType<typeof inspectGarments>>
  if (!repeat) await writeAuditLog(req, { module: 'inventory', action: 'UPDATE', entityType: 'JobWorkPiecesLine', entityId: req.params.id, after: { ...q, lines: data.lines } })
  const n = (x: number) => x.toLocaleString('en-IN')
  const said = [
    q.passed && `${n(q.passed)} passed`,
    q.bGrade && `${n(q.bGrade)} B-grade`,
    q.rejected && `${n(q.rejected)} rejected`,
    q.damaged && `${n(q.damaged)} damaged`,
  ].filter(Boolean)
  res.status(repeat ? 200 : 201).json({
    success: true,
    message:
      [
        said.length ? `${said.join(', ')}: on the floor at ${q.stage} as ${q.bundles.length} bundle${q.bundles.length === 1 ? '' : 's'}. Print their stickers and scan them on.` : null,
        q.rework ? `${n(q.rework)} for rework: still due from ${q.jobWorker ?? 'the job worker'}.` : null,
        q.proposed ? `${n(q.proposed)} they pay for: on the Settle list for a debit note.` : null,
        q.unpriced ? `${n(q.unpriced)} they pay for could not be valued (no value on what went out): raise that debit note by hand.` : null,
        repeat ? '(That was the same request again: nothing more was saved.)' : null,
      ]
        .filter(Boolean)
        .join(' '),
    data: q,
    repeat,
  })
})

router.get('/orders/:id/cost-sheet', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  if (!userCan(req.user, 'purchase', 'view')) throw new AppError('The cost sheet shows what material and job work cost: it needs access to purchase.', 403, 'NO_MONEY')
  res.json({ success: true, data: await moCostSheet(prisma, req.params.id) })
})

router.get('/orders/:id', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  // A BOM approved after the order was made is picked up now.
  await attachLateBoms(prisma, req.params.id)
  const order = await prisma.manufacturingOrder.findUnique({ where: { id: req.params.id }, include: moInclude })
  if (!order) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const [editBlock, detailsBlock, stages, lines, howMadeFixed, jobWorkOrderCount] = await Promise.all([
    moEditBlock(prisma, order),
    moDetailsBlock(prisma, order),
    moStages(prisma, [{ ...order, soStatus: order.so?.status ?? null }]),
    Promise.all(
      order.lines.map(async (l) => ({
        ...l,
        // A line's draft BOM, still waiting for approval, to open and approve from this screen too.
        draft: await findDraftBom(prisma, l.style.id, l.color),
        // The style's currently approved BOM, so a line stuck on one just made obsolete can be offered it.
        current: await findBom(prisma, l.style.id, l.color),
        // The finished item its pieces are booked in as: an order line's own, or — a direct line has
        // none — the one its style and colour already match (shapeDirectLines picked a line against it the same way).
        item: l.soLine?.item ?? (l.soLineId ? null : await directFinishedItem(prisma, l.style.id, l.color)),
      })),
    ),
    // Something has gone out to a job worker: how it is made stays as it is (job work design Part 2).
    howMadeBlock(prisma, order.id),
    prisma.jobWorkOrder.count({ where: { moId: order.id, status: { not: 'CANCELLED' } } }),
  ])
  // The complete outsource's rate is a cost: for those who may see costs (the form then leaves it as it is).
  const outsourceRate = maySeeCosts(req.user) ? order.outsourceRate : null
  res.json({ success: true, data: { ...order, outsourceRate, lines, editBlock, detailsBlock, howMadeFixed, jobWorkOrderCount, stage: stages.get(order.id)?.stage ?? order.status } })
})

/**
 * PATCH /api/production/orders/:id/lines/:lineId/bom — a line stuck on a BOM
 * version that is now obsolete takes the style's current approved one
 * instead (17 Dec 2026, the owner: approving a revision never moves an
 * order onto it on its own — this is that, done by hand, by whoever asked
 * for it). Refused once work has really started (see moEditBlock), the same
 * as any other plan change.
 */
router.patch('/orders/:id/lines/:lineId/bom', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { bomId } = z.object({ bomId: z.string().min(1) }).parse(req.body)
  const { before, after, version } = await prisma.$transaction(async (tx) => {
    const before = await tx.manufacturingOrder.findUnique({ where: { id: req.params.id }, include: moInclude })
    if (!before) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
    const block = await moEditBlock(tx, before)
    if (block) throw new AppError(block, 409, 'MO_STARTED')
    const line = before.lines.find((l) => l.id === req.params.lineId)
    if (!line) throw new AppError('That line is not on this order', 404, 'NOT_FOUND')
    const current = await findBom(tx, line.styleId, line.color)
    if (!current || current.id !== bomId) throw new AppError('That is no longer the style’s current approved BOM. Close this and open it again.', 409, 'BOM_NOT_CURRENT')
    await tx.mOLine.update({ where: { id: line.id }, data: { bomId: current.id } })
    const after = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: before.id }, include: moInclude })
    return { before, after, version: current.version }
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: after.id, before, after })
  res.json({ success: true, message: `${before.moNumber}: that colour now takes its materials from BOM v${version}.`, data: after })
})

/** GET /api/production/orders/:id/history — who changed what on it, and when, newest first. */
router.get('/orders/:id/history', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await moHistory(prisma, req.params.id) })
})

/** GET /api/production/orders/:id/journey — the whole order's story, quotation to sales order to this MO, oldest first. */
router.get('/orders/:id/journey', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await orderJourney(prisma, req.params.id) })
})

/** Raises a manufacturing order inside the caller's transaction. Exported for the checks that roll it back. */
export async function createMo(tx: Prisma.TransactionClient, data: z.infer<typeof createMoSchema>, userId: string) {
  // From a sales order, its lines; direct, the styles picked, under a brand of our own.
  const { so, total, create } = data.soId ? await shapeLines(tx, data.soId, data) : { so: null, ...(await shapeDirectLines(tx, data)) }
  const own = so ? null : await ownBrand(tx, data.brandId!)
  const brandId = so ? so.brandId : own!.id
  // One brand per order: a direct order's styles are all its brand's (or a customer's, or none).
  if (own) await assertOneBrand(tx, own, data.lines.map((l, i) => ({ styleId: l.styleId, label: `Line ${i + 1}` })), 'production order')
  const purpose = so ? 'ORDER' : (data.purpose ?? 'STOCK')
  const customerId = purpose === 'CUSTOMER' ? (await directCustomer(tx, data.customerId!)).id : null
  // Whose material: the sales order's, or on a direct order for a customer, as picked (31 Dec 2026).
  const materialSource = so ? so.materialSource : purpose === 'CUSTOMER' ? (data.materialSource ?? null) : null
  // Chosen, never assumed (owner, 2 Jan 2027): a direct order for a customer says whose material it is (isJobWork is
  // the older way of saying it).
  if (!so && purpose === 'CUSTOMER' && !materialSource && data.isJobWork === undefined) throw new AppError("Pick whose material it is: ours, the customer's, or mixed.", 400, 'NO_MATERIAL_SOURCE')
  // Job work: the sales order's, or on a direct order for a customer, as picked (the material source decides it).
  const isJobWork = so ? so.isJobWork : purpose === 'CUSTOMER' && (materialSource ? materialSource !== 'OURS' : data.isJobWork === true)
  // The customer's brand, a reference only: as picked, else (from a sales order) the order's.
  const outsideBrandId = data.outsideBrandId
    ? (await outsideBrand(tx, data.outsideBrandId)).id
    : data.outsideBrandId === undefined && so
      ? ((await tx.salesOrder.findUnique({ where: { id: so.id }, select: { outsideBrandId: true } }))?.outsideBrandId ?? null)
      : null
  const howMade = await howMadeData(tx, data)
  // Every check first: a refused order takes no number.
  // The brand's prefix on the one MO count (lib/brandNumber).
  const moNumber = await nextBrandDocumentNumber(tx, 'MO', brandId, new Date())
  const mo = await tx.manufacturingOrder.create({
    data: {
      moNumber,
      soId: so?.id ?? null,
      brandId,
      outsideBrandId,
      purpose,
      customerId,
      isJobWork,
      materialSource,
      ...howMade,
      // Our piece tags on for an own-brand order; a customer-brand or job-work order carries the customer's stickers.
      tagGarments: ownBrandOrder({ isJobWork, outsideBrandId }),
      plannedStartDate: data.plannedStartDate ?? null,
      plannedEndDate: data.plannedEndDate ?? so?.deliveryDate ?? null,
      totalPlannedQty: total,
      notes: data.notes ?? null,
      createdById: userId,
      lines: { create },
    },
  })
  await bomJobWorkIfEmpty(tx, mo.id)
  await setOutsideProcesses(tx, mo.id, howMade.makeMode, data.outsideProcesses)
  // Its own copy of the routing's steps, checked against the styles it makes.
  if (data.routingId) await applyRouting(tx, mo.id, data.routingId)
  if (data.release) await release(tx, mo.id)
  return tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, include: moInclude })
}

/**
 * Each line's finished-good item, for the preview — the sales order's own
 * where there is one, else the style's matching colour variant (18 Dec 2026,
 * same resolution the Manufacturing Orders list uses for its own rows).
 */
async function resolveLineItems(lines: Array<{ color: string; style: { id: string }; soLine: { item: { code: string; name: string } } | null }>) {
  const needed = [...new Set(lines.filter((l) => !l.soLine?.item).map((l) => l.style.id))]
  const found = needed.length
    ? await prisma.item.findMany({ where: { styleId: { in: needed }, type: 'FINISHED_GOOD' }, select: { styleId: true, color: true, code: true, name: true } })
    : []
  return lines.map((l) => l.soLine?.item ?? found.find((i) => i.styleId === l.style.id && i.color === l.color) ?? null)
}

/**
 * The order's summary for the on-screen preview (16 Dec 2026, preview before
 * save): there is no printed sheet for a manufacturing order, so this is a
 * plain card, not a document — what will be saved, in the same window and
 * under the same rules as every other form.
 */
async function moSummary(mo: Awaited<ReturnType<typeof createMo>>, opts: { numberGiven: boolean; changes?: string[]; willRelease: boolean }) {
  const items = await resolveLineItems(mo.lines)
  return {
    mo: {
      ...mo,
      moNumber: opts.numberGiven ? mo.moNumber : PREVIEW_NUMBER,
      lines: mo.lines.map((l, i) => ({ ...l, itemCode: items[i]?.code ?? null, itemName: items[i]?.name ?? null })),
    },
    changes: opts.changes ?? null,
    willRelease: opts.willRelease,
  }
}

/**
 * POST /api/production/orders/preview — a new order's summary, before it is
 * saved: the save's own transaction runs and is rolled back (lib/dryRun), so
 * nothing is kept — no order, no job cards, no number. What the save would
 * refuse is refused here, before the preview. Its number reads "Assigned on
 * save".
 */
router.post('/orders/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createMoSchema.parse(req.body)
  await assertNotSavedAlready(req.body, 'MO_CREATE')
  const mo = await dryRun((tx) => createMo(tx, data, req.user!.id))
  res.json({ success: true, data: await moSummary(mo, { numberGiven: false, willRelease: mo.status === 'RELEASED' }) })
})

/**
 * POST /api/production/orders/:id/preview — a draft's summary once changed
 * (and released, if asked), before it is saved: the edit runs and is rolled
 * back the same way. The order keeps its own number unless the edit itself
 * gives it a new one (a direct draft moved to another brand); only that new
 * number reads "Assigned on save".
 */
// An edit always sets the lines and routing to what the form now holds (not adding to what was
// there), so a repeat lands on the same state: no requestId/ALREADY_SAVED needed, unlike a create.
router.post('/orders/:id/preview', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = moBodySchema.parse(req.body)
  const release = Boolean((req.body as { release?: unknown }).release)
  const { before, after } = await dryRun(async (tx) => {
    const r = await editMo(tx, req.params.id, data)
    if (release && r.after.status === 'DRAFT') return { before: r.before, after: await releaseMo(tx, req.params.id) }
    return r
  })
  res.json({
    success: true,
    data: await moSummary(after, { numberGiven: after.moNumber === before.moNumber, changes: moChanges(before, after), willRelease: after.status === 'RELEASED' && before.status !== 'RELEASED' }),
  })
})

// POST /api/production/orders
router.post('/orders', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createMoSchema.parse(req.body)
  // A double click or a retry after a lost answer saves it once (16 Dec 2026): the form sends one request id
  // until it saves, and a repeat reads back the same order rather than making a second.
  const { doc: mo, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'MO_CREATE',
    userId: req.user?.id ?? null,
    make: (tx) => createMo(tx, data, req.user!.id),
    load: (id) => prisma.manufacturingOrder.findUniqueOrThrow({ where: { id }, include: moInclude }),
  })
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'ManufacturingOrder', entityId: mo.id, after: mo })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${mo.moNumber} ${mo.status === 'RELEASED' ? 'released to the floor' : 'saved as a draft'}: ${mo.totalPlannedQty.toLocaleString('en-IN')} pcs for ${madeFor(mo)}.${repeat ? ' (That was the same request again: nothing more was saved.)' : ''}`,
    data: mo,
    repeat,
  })
})

/**
 * Why a manufacturing order can no longer be changed, or null when it can.
 *
 * Its plan stays open, released or not and with requisitions raised or not,
 * until work has really started on it: material issued from the store to
 * it, cutting recorded, opening pieces placed on the floor, pieces packed, or
 * the order finished. After that the floor is working to the plan as it stands.
 */
export async function moEditBlock(db: Prisma.TransactionClient | typeof prisma, mo: { id: string; moNumber: string; status: string }) {
  if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') return `${mo.moNumber} is ${mo.status.toLowerCase()}, so it can no longer be changed.`
  const order = await db.manufacturingOrder.findUnique({ where: { id: mo.id }, select: { so: { select: { soNumber: true, status: true, shortClosedAt: true } } } })
  if (order?.so && !(PLANNABLE_ORDER_STATUSES as readonly string[]).includes(order.so.status)) {
    const word = order.so.shortClosedAt ? 'short-closed' : order.so.status.toLowerCase().replace(/_/g, ' ')
    return `${order.so.soNumber} is ${word}, so nothing more is planned for it and ${mo.moNumber} can no longer be changed.`
  }
  const issued = await db.materialRequisition.findFirst({
    where: { moId: mo.id, lines: { some: { issuedQty: { gt: 0 } } } },
    select: { mrNumber: true },
  })
  if (issued) return `The store has issued material to ${mo.moNumber} (${issued.mrNumber}), so its plan can no longer be changed.`
  const cut = await db.cuttingOrder.findFirst({ where: { moId: mo.id, status: { not: 'CANCELLED' } }, select: { cutOrderNumber: true, isOpening: true, madeOutside: true }, orderBy: { isOpening: 'asc' } })
  // Garments made by its job worker are on the floor (job work Part 4): the plan they were made to is fixed.
  if (cut?.madeOutside) return `Garments back from ${mo.moNumber}'s job worker are on the floor: its plan is fixed.`
  // An opening cut record is no cutting: its pieces were put on the floor at their stage (opening stock).
  if (cut?.isOpening) return `${mo.moNumber} has opening pieces on the floor: its plan is fixed.`
  if (cut) return `Cutting is recorded on ${mo.moNumber} (${cut.cutOrderNumber}), so its plan can no longer be changed.`
  const packed = await db.manufacturingOrder.count({ where: { id: mo.id, fgReceipts: { some: { cancelledAt: null } } } })
  if (packed) return `Pieces of ${mo.moNumber} are packed, so its plan can no longer be changed.`
  return null
}

/**
 * Why a manufacturing order's details can no longer be changed, or null when
 * they can.
 *
 * The details — its dates and note, each job card's lot no., metres, ratio
 * and the like, and a lay still with its cutting contractor — stay open after
 * material is issued and cutting has begun, until cutting is complete: every
 * planned piece cut, and no lay still out with a contractor. Its plan (pieces,
 * sizes, routing) closes earlier, when material is issued: see moEditBlock.
 */
export async function moDetailsBlock(
  db: Prisma.TransactionClient | typeof prisma,
  mo: { id: string; moNumber: string; status: string; totalPlannedQty: number; totalCutQty: number },
) {
  if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') return `${mo.moNumber} is ${mo.status.toLowerCase()}, so it can no longer be changed.`
  if (mo.totalPlannedQty > 0 && mo.totalCutQty >= mo.totalPlannedQty) {
    const withCutters = await db.cuttingOrder.count({ where: { moId: mo.id, status: 'IN_PROGRESS' } })
    if (!withCutters) return `Cutting is complete on ${mo.moNumber}, so its details can no longer be changed.`
  }
  return null
}

/**
 * PATCH /api/production/orders/:id — the plan changed: dates, notes, pieces,
 * routing. A draft, or a released order nothing has been issued to yet.
 */
/**
 * The changes `PATCH /orders/:id` makes, inside the caller's transaction: the
 * preview's dry run runs this same function and rolls it back (16 Dec 2026).
 */
export async function editMo(tx: Prisma.TransactionClient, id: string, data: z.infer<typeof moBodySchema>) {
  const before = await tx.manufacturingOrder.findUnique({ where: { id }, include: moInclude })
  if (!before) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const block = await moEditBlock(tx, before)
  if (block) throw new AppError(block, 409, 'MO_STARTED')
  // A direct order's lines are its styles; its brand and purpose may change with them.
  const { total, create } = before.soId ? await shapeLines(tx, before.soId, data, before.id) : await shapeDirectLines(tx, data)
  // Released, each line keeps the BOM version it went to the floor with
  // (12 Dec 2026); a line added now takes the one approved now, and must have one.
  if (before.status !== 'DRAFT') {
    const lacking: string[] = []
    for (const c of create) {
      const same = (l: { styleId: string; color: string | null }) => l.styleId === c.styleId && (l.color ?? '').trim().toLowerCase() === (c.color ?? '').trim().toLowerCase()
      const was = before.lines.find((l) => same(l) && l.bomId)
      if (was?.bomId) c.bomId = was.bomId
      // A line it already had keeps what it had (an MO released before BOMs were required may have none).
      else if (before.lines.some(same)) c.bomId = null
      else if (!c.bomId) lacking.push(c.color ? `${c.color}` : 'a line')
    }
    if (lacking.length) {
      throw new AppError(`${before.moNumber} is released, so every line needs an approved BOM; ${lacking.join(', ')} has none. Approve one in Masters → Bill of Materials first.`, 409, 'NO_APPROVED_BOM')
    }
  }
  if (!before.soId) {
    // One brand per order, against the brand it is (or is being changed) to.
    const brand = data.brandId
      ? await ownBrand(tx, data.brandId)
      : await tx.brand.findUniqueOrThrow({ where: { id: before.brandId }, select: { id: true, name: true } })
    await assertOneBrand(tx, brand, data.lines.map((l, i) => ({ styleId: l.styleId, label: `Line ${i + 1}` })), 'production order')
  }
  const purpose = data.purpose ?? before.purpose
  const direct = !before.soId
    ? {
        ...(data.brandId ? { brandId: (await ownBrand(tx, data.brandId)).id } : {}),
        ...(data.purpose ? { purpose: data.purpose } : {}),
        // For a customer: the one picked (or kept); for stock or samples, none.
        customerId:
          purpose === 'CUSTOMER'
            ? (await directCustomer(tx, data.customerId ?? before.customerId ?? (() => { throw new AppError('Pick the customer it is made for', 400, 'NO_CUSTOMER') })())).id
            : null,
      }
    : {}
  if (!before.soId) {
    if ((data.isJobWork || (data.materialSource && data.materialSource !== 'OURS')) && purpose !== 'CUSTOMER') {
      throw new AppError("Only an order made for a customer can be made from the customer's material.", 400, 'JOB_WORK_NEEDS_CUSTOMER')
    }
    // Whose material: as picked, else kept; it decides isJobWork (31 Dec 2026). Not for a customer: none.
    const materialSource = purpose === 'CUSTOMER' ? (data.materialSource !== undefined ? data.materialSource : before.materialSource) : null
    // Turned into an order for a customer: whose material is picked too. One from before keeps how it reads.
    if (purpose === 'CUSTOMER' && before.purpose !== 'CUSTOMER' && !materialSource && data.isJobWork === undefined) throw new AppError("Pick whose material it is: ours, the customer's, or mixed.", 400, 'NO_MATERIAL_SOURCE')
    const isJobWork = purpose === 'CUSTOMER' && (materialSource ? materialSource !== 'OURS' : (data.isJobWork ?? before.isJobWork))
    // The customer's material already asked for on it stays theirs: it may not
    // be left on an order that is no longer their job work.
    if (before.isJobWork && (!isJobWork || ('customerId' in direct ? direct.customerId : null) !== before.customerId)) {
      const asked = await tx.materialRequisition.findFirst({
        where: { moId: before.id, status: { not: 'REJECTED' }, closedAt: null, lines: { some: { ownership: 'CUSTOMER_OWNED' } } },
        select: { mrNumber: true },
      })
      if (asked) {
        throw new AppError(
          `${asked.mrNumber} asks for ${before.customer?.name ?? 'the customer'}'s material for ${before.moNumber}, so it stays their job work. Close or reject that requisition first.`,
          409,
          'CUSTOMER_MATERIAL_ASKED',
        )
      }
    }
    Object.assign(direct, { isJobWork, materialSource })
  }
  // How it's made: fixed once anything has gone out to a job worker on the order.
  const howMade = await howMadeData(tx, data, before)
  const howMadeChanged =
    'makeMode' in howMade &&
    (howMade.makeMode !== before.makeMode ||
      howMade.outsourceJobWorkerId !== before.outsourceJobWorkerId ||
      ('outsourceRate' in howMade && (howMade.outsourceRate ?? null) !== (before.outsourceRate == null ? null : Number(before.outsourceRate))))
  if (howMadeChanged && howMade.makeMode !== before.makeMode) await assertHowMadeOpen(tx, before.id)
  await tx.mOLine.deleteMany({ where: { moId: before.id } })
  await tx.manufacturingOrder.update({
    where: { id: before.id },
    data: {
      ...howMade,
      plannedStartDate: data.plannedStartDate ?? null,
      plannedEndDate: data.plannedEndDate ?? null,
      notes: data.notes ?? null,
      totalPlannedQty: total,
      // The outside brand as sent: none clears it; left out, kept.
      ...(data.outsideBrandId !== undefined ? { outsideBrandId: data.outsideBrandId ? (await outsideBrand(tx, data.outsideBrandId)).id : null } : {}),
      ...direct,
      lines: { create },
    },
  })
  // Filled from the BOM counts as a change: the stages take the job worker below.
  const filledFromBom = await bomJobWorkIfEmpty(tx, before.id)
  const outsideChanged = await setOutsideProcesses(tx, before.id, howMade.makeMode, data.outsideProcesses)
  // Our tags follow: off for an order now under a customer's brand or job work (refused once its pieces carry them),
  // on for one that has become ours.
  await applyTagRule(tx, before.id, ownBrandOrder(before))
  // A direct draft moved to another brand takes that brand's prefix.
  if (!before.soId && data.brandId) await rebrandDraftMos(tx, { id: before.id }, data.brandId)
  // A different routing is copied afresh; the same one is checked against
  // the lines as they now are; none takes the route off.
  if (data.routingId === null) {
    await tx.mOStep.deleteMany({ where: { moId: before.id } })
    await tx.manufacturingOrder.update({ where: { id: before.id }, data: { routingId: null, routingVersion: null } })
  } else if (data.routingId && data.routingId !== before.routingId) {
    await applyRouting(tx, before.id, data.routingId)
  } else if (before.routingId) {
    const routing = await tx.routing.findUniqueOrThrow({ where: { id: before.routingId }, select: { code: true, styleId: true, category: true, style: { select: { code: true } } } })
    const problem = routingProblem(routing, await stylesOfMo(tx, before.id))
    if (problem) throw new AppError(`${routing.code} no longer suits these lines. ${problem}`, 400, 'ROUTING_DOES_NOT_FIT')
    // Its stages follow a new choice (or a new job worker for the complete outsource).
    if (howMadeChanged || outsideChanged || filledFromBom) await applyMakePlan(tx, before.id)
  }
  // Its open Job Work Out requests no longer ask for what it no longer needs (its material changed, say).
  await dropStaleRequestLinesOfMo(tx, before.id)
  const after = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: before.id }, include: moInclude })
  return { before, after }
}

router.patch('/orders/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = moBodySchema.parse(req.body)
  const { before, after } = await prisma.$transaction((tx) => editMo(tx, req.params.id, data), { timeout: 30_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: after.id, before, after })
  const waiting = await prisma.materialRequisition.findMany({
    where: { moId: after.id, closedAt: null, status: { in: ['PENDING', 'APPROVED'] } },
    select: { mrNumber: true },
  })
  const note = waiting.length
    ? ` ${waiting.map((m) => m.mrNumber).join(', ')} ${waiting.length === 1 ? 'was' : 'were'} raised for the plan before: check ${waiting.length === 1 ? 'it' : 'them'} against Materials, which shows what is still to ask for.`
    : ''
  const changes = moChanges(before, after)
  const said = changes.length
    ? `: ${changes.slice(0, 4).join('; ')}${changes.length > 4 ? `; and ${changes.length - 4} more (see History)` : ''}`
    : ', nothing changed'
  res.json({ success: true, message: `${after.moNumber} saved${said}.${note}`, data: after })
})

/**
 * GET /api/production/orders/:id/details — what can still be changed on an
 * order once its plan is fixed: its dates and note, each job card's details,
 * and the lays still with cutting contractors, with the fabric issued to it.
 */
router.get('/orders/:id/details', requirePermission(MODULE, 'view'), async (req, res) => {
  const mo = await prisma.manufacturingOrder.findUnique({
    where: { id: req.params.id },
    select: { id: true, moNumber: true, status: true, totalPlannedQty: true, totalCutQty: true, plannedStartDate: true, plannedEndDate: true, notes: true },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  const [planBlock, detailsBlock, jobCards, prep] = await Promise.all([
    moEditBlock(prisma, mo),
    moDetailsBlock(prisma, mo),
    prisma.jobCard.findMany({
      where: { moId: mo.id },
      orderBy: { jobCardNumber: 'asc' },
      select: {
        id: true,
        jobCardNumber: true,
        orderNo: true,
        projectId: true,
        description: true,
        fabricQuality: true,
        designNo: true,
        lotNo: true,
        meters: true,
        average: true,
        ratio: true,
        notes: true,
        moLine: { select: { color: true, style: { select: { code: true } } } },
      },
    }),
    cuttingPrep(prisma, mo.id),
  ])
  res.json({
    success: true,
    data: {
      ...mo,
      planBlock,
      detailsBlock,
      jobCards,
      // Only the lays still out: one that has come back cut is done.
      cuttingIssues: prep.cuttings
        .filter((c) => c.status === 'IN_PROGRESS')
        .map((c) => {
          const line = prep.lines.find((l) => l.id === c.moLineId)
          const mine = breakupOf(c.plannedBreakup)
          return {
            id: c.id,
            cutOrderNumber: c.cutOrderNumber,
            moLineId: c.moLineId,
            cutterName: c.cutterName,
            issuedOn: c.cutDate,
            lotNo: c.lotNo,
            ratio: c.ratio,
            noOfLayers: c.noOfLayers,
            fabricItemId: c.fabricItemId,
            fabricGiven: c.fabricIssued,
            plannedPieces: c.plannedPieces,
            notes: c.notes,
            /*
             * Its pieces by size, beside what each size is to make and has had
             * cut. The screen takes off what the other lays here hold — every
             * lay still out is in this list — as the server does when it checks.
             */
            sizes: (line?.sizes ?? []).map((z) => ({ sizeId: z.sizeId, code: z.code, toMake: z.planned, cut: z.cut, qty: Number(mine[z.sizeId] ?? 0) })),
            // A colour without sizes: its pieces as one number, against the same totals.
            line: line ? { toMake: line.totalQty, cut: line.cut } : null,
            // A colour-wise BOM (21 Dec 2026): the colour and its own fabrics, cut from them only (or another with a reason).
            colour: line?.color ?? null,
            ownFabrics: line?.ownFabrics ?? null,
            ownFabricCodes: line?.ownFabricCodes ?? [],
          }
        }),
      fabrics: prep.fabrics
        .filter((f) => f.issued > 0)
        // What is left to give of it: issued, less used and wasted, less what cutters hold on lays still out.
        .map((f) => ({ itemId: f.itemId, code: f.code, name: f.name, designNo: f.designNo, color: f.color, styleId: f.styleId, uom: f.uom, free: f.free })),
    },
  })
})

const moDetailsSchema = z
  .object({
    plannedStartDate: z.coerce.date().optional().nullable(),
    plannedEndDate: z.coerce.date().optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    jobCards: z.array(jobCardSchema.extend({ id: z.string().min(1) })).max(100).optional(),
    cuttingIssues: z.array(cutterIssueDetailsSchema).max(100).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.plannedStartDate && d.plannedEndDate && d.plannedEndDate < d.plannedStartDate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['plannedEndDate'], message: 'It cannot finish before it starts' })
    }
  })

/**
 * PATCH /api/production/orders/:id/details — the details changed, after the
 * plan is fixed and until cutting is complete: dates, note, job card details,
 * and the lays still with cutting contractors. All in one go, or none.
 */
router.patch('/orders/:id/details', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = moDetailsSchema.parse(req.body)
  const { before, after, lays } = await prisma.$transaction(
    async (tx) => {
      const before = await tx.manufacturingOrder.findUnique({ where: { id: req.params.id }, include: moInclude })
      if (!before) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
      const block = await moDetailsBlock(tx, before)
      if (block) throw new AppError(block, 409, 'CUTTING_DONE')
      await tx.manufacturingOrder.update({
        where: { id: before.id },
        data: {
          ...(data.plannedStartDate !== undefined ? { plannedStartDate: data.plannedStartDate } : {}),
          ...(data.plannedEndDate !== undefined ? { plannedEndDate: data.plannedEndDate } : {}),
          ...(data.notes !== undefined ? { notes: data.notes?.trim() || null } : {}),
        },
      })
      for (const card of data.jobCards ?? []) {
        const mine = await tx.jobCard.findFirst({ where: { id: card.id, moId: before.id }, select: { id: true } })
        if (!mine) throw new AppError(`That work card is not on ${before.moNumber}`, 404, 'NOT_FOUND')
        const { id, ...fields } = card
        await updateJobCard(tx, id, fields)
      }
      const mayApprove = userCan(req.user, MODULE, 'approve')
      // Lays saved together are each checked against what the others will hold after this save.
      const saving = piecesBeingSaved(data.cuttingIssues ?? [])
      const lays: Array<{ was: unknown; now: { id: string } }> = []
      for (const issue of data.cuttingIssues ?? []) {
        const was = await tx.cuttingOrder.findUnique({ where: { id: issue.id } })
        lays.push({ was, now: await updateCutterIssue(tx, before.id, issue, { mayApprove, saving }) })
      }
      const after = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: before.id }, include: moInclude })
      return { before, after, lays }
    },
    { timeout: 30_000 },
  )
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: after.id, before, after })
  // Each lay on its own too: its pieces can change here, and who changed them should show.
  for (const l of lays) await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CuttingOrder', entityId: l.now.id, before: l.was, after: l.now })
  const parts = [
    data.plannedStartDate !== undefined || data.plannedEndDate !== undefined || data.notes !== undefined ? 'dates and note' : null,
    data.jobCards?.length ? `${data.jobCards.length} work card${data.jobCards.length === 1 ? '' : 's'}` : null,
    data.cuttingIssues?.length ? `${data.cuttingIssues.length} lay${data.cuttingIssues.length === 1 ? '' : 's'} with cutting contractors` : null,
  ].filter(Boolean)
  res.json({ success: true, message: `${after.moNumber} details saved${parts.length ? `: ${parts.join(', ')}` : ''}.`, data: after })
})

/** Releases a draft inside the caller's transaction. */
export async function releaseMo(tx: Prisma.TransactionClient, id: string) {
  const mo = await tx.manufacturingOrder.findUnique({ where: { id }, select: { id: true, moNumber: true, status: true, soId: true } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.status !== 'DRAFT') throw new AppError(`${mo.moNumber} is already ${mo.status.toLowerCase()}`, 409, 'NOT_DRAFT')
  await assertNotCancelling(tx, mo.soId, `${mo.moNumber} is not released`)
  if (mo.soId) {
    const so = await tx.salesOrder.findUniqueOrThrow({ where: { id: mo.soId }, select: { soNumber: true, status: true } })
    if (!(PLANNABLE_ORDER_STATUSES as readonly string[]).includes(so.status)) {
      throw new AppError(`${so.soNumber} is ${so.status.toLowerCase().replace(/_/g, ' ')}, so it cannot be released`, 409, 'ORDER_NOT_OPEN')
    }
  }
  await release(tx, mo.id)
  return tx.manufacturingOrder.findUniqueOrThrow({ where: { id: mo.id }, include: moInclude })
}

// POST /api/production/orders/:id/release
// ─── Direct orders: for stock or samples ─────────────────────

/** GET /direct/styles — the styles a direct order can make: on, and out of sampling. */
router.get('/direct/styles', requirePermission(MODULE, 'view'), async (_req, res) => {
  const styles = await prisma.style.findMany({
    where: { isActive: true, stage: { not: 'DEVELOPMENT' } },
    select: { id: true, code: true, name: true, brandType: true, brandId: true, brand: { select: { name: true, type: true } }, colors: true },
    orderBy: { code: 'asc' },
  })
  res.json({ success: true, data: styles })
})

/**
 * GET /direct/styles/:id — one style as a direct order's line needs it: its
 * size run, and by colour the finished item its pieces are booked in as and
 * the approved BOM it is made to.
 */
router.get('/direct/styles/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const st = await prisma.style.findUnique({
    where: { id: req.params.id },
    select: { id: true, code: true, name: true, brandType: true, brandId: true, colors: true, sizeGroupId: true },
  })
  if (!st) throw new AppError('That style does not exist', 404, 'NOT_FOUND')
  const [sizes, items, offItems] = await Promise.all([
    st.sizeGroupId ? prisma.size.findMany({ where: { sizeGroupId: st.sizeGroupId }, select: { id: true, code: true }, orderBy: { sequence: 'asc' } }) : [],
    prisma.item.findMany({ where: { styleId: st.id, type: 'FINISHED_GOOD', isActive: true, variants: { none: {} } }, select: { id: true, code: true, name: true, color: true } }),
    // A colour's item switched off in Items & Products: it still holds the colour, so the order offers to switch it on.
    prisma.item.findMany({ where: { styleId: st.id, type: 'FINISHED_GOOD', isActive: false, variants: { none: {} } }, select: { id: true, code: true, name: true, color: true } }),
  ])
  // Who switched each off, and when, from the record of changes, where it is there.
  const offLogs = offItems.length
    ? await prisma.auditLog.findMany({
        where: { entityId: { in: offItems.map((i) => i.id) } },
        orderBy: { createdAt: 'desc' },
        select: { entityId: true, before: true, after: true, createdAt: true, user: { select: { name: true } } },
      })
    : []
  const offBy = (id: string) => {
    const log = offLogs.find((l) => l.entityId === id && (l.after as { isActive?: unknown } | null)?.isActive === false && (l.before as { isActive?: unknown } | null)?.isActive !== false)
    return log ? { by: log.user?.name ?? null, at: log.createdAt } : null
  }
  const sameColour = (c: string | null, color: string) => (c ?? '').trim().toLowerCase() === color.trim().toLowerCase()
  const colours = await Promise.all(
    (st.colors.length ? st.colors : ['']).map(async (color) => {
      const item = items.find((i) => sameColour(i.color, color)) ?? null
      const off = item ? null : (offItems.find((i) => sameColour(i.color, color)) ?? null)
      const bom = await findBom(prisma, st.id, color || null)
      // A BOM still waiting for approval, to open from the order and approve there.
      const draft = await findDraftBom(prisma, st.id, color || null)
      return {
        color,
        item: item && { id: item.id, code: item.code, name: item.name },
        offItem: off && { id: off.id, code: off.code, name: off.name, off: offBy(off.id) },
        bom,
        draft,
      }
    }),
  )
  res.json({ success: true, data: { style: { id: st.id, code: st.code, name: st.name, brandType: st.brandType }, sizes, colours } })
})

/**
 * GET /direct/item-template?styleId=&colour= — what the item form starts at
 * for a style's colour with no finished item yet: like the style's other
 * colours (category, unit, HSN), or the finished-goods category that is
 * plainly the style's; its rate the cost per piece of the style's approved
 * BOM for that colour (else its colourless one), so it matches the costing —
 * none when it has no approved BOM with a cost. `rateFrom` says which BOM.
 * Only a suggestion: the item is added on the Items & Products form itself,
 * under its own permission, every field there to check.
 */
router.get('/direct/item-template', requirePermission(MODULE, 'view'), async (req, res) => {
  const styleId = text(req.query.styleId)
  const colour = text(req.query.colour) ?? ''
  if (!styleId) throw new AppError('Pick the style', 400, 'NO_STYLE')
  const style = await prisma.style.findUnique({ where: { id: styleId }, select: { id: true, code: true, name: true, category: true, colors: true } })
  if (!style) throw new AppError('That style does not exist', 404, 'NOT_FOUND')
  const color = style.colors.find((c) => c.trim().toLowerCase() === colour.toLowerCase()) ?? colour
  const found = await garmentTemplate(style)
  const values: Record<string, unknown> = { group: 'FINISHED_GOODS', name: `${style.name}${color ? ` — ${color}` : ''}`, styleId: style.id, color }
  let copiedFrom: string | null = null
  if (!('needCategory' in found)) {
    const t = found.template
    const cat = await prisma.itemCategory.findUnique({ where: { id: t.categoryId }, select: { id: true, parentId: true } })
    Object.assign(values, {
      mainCategoryId: cat?.parentId ?? cat?.id,
      subCategoryId: cat?.parentId ? cat.id : undefined,
      uomId: t.uomId,
      hsnCode: t.hsnCode ?? undefined,
    })
    copiedFrom = found.copiedFrom
  } else {
    // No sub-category is plainly the style's (31 Dec 2026): the Finished Goods category when there is just one,
    // with its sub-category when it has just one, and the garment counted in pieces — every box still there to change.
    const mains = await prisma.itemCategory.findMany({
      where: { isActive: true, itemGroup: 'FINISHED_GOODS', parentId: null },
      select: { id: true, hsnCode: true, children: { where: { isActive: true }, select: { id: true, hsnCode: true } } },
    })
    if (mains.length === 1) {
      const sub = mains[0].children.length === 1 ? mains[0].children[0] : null
      values.mainCategoryId = mains[0].id
      if (sub) values.subCategoryId = sub.id
      const hsn = sub?.hsnCode ?? mains[0].hsnCode
      if (hsn) values.hsnCode = hsn
    }
    const pcs = await prisma.uOM.findFirst({ where: { symbol: { equals: 'pcs', mode: 'insensitive' } }, select: { id: true } })
    if (pcs) values.uomId = pcs.id
  }
  // The rate: the approved BOM's cost per piece, this colour's or the style's colourless one.
  const picked = await findBom(prisma, style.id, color || null)
  const bom = picked ? await prisma.bOM.findUnique({ where: { id: picked.id }, select: { id: true, version: true, color: true, costPerPiece: true, approvedAt: true, colourCosts: COLOUR_FIGURES } }) : null
  // This colour's own cost on a colour-wise BOM (21 Dec 2026), else the BOM's.
  const costOfColour = bom ? bomFiguresFor(bom, color || null).cost : null
  const rateFrom =
    bom && costOfColour != null
      ? { bomId: bom.id, style: style.code, version: bom.version, color: color || bom.color, costPerPiece: costOfColour, approvedAt: bom.approvedAt }
      : null
  if (rateFrom) values.standardRate = rateFrom.costPerPiece
  res.json({ success: true, data: { values, copiedFrom, rateFrom, bom: picked ? { version: picked.version, color: picked.color } : null } })
})

/** A direct order linked to a sales order, inside the caller's transaction (POST /orders/:id/link). Exported for the checks that roll it back. */
export async function linkMoToOrder(tx: Prisma.TransactionClient, moId: string, soId: string) {
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id: moId },
    select: {
      id: true,
      moNumber: true,
      status: true,
      soId: true,
      brandId: true,
      customerId: true,
      isJobWork: true,
      outsideBrandId: true,
      customer: { select: { name: true } },
      lines: { select: { id: true, styleId: true, color: true, totalQty: true, style: { select: { code: true } } } },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.soId) throw new AppError(`${mo.moNumber} is already for a sales order.`, 409, 'HAS_ORDER')
  if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}: its pieces are in stock, and go out on the order's challans from there.`, 409, 'MO_DONE')
  await assertNotCancelling(tx, soId, 'nothing more is planned for it')
  const { so, lines } = await orderForPlanning(tx, soId)
  if (!(PLANNABLE_ORDER_STATUSES as readonly string[]).includes(so.status)) {
    throw new AppError(so.status === 'DRAFT' ? `${so.soNumber} is still a draft. Confirm it first.` : `${so.soNumber} is ${so.status.toLowerCase().replace(/_/g, ' ')}, so nothing more is made for it.`, 409, 'ORDER_NOT_OPEN')
  }
  // Job work on both or on neither: what the MO makes is the customer's, or ours, either way.
  if (so.isJobWork !== mo.isJobWork) {
    throw new AppError(
      so.isJobWork
        ? `${so.soNumber} is job work, made from the customer's own material: ${mo.moNumber} is made from ours, so it cannot become it.`
        : `${mo.moNumber} is made from ${mo.customer?.name ?? 'the customer'}'s own material; ${so.soNumber} is not a job-work order, so it cannot be made for it.`,
      400,
      'JOB_WORK',
    )
  }
  if (mo.customerId && so.customerId !== mo.customerId) {
    throw new AppError(`${mo.moNumber} is made for ${mo.customer?.name}; ${so.soNumber} is ${so.customer.name}'s.`, 400, 'OTHER_CUSTOMER')
  }
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
  const matched = mo.lines.map((l) => {
    const line = lines.find((x) => x.style?.id === l.styleId && same(x.color, l.color))
    if (!line) throw new AppError(`${l.style.code}${l.color ? ` ${l.color}` : ''} is not on ${so.soNumber}, so ${mo.moNumber} cannot be made for it.`, 400, 'NOT_ON_ORDER')
    return { l, line }
  })
  // The order's brand becomes this one's: none of its styles may be another own brand's.
  await assertOneBrand(tx, { id: so.brandId, name: so.brand.name }, mo.lines.map((l) => ({ styleId: l.styleId, label: l.style.code })), 'order')
  for (const { l, line } of matched) await tx.mOLine.update({ where: { id: l.id }, data: { soLineId: line.soLineId } })
  // Whose material follows the order it now makes, as an MO raised from it copies it.
  await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { soId: so.id, brandId: so.brandId, materialSource: so.materialSource } })
  // A customer's brand on the sales order comes with it, as it does on an order made from that sales order; our
  // tags follow: switched off, or the link refused once its pieces carry them (garment.service applyTagRule).
  const theirs = (await tx.salesOrder.findUnique({ where: { id: so.id }, select: { outsideBrandId: true } }))?.outsideBrandId ?? null
  let tags: 'ON' | 'OFF' | null = null
  if (theirs && !mo.outsideBrandId) {
    await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { outsideBrandId: theirs } })
    tags = await applyTagRule(tx, mo.id, ownBrandOrder(mo))
  }
  // Still a draft, it takes the order's brand's prefix too.
  await rebrandDraftMos(tx, { id: mo.id }, so.brandId)
  // Pieces already tagged, still in the store: kept for the order.
  const kept = await tx.garment.updateMany({ where: { moId: mo.id, soId: null, status: { in: ['IN_STOCK', 'PACKED'] } }, data: { soId: so.id } })
  if (mo.status !== 'DRAFT') await tx.salesOrder.updateMany({ where: { id: so.id, status: 'CONFIRMED' }, data: { status: 'IN_PRODUCTION' } })
  const extra = matched.reduce((t, { l, line }) => t + Math.max(0, l.totalQty - line.remaining), 0)
  return { mo, so, kept: kept.count, extra, brandChanged: mo.brandId !== so.brandId, brand: so.brand.name, tags }
}

/**
 * POST /orders/:id/link — a direct order taken over by a sales order: each of
 * its lines to the order's line of the same finished item. It takes the
 * order's brand and shows its customer from then on; its pieces already
 * tagged are kept for the order. Pieces it makes beyond what the order still
 * needs go to stock, as they would have.
 */
router.post('/orders/:id/link', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { soId } = z.object({ soId: z.string().min(1, 'Pick the sales order') }).parse(req.body)
  const out = await prisma.$transaction((tx) => linkMoToOrder(tx, req.params.id, soId), { timeout: 30_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: out.mo.id, after: { linkedTo: out.so.soNumber, garmentsKept: out.kept } })
  if (out.tags) await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: out.mo.id, after: { tagGarments: out.tags === 'ON' } })
  res.json({
    success: true,
    message:
      `${out.mo.moNumber} is now made for ${out.so.soNumber} (${out.so.customer.name})` +
      `${out.brandChanged ? `, under ${out.brand}` : ''}` +
      `${out.kept ? `; ${out.kept} ${out.kept === 1 ? 'piece' : 'pieces'} already tagged kept for it` : ''}` +
      `${out.tags === 'OFF' ? "; garment tags switched off (the order's customer brand)" : ''}` +
      `${out.extra ? `. ${out.extra.toLocaleString('en-IN')} pcs more than the order still needs go to stock` : ''}.`,
  })
})

/**
 * GET /orders/:id/linkable — the sales orders a direct order can be made
 * for: open, job work exactly when the order is, with every style and colour
 * it makes on a line.
 */
router.get('/orders/:id/linkable', requirePermission(MODULE, 'view'), async (req, res) => {
  const mo = await prisma.manufacturingOrder.findUnique({ where: { id: req.params.id }, select: { soId: true, customerId: true, isJobWork: true, lines: { select: { styleId: true, color: true } } } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.soId) {
    res.json({ success: true, data: [] })
    return
  }
  const styleIds = [...new Set(mo.lines.map((l) => l.styleId))]
  const orders = await prisma.salesOrder.findMany({
    where: {
      status: { in: [...PLANNABLE_ORDER_STATUSES] },
      isJobWork: mo.isJobWork,
      cancelRequestedAt: null,
      // Made for a customer: only their orders.
      ...(mo.customerId ? { customerId: mo.customerId } : {}),
      lines: { some: { item: { styleId: { in: styleIds } } } },
    },
    select: {
      id: true,
      soNumber: true,
      deliveryDate: true,
      customer: { select: { name: true } },
      brand: { select: { name: true } },
      lines: { select: { item: { select: { styleId: true, color: true } } } },
    },
    orderBy: [{ deliveryDate: { sort: 'asc', nulls: 'last' } }, { orderDate: 'asc' }],
    take: 300,
  })
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
  res.json({
    success: true,
    data: orders
      .filter((o) => mo.lines.every((l) => o.lines.some((x) => x.item.styleId === l.styleId && same(x.item.color, l.color))))
      .map((o) => ({ id: o.id, soNumber: o.soNumber, customer: o.customer.name, deliveryDate: o.deliveryDate, brand: o.brand.name })),
  })
})

/**
 * GET /orders/:id/so-prefill — what to start a new sales order from, for a
 * direct order with no open order it can be made for yet (16 Dec 2026, the
 * owner: "Link to a sales order" had nowhere to go when none existed). Its
 * customer, brand and job-work flag, and a line for each style and colour it
 * makes, the finished item already resolved — so the order form opens filled
 * in rather than typed from nothing. Saving and confirming it there, "Link
 * to a sales order" then finds it, the same as any other open order.
 */
router.get('/orders/:id/so-prefill', requirePermission(MODULE, 'view'), async (req, res) => {
  const mo = await prisma.manufacturingOrder.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      moNumber: true,
      status: true,
      soId: true,
      customerId: true,
      brandId: true,
      outsideBrandId: true,
      isJobWork: true,
      lines: {
        select: {
          styleId: true,
          color: true,
          totalQty: true,
          style: { select: { code: true } },
          sizes: { select: { sizeId: true, qty: true }, orderBy: { size: { sequence: 'asc' } } },
        },
      },
    },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.soId) throw new AppError(`${mo.moNumber} is already for a sales order.`, 409, 'HAS_ORDER')
  if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}: its pieces are in stock, not on an order still to be made.`, 409, 'MO_DONE')
  const styleIds = [...new Set(mo.lines.map((l) => l.styleId))]
  const items = styleIds.length
    ? await prisma.item.findMany({
        where: { styleId: { in: styleIds }, type: 'FINISHED_GOOD', isActive: true, variants: { none: {} } },
        select: { id: true, styleId: true, color: true },
      })
    : []
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
  res.json({
    success: true,
    data: {
      moNumber: mo.moNumber,
      customerId: mo.customerId,
      brandId: mo.brandId,
      outsideBrandId: mo.outsideBrandId,
      isJobWork: mo.isJobWork,
      lines: mo.lines.map((l) => ({
        styleId: l.styleId,
        styleCode: l.style.code,
        color: l.color || null,
        itemId: items.find((i) => i.styleId === l.styleId && same(i.color, l.color))?.id ?? null,
        totalQty: l.totalQty,
        sizes: l.sizes.map((s) => ({ sizeId: s.sizeId, qty: Number(s.qty) })),
      })),
    },
  })
})

/**
 * POST /orders/:id/unlink — a direct order given back to stock: the sales
 * order it was linked to no longer takes it. Only one raised direct; one
 * raised from a sales order belongs to it. Pieces tagged for the order and
 * still in the store go back to stock.
 */
router.post('/orders/:id/unlink', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const out = await prisma.$transaction(async (tx) => {
    const mo = await tx.manufacturingOrder.findUnique({
      where: { id: req.params.id },
      select: { id: true, moNumber: true, status: true, purpose: true, soId: true, so: { select: { soNumber: true } }, customer: { select: { name: true } } },
    })
    if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
    if (!mo.soId || !mo.so) throw new AppError(`${mo.moNumber} is not for a sales order.`, 409, 'NO_ORDER')
    if (mo.purpose === 'ORDER') throw new AppError(`${mo.moNumber} was raised for ${mo.so.soNumber}, so it stays with it.`, 409, 'RAISED_FOR_ORDER')
    if (mo.status === 'COMPLETED' || mo.status === 'CLOSED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}, so it stays as it is.`, 409, 'MO_DONE')
    await tx.mOLine.updateMany({ where: { moId: mo.id }, data: { soLineId: null } })
    await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { soId: null } })
    const freed = await tx.garment.updateMany({ where: { moId: mo.id, soId: mo.soId, status: { in: ['IN_STOCK', 'PACKED'] } }, data: { soId: null } })
    return { mo, freed: freed.count }
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: out.mo.id, after: { unlinkedFrom: out.mo.so?.soNumber } })
  res.json({
    success: true,
    message: `${out.mo.moNumber} is no longer for ${out.mo.so?.soNumber}: it is made for ${madeFor({ purpose: out.mo.purpose, customer: out.mo.customer })} again${out.freed ? `, and ${out.freed} tagged ${out.freed === 1 ? 'piece goes' : 'pieces go'} back to stock` : ''}.`,
  })
})

router.post('/orders/:id/release', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const after = await prisma.$transaction((tx) => releaseMo(tx, req.params.id))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: after.id, after })
  res.json({ success: true, message: `${after.moNumber} released to the floor.${after.so ? ` ${after.so.soNumber} is in production.` : ''}`, data: after })
})

/** Closes a manufacturing order inside the caller's transaction. */
export async function closeMo(tx: Prisma.TransactionClient, id: string, userId: string, reason: string) {
  const before = await tx.manufacturingOrder.findUnique({ where: { id }, include: moInclude })
  if (!before) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (before.status === 'CLOSED') throw new AppError(`${before.moNumber} is already closed`, 409, 'ALREADY_CLOSED')
  // Work allowed ahead of its material (Material pending) is issued for first (26 Dec 2026, the owner).
  await assertNoMaterialPending(tx, before.id, before.moNumber)
  // Rolls issued for it and still on the floor (docs/16 E32) come back, are laid or are declared waste first.
  await assertNoRollsOnFloor(tx, { moId: before.id }, before.moNumber)
  // What is still asked of the store for it is no longer wanted: those
  // requisitions close and whatever was held for them goes back. Anything
  // already handed over stays issued.
  const open = await tx.materialRequisition.findMany({
    where: { moId: before.id, closedAt: null, issuedAt: null, status: { not: 'REJECTED' } },
    select: { id: true },
  })
  if (open.length) {
    const ids = open.map((m) => m.id)
    const why = `${before.moNumber} closed: ${reason}`
    await tx.materialRequisition.updateMany({ where: { id: { in: ids } }, data: { closedAt: new Date(), closedById: userId, closeReason: why } })
    await tx.stockReservation.updateMany({
      where: { mrId: { in: ids }, status: 'ACTIVE' },
      data: { status: 'RELEASED', qty: 0, releasedAt: new Date(), releasedById: userId, releaseReason: why },
    })
  }
  const after = await tx.manufacturingOrder.update({
    where: { id: before.id },
    data: {
      status: 'CLOSED',
      // What it was, for Undo cancel.
      cancelledFromStatus: before.status,
      closedAt: new Date(),
      closedById: userId,
      closeReason: reason,
      heldAt: null,
      heldById: null,
      holdReason: null,
    },
    include: moInclude,
  })
  // The order goes back to Confirmed when nothing else is being made for it.
  if (before.soId) {
    const others = await tx.manufacturingOrder.count({ where: { soId: before.soId, status: { in: LIVE } } })
    if (!others) await tx.salesOrder.updateMany({ where: { id: before.soId, status: 'IN_PRODUCTION' }, data: { status: 'CONFIRMED' } })
  }
  return { before, after }
}

/**
 * Finished with fewer pieces than planned — 597 of 600, the other 3 spoiled.
 * Not "called off": what was packed stands, the order is Completed, and the
 * pieces never made are free to plan again on the sales order. Needs at
 * least one piece packed, and a reason.
 */
export async function completeShortMo(tx: Prisma.TransactionClient, id: string, userId: string, reason: string) {
  const before = await tx.manufacturingOrder.findUnique({ where: { id }, include: moInclude })
  if (!before) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (before.status === 'DRAFT' || before.status === 'CLOSED' || before.status === 'COMPLETED') {
    throw new AppError(`${before.moNumber} is ${before.status.toLowerCase()}, so it cannot be completed short`, 409, 'NOT_OPEN')
  }
  // Work allowed ahead of its material (Material pending) is issued for first (26 Dec 2026, the owner).
  await assertNoMaterialPending(tx, before.id, before.moNumber, 'completed short')
  if (before.totalPackedQty <= 0) {
    throw new AppError(`Nothing is packed on ${before.moNumber} yet. Close it instead if it is called off.`, 409, 'NOTHING_PACKED')
  }
  if (before.totalPackedQty >= before.totalPlannedQty) {
    throw new AppError(`${before.moNumber} is fully packed; it completes by itself.`, 409, 'NOT_SHORT')
  }
  const after = await tx.manufacturingOrder.update({
    where: { id: before.id },
    data: {
      status: 'COMPLETED',
      actualEndDate: new Date(),
      closedAt: new Date(),
      closedById: userId,
      closeReason: `Completed short, ${before.totalPackedQty} of ${before.totalPlannedQty}: ${reason}`,
    },
    include: moInclude,
  })
  return { before, after }
}

/**
 * POST /api/production/orders/:id/complete-short
 *
 * Completes it with what was packed; the rest is free to plan again.
 */
router.post('/orders/:id/complete-short', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const { before, after } = await prisma.$transaction((tx) => completeShortMo(tx, req.params.id, req.user!.id, reason))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: after.id, before, after })
  res.json({
    success: true,
    message: `${after.moNumber} completed with ${after.totalPackedQty} of ${after.totalPlannedQty} pieces. The other ${after.totalPlannedQty - after.totalPackedQty} can be planned again on the order.`,
    data: after,
  })
})

/**
 * GET  /api/production/orders/:id/cutting — what the cutting sheet needs: the
 *      fabric issued to the order and how much is accounted for, pieces by
 *      size planned and cut, earlier cuttings, panel items and stores.
 * POST /api/production/orders/:id/cutting — one cutting in one step: fabric
 *      used, waste, pieces by size. Only on an order with stages, where it
 *      ties the pieces into bundles; nothing on the screens uses it any more.
 *      Since 6 Nov 2026 every order is cut on its cutting sheet once its
 *      stages are set up: sizes issued to a cutting contractor, then received
 *      back cut (productionFloor.routes: cutting-issues, cutting/:id/receive).
 *      Orders cut the old way, without stages, keep their cuttings.
 * POST /api/production/cutting/:id/cancel — takes it back, with a reason. An
 *      old cutting without stages is cancelled here too, which is how such an
 *      order can still take stages.
 */
router.get('/orders/:id/cutting', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await prisma.$transaction((tx) => cuttingPrep(tx, req.params.id)) })
})

router.post('/orders/:id/cutting', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  // No more cutting without stages (6 Nov 2026): the pieces would get no
  // bundles, so nothing could move them on or change their size.
  const mo = await prisma.manufacturingOrder.findUnique({
    where: { id: req.params.id },
    select: { moNumber: true, totalPackedQty: true, _count: { select: { steps: true, cuttingOrders: { where: { status: { not: 'CANCELLED' }, bundles: { none: {} } } } } } },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (!mo._count.steps) {
    // Cut the old way already, or packed without stages: it cannot take stages, so say what it can still do.
    const legacy = mo._count.cuttingOrders > 0 || mo.totalPackedQty > 0
    throw new AppError(
      legacy
        ? `${mo.moNumber} was cut the old way, and more cutting is no longer recorded that way: book what is packed in Inventory → Finished Goods In.${mo.totalPackedQty > 0 ? '' : ' To use stages instead, first cancel its old cuttings under Cutting on the order.'}`
        : `Cutting is recorded on the cutting sheet once ${mo.moNumber}'s stages are set up: set up stages, then issue sizes to a cutting contractor.`,
      409,
      'NEEDS_STAGES',
    )
  }
  const data = cuttingSchema.parse(req.body)
  const cut = await prisma.$transaction((tx) => createCutting(tx, req.params.id, data, req.user!.id, { mayApprove: userCan(req.user, MODULE, 'approve') }), {
    timeout: 60_000,
  })
  const bundles = await prisma.productionBundle.count({ where: { cuttingOrderId: cut.id } })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'CuttingOrder', entityId: cut.id, after: cut })
  res.status(201).json({
    success: true,
    message: `${cut.cutOrderNumber}: ${cut.actualPieces.toLocaleString('en-IN')} pieces cut, ${Number(cut.fabricUsed)} used and ${Number(cut.wastage)} wasted.${bundles ? ` Tied into ${bundles} ${bundles === 1 ? 'bundle' : 'bundles'}, ready to send on — print the stickers.` : ''}${cut.panelItemId ? ' The panels are in the store.' : ''}`,
    data: { ...cut, bundles },
  })
})

router.post('/cutting/:id/cancel', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const recorded = (await prisma.cuttingOrder.findUnique({ where: { id: req.params.id }, select: { rollsRecorded: true } }))?.rollsRecorded
  const after = await prisma.$transaction((tx) => (recorded ? undoLay(tx, req.params.id, reason, req.user!.id) : cancelCutting(tx, req.params.id, reason, req.user!.id)), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CuttingOrder', entityId: after.id, after })
  res.json({ success: true, message: `${after.cutOrderNumber} cancelled.`, data: after })
})

// ─── Lays with their rolls recorded (docs/16 Phase 2, R8–R18) ────────────────

const layBodySchema = laySchema.extend({ /** Received back against this issue to a cutting contractor. */ issueId: z.string().nullish() })

/** Cutting is recorded on an order with stages only (6 Nov 2026): the same rule as a typed cutting. */
async function assertHasStages(moId: string) {
  const mo = await prisma.manufacturingOrder.findUnique({ where: { id: moId }, select: { moNumber: true, _count: { select: { steps: true } } } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (!mo._count.steps) throw new AppError(`Cutting is recorded on the cutting sheet once ${mo.moNumber}'s stages are set up.`, 409, 'NEEDS_STAGES')
}

/** POST /cutting/:moId/lays/preview — a lay worked out as it is filled in: sums, pieces, bundles, and what would stop it. */
router.post('/cutting/:moId/lays/preview', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = layBodySchema.parse(req.body)
  res.json({ success: true, data: await prisma.$transaction((tx) => previewLay(tx, req.params.moId, data, { issueId: data.issueId }), { timeout: 60_000 }) })
})

/** POST /cutting/:moId/lays — a lay with its rolls recorded, saved: bundles by ply range, each roll left holding its end-bit. */
router.post('/cutting/:moId/lays', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = layBodySchema.parse(req.body)
  await assertHasStages(req.params.moId)
  const saved = await prisma.$transaction(
    (tx) => saveLay(tx, req.params.moId, data, req.user!.id, { mayApprove: userCan(req.user, MODULE, 'approve'), issueId: data.issueId }),
    { timeout: 90_000, maxWait: 20_000 },
  )
  const { cut } = saved
  if (!saved.repeat) await writeAuditLog(req, { module: MODULE, action: data.issueId ? 'UPDATE' : 'CREATE', entityType: 'CuttingOrder', entityId: cut.id, after: { ...cut, rolls: saved.check?.rolls.map((r) => r.sum) } })
  const n = saved.bundles.length
  res.status(saved.repeat ? 200 : 201).json({
    success: true,
    message: saved.repeat
      ? `${cut.cutOrderNumber} was already saved: nothing more was recorded.`
      : `${cut.cutOrderNumber}: ${cut.actualPieces.toLocaleString('en-IN')} pieces from ${saved.check!.rolls.length} ${saved.check!.rolls.length === 1 ? 'roll' : 'rolls'}${n ? `, tied into ${n} ${n === 1 ? 'bundle' : 'bundles'} — print the stickers` : ''}.${await stillWithCutter(prisma, cut)}`,
    data: { ...cut, bundles: saved.bundles, check: saved.check, repeat: saved.repeat },
  })
})

/** POST /cutting/lays/:id/undo — a lay recorded roll by roll taken back (R17), while nothing of it has moved. */
router.post('/cutting/lays/:id/undo', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const after = await prisma.$transaction((tx) => undoLay(tx, req.params.id, reason, req.user!.id), { timeout: 90_000, maxWait: 20_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'CuttingOrder', entityId: after.id, after })
  res.json({ success: true, message: `${after.cutOrderNumber} undone: its bundles are cancelled and every roll holds what it held before the lay.`, data: after })
})

/**
 * POST /api/production/orders/:id/close
 *
 * Called off, with a reason. It stays on file as closed; its requisitions stay
 * as they are, for the store to close if the material is no longer wanted.
 */
router.post('/orders/:id/close', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const { before, after } = await prisma.$transaction((tx) => closeMo(tx, req.params.id, req.user!.id, reason))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: after.id, before, after })
  const closed = before.materialRequisitions.filter((m) => !m.closedAt && !m.issuedAt && m.status !== 'REJECTED').map((m) => m.mrNumber)
  res.json({
    success: true,
    message: `${after.moNumber} cancelled. It stays in the list, struck through: Undo cancel or Delete it from Actions.${closed.length ? ` ${closed.join(', ')} ${closed.length === 1 ? 'is' : 'are'} closed with it, and any stock held for ${closed.length === 1 ? 'it' : 'them'} is free again.` : ''}`,
    data: after,
  })
})

/** GET /api/production/orders/:id/standard-use — each colour's materials at its BOM quantities, planned and cut (21 Dec 2026). */
router.get('/orders/:id/standard-use', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await standardUseByColour(prisma, req.params.id) })
})

/** GET /api/production/orders/:id/materials — the material plan from the BOM. */
router.get('/orders/:id/materials', requirePermission(MODULE, 'view'), async (req, res) => {
  // ?swap=item|department,… turns those rows to the other owner; left out, the switches saved on the order.
  const swap = req.query.swap !== undefined ? new Set(String(req.query.swap ?? '').split(',').filter(Boolean)) : undefined
  await attachLateBoms(prisma, req.params.id)
  const plan = await materialPlan(prisma, req.params.id, { swap })
  const [departments, processes, outside, sentOut] = await Promise.all([
    prisma.department.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    processesFor(req.params.id),
    outsideMaterials(prisma, req.params.id, plan),
    jobWorkOutSent(prisma, req.params.id),
  ])
  const sentEach = await outsideSent(prisma, req.params.id, [...outside.values()])
  res.json({
    success: true,
    data: {
      ...plan,
      departments,
      processes,
      // Something has gone to a job worker on the order's Job Work Out (Part 3): its materials are out, as an issue is.
      jobWorkOutSent: sentOut,
      // The process chosen for it on this order first (26 Dec 2026), else the guess from the BOM. A material of an
      // outside process goes to the job worker on a Job Work Out challan, not on a requisition (Part 3).
      rows: plan.rows.map((r) => {
        const t = outside.get(outsideKey(r))
        return { ...r, defaultProcessId: r.processId ?? guessProcess(r, processes), outside: t ? { key: t.key, process: t.process, jobWorker: t.jobWorker, sent: sentEach.get(sentKey(t.key, r)) ?? 0 } : null }
      }),
    },
  })
})

/**
 * An item's process on this order (26 Dec 2026): what changing it would do (preview), and the change — the open part
 * moved to the new department's requisition, what was issued handed over, the BOM's draft updated when asked.
 */
router.get('/orders/:id/materials/process-preview', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const q = changeProcessSchema.pick({ itemId: true, bomDepartmentId: true, operationId: true }).parse(req.query)
  const preview = await processChangePreview(prisma, req.params.id, q)
  res.json({ success: true, data: { ...preview, mayApprove: userCan(req.user, MODULE, 'approve') } })
})

/**
 * A material not needed on this order (29 Dec 2026, the owner): marked from the order's Materials or the Approve window,
 * with a reason; Needed again takes the mark off. A production manager or a requisition approver decides it.
 */
router.post('/orders/:id/materials/not-needed', requireAnyPermission([[MODULE, 'approve'], ['inventory', 'approve']]), async (req: AuthRequest, res) => {
  const data = notNeededSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => markNotNeeded(tx, req.params.id, data, req.user!.id), { timeout: 60_000 })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'ManufacturingOrder',
    entityId: req.params.id,
    after: { materialNotNeeded: { itemId: out.itemId, bomDepartmentId: out.bomDepartmentId, item: out.item.name, reason: data.reason.trim() }, released: out.released },
  })
  res.json({ success: true, message: out.message, data: out })
})

router.delete('/orders/:id/materials/not-needed', requireAnyPermission([[MODULE, 'approve'], ['inventory', 'approve']]), async (req: AuthRequest, res) => {
  const key = notNeededSchema.innerType().pick({ itemId: true, bomDepartmentId: true }).required({ itemId: true }).parse(req.query)
  const out = await prisma.$transaction((tx) => undoNotNeeded(tx, req.params.id, key))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: req.params.id, before: { materialNotNeeded: out.mark }, after: { materialNeededAgain: key } })
  res.json({ success: true, message: out.message })
})

router.post('/orders/:id/materials/process', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = changeProcessSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => changeMaterialProcess(tx, req.params.id, data, { id: req.user!.id, mayApprove: userCan(req.user, MODULE, 'approve') }), { timeout: 60_000 })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: req.params.id, after: { materialProcess: data, handedOver: out.handedOver, moved: out.moved, draft: out.draft } })
  const p = out.preview
  const unit = p.item.unit ? ` ${p.item.unit}` : ''
  const parts = [
    `${p.item.name} is now for ${p.to.process} on ${p.mo.moNumber}.`,
    out.handedOver > 0 ? `${out.handedOver.toLocaleString('en-IN')}${unit} handed over from ${p.from?.name} to ${p.to.name}.` : null,
    out.moved ? `${out.moved.qty.toLocaleString('en-IN')}${unit} still to issue moved to ${out.moved.mrNumber}.` : null,
    out.draft ? (out.draft.created ? `BOM draft v${out.draft.version} made with it, to approve.` : `Added to the BOM's draft v${out.draft.version}.`) : null,
  ].filter(Boolean)
  res.json({ success: true, message: parts.join(' '), data: { handedOver: out.handedOver, moved: out.moved, draft: out.draft } })
})

/*
 * Whose a material is, switched on the Materials tab and saved on the order (31 Dec 2026, the owner: "For Mixed
 * Material, allow users to specify which materials are supplied by the customer and which are supplied by us"). The
 * plan reads the switches, so its requisitions, Job Work Out and cost all agree. Requisitions raised before keep what
 * they asked for: only later ones follow.
 */
export const materialOwnerSchema = z.object({
  /** The plan row's item|department key (its baseKey). */
  key: z.string().min(1).max(200),
  /** The customer's (true) or ours (false). */
  theirs: z.boolean(),
})

/**
 * Whose one material on an order is (31 Dec 2026, the owner: "allow users to specify which materials are supplied by
 * the customer and which are supplied by us"): saved on the order as a switch from its default, so every screen and
 * every later requisition reads the same. Inside the caller's transaction.
 */
export async function setMaterialOwner(tx: Prisma.TransactionClient, moId: string, data: z.infer<typeof materialOwnerSchema>) {
  await lockRowNoKey(tx, 'manufacturingOrder', moId)
  const mo = await tx.manufacturingOrder.findUnique({ where: { id: moId }, select: { id: true, moNumber: true, status: true, materialSwaps: true } })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.status === 'CLOSED' || mo.status === 'COMPLETED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}: whose its materials were is kept as it was.`, 409, 'NOT_OPEN')
  // The row as the plan sees it with this one switch left out: its default owner.
  const others = new Set((mo.materialSwaps ?? []).filter((k) => k !== data.key))
  const plan = await materialPlan(tx, mo.id, { swap: others })
  const rows = plan.rows.filter((r) => r.baseKey === data.key)
  if (!rows.length) throw new AppError(`That material is not on ${mo.moNumber}'s plan. Refresh the plan and try again.`, 400, 'NOT_IN_PLAN')
  if (data.theirs && !plan.mo.owner) throw new AppError(`${mo.moNumber} is made for no customer, so its materials are ours.`, 400, 'NO_CUSTOMER')
  const byDefault = rows[0].defaultOwnership === 'CUSTOMER_OWNED'
  const swaps = [...others, ...(byDefault !== data.theirs ? [data.key] : [])]
  await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { materialSwaps: swaps } })
  return { mo, item: rows[0].item.name.trim(), owner: plan.mo.owner?.name ?? 'the customer', before: mo.materialSwaps, swaps }
}

router.put('/orders/:id/material-owner', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = materialOwnerSchema.parse(req.body)
  const out = await prisma.$transaction((tx) => setMaterialOwner(tx, req.params.id, data))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ManufacturingOrder', entityId: out.mo.id, before: { materialSwaps: out.before }, after: { materialSwaps: out.swaps, switched: data } })
  res.json({
    success: true,
    message: `${out.item} on ${out.mo.moNumber} is now ${data.theirs ? `${out.owner}'s: they send it` : 'ours: we give it, and it is billed as the order says'}. Requisitions raised before keep what they asked for.`,
    data: { materialSwaps: out.swaps },
  })
})

/**
 * The processes a material can be asked for: the order's own stages once
 * loaded, else its style's routing, else every process — in the order the
 * floor works them. Checks are left out: nothing is issued to a check.
 */
async function processesFor(moId: string): Promise<ProcessOption[]> {
  return processesForMo(prisma, moId)
}

export const raiseSchema = z.object({
  requiredDate: z.coerce.date().optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  lines: z
    .array(
      z.object({
        itemId: z.string().min(1),
        /** The process it is for; the requisition goes from that process's department. */
        processId: z.string().min(1).optional().nullable(),
        departmentId: z.string().min(1).optional().nullable(),
        warehouseId: z.string().min(1, 'Say which store to ask'),
        qty: z.number().positive('Ask for more than nothing').max(10_000_000),
        ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).optional(),
        ownerCustomerId: z.string().optional().nullable(),
        styleNo: z.string().max(50).optional().nullable(),
      }),
    )
    .min(1, 'Pick at least one material to ask for'),
})

/** Raises a manufacturing order's requisitions inside the caller's transaction. */
export async function raiseRequisitions(tx: Prisma.TransactionClient, moId: string, data: z.infer<typeof raiseSchema>, userId: string) {
  const mo = await tx.manufacturingOrder.findUnique({
    where: { id: moId },
    select: { id: true, moNumber: true, status: true, soId: true, isJobWork: true, customerId: true, materialSwaps: true, so: { select: { soNumber: true } } },
  })
  if (!mo) throw new AppError('Manufacturing order not found', 404, 'NOT_FOUND')
  if (mo.status === 'DRAFT') throw new AppError(`Release ${mo.moNumber} before asking the store for its materials`, 409, 'NOT_RELEASED')
  if (mo.status === 'CLOSED' || mo.status === 'COMPLETED') throw new AppError(`${mo.moNumber} is ${mo.status.toLowerCase()}`, 409, 'NOT_OPEN')
  await assertNotCancelling(tx, mo.soId, 'nothing more is asked of the store for it')
  // Its sales order is over and nothing was made on it: nothing more is made for it. Work already
  // on the floor (issued, cut, packed) can still be given what it needs to finish.
  if (mo.soId) {
    const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: mo.soId }, select: { soNumber: true, status: true, shortClosedAt: true } })
    if ((order.status === 'COMPLETED' || order.status === 'CANCELLED') && !(await workStarted(tx, [mo.id])).size) {
      const word = order.status === 'CANCELLED' ? 'cancelled' : order.shortClosedAt ? 'short-closed' : 'completed'
      throw new AppError(`${order.soNumber} is ${word} and nothing was made on ${mo.moNumber}, so nothing is asked of the store for it. Close ${mo.moNumber} instead.`, 409, 'ORDER_NOT_OPEN')
    }
  }

  // Checked against the plan, so a double click or a stale screen cannot ask
  // for the same material twice, nor a customer's cloth be drawn for anyone
  // but this order's customer — its sales order's, or a direct job-work MO's
  // own (17 Dec 2026: direct job work has no sales order to carry it).
  // Rows the person switched to the other owner are switched here too before comparing.
  const so = mo.soId ? await tx.salesOrder.findUnique({ where: { id: mo.soId }, select: { customerId: true } }) : null
  const orderCustomerId = so?.customerId ?? (mo.isJobWork ? mo.customerId : null)
  for (const l of data.lines) {
    if (l.ownership === 'CUSTOMER_OWNED' && (!orderCustomerId || l.ownerCustomerId !== orderCustomerId)) {
      throw new AppError("A customer's material can only be asked for on their own order", 400, 'WRONG_OWNER')
    }
  }
  await attachLateBoms(tx, mo.id)
  const first = await materialPlan(tx, mo.id)
  // A job-work material the customer has part-sent is two rows of the one item, one each
  // ownership (manufacturing.service: materialPlan's own split), so a row is only the one
  // this line is actually asking against when its ownership matches too — matched on item
  // alone, a swap meant for the shortfall's row would wrongly catch the customer's as well.
  // The switches saved on the order count first (31 Dec 2026): the plan above reads them already.
  const swap = new Set<string>(mo.materialSwaps ?? [])
  for (const l of data.lines) {
    for (const r of first.rows.filter((x) => x.item.id === l.itemId && x.ownership === (l.ownership ?? 'OWNED'))) {
      if (r.ownership !== r.defaultOwnership) swap.add(r.baseKey)
    }
  }
  const plan = swap.size ? await materialPlan(tx, mo.id, { swap }) : first
  // A material of an outside process goes to its job worker on a Job Work Out challan, never on a requisition (Part 3).
  const outside = await outsideMaterials(tx, mo.id, plan)
  for (const l of data.lines) {
    const rows = plan.rows.filter((r) => r.item.id === l.itemId && r.ownership === (l.ownership ?? 'OWNED') && !r.notNeeded)
    const t = rows.length && rows.every((r) => outside.has(outsideKey(r))) ? outside.get(outsideKey(rows[0])) : null
    if (t) {
      throw new AppError(
        `${rows[0].item.name.trim()} is for ${t.process}, done outside: it goes to ${t.jobWorker?.name ?? 'the job worker'} on a Job Work Out challan from the order's Job Work tab, not on a requisition.`,
        409,
        'GOES_ON_JOB_WORK',
      )
    }
  }
  const asking = new Map<string, number>()
  for (const l of data.lines) {
    const k = `${l.itemId}|${l.ownership ?? 'OWNED'}`
    asking.set(k, (asking.get(k) ?? 0) + l.qty)
  }
  for (const [k, qty] of asking) {
    const [itemId, ownership] = k.split('|')
    const rows = plan.rows.filter((r) => r.item.id === itemId && r.ownership === ownership)
    if (!rows.length) {
      throw new AppError(`One of those materials is not on ${mo.moNumber}'s plan. Refresh the plan and try again.`, 400, 'NOT_IN_PLAN')
    }
    if (rows.every((r) => r.notNeeded)) {
      throw new AppError(`${rows[0].item.name.trim()} is marked not needed on ${mo.moNumber}. Mark it needed again on the order's Materials first.`, 409, 'NOT_NEEDED')
    }
    // A material shared with an outside process: only the in-house share of it is asked for here (Part 3).
    const ours = rows.filter((r) => !outside.has(outsideKey(r)))
    const left = Math.round(ours.reduce((s, r) => s + r.toRequest, 0) * 1000) / 1000
    const away = rows.find((r) => outside.has(outsideKey(r)) && !r.notNeeded)
    if (away && qty > left + 1e-9) {
      const t = outside.get(outsideKey(away))!
      throw new AppError(
        `${rows[0].item.name.trim()}: only ${left} ${rows[0].item.uom ?? ''} is for the work done here on ${mo.moNumber}. The rest is for ${t.process}, done outside: it goes to ${t.jobWorker?.name ?? 'the job worker'} on a Job Work Out challan from the order's Job Work tab.`,
        409,
        'GOES_ON_JOB_WORK',
      )
    }
    if (qty > left + 1e-9) {
      // Named with its design and colour: two fabrics of one name can be on the same plan.
      const shade = itemShadeText(rows[0].item)
      const what = `${rows[0].item.name}${shade ? ` (${shade})` : ''}`
      throw new AppError(
        left > 0
          ? `${what}: only ${left} ${rows[0].item.uom ?? ''} is still to ask for on ${mo.moNumber}, and this asks for ${qty}.`
          : `${what} has already been asked for in full on ${mo.moNumber}.`,
        409,
        'MORE_THAN_PLANNED',
      )
    }
  }

  // The process each material is for decides who asks: fabric for cutting is
  // asked by Cutting, buttons for stitching by Stitching.
  const processIds = [...new Set(data.lines.map((l) => l.processId).filter((x): x is string => !!x))]
  const processes = processIds.length
    ? await tx.operation.findMany({ where: { id: { in: processIds } }, select: { id: true, name: true, departmentId: true, isActive: true } })
    : []
  const processOf = new Map(processes.map((p) => [p.id, p]))
  const lines = data.lines.map((l) => {
    const p = l.processId ? processOf.get(l.processId) : undefined
    if (l.processId && !p) throw new AppError('One of those processes no longer exists. Refresh the plan and pick it again.', 400, 'BAD_PROCESS')
    const departmentId = p?.departmentId ?? l.departmentId
    if (!departmentId) throw new AppError('Say which process each material is for.', 400, 'NO_PROCESS')
    return { ...l, departmentId, processName: p?.name ?? null }
  })

  // One requisition per department: fabric to cutting, trims to stitching.
  const byDepartment = new Map<string, typeof lines>()
  for (const l of lines) byDepartment.set(l.departmentId, [...(byDepartment.get(l.departmentId) ?? []), l])

  const raised = []
  for (const [departmentId, deptLines] of byDepartment) {
    const input = createRequisitionSchema.parse({
      departmentId,
      moId: mo.id,
      soId: mo.soId,
      requiredDate: data.requiredDate ?? null,
      notes: data.notes?.trim() || `For ${mo.moNumber}${mo.so ? ` (${mo.so.soNumber})` : ''}`,
      lines: deptLines.map((l) => ({
        itemId: l.itemId,
        requestedQty: l.qty,
        warehouseId: l.warehouseId,
        purpose: l.processName ? `For ${mo.moNumber} — ${l.processName}` : `For ${mo.moNumber}`,
        styleNo: l.styleNo ?? null,
        ownership: l.ownership ?? 'OWNED',
        ownerCustomerId: l.ownership === 'CUSTOMER_OWNED' ? l.ownerCustomerId : null,
      })),
    })
    raised.push(await createRequisition(tx, input, userId))
  }
  return { mo, raised }
}

/**
 * POST /api/production/orders/:id/requisitions
 *
 * The material plan sent to the store: one requisition per department, each
 * line from the store named on it. They wait for approval like any other, and
 * the store then issues what it has and passes the rest to Purchase.
 */
router.post('/orders/:id/requisitions', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = raiseSchema.parse(req.body)
  const { mo, raised } = await prisma.$transaction((tx) => raiseRequisitions(tx, req.params.id, data, req.user!.id), { timeout: 60_000 })
  for (const mr of raised) {
    await writeAuditLog(req, { module: 'inventory', action: 'CREATE', entityType: 'MaterialRequisition', entityId: mr.id, after: mr })
  }
  res.status(201).json({
    success: true,
    message: `${raised.map((m) => m.mrNumber).join(', ')} raised for ${mo.moNumber}. They wait for approval in Inventory → Material Requisitions.`,
    data: raised.map((m) => ({ id: m.id, mrNumber: m.mrNumber })),
  })
})

// ═══ Extra material (multi-brand phase 5) ═══
// More of a material than an MO's plan allows, or one it does not call for,
// is issued only once a production manager other than whoever asked approves
// it. An earmark never stands in for it.

const extraSchema = z.object({
  itemId: z.string().min(1, 'Pick the material'),
  qty: z.number().positive('Ask for more than nothing'),
  reason: z.string().trim().min(5, 'Say why the extra is needed'),
  ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).optional(),
})
const decideExtraSchema = z.object({ overrideReason: z.string().trim().max(500).optional().nullable() })
const rejectExtraSchema = z.object({ reason: z.string().trim().min(3, 'Say why it is turned down') })

// GET /api/production/orders/:id/extras
router.get('/orders/:id/extras', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const rows = await prisma.$transaction((tx) => listExtras(tx, req.params.id))
  res.json({ success: true, data: rows, mayApprove: userCan(req.user, MODULE, 'approve') })
})

// POST /api/production/orders/:id/extras — ask for extra material
router.post('/orders/:id/extras', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = extraSchema.parse(req.body)
  const { doc, repeat } = await createOnce({
    requestId: requestIdOf(req),
    kind: 'MATERIAL_EXTRA',
    userId: req.user!.id,
    make: (tx) => raiseExtra(tx, req.params.id, data, req.user!.id),
    load: (id) => prisma.materialExtra.findUniqueOrThrow({ where: { id }, include: { item: { select: { name: true, ...ITEM_SHADE } }, mo: { select: { moNumber: true } } } }),
  })
  if (!repeat) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'MaterialExtra', entityId: doc.id, after: doc })
  res.status(repeat ? 200 : 201).json({
    success: true,
    message: `${doc.number}: ${Number(doc.qty)} more of ${doc.item.name} asked for on ${doc.mo.moNumber}. It waits for a production manager.`,
    data: doc,
    repeat,
  })
})

// POST /api/production/orders/extras/:extraId/approve
router.post('/orders/extras/:extraId/approve', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { overrideReason } = decideExtraSchema.parse(req.body ?? {})
  const doc = await prisma.$transaction((tx) => approveExtra(tx, req.params.extraId, { id: req.user!.id, admin: isAdmin(req.user) }, overrideReason))
  await writeAuditLog(req, {
    module: MODULE,
    action: 'APPROVE',
    entityType: 'MaterialExtra',
    entityId: doc.id,
    // An Admin's own, approved as an override: marked so, with its reason, in the audit trail.
    after: { ...doc, ...(doc.selfApproved ? { override: true, overrideReason: doc.overrideReason } : {}) },
  })
  res.json({
    success: true,
    message: `${doc.number} approved${doc.selfApproved ? ' as an Admin override' : ''}: ${doc.mo.moNumber} may now be issued ${Number(doc.qty)} more of ${doc.item.name}.`,
    data: doc,
  })
})

// POST /api/production/orders/extras/:extraId/reject
router.post('/orders/extras/:extraId/reject', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { reason } = rejectExtraSchema.parse(req.body ?? {})
  const doc = await prisma.$transaction((tx) => rejectExtra(tx, req.params.extraId, req.user!.id, reason))
  await writeAuditLog(req, { module: MODULE, action: 'REJECT', entityType: 'MaterialExtra', entityId: doc.id, after: doc })
  res.json({ success: true, message: `${doc.number} turned down.`, data: doc })
})

// POST /api/production/orders/extras/:extraId/withdraw
router.post('/orders/extras/:extraId/withdraw', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const doc = await prisma.$transaction((tx) => withdrawExtra(tx, req.params.extraId, { id: req.user!.id, admin: isAdmin(req.user) }))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'MaterialExtra', entityId: doc.id, after: doc })
  res.json({ success: true, message: `${doc.number} withdrawn.`, data: doc })
})

// GET /api/production/entries?moId=&from=&to=
router.get('/entries', requirePermission(MODULE, 'view'), async (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100))

  const where: Record<string, unknown> = {}
  if (req.query.moId) where.moId = String(req.query.moId)

  if (req.query.from || req.query.to) {
    const range: Record<string, Date> = {}
    if (req.query.from) range.gte = new Date(String(req.query.from))
    // An end date is inclusive of that whole day, not midnight at its start.
    if (req.query.to) {
      const to = new Date(String(req.query.to))
      to.setHours(23, 59, 59, 999)
      range.lte = to
    }
    where.entryDate = range
  }

  const entries = await prisma.productionEntry.findMany({
    where,
    orderBy: { entryDate: 'desc' },
    take: limit,
    include: { mo: { select: { moNumber: true } } },
  })

  res.json({ success: true, data: entries })
})

/**
 * The cutting documents, newest first: by a search (lay, lot, cutter, order,
 * style), live or cancelled, one order's. Real lays only: an opening cut
 * record (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md
 * §7) only ties opening pieces to their order — no lay was made — so it is
 * never listed. Exported for the checks that roll it back.
 */
export async function cuttingList(
  db: Prisma.TransactionClient | typeof prisma,
  f: { q?: string; status?: string; moId?: string; page?: number; limit?: number },
) {
  const page = Math.max(1, f.page ?? 1)
  const limit = Math.min(200, Math.max(1, f.limit ?? 50))
  const and: Prisma.CuttingOrderWhereInput[] = [{ isOpening: false }]
  const q = f.q?.trim()
  if (q) {
    and.push({
      OR: [
        { cutOrderNumber: { contains: q, mode: 'insensitive' } },
        { lotNo: { contains: q, mode: 'insensitive' } },
        { cutterName: { contains: q, mode: 'insensitive' } },
        { mo: { moNumber: { contains: q, mode: 'insensitive' } } },
        { moLine: { style: { code: { contains: q, mode: 'insensitive' } } } },
      ],
    })
  }
  if (f.status === 'CANCELLED') and.push({ status: 'CANCELLED' })
  else if (f.status === 'LIVE') and.push({ status: { not: 'CANCELLED' } })
  if (f.moId) and.push({ moId: f.moId })
  const where: Prisma.CuttingOrderWhereInput = { AND: and }

  const [data, total] = await Promise.all([
    db.cuttingOrder.findMany({
      where,
      orderBy: [{ cutDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
      include: {
        mo: { select: { id: true, moNumber: true, so: { select: { soNumber: true, customer: { select: { name: true } } } } } },
        moLine: { select: { color: true, style: { select: { code: true } } } },
        fabricItem: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
        createdBy: { select: { name: true } },
        _count: { select: { bundles: true } },
      },
    }),
    db.cuttingOrder.count({ where }),
  ])
  return { data, total, page, limit }
}

// GET /api/production/cutting — the cutting documents, newest first: q, status, moId, page, limit.
router.get('/cutting', requirePermission(MODULE, 'view'), async (req, res) => {
  const { data, total, page, limit } = await cuttingList(prisma, {
    q: text(req.query.q),
    status: text(req.query.status),
    moId: text(req.query.moId),
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 50,
  })
  res.json({ success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } })
})

// GET /api/production/qc
router.get('/qc', requirePermission(MODULE, 'view'), async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))

  const records = await prisma.productionQC.findMany({
    orderBy: { qcDate: 'desc' },
    take: limit,
    include: { mo: { select: { moNumber: true } } },
  })

  res.json({ success: true, data: records })
})

// The floor: routes, transfer cards, work at each step, job work, desk queues.
router.use(floorRoutes)
// Wash lots and bundle splits (docs/16 Phase 5).
router.use(washLotRoutes)
// Paper cards and office entry (docs/16 Phase 8).
router.use(paperCardRoutes)
// A lay of several colours (docs/16 Phase 9).
router.use(layGroupRoutes)

export default router
