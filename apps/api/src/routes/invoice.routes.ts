import { chargeSnapshot, invoiceLineDescription } from '@ld-erp/shared'
import { Router } from 'express'
import type { InvoiceStatus, Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@ld-erp/database'
import { AuthRequest, requirePermission, userCan } from '../middleware/auth'
import { mayOverrideSaleChargeGst } from '../middleware/auth'
import { overridesMade } from '../services/salesCharges'
import { AppError } from '../middleware/errorHandler'
import { writeAuditLog } from '../lib/audit'
import { postWithin } from '../services/accounts/posting.service'
import { applyRoundOff, nextDocumentNumber, resolvePlaceOfSupply } from '../lib/docNumber'
import { amountInWords, getPrintHeader } from '../lib/printData'
import { stateName } from '../lib/gstStates'
import { chargeRowOf, foldChargesIntoHsn, priceSalesCharges, saleChargeSchema } from '../services/salesCharges'
import { orderReconciliation } from '../services/reconciliation.service'
import { orderBrand } from '../lib/orderBrand'

/**
 * Sales invoices: the tax invoice for goods that have gone out on a challan.
 *
 * One invoice bills one dispatched challan — the pieces on it, at the rates
 * agreed on the order. Nothing on the lines is typed: the quantity is what
 * the challan sent, the rate, discount and GST rate are the order line's,
 * and the order's discount on the whole bill is shared out in proportion.
 * What is typed is what an invoice carries beyond the goods: its date and
 * due date, the addresses, the transport and e-way bill, and the charges —
 * offered as whatever of the order's charges no earlier invoice has billed.
 *
 * An invoice is final when saved: there is no draft. A mistake is cancelled,
 * with a reason, while nothing has been received against it, and the challan
 * can then be billed again. No IRN: LD is below the e-invoice limit (the
 * business's answer of 9 Oct 2026).
 *
 * Mounted at /api/sales/invoices, ahead of /api/sales. Read by Sales and by
 * Accounts, who chase the money.
 */

const router = Router()
const MODULE = 'sales'

const round2 = (n: number) => Math.round(n * 100) / 100
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

const IST = 330 * 60_000
/** A moment's calendar day in India, as YYYY-MM-DD: what the person billing calls "the date". */
const istDay = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10)
const shortDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** The first and the last-plus-one moments, in India, of the financial year a date falls in. */
function yearAround(d: Date, startMonth: number) {
  const ist = new Date(d.getTime() + IST)
  const startYear = ist.getUTCMonth() + 1 >= startMonth ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1
  return {
    gte: new Date(Date.UTC(startYear, startMonth - 1, 1) - IST),
    lt: new Date(Date.UTC(startYear + 1, startMonth - 1, 1) - IST),
  }
}

/**
 * The latest invoice in the financial year of a date, cancelled ones aside.
 * Invoice numbers run in date order through the year, so a new invoice is
 * never dated before it (GST expects one consecutive series).
 */
async function lastInvoiceOfYear(db: Prisma.TransactionClient | typeof prisma, date: Date) {
  const company = await db.company.findFirst({ select: { fyStartMonth: true } })
  const year = yearAround(date, company?.fyStartMonth ?? 4)
  const last = await db.salesInvoice.findFirst({
    where: { status: { not: 'CANCELLED' }, invoiceDate: year },
    orderBy: [{ invoiceDate: 'desc' }, { createdAt: 'desc' }],
    select: { invoiceNumber: true, invoiceDate: true },
  })
  return { yearStart: istDay(year.gte), last: last && { invoiceNumber: last.invoiceNumber, day: istDay(last.invoiceDate) } }
}

/** For the form: today in India, the year's first day, and its last invoice. */
async function dateRangeFor(today: Date) {
  const { yearStart, last } = await lastInvoiceOfYear(prisma, today)
  return { today: istDay(today), yearStart, lastInvoice: last }
}

/** Sales and Accounts both read invoices. */
function mustSee(req: AuthRequest) {
  if (!userCan(req.user, MODULE, 'view') && !userCan(req.user, 'accounts', 'view')) {
    throw new AppError('You do not have permission to view invoices', 403, 'FORBIDDEN')
  }
}

const chargeSchema = saleChargeSchema.extend({
  /** This charge bills our own material used on a job-work order that bills it separately. */
  ownMaterial: z.boolean().optional(),
})

export const invoiceSchema = z
  .object({
    dcId: z.string().min(1, 'Say which challan to bill'),
    invoiceDate: z.coerce.date().optional(),
    dueDate: z.coerce.date().optional().nullable(),
    billingAddress: z.string().max(500).optional().nullable(),
    shippingAddress: z.string().max(500).optional().nullable(),
    transporter: z.string().max(120).optional().nullable(),
    vehicleNumber: z.string().max(30).optional().nullable(),
    lrNumber: z.string().max(60).optional().nullable(),
    eWayBillNumber: z.string().max(30).optional().nullable(),
    eWayBillDate: z.coerce.date().optional().nullable(),
    // As the old ERP's invoice carried them (28 Nov 2026).
    lrDate: z.coerce.date().optional().nullable(),
    /** The consignee, apart from the buyer billed. Left out: the customer's shipping details. */
    shipToName: z.string().trim().max(200).optional().nullable(),
    shipToGstin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^$|^[0-9]{2}[A-Z0-9]{13}$/, 'A GSTIN is 15 characters, starting with the two-digit state code')
      .optional()
      .nullable(),
    shipToState: z.string().trim().max(60).optional().nullable(),
    shipToStateCode: z.string().trim().regex(/^$|^[0-9]{2}$/, 'A state code is two digits').optional().nullable(),
    /** Packages the goods went in. Cartons left out: the challan's count. */
    bales: z.number().int().min(0).max(100000).optional().nullable(),
    rolls: z.number().int().min(0).max(100000).optional().nullable(),
    cartons: z.number().int().min(0).max(100000).optional().nullable(),
    /** Pieces (rolls) in a line counted in metres or kilos — by its order line and grade. */
    linePcs: z
      .array(z.object({ soLineId: z.string().min(1), grade: z.string().optional(), pcs: z.number().min(0).max(1000000) }))
      .max(500)
      .optional(),
    charges: z.array(chargeSchema).max(20).optional(),
    otherCharges: z.number().min(0).optional(),
    notes: z.string().max(1000).optional().nullable(),
    terms: z.string().max(2000).optional().nullable(),
  })
  .superRefine((d, ctx) => {
    const ids = (d.charges ?? []).map((c) => c.chargeTypeId)
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['charges'], message: 'The same charge appears twice. Put it on one row.' })
    }
    if (d.invoiceDate && d.dueDate && d.dueDate < d.invoiceDate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dueDate'], message: 'The due date cannot be before the invoice date' })
    }
  })

type InvoiceInput = z.infer<typeof invoiceSchema>

/** A challan with what billing it needs: its order, the order's lines and charges, and what is billed already. */
const billableInclude = {
  so: {
    include: {
      customer: {
        select: {
          id: true,
          name: true,
          gstin: true,
          phone: true,
          creditDays: true,
          billingAddress: true,
          billingCity: true,
          billingState: true,
          billingStateCode: true,
          billingPincode: true,
          // The consignee's details, unless the invoice says otherwise.
          shippingAddress: true,
          shippingCity: true,
          shippingState: true,
          shippingStateCode: true,
          shippingPincode: true,
          shippingGstin: true,
        },
      },
      charges: { include: { chargeType: { select: { id: true, name: true } } }, orderBy: { sortOrder: 'asc' } },
      invoices: {
        where: { status: { not: 'CANCELLED' } },
        // A charge for our own material is not one of the order's charges, so it never counts against them.
        select: { id: true, invoiceNumber: true, otherCharges: true, charges: { where: { ownMaterial: false }, select: { chargeTypeId: true, amount: true } } },
      },
    },
  },
  lines: {
    include: {
      item: { select: { id: true, code: true, name: true, color: true, hsnCode: true } },
      uom: { select: { symbol: true } },
      soLine: true,
      sizes: { include: { size: { select: { code: true, sequence: true } } }, orderBy: { size: { sequence: 'asc' } } },
    },
  },
  invoices: { where: { status: { not: 'CANCELLED' } }, select: { id: true, invoiceNumber: true } },
  fgCartons: { select: { id: true } },
} satisfies Prisma.DeliveryChallanInclude

/** A unit that is itself a count of pieces: no separate PCS on its line. */
export const countsPieces = (symbol: string | null | undefined) => /^(pcs?|nos?|pieces?|units?|set|sets|pair|pairs)$/i.test((symbol ?? '').trim())

/**
 * The consignee an invoice starts from: the customer's shipping details, and
 * where it has none of its own, the buyer itself — same GSTIN and state. A
 * shipping address in another state with no GSTIN of its own keeps the GSTIN
 * blank rather than borrow the buyer's, which would be wrong there.
 */
function consigneeOf(c: {
  name: string
  gstin: string | null
  billingState: string | null
  billingStateCode: string | null
  shippingAddress: string | null
  shippingCity: string | null
  shippingState: string | null
  shippingStateCode: string | null
  shippingPincode: string | null
  shippingGstin: string | null
}) {
  const elsewhere = Boolean(c.shippingStateCode && c.billingStateCode && c.shippingStateCode !== c.billingStateCode)
  return {
    name: c.name,
    gstin: c.shippingGstin ?? (elsewhere ? null : c.gstin),
    state: c.shippingState ?? c.billingState,
    stateCode: c.shippingStateCode ?? c.billingStateCode,
    address: joinAddress(c.shippingAddress, c.shippingCity, c.shippingState, c.shippingPincode) || null,
  }
}

/** Cartons on the challan: the scanned finished-goods cartons, else the count typed on it. */
const challanCartons = (dc: { cartons: number | null; fgCartons: Array<unknown> }) =>
  dc.fgCartons.length || dc.cartons || null

type Billable = Prisma.DeliveryChallanGetPayload<{ include: typeof billableInclude }>

/** A challan that can be billed now: dispatched, and not billed already. */
export async function loadBillable(db: Prisma.TransactionClient | typeof prisma, dcId: string): Promise<Billable> {
  const dc = await db.deliveryChallan.findUnique({ where: { id: dcId }, include: billableInclude })
  if (!dc) throw new AppError('Delivery challan not found', 404, 'NOT_FOUND')
  if (dc.status !== 'DISPATCHED' && dc.status !== 'DELIVERED') {
    throw new AppError(
      dc.status === 'DRAFT'
        ? `${dc.dcNumber} is still a draft. Dispatch it before billing it.`
        : `${dc.dcNumber} is ${dc.status.toLowerCase()}, so there is nothing to bill`,
      409,
      'NOT_DISPATCHED',
    )
  }
  if (dc.invoices.length) {
    throw new AppError(`${dc.dcNumber} is already billed on ${dc.invoices[0].invoiceNumber}`, 409, 'ALREADY_INVOICED')
  }
  return dc
}

/** The challan's lines as they bill: its pieces at the order line's terms. */
function billLines(dc: Billable) {
  const lines = dc.lines
    .filter((l) => l.soLine && Number(l.qty) > 0)
    .map((l) => {
      const so = l.soLine!
      const qty = Number(l.qty)
      // B-grade pieces bill at the order line's B-grade rate, when it has one.
      const unitPrice = l.grade === 'B' && so.bGradeRate != null ? Number(so.bGradeRate) : Number(so.unitPrice)
      const discount = Number(so.discount)
      return {
        dcLine: l,
        soLine: so,
        qty,
        unitPrice,
        discount,
        gstRate: Number(so.gstRate),
        gross: round2(qty * unitPrice * (1 - discount / 100)),
      }
    })
  if (!lines.length) throw new AppError(`${dc.dcNumber} has nothing on it to bill`, 409, 'NOTHING_TO_BILL')
  return lines
}

/**
 * What of the order's charges is still to be billed: each charge less what
 * earlier invoices of the order carried, and the same for other charges.
 * The first invoice of an order is usually offered all of them.
 */
export function chargesStillToBill(dc: Billable) {
  const billed = new Map<string, number>()
  let otherBilled = 0
  for (const inv of dc.so.invoices) {
    otherBilled += Number(inv.otherCharges)
    for (const c of inv.charges) billed.set(c.chargeTypeId, (billed.get(c.chargeTypeId) ?? 0) + Number(c.amount))
  }
  return {
    // Billed as the order priced it: GST included in the figure, added on
    // top, or none. What is left is counted in the figures typed.
    charges: dc.so.charges
      .map((c) => ({
        chargeTypeId: c.chargeTypeId,
        name: c.chargeType.name,
        amount: round2(Math.max(0, Number(c.amount) - (billed.get(c.chargeTypeId) ?? 0))),
        gstRate: Number(c.gstRate),
        taxTreatment: c.taxTreatment,
        sourceChargeId: c.id, taxSnapshot: c.taxSnapshot,
        amountMode: chargeSnapshot(c.taxSnapshot)?.amountMode ?? 'FIXED',
        inputAmount: chargeSnapshot(c.taxSnapshot)?.amountMode === 'PERCENT' ? chargeSnapshot(c.taxSnapshot)!.inputAmount : round2(Math.max(0, Number(c.amount) - (billed.get(c.chargeTypeId) ?? 0))),
      }))
      .filter((c) => c.amount > 0),
    otherCharges: round2(Math.max(0, Number(dc.so.otherCharges) - otherBilled)),
  }
}

/**
 * Prices an invoice for a challan. The server's figures are the record; the
 * form shows the same sums as a preview.
 */
async function priceInvoice(tx: Prisma.TransactionClient, dc: Billable, data: InvoiceInput, canOverride = false, by: { id: string } | null = null) {
  const order = dc.so
  const { placeOfSupplyCode, isIntraState } = await resolvePlaceOfSupply(tx, order.customerId, order.placeOfSupplyCode)
  const bills = billLines(dc)

  // The order's discount on the whole bill, shared out by this invoice's share of the goods.
  const subtotal = round2(bills.reduce((s, b) => s + b.gross, 0))
  const orderSubtotal = Number(order.subtotal)
  const discountAmount =
    orderSubtotal > 0 ? round2(Math.min(subtotal, (Number(order.discountAmount) * subtotal) / orderSubtotal)) : 0
  const taxableAmount = round2(subtotal - discountAmount)
  const factor = subtotal > 0 ? taxableAmount / subtotal : 1
  // Each line's share, rounded. Whatever paisa the rounding leaves goes on the
  // biggest line, so the lines add up to the invoice's taxable total exactly.
  const values = bills.map((b) => round2(b.gross * factor))
  const drift = round2(taxableAmount - values.reduce((s, v) => s + v, 0))
  if (drift !== 0) {
    const biggest = values.indexOf(Math.max(...values))
    values[biggest] = round2(values[biggest] + drift)
  }

  const lines = bills.map((b, i) => {
    const taxableValue = values[i]
    const tax = (taxableValue * b.gstRate) / 100
    const cgst = isIntraState ? round2(tax / 2) : 0
    const sgst = isIntraState ? round2(tax / 2) : 0
    const igst = isIntraState ? 0 : round2(tax)
    return {
      itemId: b.dcLine.itemId ?? b.soLine.itemId,
      soLineId: b.soLine.id,
      grade: b.dcLine.grade,
      description: invoiceLineDescription(b.dcLine.grade, b.soLine.description),
      hsnCode: b.soLine.hsnCode ?? b.dcLine.item?.hsnCode ?? null,
      qty: b.qty,
      unitPrice: b.unitPrice,
      discount: b.discount,
      taxableValue,
      gstRate: b.gstRate,
      cgst,
      sgst,
      igst,
      /** The line's value with its GST. */
      amount: round2(taxableValue + cgst + sgst + igst),
      sortOrder: i,
    }
  })

  // A charge for our own material only where the order says it is billed separately.
  if (data.charges?.some((c) => c.ownMaterial && c.amount > 0) && !(order.isJobWork && order.ownMaterialBilling === 'BILLED')) {
    throw new AppError(`${order.soNumber} does not bill our own material separately, so the invoice carries no charge for it. Change the order if that was agreed with the customer.`, 400, 'OWN_MATERIAL_NOT_BILLED')
  }
  // Each charge as the order priced it (GST included, added on top, or none),
  // at the goods' rate unless its type has its own: one row per rate. What a
  // charge adds to the bill is its value without GST here and its GST with
  // the rest — exactly the figure typed when that figure includes GST.
  const goods = lines.map((l) => ({ taxable: l.taxableValue, gstRate: l.gstRate }))
  const treatmentByType = new Map(order.charges.map((c) => [c.chargeTypeId, c.taxTreatment]))
  const charges = await priceSalesCharges(tx, data.charges, isIntraState, goods, { split: true, treatmentByType, saved: order.charges, canOverride, by })
  const chargeTotal = round2(charges.reduce((s, c) => s + c.netAmount, 0))
  const sum = (k: 'cgst' | 'sgst' | 'igst') =>
    round2(lines.reduce((s, l) => s + l[k], 0) + charges.reduce((s, c) => s + c[k], 0))
  const cgst = sum('cgst')
  const sgst = sum('sgst')
  const igst = sum('igst')
  const otherCharges = round2(data.otherCharges ?? 0)
  const { rounded, roundOff } = applyRoundOff(taxableAmount + chargeTotal + cgst + sgst + igst + otherCharges)

  // Brokerage falls on the goods, at the order's rate.
  const brokeragePercent = order.brokeragePercent != null ? Number(order.brokeragePercent) : null
  const brokerageAmount = round2((taxableAmount * (brokeragePercent ?? 0)) / 100)

  return {
    placeOfSupplyCode,
    isIntraState,
    lines,
    charges: charges.map(({ sortOrder: _s, ...c }) => ({ ...c, ownMaterial: !!data.charges?.find((x) => x.chargeTypeId === c.chargeTypeId)?.ownMaterial })),
    subtotal,
    discountAmount,
    taxableAmount,
    cgst,
    sgst,
    igst,
    otherCharges,
    roundOff,
    totalAmount: rounded,
    brokeragePercent,
    brokerageAmount,
  }
}

const joinAddress = (...parts: Array<string | null | undefined>) =>
  parts.map((p) => p?.trim()).filter(Boolean).join(', ')

const addDays = (d: Date, days: number) => {
  const out = new Date(d)
  out.setDate(out.getDate() + days)
  return out
}

/**
 * GET /api/sales/invoices/prepare?dcId=
 *
 * Everything the invoice form opens with for one challan: the order and the
 * customer, the lines at the order's terms with their sizes, the order's
 * charges still to bill, and the transport off the challan.
 */
router.get('/prepare', requirePermission(MODULE, 'create'), async (req, res) => {
  const dcId = text(req.query.dcId)
  if (!dcId) throw new AppError('Say which challan to bill', 400, 'NO_CHALLAN')
  const dc = await loadBillable(prisma, dcId)
  const order = dc.so
  const c = order.customer
  let isIntraState: boolean | null = null
  let placeOfSupplyCode: string | null = null
  let placeOfSupplyProblem: string | null = null
  try {
    const pos = await resolvePlaceOfSupply(prisma, order.customerId, order.placeOfSupplyCode)
    isIntraState = pos.isIntraState
    placeOfSupplyCode = pos.placeOfSupplyCode
  } catch (err) {
    if (!(err instanceof AppError)) throw err
    placeOfSupplyProblem = err.message
  }
  const still = chargesStillToBill(dc)
  const today = new Date()
  // A job-work order that bills our own material separately: what it cost, and what is still to bill.
  const own =
    order.isJobWork && order.ownMaterialBilling === 'BILLED'
      ? (await prisma.$transaction((tx) => orderReconciliation(tx, order.id))).ownMaterial
      : null
  const broker = order.brokerId ? await prisma.broker.findUnique({ where: { id: order.brokerId }, select: { name: true } }) : null

  res.json({
    success: true,
    data: {
      // auto: the order says whose material it is (31 Dec 2026), so the invoice adds the charge itself; still editable.
      ownMaterial: own && { cost: own.value, markupPct: own.markupPct, charge: own.charge, billed: own.billed, toBill: own.toBill, lines: own.lines, auto: !!own.source },
      challan: {
        id: dc.id,
        dcNumber: dc.dcNumber,
        dcDate: dc.dcDate,
        status: dc.status,
        deliveryAddress: dc.deliveryAddress,
        transporter: dc.transporter,
        vehicleNumber: dc.vehicleNumber,
        lrNumber: dc.lrNumber,
        eWayBillNumber: dc.eWayBillNumber,
        cartons: dc.cartons,
      },
      order: {
        id: order.id,
        soNumber: order.soNumber,
        orderDate: order.orderDate,
        customerPORef: order.customerPORef,
        customerPODate: order.customerPODate,
        isJobWork: order.isJobWork,
        placeOfSupplyCode: order.placeOfSupplyCode,
        placeOfSupplyState: stateName(order.placeOfSupplyCode),
        billingAddress: order.billingAddress,
        deliveryAddress: order.deliveryAddress,
        terms: order.terms,
        subtotal: Number(order.subtotal),
        discountAmount: Number(order.discountAmount),
        brokeragePercent: order.brokeragePercent != null ? Number(order.brokeragePercent) : null,
      },
      customer: {
        id: c.id,
        name: c.name,
        gstin: c.gstin,
        creditDays: c.creditDays,
        billingAddress: joinAddress(c.billingAddress, c.billingCity, c.billingState, c.billingPincode),
      },
      isIntraState,
      placeOfSupplyProblem,
      /**
       * What the invoice prints beyond the form, for the preview before it is
       * saved (15 Dec 2026): where it is supplied, the brand, the agent, and the
       * buyer's contact and states — as the print endpoint reads them.
       */
      print: {
        placeOfSupplyCode,
        placeOfSupplyState: stateName(placeOfSupplyCode),
        brand: await orderBrand(prisma, { soId: order.id }),
        broker: broker?.name ?? null,
        customer: {
          phone: c.phone,
          billingState: c.billingState,
          billingStateCode: c.billingStateCode,
          shippingGstin: c.shippingGstin,
          shippingState: c.shippingState,
          shippingStateCode: c.shippingStateCode,
        },
      },
      // Filled in on the form, and changeable there (28 Nov 2026).
      consignee: consigneeOf(c),
      packages: { cartons: challanCartons(dc) },
      lines: billLines(dc).map((b) => ({
        soLineId: b.soLine.id,
        grade: b.dcLine.grade,
        item: b.dcLine.item,
        /** The unit it went in; one that is not a count of pieces asks for PCS. */
        uom: b.dcLine.uom?.symbol ?? null,
        needsPcs: Boolean(b.dcLine.uom?.symbol) && !countsPieces(b.dcLine.uom?.symbol),
        styleCode: b.soLine.styleCode,
        color: b.soLine.color,
        gender: b.soLine.gender,
        fabric: b.soLine.fabric,
        printName: b.soLine.printName,
        description: b.soLine.description,
        hsnCode: b.soLine.hsnCode ?? b.dcLine.item?.hsnCode ?? null,
        taxExempt: b.soLine.taxExempt,
        qty: b.qty,
        unitPrice: b.unitPrice,
        discount: b.discount,
        gstRate: b.gstRate,
        sizes: b.dcLine.sizes.map((s) => ({ code: s.size.code, qty: Number(s.qty) })),
      })),
      charges: still.charges,
      otherCharges: still.otherCharges,
      defaults: { invoiceDate: today, dueDate: addDays(today, c.creditDays ?? 0) },
      /** The dates the invoice may take, in India: from the year's last invoice (or the order) up to today. */
      dateRange: await dateRangeFor(today),
    },
  })
})

/**
 * GET /api/sales/invoices/waiting
 *
 * Challans that have gone and are not billed yet, oldest first: the work in
 * front of whoever raises invoices.
 */
router.get('/waiting', async (req: AuthRequest, res) => {
  mustSee(req)
  const q = text(req.query.q)
  const rows = await prisma.deliveryChallan.findMany({
    where: {
      status: { in: ['DISPATCHED', 'DELIVERED'] },
      invoices: { none: { status: { not: 'CANCELLED' } } },
      ...(q
        ? {
            OR: [
              { dcNumber: { contains: q, mode: 'insensitive' } },
              { so: { soNumber: { contains: q, mode: 'insensitive' } } },
              { customer: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      dcNumber: true,
      dcDate: true,
      status: true,
      eWayBillNumber: true,
      so: { select: { id: true, soNumber: true, customerPORef: true, isJobWork: true } },
      customer: { select: { id: true, name: true, billingCity: true, shippingCity: true } },
      lines: { select: { qty: true, soLine: { select: { unitPrice: true, discount: true } } } },
    },
    orderBy: [{ dcDate: 'asc' }, { createdAt: 'asc' }],
    take: 200,
  })
  res.json({
    success: true,
    data: rows.map(({ lines, ...r }) => ({
      ...r,
      pieces: lines.reduce((s, l) => s + Number(l.qty), 0),
      // Before GST and the order's discount on the whole bill: a guide, not the invoice.
      value: round2(
        lines.reduce(
          (s, l) => s + Number(l.qty) * Number(l.soLine?.unitPrice ?? 0) * (1 - Number(l.soLine?.discount ?? 0) / 100),
          0,
        ),
      ),
    })),
  })
})

const startOfToday = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

/** GET /api/sales/invoices/summary — what the cards on the invoice list show. */
router.get('/summary', async (req: AuthRequest, res) => {
  mustSee(req)
  const today = startOfToday()
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1)
  const open = { status: { in: ['UNPAID', 'PARTIAL'] as InvoiceStatus[] } }
  const [unpaid, overdue, month, waiting] = await Promise.all([
    prisma.salesInvoice.aggregate({ where: open, _count: true, _sum: { balanceAmount: true } }),
    prisma.salesInvoice.aggregate({ where: { ...open, dueDate: { lt: today } }, _count: true, _sum: { balanceAmount: true } }),
    prisma.salesInvoice.aggregate({
      where: { status: { not: 'CANCELLED' }, invoiceDate: { gte: monthStart } },
      _count: true,
      _sum: { totalAmount: true },
    }),
    prisma.deliveryChallan.count({
      where: { status: { in: ['DISPATCHED', 'DELIVERED'] }, invoices: { none: { status: { not: 'CANCELLED' } } } },
    }),
  ])
  res.json({
    success: true,
    data: {
      unpaid: { count: unpaid._count, amount: Number(unpaid._sum.balanceAmount ?? 0) },
      overdue: { count: overdue._count, amount: Number(overdue._sum.balanceAmount ?? 0) },
      thisMonth: { count: month._count, amount: Number(month._sum.totalAmount ?? 0) },
      waiting,
    },
  })
})

/** GET /api/sales/invoices — filters: q, status, customerId, soId, from, to, due=overdue, page, limit. */
router.get('/', async (req: AuthRequest, res) => {
  mustSee(req)
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
  const and: Prisma.SalesInvoiceWhereInput[] = []
  const q = text(req.query.q)
  if (q) {
    and.push({
      OR: [
        { invoiceNumber: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { so: { soNumber: { contains: q, mode: 'insensitive' } } },
        { dc: { dcNumber: { contains: q, mode: 'insensitive' } } },
      ],
    })
  }
  const status = text(req.query.status)
  if (status) {
    if (!['UNPAID', 'PARTIAL', 'PAID', 'CANCELLED'].includes(status)) {
      throw new AppError(`Unknown status '${status}'`, 400, 'BAD_STATUS')
    }
    and.push({ status: status as InvoiceStatus })
  }
  const customerId = text(req.query.customerId)
  if (customerId) and.push({ customerId })
  const soId = text(req.query.soId)
  if (soId) and.push({ soId })
  const from = text(req.query.from)
  const to = text(req.query.to)
  if (from || to) {
    const end = to ? new Date(to) : null
    if (end) end.setDate(end.getDate() + 1)
    and.push({ invoiceDate: { ...(from && { gte: new Date(from) }), ...(end && { lt: end }) } })
  }
  const due = text(req.query.due)
  if (due) {
    if (due !== 'overdue') throw new AppError(`Unknown due filter '${due}'`, 400, 'BAD_DUE')
    and.push({ status: { in: ['UNPAID', 'PARTIAL'] }, dueDate: { lt: startOfToday() } })
  }
  const where: Prisma.SalesInvoiceWhereInput = and.length ? { AND: and } : {}

  const [rows, total] = await Promise.all([
    prisma.salesInvoice.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, billingCity: true, shippingCity: true } },
        so: { select: { id: true, soNumber: true, customerPORef: true, brand: { select: { name: true, type: true } } } },
        dc: { select: { id: true, dcNumber: true } },
        _count: { select: { lines: true } },
      },
      orderBy: [{ invoiceDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.salesInvoice.count({ where }),
  ])
  res.json({ success: true, data: rows, pagination: { page, limit, total, pages: Math.ceil(total / limit) } })
})

const invoiceInclude = {
  customer: true,
  so: { select: { id: true, soNumber: true, orderDate: true, customerPORef: true, customerPODate: true, isJobWork: true, brand: { select: { name: true, type: true } } } },
  dc: {
    select: {
      id: true,
      dcNumber: true,
      dcDate: true,
      cartons: true,
      // Its packing list's number, named on the invoice (barcodes Phase 4).
      packingList: { select: { plNumber: true, status: true } },
      lines: {
        select: {
          soLineId: true,
          sizes: { select: { qty: true, size: { select: { code: true, sequence: true } } }, orderBy: { size: { sequence: 'asc' } } },
        },
      },
    },
  },
  lines: {
    orderBy: { sortOrder: 'asc' },
    include: {
      item: { select: { id: true, code: true, name: true, color: true, uom: { select: { symbol: true } } } },
      soLine: { select: { styleCode: true, color: true, gender: true, fabric: true, printName: true, taxExempt: true } },
    },
  },
  charges: { include: { chargeType: { select: { id: true, name: true } } } },
  createdBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  /** The agent the sale came through ("Self" on paper when none). */
  broker: { select: { id: true, name: true } },
  _count: { select: { payments: true, creditNotes: { where: { status: { not: 'CANCELLED' } } } } },
} satisfies Prisma.SalesInvoiceInclude

// GET /api/sales/invoices/:id
router.get('/:id', async (req: AuthRequest, res) => {
  mustSee(req)
  const invoice = await prisma.salesInvoice.findUnique({ where: { id: req.params.id }, include: invoiceInclude })
  if (!invoice) throw new AppError('Invoice not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: invoice })
})

/**
 * GET /api/sales/invoices/:id/print
 *
 * The tax invoice: the company and the INV template from Settings →
 * Documents, the invoice with each line's size breakup off the challan, the
 * HSN-wise tax summary GST asks for, and the total in words.
 */
router.get('/:id/print', async (req: AuthRequest, res) => {
  mustSee(req)
  const invoice = await prisma.salesInvoice.findUnique({ where: { id: req.params.id }, include: invoiceInclude })
  if (!invoice) throw new AppError('Invoice not found', 404, 'NOT_FOUND')
  const header = await getPrintHeader('INV')
  const taxMode = Number(invoice.igst) > 0 ? 'IGST' : Number(invoice.cgst) > 0 ? 'CGST_SGST' : 'NONE'

  // One row per HSN code and rate. Charges are taxed at the goods' rate, so
  // they fold into those goods' rows at their value without GST; one at a
  // rate of its own keeps its name; one with no GST is left out.
  const summary = foldChargesIntoHsn(
    invoice.lines.map((l) => ({
      hsnCode: l.hsnCode,
      gstRate: Number(l.gstRate),
      taxable: Number(l.taxableValue),
      cgst: Number(l.cgst),
      sgst: Number(l.sgst),
      igst: Number(l.igst),
    })),
    invoice.charges.map(chargeRowOf),
  )

  res.json({
    success: true,
    data: {
      ...header,
      brand: await orderBrand(prisma, { soId: invoice.soId }),
      invoice,
      taxMode,
      placeOfSupplyState: stateName(invoice.placeOfSupplyCode),
      totalInWords: amountInWords(Number(invoice.totalAmount)),
      taxInWords: amountInWords(round2(Number(invoice.cgst) + Number(invoice.sgst) + Number(invoice.igst))),
      hsnSummary: summary.map(({ charge: _charge, ...r }) => ({
        ...r,
        taxable: round2(r.taxable),
        cgst: round2(r.cgst),
        sgst: round2(r.sgst),
        igst: round2(r.igst),
      })),
    },
  })
})

/**
 * POST /api/sales/invoices
 *
 * Bills a dispatched challan. Checked and priced first, so a refused invoice
 * never takes a number.
 */
/** Bills a challan inside the caller's transaction. Exported for the checks that roll it back. */
/** One audit entry for each change of a charge's GST a save made: who, when, why, from what to what. */
async function auditChargeOverrides(req: AuthRequest, doc: { id: string; number: string }, after: Array<{ chargeTypeId: string; taxSnapshot?: unknown }>, before: Array<{ taxSnapshot?: unknown }> = []) {
  for (const o of overridesMade(after, before)) {
    await writeAuditLog(req, { module: 'sales', action: 'UPDATE', entityType: 'SalesChargeGstOverride', entityId: doc.id, after: { document: doc.number, ...o } })
  }
}

export async function createInvoice(tx: Prisma.TransactionClient, data: InvoiceInput, userId: string, canOverride = false) {
  const dc = await loadBillable(tx, data.dcId)
  const order = dc.so
  const priced = await priceInvoice(tx, dc, data, canOverride, { id: userId })
  const invoiceDate = data.invoiceDate ?? new Date()
  if (invoiceDate < new Date(order.orderDate.toDateString())) {
    throw new AppError(`The invoice cannot be dated before the order, ${order.soNumber}`, 400, 'BEFORE_ORDER')
  }
  const onDay = istDay(invoiceDate)
  if (onDay > istDay(new Date())) {
    throw new AppError('An invoice cannot be dated in the future. Date it today or earlier.', 400, 'FUTURE_DATE')
  }
  const { last } = await lastInvoiceOfYear(tx, invoiceDate)
  if (last && onDay < last.day) {
    throw new AppError(
      `${last.invoiceNumber} is dated ${shortDay(last.day)}, and invoice numbers have to run in date order. Date this one ${shortDay(last.day)} or later.`,
      400,
      'BEFORE_LAST_INVOICE',
    )
  }
  const invoiceNumber = await nextDocumentNumber(tx, 'INV', invoiceDate)
  const consignee = consigneeOf(order.customer)
  const created = await tx.salesInvoice.create({
    data: {
      invoiceNumber,
      soId: order.id,
      dcId: dc.id,
      customerId: order.customerId,
      invoiceDate,
      dueDate: data.dueDate ?? addDays(invoiceDate, order.customer.creditDays ?? 0),
      placeOfSupplyCode: priced.placeOfSupplyCode,
      brokerId: order.brokerId,
      brokeragePercent: priced.brokeragePercent,
      brokerageAmount: priced.brokerageAmount,
      subtotal: priced.subtotal,
      discountAmount: priced.discountAmount,
      taxableAmount: priced.taxableAmount,
      cgst: priced.cgst,
      sgst: priced.sgst,
      igst: priced.igst,
      otherCharges: priced.otherCharges,
      roundOff: priced.roundOff,
      totalAmount: priced.totalAmount,
      paidAmount: 0,
      balanceAmount: priced.totalAmount,
      status: 'UNPAID',
      billingAddress: data.billingAddress ?? order.billingAddress ?? null,
      shippingAddress: data.shippingAddress ?? dc.deliveryAddress ?? order.deliveryAddress ?? null,
      transporter: data.transporter ?? dc.transporter ?? null,
      vehicleNumber: data.vehicleNumber?.toUpperCase() ?? dc.vehicleNumber ?? null,
      lrNumber: data.lrNumber ?? dc.lrNumber ?? null,
      eWayBillNumber: data.eWayBillNumber ?? dc.eWayBillNumber ?? null,
      eWayBillDate: data.eWayBillDate ?? null,
      lrDate: data.lrDate ?? null,
      // The consignee: what the form says, else the customer's shipping details.
      shipToName: (data.shipToName ?? consignee.name) || null,
      shipToGstin: (data.shipToGstin ?? consignee.gstin) || null,
      shipToState: (data.shipToState ?? consignee.state) || null,
      shipToStateCode: (data.shipToStateCode ?? consignee.stateCode) || null,
      bales: data.bales ?? null,
      rolls: data.rolls ?? null,
      cartons: data.cartons !== undefined ? data.cartons : challanCartons(dc),
      notes: data.notes ?? null,
      terms: data.terms ?? order.terms ?? null,
      createdById: userId,
      lines: {
        create: priced.lines.map((l) => {
          const typed = data.linePcs?.find((x) => x.soLineId === l.soLineId && (x.grade ?? 'A') === l.grade)
          return { ...l, pcs: typed ? typed.pcs : null }
        }),
      },
      charges: { create: priced.charges },
    },
  })
  // An e-way bill typed here belongs on the challan too, which travels with the goods.
  if (data.eWayBillNumber && !dc.eWayBillNumber) {
    await tx.deliveryChallan.update({ where: { id: dc.id }, data: { eWayBillNumber: data.eWayBillNumber } })
  }
  // Into the books with it: the sale, and the broker's commission.
  await postWithin(tx, 'SALES_INVOICE', created.id, userId)
  return tx.salesInvoice.findUniqueOrThrow({ where: { id: created.id }, include: invoiceInclude })
}

/**
 * POST /api/sales/invoices
 *
 * Bills a dispatched challan. Checked and priced first, so a refused invoice
 * never takes a number.
 */
router.post('/', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = invoiceSchema.parse(req.body)
  const invoice = await prisma.$transaction((tx) => createInvoice(tx, data, req.user!.id, mayOverrideSaleChargeGst(req.user)), { timeout: 30_000 })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'SalesInvoice', entityId: invoice.id, after: invoice })
  // An invoice's charges came from its order's: only a change made on the invoice itself is new here.
  {
    const own = await prisma.salesInvoiceCharge.findMany({ where: { invoiceId: invoice.id }, select: { chargeTypeId: true, taxSnapshot: true } })
    const fromOrder = invoice.soId ? await prisma.salesOrderCharge.findMany({ where: { soId: invoice.soId }, select: { taxSnapshot: true } }) : []
    await auditChargeOverrides(req, { id: invoice.id, number: invoice.invoiceNumber }, own, fromOrder)
  }
  res.status(201).json({
    success: true,
    message: `${invoice.invoiceNumber} raised for ${invoice.dc?.dcNumber ?? 'the challan'} — ₹${Number(invoice.totalAmount).toLocaleString('en-IN')}`,
    data: invoice,
  })
})

const reasonSchema = z.object({ reason: z.string().trim().min(5, 'Say why, in a few words').max(500) })

/**
 * POST /api/sales/invoices/:id/cancel
 *
 * A wrong invoice is called off with a reason, while nothing has been
 * received or credited against it. It keeps its number, marked cancelled,
 * and the challan can be billed again.
 */
/** Calls an invoice off inside the caller's transaction. */
export async function cancelInvoice(tx: Prisma.TransactionClient, id: string, userId: string, reason: string) {
  const before = await tx.salesInvoice.findUnique({ where: { id }, include: invoiceInclude })
  if (!before) throw new AppError('Invoice not found', 404, 'NOT_FOUND')
  if (before.status === 'CANCELLED') throw new AppError(`${before.invoiceNumber} is already cancelled`, 409, 'ALREADY_CANCELLED')
  const received = await tx.paymentReceiptAllocation.count({ where: { invoiceId: before.id, receipt: { status: 'POSTED' } } })
  if (Number(before.paidAmount) > 0 || Number(before.tdsAmount) > 0 || received > 0 || before._count.payments > 0) {
    throw new AppError(
      `${before.invoiceNumber} has money received against it. Reverse that receipt first, or raise a credit note.`,
      409,
      'HAS_PAYMENTS',
    )
  }
  if (before._count.creditNotes > 0) {
    throw new AppError(`${before.invoiceNumber} has a credit note against it and cannot be cancelled`, 409, 'HAS_CREDIT_NOTES')
  }
  // Credit held on another note, set against this invoice, settles it as cash would.
  const creditApplied = await tx.creditNoteAllocation.findFirst({
    where: { invoiceId: before.id, note: { status: 'ISSUED' } },
    select: { note: { select: { noteNumber: true } } },
  })
  if (creditApplied) {
    throw new AppError(
      `${before.invoiceNumber} has credit from ${creditApplied.note.noteNumber} set against it. Cancel that credit note first, or raise a credit note.`,
      409,
      'HAS_PAYMENTS',
    )
  }
  const after = await tx.salesInvoice.update({
    where: { id: before.id },
    data: { status: 'CANCELLED', balanceAmount: 0, cancelledAt: new Date(), cancelledById: userId, cancelReason: reason },
    include: invoiceInclude,
  })
  await postWithin(tx, 'SALES_INVOICE', before.id, userId)
  return { before, after }
}

router.post('/:id/cancel', requirePermission(MODULE, 'approve'), async (req: AuthRequest, res) => {
  const { reason } = reasonSchema.parse(req.body)
  const { before, after } = await prisma.$transaction((tx) => cancelInvoice(tx, req.params.id, req.user!.id, reason))
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'SalesInvoice', entityId: after.id, before, after })
  res.json({
    success: true,
    message: `${after.invoiceNumber} cancelled.${after.dc ? ` ${after.dc.dcNumber} can be billed again.` : ''}`,
    data: after,
  })
})

export default router
