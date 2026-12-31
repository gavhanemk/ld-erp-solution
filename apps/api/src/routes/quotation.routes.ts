import type { ChargeResolveOptions } from '../services/chargeConfiguration'
import { nextBrandDocumentNumber, peekBrandDocumentNumber, rebrandedNumber } from '../lib/brandNumber'
import { userCan } from '../middleware/auth'
import { mayOverrideSaleChargeGst, maySeeCosts } from '../middleware/auth'
import { overridesMade } from '../services/salesCharges'
import { Router } from 'express'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AuthRequest, requirePermission } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { writeAuditLog } from '../lib/audit'
import { nextDocumentNumber } from '../lib/docNumber'
import { amountInWords, getPrintHeader } from '../lib/printData'
import { stateName } from '../lib/gstStates'
import { bomColourless, bomColoursOf, bomCovers, bomFiguresFor, COLOUR_FIGURES } from '../lib/bomColours'
import { createSalesOrderSchema, prepareOrder } from './sales.routes'
import { findBom, findDraftBom } from '../services/manufacturing.service'
import { saleChargeSchema } from '../services/salesCharges'
import { fabricItemWhere } from '../services/routing.service'
import { ITEM_SHADE } from '../lib/fabric'
import { bomJobWorkPlan } from '../services/moHowMade.service'

/**
 * Quotations: a price offered before the customer orders.
 *
 * Optional — a regular buyer usually goes straight to an order — but the
 * first step for a new buyer or a new style, and whenever price or terms
 * change (the business's answer of 9 Oct 2026). Priced exactly as an order
 * is, by the same function, so the GST and totals agree with the order it
 * becomes — charges too (transport, packing: GST included in the figure,
 * added on top, or none, as each row says), which the order takes over. Each line keeps the BOM's cost per piece as it stood when quoted,
 * so the margin can be read back later.
 *
 * Draft → Sent → Won (a sales order was made from it) or Lost, with why. A
 * sent quotation past its valid-until date reads as expired. Won is set by
 * the sales order route when an order is saved from the quotation.
 *
 * Mounted at /api/sales/quotations, ahead of /api/sales.
 */

const router = Router()
const MODULE = 'sales'
const round2 = (n: number) => Math.round(n * 100) / 100
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const STATUSES = ['DRAFT', 'SENT', 'WON', 'LOST'] as const

const lineSchema = z.object({
  itemId: z.string().min(1, 'Pick an item'),
  styleCode: z.string().trim().max(50).optional().nullable(),
  color: z.string().trim().max(50).optional().nullable(),
  description: z.string().trim().max(500).optional().nullable(),
  qty: z.number().positive('Quantity must be more than zero'),
  unitPrice: z.number().min(0, 'Rate cannot be negative'),
  discount: z.number().min(0).max(100).optional(),
  /** On a job-work quotation: the SAC and GST rate of the job charge (SAC 998822 when empty). */
  jobHsnCode: z.string().trim().max(20).optional().nullable(),
  jobGstRate: z.number().min(0).max(28).optional().nullable(),
  /**
   * The pieces size by size, as on a sales order (28 Nov 2026): the buyer
   * sees the size-wise quantity, and the order won from it opens with the
   * same split. They must add up to `qty`; a size left at nothing is not kept.
   */
  sizes: z
    .array(z.object({ sizeId: z.string().min(1), qty: z.number().min(0, 'A size cannot have fewer than no pieces') }))
    .max(60)
    .optional(),
})

export const quoteSchema = z
  .object({
    customerId: z.string().min(1, 'Pick a customer'),
    /** Picked on the form (an in-house brand); left out, worked out from the styles, as on an order. */
    brandId: z.string().min(1).optional().nullable(),
    /** A customer's brand it is quoted for (Masters → Outside Brands): a reference only, carried to the order. */
    outsideBrandId: z.string().min(1).optional().nullable(),
    quoteDate: z.coerce.date().optional(),
    validUntil: z.coerce.date().optional().nullable(),
    isJobWork: z.boolean().optional(),
    customerRef: z.string().trim().max(80).optional().nullable(),
    salesperson: z.string().trim().max(120).optional().nullable(),
    placeOfSupplyCode: z.string().optional().nullable(),
    discountAmount: z.number().min(0).optional(),
    /** Transport, freight, packing: from Masters → Charges, priced as the order will price them. */
    charges: z.array(saleChargeSchema).max(20).optional(),
    terms: z.string().max(2000).optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    /** Mark it sent on saving, rather than keep it as a draft. */
    send: z.boolean().optional(),
    lines: z.array(lineSchema).min(1, 'A quotation needs at least one line'),
  })
  .superRefine((d, ctx) => {
    if (d.quoteDate && d.validUntil && d.validUntil < d.quoteDate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['validUntil'], message: 'It cannot expire before it is made' })
    }
    // One row per kind of charge, as on an order.
    const ids = (d.charges ?? []).map((c) => c.chargeTypeId)
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['charges'], message: 'The same charge appears twice. Put it on one row.' })
    }
    // The sizes add up to the line's pieces, each size once: the order's own check (checkSizeRuns).
    d.lines.forEach((line, i) => {
      if (!line.sizes?.length) return
      const sum = Math.round(line.sizes.reduce((s, x) => s + x.qty, 0) * 100) / 100
      if (Math.abs(sum - line.qty) > 0.001) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'sizes'], message: `Line ${i + 1}: the sizes add up to ${sum}, but the line total is ${line.qty}` })
      }
      const sizeIds = line.sizes.map((s) => s.sizeId)
      if (new Set(sizeIds).size !== sizeIds.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'sizes'], message: `Line ${i + 1}: the same size appears twice` })
      }
    })
  })

type QuoteInput = z.infer<typeof quoteSchema>

/**
 * The BOM a quotation or order prices from, for a style in a colour: the
 * approved BOM made for that colour, else the approved one for all colours.
 * Only an approved BOM (12 Dec 2026, the owner): a draft's price is not yet
 * agreed, so a sale never takes it; the draft is only named, so the rate can
 * be typed meanwhile. The same rule is used on the forms (pickBom there).
 */
type QuoteBom = { status: string; color: string | null; colors?: string[]; version: string; costPerPiece: unknown; sellingPrice: unknown; marginPercent: unknown }
function pickBom<T extends QuoteBom>(boms: T[], color?: string | null, status: 'APPROVED' | 'DRAFT' = 'APPROVED'): T | null {
  const pool = boms.filter((b) => b.status === status)
  // A BOM may cover several colours (8 Dec 2026): any of them is that colour's.
  return (color?.trim() ? pool.find((b) => bomCovers(b, color)) : undefined) ?? pool.find((b) => bomColourless(b)) ?? null
}

const QUOTE_BOM = {
  where: { isActive: true, status: { in: ['APPROVED', 'DRAFT'] as Array<'APPROVED' | 'DRAFT'> }, OR: [{ costPerPiece: { not: null } }, { sellingPrice: { not: null } }] },
  // Each colour's own cost (and price, when priced by colour) on a colour-wise BOM (21 Dec 2026).
  select: { id: true, status: true, color: true, colors: true, version: true, costPerPiece: true, sellingPrice: true, marginPercent: true, colourCosts: COLOUR_FIGURES },
  orderBy: [{ approvedAt: 'desc' as const }, { updatedAt: 'desc' as const }],
}

/**
 * The BOM's cost and selling price per piece for a quotation line: its style
 * is the style number on the line, else the item's own style. Null when the
 * style has no BOM with a cost or a price.
 */
async function bomPrice(db: Prisma.TransactionClient | typeof prisma, itemId: string | null, styleCode?: string | null, color?: string | null) {
  const item = itemId ? await db.item.findUnique({ where: { id: itemId }, select: { color: true, styleId: true } }) : null
  const styleId =
    (styleCode?.trim() ? (await db.style.findFirst({ where: { code: { equals: styleCode.trim(), mode: 'insensitive' } }, select: { id: true } }))?.id : null) ??
    item?.styleId ??
    null
  if (!styleId) return null
  const boms = await db.bOM.findMany({ ...QUOTE_BOM, where: { ...QUOTE_BOM.where, styleId } })
  const colour = color?.trim() || item?.color || null
  const bom = pickBom(boms, colour)
  if (!bom) {
    // Only a draft: named, so the form can say so, but nothing of it is used.
    const draft = pickBom(boms, colour, 'DRAFT')
    return draft ? { version: draft.version, status: 'DRAFT', color: draft.color, cost: null, price: null, marginPercent: null } : null
  }
  // The line's colour's own figures on a colour-wise BOM; the BOM's own on one whose lines are all common.
  const fig = bomFiguresFor(bom, colour)
  return {
    version: bom.version,
    status: bom.status,
    color: bom.color,
    cost: fig.cost,
    price: fig.price,
    marginPercent: fig.margin,
  }
}

/** Prices a quotation the way an order is priced, charges and all, and adds each line's BOM cost. */
async function priceQuote(tx: Prisma.TransactionClient, data: QuoteInput, opts: ChargeResolveOptions = {}) {
  const { header, lines, charges } = await prepareOrder(
    tx,
    createSalesOrderSchema.parse({
      customerId: data.customerId,
      brandId: data.brandId,
      outsideBrandId: data.outsideBrandId ?? null,
      isJobWork: data.isJobWork,
      placeOfSupplyCode: data.placeOfSupplyCode || null,
      discountAmount: data.discountAmount,
      charges: data.charges,
      lines: data.lines.map((l) => ({
        itemId: l.itemId,
        styleCode: l.styleCode ?? null,
        color: l.color ?? null,
        description: l.description ?? null,
        totalQty: l.qty,
        unitPrice: l.unitPrice,
        discount: l.discount,
        jobHsnCode: l.jobHsnCode ?? null,
        jobGstRate: l.jobGstRate ?? null,
        // Checked as an order's are: sizes that exist, from the garment's own
        // size run (or one run, for a garment with none). Not required: a
        // quotation may still be priced by the piece only (piecesOnly).
        sizes: l.sizes,
      })),
    }),
    { piecesOnly: true, ...opts },
  )
  // Job work bills a job charge on the customer's own fabric: the BOM's cost,
  // fabric and all, is not what it costs us, so no margin is kept against it.
  const costs = data.isJobWork ? data.lines.map(() => null) : await Promise.all(data.lines.map((l) => bomPrice(tx, l.itemId, l.styleCode, l.color)))
  return {
    header: {
      customerId: data.customerId,
      brandId: header.brandId,
      outsideBrandId: header.outsideBrandId,
      isJobWork: data.isJobWork ?? false,
      customerRef: data.customerRef || null,
      salesperson: data.salesperson || null,
      placeOfSupplyCode: header.placeOfSupplyCode,
      validUntil: data.validUntil ?? null,
      terms: data.terms || null,
      notes: data.notes || null,
      subtotal: header.subtotal,
      discountAmount: header.discountAmount,
      taxableAmount: header.taxableAmount,
      cgst: header.cgst,
      sgst: header.sgst,
      igst: header.igst,
      roundOff: header.roundOff,
      totalAmount: header.totalAmount,
    },
    lines: data.lines.map((l, i) => ({
      itemId: l.itemId,
      styleCode: (lines[i].styleCode as string | null) ?? null,
      color: (lines[i].color as string | null) ?? null,
      description: l.description || null,
      qty: l.qty,
      unitPrice: l.unitPrice,
      discount: l.discount ?? 0,
      gstRate: Number(lines[i].gstRate),
      hsnCode: (lines[i].hsnCode as string | null) ?? null,
      amount: Number(lines[i].amount),
      bomCost: costs[i]?.cost ?? null,
      sortOrder: i,
      // A size at nothing is a box left empty, not a size quoted.
      sizes: l.sizes?.some((s) => s.qty > 0) ? { create: l.sizes.filter((s) => s.qty > 0).map((s) => ({ sizeId: s.sizeId, qty: s.qty })) } : undefined,
    })),
    charges,
  }
}

const quoteInclude = {
  customer: { select: { id: true, code: true, name: true, gstin: true, billingAddress: true, billingCity: true, billingState: true, billingPincode: true, phone: true } },
  brand: { select: { id: true, name: true } },
  outsideBrand: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  lines: {
    orderBy: { sortOrder: 'asc' },
    include: {
      item: { select: { id: true, code: true, name: true, color: true, hsnCode: true, uom: { select: { symbol: true } } } },
      // Size by size, in the run's order: the same shape as a sales order line's sizes.
      sizes: {
        include: { size: { select: { id: true, code: true, label: true, sequence: true, sizeGroupId: true } } },
        orderBy: { size: { sequence: 'asc' } },
      },
    },
  },
  charges: { include: { chargeType: { select: { id: true, name: true } } }, orderBy: { sortOrder: 'asc' } },
  orders: { select: { id: true, soNumber: true, status: true } },
} satisfies Prisma.SalesQuotationInclude

/** A quotation as sent to someone without "See costs & margins": its lines' BOM cost left out. */
function costsFor<T extends { lines?: Array<Record<string, unknown>> }>(req: AuthRequest, quote: T): T {
  if (maySeeCosts(req.user) || !quote.lines) return quote
  return { ...quote, lines: quote.lines.map(({ bomCost: _cost, ...l }) => l) }
}

const startOfToday = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

/**
 * The line's BOMs as the order form offers them to open (16 Dec 2026): its
 * style and colour, the approved BOM and one waiting for approval — priced or
 * not, unlike the price guide. Null when the line has no style.
 */
async function bomLinks(db: typeof prisma, itemId: string, styleCode?: string | null, color?: string | null) {
  const item = await db.item.findUnique({ where: { id: itemId }, select: { color: true, styleId: true } })
  const style =
    (styleCode?.trim() ? await db.style.findFirst({ where: { code: { equals: styleCode.trim(), mode: 'insensitive' } }, select: { id: true } }) : null) ??
    (item?.styleId ? { id: item.styleId } : null)
  if (!style) return null
  const colour = color?.trim() || item?.color || null
  const [approved, draft] = await Promise.all([findBom(db, style.id, colour), findDraftBom(db, style.id, colour)])
  return { styleId: style.id, colour, approved, draft }
}

/**
 * The fabric a garment is made of in one colour, as its BOM has it (26 Dec
 * 2026, the owner: the order's fabric is the one the BOM has for that
 * colour). A BOM line for particular colours is only theirs, a common one
 * every colour's; the main fabric before a contrast one. Named with its
 * colour first, then its design and anything else that tells same-name
 * fabrics apart — "DREAM COTTON (WHITE, Design C-2557)" — so the colour still
 * shows in a narrow box. Null when the BOM has no fabric for the colour.
 */
async function bomFabric(db: typeof prisma, bomId: string, colour: string | null) {
  const lines = await db.bOMLine.findMany({
    where: { bomId, componentItem: fabricItemWhere },
    select: { colors: true, contrast: true, componentItem: { select: { name: true, color: true, designNo: true, parameterValues: ITEM_SHADE.parameterValues } } },
    orderBy: { sortOrder: 'asc' },
  })
  const want = colour?.trim().toLowerCase() ?? ''
  const mine = lines.filter((l) => !l.colors.length || (want && l.colors.some((c) => c.trim().toLowerCase() === want)))
  const main = mine.filter((l) => !l.contrast)
  const names = [
    ...new Set(
      (main.length ? main : mine).map(({ componentItem: it }) => {
        const shade = [it.color, it.designNo ? `Design ${it.designNo}` : null, ...it.parameterValues.map((p) => `${p.parameter.name} ${p.value.name}`)].filter(Boolean)
        return shade.length ? `${it.name.trim()} (${shade.join(', ')})` : it.name.trim()
      }),
    ),
  ]
  // The order line's fabric box holds 80 characters.
  return names.length ? names.join(' + ').slice(0, 80) : null
}

/**
 * GET /api/sales/quotations/bom-price?itemId=&styleCode=&color= — the guide
 * shown beside the rate, the line's BOMs to open, and the fabric its BOM has
 * for the colour (the approved BOM's, else the one waiting for approval).
 * `jobWork`: the approved BOM's job worker and job work charge (31 Dec 2026),
 * which the order line starts from; the charge for those who may see costs.
 */
router.get('/bom-price', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const itemId = text(req.query.itemId)
  if (!itemId) throw new AppError('Say which item', 400, 'NO_ITEM')
  const [found, links] = await Promise.all([
    bomPrice(prisma, itemId, text(req.query.styleCode), text(req.query.color)),
    bomLinks(prisma, itemId, text(req.query.styleCode), text(req.query.color)),
  ])
  const bom = links?.approved ?? links?.draft ?? null
  const fabric = bom ? await bomFabric(prisma, bom.id, links?.colour ?? null) : null
  const pair = links?.approved ? (await bomJobWorkPlan(prisma, links.approved.id)).pair : null
  const jobWork = pair && (pair.jobWorkerId || pair.rate != null) ? { ...pair, rate: maySeeCosts(req.user) ? pair.rate : null } : null
  // The price is the rate; what it is made of is for those who may see costs.
  res.json({ success: true, data: found && !maySeeCosts(req.user) ? { ...found, cost: null, marginPercent: null } : found, links, fabric, jobWork })
})

/**
 * GET /api/sales/quotations/styles
 *
 * What a quotation line starts from: every active style with its colours,
 * its size run, its BOMs' cost and selling price (approved or draft, the form
 * picks the same way pickBom does), and the finished-goods items linked to
 * it, so picking a style and colour fills in the rate, the item to bill and
 * the sizes to quote.
 */
router.get('/styles', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const seeCosts = maySeeCosts(req.user)
  const styles = await prisma.style.findMany({
    // A style still in sampling cannot be quoted (prepareOrder refuses it), so it is not offered.
    where: { isActive: true, stage: 'PRODUCTION' },
    select: {
      id: true,
      code: true,
      name: true,
      brandType: true,
      brandId: true,
      brand: { select: { id: true, name: true, type: true } },
      category: true,
      colors: true,
      // Its own size run: a line of this style is quoted size by size in it.
      sizeGroupId: true,
      items: { where: { isActive: true, type: 'FINISHED_GOOD', variants: { none: {} } }, select: { id: true, color: true } },
      boms: QUOTE_BOM,
    },
    orderBy: { code: 'asc' },
  })
  res.json({
    success: true,
    data: styles.map((st) => ({
      id: st.id,
      code: st.code,
      name: st.name,
      brandType: st.brandType,
      // Whose brand the style is, by the brand itself: the picker groups by it.
      brandId: st.brandId,
      brand: st.brand,
      category: st.category,
      sizeGroupId: st.sizeGroupId,
      colors: [...new Set([...st.colors, ...st.items.map((i) => i.color).filter((c): c is string => !!c)])],
      items: st.items,
      boms: st.boms.map((b) => ({
        id: b.id,
        status: b.status,
        color: b.color,
        colors: bomColoursOf(b),
        version: b.version,
        // A draft's figures are not agreed yet: never sent for a sale to use.
        cost: seeCosts && b.status === 'APPROVED' && b.costPerPiece != null ? Number(b.costPerPiece) : null,
        price: b.status === 'APPROVED' && b.sellingPrice != null ? Number(b.sellingPrice) : null,
        // A colour-wise BOM's figures colour by colour (21 Dec 2026): the form prices a line from its colour's.
        byColour:
          b.status === 'APPROVED'
            ? b.colourCosts.map((c) => {
                const fig = bomFiguresFor(b, c.colour)
                return { colour: c.colour, cost: seeCosts ? fig.cost : null, price: fig.price }
              })
            : [],
      })),
    })),
  })
})

/** GET /api/sales/quotations/summary — the cards over the list. */
router.get('/summary', requirePermission(MODULE, 'view'), async (_req, res) => {
  const today = startOfToday()
  const since = new Date(today.getFullYear(), today.getMonth() - 2, 1)
  const [open, expired, recent] = await Promise.all([
    prisma.salesQuotation.aggregate({ where: { status: 'SENT', OR: [{ validUntil: null }, { validUntil: { gte: today } }] }, _count: true, _sum: { taxableAmount: true } }),
    prisma.salesQuotation.count({ where: { status: 'SENT', validUntil: { lt: today } } }),
    prisma.salesQuotation.groupBy({ by: ['status'], where: { quoteDate: { gte: since }, status: { in: ['WON', 'LOST'] } }, _count: true }),
  ])
  const won = recent.find((r) => r.status === 'WON')?._count ?? 0
  const lost = recent.find((r) => r.status === 'LOST')?._count ?? 0
  res.json({
    success: true,
    data: {
      open: { count: open._count, value: Number(open._sum.taxableAmount ?? 0) },
      expired,
      won,
      lost,
      winRate: won + lost > 0 ? Math.round((won / (won + lost)) * 100) : null,
    },
  })
})

/** GET /api/sales/quotations — filters: q, status (or EXPIRED), customerId, from, to, page, limit. */
router.get('/', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const seeCosts = maySeeCosts(req.user)
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  const and: Prisma.SalesQuotationWhereInput[] = []
  const q = text(req.query.q)
  if (q) {
    and.push({
      OR: [
        { quoteNumber: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { customerRef: { contains: q, mode: 'insensitive' } },
        { lines: { some: { styleCode: { contains: q, mode: 'insensitive' } } } },
      ],
    })
  }
  const status = text(req.query.status)
  if (status === 'EXPIRED') and.push({ status: 'SENT', validUntil: { lt: startOfToday() } })
  else if (status) {
    if (!(STATUSES as readonly string[]).includes(status)) throw new AppError(`Unknown status '${status}'`, 400, 'BAD_STATUS')
    and.push({ status })
  }
  const customerId = text(req.query.customerId)
  if (customerId) and.push({ customerId })
  const from = text(req.query.from)
  const to = text(req.query.to)
  if (from || to) {
    const end = to ? new Date(to) : null
    if (end) end.setDate(end.getDate() + 1)
    and.push({ quoteDate: { ...(from && { gte: new Date(from) }), ...(end && { lt: end }) } })
  }
  const where: Prisma.SalesQuotationWhereInput = and.length ? { AND: and } : {}
  const [rows, total] = await Promise.all([
    prisma.salesQuotation.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, billingCity: true } },
        brand: { select: { name: true } },
        orders: { select: { id: true, soNumber: true } },
        _count: { select: { lines: true } },
        lines: { select: { qty: true, amount: true, bomCost: true } },
      },
      orderBy: [{ quoteDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.salesQuotation.count({ where }),
  ])
  res.json({
    success: true,
    data: rows.map(({ lines, ...r }) => {
      // A job-work quotation has no margin over the BOM (one saved before 14 Dec 2026 may still carry its cost).
      const costed = r.isJobWork ? [] : lines.filter((l) => l.bomCost != null)
      const cost = costed.reduce((s, l) => s + Number(l.bomCost) * Number(l.qty), 0)
      const value = costed.reduce((s, l) => s + Number(l.amount), 0)
      return {
        ...r,
        pieces: lines.reduce((s, l) => s + Number(l.qty), 0),
        /** Margin over BOM cost on the lines that have one, before the bill discount; for those who may see costs. */
        marginPercent: seeCosts && value > 0 && costed.length ? Math.round(((value - cost) / value) * 1000) / 10 : null,
      }
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  })
})

/**
 * GET /api/sales/quotations/next-number?brandId=&date=
 *
 * The number the next quotation under a brand will take, for the form to
 * show before saving (9 Dec 2026, the owner). Read only: the number is still
 * given on save, so a quotation saved in between takes it and this one the next.
 */
router.get('/next-number', requirePermission(MODULE, 'view'), async (req, res) => {
  const brandId = typeof req.query.brandId === 'string' && req.query.brandId ? req.query.brandId : null
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? new Date(req.query.date) : new Date()
  res.json({ success: true, data: { number: await peekBrandDocumentNumber(prisma, 'QT', brandId, date) } })
})

router.get('/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const quote = await prisma.salesQuotation.findUnique({ where: { id: req.params.id }, include: quoteInclude })
  if (!quote) throw new AppError('Quotation not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: costsFor(req, quote) })
})

/** GET /api/sales/quotations/:id/print — the quotation sent to the buyer. */
router.get('/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const quote = await prisma.salesQuotation.findUnique({ where: { id: req.params.id }, include: quoteInclude })
  if (!quote) throw new AppError('Quotation not found', 404, 'NOT_FOUND')
  const header = await getPrintHeader('QT')
  const taxMode = Number(quote.igst) > 0 ? 'IGST' : Number(quote.cgst) > 0 ? 'CGST_SGST' : 'NONE'
  res.json({
    success: true,
    data: { ...header, quote, taxMode, placeOfSupplyState: stateName(quote.placeOfSupplyCode), totalInWords: amountInWords(Number(quote.totalAmount)) },
  })
})

/** Saves a quotation inside the caller's transaction. Exported for the checks that roll it back. */
export async function createQuote(tx: Prisma.TransactionClient, data: QuoteInput, userId: string, canOverride = false) {
  const { header, lines, charges } = await priceQuote(tx, data, { canOverride, by: { id: userId } })
  const quoteDate = data.quoteDate ?? new Date()
  // Priced and checked first: a refused quotation takes no number.
  // The brand's prefix on the one quotation count (lib/brandNumber).
  const quoteNumber = await nextBrandDocumentNumber(tx, 'QT', header.brandId, quoteDate)
  return tx.salesQuotation.create({
    data: {
      ...header,
      quoteNumber,
      quoteDate,
      status: data.send ? 'SENT' : 'DRAFT',
      sentAt: data.send ? new Date() : null,
      createdById: userId,
      lines: { create: lines },
      charges: { create: charges },
    },
    include: quoteInclude,
  })
}

/** One audit entry for each change of a charge's GST a save made: who, when, why, from what to what. */
async function auditChargeOverrides(req: AuthRequest, doc: { id: string; number: string }, after: Array<{ chargeTypeId: string; taxSnapshot?: unknown }>, before: Array<{ taxSnapshot?: unknown }> = []) {
  for (const o of overridesMade(after, before)) {
    await writeAuditLog(req, { module: 'sales', action: 'UPDATE', entityType: 'SalesChargeGstOverride', entityId: doc.id, after: { document: doc.number, ...o } })
  }
}

router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = quoteSchema.parse(req.body)
  const quote = await prisma.$transaction((tx) => createQuote(tx, data, req.user!.id, mayOverrideSaleChargeGst(req.user)), { timeout: 30_000 })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'SalesQuotation', entityId: quote.id, after: quote })
  await auditChargeOverrides(req, { id: quote.id, number: quote.quoteNumber }, quote.charges)
  res.status(201).json({ success: true, message: `${quote.quoteNumber} ${quote.status === 'SENT' ? 'saved and marked sent' : 'saved as a draft'}`, data: costsFor(req, quote) })
})

/** PATCH — a draft or sent quotation changed, until it is won or lost. */
router.patch('/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = quoteSchema.parse(req.body)
  const { before, after } = await prisma.$transaction(
    async (tx) => {
      const before = await tx.salesQuotation.findUnique({ where: { id: req.params.id }, include: quoteInclude })
      if (!before) throw new AppError('Quotation not found', 404, 'NOT_FOUND')
      if (before.status === 'WON' || before.status === 'LOST') {
        throw new AppError(`${before.quoteNumber} is ${before.status.toLowerCase()}, so it can no longer change. Copy it into a new one.`, 409, 'DECIDED')
      }
      const { header, lines, charges } = await priceQuote(tx, data, { saved: before.charges, canOverride: mayOverrideSaleChargeGst(req.user), by: { id: req.user!.id } })
      await tx.salesQuotationLine.deleteMany({ where: { quoteId: before.id } })
      await tx.salesQuotationCharge.deleteMany({ where: { quoteId: before.id } })
      const sending = data.send && before.status === 'DRAFT'
      // A draft's number follows its brand; once sent it is fixed.
      const quoteNumber =
        before.status === 'DRAFT' && (header.brandId ?? null) !== (before.brandId ?? null)
          ? await rebrandedNumber(tx, 'QT', before.quoteNumber, header.brandId)
          : before.quoteNumber
      const after = await tx.salesQuotation.update({
        where: { id: before.id },
        data: {
          ...header,
          quoteNumber,
          quoteDate: data.quoteDate ?? before.quoteDate,
          ...(sending ? { status: 'SENT', sentAt: new Date() } : {}),
          lines: { create: lines },
          charges: { create: charges },
        },
        include: quoteInclude,
      })
      return { before, after }
    },
    { timeout: 30_000 },
  )
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'SalesQuotation', entityId: after.id, before, after })
  await auditChargeOverrides(req, { id: after.id, number: after.quoteNumber }, after.charges, before.charges)
  res.json({ success: true, message: `${after.quoteNumber} saved`, data: costsFor(req, after) })
})

// POST /:id/sent — handed to the buyer.
router.post('/:id/sent', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const before = await prisma.salesQuotation.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('Quotation not found', 404, 'NOT_FOUND')
  if (before.status !== 'DRAFT') throw new AppError(`${before.quoteNumber} is already ${before.status.toLowerCase()}`, 409, 'NOT_DRAFT')
  const after = await prisma.salesQuotation.update({ where: { id: before.id }, data: { status: 'SENT', sentAt: new Date() }, include: quoteInclude })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'SalesQuotation', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.quoteNumber} marked sent`, data: costsFor(req, after) })
})

/** Marks a quotation lost inside the caller's transaction. */
export async function loseQuote(tx: Prisma.TransactionClient, id: string, reason: string) {
  const before = await tx.salesQuotation.findUnique({ where: { id } })
  if (!before) throw new AppError('Quotation not found', 404, 'NOT_FOUND')
  if (before.status === 'WON' || before.status === 'LOST') throw new AppError(`${before.quoteNumber} is already ${before.status.toLowerCase()}`, 409, 'DECIDED')
  return tx.salesQuotation.update({ where: { id }, data: { status: 'LOST', decidedAt: new Date(), lostReason: reason }, include: quoteInclude })
}

// POST /:id/lost — the buyer said no; why is kept for the win/loss report.
router.post('/:id/lost', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3, 'Say why, in a few words').max(500) }).parse(req.body ?? {})
  const after = await prisma.$transaction((tx) => loseQuote(tx, req.params.id, reason))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'SalesQuotation', entityId: after.id, after })
  res.json({ success: true, message: `${after.quoteNumber} marked lost`, data: costsFor(req, after) })
})

export default router
