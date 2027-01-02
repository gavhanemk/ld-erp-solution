import { z } from 'zod'

/**
 * What the stock screens are allowed to send.
 *
 * The wording of every message is aimed at a store keeper, not a developer.
 * "Expected number, received string" tells the person holding the fabric roll
 * nothing they can act on.
 */

const qty = z
  .number({ invalid_type_error: 'Quantity has to be a number' })
  .positive('Quantity must be more than zero')
  .max(9_999_999, 'That quantity looks like a typo')

const rate = z
  .number({ invalid_type_error: 'Rate has to be a number' })
  .min(0, 'A rate cannot be negative')
  .max(9_999_999, 'That rate looks like a typo')

/**
 * The rate stock comes in at, where nothing on hand can price it.
 *
 * More than nought. Opening stock left without a rate used to be saved at ₹0
 * with no word said, and every metre of it then counted for nothing in the
 * stock value and dragged down the average everything after it left at.
 */
const inRate = z
  .number({
    required_error: 'Enter a rate: what one unit cost',
    invalid_type_error: 'Rate has to be a number',
  })
  .positive('Enter a rate: at ₹0 this stock would be valued at nothing')
  .max(9_999_999, 'That rate looks like a typo')

const id = (what: string) => z.string().min(1, `Pick ${what}`)

/**
 * Whose stock a line moves, and its size. Our own unless a customer is named:
 * a customer's fabric (or garments made from it) keeps its owner through
 * every transfer, count and job-work challan, and never mixes with ours.
 */
export const stockOwnerFields = {
  ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).optional(),
  ownerCustomerId: z.string().optional().nullable(),
  sizeId: z.string().optional().nullable(),
}

/** A customer's stock has to say which customer. */
export const ownerNamed = (l: { ownership?: string; ownerCustomerId?: string | null }) =>
  l.ownership !== 'CUSTOMER_OWNED' || !!l.ownerCustomerId
const ownerNamedMessage = { message: "Say whose stock this is: pick the customer it belongs to", path: ['ownerCustomerId'] }

/**
 * Opening stock — what was on hand the day the mill started using this system.
 *
 * It needs a rate because an opening balance with no value would put the whole
 * stock valuation out from day one, and nothing later can recover it.
 */
export const openingStockSchema = z.object({
  warehouseId: id('a warehouse'),
  asOnDate: z.coerce.date().optional(),
  notes: z.string().max(1000).optional().nullable(),
  lines: z
    .array(
      z.object({
        itemId: id('an item'),
        qty,
        unitRate: inRate,
        batchNumber: z.string().max(50).optional().nullable(),
      }),
    )
    .min(1, 'Add at least one item'),
})

/**
 * What the store can answer, and what has to be bought.
 *
 * A separate call from creating the requisition, and deliberately so. The mill's
 * old ERP asks this question on the store's own screen — *Approved Material
 * Requisition*, with Issue Raw Material and Create Indent side by side — after
 * the requisition has been approved, and it is right to ask it there. The person
 * raising a requisition is asking for material; they do not know what is on the
 * rack. The store keeper does, and their form shows the stock beside every line
 * while they decide.
 *
 * Asking it on the requisition form instead, as this once did, puts the answer
 * in the hands of the only person in the building who cannot know it.
 */
/**
 * The store's plan for an approved requisition: how much of each line to buy.
 *
 * Any amount from nothing upward — part of what is short, all of it, the whole
 * line, or more than was asked with the extra going into stock. What is
 * handed over from the racks is the issue, a separate step.
 */
export const requisitionPlanSchema = z.object({
  lines: z
    .array(
      z.object({
        lineId: id('a line'),
        buyQty: z
          .number({ invalid_type_error: 'The quantity to buy has to be a number' })
          .min(0, 'The quantity to buy cannot be negative')
          .max(9_999_999),
      }),
    )
    .min(1, 'Nothing to change'),
})

export const requisitionSourcingSchema = z.object({
  lines: z
    .array(
      z.object({
        lineId: id('a line'),
        fulfilment: z.enum(['FROM_STOCK', 'PURCHASE']),
      }),
    )
    .min(1, 'Nothing to change'),
})

/**
 * A correction after a physical count.
 *
 * `countedQty` rather than a plus-or-minus figure: the store keeper counts what
 * is on the rack and types that. Working out the difference is the computer's
 * job, and a person doing it in their head is a person who sometimes gets the
 * sign the wrong way round.
 */
/** Where stock that came in without a purchase order came from. */
export const STOCK_IN_SOURCES = {
  SAMPLE: 'Sample',
  OTHER_UNIT: 'From another unit',
  SUPPLIER_REPLACEMENT: "Supplier's replacement",
  FREE_GOODS: 'Free goods',
  FOUND: 'Found in store',
  OTHER: 'Other',
} as const

/**
 * Stock that came in without a purchase order. Each line is what came in and
 * what one unit is worth; it waits for a store manager like a stock count.
 */
export const stockInSchema = z
  .object({
    warehouseId: id('a store'),
    adjustmentDate: z.coerce.date().optional(),
    source: z.enum(Object.keys(STOCK_IN_SOURCES) as [keyof typeof STOCK_IN_SOURCES, ...Array<keyof typeof STOCK_IN_SOURCES>], {
      errorMap: () => ({ message: 'Say where it came from' }),
    }),
    notes: z.string().trim().max(500).optional().nullable(),
    lines: z
      .array(
        z.object({
          itemId: id('an item'),
          qty: z.number({ invalid_type_error: 'Quantity has to be a number' }).positive('Quantity has to be more than nought').max(9_999_999),
          unitRate: z.number({ invalid_type_error: 'Rate has to be a number' }).positive('Enter what one unit is worth; at ₹0 it would be valued at nothing').max(9_999_999),
        }),
      )
      .min(1, 'Add at least one item'),
  })
  .superRefine((d, ctx) => {
    if (d.source === 'OTHER' && !(d.notes && d.notes.trim().length >= 5)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['notes'], message: 'Say where it came from, in a few words' })
    }
    const ids = d.lines.map((l) => l.itemId)
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'An item is on the list twice. Enter it once, with the total.' })
  })

/** Which grade a line is: A good, B seconds, R held or rejected. Left out, good. */
export const stockGrade = z.enum(['A', 'B', 'R'], { errorMap: () => ({ message: 'Pick the grade: good, B-grade or rejected' }) }).optional()

export const adjustmentSchema = z.object({
  warehouseId: id('a warehouse'),
  adjustmentDate: z.coerce.date().optional(),
  reason: z
    .string()
    .min(5, 'Say why the figure is being changed — one line is enough')
    .max(500),
  lines: z
    .array(
      z
        .object({
          itemId: id('an item'),
          grade: stockGrade,
          countedQty: z
            .number({ invalid_type_error: 'Counted quantity has to be a number' })
            .min(0, 'A counted quantity cannot be negative')
            .max(9_999_999, 'That quantity looks like a typo'),
          /** Only used when the count is higher and there is nothing on hand to price it from. */
          unitRate: inRate.optional(),
          ...stockOwnerFields,
        })
        .refine(ownerNamed, ownerNamedMessage),
    )
    .min(1, 'Add at least one item'),
})

/** A store manager turning a count down: the reason goes back to whoever counted. */
export const rejectAdjustmentSchema = z.object({
  reason: z.string().trim().min(5, 'Say why the count is not accepted — one line is enough').max(500),
})

export const transferSchema = z.object({
  fromWarehouseId: id('the store it leaves'),
  toWarehouseId: id('the store it goes to'),
  /**
   * DIRECT (the default): out of one and into the other in one go.
   * IN_TRANSIT: on the road through a transit store until the other store
   * says what arrived.
   */
  mode: z.enum(['DIRECT', 'IN_TRANSIT']).optional(),
  /** Which transit store, when there is more than one. */
  transitWarehouseId: z.string().optional().nullable(),
  transferDate: z.coerce.date().optional(),
  notes: z.string().max(1000).optional().nullable(),
  lines: z
    .array(
      z
        .object({
          itemId: id('an item'),
          qty,
          ...stockOwnerFields,
          grade: stockGrade,
          /** Tagged garments: the tags of the pieces moving, scanned or picked. */
          garmentCodes: z.array(z.string().trim().min(1)).max(5000).optional(),
          /** The share moving: a brand's earmark, or central stock (left out). It arrives as the same share. */
          brandId: z.string().trim().min(1).optional().nullable(),
        })
        .refine(ownerNamed, ownerNamedMessage),
    )
    .min(1, 'Add at least one item'),
})

/** Linking a requisition raised against a sales order to one of its MOs. */
export const linkRequisitionMoSchema = z.object({ moId: z.string().min(1, 'Pick the manufacturing order') })

/**
 * Deciding a requisition material by material (29 Dec 2026, the owner): the lines approved, each at the quantity
 * approved (never more than asked), and the lines refused, each with its reason. Lines left out stay waiting on the
 * same requisition. Nothing named: every waiting material, approved.
 */
export const approveRequisitionSchema = z.object({
  lines: z.array(z.object({ lineId: z.string().min(1), qty: z.number().positive('Approve more than nothing') })).optional(),
  refuse: z.array(z.object({ lineId: z.string().min(1), reason: z.string().max(500) })).optional(),
})

export const createRequisitionSchema = z.object({
  departmentId: id('the department asking'),
  moId: z.string().optional().nullable(),
  /** The sales order the material is for: reservations are held for its customer. */
  soId: z.string().optional().nullable(),
  /**
   * One store for every line, as older callers send it. A line may name its
   * own instead — the form now picks the store per item, from where it is.
   */
  warehouseId: z.string().optional().nullable(),
  requiredDate: z.coerce.date().optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  lines: z
    .array(
      z.object({
        itemId: id('an item'),
        requestedQty: qty,
        /** The store this line is asked of. Falls back to the requisition's. */
        warehouseId: z.string().optional().nullable(),
        purpose: z.string().max(300).optional().nullable(),
        /** The garment style it is for, as typed. Optional. */
        styleNo: z.string().trim().max(50, 'That style number is too long').optional().nullable(),
        /**
         * Whose material to draw. Defaults to ours, which is what every
         * requisition raised before customer material existed meant.
         */
        ownership: z.enum(['OWNED', 'CUSTOMER_OWNED']).optional(),
        ownerCustomerId: z.string().optional().nullable(),
      }),
    )
    .min(1, 'Add at least one item'),
})
  .superRefine((data, ctx) => {
    // A customer's material names the customer; our own names nobody. And one
    // line per item and owner: two lines drawing the same balance would both
    // be checked against the whole of it.
    const seen = new Set<string>()
    data.lines.forEach((l, i) => {
      if (!l.warehouseId && !data.warehouseId) {
        ctx.addIssue({ code: 'custom', path: ['lines', i, 'warehouseId'], message: `Line ${i + 1}: pick the store to ask` })
      }
      const theirs = l.ownership === 'CUSTOMER_OWNED'
      if (theirs && !l.ownerCustomerId) {
        ctx.addIssue({ code: 'custom', path: ['lines', i, 'ownerCustomerId'], message: `Line ${i + 1}: say whose material it is` })
      }
      // The same item for two styles is two lines; for one style, one line.
      const k = `${l.itemId}|${theirs ? l.ownerCustomerId : 'OWNED'}|${l.warehouseId ?? data.warehouseId}|${(l.styleNo ?? '').trim().toLowerCase()}`
      if (seen.has(k)) {
        ctx.addIssue({ code: 'custom', path: ['lines', i, 'itemId'], message: `Line ${i + 1}: that item is already asked for from the same stock. Put it on one line.` })
      }
      seen.add(k)
    })
  })

export const rejectRequisitionSchema = z.object({
  reason: z.string().min(5, 'Say why it is being refused').max(500),
})

/** Cancelling a requisition, or closing one part issued. The reason goes on it. */
export const closeRequisitionSchema = z.object({
  reason: z.string().trim().min(5, 'Say why it is no longer needed').max(500),
})

/**
 * Holding stock on the rack for a requisition: per line and store, the amount
 * to hold. It sets the amount — 0 lets it go — rather than adding to it.
 */
export const reserveRequisitionSchema = z.object({
  lines: z
    .array(
      z.object({
        lineId: id('a line'),
        warehouseId: id('a store'),
        qty: z.coerce
          .number({ invalid_type_error: 'The quantity to reserve has to be a number' })
          .min(0, 'A reservation cannot be below zero')
          .max(9999999),
      }),
    )
    .min(1, 'Say what to reserve'),
})

export const releaseReservationSchema = z.object({
  reason: z.string().trim().min(3, 'Say why it is being released').max(300),
})

/**
 * Issuing against an approved requisition.
 *
 * Quantities are optional: leaving them out issues what was approved, which is
 * the normal case. Sending them lets the store hand over less when the rack is
 * short, without anyone having to raise a second requisition for the rest.
 */
export const issueRequisitionSchema = z.object({
  issueDate: z.coerce.date().optional(),
  /** The screen's id for this one press of Issue: a repeat of it issues nothing more. */
  requestId: z.string().min(8).max(100).optional(),
  lines: z
    .array(
      z.object({
        lineId: z.string().min(1),
        issueQty: z
          .number({ invalid_type_error: 'Quantity has to be a number' })
          .min(0, 'Quantity cannot be negative'),
        /**
         * The store it comes out of. Defaults to the line's own. A line may
         * appear more than once, once per store, to be made up from several.
         */
        warehouseId: z.string().optional().nullable(),
        /**
         * Why stock of an item kept on stickers goes with no sticker (31 Dec 2026, the owner: "no material should be
         * issued without valid scanning or authorised manual issue with a selected reason"). Needed for that stock only.
         */
        unscannedReason: z.string().trim().max(200).nullish(),
      }),
    )
    .optional(),
})

/**
 * The requisition window's one issue (26 Dec 2026): the stickers scanned or
 * picked, each with how much of it goes, and the typed quantities of items
 * not issued by sticker — saved together, or not at all.
 */
export const issueAllSchema = z
  .object({
    /** The screen's id for this one press of Confirm: a repeat of it issues nothing more. */
    requestId: z.string().min(8).max(100).optional(),
    /** The phone's issue list this is (its QR): issued once, with this issue. */
    pickListId: z.string().min(1).max(40).optional(),
    stickers: z
      .array(
        z.object({
          packageId: z.string().min(1).optional(),
          /** Or the sticker's code, in place of its id: the phone's issue QR carries codes, to stay small enough to read off a screen. */
          code: z.string().trim().min(1).max(100).optional(),
          lineId: z.string().min(1),
          qty: z.number({ invalid_type_error: 'Quantity has to be a number' }).positive('Each sticker needs a quantity above nothing'),
          /** The store manager's reason for a newer sticker before an older one. */
          fifoReason: z.string().trim().max(200).nullish(),
          /** "To whom", for a roll kept tracked on the floor. */
          toContractorId: z.string().nullish(),
          /** Added without scanning it (29 Dec 2026, the owner): the oldest stickers taken, their quantities going down as if scanned. */
          unscanned: z.boolean().optional(),
          /** Why (31 Dec 2026, the owner): needed for every sticker added without scanning, whatever its item. */
          unscannedReason: z.string().trim().max(200).nullish(),
        }).refine((s) => !!s.packageId || !!s.code, { message: 'Each sticker needs its code.' }),
      )
      .max(200)
      .default([]),
    lines: z
      .array(
        z.object({
          lineId: z.string().min(1),
          issueQty: z.number({ invalid_type_error: 'Quantity has to be a number' }).positive('Quantity has to be more than nothing'),
          warehouseId: z.string().optional().nullable(),
          /** Why stock of an item kept on stickers goes with no sticker: needed for that stock only. */
          unscannedReason: z.string().trim().max(200).nullish(),
        }),
      )
      .max(200)
      .default([]),
  })
  .refine((d) => d.stickers.length + d.lines.length > 0, { message: 'Nothing to issue: scan a sticker or type a quantity.' })

/**
 * Taking a transfer back out.
 *
 * The reason is required for the same purpose as on any other cancellation: a
 * movement that was undone with no explanation is the one somebody has to go
 * and reconstruct from memory six months later.
 */
export const cancelTransferSchema = z.object({
  reason: z.string().min(5, 'Say why the transfer is being cancelled — one line is enough').max(500),
})

/** A quantity on a receipt or a settlement: nought is allowed, for a line not touched this time. */
const stepQty = z
  .number({ invalid_type_error: 'Quantity has to be a number' })
  .min(0, 'A quantity cannot be negative')
  .max(9_999_999, 'That quantity looks like a typo')

/** What arrived of a transfer on the road: good, and damaged (taken in as rejected). */
/** Tags scanned or picked on a step: needed where the stock alone cannot say which pieces. */
const stepTags = z.array(z.string().trim().min(1)).max(5000).optional()

export const receiveTransferSchema = z.object({
  receivedAt: z.coerce.date().optional(),
  notes: z.string().max(1000).optional().nullable(),
  lines: z
    .array(
      z.object({
        lineId: id('a line'),
        qty: stepQty.optional().nullable(),
        damagedQty: stepQty.optional().nullable(),
        garmentCodes: stepTags,
        damagedGarmentCodes: stepTags,
      }),
    )
    .min(1, 'Say what arrived'),
})

/** What did not arrive, sent back to the store it left. */
export const sendBackTransferSchema = z.object({
  date: z.coerce.date().optional(),
  notes: z.string().max(1000).optional().nullable(),
  lines: z.array(z.object({ lineId: id('a line'), qty: stepQty.optional().nullable(), garmentCodes: stepTags })).min(1, 'Say what goes back'),
})

/** What was lost on the way, written off by a store manager with a reason. */
export const writeOffTransferSchema = z.object({
  date: z.coerce.date().optional(),
  reason: z.string().trim().min(5, 'Say what happened to it — one line is enough').max(500),
  lines: z.array(z.object({ lineId: id('a line'), qty: stepQty.optional().nullable(), garmentCodes: stepTags })).min(1, 'Say what was lost'),
})

/**
 * A customer's own material arriving for us to work on.
 *
 * Every piece of the delivery paperwork is optional on purpose, the same way
 * the purchase goods receipt treats it: a receipt refused because the driver's
 * name was blank would put the stock figure behind the goods, and the goods are
 * already on the floor.
 */
export const createCustomerGrnSchema = z
  .object({
    customerId: id('the customer whose material this is'),
    /** Optional: a lorry can arrive before anybody raises the order. */
    soId: z.string().optional().nullable(),
    warehouseId: id('the store it went into'),
    receiptDate: z.coerce.date().optional(),
    challanNumber: z.string().max(50).optional().nullable(),
    challanDate: z.coerce.date().optional().nullable(),
    gateEntryNumber: z.string().max(50).optional().nullable(),
    gateEntryDate: z.coerce.date().optional().nullable(),
    /** The customer's bill, where one came with the goods. */
    billNumber: z.string().max(50).optional().nullable(),
    billDate: z.coerce.date().optional().nullable(),
    vehicleNo: z.string().max(20, 'That vehicle number is too long').optional().nullable(),
    transporter: z.string().max(120).optional().nullable(),
    /** Picked from the Transport master (5 Dec 2026): its name is then saved as `transporter` too. */
    transporterId: z.string().optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    /**
     * What to do with it: keep it as a draft, or hand it to QC. Left out, it
     * is handed to QC. POST is refused: a receipt goes into stock only after
     * QC has checked it and an approver approves it. (A sheet's receipts skip
     * QC and wait for stock approval; they never use this.)
     */
    action: z.enum(['DRAFT', 'SUBMIT', 'POST']).optional(),
    /** What QC found; set by the QC step, not by receiving. */
    inspectionNotes: z.string().max(1000).optional().nullable(),
    lines: z
      .array(
        z.object({
          itemId: id('an item'),
          /** What their challan says they sent. */
          challanQty: qty,
          /** What actually came off the lorry. */
          receivedQty: qty,
          /** Of what arrived, how much failed the check. Still booked in, and flagged to go back. */
          rejectedQty: z.coerce.number().min(0, 'Rejected cannot be below zero').max(9999999).optional().default(0),
          /** Why: torn, stained, wrong shade. */
          rejectReason: z.string().max(200).optional().nullable(),
          batchNumber: z.string().max(50).optional().nullable(),
          markings: z.string().max(200).optional().nullable(),
          /**
           * The value per unit their own challan gives (29 Nov 2026), carried
           * onto any job-work challan that sends it on. Left empty when their
           * challan gives none — never zero.
           */
          declaredUnitValue: z
            .number({ invalid_type_error: 'The value has to be a number' })
            .positive('A value is more than zero. Leave it empty if their challan gives none.')
            .max(99_999_999, 'That value looks like a typo')
            .optional()
            .nullable(),
          /**
           * What it came packed in, from Units of Measure (5 Dec 2026): Roll,
           * Box, Packet. Its rolls below are then one per package, each with
           * what was counted in it, in the item's own unit.
           */
          packUomId: z.string().optional().nullable(),
          /**
           * Roll by roll, where the customer's rolls carry barcodes of their
           * own: each roll's barcode, metres, design and lot. Optional, and
           * since 3 Dec 2026 nothing on a roll is required at receiving. With
           * every roll's metres given, the rolls add up to what was received
           * and each gets a sticker of its own on approval (its barcode, where
           * given); otherwise the line gets the usual stickers, split later.
           */
          rolls: z
            .array(
              z.object({
                barcode: z
                  .string()
                  .trim()
                  .max(60, 'That barcode is too long')
                  .optional()
                  .nullable()
                  .transform((v) => v || null),
                meters: z.preprocess(
                  (v) => (v === '' || v === undefined ? null : v),
                  z.coerce.number().positive('A roll has some metres').max(99999).nullable(),
                ),
                designNo: z.string().trim().max(60).optional().nullable(),
                lotNo: z.string().trim().max(50).optional().nullable(),
                /**
                 * Its number in the line's lot, as the server gave it on an
                 * earlier save (5 Dec 2026), so the roll keeps its key. Empty
                 * for a roll not saved yet. The key itself is never taken
                 * from here: the server makes it from the lot.
                 */
                rollNo: z.preprocess(
                  (v) => (v === '' || v === undefined ? null : v),
                  z.coerce.number().int().positive().max(99999).nullable(),
                ),
              }),
            )
            .max(500, 'At most 500 rolls on one line')
            .optional()
            .default([]),
        })
      )
      .min(1, 'Add at least one item'),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>()
    // A barcode is one roll: never twice on one receipt.
    const barcodes = new Map<string, number>()
    data.lines.forEach((line, i) => {
      if (line.rolls.length) {
        // The total is checked only when every roll's metres are given, and
        // not on a draft (5 Dec 2026): one may be saved half counted. Handing
        // it over for QC checks it in full (assertLotsComplete).
        const total = Math.round(line.rolls.reduce((s, r) => s + (r.meters ?? 0), 0) * 1000) / 1000
        if (data.action !== 'DRAFT' && line.rolls.every((r) => r.meters != null) && Math.abs(total - line.receivedQty) > 0.0005) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['lines', i, 'rolls'],
            message: `The rolls on line ${i + 1} add up to ${total}, but ${line.receivedQty} was received. Make the two agree.`,
          })
        }
        line.rolls.forEach((r, j) => {
          if (!r.barcode) return
          const key = r.barcode.trim().toUpperCase()
          if (barcodes.has(key)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'rolls', j, 'barcode'], message: `Roll ${r.barcode} is entered twice.` })
          }
          barcodes.set(key, i)
        })
      }
      if (seen.has(line.itemId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', i, 'itemId'],
          message: 'This item is already on the receipt. Put the whole quantity on one line.',
        })
      }
      seen.add(line.itemId)
      if ((line.rejectedQty ?? 0) > line.receivedQty) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', i, 'rejectedQty'],
          message: 'More is rejected than arrived. Rejected is part of what arrived.',
        })
      }
      // Rejected material is held and can only leave on a reason: say it when
      // the receipt is posted. Receiving leaves rejecting to QC.
      if (data.action === 'POST' && (line.rejectedQty ?? 0) > 0 && !line.rejectReason?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', i, 'rejectReason'],
          message: 'Say why it was rejected: torn, stained, wrong shade.',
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
  })

export const cancelCustomerGrnSchema = z.object({
  reason: z
    .string()
    .min(5, 'Say why the receipt is being cancelled — one line is enough')
    .max(500),
})

/** Deleting a receipt, or one of its rows, for good: why, for the audit log. */
export const deleteCustomerGrnSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Say why it is being deleted — "test entry" is enough')
    .max(500),
})

/** Approving a QC-checked receipt into stock, with anything the approver adds. */
export const postCustomerGrnSchema = z.object({
  inspectionNotes: z.string().max(1000).optional().nullable(),
})

/** Approving several receipts waiting for stock approval at once, such as a sheet's worth. */
export const postManyCustomerGrnSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, 'Tick at least one receipt').max(200, 'Approve up to 200 at a time'),
})

/**
 * QC on a received customer receipt: for every line, how much is rejected
 * (the rest passes) and why, and what QC found. `approve` lets an approver
 * approve it into stock in the same step.
 */
export const inspectCustomerGrnSchema = z
  .object({
    lines: z
      .array(
        z.object({
          lineId: id('the line'),
          rejectedQty: z.coerce.number().min(0, 'Rejected cannot be below zero').max(9_999_999),
          rejectReason: z.string().max(200).optional().nullable(),
        }),
      )
      .min(1, 'Check every line'),
    inspectionNotes: z.string().max(1000).optional().nullable(),
    approve: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    data.lines.forEach((line, i) => {
      if (line.rejectedQty > 0 && !line.rejectReason?.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines', i, 'rejectReason'], message: 'Say why it was rejected: torn, stained, wrong shade.' })
      }
    })
  })

/**
 * Handing a receipt back a step: from QC to receiving to be counted again,
 * or from stock approval to QC (or straight to receiving) to be checked again.
 */
export const sendBackCustomerGrnSchema = z.object({
  reason: z.string().min(5, 'Say what needs checking again — one line is enough').max(500),
  to: z.enum(['RECEIVING', 'QC']).optional(),
})

/** Releasing rejected material for use after a second look. */
export const releaseCustomerGrnSchema = z.object({
  lineId: id('the line'),
  qty: z.coerce.number().positive('Enter how much to release').max(9999999),
  reason: z.string().min(5, 'Say why it can be used after all — one line is enough').max(500),
})

/** Why a customer's material is going back to them. */
export const CUSTOMER_RETURN_REASONS = ['LEFTOVER', 'REJECTED', 'EXCESS', 'OTHER'] as const

/**
 * A customer's own material going back to them unworked. Every line comes out
 * of one store, from that customer's balance of the item — the stock service
 * refuses more than is there, and says how much is.
 */
export const createCustomerReturnSchema = z
  .object({
    customerId: id('the customer it goes back to'),
    /** The receipt it came in on, when it is going back against one. */
    grnId: z.string().optional().nullable(),
    /** The order the leftover is from, so the order's fabric reconciles. */
    soId: z.string().optional().nullable(),
    /** The manufacturing order it is left over from (job work Part 5), also for an MO made with no sales order. */
    moId: z.string().optional().nullable(),
    /** Back from a job worker first: the receipt it came back on (job work Part 5). */
    jobWorkReturnId: z.string().optional().nullable(),
    warehouseId: id('the store it leaves from'),
    returnDate: z.coerce.date().optional(),
    reason: z.enum(CUSTOMER_RETURN_REASONS, { errorMap: () => ({ message: 'Say why it is going back' }) }),
    vehicleNo: z.string().max(20, 'That vehicle number is too long').optional().nullable(),
    transporter: z.string().max(120).optional().nullable(),
    lrNumber: z.string().max(50).optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    lines: z
      .array(
        z.object({
          itemId: id('an item'),
          qty: z.coerce.number().positive('Enter how much is going back').max(9_999_999),
          notes: z.string().max(200).optional().nullable(),
        }),
      )
      .min(1, 'Add at least one item'),
  })
  .superRefine((data, ctx) => {
    if (data.reason === 'OTHER' && !data.notes?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['notes'], message: 'Say why it is going back' })
    }
    const seen = new Set<string>()
    data.lines.forEach((line, i) => {
      if (seen.has(line.itemId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', i, 'itemId'],
          message: 'This item is already on the return. Put the whole quantity on one line.',
        })
      }
      seen.add(line.itemId)
    })
  })

export const cancelCustomerReturnSchema = z.object({
  reason: z
    .string()
    .min(5, 'Say why the return is being cancelled — one line is enough')
    .max(500),
})

/**
 * Our own fabric leaving for an outside unit.
 *
 * The process is required and free text. "What was it sent for" is the first
 * question anybody asks about fabric that has been out three weeks, and a
 * dropdown of processes would be out of date by the time the mill tried a new
 * one.
 */
export const createJobWorkChallanSchema = z
  .object({
    jobWorkerId: id('the unit doing the work'),
    /**
     * The job work order it goes out on (docs/15, Phase 2). Left out: a Quick
     * order is made with the challan, for the process picked (operationId) or
     * named as it is in Masters → Processes (process).
     */
    orderId: z.string().min(1).optional().nullable(),
    operationId: z.string().min(1).optional().nullable(),
    process: z
      .string()
      .min(2, 'Say what the work is — cutting, stitching, dyeing')
      .max(200)
      .optional()
      .nullable(),
    fromWarehouseId: id('the store it leaves'),
    /** The job worker's own store (R8). Left out: theirs. */
    toWarehouseId: z.string().min(1).optional().nullable(),
    /** Sent on straight from this job worker's floor to another (section 143(1)(a)). */
    fromJobWorkerId: z.string().optional().nullable(),
    /** The store manager's reason when newer rolls are picked before older ones still on the rack. */
    fifoReason: z.string().trim().max(200).optional().nullable(),
    challanDate: z.coerce.date().optional(),
    expectedBackOn: z.coerce.date().optional().nullable(),
    vehicleNo: z.string().max(20).optional().nullable(),
    transporter: z.string().max(120).optional().nullable(),
    lrNumber: z.string().max(50).optional().nullable(),
    lrDate: z.coerce.date().optional().nullable(),
    /** Rule 138: any job work to another state, whatever its value; within one, above the limit. */
    eWayBillNo: z.string().trim().max(20).optional().nullable(),
    eWayBillDate: z.coerce.date().optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    /** Embroidery priced per 1,000 stitches: the stitches in one piece (asked only then). */
    stitchesPerPiece: z.number({ invalid_type_error: 'Stitches has to be a number' }).int('Stitches is a whole number').positive('Stitches is more than nothing').max(10_000_000, 'That looks like a typo').optional().nullable(),
    /** The order this outside work is for, when there is one. */
    soId: z.string().optional().nullable(),
    moId: z.string().optional().nullable(),
    /** For an MO: sent to another job worker than the one it names (from its BOM), confirmed (owner, 2 Jan 2027). */
    jobWorkerOverride: z.boolean().optional(),
    lines: z
      .array(
        z
          .object({
            itemId: id('an item'),
            qty,
            ...stockOwnerFields,
            /** The order line it sends. Left out: the order's line for that item, size and owner. */
            orderLineId: z.string().min(1).optional().nullable(),
            /**
             * The material's value per unit, typed by the sender: only when none
             * is known, or to change the one that is — either way the challan
             * then waits for a manager before the goods leave.
             */
            declaredUnitValue: z
              .number({ invalid_type_error: 'The value has to be a number' })
              .positive('A value is more than zero')
              .max(99_999_999, 'That value looks like a typo')
              .optional()
              .nullable(),
            /** The rolls going out, picked by sticker: they add up to the line. */
            rolls: z
              .array(
                z.object({
                  packageId: id('a roll'),
                  qty: z.number().positive('A roll sends more than nothing').max(9_999_999),
                  baleNo: z.string().trim().max(30).optional().nullable(),
                  /**
                   * How it was picked (1 Jan 2027): scanned (true), or ticked off the list by hand (false) — then
                   * with the reason picked, the issue's own rule. Left out by callers that do not say: not recorded.
                   */
                  scanned: z.boolean().optional(),
                  manualReason: z.string().trim().max(200).optional().nullable(),
                }),
              )
              .max(500)
              .optional(),
            /** Stock kept on stickers going with none: why, as picked (1 Jan 2027, the issue's rule). */
            manualReason: z.string().trim().max(200).optional().nullable(),
            /**
             * Sent on from a job worker without picking its rolls: why they cannot be picked (docs/15
             * §24 B12-1). The first job worker's stickers are closed for what goes, oldest first.
             */
            byCountReason: z.enum(['TORN_OR_MISSING', 'REROLLED_OR_JOINED', 'CANT_TELL']).optional().nullable(),
          })
          .refine(ownerNamed, ownerNamedMessage)
          .refine(
            (l) => !l.rolls?.length || Math.abs(l.rolls.reduce((t, r) => t + r.qty, 0) - l.qty) < 0.0005,
            { message: 'The rolls picked do not add up to the quantity on the line.', path: ['rolls'] },
          )
          .refine((l) => !l.rolls?.length || new Set(l.rolls.map((r) => r.packageId)).size === l.rolls.length, {
            message: 'The same roll is picked twice.',
            path: ['rolls'],
          })
          .refine((l) => !(l.rolls ?? []).some((r) => r.scanned === false && (r.manualReason ?? '').trim().length < 3), {
            message: 'Pick why a roll goes without scanning.',
            path: ['rolls'],
          }),
      )
      .min(1, 'Add at least one item'),
  })
  .superRefine((data, ctx) => {
    // Against the day it goes out (today when no date is sent), a day's slack for the time zone.
    const leaves = (data.challanDate ?? new Date()).getTime() - 24 * 3600 * 1000
    if (data.expectedBackOn && data.expectedBackOn.getTime() < leaves) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expectedBackOn'],
        message: 'It cannot be due back before it goes out.',
      })
    }
    if (data.toWarehouseId && data.fromWarehouseId === data.toWarehouseId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['toWarehouseId'],
        message: 'The two stores are the same, so nothing would move.',
      })
    }

    const seen = new Set<string>()
    data.lines.forEach((line, i) => {
      // The same cloth twice is a repeat; ours and a customer's, or two sizes, are not.
      const key = [line.itemId, line.ownership === 'CUSTOMER_OWNED' ? line.ownerCustomerId : '', line.sizeId ?? ''].join('|')
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', i, 'itemId'],
          message: 'This item is already on the challan. Put the whole quantity on one line.',
        })
      }
      seen.add(key)
    })
  })

/**
 * Material coming back from the floor unused: leftover fabric after cutting,
 * spare buttons after stitching. Against the requisition it was issued on, so
 * issued − returned is what the order actually used.
 */
export const floorReturnSchema = z.object({
  reason: z.string().trim().max(300).optional().nullable(),
  lines: z
    .array(z.object({ lineId: z.string().min(1), qty, warehouseId: id('the store it goes back into') }))
    .min(1, 'Say what came back'),
})


export const cancelJobWorkChallanSchema = z.object({
  reason: z
    .string()
    .min(5, 'Say why the challan is being cancelled — one line is enough')
    .max(500),
})

/** Closing a challan by hand with material still out: what is left is written off as lost there. */
export const closeJobWorkChallanSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(5, 'Say why it is being closed with material still out — one line is enough')
    .max(500),
  /** Why it is lost: a reason from Masters → Loss Reasons, and so who pays (owner, 12 Dec 2026). */
  lossReasonId: z.string({ required_error: 'Pick why it is lost — a loss reason' }).min(1, 'Pick why it is lost — a loss reason'),
})

/**
 * Goods coming back from an outside unit.
 *
 * `consumedQty` and `receivedQty` are separate because they are often different
 * things in different units: forty metres of fabric go out and three hundred cut
 * panels come back. What was used up leaves the unit's balance; what arrived
 * comes into ours; and anything the unit could not return is named as waste
 * rather than quietly absorbed.
 */
export const createJobWorkReturnSchema = z
  .object({
    challanId: id('the challan these goods went out on'),
    returnDate: z.coerce.date().optional(),
    vehicleNo: z.string().max(20).optional().nullable(),
    lrNumber: z.string().max(50).optional().nullable(),
    theirChallanNo: z.string().max(50).optional().nullable(),
    theirChallanDate: z.coerce.date().optional().nullable(),
    eWayBillNo: z.string().trim().max(20).optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    /** An unregistered unit with no challan of theirs: why (R21). */
    noDocumentReason: z.string().trim().max(300).optional().nullable(),
    lines: z
      .array(
        z.object({
          challanLineId: z.string().min(1, 'Every line has to say what it came back against'),
          /** The order line it settles (docs/15 Phase 3). Left out: the challan line's. */
          orderLineId: z.string().min(1).optional().nullable(),
          /** What their challan says came back (R22, R23). */
          theirQty: z.number().min(0).max(9_999_999).optional().nullable(),
          /** Input back as itself, unworked — a converting process (R22). */
          unworkedQty: z.number().min(0).max(9_999_999).optional(),
          /** Why the input used was typed rather than worked out from the yield. */
          actualUseReason: z.string().trim().max(300).optional().nullable(),
          /** How much of what went out this row accounts for. */
          consumedQty: qty,
          /** What arrived. The same item unless the unit made something of it. */
          itemId: id('what came back'),
          receivedQty: z
            .number({ invalid_type_error: 'Quantity has to be a number' })
            .min(0, 'A quantity cannot be negative')
            .max(9_999_999, 'That quantity looks like a typo'),
          wastedQty: z
            .number({ invalid_type_error: 'Waste has to be a number' })
            .min(0, 'Waste cannot be negative')
            .max(9_999_999, 'That quantity looks like a typo')
            .optional(),
          /** Spoiled at the job worker: accounted for, not booked into stock, chargeable to them. */
          damagedQty: z
            .number({ invalid_type_error: 'Damaged has to be a number' })
            .min(0, 'Damaged cannot be negative')
            .max(9_999_999, 'That quantity looks like a typo')
            .optional(),
          /** Came back but not passed: into the store held (grade R), apart from the good. */
          rejectedQty: z
            .number({ invalid_type_error: 'Rejected has to be a number' })
            .min(0, 'Rejected cannot be negative')
            .max(9_999_999, 'That quantity looks like a typo')
            .optional(),
          warehouseId: id('the store it came back into'),
          notes: z.string().max(300).optional().nullable(),
        })
      )
      .min(1, 'Add at least one line'),
  })
  .superRefine((data, ctx) => {
    data.lines.forEach((line, i) => {
      if ((line.wastedQty ?? 0) > line.consumedQty) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', i, 'wastedQty'],
          message: `You cannot waste ${line.wastedQty} out of the ${line.consumedQty} that went out.`,
        })
      }
    })

    if (!data.lines.some((l) => l.consumedQty > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lines'],
        message: 'Nothing came back. Enter what arrived on at least one line.',
      })
    }
  })
