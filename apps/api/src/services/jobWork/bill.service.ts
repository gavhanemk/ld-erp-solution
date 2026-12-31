import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { AppError } from '../../middleware/errorHandler'
import { lockRow } from '../../lib/lockRow'
import { getPreference } from '../../lib/preferences'
import { EXPENSE_BILL } from '../../lib/billKind'
import { bookBill } from '../../routes/purchase.routes'
import { createBillSchema } from '../../schemas/bill.schemas'
import { billedThisYear, rateFor, sectionTermsOn, tdsOn } from '../tds.service'
import { carryTds } from '../tdsPending.service'
import { servicePoLineFor } from './servicePo.service'

/**
 * A job worker's bill (docs/15 §15, Phase 4; R39–R45, D8).
 *
 * Booked only from that job worker's unbilled charges, never for more than
 * passed. Each line bills part or all of one charge at its rate; a lower rate
 * is a deduction and says why; a higher one waits as a request until someone
 * else who approves purchases approves it, and is booked then. The expense
 * head and SAC come from the process (else the Job Work Charges head chosen in
 * Settings), the GST rate from the SAC in the HSN/SAC master, TDS from the
 * job worker's section with its single-bill and yearly limits, and the due
 * date — for micro and small job workers — from the day the pieces passed
 * (owner, 12 Dec 2026). Posting is the ordinary bill's.
 */

type Tx = Prisma.TransactionClient

const round2 = (n: number) => Math.round(n * 100) / 100
const round3 = (n: number) => Math.round(n * 1000) / 1000
const DAY = 86_400_000

export const jobWorkBillSchema = z.object({
  jobWorkerId: z.string({ required_error: 'Pick the job worker' }).min(1, 'Pick the job worker'),
  supplierInvoiceNo: z.string({ required_error: "Put the job worker's bill number in" }).trim().min(1, "Put the job worker's bill number in").max(50, 'That bill number is too long'),
  supplierInvoiceDate: z.coerce.date({ errorMap: () => ({ message: 'Put the date on their bill' }) }),
  notes: z.string().trim().max(1000).optional().nullable(),
  lines: z
    .array(
      z.object({
        chargeId: z.string().min(1),
        qty: z.number({ invalid_type_error: 'Quantity has to be a number' }).positive('Bill more than nothing').max(9_999_999),
        rate: z.number({ invalid_type_error: 'Rate has to be a number' }).nonnegative('A rate cannot be below nothing').max(9_999_999),
        /** Why billed below the charge's rate (a deduction), or above it (for the approver). */
        reason: z.string().trim().max(300).optional().nullable(),
      }),
    )
    .min(1, 'Tick the charges this bill is for')
    .max(200),
  requestId: z.string().optional(),
})
export type JobWorkBillIn = z.infer<typeof jobWorkBillSchema>

export const decideRequestSchema = z.object({ reason: z.string().trim().max(500).optional().nullable() })

const BASIS_UNIT: Record<string, string> = { PER_PIECE: 'pcs', PER_DOZEN: 'dozen', PER_METRE: 'm', PER_KG: 'kg', PER_1000_STITCHES: 'thousand stitches', LUMP_SUM: 'lump sum' }

/** Billed so far on each charge, on bills not cancelled. */
async function billedOn(db: Tx, chargeIds: string[]) {
  const rows = await db.jobWorkChargeBilling.groupBy({
    by: ['chargeId'],
    where: { chargeId: { in: chargeIds }, purchaseInvoice: { status: { not: 'CANCELLED' } } },
    _sum: { qty: true },
  })
  return new Map(rows.map((r) => [r.chargeId, Number(r._sum.qty ?? 0)]))
}

/** What a job worker can be billed for now: their charges not waived, with what is unbilled (R39, R45). */
export async function unbilledCharges(db: Tx, jobWorkerId: string) {
  const charges = await db.jobWorkCharge.findMany({
    where: { jobWorkerId, waived: false },
    orderBy: { chargeDate: 'asc' },
    select: {
      id: true,
      source: true,
      chargeDate: true,
      pieces: true,
      qty: true,
      basis: true,
      rate: true,
      amount: true,
      orderId: true,
      order: { select: { orderNumber: true, operation: { select: { name: true } } } },
      returnLine: { select: { item: { select: { code: true, name: true, uom: { select: { symbol: true } } } }, jobWorkReturn: { select: { returnNumber: true, receiveNumber: true } } } },
      wipEvent: { select: { theirChallanNo: true } },
      piecesLine: { select: { moLine: { select: { color: true, style: { select: { code: true } } } }, size: { select: { code: true } }, jobWorkReturn: { select: { returnNumber: true, receiveNumber: true } } } },
      inspectionLine: { select: { inspection: { select: { inspectionNumber: true } } } },
    },
  })
  const billed = await billedOn(db, charges.map((c) => c.id))
  return charges
    .map((c) => {
      const unbilled = round3(Number(c.qty) - (billed.get(c.id) ?? 0))
      return {
        id: c.id,
        source: c.source,
        chargeDate: c.chargeDate,
        orderId: c.orderId,
        orderNumber: c.order.orderNumber,
        process: c.order.operation?.name ?? null,
        item: c.returnLine?.item ?? (c.piecesLine ? { code: c.piecesLine.moLine.style.code, name: `${c.piecesLine.moLine.style.code} ${c.piecesLine.moLine.color}${c.piecesLine.size ? ` size ${c.piecesLine.size.code}` : ''}`, uom: { symbol: 'pcs' } } : null),
        receipt:
          c.returnLine?.jobWorkReturn.receiveNumber ??
          c.returnLine?.jobWorkReturn.returnNumber ??
          (c.piecesLine ? (c.piecesLine.jobWorkReturn.receiveNumber ?? c.piecesLine.jobWorkReturn.returnNumber) : null) ??
          (c.wipEvent ? `Floor return${c.wipEvent.theirChallanNo ? ` (their ${c.wipEvent.theirChallanNo})` : ''}` : null),
        inspection: c.inspectionLine?.inspection.inspectionNumber ?? null,
        pieces: Number(c.pieces),
        qty: Number(c.qty),
        unit: BASIS_UNIT[c.basis] ?? '',
        basis: c.basis,
        rate: c.rate == null ? null : Number(c.rate),
        unbilled,
        unbilledAmount: c.rate == null ? null : round2(unbilled * Number(c.rate)),
        rateMissing: c.rate == null,
      }
    })
    .filter((c) => c.unbilled > 0.0005)
}

/** Received-not-billed per job worker, in rupees, with how many charges still wait for a rate (R45). */
export async function receivedNotBilled(db: Tx) {
  const charges = await db.jobWorkCharge.findMany({
    where: { waived: false },
    select: { id: true, qty: true, rate: true, jobWorker: { select: { id: true, name: true } } },
  })
  const billed = await billedOn(db, charges.map((c) => c.id))
  const by = new Map<string, { jobWorkerId: string; jobWorker: string; amount: number; rateMissing: number }>()
  for (const c of charges) {
    const left = round3(Number(c.qty) - (billed.get(c.id) ?? 0))
    if (!(left > 0.0005)) continue
    const row = by.get(c.jobWorker.id) ?? { jobWorkerId: c.jobWorker.id, jobWorker: c.jobWorker.name, amount: 0, rateMissing: 0 }
    if (c.rate == null) row.rateMissing++
    else row.amount = round2(row.amount + left * Number(c.rate))
    by.set(c.jobWorker.id, row)
  }
  const rows = [...by.values()].sort((a, b) => b.amount - a.amount)
  return { rows, total: round2(rows.reduce((t, r) => t + r.amount, 0)) }
}

/** The due date (owner, 12 Dec 2026): micro and small from the day the pieces passed; others from their bill. */
function dueDateFor(
  s: { creditDays: number; isMsme: boolean; msmeCategory: string | null; msmeWrittenAgreement: boolean },
  passed: Date,
  billed: Date,
) {
  const micro = s.isMsme && (s.msmeCategory === 'MICRO' || s.msmeCategory === 'SMALL')
  if (micro) {
    const days = s.msmeWrittenAgreement ? Math.min(s.creditDays > 0 ? s.creditDays : 45, 45) : 15
    return { due: new Date(passed.getTime() + days * DAY), why: `${s.msmeCategory === 'MICRO' ? 'Micro' : 'Small'} enterprise: ${days} days from when the pieces passed${s.msmeWrittenAgreement ? ' (written agreement, at most 45)' : ' (no written agreement)'}` }
  }
  return { due: new Date(billed.getTime() + Math.max(0, s.creditDays) * DAY), why: `${s.creditDays} days from their bill` }
}

/**
 * Reads, locks and checks the bill's charges. Returns the bill's lines and
 * whether any is billed above its charge's rate (which needs approval).
 */
async function prepare(tx: Tx, data: JobWorkBillIn) {
  const ids = [...new Set(data.lines.map((l) => l.chargeId))]
  if (ids.length !== data.lines.length) throw new AppError('A charge is on the bill twice. Bill each charge on one line.', 400, 'CHARGE_TWICE')
  for (const id of [...ids].sort()) await lockRow(tx, 'jobWorkCharge', id)
  const charges = await tx.jobWorkCharge.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      orderId: true,
      jobWorkerId: true,
      waived: true,
      chargeDate: true,
      pieces: true,
      qty: true,
      basis: true,
      rate: true,
      order: { select: { orderNumber: true, operation: { select: { name: true, jobWorkSac: true, jobWorkExpenseItemId: true, departmentId: true } } } },
      returnLine: { select: { item: { select: { name: true } } } },
      piecesLine: { select: { moLine: { select: { color: true, style: { select: { code: true } } } }, size: { select: { code: true } } } },
      inspectionLine: { select: { inspection: { select: { inspectionNumber: true } } } },
    },
  })
  if (!charges.length) {
    throw new AppError('Nothing to bill: a job worker is billed only for charges, and charges are made when pieces pass inspection (or arrive, on an order with no inspection).', 400, 'NOTHING_TO_BILL')
  }
  if (charges.length !== ids.length) throw new AppError('One of those charges no longer exists. Open the bill again.', 404, 'NOT_FOUND')
  const billed = await billedOn(tx, ids)
  const defaultHead = String((await getPreference('jobWorkChargesHeadId', '')) ?? '').trim()
  const sacRates = new Map<string, number>()
  let higher = false
  const lines = []
  for (const l of data.lines) {
    const c = charges.find((x) => x.id === l.chargeId)!
    const garment = c.piecesLine ? `${c.piecesLine.moLine.style.code} ${c.piecesLine.moLine.color}${c.piecesLine.size ? ` size ${c.piecesLine.size.code}` : ''}` : null
    const what = `${c.order.orderNumber}${c.returnLine ? ` (${c.returnLine.item.name})` : garment ? ` (${garment})` : ''}`
    if (c.jobWorkerId !== data.jobWorkerId) throw new AppError(`The charge on ${what} is another job worker's.`, 400, 'WRONG_JOB_WORKER')
    if (c.waived) throw new AppError(`The charge on ${what} is waived: nothing is left to bill.`, 409, 'WAIVED')
    if (c.rate == null) {
      throw new AppError(`${c.order.orderNumber} has no rate yet, so its charges cannot be billed. A manager sets the rate on the order first.`, 409, 'RATE_MISSING')
    }
    const left = round3(Number(c.qty) - (billed.get(c.id) ?? 0))
    if (l.qty > left + 0.0005) {
      throw new AppError(
        `${what}: ${l.qty} ${BASIS_UNIT[c.basis]} is more than the ${left} still unbilled — a bill is never for more than passed.`,
        400,
        'OVER_UNBILLED',
      )
    }
    const rate = Number(c.rate)
    if (l.rate < rate - 0.00001 && (l.reason ?? '').trim().length < 3) {
      throw new AppError(`${what}: billed at ₹${l.rate} against the order's ₹${rate}. Say why — the deduction needs a reason.`, 400, 'DEDUCTION_REASON')
    }
    if (l.rate > rate + 0.00001) higher = true
    const op = c.order.operation
    const headId = op?.jobWorkExpenseItemId ?? defaultHead
    if (!headId) {
      throw new AppError(
        `Pick the Job Work Charges head first: Settings → Preferences → Job work${op ? `, or give ${op.name} its own head in Masters → Processes` : ''}.`,
        400,
        'HEAD_NOT_SET',
      )
    }
    const sac = op?.jobWorkSac?.trim() || '9988'
    if (!sacRates.has(sac)) {
      const code = await tx.hsnCode.findFirst({ where: { code: sac, isActive: true }, select: { gstRate: true } })
      if (!code) throw new AppError(`SAC ${sac} is not in Masters → HSN/SAC codes. Add it with its GST rate first (ask your CA): the bill's GST comes from there.`, 400, 'SAC_NOT_IN_MASTER')
      sacRates.set(sac, Number(code.gstRate))
    }
    lines.push({
      chargeId: c.id,
      orderId: c.orderId,
      basis: c.basis,
      poLineId: null as string | null,
      itemId: headId,
      departmentId: op?.departmentId ?? null,
      sac,
      gstRate: sacRates.get(sac)!,
      qty: l.qty,
      rate: l.rate,
      chargeRate: rate,
      amount: round2(l.qty * l.rate),
      reason: l.reason?.trim() || null,
      passedOn: c.chargeDate,
      description: `${op?.name ?? 'Job work'}: ${c.order.orderNumber}${c.inspectionLine ? `, ${c.inspectionLine.inspection.inspectionNumber}` : ''}${c.returnLine ? `, ${c.returnLine.item.name}` : garment ? `, ${garment}` : ''} — ${round3(l.qty)} ${BASIS_UNIT[c.basis]} @ ₹${l.rate}${l.rate !== rate ? ` (order ₹${rate}${l.reason ? `: ${l.reason}` : ''})` : ''}`.slice(0, 300),
    })
  }
  // The heads named must be expense heads, whichever way they were picked.
  const heads = [...new Set(lines.map((l) => l.itemId))]
  const found = await tx.item.count({ where: { id: { in: heads }, category: { OR: [{ parentId: null, itemGroup: 'EXPENSES' }, { parent: { itemGroup: 'EXPENSES' } }] } } })
  if (found !== heads.length) throw new AppError('The Job Work Charges head picked is not an expense head (an item under Expenses). Pick another in Settings → Preferences → Job work or Masters → Processes.', 400, 'NOT_EXPENSE_HEAD')
  return { lines, higher }
}

/**
 * TDS on this bill, by the job worker's section and its limits (owner, 12 Dec 2026). When this
 * bill takes the year's total past the yearly limit, its TDS also covers the year's earlier bills
 * that went without (the catch-up), shown on the bill. The CA confirms the catch-up (docs/15 §9).
 */
async function tdsFor(tx: Tx, supplier: { id: string; tdsSectionId: string | null; pan: string | null }, billDate: Date, taxable: number, payable: number) {
  if (!supplier.tdsSectionId) return { tdsSectionId: null as string | null, amount: null as number | null, catchUp: 0, note: null as string | null, carried: 0 }
  const terms = await sectionTermsOn(tx, supplier.tdsSectionId, billDate)
  const year = await billedThisYear(tx, { supplierId: supplier.id, sectionId: supplier.tdsSectionId, date: billDate })
  const single = terms.singleLimit
  const yearly = terms.yearlyLimit
  const over = (single == null && yearly == null) || (single != null && taxable > single) || (yearly != null && year.taxable + taxable > yearly)
  if (!over) {
    return {
      tdsSectionId: null,
      amount: null,
      catchUp: 0,
      carried: 0,
      note: `No TDS: under ${terms.section}'s limits (₹${(single ?? 0).toLocaleString('en-IN')} a bill, ₹${(yearly ?? 0).toLocaleString('en-IN')} a year; ₹${year.taxable.toLocaleString('en-IN')} billed this year before this one).`,
    }
  }
  const rate = rateFor(terms, Boolean(supplier.pan?.trim()))
  const own = tdsOn(taxable, rate)
  // Crossing the yearly limit with this bill: the year's earlier bills without TDS are caught up on it.
  const crossing = yearly != null && year.taxable <= yearly && year.taxable + taxable > yearly
  let catchUp = 0
  let earlier = 0
  if (crossing) {
    const { financialYear } = await import('../tds.service')
    const fy = financialYear(billDate)
    earlier = round2(
      Number(
        (
          await tx.purchaseInvoice.aggregate({
            // The bills the yearly limit counts (billedThisYear): this section's, or expense bills — never their goods bills.
            where: { supplierId: supplier.id, status: { not: 'CANCELLED' }, billDate: { gte: fy.start, lt: fy.end }, tdsAmount: 0, OR: [{ tdsSectionId: supplier.tdsSectionId }, EXPENSE_BILL] },
            _sum: { taxableAmount: true },
          })
        )._sum.taxableAmount ?? 0,
      ),
    )
    catchUp = tdsOn(earlier, rate)
  }
  // A bill cannot carry more TDS than it is for: the catch-up it cannot bear is carried on the job worker
  // as pending TDS, which their next bill or payment takes (owner, 12 Dec 2026).
  const room = Math.max(0, Math.floor(payable) - own)
  const left = Math.max(0, catchUp - room)
  if (left > 0) catchUp = room
  return {
    tdsSectionId: supplier.tdsSectionId,
    amount: catchUp > 0 ? own + catchUp : null,
    catchUp,
    note:
      catchUp > 0
        ? `TDS ${terms.section} ₹${(own + catchUp).toLocaleString('en-IN')}: ₹${own.toLocaleString('en-IN')} on this bill + ₹${catchUp.toLocaleString('en-IN')} catch-up on this year's earlier bills without TDS (₹${earlier.toLocaleString('en-IN')}), as this bill takes the year past ₹${yearly!.toLocaleString('en-IN')}.${left > 0 ? ` ₹${left.toLocaleString('en-IN')} more than this bill can carry: pending TDS on the job worker, taken by their next bill or payment.` : ''}`
        : left > 0
          ? `TDS ${terms.section}: this bill takes the year past ₹${yearly!.toLocaleString('en-IN')}; the catch-up on earlier bills (₹${left.toLocaleString('en-IN')}) is more than it can carry: pending TDS on the job worker, taken by their next bill or payment.`
          : null,
    carried: left,
  }
}

/**
 * Books the bill — or, when a line is above its charge's rate and nobody has
 * approved it yet, saves it as a request for approval instead.
 */
export async function bookJobWorkBill(tx: Tx, data: JobWorkBillIn, user: { id: string }, approval?: { approvedById: string; requestId: string }) {
  const { lines, higher } = await prepare(tx, data)
  const total = round2(lines.reduce((t, l) => t + l.amount, 0))
  if (higher && !approval) {
    const dup = await tx.jobWorkBillRequest.findFirst({ where: { jobWorkerId: data.jobWorkerId, supplierInvoiceNo: data.supplierInvoiceNo, status: 'PENDING' }, select: { id: true } })
    if (dup) throw new AppError(`Their bill ${data.supplierInvoiceNo} is already waiting for approval.`, 409, 'ALREADY_WAITING')
    const request = await tx.jobWorkBillRequest.create({
      data: {
        jobWorkerId: data.jobWorkerId,
        supplierInvoiceNo: data.supplierInvoiceNo,
        invoiceDate: data.supplierInvoiceDate,
        payload: data as unknown as Prisma.InputJsonValue,
        total,
        requestedById: user.id,
      },
    })
    return { kind: 'REQUEST' as const, request, total }
  }
  const supplier = await tx.supplier.findUniqueOrThrow({
    where: { id: data.jobWorkerId },
    select: { id: true, name: true, creditDays: true, isMsme: true, msmeCategory: true, msmeWrittenAgreement: true, tdsSectionId: true, pan: true },
  })
  // An order's job work is billed against its Service Purchase Order (Part 5): each order's lines on its one line,
  // made room for when pieces back within the allowance go past the order's pieces.
  const perPiece = new Map<string, number>()
  for (const l of lines) if (l.basis === 'PER_PIECE') perPiece.set(l.orderId, round3((perPiece.get(l.orderId) ?? 0) + l.qty))
  for (const [orderId, qty] of perPiece) {
    const at = await servicePoLineFor(tx, orderId, qty, user.id)
    if (at) for (const l of lines) if (l.orderId === orderId && l.basis === 'PER_PIECE') l.poLineId = at.poLineId
  }
  const passed = new Date(Math.min(...lines.map((l) => l.passedOn.getTime())))
  const due = dueDateFor(supplier, passed, data.supplierInvoiceDate)
  const billDate = new Date()
  // What the bill comes to with GST, so the TDS never exceeds it.
  const payable = round2(total + lines.reduce((t, l) => t + round2((l.amount * l.gstRate) / 100), 0))
  const tds = await tdsFor(tx, supplier, billDate, total, payable)
  const { bill } = await bookBill(
    tx,
    createBillSchema.parse({
      supplierId: supplier.id,
      supplierInvoiceNo: data.supplierInvoiceNo,
      supplierInvoiceDate: data.supplierInvoiceDate,
      billDate,
      dueDate: due.due < data.supplierInvoiceDate ? data.supplierInvoiceDate : due.due,
      tdsSectionId: tds.tdsSectionId,
      // With a catch-up the amount is this bill's TDS + the catch-up, written on the bill; otherwise worked out as usual.
      tdsAuto: tds.amount == null,
      ...(tds.amount != null ? { tdsAmount: tds.amount } : {}),
      notes: [data.notes, approval ? 'Rate above the order approved.' : null, tds.note && /catch-up/.test(tds.note) ? tds.note : null].filter(Boolean).join(' · ') || null,
      lines: lines.map((l) => ({ itemId: l.itemId, description: l.description, qty: l.qty, unitPrice: l.rate, gstRate: l.gstRate, departmentId: l.departmentId, poLineId: l.poLineId })),
    }),
    user.id,
    false,
    true,
    true,
  )
  // What this bill could not carry of the catch-up: pending TDS on the job worker.
  if (tds.carried > 0) await carryTds(tx, { supplierId: supplier.id, tdsSectionId: tds.tdsSectionId, amount: tds.carried, billId: bill.id, note: `Catch-up not carried by ${bill.billNumber}` })
  // The SAC is the process's (R40), whatever the head's own code says.
  const billLines = await tx.purchaseInvoiceLine.findMany({ where: { billId: bill.id }, orderBy: { sortOrder: 'asc' }, select: { id: true } })
  for (const [k, l] of lines.entries()) if (billLines[k]) await tx.purchaseInvoiceLine.update({ where: { id: billLines[k].id }, data: { hsnCode: l.sac } })
  await tx.jobWorkChargeBilling.createMany({
    data: lines.map((l) => ({ chargeId: l.chargeId, purchaseInvoiceId: bill.id, qty: l.qty, rate: l.rate, amount: l.amount, reason: l.reason })),
  })
  if (approval) {
    await tx.jobWorkBillRequest.update({ where: { id: approval.requestId }, data: { status: 'APPROVED', decidedById: approval.approvedById, decidedAt: new Date(), purchaseInvoiceId: bill.id } })
  }
  return { kind: 'BILL' as const, bill, total, dueWhy: due.why, tdsNote: tds.note, tdsCatchUp: tds.catchUp }
}

/** Approve a bill waiting for its rate (R39): by someone who approves purchases, not the person who keyed it. */
export async function approveBillRequest(tx: Tx, id: string, approver: { id: string }) {
  await lockRow(tx, 'jobWorkBillRequest', id)
  const r = await tx.jobWorkBillRequest.findUnique({ where: { id } })
  if (!r) throw new AppError('That bill request does not exist.', 404, 'NOT_FOUND')
  if (r.status !== 'PENDING') throw new AppError(`That bill is already ${r.status.toLowerCase()}.`, 409, 'ALREADY_DECIDED')
  if (r.requestedById === approver.id) throw new AppError('You keyed this bill, so someone else who approves purchases has to approve its rate.', 403, 'SAME_PERSON')
  const data = jobWorkBillSchema.parse(r.payload)
  return bookJobWorkBill(tx, data, { id: r.requestedById }, { approvedById: approver.id, requestId: r.id })
}

/** Turn a bill request down, with a reason: nothing is booked; the charges stay unbilled. */
export async function rejectBillRequest(tx: Tx, id: string, reason: string, approver: { id: string }) {
  await lockRow(tx, 'jobWorkBillRequest', id)
  const r = await tx.jobWorkBillRequest.findUnique({ where: { id } })
  if (!r) throw new AppError('That bill request does not exist.', 404, 'NOT_FOUND')
  if (r.status !== 'PENDING') throw new AppError(`That bill is already ${r.status.toLowerCase()}.`, 409, 'ALREADY_DECIDED')
  return tx.jobWorkBillRequest.update({ where: { id }, data: { status: 'REJECTED', decidedById: approver.id, decidedAt: new Date(), decideNote: reason } })
}

/** Bills waiting for their rate to be approved. */
export async function billRequests(db: Tx, q: { status?: 'PENDING' | 'APPROVED' | 'REJECTED' }) {
  const rows = await db.jobWorkBillRequest.findMany({
    where: { status: q.status ?? 'PENDING' },
    orderBy: { requestedAt: 'desc' },
    include: { jobWorker: { select: { id: true, name: true } }, requestedBy: { select: { id: true, name: true } }, decidedBy: { select: { name: true } }, purchaseInvoice: { select: { id: true, billNumber: true } } },
  })
  return rows.map((r) => ({ ...r, total: Number(r.total) }))
}
