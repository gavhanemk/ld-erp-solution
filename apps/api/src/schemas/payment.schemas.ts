import { z } from 'zod'

/**
 * What the supplier payment screen is allowed to send.
 *
 * A payment settles one bill. A mill paying four bills with one cheque
 * records four payments against the same cheque number, which is how the
 * accounts team already works on paper — the cheque is the reference, the
 * bill is the thing being settled. Splitting one payment across bills would
 * need a join table and buys nothing until somebody asks for it.
 *
 * Wording is aimed at whoever is holding the cheque book, not at a developer.
 */

const money = z
  .number({ invalid_type_error: 'That has to be an amount' })
  .positive('A payment has to be more than zero')
  .max(99_999_999, 'That amount looks like a typo')
  // To the paisa (11 Dec 2026): 0.004 passed "more than zero" and saved a ₹0.00
  // payment with its own number. The tolerance keeps 0.1 + 0.2 from tripping it.
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Amounts go to the paisa — at most 2 decimals')

/**
 * Whether a payment's date is after today in India (11 Dec 2026). The live
 * server runs in UTC, so a plain `date > now` refused today's date from
 * midnight to 5:30 in the morning, India time — the form's own default.
 */
export function afterTodayInIndia(date: Date, now: Date = new Date()): boolean {
  const today = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10)
  return date.getTime() > new Date(`${today}T23:59:59.999+05:30`).getTime()
}

const id = (what: string) =>
  z
    .string({ required_error: `Pick ${what}`, invalid_type_error: `Pick ${what}` })
    .min(1, `Pick ${what}`)

/**
 * How the money left. `PDC` is a post-dated cheque — handed over now, banked
 * later, and the mill uses them enough that lumping them in with ordinary
 * cheques would lose the distinction that matters.
 */
export const paymentModes = ['CASH', 'CHEQUE', 'NEFT', 'RTGS', 'UPI', 'PDC'] as const

/**
 * The modes where a bare amount is not enough to find the money again.
 *
 * The two cheque modes used to be in here, because the cheque number was
 * being written into `referenceNo` for want of a column of its own. It has
 * one now, so they are checked separately below.
 */
const NEEDS_REFERENCE = new Set(['NEFT', 'RTGS', 'UPI'])

/** The modes that are a cheque, and so carry a date the cheque itself bears. */
const IS_CHEQUE = new Set(['CHEQUE', 'PDC'])

const paymentBase = z.object({
  billId: id('a bill to pay'),
  /**
   * Where the payment is booked. Empty means head office, exactly as the
   * Location box on a purchase order does.
   */
  warehouseId: z.string().optional().nullable(),
  /** The account the money left. Required for everything except cash. */
  bankAccountId: z.string().optional().nullable(),
  paymentDate: z.coerce.date().optional(),
  amount: money,
  /**
   * Tax withheld from this payment and owed to the government rather than to
   * the supplier. Zero unless somebody says otherwise, and refused outright
   * when the bill already recorded TDS — the route does that check, because
   * only it can see the bill.
   */
  tdsAmount: z
    .number({ invalid_type_error: 'Tax deducted has to be an amount' })
    .min(0, 'Tax deducted cannot be less than zero')
    .max(99_999_999, 'That amount looks like a typo')
    .optional(),
  mode: z.enum(paymentModes, {
    required_error: 'Say how it was paid',
    invalid_type_error: 'Say how it was paid',
  }),
  /** Cheque number, UTR, or the UPI reference — whatever finds it at the bank. */
  referenceNo: z.string().max(60).optional().nullable(),
  /** As written on the cheque. Quoted back by the bank; a UTR is not the same. */
  chequeNo: z.string().max(40).optional().nullable(),
  chequeDate: z.coerce.date().optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
})

/**
 * The rules on how the money left — date, mode, reference, cheque, account.
 * Shared by one payment and by Book Payment's several (10 Dec 2026), so the
 * two can never disagree about what a payment needs.
 */
function checkPaymentDetails(
  data: Pick<
    z.infer<typeof paymentBase>,
    'paymentDate' | 'mode' | 'referenceNo' | 'chequeNo' | 'chequeDate' | 'bankAccountId'
  >,
  ctx: z.RefinementCtx
) {
  // A payment dated in the future has not happened. Somebody has usually typed
  // next year by accident, and it would sit in the wrong GST period.
  if (data.paymentDate && afterTodayInIndia(data.paymentDate)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['paymentDate'],
      message: 'A payment cannot be dated in the future',
    })
  }

  if (NEEDS_REFERENCE.has(data.mode) && !data.referenceNo?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['referenceNo'],
      message: 'Put the transaction reference in',
    })
  }

  if (IS_CHEQUE.has(data.mode) && !data.chequeNo?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['chequeNo'],
      message: 'Put the cheque number in',
    })
  }

  if (!IS_CHEQUE.has(data.mode) && data.chequeNo?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['chequeNo'],
      message: 'A cheque number only belongs on a cheque',
    })
  }

  // "Paid Through" on the mill's own voucher. Cash is the one mode that does
  // not leave a bank account, so it is the one that may be blank.
  if (data.mode !== 'CASH' && !data.bankAccountId?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['bankAccountId'],
      message: 'Say which account it was paid from',
    })
  }

  // A post-dated cheque without its date is the one case where the date is the
  // whole point of the record — it is what says when the money actually goes.
  if (IS_CHEQUE.has(data.mode) && !data.chequeDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['chequeDate'],
      message: 'Put the date written on the cheque',
    })
  }

  if (!IS_CHEQUE.has(data.mode) && data.chequeDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['chequeDate'],
      message: 'A cheque date only belongs on a cheque',
    })
  }
}

export const createPaymentSchema = paymentBase.superRefine(checkPaymentDetails)

/**
 * Picks the rules for a request by whether it names any old bills (Supplier
 * Old Bills Part B, 24 Dec 2026). A request without `oldBills` — every request
 * the screens sent before Part B — is checked by `before`, the schema exactly
 * as it was: the same rules, the same messages in the same order, the same
 * result. Only a request carrying `oldBills` is checked by `wider`. The issues
 * of whichever ran are passed on untouched (code, path, message), so a
 * refusal reads exactly as that schema gives it.
 */
function byOldBills<Before extends z.ZodTypeAny, Wider extends z.ZodTypeAny>(before: Before, wider: Wider) {
  type Out = z.output<Before> & Partial<z.output<Wider>>
  return z.unknown().transform((body, ctx): Out => {
    const named = typeof body === 'object' && body !== null && (body as { oldBills?: unknown }).oldBills != null
    const result = (named ? wider : before).safeParse(body)
    if (result.success) return result.data as Out
    for (const issue of result.error.issues) ctx.addIssue(issue)
    return z.NEVER
  })
}

/**
 * One old bill in a list (Part B): its number as the books keep it (spaces
 * around it do not count), and the amount against it.
 */
const oldBillNo = z
  .string({ required_error: 'Pick the old bill', invalid_type_error: 'Pick the old bill' })
  .trim()
  .min(1, 'Pick the old bill')
  .max(60, 'A bill number has at most 60 characters')
const oldBillRow = z.object({ billNo: oldBillNo, amount: money })

/** The same old bill number twice in one list. */
function checkOldBillsOnce(rows: Array<{ billNo: string }>, ctx: z.RefinementCtx) {
  const numbers = rows.map((r) => r.billNo)
  if (new Set(numbers).size !== numbers.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['oldBills'],
      message: 'An old bill is in the list twice',
    })
  }
}

/**
 * Book Payment (owner, 10 Dec 2026): several bills of one supplier, the
 * payment details given once. Each bill still gets a payment of its own; TDS
 * is not taken here — a bill that withholds at payment is paid on its own.
 *
 * Purchase bills only: every request without `oldBills` is checked by this,
 * as before (`byOldBills`).
 */
const bulkBillsOnlySchema = paymentBase
  .omit({ billId: true, amount: true, tdsAmount: true })
  .extend({
    bills: z
      .array(z.object({ billId: id('a bill to pay'), amount: money }))
      .min(1, 'Tick at least one bill')
      .max(100, 'Pay at most 100 bills at a time'),
  })
  .superRefine((data, ctx) => {
    checkPaymentDetails(data, ctx)
    const ids = data.bills.map((b) => b.billId)
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['bills'],
        message: 'A bill is in the list twice',
      })
    }
  })

/**
 * Book Payment with old bills (Part B): a supplier's purchase bills and old
 * bills in one run, each paid on its own with the shared details. With no
 * purchase bill ticked nothing else says whose old bills they are, so the
 * supplier is then required.
 */
const bulkWithOldBillsSchema = paymentBase
  .omit({ billId: true, amount: true, tdsAmount: true })
  .extend({
    supplierId: z.string().optional().nullable(),
    bills: z
      .array(z.object({ billId: id('a bill to pay'), amount: money }))
      .max(100, 'Pay at most 100 bills at a time')
      .default([]),
    oldBills: z.array(oldBillRow).max(100, 'Pay at most 100 old bills at a time'),
  })
  .superRefine((data, ctx) => {
    if (!data.bills.length && !data.oldBills.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bills'], message: 'Tick at least one bill' })
    } else if (!data.bills.length && !data.supplierId?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['supplierId'], message: 'Pick the supplier' })
    }
    checkPaymentDetails(data, ctx)
    const ids = data.bills.map((b) => b.billId)
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['bills'],
        message: 'A bill is in the list twice',
      })
    }
    checkOldBillsOnce(data.oldBills, ctx)
  })

export const bulkPaymentSchema = byOldBills(bulkBillsOnlySchema, bulkWithOldBillsSchema)

export type CreatePaymentInput = z.infer<typeof paymentBase>
export type BulkPaymentInput = z.infer<typeof bulkPaymentSchema>

/**
 * Pay advance (Supplier Advances Part A, 23 Dec 2026): a payment with no
 * bill — `billId` is dropped, `supplierId` takes its place since nothing else
 * says who it is for. The purchase order and TDS section are both optional
 * references only: an advance settles nothing by itself until it is set off.
 */
export const advancePaymentSchema = paymentBase
  .omit({ billId: true })
  .extend({
    supplierId: id('the supplier'),
    purchaseOrderId: z.string().optional().nullable(),
    tdsSectionId: z.string().optional().nullable(),
  })
  .superRefine(checkPaymentDetails)

/**
 * Pay old bill (Supplier Old Bills Part B, 24 Dec 2026): a payment of a bill
 * still unpaid from the old books (Accounts → Opening). There is no purchase
 * bill — `billId` is dropped and cannot be sent — so the supplier and the old
 * bill's number say what is paid. The TDS section is for tax deducted on it,
 * since there is no purchase bill to take one from.
 */
export const oldBillPaymentSchema = paymentBase
  .omit({ billId: true })
  .extend({
    supplierId: id('the supplier'),
    billNo: oldBillNo,
    tdsSectionId: z.string().optional().nullable(),
  })
  .superRefine(checkPaymentDetails)

/**
 * Set off advance (Supplier Advances Part A, 23 Dec 2026): how much of an
 * advance clears which of the supplier's bills. The amount against each bill
 * still goes to the paisa; which bills can actually take that much is for the
 * route to say, since only it can see what each bill still owes.
 *
 * Purchase bills only: every request without `oldBills` is checked by this,
 * as before (`byOldBills`).
 */
const setOffBillsOnlySchema = z
  .object({
    setOffDate: z.coerce.date().optional(),
    bills: z
      .array(z.object({ billId: id('a bill'), amount: money }))
      .min(1, 'Tick at least one bill')
      .max(100, 'Set off against at most 100 bills at a time'),
    note: z.string().max(500).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.setOffDate && afterTodayInIndia(data.setOffDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['setOffDate'],
        message: 'A set-off cannot be dated in the future',
      })
    }

    const ids = data.bills.map((b) => b.billId)
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['bills'],
        message: 'A bill is in the list twice',
      })
    }
  })

/**
 * Set off advance against old bills too (Part B): purchase bills and old
 * bills of the advance's supplier in one set-off — at least one row in all.
 */
const setOffWithOldBillsSchema = z
  .object({
    setOffDate: z.coerce.date().optional(),
    bills: z
      .array(z.object({ billId: id('a bill'), amount: money }))
      .max(100, 'Set off against at most 100 bills at a time')
      .default([]),
    oldBills: z.array(oldBillRow).max(100, 'Set off against at most 100 old bills at a time'),
    note: z.string().max(500).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (!data.bills.length && !data.oldBills.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bills'], message: 'Tick at least one bill' })
    }

    if (data.setOffDate && afterTodayInIndia(data.setOffDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['setOffDate'],
        message: 'A set-off cannot be dated in the future',
      })
    }

    const ids = data.bills.map((b) => b.billId)
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['bills'],
        message: 'A bill is in the list twice',
      })
    }
    checkOldBillsOnce(data.oldBills, ctx)
  })

export const setOffSchema = byOldBills(setOffBillsOnlySchema, setOffWithOldBillsSchema)

/** Undo a set-off: the bill and the advance's voucher both go back. */
export const removeSetOffSchema = z.object({
  reason: z
    .string({ required_error: 'Say why', invalid_type_error: 'Say why' })
    .trim()
    .min(3, 'Say why, in a few words')
    .max(500),
})

export type AdvancePaymentInput = z.infer<typeof advancePaymentSchema>
export type OldBillPaymentInput = z.infer<typeof oldBillPaymentSchema>
export type SetOffInput = z.infer<typeof setOffSchema>
export type RemoveSetOffInput = z.infer<typeof removeSetOffSchema>
