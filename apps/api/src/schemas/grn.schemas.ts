import { z } from 'zod'

/**
 * What the goods receipt screen is allowed to send.
 *
 * The person filling this in is standing at the gate with a delivery challan in
 * one hand, so every message has to say what to do rather than what is wrong
 * with the payload.
 */

const qty = z
  .number({ invalid_type_error: 'Quantity has to be a number' })
  .min(0, 'A quantity cannot be negative')
  .max(9_999_999, 'That quantity looks like a typo')

/** A reference number off somebody else's paperwork. */
const ref = (what: string, max = 60) =>
  z.string().max(max, `That ${what} is too long`).optional().nullable()

const lineSchema = z.object({
  poLineId: z.string().min(1, 'Every line has to say which order line it is against'),
  warehouseId: z.string().min(1, 'Pick the store the goods went into'),
  receivedQty: qty,
  /** The quantities are in the item's own unit (a loose delivery), not the pack the order was placed in. */
  inStockUnit: z.boolean().optional(),
  /*
   * Still accepted from the wire, still ignored.
   *
   * The gate no longer refuses anything: everything that comes off the lorry
   * is taken into stock, and whatever turns out to be wrong is settled
   * afterwards on a debit note. Dropping the field outright would make an
   * older client's receipt fail validation instead of simply behaving the new
   * way, so it is parsed and then discarded where the lines are built.
   */
  rejectedQty: qty.optional(),
  // Still accepted from an older client, and ignored: every lot is numbered
  // by the server (lib/lotNumber), never typed.
  batchNumber: z.string().max(50).optional().nullable(),
  // How it came packed: 5 bundles of 100 — each package's quantity, in order.
  // One sticker is made for each.
  packType: z.enum(['BOX', 'ROLL', 'CARTON', 'BAG', 'BUNDLE', 'PACKET', 'OTHER']).optional().nullable(),
  // The unit picked from Units of Measure ("Lump"), printed in place of packType's word.
  packUnit: z.string().trim().max(50).optional().nullable(),
  packQtys: z
    .array(z.number().positive('A package cannot be empty').max(9_999_999))
    .max(1000, 'That is more than 1,000 packages on one line')
    .optional(),
  // A note on each of those packages, in the same order: "short width".
  packNotes: z.array(z.string().trim().max(120, 'A package note is 120 characters at most')).max(1000).optional(),
  /*
   * Each package as a roll (10 Dec 2026): its number when it already has one,
   * its size, and what the store keeper noted. Sent, it decides the line's
   * packQtys / packNotes; the server numbers the rolls (services/purchaseRolls).
   */
  rolls: z
    .array(
      z.object({
        rollNo: z.number().int().positive().max(99999).optional().nullable(),
        qty: z.number().positive('A roll cannot be empty').max(9_999_999),
        note: z.string().trim().max(120, 'A roll note is 120 characters at most').optional().nullable(),
      }),
    )
    .max(1000, 'That is more than 1,000 packages on one line')
    .optional(),
  /** Why this line brought more than the order still needed (optional; one per line, 9 Dec 2026). */
  overReason: z.string().trim().max(500).optional().nullable(),
})

/**
 * The fields a receipt's own paperwork and lines are made of — shared between
 * raising a new receipt and editing one already on the books, so the two
 * cannot drift into accepting different shapes of the same document.
 *
 * `receivedQty` is what came off the vehicle, and all of it goes into stock.
 * There is no longer a refusal at the gate: a store keeper counting rolls on a
 * loading bay should be writing down one number, not three. Anything wrong with
 * the goods is settled afterwards, on a debit note against the bill, where the
 * quantity and the money are argued in one place instead of two.
 */
const grnFields = {
  grnDate: z.coerce.date().optional(),
  vehicleNo: z.string().max(20, 'That vehicle number is too long').optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),

  /*
   * The delivery itself.
   *
   * Optional, with one exception, and the exception is the whole document:
   * the challan is the paper that physically travelled with the goods, and it
   * is what a query about the supplier's bill is settled against months later
   * when nobody remembers the delivery. A receipt that cannot name one cannot
   * be checked against anything.
   *
   * The rest stay optional on purpose. The person typing is at the gate with a
   * lorry waiting, and a receipt refused because the driver's name was blank
   * would put the stock figure behind the goods.
   */
  gateEntryNo: ref('gate entry number', 40),
  gateEntryDate: z.coerce.date().optional().nullable(),
  /*
   * Often a range ("1872 - 1887") where one delivery covers several, which is
   * why it is trimmed text and not a number.
   */
  challanNo: z
    .string({ invalid_type_error: "Enter the challan number off the supplier's delivery note" })
    /*
     * A blank box reaches here as null, not as a missing key — the form sends
     * every paperwork field on every receipt. Taken either way and normalised,
     * so the message is about the challan rather than about the wire.
     */
    .nullish()
    .transform((v) => (v ?? '').trim())
    .pipe(
      z
        .string()
        .min(1, "Enter the challan number off the supplier's delivery note")
        .max(60, 'That challan number is too long')
    ),
  /*
   * Checked for presence before it is coerced.
   *
   * `z.coerce.date()` turns a missing value into `new Date(undefined)` — an
   * Invalid Date — so by the time it looks, nothing is missing and it says
   * "Invalid date" instead. `required_error` never fires at all.
   */
  challanDate: z
    .any()
    .refine((v) => v !== undefined && v !== null && v !== '', {
      message: 'Enter the date on the challan',
    })
    .pipe(z.coerce.date({ errorMap: () => ({ message: 'That challan date is not a date' }) })),
  supplierBillNo: ref('bill number'),
  supplierInvoiceNo: ref('invoice number'),
  supplierInvoiceDate: z.coerce.date().optional().nullable(),
  packageCount: z
    .number({ invalid_type_error: 'The number of packages has to be a number' })
    .int('Packages are counted in whole numbers')
    .min(0, 'A package count cannot be negative')
    .max(100000, 'That package count looks like a typo')
    .optional()
    .nullable(),
  driverName: ref('driver name', 80),
  formNo: ref('form number'),
  clientName: ref('client name', 120),
  orderedBy: ref('name', 80),
  referenceNo: ref('reference'),

  /*
   * Which of the supplier's addresses this delivery's paperwork names.
   *
   * Defaults to the order's own address when left out — most deliveries
   * come from wherever the order was placed with. Set only when this
   * challan or invoice names a different branch of the supplier than the
   * order was raised against.
   */
  supplierAddressId: z.string().optional().nullable(),

  /*
   * Which of the mill's own stores the lorry actually arrived at.
   *
   * Defaults to the order's own delivery warehouse when left out. Set only
   * when the driver turned up somewhere else than the order named — a
   * different gate needs no correction to every line's own store, which is
   * what actually decides where the stock is counted.
   */
  shippingWarehouseId: z.string().optional().nullable(),

  /*
   * A note on why this receipt books in more than the order's own balance.
   *
   * Always optional. A delivery may run over or short by any amount and
   * still save — fabric arrives in the lengths the supplier sends it in.
   * This is somewhere to record the reason when there is one worth keeping,
   * never a condition of saving.
   */
  overReceiptReason: z.string().max(500).optional().nullable(),

  lines: z.array(lineSchema).min(1, 'Add at least one line'),
}

/** Every rule that depends on more than one field at once, shared the same way. */
function refineGrnFields(data: { lines: z.infer<typeof lineSchema>[] }, ctx: z.RefinementCtx) {
  const seen = new Set<string>()

  data.lines.forEach((line, i) => {
    /*
     * One order line may appear more than once, but only for different
     * stores.
     *
     * A single delivery of 800kg routinely goes 500 to the fabric godown and
     * 300 to the works, and the mill's old system had a row per location for
     * exactly that. What is still refused is the same item into the same
     * store twice, which passes every per-line check and then books the
     * goods in twice.
     */
    const key = `${line.poLineId}::${line.warehouseId}`
    if (seen.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lines', i, 'warehouseId'],
        message:
          'This item is already going into that store on this receipt. Put the whole quantity on one row, or pick another store.',
      })
    }
    seen.add(key)
  })

  // The packages are what arrived, split up: they have to add up to it.
  // Rolls, when sent, are the packages.
  data.lines.forEach((line, i) => {
    const sizes = line.rolls?.length ? line.rolls.map((r) => r.qty) : line.packQtys
    if (!sizes?.length) return
    const total = Math.round(sizes.reduce((s, q) => s + q, 0) * 1000) / 1000
    if (Math.abs(total - line.receivedQty) > 0.0005) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lines', i, line.rolls?.length ? 'rolls' : 'packQtys'],
        message: `The packages add up to ${total}, but ${line.receivedQty} arrived. Make them match.`,
      })
    }
  })

  if (!data.lines.some((l) => l.receivedQty > 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lines'],
      message: 'Nothing was received. Enter what arrived on at least one line.',
    })
  }
}

export const createGrnSchema = z
  .object({
    // Receive goods sends its one PO; Book GRN sends the POs ticked (owner, 11 Dec 2026).
    poId: z.string().min(1, 'Pick the purchase order these goods came against').optional(),
    poIds: z
      .array(z.string().min(1))
      .min(1, 'Tick the POs these goods came against')
      .max(20, 'One GRN holds at most 20 POs')
      .optional(),
    // One per open window: a double press or a retry saves one receipt (lib/onceFor).
    requestId: z.string().optional(),
    // The saved draft this booking finishes (Save draft, 14 Dec 2026): removed with the save.
    draftId: z.string().min(1).optional(),
    ...grnFields,
    /*
     * "Close the rest": order lines whose balance after this receipt is not
     * coming. Super Admin, Admin, MD and Store Manager only (checked on the
     * server); one reason for all of them.
     */
    closeRest: z.array(z.string().min(1)).max(500).optional(),
    closeRestReason: z.string().trim().max(500).optional().nullable(),
  })
  .superRefine(refineGrnFields)
  .superRefine((data, ctx) => {
    if (!data.poId && !data.poIds?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['poId'], message: 'Pick the purchase order these goods came against' })
    }
    if (data.poId && data.poIds?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['poIds'], message: 'Send one PO or the ticked POs, not both' })
    }
    // Required, any length (owner, 9 Dec 2026).
    if (data.closeRest?.length && !data.closeRestReason?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['closeRestReason'],
        message: 'Write the reason for closing the balance',
      })
    }
  })

/**
 * Correcting a receipt already on the books — quantities included.
 *
 * The order this receipt is against does not change here; raising it against
 * a different order is a different receipt. Everything else — which lines,
 * how much, which store, the paperwork — can be corrected in one go rather
 * than by cancelling and re-typing the whole thing.
 *
 * The reason is required for the same reason cancelling one asks for one:
 * changing a document that has already moved stock is exactly the kind of
 * thing a stock audit asks about six months later, and "why" has to be
 * answered by the document itself, not by whoever remembers that week.
 */
export const updateGrnSchema = z
  .object({
    ...grnFields,
    editReason: z
      .string()
      .min(5, 'Say why this receipt is being corrected — one line is enough')
      .max(500),
  })
  .superRefine(refineGrnFields)

/**
 * Undoing a receipt.
 *
 * The reason is required because a cancelled receipt with no explanation is
 * the first thing questioned in a stock audit.
 */
export const cancelGrnSchema = z.object({
  reason: z.string().min(5, 'Say why the receipt is being cancelled — one line is enough').max(500),
})

/**
 * Deleting a receipt outright, rather than cancelling it.
 *
 * Cancelling is the ordinary undo — it reverses the stock and keeps the
 * document, which is what a stock audit wants to find. Deleting removes the
 * row entirely, and is meant for the receipts that should not exist at all —
 * a duplicate, a test, a wrong order picked by mistake — not for a real
 * delivery that turned out to be wrong, which cancelling already covers.
 * Unlike cancelling and correcting, no reason is required: the audit log
 * already keeps the whole deleted document, and this is meant to be quick.
 */
export const deleteGrnSchema = z.object({
  reason: z.string().max(500).optional(),
})

/** Roll details (10 Dec 2026): a receipt's rolls' notes, changed any time. */
export const rollDetailsSchema = z.object({
  rolls: z
    .array(
      z.object({
        id: z.string().min(1),
        note: z.string().trim().max(120, 'A roll note is 120 characters at most').optional().nullable(),
      }),
    )
    .min(1, 'Nothing to save')
    .max(1000),
})
