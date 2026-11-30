import { chargeEntryFields } from '../services/chargeConfiguration'
import { z } from 'zod'
import { paymentModes } from './payment.schemas'

/**
 * What the purchase bill screens are allowed to send.
 *
 * A purchase bill is the supplier's tax invoice, booked into our books. Two
 * numbers matter and they are not the same: `supplierInvoiceNo` is theirs and
 * appears on the paper, `billNumber` is ours and is allocated by the number
 * series. The person entering it only ever types the supplier's.
 *
 * Wording is aimed at an accounts clerk holding the bill, not at a developer.
 */

const qty = z
  .number({ invalid_type_error: 'Quantity has to be a number' })
  .positive('Quantity must be more than zero')
  .max(9_999_999, 'That quantity looks like a typo')

const rate = z
  .number({ invalid_type_error: 'Rate has to be a number' })
  .min(0, 'A rate cannot be negative')
  .max(9_999_999, 'That rate looks like a typo')

const money = z
  .number({ invalid_type_error: 'That has to be an amount' })
  .min(0, 'An amount cannot be negative')
  .max(99_999_999, 'That amount looks like a typo')

const percent = (what: string) =>
  z
    .number({ invalid_type_error: `${what} has to be a number` })
    .min(0, `${what} cannot be negative`)
    .max(100, `${what} cannot be more than 100%`)

// The message has to be set three times over. `.min()` only speaks when the
// value arrived as a string and was empty; a field left off the request
// entirely is an invalid_type, and its default wording is "Required", which
// tells a clerk nothing about which box to go back to.
const id = (what: string) =>
  z
    .string({ required_error: `Pick ${what}`, invalid_type_error: `Pick ${what}` })
    .min(1, `Pick ${what}`)

export const billLineSchema = z.object({
  itemId: id('an item'),
  /**
   * The receipt line this bill line settles. Optional because a bill for
   * something that never had a receipt — a transporter's bill, a service — is
   * legitimate. When it is present, the handler checks the billed quantity
   * against what was actually accepted.
   */
  grnLineId: z.string().optional().nullable(),
  /**
   * The service order line this bills, when the bill was made from a service
   * purchase order. A service has no goods receipt, so this is what counts the
   * work as done against the order.
   */
  poLineId: z.string().optional().nullable(),
  description: z.string().max(300).optional().nullable(),
  /** The pack the supplier billed it in (a box of 20 pcs); empty: the item's own unit. */
  uomId: z.string().optional().nullable(),
  qty,
  unitPrice: rate,
  discount: percent('Discount').optional(),
  gstRate: percent('GST rate').optional(),
  /**
   * What to do when the supplier has billed a different rate than the order
   * agreed. Required only on a line where the two actually differ — an
   * ordinary line never carries it.
   *
   * `ACCEPT` books the supplier's rate, and the bill needs a reason saying
   * why it was agreed. `DEBIT_NOTE` books the order's rate and raises a draft
   * debit note to the supplier for the difference.
   */
  rateAction: z.enum(['ACCEPT', 'DEBIT_NOTE']).optional().nullable(),
  /**
   * Picked on the line, mostly for an expense: the brand's profit centre it
   * is for (empty: shared, or the order's) and the department that bears it
   * (empty: the expense head's default, or the indent's).
   */
  costCentreId: z.string().optional().nullable(),
  departmentId: z.string().optional().nullable(),
})

/**
 * Freight, transport, dyeing — the extras the supplier adds at the foot of the
 * bill. Each carries its own GST, which is why they cannot simply be added to
 * the goods value: `gstMode` says where the rate comes from (an HSN/SAC code,
 * typed by hand, or none at all — see `resolveBillCharges`), and `gstRate` is
 * the rate actually applied.
 */
export const billChargeSchema = z.object({
  ...chargeEntryFields,
  chargeTypeId: id('a charge'),
  amount: money,
  gstMode: z.enum(['HSN', 'MANUAL', 'NONE', 'INHERIT']).optional(),
  /** The HSN/SAC code chosen when `gstMode` is HSN, kept on the row. */
  hsnCodeId: z.string().optional().nullable(),
  gstRate: percent('GST rate').optional(),
})

const billBase = z.object({
  supplierId: id('a supplier'),
  poId: z.string().optional().nullable(),
  /** A job worker's processing bill: the job-work challan it is for (29 Nov 2026). */
  jobWorkChallanId: z.string().optional().nullable(),
  /*
   * The number and date printed on the supplier's own invoice.
   *
   * Both required. A bill is only ever booked once their invoice is on the
   * desk — that is the document being entered, and this is its identity.
   * They were optional while nobody had said otherwise, which let a bill be
   * saved with no way to tie it back to the supplier's paper.
   *
   * It is also what makes the duplicate guard bite. The unique index on
   * (supplier, invoice number) cannot catch a second booking of the same
   * invoice while the number is allowed to be blank, because Postgres treats
   * every NULL as distinct from every other.
   */
  supplierInvoiceNo: z
    .string({ required_error: "Put the supplier's bill number in" })
    .trim()
    .min(1, "Put the supplier's bill number in")
    .max(50, 'That bill number is too long'),
  // An error map rather than required_error: `coerce.date` turns a missing
  // value into an Invalid Date before the required check ever runs, so it
  // fails as "Invalid date" — which tells a clerk nothing about which box.
  supplierInvoiceDate: z.coerce.date({
    errorMap: () => ({ message: 'Put the date on the supplier’s bill' }),
  }),
  billDate: z.coerce.date().optional(),
  dueDate: z.coerce.date().optional().nullable(),
  discountAmount: money.optional(),
  /**
   * GST we owe the government directly rather than paying it to the supplier.
   * Common on transport and on bills from unregistered parties. When it is set
   * the tax is still worked out and recorded, but it is not added to what the
   * supplier is paid.
   */
  isReverseCharge: z.boolean().optional(),
  tdsSection: z.string().max(20).optional().nullable(),
  tdsRate: percent('TDS rate').optional().nullable(),
  /**
   * The TDS section record. When it is given, the rate is the one in force on
   * the bill's date as Settings holds it — not whatever the screen sent.
   */
  tdsSectionId: z.string().min(1).optional().nullable(),
  /** The old ERP's "Auto cal": worked out from the rate, or typed by hand. */
  tdsAuto: z.boolean().optional(),
  /** The TDS as typed, when Auto calculate is off. */
  tdsAmount: money.optional().nullable(),
  /** Which of our places booked it — the old ERP's "Location". Empty is head office. */
  warehouseId: z.string().min(1).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  /**
   * Why a rate higher than the order was agreed to. Asked for once per bill
   * rather than per line, because a supplier who raised their price raised it
   * for one reason and typing it four times helps nobody.
   */
  rateVarianceReason: z.string().max(300).optional().nullable(),
  lines: z.array(billLineSchema).min(1, 'A bill needs at least one line'),
  /**
   * A bill brought in from the old books as it was: its expense lines may
   * lack the department every new bill needs. Only someone who approves in
   * Accounts may, and says why; the bill is marked as a legacy import.
   */
  legacyImport: z.object({ reason: z.string().trim().min(5, 'Say why this bill comes in without departments') }).optional().nullable(),
  charges: z.array(billChargeSchema).optional(),
})

type BillIn = z.infer<typeof billBase>

/**
 * The calendar day a date falls on in India, as `yyyy-mm-dd` — so two dates
 * are compared as days, whatever time of day either carries. A form sends
 * plain dates, but a date sent with a time ("now") must not make the same day
 * look later than itself.
 */
const indianDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)
const shownDay = (day: string) => day.split('-').reverse().join('-')

const checkBill = (data: BillIn, ctx: z.RefinementCtx) => {
  // A supplier's bill dated after the day it is entered would be entering a
  // document that did not exist yet, and it puts the two in different GST
  // periods. The same day is fine — a bill entered the day it is dated.
  if (data.supplierInvoiceDate && data.billDate) {
    const theirs = indianDay(data.supplierInvoiceDate)
    const entered = indianDay(data.billDate)
    if (theirs > entered) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['supplierInvoiceDate'],
        message: `Bill date ${shownDay(theirs)} is after the ERP entry date ${shownDay(entered)}. Check the date printed on the supplier's bill — it cannot be later than the day you enter it.`,
      })
    }
  }

  // Payment falls due counted from the supplier's bill date, so it is checked
  // against that date — not the entry date. A bill entered late can already
  // be overdue on the day it is entered, and that is not a mistake.
  const dueFrom = data.supplierInvoiceDate ?? data.billDate
  if (data.dueDate && dueFrom && indianDay(data.dueDate) < indianDay(dueFrom)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dueDate'],
      message: 'The payment due date cannot be before the bill date',
    })
  }

  if (data.tdsRate && !data.tdsSection && !data.tdsSectionId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['tdsSection'],
      message: 'Say which TDS section this is deducted under, or clear the rate',
    })
  }

  if (data.tdsSectionId && data.tdsAuto === false && data.tdsAmount == null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['tdsAmount'],
      message: 'Type the TDS amount, or tick Auto calculate',
    })
  }

  if (!data.tdsSectionId && data.tdsAmount) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['tdsSectionId'],
      message: 'Pick the TDS section this is deducted under',
    })
  }
}

export const createBillSchema = billBase.superRefine(checkBill)

/**
 * A cash expense: the bill and the payment that settles it, saved together.
 *
 * The payment carries no amount — it is always what the bill leaves to pay,
 * worked out by the server after TDS. Its own rules (a reference for a bank
 * transfer, a cheque number for a cheque) are checked against the payment
 * schema once the amount is known.
 */
export const cashExpenseSchema = billBase
  .extend({
    payment: z.object({
      mode: z.enum(paymentModes).default('CASH'),
      bankAccountId: z.string().optional().nullable(),
      paymentDate: z.coerce.date().optional(),
      referenceNo: z.string().max(60).optional().nullable(),
      chequeNo: z.string().max(40).optional().nullable(),
      chequeDate: z.coerce.date().optional().nullable(),
      notes: z.string().max(1000).optional().nullable(),
    }),
  })
  .superRefine(checkBill)

// `.superRefine()` leaves a ZodEffects, which has no `.partial()`. The base
// object is kept separate for exactly this reason — see the build rules.
export const updateBillSchema = billBase.partial()

export type BillLineInput = z.infer<typeof billLineSchema>
export type BillChargeInput = z.infer<typeof billChargeSchema>
