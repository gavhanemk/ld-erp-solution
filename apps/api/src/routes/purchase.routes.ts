import { istDayEnd, istDayStart } from '../reports/definitions/shared'
import { pendingTdsToTake, takeTds, undoPendingTds } from '../services/tdsPending.service'
import { chargeEntryFields, resolveChargeConfigurations, type ChargeResolveOptions } from '../services/chargeConfiguration'
import { chargeSnapshot, type ChargeTaxSnapshot } from '@ld-erp/shared'
import { userCan } from '../middleware/auth'
import { mayCloseShort } from '../lib/accessCatalog'
import { Router } from 'express'
import { z } from 'zod'
import type { PackType, Prisma } from '@prisma/client'
import { prisma } from '@ld-erp/database'
import { fitsPlaces, placesMessage, priceDocument, qtyPlaces, type ChargeGstMode, type GstSplit, type TaxByRate } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'
import { billedByPoLine, receivedByPoLine, syncOrderFromReceipts } from '../services/purchaseOrderSync.service'
import { rememberVehicle, vehicleKeyOf } from '../services/supplierVehicles.service'
import { purchaseOrderHistory } from '../services/purchaseHistory.service'
import {
  cancelOwnShortageNote,
  closeLinesBilledInFull,
  detachOwnDraftNote,
  findBillShortfalls,
  liveShortClaimsByPoLine,
  liveShortfallByGrnLine,
  poLinesOfBill,
  raiseShortageNote,
  recheckNoteCloses,
  reopenedInWords,
  reopenLinesClosedBy,
  settledInWords,
  settleOwnNoteAfterEdit,
} from '../services/purchaseShortfall.service'
import { isAdmin, requirePermission, type AuthRequest } from '../middleware/auth'
import { writeAuditLog } from '../lib/audit'
import { expenseLinesWithoutDepartment, postWithin } from '../services/accounts/posting.service'
import { nextDocumentNumber, peekDocumentNumber, seriesFor } from '../lib/docNumber'
import { materialLots, nextReceiptLot, peekReceiptLot } from '../lib/lotNumber'
import {
  neverSent,
  nextPurchaseOrderNumber,
  peekNextNumber,
  reclaimDocumentNumber,
  releaseDocumentNumber,
  sentInHistory,
  shownNumber,
  stepBackPurchaseOrderNumber,
} from '../lib/numberSeries'
import { ITEM_SHADE, assertInHouseBrand, itemShadeText } from '../lib/fabric'
import { outsideBrand } from '../lib/outsideBrand'
import { DOC_RULES, priceNote, notedQtyByGrnLine, syncBillAdjustments } from '../services/purchaseNote.service'
import { syncEnquiryStatus } from '../services/purchaseEnquiry.service'
import { amountInWords, getPrintHeader } from '../lib/printData'
import {
  MAX_FILES_PER_DOCUMENT,
  MAX_FILE_BYTES,
  copyObject,
  removeObject,
  signedDownloadUrl,
  signedUploadUrl,
  statObject,
  storagePathFor,
} from '../lib/storage'
import { assertStockUnused, recordMovement } from '../services/stock.service'
import { grnShares } from '../services/brandStock.service'
import {
  assertGrnSampleStores,
  assertSampleLines,
  assertSampleReopen,
  sampleLineSelect,
  sampleNeeds,
} from '../services/sampleSourcing.service'
import { activeSampleStores } from '../lib/sampleStore'
import { assertPoolsHold, lockRequests, requestsOfGrnLines } from '../services/samplePool.service'
import { samplingEnabled } from '../lib/pilot'
import { lockRow, lockRowNoKey } from '../lib/lockRow'
import { createOnce, requestIdOf } from '../lib/onceFor'
import { GRN_ORDER_SELECT, ordersOfReceipt, poNumbersText, receiptOnOrder } from '../lib/grnOrders'
import { assertChallanFree, challanKey, findChallanBooking, loadReceiptOrders, receiptOrderIds, syncReceiptOrders } from '../services/grnOrders.service'
import { lotsForReceipt } from '../services/grnLots.service'
import { lockBillSources } from '../services/billLocks.service'
import {
  advanceLeft,
  billSetOffTotal,
  deleteSetOff,
  hasSetOffs,
  isAdvance,
  openAdvances,
  settledElsewhereDetail,
  writeSetOffs,
} from '../services/supplierAdvance.service'
import { oldBillOwed, openOldBills, refuseSameNumber } from '../services/oldBills.service'
import { booksSettings, dayText, istDay } from '../services/accounts/books.service'
import { rateFor, sectionTermsOn, tdsOn } from '../services/tds.service'
import { withHsnRates } from '../lib/hsn'
import { qcSummaryOf, refuseIfInspected } from '../services/grnQc.service'
import {
  cancelGrnSchema,
  createGrnSchema,
  deleteGrnSchema,
  rollDetailsSchema,
  updateGrnSchema,
} from '../schemas/grn.schemas'
import {
  createBillSchema,
  cashExpenseSchema,
  updateBillSchema,
  type BillChargeInput,
  type BillLineInput,
} from '../schemas/bill.schemas'
import {
  advancePaymentSchema,
  bulkPaymentSchema,
  createPaymentSchema,
  oldBillPaymentSchema,
  removeSetOffSchema,
  setOffSchema,
  type OldBillPaymentInput,
} from '../schemas/payment.schemas'
import { autoStickers, packDefaults, repackGrnStickers, stickersNote, trimGrnStickers, withdrawStickers } from '../services/stickers.service'
import {
  assertRollsUnused,
  dropLooseGrnLots,
  linkStickersToRolls,
  refreshRollNotes,
  rollsForPrint,
  saveRollDetails,
  rollNote,
  rollsFromStickers,
  saveGrnRolls,
  usedRolls,
  withdrawRollStickers,
  type LineRolls,
  type RollInput,
} from '../services/purchaseRolls.service'
import { assertLineQtyFitsUnits, assertQtyFitsUnits, packLines, packQtyOf, stockRateOf, toStock } from '../services/unitQuantity.service'
import { assertNoVariantParents } from '../lib/variants'
import { EXPENSE_BILL, GOODS_BILL } from '../lib/billKind'

const router = Router()
const MODULE = 'purchase'

/** Money is stored to two decimals; accumulating floats without rounding drifts. */
const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * An item named in a message: "Cotton Twill (Design No: 1164 · Colour: Navy)",
 * so a refusal about one of three same-name fabrics on a document says which.
 */
const itemInWords = (i: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }) => {
  const shade = itemShadeText(i)
  return shade ? `${i.name} (${shade})` : i.name
}

const lineSchema = z.object({
  itemId: z.string().min(1, 'Pick an item'),
  description: z.string().max(300).optional().nullable(),
  /*
   * The note of a fabric line bought in colours (8 Dec 2026): the browser
   * sends the same note on every colour row of the line, so removing a
   * colour cannot lose it. Empty on a plain item's row.
   */
  lineNote: z.string().max(300).optional().nullable(),
  /*
   * The garment style, both ways round: what the buyer typed, and the master
   * style it turned out to be. The browser sends both — it already has the
   * style list — and `styleId` is only set when the text matched a code
   * exactly, so nothing typed is ever dropped and the link is made whenever
   * it can be.
   */
  styleNo: z.string().max(50).optional().nullable(),
  styleId: z.string().optional().nullable(),
  qty: z.number().positive('Quantity must be more than zero'),
  /*
   * The pack the quantity and rate are in — a box of 20 pcs — when it is not
   * the item's own unit. Its size comes from the item's "Bought in" list, not
   * from here; the line stores its quantity in the item's own unit.
   */
  uomId: z.string().optional().nullable(),
  unitRate: z.number().min(0, 'Rate cannot be negative'),
  discount: z.number().min(0).max(100).optional(),
  gstRate: z.number().min(0).max(100).optional(),
  /*
   * The requisition line this answers, when the buyer took it off the indent
   * list rather than typing it.
   *
   * Not checked against the item here on purpose. A buyer who orders a
   * substitute against an indent — a different thread, the same job — is
   * doing something ordinary, and refusing it would send them back to typing
   * the line by hand, which loses the link entirely.
   */
  mrLineId: z.string().optional().nullable(),
  /*
   * The enquiry line this rate came off, when the order was raised from an
   * enquiry. Checked against the order's own `enquiryId` on the way in, so a
   * line cannot quietly claim quantity off somebody else's enquiry.
   */
  enquiryLineId: z.string().optional().nullable(),
  /*
   * The sample BOM line this buys for, when it was taken off a sample's needs
   * (Sampling's "Raise purchase order", or "Select from sample needs" here).
   * Checked on the way in: the same material, a released round still being
   * made, and a reason whenever it orders more than the line still needs.
   */
  sampleMaterialId: z.string().optional().nullable(),
  sampleOverReason: z.string().trim().max(300).optional().nullable(),
})

/**
 * One charge on the order — transport, freight, dyeing, packing, Other Charges.
 *
 * `amount` is the figure before GST. `gstMode` says where its GST rate comes
 * from — an HSN/SAC code chosen for it, typed by hand, or none at all — and
 * `gstRate` is the rate actually applied. See `resolveCharges`.
 */
const chargeSchema = z.object({
  ...chargeEntryFields,
  chargeTypeId: z.string().min(1, 'Pick a charge'),
  amount: z.number().min(0, 'A charge cannot be negative'),
  gstMode: z.enum(['HSN', 'MANUAL', 'NONE', 'INHERIT']).optional(),
  /** The HSN/SAC code chosen when `gstMode` is HSN, kept on the row. */
  hsnCodeId: z.string().optional().nullable(),
  gstRate: z
    .number()
    .min(0, 'A GST rate cannot be negative')
    .max(100, 'A GST rate cannot be more than 100%')
    .optional(),
})

const createSchema = z.object({
  supplierId: z.string().min(1, 'Pick a supplier'),
  poDate: z.coerce.date().optional(),
  deliveryDate: z.coerce.date().optional().nullable(),
  deliveryWarehouseId: z.string().optional().nullable(),
  /*
   * Which of the mill's three ways of ordering this is. It decides where a
   * discount is allowed to sit, which is why the buyer picks it before typing
   * any figures:
   *
   *   ITEM_LEVEL   a discount per line, the usual case
   *   ORDER_LEVEL  one discount off the whole order
   *   NONE         no discount at all
   *
   * An open string on the model, so the list is held here rather than in an
   * enum — the mill has renamed these before and a rename should not need a
   * migration.
   */
  poType: z.enum(['ITEM_LEVEL', 'ORDER_LEVEL', 'NONE']).optional(),
  /*
   * A service order rather than goods. Set when it is raised and never
   * changed: a goods order already received against cannot become a service,
   * and a service billed against cannot start being received.
   */
  isService: z.boolean().optional(),
  // Ship straight to a customer instead of to one of our warehouses.
  deliveryCustomerId: z.string().optional().nullable(),
  /*
   * The enquiry this order is being raised from.
   *
   * Where it is given, `enquiryNo` and `enquiryDate` are filled from that
   * enquiry's proforma invoice rather than from the browser — the reference a
   * price is defended with has to come off the recorded document, not off a
   * form somebody could type anything into.
   */
  enquiryId: z.string().optional().nullable(),
  /*
   * Which supplier's answer on that enquiry. One enquiry goes to several
   * suppliers, so the enquiry alone does not say whose price this order is
   * built on — and that is the document the rate has to be traceable to.
   */
  enquiryQuoteId: z.string().optional().nullable(),
  /*
   * The PI scans to carry onto the new order. Each must be filed against
   * `enquiryQuoteId`; the files are copied, not shared, once the order exists.
   */
  quoteAttachmentIds: z.array(z.string()).max(MAX_FILES_PER_DOCUMENT).optional(),
  // Which quotation this order answers, and whatever the mill quotes back.
  // Free text on purpose: every mill numbers these its own way.
  enquiryNo: z.string().max(50).optional().nullable(),
  enquiryDate: z.coerce.date().optional().nullable(),
  /*
   * Which of the supplier's addresses this order is billed to.
   *
   * The id, not the text. The address that prints is rendered here from the
   * row, so a browser cannot put words on an order that no address says —
   * and the id is checked against this supplier, so one supplier's order
   * cannot be billed to another's premises.
   */
  supplierAddressId: z.string().optional().nullable(),
  reference: z.string().max(100).optional().nullable(),
  // Who at the supplier the order is for, printed as "Kind Attention". Left
  // out, a new order takes the supplier's contact person.
  kindAttention: z.string().trim().max(100).optional().nullable(),
  // Who in the mill asked for the goods; fills the receipt's "Ordered by" (80, as there).
  orderedBy: z.string().trim().max(80, 'Ordered by can be up to 80 characters').optional().nullable(),
  // Internal. `notes` is printed on the supplier's copy; this is not.
  remark: z.string().max(1000).optional().nullable(),
  discountAmount: z.number().min(0).optional(),
  charges: z.array(chargeSchema).max(20).optional(),
  /*
   * The old untaxed "Other charges" box. It carries no GST of its own and is
   * added after tax, which is how the mill's old system treated it.
   *
   * Still accepted, so an order saved before "Other Charges" became a charge
   * type keeps its figure when it is edited, but nothing new should send it:
   * other charges now go in as the "Other Charges" charge, with a GST rate
   * like any other charge.
   */
  otherCharges: z.number().min(0).optional(),
  notes: z.string().max(1000).optional().nullable(),
  terms: z.string().max(4000).optional().nullable(),
  // The in-house brand the purchase is for; blank for a common purchase.
  brandId: z.string().optional().nullable(),
  // The customer's brand it is bought for (Masters → Outside Brands), a reference only.
  outsideBrandId: z.string().optional().nullable(),
  lines: z.array(lineSchema).min(1, 'An order needs at least one line'),
})

const updateSchema = createSchema.partial()

const poInclude = {
  supplier: {
    select: {
      id: true,
      name: true,
      code: true,
      gstin: true,
      stateCode: true,
      address: true,
      city: true,
      state: true,
      pincode: true,
      phone: true,
      email: true,
      // Printed on the order, so the supplier is told the terms they are being
      // held to rather than being left to assume them.
      paymentTerms: true,
      creditDays: true,
    },
  },
  charges: {
    include: {
      chargeType: { select: { id: true, name: true, defaultGstRate: true } },
      hsnCode: { select: { id: true, code: true, description: true, gstRate: true } },
    },
  },
  deliveryWarehouse: { select: { id: true, name: true, address: true } },
  deliveryCustomer: { select: { id: true, name: true, code: true, gstin: true } },
  brand: { select: { id: true, name: true } },
  outsideBrand: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  approvedBy: { select: { id: true, name: true } },
  // A count, not the rows. The list only needs to say whether an order has
  // paperwork against it; fetching every file name for every order on the page
  // to decide whether to draw one paperclip would be a second query's worth of
  // data thrown away.
  _count: { select: { attachments: true } },
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      style: { select: { id: true, code: true, name: true } },
      mrLine: {
        select: {
          id: true,
          requestedQty: true,
          mr: { select: { id: true, mrNumber: true } },
        },
      },
      // The sample it buys for, said on the line as "SMP-… · Body".
      sampleMaterial: { select: sampleLineSelect },
      shortClosedBy: { select: { id: true, name: true } },
      // The pack the line was ordered in (a box of 20 pcs); qty is in the item's own unit.
      uom: { select: { id: true, symbol: true, decimalPlaces: true } },
      item: {
        select: {
          id: true,
          code: true,
          name: true,
          hsnCode: true,
          // A fabric's design and colour, from the Items master, printed in
          // the order's Design / Colour column and shown under the item on
          // the order list and the goods-in queue.
          ...ITEM_SHADE,
          // A colour's fabric (8 Dec 2026): its rows are grouped under it as one
          // line on the order view and the print. Derived, never stored on the line.
          parentItemId: true,
          parentItem: { select: { id: true, code: true, name: true } },
          uom: { select: { symbol: true } },
          // The category, and its parent where it has one. An item sits in
          // whichever level it was filed under, so the parent is what the list
          // shows as the category and the item's own becomes the subcategory.
          category: {
            select: { id: true, name: true, parent: { select: { id: true, name: true } } },
          },
        },
      },
    },
  },
}

/**
 * For the "which order is this against" picker on the goods-receipt screen.
 *
 * That screen never reads a line, a charge, or who approved the order — only
 * the number, the supplier and where it was told to go. `poInclude` above
 * pulls every order's full item table to answer that, and on a supplier
 * sitting over the Supabase pooler each relation is its own round trip: a
 * hundred sent orders with ten lines apiece made the dropdown the slowest
 * thing on the screen. This is the same list with only what the picker draws.
 */
const poPickerInclude = {
  supplier: { select: { id: true, name: true } },
  deliveryWarehouse: { select: { id: true, name: true, address: true } },
  // Book GRN's PO list: each item still due on the PO, and how much (in the item's own unit).
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      pendingQty: true,
      shortClosed: true,
      item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
    },
  },
}

/**
 * For booking goods in against one order.
 *
 * Receiving reads each line's quantity and its item, and nothing past that —
 * not the charges, not the style, not who approved the order. Fetched with
 * `poInclude` this one order alone cost as much as opening it for a full edit;
 * this trims it to the round trips receiving actually needs.
 */
const poReceivingInclude = {
  supplier: { select: { id: true, name: true } },
  deliveryWarehouse: { select: { id: true, name: true, address: true } },
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      shortClosedBy: { select: { id: true, name: true } },
      // A sample's material is received into a sample store, and only there.
      sampleMaterial: { select: sampleLineSelect },
      // The pack the line was ordered in (a box of 20 pcs); qty is in the item's own unit.
      uom: { select: { id: true, symbol: true, decimalPlaces: true } },
      item: {
        select: {
          id: true,
          code: true,
          name: true,
          hsnCode: true,
          // Which design and colour is arriving: same-name fabrics differ only by these.
          ...ITEM_SHADE,
          uom: { select: { symbol: true } },
          category: {
            select: { id: true, name: true, parent: { select: { id: true, name: true } } },
          },
        },
      },
    },
  },
}

/**
 * Works out the tax split for a purchase.
 *
 * The supplier's state against ours decides whether they should bill us
 * CGST+SGST or IGST. Getting it wrong on the order means the bill that comes
 * back will not reconcile against it.
 *
 * The place of supply on a purchase is always our own state — the mill's
 * state code, or the first two digits of its GSTIN — even when the supplier is
 * told to ship straight to one of our customers. That is a "bill-to/ship-to"
 * supply: the goods are delivered to a third person on our direction, and
 * IGST Act s.10(1)(b) puts the place of supply at the principal place of
 * business of the person who directed it, which is us. So a supplier in our
 * own state bills us CGST+SGST wherever the lorry goes, and one outside it
 * bills IGST. This used to take the customer's state instead, which would
 * have priced a same-state supplier's drop-ship to Gujarat as IGST and left
 * the order disagreeing with the supplier's bill.
 *
 * Where the goods go is still recorded on the order — the delivery address and
 * the customer — it just no longer changes the tax.
 */
export async function purchaseTaxContext(tx: Prisma.TransactionClient, supplierId: string) {
  const [company, supplier] = await Promise.all([
    tx.company.findFirst({ select: { stateCode: true, gstin: true } }),
    tx.supplier.findUnique({
      where: { id: supplierId },
      select: { stateCode: true, gstin: true, name: true },
    }),
  ])

  if (!supplier) throw new AppError('Supplier not found', 404, 'NOT_FOUND')

  const ourState = company?.stateCode || company?.gstin?.slice(0, 2)
  if (!ourState) {
    throw new AppError(
      'Your company GST state code is not set. Add it in Settings → Company, or the tax on this order will be wrong.',
      409,
      'NO_COMPANY_STATE'
    )
  }

  // A supplier with no GSTIN is unregistered; there is no split to make and the
  // order carries no tax, so this must not be treated as an error.
  const theirState = supplier.stateCode || supplier.gstin?.slice(0, 2) || null

  // Always our own state on a purchase — see above. A delivery to a customer
  // does not move it.
  const placeOfSupply = ourState

  return {
    ourState,
    theirState,
    placeOfSupply,
    isIntraState: theirState ? theirState === placeOfSupply : true,
    supplierIsUnregistered: !supplier.gstin,
  }
}

/**
 * The supplier's billing address, as one block of text, for the order to keep.
 *
 * Written onto the order rather than looked up when it prints: a supplier
 * moves, an address gets a typo corrected, one is retired — and none of that
 * may change what an order already sent to them says.
 *
 * Falls back to the supplier's default address, and then to the flat fields on
 * the supplier itself, so an order raised against a supplier nobody has given
 * addresses to still carries one.
 */
export async function supplierBillingAddress(
  tx: Prisma.TransactionClient,
  supplierId: string,
  addressId?: string | null
): Promise<string | null> {
  const chosen = addressId
    ? await tx.supplierAddress.findUnique({ where: { id: addressId } })
    : null

  // Belonging is checked, not assumed. An id from another supplier would
  // otherwise print their premises on this order.
  if (addressId && (!chosen || chosen.supplierId !== supplierId)) {
    throw new AppError('That address does not belong to this supplier', 400, 'BAD_ADDRESS')
  }

  const row =
    chosen ??
    (await tx.supplierAddress.findFirst({
      where: { supplierId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    }))

  if (row) {
    return (
      [row.address, row.city, row.state, row.pincode, row.country]
        .map((p) => p?.trim())
        .filter(Boolean)
        .join(', ') || null
    )
  }

  const supplier = await tx.supplier.findUnique({
    where: { id: supplierId },
    select: { address: true, city: true, state: true, pincode: true },
  })
  return (
    [supplier?.address, supplier?.city, supplier?.state, supplier?.pincode]
      .map((p) => p?.trim())
      .filter(Boolean)
      .join(', ') || null
  )
}

/**
 * The mill's own address for a goods receipt — the old system's "Shipping
 * Address". Where the lorry actually turned up, not where it came from.
 */
async function shippingAddressFor(
  tx: Prisma.TransactionClient,
  warehouseId?: string | null
): Promise<string | null> {
  if (!warehouseId) return null
  const warehouse = await tx.warehouse.findUnique({
    where: { id: warehouseId },
    select: { address: true },
  })
  if (!warehouse) throw new AppError('That store does not exist', 404, 'NOT_FOUND')
  return warehouse.address ?? null
}

/**
 * Where the goods are going, when they are going to a customer — the address
 * the order keeps and prints.
 *
 * Shipping beats billing, because that is where the goods physically land, and
 * the GSTIN is the last resort — its first two digits are the state code. It
 * no longer decides the tax on the order: a purchase's place of supply is
 * always our own state, see `purchaseTaxContext`.
 */
async function customerDeliveryState(tx: Prisma.TransactionClient, customerId: string) {
  const customer = await tx.customer.findUnique({
    where: { id: customerId },
    select: {
      name: true,
      shippingStateCode: true,
      billingStateCode: true,
      shippingGstin: true,
      gstin: true,
      shippingAddress: true,
      shippingCity: true,
      shippingPincode: true,
      billingAddress: true,
      billingCity: true,
      billingPincode: true,
    },
  })
  if (!customer) throw new AppError('Customer not found', 404, 'NOT_FOUND')

  // Kept for reference only. A customer with no state code is no longer
  // refused: the order's tax is worked out from our own state, so a missing
  // code on the customer cannot stop the order being priced.
  const stateCode =
    customer.shippingStateCode ||
    customer.billingStateCode ||
    customer.shippingGstin?.slice(0, 2) ||
    customer.gstin?.slice(0, 2) ||
    null

  // Frozen onto the order, because a customer moves and an order already with
  // a supplier must still say where it was sent.
  const address =
    [customer.shippingAddress, customer.shippingCity, customer.shippingPincode]
      .filter(Boolean)
      .join(', ') ||
    [customer.billingAddress, customer.billingCity, customer.billingPincode]
      .filter(Boolean)
      .join(', ') ||
    null

  return { stateCode, address, name: customer.name }
}

/**
 * How GST is split on a purchase: none at all from a supplier with no GSTIN,
 * otherwise CGST+SGST within our state and IGST across states.
 *
 * Reverse charge is the one exception, and only on a bill: an unregistered
 * supplier's bill under reverse charge still has GST worked out — we pay it to
 * the government ourselves — so it is split like a registered supplier's.
 */
export function purchaseSplit(
  tax: { isIntraState: boolean; supplierIsUnregistered: boolean },
  reverseCharge = false
): GstSplit {
  if (tax.supplierIsUnregistered && !reverseCharge) return 'NONE'
  return tax.isIntraState ? 'CGST_SGST' : 'IGST'
}

/**
 * A line discount, to the six decimals the column keeps.
 *
 * A discount typed in rupees reaches here as a percentage of the line, often a
 * long one. It is priced at exactly what is stored, so the order re-priced
 * from its own saved figures later comes to the same total.
 */
const pct6 = (n: number | undefined) => Math.round((n ?? 0) * 1e6) / 1e6

/**
 * A bill line discount, to the two decimals the bill's column keeps.
 *
 * An order line discount can carry six decimals, and the bill form copies it
 * across as it is. The bill must be priced at the figure it saves, or the next
 * edit of the bill — even just its notes — prices it again from the shorter
 * figure and moves its tax and total by a few paise.
 */
const pct2 = (n: number | null | undefined) => Math.round((n ?? 0) * 100) / 100

/**
 * The order-level discount actually taken.
 *
 * Only an ORDER_LEVEL order has one: an item-level order discounts each line,
 * and a NONE order has no discount at all — sending whatever was left in the
 * box on either would take a discount nobody meant. An order raised before the
 * form asked holds the database's own default ("STANDARD") and keeps whatever
 * discount it was saved with.
 */
function orderDiscountOf(poType: string | null | undefined, discountAmount: number) {
  return poType === 'ITEM_LEVEL' || poType === 'NONE' ? 0 : discountAmount
}

/** A charge with its GST settled — see `resolveCharges`. */
type ResolvedCharge = { config?: ChargeTaxSnapshot; chargeTypeId: string; amount: number; gstMode: ChargeGstMode; hsnCodeId: string | null; gstRate: number }

/**
 * Prices a purchase order with the one shared calculation (`priceDocument`),
 * the same one the order form runs as the buyer types and the bill runs when
 * it arrives — so the screen, the saved order and the bill cannot come to
 * different figures.
 *
 * `charges` arrive with their GST settled — see `resolveCharges`. Each is
 * taxed at its own rate, GST added on top of the figure typed, never folded
 * into the goods, and the charges are not discountable: the mill's discount
 * is negotiated on the goods, not on the transporter's bill.
 *
 * `otherCharges` is the old untaxed box. It carries no GST and is added after
 * tax, which is how the old system treated it; only orders saved before
 * "Other Charges" became a charge type have one.
 *
 * What comes back keeps the meaning the order's columns have always had: a
 * line's amount is its value after its own discount, before the order
 * discount and before tax; `subtotal` is those added up; `taxable` is the
 * goods alone after every discount; the GST figures cover goods and charges.
 */
export function priceOrder(
  lines: z.infer<typeof lineSchema>[],
  orderDiscount: number,
  split: GstSplit,
  charges: ResolvedCharge[] = [],
  otherCharges = 0
) {
  const priced = priceDocument({
    lines: lines.map((l) => ({
      qty: l.qty,
      rate: l.unitRate,
      discountPct: pct6(l.discount),
      gstRate: l.gstRate ?? 0,
    })),
    orderDiscount,
    charges: charges.map((c) => ({ key: c.chargeTypeId, amount: c.amount, gstRate: c.gstRate, config: c.config })),
    untaxedExtra: otherCharges,
    split,
  })

  // Each charge's own tax, kept per charge so the row can be compared against
  // the same row on the bill when it arrives. priceDocument only knows a
  // charge's key, amount and rate, so gstMode and hsnCodeId are matched back
  // in from what resolveCharges settled.
  const settledByType = new Map(charges.map((c) => [c.chargeTypeId, c]))
  const chargeRows = priced.charges.map((c) => ({
    chargeTypeId: c.key,
    amount: c.amount,
    taxSnapshot: c.taxSnapshot as unknown as Prisma.InputJsonValue,
    gstMode: settledByType.get(c.key)?.gstMode ?? 'NONE',
    hsnCodeId: settledByType.get(c.key)?.hsnCodeId ?? null,
    gstRate: c.gstRate,
    cgst: c.cgst,
    sgst: c.sgst,
    igst: c.igst,
  }))

  return {
    lineTotals: priced.lines.map((l) => round2(l.gross - l.discount)),
    subtotal: round2(priced.gross - priced.lineDiscount),
    discount: priced.orderDiscount,
    taxable: priced.goodsTaxable,
    chargeRows,
    chargeTotal: priced.chargeTotal,
    otherCharges: priced.untaxedExtra,
    cgst: priced.cgst,
    sgst: priced.sgst,
    igst: priced.igst,
    roundOff: priced.roundOff,
    total: priced.total,
  }
}

/**
 * Checks each charge is one the mill uses on purchases, and settles its GST.
 *
 * `amount` is the figure before GST; GST on it is always worked out and added
 * on top of the total — never read as already sitting inside the figure,
 * which is how every purchase charge was wrongly priced between 6 and
 * 13 Nov 2026. Where the rate comes from is `gstMode`:
 *
 *   HSN     `hsnCodeId` must name an HSN / SAC code still in the master; its
 *           rate is kept on the charge the same way an item's HSN rate is —
 *           typed in, trusted, reviewed by accounts, not re-derived here on
 *           every save.
 *   MANUAL  the rate sent is taken as typed.
 *   NONE, or left out (an older form) — 0%, whatever rate was sent.
 *
 * The same charge sent twice is added together into one row rather than
 * refused at the database's unique index with a message nobody could act on;
 * the first occurrence's GST settles the merged row.
 */
async function resolveCharges(tx: Prisma.TransactionClient, charges: z.infer<typeof chargeSchema>[], opts: ChargeResolveOptions = {}): Promise<ResolvedCharge[]> {
  const ids = charges.map(c => c.chargeTypeId)
  if (new Set(ids).size !== ids.length) throw new AppError('Add each charge only once on an order.', 400, 'DUPLICATE_CHARGE')
  return resolveBillCharges(tx, charges.filter(c => c.amount > 0), opts)
}

/**
 * The letterhead and template wording a purchase document prints with, for
 * the preview a form shows before it saves (5 Dec 2026).
 *
 * Nothing is saved until the person has seen the document exactly as it will
 * print, so the preview needs the same company block, title, terms and
 * footer the printed sheet reads. Only the purchase module's own documents,
 * and only what any purchase clerk can already see on a printed sheet.
 */
const PREVIEW_DOC_TYPES = new Set([
  'ENQ', 'PO', 'GRN', 'PB', 'PRC', 'SPAY', 'QC',
  ...Object.values(DOC_RULES).map((r) => r.series),
])
router.get('/print-header/:docType', requirePermission(MODULE, 'view'), async (req, res) => {
  const docType = String(req.params.docType).toUpperCase()
  if (!PREVIEW_DOC_TYPES.has(docType)) throw new AppError('No such purchase document', 404, 'NOT_FOUND')
  res.json({ success: true, data: await getPrintHeader(docType) })
})

// ── Purchase orders ─────────────────────────────────────────────────────────

/**
 * What a new purchase order starts out carrying.
 *
 * Only the standard terms so far. They are read from the PO document template
 * — the same row the printed sheet reads — so the box on the form shows
 * exactly what would be printed if nothing were typed over it, rather than a
 * second copy of the wording kept somewhere else.
 *
 * Served from the purchase module rather than from settings on purpose. A
 * buyer raising an order is entitled to see the terms that order will carry,
 * and most buyers are not allowed into Settings at all — asking for it there
 * would hand them an empty box and no way to know why.
 *
 * Declared above `/orders/:id` because Express takes the first route that
 * matches and `defaults` would otherwise be read as an order id.
 */
router.get('/order-defaults', requirePermission(MODULE, 'view'), async (_req, res) => {
  const header = await getPrintHeader('PO')
  const c = header.company
  res.json({
    success: true,
    data: {
      terms: header.template.termsText,
      // Our own state, for the same reason. The form compares it with the
      // supplier's to show CGST + SGST or IGST, and without it a buyer who
      // cannot open Settings saw IGST on every order, even from a supplier in
      // our own state. Only what is already printed on every order is sent.
      company: {
        name: c.name,
        address: c.address,
        city: c.city,
        state: c.state,
        pincode: c.pincode,
        stateCode: c.stateCode,
        gstin: c.gstin,
        email: c.email,
      },
    },
  })
})

/**
 * The last rate each of these items was bought at (8 Dec 2026): the newest
 * order line of each, in the shape a row of /rate-history has, or null for
 * one never ordered. The order form asks once for every colour of a fabric
 * (its "+ COLOUR" chips) instead of once per colour. Binned orders left out,
 * as in /rate-history. A POST only for the length of the list; nothing is written.
 */
router.post('/last-rates', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const ids = z.object({ itemIds: z.array(z.string().min(1)).max(1000) }).parse(req.body).itemIds
  const rows = ids.length
    ? await prisma.purchaseOrderLine.findMany({
        where: { itemId: { in: ids }, po: { deletedAt: null } },
        orderBy: [{ po: { poDate: 'desc' } }, { po: { createdAt: 'desc' } }],
        distinct: ['itemId'],
        select: {
          id: true,
          itemId: true,
          qty: true,
          unitRate: true,
          uomFactor: true,
          uom: { select: { symbol: true } },
          amount: true,
          po: { select: { poNumber: true, poDate: true, status: true, supplier: { select: { name: true } } } },
        },
      })
    : []
  const data: Record<string, unknown> = Object.fromEntries(ids.map((id) => [id, null]))
  for (const r of rows) {
    data[r.itemId] = {
      id: r.id,
      poNumber: r.po.poNumber,
      poDate: r.po.poDate,
      status: r.po.status,
      supplierName: r.po.supplier.name,
      qty: r.qty,
      unitRate: r.unitRate,
      amount: r.amount,
      packSymbol: r.uom?.symbol ?? null,
      packFactor: Number(r.uomFactor) || 1,
      ratePerPiece: Number(r.unitRate) / (Number(r.uomFactor) || 1),
    }
  }
  res.json({ success: true, data })
})

/**
 * What this item has been bought at before.
 *
 * Newest first, one row per order line. The form shows the top one under the
 * Rate cell as "Last 1.10" and the whole list in a panel behind View history,
 * which is how the mill's old system did it and is the right shape for the
 * job: a purchase order rate is negotiated, so the buyer wants the last one in
 * front of them without it being typed into the box for them.
 *
 * Binned orders are left out. Cancelled ones are not — a rate that was
 * actually quoted is a real data point even if the order came to nothing, and
 * the status is returned so the panel can say which is which rather than
 * quietly presenting them as equal.
 *
 * Declared above `/orders` for no reason other than keeping the purchase order
 * routes together below it.
 */
router.get(
  '/rate-history/:itemId',
  requirePermission(MODULE, 'view'),
  async (req: AuthRequest, res) => {
    const rows = await prisma.purchaseOrderLine.findMany({
      where: { itemId: req.params.itemId, po: { deletedAt: null } },
      orderBy: [{ po: { poDate: 'desc' } }, { po: { createdAt: 'desc' } }],
      take: 50,
      select: {
        id: true,
        qty: true,
        unitRate: true,
        uomFactor: true,
        uom: { select: { symbol: true } },
        amount: true,
        po: {
          select: {
            poNumber: true,
            poDate: true,
            status: true,
            supplier: { select: { name: true } },
          },
        },
      },
    })

    res.json({
      success: true,
      data: rows.map((r) => ({
        id: r.id,
        poNumber: r.po.poNumber,
        poDate: r.po.poDate,
        status: r.po.status,
        supplierName: r.po.supplier.name,
        qty: r.qty,
        unitRate: r.unitRate,
        amount: r.amount,
        // Bought in a pack: the rate is per it (₹99 a box of 20), the quantity
        // in pieces. ratePerPiece sets every past order on the same footing.
        packSymbol: r.uom?.symbol ?? null,
        packFactor: Number(r.uomFactor) || 1,
        ratePerPiece: Number(r.unitRate) / (Number(r.uomFactor) || 1),
      })),
    })
  }
)

/**
 * The indent lines still waiting to be ordered.
 *
 * The mill's old ERP opens this as a modal off the purchase order form —
 * "Select Items From Indent Items" — and the buyer ticks what they are about
 * to place, rather than typing item codes somebody in production already
 * typed. Three things come out of that, and all three are the point:
 *
 *   - Nothing is ordered twice. What has already been ordered against a
 *     request is subtracted here, so the figure offered is what is left.
 *   - Nothing is forgotten. A request that has not been ordered stays on this
 *     list until it has.
 *   - Every purchase has a reason. The line carries the requisition, and the
 *     requisition carries the job.
 *
 * Ordered quantity is summed off the order lines rather than kept as a
 * counter. A counter and the orders it counts disagree the first time an order
 * is cancelled, and then the buyer is told to order what they already ordered.
 * Cancelled orders are excluded for the same reason: an order that was called
 * off has bought nothing.
 *
 * Only approved requisitions. An indent nobody has signed off is a wish, and
 * committing the mill's money to a wish is how the buyer ends up holding
 * something nobody will own.
 */
router.get('/indent-items', requirePermission(MODULE, 'view'), async (req, res) => {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

  const mrNumber = text(req.query.mrNumber)
  const itemId = text(req.query.itemId)
  const moId = text(req.query.moId)
  // Off by default: somebody who has just ordered part of a request usually
  // wants to see what is left, not the rows that are done.
  const includeDone = req.query.includeDone === 'true'

  const lines = await prisma.materialRequisitionLine.findMany({
    where: {
      fulfilment: 'PURCHASE',
      // Only approved materials are bought (29 Dec 2026: a status on each material).
      approval: 'APPROVED',
      ...(itemId ? { itemId } : {}),
      mr: {
        status: 'APPROVED',
        // A cancelled or closed requisition is no longer asking for anything.
        closedAt: null,
        ...(mrNumber ? { mrNumber: { contains: mrNumber, mode: 'insensitive' } } : {}),
        ...(moId ? { moId } : {}),
      },
    },
    include: {
      item: {
        select: {
          id: true,
          code: true,
          name: true,
          hsnCode: true,
          // The rate the form should offer for this item, so a line lifted off
          // an indent arrives taxed rather than at zero.
          taxRate: { select: { id: true, rate: true } },
          // Which design and colour the indent asks for.
          ...ITEM_SHADE,
          uom: { select: { symbol: true } },
        },
      },
      warehouse: { select: { id: true, name: true } },
      mr: {
        select: {
          id: true,
          mrNumber: true,
          requestDate: true,
          requiredDate: true,
          notes: true,
          department: { select: { id: true, name: true } },
          // The order behind the request, so the buyer sees whose garments it is for.
          so: { select: { soNumber: true, customer: { select: { name: true } } } },
          mo: { select: { id: true, moNumber: true, so: { select: { soNumber: true, customer: { select: { name: true } } } } } },
        },
      },
      poLines: {
        where: { po: { status: { not: 'CANCELLED' }, deletedAt: null } },
        select: { qty: true },
      },
      /*
       * What is already out with a supplier as a question.
       *
       * Counted so the buyer can see it, and subtracted from nothing. An
       * enquiry is not a purchase: if it reduced what the request still needs,
       * a request that had only been asked about would read as bought, and the
       * line would drop off this very list before anybody had agreed to supply
       * it. What it prevents is the opposite mistake — enquiring twice about
       * the same request because the first enquiry left no mark here.
       *
       * Closed enquiries are left out. A dropped enquiry is not out with
       * anybody, and showing it would stop the buyer raising a new one.
       */
      enquiryLines: {
        where: { enquiry: { status: { notIn: ['CLOSED'] }, deletedAt: null } },
        select: { qty: true },
      },
    },
    orderBy: [{ mr: { requestDate: 'asc' } }, { id: 'asc' }],
  })

  const rows = lines
    .map((l) => {
      // What the store decided to buy for this line; where it was only marked
      // "buy", what is still owed after anything handed over from the rack.
      const requested =
        l.purchaseQty !== null ? Number(l.purchaseQty) : Math.max(0, Number(l.requestedQty) - Number(l.issuedQty))
      const ordered = round3(l.poLines.reduce((t, p) => t + Number(p.qty), 0))
      const enquired = round3(l.enquiryLines.reduce((t, e) => t + Number(e.qty), 0))
      const so = l.mr.so ?? l.mr.mo?.so ?? null
      return {
        mrLineId: l.id,
        mrId: l.mr.id,
        mrNumber: l.mr.mrNumber,
        requestDate: l.mr.requestDate,
        requiredDate: l.mr.requiredDate,
        department: l.mr.department,
        // Named the way the old screen names them, so the two read the same to
        // somebody moving across. The sales order is the requisition's own, or
        // else its MO's.
        moNumber: l.mr.mo?.moNumber ?? null,
        soNumber: so?.soNumber ?? null,
        customerName: so?.customer.name ?? null,
        styleNo: l.styleNo ?? null,
        remark: l.purpose ?? l.mr.notes ?? null,
        item: l.item,
        warehouse: l.warehouse,
        indentQty: requested,
        orderedQty: ordered,
        /*
         * Out for enquiry. Shown beside the pending figure, never inside it —
         * `pendingQty` is what is still to be ORDERED, and it is what decides
         * whether this row stays on the list.
         */
        enquiredQty: enquired,
        pendingQty: round3(Math.max(0, requested - ordered)),
      }
    })
    .filter((r) => includeDone || r.pendingQty > 0)

  // The GST each item's HSN code carries, in the same `item.taxRate` the
  // order form fills the rate from — so a line lifted off an indent arrives
  // at the HSN master's rate like one picked by hand.
  const items = await withHsnRates(prisma, rows.map((r) => r.item as unknown as Record<string, unknown>))
  res.json({ success: true, data: rows.map((r, i) => ({ ...r, item: items[i] })) })
})

/**
 * What samples still need bought, for "Select from sample needs" on the order
 * form: each released round's bought material, with what is already on order
 * and received, summed off the order lines (never kept as a counter). The
 * same list Sampling raises its orders from, and the sample stores the goods
 * are delivered to. Empty, not an error, where sampling is not switched on.
 */
router.get('/sample-needs', requirePermission(MODULE, 'view'), async (req, res) => {
  if (!samplingEnabled()) return res.json({ success: true, data: { needs: [], sampleStores: [] } })
  const q = z
    .object({
      requestId: z.string().trim().max(100).optional(),
      q: z.string().trim().max(100).default(''),
      includeDone: z.enum(['true', 'false']).optional(),
    })
    .parse(req.query)
  const [needs, sampleStores] = await Promise.all([
    sampleNeeds(prisma, { requestId: q.requestId, q: q.q, includeDone: q.includeDone === 'true' }),
    activeSampleStores(prisma),
  ])
  const items = await withHsnRates(prisma, needs.map((n) => n.item as unknown as Record<string, unknown>))
  res.json({
    success: true,
    data: { needs: needs.map((n, i) => ({ ...n, item: items[i] })), sampleStores },
  })
})

router.get('/orders', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))

  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const q = text(req.query.q)
  const itemId = text(req.query.itemId)
  const from = text(req.query.from)
  const to = text(req.query.to)

  // Binned orders are not in any list. The recycle bin has a route of its
  // own, so no screen can show them by forgetting to pass something.
  const where: Prisma.PurchaseOrderWhereInput = { deletedAt: null }
  /*
   * Goods orders unless asked otherwise. Every goods screen — the order list,
   * the receiving queue, the bill's order filter — reads this route, and a
   * service order turning up in the receiving queue would invite somebody to
   * receive labour at the gate. `service=true` is the service order list.
   */
  if (req.query.service === 'true') where.isService = true
  else if (req.query.service !== 'all') where.isService = false
  if (typeof req.query.status === 'string' && req.query.status) {
    where.status = req.query.status as Prisma.PurchaseOrderWhereInput['status']
  }
  if (typeof req.query.supplierId === 'string' && req.query.supplierId) {
    where.supplierId = req.query.supplierId
  }
  // `some`, not `every`: a ten-line order with thread on it somewhere is
  // still an order with thread on it.
  if (itemId) where.lines = { some: { itemId } }

  /*
   * A day range, inclusive at both ends.
   *
   * `to` is pushed to the end of its day. An order raised at four in the
   * afternoon on the 19th belongs to the 19th, and a range ending on the
   * 19th that left it out would be a filter quietly losing the day asked for.
   */
  if (from || to) {
    const range: Prisma.DateTimeFilter = {}
    if (from) range.gte = istDayStart(from)
    if (to) range.lte = istDayEnd(to)
    where.poDate = range
  }
  if (q) {
    where.OR = [
      { poNumber: { contains: q, mode: 'insensitive' } },
      { supplier: { name: { contains: q, mode: 'insensitive' } } },
    ]
  }

  const picker = req.query.view === 'picker'
  const [rows, total, live, cancelled] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where,
      include: picker ? poPickerInclude : poInclude,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.purchaseOrder.count({ where }),
    /*
     * The totals line under the list (owner, 11 Dec 2026, the ledger grid):
     * every order the search and filters match, not only the page shown, a
     * cancelled order left out of the value. The picker draws no list.
     */
    picker ? null : prisma.purchaseOrder.aggregate({ where: { AND: [where, { status: { not: 'CANCELLED' } }] }, _sum: { totalAmount: true } }),
    picker ? 0 : prisma.purchaseOrder.count({ where: { AND: [where, { status: 'CANCELLED' }] } }),
  ])

  /*
   * The picker never reads a line, so it has nothing to enrich. Everywhere
   * else — the order list itself, and the "waiting for goods" queue the
   * receiving screen builds from this same route — a line's rejected
   * quantity is worked out here rather than left for the caller to guess:
   * it lives on the receipts, not on the order.
   */
  let data: unknown = rows
  if (!picker) {
    const withLines = rows as unknown as Array<{
      id: string
      lines: Array<Record<string, unknown> & { id: string }>
    }>
    const rejected = await rejectedByPoLine(
      prisma,
      withLines.flatMap((po) => po.lines.map((l) => l.id))
    )
    // Whether it has ever been with the supplier, so the list offers Delete
    // only for a draft never sent — counting drafts sent before `sentAt` was kept.
    const history = await sentInHistory(prisma, rows.filter((r) => neverSent(r)).map((r) => r.id))
    data = withLines.map((po, i) => ({
      ...po,
      wasSent: !neverSent(rows[i]) || history.has(po.id),
      lines: po.lines.map((l) => ({ ...l, rejectedQty: rejected.get(l.id) ?? 0 })),
    }))
  }

  res.json({
    success: true,
    data,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    ...(live ? { summary: { orders: total, cancelled, amount: Number(live._sum.totalAmount ?? 0) } } : {}),
  })
})

router.get('/orders/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const po = await prisma.purchaseOrder.findUnique({
    where: { id: req.params.id },
    include: req.query.view === 'receiving' ? poReceivingInclude : poInclude,
  })
  if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
  if (req.query.view !== 'receiving') {
    res.json({ success: true, data: po })
    return
  }
  // Receiving shows, on each line, what a shortage note still claims back on it.
  const withPacks = await withPackDefaults(po)
  const claims = await liveShortClaimsByPoLine(prisma, po.lines.map((l) => l.id))
  res.json({
    success: true,
    data: { ...withPacks, lines: withPacks.lines.map((l) => ({ ...l, shortClaims: claims.get(l.id) ?? [] })) },
  })
})

/**
 * An order being received, with what each line's stickers will be by the
 * item's rule — so the receipt form can ask how it came packed only for what
 * gets stickers, and say what happens if nobody says.
 */
async function withPackDefaults<T extends { lines: Array<{ itemId: string }> }>(po: T) {
  const packs = await packDefaults(po.lines.map((l) => l.itemId))
  return { ...po, lines: po.lines.map((l) => ({ ...l, pack: packs.get(l.itemId) ?? null })) }
}

/**
 * Goods receipt history for one order: its lines, receipts with lots, stores,
 * QC and bills, and who did what and when (owner, 9 Dec 2026). With `print`,
 * the letterhead too, for the printed sheet.
 */
router.get('/orders/:id/history', requirePermission(MODULE, 'view'), async (req, res) => {
  const history = await purchaseOrderHistory(prisma, req.params.id)
  const header = req.query.print ? await getPrintHeader('GRN') : undefined
  res.json({ success: true, data: header ? { ...history, header } : history })
})

/** Everything the printed sheet needs, in one call. */
router.get('/orders/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const po = await prisma.purchaseOrder.findUnique({
    where: { id: req.params.id },
    include: poInclude,
  })
  if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')

  const header = await getPrintHeader('PO')
  const taxMode = poTaxMode(po)

  /*
   * The GST by rate — goods and charges at each rate, and the tax on each —
   * for the "where does the GST come from" box on the sheet.
   *
   * Worked out by pricing the order again from what it stored, with the same
   * calculation that priced it. An order saved before charges carried their
   * own rate, or before the calculation was shared, can come out a paisa or a
   * rupee away from what it stored; then the box is left off (null) rather
   * than printing a breakdown that does not add up to the order's own total.
   */
  const repriced = priceDocument({
    lines: po.lines.map((l) => ({
      // In the pack the rate is for: 40 pcs bought in boxes of 20 is 2.
      qty: packQtyOf(l),
      rate: Number(l.unitRate),
      discountPct: Number(l.discount),
      gstRate: Number(l.gstRate),
    })),
    orderDiscount: Number(po.discountAmount),
    charges: po.charges.map((c) => ({
      key: c.chargeTypeId,
      amount: chargeSnapshot(c.taxSnapshot)?.inputAmount ?? Number(c.amount),
      config: chargeSnapshot(c.taxSnapshot) ?? undefined,
      gstRate: Number(c.gstRate),
    })),
    untaxedExtra: Number(po.otherCharges),
    split: taxMode,
  })
  const storedTax = round2(Number(po.cgst) + Number(po.sgst) + Number(po.igst))
  const reproduces =
    Math.abs(repriced.total - Number(po.totalAmount)) < 0.005 &&
    Math.abs(repriced.tax - storedTax) < 0.005
  const taxByRate: TaxByRate[] | null = reproduces ? repriced.byRate : null

  res.json({
    success: true,
    data: {
      ...header,
      order: po,
      totalInWords: amountInWords(Number(po.totalAmount)),
      // Which tax columns to print. A purchase from an unregistered supplier
      // carries no GST at all, and showing empty columns invites the question
      // of whether something was forgotten.
      taxMode,
      taxByRate,
    },
  })
})

/**
 * The order's charges not yet billed — what a bill raised from this order
 * starts with, so freight agreed on the order is not typed in twice or
 * forgotten.
 *
 * Each charge on the order less what live bills of this order already carry
 * for the same charge type. A cancelled bill claims nothing. Only what is
 * still to bill comes back, with the GST the order chose for it — mode, HSN
 * code and rate — so the bill does not have to be told it over again.
 */
router.get(
  '/orders/:id/unbilled-charges',
  requirePermission(MODULE, 'view'),
  async (req, res) => {
    const po = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        deletedAt: true,
        charges: {
          select: {
            id: true, taxSnapshot: true,
            chargeTypeId: true,
            amount: true,
            gstMode: true,
            hsnCodeId: true,
            gstRate: true,
            chargeType: { select: { name: true } },
            hsnCode: { select: { id: true, code: true, description: true } },
          },
        },
      },
    })
    if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')

    const billed = await prisma.purchaseInvoiceCharge.groupBy({
      by: ['chargeTypeId'],
      where: { bill: { poId: po.id, status: { not: 'CANCELLED' } } },
      _sum: { amount: true },
    })
    const billedByType = new Map(billed.map((b) => [b.chargeTypeId, Number(b._sum.amount ?? 0)]))

    const data = po.charges.flatMap(c => {
      const remaining = round2(Number(c.amount) - (billedByType.get(c.chargeTypeId) ?? 0))
      if (remaining <= 0) return []
      const snapshot = chargeSnapshot(c.taxSnapshot)
      const enteredTotal = snapshot?.parts?.reduce((sum, p) => sum + p.amount, 0) ?? Number(c.amount)
      const amount = snapshot?.amountMode === 'PERCENT' ? snapshot.inputAmount
        : Number(c.amount) > 0 ? round2(enteredTotal * remaining / Number(c.amount)) : remaining
      return [{ sourceChargeId: c.id, taxSnapshot: c.taxSnapshot, chargeTypeId: c.chargeTypeId,
        name: snapshot?.name ?? c.chargeType.name, amount, amountMode: snapshot?.amountMode ?? 'FIXED',
        remainingNet: remaining, gstMode: c.gstMode, hsnCodeId: c.hsnCodeId, hsnCode: c.hsnCode, gstRate: Number(c.gstRate) }]
    })

    res.json({ success: true, data })
  }
)

/**
 * A purchase order line raised from a requisition's shortage has to point at
 * a line that is still being bought for: approved, open, our own material
 * (a customer's is never bought), and no more than its buy quantity less what
 * other orders already carry. More than that is ordered on a line of its own,
 * not linked — so the requisition never reads as covered by stock nobody
 * asked for.
 */
export async function assertIndentLines(
  tx: Prisma.TransactionClient,
  lines: Array<{ mrLineId?: string | null; qty: number; itemId: string }>,
  exceptPoId?: string,
) {
  const linked = lines.filter((l) => l.mrLineId)
  if (!linked.length) return
  const ids = [...new Set(linked.map((l) => l.mrLineId!))]
  const mrLines = await tx.materialRequisitionLine.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      itemId: true,
      requestedQty: true,
      purchaseQty: true,
      ownership: true,
      item: { select: { name: true, ...ITEM_SHADE } },
      approval: true,
      mr: { select: { mrNumber: true, status: true, closedAt: true } },
      poLines: { where: { po: { status: { not: 'CANCELLED' }, deletedAt: null, ...(exceptPoId ? { id: { not: exceptPoId } } : {}) } }, select: { qty: true } },
    },
  })
  for (const id of ids) {
    const m = mrLines.find((x) => x.id === id)
    if (!m) throw new AppError('One of the requisition lines this order buys for no longer exists. Pick it again from the indents.', 400, 'BAD_INDENT')
    const asked = linked.filter((l) => l.mrLineId === id)
    if (asked.some((l) => l.itemId !== m.itemId)) throw new AppError(`${m.mr.mrNumber} asks for ${itemInWords(m.item)}, not the item on this line.`, 400, 'BAD_INDENT')
    if (m.mr.status !== 'APPROVED' || m.approval !== 'APPROVED' || m.mr.closedAt) {
      throw new AppError(`${m.mr.mrNumber} is ${m.mr.closedAt ? 'closed' : 'not approved'}, so nothing is bought against it.`, 400, 'INDENT_NOT_OPEN')
    }
    if (m.ownership === 'CUSTOMER_OWNED') throw new AppError(`${itemInWords(m.item)} on ${m.mr.mrNumber} is the customer's material; it is never bought.`, 400, 'CUSTOMER_MATERIAL')
    const toBuy = Number(m.purchaseQty ?? m.requestedQty)
    const ordered = m.poLines.reduce((s, l) => s + Number(l.qty), 0)
    // Ordering more than the indent asked is allowed — a full roll, the
    // supplier's minimum — as the Indent Items window says: the indent only
    // counts what it asked for. An indent already ordered in full has nothing
    // left to buy against it; more goes on a line of its own.
    if (toBuy - ordered <= 1e-9) {
      throw new AppError(
        `${itemInWords(m.item)}: everything ${m.mr.mrNumber} asked to buy is already on order. Order more on a line of its own, not against the indent.`,
        400,
        'INDENT_ORDERED',
      )
    }
  }
}

/**
 * Which tax rows an order shows: CGST + SGST, IGST, or none at all.
 *
 * The amounts saved on the order come first, because they are what was
 * charged. With no tax on it, the states decide. Reading the amounts alone
 * called an order "supplier not registered" whenever every line was at 0%,
 * even from a registered supplier, and that is printed on paper the supplier
 * keeps.
 */
function poTaxMode(po: {
  cgst: Prisma.Decimal
  igst: Prisma.Decimal
  placeOfSupplyCode: string | null
  supplier: { gstin: string | null; stateCode: string | null }
}): 'IGST' | 'CGST_SGST' | 'NONE' {
  if (Number(po.igst) > 0) return 'IGST'
  if (Number(po.cgst) > 0) return 'CGST_SGST'
  if (!po.supplier.gstin) return 'NONE'
  const theirState = po.supplier.stateCode || po.supplier.gstin.slice(0, 2)
  return !po.placeOfSupplyCode || theirState === po.placeOfSupplyCode ? 'CGST_SGST' : 'IGST'
}

/**
 * The goods can't be wanted before the order is placed (25 Nov 2026). Compared
 * as calendar days, so an order dated today may be wanted today.
 */
function assertDeliveryNotBefore(deliveryDate: Date | null | undefined, poDate: Date) {
  if (deliveryDate && deliveryDate.toISOString().slice(0, 10) < poDate.toISOString().slice(0, 10))
    throw new AppError("Delivery can't be before the order date.", 400, 'DELIVERY_BEFORE_ORDER')
}

router.post('/orders', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createSchema.parse(req.body)
  assertDeliveryNotBefore(data.deliveryDate, data.poDate ?? new Date())
  // Each line's pack (2 boxes of 20), its size from the item's list; never 2.5 boxes ordered.
  const packed = await packLines(prisma, data.lines, ['qty'], 'Order')

  /*
   * The enquiry this order is being raised from, if any.
   *
   * Three things are checked, and each of them is a way the link could be a
   * lie rather than a reference:
   *
   *   - it exists and is not in the bin, or the order points at nothing;
   *   - it belongs to this supplier, or one supplier's order would be quoting
   *     a price another supplier gave;
   *   - it is not closed, because a closed enquiry is a decision not to buy
   *     and an order against one is somebody working from a stale screen.
   *
   * An expired PI is deliberately NOT refused. The validity is the supplier's
   * own statement about how long he will hold the rate, not a rule of ours, and
   * he frequently honours it anyway — so the order carries a warning on screen
   * and goes through. Refusing it would leave the buyer retyping the whole
   * order by hand to place something the supplier has already agreed to.
   */
  const quote = data.enquiryQuoteId
    ? await prisma.purchaseEnquiryQuote.findUnique({
        where: { id: data.enquiryQuoteId },
        select: {
          id: true,
          supplierId: true,
          piNumber: true,
          piDate: true,
          supplier: { select: { name: true } },
          enquiry: {
            select: {
              id: true,
              enquiryNumber: true,
              status: true,
              deletedAt: true,
              lines: { select: { id: true } },
            },
          },
        },
      })
    : null

  const enquiry = quote?.enquiry ?? null

  if (data.enquiryQuoteId) {
    if (!quote || !enquiry || enquiry.deletedAt) {
      throw new AppError('That enquiry no longer exists', 400, 'BAD_ENQUIRY')
    }
    if (quote.supplierId !== data.supplierId) {
      throw new AppError(
        `That quote on ${enquiry.enquiryNumber} is ${quote.supplier.name}'s. An order can only be ` +
          `raised from the quote belonging to the supplier it is being placed with.`,
        400,
        'ENQUIRY_WRONG_SUPPLIER'
      )
    }
    if (data.enquiryId && data.enquiryId !== enquiry.id) {
      throw new AppError('That quote belongs to a different enquiry', 400, 'ENQUIRY_QUOTE_MISMATCH')
    }
    if (enquiry.status === 'CLOSED') {
      throw new AppError(
        `${enquiry.enquiryNumber} is closed. Reopen it before ordering against it.`,
        409,
        'ENQUIRY_CLOSED'
      )
    }

    const mine = new Set(enquiry.lines.map((l) => l.id))
    for (const l of data.lines) {
      if (l.enquiryLineId && !mine.has(l.enquiryLineId)) {
        throw new AppError(
          `One of those lines points at an enquiry line that is not on ${enquiry.enquiryNumber}`,
          400,
          'ENQUIRY_WRONG_LINE'
        )
      }
    }
  } else if (data.enquiryId) {
    throw new AppError(
      "An order raised from an enquiry has to say which supplier's quote it is built on",
      400,
      'ENQUIRY_WITHOUT_QUOTE'
    )
  } else if (data.lines.some((l) => l.enquiryLineId)) {
    throw new AppError(
      'A line cannot come off an enquiry unless the order says which enquiry',
      400,
      'ENQUIRY_LINE_WITHOUT_ENQUIRY'
    )
  }

  const po = await prisma.$transaction(async (tx) => {
    // A back-dated order belongs to its own financial year's series. Purchase
    // and service orders share it, and a new one takes its lowest free number
    // — a deleted draft's, when there is one (lib/numberSeries).
    const poNumber = await nextPurchaseOrderNumber(tx, data.poDate ?? new Date())

    // Where the goods land is kept on the order for the delivery address. It
    // does not change the tax — see `purchaseTaxContext`.
    const destination = data.deliveryCustomerId
      ? await customerDeliveryState(tx, data.deliveryCustomerId)
      : null

    const tax = await purchaseTaxContext(tx, data.supplierId)

    // HSN is copied onto the line now, so an order already sent to a supplier
    // does not change if the item master is corrected next week.
    const items = await tx.item.findMany({
      where: { id: { in: data.lines.map((l) => l.itemId) } },
      select: { id: true, hsnCode: true },
    })
    const hsnById = new Map(items.map((i) => [i.id, i.hsnCode]))
    if (items.length !== new Set(data.lines.map((l) => l.itemId)).size) {
      throw new AppError('One of those items no longer exists', 400, 'INVALID_ITEM')
    }
    await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))

    await assertIndentLines(tx, data.lines)
    const sampleReasons = await assertSampleLines(tx, data.lines, {
      isService: data.isService ?? false,
      toCustomer: Boolean(data.deliveryCustomerId),
    })

    // The in-house brand the purchase is for: a reference on the order only.
    const brand = await assertInHouseBrand(tx, data.brandId)
    // And the customer's brand it is for, if any: a reference too, never in the number.
    const outside = data.outsideBrandId ? await outsideBrand(tx, data.outsideBrandId) : null

    const charges = await resolveCharges(tx, data.charges ?? [], { canOverride: userCan(req.user, 'masters', 'edit') })

    const priced = priceOrder(
      data.lines,
      orderDiscountOf(data.poType ?? 'ITEM_LEVEL', data.discountAmount ?? 0),
      purchaseSplit(tax),
      charges,
      data.otherCharges ?? 0
    )

    return tx.purchaseOrder.create({
      data: {
        poNumber,
        supplierId: data.supplierId,
        poType: data.poType ?? 'ITEM_LEVEL',
        isService: data.isService ?? false,
        poDate: data.poDate ?? new Date(),
        deliveryDate: data.deliveryDate ?? undefined,
        deliveryWarehouseId: data.deliveryWarehouseId || null,
        deliveryCustomerId: data.deliveryCustomerId || null,
        deliveryAddress: destination?.address ?? null,
        supplierAddress: await supplierBillingAddress(tx, data.supplierId, data.supplierAddressId),
        enquiryId: enquiry?.id ?? null,
        enquiryQuoteId: quote?.id ?? null,
        /*
         * The supplier's own PI number wins over anything typed.
         *
         * This is the field printed on the order he receives, and quoting his
         * reference back to him is the whole point of the enquiry step. What
         * was typed is only used when there is no enquiry behind the order —
         * answering a quote that never became one on this system.
         */
        enquiryNo: quote?.piNumber ?? data.enquiryNo ?? null,
        enquiryDate: quote?.piDate ?? data.enquiryDate ?? null,
        reference: data.reference ?? null,
        kindAttention:
          data.kindAttention !== undefined
            ? data.kindAttention || null
            : ((await tx.supplier.findUnique({ where: { id: data.supplierId }, select: { contactPerson: true } }))
                ?.contactPerson ?? null),
        orderedBy: data.orderedBy || null,
        remark: data.remark ?? null,
        placeOfSupplyCode: tax.placeOfSupply,
        subtotal: priced.subtotal,
        discountAmount: priced.discount,
        taxableAmount: priced.taxable,
        cgst: priced.cgst,
        sgst: priced.sgst,
        igst: priced.igst,
        roundOff: priced.roundOff,
        otherCharges: priced.otherCharges,
        totalAmount: priced.total,
        notes: data.notes ?? null,
        terms: data.terms ?? null,
        brandId: brand?.id ?? null,
        outsideBrandId: outside?.id ?? null,
        createdById: req.user!.id,
        charges: { create: priced.chargeRows },
        lines: {
          create: data.lines.map((l, i) => ({
            itemId: l.itemId,
            description: l.description ?? null,
            lineNote: l.lineNote?.trim() || null,
            styleNo: l.styleNo?.trim() || null,
            styleId: l.styleId || null,
            mrLineId: l.mrLineId || null,
            enquiryLineId: l.enquiryLineId || null,
            sampleMaterialId: l.sampleMaterialId || null,
            sampleOverReason: l.sampleMaterialId ? (sampleReasons.get(l.sampleMaterialId) ?? null) : null,
            hsnCode: hsnById.get(l.itemId) ?? null,
            // Stored in the item's own unit; the pack and its size kept beside it.
            qty: toStock(l.qty, packed[i].pack),
            uomId: packed[i].pack.uomId,
            uomFactor: packed[i].pack.factor,
            unitRate: l.unitRate,
            discount: pct6(l.discount),
            gstRate: tax.supplierIsUnregistered ? 0 : (l.gstRate ?? 0),
            amount: round2(priced.lineTotals[i]),
            pendingQty: toStock(l.qty, packed[i].pack),
            sortOrder: i,
          })),
        },
      },
      include: poInclude,
    })
  })

  // The enquiry's status is derived, so it has to be recomputed now that an
  // order stands on it. Outside the transaction above deliberately: the order
  // is the document that matters, and a failure to relabel the enquiry must not
  // roll back an order that saved correctly.
  if (enquiry) await syncEnquiryStatus(prisma, enquiry.id)

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'PurchaseOrder',
    entityId: po.id,
    after: po,
  })

  /*
   * The supplier's PI scan, carried onto the order raised from it.
   *
   * After the order rather than inside its transaction, for the same reason as
   * files chosen on the form: the order is the document that matters, and a
   * storage hiccup must not throw it away. Whatever did not copy is named in
   * the reply so the form can say so.
   */
  const fileFailures: Array<{ name: string; why: string }> = []
  if (quote && data.quoteAttachmentIds?.length) {
    const files = await prisma.purchaseEnquiryAttachment.findMany({
      where: { id: { in: data.quoteAttachmentIds }, quoteId: quote.id },
      orderBy: { createdAt: 'asc' },
      take: MAX_FILES_PER_DOCUMENT,
    })
    for (const f of files) {
      try {
        const path = storagePathFor('purchase-orders', po.id, f.fileName)
        await copyObject(f.storagePath, path)
        await prisma.purchaseOrderAttachment.create({
          data: {
            poId: po.id,
            fileName: f.fileName,
            storagePath: path,
            mimeType: f.mimeType,
            sizeBytes: f.sizeBytes,
            uploadedById: req.user!.id,
          },
        })
      } catch (err) {
        fileFailures.push({
          name: f.fileName,
          why: err instanceof Error ? err.message : 'no reason given',
        })
      }
    }
  }

  res.status(201).json({ success: true, data: po, fileFailures })
})

router.patch('/orders/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = updateSchema.parse(req.body)
  const packed = data.lines ? await packLines(prisma, data.lines, ['qty'], 'Order') : null

  const before = await prisma.purchaseOrder.findUnique({
    where: { id: req.params.id },
    include: poInclude,
  })
  if (!before || before.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
  if (data.deliveryDate !== undefined || data.poDate !== undefined)
    assertDeliveryNotBefore(
      data.deliveryDate === undefined ? before.deliveryDate : data.deliveryDate,
      data.poDate ?? before.poDate
    )

  // A draft is our own paper, and an order that has only been sent is paper on
  // the supplier's desk — both can still be corrected, and the buyer is told
  // to send the new copy afterwards. What cannot be corrected is an order
  // something has already arrived against.
  //
  // That is not caution, it is the schema: this edit replaces the lines
  // wholesale, and `grn_lines.poLineId` is ON DELETE SET NULL. Every receipt
  // line pointing at a replaced order line would be cut loose without a word,
  // and ordered-versus-received is summed through exactly that column.
  if (before.status !== 'DRAFT' && before.status !== 'SENT') {
    throw new AppError(
      `This order is ${before.status.toLowerCase().replace('_', ' ')} and can no longer be edited. Raise a new one.`,
      400,
      'PO_NOT_EDITABLE'
    )
  }

  // Belt and braces for the case the status alone misses: a receipt that was
  // cancelled puts the order back to SENT while its lines still point here.
  const arrived = await prisma.gRNLine.count({ where: { poLine: { poId: before.id } } })
  if (arrived > 0) {
    throw new AppError(
      'Goods have been booked against this order, so its lines can no longer be changed. Correct the receipt instead, or raise a fresh order for the difference.',
      400,
      'PO_HAS_RECEIPTS'
    )
  }

  // The same for a service order, whose bills point at its lines the way a
  // receipt does: a bill cancelled since leaves the order open, not editable.
  const billedLines = await prisma.purchaseInvoiceLine.count({
    where: { poLine: { poId: before.id }, bill: { status: { not: 'CANCELLED' } } },
  })
  if (billedLines > 0) {
    throw new AppError(
      'Bills have been booked against this order, so its lines can no longer be changed. Cancel the bill first, or raise a fresh order for the difference.',
      400,
      'PO_HAS_BILLS'
    )
  }

  // The header fields are written by both paths below — with new lines and
  // without. Kept in one place so a field added to one cannot be forgotten in
  // the other, which is how an edit ends up saving on some screens only.
  const headerPatch = {
    ...(data.poType !== undefined ? { poType: data.poType } : {}),
    ...(data.poDate ? { poDate: data.poDate } : {}),
    ...(data.deliveryDate !== undefined ? { deliveryDate: data.deliveryDate ?? null } : {}),
    ...(data.deliveryWarehouseId !== undefined
      ? { deliveryWarehouseId: data.deliveryWarehouseId || null }
      : {}),
    ...(data.deliveryCustomerId !== undefined
      ? { deliveryCustomerId: data.deliveryCustomerId || null }
      : {}),
    ...(data.enquiryNo !== undefined ? { enquiryNo: data.enquiryNo ?? null } : {}),
    ...(data.enquiryDate !== undefined ? { enquiryDate: data.enquiryDate ?? null } : {}),
    ...(data.reference !== undefined ? { reference: data.reference ?? null } : {}),
    ...(data.kindAttention !== undefined ? { kindAttention: data.kindAttention || null } : {}),
    ...(data.orderedBy !== undefined ? { orderedBy: data.orderedBy || null } : {}),
    ...(data.remark !== undefined ? { remark: data.remark ?? null } : {}),
    ...(data.notes !== undefined ? { notes: data.notes ?? null } : {}),
    ...(data.terms !== undefined ? { terms: data.terms ?? null } : {}),
    ...(data.brandId !== undefined ? { brandId: data.brandId || null } : {}),
    ...(data.outsideBrandId !== undefined ? { outsideBrandId: data.outsideBrandId || null } : {}),
  }

  // Sent to a customer by a header-only edit: a sample's material still has to come here.
  if (!data.lines && data.deliveryCustomerId && before.lines.some((l) => l.sampleMaterialId)) {
    throw new AppError(
      'Lines of this order are bought for a sample, which has to come to our sample store, not straight to a customer.',
      400,
      'SAMPLE_TO_CUSTOMER'
    )
  }

  const after = await prisma.$transaction(async (tx) => {
    if (data.brandId) await assertInHouseBrand(tx, data.brandId)
    // Checked only when changed, so an order whose outside brand was switched off since still saves.
    if (data.outsideBrandId && data.outsideBrandId !== before.outsideBrandId) await outsideBrand(tx, data.outsideBrandId)
    if (data.lines) {
      // The delivery address is resolved again rather than carried over from
      // when the order was first raised, as a customer may have been picked or
      // changed. It does not change the tax — see `purchaseTaxContext`.
      const customerId =
        data.deliveryCustomerId !== undefined ? data.deliveryCustomerId : before.deliveryCustomerId
      const destination = customerId ? await customerDeliveryState(tx, customerId) : null
      const tax = await purchaseTaxContext(tx, data.supplierId ?? before.supplierId)

      /*
       * Each line keeps the enquiry line it came off. The lines are rebuilt
       * wholesale below, and before this was carried through an edit dropped
       * the link — so the enquiry stopped counting what this order places
       * against it the first time anybody corrected a rate. Checked against the
       * order's own enquiry, as when it was raised, so an edit cannot point a
       * line at somebody else's enquiry.
       */
      const linkedEnquiryLines = [
        ...new Set(data.lines.map((l) => l.enquiryLineId).filter((id): id is string => Boolean(id))),
      ]
      if (linkedEnquiryLines.length) {
        if (!before.enquiryId) {
          throw new AppError(
            'A line cannot come off an enquiry unless the order says which enquiry',
            400,
            'ENQUIRY_LINE_WITHOUT_ENQUIRY'
          )
        }
        const found = await tx.purchaseEnquiryLine.count({
          where: { id: { in: linkedEnquiryLines }, enquiryId: before.enquiryId },
        })
        if (found !== linkedEnquiryLines.length) {
          throw new AppError(
            "One of those lines points at an enquiry line that is not on this order's enquiry",
            400,
            'ENQUIRY_WRONG_LINE'
          )
        }
      }
      const items = await tx.item.findMany({
        where: { id: { in: data.lines.map((l) => l.itemId) } },
        select: { id: true, hsnCode: true },
      })
      const hsnById = new Map(items.map((i) => [i.id, i.hsnCode]))

      /*
       * Charges are replaced wholesale, like the lines, and only when the edit
       * mentions them. An edit that sends no `charges` key leaves the ones the
       * order already carries alone rather than clearing them — the same rule
       * the header fields follow.
       */
      const charges = await resolveCharges(tx, data.charges ?? before.charges.map(c => ({
        chargeTypeId: c.chargeTypeId, sourceChargeId: c.id,
        amount: chargeSnapshot(c.taxSnapshot)?.inputAmount ?? Number(c.amount),
        amountMode: chargeSnapshot(c.taxSnapshot)?.amountMode ?? 'FIXED',
      })), { saved: before.charges, canOverride: userCan(req.user, 'masters', 'edit') })

      await assertIndentLines(tx, data.lines, before.id)
      await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))
      // Each line keeps the sample it buys for, checked again against what
      // the sample still needs from orders other than this one.
      const sampleReasons = await assertSampleLines(tx, data.lines, {
        isService: before.isService,
        toCustomer: Boolean(customerId),
        exceptPoId: before.id,
        alreadyLinked: new Map(
          before.lines
            .filter((l): l is typeof l & { sampleMaterialId: string } => Boolean(l.sampleMaterialId))
            .map((l) => [l.sampleMaterialId, Number(l.qty)]),
        ),
      })

      const priced = priceOrder(
        data.lines,
        orderDiscountOf(
          data.poType ?? before.poType,
          data.discountAmount ?? Number(before.discountAmount)
        ),
        purchaseSplit(tax),
        charges,
        data.otherCharges ?? Number(before.otherCharges)
      )

      await tx.purchaseOrderCharge.deleteMany({ where: { poId: before.id } })
      if (priced.chargeRows.length) {
        await tx.purchaseOrderCharge.createMany({
          data: priced.chargeRows.map((c) => ({ poId: before.id, ...c })),
        })
      }

      await tx.purchaseOrderLine.deleteMany({ where: { poId: before.id } })
      await tx.purchaseOrderLine.createMany({
        data: data.lines.map((l, i) => ({
          poId: before.id,
          itemId: l.itemId,
          description: l.description ?? null,
          lineNote: l.lineNote?.trim() || null,
          styleNo: l.styleNo?.trim() || null,
          styleId: l.styleId || null,
          mrLineId: l.mrLineId || null,
          enquiryLineId: l.enquiryLineId || null,
          sampleMaterialId: l.sampleMaterialId || null,
          sampleOverReason: l.sampleMaterialId ? (sampleReasons.get(l.sampleMaterialId) ?? null) : null,
          hsnCode: hsnById.get(l.itemId) ?? null,
          qty: toStock(l.qty, packed![i].pack),
          uomId: packed![i].pack.uomId,
          uomFactor: packed![i].pack.factor,
          unitRate: l.unitRate,
          discount: pct6(l.discount),
          gstRate: tax.supplierIsUnregistered ? 0 : (l.gstRate ?? 0),
          amount: round2(priced.lineTotals[i]),
          pendingQty: toStock(l.qty, packed![i].pack),
          sortOrder: i,
        })),
      })

      return tx.purchaseOrder.update({
        where: { id: before.id },
        data: {
          ...headerPatch,
          ...(data.supplierId ? { supplierId: data.supplierId } : {}),
          placeOfSupplyCode: tax.placeOfSupply,
          deliveryAddress: destination?.address ?? null,
          supplierAddress: await supplierBillingAddress(
            tx,
            before.supplierId,
            data.supplierAddressId
          ),
          subtotal: priced.subtotal,
          discountAmount: priced.discount,
          taxableAmount: priced.taxable,
          cgst: priced.cgst,
          sgst: priced.sgst,
          igst: priced.igst,
          roundOff: priced.roundOff,
          otherCharges: priced.otherCharges,
          totalAmount: priced.total,
        },
        include: poInclude,
      })
    }

    return tx.purchaseOrder.update({
      where: { id: before.id },
      data: headerPatch,
      include: poInclude,
    })
  })

  // The quantities placed against the enquiry may have moved with the lines,
  // and its status is derived from them. Outside the transaction for the same
  // reason as on a new order: a failure to relabel the enquiry must not roll
  // back an edit that saved correctly.
  if (data.lines && after.enquiryId) await syncEnquiryStatus(prisma, after.enquiryId)

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'PurchaseOrder',
    entityId: after.id,
    before,
    after,
  })

  res.json({ success: true, data: after })
})

/** Marks the order as sent to the supplier. From here it can no longer be edited. */
router.patch(
  '/orders/:id/send',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const before = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id } })
    if (!before || before.deletedAt)
      throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
    if (before.status !== 'DRAFT') {
      throw new AppError('Only a draft order can be sent', 400, 'PO_NOT_DRAFT')
    }

    const after = await prisma.purchaseOrder.update({
      where: { id: before.id },
      // The first send is kept: put back to Draft later, it has still been sent.
      data: { status: 'SENT', sentAt: before.sentAt ?? new Date() },
      include: poInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PurchaseOrder',
      entityId: after.id,
      before,
      after,
    })

    res.json({ success: true, data: after, message: `${after.poNumber} marked as sent.` })
  }
)

router.patch(
  '/orders/:id/cancel',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const reason = z.object({ reason: z.string().max(300).optional() }).parse(req.body ?? {})

    const before = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id } })
    if (!before || before.deletedAt)
      throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
    if (before.status === 'COMPLETED') {
      throw new AppError('A completed order cannot be cancelled', 400, 'PO_COMPLETED')
    }

    const after = await prisma.purchaseOrder.update({
      where: { id: before.id },
      data: {
        status: 'CANCELLED',
        notes: reason.reason
          ? `${before.notes ? before.notes + '\n' : ''}Cancelled: ${reason.reason}`
          : before.notes,
      },
      include: poInclude,
    })

    /*
     * A cancelled order releases its enquiry.
     *
     * This is the case the derived status exists for: the quantity this order
     * claimed goes straight back to being quoted but unplaced, and an enquiry
     * with nothing else on it drops from ORDERED back to QUOTED — so the buyer
     * can raise a corrected order from the same PI instead of starting again.
     */
    if (before.enquiryId) await syncEnquiryStatus(prisma, before.enquiryId)

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PurchaseOrder',
      entityId: after.id,
      before,
      after,
    })

    res.json({ success: true, data: after, message: `${after.poNumber} cancelled.` })
  }
)

const shortCloseSchema = z.object({
  // Required, any length (owner, 9 Dec 2026).
  reason: z.string().trim().min(1, 'Write the reason for closing').max(500),
})

/** Closing short, closing what remains, and reopening are for four roles only (see CLOSE_SHORT_ROLES). */
function assertMayCloseShort(req: AuthRequest) {
  if (!mayCloseShort(req.user)) {
    throw new AppError('Only Super Admin, Admin, MD or Store Manager can close a line short.', 403, 'CLOSE_SHORT_ROLE')
  }
}

/**
 * Tells one line of an order that the rest of it is not coming.
 *
 * Nothing forces a supplier to make up a shortfall, and an order sitting
 * "Partially Received" forever because 40kg of a 2,000kg line never turned up
 * is a pending-order report that never clears and a buyer who has to
 * remember, months later, that this one is actually done. Closing the line
 * says so on purpose: `pendingQty` drops to 0, `receivedQty` is untouched —
 * the shortfall is recorded as never received, not quietly counted as if it
 * were — and the order's own status is recomputed the same way a receipt
 * would recompute it, so a line closed last reaches COMPLETED exactly like a
 * line received last would.
 *
 * Refused once nothing is actually outstanding (there is nothing to close)
 * and once the line is closed already (say so, do not error). Reversible —
 * see the route below — because a supplier who turns up eight weeks late with
 * the balance should not have to go through a new order to deliver it.
 */
router.patch(
  '/orders/:id/lines/:lineId/short-close',
  requirePermission(MODULE, 'view'),
  async (req: AuthRequest, res) => {
    assertMayCloseShort(req)
    const { reason } = shortCloseSchema.parse(req.body)

    // Whether this is a genuine shortfall or an outright cancellation reads
    // off what had already arrived before this line was closed — not a
    // second field to keep in step with the first, but the same fact the
    // reader already sees as "Received" on the line above.
    let neverReceived = false

    const after = await prisma.$transaction(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({
        where: { id: req.params.id },
        include: { lines: true },
      })
      if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
      if (po.status !== 'SENT' && po.status !== 'PARTIALLY_RECEIVED') {
        throw new AppError(
          `${po.poNumber} is ${po.status.toLowerCase().replace('_', ' ')} — only a sent order with goods still due can be closed short.`,
          400,
          'PO_NOT_RECEIVABLE'
        )
      }

      const line = po.lines.find((l) => l.id === req.params.lineId)
      if (!line) throw new AppError('That line is not on this order', 404, 'NOT_FOUND')
      if (line.shortClosed) {
        throw new AppError('This line is already closed short.', 400, 'ALREADY_CLOSED')
      }
      if (Number(line.pendingQty) <= 0) {
        throw new AppError(
          'Everything on this line has already been received — there is nothing to close.',
          400,
          'NOTHING_PENDING'
        )
      }
      neverReceived = Number(line.receivedQty) <= 0

      await tx.purchaseOrderLine.update({
        where: { id: line.id },
        data: {
          shortClosed: true,
          shortCloseReason: reason,
          shortClosedAt: new Date(),
          shortClosedById: req.user!.id,
        },
      })

      return syncOrderFromReceipts(tx, po.id)
    })

    const full = await prisma.purchaseOrder.findUnique({
      where: { id: after.id },
      include: poInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PurchaseOrder',
      entityId: after.id,
      after: full,
    })

    res.json({
      success: true,
      data: full,
      message: neverReceived
        ? 'Line cancelled. Nothing was ever received against it, and it will not count as pending any more.'
        : 'Line closed short. It will not count as pending any more.',
    })
  }
)

/**
 * Undoes a short-close — the supplier turned up with the balance after all.
 *
 * A line a shortage debit note closed can be reopened too (the late goods have
 * to be received against something), but the note still claims those goods
 * back, so the answer says which note to cancel once they are in.
 */
router.patch(
  '/orders/:id/lines/:lineId/reopen',
  requirePermission(MODULE, 'view'),
  async (req: AuthRequest, res) => {
    assertMayCloseShort(req)
    let stillClaimed: string | null = null
    const after = await prisma.$transaction(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({
        where: { id: req.params.id },
        include: { lines: true },
      })
      if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')

      const line = po.lines.find((l) => l.id === req.params.lineId)
      if (!line) throw new AppError('That line is not on this order', 404, 'NOT_FOUND')
      if (!line.shortClosed) throw new AppError('This line is not closed short', 400, 'NOT_CLOSED')
      // A sample's line counts its whole quantity again: the sample must still need it.
      await assertSampleReopen(tx, line)

      if (line.shortCloseNoteId) {
        const note = await tx.purchaseNote.findUnique({
          where: { id: line.shortCloseNoteId },
          select: {
            noteNumber: true,
            status: true,
            lines: { where: { billLine: { grnLine: { poLineId: line.id } } }, select: { qty: true } },
          },
        })
        if (note && note.status !== 'CANCELLED') {
          const qty = round3(note.lines.reduce((s, l) => s + Number(l.qty), 0))
          stillClaimed = `${note.noteNumber} still claims ${qty} back. Once the goods are received, cancel that note.`
        }
      }

      await tx.purchaseOrderLine.update({
        where: { id: line.id },
        data: {
          shortClosed: false,
          shortCloseReason: null,
          shortClosedAt: null,
          shortClosedById: null,
          shortCloseNoteId: null,
          shortCloseGrnId: null,
        },
      })

      return syncOrderFromReceipts(tx, po.id)
    })

    const full = await prisma.purchaseOrder.findUnique({
      where: { id: after.id },
      include: poInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PurchaseOrder',
      entityId: after.id,
      after: full,
    })

    res.json({
      success: true,
      data: full,
      message: `Line reopened — it counts as pending again.${stillClaimed ? ` ${stillClaimed}` : ''}`,
    })
  }
)

/**
 * Closes what remains of a whole order in one go: every line that still has a
 * balance, with one reason. Lines already received in full or already closed
 * are left as they are. An order nothing has arrived on is cancelled instead.
 */
router.patch(
  '/orders/:id/short-close',
  requirePermission(MODULE, 'view'),
  async (req: AuthRequest, res) => {
    assertMayCloseShort(req)
    const { reason } = shortCloseSchema.parse(req.body)

    let closed = 0
    const after = await prisma.$transaction(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({ where: { id: req.params.id }, include: { lines: true } })
      if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
      if (po.status !== 'SENT' && po.status !== 'PARTIALLY_RECEIVED') {
        throw new AppError(
          `${po.poNumber} is ${po.status.toLowerCase().replace('_', ' ')} — only a sent order with goods still due can be closed short.`,
          400,
          'PO_NOT_RECEIVABLE'
        )
      }
      if (po.lines.every((l) => Number(l.receivedQty) <= 0)) {
        throw new AppError(`Nothing has arrived on ${po.poNumber} — cancel the order instead.`, 409, 'NOTHING_ARRIVED')
      }
      const open = po.lines.filter((l) => !l.shortClosed && Number(l.pendingQty) > 0)
      if (!open.length) {
        throw new AppError(`Nothing is still due on ${po.poNumber} — there is nothing to close.`, 400, 'NOTHING_PENDING')
      }
      await tx.purchaseOrderLine.updateMany({
        where: { id: { in: open.map((l) => l.id) } },
        data: { shortClosed: true, shortCloseReason: reason, shortClosedAt: new Date(), shortClosedById: req.user!.id },
      })
      closed = open.length
      return syncOrderFromReceipts(tx, po.id)
    })

    const full = await prisma.purchaseOrder.findUnique({ where: { id: after.id }, include: poInclude })
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'PurchaseOrder', entityId: after.id, after: full })
    res.json({
      success: true,
      data: full,
      message: `${closed === 1 ? 'One line' : `${closed} lines`} closed short on ${after.poNumber}. ${closed === 1 ? 'It' : 'They'} will not count as pending any more.`,
    })
  }
)

/**
 * Puts a purchase order in the recycle bin.
 *
 * The row is marked, not removed. Every list, count and lookup outside the bin
 * passes over a marked order, so as far as the mill is concerned it is gone —
 * but the lines, the charges and the files are all still there, which is what
 * makes putting it back a single field rather than a reconstruction.
 *
 * Cancelling is still the right end for a real order that fell through: a
 * cancelled order goes on saying what was asked for and when it was called
 * off. This is for the ones that should not exist — a duplicate, a mis-key,
 * the rows left over from setting the system up.
 *
 * Two things are refused:
 *
 * - An order that has been sent. The supplier is holding paper for it, and
 *   taking our copy out of every list leaves them quoting a number nobody here
 *   can find. Cancel it, so both sides still have the same document.
 * - An order with a goods receipt or a bill against it. Those are real
 *   movements of stock and money pointing back at this order, and hiding what
 *   they point at would leave them explaining themselves against nothing.
 *
 * The number is not given back either way. The series only counts up: handing
 * 0001 out twice because the first was binned would put two different orders
 * on one number in two people's records, and a restore would then collide with
 * whatever had taken it.
 */
/**
 * Pulls a sent order back to draft so it can be corrected and sent again.
 *
 * The rule this bends is a real one and it is printed on the sheet: once an
 * order has gone to a supplier, they are working from paper, and quietly
 * changing the order underneath them is how a mill ends up arguing about what
 * was agreed. So this is not "edit a sent order" — it is a deliberate,
 * recorded step backwards, and the audit log carries who did it and when. The
 * supplier's copy is out of date from that moment, and whoever reopened it
 * knows that because they had to ask for it.
 *
 * Refused once anything has been booked against the order. A goods receipt or
 * a bill is somebody else's document and it reconciles line by line against
 * this one; letting the order move under a receipt that has already increased
 * stock would put the two permanently out of step. Those orders can still be
 * cancelled, which is the honest way out.
 */
router.patch(
  '/orders/:id/reopen',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const found = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { grns: true, invoices: true } } },
    })
    if (!found || found.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
    // Its receipts include Book GRN receipts it is on through their lines (owner, 11 Dec 2026).
    const order = { ...found, _count: { ...found._count, grns: await prisma.gRN.count({ where: receiptOnOrder(found.id) }) } }

    if (order.status === 'DRAFT') {
      throw new AppError(
        `${order.poNumber} is already a draft — open it and make the change.`,
        400,
        'PO_ALREADY_DRAFT'
      )
    }

    /*
     * Only from SENT. A cancelled order is closed on purpose and a completed
     * one has been received in full; both have somebody's decision behind them
     * that reopening would quietly undo.
     */
    if (order.status !== 'SENT') {
      throw new AppError(
        `${order.poNumber} is ${order.status.toLowerCase().replace(/_/g, ' ')}, and only a sent order can be reopened.`,
        400,
        'PO_NOT_SENT'
      )
    }

    if (order._count.grns > 0 || order._count.invoices > 0) {
      const against = [
        order._count.grns > 0 &&
          `${order._count.grns} goods receipt${order._count.grns > 1 ? 's' : ''}`,
        order._count.invoices > 0 &&
          `${order._count.invoices} bill${order._count.invoices > 1 ? 's' : ''}`,
      ]
        .filter(Boolean)
        .join(' and ')
      throw new AppError(
        `${order.poNumber} has ${against} against it and can no longer be reopened — those would stop matching it. Cancel it and raise a new one instead.`,
        409,
        'PO_HAS_DOCUMENTS'
      )
    }

    const after = await prisma.purchaseOrder.update({
      where: { id: order.id },
      data: { status: 'DRAFT' },
      include: poInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PurchaseOrder',
      entityId: order.id,
      before: order,
      after,
    })

    res.json({
      success: true,
      data: after,
      message: `${order.poNumber} is a draft again. The supplier's copy is now out of date — send it again when you have finished.`,
    })
  }
)

/**
 * What stops a purchase order being deleted, either way (the user's rules,
 * 27 Nov 2026): it has been with the supplier — sent, even if put back to
 * Draft since — so it is cancelled instead, stays on record and keeps its
 * number for good; or a document points at it, which deleting would cut loose.
 *
 * One exception (the owner's decision of 30 Nov 2026): an admin may delete an
 * order the supplier has had once it is cancelled — a mistaken order called
 * off at once — as long as nothing was received, billed or noted against it.
 * Its number is still never given back (see deleteOrderForGood). Returns
 * whether it was sent, for that.
 */
async function refuseIfUndeletable(
  order: {
    id: string
    poNumber: string
    status: string
    sentAt: Date | null
    approvedAt: Date | null
    _count: { grns: number; invoices: number; purchaseNotes: number }
  },
  from: 'list' | 'bin',
  admin: boolean,
) {
  const number = shownNumber(order.poNumber)
  const sent = !neverSent(order) || (await sentInHistory(prisma, [order.id])).has(order.id)
  if (sent && !(admin && order.status === 'CANCELLED')) {
    throw new AppError(
      order.status === 'CANCELLED'
        ? `${number} went to the supplier before it was cancelled, so only an admin can delete it.`
        : from === 'list'
          ? `${number} was sent to the supplier, so it cannot be deleted. Cancel it instead — it stays on record and its number is never used again.`
          : `${number} was sent to the supplier, so it stays on record and cannot be deleted permanently. Restore it and cancel it instead.`,
      409,
      'PO_SENT',
    )
  }

  // The order's own lines can be pointed at too, by a receipt or bill line.
  const [receiptLines, billLines] = await Promise.all([
    prisma.gRNLine.count({ where: { poLine: { poId: order.id } } }),
    prisma.purchaseInvoiceLine.count({ where: { poLine: { poId: order.id } } }),
  ])
  const { grns, invoices, purchaseNotes } = order._count
  const against = [
    grns > 0 && `${grns} goods receipt${grns > 1 ? 's' : ''}`,
    invoices > 0 && `${invoices} bill${invoices > 1 ? 's' : ''}`,
    purchaseNotes > 0 && `${purchaseNotes} debit or credit note${purchaseNotes > 1 ? 's' : ''}`,
  ].filter(Boolean)
  if (!against.length && receiptLines + billLines > 0) against.push('goods receipts or bills')
  if (against.length) {
    throw new AppError(
      from === 'list'
        ? `${number} has ${against.join(' and ')} against it, so it cannot be deleted. Cancel it instead.`
        : `${number} has ${against.join(' and ')} against it now, so it cannot be deleted permanently. Restore it instead.`,
      409,
      'PO_HAS_DOCUMENTS',
    )
  }

  // An advance paid against the order names it (Supplier Advances, final
  // review 24 Dec 2026) — reversed or not, since a reversed advance stays on
  // record with its order — and the database keeps that link, so the order
  // stays until the advance goes. Said here by number rather than left to the
  // database's own refusal. None for an order no advance was paid against.
  const advances = await prisma.supplierPayment.findMany({
    where: { purchaseOrderId: order.id },
    orderBy: { paymentNumber: 'asc' },
    select: { paymentNumber: true },
  })
  if (advances.length) {
    const many = advances.length > 1
    const paid = `${advances.map((a) => a.paymentNumber).join(', ')} (${many ? 'advances' : 'an advance'}) ${many ? 'were' : 'was'} paid against ${number}`
    const those = many ? 'those advances' : 'that advance'
    throw new AppError(
      from === 'list'
        ? `${paid}, so it cannot be deleted. Cancel the order instead, or delete ${those} first.`
        : `${paid}, so it cannot be deleted permanently. Restore it instead, or delete ${those} first.`,
      409,
      'PO_HAS_ADVANCE',
    )
  }
  return { sent }
}

/**
 * Removes a purchase order for good — "Delete permanently", from an order list
 * or from the recycle bin. Its lines, charges and attachment rows go with it
 * (they cascade); the files after, best effort, because a file with no row is
 * merely wasted space while a row pointing at a missing file is a broken
 * download. When it carried the last number, the count steps back and the
 * next order takes that number (lib/numberSeries) — unless the supplier has
 * had it (`wasSent`): then the number is never used again, or two different
 * orders would carry it in two people's records.
 */
async function deleteOrderForGood(
  req: AuthRequest,
  order: { id: string; poNumber: string; enquiryId: string | null; attachments: Array<{ storagePath: string }> },
  wasSent = false,
) {
  await prisma.$transaction(async (tx) => {
    await tx.purchaseOrder.delete({ where: { id: order.id } })
    // A bin row re-labelled under the earlier rule gave its number back then.
    if (!wasSent && order.poNumber === shownNumber(order.poNumber)) await stepBackPurchaseOrderNumber(tx, order.poNumber)
  })
  // Its enquiry has no order standing on it any more.
  if (order.enquiryId) await syncEnquiryStatus(prisma, order.enquiryId)
  for (const file of order.attachments) {
    await removeObject(file.storagePath).catch(() => {})
  }
  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'PurchaseOrder',
    entityId: order.id,
    before: order,
  })
}

/** What to say once an order is gone for good: who gets its number. */
async function deletedForGoodMessage(number: string, poDate: Date, wasSent = false) {
  if (wasSent) return `${number} deleted permanently. Its number is not used again: the supplier has had it.`
  let next: string | null = null
  try {
    next = await peekNextNumber(prisma, await seriesFor(prisma, 'PO', poDate))
  } catch {
    // Only the message needs it; the order is gone either way.
  }
  if (next === number) return `${number} deleted permanently. The next purchase or service order takes ${number}.`
  return `${number} deleted permanently.${next ? ` New orders carry on from the last number — the next is ${next}.` : ''}`
}

/*
 * Deleting, two ways (the user's rules, 27 Nov 2026) — the screen asks which.
 *
 * To the recycle bin, the default: the order is marked, not removed, and keeps
 * its number — no new order takes it while it is in the bin — so restoring it
 * puts it back exactly as it was. With `?permanent=1` it is removed for good at
 * once, without a second trip through the bin, and its number is freed.
 */
router.delete('/orders/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const permanent = req.query.permanent === '1' || req.query.permanent === 'true'
  const order = await prisma.purchaseOrder.findUnique({
    where: { id: req.params.id },
    include: {
      ...poInclude,
      attachments: true,
      _count: { select: { grns: true, invoices: true, purchaseNotes: true } },
    },
  })
  if (!order || order.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
  const { sent } = await refuseIfUndeletable(order, 'list', isAdmin(req.user))

  if (permanent) {
    await deleteOrderForGood(req, order, sent)
    res.json({ success: true, message: await deletedForGoodMessage(order.poNumber, order.poDate, sent) })
    return
  }

  const after = await prisma.purchaseOrder.update({
    where: { id: order.id },
    data: { deletedAt: new Date(), deletedById: req.user?.id ?? null },
  })

  // A binned order stops standing on its enquiry, the same as a cancelled one.
  if (order.enquiryId) await syncEnquiryStatus(prisma, order.enquiryId)

  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'PurchaseOrder',
    entityId: order.id,
    before: order,
    after,
  })

  res.json({
    success: true,
    message: `${order.poNumber} moved to the recycle bin. Its number stays reserved until it is restored or deleted permanently.`,
  })
})

/**
 * What is in the recycle bin.
 *
 * Its own route rather than a flag on the orders list, so that no screen can
 * show binned orders by forgetting to pass something. Reading the bin is an
 * act of its own and has to be asked for by name.
 */
router.get('/recycle-bin', requirePermission(MODULE, 'view'), async (_req, res) => {
  const rows = await prisma.purchaseOrder.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: 'desc' },
    take: 200,
    include: {
      supplier: { select: { id: true, name: true, code: true } },
      lines: { select: { id: true } },
    },
  })

  // Resolved in one query rather than through a relation, which would have put
  // a back-reference on User that nothing else wants.
  const ids = [...new Set(rows.map((r) => r.deletedById).filter(Boolean))] as string[]
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  })
  const nameById = new Map(users.map((u) => [u.id, u.name]))
  const history = await sentInHistory(prisma, rows.filter((r) => neverSent(r)).map((r) => r.id))

  res.json({
    success: true,
    data: rows.map((r) => ({
      id: r.id,
      poNumber: shownNumber(r.poNumber),
      poDate: r.poDate,
      status: r.status,
      totalAmount: r.totalAmount,
      lineCount: r.lines.length,
      supplier: r.supplier,
      deletedAt: r.deletedAt,
      deletedBy: r.deletedById ? (nameById.get(r.deletedById) ?? 'Someone since removed') : null,
      // Sent to the supplier before it was binned: it stays on record (restore
      // and cancel it), so it is never deleted for good and its number never reused.
      wasSent: !neverSent(r) || history.has(r.id),
    })),
  })
})

/** Puts one back, exactly as it was. */
router.post(
  '/recycle-bin/:id/restore',
  requirePermission(MODULE, 'delete'),
  async (req: AuthRequest, res) => {
    const order = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: { lines: true },
    })
    if (!order || !order.deletedAt) {
      throw new AppError('That order is not in the recycle bin', 404, 'NOT_IN_BIN')
    }

    const after = await prisma.$transaction(async (tx) => {
      // Back on the books, its sample lines count as ordered again: checked as
      // if they were raised now, so a sample cancelled or bought elsewhere
      // since is not bought twice. A cancelled order counts for nothing.
      if (order.status !== 'CANCELLED') {
        try {
          await assertSampleLines(
            tx,
            order.lines.map((l) => ({
              itemId: l.itemId,
              qty: Number(l.qty),
              mrLineId: l.mrLineId,
              sampleMaterialId: l.sampleMaterialId,
              sampleOverReason: l.sampleOverReason,
            })),
            { isService: order.isService, toCustomer: Boolean(order.deliveryCustomerId), exceptPoId: order.id },
          )
        } catch (err) {
          // Putting it back takes no edits, so the advice is a new order, not a reason.
          if (err instanceof AppError && ['SAMPLE_OVER_ORDER', 'SAMPLE_NOT_OPEN'].includes(err.code ?? '')) {
            throw new AppError(
              `${shownNumber(order.poNumber)} cannot be put back: ${
                err.code === 'SAMPLE_OVER_ORDER'
                  ? 'the sample it bought for has been ordered on other orders since'
                  : err.message.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase())
              }. Raise a new order for anything still needed.`,
              409,
              err.code,
            )
          }
          throw err
        }
      }
      // A binned order kept its number, so it has it still. One re-labelled
      // under the earlier rule takes its own back while that is free, or a
      // fresh one when another order has had it since.
      const own = shownNumber(order.poNumber)
      const poNumber =
        order.poNumber === own || (await reclaimDocumentNumber(tx, 'PO', own))
          ? own
          : await nextPurchaseOrderNumber(tx, new Date())
      return tx.purchaseOrder.update({
        where: { id: order.id },
        data: { deletedAt: null, deletedById: null, poNumber },
      })
    })

    // And an order put back stands on it again.
    if (order.enquiryId) await syncEnquiryStatus(prisma, order.enquiryId)

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PurchaseOrder',
      entityId: order.id,
      before: order,
      after,
    })

    const own = shownNumber(order.poNumber)
    res.json({
      success: true,
      message:
        after.poNumber === own
          ? `${own} restored.`
          : `Restored as ${after.poNumber} — ${own} was taken by a new order while this one was in the recycle bin.`,
    })
  }
)

/**
 * Deletes one order in the bin for good, which frees its number.
 *
 * The guards are checked again rather than trusted from when it was binned: an
 * order can sit in the bin while a goods receipt is written against it by
 * someone who never opened the bin, and there is no undoing this one. One
 * binned after it was sent (before the rule) stays on record: restore and
 * cancel it.
 */
router.delete(
  '/recycle-bin/:id',
  requirePermission(MODULE, 'delete'),
  async (req: AuthRequest, res) => {
    const order = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: {
        ...poInclude,
        attachments: true,
        _count: { select: { grns: true, invoices: true, purchaseNotes: true } },
      },
    })
    if (!order || !order.deletedAt) {
      throw new AppError('That order is not in the recycle bin', 404, 'NOT_IN_BIN')
    }
    const { sent } = await refuseIfUndeletable(order, 'bin', isAdmin(req.user))
    await deleteOrderForGood(req, order, sent)
    res.json({ success: true, message: await deletedForGoodMessage(shownNumber(order.poNumber), order.poDate, sent) })
  }
)

// ── Files kept against an order ─────────────────────────────────────────────
//
// Three steps, because the bytes never pass through here: ask for a link, send
// the file straight to storage, then tell us it landed so the row can be
// written. See lib/storage.ts for why.

const attachmentInclude = {
  uploadedBy: { select: { id: true, name: true } },
}

router.get('/orders/:id/attachments', requirePermission(MODULE, 'view'), async (req, res) => {
  const rows = await prisma.purchaseOrderAttachment.findMany({
    where: { poId: req.params.id },
    include: attachmentInclude,
    orderBy: { createdAt: 'asc' },
  })
  res.json({ success: true, data: rows })
})

/** Step one: a one-use link to send the file to. Nothing is recorded yet. */
router.post(
  '/orders/:id/attachments/upload-url',
  requirePermission(MODULE, 'edit'),
  async (req, res) => {
    const { fileName, sizeBytes } = z
      .object({
        fileName: z.string().min(1, 'The file needs a name').max(255),
        sizeBytes: z
          .number()
          .int()
          .positive('That file is empty')
          .max(MAX_FILE_BYTES, `Files have to be ${MAX_FILE_BYTES / 1024 / 1024}MB or smaller`),
      })
      .parse(req.body)

    const po = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      select: { id: true, poNumber: true, status: true, deletedAt: true },
    })
    if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')

    // Checked before the link is handed out rather than after the file has
    // been sent, so nobody waits for an upload that was never going to count.
    const already = await prisma.purchaseOrderAttachment.count({ where: { poId: po.id } })
    if (already >= MAX_FILES_PER_DOCUMENT) {
      throw new AppError(
        `${po.poNumber} already has ${MAX_FILES_PER_DOCUMENT} files. Remove one before adding another.`,
        409,
        'TOO_MANY_FILES'
      )
    }

    const path = storagePathFor('purchase-orders', po.id, fileName)
    const { uploadUrl } = await signedUploadUrl(path)

    res.json({ success: true, data: { uploadUrl, storagePath: path, fileName, sizeBytes } })
  }
)

/** Step three: the file is in the bucket, so record it. */
router.post(
  '/orders/:id/attachments',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { fileName, storagePath } = z
      .object({
        fileName: z.string().min(1).max(255),
        storagePath: z.string().min(1),
      })
      .parse(req.body)

    const po = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      select: { id: true, poNumber: true, deletedAt: true },
    })
    if (!po || po.deletedAt) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')

    // A path is only ever handed out for one order, and this is what stops a
    // reply being replayed against another one.
    if (!storagePath.startsWith(`purchase-orders/${po.id}/`)) {
      throw new AppError('That file does not belong to this order', 400, 'WRONG_DOCUMENT')
    }

    // The browser told us the size. Ask storage instead — the row must describe
    // a file that is really there, at the size it really is.
    const { sizeBytes, mimeType } = await statObject(storagePath)
    if (sizeBytes > MAX_FILE_BYTES) {
      await removeObject(storagePath).catch(() => {})
      throw new AppError(
        `That file is ${(sizeBytes / 1024 / 1024).toFixed(1)}MB. The limit is ${MAX_FILE_BYTES / 1024 / 1024}MB.`,
        400,
        'FILE_TOO_LARGE'
      )
    }

    const attachment = await prisma.purchaseOrderAttachment.create({
      data: {
        poId: po.id,
        fileName,
        storagePath,
        mimeType,
        sizeBytes,
        uploadedById: req.user!.id,
      },
      include: attachmentInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'PurchaseOrderAttachment',
      entityId: attachment.id,
      after: attachment,
    })

    res.status(201).json({ success: true, data: attachment })
  }
)

/** A link that works for a few minutes. The bucket itself stays private. */
router.get('/attachments/:id/link', requirePermission(MODULE, 'view'), async (req, res) => {
  const file = await prisma.purchaseOrderAttachment.findUnique({ where: { id: req.params.id } })
  if (!file) throw new AppError('That file is no longer here', 404, 'NOT_FOUND')

  res.json({
    success: true,
    data: { url: await signedDownloadUrl(file.storagePath), fileName: file.fileName },
  })
})

router.delete(
  '/attachments/:id',
  requirePermission(MODULE, 'delete'),
  async (req: AuthRequest, res) => {
    const file = await prisma.purchaseOrderAttachment.findUnique({
      where: { id: req.params.id },
      include: attachmentInclude,
    })
    if (!file) throw new AppError('That file is no longer here', 404, 'NOT_FOUND')

    // The row goes first. A row pointing at a file that is gone is a broken
    // download; a file with no row is invisible and merely wastes space.
    await prisma.purchaseOrderAttachment.delete({ where: { id: file.id } })
    await removeObject(file.storagePath).catch(() => {})

    await writeAuditLog(req, {
      module: MODULE,
      action: 'DELETE',
      entityType: 'PurchaseOrderAttachment',
      entityId: file.id,
      before: file,
    })

    res.json({ success: true, message: `${file.fileName} removed.` })
  }
)

// ── Goods receipt ───────────────────────────────────────────────────────────
//
// The inward document. Until this existed, stock could only arrive through an
// opening balance or a correction, and an order stayed open forever because
// nothing ever told it the goods had turned up.
//
// Receiving is one act, not a draft confirmed later. The lorry is at the gate,
// the rolls are counted, and saving is what puts them on the rack — so the
// receipt is written and the stock moves inside one transaction, and the
// document cannot be edited afterwards. A mistake is cancelled and re-entered.

/** Quantities are stored to three decimals; fabric is received in metres. */
const round3 = (n: number) => Math.round(n * 1000) / 1000

const grnInclude = {
  po: {
    select: {
      id: true,
      poNumber: true,
      poDate: true,
      status: true,
      supplier: { select: { id: true, name: true, code: true } },
    },
  },
  // The receipt's own supplier: the same for one PO or several (Book GRN, 11 Dec 2026).
  supplier: { select: { id: true, name: true, code: true } },
  // One receipt lot per PO on the receipt, for the list's Lot No.
  poLots: { select: { lotNo: true }, orderBy: { lotNo: 'asc' as const } },
  createdBy: { select: { id: true, name: true } },
  // A count, not the rows — the list only needs to say whether a receipt has
  // paperwork attached, and the dialog that shows the files fetches them
  // itself when it opens.
  _count: { select: { attachments: true } },
  lines: {
    include: {
      item: {
        select: {
          id: true,
          code: true,
          name: true,
          hsnCode: true,
          ...ITEM_SHADE,
          uom: { select: { symbol: true } },
        },
      },
      warehouse: { select: { id: true, name: true } },
      // The pack the order was placed in (a box of 20 pcs), for showing it.
      uom: { select: { id: true, symbol: true } },
      // The PO each line came on: a Book GRN receipt holds several.
      poLine: { select: { id: true, po: { select: GRN_ORDER_SELECT } } },
      // What has already been claimed against each receipt line, so the list
      // can say which receipts are still waiting on a supplier's bill. A
      // cancelled bill claims nothing, so it is filtered out of the sum rather
      // than left to make a receipt look settled.
      billLines: {
        where: { bill: { status: { not: 'CANCELLED' as const } } },
        select: { id: true, qty: true, bill: { select: { id: true, billNumber: true } } },
      },
    },
  },
}

/**
 * Whether a receipt still needs a bill raising against it.
 *
 * Counted from what **arrived**, not what was accepted: the supplier's tax
 * invoice travels with the truck and is written for the whole delivery
 * before anyone at the gate has counted a reject out of it, so the bill that
 * has to match that invoice number and total is for the same figure — the
 * mill pays for goods it is disputing and claims the difference back on a
 * debit note, rather than never billing for them at all. `acceptedQty` is
 * kept alongside it, unchanged, for the screens that still want to say how
 * much of a receipt actually reached the rack.
 */
function billingStateOf(grn: {
  lines: Array<{
    acceptedQty: Prisma.Decimal | number | string
    receivedQty: Prisma.Decimal | number | string
    unitRate: Prisma.Decimal | number | string
    /** What one of the pack the rate is for holds (1 in the item's own unit). */
    uomFactor?: Prisma.Decimal | number | string
    billLines: Array<{ qty: Prisma.Decimal | number | string }>
  }>
}) {
  let accepted = 0
  let received = 0
  let billed = 0
  /*
   * What the unbilled part of this receipt is worth, at the rate the goods
   * came in at.
   *
   * Priced per line and only then added up. Totalling the quantities first
   * and multiplying once would price a delivery of fabric and buttons at
   * whichever rate happened to be last, which is not a smaller error than
   * getting the quantity wrong — it is the same error with a currency symbol
   * in front of it.
   *
   * An estimate, and named as one wherever it is shown. The supplier's own
   * invoice is what gets booked; this only says which of five receipts is the
   * ten-lakh one, so the bill clerk is not choosing between bare numbers.
   */
  let pendingValue = 0

  for (const line of grn.lines) {
    accepted += Number(line.acceptedQty)
    received += Number(line.receivedQty)

    let billedOnLine = 0
    for (const bl of line.billLines) billedOnLine += Number(bl.qty)
    billed += billedOnLine

    // Quantities in pieces, the rate per pack: 20 pcs unbilled in boxes of 20 at ₹99 is ₹99.
    pendingValue += (Math.max(0, Number(line.receivedQty) - billedOnLine) / (Number(line.uomFactor ?? 1) || 1)) * Number(line.unitRate)
  }

  return {
    acceptedQty: round3(accepted),
    receivedQty: round3(received),
    billedQty: round3(billed),
    pendingQty: round3(Math.max(0, received - billed)),
    pendingValue: Math.round(pendingValue * 100) / 100,
    status:
      received <= 0
        ? 'NOTHING_TO_BILL'
        : billed <= 0
          ? 'NOT_BILLED'
          : billed >= received
            ? 'BILLED'
            : 'PARTLY_BILLED',
  }
}

/**
 * Refuses to take a receipt away from under a document built on it.
 *
 * For cancelling and deleting only. Neither can be made safe by checking
 * quantities, because both remove the whole receipt at once and every bill
 * and note standing on it is left pointing at a document that no longer
 * records the goods arriving. Cancel had no check of any kind: a receipt
 * billed in full and paid in full could be cancelled, the stock pulled back
 * off the rack, and nothing anywhere saying the supplier had been paid for
 * goods the ledger no longer showed. Delete was held only by a foreign key
 * refusing, which does stop it, but arrives as a database error rather than
 * as a sentence.
 *
 * Correcting is a different question and is deliberately not asked here — it
 * is allowed wherever it leaves every posted document still true, which the
 * line-by-line guards in the edit route test directly. Blanket-refusing a
 * correction made a part-billed receipt unfixable without cancelling a
 * perfectly good bill, and that is how corrections stop being made at all.
 *
 * A paid bill cannot itself be cancelled until the payment is reversed, so a
 * paid bill locks its receipt against cancelling and deleting. That is
 * deliberate, and the message says so rather than leaving somebody to
 * discover it one refusal later.
 */
async function refuseIfClaimed(
  tx: Prisma.TransactionClient,
  grn: { id: string; grnNumber: string },
  what: 'cancelled' | 'deleted'
) {
  const claims = await tx.purchaseInvoiceLine.findMany({
    where: { grnLine: { grnId: grn.id }, bill: { status: { not: 'CANCELLED' } } },
    select: { bill: { select: { billNumber: true, status: true } } },
  })

  if (claims.length) {
    const bills = [...new Map(claims.map((c) => [c.bill.billNumber, c.bill])).values()]
    const named = bills.map((b) => b.billNumber).join(' and ')
    const settled = bills.filter((b) => b.status === 'PAID' || b.status === 'PARTIAL')
    const many = bills.length > 1

    throw new AppError(
      settled.length
        ? `${grn.grnNumber} is billed on ${named}, and ${settled.length > 1 ? 'those bills have' : 'that bill has'} been paid. Reverse the payment and cancel ${many ? 'those bills' : 'that bill'} before this receipt can be ${what}.`
        : `${grn.grnNumber} cannot be ${what} — it is already billed on ${named}. Cancel ${many ? 'those bills' : 'that bill'} first, then put the receipt right and bill it again.`,
      409,
      'GRN_BILLED'
    )
  }

  /*
   * A note can hold a receipt without any bill being involved.
   *
   * A debit note raised straight off the rejected quantity names the receipt
   * line it came from, and `PurchaseNoteLine.grnLineId` is `Restrict` for the
   * same reason the bill's is — a posted adjustment pointing at nothing is a
   * quantity claimable all over again. The bill check above would not have
   * seen it, so deleting such a receipt reached the database and came back as
   * a constraint error, and correcting or cancelling one was not stopped at
   * all.
   */
  const notes = await tx.purchaseNote.findMany({
    where: {
      status: { not: 'CANCELLED' },
      OR: [{ grnId: grn.id }, { lines: { some: { grnLine: { grnId: grn.id } } } }],
    },
    select: { noteNumber: true, status: true },
  })
  if (!notes.length) return

  const posted = notes.filter((n) => n.status === 'POSTED')
  const relevant = posted.length ? posted : notes
  const named = relevant.map((n) => n.noteNumber).join(' and ')
  const many = relevant.length > 1

  throw new AppError(
    posted.length
      ? `${grn.grnNumber} cannot be ${what} — ${named} ${many ? 'have' : 'has'} been posted against it, so ${many ? 'their' : 'its'} quantity has already been claimed back. Cancel ${many ? 'those notes' : 'that note'} first.`
      : `${grn.grnNumber} cannot be ${what} — ${named} ${many ? 'are' : 'is'} raised against it. Cancel ${many ? 'those notes' : 'that note'} first.`,
    409,
    'GRN_NOTED'
  )
}

/**
 * Refuses to change or cancel a bill that a note is already built on.
 *
 * A posted note has done two things that cannot be quietly undone from the
 * bill's side: it has taken its value off what the supplier is owed, and
 * where it named a godown it has taken the goods off the rack. Editing the
 * bill underneath it replaces every bill line wholesale, which the note's own
 * `billLineId` refuses at the database; cancelling the bill was not checked at
 * all, and left the note adjusting a document that no longer exists.
 *
 * A note that is still a draft is refused too. It has changed nothing yet, but
 * it is pinned to the bill lines this edit would replace, and a note left
 * pointing at a bill that was cancelled underneath it can never be posted or
 * put right. Cancelling a draft note costs two clicks; the message says so.
 */
async function refuseIfNoted(
  tx: Prisma.TransactionClient,
  bill: { id: string; billNumber: string },
  what: 'corrected' | 'cancelled'
) {
  // The bill's own shortage note goes with the bill (cancelOwnShortageNote); only other notes block.
  const notes = await tx.purchaseNote.findMany({
    where: { billId: bill.id, status: { not: 'CANCELLED' }, raisedForShortfall: false },
    select: { noteNumber: true, status: true },
  })
  if (!notes.length) return

  const posted = notes.filter((n) => n.status === 'POSTED')
  const relevant = posted.length ? posted : notes
  const named = relevant.map((n) => n.noteNumber).join(' and ')
  const many = relevant.length > 1

  throw new AppError(
    posted.length
      ? `${bill.billNumber} cannot be ${what} — ${named} ${many ? 'have' : 'has'} been posted against it, so ${many ? 'their' : 'its'} value is already off what the supplier is owed and any goods on ${many ? 'them' : 'it'} have left the store. Cancel ${many ? 'those notes' : 'that note'} first.`
      : `${bill.billNumber} cannot be ${what} — ${named} ${many ? 'are' : 'is'} raised against it. Cancel ${many ? 'those notes' : 'that note'} first.`,
    409,
    'BILL_HAS_NOTES'
  )
}

/**
 * Checks bill lines made from a service order against that order, and says
 * which orders they touch so they can be brought up to date after saving.
 *
 * The order has to be this supplier's and still open, and a line cannot bill
 * more than the order left to bill — the same rule a goods bill meets against
 * its receipt. Extra work agreed later is added to the order first.
 */
async function checkServiceLines(
  tx: Prisma.TransactionClient,
  lines: Array<{ poLineId?: string | null; qty: number }>,
  supplierId: string,
  excludeBillId?: string,
  /** Booked from Job Work Out's Book bill, which may bill a job work order's Service Purchase Order. */
  jobWorkBill = false
): Promise<string[]> {
  const ids = [...new Set(lines.map((l) => l.poLineId).filter((id): id is string => Boolean(id)))]
  if (ids.length === 0) return []

  /*
   * A job work order's Service Purchase Order (job work Part 5) is billed from Job Work Out's Book bill only, against
   * the pieces that passed — so the same work is never billed twice, once there and once here. A bill booked there
   * and edited here keeps its lines.
   */
  if (!jobWorkBill) {
    const jobWork = await tx.jobWorkOrder.findFirst({
      where: { servicePo: { lines: { some: { id: { in: ids } } } } },
      select: { orderNumber: true, servicePo: { select: { poNumber: true } } },
    })
    const bookedThere = excludeBillId ? (await tx.jobWorkChargeBilling.count({ where: { purchaseInvoiceId: excludeBillId } })) > 0 : false
    if (jobWork && !bookedThere) {
      throw new AppError(
        `${jobWork.servicePo?.poNumber} is the Service Purchase Order of job work ${jobWork.orderNumber}. Book the job worker's bill from Inventory → Job Work Out → Settle & bills (Book bill), against the pieces that passed, so the same work is never billed twice.`,
        409,
        'JOB_WORK_SERVICE_PO'
      )
    }
  }

  const orderLines = await tx.purchaseOrderLine.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      qty: true,
      shortClosed: true,
      item: { select: { name: true, ...ITEM_SHADE } },
      po: {
        select: {
          id: true,
          poNumber: true,
          supplierId: true,
          status: true,
          deletedAt: true,
          isService: true,
        },
      },
    },
  })
  if (orderLines.length !== ids.length) {
    throw new AppError('A line on that service order no longer exists', 400, 'BAD_PO_LINE')
  }

  const billed = await billedByPoLine(tx, ids, excludeBillId)
  const wanted = new Map<string, number>()
  for (const l of lines) {
    if (l.poLineId) wanted.set(l.poLineId, (wanted.get(l.poLineId) ?? 0) + l.qty)
  }

  for (const ol of orderLines) {
    // A goods order is billed against its receipts, where the quantity is
    // checked against what came in. Billing it here would skip that check.
    if (!ol.po.isService) {
      throw new AppError(
        `${ol.po.poNumber} is a goods order. Bill it against its goods receipt instead.`,
        409,
        'PO_NOT_SERVICE'
      )
    }
    if (ol.po.status === 'DRAFT') {
      throw new AppError(
        `${ol.po.poNumber} has not been sent to the supplier yet. Send it first, then bill against it.`,
        409,
        'PO_NOT_SENT'
      )
    }
    if (ol.po.deletedAt || ol.po.status === 'CANCELLED') {
      throw new AppError(`${ol.po.poNumber} is cancelled, so nothing on it can be billed.`, 409, 'PO_CANCELLED')
    }
    if (ol.po.supplierId !== supplierId) {
      throw new AppError(
        `${ol.po.poNumber} is with a different supplier. A bill can only cover this supplier's own orders.`,
        409,
        'PO_SUPPLIER_MISMATCH'
      )
    }
    const room = round3(Number(ol.qty) - (billed.get(ol.id) ?? 0))
    const want = round3(wanted.get(ol.id) ?? 0)
    if (want > room + 0.0005) {
      throw new AppError(
        room > 0
          ? `The bill claims ${want} of ${itemInWords(ol.item)}, but only ${room} is left to bill on ${ol.po.poNumber}. Add the extra to the order first if it was agreed.`
          : `${itemInWords(ol.item)} on ${ol.po.poNumber} is already billed in full.`,
        409,
        'BILLED_MORE_THAN_ORDERED'
      )
    }
  }

  return [...new Set(orderLines.map((ol) => ol.po.id))]
}

/**
 * How much of each order line has been rejected on the receipts against it.
 *
 * Rejected stock never becomes `PurchaseOrderLine.receivedQty` — that field
 * only ever counts what was accepted — so a line that came in full but with
 * half of it refused otherwise shows no trace of the refusal anywhere an
 * order is looked at. This is what lets a screen say so.
 */
async function rejectedByPoLine(
  tx: Prisma.TransactionClient,
  poLineIds: string[]
): Promise<Map<string, number>> {
  if (poLineIds.length === 0) return new Map()

  const sums = await tx.gRNLine.groupBy({
    by: ['poLineId'],
    where: { poLineId: { in: poLineIds }, grn: { status: { not: 'CANCELLED' } } },
    _sum: { rejectedQty: true },
  })

  return new Map(sums.map((s) => [s.poLineId as string, Number(s._sum.rejectedQty ?? 0)]))
}

/** The one order line a receipt line is booking against. */
interface BookablePoLine {
  id: string
  itemId: string
  /** Its PO's number, so a refusal about the line can name the PO (Book GRN). */
  poNumber?: string
  qty: Prisma.Decimal | number | string
  unitRate: Prisma.Decimal | number | string
  /** The pack it was ordered in and what one holds; the rate is per that pack. */
  uomId?: string | null
  uomFactor?: Prisma.Decimal | number | string
  shortClosed: boolean
  /** The receipt or shortage note that closed it, when a document did. */
  shortCloseGrnId?: string | null
  shortCloseNoteId?: string | null
  /** With its design and colour, so a refusal names which of two same-name fabrics. */
  item: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }
  /** Set when the line buys for a sample: it is received into a sample store only. */
  sampleMaterialId?: string | null
}

interface GrnLineInput {
  poLineId: string
  warehouseId: string
  receivedQty: number
  rejectedQty?: number
  batchNumber?: string | null
  packType?: PackType | null
  packUnit?: string | null
  packQtys?: number[]
  packNotes?: string[]
  /** Each package as a roll (10 Dec 2026); when sent, it decides packQtys / packNotes. */
  rolls?: RollInput[]
  /** Why this line brought more than the order still needed (optional). */
  overReason?: string | null
}

/**
 * The rolls to write for a receipt's lines (10 Dec 2026), each matched to its
 * saved line. A line kept from before that has no rolls and whose packages
 * are as they were gets `null`: an older receipt corrected for its paperwork
 * is not given rolls.
 */
async function rollsOfLines(
  tx: Prisma.TransactionClient,
  grnId: string,
  rows: Array<{
    p: { poLine: { id: string; itemId: string }; warehouseId: string; batchNumber: string | null; accepted: number; packQtys: number[]; packNotes: string[]; rolls: RollInput[] }
    old: { id: string; packQtys: Array<Prisma.Decimal | number>; packNotes: string[] } | null
  }>
): Promise<LineRolls[]> {
  const lines = await tx.gRNLine.findMany({
    where: { grnId },
    select: { id: true, poLineId: true, warehouseId: true, _count: { select: { rolls: true } } },
  })
  return rows.flatMap(({ p, old }) => {
    const line = lines.find((l) => l.id === old?.id) ?? lines.find((l) => l.poLineId === p.poLine.id && l.warehouseId === p.warehouseId)
    if (!line) return []
    const asBefore =
      !!old &&
      line._count.rolls === 0 &&
      old.packQtys.map((q) => round3(Number(q))).join(',') === p.packQtys.join(',') &&
      (old.packNotes ?? []).join('') === p.packNotes.join('')
    return [{ lineId: line.id, itemId: p.poLine.itemId, lotNumber: p.batchNumber, accepted: p.accepted, rolls: asBefore ? null : p.rolls }]
  })
}

/**
 * Checks a receipt's lines against the order they book against, and works out
 * what each one will actually put into stock.
 *
 * Shared between raising a receipt and correcting one already on the books —
 * both are "here is what this receipt now says", and the checks (a line still
 * on the order, and not closed short) apply exactly the same either way.
 *
 * **There is no limit on how much a receipt may book in.** A delivery can be
 * short or over by any amount and it is never refused: fabric comes in the
 * lengths the mill sends, and a lorry at the gate is not the place to argue
 * about it. The order's own quantity is still what the bill is matched
 * against, so nothing is paid for twice.
 *
 * "Why more than ordered" is optional however far over a line runs (owner,
 * 9 Dec 2026). The Receive goods window still warns past 10% so a slipped
 * zero (500 keyed for 50) is noticed, but it no longer stops the save.
 */
function prepareGrnLines(
  poLines: Map<string, BookablePoLine>,
  lines: GrnLineInput[],
  /** Set when correcting a receipt: its id and what it received on each order line before. */
  own?: { grnId: string; received: Map<string, number> },
  /** Whether an item is kept in packages ("Track by package"); only those keep rolls and package sizes. */
  tracked: (itemId: string) => boolean = () => true
) {
  const receivedHere = new Map<string, number>()
  for (const line of lines) {
    receivedHere.set(line.poLineId, round3((receivedHere.get(line.poLineId) ?? 0) + round3(line.receivedQty)))
  }
  /*
   * A closed line takes no more goods. A correction of a receipt is not more
   * goods when the receipt closed that line itself, when a shortage note
   * closed it (the correction is saying those goods did arrive), or when it
   * does not raise what the receipt booked on that line.
   */
  const closedButCorrectable = (poLineId: string, poLine: BookablePoLine) =>
    !!own &&
    (poLine.shortCloseGrnId === own.grnId ||
      !!poLine.shortCloseNoteId ||
      (receivedHere.get(poLineId) ?? 0) <= (own.received.get(poLineId) ?? 0) + 0.0005)

  const prepared = lines.map((line) => {
    const poLine = poLines.get(line.poLineId)
    if (!poLine) {
      throw new AppError(
        'One of those lines is not on this order. Reopen it and try again.',
        400,
        'LINE_NOT_ON_ORDER'
      )
    }

    if (poLine.shortClosed && !closedButCorrectable(line.poLineId, poLine)) {
      throw new AppError(
        `${itemInWords(poLine.item)}${poLine.poNumber ? ` on ${poLine.poNumber}` : ''} was closed short — reopen that line on the order before receiving more against it.`,
        400,
        'LINE_SHORT_CLOSED'
      )
    }

    /*
     * Everything that arrives is taken into stock.
     *
     * The gate used to be able to refuse part of a delivery, and what reached
     * the rack was `received − rejected`. That put the argument about quality
     * in two places at once: a rejected quantity on the receipt, and then a
     * debit note against the bill for the same goods, with nothing stopping
     * somebody doing both and taking the stock down twice.
     *
     * Now the receipt answers one question — what came off the lorry — and
     * anything wrong with it is settled afterwards on a debit note, where the
     * quantity and the money move together.
     *
     * `rejectedQty` is still read off the wire and pinned to zero rather than
     * rejected outright, so a receipt from an older client still books.
     */
    const received = round3(line.receivedQty)
    const rejected = 0
    const accepted = received
    const ordered = Number(poLine.qty)

    /*
     * Each package is a roll (10 Dec 2026): the rolls sent, or for an older
     * client the sizes and notes it sent. The line's package sizes and notes
     * are written from them, so stickers, the print and the history read the
     * receipt as before. An item not kept in packages keeps neither.
     */
    const rolls: RollInput[] = !tracked(poLine.itemId)
      ? []
      : line.rolls?.length
        ? line.rolls
        : (line.packQtys ?? []).map((qty, i) => ({ qty, note: line.packNotes?.[i] ?? null }))
    const packQtys = rolls.map((r) => round3(r.qty))
    // A note for each package, lined up with its size; none without sizes.
    const notes = rolls.map((r) => rollNote(r) ?? '')
    return {
      poLine,
      warehouseId: line.warehouseId,
      // Never what was typed: the caller numbers each lot (lib/lotNumber).
      batchNumber: null as string | null,
      // "5 bundles of 100": a sticker each when it is saved.
      packType: packQtys.length ? (line.packType ?? null) : null,
      packUnit: packQtys.length && line.packType ? line.packUnit?.trim() || null : null,
      packQtys,
      packNotes: notes.some(Boolean) ? notes : [],
      rolls,
      overReason: line.overReason?.trim() || null,
      orderedQty: ordered,
      received,
      rejected,
      accepted,
      // The order's pack and its rate per pack, kept on the receipt line: what
      // came is valued as packs × rate (40 pcs in boxes of 20 at ₹99 is ₹198),
      // and goes into stock at the rate per piece (₹4.95).
      uomId: poLine.uomId ?? null,
      uomFactor: Number(poLine.uomFactor ?? 1) || 1,
      unitRate: Number(poLine.unitRate),
      stockRate: stockRateOf(poLine.unitRate, poLine.uomFactor),
      value: round2((accepted / (Number(poLine.uomFactor ?? 1) || 1)) * Number(poLine.unitRate)),
    }
  })

  return { prepared }
}

/**
 * A receipt's lines as typed, made into the item's own unit. Each line is in
 * the pack its order line was placed in (2 boxes of 20), or — `inStockUnit` —
 * in pieces, for a delivery that came loose. Quantities are checked against
 * the unit they were typed in, then multiplied out: received, rejected and
 * each package's size.
 */
async function grnLinesToStock<L extends { poLineId: string; receivedQty: number; rejectedQty?: number; packQtys?: number[]; rolls?: RollInput[]; inStockUnit?: boolean }>(
  db: typeof prisma,
  lines: L[],
): Promise<L[]> {
  const poLines = await db.purchaseOrderLine.findMany({
    where: { id: { in: [...new Set(lines.map((l) => l.poLineId))] } },
    select: { id: true, itemId: true, uomFactor: true, uom: { select: { symbol: true, decimalPlaces: true } }, item: { select: { name: true, ...ITEM_SHADE, decimalPlaces: true, uom: { select: { symbol: true, decimalPlaces: true } } } } },
  })
  const byId = new Map(poLines.map((l) => [l.id, l]))
  return lines.map((l) => {
    const po = byId.get(l.poLineId)
    if (!po) return l
    const loose = l.inStockUnit || !po.uom
    const factor = loose ? 1 : Number(po.uomFactor) || 1
    const places = loose ? qtyPlaces(po.item) : qtyPlaces({ uom: po.uom })
    const unit = loose ? po.item.uom.symbol : po.uom!.symbol
    for (const [what, v] of [['received', l.receivedQty], ['rejected', l.rejectedQty], ...(l.packQtys ?? []).map((q) => ['one package', q] as const), ...(l.rolls ?? []).map((r) => ['one roll', r.qty] as const)] as const) {
      if (v == null || !(Number(v) > 0)) continue
      if (!fitsPlaces(Number(v), places)) throw new AppError(`${itemInWords(po.item)} (${what}): ${Number(v)} ${unit}. ${placesMessage(places)}`, 400, 'QTY_NOT_IN_UNIT')
    }
    const x = (q: number | undefined) => (q == null ? q : Math.round(Number(q) * factor * 1000) / 1000)
    // Rolls too (10 Dec 2026): 2 rolls of 1 box each are 20 pieces each, as their packages are.
    return { ...l, receivedQty: x(l.receivedQty)!, rejectedQty: x(l.rejectedQty), packQtys: l.packQtys?.map((q) => x(q)!), rolls: l.rolls?.map((r) => ({ ...r, qty: x(r.qty)! })) }
  })
}

/** Refuses a store that does not exist, or is no longer in use. */
async function assertWarehousesUsable(
  tx: Prisma.TransactionClient,
  warehouseIds: string[]
): Promise<void> {
  const warehouses = await tx.warehouse.findMany({
    where: { id: { in: warehouseIds } },
    select: { id: true, name: true, isActive: true },
  })
  if (warehouses.length !== warehouseIds.length) {
    throw new AppError('One of those stores does not exist', 404, 'NOT_FOUND')
  }
  const closed = warehouses.find((w) => !w.isActive)
  if (closed) {
    throw new AppError(
      `${closed.name} is no longer in use. Pick another store for these goods.`,
      400,
      'WAREHOUSE_INACTIVE'
    )
  }
}

router.get('/grn', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))

  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

  const where: Prisma.GRNWhereInput = {}
  const poId = text(req.query.poId)
  const status = text(req.query.status)
  const supplierId = text(req.query.supplierId)
  const itemId = text(req.query.itemId)
  const from = text(req.query.from)
  const to = text(req.query.to)
  const q = text(req.query.q)

  // A Book GRN receipt is against several POs: it is listed under each (owner, 11 Dec 2026).
  if (poId) Object.assign(where, receiptOnOrder(poId))
  if (status) where.status = status as Prisma.GRNWhereInput['status']
  // The receipt's own supplier, the same for one PO or several.
  if (supplierId) where.supplierId = supplierId
  // `some`, not `every`: a receipt of four things is still a receipt of the
  // thread, and whoever asks where the thread came in wants it listed.
  if (itemId) where.lines = { some: { itemId } }

  /*
   * A day range, inclusive at both ends.
   *
   * `to` is pushed to the end of its day. A receipt booked at four in the
   * afternoon on the 19th belongs to the 19th, and a range ending on the 19th
   * that left it out would be a filter quietly losing the day you asked for.
   */
  if (from || to) {
    const range: Prisma.DateTimeFilter = {}
    if (from) range.gte = istDayStart(from)
    if (to) range.lte = istDayEnd(to)
    where.grnDate = range
  }
  if (q) {
    const found: Prisma.GRNWhereInput = {
      OR: [
        { grnNumber: { contains: q, mode: 'insensitive' } },
        { lines: { some: { poLine: { po: { poNumber: { contains: q, mode: 'insensitive' } } } } } },
        { supplier: { name: { contains: q, mode: 'insensitive' } } },
      ],
    }
    // Alongside the PO filter's own OR, never in place of it.
    where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), found]
  }

  /*
   * `unbilled=1`: only receipts with something still to bill — the list Book
   * a Supplier Bill picks from (owner, 10 Dec 2026). Paging all receipts and
   * dropping the billed ones on the screen lost every older unbilled delivery
   * past the hundredth. "Still to bill" is a sum over bill lines, which a
   * where clause cannot say, so a light first read picks the ids with
   * billingStateOf — the same sum each row shows — and the page is read in full.
   */
  const unbilled = req.query.unbilled === '1' || req.query.unbilled === 'true'
  if (unbilled && !status) where.status = { not: 'CANCELLED' }
  const orderBy: Prisma.GRNOrderByWithRelationInput[] = [{ grnDate: 'desc' }, { createdAt: 'desc' }]
  let pageWhere: Prisma.GRNWhereInput = where
  let skip = (page - 1) * limit
  let unbilledTotal: number | null = null
  if (unbilled) {
    const light = await prisma.gRN.findMany({
      where,
      select: {
        id: true,
        lines: {
          select: {
            acceptedQty: true,
            receivedQty: true,
            unitRate: true,
            uomFactor: true,
            billLines: grnInclude.lines.include.billLines,
          },
        },
      },
      orderBy,
    })
    const ids = light.filter((g) => billingStateOf(g).pendingQty > 0).map((g) => g.id)
    unbilledTotal = ids.length
    pageWhere = { id: { in: ids.slice(skip, skip + limit) } }
    skip = 0
  }

  const [rows, total] = await Promise.all([
    prisma.gRN.findMany({
      where: pageWhere,
      include: {
        ...grnInclude,
        // For the QC badge and action on each row — the list only needs to
        // know whether a check stands and what it rejected.
        qcRecords: {
          select: { id: true, result: true, inspectionDate: true, checklistData: true },
        },
      },
      orderBy,
      skip,
      take: limit,
    }),
    unbilledTotal ?? prisma.gRN.count({ where }),
  ])

  res.json({
    success: true,
    // Billing state is worked out here rather than on the screen, so the list
    // and the bill form cannot come to different conclusions about what is
    // still owed against a receipt.
    data: rows.map(({ qcRecords, ...grn }) => ({
      ...grn,
      // Every PO the receipt is against, in PO-number order (one, or several from Book GRN).
      orders: ordersOfReceipt(grn),
      qc: qcSummaryOf(qcRecords),
      billing: billingStateOf(grn),
      bills: [
        ...new Map(
          grn.lines.flatMap((l) => l.billLines.map((bl) => bl.bill)).map((b) => [b.id, b])
        ).values(),
      ],
    })),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/**
 * Everything the printed note needs, in one call.
 *
 * The figures are worked out here rather than on the sheet. A printed document
 * that does its own arithmetic is a second implementation of the arithmetic,
 * and the two drift — the sheet is for laying out numbers, not deciding them.
 *
 * What it values is what was **accepted**, at the order's rate. Rejected goods
 * are on the note as a quantity so the driver and the store keeper can see
 * them, but they are worth nothing: they never entered stock and they are not
 * going to be paid for.
 */
/**
 * The names the receipts screen's two filters can offer.
 *
 * Asked for once, separately from the list, because the list is paged and the
 * filters are not. The screen used to build these from the rows it happened to
 * have in front of it, which made "All suppliers" mean "every supplier on this
 * page" — so a receipt from page four could not be filtered to without paging
 * to it first, and there was nothing on screen to say so.
 *
 * Only what is actually on a receipt. The item master has hundreds of rows and
 * most of them have never arrived from anybody; a filter listing all of them is
 * something to scroll, not something to filter with. The screen unions this
 * with the suppliers and items on orders still awaiting goods, which it already
 * holds in full.
 *
 * Registered above `/grn/:id` so that route does not swallow it.
 */
router.get('/grn/filter-options', requirePermission(MODULE, 'view'), async (_req, res) => {
  const [suppliers, items] = await Promise.all([
    prisma.supplier.findMany({
      where: { grns: { some: {} } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.item.findMany({
      where: { grnLines: { some: {} } },
      // With its design and colour: three "Cotton Twill" in the filter are three items.
      select: { id: true, code: true, name: true, ...ITEM_SHADE },
      orderBy: { name: 'asc' },
    }),
  ])

  res.json({ success: true, data: { suppliers, items } })
})

router.get('/grn/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const grn = await prisma.gRN.findUnique({
    where: { id: req.params.id },
    include: {
      createdBy: { select: { id: true, name: true } },
      po: {
        include: {
          supplier: true,
          deliveryWarehouse: { select: { id: true, name: true } },
        },
      },
      // The receipt's own supplier: the same for one PO or several (Book GRN, 11 Dec 2026).
      supplier: true,
      // One receipt lot per PO on it: a multi-PO receipt prints every one.
      poLots: { select: { poId: true, lotNo: true }, orderBy: { lotNo: 'asc' } },
      lines: {
        // In the order they were received, like the correction form.
        orderBy: { id: 'asc' },
        include: {
          item: {
            select: {
              id: true,
              code: true,
              name: true,
              hsnCode: true,
              // Printed under the item: which design and colour came in.
              ...ITEM_SHADE,
              uom: { select: { symbol: true } },
            },
          },
          uom: { select: { symbol: true } },
          warehouse: { select: { id: true, name: true } },
          poLine: {
            select: {
              id: true,
              discount: true,
              gstRate: true,
              hsnCode: true,
              description: true,
              // The PO each line came on, printed beside it on a receipt against several.
              po: { select: { ...GRN_ORDER_SELECT, igst: true, cgst: true } },
            },
          },
          // Its rolls (10 Dec 2026), printed under the line, each with its Lot No.
          rolls: { orderBy: { sortOrder: 'asc' }, select: { rollNo: true, rollKey: true, qty: true, note: true } },
        },
      },
    },
  })
  if (!grn) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')

  const header = await getPrintHeader('GRN')

  // How each line came packed: the stickers made for it on receipt, one per
  // roll, bale or box. A sticker withdrawn or re-split is not a package that
  // arrived; one cut from another later is not one either.
  const stickers = await prisma.stockPackage.findMany({
    where: { grnLineId: { in: grn.lines.map((l) => l.id) }, parentId: null, status: { not: 'VOID' } },
    select: { grnLineId: true, packType: true, packUnit: true, initialQty: true },
    orderBy: { code: 'asc' },
  })
  const packsOf = (lineId: string) => {
    const mine = stickers.filter((p) => p.grnLineId === lineId)
    return mine.length ? { count: mine.length, packType: mine[0].packType, packUnit: mine[0].packUnit, sizes: mine.map((p) => Number(p.initialQty)) } : null
  }

  /*
   * The order decides the tax split, not this receipt.
   *
   * Which of IGST or CGST+SGST applies was settled when the order was raised —
   * it follows the place of supply — and a receipt cannot change it. Read off
   * the order's own figures rather than worked out again, so the note and the
   * order can never disagree about what kind of tax this is.
   */
  // A receipt's POs share one GST type (services/grnOrders refuses mixing them), so its first decides.
  const orders = ordersOfReceipt(grn)
  // single PO only: the receipt's own PO when it has one, else its lines' — every PO on a receipt has the same GST type
  const taxOf = grn.po ?? grn.lines.find((l) => l.poLine?.po)?.poLine?.po ?? null
  const taxMode = Number(taxOf?.igst ?? 0) > 0 ? 'IGST' : Number(taxOf?.cgst ?? 0) > 0 ? 'CGST_SGST' : 'NONE'

  const lines = grn.lines.map((l) => {
    // Pieces, at the rate per the order's pack: 20 pcs in boxes of 20 at ₹99 is ₹99.
    const accepted = Number(l.acceptedQty) / (Number(l.uomFactor ?? 1) || 1)
    const rate = Number(l.unitRate)
    const discountPct = Number(l.poLine?.discount ?? 0)
    const gstPct = taxMode === 'NONE' ? 0 : Number(l.poLine?.gstRate ?? 0)

    const gross = accepted * rate
    const discount = gross * (discountPct / 100)
    const taxable = gross - discount

    return {
      ...l,
      // single PO only: the line's own PO first; the receipt's only for a line that names none
      poNumber: l.poLine?.po?.poNumber ?? grn.po?.poNumber ?? null,
      packs: packsOf(l.id),
      // The material lot, and the rolls in it.
      lot: l.batchNumber,
      ...rollsForPrint(l.rolls),
      discountPct,
      gstPct,
      gross: round2(gross),
      discountAmount: round2(discount),
      taxable: round2(taxable),
      tax: round2(taxable * (gstPct / 100)),
    }
  })

  const subtotal = round2(lines.reduce((sum, l) => sum + l.gross, 0))
  const discount = round2(lines.reduce((sum, l) => sum + l.discountAmount, 0))
  const taxable = round2(lines.reduce((sum, l) => sum + l.taxable, 0))
  const tax = round2(lines.reduce((sum, l) => sum + l.tax, 0))

  /*
   * Rounded to the rupee, as an Indian document is settled, and the difference
   * is shown. Without that row the figures above add up to something else and
   * nothing on the paper says why.
   */
  const beforeRound = taxable + tax
  const total = Math.round(beforeRound)

  res.json({
    success: true,
    data: {
      ...header,
      grn: { ...grn, lines, orders },
      totals: {
        subtotal,
        discount,
        taxable,
        cgst: taxMode === 'CGST_SGST' ? round2(tax / 2) : 0,
        sgst: taxMode === 'CGST_SGST' ? round2(tax / 2) : 0,
        igst: taxMode === 'IGST' ? tax : 0,
        tax,
        roundOff: round2(total - beforeRound),
        total,
        rejectedQty: lines.reduce((sum, l) => sum + Number(l.rejectedQty), 0),
      },
      totalInWords: amountInWords(total),
      taxMode,
    },
  })
})

/**
 * The GRN No and receipt lot the next receipt against an order will be given,
 * shown on Receive goods before saving (owner, 9 Dec 2026). Nothing is used
 * up: a receipt saved in between takes them, and saving then gives the next.
 */
router.get('/grn/next-numbers', requirePermission(MODULE, 'view'), async (req, res) => {
  // One PO (Receive goods) or the POs ticked in Book GRN: ?poIds=a,b (owner, 11 Dec 2026).
  const ids = (typeof req.query.poIds === 'string' ? req.query.poIds.split(',') : typeof req.query.poId === 'string' ? [req.query.poId] : []).filter(Boolean)
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? new Date(`${req.query.date}T12:00:00`) : new Date()
  const pos = (await prisma.purchaseOrder.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, poNumber: true } })).sort((a, b) =>
    a.poNumber.localeCompare(b.poNumber, 'en', { numeric: true }),
  )
  if (!ids.length || pos.length !== new Set(ids).size) throw new AppError('Purchase order not found', 404, 'NOT_FOUND')
  const data = await prisma.$transaction(async (tx) => {
    const grnNumber = await peekDocumentNumber(tx, 'GRN', date)
    // No GRN numbering set up for that year yet: nothing to show (saving sets it up).
    if (!grnNumber) return null
    // The lot each PO's goods will get: the next numbers of the company-wide lot count, in PO order.
    const first = await peekReceiptLot(tx, { poNumber: pos[0].poNumber, grnNumber, date })
    const next = Number(first.match(/-L(\d+)-/)?.[1] ?? 0)
    const lots = pos.map((po, i) => ({
      poId: po.id,
      poNumber: po.poNumber,
      receiptLot: i === 0 ? first : first.replace(/^P\d+/, `P${String(Number(po.poNumber.match(/(\d+)\D*$/)?.[1] ?? 0)).padStart(3, '0')}`).replace(/-L\d+-/, `-L${String(next + i).padStart(3, '0')}-`),
    }))
    return { grnNumber, receiptLot: lots[0].receiptLot, lots }
  })
  res.json({ success: true, data })
})

/**
 * Whether this supplier's challan is already on a live receipt — for Receive
 * goods and Book GRN to say so before Preview (owner, 11 Dec 2026: one challan
 * = one GRN). The save checks again; this only says it early.
 */
router.get('/grn/challan-check', requirePermission(MODULE, 'view'), async (req, res) => {
  const supplierId = typeof req.query.supplierId === 'string' ? req.query.supplierId : ''
  const challanNo = typeof req.query.challanNo === 'string' ? req.query.challanNo : ''
  const exceptGrnId = typeof req.query.exceptGrnId === 'string' ? req.query.exceptGrnId : null
  const booked = supplierId && challanNo.trim() ? await findChallanBooking(prisma, { supplierId, challanNo, exceptGrnId }) : null
  res.json({ success: true, data: booked ? { grnNumber: booked.grnNumber, grnDate: booked.grnDate, challanNo: booked.challanNo } : null })
})

/**
 * Roll details (owner, 10 Dec 2026): a receipt's rolls, lot by lot, with their
 * design no., shade lot and note — readable and changeable at any time, after
 * QC and after issue. Quantities are not changed here.
 */
router.get('/grn/:id/rolls', requirePermission(MODULE, 'view'), async (req, res) => {
  const grn = await prisma.gRN.findUnique({
    where: { id: req.params.id },
    select: {
      grnNumber: true,
      status: true,
      grnDate: true,
      challanNo: true,
      supplier: { select: { name: true } },
      po: { select: GRN_ORDER_SELECT },
      lines: {
        where: { rolls: { some: {} } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          batchNumber: true,
          packType: true,
          poLine: { select: { po: { select: GRN_ORDER_SELECT } } },
          item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
          warehouse: { select: { name: true } },
          rolls: {
            orderBy: { sortOrder: 'asc' },
            select: { id: true, rollNo: true, rollKey: true, qty: true, note: true, packages: { select: { packType: true }, take: 1 } },
          },
        },
      },
    },
  })
  if (!grn) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')
  res.json({
    success: true,
    data: {
      grnNumber: grn.grnNumber,
      status: grn.status,
      grnDate: grn.grnDate,
      challanNo: grn.challanNo,
      supplier: grn.supplier?.name ?? null,
      poNumbers: poNumbersText(ordersOfReceipt(grn)) || null,
      lines: grn.lines.map((l) => ({
        lineId: l.id,
        item: { code: l.item.code, name: l.item.name, uom: l.item.uom?.symbol ?? '' },
        store: l.warehouse.name,
        lot: l.batchNumber,
        // What its packages are (18 Dec 2026, the owner: buttons came in cartons, not rolls): the
        // line's own pack type, else what its stickers were made as; "packages" when neither says.
        packType: l.packType ?? l.rolls.find((r) => r.packages.length)?.packages[0].packType ?? 'OTHER',
        rolls: l.rolls.map(({ packages: _packages, ...r }) => ({ ...r, qty: Number(r.qty) })),
      })),
    },
  })
})

router.patch('/grn/:id/rolls', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = rollDetailsSchema.parse(req.body)
  const result = await prisma.$transaction((tx) => saveRollDetails(tx, req.params.id, data.rolls))
  if (result.changed.length) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'GRNRoll',
      entityId: req.params.id,
      // Each roll by its id and key too: two items on one receipt both have a roll 2.
      before: { grnNumber: result.grnNumber, rolls: result.changed.map((c) => ({ id: c.id, rollKey: c.rollKey, rollNo: c.rollNo, ...c.before })) },
      after: { grnNumber: result.grnNumber, rolls: result.changed.map((c) => ({ id: c.id, rollKey: c.rollKey, rollNo: c.rollNo, ...c.after })) },
    })
  }
  const n = result.changed.length
  res.json({
    success: true,
    message: n ? `${result.grnNumber}: ${n === 1 ? '1 roll' : `${n} rolls`} saved.` : 'Nothing changed.',
    data: { changed: n },
  })
})

router.get('/grn/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  /*
   * The edit screen needs more than the receipt itself: the order's own
   * lines (an item this receipt never touched can still be added), and how
   * much of each line other receipts already account for — the "still due"
   * a correction is checked against has to leave this receipt's own current
   * lines out of that arithmetic, the same as saving the correction does.
   *
   * It also needs far LESS of the receipt, which is what this branch exists
   * for. `grnInclude` pulls each line's item, its unit, its warehouse and
   * every bill line claiming it, and Prisma fetches a relation per round
   * trip — about six of them. The edit dialog reads none of it: its lines
   * carry four scalars, and every name on the screen comes off the order,
   * which is fetched in full just below. Against the mill's database one
   * round trip is roughly 300ms, so that include was 1,257ms of a 2,587ms
   * request. Asked for what the screen actually reads it comes back in 389ms
   * and the whole request in about 1.6s.
   *
   * `include`, not `select`, on purpose — every column of the receipt itself
   * still arrives, so a field added to the header later cannot go missing
   * from the correction form. Only the lines are narrowed, and they are the
   * part that was heavy.
   *
   * Sequential, and deliberately so: the two reads were tried in parallel
   * and came back no faster, because the pooler in front of this database
   * serialises them anyway.
   */
  if (req.query.view === 'editing') {
    const grn = await prisma.gRN.findUnique({
      where: { id: req.params.id },
      include: {
        lines: {
          // In the order they were received: unordered, a line written again can come back last (10 Dec 2026).
          orderBy: { id: 'asc' },
          select: {
            id: true,
            poLineId: true,
            warehouseId: true,
            receivedQty: true,
            rejectedQty: true,
            batchNumber: true,
            packType: true,
            packUnit: true,
            packQtys: true,
            // Each package's note and the line's reason for any extra, so a correction keeps them.
            packNotes: true,
            overReceiptReason: true,
            // Its rolls with their numbers (10 Dec 2026), so a correction keeps them.
            rolls: {
              select: { id: true, rollNo: true, rollKey: true, qty: true, note: true },
              orderBy: { sortOrder: 'asc' },
            },
          },
        },
      },
    })
    if (!grn) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')
    const lockedRolls = await usedRolls(prisma as unknown as Prisma.TransactionClient, grn.lines.flatMap((l) => l.rolls.map((r) => r.id)))

    // Every PO the receipt is against — one, or several booked with Book GRN (owner, 11 Dec 2026).
    const orderIds = await receiptOrderIds(prisma as unknown as Prisma.TransactionClient, grn)
    const orders = (await prisma.purchaseOrder.findMany({ where: { id: { in: orderIds } }, include: poReceivingInclude })).sort((a, b) =>
      a.poNumber.localeCompare(b.poNumber, 'en', { numeric: true }),
    )
    // single PO only: Receive goods' editing reads `po`; `orders` carries every PO
    const po = grn.poId ? (orders.find((o) => o.id === grn.poId) ?? null) : null
    const receivedElsewhere = await receivedByPoLine(
      prisma,
      orders.flatMap((o) => o.lines.map((l) => l.id))
    )
    for (const line of grn.lines) {
      if (!line.poLineId) continue
      receivedElsewhere.set(
        line.poLineId,
        round3((receivedElsewhere.get(line.poLineId) ?? 0) - Number(line.receivedQty))
      )
    }
    res.json({
      success: true,
      data: {
        ...grn,
        // A roll already used in the store is shown locked in the grid, with why.
        lines: grn.lines.map((l) => ({ ...l, rolls: l.rolls.map((r) => ({ ...r, locked: lockedRolls.get(r.id) ?? null })) })),
        po: po && (await withPackDefaults(po)),
        orders: await Promise.all(orders.map((o) => withPackDefaults(o))),
        otherReceived: Object.fromEntries(receivedElsewhere),
      },
    })
    return
  }

  const grn = await prisma.gRN.findUnique({ where: { id: req.params.id }, include: grnInclude })
  if (!grn) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')

  res.json({ success: true, data: { ...grn, orders: ordersOfReceipt(grn) } })
})

/**
 * Booking goods in against an order.
 *
 * Everything happens in one transaction: the number, the receipt, the stock and
 * the order's new state. A receipt saved without its stock, or stock in without
 * its receipt, is exactly the half-truth that makes a stock figure impossible
 * to defend six months later.
 */
router.post('/grn', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createGrnSchema.parse(req.body)
  // Typed in the order's pack (2 boxes) or in pieces (1 box and 5 loose: 25
  // pcs); never half a box. From here on every quantity is in pieces.
  if (data.lines) data.lines = await grnLinesToStock(prisma, data.lines)
  const when = data.grnDate ?? new Date()
  // "Close the rest" is for the four closing roles only.
  if (data.closeRest?.length) assertMayCloseShort(req)
  let closedRest = 0

  /*
   * One receipt for one PO (Receive goods) or for the POs ticked in Book GRN
   * (owner, 11 Dec 2026): every line keeps the PO line it receives, so each
   * PO's received and pending stay its own. Saved once per window: a double
   * press or a retry with the same requestId gets the first receipt back.
   */
  const { doc: grn, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'GRN',
    userId: req.user?.id ?? null,
    load: (id) => prisma.gRN.findUniqueOrThrow({ where: { id }, include: grnInclude }),
    make: async (tx) => {
      // Booking a saved draft (Save draft, 14 Dec 2026): held for this save and removed with it,
      // so two people booking one draft at once save one receipt — the second is told it is gone.
      if (data.draftId) {
        const held = await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM ld_erp.grn_drafts WHERE id = $1 FOR UPDATE`, data.draftId)
        if (!held.length) {
          throw new AppError('This draft was already booked or deleted — check Goods Receipt before saving again.', 409, 'DRAFT_GONE')
        }
      }
      // Locked, loaded and checked together: same supplier, goods orders still open,
      // one GST type, every ticked PO bringing something (services/grnOrders).
      const { orders, poLines, supplierId, singlePoId } = await loadReceiptOrders(tx, {
        poId: data.poId,
        poIds: data.poIds,
        lines: data.lines,
      })
      const first = orders[0]
      // One delivery challan = one GRN (owner, 11 Dec 2026).
      await assertChallanFree(tx, { supplierId, challanNo: data.challanNo })

      const packRule = await packDefaults([...poLines.values()].map((l) => l.itemId))

      const { prepared } = prepareGrnLines(poLines, data.lines, undefined, (id) => packRule.get(id)?.tracked !== false)

      await assertWarehousesUsable(tx, [...new Set(prepared.map((p) => p.warehouseId))])
      await assertGrnSampleStores(tx, prepared)
      // Multi-brand phase 5: the share each line's goods go into — the PO's brand,
      // else its indent's MO brand, else its style's; anything else is central.
      const shareOf = await grnShares(tx, prepared.map((p) => ({ poLineId: p.poLine.id, warehouseId: p.warehouseId })))

      const grnNumber = await nextDocumentNumber(tx, 'GRN', when)

      // One receipt lot per PO on the receipt, and under it one for each material,
      // numbered here and never typed (services/grnLots): P001-G004-L004-26-27, its
      // buttons P001-G004-L004-01-26-27. Whatever was sent is ignored.
      const poNumberOf = new Map(orders.map((o) => [o.id, o.poNumber]))
      const { lots, poLots } = await lotsForReceipt(tx, {
        grn: { grnNumber, grnDate: when },
        rows: prepared.map((p) => ({ itemId: p.poLine.itemId, poId: poLines.get(p.poLine.id)!.poId, poNumber: poNumberOf.get(poLines.get(p.poLine.id)!.poId)!, accepted: p.accepted })),
      })
      prepared.forEach((p, i) => (p.batchNumber = lots[i]))
      // A single-PO receipt keeps its one lot on the receipt as well, as it always has.
      const ownLot = singlePoId ? poLots.find((l) => l.poId === singlePoId) : undefined

      // The vehicle it came on, kept for this supplier and offered next time (owner, 10 Dec 2026).
      await rememberVehicle(tx, supplierId, data.vehicleNo, req.user?.id ?? null)

      /*
       * The address this delivery's own paperwork is checked against.
       *
       * The order's own address by default when there is one order — that is
       * where it was ordered from and is right most of the time; against several,
       * the supplier's billing address. Only recomputed when this receipt names a
       * different one of the supplier's addresses, the same helper and the same
       * validation the order itself uses: an id that does not belong to this
       * supplier is refused rather than silently printing somebody else's premises.
       */
      const supplierAddress = data.supplierAddressId
        ? await supplierBillingAddress(tx, supplierId, data.supplierAddressId)
        : singlePoId
          ? (first.supplierAddress ?? null)
          : await supplierBillingAddress(tx, supplierId)

      const shippingAddress = data.shippingWarehouseId
        ? await shippingAddressFor(tx, data.shippingWarehouseId)
        : (first.deliveryWarehouse?.address ?? null)

      const created = await tx.gRN.create({
        data: {
          grnNumber,
          lotNo: ownLot?.lotNo ?? null,
          lotSeq: ownLot?.lotSeq ?? 0,
          poId: singlePoId,
          supplierId,
          poLots: { create: poLots.map((l) => ({ poId: l.poId, lotNo: l.lotNo, lotSeq: l.lotSeq })) },
          grnDate: when,
          vehicleNo: data.vehicleNo ?? null,
          supplierAddress,
          shippingAddress,
          // The goods are on the rack the moment this saves. Any other status
          // would be a receipt claiming stock the ledger does not have.
          status: 'ACCEPTED',
          notes: data.notes ?? null,
          // Nothing forces this any more. It is kept because a store keeper who
          // wants to note why a delivery ran over should have somewhere to put
          // it — not because anybody is stopped until they do.
          overReceiptReason: data.overReceiptReason?.trim() || null,

          // The delivery's own paperwork, exactly as it was handed over.
          gateEntryNo: data.gateEntryNo ?? null,
          gateEntryDate: data.gateEntryDate ?? null,
          challanNo: data.challanNo ?? null,
          challanDate: data.challanDate ?? null,
          supplierBillNo: data.supplierBillNo ?? null,
          supplierInvoiceNo: data.supplierInvoiceNo ?? null,
          supplierInvoiceDate: data.supplierInvoiceDate ?? null,
          packageCount: data.packageCount ?? null,
          driverName: data.driverName ?? null,
          formNo: data.formNo ?? null,
          clientName: data.clientName ?? null,
          orderedBy: data.orderedBy ?? null,
          referenceNo: data.referenceNo ?? null,

          // Prints as "Prepared By" on the note. Taken from the session rather
          // than typed, because a signature line somebody can fill in with
          // anybody's name is not a signature line.
          createdById: req.user?.id ?? null,
          lines: {
            create: prepared.map((p) => ({
              poLineId: p.poLine.id,
              itemId: p.poLine.itemId,
              warehouseId: p.warehouseId,
              brandId: shareOf(p.poLine.id, p.warehouseId),
              orderedQty: p.orderedQty,
              receivedQty: p.received,
              rejectedQty: p.rejected,
              acceptedQty: p.accepted,
              batchNumber: p.batchNumber,
              packType: p.packType,
              packUnit: p.packUnit,
              packQtys: p.packQtys,
              packNotes: p.packNotes,
              overReceiptReason: p.overReason,
              uomId: p.uomId,
              uomFactor: p.uomFactor,
              unitRate: p.unitRate,
              amount: p.value,
            })),
          },
        },
      })

      // Each material's lot record and its numbered rolls (services/purchaseRolls).
      await saveGrnRolls(tx, created, await rollsOfLines(tx, created.id, prepared.map((p) => ({ p, old: null }))), req.user?.id ?? null)

      // Only what was accepted becomes stock. Rejected goods never reach the
      // ledger — they are standing at the gate waiting to go back, and booking
      // them in would put stock on the books that nobody can find.
      for (const p of prepared) {
        if (p.accepted <= 0) continue

        await recordMovement(tx, {
          brandId: shareOf(p.poLine.id, p.warehouseId),
          itemId: p.poLine.itemId,
          warehouseId: p.warehouseId,
          transactionType: 'PURCHASE',
          direction: 'IN',
          qty: p.accepted,
          unitRate: p.stockRate,
          batchNumber: p.batchNumber,
          referenceType: 'GRN',
          referenceId: created.id,
          transactionDate: when,
          notes: `${grnNumber} against ${poNumbersText(orders)}`,
        })
      }

      // Every PO on the receipt, each from its own lines.
      await syncReceiptOrders(tx, orders.map((o) => o.id))

      // "Close the rest": what is still due on those lines is not coming. A
      // line with nothing left (or on none of this receipt's POs) is skipped;
      // cancelling this receipt reopens what it closed.
      if (data.closeRest?.length) {
        const toClose = await tx.purchaseOrderLine.findMany({
          where: { id: { in: data.closeRest }, poId: { in: orders.map((o) => o.id) }, shortClosed: false, pendingQty: { gt: 0 } },
          select: { id: true },
        })
        if (toClose.length) {
          await tx.purchaseOrderLine.updateMany({
            where: { id: { in: toClose.map((l) => l.id) } },
            data: {
              shortClosed: true,
              shortCloseReason: data.closeRestReason!.trim(),
              shortClosedAt: new Date(),
              shortClosedById: req.user!.id,
              shortCloseGrnId: created.id,
            },
          })
          closedRest = toClose.length
          await syncReceiptOrders(tx, orders.map((o) => o.id))
        }
      }

      // The draft it finished goes with the receipt (held above).
      if (data.draftId) await tx.grnDraft.delete({ where: { id: data.draftId } })
      return tx.gRN.findUniqueOrThrow({ where: { id: created.id }, include: grnInclude })
    },
  })

  // A repeat of a request already saved: the first receipt, nothing done twice — except the
  // stickers, made again only if the first request saved but failed to make them (they top up).
  if (repeat) {
    const topUp = await autoStickers({ sourceType: 'GRN', sourceId: grn.id }, req.user?.id ?? null)
    if (topUp.count) await rollsFromStickers(grn.id, req.user?.id ?? null)
    res.status(201).json({ success: true, message: `${grn.grnNumber} was already saved.${stickersNote(topUp.count)}`, data: { ...grn, orders: ordersOfReceipt(grn) }, made: topUp })
    return
  }

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'GRN',
    entityId: grn.id,
    after: grn,
  })

  const rejected = grn.lines.reduce((sum, l) => sum + Number(l.rejectedQty), 0)
  // Its stickers, made now by the item rules, ready to print.
  const made = await autoStickers({ sourceType: 'GRN', sourceId: grn.id }, req.user?.id ?? null)
  // A line left to the item's rule ("1 sticker for all"): its stickers are its rolls.
  await rollsFromStickers(grn.id, req.user?.id ?? null)

  res.status(201).json({
    success: true,
    message:
      (rejected > 0
        ? `${grn.grnNumber} saved. ${rejected} was rejected and has not gone into stock.`
        : `${grn.grnNumber} saved and the stock is in.`) +
      (closedRest ? ` The rest of ${closedRest === 1 ? 'one line is' : `${closedRest} lines are`} closed — not coming.` : '') +
      stickersNote(made.count),
    data: { ...grn, orders: ordersOfReceipt(grn) },
    made,
  })
})

/**
 * Correcting a receipt already on the books — quantities, stores and all.
 *
 * Every line is replaced outright: the receipt's own current stock movements
 * are reversed first (an OUT for whatever they put IN), the new lines are
 * checked against the order exactly as a fresh receipt would be, and new
 * movements are recorded for them. Reversing first is also the safety check —
 * `recordMovement` refuses to take stock below zero, so correcting a line
 * down is refused outright if that stock has already left the warehouse,
 * and the whole correction rolls back untouched. Nothing here can leave the
 * ledger holding a movement the document no longer explains.
 */
router.patch('/grn/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = updateGrnSchema.parse(req.body)
  // Typed in the order's pack (2 boxes) or in pieces (1 box and 5 loose: 25
  // pcs); never half a box. From here on every quantity is in pieces.
  if (data.lines) data.lines = await grnLinesToStock(prisma, data.lines)
  const when = data.grnDate ?? new Date()
  let claimNote = ''

  const grn = await prisma.$transaction(async (tx) => {
    await lockRow(tx, 'grn', req.params.id)
    const before = await tx.gRN.findUnique({
      where: { id: req.params.id },
      include: { lines: true },
    })
    if (!before) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')
    // A sample that has issued what this receipt brought in keeps it (samplePool).
    const sampleRequests = await requestsOfGrnLines(tx, before.lines.map((l) => l.id))
    await lockRequests(tx, sampleRequests)
    if (before.status === 'CANCELLED') {
      throw new AppError(
        `${before.grnNumber} is cancelled — raise a fresh receipt rather than correcting this one.`,
        400,
        'ALREADY_CANCELLED'
      )
    }
    /*
     * No blanket refusal here, on purpose — see the line-by-line guards
     * further down, which are the whole of the rule for correcting.
     *
     * This route briefly refused any correction to a receipt a bill had
     * touched. That is the right answer for cancelling and deleting and the
     * wrong one here: it made a part-billed receipt unfixable without first
     * cancelling a bill that was perfectly correct, and reversing any payment
     * against it. Correcting is allowed as long as every posted document is
     * still true afterwards, which is exactly what those guards test.
     *
     * A quality check is the exception: it moved rejected goods out of this
     * receipt's godowns on the strength of these quantities, so the check
     * comes off before the receipt changes under it.
     */
    await refuseIfInspected(tx, before, 'corrected')
    // The receipt's POs are fixed by the receipt — one, or several booked with Book GRN
    // (owner, 11 Dec 2026). Locked and checked as at saving; a deleted or cancelled PO stops it,
    // and a PO left with nothing received is refused, as when booking.
    const { orders, poLines, singlePoId } = await loadReceiptOrders(tx, {
      poIds: await receiptOrderIds(tx, before),
      lines: data.lines,
      correcting: true,
    })
    const first = orders[0]
    // A correction keeps its own challan, never takes another receipt's (one challan = one GRN).
    // Only a challan it changes is checked: two receipts booked on one challan before the rule
    // (11 Dec 2026) are left alone, and each stays correctable.
    if (challanKey(data.challanNo ?? '') !== challanKey(before.challanNo ?? '')) {
      await assertChallanFree(tx, { supplierId: before.supplierId, challanNo: data.challanNo, exceptGrnId: before.id })
    }

    // What this receipt booked on each order line before the correction, so a
    // correction that adds nothing to a closed line is not taken as more goods.
    const ownReceived = new Map<string, number>()
    for (const line of before.lines) {
      if (!line.poLineId) continue
      ownReceived.set(line.poLineId, round3((ownReceived.get(line.poLineId) ?? 0) + Number(line.receivedQty)))
    }

    const packRule = await packDefaults([...poLines.values()].map((l) => l.itemId))
    const { prepared } = prepareGrnLines(
      poLines,
      data.lines,
      { grnId: before.id, received: ownReceived },
      (id) => packRule.get(id)?.tracked !== false
    )

    // Cutting a line down takes stock back out: only what of it has not
    // already been issued or sent on can come back.
    const cut = new Map<string, number>()
    for (const line of before.lines) {
      const k = `${line.itemId}|${line.warehouseId}`
      cut.set(k, (cut.get(k) ?? 0) + Number(line.acceptedQty))
    }
    for (const p of prepared) {
      const k = `${p.poLine.itemId}|${p.warehouseId}`
      cut.set(k, (cut.get(k) ?? 0) - p.accepted)
    }
    await assertStockUnused(tx, {
      referenceId: before.id,
      label: before.grnNumber,
      take: new Map([...cut].filter(([, q]) => q > 0.0005)),
      suggestion: 'Correct it to no less than what is still in the store, or return the rest with a purchase return.',
    })

    // The old lines come out, the corrected ones go back in. Both happen now:
    // a correction is entered today, whatever day the receipt is dated, and
    // the receipt's own stickers are put right after, below.
    for (const line of before.lines) {
      const accepted = Number(line.acceptedQty)
      if (accepted <= 0) continue
      await recordMovement(tx, {
        brandId: line.brandId,
        itemId: line.itemId,
        warehouseId: line.warehouseId,
        transactionType: 'RETURN',
        direction: 'OUT',
        qty: accepted,
        referenceType: 'GRN_EDITED',
        referenceId: before.id,
        // Out of the same lot it went in as, so each lot's stock still adds up.
        batchNumber: line.batchNumber,
        transactionDate: new Date(),
        notes: `${before.grnNumber} corrected: ${data.editReason}`,
        stickers: 'caller',
        earlierDate: 'move-up',
        ignoreReservations: true,
      })
    }

    await assertWarehousesUsable(tx, [...new Set(prepared.map((p) => p.warehouseId))])
    await assertGrnSampleStores(tx, prepared)

    const supplierAddress = data.supplierAddressId
      ? await supplierBillingAddress(tx, before.supplierId, data.supplierAddressId)
      : singlePoId
        ? (first.supplierAddress ?? null)
        : (before.supplierAddress ?? null)
    const shippingAddress = data.shippingWarehouseId
      ? await shippingAddressFor(tx, data.shippingWarehouseId)
      : (first.deliveryWarehouse?.address ?? null)

    /*
     * Diffed rather than replaced outright.
     *
     * This used to delete every line and write fresh ones, which gave each a
     * new id — and a bill line points at a receipt line by id. Under the old
     * set-null foreign key that silently orphaned the bill; under the restrict
     * key it would now refuse the edit outright, which would mean a receipt
     * could not have its vehicle number corrected once it had been billed.
     *
     * So a line still on the receipt keeps its identity and is updated in
     * place. Only a line genuinely gone is deleted, and a line a bill is
     * holding cannot go at all.
     */
    const billed = await billedByGrnLine(
      tx,
      before.lines.map((l) => l.id)
    )

    const oldByKey = new Map(
      before.lines.map((l) => [grnLineKey(l.poLineId, l.warehouseId, l.batchNumber), l])
    )
    const matchedOldIds = new Set<string>()
    const shareOf = await grnShares(tx, prepared.map((p) => ({ poLineId: p.poLine.id, warehouseId: p.warehouseId })))
    const pairs = prepared.map((p) => {
      const old = oldByKey.get(grnLineKey(p.poLine.id, p.warehouseId, p.batchNumber))
      if (old && !matchedOldIds.has(old.id)) {
        matchedOldIds.add(old.id)
        return { prepared: p, old }
      }
      return { prepared: p, old: null }
    })

    /*
     * Lots are never changed (lib/lotNumber). A material the receipt already
     * has on a PO keeps its lot, on every row of it; one new to it gets the next
     * number under that PO's lot on the receipt (services/grnLots) — never a
     * number given before, even to a line since taken off. A receipt from before
     * lots were numbered gets its own lot only when a new material needs one.
     * Whatever was sent is ignored.
     */
    const poLotsBefore = await tx.grnPoLot.findMany({ where: { grnId: before.id }, select: { poId: true, lotNo: true, lotSeq: true } })
    // Saved or corrected by the code from before Book GRN: no PO lot row, or one behind the
    // receipt's own count. The receipt's lot and count win, so no material number is given twice.
    if (before.poId && before.lotNo) {
      const own = poLotsBefore.find((l) => l.poId === before.poId)
      if (!own) poLotsBefore.push({ poId: before.poId, lotNo: before.lotNo, lotSeq: before.lotSeq })
      else own.lotSeq = Math.max(own.lotSeq, before.lotSeq)
    }
    const keptLots = new Map<string, string>()
    for (const l of before.lines) {
      const linePo = l.poLineId ? poLines.get(l.poLineId)?.poId : undefined
      if (linePo && l.batchNumber && Number(l.acceptedQty) > 0 && !keptLots.has(`${linePo}|${l.itemId}`)) keptLots.set(`${linePo}|${l.itemId}`, l.batchNumber)
    }
    const poNumberOf = new Map(orders.map((o) => [o.id, o.poNumber]))
    const { lots, poLots } = await lotsForReceipt(tx, {
      grn: { grnNumber: before.grnNumber, grnDate: before.grnDate },
      rows: prepared.map((p) => {
        const linePo = poLines.get(p.poLine.id)!.poId
        return { itemId: p.poLine.itemId, poId: linePo, poNumber: poNumberOf.get(linePo)!, accepted: p.accepted }
      }),
      existing: { poLots: poLotsBefore, kept: keptLots },
    })
    prepared.forEach((p, i) => (p.batchNumber = lots[i]))
    const ownLot = singlePoId ? poLots.find((l) => l.poId === singlePoId) : undefined

    /*
     * What a live claim will not allow, line by line.
     *
     * This is the whole of the rule for correcting, and it is deliberately
     * narrower than the rule for cancelling or deleting. The accounting test
     * is not "has anything been billed" — it is "does the correction leave
     * every posted document still true". A receipt billed for 400 of the
     * 1,000 that arrived can have the other 600 fixed without touching that
     * invoice, because nothing on the invoice changes. Refusing it would
     * force a clerk to cancel a correct bill — and, if it had been paid,
     * reverse a correct payment — to repair a typing mistake that has
     * nothing to do with either. That trade is how corrections stop being
     * made at all and the stock ledger quietly drifts instead.
     *
     * So two things are refused, and only these two: taking away a line some
     * document is built on, and cutting a line below what has already been
     * claimed off it. Both would leave a posted document pointing at goods
     * that are no longer recorded as arriving.
     *
     * Cancelling and deleting stay blocked outright, because neither can be
     * made safe this way: they take the whole receipt out from under every
     * bill and note on it at once.
     */
    const noted = await notedQtyByGrnLine(
      tx,
      before.lines.map((l) => l.id)
    )
    // What a bill claims beyond the goods is already claimed back on its shortage
    // note, so the receipt only has to hold up the rest.
    const claimedBack = await liveShortfallByGrnLine(tx, before.lines.map((l) => l.id))

    for (const line of before.lines) {
      const claim = billed.get(line.id)
      const notedQty = noted.get(line.id) ?? 0
      const claimedQty = Math.max(round3((claim?.qty ?? 0) - (claimedBack.get(line.id) ?? 0)), notedQty)
      if (claimedQty <= 0) continue

      const match = pairs.find((pair) => pair.old?.id === line.id)
      const lineItem = poLines.get(line.poLineId ?? '')?.item
      const itemName = lineItem ? itemInWords(lineItem) : 'That item'
      // Named by whichever document is actually holding it, so the message
      // points at the thing that has to be dealt with.
      const heldBy = claim?.bills.length
        ? claim.bills.join(' and ')
        : 'a note raised against this receipt'

      if (!match) {
        throw new AppError(
          `${itemName} is on ${heldBy} for ${claimedQty}. Take it off that document before removing it from this receipt.`,
          400,
          'GRN_LINE_BILLED'
        )
      }
      // Compared against what was *delivered*, not what was accepted — a bill
      // is free to claim the rejected part of a delivery too, so correcting
      // the received quantity down is what would leave it over-claimed.
      if (round3(match.prepared.received) < claimedQty) {
        throw new AppError(
          `${itemName} is claimed at ${claimedQty} on ${heldBy}, so this receipt cannot be corrected down to ${round3(match.prepared.received)} received. Put that document right first.`,
          400,
          'GRN_BELOW_BILLED'
        )
      }
    }

    const goneIds = before.lines.filter((l) => !matchedOldIds.has(l.id)).map((l) => l.id)
    // Their lot records go too, once no line is in them.
    const goneLots = before.lines.filter((l) => !matchedOldIds.has(l.id)).map((l) => l.lotId as string)
    if (goneIds.length) await tx.gRNLine.deleteMany({ where: { id: { in: goneIds } } })

    // Lines packed differently now: their stickers are made again below.
    const repacked: string[] = []
    // A line with rolls is corrected roll by roll below (services/purchaseRolls), not here.
    const withRolls = new Set(
      (await tx.gRNRoll.groupBy({ by: ['lineId'], where: { lineId: { in: before.lines.map((l) => l.id) } } })).map((r) => r.lineId)
    )
    for (const { prepared: p, old } of pairs) {
      if (!old) continue
      const share = shareOf(p.poLine.id, p.warehouseId)
      await tx.gRNLine.update({
        where: { id: old.id },
        data: {
          brandId: share,
          orderedQty: p.orderedQty,
          receivedQty: p.received,
          rejectedQty: p.rejected,
          acceptedQty: p.accepted,
          batchNumber: p.batchNumber,
          packType: p.packType,
          packUnit: p.packUnit,
          packQtys: p.packQtys,
          packNotes: p.packNotes,
          overReceiptReason: p.overReason,
          uomId: p.uomId,
          uomFactor: p.uomFactor,
          unitRate: p.unitRate,
          amount: p.value,
        },
      })
      const oldPacks = old.packQtys.map((q) => round3(Number(q))).join(',')
      if (withRolls.has(old.id)) {
        // Roll by roll, after the rolls are saved.
      } else if (p.packQtys.length && (oldPacks !== p.packQtys.join(',') || old.packType !== p.packType)) repacked.push(old.id)
      // Only a package's note changed, its sizes the same: its sticker record
      // takes the new note, in the same order, and no sticker is made again.
      else if (p.packQtys.length && (old.packNotes ?? []).join('\u0001') !== p.packNotes.join('\u0001')) {
        const made = await tx.stockPackage.findMany({ where: { grnLineId: old.id, sourceType: 'GRN', status: { not: 'VOID' } }, orderBy: { code: 'asc' }, select: { id: true } })
        for (const [i, pk] of made.entries()) await tx.stockPackage.update({ where: { id: pk.id }, data: { notes: p.packNotes[i] || null } })
      }
      // Only the unit's name changed ("Lump" to "Drum"): its stickers take the new name.
      if (p.packQtys.length && !repacked.includes(old.id) && (old.packUnit ?? null) !== p.packUnit) {
        await tx.stockPackage.updateMany({ where: { grnLineId: old.id, status: { not: 'VOID' } }, data: { packUnit: p.packUnit } })
      }
      // Its stickers carry the share the corrected line is on.
      if ((old.brandId ?? null) !== share) {
        await tx.stockPackage.updateMany({ where: { grnLineId: old.id, status: 'IN_STOCK' }, data: { brandId: share } })
      }
      // A lot corrected is corrected on the line's stickers too.
      if ((old.batchNumber ?? null) !== p.batchNumber) {
        await tx.stockPackage.updateMany({ where: { grnLineId: old.id, status: { not: 'VOID' } }, data: { lotNo: p.batchNumber } })
      }
    }

    // A vehicle number corrected to another vehicle: that one is kept for the supplier too.
    if (data.vehicleNo && vehicleKeyOf(data.vehicleNo) !== vehicleKeyOf(before.vehicleNo ?? '')) {
      await rememberVehicle(tx, before.supplierId, data.vehicleNo, req.user?.id ?? null)
    }

    // Each PO's lot on the receipt, with the last material number it has given.
    for (const l of poLots) {
      await tx.grnPoLot.upsert({
        where: { grnId_poId: { grnId: before.id, poId: l.poId } },
        update: { lotSeq: l.lotSeq },
        create: { grnId: before.id, poId: l.poId, lotNo: l.lotNo, lotSeq: l.lotSeq },
      })
    }

    await tx.gRN.update({
      where: { id: before.id },
      data: {
        // A single-PO receipt keeps its one lot on the receipt too, as it always has.
        lotNo: ownLot?.lotNo ?? before.lotNo,
        lotSeq: ownLot?.lotSeq ?? before.lotSeq,
        grnDate: when,
        vehicleNo: data.vehicleNo ?? null,
        supplierAddress,
        shippingAddress,
        notes: data.notes
          ? `${data.notes}\n(corrected: ${data.editReason})`
          : `(corrected: ${data.editReason})`,
        overReceiptReason: data.overReceiptReason?.trim() || null,
        gateEntryNo: data.gateEntryNo ?? null,
        gateEntryDate: data.gateEntryDate ?? null,
        challanNo: data.challanNo ?? null,
        challanDate: data.challanDate ?? null,
        supplierBillNo: data.supplierBillNo ?? null,
        supplierInvoiceNo: data.supplierInvoiceNo ?? null,
        supplierInvoiceDate: data.supplierInvoiceDate ?? null,
        packageCount: data.packageCount ?? null,
        driverName: data.driverName ?? null,
        formNo: data.formNo ?? null,
        clientName: data.clientName ?? null,
        orderedBy: data.orderedBy ?? null,
        referenceNo: data.referenceNo ?? null,
        lines: {
          create: pairs
            .filter((pair) => !pair.old)
            .map(({ prepared: p }) => ({
              poLineId: p.poLine.id,
              itemId: p.poLine.itemId,
              warehouseId: p.warehouseId,
              brandId: shareOf(p.poLine.id, p.warehouseId),
              orderedQty: p.orderedQty,
              receivedQty: p.received,
              rejectedQty: p.rejected,
              acceptedQty: p.accepted,
              batchNumber: p.batchNumber,
              packType: p.packType,
              packUnit: p.packUnit,
              packQtys: p.packQtys,
              packNotes: p.packNotes,
              overReceiptReason: p.overReason,
              uomId: p.uomId,
              uomFactor: p.uomFactor,
              unitRate: p.unitRate,
              amount: p.value,
            })),
        },
      },
    })

    // Lot records and rolls (services/purchaseRolls). An old line whose packages
    // are as they were keeps none; a line taken off takes its lot with it.
    /*
     * Roll by roll (owner, 10 Dec 2026): a roll resized or taken off loses its
     * sticker and the resized or new ones get stickers below; the rest keep
     * theirs. A roll already used in the store is refused.
     */
    const userId = req.user?.id ?? null
    const rollChange = await saveGrnRolls(tx, before, await rollsOfLines(tx, before.id, pairs.map(({ prepared: p, old }) => ({ p, old }))), userId, {
      beforeRemove: async (ids) => {
        await assertRollsUnused(tx, ids)
        await withdrawRollStickers(tx, before, ids, userId)
      },
    })
    await assertRollsUnused(tx, rollChange.resized)
    await withdrawRollStickers(tx, before, rollChange.resized, userId)
    // Only the rolls whose details changed: a note typed on a sticker stays.
    await refreshRollNotes(tx, rollChange.detailsChanged)
    // An older line given rolls with its packages as they were: its stickers are its rolls.
    await linkStickersToRolls(
      tx,
      pairs.filter(({ old }) => old && !withRolls.has(old.id) && !repacked.includes(old.id)).map(({ old }) => old!.id)
    )
    await dropLooseGrnLots(tx, goneLots)

    for (const p of prepared) {
      if (p.accepted <= 0) continue
      await recordMovement(tx, {
        brandId: shareOf(p.poLine.id, p.warehouseId),
        itemId: p.poLine.itemId,
        warehouseId: p.warehouseId,
        transactionType: 'PURCHASE',
        direction: 'IN',
        qty: p.accepted,
        unitRate: p.stockRate,
        batchNumber: p.batchNumber,
        referenceType: 'GRN',
        referenceId: before.id,
        transactionDate: when,
        notes: `${before.grnNumber} against ${poNumbersText(orders)} (corrected)`,
        earlierDate: 'move-up',
      })
    }

    await syncReceiptOrders(tx, orders.map((o) => o.id))
    // No line keeps stickers for more than it now brought in, and a line
    // packed differently has its stickers made again from its packages.
    await trimGrnStickers(tx, before, req.user?.id ?? null)
    await repackGrnStickers(tx, before, repacked, req.user?.id ?? null)
    await assertPoolsHold(tx, sampleRequests, `Correcting ${before.grnNumber}`)

    // More counted in on a line a shortage note claims back: those may be the
    // very goods, so the answer names the note (nothing is undone for them).
    const raised = [...new Set(data.lines.map((l) => l.poLineId))].filter((id) => {
      const now = round3(data.lines.filter((l) => l.poLineId === id).reduce((s, l) => s + Number(l.receivedQty), 0))
      return now > (ownReceived.get(id) ?? 0) + 0.0005
    })
    const claims = await liveShortClaimsByPoLine(tx, raised)
    claimNote = [...claims.values()]
      .flat()
      .map((c) => ` ${c.noteNumber} claims ${c.qty} of this — cancel it if these are those goods.`)
      .join('')

    return tx.gRN.findUniqueOrThrow({ where: { id: before.id }, include: grnInclude })
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'GRN',
    entityId: grn.id,
    after: grn,
  })

  // And any it is now short of, made the usual way.
  const made = await autoStickers({ sourceType: 'GRN', sourceId: grn.id }, req.user?.id ?? null)
  // A line left to the item's rule on this correction: its stickers are its rolls.
  await rollsFromStickers(grn.id, req.user?.id ?? null)
  res.json({ success: true, message: `${grn.grnNumber} corrected.${claimNote}${stickersNote(made.count)}`, data: grn, made })
})

/**
 * Removing a receipt for good — not the ordinary undo.
 *
 * Cancelling reverses the stock and keeps the document, which is what a
 * stock audit wants to find later. This is for the receipt that should not
 * exist at all — a duplicate, a test row, an order picked by mistake — and it
 * takes the stock movement with it if one was ever made, the same reversal
 * `recordMovement` enforces everywhere else: if that stock has already left
 * the warehouse, the reversal is refused and nothing is deleted.
 *
 * Refused outright if a purchase bill has been matched against this receipt —
 * the bill's own line still needs something to point at, and the fix there is
 * to unmatch it first, not to have the receipt vanish out from under it.
 */
router.delete('/grn/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const { reason } = deleteGrnSchema.parse(req.body ?? {})

  const before = await prisma.$transaction(async (tx) => {
    await lockRow(tx, 'grn', req.params.id)
    const grn = await tx.gRN.findUnique({ where: { id: req.params.id }, include: { lines: true } })
    if (!grn) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')
    // Its POs, found before its lines go (a Book GRN receipt has several), and locked so a
    // receipt saved at the same moment on one of them is counted after this, not lost.
    const orderIds = await receiptOrderIds(tx, grn)
    for (const id of [...orderIds].sort()) await lockRowNoKey(tx, 'purchaseOrder', id)
    // Found before its lines go: a sample that issued them keeps them (samplePool).
    const sampleRequests = await requestsOfGrnLines(tx, grn.lines.map((l) => l.id))
    await lockRequests(tx, sampleRequests)

    // Asked as a question rather than left to the foreign key to answer. The
    // key does refuse — `PurchaseInvoiceLine.grnLineId` is Restrict — but it
    // refuses after the stock has been written back out inside this
    // transaction, and it refuses with a constraint code that has to be
    // recognised and translated. Asking first means the receipt is never
    // unwound in the first place, and the refusal can name the bill.
    await refuseIfClaimed(tx, grn, 'deleted')
    await refuseIfInspected(tx, grn, 'deleted')

    if (grn.status !== 'CANCELLED') await assertStockUnused(tx, { referenceId: grn.id, label: grn.grnNumber })

    // Its stickers come off with it, first, so taking the stock out does not
    // take another receipt's stickers down in their place.
    await withdrawStickers(tx, { type: 'GRN', id: grn.id, ref: grn.grnNumber }, reason ? `${grn.grnNumber} deleted: ${reason}` : `${grn.grnNumber} deleted`, req.user?.id ?? null)

    if (grn.status !== 'CANCELLED') {
      for (const line of grn.lines) {
        const accepted = Number(line.acceptedQty)
        if (accepted <= 0) continue
        await recordMovement(tx, {
          brandId: line.brandId,
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          transactionType: 'RETURN',
          direction: 'OUT',
          qty: accepted,
          referenceType: 'GRN_DELETED',
          referenceId: grn.id,
          batchNumber: line.batchNumber, // out of the lot it went in as
          transactionDate: new Date(),
          notes: reason ? `${grn.grnNumber} deleted: ${reason}` : `${grn.grnNumber} deleted`,
          earlierDate: 'move-up',
        })
      }
    }

    // Lines it closed with "Close the rest" are waited for again (the delete
    // would only blank the link and leave them closed).
    await reopenLinesClosedBy(tx, { grnId: grn.id })

    try {
      await tx.gRN.delete({ where: { id: grn.id } })
      // Its rolls went with its lines; its lot records go too.
      await dropLooseGrnLots(tx, grn.lines.map((l) => l.lotId as string))
      // The newest receipt gives its number back (27 Nov 2026; lib/numberSeries).
      await releaseDocumentNumber(tx, 'GRN', grn.grnNumber)
    } catch (err) {
      if (err instanceof Error && err.name === 'PrismaClientKnownRequestError') {
        const code = (err as unknown as { code?: string }).code
        if (code === 'P2003') {
          throw new AppError(
            `${grn.grnNumber} has a bill matched against it — remove it from that bill first.`,
            400,
            'GRN_BILLED'
          )
        }
      }
      throw err
    }

    await syncReceiptOrders(tx, orderIds)
    await assertPoolsHold(tx, sampleRequests, `Deleting ${grn.grnNumber}`)

    // Its POs on the audit record, so each PO's history still shows it was deleted.
    return { ...grn, orderIds }
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'GRN',
    entityId: before.id,
    before,
  })

  res.json({ success: true, message: `${before.grnNumber} deleted for good.` })
})

// —— Files kept against a receipt ——
//
// The same three-step pattern as a purchase order's own attachments: ask for
// a link, send the file straight to storage, then tell us it landed. Optional
// throughout — a receipt saves with nothing attached, and the challan or the
// supplier's invoice can be scanned in afterwards.

const grnAttachmentInclude = {
  uploadedBy: { select: { id: true, name: true } },
}

router.get('/grn/:id/attachments', requirePermission(MODULE, 'view'), async (req, res) => {
  const rows = await prisma.gRNAttachment.findMany({
    where: { grnId: req.params.id },
    include: grnAttachmentInclude,
    orderBy: { createdAt: 'asc' },
  })
  res.json({ success: true, data: rows })
})

router.post(
  '/grn/:id/attachments/upload-url',
  requirePermission(MODULE, 'edit'),
  async (req, res) => {
    const { fileName, sizeBytes } = z
      .object({
        fileName: z.string().min(1, 'The file needs a name').max(255),
        sizeBytes: z
          .number()
          .int()
          .positive('That file is empty')
          .max(MAX_FILE_BYTES, `Files have to be ${MAX_FILE_BYTES / 1024 / 1024}MB or smaller`),
      })
      .parse(req.body)

    const grn = await prisma.gRN.findUnique({
      where: { id: req.params.id },
      select: { id: true, grnNumber: true },
    })
    if (!grn) throw new AppError('Goods receipt not found', 404, 'NOT_FOUND')

    const already = await prisma.gRNAttachment.count({ where: { grnId: grn.id } })
    if (already >= MAX_FILES_PER_DOCUMENT) {
      throw new AppError(
        `${grn.grnNumber} already has ${MAX_FILES_PER_DOCUMENT} files. Remove one before adding another.`,
        409,
        'TOO_MANY_FILES'
      )
    }

    const path = storagePathFor('grn', grn.id, fileName)
    const { uploadUrl } = await signedUploadUrl(path)

    res.json({ success: true, data: { uploadUrl, storagePath: path, fileName, sizeBytes } })
  }
)

router.post(
  '/grn/:id/attachments',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { fileName, storagePath } = z
      .object({
        fileName: z.string().min(1).max(255),
        storagePath: z.string().min(1),
      })
      .parse(req.body)

    const grn = await prisma.gRN.findUnique({ where: { id: req.params.id }, select: { id: true } })
    if (!grn) throw new AppError('Goods receipt not found', 404, 'NOT_FOUND')

    if (!storagePath.startsWith(`grn/${grn.id}/`)) {
      throw new AppError('That file does not belong to this receipt', 400, 'WRONG_DOCUMENT')
    }

    const { sizeBytes, mimeType } = await statObject(storagePath)
    if (sizeBytes > MAX_FILE_BYTES) {
      await removeObject(storagePath).catch(() => {})
      throw new AppError(
        `That file is ${(sizeBytes / 1024 / 1024).toFixed(1)}MB. The limit is ${MAX_FILE_BYTES / 1024 / 1024}MB.`,
        400,
        'FILE_TOO_LARGE'
      )
    }

    const attachment = await prisma.gRNAttachment.create({
      data: {
        grnId: grn.id,
        fileName,
        storagePath,
        mimeType,
        sizeBytes,
        uploadedById: req.user!.id,
      },
      include: grnAttachmentInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'GRNAttachment',
      entityId: attachment.id,
      after: attachment,
    })

    res.status(201).json({ success: true, data: attachment })
  }
)

router.get('/grn-attachments/:id/link', requirePermission(MODULE, 'view'), async (req, res) => {
  const file = await prisma.gRNAttachment.findUnique({ where: { id: req.params.id } })
  if (!file) throw new AppError('That file is no longer here', 404, 'NOT_FOUND')

  res.json({
    success: true,
    data: { url: await signedDownloadUrl(file.storagePath), fileName: file.fileName },
  })
})

router.delete(
  '/grn-attachments/:id',
  requirePermission(MODULE, 'delete'),
  async (req: AuthRequest, res) => {
    const file = await prisma.gRNAttachment.findUnique({
      where: { id: req.params.id },
      include: grnAttachmentInclude,
    })
    if (!file) throw new AppError('That file is no longer here', 404, 'NOT_FOUND')

    await prisma.gRNAttachment.delete({ where: { id: file.id } })
    await removeObject(file.storagePath).catch(() => {})

    await writeAuditLog(req, {
      module: MODULE,
      action: 'DELETE',
      entityType: 'GRNAttachment',
      entityId: file.id,
      before: file,
    })

    res.json({ success: true, message: `${file.fileName} removed.` })
  }
)

/**
 * Cancelling a receipt.
 *
 * Takes the stock back out and gives the quantity back to the order. If any of
 * it has already been issued the stock service refuses and says how much is
 * actually left, which is the right answer — the goods are gone, and pretending
 * otherwise would leave the rack and the book disagreeing.
 */
router.patch(
  '/grn/:id/cancel',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { reason } = cancelGrnSchema.parse(req.body ?? {})
    let reopened: Awaited<ReturnType<typeof reopenLinesClosedBy>> = []

    const after = await prisma.$transaction(async (tx) => {
      await lockRow(tx, 'grn', req.params.id)
      const before = await tx.gRN.findUnique({
        where: { id: req.params.id },
        include: { lines: true },
      })
      if (!before) throw new AppError('That goods receipt does not exist', 404, 'NOT_FOUND')
      // A sample that has issued what this receipt brought in keeps it (samplePool).
      const sampleRequests = await requestsOfGrnLines(tx, before.lines.map((l) => l.id))
      await lockRequests(tx, sampleRequests)

      if (before.status === 'CANCELLED') {
        throw new AppError(`${before.grnNumber} is already cancelled.`, 400, 'ALREADY_CANCELLED')
      }
      // Checked before a single movement is written. This route had no billing
      // guard of any kind: a billed, paid receipt could be cancelled here and
      // the stock taken back out from under an invoice the supplier had
      // already been paid for.
      await refuseIfClaimed(tx, before, 'cancelled')
      await refuseIfInspected(tx, before, 'cancelled')
      await assertStockUnused(tx, { referenceId: before.id, label: before.grnNumber })

      // Its stickers come off with it, first, so taking the stock out does not
      // take another receipt's stickers down in their place.
      await withdrawStickers(tx, { type: 'GRN', id: before.id, ref: before.grnNumber }, `${before.grnNumber} cancelled: ${reason}`, req.user?.id ?? null)

      for (const line of before.lines) {
        const accepted = Number(line.acceptedQty)
        if (accepted <= 0) continue

        await recordMovement(tx, {
          brandId: line.brandId,
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          transactionType: 'RETURN',
          direction: 'OUT',
          qty: accepted,
          referenceType: 'GRN_CANCELLED',
          referenceId: before.id,
          batchNumber: line.batchNumber, // out of the lot it went in as
          transactionDate: new Date(),
          notes: `${before.grnNumber} cancelled: ${reason}`,
          earlierDate: 'move-up',
        })
      }

      const cancelled = await tx.gRN.update({
        where: { id: before.id },
        data: {
          status: 'CANCELLED',
          notes: `${before.notes ? before.notes + '\n' : ''}Cancelled: ${reason}`,
        },
        include: grnInclude,
      })

      // Lines it closed with "Close the rest" are waited for again. Its POs are locked first, so a
      // receipt saved at the same moment on one of them is counted after this, not lost.
      const cancelledOn = await receiptOrderIds(tx, before)
      for (const id of [...cancelledOn].sort()) await lockRowNoKey(tx, 'purchaseOrder', id)
      reopened = await reopenLinesClosedBy(tx, { grnId: before.id })
      await syncReceiptOrders(tx, cancelledOn)
      await assertPoolsHold(tx, sampleRequests, `Cancelling ${before.grnNumber}`)

      return cancelled
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'GRN',
      entityId: after.id,
      after,
    })

    res.json({
      success: true,
      message: `${after.grnNumber} cancelled and the stock taken back out.${reopenedInWords(reopened)}`,
      data: after,
    })
  }
)

// ── Purchase bills ──────────────────────────────────────────────────────────
//
// The supplier's tax invoice, booked into our books. Two numbers live on it and
// they are not interchangeable: `supplierInvoiceNo` is printed on their paper
// and is what a GST officer matches against; `billNumber` is ours and comes
// from the number series.
//
// The point of this document is the three-way match. A bill is only payable for
// goods that were ordered and actually arrived, so every line that names a
// receipt line is checked against what was accepted there.

const billInclude = {
  supplier: {
    select: {
      id: true,
      name: true,
      code: true,
      gstin: true,
      stateCode: true,
      address: true,
      city: true,
      state: true,
      pincode: true,
      phone: true,
      email: true,
      isMsme: true,
      creditDays: true,
    },
  },
  /*
   * The order's own paperwork travels with the bill.
   *
   * A bill is checked against the quotation that was agreed and the challan
   * that came off the lorry, and neither is attached to the bill itself —
   * they live on the order and the receipt. Carrying them here saves opening
   * two more screens to answer one question.
   */
  po: {
    select: {
      id: true,
      poNumber: true,
      attachments: {
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true },
      },
    },
  },
  createdBy: { select: { id: true, name: true } },
  tdsSectionRef: { select: { id: true, section: true, label: true } },
  warehouse: { select: { id: true, name: true, code: true } },
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      // `isService` and the item's category group tell the bill window whether
      // a bill is an expense — the same rule the lists use (lib/billKind).
      poLine: { select: { id: true, poId: true, qty: true, po: { select: { isService: true, poNumber: true } } } },
      // The pack the line was billed in (qty is in pieces).
      uom: { select: { id: true, symbol: true, decimalPlaces: true } },
      item: {
        select: {
          id: true,
          code: true,
          name: true,
          hsnCode: true,
          // The bill, its list row and its print say which design and colour was billed.
          ...ITEM_SHADE,
          uom: { select: { symbol: true } },
          category: { select: { itemGroup: true, parent: { select: { itemGroup: true } } } },
        },
      },
      grnLine: {
        select: {
          id: true,
          receivedQty: true,
          acceptedQty: true,
          rejectedQty: true,
          unitRate: true,
          // The PO this receipt line was on: a Book GRN receipt holds several.
          poLine: { select: { po: { select: { poNumber: true } } } },
          grn: {
            select: {
              id: true,
              grnNumber: true,
              attachments: {
                select: {
                  id: true,
                  fileName: true,
                  mimeType: true,
                  sizeBytes: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      },
    },
  },
  charges: {
    include: {
      chargeType: { select: { id: true, name: true } },
      hsnCode: { select: { id: true, code: true, description: true, gstRate: true } },
    },
  },
  /*
   * What has been paid against the bill, and what has been claimed back from
   * the supplier on it.
   *
   * Both belong here rather than on a screen of their own. A bill is only
   * half a story without them — the question anybody actually asks is "what
   * do we still owe on this, and did we dispute any of it".
   */
  payments: {
    orderBy: { paymentDate: 'desc' as const },
    select: {
      id: true,
      paymentNumber: true,
      paymentDate: true,
      amount: true,
      tdsAmount: true,
      mode: true,
      referenceNo: true,
      chequeNo: true,
      chequeDate: true,
      status: true,
      reversedAt: true,
      reversalReason: true,
      createdBy: { select: { id: true, name: true } },
    },
  },
  /*
   * The debit and credit notes raised against this bill.
   *
   * Cancelled and rejected ones are left out: they claim nothing and adjust
   * nothing, and a bill detail listing four notes of which two are void reads
   * as though the supplier is being chased twice.
   */
  adjustments: {
    where: { status: { notIn: ['CANCELLED', 'REJECTED'] } },
    orderBy: { noteDate: 'desc' as const },
    select: {
      id: true,
      noteNumber: true,
      docType: true,
      issuedBy: true,
      gstTreatment: true,
      noteDate: true,
      reason: true,
      reasonNote: true,
      effect: true,
      supplierDocNo: true,
      taxableAmount: true,
      totalAmount: true,
      status: true,
    },
  },
} satisfies Prisma.PurchaseInvoiceInclude

/**
 * Advances set off against a bill (Supplier Advances, final review 24 Dec
 * 2026), for the bill's own screen: its Payment History lists each beside the
 * payments, so the rows there account for all of "Paid so far". Added only
 * where a bill is read to be shown — the bills list the screen opens a bill
 * from, and one bill on its own — never to what a save returns or the audit
 * trail keeps, which stay as they were. An empty list on a bill never set off
 * against.
 */
const billSetOffsInclude = {
  advanceSetOffs: {
    select: { id: true, amount: true, setOffDate: true, payment: { select: { paymentNumber: true } } },
    orderBy: { setOffDate: 'asc' as const },
  },
} satisfies Prisma.PurchaseInvoiceInclude

/**
 * Prices a bill, with the one shared calculation the purchase order and the
 * bill screen use (`priceDocument`), so an order and the bill raised from it
 * come to the same figures for the same goods and charges.
 *
 * Differs from an order in three ways that all cost money if they are missed:
 * charges carry their own GST and cannot be folded into the goods value;
 * reverse charge means the tax is ours to pay rather than the supplier's, so it
 * is recorded but never added to what they are paid; and TDS is withheld from
 * the payment while still settling the bill in full.
 *
 * What comes back keeps the meaning the bill's columns have always had:
 * `subtotal` is the lines after their own discounts, `discount` the bill-level
 * discount taken, and `taxable` is everything GST is worked out on — the goods
 * after every discount plus the charges.
 */
function priceBill(opts: {
  lines: BillLineInput[]
  /** Each with its GST settled — see `resolveBillCharges`. */
  charges: ResolvedCharge[]
  discountAmount: number
  split: GstSplit
  isReverseCharge: boolean
  tdsRate: number
  /** TDS typed by hand. Left out, it is worked out from the rate. */
  tdsAmount?: number | null
}) {
  const priced = priceDocument({
    lines: opts.lines.map((l) => ({
      qty: l.qty,
      rate: l.unitPrice,
      discountPct: pct2(l.discount),
      gstRate: l.gstRate ?? 0,
    })),
    // Discount comes off before tax — see the business rules.
    orderDiscount: opts.discountAmount,
    charges: opts.charges.map((c) => ({ key: c.chargeTypeId, amount: c.amount, gstRate: c.gstRate, config: c.config })),
    split: opts.split,
    // Under reverse charge the supplier's bill carries no tax — we pay it to
    // the government ourselves. Recording it and then adding it to their
    // payment would pay the tax twice.
    reverseCharge: opts.isReverseCharge,
  })

  const pricedLines = priced.lines.map((l) => ({
    taxableValue: l.taxable,
    gstRate: l.gstRate,
    cgst: l.cgst,
    sgst: l.sgst,
    igst: l.igst,
    amount: l.amount,
  }))

  const pricedCharges = priced.charges.map((c) => ({
    taxSnapshot: c.taxSnapshot as unknown as Prisma.InputJsonValue,
    amount: c.amount,
    gstRate: c.gstRate,
    cgst: c.cgst,
    sgst: c.sgst,
    igst: c.igst,
  }))

  const taxable = priced.taxable
  const rounded = priced.total

  // TDS is worked out on the taxable value, not on the tax, and to the
  // rupee — unless it was typed by hand, which stands as typed.
  const tdsAmount =
    opts.tdsAmount != null ? round2(opts.tdsAmount) : tdsOn(taxable, opts.tdsRate)
  if (tdsAmount > rounded) {
    throw new AppError(
      `TDS of ₹${tdsAmount.toFixed(2)} is more than the bill's ₹${rounded.toFixed(2)}. Check the amount.`,
      400,
      'TDS_OVER_TOTAL'
    )
  }

  return {
    pricedLines,
    pricedCharges,
    subtotal: round2(priced.gross - priced.lineDiscount),
    discount: priced.orderDiscount,
    taxable,
    cgst: priced.cgst,
    sgst: priced.sgst,
    igst: priced.igst,
    roundOff: priced.roundOff,
    total: rounded,
    tdsAmount,
    // The supplier is paid the total less the TDS we withhold, so the bill is
    // settled in full by that smaller payment rather than being left with a
    // stub outstanding against them forever.
    balance: round2(rounded - tdsAmount),
  }
}

/**
 * Checks each charge on a bill, and settles its GST.
 *
 * `amount` is the figure before GST; GST on it is always worked out and added
 * on top of the total — never read as already sitting inside the figure,
 * which is how every purchase charge was wrongly priced between 6 and
 * 13 Nov 2026. Same rule as on the order (`resolveCharges`), so a bill raised
 * from an order comes to the same figure for the same charge.
 *
 * A charge type has to be one the mill uses on purchases and still in use. An
 * edit may also keep a charge type already on that bill, so a bill booked
 * before a charge was retired can still be corrected without losing it. An
 * HSN-taken charge must name an active HSN / SAC code, the same check the
 * order makes.
 *
 * Unlike the order's charges, a bill's can repeat the same charge type as
 * separate rows — two legs of freight on one bill, say — so nothing here
 * merges them.
 */
async function resolveBillCharges(tx: Prisma.TransactionClient, charges: BillChargeInput[], opts: ChargeResolveOptions = {}): Promise<ResolvedCharge[]> {
  const rows = await resolveChargeConfigurations(tx, charges, 'purchase', opts)
  return rows.map(c => ({ ...c,
    gstMode: c.config.followsGoodsRate ? 'INHERIT' : c.config.treatment === 'NON_TAXABLE' ? 'NONE' : c.config.hsnCodeId ? 'HSN' : 'MANUAL',
    hsnCodeId: c.config.hsnCodeId, gstRate: c.config.ownRate,
  }))
}

/**
 * The GST on a bill by rate, from what the bill stored — goods and charges at
 * each rate, and the tax on each. Not priced again: the bill is the supplier's
 * own document and prints exactly the figures it was booked at.
 */
function billTaxByRate(bill: {
  lines: Array<{
    taxableValue: Prisma.Decimal
    gstRate: Prisma.Decimal
    cgst: Prisma.Decimal
    sgst: Prisma.Decimal
    igst: Prisma.Decimal
  }>
  charges: Array<{
    taxSnapshot?: unknown
    amount: Prisma.Decimal
    gstRate: Prisma.Decimal
    cgst: Prisma.Decimal
    sgst: Prisma.Decimal
    igst: Prisma.Decimal
  }>
}): TaxByRate[] {
  const buckets = new Map<number, TaxByRate>()
  const add = (
    rate: number,
    goods: number,
    charge: number,
    t: { cgst: Prisma.Decimal | number; sgst: Prisma.Decimal | number; igst: Prisma.Decimal | number }
  ) => {
    let b = buckets.get(rate)
    if (!b) {
      b = { gstRate: rate, taxable: 0, goodsTaxable: 0, chargeTaxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 }
      buckets.set(rate, b)
    }
    const cgst = Number(t.cgst)
    const sgst = Number(t.sgst)
    const igst = Number(t.igst)
    b.goodsTaxable = round2(b.goodsTaxable + goods)
    b.chargeTaxable = round2(b.chargeTaxable + charge)
    b.taxable = round2(b.goodsTaxable + b.chargeTaxable)
    b.cgst = round2(b.cgst + cgst)
    b.sgst = round2(b.sgst + sgst)
    b.igst = round2(b.igst + igst)
    b.tax = round2(b.cgst + b.sgst + b.igst)
  }
  for (const l of bill.lines) add(Number(l.gstRate), Number(l.taxableValue), 0, l)
  for (const c of bill.charges) {
    if (Number(c.amount) === 0) continue
    const parts = chargeSnapshot(c.taxSnapshot)?.parts
    if (parts?.length) for (const p of parts) add(p.gstRate, 0, p.net, p)
    else add(Number(c.gstRate), 0, Number(c.amount), c)
  }
  return [...buckets.values()].filter((b) => b.taxable > 0).sort((a, b) => a.gstRate - b.gstRate)
}

/**
 * The three-way match: ordered, received, billed.
 *
 * Refuses a bill for more than physically arrived at the gate — never for
 * more than was *accepted*. A supplier's tax invoice is written for the whole
 * delivery before anyone has counted a reject out of it, and the mill's own
 * books have to carry the same number the invoice does; what QC refused is
 * claimed back afterwards on a debit note against this same bill, not kept
 * off the bill in the first place. The guard this function exists for is
 * still real: without it the mill could pay for goods that were
 * short-delivered — never turned up at all — and nothing would notice.
 */
/**
 * How much of each receipt line is already claimed by a bill.
 *
 * The inverse of `checkAgainstReceipts`: that one asks whether a bill is
 * running ahead of its receipts, this one asks whether a receipt is being
 * corrected down behind its bills. Both questions have to be asked, and only
 * the first one ever was — so a delivery booked at 650 and billed at 650
 * could be corrected to 400 with nothing to stop it, leaving 250 billed that
 * never arrived.
 *
 * A cancelled bill claims nothing.
 */
async function billedByGrnLine(
  tx: Prisma.TransactionClient,
  grnLineIds: string[]
): Promise<Map<string, { qty: number; bills: string[] }>> {
  if (!grnLineIds.length) return new Map()

  const claims = await tx.purchaseInvoiceLine.findMany({
    where: { grnLineId: { in: grnLineIds }, bill: { status: { not: 'CANCELLED' } } },
    select: { grnLineId: true, qty: true, bill: { select: { billNumber: true } } },
  })

  const out = new Map<string, { qty: number; bills: string[] }>()
  for (const c of claims) {
    if (!c.grnLineId) continue
    const entry = out.get(c.grnLineId) ?? { qty: 0, bills: [] }
    entry.qty = round3(entry.qty + Number(c.qty))
    if (!entry.bills.includes(c.bill.billNumber)) entry.bills.push(c.bill.billNumber)
    out.set(c.grnLineId, entry)
  }
  return out
}

/**
 * The identity of a receipt line, for matching an edit against what is there.
 * An order line goes into a store once per receipt, so that is enough: a lot
 * number corrected is the same line with a new lot, not a new line.
 */
const grnLineKey = (poLineId: string | null, warehouseId: string, _batch?: string | null) =>
  `${poLineId ?? '-'}|${warehouseId}`

async function checkAgainstReceipts(
  tx: Prisma.TransactionClient,
  lines: BillLineInput[],
  supplierId: string,
  excludeBillId?: string
) {
  const grnLineIds = lines
    .map((l) => l.grnLineId)
    .filter((v): v is string => typeof v === 'string' && v.length > 0)

  if (!grnLineIds.length) return

  const receiptLines = await tx.gRNLine.findMany({
    where: { id: { in: grnLineIds } },
    select: {
      id: true,
      receivedQty: true,
      itemId: true,
      item: { select: { name: true, ...ITEM_SHADE } },
      // The receipt's own supplier: the same for one PO or several (Book GRN, 11 Dec 2026).
      grn: { select: { grnNumber: true, status: true, supplierId: true } },
    },
  })
  const receiptById = new Map(receiptLines.map((r) => [r.id, r]))

  /*
   * What earlier bills already claimed against these same receipt lines, and
   * which bills those were. A cancelled bill claims nothing.
   *
   * The bill numbers are carried, not only the totals, because of what has to
   * be said when a receipt is billed a second time. "Only 0 is left to bill"
   * is arithmetically true and tells a clerk nothing they can act on; the
   * sentence that ends the confusion names the bill the goods are already on,
   * so they can go and look at it.
   */
  const claimed = await tx.purchaseInvoiceLine.findMany({
    where: {
      grnLineId: { in: grnLineIds },
      bill: {
        status: { not: 'CANCELLED' },
        ...(excludeBillId ? { id: { not: excludeBillId } } : {}),
      },
    },
    select: { grnLineId: true, qty: true, bill: { select: { billNumber: true } } },
  })
  const claimedById = new Map<string, { qty: number; bills: string[] }>()
  for (const c of claimed) {
    if (!c.grnLineId) continue
    const entry = claimedById.get(c.grnLineId) ?? { qty: 0, bills: [] }
    entry.qty = round3(entry.qty + Number(c.qty))
    if (!entry.bills.includes(c.bill.billNumber)) entry.bills.push(c.bill.billNumber)
    claimedById.set(c.grnLineId, entry)
  }

  // Several bill lines can point at one receipt line; they have to be counted
  // together or each would pass the check on its own.
  const wantedById = new Map<string, number>()
  for (const line of lines) {
    if (!line.grnLineId) continue
    wantedById.set(line.grnLineId, (wantedById.get(line.grnLineId) ?? 0) + line.qty)
  }

  for (const grnLineId of wantedById.keys()) {
    const receipt = receiptById.get(grnLineId)
    if (!receipt) {
      throw new AppError('That goods receipt line no longer exists', 400, 'INVALID_GRN_LINE')
    }

    if (receipt.grn.supplierId !== supplierId) {
      throw new AppError(
        `${receipt.grn.grnNumber} was received against a different supplier. A bill can only cover this supplier's own receipts.`,
        409,
        'GRN_SUPPLIER_MISMATCH'
      )
    }

    if (receipt.grn.status === 'CANCELLED') {
      throw new AppError(
        `${receipt.grn.grnNumber} was cancelled, so nothing on it can be billed.`,
        409,
        'GRN_CANCELLED'
      )
    }

    const delivered = Number(receipt.receivedQty)
    const prior = claimedById.get(grnLineId) ?? { qty: 0, bills: [] }
    const already = prior.qty
    const room = round3(delivered - already)

    /*
     * Nothing left on this receipt line at all, and a bill already has it.
     *
     * That is not a quantity dispute — it is the same goods being billed
     * twice, which is how a supplier gets paid twice and the input credit
     * gets claimed twice. Refused by name, with the bill that already covers
     * it, and with the way out: a bill that is wrong is cancelled and raised
     * again, never topped up with a second one.
     *
     * A receipt only reaches this state while a live bill holds it. Cancel
     * that bill and the claim disappears with it — every count here is made
     * over bills that are not cancelled — so the receipt goes straight back
     * to needing one, with no flag anywhere that could be left behind.
     */
    if (already > 0 && room <= 0.0005) {
      const which = prior.bills.join(', ')
      throw new AppError(
        `${receipt.grn.grnNumber} is already billed under ${which}. Cannot create a duplicate bill — cancel ${prior.bills.length > 1 ? 'those bills' : which} first if something on it is wrong.`,
        409,
        'GRN_ALREADY_BILLED'
      )
    }

    /*
     * Billing more than the room left is no longer refused here (9 Dec 2026):
     * the bill is booked as the supplier's invoice and the excess is claimed
     * back on a shortage debit note — see findBillShortfalls, which also
     * refuses the two cases that are mistakes rather than short deliveries.
     */
  }
}

router.get('/bills', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
  const status = typeof req.query.status === 'string' ? req.query.status : ''
  const supplierId = typeof req.query.supplierId === 'string' ? req.query.supplierId : ''
  const itemId = typeof req.query.itemId === 'string' ? req.query.itemId : ''
  const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : ''
  const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : ''

  const where: Prisma.PurchaseInvoiceWhereInput = {
    ...(status ? { status: status as Prisma.EnumInvoiceStatusFilter['equals'] } : {}),
    ...(supplierId ? { supplierId } : {}),
    // `some`, not `every`: a bill with thread on it somewhere is still a bill
    // with thread on it.
    ...(itemId ? { lines: { some: { itemId } } } : {}),
    ...(req.query.overdue === 'true'
      ? { dueDate: { lt: new Date() }, status: { in: ['UNPAID', 'PARTIAL'] } }
      : {}),
    ...(q
      ? {
          OR: [
            { billNumber: { contains: q, mode: 'insensitive' as const } },
            { supplierInvoiceNo: { contains: q, mode: 'insensitive' as const } },
            { supplier: { name: { contains: q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  }

  // A day range, inclusive at both ends — `to` is pushed to the end of its
  // day so a bill booked that afternoon is not quietly dropped from it.
  if (from || to) {
    const range: Prisma.DateTimeFilter = {}
    if (from) range.gte = istDayStart(from)
    if (to) range.lte = istDayEnd(to)
    where.billDate = range
  }

  /*
   * Goods bills or expense bills, by what was bought (see lib/billKind): a
   * bill for goods stays on Purchase Bills even when no receipt was picked.
   * In AND, because the item filter above already speaks for `lines`.
   */
  const kind = typeof req.query.kind === 'string' ? req.query.kind : ''
  if (kind === 'expense' || kind === 'goods') {
    where.AND = [kind === 'expense' ? EXPENSE_BILL : GOODS_BILL]
  }
  // Location: an id, or "none" for head office.
  const location = typeof req.query.warehouseId === 'string' ? req.query.warehouseId : ''
  if (location) where.warehouseId = location === 'none' ? null : location
  if (typeof req.query.poId === 'string' && req.query.poId) where.poId = req.query.poId

  const sort = typeof req.query.sort === 'string' ? req.query.sort : 'billDate'
  const order = req.query.order === 'asc' ? 'asc' : 'desc'
  const sortable = ['billDate', 'billNumber', 'dueDate', 'totalAmount', 'createdAt']
  const orderBy = { [sortable.includes(sort) ? sort : 'billDate']: order }

  const [rows, total] = await Promise.all([
    prisma.purchaseInvoice.findMany({
      where,
      include: { ...billInclude, ...billSetOffsInclude },
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.purchaseInvoice.count({ where }),
  ])

  res.json({
    success: true,
    data: rows,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  })
})

/**
 * Whether this supplier's invoice number is already on a bill — for Book Bill to
 * say so before Preview (owner, 11 Dec 2026). The save checks again (and the
 * unique index is the real guard); this only says it early.
 */
router.get('/bills/invoice-check', requirePermission(MODULE, 'view'), async (req, res) => {
  const supplierId = typeof req.query.supplierId === 'string' ? req.query.supplierId : ''
  const invoiceNo = typeof req.query.invoiceNo === 'string' ? req.query.invoiceNo.trim() : ''
  const exceptBillId = typeof req.query.exceptBillId === 'string' ? req.query.exceptBillId : undefined
  const taken =
    supplierId && invoiceNo
      ? await prisma.purchaseInvoice.findFirst({
          where: { supplierId, supplierInvoiceNo: invoiceNo, ...(exceptBillId ? { id: { not: exceptBillId } } : {}) },
          select: { billNumber: true },
        })
      : null
  res.json({ success: true, data: taken ? { billNumber: taken.billNumber } : null })
})

router.get('/bills/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const bill = await prisma.purchaseInvoice.findUnique({
    where: { id: req.params.id },
    include: { ...billInclude, ...billSetOffsInclude },
  })
  if (!bill) throw new AppError('Purchase bill not found', 404, 'NOT_FOUND')

  // A rejection can be noted straight off the receipt before this bill ever
  // existed — see `adjustableOn`. Carried here so the detail screen's
  // "rejected — raise a debit note" note can say so only about what is
  // genuinely still unclaimed, rather than a rejection already noted.
  const notedById = await notedQtyByGrnLine(
    prisma,
    bill.lines.map((l) => l.grnLineId).filter((id): id is string => Boolean(id))
  )

  res.json({
    success: true,
    data: {
      ...bill,
      lines: bill.lines.map((l) => ({
        ...l,
        grnLine: l.grnLine
          ? { ...l.grnLine, rejectedNotedQty: notedById.get(l.grnLine.id) ?? 0 }
          : null,
      })),
    },
  })
})

/**
 * What a receipt still has left to bill, ready to fill a new bill in.
 *
 * The clerk should not be retyping quantities off a receipt they already
 * entered — that is how a bill ends up matching nothing.
 */
router.get('/bills/match/:grnId', requirePermission(MODULE, 'view'), async (req, res) => {
  const grn = await prisma.gRN.findUnique({
    where: { id: req.params.grnId },
    include: {
      po: {
        select: {
          id: true,
          poNumber: true,
          supplierId: true,
          supplier: { select: { id: true, name: true, gstin: true } },
        },
      },
      supplier: { select: { id: true, name: true, gstin: true } },
      lines: {
        include: {
          item: {
            select: {
              id: true,
              code: true,
              name: true,
              hsnCode: true,
              ...ITEM_SHADE,
              uom: { select: { symbol: true } },
            },
          },
          // With the PO it is on: a Book GRN receipt's lines are on several.
          poLine: { select: { id: true, unitRate: true, gstRate: true, discount: true, po: { select: GRN_ORDER_SELECT } } },
          uom: { select: { id: true, symbol: true } },
        },
      },
    },
  })
  if (!grn) throw new AppError('Goods receipt not found', 404, 'NOT_FOUND')

  const claimed = await prisma.purchaseInvoiceLine.groupBy({
    by: ['grnLineId'],
    where: {
      grnLineId: { in: grn.lines.map((l) => l.id) },
      bill: { status: { not: 'CANCELLED' } },
    },
    _sum: { qty: true },
  })
  const claimedById = new Map(claimed.map((c) => [c.grnLineId, Number(c._sum.qty ?? 0)]))

  // A debit note can already exist against the rejected quantity, raised
  // straight off this receipt before any bill did — see `adjustableOnGrn`.
  // Carried here so the bill form's "rejected — raise a debit note" hint can
  // say so only about what is genuinely still unclaimed, instead of pointing
  // at a rejection that already has a note on it.
  const notedById = await notedQtyByGrnLine(
    prisma,
    grn.lines.map((l) => l.id)
  )

  res.json({
    success: true,
    data: {
      grn: { id: grn.id, grnNumber: grn.grnNumber, grnDate: grn.grnDate, status: grn.status },
      // single PO only: the receipt's one PO, or none when it is against several (then `orders`).
      po: grn.po,
      // The receipt's own supplier and every PO it is against (Book GRN, 11 Dec 2026).
      supplier: grn.supplier,
      orders: ordersOfReceipt(grn),
      lines: grn.lines.map((l) => {
        const billed = claimedById.get(l.id) ?? 0
        const received = Number(l.receivedQty)
        return {
          grnLineId: l.id,
          poNumber: l.poLine?.po?.poNumber ?? grn.po?.poNumber ?? null,
          item: l.item,
          receivedQty: received,
          acceptedQty: Number(l.acceptedQty),
          // Carried so the bill form can say so while the line is being
          // pulled in, not leave it to be discovered later: this much of
          // what is about to be billed was refused at the gate and is a
          // debit note still to be raised, not stock on the rack.
          rejectedQty: Number(l.rejectedQty),
          // Already claimed by a note raised straight off this receipt,
          // before this bill existed. What the hint above should actually
          // be counted against is `rejectedQty - rejectedNotedQty`, not
          // `rejectedQty` on its own — otherwise a rejection already noted
          // still reads as needing one.
          rejectedNotedQty: notedById.get(l.id) ?? 0,
          billedQty: billed,
          // What is left to bill — against the whole delivery, not just the
          // accepted part of it. A tax invoice from the supplier is written
          // for what they sent, rejects included, and the bill that books
          // it in has to carry the same number.
          pendingQty: round3(received - billed),
          // The rate that was ordered, so a difference on the bill is visible
          // rather than quietly accepted.
          orderedRate: l.poLine ? Number(l.poLine.unitRate) : Number(l.unitRate),
          gstRate: l.poLine ? Number(l.poLine.gstRate) : 0,
          hsnCode: l.item.hsnCode,
          // The pack it was ordered in: every quantity above is in pieces, the
          // rate is per this pack, and the bill line is billed in it.
          pack: l.uomId ? { uomId: l.uomId, symbol: l.uom?.symbol ?? '', factor: Number(l.uomFactor) } : null,
        }
      }),
    },
  })
})

/**
 * A bill line whose rate does not match what the order agreed.
 *
 * The rate is the one thing on a purchase bill nobody was checking. Quantity
 * has been matched against the receipt since bills existed, so a supplier
 * could not bill for goods that never arrived — but they could bill the goods
 * that did arrive at any price they liked, and it would post.
 */
interface RateVariance {
  lineIndex: number
  itemName: string
  /** What the order agreed, carried on the receipt line the bill settles. */
  poRate: number
  /** What the supplier has actually charged. */
  billedRate: number
  qty: number
  /** Positive when the supplier charged more than agreed. */
  difference: number
  gstRate: number
  itemId: string
}

/** A paise of drift is rounding, not a dispute. */
const RATE_EPSILON = 0.01

/**
 * Finds every line billed at a rate the order did not agree to.
 *
 * Only lines that settle a receipt can be checked — a transporter's bill or a
 * service has no order rate to compare against, and inventing one would turn
 * a legitimate bill into an argument.
 */
async function findRateVariances(
  tx: Prisma.TransactionClient,
  lines: Array<{
    grnLineId?: string | null
    unitPrice: number
    qty: number
    gstRate?: number
    itemId: string
    /** What one of the unit the bill line is priced in holds (20 for a box of 20, 1 for pieces). */
    uomFactor?: number
  }>
): Promise<RateVariance[]> {
  const grnLineIds = lines
    .map((l) => l.grnLineId)
    .filter((v): v is string => typeof v === 'string' && v.length > 0)

  if (!grnLineIds.length) return []

  const receiptLines = await tx.gRNLine.findMany({
    where: { id: { in: grnLineIds } },
    select: { id: true, unitRate: true, uomFactor: true, item: { select: { id: true, name: true, ...ITEM_SHADE } } },
  })
  const byId = new Map(receiptLines.map((r) => [r.id, r]))

  const out: RateVariance[] = []
  lines.forEach((line, lineIndex) => {
    if (!line.grnLineId) return
    const receipt = byId.get(line.grnLineId)
    if (!receipt) return

    // The order's rate brought to the unit the bill line is priced in: ₹99 a box
    // of 20 is ₹4.95 a piece when the bill counts pieces.
    const poRate = round2((Number(receipt.unitRate) / (Number(receipt.uomFactor) || 1)) * (line.uomFactor ?? 1))
    const billedRate = round2(line.unitPrice)
    const difference = round2(billedRate - poRate)

    // A rate of zero on the order means none was ever agreed — an order
    // raised without prices. There is nothing to compare against.
    if (poRate <= 0) return
    if (Math.abs(difference) < RATE_EPSILON) return

    out.push({
      lineIndex,
      // Named with its design and colour: the refusal lists each line by it.
      itemName: itemInWords(receipt.item),
      itemId: receipt.item.id,
      poRate,
      billedRate,
      qty: round3(line.qty),
      difference,
      gstRate: line.gstRate ?? 0,
    })
  })

  return out
}

/** Super Admin or Admin: the only ones who may bill a receipt line at a rate the order did not agree (owner, 12 Dec 2026). */
const mayChangeRates = (req: AuthRequest) => isAdmin(req.user) || !!req.user?.superAdmin

/**
 * A receipt line is billed at its order's rate unless an Admin or Super Admin
 * says otherwise (owner, 12 Dec 2026). `kept`: a correction may keep the rate a
 * line was already billed at (one an Admin agreed earlier), by receipt line.
 */
async function assertRatesUnchanged(
  tx: Prisma.TransactionClient,
  lines: Parameters<typeof findRateVariances>[1],
  kept?: Map<string, number>,
) {
  const changed = (await findRateVariances(tx, lines)).filter((v) => {
    const grnLineId = lines[v.lineIndex]?.grnLineId
    const was = grnLineId ? kept?.get(grnLineId) : undefined
    return was === undefined || Math.abs(round2(was) - v.billedRate) >= RATE_EPSILON
  })
  if (!changed.length) return
  throw new AppError(
    `Only an Admin or Super Admin can change the rate on a line from a goods receipt. ${changed
      .map((v) => `${v.itemName}: ordered ₹${v.poRate.toFixed(2)}, billed ₹${v.billedRate.toFixed(2)}`)
      .join('; ')}. Bill it at the order's rate, or ask an Admin.`,
    403,
    'RATE_LOCKED',
  )
}

/**
 * Refuses a bill whose rates have not been reconciled, and works out what
 * each line should actually be booked at.
 *
 * Nothing is decided on the mill's behalf. A rate that does not match is put
 * in front of whoever is booking the bill with both numbers on it, and they
 * say which one stands — the supplier's, with a reason, or the order's, with
 * a debit note for the difference.
 */
function resolveRateVariances(
  variances: RateVariance[],
  lines: Array<{ rateAction?: 'ACCEPT' | 'DEBIT_NOTE' | null }>,
  reason: string | null | undefined
) {
  if (!variances.length) return { effectiveRates: new Map<number, number>(), toDebitNote: [] }

  const undecided = variances.filter((v) => !lines[v.lineIndex]?.rateAction)
  if (undecided.length) {
    throw new AppError(
      `The supplier has billed a different rate than the order agreed — say what to do with each: ${undecided
        .map(
          (v) =>
            `${v.itemName} ordered at ₹${v.poRate.toFixed(2)}, billed at ₹${v.billedRate.toFixed(2)}`
        )
        .join('; ')}.`,
      400,
      'RATE_VARIANCE_UNRESOLVED'
    )
  }

  const accepted = variances.filter(
    (v) => lines[v.lineIndex]?.rateAction === 'ACCEPT' && v.difference > 0
  )
  if (accepted.length && !reason?.trim()) {
    throw new AppError(
      'Say why the higher rate was agreed before booking it.',
      400,
      'RATE_VARIANCE_REASON_REQUIRED'
    )
  }

  // A line taken back to the order's rate is booked at that rate; the gap is
  // claimed from the supplier on a debit note rather than silently paid.
  const effectiveRates = new Map<number, number>()
  const toDebitNote: RateVariance[] = []
  for (const v of variances) {
    if (lines[v.lineIndex]?.rateAction !== 'DEBIT_NOTE') continue
    effectiveRates.set(v.lineIndex, v.poRate)
    // Only an overcharge is worth claiming back. A supplier who billed less
    // than agreed is booked at their own lower figure, which is already what
    // accepting does.
    if (v.difference > 0) toDebitNote.push(v)
  }

  return { effectiveRates, toDebitNote }
}

/**
 * The TDS a bill is booked with.
 *
 * With a section, the rate is the one Settings holds for the bill's own date —
 * and the no-PAN rate when the supplier has given no PAN — whatever the screen
 * sent. Auto works the amount out from that rate; with it off, the typed
 * amount stands, as the old ERP's "Auto cal" box did. Without a section an
 * older bill keeps the code and rate it was booked with.
 */
async function resolveBillTds(
  tx: Prisma.TransactionClient,
  input: {
    tdsSectionId?: string | null
    tdsAuto?: boolean
    tdsAmount?: number | null
    tdsSection?: string | null
    tdsRate?: number | null
  },
  supplierId: string,
  billDate: Date
) {
  if (!input.tdsSectionId) {
    return {
      tdsSectionId: null,
      tdsSection: input.tdsSection ?? null,
      tdsRate: input.tdsRate ?? 0,
      tdsAuto: true,
      typed: null as number | null,
    }
  }
  const [terms, supplier] = await Promise.all([
    sectionTermsOn(tx, input.tdsSectionId, billDate),
    tx.supplier.findUnique({ where: { id: supplierId }, select: { pan: true } }),
  ])
  const auto = input.tdsAuto ?? true
  return {
    tdsSectionId: terms.sectionId,
    tdsSection: terms.section,
    tdsRate: rateFor(terms, Boolean(supplier?.pan?.trim())),
    tdsAuto: auto,
    typed: auto ? null : (input.tdsAmount ?? 0),
  }
}

/** A location that still exists, or a sentence saying it does not. */
async function checkLocation(tx: Prisma.TransactionClient, warehouseId?: string | null) {
  if (!warehouseId) return
  const found = await tx.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } })
  if (!found) throw new AppError('That location no longer exists', 400, 'BAD_LOCATION')
}

/**
 * Books one supplier bill, inside the caller's transaction.
 *
 * Its own function so a cash expense can book the bill and pay it in one
 * transaction — the two succeed together or not at all, and a cash bill is
 * never left unpaid because the payment half failed.
 */
/**
 * A bill's lines as typed — each in the pack the supplier billed it in — with
 * the same lines in the item's own unit for every check against what was
 * received or ordered. A line against a receipt is in that receipt's pack, or
 * in the item's own unit for a delivery that came partly loose (25 pcs of
 * boxes of 20); never some third unit.
 */
async function packBillLines<L extends { itemId: string; qty: number; grnLineId?: string | null; uomId?: string | null }>(
  tx: Prisma.TransactionClient,
  lines: L[],
) {
  const grnIds = lines.map((l) => l.grnLineId).filter((v): v is string => !!v)
  const receipt = grnIds.length
    ? await tx.gRNLine.findMany({ where: { id: { in: grnIds } }, select: { id: true, uomId: true, item: { select: { uomId: true } } } })
    : []
  const receiptOf = new Map(receipt.map((r) => [r.id, r]))
  const asTyped = lines.map((l) => {
    const r = l.grnLineId ? receiptOf.get(l.grnLineId) : undefined
    if (!r) return l
    const own = !l.uomId || l.uomId === r.item.uomId
    return { ...l, uomId: own ? null : r.uomId }
  })
  const packed = await packLines(tx, asTyped, ['qty'], 'Billed')
  return { packed, stockLines: lines.map((l, i) => ({ ...l, qty: toStock(l.qty, packed[i].pack) })) }
}

/**
 * Every expense line of a bill says which department bears it — picked, the
 * expense head's usual one, or its ledger's — unless the bill is a legacy
 * import, which is marked and listed among the unallocated entries.
 */
async function assertExpenseDepartments(
  tx: Prisma.TransactionClient,
  lines: Array<{ itemId: string; grnLineId?: string | null; departmentId?: string | null }>,
  legacy: boolean,
) {
  if (legacy) return
  const missing = await expenseLinesWithoutDepartment(tx, lines)
  if (!missing.length) return
  const said = missing.map((m) => `line ${m.line} (${m.head})`).join(', ')
  throw new AppError(
    `Pick the department that bears ${said}: it is the expense's cost centre. Or give the expense head a usual department in Masters → Expense Heads.`,
    400,
    'DEPARTMENT_REQUIRED',
  )
}

/**
 * A brand or department picked on a bill line must be one still in use: a
 * line cannot be booked to a department that was closed, or a brand dropped.
 */
async function assertLineTagsInUse(
  tx: Prisma.TransactionClient,
  lines: Array<{ costCentreId?: string | null; departmentId?: string | null }>,
) {
  const centreIds = [...new Set(lines.map((l) => l.costCentreId).filter((x): x is string => !!x))]
  const deptIds = [...new Set(lines.map((l) => l.departmentId).filter((x): x is string => !!x))]
  const [centres, depts] = await Promise.all([
    centreIds.length ? tx.costCentre.findMany({ where: { id: { in: centreIds }, isActive: true }, select: { id: true } }) : [],
    deptIds.length ? tx.department.findMany({ where: { id: { in: deptIds }, isActive: true }, select: { id: true } }) : [],
  ])
  if (centres.length !== centreIds.length) throw new AppError('A brand picked on a line is no longer in use. Pick another, or leave it empty.', 400, 'NO_COST_CENTRE')
  if (depts.length !== deptIds.length) throw new AppError('A department picked on a line is no longer in use. Pick another.', 400, 'NO_DEPARTMENT')
}

/** A job worker's processing bill is for one of their own job-work challans, not a cancelled one. */
async function assertJobWorkChallanOf(tx: Prisma.TransactionClient, challanId: string, supplierId: string) {
  const c = await tx.jobWorkChallan.findUnique({ where: { id: challanId }, select: { challanNumber: true, jobWorkerId: true, status: true } })
  if (!c) throw new AppError('That job-work challan does not exist', 404, 'NOT_FOUND')
  if (c.jobWorkerId !== supplierId) throw new AppError(`${c.challanNumber} went to another job worker, not this supplier.`, 400, 'WRONG_JOB_WORKER')
  if (c.status === 'CANCELLED') throw new AppError(`${c.challanNumber} is cancelled.`, 400, 'CANCELLED')
}

export async function bookBill(
  tx: Prisma.TransactionClient,
  data: z.infer<typeof createBillSchema>,
  userId: string,
  canOverride = false,
  /** False for anyone but an Admin or Super Admin: receipt lines stay at the order's rate. */
  mayChangeRate = true,
  /** Booked from Job Work Out's Book bill (job work Part 5): it may bill a job work order's Service Purchase Order. */
  jobWorkBill = false,
) {
  const billDate = data.billDate ?? new Date()
  /*
   * Two bills saved at the same moment for the same receipt (owner, 11 Dec
   * 2026: no duplicate bill, ever). Its receipts and POs are locked first, so
   * the second bill counts what is left only after the first has saved — and
   * is refused, naming it, when nothing is.
   */
  await lockBillSources(tx, {
    supplierId: data.supplierId,
    grnLineIds: data.lines.map((l) => l.grnLineId).filter((id): id is string => !!id),
    poLineIds: data.lines.map((l) => l.poLineId).filter((id): id is string => !!id),
  })
  await assertLineTagsInUse(tx, data.lines)
  await assertExpenseDepartments(tx, data.lines, !!data.legacyImport)
  // Billed by colour and size, as it was ordered and received.
  await assertNoVariantParents(tx, data.lines.map((l) => l.itemId))

  // The same supplier bill booked twice claims the input credit twice. The
  // unique index is the real guard; this is the message the clerk should see
  // instead of a constraint error.
  if (data.supplierInvoiceNo) {
    const existing = await tx.purchaseInvoice.findFirst({
      where: { supplierId: data.supplierId, supplierInvoiceNo: data.supplierInvoiceNo },
      select: { billNumber: true },
    })
    if (existing) {
      throw new AppError(
        `Invoice ${data.supplierInvoiceNo} from this supplier is already booked as ${existing.billNumber}.`,
        409,
        'DUPLICATE_SUPPLIER_INVOICE'
      )
    }
  }

  // Priced in the supplier's packs; checked against receipts in pieces.
  const { packed, stockLines } = await packBillLines(tx, data.lines)
  await checkAgainstReceipts(tx, stockLines, data.supplierId)
  // What the bill claims beyond what arrived, claimed back on a note below.
  const shortfalls = await findBillShortfalls(tx, stockLines)

  // The rate half of the match. Quantity was already checked above; this is
  // what stops a supplier billing the goods that did arrive at their own
  // price.
  if (!mayChangeRate) await assertRatesUnchanged(tx, data.lines.map((l, i) => ({ ...l, uomFactor: packed[i].pack.factor })))
  const variances = await findRateVariances(tx, data.lines.map((l, i) => ({ ...l, uomFactor: packed[i].pack.factor })))
  const { effectiveRates, toDebitNote } = resolveRateVariances(
    variances,
    data.lines,
    data.rateVarianceReason
  )

  // Lines taken back to the order's rate are priced at it, so the bill's
  // own total, its tax and what the supplier is paid all agree.
  const effectiveLines = data.lines.map((l, i) =>
    effectiveRates.has(i) ? { ...l, unitPrice: effectiveRates.get(i)! } : l
  )

  const tax = await purchaseTaxContext(tx, data.supplierId)
  const tds = await resolveBillTds(tx, data, data.supplierId, billDate)
  await checkLocation(tx, data.warehouseId)
  const servicePos = await checkServiceLines(tx, stockLines, data.supplierId, undefined, jobWorkBill)
  const billNumber = await nextDocumentNumber(tx, 'PB', billDate)

  const items = await tx.item.findMany({
    where: { id: { in: data.lines.map((l) => l.itemId) } },
    select: { id: true, hsnCode: true },
  })
  if (items.length !== new Set(data.lines.map((l) => l.itemId)).size) {
    throw new AppError('One of those items no longer exists', 400, 'INVALID_ITEM')
  }
  const hsnById = new Map(items.map((i) => [i.id, i.hsnCode]))

  if (data.poId) {
    const source = await tx.purchaseOrder.findUnique({ where: { id: data.poId }, select: { supplierId: true } })
    if (!source || source.supplierId !== data.supplierId) throw new AppError('The linked order belongs to another supplier.', 400, 'WRONG_CHARGE_SOURCE')
  }
  const sourceCharges = data.poId ? await tx.purchaseOrderCharge.findMany({ where: { poId: data.poId }, include: { chargeType: { select: { name: true } }, hsnCode: { select: { code: true } } } }) : []
  const charges = await resolveBillCharges(tx, data.charges ?? [], { saved: sourceCharges, canOverride })
  const priced = priceBill({
    lines: effectiveLines,
    charges,
    discountAmount: data.discountAmount ?? 0,
    split: purchaseSplit(tax, data.isReverseCharge ?? false),
    isReverseCharge: data.isReverseCharge ?? false,
    tdsRate: tds.tdsRate,
    tdsAmount: tds.typed,
  })

  // A job worker's processing bill names one of their own challans.
  if (data.jobWorkChallanId) await assertJobWorkChallanOf(tx, data.jobWorkChallanId, data.supplierId)

  // TDS still to deduct from this supplier (a catch-up an earlier bill could not carry): this bill
  // takes what it has room for — never more TDS than it comes to (owner, 12 Dec 2026).
  const carried = await pendingTdsToTake(tx, data.supplierId, Math.max(0, Math.floor(priced.total) - priced.tdsAmount))
  if (carried.take > 0) {
    priced.tdsAmount = round2(priced.tdsAmount + carried.take)
    priced.balance = round2(priced.balance - carried.take)
  }
  const tdsSectionId = tds.tdsSectionId ?? (carried.take > 0 ? carried.sectionId : null)
  const tdsSection = tds.tdsSection ?? (carried.take > 0 ? carried.section : null)

  const created = await tx.purchaseInvoice.create({
    data: {
      billNumber,
      supplierId: data.supplierId,
      poId: data.poId || null,
      legacyImport: !!data.legacyImport,
      jobWorkChallanId: data.jobWorkChallanId || null,
      supplierInvoiceNo: data.supplierInvoiceNo ?? null,
      supplierInvoiceDate: data.supplierInvoiceDate ?? null,
      billDate,
      dueDate: data.dueDate ?? null,
      subtotal: priced.subtotal,
      discountAmount: priced.discount,
      taxableAmount: priced.taxable,
      cgst: priced.cgst,
      sgst: priced.sgst,
      igst: priced.igst,
      tdsSection,
      tdsRate: tds.tdsRate || null,
      tdsAmount: priced.tdsAmount,
      tdsSectionId,
      tdsAuto: tds.tdsAuto && carried.take === 0,
      warehouseId: data.warehouseId || null,
      isReverseCharge: data.isReverseCharge ?? false,
      roundOff: priced.roundOff,
      totalAmount: priced.total,
      paidAmount: 0,
      balanceAmount: priced.balance,
      // The reason a higher rate was agreed belongs on the bill itself. It
      // is the only place it survives — the line stores the figure that was
      // booked, not the argument behind it.
      notes:
        [
          variances.length && data.rateVarianceReason?.trim()
            ? `${data.notes ? data.notes + '\n' : ''}Rate agreed: ${data.rateVarianceReason.trim()}`
            : (data.notes ?? null),
          carried.take > 0 ? `TDS includes ₹${carried.take.toFixed(2)} pending from earlier bills (carried).` : null,
        ]
          .filter(Boolean)
          .join('\n') || null,
      createdById: userId,
      lines: {
        create: effectiveLines.map((l, i) => ({
          itemId: l.itemId,
          grnLineId: l.grnLineId || null,
          poLineId: l.poLineId || null,
          description: l.description ?? null,
          // Frozen at booking, so correcting the item master later cannot
          // change a bill that has already been claimed.
          hsnCode: hsnById.get(l.itemId) ?? null,
          qty: toStock(l.qty, packed[i].pack),
          uomId: packed[i].pack.uomId,
          uomFactor: packed[i].pack.factor,
          unitPrice: l.unitPrice,
          discount: pct2(l.discount),
          taxableValue: priced.pricedLines[i].taxableValue,
          gstRate: priced.pricedLines[i].gstRate,
          cgst: priced.pricedLines[i].cgst,
          sgst: priced.pricedLines[i].sgst,
          igst: priced.pricedLines[i].igst,
          amount: priced.pricedLines[i].amount,
          sortOrder: i,
          costCentreId: l.costCentreId || null,
          departmentId: l.departmentId || null,
        })),
      },
      charges: {
        create: charges.map((c, i) => ({
          chargeTypeId: c.chargeTypeId,
          amount: priced.pricedCharges[i].amount,
          taxSnapshot: priced.pricedCharges[i].taxSnapshot,
          gstMode: c.gstMode,
          hsnCodeId: c.hsnCodeId,
          gstRate: priced.pricedCharges[i].gstRate,
          cgst: priced.pricedCharges[i].cgst,
          sgst: priced.pricedCharges[i].sgst,
          igst: priced.pricedCharges[i].igst,
        })),
      },
    },
    include: billInclude,
  })
  if (carried.take > 0) await takeTds(tx, { supplierId: data.supplierId, tdsSectionId, amount: carried.take, billId: created.id, note: `Taken on ${billNumber}` })

  /*
   * The claim back, for every line booked at the order's rate rather than
   * the supplier's.
   *
   * Raised as a draft, never sent. A debit note is a demand for money from
   * somebody the mill trades with, and it should leave the building because
   * a person decided it should — not because a rate comparison did. It still
   * has to be submitted, approved and posted by hand like any other.
   *
   * Its own tax follows the goods it corrects: the difference is a change
   * to what was supplied, so it carries the line's GST rate and the same
   * intra- or inter-state split the bill was worked out on.
   *
   * Every line points at the bill line it corrects, which is what lets a
   * later return against the same line know that this much of it is already
   * claimed. `sortOrder` is the link: bill lines are written in the order
   * they arrived, and `RateVariance.lineIndex` is a position in that same
   * list.
   */
  if (toDebitNote.length) {
    const noteNumber = await nextDocumentNumber(tx, 'DN', billDate)

    const billLines = await tx.purchaseInvoiceLine.findMany({
      where: { billId: created.id },
      select: { id: true, sortOrder: true },
    })
    const billLineAt = new Map(billLines.map((l) => [l.sortOrder, l.id]))

    const priced = priceNote({
      isIntraState: tax.isIntraState,
      lines: toDebitNote.map((v) => ({
        itemId: v.itemId,
        billLineId: billLineAt.get(v.lineIndex) ?? null,
        description: `Billed at ${v.billedRate.toFixed(2)} against ${v.poRate.toFixed(2)} on the order`,
        hsnCode: hsnById.get(v.itemId) ?? null,
        // The bill line's quantity in pieces, the difference per its pack.
        originalQty: toStock(v.qty, packed[v.lineIndex].pack),
        originalRate: v.billedRate,
        qty: toStock(v.qty, packed[v.lineIndex].pack),
        uomId: packed[v.lineIndex].pack.uomId,
        uomFactor: packed[v.lineIndex].pack.factor,
        unitPrice: v.difference,
        gstRate: v.gstRate,
      })),
    })

    await tx.purchaseNote.create({
      data: {
        noteNumber,
        status: 'DRAFT',
        reason: 'WRONG_RATE',
        /* Raised by us, as our own commercial claim, because that is what
           it is: we spotted the rate on their bill and we are claiming the
           difference. Whether the supplier answers with a credit note — and
           whether any of it becomes a GST document — is not known at this
           moment and is deliberately not guessed at. The note lands at
           NOT_REVIEWED and cannot be posted until accounts has said. */
        issuedBy: 'OUR_COMPANY',
        docType: 'OUR_DEBIT_NOTE',
        effect: 'REDUCES_PAYABLE',
        supplierId: data.supplierId,
        billId: created.id,
        poId: created.poId,
        noteDate: billDate,
        reasonNote: `Rate difference on ${created.billNumber}`,
        isIntraState: tax.isIntraState,
        taxableAmount: priced.taxableAmount,
        cgst: priced.cgst,
        sgst: priced.sgst,
        igst: priced.igst,
        roundOff: priced.roundOff,
        totalAmount: priced.totalAmount,
        createdById: userId,
        lines: {
          create: priced.lines.map((l, i) => ({
            itemId: l.itemId,
            billLineId: l.billLineId ?? null,
            description: l.description ?? null,
            hsnCode: l.hsnCode ?? null,
            originalQty: l.originalQty ?? null,
            originalRate: l.originalRate ?? null,
            qty: l.qty,
            uomId: l.uomId ?? null,
            uomFactor: l.uomFactor ?? 1,
            unitPrice: l.unitPrice,
            taxableValue: l.taxableValue,
            gstRate: l.gstRate,
            cgst: l.cgst,
            sgst: l.sgst,
            igst: l.igst,
            amount: l.amount,
            sortOrder: i,
          })),
        },
      },
    })
  }

  // A service order is done as far as it has been billed.
  for (const poId of servicePos) await syncOrderFromReceipts(tx, poId)

  // Billed beyond what arrived: claimed back in draft, and the order line
  // closed once the supplier's bills cover the whole of it.
  let shortageNote: { id: string; noteNumber: string } | null = null
  if (shortfalls.length) {
    shortageNote = await raiseShortageNote(tx, {
      bill: { id: created.id, billNumber: created.billNumber, poId: created.poId, supplierId: data.supplierId, billDate },
      isIntraState: tax.isIntraState,
      userId,
      shortfalls,
    })
  }
  // Whichever bill carries the claim, an order line its bills now cover in full is closed.
  const closedOn = await closeLinesBilledInFull(tx, {
    billNumber: created.billNumber,
    poLineIds: await poLinesOfBill(tx, created.id),
    userId,
  })
  for (const poId of closedOn) await syncOrderFromReceipts(tx, poId)

  // Into the books: the purchase or expense, the input GST and the supplier's bill.
  await postWithin(tx, 'PURCHASE_BILL', created.id, userId)

  return { bill: created, debitNoteRaised: toDebitNote.length > 0, shortageNote }
}

/** A legacy import comes in without departments only by someone who approves in Accounts. */
function assertMayImportLegacy(req: AuthRequest, legacy: unknown) {
  if (legacy && !userCan(req.user, 'accounts', 'approve')) {
    throw new AppError('Only someone who approves in Accounts may bring a bill in without departments as a legacy import.', 403, 'LEGACY_IMPORT_NOT_ALLOWED')
  }
}

router.post('/bills', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createBillSchema.parse(req.body)
  assertMayImportLegacy(req, data.legacyImport)

  // Saved once per window: a double press or a retry with the same requestId gets the first bill back.
  let booked: Awaited<ReturnType<typeof bookBill>> | null = null
  const { doc: saved, repeat } = await createOnce({
    requestId: requestIdOf(req.body),
    kind: 'PURCHASE_BILL',
    userId: req.user!.id,
    make: async (tx) => {
      booked = await bookBill(tx, data, req.user!.id, userCan(req.user, 'masters', 'edit'), mayChangeRates(req))
      return { id: booked.bill.id }
    },
    load: async (id) => ({ id }),
  })
  if (repeat || !booked) {
    const again = await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id: saved.id }, include: billInclude })
    res.status(201).json({ success: true, data: again, message: `${again.billNumber} was already saved.` })
    return
  }
  const bill: Awaited<ReturnType<typeof bookBill>> = booked

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'PurchaseInvoice',
    entityId: bill.bill.id,
    after: bill.bill,
  })

  const said = [
    bill.debitNoteRaised ? `${bill.bill.billNumber} booked at the order's rate. A debit note is waiting in draft for the difference.` : '',
    bill.shortageNote
      ? `${bill.debitNoteRaised ? '' : `${bill.bill.billNumber} booked as invoiced. `}${bill.shortageNote.noteNumber} is waiting in draft for what was billed but did not arrive.`
      : '',
  ].filter(Boolean)
  res.status(201).json({
    success: true,
    data: bill.bill,
    message: said.length ? said.join(' ') : undefined,
  })
})

/**
 * A cash expense: the bill and its payment in one go — the old ERP's
 * "New Cash Expense".
 *
 * The payment is always for what the bill leaves to pay after TDS, worked out
 * here, so the bill lands Paid. One transaction: if the payment is refused
 * (a cheque with no number, a closed account) the bill is not booked either.
 */
router.post('/expenses/cash', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { payment: pay, ...billData } = cashExpenseSchema.parse(req.body)
  assertMayImportLegacy(req, billData.legacyImport)

  const result = await prisma.$transaction(async (tx) => {
    const booked = await bookBill(tx, billData, req.user!.id, userCan(req.user, 'masters', 'edit'), mayChangeRates(req))
    const owing = round2(Number(booked.bill.totalAmount) - Number(booked.bill.tdsAmount))
    const payment = await recordPayment(
      tx,
      createPaymentSchema.parse({
        ...pay,
        billId: booked.bill.id,
        warehouseId: billData.warehouseId ?? null,
        amount: owing,
        // Paid the day it was booked unless somebody says otherwise.
        paymentDate: pay.paymentDate ?? booked.bill.billDate,
      }),
      req.user!.id
    )
    const bill = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: booked.bill.id },
      include: billInclude,
    })
    return { bill, payment }
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'PurchaseInvoice',
    entityId: result.bill.id,
    after: result.bill,
  })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'SupplierPayment',
    entityId: result.payment.id,
    after: result.payment,
  })

  res.status(201).json({
    success: true,
    data: result.bill,
    message: `${result.bill.billNumber} booked and paid — ${result.payment.paymentNumber}.`,
  })
})

router.patch('/bills/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  // A job worker's bill bills charges line by line (Job Work Out Phase 4, D8): its lines are not edited here.
  if (await prisma.jobWorkChargeBilling.findFirst({ where: { purchaseInvoiceId: req.params.id }, select: { id: true } })) {
    throw new AppError("This is a job worker's bill, matched to their charges line by line. Cancel it and book it again from the charges instead of editing it.", 409, 'JOB_WORK_BILL')
  }
  const data = updateBillSchema.parse(req.body)
  /** What the correction did to the bill's own shortage note, and any line it reopened. */
  let editSaid = ''

  const before = await prisma.purchaseInvoice.findUnique({
    where: { id: req.params.id },
    include: billInclude,
  })
  if (!before) throw new AppError('Purchase bill not found', 404, 'NOT_FOUND')
  // Held on its own so the work inside the transaction below does not depend
  // on the narrowing surviving all the way down this handler.
  const billId = before.id
  // The service orders it bills now, to give back their quantity if it moves.
  const priorServicePos = before.lines
    .map((l) => l.poLine?.poId)
    .filter((id): id is string => Boolean(id))

  if (before.status === 'CANCELLED') {
    throw new AppError('A cancelled bill cannot be edited', 409, 'BILL_CANCELLED')
  }
  // Once money has moved against it the bill is part of the payment record.
  // A bill an advance was set off against says so (Supplier Advances); every
  // other bill keeps the words it always had.
  if (Number(before.paidAmount) > 0) {
    throw new AppError(
      (await billSetOffTotal(prisma, before.id)) > 0
        ? `${before.billNumber} has already been paid against, or an advance set off against it, and can no longer be edited. Raise a debit note instead.`
        : `${before.billNumber} has already been paid against and can no longer be edited. Raise a debit note instead.`,
      409,
      'BILL_PAID'
    )
  }

  const updated = await prisma.$transaction(async (tx) => {
    // The lines are replaced wholesale further down, and a note is pinned to
    // the very rows that replacement deletes.
    await refuseIfNoted(tx, before, 'corrected')
    // Its own shortage note: a draft is removed and made again from the
    // corrected lines below; a posted one has gone to the books, so the bill
    // is cancelled and booked again instead.
    const ownNote = await tx.purchaseNote.findFirst({
      where: { billId: before.id, raisedForShortfall: true, status: { not: 'CANCELLED' } },
      select: { noteNumber: true, status: true },
    })
    if (ownNote?.status === 'POSTED') {
      throw new AppError(
        `Cancel ${before.billNumber} and book it again — ${ownNote.noteNumber} is cancelled with it.`,
        409,
        'BILL_HAS_NOTES'
      )
    }
    const wasNote = ownNote ? await detachOwnDraftNote(tx, before.id) : null
    const poLinesBefore = await poLinesOfBill(tx, before.id)

    const supplierId = data.supplierId ?? before.supplierId
    const lines =
      data.lines ??
      before.lines.map((l) => ({
        itemId: l.itemId,
        grnLineId: l.grnLineId,
        poLineId: l.poLineId,
        description: l.description,
        // Back in the pack it was billed in: 40 pcs in boxes of 20 is 2.
        qty: packQtyOf(l),
        uomId: l.uomId,
        unitPrice: Number(l.unitPrice),
        discount: Number(l.discount),
        gstRate: Number(l.gstRate),
        costCentreId: l.costCentreId,
        departmentId: l.departmentId,
      }))
    await assertLineTagsInUse(tx, lines)
    await assertExpenseDepartments(tx, lines, before.legacyImport)
    // A line added on a parent is refused; one the bill already had stays editable.
    await assertNoVariantParents(tx, lines.map((l) => l.itemId).filter((id) => !before.lines.some((b) => b.itemId === id)))
    const { packed, stockLines } = await packBillLines(tx, lines)
    // A receipt line's rate changed here is for an Admin or Super Admin; one kept as it was billed stays.
    if (!mayChangeRates(req)) {
      await assertRatesUnchanged(
        tx,
        lines.map((l, i) => ({ ...l, uomFactor: packed[i].pack.factor })),
        new Map(before.lines.filter((l) => l.grnLineId).map((l) => [l.grnLineId as string, Number(l.unitPrice)])),
      )
    }

    const supplierInvoiceNo =
      data.supplierInvoiceNo !== undefined ? data.supplierInvoiceNo : before.supplierInvoiceNo

    if (supplierInvoiceNo) {
      const clash = await tx.purchaseInvoice.findFirst({
        where: {
          supplierId,
          supplierInvoiceNo,
          id: { not: before.id },
        },
        select: { billNumber: true },
      })
      if (clash) {
        throw new AppError(
          `Invoice ${supplierInvoiceNo} from this supplier is already booked as ${clash.billNumber}.`,
          409,
          'DUPLICATE_SUPPLIER_INVOICE'
        )
      }
    }

    await lockBillSources(tx, {
      supplierId,
      grnLineIds: stockLines.map((l) => l.grnLineId).filter((id): id is string => !!id),
      poLineIds: stockLines.map((l) => l.poLineId).filter((id): id is string => !!id),
    })
    await checkAgainstReceipts(tx, stockLines, supplierId, before.id)
    const shortfalls = await findBillShortfalls(tx, stockLines, before.id)

    const tax = await purchaseTaxContext(tx, supplierId)
    const charges = await resolveBillCharges(tx, data.charges ?? before.charges.map(c => ({
      chargeTypeId: c.chargeTypeId, sourceChargeId: c.id,
      amount: chargeSnapshot(c.taxSnapshot)?.inputAmount ?? Number(c.amount),
      amountMode: chargeSnapshot(c.taxSnapshot)?.amountMode ?? 'FIXED',
    })), { saved: before.charges, canOverride: userCan(req.user, 'masters', 'edit') })

    const isReverseCharge = data.isReverseCharge ?? before.isReverseCharge
    // What the edit leaves out stays as it was: the section, whether the TDS
    // was worked out or typed, and the typed figure itself.
    const tds = await resolveBillTds(
      tx,
      {
        tdsSectionId: data.tdsSectionId !== undefined ? data.tdsSectionId : before.tdsSectionId,
        tdsAuto: data.tdsAuto ?? before.tdsAuto,
        tdsAmount:
          data.tdsAmount !== undefined
            ? data.tdsAmount
            : before.tdsAuto
              ? null
              : Number(before.tdsAmount),
        tdsSection: data.tdsSection !== undefined ? data.tdsSection : before.tdsSection,
        tdsRate: data.tdsRate !== undefined ? data.tdsRate : Number(before.tdsRate ?? 0),
      },
      supplierId,
      data.billDate ?? before.billDate
    )
    const warehouseId = data.warehouseId !== undefined ? data.warehouseId || null : before.warehouseId
    await checkLocation(tx, warehouseId)
    const servicePos = await checkServiceLines(tx, stockLines, supplierId, before.id)

    const priced = priceBill({
      lines,
      charges,
      discountAmount: data.discountAmount ?? Number(before.discountAmount),
      split: purchaseSplit(tax, isReverseCharge),
      isReverseCharge,
      tdsRate: tds.tdsRate,
      tdsAmount: tds.typed,
    })
    // Pending TDS this bill took when it was booked: still taken, so still part of its TDS.
    const pendingTaken = round2(-Number((await tx.pendingTds.aggregate({ where: { billId: before.id, amount: { lt: 0 } }, _sum: { amount: true } }))._sum.amount ?? 0))

    const items = await tx.item.findMany({
      where: { id: { in: lines.map((l) => l.itemId) } },
      select: { id: true, hsnCode: true },
    })
    const hsnById = new Map(items.map((i) => [i.id, i.hsnCode]))

    // Lines and charges are replaced wholesale rather than diffed. A bill is
    // one statement of what the supplier claimed; patching rows individually
    // is how a total stops agreeing with its own lines.
    await tx.purchaseInvoiceLine.deleteMany({ where: { billId: before.id } })
    await tx.purchaseInvoiceCharge.deleteMany({ where: { billId: before.id } })

    const jobWorkChallanId = data.jobWorkChallanId !== undefined ? data.jobWorkChallanId || null : before.jobWorkChallanId
    if (jobWorkChallanId) await assertJobWorkChallanOf(tx, jobWorkChallanId, supplierId)

    // Awaited, not returned: the steps after it (adjustments, orders, books)
    // were written to run on every edit and never did while this returned.
    const saved = await tx.purchaseInvoice.update({
      where: { id: before.id },
      data: {
        supplierId,
        poId: data.poId !== undefined ? data.poId || null : before.poId,
        jobWorkChallanId,
        supplierInvoiceNo: supplierInvoiceNo ?? null,
        supplierInvoiceDate:
          data.supplierInvoiceDate !== undefined
            ? (data.supplierInvoiceDate ?? null)
            : before.supplierInvoiceDate,
        billDate: data.billDate ?? before.billDate,
        dueDate: data.dueDate !== undefined ? (data.dueDate ?? null) : before.dueDate,
        subtotal: priced.subtotal,
        discountAmount: priced.discount,
        taxableAmount: priced.taxable,
        cgst: priced.cgst,
        sgst: priced.sgst,
        igst: priced.igst,
        tdsSection: tds.tdsSection,
        tdsRate: tds.tdsRate || null,
        tdsAmount: round2(priced.tdsAmount + pendingTaken),
        tdsSectionId: tds.tdsSectionId,
        tdsAuto: tds.tdsAuto && pendingTaken === 0,
        warehouseId,
        isReverseCharge,
        roundOff: priced.roundOff,
        totalAmount: priced.total,
        notes: data.notes !== undefined ? (data.notes ?? null) : before.notes,
        lines: {
          create: lines.map((l, i) => ({
            itemId: l.itemId,
            grnLineId: l.grnLineId || null,
            poLineId: l.poLineId || null,
            description: l.description ?? null,
            hsnCode: hsnById.get(l.itemId) ?? null,
            qty: toStock(l.qty, packed[i].pack),
            uomId: packed[i].pack.uomId,
            uomFactor: packed[i].pack.factor,
            unitPrice: l.unitPrice,
            discount: pct2(l.discount),
            taxableValue: priced.pricedLines[i].taxableValue,
            gstRate: priced.pricedLines[i].gstRate,
            cgst: priced.pricedLines[i].cgst,
            sgst: priced.pricedLines[i].sgst,
            igst: priced.pricedLines[i].igst,
            amount: priced.pricedLines[i].amount,
            sortOrder: i,
            costCentreId: l.costCentreId || null,
            departmentId: l.departmentId || null,
          })),
        },
        charges: {
          create: charges.map((c, i) => ({
            chargeTypeId: c.chargeTypeId,
            amount: priced.pricedCharges[i].amount,
          taxSnapshot: priced.pricedCharges[i].taxSnapshot,
            gstMode: c.gstMode,
            hsnCodeId: c.hsnCodeId,
            gstRate: priced.pricedCharges[i].gstRate,
            cgst: priced.pricedCharges[i].cgst,
            sgst: priced.pricedCharges[i].sgst,
            igst: priced.pricedCharges[i].igst,
          })),
        },
      },
    })

    // Billed beyond what arrived, as corrected: its draft note kept when the
    // shortfall is the same, made again when it is not; closes follow the bills.
    const settled = await settleOwnNoteAfterEdit(tx, {
      was: wasNote,
      bill: { id: saved.id, billNumber: saved.billNumber, poId: saved.poId, supplierId, billDate: saved.billDate },
      shortfalls,
      isIntraState: tax.isIntraState,
      userId: req.user!.id,
    })
    editSaid = settledInWords(settled)
    const poLinesNow = await poLinesOfBill(tx, saved.id)
    const reopenedOn = await recheckNoteCloses(tx, [...poLinesBefore, ...poLinesNow])
    editSaid += reopenedInWords(reopenedOn)
    const closedOn = await closeLinesBilledInFull(tx, { billNumber: saved.billNumber, poLineIds: poLinesNow, userId: req.user!.id })
    for (const poId of closedOn) await syncOrderFromReceipts(tx, poId)

    /*
     * The derived money — what the notes take off, what is left to pay, and
     * whether the bill counts as settled — is written by the one function
     * that owns it, rather than worked out again here.
     *
     * It was worked out again here, and wrongly. The line read
     * `total - tds - paid` and never subtracted `noteAdjustment`, so a bill
     * with a posted note against it came out of an edit still claiming the
     * note's value was owed. `balanceAmount` is what the bills list prints as
     * Outstanding, what the bill window shows, and what the supplier
     * outstanding and purchase register reports sum — so the whole mill would
     * have read the same wrong figure until something else touched the bill
     * and resynced it. `status` was not recomputed either.
     *
     * `refuseIfNoted` above means there is no live note here to subtract, so
     * this changes no number today. It is here because the next person to
     * relax that guard should not have to find this line first.
     */
    await syncBillAdjustments(tx, billId)

    // Both the orders it billed before and the ones it bills now: a line moved
    // off one service order gives that order its quantity back.
    const touched = new Set([
      ...servicePos,
      ...priorServicePos,
    ])
    for (const poId of touched) await syncOrderFromReceipts(tx, poId)

    // Its voucher follows the bill as it now stands.
    await postWithin(tx, 'PURCHASE_BILL', billId, req.user!.id)

    return tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: billId },
      include: billInclude,
    })
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'PurchaseInvoice',
    entityId: updated.id,
    before,
    after: updated,
  })

  res.json({ success: true, data: updated, message: editSaid ? `${updated.billNumber} corrected.${editSaid}` : undefined })
})

router.patch(
  '/bills/:id/cancel',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const { reason } = z.object({ reason: z.string().max(300).optional() }).parse(req.body ?? {})

    const before = await prisma.purchaseInvoice.findUnique({ where: { id: req.params.id } })
    if (!before) throw new AppError('Purchase bill not found', 404, 'NOT_FOUND')
    if (before.status === 'CANCELLED') {
      throw new AppError('That bill is already cancelled', 409, 'BILL_CANCELLED')
    }
    // A bill an advance was set off against says how to undo that too
    // (Supplier Advances, final review 24 Dec 2026); every other bill keeps
    // the words it always had.
    if (Number(before.paidAmount) > 0) {
      throw new AppError(
        (await billSetOffTotal(prisma, before.id)) > 0
          ? `${before.billNumber} has payments against it, or an advance set off against it. Reverse those payments or remove the set-off first, or raise a debit note.`
          : `${before.billNumber} has payments against it. Reverse those first, or raise a debit note.`,
        409,
        'BILL_PAID'
      )
    }
    /*
     * A posted note against this bill has already taken its value off what
     * the supplier is owed, and where it named a godown it has taken the
     * goods off the rack. This route checked neither: it would cancel the
     * bill and leave the note adjusting a document that no longer exists,
     * with the stock movement standing.
     */
    await refuseIfNoted(prisma, before, 'cancelled')

    // Cancelled, never deleted: the number stays spent and the record stays
    // visible. The quantities it claimed are freed for another bill because the
    // match counts only bills that are not cancelled.
    //
    // One transaction, so the books can refuse it: a bill dated in a closed
    // period cannot be cancelled, and its voucher is cancelled with it.
    let ownNote: Awaited<ReturnType<typeof cancelOwnShortageNote>> = null
    let alsoReopened: Awaited<ReturnType<typeof recheckNoteCloses>> = []
    const after = await prisma.$transaction(async (tx) => {
      // Its own shortage note goes with it, and the lines it closed reopen.
      ownNote = await cancelOwnShortageNote(tx, before.id, req.user!.id, reason ? `Bill cancelled: ${reason}` : `${before.billNumber} cancelled`)
      // Pending TDS it carried or took comes off with it (refused if what it carried was deducted since).
      await undoPendingTds(tx, { billId: req.params.id }, 'This bill')
      const cancelled = await tx.purchaseInvoice.update({
        where: { id: before.id },
        data: {
          status: 'CANCELLED',
          balanceAmount: 0,
          notes: reason
            ? `${before.notes ? before.notes + '\n' : ''}Cancelled: ${reason}`
            : before.notes,
        },
        include: billInclude,
      })

      // A cancelled bill no longer counts against its service order.
      const servicePos = new Set(
        cancelled.lines.map((l) => l.poLine?.poId).filter((id): id is string => Boolean(id))
      )
      for (const poId of servicePos) await syncOrderFromReceipts(tx, poId)
      // A line another bill's note closed as "billed in full" is no longer so.
      alsoReopened = await recheckNoteCloses(tx, await poLinesOfBill(tx, before.id))

      await postWithin(tx, 'PURCHASE_BILL', before.id, req.user!.id)
      return cancelled
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'PurchaseInvoice',
      entityId: after.id,
      before,
      after,
    })

    const own = ownNote as Awaited<ReturnType<typeof cancelOwnShortageNote>>
    res.json({
      success: true,
      data: after,
      message: `${after.billNumber} cancelled.${own ? ` ${own.noteNumber} cancelled with it.${reopenedInWords(own.reopened)}` : ''}${reopenedInWords(alsoReopened)}`,
    })
  }
)

// ── Deleting a bill, an expense or a payment (Admin and Super Admin) ───────
//
// Cancel and Reverse keep the record; Delete removes it, at the owner's
// request (2 Dec 2026), for an admin who confirms it in a popup. What it
// takes with it is said first, the books keep the voucher cancelled with the
// reason, and the audit log keeps a full copy of what was deleted.

/** Delete is for Admin and Super Admin only, on top of the screen's Delete right. */
function refuseUnlessAdmin(req: AuthRequest) {
  if (!req.user?.superAdmin && !isAdmin(req.user)) {
    throw new AppError('Only an Admin or Super Admin can delete this. Cancel it instead.', 403, 'ADMIN_ONLY')
  }
}

const deleteReasonSchema = z.object({ reason: z.string().trim().max(500).optional() })

/** A note or return that still does something: it has to be undone before its bill can go. */
const LIVE_NOTE = 'POSTED'

/**
 * What deleting a bill takes with it, and what stops it.
 *
 * Its payments go with it. Notes and return challans that no longer do
 * anything (draft, cancelled) go too. A posted note — which changed what the
 * supplier is owed — or a return still standing — which took goods off the
 * rack — has to be undone first, and is named.
 */
async function billDeleteImpact(db: Prisma.TransactionClient | typeof prisma, id: string) {
  const bill = await db.purchaseInvoice.findUnique({
    where: { id },
    select: {
      id: true,
      billNumber: true,
      supplierInvoiceNo: true,
      status: true,
      totalAmount: true,
      supplier: { select: { name: true } },
      payments: { select: { id: true, paymentNumber: true, amount: true, status: true } },
      adjustments: { select: { id: true, noteNumber: true, status: true, raisedForShortfall: true } },
      returns: { select: { id: true, returnNumber: true, status: true } },
      advanceSetOffs: { select: { payment: { select: { paymentNumber: true } } } },
    },
  })
  if (!bill) throw new AppError('That bill no longer exists', 404, 'NOT_FOUND')
  const blockers = [
    // The bill's own shortage note is cancelled with it, posted or not.
    ...bill.adjustments
      .filter((n) => n.status === LIVE_NOTE && !n.raisedForShortfall)
      .map((n) => `${n.noteNumber} is posted against it — cancel that note first`),
    ...bill.returns
      .filter((r) => r.status !== 'CANCELLED')
      .map((r) => `${r.returnNumber} sent goods back against it — delete that return first`),
    // An advance set off against it belongs to the advance, not the bill: the
    // set-off is removed from the advance first. None on a bill never set off against.
    ...bill.advanceSetOffs.map((s) => `${s.payment.paymentNumber} (an advance) is set off against it — remove that set-off first`),
  ]
  return {
    bill,
    payments: bill.payments.map((p) => ({ number: p.paymentNumber, amount: Number(p.amount), status: p.status })),
    notes: bill.adjustments.filter((n) => n.status !== LIVE_NOTE).map((n) => n.noteNumber),
    returns: bill.returns.filter((r) => r.status === 'CANCELLED').map((r) => r.returnNumber),
    blockers,
  }
}

router.get('/bills/:id/delete-check', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  refuseUnlessAdmin(req)
  const impact = await billDeleteImpact(prisma, req.params.id)
  res.json({
    success: true,
    data: {
      billNumber: impact.bill.billNumber,
      payments: impact.payments,
      notes: impact.notes,
      returns: impact.returns,
      blockers: impact.blockers,
    },
  })
})

router.delete('/bills/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  refuseUnlessAdmin(req)
  const { reason } = deleteReasonSchema.parse(req.body ?? {})

  const deleted = await prisma.$transaction(async (tx) => {
    // Its own shortage note is cancelled first (reopening what it closed); it then goes with the bill.
    await cancelOwnShortageNote(tx, req.params.id, req.user!.id, `Bill deleted${reason ? `: ${reason}` : ''}`)
    const impact = await billDeleteImpact(tx, req.params.id)
    if (impact.blockers.length) {
      throw new AppError(`${impact.bill.billNumber} cannot be deleted yet: ${impact.blockers.join('; ')}.`, 409, 'BILL_IN_USE')
    }
    // The whole bill, as it stood, for the audit log.
    const before = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: impact.bill.id },
      include: { ...billInclude, payments: true, adjustments: true, returns: true },
    })

    const poLinesBefore = await poLinesOfBill(tx, impact.bill.id)
    const paymentIds = impact.bill.payments.map((p) => p.id)
    const noteIds = impact.bill.adjustments.filter((n) => n.status !== LIVE_NOTE).map((n) => n.id)
    const returnIds = impact.bill.returns.map((r) => r.id)

    // Pending TDS its payments took, then what the bill carried or took: undone first, as on cancel.
    for (const p of impact.bill.payments) await undoPendingTds(tx, { paymentId: p.id }, 'A payment on this bill')
    await undoPendingTds(tx, { billId: impact.bill.id }, impact.bill.billNumber)
    await tx.supplierPayment.deleteMany({ where: { id: { in: paymentIds } } })
    // Notes raised off a cancelled return go with it, then the returns.
    await tx.purchaseNote.deleteMany({ where: { OR: [{ id: { in: noteIds } }, { returnId: { in: returnIds } }] } })
    await tx.purchaseReturn.deleteMany({ where: { id: { in: returnIds } } })
    await tx.purchaseInvoice.delete({ where: { id: impact.bill.id } })

    // A service order counts what was billed against it; the bill is gone.
    const servicePos = new Set(before.lines.map((l) => l.poLine?.poId).filter((x): x is string => Boolean(x)))
    for (const poId of servicePos) await syncOrderFromReceipts(tx, poId)
    // A line another bill's note closed as "billed in full" is no longer so.
    await recheckNoteCloses(tx, poLinesBefore)

    // The documents are gone, so each voucher is cancelled with the reason and
    // kept readable. A locked period refuses the whole delete.
    await postWithin(tx, 'PURCHASE_BILL', before.id, req.user!.id)
    for (const id of paymentIds) await postWithin(tx, 'SUPPLIER_PAYMENT', id, req.user!.id)
    for (const id of noteIds) await postWithin(tx, 'PURCHASE_NOTE', id, req.user!.id)

    return before
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'PurchaseInvoice',
    entityId: deleted.id,
    before: { ...deleted, deleteReason: reason || null },
  })

  const extra = deleted.payments.length
    ? ` with ${deleted.payments.length} ${deleted.payments.length === 1 ? 'payment' : 'payments'}`
    : ''
  res.json({ success: true, message: `${deleted.billNumber} deleted${extra}.` })
})

router.delete('/payments/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  refuseUnlessAdmin(req)
  const { reason } = deleteReasonSchema.parse(req.body ?? {})

  const deleted = await prisma.$transaction(async (tx) => {
    // Held first (Supplier Advances, 23 Dec 2026), so a set-off being written on
    // this advance at the same moment is either seen below or waits for this.
    await lockRow(tx, 'supplierPayment', req.params.id)
    const before = await tx.supplierPayment.findUnique({ where: { id: req.params.id }, include: paymentInclude })
    if (!before) throw new AppError('That payment no longer exists', 404, 'NOT_FOUND')
    // An advance still set off against bills goes only once those are removed,
    // and one Accounts has partly settled only once that entry is undone.
    // Never the case for a payment against a bill.
    await refuseIfSetOff(tx, before)
    await refuseIfSettledInAccounts(tx, before)
    // Pending TDS it took is pending again, as on a reversal.
    await undoPendingTds(tx, { paymentId: before.id }, before.paymentNumber)
    await tx.supplierPayment.delete({ where: { id: before.id } })
    // The bill is owed again by what this paid, as on a reversal.
    if (before.invoiceId) await syncBillFromPayments(tx, before.invoiceId)
    await postWithin(tx, 'SUPPLIER_PAYMENT', before.id, req.user!.id)
    return before
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'SupplierPayment',
    entityId: deleted.id,
    before: { ...deleted, deleteReason: reason || null },
  })

  // A payment of an old bill (Part B) has no purchase bill: the old bill is
  // owed again in the books, by its number. Every other payment keeps its words.
  const owedAgain = deleted.invoice
    ? deleted.invoice.billNumber
    : deleted.openingBillNo
      ? `Old bill ${deleted.openingBillNo}`
      : null
  res.json({
    success: true,
    message: `${deleted.paymentNumber} deleted.${owedAgain && deleted.status === 'POSTED' ? ` ${owedAgain} is owed again.` : ''}`,
  })
})

router.get('/bills/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const bill = await prisma.purchaseInvoice.findUnique({
    where: { id: req.params.id },
    include: billInclude,
  })
  if (!bill) throw new AppError('Purchase bill not found', 404, 'NOT_FOUND')

  const header = await getPrintHeader('PB')

  res.json({
    success: true,
    data: {
      ...header,
      bill,
      totalInWords: amountInWords(Number(bill.totalAmount)),
      taxMode: Number(bill.igst) > 0 ? 'IGST' : Number(bill.cgst) > 0 ? 'CGST_SGST' : 'NONE',
      // The GST by rate, goods and charges together, from the stored rows.
      taxByRate: billTaxByRate(bill),
    },
  })
})

/**
 * "+ Add new terms" on Book a Supplier Bill (owner, 11 Dec 2026): the term
 * typed on the bill becomes that supplier's Payment Terms in Supplier Master,
 * for this bill and the next. Under the Purchase Bills screen's permission —
 * whoever books bills may set the terms they are billed on — and it changes
 * only that one field (Credit Days and the rest of the supplier stay as they
 * are). One term per supplier: a new one replaces the old.
 */
router.patch(
  '/bills/supplier-terms/:supplierId',
  requirePermission(MODULE, 'create'),
  async (req: AuthRequest, res) => {
    const { paymentTerms } = z
      .object({
        paymentTerms: z
          .string({ required_error: 'Type the payment terms' })
          .trim()
          .min(1, 'Type the payment terms')
          .max(200, 'Keep the terms to 200 characters'),
      })
      .parse(req.body)

    const before = await prisma.supplier.findUnique({
      where: { id: req.params.supplierId },
      select: { id: true, name: true, paymentTerms: true },
    })
    if (!before) throw new AppError('Supplier not found', 404, 'NOT_FOUND')

    const after = await prisma.supplier.update({
      where: { id: before.id },
      data: { paymentTerms },
      select: { id: true, name: true, paymentTerms: true },
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'Supplier',
      entityId: after.id,
      before,
      after,
    })

    res.json({
      success: true,
      data: after,
      message: `${after.name}'s payment terms are now “${paymentTerms}”.`,
    })
  }
)

// ── Supplier payments ───────────────────────────────────────────────────────
//
// What finally settles a bill. Until this existed a bill could be raised and
// matched against its receipts but never paid, so the purchase chain stopped
// one step from the end and every supplier stayed permanently outstanding.

/**
 * The receipts behind one bill, and the files on the order and on each —
 * the same trail the bill's own detail view carries, shared here so the
 * payments screens can show it without opening the bill.
 */
const billTrailSelect = {
  po: {
    select: {
      id: true,
      poNumber: true,
      attachments: {
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true },
      },
    },
  },
  lines: {
    select: {
      id: true,
      grnLine: {
        select: {
          id: true,
          // The PO this receipt line came on — a Book GRN receipt has several.
          poLine: { select: { po: { select: { id: true, poNumber: true } } } },
          grn: {
            select: {
              id: true,
              grnNumber: true,
              grnDate: true,
              // The order a receipt was against: a bill made from receipts
              // reaches its PO through them (Book Payment's PO No filter).
              po: { select: { id: true, poNumber: true } },
              attachments: {
                select: {
                  id: true,
                  fileName: true,
                  mimeType: true,
                  sizeBytes: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      },
    },
  },
}

const paymentInclude = {
  supplier: { select: { id: true, code: true, name: true } },
  reversedBy: { select: { id: true, name: true } },
  warehouse: { select: { id: true, code: true, name: true } },
  bankAccount: { select: { id: true, accountName: true, bankName: true, accountNumber: true } },
  attachments: {
    select: { id: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true },
    orderBy: { createdAt: 'asc' as const },
  },
  invoice: {
    select: {
      id: true,
      billNumber: true,
      supplierInvoiceNo: true,
      billDate: true,
      dueDate: true,
      totalAmount: true,
      paidAmount: true,
      balanceAmount: true,
      status: true,
      ...billTrailSelect,
    },
  },
  createdBy: { select: { id: true, name: true } },
  // An advance's own order, TDS section and set-offs (Supplier Advances, 23
  // Dec 2026). A payment against a bill has none: null, null and [].
  purchaseOrder: { select: { id: true, poNumber: true } },
  tdsSectionRef: { select: { id: true, section: true } },
  advanceSetOffs: {
    select: {
      id: true,
      amount: true,
      setOffDate: true,
      note: true,
      invoice: { select: { id: true, billNumber: true, supplierInvoiceNo: true } },
    },
    orderBy: [{ setOffDate: 'asc' as const }, { createdAt: 'asc' as const }],
  },
} satisfies Prisma.SupplierPaymentInclude

/**
 * Payments made (GET /payments) only: `paymentInclude` plus the old bill a
 * set-off cleared (Supplier Old Bills Part B, 24 Dec 2026), so an advance's
 * set-offs can read "Old bill X" — a set-off row has either a purchase bill or
 * an old bill number. Kept apart from `paymentInclude`, which also fills the
 * audit trail and what saves return: those stay exactly as they were.
 */
const paymentListInclude = {
  ...paymentInclude,
  advanceSetOffs: {
    ...paymentInclude.advanceSetOffs,
    select: { ...paymentInclude.advanceSetOffs.select, openingBillNo: true },
  },
} satisfies Prisma.SupplierPaymentInclude

/**
 * Re-reads a bill's paid total from its own payments and writes the balance
 * and status to match.
 *
 * Derived rather than incremented, for the same reason stock balances are
 * summed from movements: a running total that is added to on every payment
 * drifts the first time one is entered twice or removed, and then nobody can
 * say which number is true. The payments are the record; this is just their
 * sum written where a list screen can sort on it.
 *
 * An advance set off against the bill settles it exactly as a payment does,
 * so its set-offs are in the paid total too (Supplier Advances, 23 Dec 2026).
 */
export async function syncBillFromPayments(tx: Prisma.TransactionClient, billId: string) {
  const bill = await tx.purchaseInvoice.findUnique({
    where: { id: billId },
    select: {
      id: true,
      totalAmount: true,
      tdsAmount: true,
      noteAdjustment: true,
      status: true,
    },
  })
  if (!bill) throw new AppError('Purchase bill not found', 404, 'NOT_FOUND')

  // A reversed payment settles nothing — the money came back. It stays on
  // the record so the trail still shows the mill tried to pay.
  const paid = await tx.supplierPayment.aggregate({
    where: { invoiceId: billId, status: 'POSTED' },
    _sum: { amount: true, tdsAmount: true },
  })
  // Plus what advances set off against it cleared: nothing for a bill never set off against.
  const paidAmount = round2(Number(paid._sum.amount ?? 0) + (await billSetOffTotal(tx, billId)))
  // Tax withheld at payment goes to the government rather than to the
  // supplier, so it settles the bill exactly as the cash does. Left out, a
  // bill paid net of TDS would sit part-paid for the rest of its life.
  const withheldAmount = round2(Number(paid._sum.tdsAmount ?? 0))

  // TDS is withheld from the supplier rather than paid to them, so the bill is
  // settled in full by the smaller payment. Counting it as outstanding would
  // leave a stub against every contractor forever.
  //
  // A posted debit or credit note comes off the same way: it is money the
  // supplier is no longer owed, so a bill fully covered by payments and an
  // agreed return is settled. `noteAdjustment` is positive where the notes
  // reduce the payable, which is the ordinary case — a supplier who
  // undercharged and raised a debit note on us pushes it the other way.
  //
  // This has to agree with `syncBillAdjustments` in purchaseNote.service.ts,
  // which computes the same figure from the other end. Both subtract TDS and
  // the note adjustment before comparing against what has been paid; if the
  // two ever disagree the balance flips every time a note or a payment is
  // touched.
  const settleable = round2(
    Number(bill.totalAmount) - Number(bill.tdsAmount) - Number(bill.noteAdjustment)
  )
  const balanceAmount = round2(Math.max(0, settleable - paidAmount - withheldAmount))

  // A cancelled bill keeps its own status — money against it is a separate
  // problem and silently reopening it would hide that.
  const status =
    bill.status === 'CANCELLED'
      ? 'CANCELLED'
      : balanceAmount <= 0
        ? 'PAID'
        : paidAmount > 0 || withheldAmount > 0
          ? 'PARTIAL'
          : 'UNPAID'

  // No `include`: every caller only needs the figures written, and re-reading
  // the whole bill per payment made a Book Payment batch of many bills slow.
  return tx.purchaseInvoice.update({
    where: { id: billId },
    data: { paidAmount, balanceAmount, status },
  })
}

router.get('/payments', requirePermission(MODULE, 'view'), async (req, res) => {
  const { supplierId, billId, mode, from, to } = req.query as Record<string, string | undefined>

  const where: Prisma.SupplierPaymentWhereInput = {
    ...(supplierId ? { supplierId } : {}),
    ...(billId ? { invoiceId: billId } : {}),
    ...(mode ? { mode: mode as Prisma.EnumPaymentModeFilter['equals'] } : {}),
    ...(from || to
      ? {
          paymentDate: {
            ...(from ? { gte: new Date(from) } : {}),
            ...(to ? { lte: new Date(to) } : {}),
          },
        }
      : {}),
  }

  const payments = await prisma.supplierPayment.findMany({
    where,
    include: paymentListInclude,
    orderBy: { paymentDate: 'desc' },
  })

  // An advance — a payment with no bill — also says what is left of it, for
  // "₹X left" and Set off on Payments made (Supplier Advances, 23 Dec 2026).
  // Worked out once for the whole list, and only when the list has an advance
  // on it, so a list of bill payments is read exactly as before. A reversed or
  // used-up advance is not open, so it reads 0. A payment of an old bill (Part
  // B) has no purchase bill either but is not an advance (`isAdvance`): it
  // carries its `openingBillNo` and never an `advanceLeft`.
  const leftOf = payments.some((p) => isAdvance(p))
    ? new Map((await openAdvances(prisma, supplierId)).map((a) => [a.id, a.left]))
    : null
  const data = leftOf
    ? payments.map((p) => (isAdvance(p) ? { ...p, advanceLeft: leftOf.get(p.id) ?? 0 } : p))
    : payments

  res.json({ success: true, data })
})

/**
 * What is still owed, oldest first.
 *
 * The one screen the teardown of the old system said was missing and worth
 * most: three buyers accounted for the bulk of what was outstanding, and
 * nobody could see it without adding up a ledger by hand.
 */
router.get('/payments/outstanding', requirePermission(MODULE, 'view'), async (req, res) => {
  const { supplierId } = req.query as Record<string, string | undefined>

  const bills = await prisma.purchaseInvoice.findMany({
    where: {
      status: { in: ['UNPAID', 'PARTIAL'] },
      ...(supplierId ? { supplierId } : {}),
    },
    select: {
      id: true,
      billNumber: true,
      supplierInvoiceNo: true,
      billDate: true,
      dueDate: true,
      totalAmount: true,
      tdsAmount: true,
      paidAmount: true,
      balanceAmount: true,
      status: true,
      supplier: { select: { id: true, code: true, name: true } },
      ...billTrailSelect,
    },
    orderBy: [{ dueDate: 'asc' }, { billDate: 'asc' }],
  })

  // Ageing is counted from the due date where the supplier gave terms, and
  // from the bill date where they did not — an undated bill is not "not yet
  // due", it is due now.
  const today = new Date()
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate())

  const data = bills.map((b) => {
    const reference = b.dueDate ?? b.billDate
    const refDay = new Date(reference.getFullYear(), reference.getMonth(), reference.getDate())
    const daysOverdue = Math.floor((startOfToday.getTime() - refDay.getTime()) / 86_400_000)

    return {
      ...b,
      daysOverdue: daysOverdue > 0 ? daysOverdue : 0,
      bucket:
        daysOverdue <= 0
          ? 'Not yet due'
          : daysOverdue <= 30
            ? '1-30 days'
            : daysOverdue <= 60
              ? '31-60 days'
              : daysOverdue <= 90
                ? '61-90 days'
                : 'Over 90 days',
    }
  })

  // What each supplier still has with them as advance (Supplier Advances, 23
  // Dec 2026), for "Advance with supplier ₹X" beside their bills. A field of
  // its own: the bills and the summary above are exactly as before, and an
  // advance is not a bill, so it is in neither.
  const bySupplier = new Map<string, { supplierId: string; supplierName: string; left: number }>()
  for (const a of await openAdvances(prisma, supplierId)) {
    const row = bySupplier.get(a.supplier.id) ?? { supplierId: a.supplier.id, supplierName: a.supplier.name, left: 0 }
    row.left = round2(row.left + a.left)
    bySupplier.set(a.supplier.id, row)
  }
  const advances = [...bySupplier.values()].sort((a, b) => a.supplierName.localeCompare(b.supplierName))

  // Bills still unpaid from the old books (Supplier Old Bills Part B, 24 Dec
  // 2026), oldest first, with what the books show owed on each — a field of
  // its own, like `advances`: an old bill is not a purchase bill, so `data`
  // and `summary` stay exactly as before. Empty until old bills are brought
  // in through Accounts → Opening.
  const oldBills = await openOldBills(prisma, supplierId || undefined)

  res.json({
    success: true,
    data,
    summary: {
      billCount: data.length,
      totalOutstanding: round2(data.reduce((s, b) => s + Number(b.balanceAmount), 0)),
      overdueCount: data.filter((b) => b.daysOverdue > 0).length,
      overdueAmount: round2(
        data.filter((b) => b.daysOverdue > 0).reduce((s, b) => s + Number(b.balanceAmount), 0)
      ),
    },
    advances,
    oldBills,
  })
})

/**
 * Advances still carrying money, oldest first, with what is left of each
 * (Supplier Advances, 23 Dec 2026) — the Set off window's list, narrowed to
 * one supplier with `?supplierId=`. Registered before `/payments/:id`, which
 * would otherwise read "advances" as a payment's id.
 */
router.get('/payments/advances', requirePermission(MODULE, 'view'), async (req, res) => {
  const { supplierId } = req.query as Record<string, string | undefined>
  res.json({ success: true, data: await openAdvances(prisma, supplierId) })
})

router.get('/payments/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const payment = await prisma.supplierPayment.findUnique({
    where: { id: req.params.id },
    include: paymentInclude,
  })
  if (!payment) throw new AppError('Payment not found', 404, 'NOT_FOUND')

  res.json({ success: true, data: payment })
})

/**
 * The payment voucher of a saved payment, to view and print from Payments made
 * (owner, 10 Dec 2026) — the payload SupplierPaymentDocument was drawn for: the
 * letterhead and template, the payment with the supplier's address, the bill,
 * and what was owed on it just before this payment (the bill's settleable
 * amount less the payments recorded before this one).
 */
router.get('/payments/:id/print', requirePermission(MODULE, 'view'), async (req, res) => {
  const payment = await prisma.supplierPayment.findUnique({
    where: { id: req.params.id },
    include: {
      supplier: {
        select: { name: true, code: true, address: true, city: true, state: true, pincode: true, gstin: true, phone: true },
      },
      warehouse: { select: { name: true } },
      bankAccount: { select: { accountName: true, bankName: true, accountNumber: true } },
      reversedBy: { select: { name: true } },
      createdBy: { select: { name: true } },
      invoice: {
        select: {
          id: true,
          billNumber: true,
          supplierInvoiceNo: true,
          supplierInvoiceDate: true,
          billDate: true,
          totalAmount: true,
          tdsAmount: true,
          noteAdjustment: true,
        },
      },
    },
  })
  if (!payment) throw new AppError('Payment not found', 404, 'NOT_FOUND')

  let invoice = null
  if (payment.invoice) {
    const earlier = await prisma.supplierPayment.aggregate({
      where: {
        invoiceId: payment.invoice.id,
        status: 'POSTED',
        id: { not: payment.id },
        createdAt: { lt: payment.createdAt },
      },
      _sum: { amount: true, tdsAmount: true },
    })
    // Advances set off against the bill before this payment was saved, on the
    // same clock as the payments above. Nothing for a bill never set off against.
    const earlierSetOffs = await prisma.supplierAdvanceSetOff.aggregate({
      where: { invoiceId: payment.invoice.id, createdAt: { lt: payment.createdAt } },
      _sum: { amount: true },
    })
    const settleable =
      Number(payment.invoice.totalAmount) - Number(payment.invoice.tdsAmount) - Number(payment.invoice.noteAdjustment)
    const { noteAdjustment: _n, id: _id, ...facts } = payment.invoice
    invoice = {
      ...facts,
      balanceBefore: round2(
        Math.max(0, settleable - Number(earlier._sum.amount ?? 0) - Number(earlier._sum.tdsAmount ?? 0) - Number(earlierSetOffs._sum.amount ?? 0))
      ),
    }
  }

  // An advance set off since it was paid (final review, 24 Dec 2026): which
  // bills it cleared, and what is still on account, so its voucher no longer
  // reads as wholly "to be set against bills to come". Added only for an
  // advance that has set-offs; any other payment's payload is as before.
  let advance: {
    setOffs: Array<{ billNumber: string; supplierInvoiceNo: string | null; setOffDate: Date; amount: number; oldBill?: true }>
    left: number
  } | null = null
  // Only an advance (`isAdvance`): a payment of an old bill has no purchase bill either.
  if (isAdvance(payment)) {
    const setOffs = await prisma.supplierAdvanceSetOff.findMany({
      where: { paymentId: payment.id },
      orderBy: [{ setOffDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        amount: true,
        setOffDate: true,
        openingBillNo: true,
        invoice: { select: { billNumber: true, supplierInvoiceNo: true } },
      },
    })
    if (setOffs.length) {
      const { left } = await advanceLeft(prisma, payment.id)
      advance = {
        setOffs: setOffs.map((s) => ({
          billNumber: s.invoice?.billNumber ?? s.openingBillNo ?? '',
          supplierInvoiceNo: s.invoice?.supplierInvoiceNo ?? null,
          setOffDate: s.setOffDate,
          amount: Number(s.amount),
          // Set off against an old bill (Part B): the voucher then reads "Old bill X", not
          // the bare number. Only on such a row; a purchase bill's row is as before.
          ...(!s.invoice && s.openingBillNo ? { oldBill: true as const } : {}),
        })),
        left,
      }
    }
  }

  // A payment of an old bill (Supplier Old Bills Part B, 24 Dec 2026): the old
  // bill's number and date, and what was owed on it just before this payment —
  // what the books show owed now, plus what this payment settled (while it
  // stands), plus what Purchase settled on it since (later payments and
  // set-offs, on the same clock as a bill's balance above). Added only for
  // such a payment; any other payment's payload is as before.
  let oldBill: { billNo: string; billDate: string | null; balanceBefore: number | null } | null = null
  if (!payment.invoice && payment.openingBillNo) {
    const billNo = payment.openingBillNo
    const found = await oldBillOwed(prisma, payment.supplierId, billNo).catch((e: unknown) => {
      // Taken out of Accounts → Opening since: the number still prints, without figures.
      if (e instanceof AppError && e.code === 'OLD_BILL_NOT_FOUND') return null
      throw e
    })
    let balanceBefore: number | null = null
    if (found) {
      const later = await prisma.supplierPayment.aggregate({
        where: {
          supplierId: payment.supplierId,
          invoiceId: null,
          openingBillNo: billNo,
          status: 'POSTED',
          id: { not: payment.id },
          createdAt: { gt: payment.createdAt },
        },
        _sum: { amount: true, tdsAmount: true },
      })
      const laterSetOffs = await prisma.supplierAdvanceSetOff.aggregate({
        where: { openingBillNo: billNo, payment: { supplierId: payment.supplierId }, createdAt: { gt: payment.createdAt } },
        _sum: { amount: true },
      })
      const thisOne = payment.status === 'POSTED' ? Number(payment.amount) + Number(payment.tdsAmount) : 0
      balanceBefore = round2(
        found.owed + thisOne + Number(later._sum.amount ?? 0) + Number(later._sum.tdsAmount ?? 0) + Number(laterSetOffs._sum.amount ?? 0)
      )
    }
    oldBill = { billNo, billDate: found?.billDate ?? null, balanceBefore }
  }

  const header = await getPrintHeader('SPAY')
  res.json({
    success: true,
    data: {
      ...header,
      amountInWords: amountInWords(Number(payment.amount)),
      payment: { ...payment, invoice, ...(advance ? { advance } : {}), ...(oldBill ? { oldBill } : {}) },
    },
  })
})

/**
 * Records one payment against a bill, inside the caller's transaction. Shared
 * by the payment screen and the cash expense, which pays as it books.
 */
async function recordPayment(
  tx: Prisma.TransactionClient,
  data: z.infer<typeof createPaymentSchema>,
  userId: string
) {
  // Held before anything is read: a second payment of the same bill — a Pay
  // while a Book Payment batch holding it is still saving — waits here and
  // then sees the first, instead of both passing the "what is owed" check.
  await lockRow(tx, 'purchaseBill', data.billId)
  const bill = await tx.purchaseInvoice.findUnique({
    where: { id: data.billId },
    select: {
      id: true,
      billNumber: true,
      supplierId: true,
      status: true,
      totalAmount: true,
      tdsAmount: true,
      noteAdjustment: true,
      billDate: true,
      supplier: { select: { name: true } },
    },
  })
  if (!bill) throw new AppError('That bill no longer exists', 404, 'NOT_FOUND')

  if (bill.status === 'CANCELLED') {
    throw new AppError(
      `${bill.billNumber} is cancelled. Nothing is owed on it.`,
      409,
      'BILL_CANCELLED'
    )
  }

  const when = data.paymentDate ?? new Date()

  // Paying before the bill was raised is somebody typing the wrong year, and
  // it puts the two documents in different periods.
  if (
    when <
    new Date(bill.billDate.getFullYear(), bill.billDate.getMonth(), bill.billDate.getDate())
  ) {
    throw new AppError(
      `${bill.billNumber} is dated after this payment. Check the date.`,
      400,
      'PAYMENT_BEFORE_BILL'
    )
  }

  const tds = round2(data.tdsAmount ?? 0)

  // TDS is deducted once. A bill records it when the deduction is known at
  // booking; a payment records it when it was not. Both together would pay
  // the supplier twice short and claim the same deduction twice.
  if (tds > 0 && Number(bill.tdsAmount) > 0) {
    throw new AppError(
      `${bill.billNumber} already has ₹${Number(bill.tdsAmount).toFixed(2)} of tax deducted on it. It comes off once — correct the bill if that figure is wrong.`,
      400,
      'TDS_ALREADY_ON_BILL'
    )
  }

  // Checked here rather than left to the foreign key, which would surface as
  // a database error nobody outside this file can read.
  if (data.warehouseId) {
    const where = await tx.warehouse.findUnique({
      where: { id: data.warehouseId },
      select: { id: true },
    })
    if (!where) throw new AppError('That location no longer exists', 400, 'BAD_LOCATION')
  }

  if (data.bankAccountId) {
    const account = await tx.bankAccount.findUnique({
      where: { id: data.bankAccountId },
      select: { id: true, accountName: true, isActive: true },
    })
    if (!account) throw new AppError('That account no longer exists', 400, 'BAD_ACCOUNT')
    if (!account.isActive) {
      throw new AppError(
        `${account.accountName} is closed. Pick the account the money really left.`,
        400,
        'ACCOUNT_CLOSED'
      )
    }
  }

  // What earlier payments already settled. Summed rather than read off the
  // bill so two clerks paying at the same moment cannot both pass the check
  // against a stale figure. Tax withheld counts: it left the bill even
  // though it never reached the supplier.
  const paid = await tx.supplierPayment.aggregate({
    where: { invoiceId: bill.id, status: 'POSTED' },
    _sum: { amount: true, tdsAmount: true },
  })
  // An advance set off against it settled part of it too, as in `syncBillFromPayments`.
  const alreadyPaid = round2(Number(paid._sum.amount ?? 0) + Number(paid._sum.tdsAmount ?? 0) + (await billSetOffTotal(tx, bill.id)))
  /*
   * Posted notes come off before the ceiling is worked out, exactly as they
   * do in `syncBillFromPayments`. The two have to subtract the same things
   * or this guard defends a number the bill does not agree with: the check
   * used to allow the whole bill total against a bill a debit note had
   * already reduced, and the excess then vanished into that function's
   * `Math.max(0, …)` — the supplier overpaid, the bill read PAID, and
   * nothing on the screen said where the difference went.
   */
  const settleable = round2(
    Number(bill.totalAmount) - Number(bill.tdsAmount) - Number(bill.noteAdjustment)
  )
  const owing = round2(settleable - alreadyPaid)

  if (owing <= 0) {
    // Nothing left to pay is not always "paid" — notes can settle a bill on
    // their own, and telling a clerk it was paid would send them looking for
    // a payment that was never made.
    throw new AppError(
      alreadyPaid > 0
        ? `${bill.billNumber} is already paid in full.`
        : `Nothing is owed on ${bill.billNumber} — the notes against it cover the whole bill.`,
      409,
      'BILL_ALREADY_PAID'
    )
  }

  const settles = round2(data.amount + tds)
  if (settles > owing) {
    throw new AppError(
      tds > 0
        ? `₹${data.amount.toFixed(2)} and ₹${tds.toFixed(2)} deducted comes to ₹${settles.toFixed(2)} — only ₹${owing.toFixed(2)} is left on ${bill.billNumber}.`
        : `That is more than is owed — only ₹${owing.toFixed(2)} is left on ${bill.billNumber}.`,
      400,
      'OVERPAYMENT'
    )
  }

  const paymentNumber = await nextDocumentNumber(tx, 'SP', when)
  // TDS still to deduct from this supplier: taken from what this payment leaves unpaid on the bill
  // (the cash paid is what it is; a payment of the whole bill leaves it for the next one).
  const carried = await pendingTdsToTake(tx, bill.supplierId, round2(owing - settles))

  const created = await tx.supplierPayment.create({
    data: {
      paymentNumber,
      supplierId: bill.supplierId,
      invoiceId: bill.id,
      warehouseId: data.warehouseId || null,
      bankAccountId: data.bankAccountId || null,
      paymentDate: when,
      amount: round2(data.amount),
      tdsAmount: round2(tds + carried.take),
      mode: data.mode,
      referenceNo: data.referenceNo?.trim() || null,
      chequeNo: data.chequeNo?.trim() || null,
      chequeDate: data.chequeDate ?? null,
      notes: data.notes ?? null,
      createdById: userId,
    },
    include: paymentInclude,
  })

  if (carried.take > 0) await takeTds(tx, { supplierId: bill.supplierId, tdsSectionId: carried.sectionId, amount: carried.take, paymentId: created.id, note: `Taken on ${paymentNumber}` })

  await syncBillFromPayments(tx, bill.id)
  await postWithin(tx, 'SUPPLIER_PAYMENT', created.id, userId)

  return created
}

/**
 * Records one payment of an old bill — a supplier's bill still unpaid from
 * the old books, brought in through Accounts → Opening (Supplier Old Bills
 * Part B, 24 Dec 2026) — inside the caller's transaction. Shared by Pay Old
 * Bill and Book Payment, as `recordPayment` is for purchase bills.
 *
 * It is a supplier payment with no purchase bill and the old bill's number
 * (`openingBillNo`, spelt as the books keep it), which the books post against
 * that number — so it is never an advance, and Accounts → Outstanding and
 * Purchase always agree on what is owed. What is owed is read from the books
 * (`oldBillOwed`), so:
 *   - the books must have started, and the payment be dated on or after that
 *     day: one that cannot reach the books would never bring the old bill down;
 *   - the supplier is locked before anything about the old bill is read, so
 *     two clerks paying it at once queue, and the second sees the first.
 *
 * The payment number is taken just before that lock. A bill payment takes its
 * number and then holds the supplier (`pendingTdsToTake`); taking the supplier
 * first here would let a bill payment and an old-bill payment of the same
 * supplier, saved at the same moment, wait on each other for ever. A refusal
 * rolls the whole transaction back, the number with it.
 *
 * Checked the way a bill payment is (date, location, account, more than is
 * owed), and tax deducted needs a section, as on an advance. TDS carried
 * forward on the supplier is not taken here: no purchase bill of theirs is
 * being paid.
 */
async function recordOldBillPayment(tx: Prisma.TransactionClient, data: OldBillPaymentInput, userId: string) {
  const when = data.paymentDate ?? new Date()
  const paymentNumber = await nextDocumentNumber(tx, 'SP', when)
  await lockRowNoKey(tx, 'supplier', data.supplierId)

  const supplier = await tx.supplier.findUnique({
    where: { id: data.supplierId },
    select: { id: true, name: true, tdsSectionId: true },
  })
  if (!supplier) throw new AppError('That supplier no longer exists', 400, 'BAD_SUPPLIER')

  // Read the way Pay advance reads it: India days.
  const books = await booksSettings(tx)
  if (!books.booksStart) {
    throw new AppError('Set the books start date in Accounts first.', 400, 'BOOKS_NOT_STARTED')
  }
  if (istDay(when) < books.booksStart) {
    throw new AppError(
      `The books start on ${dayText(books.booksStart)}. A payment made before then belongs in Accounts → Opening.`,
      400,
      'BEFORE_BOOKS_START'
    )
  }

  // 404 OLD_BILL_NOT_FOUND when the supplier has no old bill of that number.
  const bill = await oldBillOwed(tx, supplier.id, data.billNo)
  refuseSameNumber(bill)

  if (istDay(when) < bill.billDate) {
    throw new AppError(`Old bill ${bill.billNo} is dated after this payment. Check the date.`, 400, 'PAYMENT_BEFORE_BILL')
  }

  // The same two checks `recordPayment` makes, with the same words.
  if (data.warehouseId) {
    const where = await tx.warehouse.findUnique({ where: { id: data.warehouseId }, select: { id: true } })
    if (!where) throw new AppError('That location no longer exists', 400, 'BAD_LOCATION')
  }
  if (data.bankAccountId) {
    const account = await tx.bankAccount.findUnique({
      where: { id: data.bankAccountId },
      select: { id: true, accountName: true, isActive: true },
    })
    if (!account) throw new AppError('That account no longer exists', 400, 'BAD_ACCOUNT')
    if (!account.isActive) {
      throw new AppError(`${account.accountName} is closed. Pick the account the money really left.`, 400, 'ACCOUNT_CLOSED')
    }
  }

  // As on an advance: the section from the window, else the supplier's own,
  // and kept only when tax was actually deducted.
  const tds = round2(data.tdsAmount ?? 0)
  let tdsSectionId: string | null = null
  if (tds > 0) {
    tdsSectionId = data.tdsSectionId || supplier.tdsSectionId || null
    if (!tdsSectionId) {
      throw new AppError('Pick the TDS section this tax was deducted under.', 400, 'TDS_SECTION_NEEDED')
    }
    const section = await tx.tdsSection.findUnique({ where: { id: tdsSectionId }, select: { id: true } })
    if (!section) throw new AppError('That TDS section no longer exists', 400, 'BAD_TDS_SECTION')
  }

  // Tax deducted settles the old bill as the cash does, as on a purchase bill.
  const owed = bill.owed
  const settles = round2(data.amount + tds)
  if (owed < 0.005) {
    throw new AppError(`Nothing is owed on old bill ${bill.billNo} — it is already settled.`, 400, 'OVERPAYMENT')
  }
  if (settles > owed) {
    throw new AppError(
      tds > 0
        ? `${inr(data.amount)} and ${inr(tds)} deducted comes to ${inr(settles)} — only ${inr(owed)} is left on old bill ${bill.billNo}.`
        : `That is more than is owed — only ${inr(owed)} is left on old bill ${bill.billNo}.`,
      400,
      'OVERPAYMENT'
    )
  }

  const created = await tx.supplierPayment.create({
    data: {
      paymentNumber,
      supplierId: supplier.id,
      // Never both: no purchase bill, only the old bill's number as the books spell it.
      invoiceId: null,
      openingBillNo: bill.billNo,
      tdsSectionId,
      warehouseId: data.warehouseId || null,
      bankAccountId: data.bankAccountId || null,
      paymentDate: when,
      amount: round2(data.amount),
      tdsAmount: tds,
      mode: data.mode,
      referenceNo: data.referenceNo?.trim() || null,
      chequeNo: data.chequeNo?.trim() || null,
      chequeDate: data.chequeDate ?? null,
      notes: data.notes ?? null,
      createdById: userId,
    },
    include: paymentInclude,
  })

  // Strict: any failure to post refuses the save, rather than leaving a payment
  // the books do not have — what is owed on an old bill is read from the books.
  await postWithin(tx, 'SUPPLIER_PAYMENT', created.id, userId, { strict: true })
  return created
}

router.post('/payments', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createPaymentSchema.parse(req.body)

  const payment = await prisma.$transaction((tx) => recordPayment(tx, data, req.user!.id))

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'SupplierPayment',
    entityId: payment.id,
    after: payment,
  })

  res.status(201).json({
    success: true,
    data: payment,
    message: `${payment.paymentNumber} recorded against ${payment.invoice?.billNumber}.`,
  })
})

/**
 * Book Payment (owner, 10 Dec 2026): several bills of one supplier paid in
 * one go, with the payment details given once.
 *
 * Each bill still gets a payment of its own, through the same recordPayment
 * as the Pay button — so every bill's balance, history, reversal and accounts
 * entry work exactly as before. All of them are saved in one transaction: if
 * one bill is refused (paid elsewhere a moment ago, more than is owed), none
 * is saved and the message names that bill.
 *
 * Old bills too (Supplier Old Bills Part B, 24 Dec 2026): a request may also
 * name the supplier's old bills (`oldBills`), each paid after the purchase
 * bills through the same recordOldBillPayment as Pay Old Bill, in the same
 * transaction, with the same shared details. `supplierId` says whose they are
 * when no purchase bill is ticked. A request without `oldBills` is checked and
 * paid exactly as before: the schema gives it neither field (bulkPaymentSchema).
 */
router.post('/payments/bulk', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { bills, oldBills = [], supplierId = null, ...details } = bulkPaymentSchema.parse(req.body)
  // One moment for the whole run, so every payment in it carries the same date.
  const shared = { ...details, paymentDate: details.paymentDate ?? new Date() }

  const payments = await prisma.$transaction(
    async (tx) => {
      // Every bill held up front, always in the same order, so two batches
      // sharing bills queue instead of locking each other out.
      for (const id of [...new Set(bills.map((b) => b.billId))].sort()) {
        await lockRow(tx, 'purchaseBill', id)
      }
      const owners = await tx.purchaseInvoice.findMany({
        where: { id: { in: bills.map((b) => b.billId) } },
        select: { supplierId: true },
        distinct: ['supplierId'],
      })
      if (owners.length > 1) {
        throw new AppError(
          `These bills are from ${owners.length} suppliers. One payment run is one supplier's — pay them separately.`,
          400,
          'MIXED_SUPPLIERS'
        )
      }
      // Old bills (Part B) are the same supplier's as the bills. Never set on
      // a request without old bills.
      const billsSupplierId = owners[0]?.supplierId ?? null
      if (supplierId && billsSupplierId && billsSupplierId !== supplierId) {
        const named = await tx.supplier.findUnique({ where: { id: supplierId }, select: { name: true } })
        throw new AppError(
          `These bills are not from ${named?.name ?? 'that supplier'}. One payment run is one supplier's — pay them separately.`,
          400,
          'MIXED_SUPPLIERS'
        )
      }
      // One at a time, in the order sent: each takes the next number and
      // posts its own accounts entry.
      const made = []
      for (const b of bills) {
        made.push(
          await recordPayment(tx, { ...shared, billId: b.billId, amount: b.amount, tdsAmount: 0 }, req.user!.id)
        )
      }
      // Then the old bills, the same way and after the purchase bills: each
      // locks the supplier only once the bills above are held and paid. No
      // tax is taken here, as for the bills.
      const oldBillsOf = supplierId || billsSupplierId
      if (oldBills.length && !oldBillsOf) throw new AppError('Pick the supplier', 400, 'BAD_SUPPLIER')
      for (const o of oldBills) {
        made.push(
          await recordOldBillPayment(
            tx,
            { ...shared, supplierId: oldBillsOf as string, billNo: o.billNo, amount: o.amount, tdsAmount: 0, tdsSectionId: null },
            req.user!.id
          )
        )
      }
      return made
    },
    { timeout: 60_000, maxWait: 10_000 }
  )

  for (const payment of payments) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'SupplierPayment',
      entityId: payment.id,
      after: payment,
    })
  }

  const total = payments.reduce((s, p) => s + Number(p.amount), 0)
  res.status(201).json({
    success: true,
    data: payments,
    message:
      payments.length === 1
        ? `${payments[0].paymentNumber} recorded against ${payments[0].invoice ? payments[0].invoice.billNumber : `old bill ${payments[0].openingBillNo}`}.`
        : `${payments.length} payments recorded: ${payments.map((p) => p.paymentNumber).join(', ')} — ₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`,
  })
})

/**
 * Pay old bill (Supplier Old Bills Part B, 24 Dec 2026): a supplier's bill
 * still unpaid from the old books, paid from Purchase. Its own route, so the
 * Pay button, Book Payment and Pay advance are untouched; every check is in
 * recordOldBillPayment, which Book Payment shares.
 */
router.post('/payments/old-bill', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = oldBillPaymentSchema.parse(req.body)

  const payment = await prisma.$transaction((tx) => recordOldBillPayment(tx, data, req.user!.id), {
    timeout: 30_000,
    maxWait: 10_000,
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'SupplierPayment',
    entityId: payment.id,
    after: payment,
  })

  const tds = Number(payment.tdsAmount)
  res.status(201).json({
    success: true,
    data: payment,
    message:
      `${payment.paymentNumber}: ${inr(Number(payment.amount))} paid against old bill ${payment.openingBillNo} of ${payment.supplier.name}.` +
      (tds > 0 ? ` ${inr(tds)} tax deducted under ${payment.tdsSectionRef?.section ?? 'its section'}.` : ''),
  })
})

/** "₹7,500.00" — how the advance and set-off messages write a figure. */
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * Pay advance (Supplier Advances Part A, 23 Dec 2026): money paid to a
 * supplier before there is a bill to pay — a share of a fabric order up
 * front, say. It is a supplier payment with no bill, which the model and the
 * books have always allowed: it posts as an advance on the supplier's
 * account ("Paid to … on account") until it is set off against their bills.
 *
 * Its own route, so the Pay button and Book Payment are untouched. Checked
 * the way a bill payment is (location, account), plus what only an advance
 * needs: the supplier, since no bill says who it is for; the order, when one
 * is named, has to be theirs and still live; and tax deducted needs a section
 * to sit under, from the window or else the supplier's own, since there is
 * no bill to take one from. TDS carried forward on the supplier is never
 * taken here — it comes off what a bill still owes, and an advance owes
 * nothing yet.
 */
router.post('/payments/advance', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = advancePaymentSchema.parse(req.body)

  const payment = await prisma.$transaction(
    async (tx) => {
      const supplier = await tx.supplier.findUnique({
        where: { id: data.supplierId },
        select: { id: true, name: true, isActive: true, tdsSectionId: true },
      })
      if (!supplier) throw new AppError('That supplier no longer exists', 400, 'BAD_SUPPLIER')
      if (!supplier.isActive) {
        throw new AppError(`${supplier.name} is marked inactive. Pick an active supplier.`, 400, 'BAD_SUPPLIER')
      }

      // The order is a reference only — it reserves and settles nothing — but
      // one that is not theirs, or is gone, would point the set-off at the
      // wrong bills later.
      if (data.purchaseOrderId) {
        const po = await tx.purchaseOrder.findUnique({
          where: { id: data.purchaseOrderId },
          select: { id: true, poNumber: true, supplierId: true, status: true, deletedAt: true },
        })
        if (!po || po.deletedAt) throw new AppError('That purchase order no longer exists', 400, 'BAD_PO')
        if (po.supplierId !== supplier.id) {
          throw new AppError(`${po.poNumber} is not ${supplier.name}'s order. Pick one of theirs, or leave it empty.`, 400, 'BAD_PO')
        }
        if (po.status === 'CANCELLED') {
          throw new AppError(`${po.poNumber} is cancelled. Pick a live order, or leave it empty.`, 400, 'BAD_PO')
        }
      }

      // The same two checks `recordPayment` makes, with the same words.
      if (data.warehouseId) {
        const where = await tx.warehouse.findUnique({ where: { id: data.warehouseId }, select: { id: true } })
        if (!where) throw new AppError('That location no longer exists', 400, 'BAD_LOCATION')
      }
      if (data.bankAccountId) {
        const account = await tx.bankAccount.findUnique({
          where: { id: data.bankAccountId },
          select: { id: true, accountName: true, isActive: true },
        })
        if (!account) throw new AppError('That account no longer exists', 400, 'BAD_ACCOUNT')
        if (!account.isActive) {
          throw new AppError(`${account.accountName} is closed. Pick the account the money really left.`, 400, 'ACCOUNT_CLOSED')
        }
      }

      // The section is kept only when tax was actually deducted; with none it
      // would be a section on a payment that deducted nothing.
      const tds = round2(data.tdsAmount ?? 0)
      let tdsSectionId: string | null = null
      if (tds > 0) {
        tdsSectionId = data.tdsSectionId || supplier.tdsSectionId || null
        if (!tdsSectionId) {
          throw new AppError('Pick the TDS section this tax was deducted under.', 400, 'TDS_SECTION_NEEDED')
        }
        const section = await tx.tdsSection.findUnique({ where: { id: tdsSectionId }, select: { id: true } })
        if (!section) throw new AppError('That TDS section no longer exists', 400, 'BAD_TDS_SECTION')
      }

      const when = data.paymentDate ?? new Date()

      // An advance dated before the books start would never reach them —
      // posting leaves out everything before that day — yet could still clear
      // a bill that is in them (final review, 24 Dec 2026). Money paid ahead
      // before the books start is an opening balance, entered in Accounts.
      const books = await booksSettings(tx)
      if (books.booksStart && istDay(when) < books.booksStart) {
        throw new AppError(
          `The books start on ${dayText(books.booksStart)}. Money paid ahead before then belongs in Accounts → Opening.`,
          400,
          'BEFORE_BOOKS_START'
        )
      }

      const paymentNumber = await nextDocumentNumber(tx, 'SP', when)

      const created = await tx.supplierPayment.create({
        data: {
          paymentNumber,
          supplierId: supplier.id,
          invoiceId: null,
          purchaseOrderId: data.purchaseOrderId || null,
          tdsSectionId,
          warehouseId: data.warehouseId || null,
          bankAccountId: data.bankAccountId || null,
          paymentDate: when,
          amount: round2(data.amount),
          tdsAmount: tds,
          mode: data.mode,
          referenceNo: data.referenceNo?.trim() || null,
          chequeNo: data.chequeNo?.trim() || null,
          chequeDate: data.chequeDate ?? null,
          notes: data.notes ?? null,
          createdById: req.user!.id,
        },
        include: paymentInclude,
      })

      await postWithin(tx, 'SUPPLIER_PAYMENT', created.id, req.user!.id)
      return created
    },
    { timeout: 30_000, maxWait: 10_000 }
  )

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'SupplierPayment',
    entityId: payment.id,
    after: payment,
  })

  const tds = Number(payment.tdsAmount)
  res.status(201).json({
    success: true,
    data: payment,
    message:
      `${payment.paymentNumber}: ${inr(Number(payment.amount))} paid to ${payment.supplier.name} as an advance.` +
      (tds > 0 ? ` ${inr(tds)} tax deducted under ${payment.tdsSectionRef?.section ?? 'its section'}.` : ''),
  })
})

/**
 * Reverses a payment.
 *
 * Not a delete. A bounced cheque, a duplicate entry, money sent to the wrong
 * account — all of them are things that *happened*, and removing the row
 * removes the evidence that the mill ever tried to pay. The payment stays,
 * stops settling its bill, and the bill reopens for the amount.
 *
 * The document number is not released. The series counts up and never hands
 * the same number out twice, which is the point of it.
 */
router.post(
  '/payments/:id/reverse',
  requirePermission(MODULE, 'delete'),
  async (req: AuthRequest, res) => {
    const { reason } = z
      .object({
        reason: z
          .string({ required_error: 'Say why it is being reversed' })
          .trim()
          .min(3, 'Say why it is being reversed')
          .max(500),
      })
      .parse(req.body ?? {})

    const payment = await prisma.$transaction(async (tx) => {
      // Held first (Supplier Advances, 23 Dec 2026), so a set-off being written
      // on this advance at the same moment is either seen below or waits for
      // this and then finds the advance reversed.
      await lockRow(tx, 'supplierPayment', req.params.id)
      const before = await tx.supplierPayment.findUnique({
        where: { id: req.params.id },
        select: { id: true, paymentNumber: true, status: true, invoiceId: true, openingBillNo: true, supplierId: true },
      })
      if (!before) throw new AppError('That payment no longer exists', 404, 'NOT_FOUND')
      if (before.status === 'REVERSED') {
        throw new AppError(`${before.paymentNumber} is already reversed.`, 409, 'ALREADY_REVERSED')
      }
      // An advance still set off against bills is reversed only once those are
      // removed, and one Accounts has partly settled only once that entry is
      // undone. Never the case for a payment against a bill.
      await refuseIfSetOff(tx, before)
      await refuseIfSettledInAccounts(tx, before)

      // What pending TDS it took is pending again.
      await undoPendingTds(tx, { paymentId: before.id }, before.paymentNumber)
      const updated = await tx.supplierPayment.update({
        where: { id: before.id },
        data: {
          status: 'REVERSED',
          reversedAt: new Date(),
          reversedById: req.user!.id,
          reversalReason: reason,
        },
        include: paymentInclude,
      })

      if (before.invoiceId) await syncBillFromPayments(tx, before.invoiceId)
      await postWithin(tx, 'SUPPLIER_PAYMENT', before.id, req.user!.id)

      return updated
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'SupplierPayment',
      entityId: payment.id,
      after: payment,
    })

    res.json({
      success: true,
      data: payment,
      // An advance paid no bill, so none is owed again (final review, 24 Dec
      // 2026). A payment of an old bill (Part B) leaves that old bill owed
      // again. A payment against a bill keeps its words.
      message: isAdvance(payment)
        ? `${payment.paymentNumber} reversed. It no longer counts as an advance to ${payment.supplier.name}.`
        : !payment.invoiceId && payment.openingBillNo
          ? `${payment.paymentNumber} reversed. Old bill ${payment.openingBillNo} is owed again.`
          : `${payment.paymentNumber} reversed. ${payment.invoice?.billNumber ?? 'The bill'} is owed again.`,
    })
  }
)

/**
 * Refuses to reverse or delete an advance that is still set off against
 * bills (Supplier Advances, 23 Dec 2026): those bills would stay cleared by
 * money that no longer counts. The set-offs are removed first, and the
 * message names the bills to find them by. Never fires for a payment against
 * a bill — only an advance has set-offs.
 *
 * The caller holds the payment's lock (`lockRow(tx, 'supplierPayment', id)`)
 * before calling, as `writeSetOffs` and `deleteSetOff` do before touching
 * set-offs, so none can be written between this check and the change.
 *
 * Only an advance is asked about (`isAdvance`; Part B, 24 Dec 2026): a payment
 * against a purchase bill or an old bill is never set off, so it returns at
 * once — `writeSetOffs` refuses both.
 */
async function refuseIfSetOff(
  tx: Prisma.TransactionClient,
  payment: { id: string; paymentNumber: string; invoiceId: string | null; openingBillNo: string | null }
) {
  if (!isAdvance(payment)) return
  if (!(await hasSetOffs(tx, payment.id))) return
  const rows = await tx.supplierAdvanceSetOff.findMany({
    where: { paymentId: payment.id },
    orderBy: [{ setOffDate: 'asc' }, { createdAt: 'asc' }],
    select: { openingBillNo: true, invoice: { select: { billNumber: true } } },
  })
  const bills = [...new Set(rows.map((r) => r.invoice?.billNumber ?? r.openingBillNo ?? ''))].filter(Boolean)
  throw new AppError(
    `Remove the set-offs of ${payment.paymentNumber} first (${bills.join(', ')}).`,
    409,
    'HAS_SET_OFFS'
  )
}

/**
 * Refuses to reverse or delete an advance that Accounts has partly settled
 * (final review, 24 Dec 2026) — a refund typed in Accounts as a Receipt
 * against it, say. Undoing the advance would leave that entry settling money
 * that was never advanced, so the entry is cancelled or reversed first, and
 * the message names it. Only an advance is asked about (`isAdvance`): a
 * payment against a bill, or of an old bill (Part B), returns at once, with no
 * read at all.
 *
 * Called after `refuseIfSetOff`, under the same payment lock.
 */
async function refuseIfSettledInAccounts(
  tx: Prisma.TransactionClient,
  payment: { id: string; paymentNumber: string; supplierId: string; invoiceId: string | null; openingBillNo: string | null }
) {
  if (!isAdvance(payment)) return
  const settled = await settledElsewhereDetail(tx, payment)
  if (Math.abs(settled.amount) < 0.005) return
  const many = settled.voucherNos.length > 1
  throw new AppError(
    `${inr(Math.abs(settled.amount))} of ${payment.paymentNumber} was settled in Accounts by ${settled.voucherNos.join(', ')}. Cancel or reverse ${many ? 'those entries' : 'that entry'} first.`,
    409,
    'SETTLED_IN_ACCOUNTS'
  )
}

/**
 * Set off an advance (Supplier Advances Part A, 23 Dec 2026): part or all of
 * what is left of an advance clears one or more of that supplier's bills.
 *
 * One transaction, so nothing is saved unless all of it is: the set-off rows
 * (`writeSetOffs` locks the advance and each bill first and makes every
 * check — more than is left, more than a bill owes, another supplier's bill,
 * a cancelled bill, the dates, tax taken twice); then each bill's paid,
 * balance and status worked out again, now counting the set-off; then the
 * advance's voucher rewritten to show the bills it cleared and the rest as
 * advance, as Sales rewrites a receipt applied to invoices. No journal of
 * its own: in a closed month only the voucher's bill references change.
 *
 * Old bills too (Supplier Old Bills Part B, 24 Dec 2026): `oldBills` sets the
 * advance off against the supplier's old bills by number, checked by
 * `writeSetOffs`; there is no bill row to sync — the voucher rewrite is what
 * brings each old bill down in the books. A request without `oldBills` runs
 * and reads exactly as before.
 */
router.post('/payments/:id/set-offs', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const parsed = setOffSchema.parse(req.body)
  // Today when the window sends no date — fixed here so the audit row says the date the set-off got.
  const input = { ...parsed, setOffDate: parsed.setOffDate ?? new Date() }
  const advanceId = req.params.id

  const { payment, left, billNumbers, oldBillNos } = await prisma.$transaction(
    async (tx) => {
      const { billIds, oldBillNos } = await writeSetOffs(tx, advanceId, input, req.user!.id)
      for (const billId of billIds) await syncBillFromPayments(tx, billId)
      // Strict only when old bills are set off: their balance lives in the books alone.
      await postWithin(tx, 'SUPPLIER_PAYMENT', advanceId, req.user!.id, { strict: oldBillNos.length > 0 })

      const payment = await tx.supplierPayment.findUniqueOrThrow({ where: { id: advanceId }, include: paymentInclude })
      const numberOf = new Map(
        payment.advanceSetOffs.flatMap((s) => (s.invoice ? [[s.invoice.id, s.invoice.billNumber] as const] : []))
      )
      const { left } = await advanceLeft(tx, advanceId)
      return { payment, left, billNumbers: billIds.map((id) => numberOf.get(id) ?? id), oldBillNos }
    },
    { timeout: 30_000, maxWait: 10_000 }
  )
  // What the message names: the purchase bills as before, then each old bill as "old bill …".
  const cleared = [...billNumbers, ...oldBillNos.map((no) => `old bill ${no}`)]

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'SupplierPayment',
    entityId: payment.id,
    // The advance with every set-off it now has, and which of them this one made.
    after: {
      ...payment,
      setOffMade: {
        setOffDate: input.setOffDate,
        note: input.note ?? null,
        bills: input.bills.map((b, i) => ({ billId: b.billId, billNumber: billNumbers[i], amount: b.amount })),
        // Only when the request named old bills, so every other audit row reads as before.
        ...(oldBillNos.length
          ? { oldBills: (input.oldBills ?? []).map((o, i) => ({ billNo: oldBillNos[i], amount: o.amount })) }
          : {}),
      },
    },
  })

  res.json({
    success: true,
    data: payment,
    message: `${payment.paymentNumber} set off against ${cleared.join(', ')}.${left > 0 ? ` ${inr(left)} stays as advance.` : ''}`,
  })
})

/**
 * Undo a set-off (Supplier Advances Part A, 23 Dec 2026), with a reason:
 * the bill is owed that amount again and the advance has it back, and the
 * advance's voucher is rewritten to match — the reverse of the set-off, in
 * one transaction the same way.
 */
router.delete(
  '/payments/:id/set-offs/:setOffId',
  requirePermission(MODULE, 'delete'),
  async (req: AuthRequest, res) => {
    const { reason } = removeSetOffSchema.parse(req.body ?? {})
    const advanceId = req.params.id

    const { payment, removed, bill, oldBill } = await prisma.$transaction(
      async (tx) => {
        // The advance held first, as `deleteSetOff` holds it, so the row read
        // here for the audit trail is the very one it removes.
        await lockRow(tx, 'supplierPayment', advanceId)
        const removed = await tx.supplierAdvanceSetOff.findUnique({
          where: { id: req.params.setOffId },
          select: {
            id: true,
            paymentId: true,
            invoiceId: true,
            openingBillNo: true,
            amount: true,
            setOffDate: true,
            note: true,
            createdById: true,
            createdAt: true,
            invoice: { select: { billNumber: true } },
          },
        })
        // Refuses a row that is gone or belongs to another advance.
        const { billId } = await deleteSetOff(tx, advanceId, req.params.setOffId)
        const bill = billId ? await syncBillFromPayments(tx, billId) : null
        // Strict when the set-off was against an old bill, whose balance lives in the books alone.
        await postWithin(tx, 'SUPPLIER_PAYMENT', advanceId, req.user!.id, { strict: !!removed?.openingBillNo })

        const payment = await tx.supplierPayment.findUniqueOrThrow({ where: { id: advanceId }, include: paymentInclude })
        // An old bill's set-off (Part B): what the books now show owed on it,
        // for the message. Never read for a purchase bill's set-off.
        const oldBill =
          !billId && removed?.openingBillNo
            ? await oldBillOwed(tx, payment.supplierId, removed.openingBillNo).catch((e: unknown) => {
                if (e instanceof AppError && e.code === 'OLD_BILL_NOT_FOUND') return null
                throw e
              })
            : null
        return { payment, removed, bill, oldBill }
      },
      { timeout: 30_000, maxWait: 10_000 }
    )

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'SupplierPayment',
      entityId: payment.id,
      before: { setOffRemoved: removed },
      after: { ...payment, setOffRemoved: { id: req.params.setOffId, billNumber: removed?.invoice?.billNumber ?? removed?.openingBillNo ?? null }, removeReason: reason },
    })

    res.json({
      success: true,
      data: payment,
      message: bill
        ? `Set-off removed: ${bill.billNumber} is owed ${inr(Number(bill.balanceAmount))} again.`
        : oldBill
          ? `Set-off removed: old bill ${oldBill.billNo} is owed ${inr(oldBill.owed)} again.`
          : `Set-off removed from ${payment.paymentNumber}.`,
    })
  }
)

// ── Files against a payment ─────────────────────────────────────────────────
//
// The bank advice, the cheque counterfoil, the UTR screenshot. The same three
// steps as an order's files — ask for a link, send the file straight to
// storage, then record it — so the file never travels through the API.

router.get('/payments/:id/attachments', requirePermission(MODULE, 'view'), async (req, res) => {
  const rows = await prisma.supplierPaymentAttachment.findMany({
    where: { paymentId: req.params.id },
    include: attachmentInclude,
    orderBy: { createdAt: 'asc' },
  })
  res.json({ success: true, data: rows })
})

/** Step one: a one-use link to send the file to. Nothing is recorded yet. */
router.post(
  '/payments/:id/attachments/upload-url',
  requirePermission(MODULE, 'create'),
  async (req, res) => {
    const { fileName, sizeBytes } = z
      .object({
        fileName: z.string().min(1, 'The file needs a name').max(255),
        sizeBytes: z
          .number()
          .int()
          .positive('That file is empty')
          .max(MAX_FILE_BYTES, `Files have to be ${MAX_FILE_BYTES / 1024 / 1024}MB or smaller`),
      })
      .parse(req.body)

    const payment = await prisma.supplierPayment.findUnique({
      where: { id: req.params.id },
      select: { id: true, paymentNumber: true },
    })
    if (!payment) throw new AppError('Payment not found', 404, 'NOT_FOUND')

    const already = await prisma.supplierPaymentAttachment.count({
      where: { paymentId: payment.id },
    })
    if (already >= MAX_FILES_PER_DOCUMENT) {
      throw new AppError(
        `${payment.paymentNumber} already has ${MAX_FILES_PER_DOCUMENT} files. Remove one before adding another.`,
        409,
        'TOO_MANY_FILES'
      )
    }

    const path = storagePathFor('supplier-payments', payment.id, fileName)
    const { uploadUrl } = await signedUploadUrl(path)

    res.json({ success: true, data: { uploadUrl, storagePath: path, fileName, sizeBytes } })
  }
)

/** Step three: the file is in the bucket, so record it. */
router.post(
  '/payments/:id/attachments',
  requirePermission(MODULE, 'create'),
  async (req: AuthRequest, res) => {
    const { fileName, storagePath } = z
      .object({
        fileName: z.string().min(1).max(255),
        storagePath: z.string().min(1),
      })
      .parse(req.body)

    const payment = await prisma.supplierPayment.findUnique({
      where: { id: req.params.id },
      select: { id: true, paymentNumber: true },
    })
    if (!payment) throw new AppError('Payment not found', 404, 'NOT_FOUND')

    // A path is only ever handed out for one payment, and this is what stops a
    // reply being replayed against another one.
    if (!storagePath.startsWith(`supplier-payments/${payment.id}/`)) {
      throw new AppError('That file does not belong to this payment', 400, 'WRONG_DOCUMENT')
    }

    // The browser told us the size. Ask storage instead — the row must describe
    // a file that is really there, at the size it really is.
    const { sizeBytes, mimeType } = await statObject(storagePath)
    if (sizeBytes > MAX_FILE_BYTES) {
      await removeObject(storagePath).catch(() => {})
      throw new AppError(
        `That file is ${(sizeBytes / 1024 / 1024).toFixed(1)}MB. The limit is ${MAX_FILE_BYTES / 1024 / 1024}MB.`,
        400,
        'FILE_TOO_LARGE'
      )
    }

    const attachment = await prisma.supplierPaymentAttachment.create({
      data: {
        paymentId: payment.id,
        fileName,
        storagePath,
        mimeType,
        sizeBytes,
        uploadedById: req.user!.id,
      },
      include: attachmentInclude,
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'SupplierPaymentAttachment',
      entityId: attachment.id,
      after: attachment,
    })

    res.status(201).json({ success: true, data: attachment })
  }
)

/**
 * Book Payment's proof (owner, 10 Dec 2026): one bank advice for a run that
 * paid several bills. The file goes up once, onto the run's first payment, and
 * this copies every file of that payment onto the others — a copy each, as a
 * supplier's PI is carried onto its order, so removing it from one payment
 * never pulls it from another. After the payments, never inside their save: a
 * storage hiccup must not undo money already recorded, so whatever did not
 * copy is named in the reply for the form to say.
 */
router.post(
  '/payments/:id/attachments/copy',
  requirePermission(MODULE, 'create'),
  async (req: AuthRequest, res) => {
    const { paymentIds } = z
      .object({ paymentIds: z.array(z.string().min(1)).min(1).max(100) })
      .parse(req.body)

    const source = await prisma.supplierPayment.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        supplierId: true,
        attachments: { orderBy: { createdAt: 'asc' }, take: MAX_FILES_PER_DOCUMENT },
      },
    })
    if (!source) throw new AppError('Payment not found', 404, 'NOT_FOUND')
    const ids = [...new Set(paymentIds)]
    if (ids.includes(source.id)) {
      throw new AppError('A payment already has its own files', 400, 'SAME_PAYMENT')
    }
    const targets = await prisma.supplierPayment.findMany({
      where: { id: { in: ids } },
      select: { id: true, paymentNumber: true, supplierId: true, _count: { select: { attachments: true } } },
    })
    if (targets.length !== ids.length) throw new AppError('Payment not found', 404, 'NOT_FOUND')
    if (targets.some((t) => t.supplierId !== source.supplierId)) {
      throw new AppError('Those payments are to another supplier', 400, 'MIXED_SUPPLIERS')
    }

    let copied = 0
    const fileFailures: Array<{ payment: string; name: string; why: string }> = []
    for (const t of targets) {
      let room = MAX_FILES_PER_DOCUMENT - t._count.attachments
      for (const f of source.attachments) {
        if (room <= 0) {
          fileFailures.push({ payment: t.paymentNumber, name: f.fileName, why: `already has ${MAX_FILES_PER_DOCUMENT} files` })
          continue
        }
        try {
          const path = storagePathFor('supplier-payments', t.id, f.fileName)
          await copyObject(f.storagePath, path)
          const attachment = await prisma.supplierPaymentAttachment.create({
            data: {
              paymentId: t.id,
              fileName: f.fileName,
              storagePath: path,
              mimeType: f.mimeType,
              sizeBytes: f.sizeBytes,
              uploadedById: req.user!.id,
            },
            include: attachmentInclude,
          })
          await writeAuditLog(req, {
            module: MODULE,
            action: 'CREATE',
            entityType: 'SupplierPaymentAttachment',
            entityId: attachment.id,
            after: attachment,
          })
          copied++
          room--
        } catch (err) {
          fileFailures.push({
            payment: t.paymentNumber,
            name: f.fileName,
            why: err instanceof Error ? err.message : 'no reason given',
          })
        }
      }
    }

    res.json({ success: true, data: { copied }, fileFailures })
  }
)

/** A link that works for a few minutes. The bucket itself stays private. */
router.get('/payment-attachments/:id/link', requirePermission(MODULE, 'view'), async (req, res) => {
  const file = await prisma.supplierPaymentAttachment.findUnique({ where: { id: req.params.id } })
  if (!file) throw new AppError('That file is no longer here', 404, 'NOT_FOUND')

  res.json({
    success: true,
    data: { url: await signedDownloadUrl(file.storagePath), fileName: file.fileName },
  })
})

router.delete(
  '/payment-attachments/:id',
  requirePermission(MODULE, 'delete'),
  async (req: AuthRequest, res) => {
    const file = await prisma.supplierPaymentAttachment.findUnique({
      where: { id: req.params.id },
      include: attachmentInclude,
    })
    if (!file) throw new AppError('That file is no longer here', 404, 'NOT_FOUND')

    // The row goes first. A row pointing at a file that is gone is a broken
    // download; a file with no row is invisible and merely wastes space.
    await prisma.supplierPaymentAttachment.delete({ where: { id: file.id } })
    await removeObject(file.storagePath).catch(() => {})

    await writeAuditLog(req, {
      module: MODULE,
      action: 'DELETE',
      entityType: 'SupplierPaymentAttachment',
      entityId: file.id,
      before: file,
    })

    res.json({ success: true, message: `${file.fileName} removed.` })
  }
)

export default router
