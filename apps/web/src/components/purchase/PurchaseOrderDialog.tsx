'use client'

import { packsFor, packText } from '@ld-erp/shared'
import { useQtyRules } from '@/lib/qtyRules'
import { QtyProblem } from '@/components/ui/QtyProblem'
import { taxOverridePayload } from './ChargeTaxDetails'
import { PurchaseChargesTable, type ChargeTableRow } from './PurchaseChargesTable'
import { PurchaseSummary } from './PurchaseSummary'
import { chargeGstLabel } from './chargeRules'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  X,
  Loader2,
  AlertCircle,
  Plus,
  Trash2,
  ShoppingCart,
  Printer,
  Calculator,
  FileText,
  Package,
  Truck,
  Paperclip,
  ScrollText,
  MapPin,
  User,
  MessageSquare,
  UploadCloud,
  Save as SaveIcon,
  History,
  Pencil,
  MapPinned,
  Check,
  ClipboardList,
  ChevronUp,
  ChevronDown,
  Copy,
  Layers,
  Receipt,
} from 'lucide-react'
import { Section } from '@/components/purchase/Section'
import type { EnquiryQuote, EnquiryRecord as EnquiryLite } from '@/components/purchase/enquiryTypes'
import { api, apiErrorMessage, ApiError, can, masterResource, type Paginated } from '@/lib/api'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { MasterQuickDialog } from '@/components/masters/MasterQuickDialog'
import { outsideBrandFormFields } from '@/components/masters/brandFormFields'
import { supplierFormFields } from '@/components/masters/supplierFormFields'
import { warehouseFormFields } from '@/components/masters/warehouseFormFields'
import { IndentItemsDialog, indentReference, type IndentPick, type IndentRow } from '@/components/purchase/IndentItemsDialog'
import { NewItemDialog, type NewItem } from '@/components/purchase/NewItemDialog'
import { SampleNeedsDialog, type SamplePick, type SampleStore } from '@/components/purchase/SampleNeedsDialog'
import {
  isSampleStore,
  needsOverReason,
  sampleLabelOf,
  sampleLineLabel,
  sampleReference,
  type SampleMaterialRef,
} from '@/components/purchase/sampleLines'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { usedParameters, type GroupInfo } from './VariantGroupPicker'
import { Dot, VariantChips, madeValues } from './VariantChips'
import { freshLineKey, keepsRow, lineNumbers, newCombos, parentOfKey, pickedFrom, regroup, savedLineKeys } from '@/lib/poGroups'
import { cartesian, type Value } from '@/components/masters/variantCombos'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'
import { priceDocument, chargeConfigOf, chargeSnapshot, savedChargeConfig, SAMPLE_OVER_REASON_MIN, sampleNeedRate, type ChargeMasterConfig, type ChargeTaxSnapshot, type ChargeGstMode, type SampleNeed } from '@ld-erp/shared'
import { amountInWords } from '@ld-erp/shared'
import { type HsnOption } from '@/components/purchase/TaxBreakdown'
import { PreviewConfirmDialog, PREVIEW_NUMBER, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import { PurchaseOrderDocument, type PurchaseOrderPrint } from '@/components/print/docs/PurchaseOrderDocument'

/**
 * Raising a purchase order.
 *
 * Opens over the order list rather than on a page of its own: the clerk is
 * looking at what has already been ordered when they decide to order more, and
 * taking that list away to ask for a supplier loses the context that prompted
 * it. The list stays behind, dimmed.
 *
 * The form is laid out as the job is done, not as the table is shaped — what
 * the order is, what is on it, who it is from, where it goes, what it says.
 * Only the middle section is real work; the rest is mostly already known.
 */

/**
 * Where a discount is allowed to sit on this order.
 *
 * The buyer picks it before typing any figures, because it decides which
 * discount boxes are live. Stored in `poType`, a column that has existed since
 * the first migration and that nothing has ever set until now.
 */
export type PoType = 'ITEM_LEVEL' | 'ORDER_LEVEL' | 'NONE'

export interface PoLine {
  /** The saved line's own id. Absent on a row the form is still building. */
  id?: string
  itemId: string
  description?: string | null
  /** The style number as it was typed. */
  styleNo?: string | null
  /** The master style that text turned out to be, when it matched one. */
  styleId?: string | null
  qty: number | string
  /**
   * The pack the quantity and rate are in (a box of 20 pcs); empty for the
   * item's own unit. The order stores the quantity in the item's own unit and
   * this beside it, so a saved line reopens as the boxes it was ordered in.
   */
  uomId?: string | null
  /** What one pack held when saved (a saved line only). */
  uomFactor?: number | string
  unitRate: number | string
  discount: number | string
  gstRate: number | string
  /** Priced by the API. Absent on a line the form is still building. */
  amount?: number | string
  /**
   * The requisition line this was lifted from, when it came off the indent
   * list rather than being typed.
   *
   * Carried so the indent knows how much of its request has been ordered, and
   * so a purchase can be traced back to the job that needed it. Null on every
   * line a buyer types themselves, which is most of them.
   */
  mrLineId?: string | null
  /** The indent's number, for the note under the row. Browser only. */
  mrNumber?: string | null
  /**
   * The enquiry line this rate came off, when the order was raised from an
   * enquiry rather than typed.
   *
   * Carried so the enquiry knows how much of what it quoted has actually been
   * placed — which is what lets a cancelled order hand its quantity straight
   * back, and what stops the same quote being ordered twice.
   */
  enquiryLineId?: string | null
  /**
   * The sample BOM line this buys for, when it came off the sample needs
   * (here, or Sampling's own "Raise purchase order") rather than being typed.
   *
   * Carried so the sample knows what has been bought for it, and so the goods
   * are received into a sample store and nowhere else. Sent back on every
   * save: the server rebuilds an order's lines wholesale, so a line that
   * forgot it would quietly stop counting for the sample.
   */
  sampleMaterialId?: string | null
  /**
   * Why this line orders more than the sample still needs. Required by the
   * server only while it does; kept by it only while it does.
   */
  sampleOverReason?: string | null
  /** "SMP-2627-0012 · Body", for the note under the row. Browser only. */
  sampleRef?: string | null
  /**
   * What the sample still needed when this line was picked, to know when the
   * quantity has gone past it. Browser only, and unknown (null) on an order
   * reopened for editing — by then the sample's figure already counts this
   * order's own line, so it cannot say what is "more".
   */
  sampleOpen?: number | null
  /** Set by the server on a saved line that buys for a sample. */
  sampleMaterial?: SampleMaterialRef | null
  /**
   * Whether `discount` is a percentage or a number of rupees.
   *
   * Browser only. A stored line keeps a percentage, so a rupee figure is
   * converted on save — against the quantity and rate *as they are then*,
   * which is why what was typed is kept rather than converted on entry. Change
   * the quantity after typing ₹200 off and it is still ₹200.
   */
  discountUnit?: '%' | 'INR'
  /*
   * The four below never leave the browser. They are how one row remembers
   * what it is in the middle of choosing: which category is narrowing its item
   * dropdown, and what has been typed into its code box before it matches
   * anything. Stripped in `payload`.
   */
  categoryId?: string
  subcategoryId?: string
  codeText?: string
  /**
   * An item made in colours and sizes (7 Dec 2026). On the row it was picked
   * on, `parentItemId` and what is ticked (`picked`, parameter → values); that
   * row has no item of its own and is never saved. On each line made from it,
   * `groupOf` the parent: the line itself is an ordinary line on its variant.
   */
  parentItemId?: string
  picked?: Record<string, string[]>
  groupOf?: string
  /**
   * The line's note (8 Dec 2026): on a heading row, what is typed in its
   * note box; on a saved colour row, the note it was saved with. Sent on
   * every colour row of the line, so removing a colour cannot lose it.
   */
  lineNote?: string | null
  /** On a heading row: "Same rate for all colours" and its rate. Starts off. */
  sameRate?: boolean
  sameRateValue?: string
  /** Sent back by the API on a saved line, so the row can reopen showing it. */
  style?: { id: string; code: string; name: string } | null
  /** Set by the server when the line was raised off an indent. */
  mrLine?: {
    id: string
    requestedQty: string | number
    mr: { id: string; mrNumber: string } | null
  } | null
  /** How much of this line has actually arrived, and what is still due —
      sent by the list and the detail call, absent on a form's own draft. */
  receivedQty?: string | number
  pendingQty?: string | number
  /** Set once the balance of this line has been written off as not coming. */
  shortClosed?: boolean
  shortCloseReason?: string | null
  shortClosedAt?: string | null
  shortClosedBy?: { id: string; name: string } | null
  item?: {
    id: string
    code: string
    name: string
    hsnCode: string | null
    uom?: { symbol: string } | null
    category?: { id: string; name: string; parent?: { id: string; name: string } | null } | null
    /** A fabric's design and colour, as set on the item in the Items master. */
    designNo?: string | null
    color?: string | null
    /** Set on a finished good, whose colour is already in its name. */
    styleId?: string | null
    size?: string | null
    /** A colour's fabric, so a saved order regroups its colour rows under it. */
    parentItemId?: string | null
    parentItem?: { id: string; code: string; name: string } | null
  }
}

/**
 * Whether an order may be deleted (to the recycle bin or for good): a draft
 * never sent to the supplier (the user's rule, 27 Nov 2026). Anything else is
 * cancelled. `wasSent` comes from the list, which also knows drafts sent
 * before `sentAt` was kept.
 */
export const neverSentDraft = (po: Pick<PurchaseOrder, 'status' | 'sentAt' | 'approvedAt' | 'wasSent'>) =>
  po.status === 'DRAFT' && !po.sentAt && !po.approvedAt && !po.wasSent

/** Fabric shows its design number and colour; thread its colour; nothing else either. */
const FABRIC = /fabric/i
const THREAD = /thread/i

/**
 * A picker option's sub-line with the item's design and colour after it, so
 * three "Cotton Twill" in the list read as three and typing 1164 finds one.
 */
const withShade = (sub: string | null | undefined, it: ShadeFields & { _count?: { variants?: number } | null }) =>
  [sub, itemShade(it), it._count?.variants ? `${it._count.variants} colours / sizes — pick which` : null].filter(Boolean).join(' · ') || undefined

/** An item named in a list or a heading: its name, then its design and colour when it has them. */
const nameWithShade = (it: { name: string } & ShadeFields) => [it.name, itemShade(it)].filter(Boolean).join(' · ')

/** An item named in a sentence: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const nameInWords = (it: { name: string } & ShadeFields) => (itemShade(it) ? `${it.name} (${itemShade(it)})` : it.name)

export interface PurchaseOrder {
  id: string
  poNumber: string
  supplierId: string
  poDate: string
  poType?: string | null
  /** A service order — labour, job charges — billed rather than received. */
  isService?: boolean
  deliveryDate: string | null
  deliveryWarehouseId: string | null
  deliveryCustomerId: string | null
  /** When it was first sent to the supplier; never cleared (27 Nov 2026). */
  sentAt?: string | null
  approvedAt?: string | null
  /** From the order list: it has been with the supplier at some point. */
  wasSent?: boolean
  /** The in-house brand the purchase is for; null for a common purchase. */
  brandId?: string | null
  brand?: { id: string; name: string } | null
  /** The customer's brand it is bought for (Masters → Outside Brands), a reference only. */
  outsideBrandId?: string | null
  outsideBrand?: { id: string; name: string } | null
  enquiryNo: string | null
  enquiryDate: string | null
  reference: string | null
  /** Who at the supplier it is for; printed as "Kind Attention". */
  kindAttention?: string | null
  /** Who in the mill asked for the goods; fills the receipt's "Ordered by". */
  orderedBy?: string | null
  /** What this order was billed to, as it read the day it was raised. */
  supplierAddress?: string | null
  remark: string | null
  status: string
  subtotal: string | number
  discountAmount: string | number
  taxableAmount: string | number
  cgst: string | number
  sgst: string | number
  igst: string | number
  roundOff: string | number
  totalAmount: string | number
  otherCharges?: string | number | null
  charges?: {
    id?: string
    taxSnapshot?: ChargeTaxSnapshot | null
    chargeTypeId: string
    amount: string | number
    /** Where gstRate comes from — see resolveCharges on the server. Absent on an order saved before 13 Nov 2026 reads as NONE. */
    gstMode?: ChargeGstMode | null
    hsnCodeId?: string | null
    gstRate: string | number
    /** Sent by the list and the detail call, so a charge can be named rather
        than shown as an unexplained figure. Absent on a form's own draft. */
    chargeType?: { id: string; name: string } | null
    hsnCode?: { id: string; code: string; description: string } | null
  }[]
  notes: string | null
  terms: string | null
  supplier?: {
    id: string
    name: string
    code: string
    gstin: string | null
    stateCode: string | null
    /** Sent with the order so the terms can be read off it rather than looked
        up in the supplier master. */
    paymentTerms?: string | null
    creditDays?: number | null
  }
  lines?: PoLine[]

  /*
   * Read-only company the server sends back with an order.
   *
   * The form posts the ids above; the list and the detail call return these
   * alongside them so a screen can print where the goods are going and who
   * raised the order without a second request. Optional throughout, because
   * an order the form is still building has none of them.
   */
  deliveryWarehouse?: { id: string; name: string; address?: string | null } | null
  deliveryCustomer?: { id: string; name: string; code?: string | null } | null
  createdBy?: { id: string; name: string } | null
  approvedBy?: { id: string; name: string } | null
  /** How many files are attached, so a list can say so without fetching them. */
  _count?: { attachments: number } | null
}

/** One kind of charge the mill puts on a purchase — transport, freight, dyeing. */
/** One of the places a supplier bills from. */
export interface SupplierAddressRow {
  id: string
  label: string | null
  address: string
  city: string | null
  state: string | null
  stateCode: string | null
  pincode: string | null
  country: string | null
  gstin: string | null
  isDefault: boolean
}

/** One line of a supplier address, as the panel and the order both read it. */
export const addressLine = (a: SupplierAddressRow) =>
  [a.address, a.city, a.state, a.pincode, a.country]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(', ')

/** One time this item was bought, for the hint under Rate and the panel behind it. */
interface RateHistoryRow {
  id: string
  poNumber: string
  poDate: string | null
  status: string
  supplierName: string
  qty: string | number
  unitRate: string | number
  amount: string | number
  /** The pack it was bought in, when it was: the rate is per it. */
  packSymbol?: string | null
  packFactor?: number
  /** The rate per the item's own unit, to compare orders in different packs. */
  ratePerPiece?: number
}

/** A past order's rate brought to the unit a line is in now: ₹4.95 a piece is ₹99 for a line in boxes of 20. */
const rateFor = (h: RateHistoryRow, lineFactor: number) =>
  Math.round((h.ratePerPiece ?? num(h.unitRate)) * lineFactor * 100) / 100

/**
 * The rate typed on the item in the Items master, in the unit a line is in —
 * ₹5 a piece is ₹100 for a line in boxes of 20 — or '' when the master has
 * none. A row starts on it (the owner, 10 Dec 2026); the buyer types over it
 * with what the supplier quoted.
 */
const masterRateOf = (item: Option | undefined, uomId?: string | null): string => {
  const rate = num(item?.standardRate)
  if (!item || rate <= 0) return ''
  const pack = uomId ? item.buyUnits?.find((u) => u.uom.id === uomId) : undefined
  return String(Math.round(rate * (pack ? Number(pack.factor) : 1) * 100) / 100)
}

interface ChargeTypeOption extends ChargeMasterConfig {
  id: string
  name: string
  /** The GST charged on this charge. The amount itself is always typed in. */
  defaultGstRate: string | number
  /**
   * What this charge usually comes to as a share of the order, if the mill has
   * set one under Masters -> Charges.
   *
   * Never applied on its own — it is only what the percentage helper opens
   * on, so a buyer who agrees the usual rate gets it in one press and a buyer
   * who agreed something else types over it. 0 means nobody has set one.
   */
  percentOfValue?: string | number | null
  /** How a new row of this charge starts its GST, and the SAC it starts from when that is HSN. */
  defaultGstMode?: ChargeGstMode
  defaultHsnCodeId?: string | null
  defaultHsnCode?: { code: string } | null
}

interface Option {
  id: string
  code?: string
  name: string
  gstin?: string | null
  stateCode?: string | null
  hsnCode?: string | null
  standardRate?: string | number | null
  /** On an item: the GST its HSN code carries in Masters → HSN / SAC Codes, else the item's own (lib/hsn on the server). */
  taxRate?: { rate: string | number } | null
  uom?: { symbol: string } | null
  /** The packs an item is bought in (a box of 20 pcs), the usual one first. */
  buyUnits?: Array<{ factor: string | number; isDefault: boolean; uom: { id: string; symbol: string; decimalPlaces?: number } }>
  categoryId?: string | null
  category?: { id: string; name: string } | null
  /** A fabric's design number and colour, set in the Items master. */
  designNo?: string | null
  color?: string | null
  parentId?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  pincode?: string | null
  phone?: string | null
  email?: string | null
  /** A supplier's contact person: fills the order's "Kind attention". */
  contactPerson?: string | null
  paymentTerms?: string | null
  creditDays?: number | null
  // A customer keeps two addresses. Goods are taxed where they land, so the
  // shipping one wins wherever both are set.
  shippingStateCode?: string | null
  billingStateCode?: string | null
  shippingGstin?: string | null
  shippingAddress?: string | null
  shippingCity?: string | null
  shippingPincode?: string | null
  billingAddress?: string | null
  billingCity?: string | null
  billingPincode?: string | null
  /** On an item: the parent it is a colour / size variant of, and on a parent how many variants it has. */
  parentItemId?: string | null
  _count?: { variants?: number } | null
  /** On an item: the style it is a garment of, as the item master sends it. */
  styleId?: string | null
  style?: { id: string; code: string; name: string } | null
  /** On a store: SAMPLING for a sample store, GENERAL (or nothing) for any other. */
  purpose?: string | null
}

/**
 * Whether the sampling module is switched on for this mill. Read once: Next
 * writes the value in when the app is built, so it cannot change while the
 * form is open. Off, the form has no sample needs to offer.
 */
const SAMPLING_ON = process.env.NEXT_PUBLIC_SAMPLING_ENABLED === 'true'

/**
 * Everything that ties a row to a sample, taken off. For a copied row, and
 * for a row whose item is changed by hand: a sample line is for one material,
 * and the same link on another item would be refused by the server anyway.
 */
const SAMPLE_UNLINKED: Partial<PoLine> = {
  sampleMaterialId: null,
  sampleOverReason: null,
  sampleRef: null,
  sampleOpen: null,
  sampleMaterial: null,
}

interface Attachment {
  id: string
  fileName: string
  sizeBytes: number
  mimeType: string | null
  uploadedBy?: { id: string; name: string } | null
  createdAt: string
}

interface CompanyLite {
  name?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  pincode?: string | null
  stateCode?: string | null
  gstin?: string | null
  email?: string | null
}

/**
 * The biggest file that may be attached, and the most files on one order.
 *
 * Kept the same as the API and the storage bucket. This copy only exists so
 * the form can say no immediately rather than after the file has been sent;
 * the server and the bucket are what actually enforce it.
 */
const TERMS_MAX = 4000
const NOTES_MAX = 1000
const MAX_FILE_MB = 50
const MAX_FILES = 5

const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

const inr = (v: number) =>
  v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** One boxed group. Every section is the same shape so the form reads as a list of steps. */
/**
 * One width per column of the item table, read by both the header and the rows.
 *
 * The table is `w-full table-fixed`, so it always fills the box it is in and
 * the header row's widths are what decide the layout. A row cell that quietly
 * disagreed with its header would be a trap for whoever edits this next, so
 * both sides read from here.
 *
 * Item and Description are blank on purpose. Under a fixed layout the columns
 * that declare no width of their own share out whatever is left over, so those
 * two stretch to fill a wide screen instead of leaving a band of white space
 * to the right of Amount. They are also the two that earn it: a free-typed
 * description and a full item name are the only cells holding a sentence, the
 * rest being a figure or a short code that gains nothing from being wider.
 *
 * The table's `min-w` below is the sum of the fixed widths plus a workable
 * share for those two, so a narrow screen scrolls sideways rather than
 * crushing thirteen columns into whatever it has.
 */
/*
 * The widths of the item table.
 *
 * Category and subcategory share one column, stacked. They are how a row finds
 * its item, not part of the order — neither is sent to the server — and as
 * two full columns they took 256px of the row to narrow a dropdown, which left
 * the item code cell too narrow to show an item code. Stacked they cost one
 * column, and the pair still reads as one thing, which is what it is.
 *
 * That, and trimming what the money columns hold, brings the table inside the
 * dialog on a 1366px laptop. It scrolled sideways before, and a table that
 * scrolls hides its own right-hand end: the buyer could not see the amount
 * while typing the rate.
 */
/**
 * A value the item dropdown carries that is not an item.
 *
 * Picking it opens the new-item window instead of setting the row. A row in
 * the dropdown is where somebody looks when the thing they want is not in the
 * dropdown — a button elsewhere on the panel is not, and they abandon the
 * form or pick a near-enough item instead. The second is worse: six months on,
 * the purchase history says the mill bought something it did not.
 */
const ADD_NEW = '__new__'

const COL = {
  num: 'w-8',
  // Remove and copy, side by side.
  remove: 'w-16',
  item: 'w-56',
  category: 'w-40',
  // Wide enough for a whole style code (LD-SH-2601) now that it fills in
  // from the item; at w-24 its last digit was cut off.
  style: 'w-28',
  description: 'w-32',
  qty: 'w-28',
  rate: 'w-32',
  // Wide enough for the figure and the % / rupees switch beside it. At w-28
  // the two shared 112px and the figure was clipped to a single bracket.
  discount: 'w-36',
  tax: 'w-24',
  amount: 'w-28',
  // The old form's "Item & Description" (8 Dec 2026): category, item and
  // description in one cell; a colour line's colour and its description.
  itemDesc: 'w-[39rem]',
  net: 'w-24',
} as const

/*
 * `Section` moved to its own file so the payment form can wear the same
 * chrome without pulling this module in behind it. Re-exported because three
 * other forms already import it from here.
 */
export { Section }

/** The same badges as the order list, so a status reads the same in both places. */
const PO_STATUS: Record<string, { label: string; cls: string }> = {
  DRAFT: { label: 'Draft', cls: 'badge-neutral' },
  SENT: { label: 'Sent', cls: 'badge-info' },
  PARTIALLY_RECEIVED: { label: 'Part received', cls: 'badge-warning' },
  COMPLETED: { label: 'Completed', cls: 'badge-success' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-danger' },
}

/**
 * Whether a charge type is the "Other Charges" one.
 *
 * Matched by name, ignoring case and spaces, because it is an ordinary row in
 * Masters → Charges put there by a migration — it has no flag of its own, and
 * "Other charges" or "OTHER CHARGES" typed by hand is the same charge.
 */
const isOtherChargesType = (t: { name: string }) =>
  t.name.replace(/\s+/g, '').toLowerCase() === 'othercharges'

/** The last rate an item was bought at, under its rate box; one press to take it while nothing has been typed there. */
function LastRate({ rate, use }: { rate: number; use?: () => void }) {
  return use ? (
    <p className="whitespace-nowrap text-[10px]">
      <button type="button" onClick={use} className="text-primary font-medium hover:underline" title="Put this rate in the box">
        Use last {inr(rate)}
      </button>
    </p>
  ) : (
    <p className="text-muted-foreground whitespace-nowrap text-[10px]">Last {inr(rate)}</p>
  )
}

/**
 * A fabric line's key (21 Dec 2026, the owner: the same item may go on one
 * order more than once): the fabric's id for its first line, `id#2` for the
 * next, so each line keeps its own colours, style and note (lib/poGroups).
 * A row's `parentItemId` and `groupOf` hold the key; the fabric is pidOf(key).
 */
const pidOf = parentOfKey

export function PurchaseOrderDialog({
  open,
  onClose,
  onSaved,
  record,
  fromEnquiry,
  fromSample,
  service,
}: {
  open: boolean
  onClose: () => void
  onSaved: () => void
  record?: PurchaseOrder | null
  /**
   * A service purchase order: labour, job charges, a repair. Its rows open
   * on the expense heads, there are no indents to pull from, and it is billed
   * rather than received.
   */
  service?: boolean
  /**
   * The enquiry this order is being raised from.
   *
   * Prefills the supplier, the lines and the rates the supplier quoted, and
   * carries the link through to the server so the enquiry can say what has been
   * placed against it. Ignored when `record` is set: an order already saved has
   * its own enquiry and must not be re-pointed at another one from a stale link.
   *
   * The PI number is deliberately NOT sent from here. The server reads it off
   * the enquiry row, because the reference a price is defended with must come
   * from the recorded document rather than from a form.
   */
  fromEnquiry?: { enquiry: EnquiryLite; quote: EnquiryQuote } | null
  /**
   * The sample lines this order is being raised for, from Sampling's "Raise
   * purchase order".
   *
   * A new order opens with one row per line, each at what the sample still
   * needs, delivered to `sampleStoreId` (the sample store its goods must be
   * received into) and referenced by the samples' numbers. Ignored when
   * `record` is set, like `fromEnquiry`: an order already saved keeps its own
   * lines.
   */
  fromSample?: { needs: SampleNeed[]; sampleStoreId: string | null } | null
}) {
  const isEdit = Boolean(record)
  const serviceMode = Boolean(service) || Boolean(record?.isService)
  /** Only for a new order — see the prop's note. */
  const source = isEdit ? null : (fromEnquiry ?? null)
  const enquiry = source?.enquiry ?? null
  /** Whose answer the order is being built on — the rates come off this. */
  const quote = source?.quote ?? null
  /** Only for a new order, and never for a service order — see the prop's note. */
  const sampleSource = isEdit || serviceMode ? null : (fromSample ?? null)
  /*
   * What the form resets on, rather than the object itself. A page that
   * writes `fromSample={{ needs, sampleStoreId }}` hands over a new object on
   * every render, and resetting on that would wipe the order every time
   * anything on the page behind it changed. The lines and the store are what
   * make it a different order.
   */
  const sampleSourceKey = sampleSource
    ? `${sampleSource.needs.map((n) => n.sampleMaterialId).join(',')}|${sampleSource.sampleStoreId ?? ''}`
    : ''

  const [suppliers, setSuppliers] = useState<Option[]>([])
  // "Add new supplier" from the supplier list: the name typed in its search,
  // while the supplier form is open over this one.
  const [newSupplier, setNewSupplier] = useState<{ name: string } | null>(null)
  const [items, setItems] = useState<Option[]>([])
  // Items made in colours and sizes (their variants are in `items`): picked once, then by colour and size.
  const [parentItems, setParentItems] = useState<Option[]>([])
  /** Each parent's colours, sizes and variants, loaded when it is picked; and one being added to now. */
  const [groupInfo, setGroupInfo] = useState<Record<string, GroupInfo>>({})
  const [groupBusy, setGroupBusy] = useState<string | null>(null)
  const [groupProblem, setGroupProblem] = useState<Record<string, string | null>>({})
  /** The fabrics whose colours have been asked for, so each is fetched once. */
  const groupAsked = useRef(new Set<string>())
  /** A fabric line's colours, by its key: held once per fabric, shared by every line of it. */
  const infoOf = (key?: string | null) => (key ? groupInfo[pidOf(key)] : undefined)
  const [warehouses, setWarehouses] = useState<Option[]>([])
  /** A location typed into the Location box that is not in the list yet: its Warehouses form is open. */
  const [newLocation, setNewLocation] = useState<string | null>(null)
  const [customers, setCustomers] = useState<Option[]>([])
  const [categories, setCategories] = useState<Option[]>([])
  const [styles, setStyles] = useState<Option[]>([])
  const [chargeTypes, setChargeTypes] = useState<ChargeTypeOption[]>([])
  /** Every active HSN / SAC code, offered to a charge taken "By HSN / SAC code". */
  const [hsnCodes, setHsnCodes] = useState<HsnOption[]>([])
  const [company, setCompany] = useState<CompanyLite | null>(null)

  // Header
  const [supplierId, setSupplierId] = useState('')
  const [poType, setPoType] = useState<PoType>('NONE')
  const [indentOpen, setIndentOpen] = useState(false)
  const [sampleNeedsOpen, setSampleNeedsOpen] = useState(false)
  /**
   * Which row asked for an item the master does not hold yet.
   *
   * The index, not the line itself: the window is modal, so no row can be
   * added or removed while it is open and the index cannot go stale under it.
   */
  const [newItemFor, setNewItemFor] = useState<number | null>(null)
  /** What was typed when "+ Add new item" was pressed: the new item's starting name or code. */
  const [newItemSeed, setNewItemSeed] = useState<{ name?: string; code?: string }>({})
  /**
   * "+ Add new item" from a row's Item code or Item name list (8 Dec 2026, the
   * owner): the new-item window over the order, saved to Masters → Items and
   * picked on that row. Typed in the code box, text that looks like a code (no
   * spaces; a digit or a dash) starts the code; anything else starts the name.
   */
  const openNewItem = (index: number, typed: string, from: 'code' | 'name') => {
    const text = typed.trim()
    const looksLikeCode = from === 'code' && text !== '' && !/\s/.test(text) && /[\d-]/.test(text)
    setNewItemSeed(looksLikeCode ? { code: text.toUpperCase() } : text ? { name: text } : {})
    setNewItemFor(index)
  }
  const [warehouseId, setWarehouseId] = useState('')
  /// The date on the order. Asked for now, so a back-dated order lands in the
  /// right month rather than always taking today.
  const [poDate, setPoDate] = useState('')
  /** When the goods are wanted by. Optional; printed on the order; never before its date. */
  const [deliveryDate, setDeliveryDate] = useState('')
  /// The next number, previewed. Read-only: it is allocated by the server when
  /// the order is written, because two people filling this form at once must
  /// not be shown the same number as though it were theirs.
  const [nextPoNumber, setNextPoNumber] = useState('')
  const [reference, setReference] = useState('')
  const [kindAttention, setKindAttention] = useState('')
  const [orderedBy, setOrderedBy] = useState('')
  // The contact person last filled in, so choosing another supplier replaces
  // it — but never what somebody typed.
  const filledAttention = useRef('')
  // The in-house brand this purchase is for (Masters → In House Brands); blank for a common one.
  const [brandId, setBrandId] = useState('')
  const [brands, setBrands] = useState<Array<{ id: string; name: string }>>([])
  // The customer's brand it is bought for (Masters → Outside Brands): a reference only, never in the number.
  const [outsideBrandId, setOutsideBrandId] = useState('')
  const [outsideBrands, setOutsideBrands] = useState<Array<{ id: string; name: string }>>([])
  /** "+ Add new" in the Outside Brand box: what was typed. */
  const [outsideForm, setOutsideForm] = useState<string | null>(null)
  /// The indent lines taken onto this order, and the reference they last wrote:
  /// the box follows them until somebody types in it themselves.
  const [indentRows, setIndentRows] = useState<IndentRow[]>([])
  /// The same for the sample lines taken onto it: the reference names the samples.
  const [sampleTaken, setSampleTaken] = useState<Array<{ sampleMaterialId: string; requestNumber: string }>>([])
  const [autoReference, setAutoReference] = useState<string | null>(null)
  /// Internal. Unlike `notes` it is not printed on the supplier's copy, which
  /// is the whole reason the two are separate fields.
  const [remark, setRemark] = useState('')
  const [deliverTo, setDeliverTo] = useState<'ORGANIZATION' | 'CUSTOMER'>('ORGANIZATION')
  const [deliveryCustomerId, setDeliveryCustomerId] = useState('')
  const [discountAmount, setDiscountAmount] = useState('')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState('')
  // Today's standard terms from Settings → Documents. A saved order keeps the
  // terms it was made with; this is what the box offers to bring it up to date.
  const [standardTerms, setStandardTerms] = useState<string | null>(null)
  const termsDiffer = !!standardTerms?.trim() && terms.trim() !== standardTerms.trim()

  /*
   * What has been typed against each kind of charge, keyed by charge type id.
   *
   * A map rather than a list because the rows are the charge master's rows —
   * the form does not decide which charges exist, Masters → Charges does.
   */
  const [charges, setCharges] = useState<Record<string, string>>({})
  /**
   * The charges added to this order, in the order they were added.
   *
   * The totals used to show a box for every purchase charge in the master,
   * whether the order had it or not — so a near-duplicate entry in the master
   * ("Freight / Courier" and "Freight / Courier Charges") showed twice on
   * every order. Now a charge appears only once somebody adds it.
   */
  const [shownCharges, setShownCharges] = useState<string[]>([])
  /**
   * Whether each charge's box holds rupees or a percentage, keyed by charge
   * type id. Rupees unless switched.
   *
   * A percentage is of the goods value before GST — "freight 10%" on ₹12,000
   * of fabric is ₹1,200 — and follows the goods while the form is open. What
   * is saved is the rupee figure it came to: the order records an amount, so
   * it reopens in rupees.
   */
  const [chargeOverrides, setChargeOverrides] = useState<Record<string, ChargeTaxSnapshot>>({})
  /**
   * Charge types taken off this order in this form (25 Nov 2026). Added
   * again, such a charge is a new entry: it takes today's Masters → Charges
   * setting, not the one the saved order holds — the saved setting stays only
   * on an entry that was kept.
   */
  const [freshCharges, setFreshCharges] = useState<string[]>([])
  const [chargeUnit, setChargeUnit] = useState<Record<string, '%' | 'INR'>>({})
  /**
   * Each charge's GST, keyed by charge type id: where the rate comes from
   * (`chargeGstMode`), which HSN / SAC code when it is HSN (`chargeHsnId`),
   * and the rate typed by hand when it is manual (`chargeGstRate`).
   *
   * A charge is always typed as the figure before GST, and its GST is always
   * worked out and added on top — never read as already inside the figure.
   */
  const [chargeGstMode, setChargeGstMode] = useState<Record<string, ChargeGstMode>>({})
  const [chargeHsnId, setChargeHsnId] = useState<Record<string, string>>({})
  const [chargeGstRate, setChargeGstRate] = useState<Record<string, string>>({})
  /**
   * The old "Other charges" box of an order saved before Other Charges became
   * a charge type. '' when there is none.
   *
   * Moved onto the "Other Charges" charge row as soon as the charge master has
   * loaded (see the effect below). Both are the supplier's figure with any GST
   * already in it, so the move changes nothing in the total. Only when that
   * type cannot be found does the figure stay here.
   */
  const [legacyOther, setLegacyOther] = useState('')

  /** Takes a charge off the order: its row, its amount, its ₹/% and its GST go. */
  const removeCharge = (id: string) => {
    setShownCharges((prev) => prev.filter((x) => x !== id))
    const drop = <T,>(prev: Record<string, T>) => {
      const next = { ...prev }
      delete next[id]
      return next
    }
    setCharges(drop)
    setChargeUnit(drop)
    setChargeGstMode(drop)
    setChargeHsnId(drop)
    setChargeGstRate(drop)
    setChargeOverrides(drop)
    setFreshCharges((prev) => (prev.includes(id) ? prev : [...prev, id]))
  }

  /*
   * Charges already on a saved order whose type has since been retired in the
   * master. The server only takes live purchase charges, so they cannot be
   * saved again — said here rather than dropped without a word.
   */
  const retiredCharges = useMemo(
    () =>
      chargeTypes.length === 0
        ? []
        : (record?.charges ?? []).filter(
            (c) => Number(c.amount) > 0 && !chargeTypes.some((t) => t.id === c.chargeTypeId)
          ),
    [record, chargeTypes]
  )
  /*
   * What each item on the form has been bought at before, keyed by item.
   *
   * Fetched once per item and kept, because the same history feeds two things:
   * the "Last" figure under the Rate cell, and the panel behind View history.
   * Asking twice for the same item would be two round trips for one answer.
   */
  const [rateHistory, setRateHistory] = useState<Record<string, RateHistoryRow[]>>({})
  /* Which item's history is open in the panel, if any. */
  const [historyFor, setHistoryFor] = useState<string | null>(null)
  /*
   * The chosen supplier's addresses, and which one this order is billed to.
   *
   * Held separately from `suppliers` because they arrive per supplier: loading
   * every address of every supplier to fill one panel would be most of the
   * master for one line of text.
   */
  const [supplierAddresses, setSupplierAddresses] = useState<SupplierAddressRow[]>([])
  const [supplierAddressId, setSupplierAddressId] = useState('')
  const [addressPickerOpen, setAddressPickerOpen] = useState(false)
  const [addressFormFor, setAddressFormFor] = useState<'new' | string | null>(null)
  const [savingAddress, setSavingAddress] = useState(false)
  const [addressError, setAddressError] = useState<string | null>(null)
  const BLANK_ADDRESS = {
    label: '',
    address: '',
    city: '',
    state: '',
    stateCode: '',
    pincode: '',
    gstin: '',
    isDefault: false,
  }
  const [newAddress, setNewAddress] = useState(BLANK_ADDRESS)
  /*
   * Items already asked about. A ref rather than state so that the effect
   * below does not have to depend on it — depending on the answers while also
   * writing them is how a fetch loop starts.
   */
  const askedFor = useRef<Set<string>>(new Set())

  /*
   * The order's lines. Each carries its own item, its own category narrowing
   * and its own figures, because the table is where a line is both entered and
   * corrected now.
   */
  const [lines, setLines] = useState<PoLine[]>([])
  // Nothing about the item picker is held here any more — see `blankLine`.
  const [attachments, setAttachments] = useState<Attachment[]>([])
  // Files chosen on a new order, held here until it has a number to hang them
  // on. They go up the moment it is saved.
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
  // The supplier's PI scan, on an order raised from his quote. Already in
  // storage against the enquiry; the server copies it onto the order on save.
  const [carriedFiles, setCarriedFiles] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(false)
  /* "or drag and drop" is printed on the drop zone, so it has to work, and a
     dragged file does not trigger :hover. Declared up here with the rest:
     below the `return null` that closes this form it would be called on an
     open form and skipped on a closed one, and React matches hooks up by the
     order they are called in. */
  const [dragOver, setDragOver] = useState(false)

  const [saving, setSaving] = useState<'draft' | 'send' | 'print' | null>(null)
  /**
   * The order as it will print, shown before it is saved (5 Dec 2026). Every
   * save button opens it with its own mode; only its Confirm & Save runs
   * `save`. Up here with the other hooks, above the `return null` below.
   */
  const preview = usePreviewConfirm<'draft' | 'send' | 'print'>()
  /** A save was pressed on an incomplete order: say what is missing, and stay saying it. */
  const [showMissing, setShowMissing] = useState(false)
  const qtyRules = useQtyRules()
  const [error, setError] = useState<string | null>(null)
  const [mounted, setMounted] = useState(false)
  const firstFieldRef = useRef<HTMLButtonElement | null>(null)

  // document does not exist while this page is rendered on the server, so the
  // portal can only be opened once the browser has it.
  useEffect(() => setMounted(true), [])

  useEffect(() => {
    if (!open) return
    setSupplierId(record?.supplierId ?? quote?.supplier.id ?? '')
    // A new order starts without a discount: most of this mill's carry none,
    // and a discount column that is live by default invites a figure nobody
    // agreed to.
    //
    // An order being reopened is a different question and keeps what it was
    // raised as. Orders raised before this form asked hold "STANDARD" in the
    // column — the database's own default, which is none of the three the
    // form offers — and those meant a discount per line, so they must still
    // reopen as that rather than quietly losing it.
    setPoType(
      !record
        ? 'NONE'
        : record.poType === 'ORDER_LEVEL' || record.poType === 'NONE'
          ? record.poType
          : 'ITEM_LEVEL'
    )
    // An order raised for samples goes to the sample store: its goods can be
    // received nowhere else.
    setWarehouseId(record?.deliveryWarehouseId ?? sampleSource?.sampleStoreId ?? '')
    setPoDate(record?.poDate?.slice(0, 10) ?? new Date().toISOString().slice(0, 10))
    setDeliveryDate(record?.deliveryDate?.slice(0, 10) ?? '')
    setShowMissing(false)
    // Raised for samples, the reference names them — and keeps following the
    // lines added after, until somebody types over it.
    const sampleRefText = sampleSource ? sampleReference(sampleSource.needs) : ''
    setReference(record?.reference ?? sampleRefText)
    setKindAttention(record?.kindAttention ?? '')
    setOrderedBy(record?.orderedBy ?? '')
    filledAttention.current = ''
    setBrandId(record?.brandId ?? '')
    setOutsideBrandId(record?.outsideBrandId ?? '')
    setIndentRows([])
    setSampleTaken(
      (sampleSource?.needs ?? []).map((n) => ({ sampleMaterialId: n.sampleMaterialId, requestNumber: n.requestNumber }))
    )
    setAutoReference(sampleRefText || null)
    setRemark(record?.remark ?? '')
    setDeliveryCustomerId(record?.deliveryCustomerId ?? '')
    setDeliverTo(record?.deliveryCustomerId ? 'CUSTOMER' : 'ORGANIZATION')
    // An order saved with no discount reopens with the box empty, not with a
    // zero in it — a zero sitting there is not a figure anyone typed.
    setDiscountAmount(num(record?.discountAmount) > 0 ? String(record?.discountAmount) : '')
    /*
     * Carried across from the enquiry, where there is one. The terms the mill
     * quoted with are the terms it is ordering on, and retyping them is how the
     * two documents come to disagree about what was agreed.
     */
    setNotes(record?.notes ?? enquiry?.notes ?? '')
    setTerms(record?.terms ?? enquiry?.terms ?? '')
    const savedKeys = record?.lines?.length ? savedLineKeys(record.lines) : []
    setLines(
      record?.lines?.length
        ? regroupSaved(record.lines, record.lines.map((l, at) => {
            const cat = categories.find((c) => c.id === l.item?.category?.id)
            return {
              itemId: l.itemId,
              // A colour of a fabric: grouped under its line (8 Dec 2026) — one of its lines, where the order has it twice.
              groupOf: savedKeys[at],
              lineNote: l.lineNote ?? null,
              // What has come in, so a colour with goods received is never unticked.
              receivedQty: l.receivedQty,
              codeText: l.item?.code ?? '',
              // Reopened at the level the item is actually filed under, so the
              // two dropdowns agree with the item beside them.
              categoryId: cat?.parentId ?? cat?.id ?? '',
              subcategoryId: cat?.parentId ? cat.id : '',
              description: l.description ?? '',
              // Falls back to the linked style's code for lines written before
              // this column existed, so an older order reopens showing its
              // style rather than an empty box.
              styleNo: l.styleNo ?? l.style?.code ?? '',
              styleId: l.styleId ?? '',
              // Stored in the item's own unit; reopened in the pack it was ordered in.
              qty: String(Math.round((Number(l.qty) / (Number(l.uomFactor ?? 1) || 1)) * 1000) / 1000),
              uomId: l.uomId ?? null,
              unitRate: String(l.unitRate),
              // A stored line holds a percentage, so it reopens as one.
              discount: String(l.discount ?? 0),
              discountUnit: '%' as const,
              gstRate: String(l.gstRate ?? ''),
              // Kept on the way in, or editing an order would quietly cut every
              // line loose from the indent it was raised against and the
              // request would come back as unordered.
              mrLineId: l.mrLine?.id ?? null,
              mrNumber: l.mrLine?.mr?.mrNumber ?? null,
              // The scalar, not a relation: Prisma returns it on the row and
              // the edit path must keep it, or correcting an order would cut
              // every line loose from the enquiry it was quoted on.
              enquiryLineId: l.enquiryLineId ?? null,
              // Kept for the same reason as the indent's: the server rebuilds
              // the lines from what is sent, so a line that came back without
              // its sample would stop counting for it, and its goods could
              // then be received into the main store. The reason it gave for
              // ordering more stays with it. What the sample still needs is
              // not known here — see `sampleOpen`.
              sampleMaterialId: l.sampleMaterialId ?? l.sampleMaterial?.id ?? null,
              sampleOverReason: l.sampleOverReason ?? null,
              sampleRef: l.sampleMaterial ? sampleLabelOf(l.sampleMaterial, l.item?.name ?? '') : null,
              sampleOpen: null,
            }
          }))
        : enquiry?.lines?.length
          ? /*
             * Raised from an enquiry: the items, the quantities and the rates
             * the supplier quoted, already on the form.
             *
             * The rate falls back to zero rather than to our own expected rate
             * when he did not price the line. An estimate promoted into an
             * order's unit rate is a figure nobody agreed to arriving on a
             * document the supplier will be paid against — and a zero is
             * visibly unfinished, which is the honest state.
             *
             * `mrLineId` travels too, so a purchase that began as a production
             * request still traces back to the job through the enquiry.
             */
            enquiry.lines.map((l) => {
              const cat = categories.find(
                (c) => c.id === (l.item as { category?: { id: string } })?.category?.id
              )
              /*
               * What THIS supplier said about this line.
               *
               * Looked up per line rather than read off the line itself: three
               * suppliers answered the same enquiry and only the winner's rates
               * belong on this order.
               *
               * The quantity follows what he offered where he offered less than
               * was asked — a supplier who can manage 800 of the 1,240 has said
               * so, and ordering 1,240 from him puts a figure on the document he
               * never agreed to. The other 440 stays unplaced on the enquiry,
               * which is where the buyer goes to split it.
               */
              const ql = quote?.lines.find((x) => x.enquiryLineId === l.id) ?? null
              return {
                itemId: l.itemId,
                codeText: l.item.code ?? '',
                categoryId: cat?.parentId ?? cat?.id ?? '',
                subcategoryId: cat?.parentId ? cat.id : '',
                description: l.description ?? '',
                styleNo: '',
                styleId: '',
                // In the pack the enquiry asked in (pieces ÷ 20: 2 boxes); the quoted rate is per it.
                qty: String(Math.round((Number(ql?.offeredQty ?? l.qty) / (Number(l.uomFactor ?? 1) || 1)) * 1000) / 1000),
                uomId: l.uomId ?? null,
                unitRate: ql?.quotedRate == null ? '' : String(Number(ql.quotedRate)),
                discount: '0',
                discountUnit: '%' as const,
                gstRate: ql?.gstRate == null ? '' : String(Number(ql.gstRate)),
                mrLineId: l.mrLineId ?? null,
                mrNumber: l.mrLine?.mr?.mrNumber ?? null,
                enquiryLineId: l.id,
              }
            })
          : sampleSource?.needs.length
            ? // Raised from Sampling: a row per sample line, at what it still needs.
              sampleSource.needs.map((n) => lineFromNeed(n, n.toBuy, ''))
            : // Always one row to type into. An empty table has nowhere to start.
              [blankLine()]
    )
    setCharges(
      Object.fromEntries((record?.charges ?? []).map((c) => [c.chargeTypeId, String(savedChargeConfig(c).inputAmount)]))
    )
    setChargeOverrides({})
    setFreshCharges([])
    setChargeUnit(Object.fromEntries((record?.charges ?? []).map(c => [c.chargeTypeId, savedChargeConfig(c).amountMode === 'PERCENT' ? '%' : 'INR'])))
    setShownCharges(
      (record?.charges ?? []).filter((c) => Number(c.amount) > 0).map((c) => c.chargeTypeId)
    )
    /*
     * Each charge's GST as saved — except an order saved before 13 Nov 2026
     * (gstMode missing or NONE, from the migration's backfill) that still
     * carries a real rate from before 6 Nov, when GST was already added on
     * top. That rate is read back as Manual rather than silently as None, so
     * it stays in sight and resaving the order without touching it keeps it,
     * instead of a hidden rate being dropped the moment anything is saved.
     */
    setChargeGstMode(
      Object.fromEntries(
        (record?.charges ?? []).map((c) => [
          c.chargeTypeId,
          c.gstMode === 'HSN' || c.gstMode === 'MANUAL' ? c.gstMode : Number(c.gstRate ?? 0) > 0 ? 'MANUAL' : 'NONE',
        ])
      )
    )
    setChargeHsnId(
      Object.fromEntries((record?.charges ?? []).map((c) => [c.chargeTypeId, c.hsnCodeId ?? '']))
    )
    setChargeGstRate(
      Object.fromEntries(
        (record?.charges ?? []).map((c) => [c.chargeTypeId, Number(c.gstRate ?? 0) > 0 ? String(Number(c.gstRate)) : ''])
      )
    )
    setLegacyOther(num(record?.otherCharges) > 0 ? String(Number(record?.otherCharges)) : '')
    setAttachments([])
    setPendingFiles([])
    setCarriedFiles([])
    setRateHistory({})
    setHistoryFor(null)
    setSupplierAddresses([])
    setSupplierAddressId('')
    setAddressPickerOpen(false)
    setAddressFormFor(null)
    setAddressError(null)
    setNewAddress(BLANK_ADDRESS)
    askedFor.current = new Set()
    setError(null)
    setSaving(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- categories is
    // read for the category dropdowns and would re-run this reset every time
    // the master list loads, wiping what the buyer had typed. The sample
    // source is followed by its key, for the reason given where it is made.
  }, [open, record, enquiry, quote, sampleSourceKey])

  // His PI scan comes with the order raised from it, so nobody uploads it twice.
  useEffect(() => {
    if (!open || record || !enquiry || !quote) return
    let alive = true
    api
      .get<{ success: boolean; data: Array<Attachment & { quoteId?: string | null }> }>(
        `/purchase/enquiries/${enquiry.id}/attachments`
      )
      .then((res) => {
        if (alive) setCarriedFiles(res.data.filter((a) => a.quoteId === quote.id).slice(0, MAX_FILES))
      })
      .catch(() => {
        // Not worth blocking the order over. The buyer can still attach it by hand.
      })
    return () => {
      alive = false
    }
  }, [open, record, enquiry, quote])

  /*
   * The chosen supplier's addresses.
   *
   * Reloaded whenever the supplier changes, and the default is selected unless
   * the order already names one — an order being edited keeps what it was
   * billed to, which is the whole reason the order stores it.
   *
   * A failure leaves the panel on the supplier's own fields, which is what it
   * showed before any of this existed.
   */
  useEffect(() => {
    if (!open || !supplierId) {
      setSupplierAddresses([])
      setSupplierAddressId('')
      return
    }
    let cancelled = false
    void api
      .get<{ data: SupplierAddressRow[] }>(`/masters/suppliers/${supplierId}/addresses`)
      .then((res) => {
        if (cancelled) return
        setSupplierAddresses(res.data)
        setSupplierAddressId((cur) => {
          if (cur && res.data.some((a) => a.id === cur)) return cur
          /*
           * An order being edited keeps what it was billed to.
           *
           * Matched back by its text, because the order stores the address as
           * words rather than as a link — deliberately, so that editing the
           * master cannot rewrite a document already sent. If nothing matches
           * the snapshot the supplier has since been changed, and the default
           * is the honest thing to offer.
           */
          const snapshot = record?.supplierAddress?.trim()
          if (snapshot) {
            const same = res.data.find((a) => addressLine(a) === snapshot)
            if (same) return same.id
          }
          return (res.data.find((a) => a.isDefault) ?? res.data[0])?.id ?? ''
        })
      })
      .catch(() => {
        if (!cancelled) setSupplierAddresses([])
      })
    return () => {
      cancelled = true
    }
  }, [open, supplierId])

  /*
   * Fetches the buying history of every item on the form, once each.
   *
   * Keyed on a sorted, joined list of item ids rather than on `lines`, which
   * changes on every keystroke in a quantity box. `askedFor` is a ref, so
   * writing the answers into state cannot re-trigger this.
   *
   * A failure costs the hint and nothing else: the Rate box is typed either
   * way, so there is no reason to stop the buyer over it.
   */
  useEffect(() => {
    if (!open) return
    const ids = [...new Set(lines.map((l) => l.itemId).filter(Boolean))]
    const missing = ids.filter((id) => !askedFor.current.has(id))
    if (missing.length === 0) return

    for (const id of missing) askedFor.current.add(id)

    for (const id of missing) {
      void api
        .get<{ data: RateHistoryRow[] }>(`/purchase/rate-history/${id}`)
        .then((res) => setRateHistory((prev) => ({ ...prev, [id]: res.data })))
        .catch(() => setRateHistory((prev) => ({ ...prev, [id]: [] })))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    lines
      .map((l) => l.itemId)
      .filter(Boolean)
      .sort()
      .join(','),
  ])

  /*
   * Every heading row's colours, loaded once, and — on a reopened order or a
   * line an indent made — its ticks worked out from the colour rows under it
   * (8 Dec 2026). Never from the full colour × size grid, so nothing is added.
   */
  useEffect(() => {
    if (!open) return
    // A colour row that came without its line (an enquiry, a sample): put with its fabric.
    if (lines.some((l) => l.itemId && !l.groupOf && itemById.get(l.itemId)?.parentItemId)) {
      setLines((prev) => withGroups(prev))
      return
    }
    for (const h of lines) {
      if (!h.parentItemId || h.itemId) continue
      const p = h.parentItemId
      const info = infoOf(p)
      if (!info) {
        if (!groupAsked.current.has(pidOf(p))) void loadGroup(p)
        continue
      }
      if (h.picked === undefined) {
        const onOrder = new Set(lines.filter((l) => l.groupOf === p).map((l) => l.itemId))
        const picked = pickedFrom(info.variants.filter((v) => onOrder.has(v.id)))
        setLines((prev) => prev.map((l) => (l.parentItemId === p && !l.itemId && l.picked === undefined ? { ...l, picked } : l)))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lines, groupInfo, items])

  /*
   * The last rate of each colour of a fabric on the order, for its "+ COLOUR"
   * chips: one request for all of them (a fabric can be made in fifty), not
   * one per colour. Kept apart from rateHistory, which holds a line's full
   * history for View history.
   */
  const lastAsked = useRef(new Set<string>())
  const [lastRates, setLastRates] = useState<Record<string, RateHistoryRow | null>>({})
  useEffect(() => {
    if (!open) return
    const ids = Object.values(groupInfo)
      .flatMap((g) => g.variants.filter((v) => v.isActive).map((v) => v.id))
      .filter((id) => !lastAsked.current.has(id))
    if (!ids.length) return
    for (const id of ids) lastAsked.current.add(id)
    void api
      .post<{ data: Record<string, RateHistoryRow | null> }>('/purchase/last-rates', { itemIds: ids })
      .then((res) => setLastRates((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, res.data[id] ?? null])) })))
      .catch(() => setLastRates((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, null])) })))
  }, [open, groupInfo])

  useEffect(() => {
    if (!open) return
    let cancelled = false

    void Promise.all([
      masterResource<Option>('suppliers').list({ limit: 500, active: true }),
      // Every item, not the first page: one item per design and colour fills 200 fast.
      // Parents too (7 Dec 2026): one made in colours and sizes is picked once, then by colour and size.
      everyItem<Option>({ active: true }, { parents: true }),
      masterResource<Option>('warehouses').list({ limit: 100, active: true }),
      masterResource<Option>('customers').list({ limit: 500, active: true }),
      masterResource<Option>('item-categories')
        .list({ limit: 200, active: true })
        .catch(() => null),
      masterResource<Option>('styles')
        .list({ limit: 500, active: true })
        .catch(() => null),
      // The charge rows in the totals are these, one row each. Failing to load
      // them costs the charge boxes, not the form.
      masterResource<ChargeTypeOption>('charge-types')
        .list({ limit: 100, active: true })
        .catch(() => null),
      // Offered to a charge taken "By HSN / SAC code". Failing to load them
      // costs that one choice, not the form — a charge can still be taxed by
      // hand or left at none.
      masterResource<HsnOption>('hsn-codes')
        .list({ limit: 500, active: true })
        .catch(() => null),
      // The company block under "deliver to" is our own address. A purchase
      // clerk may not be allowed into Settings, so a refusal here falls back
      // to the copy order-defaults carries, below.
      api.get<{ success: boolean; data: CompanyLite }>('/settings/company').catch(() => null),
      /*
       * What the next purchase order number will be, for the read-only box.
       *
       * Settings is the only place that knows, and a purchase clerk may not be
       * allowed in there — so a refusal costs the preview, not the form. The
       * real number is allocated by the server on save either way.
       */
      api
        .get<{ success: boolean; data: { docType: string; nextNumber: string }[] }>(
          '/settings/number-series'
        )
        .catch(() => null),
      /*
       * The mill's standard terms, so the box shows what the order will carry
       * instead of leaving the buyer to trust a placeholder. Read from the
       * purchase module rather than from settings, which a buyer may not be
       * allowed into. If it fails the box is simply left empty, and the server
       * still falls back to the same template when the sheet is printed — so
       * the terms reach the supplier either way.
       */
      api
        .get<{ success: boolean; data: { terms: string | null; company?: CompanyLite } }>(
          '/purchase/order-defaults'
        )
        .catch(() => null),
      // The mill's own brands, for the Brand box.
      masterResource<{ id: string; name: string }>('brands')
        .list({ limit: 100, active: true, type: 'LD_COTTON_MILLS,VHAGAR' })
        .catch(() => null),
      // Customers' brands (Masters → Outside Brands), for the Outside Brand box.
      masterResource<{ id: string; name: string }>('brands')
        .list({ limit: 500, active: true, type: 'CUSTOM' })
        .catch(() => null),
    ]).then(([s, i, w, cust, c, st, ct, hc, co, ns, dflt, br, ob]) => {
      if (cancelled) return
      setBrands(br?.data ?? [])
      setOutsideBrands([...(ob?.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)))
      setSuppliers((s as Paginated<Option>).data)
      setItems(i.filter((it) => !it._count?.variants))
      setParentItems(i.filter((it) => (it._count?.variants ?? 0) > 0))
      setWarehouses((w as Paginated<Option>).data)
      setCustomers((cust as Paginated<Option>).data)
      setCategories(c ? (c as Paginated<Option>).data : [])
      setStyles(st ? (st as Paginated<Option>).data : [])
      // Only the charges the mill actually puts on a purchase. The sales-only
      // ones are in the same master and would be noise here.
      setChargeTypes(
        ct
          ? (ct as Paginated<ChargeTypeOption & { applyOnPurchase?: boolean }>).data.filter(
              (t) => t.applyOnPurchase !== false
            )
          : []
      )
      setHsnCodes(hc ? (hc as Paginated<HsnOption>).data : [])
      // Settings first; the purchase module's copy for a buyer who may not open
      // Settings. Our state code decides CGST + SGST against IGST, so it must
      // not depend on who is signed in.
      setCompany(co?.data ?? dflt?.data.company ?? null)
      setNextPoNumber(ns?.data.find((x) => x.docType === 'PO')?.nextNumber ?? '')
      /*
       * Only on a new order, and only into a box still empty.
       *
       * Not on an edit: an order already saved carries whatever terms it was
       * agreed on, and filling those in from today's template would rewrite
       * the agreement behind the buyer's back. Not over typed text either —
       * this arrives after the form has opened, and a buyer who started
       * typing in the meantime should not lose it.
       */
      if (!record) setTerms((cur) => cur || (dflt?.data.terms ?? ''))
      setStandardTerms(dflt?.data.terms ?? null)
    })

    return () => {
      cancelled = true
    }
  }, [open])

  // Only an order that exists can have files against it.
  useEffect(() => {
    if (!open || !record?.id) return
    let cancelled = false
    void api
      .get<{ success: boolean; data: Attachment[] }>(`/purchase/orders/${record.id}/attachments`)
      .then((res) => {
        if (!cancelled) setAttachments(res.data)
      })
      .catch(() => {
        // An order with no files and a server that would not answer look the
        // same here. The list stays empty; uploading will report the real
        // problem if there is one.
      })
    return () => {
      cancelled = true
    }
  }, [open, record?.id])

  // Escape closes this window only — not the ones behind it.
  useEscape(onClose, open)
  // Tab goes round inside the form, and focus goes back to the button that opened it.
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open)
  useEffect(() => {
    if (!open) return
    // The page behind must not scroll while this is open, or closing the form
    // leaves the list somewhere the clerk did not put it.
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const focusTimer = setTimeout(() => firstFieldRef.current?.focus(), 50)
    return () => {
      document.body.style.overflow = previous
      clearTimeout(focusTimer)
    }
  }, [open])

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  /** The pack a line is in (a box of 20 pcs), or null for the item's own unit. */
  const packOf = (line: PoLine) => {
    const p = line.uomId ? itemById.get(line.itemId)?.buyUnits?.find((u) => u.uom.id === line.uomId) : undefined
    return p ? { uomId: p.uom.id, symbol: p.uom.symbol, factor: Number(p.factor), places: { uom: { symbol: p.uom.symbol, decimalPlaces: p.uom.decimalPlaces } } } : null
  }
  /** A rate box nobody has typed in: empty, or still holding its item's master rate in the line's unit. */
  const rateIsUntouched = (line: PoLine | undefined) => {
    const typed = String(line?.unitRate ?? '').trim()
    return typed === '' || (line != null && typed === masterRateOf(itemById.get(line.itemId), line.uomId))
  }
  /** 2.5 boxes: checked against the pack it is typed in, else the item's own unit. */
  const lineQtyProblem = (line: PoLine) => qtyRules.placesProblem(line.qty, packOf(line)?.places ?? itemById.get(line.itemId))
  /**
   * Under a quantity box: the unit it is in — a choice when the item is bought
   * in packs — and what the boxes come to in the item's own unit.
   */
  const unitPicker = (line: PoLine, i: number, align: 'right' | 'left') => {
    const item = itemById.get(line.itemId)
    const own = item?.uom?.symbol ?? ''
    const pack = packOf(line)
    if (!item) return null
    return (
      <div className={`mt-0.5 text-xs text-muted-foreground ${align === 'right' ? 'text-right' : ''}`}>
        {item.buyUnits?.length ? (
          <select
            className="form-input h-7 w-full px-1 py-0 text-xs"
            value={line.uomId ?? ''}
            onChange={(e) => {
              const uomId = e.target.value || null
              // A rate still the item master's follows the unit: ₹5 a piece is ₹100 a box of 20.
              const follow = rateIsUntouched(line) && String(line.unitRate).trim() !== ''
              setLine(i, { uomId, ...(follow ? { unitRate: masterRateOf(item, uomId) } : {}) })
            }}
            aria-label={`${rowLabel(i)} unit`}
            title="The unit this line is ordered in; the rate is per it"
          >
            <option value="">{own}</option>
            {item.buyUnits.map((u) => (
              <option key={u.uom.id} value={u.uom.id}>
                {u.uom.symbol} ({Number(u.factor).toLocaleString('en-IN')})
              </option>
            ))}
          </select>
        ) : (
          own
        )}
        {pack && num(line.qty) > 0 && <p>= {packText(num(line.qty), pack.symbol, pack.factor, own).split(' = ')[1]}</p>}
      </div>
    )
  }
  const supplier = suppliers.find((s) => s.id === supplierId)

  // "Kind attention" follows the supplier's contact person — on a new order
  // and when the supplier is changed — until somebody types over it.
  useEffect(() => {
    const contact = supplier?.contactPerson?.trim() ?? ''
    // Read now: the update below runs at the next render, after the ref has moved on.
    const previous = filledAttention.current
    setKindAttention((cur) => (cur.trim() === '' || cur === previous ? contact : cur))
    filledAttention.current = contact
  }, [supplier?.id, supplier?.contactPerson])

  /**
   * Everything about finding an item now lives on the row it belongs to.
   *
   * There used to be a form above the table holding a category, a subcategory,
   * a code box and an item dropdown, and then the same item appeared again as
   * a row below it. Two sets of controls for one line, and roughly 180px of
   * height spent saying the same thing twice. The row is the only place now.
   */
  /*
   * The expense heads — Expenses and what is filed under it: labour, job
   * charges, repairs. They belong on a service order (which opens its rows on
   * them) and on an expense bill, not on an order for goods, so a goods order
   * does not offer them. A row an older order already has on one keeps it.
   */
  const expenseCategoryIds = useMemo(() => {
    const heads = new Set(categories.filter((c) => !c.parentId && /expense/i.test(c.name)).map((c) => c.id))
    for (const c of categories) if (c.parentId && heads.has(c.parentId)) heads.add(c.id)
    return heads
  }, [categories])
  /** An expense head's code is a SAC code, an item's an HSN code (owner, 11 Dec 2026). */
  const codeWordOf = (it?: Option | null) => (expenseCategoryIds.has(it?.categoryId ?? '') ? 'SAC' : 'HSN')
  const offersExpenses = serviceMode || lines.some((l) => expenseCategoryIds.has(l.categoryId ?? ''))
  const topCategories = useMemo(
    () => categories.filter((c) => !c.parentId && (offersExpenses || !expenseCategoryIds.has(c.id))),
    [categories, offersExpenses, expenseCategoryIds]
  )

  /** The children of one category, for that row's second dropdown. */
  const subCategoriesOf = (categoryId?: string | null) =>
    categoryId ? categories.filter((c) => c.parentId === categoryId) : []

  /**
   * The items one row may choose from, narrowed by whichever category level
   * that row has picked. Narrowing is per row on purpose: a fabric line and a
   * button line sit on the same order and were never looking at the same list.
   */
  const itemsFor = (line: PoLine) => {
    const childIds = new Set(subCategoriesOf(line.categoryId).map((c) => c.id))
    // A colour / size variant is not listed on its own: its parent is, once, and picking it asks
    // which colours and sizes. The variant a row already has stays, so the row still shows it.
    const inCategory = [...items.filter((it) => !it.parentItemId || it.id === line.itemId), ...parentItems].filter((it) => {
      // A goods order's rows do not list expense heads' items; one already on the row stays.
      if (!serviceMode && it.id !== line.itemId && expenseCategoryIds.has(it.categoryId ?? '')) return false
      if (line.subcategoryId) return it.categoryId === line.subcategoryId
      if (line.categoryId) {
        return it.categoryId === line.categoryId || childIds.has(it.categoryId ?? '')
      }
      return true
    })

    /*
     * A half-typed code narrows the list as well.
     *
     * Only while the row has no item yet. Once one is chosen the code box
     * holds that item's exact code, and narrowing by it would leave the Item
     * dropdown with a single option — so changing your mind about the item
     * would mean clearing the code box first.
     */
    const typed = (line.codeText ?? '').trim().toLowerCase()
    if (line.itemId || !typed) return inCategory

    return inCategory.filter(
      (it) => (it.code ?? '').toLowerCase().includes(typed) || it.name.toLowerCase().includes(typed)
    )
  }

  /** A fresh, empty row. The table always has at least one. */
  const blankLine = (): PoLine => ({
    itemId: '',
    codeText: '',
    categoryId: '',
    subcategoryId: '',
    description: '',
    styleNo: '',
    styleId: '',
    qty: '',
    uomId: null,
    unitRate: '',
    discount: '0',
    discountUnit: '%',
    gstRate: '',
    mrLineId: null,
    mrNumber: null,
    enquiryLineId: null,
    sampleMaterialId: null,
    sampleOverReason: null,
    sampleRef: null,
    sampleOpen: null,
  })

  /**
   * A row buying for one sample line: its item, filed where the item is,
   * the GST the item carries, the style the sample is of, and the link back
   * to the sample with what it still needed at the moment it was picked.
   *
   * The rate starts at the item master's, as every row does (the owner,
   * 10 Dec 2026) — not the sample's estimate, which is the merchandiser's
   * guess rather than a price.
   *
   * Declared up here, before the form's early return, because the reset
   * effect builds the rows of an order raised from Sampling with it — and
   * that effect can run on a render that stopped at the return.
   */
  const lineFromNeed = (need: SampleNeed, qty: number, reason: string): PoLine => {
    const cat = categories.find((c) => c.id === (itemById.get(need.item.id)?.categoryId ?? need.item.categoryId))
    return {
      ...blankLine(),
      itemId: need.item.id,
      codeText: need.item.code,
      ...(cat
        ? cat.parentId
          ? { categoryId: cat.parentId, subcategoryId: cat.id }
          : { categoryId: cat.id, subcategoryId: '' }
        : {}),
      qty: qty > 0 ? String(qty) : '',
      // The expected rate the specification gave it, else the master's.
      unitRate: sampleNeedRate(need, masterRateOf(itemById.get(need.item.id))),
      gstRate: need.item.taxRate ? String(Number(need.item.taxRate.rate)) : '',
      // The garment the sample is of. Linked straight off the sample, not
      // matched by its code, so it reconciles against the right style.
      ...(need.style ? { styleNo: need.style.code, styleId: need.style.id } : {}),
      sampleMaterialId: need.sampleMaterialId,
      sampleOverReason: reason.trim() || null,
      sampleRef: sampleLineLabel({
        requestNumber: need.requestNumber,
        component: need.component,
        colour: need.colour,
        itemName: need.item.name,
      }),
      sampleOpen: need.toBuy,
    }
  }

  /*
   * A service order's rows open on the expense heads, as an expense bill's do:
   * labour and job charges are filed there, not with the fabric. Only on rows
   * nobody has started, so a category picked by hand stays picked.
   */
  const expenseCategoryId = useMemo(
    () => categories.find((c) => !c.parentId && /expense/i.test(c.name))?.id ?? '',
    [categories]
  )
  useEffect(() => {
    if (!open || !serviceMode || !expenseCategoryId) return
    setLines((prev) =>
      prev.some((l) => !l.itemId && !l.categoryId)
        ? prev.map((l) =>
            !l.itemId && !l.categoryId ? { ...l, categoryId: expenseCategoryId, subcategoryId: '' } : l
          )
        : prev
    )
  }, [open, serviceMode, expenseCategoryId, lines.length])

  /** Rows that have an item on them. A blank row is not part of the order. */
  const activeLines = lines.filter((l) => l.itemId)

  const deliveryCustomer =
    deliverTo === 'CUSTOMER' ? (customers.find((c) => c.id === deliveryCustomerId) ?? null) : null

  const customerStateCode =
    deliveryCustomer?.shippingStateCode ||
    deliveryCustomer?.billingStateCode ||
    deliveryCustomer?.shippingGstin?.slice(0, 2) ||
    deliveryCustomer?.gstin?.slice(0, 2) ||
    null

  const customerAddress =
    [
      deliveryCustomer?.shippingAddress,
      deliveryCustomer?.shippingCity,
      deliveryCustomer?.shippingPincode,
    ]
      .filter(Boolean)
      .join(', ') ||
    [
      deliveryCustomer?.billingAddress,
      deliveryCustomer?.billingCity,
      deliveryCustomer?.billingPincode,
    ]
      .filter(Boolean)
      .join(', ') ||
    null

  // Where the supply is taxed: always our own state.
  //
  // This form used to take the delivery customer's state when goods were sent
  // straight to a customer, and a customer across the border turned CGST +
  // SGST into IGST. That is not how a purchase works. When the supplier ships
  // to somebody else on our say-so, the supply is still made to us — we are
  // the buyer billed — and its place is our own state (IGST Act s.10(1)(b),
  // the "bill-to / ship-to" rule). So the customer only changes where the
  // goods go, never the tax on the supplier's bill.
  //
  // Read exactly as the server reads it, so the split shown here is the one
  // that is saved: a state code left blank falls back to the GSTIN's first two
  // digits, for the supplier and for us alike.
  const placeOfSupply = company?.stateCode || company?.gstin?.slice(0, 2) || null

  const taxMode: 'CGST_SGST' | 'IGST' | 'NONE' | null = !supplier
    ? null
    : !supplier.gstin
      ? 'NONE'
      : (supplier.stateCode || supplier.gstin.slice(0, 2)) === placeOfSupply
        ? 'CGST_SGST'
        : 'IGST'

  /**
   * Which discounts this order is allowed to have.
   *
   * The dropdown at the top of the items box is not decoration — it decides
   * where a discount may sit, and the calculation has to agree with it or the
   * form shows one figure and saves another. Switching to "without discount"
   * with figures already typed must not leave them quietly in the total, so
   * they are ignored here as well as being greyed out.
   */
  const lineDiscountOf = (l: PoLine) => {
    if (poType !== 'ITEM_LEVEL') return 0
    const typed = num(l.discount)
    // Kept to 6 decimals, the same as the saved order keeps it (the server
    // cuts it there too). Rounding once here means the totals on screen and
    // the figure sent both use the stored percent, so on a very large line a
    // ₹ discount cannot show a paisa different from what the order saves.
    const six = (n: number) => Math.round(n * 1e6) / 1e6
    if ((l.discountUnit ?? '%') === '%') return six(Math.min(typed, 100))
    // Rupees. Capped at the line's own value, so a discount cannot take a line
    // below nothing.
    const gross = num(l.qty) * num(l.unitRate)
    return gross > 0 ? six(Math.min((typed / gross) * 100, 100)) : 0
  }
  const orderDiscount = poType === 'ORDER_LEVEL' ? num(discountAmount) : 0

  /** The "Other Charges" charge type, when Masters → Charges has one. */
  const otherChargeType = chargeTypes.find(isOtherChargesType) ?? null

  /**
   * Puts a charge on the order.
   *
   * Its GST starts as the charge type sets under Masters → Charges: by its
   * usual HSN / SAC code, a manual rate at its usual GST (defaultGstRate,
   * blank when nobody has set one), or not applicable — and can still be
   * changed on this one order. A type whose usual SAC has since gone
   * inactive falls back to manual rather than silently picking nothing.
   */
  const addCharge = (id: string) => {
    const type = chargeTypes.find((x) => x.id === id)
    if (!type) return
    const sacStillActive = type.defaultGstMode === 'HSN' && hsnCodes.some((h) => h.id === type.defaultHsnCodeId)
    const mode: ChargeGstMode = type.defaultGstMode === 'HSN' && !sacStillActive ? 'MANUAL' : (type.defaultGstMode ?? 'MANUAL')
    setShownCharges((prev) => (prev.includes(id) ? prev : [...prev, id]))
    setChargeGstMode((prev) => (prev[id] ? prev : { ...prev, [id]: mode }))
    setChargeHsnId((prev) => (prev[id] ? prev : { ...prev, [id]: mode === 'HSN' ? (type.defaultHsnCodeId ?? '') : '' }))
    setChargeGstRate((prev) =>
      prev[id] ? prev : { ...prev, [id]: Number(type.defaultGstRate) > 0 ? String(Number(type.defaultGstRate)) : '' }
    )
  }

  /*
   * An order saved with the old "Other charges" box, reopened.
   *
   * The figure is moved onto the "Other Charges" charge row and the box it
   * came from is sent back as 0. The old box carried no GST of its own, so
   * the row it moves onto starts at None — the total does not move. Until
   * the charge master has loaded, or when it has no "Other Charges" row at
   * all, nothing moves.
   */
  useEffect(() => {
    if (!open || !legacyOther || !otherChargeType) return
    const id = otherChargeType.id
    const amount = num(legacyOther)
    setShownCharges((prev) => (prev.includes(id) ? prev : [...prev, id]))
    setCharges((prev) => ({ ...prev, [id]: String(Number((num(prev[id]) + amount).toFixed(2))) }))
    setChargeGstMode((prev) => (prev[id] ? prev : { ...prev, [id]: 'NONE' }))
    setLegacyOther('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, legacyOther, otherChargeType?.id])

  /**
   * The rate actually applied to a charge: an HSN / SAC code's rate, a rate
   * typed by hand, or 0 when there is none.
   */
  const configForCharge = (id: string): ChargeTaxSnapshot => {
    const saved = record?.charges?.find(c => c.chargeTypeId === id)
    const type = chargeTypes.find(t => t.id === id)
    const kept = saved && !freshCharges.includes(id) ? saved : undefined
    const base = chargeOverrides[id] ?? (kept ? savedChargeConfig(kept) : chargeConfigOf(type ?? { name: 'Charge', defaultGstRate: 0 }, 'purchase'))
    return { ...base, amountMode: chargeUnit[id] === '%' ? 'PERCENT' : 'FIXED', inputAmount: num(charges[id]) }
  }
  const chargeRateOf = (id: string) => configForCharge(id).ownRate
  /**
   * What one charge would come to under a tax configuration not yet applied —
   * the "Change tax" window's preview. The same goods, discount and split as
   * the totals below, so the figure previewed is the figure Apply gives.
   */
  const previewCharge = (id: string, config: ChargeTaxSnapshot) => {
    const priced = priceDocument({
      lines: activeLines.map((l) => ({
        qty: num(l.qty),
        rate: num(l.unitRate),
        discountPct: lineDiscountOf(l),
        gstRate: num(l.gstRate),
      })),
      orderDiscount,
      split: taxMode ?? 'CGST_SGST',
      charges: [
        {
          key: id,
          amount: num(charges[id]),
          gstRate: config.ownRate,
          config: { ...config, amountMode: chargeUnit[id] === '%' ? 'PERCENT' : 'FIXED', inputAmount: num(charges[id]) },
        },
      ],
    }).charges[0]
    return { rate: chargeGstLabel(config, priced, taxMode).rate, tax: priced?.tax ?? 0 }
  }

  /*
   * Every figure on the form, from the one calculation.
   *
   * priceDocument() is the same sum the server runs when the order is saved
   * and the bill runs when it is booked, so what is shown here is what is
   * stored, to the paisa. It is given only rows that have an item — a blank
   * row is not part of the order — the order discount where the dropdown
   * allows one, and the charges.
   *
   * Each charge goes in at the figure typed, before GST, and its own GST —
   * by HSN / SAC code, typed by hand, or none — is worked out on it and added
   * on top: never read as already sitting inside the figure.
   *
   * While no supplier is chosen there is no telling CGST + SGST from IGST, so
   * the tax is previewed as CGST + SGST and the panel says so. The tax itself
   * comes to the same either way; only the split waits for the supplier.
   */
  const totals = useMemo(() => {
    const shown = shownCharges
      .map((id) => chargeTypes.find((t) => t.id === id) ?? (record?.charges?.find(c => c.chargeTypeId === id) ? { id, name: configForCharge(id).name, defaultGstRate: configForCharge(id).ownRate } : undefined))
      .filter((t): t is ChargeTypeOption => Boolean(t))

    const goods = {
      lines: activeLines.map((l) => ({
        qty: num(l.qty),
        rate: num(l.unitRate),
        discountPct: lineDiscountOf(l),
        gstRate: num(l.gstRate),
      })),
      orderDiscount,
      split: taxMode ?? ('CGST_SGST' as const),
    }

    /*
     * What a charge typed as a percentage is a percentage of: the goods after
     * every discount, before GST — the Gross total row. Charges never change
     * it, so it is read from the goods alone. Rounded to the paisa.
     */
    const chargeBase = priceDocument(goods).goodsTaxable
    const chargeAmountOf = (id: string) =>
      chargeUnit[id] === '%'
        ? Math.round(chargeBase * num(charges[id])) / 100
        : num(charges[id])

    const result = priceDocument({
      ...goods,
      charges: shown.map((t) => ({ key: t.id, amount: num(charges[t.id]), gstRate: chargeRateOf(t.id), config: configForCharge(t.id) })),
      untaxedExtra: num(legacyOther),
    })

    // Each row's own amount — what it comes to after its own discount, before
    // the order discount and tax — as the Amount column has always shown it.
    // A row without an item is not priced, so it reads 0.
    let k = 0
    const lineAmounts = lines.map((l) => {
      if (!l.itemId) return 0
      const p = result.lines[k++]
      return p ? Math.round((p.gross - p.discount) * 100) / 100 : 0
    })

    /*
     * The charges on this order, one row each, as typed, before GST, plus
     * each one's own GST — not discountable, since the mill's discount is
     * negotiated on the goods, not on the transporter's bill.
     */
    const chargeRows = shown.map((t, i) => ({
      chargeTypeId: t.id,
      name: configForCharge(t.id).name,
      unit: chargeUnit[t.id] ?? ('INR' as const),
      amount: result.charges[i]?.amount ?? 0,
      enteredAmount: result.charges[i]?.enteredAmount ?? 0,
      priced: result.charges[i], config: configForCharge(t.id),
      gstMode: chargeGstMode[t.id] ?? ('NONE' as ChargeGstMode),
      hsnCodeId: chargeHsnId[t.id] || null,
      gstRate: result.charges[i]?.gstRate ?? 0,
      tax: result.charges[i]?.tax ?? 0,
    }))

    /*
     * "Total discount" is every discount on the order added up, and "Gross
     * total" is what is left of the goods after them. Two rows that only make
     * sense read in that order, which is why the old form put them that way
     * round.
     */
    return {
      result,
      lineAmounts,
      chargeRows,
      totalDiscount: result.totalDiscount,
      grossTotal: result.goodsTaxable,
      taxable: result.taxable,
      chargeTotal: result.chargeTotal,
      untaxedExtra: result.untaxedExtra,
      cgst: result.cgst,
      sgst: result.sgst,
      igst: result.igst,
      tax: result.tax,
      roundOff: result.roundOff,
      total: result.total,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    lines,
    discountAmount,
    taxMode,
    poType,
    chargeTypes,
    shownCharges,
    freshCharges,
    charges,
    chargeUnit,
    chargeOverrides,
    chargeGstMode,
    chargeHsnId,
    chargeGstRate,
    hsnCodes,
    legacyOther,
  ])

  /** One row's own figures, worked out for the row it is shown in. */
  const priceOf = (l: PoLine) => {
    const qty = num(l.qty)
    const gross = qty * num(l.unitRate)
    const amount = gross * (1 - lineDiscountOf(l) / 100)
    return { gross, amount, netPrice: qty > 0 ? amount / qty : 0 }
  }

  /**
   * Rows that carry an item but are not finished.
   *
   * Checked at save rather than as you type, so a buyer can put every item on
   * the order first and work down the columns afterwards — which is how a
   * quotation is read. Each row is named and its empty cell is outlined, so on
   * a long order "which one" is never a hunt.
   */
  const supplierMissing = !supplierId

  /*
   * What the panel shows, in the order it can be trusted.
   *
   * The address chosen from the master first. Then, on an order being edited,
   * whatever that order was actually billed to — it may name a place the
   * supplier has since retired, and the order still says what it says. The
   * supplier's own fields last, for a supplier nobody has given addresses to.
   */
  const chosenAddress = supplierAddresses.find((a) => a.id === supplierAddressId)
  const billingLine =
    (chosenAddress && addressLine(chosenAddress)) ||
    record?.supplierAddress?.trim() ||
    [supplier?.address, supplier?.city, supplier?.state, supplier?.pincode]
      .map((p) => p?.trim())
      .filter(Boolean)
      .join(', ')

  /*
   * What the order is billed against, as label-and-value pairs.
   *
   * These four used to be a right-aligned stack of grey sentences — "GSTIN
   * 27...", "Phone 98...", "Terms 30 days" — each a different length, ragged
   * down the right edge of the box, with the label and the value in one
   * run of text. Laid out as pairs on a grid they line up, and the figure a
   * clerk is checking can be found without reading the words in front of it.
   *
   * Built here rather than in the markup so the empties can be dropped before
   * anything is laid out: three facts on a four-column grid leave one empty
   * cell, which is quieter than a cell reading "Phone —".
   */
  const supplierFacts: Array<{ label: string; value: string; mono?: boolean }> = supplier
    ? [
        { label: 'GSTIN', value: supplier.gstin ?? '', mono: true },
        { label: 'Phone', value: supplier.phone ?? '' },
        { label: 'Email', value: supplier.email ?? '' },
        {
          label: 'Payment terms',
          value:
            supplier.paymentTerms || (supplier.creditDays ? `${supplier.creditDays} days` : ''),
        },
      ].filter((f) => f.value.trim() !== '')
    : []

  const unfinished = activeLines
    .map((l) => ({
      line: l,
      name: (() => {
        const it = itemById.get(l.itemId)
        return it ? nameWithShade(it) : 'A line'
      })(),
      noQty: num(l.qty) <= 0,
      // 2.5 cartons: a whole number for an item counted whole.
      badQty: !!lineQtyProblem(l),
      noRate: String(l.unitRate).trim() === '',
      /*
       * A sample's line ordering more than the sample still needs, without
       * saying why. The server refuses it, so the form says so first. Only
       * where "more" is known — on a reopened order it is not, and the
       * server is left to judge.
       */
      noReason:
        Boolean(l.sampleMaterialId) &&
        needsOverReason(num(l.qty), l.sampleOpen) &&
        (l.sampleOverReason ?? '').trim().length < SAMPLE_OVER_REASON_MIN,
    }))
    .filter((r) => r.noQty || r.badQty || r.noRate || r.noReason)
  /**
   * A fabric line with no colour ticked: nothing of it would be saved, so the
   * order is not finished (8 Dec 2026, the owner: no silent Save).
   */
  const emptyLines = lines.flatMap((l, i) => (l.parentItemId && !l.itemId && !lines.some((x) => x.groupOf === l.parentItemId) ? [i] : []))

  if (!open || !mounted) return null

  const setLine = (index: number, patch: Partial<PoLine>) =>
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)))

  /**
   * Design No. and Colour, under a fabric row only (27 Nov 2026).
   *
   * A fabric item is one design and colour, set in the Items master, so they
   * come filled in from the item the row picks and are not typed here —
   * another design or colour is another item (+ Add a new item… asks for
   * both). Any other item shows nothing here.
   */
  const fabricBoxes = (line: PoLine, i: number, cell: string) => {
    const it = itemById.get(line.itemId)
    if (!it) return null
    const filed = categories.find((c) => c.id === it.categoryId)
    const parent = filed?.parentId ? categories.find((c) => c.id === filed.parentId) : null
    const under = (re: RegExp) => re.test(filed?.name ?? '') || re.test(parent?.name ?? '')
    const fabric = under(FABRIC)
    // Thread has a colour and no design number.
    if (!fabric && !under(THREAD)) return null
    const box = `${cell} bg-muted/40 cursor-default`
    return (
      <div className="mt-1 grid grid-cols-2 gap-1" title="From the item in Masters → Items">
        {fabric && (
          <input
            className={box}
            readOnly
            tabIndex={-1}
            placeholder="No design no."
            value={it.designNo ?? ''}
            title="Design No., from Masters → Items"
            aria-label={`${rowLabel(i)} design number`}
          />
        )}
        <input
          className={box}
          readOnly
          tabIndex={-1}
          placeholder="No colour"
          value={it.color ?? ''}
          title="Colour, from Masters → Items"
          aria-label={`${rowLabel(i)} colour`}
        />
      </div>
    )
  }

  /**
   * "Why more than the sample needs", under a row bought for a sample.
   *
   * Shown once the quantity goes past what the sample still needed when the
   * line was picked — then it is required, and the row is held back from
   * saving until it says why — or while the row already carries a reason.
   * On an order reopened for editing "more" cannot be worked out here (see
   * `sampleOpen`), so the box is offered on every sample row and marked
   * optional; if the order does go over, the server asks for it by name.
   * Everywhere else it stays out of the way, which is most of the time.
   */
  const sampleWhyBox = (line: PoLine, i: number, cell: string) => {
    if (!line.sampleMaterialId) return null
    const unknown = line.sampleOpen == null
    const over = needsOverReason(num(line.qty), line.sampleOpen)
    const reason = line.sampleOverReason ?? ''
    if (!over && !unknown && !reason) return null
    const short = over && reason.trim().length < SAMPLE_OVER_REASON_MIN
    return (
      <div className="mt-1">
        <input
          className={`${cell} ${short ? 'border-amber-500/70' : ''}`}
          maxLength={300}
          placeholder={over || !unknown ? 'Why more than the sample needs' : 'Why more than the sample needs (optional)'}
          value={reason}
          onChange={(e) => setLine(i, { sampleOverReason: e.target.value })}
          aria-label={`${rowLabel(i)}: why more than the sample needs`}
        />
        {short && (
          <p className="warn-text mt-0.5 text-[10px] leading-tight">
            {Number((num(line.qty) - (line.sampleOpen ?? 0)).toFixed(3))} more than the sample still needs. Say
            why — at least {SAMPLE_OVER_REASON_MIN} letters.
          </p>
        )}
      </div>
    )
  }

  /**
   * Whether an item is filed under a category choice: the category itself or
   * one of its sub-categories, or — with a sub-category picked — that one.
   */
  const itemFits = (itemId: string, categoryId: string, subcategoryId: string) => {
    const item = itemId ? itemById.get(itemId) : undefined
    if (!item) return true
    if (subcategoryId) return item.categoryId === subcategoryId
    if (!categoryId) return true
    const filed = categories.find((c) => c.id === item.categoryId)
    return item.categoryId === categoryId || filed?.parentId === categoryId
  }

  /**
   * Picks a row's category, or its sub-category under the same category.
   *
   * An item that is not filed under the new choice goes, with what came with
   * it — its code, its GST rate and a style it filled in. Left in place it
   * read "Buttons & Fasteners" beside Cotton Oxford: a row contradicting
   * itself, and an order that would go out with the wrong thing on it. What
   * was typed by hand (quantity, rate, description) stays; a rate the item
   * master filled in goes with its item.
   */
  const chooseCategory = (index: number, categoryId: string, subcategoryId = '') => {
    const line = lines[index]
    if (itemFits(line.itemId, categoryId, subcategoryId)) {
      setLine(index, { categoryId, subcategoryId })
      return
    }
    const itemStyle = itemById.get(line.itemId)?.style?.code ?? ''
    setLine(index, {
      categoryId,
      subcategoryId,
      itemId: '',
      codeText: '',
      gstRate: '',
      ...(rateIsUntouched(line) ? { unitRate: '' } : {}),
      ...(itemStyle && line.styleNo === itemStyle ? { styleNo: '', styleId: '' } : {}),
      // The item it bought for the sample has gone, so the link goes with it.
      ...(line.sampleMaterialId ? SAMPLE_UNLINKED : {}),
    })
  }

  /**
   * Puts an item on one row.
   *
   * The master's rate and GST are offered rather than imposed: the rate on
   * file is the one agreed last time and usually right, but a quoted price is
   * often not the standard one and an item never bought before has nothing on
   * file at all. Only filled when the cell is still empty, so a figure already
   * typed is never overwritten by changing the item.
   *
   * The category cells follow the item to wherever it is actually filed,
   * otherwise the row sits there contradicting itself — "Category: Fabric,
   * Item: BOPP Tape" when the tape is plainly under Packing Material.
   */
  const pickItemFor = (index: number, itemId: string) => {
    setError(null)

    if (itemId === ADD_NEW) {
      setNewItemFor(index)
      return
    }

    if (!itemId) {
      setLine(index, {
        itemId: '',
        codeText: '',
        // The item's master rate goes with it; a rate typed by hand stays.
        ...(rateIsUntouched(lines[index]) ? { unitRate: '' } : {}),
        ...(lines[index]?.sampleMaterialId ? SAMPLE_UNLINKED : {}),
      })
      return
    }

    // An item made in colours and sizes: the row becomes its heading, with its colours and
    // sizes to tick; each combination ticked is a line under it.
    const parent = parentItems.find((p) => p.id === itemId)
    if (parent) {
      // A fabric may go on more than one line (21 Dec 2026, the owner): another line
      // of it gets a key of its own (FAB-025#2), so its colours, style and note stay apart.
      const key = freshLineKey(itemId, lines.filter((_, i) => i !== index).map((l) => l.parentItemId))
      const pcat = categories.find((c) => c.id === parent.categoryId)
      dropGroup(lines[index]?.parentItemId)
      setLine(index, {
        itemId: '',
        parentItemId: key,
        picked: {},
        // "Same rate for all colours" starts on (the owner, 8 Dec 2026), at the item master's rate (10 Dec 2026).
        sameRate: true,
        sameRateValue: masterRateOf(parent, parent.buyUnits?.find((u) => u.isDefault)?.uom.id ?? null),
        codeText: parent.code ?? '',
        ...(pcat ? (pcat.parentId ? { categoryId: pcat.parentId, subcategoryId: pcat.id } : { categoryId: pcat.id, subcategoryId: '' }) : {}),
      })
      void loadGroup(itemId)
      return
    }
    // A heading row given a plain item instead: its lines go with the parent.
    if (lines[index]?.parentItemId) {
      dropGroup(lines[index].parentItemId)
      setLine(index, { parentItemId: undefined, picked: undefined })
    }

    // The same item may go on more than one row — Job Charges for two jobs,
    // one thread at two rates (owner, 11 Dec 2026), a fabric made in colours
    // too (21 Dec 2026, above). Each row is its own order line: received,
    // billed and closed on its own.

    const item = itemById.get(itemId)
    const cat = categories.find((c) => c.id === item?.categoryId)
    const line = lines[index]

    /*
     * The style comes with the item when the item is a style's garment —
     * "Formal Shirt LD-SH-2601 — Sky Blue" is style LD-SH-2601. Only into an
     * empty box, or one still holding the previous item's own style, so a
     * style somebody typed by hand is never overwritten; changing to an item
     * with no style clears a style the last item brought.
     */
    const previousStyle = itemById.get(line.itemId)?.style?.code ?? ''
    const styleBoxIsOurs =
      !String(line.styleNo ?? '').trim() || (previousStyle !== '' && line.styleNo === previousStyle)
    const styleFill = !styleBoxIsOurs
      ? {}
      : item?.style
        ? { styleNo: item.style.code, styleId: item.style.id }
        : previousStyle
          ? { styleNo: '', styleId: '' }
          : {}

    // Starts in the pack it is usually bought in (a box of 20); its own unit when it has none.
    const uomId = item?.buyUnits?.find((u) => u.isDefault)?.uom.id ?? null
    /*
     * The rate starts at the one on the item in the Items master (the owner,
     * 10 Dec 2026), in the pack the row starts in. Only into an empty box or
     * one still holding the previous item's master rate, so a rate typed by
     * hand is never overwritten. The last rate paid stays under the box to
     * check it against.
     */
    const rateFill = rateIsUntouched(line) ? { unitRate: masterRateOf(item, uomId) } : {}

    setLine(index, {
      itemId,
      codeText: item?.code ?? '',
      uomId,
      ...rateFill,
      ...styleFill,
      ...(cat
        ? cat.parentId
          ? { categoryId: cat.parentId, subcategoryId: cat.id }
          : { categoryId: cat.id, subcategoryId: '' }
        : {}),
      /*
       * The GST comes from the item's HSN code — the rate Masters → HSN / SAC
       * Codes gives it, sent in `taxRate` by the item list (lib/hsn on the
       * server) — or the item's own rate where its code is not listed.
       *
       * A different item brings its own rate. Filling only an empty box left
       * the last item's rate behind when the row was changed — fabric at 5%
       * swapped for buttons at 18% still charged 5%.
       */
      ...(line.itemId !== itemId
        ? { gstRate: item?.taxRate ? String(Number(item.taxRate.rate)) : '' }
        : item?.taxRate && String(line.gstRate).trim() === ''
          ? { gstRate: String(Number(item.taxRate.rate)) }
          : {}),
      /*
       * A different item picked by hand on a row bought for a sample takes
       * the sample off the row. The sample line is for one material; the
       * server would refuse the link on any other item (SAMPLE_WRONG_ITEM),
       * and an order that will not save over a link nobody can see is worse
       * than a row that simply stops counting for the sample. The sample's
       * need comes back on the list, to be picked again if it was wanted.
       */
      ...(line.sampleMaterialId && line.itemId !== itemId ? SAMPLE_UNLINKED : {}),
    })
  }

  /** A parent's colours, sizes and variants (GET /masters/items/:id/variants), for a line's key or the fabric's own id. */
  const loadGroup = async (key: string) => {
    const parentId = pidOf(key)
    groupAsked.current.add(parentId)
    try {
      const r = await api.get<{ data: GroupInfo }>(`/masters/items/${parentId}/variants`)
      setGroupInfo((g) => ({ ...g, [parentId]: r.data }))
      return r.data
    } catch (err) {
      // Asked again the next time the lines change.
      groupAsked.current.delete(parentId)
      setGroupProblem((p) => ({ ...p, [key]: apiErrorMessage(err, 'Its colours and sizes could not be loaded.') }))
      return null
    }
  }

  /** A line on one variant, filled as picking that variant by hand fills a row; at the line's rate when "Same rate" is on, else the variant's master rate. */
  const variantLine = (item: Option, parentId: string, rate = ''): PoLine => {
    const cat = categories.find((c) => c.id === item.categoryId)
    const uomId = item.buyUnits?.find((u) => u.isDefault)?.uom.id ?? null
    return {
      ...blankLine(),
      itemId: item.id,
      codeText: item.code ?? '',
      groupOf: parentId,
      unitRate: rate.trim() !== '' ? rate : masterRateOf(item, uomId),
      uomId,
      ...(item.style ? { styleNo: item.style.code, styleId: item.style.id } : {}),
      ...(cat ? (cat.parentId ? { categoryId: cat.parentId, subcategoryId: cat.id } : { categoryId: cat.id, subcategoryId: '' }) : {}),
      gstRate: item.taxRate ? String(Number(item.taxRate.rate)) : '',
    }
  }

  /** A fabric's heading row, made for colour rows that arrive without one (a reopened order, an indent). */
  const headingFor = (parentId: string, first: PoLine, code: string, note: string, rates: string[] = []): PoLine => ({
    ...blankLine(),
    itemId: '',
    parentItemId: parentId,
    // Worked out from its colour rows once its colours are loaded.
    picked: undefined,
    codeText: parentItems.find((p) => p.id === pidOf(parentId))?.code ?? code,
    categoryId: first.categoryId,
    subcategoryId: first.subcategoryId,
    lineNote: note,
    // On by default; off where its colours already carry different rates, so nothing saved is touched (the owner).
    sameRate: new Set(rates.map((r) => r.trim())).size <= 1,
    sameRateValue: new Set(rates.map((r) => r.trim())).size === 1 ? rates[0].trim() : '',
  })

  /**
   * A saved order's rows as the form shows them (8 Dec 2026): each fabric
   * line's colour rows under one heading, where the first of them was — two
   * headings where the order has the fabric on two lines (rows keyed by lib/poGroups).
   */
  const regroupSaved = (saved: PoLine[], rows: PoLine[]): PoLine[] => {
    const parents = new Map(saved.map((l) => [l.item?.parentItemId ?? '', l.item?.parentItem?.code ?? '']))
    return regroup(
      rows,
      (r) => r.groupOf,
      (p, first) =>
        headingFor(
          p,
          first,
          parents.get(pidOf(p)) ?? '',
          rows.find((r) => r.groupOf === p && r.lineNote)?.lineNote ?? '',
          rows.filter((r) => r.groupOf === p).map((r) => String(r.unitRate ?? ''))
        )
    )
  }

  /**
   * Rows taken onto the order (an indent, a sample) put with their fabric: a
   * colour joins the line its fabric already has, after its last colour, or
   * starts one. Headings with nothing under them yet keep their place.
   */
  const withGroups = (rows: PoLine[]): PoLine[] => {
    const heads = new Map<string, PoLine>()
    // A fabric on two lines: a colour arriving on its own joins the first of them.
    const firstLine = new Map<string, string>()
    for (const r of rows) if (r.parentItemId && !r.itemId && !firstLine.has(pidOf(r.parentItemId))) firstLine.set(pidOf(r.parentItemId), r.parentItemId)
    const marks = new Set<PoLine>()
    const marked = rows.map((r) => {
      if (r.parentItemId && !r.itemId) {
        heads.set(r.parentItemId, r)
        const m: PoLine = { ...blankLine(), groupOf: r.parentItemId }
        marks.add(m)
        return m
      }
      const fabric = r.itemId ? itemById.get(r.itemId)?.parentItemId ?? undefined : undefined
      const parent = r.groupOf ?? (fabric ? (firstLine.get(fabric) ?? fabric) : undefined)
      return parent ? { ...r, groupOf: parent } : r
    })
    const out = regroup(marked, (r) => r.groupOf, (p, first) => {
      const head = heads.get(p)
      if (!head) return headingFor(p, first, '', '', marked.filter((r) => r.groupOf === p).map((r) => String(r.unitRate ?? '')))
      // Its ticks follow the colours now under it, once its colours are known.
      const info = infoOf(p)
      const onOrder = new Set(marked.filter((r) => r.groupOf === p).map((r) => r.itemId))
      const now = info ? pickedFrom(info.variants.filter((v) => onOrder.has(v.id))) : {}
      const picked = info ? Object.fromEntries([...new Set([...Object.keys(head.picked ?? {}), ...Object.keys(now)])].map((k) => [k, [...new Set([...(head.picked?.[k] ?? []), ...(now[k] ?? [])])]])) : undefined
      return { ...head, picked }
    })
    return out.filter((r) => !marks.has(r))
  }

  /** A heading row's lines, taken off with it. */
  const dropGroup = (parentId?: string) => {
    if (!parentId) return
    setLines((prev) => prev.filter((l) => l.groupOf !== parentId))
  }

  /**
   * What is ticked on a heading row, put into lines (7 Dec 2026): one line per
   * colour × size ticked, under the heading. A combination the item is not made
   * in yet is made on it first (Masters → Items, POST variants) — the owner: a
   * new colour or size goes to the item and the master, then onto the order.
   *
   * Only what the tick adds is added (8 Dec 2026): an order holding RED-S and
   * BLUE-M that ticks WHITE gains WHITE-S and WHITE-M, never the RED-M and
   * BLUE-S it never had. Unticking takes off the rows it no longer covers —
   * never a colour with goods received against it, and not a colour with a
   * quantity or an indent behind it without asking (the owner).
   */
  const applyPicks = async (parentId: string, picked: Record<string, string[]>) => {
    setError(null)
    setGroupProblem((p) => ({ ...p, [parentId]: null }))
    // `parentId` is the line's key; the fabric itself, for its colours and the master, is pidOf(parentId).
    let info = infoOf(parentId) ?? (await loadGroup(parentId))
    if (!info) return
    const params = usedParameters(info)
    const head = lines.find((l) => l.parentItemId === parentId && !l.itemId)
    const onOrder = new Set(lines.filter((l) => l.groupOf === parentId).map((l) => l.itemId))
    const before = head?.picked ?? pickedFrom(info.variants.filter((v) => onOrder.has(v.id)))
    const was = info
    const valuesOf = (itemId: string) => {
      const v = was.variants.find((x) => x.id === itemId)
      return v ? Object.fromEntries(params.filter((p) => v.values[p.id]).map((p) => [p.id, v.values[p.id].id])) : null
    }
    const leaves = (l: PoLine) => {
      if (l.groupOf !== parentId) return false
      const vals = valuesOf(l.itemId)
      return vals ? !keepsRow(vals, picked) : false
    }
    const going = lines.filter(leaves)
    const nameOf = (l: PoLine) => {
      const it = itemById.get(l.itemId)
      return [it?.color, (it as { size?: string | null } | undefined)?.size].filter(Boolean).join(' · ') || it?.code || 'This colour'
    }
    const received = going.find((l) => num(l.receivedQty) > 0)
    if (received) {
      setGroupProblem((p) => ({
        ...p,
        [parentId]: `${nameOf(received)} has goods received against it (${num(received.receivedQty).toLocaleString('en-IN')} received) and can't be removed.`,
      }))
      return
    }
    const asks = going.filter((l) => num(l.qty) > 0 || l.mrLineId)
    if (asks.length) {
      const words = asks
        .map((l) => `${nameOf(l)}${num(l.qty) > 0 ? ` (${l.qty} ordered)` : ''}${l.mrNumber ? `, from indent ${l.mrNumber}` : ''}`)
        .join('; ')
      if (!window.confirm(`Remove ${words} from this order?`)) return
    }
    setLines((prev) => prev.map((l) => (l.parentItemId === parentId && !l.itemId ? { ...l, picked } : l)))
    const add = newCombos(cartesian(params, before), cartesian(params, picked))
    const match = (c: Record<string, string>) => info!.variants.find((v) => params.every((p) => v.values[p.id]?.id === c[p.id]))
    const missing = add.filter((c) => !match(c))
    const off = add.map(match).filter((v): v is GroupInfo['variants'][number] => Boolean(v && !v.isActive))
    const fetched = new Map<string, Option>()
    if (missing.length || off.length) {
      if (!can('masters', 'create')) {
        setGroupProblem((p) => ({ ...p, [parentId]: `${missing.length + off.length} of the combinations ticked ${missing.length + off.length === 1 ? 'is' : 'are'} not made for this item yet. Adding ${missing.length + off.length === 1 ? 'it' : 'them'} needs Masters → create.` }))
      } else {
        setGroupBusy(parentId)
        try {
          const r = await api.post<{ data: GroupInfo & { made?: Array<{ id: string }> } }>(`/masters/items/${pidOf(parentId)}/variants`, {
            combinations: missing,
            switchOn: off.map((v) => v.id),
          })
          info = { parameters: r.data.parameters, variants: r.data.variants }
          setGroupInfo((g) => ({ ...g, [pidOf(parentId)]: info! }))
          // The new variants as items, to put on lines and to know their unit and tax.
          const known = new Set(items.map((it) => it.id))
          const fresh = info.variants.filter((v) => v.isActive && !known.has(v.id))
          for (const v of fresh) {
            const one = await api.get<{ data: Option }>(`/masters/items/${v.id}`)
            fetched.set(v.id, one.data)
          }
          if (fetched.size) setItems((prev) => [...prev, ...fetched.values()])
        } catch (err) {
          setGroupProblem((p) => ({ ...p, [parentId]: apiErrorMessage(err, 'The new colour / size could not be added to the item.') }))
        } finally {
          setGroupBusy(null)
        }
      }
    }
    const want = add
      .map((c) => info!.variants.find((v) => v.isActive && params.every((p) => v.values[p.id]?.id === c[p.id])))
      .filter((v): v is GroupInfo['variants'][number] => Boolean(v))
      .map((v) => v.id)
    const rate = head?.sameRate ? (head.sameRateValue ?? '') : ''
    // A colour added to a line whose colours share one tax takes that tax, not the item master's.
    const already = lines.filter((l) => l.groupOf === parentId)
    const lineTax = already.length && new Set(already.map((l) => num(l.gstRate))).size === 1 ? String(already[0].gstRate ?? '') : null
    // …and the line's style: its colours' when they agree, else what was typed on the line before any colour.
    const lineStyle = already.length
      ? new Set(already.map((l) => String(l.styleNo ?? '').trim())).size === 1
        ? { styleNo: already[0].styleNo, styleId: already[0].styleId }
        : null
      : head?.styleNo
        ? { styleNo: head.styleNo, styleId: head.styleId }
        : null
    setLines((prev) => {
      const wanted = new Set(want)
      // Unticked: off the order. A ticked variant already on its own row joins the line.
      let next = prev.filter((l) => !leaves(l)).map((l) => (wanted.has(l.itemId) && !l.groupOf ? { ...l, groupOf: parentId } : l))
      // Already on this line, so not made again; the same colour on another line of the fabric is that line's own (21 Dec 2026).
      const have = new Set(next.filter((l) => l.groupOf === parentId).map((l) => l.itemId))
      const fresh = want
        .filter((id) => !have.has(id))
        .map((id) => itemById.get(id) ?? fetched.get(id))
        .filter((it): it is Option => Boolean(it))
        .map((it) => ({ ...variantLine(it, parentId, rate), ...(lineTax !== null ? { gstRate: lineTax } : {}), ...(lineStyle ?? {}) }))
      next = withGroups(next)
      if (!fresh.length) return next
      const at = next.findIndex((l) => l.parentItemId === parentId && !l.itemId)
      let end = at
      for (let i = at + 1; i < next.length && next[i].groupOf === parentId; i++) end = i
      return [...next.slice(0, end + 1), ...fresh, ...next.slice(end + 1)]
    })
  }

  /** The rows of one fabric's line. */
  const groupRows = (parentId: string) => lines.filter((l) => l.groupOf === parentId)

  /**
   * The line's tax, shown once for all its colours: their rate when they agree,
   * "" (shown as Mixed) when an older order has them at different rates. Typed,
   * it is written to every colour; until then nothing saved changes.
   */
  const groupTaxMixed = (parentId: string) => new Set(groupRows(parentId).map((l) => num(l.gstRate))).size > 1
  // As typed ("2." on the way to 2.5), from the first colour, when they agree.
  const groupTax = (parentId: string) => {
    const rows = groupRows(parentId)
    return rows.length && !groupTaxMixed(parentId) ? String(rows[0].gstRate ?? '') : ''
  }
  const setGroupTax = (parentId: string, rate: string) =>
    setLines((prev) => prev.map((l) => (l.groupOf === parentId ? { ...l, gstRate: rate } : l)))

  /** "Same rate for all colours": the rate written into every colour row of the line. */
  const applySameRate = (parentId: string, rate: string) =>
    setLines((prev) => prev.map((l) => (l.groupOf === parentId ? { ...l, unitRate: rate } : l)))

  /**
   * The last rate paid for a colour (or size): the newest order of any variant
   * with that value. Undefined while their histories load; null when none was
   * ever ordered.
   */
  const chipRate = (parentId: string, paramId: string, valueId: string): number | null | undefined => {
    const info = infoOf(parentId)
    if (!info) return undefined
    let best: RateHistoryRow | undefined
    for (const v of info.variants) {
      if (!v.isActive || v.values[paramId]?.id !== valueId) continue
      if (!(v.id in lastRates)) return undefined
      const last = lastRates[v.id]
      if (last && (!best || String(last.poDate ?? '') > String(best.poDate ?? ''))) best = last
    }
    return best ? rateFor(best, 1) : null
  }

  /** A colour or size added from the row: into the master's list here, then ticked. */
  const valueAdded = (parentId: string, parameterId: string, v: Value) => {
    setGroupInfo((g) => {
      const fabric = pidOf(parentId)
      const info = g[fabric]
      if (!info) return g
      return { ...g, [fabric]: { ...info, parameters: info.parameters.map((p) => (p.id === parameterId ? { ...p, values: [...p.values, v] } : p)) } }
    })
    const head = lines.find((l) => l.parentItemId === parentId && !l.itemId)
    const picked = head?.picked ?? {}
    void applyPicks(parentId, { ...picked, [parameterId]: [...(picked[parameterId] ?? []), v.id] })
  }

  /** A line made from a heading row: its colour and size, in place of the category and item boxes. */
  const groupLabel = (line: PoLine) => {
    const it = itemById.get(line.itemId)
    const words = [it?.color, (it as { size?: string | null } | undefined)?.size].filter(Boolean).join(' · ')
    return (
      <div className="flex h-8 items-center gap-2 text-xs">
        <span className="border-primary/30 bg-primary/10 text-foreground rounded border px-2 py-0.5 font-semibold">{words || it?.name}</span>
        <span className="text-muted-foreground font-mono text-[10px]">{it?.code}</span>
        {it?.hsnCode && <span className="text-muted-foreground font-mono text-[10px]">{codeWordOf(it)} {it.hsnCode}</span>}
      </div>
    )
  }

  /** A row's description, under its item as on the old form. */
  const descriptionBox = (line: PoLine, i: number, cell: string, placeholder = 'Description (optional)') => (
    <input
      className={cell}
      placeholder={placeholder}
      value={(line.description as string) ?? ''}
      onChange={(e) => setLine(i, { description: e.target.value })}
      aria-label={`${rowLabel(i)} description`}
    />
  )

  /** Each row's line number (8 Dec 2026): fabric lines and plain rows are numbered, colour rows are not. */
  const nos = lineNumbers(lines)
  /** The heading row a colour row sits under, or -1. */
  const headOf = (l: PoLine) => (l.groupOf ? lines.findIndex((h) => h.parentItemId === l.groupOf && !h.itemId) : -1)
  /** A colour row in words: its colour and size. */
  const colourWords = (l: PoLine) => {
    const it = itemById.get(l.itemId)
    return [it?.color, (it as { size?: string | null } | undefined)?.size].filter(Boolean).join(' · ') || it?.code || 'Colour'
  }
  /**
   * What a row's boxes are called: "Row 2 quantity" on a plain row, "Line 1
   * RED quantity" on a colour row (and "RED (2)" for a second RED from another
   * indent), so the missing-box finder and the keyboard reach the right box.
   */
  const rowLabel = (i: number): string => {
    const l = lines[i]
    if (!l) return `Row ${i + 1}`
    const h = headOf(l)
    if (h < 0) return `Row ${nos[i] ?? i + 1}`
    const words = colourWords(l)
    const before = lines.filter((x, j) => j < i && x.groupOf === l.groupOf && colourWords(x) === words).length
    return `Line ${nos[h]} ${words}${before ? ` (${before + 1})` : ''}`
  }

  /* One colour row's boxes, as a plain row has them. */
  const styleBox = (l: PoLine, j: number, cell: string) => (
    <>
      <input
        className={cell}
        placeholder="Style no."
        value={(l.styleNo as string) ?? ''}
        onChange={(e) => typeStyleFor(j, e.target.value)}
        aria-label={`${rowLabel(j)} style number`}
      />
      {l.styleNo && !l.styleId && <p className="text-muted-foreground mt-0.5 text-xs">Not in master</p>}
    </>
  )
  const qtyBox = (l: PoLine, j: number, cell: string) => (
    <>
      <StepInput
        decimals
        className={`${cell} text-right ${l.itemId && num(l.qty) <= 0 ? 'border-amber-500/70' : ''}`}
        placeholder="0"
        value={String(l.qty)}
        onValueChange={(v) => setLine(j, { qty: v })}
        aria-label={`${rowLabel(j)} quantity`}
        aria-invalid={!!lineQtyProblem(l)}
      />
      {unitPicker(l, j, 'right')}
      <QtyProblem className="text-right" text={lineQtyProblem(l)} />
    </>
  )
  const rateBox = (l: PoLine, j: number, cell: string) => {
    const last = rateHistory[l.itemId]?.[0]
    return (
      <>
        <StepInput
          decimals
          className={`${cell} text-right ${l.itemId && String(l.unitRate).trim() === '' ? 'border-amber-500/70' : ''}`}
          placeholder="0.00"
          value={String(l.unitRate)}
          onValueChange={(v) => setLine(j, { unitRate: v })}
          aria-label={`${rowLabel(j)} rate`}
        />
        <div className="mt-0.5 flex flex-wrap items-center justify-end gap-x-1 text-xs">
          {last ? (
            <>
              <LastRate rate={rateFor(last, packOf(l)?.factor ?? 1)} use={rateIsUntouched(l) ? () => setLine(j, { unitRate: String(rateFor(last, packOf(l)?.factor ?? 1)) }) : undefined} />
              <span className="text-muted-foreground">·</span>
              <button type="button" onClick={() => setHistoryFor(l.itemId)} className="text-primary whitespace-nowrap hover:underline" aria-label="View history">
                History
              </button>
            </>
          ) : rateHistory[l.itemId] ? (
            <span className="text-muted-foreground">No previous rate</span>
          ) : null}
        </div>
      </>
    )
  }
  const discountBox = (l: PoLine, j: number, cell: string) => (
    <div className="flex items-stretch gap-1">
      <StepInput
        decimals
        max={(l.discountUnit ?? '%') === '%' ? 100 : undefined}
        className={`${cell} min-w-0 flex-1 text-right`}
        placeholder="0"
        value={String(l.discount)}
        onValueChange={(v) => setLine(j, { discount: v })}
        aria-label={`${rowLabel(j)} discount`}
      />
      <SmartSelect
        className={`${cell} w-14 shrink-0 px-1`}
        value={l.discountUnit ?? '%'}
        onChange={(e) => setLine(j, { discountUnit: e.target.value as '%' | 'INR' })}
        aria-label={`${rowLabel(j)} discount in percent or rupees`}
      >
        <option value="%">%</option>
        <option value="INR">₹</option>
      </SmartSelect>
    </div>
  )

  /** A colour row's colour (and size) as a tag, its code, and what it was raised against. */
  const colourTag = (l: PoLine) => (
    <div className="flex min-h-8 flex-wrap items-center gap-1.5">
      <span className="border-primary/40 bg-primary/10 text-foreground rounded border px-2 py-0.5 text-xs font-semibold">{colourWords(l)}</span>
      <span className="text-muted-foreground font-mono text-[10px]">{itemById.get(l.itemId)?.code}</span>
      {l.mrNumber && <span className="text-primary font-mono text-[10px]">{l.mrNumber}</span>}
      {l.sampleRef && <span className="text-primary text-[10px]">{l.sampleRef}</span>}
    </div>
  )

  /**
   * A fabric bought in colours, as one line (8 Dec 2026): its colour (and
   * size) dropdowns, "Same rate for all colours" — on by default (the owner) —
   * and the line note. On a desk its colours are rows of the order table under
   * it, so every figure sits under its own heading (the owner: "columns not
   * aligned"); on a phone (`compact`) they follow here as small blocks.
   */
  const fabricLine = (line: PoLine, i: number, compact = false) => {
    const p = line.parentItemId!
    const info = infoOf(p)
    const rows = lines.map((l, j) => ({ l, j })).filter(({ l }) => l.groupOf === p)
    const cell = compact ? 'form-input h-9 w-full px-2 text-xs' : 'form-input h-8 w-full px-2 text-xs'
    const g = groupOf(line)
    const colours = new Set(rows.map(({ l }) => l.itemId)).size
    return (
      <>
        <VariantChips
          info={info}
          picked={line.picked ?? {}}
          onChange={(next) => void applyPicks(p, next)}
          onValueAdded={(pid, v) => valueAdded(p, pid, v)}
          rateOf={(pid, vid) => chipRate(p, pid, vid)}
          busy={groupBusy === p}
          problem={groupProblem[p] ?? null}
          layout={compact ? 'stack' : 'grid'}
        />
        {compact && (
          <input
            className={`${cell} mt-2`}
            placeholder={groupStyle(i).mixed ? 'Style no. — Mixed' : 'Style no.'}
            value={groupStyle(i).value}
            onChange={(e) => setGroupStyle(i, e.target.value)}
            aria-label={`Line ${nos[i]} style number`}
          />
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-grid-free>
          {sameRateSwitch(line, i)}
          <span className="text-foreground">Same rate for all colours</span>
          <StepInput
            decimals
            className="form-input h-8 w-24 px-2 text-right text-xs"
            placeholder="Set for all"
            disabled={!line.sameRate}
            value={line.sameRateValue ?? ''}
            onValueChange={(v) => setSameRate(i, v)}
            aria-label={`Line ${nos[i]} same rate`}
          />
        </div>

        {compact && rows.length > 0 && (
          <div className="mt-2 space-y-2">
            {rows.map(({ l, j }) => (
              <div key={j} className="border-border rounded-lg border p-2">
                {colourTag(l)}
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  <div className="col-span-2">{descriptionBox(l, j, cell, 'Colour note (optional)')}</div>
                  <div>{qtyBox(l, j, cell)}</div>
                  <div>{rateBox(l, j, cell)}</div>
                  {poType === 'ITEM_LEVEL' && <div className="col-span-2">{discountBox(l, j, cell)}</div>}
                </div>
                {sampleWhyBox(l, j, cell)}
                <p className="mt-1 text-right text-xs font-medium tabular-nums">{inr(totals.lineAmounts[j] ?? 0)}</p>
              </div>
            ))}
            <p className="flex justify-between text-xs font-semibold">
              <span>
                Line {nos[i]} total · {colours} colour{colours === 1 ? '' : 's'}
              </span>
              <span className="tabular-nums">{[g.qty, inr(g.amount)].filter(Boolean).join(' · ')}</span>
            </p>
          </div>
        )}

        <input
          className={`${cell} mt-2`}
          placeholder="Line description (optional) — printed under the fabric name on the PO"
          value={line.lineNote ?? ''}
          onChange={(e) => setLine(i, { lineNote: e.target.value })}
          aria-label={`Line ${nos[i]} description`}
          data-grid-free
        />
      </>
    )
  }

  /** A fabric line's tax, set once for all its colours ("Mixed" while an older order's colours differ). */
  const lineTax = (line: PoLine, i: number) => {
    const p = line.parentItemId!
    const rows = lines.filter((l) => l.groupOf === p)
    if (!rows.length) return null
    const mixed = groupTaxMixed(p)
    const first = itemById.get(rows[0].itemId)
    return (
      <div className="flex flex-col items-end" data-grid-free>
        <StepInput
          decimals
          max={100}
          className="form-input h-9 w-full px-2.5 text-right text-xs"
          placeholder={mixed ? 'Mixed' : '0'}
          disabled={taxMode === 'NONE'}
          value={taxMode === 'NONE' || mixed ? '' : groupTax(p)}
          onValueChange={(v) => setGroupTax(p, v)}
          aria-label={`Line ${nos[i]} tax percent`}
        />
        <label className="text-muted-foreground mt-1 flex cursor-pointer items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            className="h-3.5 w-3.5"
            disabled={taxMode === 'NONE'}
            checked={!mixed && num(groupTax(p)) === 0}
            onChange={(e) => setGroupTax(p, e.target.checked ? '0' : first?.taxRate ? String(first.taxRate.rate) : '')}
          />
          Exempt
        </label>
        {noGstHint(rows[0], 'text-right')}
      </div>
    )
  }

  /** A fabric line's summary on a phone card: what it comes to, its colours, and its tax. */
  const lineSummary = (line: PoLine, i: number) => {
    const p = line.parentItemId!
    const rows = lines.filter((l) => l.groupOf === p)
    const g = groupOf(line)
    const colours = new Set(rows.map((l) => l.itemId)).size
    return (
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-foreground text-base font-semibold tabular-nums">₹ {inr(g.amount)}</p>
          <p className="text-muted-foreground text-[11px]">{[g.qty, `${colours} colour${colours === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="w-24">{lineTax(line, i)}</div>
      </div>
    )
  }

  /** "Same rate for all colours": while it is on, the line's rate box sets every colour's rate as it is typed. */
  const setSameRate = (i: number, value: string) => {
    const line = lines[i]
    setLine(i, { sameRateValue: value })
    if (line?.sameRate && line.parentItemId && value.trim() !== '') applySameRate(line.parentItemId, value)
  }
  const toggleSameRate = (i: number) => {
    const line = lines[i]
    const on = !line?.sameRate
    setLine(i, { sameRate: on })
    if (on && line?.parentItemId && String(line.sameRateValue ?? '').trim() !== '') applySameRate(line.parentItemId, String(line.sameRateValue))
  }
  const sameRateSwitch = (line: PoLine, i: number, small = false) => (
    <button
      type="button"
      role="switch"
      aria-checked={!!line.sameRate}
      aria-label="Same rate for all colours"
      onClick={() => toggleSameRate(i)}
      className={`relative inline-flex shrink-0 items-center rounded-full border transition-colors ${small ? 'h-4 w-7' : 'h-5 w-9'} ${line.sameRate ? 'bg-primary border-primary' : 'bg-secondary border-border'}`}
    >
      <span
        className={`bg-card inline-block rounded-full shadow transition-transform ${small ? 'h-3 w-3' : 'h-4 w-4'} ${line.sameRate ? (small ? 'translate-x-3' : 'translate-x-4') : 'translate-x-0.5'}`}
      />
    </button>
  )

  /** A colour row's ✕: that colour off the line — never one with goods received, and asking first when it has a quantity or an indent. */
  const removeColourRow = (j: number) => {
    const l = lines[j]
    if (!l?.groupOf) return
    const p = l.groupOf
    if (num(l.receivedQty) > 0) {
      setGroupProblem((x) => ({ ...x, [p]: `${colourWords(l)} has goods received against it (${num(l.receivedQty).toLocaleString('en-IN')} received) and can't be removed.` }))
      return
    }
    if ((num(l.qty) > 0 || l.mrLineId) && !window.confirm(`Remove ${colourWords(l)}${num(l.qty) > 0 ? ` (${l.qty} ordered)` : ''}${l.mrNumber ? `, from indent ${l.mrNumber}` : ''} from this order?`)) return
    setLines((prev) => {
      const next = prev.filter((_, k) => k !== j)
      const info = infoOf(p)
      if (!info) return next
      // Its ticks follow the colours left under it.
      const onOrder = new Set(next.filter((x) => x.groupOf === p).map((x) => x.itemId))
      const picked = pickedFrom(info.variants.filter((v) => onOrder.has(v.id)))
      return next.map((x) => (x.parentItemId === p && !x.itemId ? { ...x, picked } : x))
    })
  }

  /** How many colours (the first parameter's values) a fabric is made in, and that parameter's name. */
  const madeOf = (parentId: string) => {
    const info = infoOf(parentId)
    const first = info ? usedParameters(info)[0] : undefined
    return { count: info && first ? madeValues(first, info).length : 0, word: (first?.name ?? 'Colour').toLowerCase() }
  }

  /** A fabric line's colours added up: quantity (one unit only), amount, unit. */
  const lineFigures = (parentId: string) => {
    const rows = lines.map((l, j) => ({ l, j })).filter(({ l }) => l.groupOf === parentId)
    const unitOf = (l: PoLine) => packOf(l)?.symbol ?? itemById.get(l.itemId)?.uom?.symbol ?? ''
    const units = new Set(rows.map(({ l }) => unitOf(l)))
    const qty = rows.reduce((s, { l }) => s + num(l.qty), 0)
    const amount = rows.reduce((s, { j }) => s + (totals.lineAmounts[j] ?? 0), 0)
    return { rows, qty: Math.round(qty * 1000) / 1000, amount, unit: units.size === 1 ? [...units][0] : '', oneUnit: rows.length > 0 && units.size === 1, colours: new Set(rows.map(({ l }) => l.itemId)).size }
  }

  /** A row's four item pickers in one line: category, subcategory, item code, item. */
  const pickers = (line: PoLine, i: number, cell: string) => {
    const item = itemById.get(line.itemId)
    // Where its item is filed, while the row has not narrowed anything itself (the category list can arrive after the order).
    const filed = categories.find((c) => c.id === (item?.categoryId ?? parentItems.find((pi) => pi.id === pidOf(line.parentItemId))?.categoryId))
    const view = {
      ...line,
      categoryId: line.categoryId || filed?.parentId || filed?.id || '',
      subcategoryId: line.subcategoryId || (filed?.parentId ? filed.id : ''),
    }
    const subs = subCategoriesOf(view.categoryId)
    const choices = itemsFor(view)
    const mayAdd = !line.itemId && !line.parentItemId && can('masters', 'create')
    return (
      <div className="grid grid-cols-[1fr_1fr_1fr_1.5fr] gap-1.5 [&>*]:min-w-0">
        <SmartSelect className={cell} value={view.categoryId} onChange={(e) => chooseCategory(i, e.target.value)} aria-label={`${rowLabel(i)} category`}>
          <option value="">All categories</option>
          {topCategories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SmartSelect>
        <SmartSelect
          className={cell}
          value={view.subcategoryId}
          disabled={subs.length === 0}
          onChange={(e) => chooseCategory(i, view.categoryId, e.target.value)}
          aria-label={`${rowLabel(i)} subcategory`}
        >
          <option value="">{subs.length === 0 ? 'None' : 'All'}</option>
          {subs.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SmartSelect>
        <SmartSelect
          className={`${cell} font-mono`}
          value={line.itemId || pidOf(line.parentItemId) || ''}
          onChange={(e) => pickItemFor(i, e.target.value)}
          aria-label={`${rowLabel(i)} item code`}
          onCreate={mayAdd ? (typed) => openNewItem(i, typed, 'code') : undefined}
          createNoun="item"
        >
          <option value="">Item code</option>
          {choices.map((it) => (
            <option key={it.id} value={it.id} data-sub={withShade(it.name, it)}>
              {it.code ?? it.name}
            </option>
          ))}
        </SmartSelect>
        <SmartSelect
          className={cell}
          value={line.itemId || pidOf(line.parentItemId) || ''}
          onChange={(e) => pickItemFor(i, e.target.value)}
          aria-label={`${rowLabel(i)} item`}
          onCreate={mayAdd ? (typed) => openNewItem(i, typed, 'name') : undefined}
          createNoun="item"
        >
          <option value="">{choices.length === 0 ? 'Nothing matches' : 'Choose an item...'}</option>
          {(line.itemId ? items.filter((it) => it.id === line.itemId) : line.parentItemId ? parentItems.filter((it) => it.id === pidOf(line.parentItemId)) : choices).map((it) => (
            <option key={it.id} value={it.id} data-sub={withShade(it.code, it)}>
              {it.name}
            </option>
          ))}
        </SmartSelect>
      </div>
    )
  }

  /**
   * Under a tax box: the item brought no GST with it — it has no HSN code, or
   * its code is not in Masters → HSN / SAC Codes — so the box is the buyer's
   * to fill. Without this an empty box reads as "Exempt" and the order goes
   * out at 0% with nobody having decided it. An expense head — a service
   * order's row — says it in service words: its SAC code, set in Masters →
   * Expense Heads (owner, 11 Dec 2026).
   */
  const noGstHint = (l: PoLine, className = '') => {
    const it = itemById.get(l.itemId)
    if (!it || it.taxRate || taxMode === 'NONE') return null
    const head = expenseCategoryIds.has(it.categoryId ?? '')
    return (
      <p
        className={`warn-text mt-0.5 text-[10px] leading-tight ${className}`}
        title={
          head
            ? "Set the expense head's SAC code in Masters → Expense Heads (and the code's GST in Masters → HSN / SAC Codes), or type the GST here."
            : "Set the item's HSN code in Masters → Items (and the code's GST in Masters → HSN / SAC Codes), or type the GST here."
        }
      >
        {head
          ? it.hsnCode
            ? `SAC ${it.hsnCode} has no GST in the SAC list`
            : 'No SAC code on this expense head'
          : it.hsnCode
            ? `HSN ${it.hsnCode} has no GST in the HSN list`
            : 'No HSN code on this item'}
      </p>
    )
  }

  /** A plain row's tax box and its "Exempt" (a rate of nothing). */
  const taxBox = (l: PoLine, j: number, cell: string) => {
    const it = itemById.get(l.itemId)
    return (
      <>
        <StepInput
          decimals
          max={100}
          className={`${cell} text-right`}
          placeholder="0"
          disabled={taxMode === 'NONE'}
          value={taxMode === 'NONE' ? '' : String(l.gstRate)}
          onValueChange={(v) => setLine(j, { gstRate: v })}
          aria-label={`${rowLabel(j)} tax percent`}
        />
        {l.itemId && (
          <label className="text-muted-foreground mt-1 flex cursor-pointer items-center justify-end gap-1 text-[11px]">
            <input
              type="checkbox"
              className="scale-90"
              disabled={taxMode === 'NONE'}
              checked={num(l.gstRate) === 0}
              onChange={(e) => setLine(j, { gstRate: e.target.checked ? '0' : it?.taxRate ? String(it.taxRate.rate) : '' })}
            />
            Exempt
          </label>
        )}
        {noGstHint(l, 'text-right')}
      </>
    )
  }

  /* The structured item grid (8 Dec 2026, the owner's image): every row the same columns —
     # | Item & description | Style no. | Quantity | Rate | [Discount | Net] | Amount | Tax % | actions. */
  const ROW = 'border-border/50 border-b [&>td]:px-2 [&>td]:py-2 [&>td]:align-top'

  /** A fabric line's own row: pickers and colour chips; its colours' totals in their columns. */
  const fabricRow = (line: PoLine, i: number, cell: string) => {
    const p = line.parentItemId!
    const f = lineFigures(p)
    const made = madeOf(p)
    return (
      <tr key={`h${i}`} data-grid-row data-grid-nocol="" className={`bg-secondary/40 ${ROW}`}>
        <td className={COL.num}>
          <div className="text-foreground flex h-9 items-center justify-center text-sm font-semibold tabular-nums">{nos[i]}</div>
        </td>
        <td className={COL.itemDesc}>
          {pickers(line, i, cell)}
          <VariantChips
            info={infoOf(p)}
            picked={line.picked ?? {}}
            onChange={(next) => void applyPicks(p, next)}
            onValueAdded={(pid, v) => valueAdded(p, pid, v)}
            rateOf={(pid, vid) => chipRate(p, pid, vid)}
            busy={groupBusy === p}
            problem={groupProblem[p] ?? null}
            summary={`${f.colours} of ${made.count} ${made.word}s picked`}
          />
        </td>
        <td className={COL.style}>
          {(() => {
            const st = groupStyle(i)
            return (
              <>
                <input
                  className={cell}
                  placeholder={st.mixed ? 'Mixed' : 'Style no.'}
                  value={st.value}
                  onChange={(e) => setGroupStyle(i, e.target.value)}
                  aria-label={`Line ${nos[i]} style number`}
                />
                {st.value && !st.styleId && <p className="text-muted-foreground mt-0.5 text-xs">Not in master</p>}
              </>
            )
          })()}
        </td>
        <td className={`${COL.qty} text-right`}>
          {f.rows.length > 0 && (
            <div className="flex flex-col items-end pt-0.5 leading-snug">
              <span className="text-muted-foreground text-xs">Total</span>
              <span className="text-foreground text-sm font-medium tabular-nums">{f.oneUnit ? `${f.qty.toLocaleString('en-IN')} ${f.unit}` : 'Mixed units'}</span>
            </div>
          )}
        </td>
        <td className={COL.rate} data-grid-free>
          <StepInput
            decimals
            className={`${cell} text-right`}
            placeholder="Set for all"
            disabled={!line.sameRate}
            value={line.sameRateValue ?? ''}
            onValueChange={(v) => setSameRate(i, v)}
            aria-label={`Line ${nos[i]} same rate`}
          />
          <div className="text-muted-foreground mt-1 flex items-center justify-end gap-1.5 text-xs">
            {sameRateSwitch(line, i, true)}
            Same for all
          </div>
        </td>
        {poType === 'ITEM_LEVEL' && (
          <>
            <td className={COL.discount} />
            <td className={COL.net} />
          </>
        )}
        <td className={`${COL.amount} text-right`}>
          {f.rows.length > 0 && (
            <div className="flex flex-col items-end pt-0.5 leading-snug">
              <span className="text-muted-foreground text-xs">Total</span>
              <span className="text-foreground text-sm font-medium tabular-nums">₹ {inr(f.amount)}</span>
              {f.oneUnit && f.qty > 0 && f.amount > 0 && (
                <span className="text-muted-foreground text-xs tabular-nums">
                  avg ₹{inr(f.amount / f.qty)} / {f.unit}
                </span>
              )}
            </div>
          )}
        </td>
        <td className={COL.tax}>{lineTax(line, i)}</td>
        <td className={COL.remove}>
          <div className="flex h-9 items-center justify-end gap-0.5">
            <button
              type="button"
              className="btn-ghost text-muted-foreground hover:text-primary p-1"
              onClick={() => copyLine(i)}
              aria-label={`Copy row ${nos[i] ?? i + 1}`}
              title="Copy this line (Alt+C): the copy goes under its colours, to pick the fabric again"
              aria-keyshortcuts="Alt+C"
              data-grid-copy
            >
              <Copy size={14} />
            </button>
            <button
              type="button"
              onClick={() => removeRow(i)}
              className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
              aria-label={`Remove row ${nos[i] ?? i + 1}`}
              aria-keyshortcuts="Alt+Delete"
              data-grid-remove
            >
              <Trash2 size={14} />
            </button>
          </div>
        </td>
      </tr>
    )
  }

  /** One colour of a fabric line, in the same columns; a green bar ties it to its line. */
  const colourRow = (l: PoLine, j: number, cell: string) => {
    const m = priceOf(l)
    const head = lines[headOf(l)]
    // One rate for every colour (its line's switch): shown here, set on the line.
    const sameForAll = Boolean(head?.sameRate)
    return (
      <tr key={`c${j}`} data-grid-row className={ROW}>
        <td className={COL.num} />
        <td className={`${COL.itemDesc} !py-0`}>
          <div className="border-primary/50 flex items-start gap-3 border-l-2 py-2 pl-3">
            <div className="flex w-48 shrink-0 items-center gap-1.5 pt-1.5">
              <Dot name={itemById.get(l.itemId)?.color ?? colourWords(l)} />
              <span className="border-primary/40 bg-primary/10 text-foreground rounded border px-2 py-0.5 text-xs font-semibold">{colourWords(l)}</span>
              <span className="text-muted-foreground truncate font-mono text-xs">{itemById.get(l.itemId)?.code}</span>
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              {descriptionBox(l, j, cell, 'Colour note (optional)')}
              {(l.mrNumber || l.sampleRef) && (
                <p className="text-primary font-mono text-xs">{[l.mrNumber, l.sampleRef].filter(Boolean).join(' · ')}</p>
              )}
              {sampleWhyBox(l, j, cell)}
            </div>
          </div>
        </td>
        {/* The style is the line's, set on its own row. */}
        <td className={COL.style} />
        <td className={COL.qty}>{qtyBox(l, j, cell)}</td>
        <td className={COL.rate}>
          {sameForAll ? (
            <div className="flex h-9 flex-col items-end justify-center pr-2.5 leading-snug">
              <span className="text-foreground text-sm tabular-nums">{String(l.unitRate).trim() !== '' ? inr(num(l.unitRate)) : '—'}</span>
              <span className="text-muted-foreground text-xs">same for all</span>
            </div>
          ) : (
            rateBox(l, j, cell)
          )}
        </td>
        {poType === 'ITEM_LEVEL' && (
          <>
            <td className={COL.discount}>{discountBox(l, j, cell)}</td>
            <td className={COL.net}>
              <div className="text-muted-foreground flex h-9 items-center justify-end whitespace-nowrap text-xs tabular-nums">{m.netPrice > 0 ? inr(m.netPrice) : '—'}</div>
            </td>
          </>
        )}
        <td className={COL.amount}>
          <div className="flex h-9 items-center justify-end whitespace-nowrap font-medium tabular-nums">{inr(totals.lineAmounts[j] ?? 0)}</div>
        </td>
        <td className={COL.tax}>
          {/* Set once on its line; read here. */}
          <div className="text-foreground flex h-9 items-center justify-end pr-2.5 text-sm tabular-nums">{taxMode === 'NONE' ? '—' : num(l.gstRate)}</div>
        </td>
        <td className={COL.remove}>
          <div className="flex h-9 items-center justify-end">
            <button
              type="button"
              onClick={() => removeColourRow(j)}
              className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
              aria-label={`Remove ${rowLabel(j)}`}
              title={`Take ${colourWords(l)} off this line`}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </td>
      </tr>
    )
  }

  /** The last row of a fabric's group: its line note, printed under the fabric name. */
  const noteRow = (parentId: string, cell: string) => {
    const h = lines.findIndex((x) => x.parentItemId === parentId && !x.itemId)
    const head = lines[h]
    if (!head) return null
    return (
      <tr key={`n${h}`} className={ROW}>
        <td className={COL.num} />
        <td className={`${COL.itemDesc} !py-0`}>
          <div className="border-primary/50 border-l-2 py-2 pl-3">
            <input
              className={cell}
              placeholder="Line note (optional) — printed under the fabric name on the PO"
              value={head.lineNote ?? ''}
              onChange={(e) => setLine(h, { lineNote: e.target.value })}
              aria-label={`Line ${nos[h]} description`}
              data-grid-free
            />
          </div>
        </td>
        <td colSpan={poType === 'ITEM_LEVEL' ? 8 : 6} />
      </tr>
    )
  }

  /** An item without colours: one row, the same columns. */
  const plainRow = (line: PoLine, i: number, cell: string) => {
    const item = itemById.get(line.itemId)
    const money = priceOf(line)
    return (
      <tr key={`p${i}`} data-grid-row className={`${i % 2 === 1 ? 'zebra-row' : 'bg-card'} ${ROW}`}>
        <td className={COL.num}>
          <div className="text-foreground flex h-9 items-center justify-center text-sm font-semibold tabular-nums">{nos[i]}</div>
        </td>
        <td className={COL.itemDesc}>
          {pickers(line, i, cell)}
          {(item?.hsnCode || line.mrNumber || line.sampleRef) && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-xs leading-tight">
              {item?.hsnCode && <span className="text-muted-foreground">{codeWordOf(item)} {item.hsnCode}</span>}
              {line.mrNumber && (
                <span className="text-primary" title={`Raised against ${line.mrNumber}`}>
                  {line.mrNumber}
                </span>
              )}
              {line.sampleRef && (
                <span className="text-primary" title={`Bought for sample ${line.sampleRef}`}>
                  {line.sampleRef}
                </span>
              )}
            </p>
          )}
          {fabricBoxes(line, i, cell)}
          {sampleWhyBox(line, i, cell)}
          {line.itemId && <div className="mt-1.5">{descriptionBox(line, i, cell)}</div>}
        </td>
        <td className={COL.style}>{styleBox(line, i, cell)}</td>
        <td className={COL.qty}>{qtyBox(line, i, cell)}</td>
        <td className={COL.rate}>{rateBox(line, i, cell)}</td>
        {poType === 'ITEM_LEVEL' && (
          <>
            <td className={COL.discount}>{discountBox(line, i, cell)}</td>
            <td className={COL.net}>
              <div className="text-muted-foreground flex h-9 items-center justify-end whitespace-nowrap text-xs tabular-nums">{money.netPrice > 0 ? inr(money.netPrice) : '—'}</div>
            </td>
          </>
        )}
        <td className={COL.amount}>
          <div className="flex h-9 items-center justify-end whitespace-nowrap font-medium tabular-nums">{inr(totals.lineAmounts[i] ?? 0)}</div>
          {money.netPrice > 0 && poType !== 'ITEM_LEVEL' && <p className="text-muted-foreground text-right text-xs tabular-nums leading-tight">{inr(money.netPrice)} each</p>}
        </td>
        <td className={COL.tax}>{taxBox(line, i, cell)}</td>
        <td className={COL.remove}>
          <div className="flex h-9 items-center justify-end gap-0.5">
            <button
              type="button"
              className="btn-ghost text-muted-foreground hover:text-primary p-1"
              onClick={() => copyLine(i)}
              aria-label={`Copy row ${nos[i] ?? i + 1}`}
              title="Copy this line (Alt+C)"
              aria-keyshortcuts="Alt+C"
              data-grid-copy
            >
              <Copy size={14} />
            </button>
            <button
              type="button"
              onClick={() => removeRow(i)}
              className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
              aria-label={`Remove row ${nos[i] ?? i + 1}`}
              aria-keyshortcuts="Alt+Delete"
              data-grid-remove
            >
              <Trash2 size={14} />
            </button>
          </div>
        </td>
      </tr>
    )
  }

  /**
   * A heading row's lines added up, for its own Quantity and Amount cells.
   * The quantity only when every line is in the same unit — 10 rolls and
   * 40 metres do not add up to anything.
   */
  const groupOf = (line: PoLine) => {
    const at = lines.map((l, j) => (l.groupOf && l.groupOf === line.parentItemId ? j : -1)).filter((j) => j >= 0)
    const unitOf = (l: PoLine) => packOf(l)?.symbol ?? itemById.get(l.itemId)?.uom?.symbol ?? ''
    const units = new Set(at.map((j) => unitOf(lines[j])))
    const qty = at.reduce((s, j) => s + num(lines[j].qty), 0)
    const word = at.length === 1 ? 'line' : 'lines'
    return {
      qty: at.length && units.size === 1 ? `${qty.toLocaleString('en-IN')} ${[...units][0]}`.trim() : '',
      amount: at.reduce((s, j) => s + (totals.lineAmounts[j] ?? 0), 0),
      count: at.length ? `${at.length} ${word}` : 'Pick its colours',
    }
  }

  /**
   * The style cell keeps what was typed and links it when it can.
   *
   * `styleNo` is always whatever is in the box. `styleId` is set only on an
   * exact match against a style's code, and cleared the moment the text stops
   * matching — a stale link to the style the text used to be would quietly
   * reconcile this material against the wrong garment.
   */
  /**
   * A fabric line's style (8 Dec 2026, the owner: "style no. at item level, not
   * on every colour"): typed once on its own row, written to every colour of it,
   * as its tax is. Matched against the style master as a single row's is.
   */
  const setGroupStyle = (i: number, raw: string) => {
    const p = lines[i]?.parentItemId
    if (!p) return
    const typed = raw.trim().toLowerCase()
    const match = typed ? styles.find((st) => (st.code ?? '').toLowerCase() === typed) : undefined
    const patch = { styleNo: raw, styleId: match?.id ?? '' }
    setLines((prev) => prev.map((l, k) => (k === i || l.groupOf === p ? { ...l, ...patch } : l)))
  }
  /** The style a fabric line shows: its colours' when they agree; "" (Mixed) when an older order's differ. */
  const groupStyle = (i: number) => {
    const head = lines[i]
    const rows = lines.filter((l) => l.groupOf === head?.parentItemId)
    if (!rows.length) return { value: String(head?.styleNo ?? ''), styleId: head?.styleId ?? '', mixed: false }
    const mixed = new Set(rows.map((l) => String(l.styleNo ?? '').trim())).size > 1
    return { value: mixed ? '' : String(rows[0].styleNo ?? ''), styleId: mixed ? '' : (rows[0].styleId ?? ''), mixed }
  }

  const typeStyleFor = (index: number, raw: string) => {
    const typed = raw.trim().toLowerCase()
    const match = typed ? styles.find((st) => (st.code ?? '').toLowerCase() === typed) : undefined
    setLine(index, { styleNo: raw, styleId: match?.id ?? '' })
  }

  /** Opens the form on one existing address, filled in from it. */
  const startEditAddress = (a: SupplierAddressRow) => {
    setNewAddress({
      label: a.label ?? '',
      address: a.address,
      city: a.city ?? '',
      state: a.state ?? '',
      stateCode: a.stateCode ?? '',
      pincode: a.pincode ?? '',
      gstin: a.gstin ?? '',
      isDefault: a.isDefault,
    })
    setAddressFormFor(a.id)
    setAddressError(null)
  }

  /**
   * Saves the form — a new address, or a correction to one that exists.
   *
   * Either way it goes to the supplier, not onto this order. That is the whole
   * point: an address kept on one order would be typed again on the next, and
   * a correction made here would leave the master still wrong.
   *
   * The list is re-read from the server rather than patched by hand, because
   * marking one as the usual address demotes another and only the server knows
   * which that was.
   */
  const saveAddress = async () => {
    if (!addressFormFor || !supplierId) return
    setSavingAddress(true)
    setAddressError(null)
    const body = {
      label: newAddress.label.trim() || null,
      address: newAddress.address.trim(),
      city: newAddress.city.trim() || null,
      state: newAddress.state.trim() || null,
      stateCode: newAddress.stateCode.trim() || null,
      pincode: newAddress.pincode.trim() || null,
      gstin: newAddress.gstin.trim() || null,
      isDefault: newAddress.isDefault,
    }
    try {
      const saved =
        addressFormFor === 'new'
          ? await api.post<{ data: SupplierAddressRow }>(
              `/masters/suppliers/${supplierId}/addresses`,
              body
            )
          : await api.patch<{ data: SupplierAddressRow }>(
              `/masters/suppliers/${supplierId}/addresses/${addressFormFor}`,
              body
            )

      const list = await api
        .get<{ data: SupplierAddressRow[] }>(`/masters/suppliers/${supplierId}/addresses`)
        .catch(() => ({ data: [saved.data] }))

      setSupplierAddresses(list.data)
      setSupplierAddressId(saved.data.id)
      setAddressFormFor(null)
      setNewAddress(BLANK_ADDRESS)
    } catch (err) {
      setAddressError(
        err instanceof ApiError
          ? err.message
          : 'Could not save the address. It may need someone with rights to change masters.'
      )
    } finally {
      setSavingAddress(false)
    }
  }

  const addRow = () => {
    setLines((prev) => [...prev, blankLine()])
    setError(null)
  }

  /**
   * Drops the lines picked off the indent list onto the order.
   *
   * One row per request, even where two requests are for the same item: two
   * indents asking for the same thread for two different jobs stay two rows,
   * because merging them would throw away the link from one of them — which
   * is the whole reason for taking the line off an indent rather than typing
   * it.
   *
   * The rate starts at the item master's, in the pack the row is in, as it
   * does for a typed line (the owner, 10 Dec 2026).
   *
   * Blank rows already on the form are cleared out first: a new order opens
   * with one empty row, and keeping it would leave a row with no item on an
   * order somebody is about to save.
   */
  const addFromIndent = (picks: IndentPick[]) => {
    setLines((prev) => {
      const kept = prev.filter((l) => l.itemId || l.parentItemId)
      const fresh = picks.map(({ row, qty }) => {
        const cat = categories.find((c) => c.id === itemById.get(row.item.id)?.categoryId)
        // The indent is in the item's own unit; bought in its usual pack, it is
        // ordered in whole packs — 30 pcs in boxes of 20 is 2 boxes.
        const pack = itemById.get(row.item.id)?.buyUnits?.find((u) => u.isDefault)
        return {
          ...blankLine(),
          itemId: row.item.id,
          codeText: row.item.code,
          ...(cat
            ? cat.parentId
              ? { categoryId: cat.parentId, subcategoryId: cat.id }
              : { categoryId: cat.id, subcategoryId: '' }
            : {}),
          qty: String(pack ? packsFor(qty, Number(pack.factor), pack.uom.decimalPlaces ?? 0) : qty),
          uomId: pack?.uom.id ?? null,
          unitRate: masterRateOf(itemById.get(row.item.id), pack?.uom.id ?? null),
          gstRate: row.item.taxRate ? String(Number(row.item.taxRate.rate)) : '',
          // The garment the material is for, as the requisition gave it.
          ...(row.styleNo
            ? {
                styleNo: row.styleNo,
                styleId: styles.find((st) => (st.code ?? '').toLowerCase() === row.styleNo!.toLowerCase())?.id ?? '',
              }
            : {}),
          mrLineId: row.mrLineId,
          mrNumber: row.mrNumber,
        }
      })
      return withGroups([...kept, ...fresh])
    })
    // The reference says which orders and indents this buys for — filled in
    // while the box is empty or still says what it was given, never over
    // something typed.
    const taken = [...indentRows.filter((r) => !picks.some((p) => p.row.mrLineId === r.mrLineId)), ...picks.map((p) => p.row)]
    setIndentRows(taken)
    if (!reference.trim() || reference === autoReference) {
      const text = indentReference(taken)
      setReference(text)
      setAutoReference(text)
    }
    setIndentOpen(false)
    setError(null)
  }

  /**
   * Drops the lines picked off the sample needs onto the order.
   *
   * The same as the indent's: blank rows go, one row per sample line — two
   * samples needing the same rib are two rows, each counting for its own
   * sample — and the rate starts at the item master's.
   *
   * The goods can only be received into a sample store, so unless the order
   * is already going to one it is pointed at the first. Delivered straight to
   * a customer makes no sense for a sample's cloth either, so that goes back
   * to our own store too.
   */
  const addFromSample = (picks: SamplePick[], stores: SampleStore[]) => {
    setLines((prev) => withGroups([...prev.filter((l) => l.itemId || l.parentItemId), ...picks.map((p) => lineFromNeed(p.need, p.qty, p.reason))]))
    // Pointed at the sample store only while nothing else on the order decides
    // where it goes: an order already carrying other goods keeps its delivery,
    // and the sample lines are booked into the sample store when they arrive.
    const others = lines.some((l) => l.itemId && !l.sampleMaterialId)
    let note: string | null = null
    if (stores.length && (deliverTo === 'CUSTOMER' || !stores.some((s) => s.id === warehouseId))) {
      if (!others || (deliverTo !== 'CUSTOMER' && !warehouseId)) {
        setDeliverTo('ORGANIZATION')
        setWarehouseId(stores[0].id)
      } else
        note =
          deliverTo === 'CUSTOMER'
            ? 'This order goes straight to a customer, and a sample’s material cannot: deliver it to our own store, or raise the sample lines on an order of their own.'
            : `This order is delivered to ${warehouses.find((w) => w.id === warehouseId)?.name ?? 'another store'}. The sample lines are booked into ${stores[0].name} when they arrive.`
    }
    // The reference names the samples — filled while the box is empty or
    // still says what it was given, never over something typed.
    const taken = [
      ...sampleTaken.filter((t) => !picks.some((p) => p.need.sampleMaterialId === t.sampleMaterialId)),
      ...picks.map((p) => ({ sampleMaterialId: p.need.sampleMaterialId, requestNumber: p.need.requestNumber })),
    ]
    setSampleTaken(taken)
    if (!reference.trim() || reference === autoReference) {
      const text = sampleReference(taken)
      setReference(text)
      setAutoReference(text)
    }
    setSampleNeedsOpen(false)
    setError(note)
  }

  /**
   * Removing the last row leaves a blank one behind rather than an empty
   * table: there is nowhere to start typing otherwise, and "add a row" would
   * be a second thing to discover before any work could be done.
   */
  const removeRow = (index: number) => {
    // A fabric line goes with all its colours: never one with goods received,
    // and not one with quantities or indents behind it without asking.
    const row = lines[index]
    if (row?.parentItemId && !row.itemId) {
      const rows = lines.filter((l) => l.groupOf === row.parentItemId)
      if (rows.some((l) => num(l.receivedQty) > 0)) {
        setError('This line has goods received against it and cannot be removed.')
        return
      }
      if (rows.some((l) => num(l.qty) > 0 || l.mrLineId) && !window.confirm(`Remove this line and its ${rows.length} colour row${rows.length === 1 ? '' : 's'}?`)) return
    }
    setLines((prev) => {
      const gone = prev[index]?.parentItemId && !prev[index]?.itemId ? prev[index].parentItemId : undefined
      const left = prev.filter((l, i) => i !== index && (!gone || l.groupOf !== gone))
      return left.length ? left : [blankLine()]
    })
  }

  /**
   * Puts a copy of one row directly under it — everything typed on it, but
   * none of what ties it to a saved line, an indent, an enquiry or a sample,
   * so the copy is never counted against the request the original fulfils.
   */
  const copyLine = (index: number) =>
    setLines((prev) => {
      const src = prev[index]
      if (!src) return prev
      // A plain row's copy keeps its item and rate: the same item may go on
      // two rows (owner, 11 Dec 2026). A row of a fabric made in colours is
      // copied without its item — its colours are rows of their own — and the
      // fabric picked again on it is a second line of it (21 Dec 2026); a rate
      // the item master filled in is that item's, so the next item brings its own.
      const grouped = Boolean(src.parentItemId || src.groupOf)
      const copy: PoLine = {
        ...src,
        ...(grouped
          ? { itemId: '', codeText: '', item: undefined, ...(rateIsUntouched(src) ? { unitRate: '' } : {}) }
          : {}),
        id: undefined,
        amount: undefined,
        parentItemId: undefined,
        picked: undefined,
        groupOf: undefined,
        mrLineId: null,
        mrNumber: null,
        mrLine: null,
        enquiryLineId: null,
        // A copy never counts against the sample, and is not received into its store.
        ...SAMPLE_UNLINKED,
        receivedQty: undefined,
        pendingQty: undefined,
        shortClosed: undefined,
        shortCloseReason: undefined,
        shortClosedAt: undefined,
        shortClosedBy: undefined,
      }
      // A fabric line's copy goes under its last colour, so the colours stay with their line.
      let at = index
      if (src.parentItemId && !src.itemId) prev.forEach((x, k) => k > at && x.groupOf === src.parentItemId && (at = k))
      return [...prev.slice(0, at + 1), copy, ...prev.slice(at + 1)]
    })

  // poDate is sent only when set, so a new order without one takes today's
  // date from the API. deliveryDate (25 Nov 2026: asked for again) is sent
  // as typed, or null to clear it.
  /**
   * Sends files to storage, then tells the API they landed.
   *
   * The bytes go straight from this browser to the bucket on a one-use link
   * the API signs — they never pass through our server. One file at a time on
   * purpose: a mill connection that drops halfway should cost one file, and
   * the message should name it.
   */
  /** The three steps for one file against one order. */
  const uploadOne = async (file: File, orderId: string): Promise<Attachment> => {
    const signed = await api.post<{
      success: boolean
      data: { uploadUrl: string; storagePath: string }
    }>(`/purchase/orders/${orderId}/attachments/upload-url`, {
      fileName: file.name,
      sizeBytes: file.size,
    })

    // The token is in the URL's query string, which is the whole
    // authorisation. No header, and deliberately not our own API token.
    const put = await fetch(signed.data.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
    if (!put.ok) {
      throw new Error(`${file.name} could not be sent. Check your connection and try again.`)
    }

    const saved = await api.post<{ success: boolean; data: Attachment }>(
      `/purchase/orders/${orderId}/attachments`,
      { fileName: file.name, storagePath: signed.data.storagePath }
    )
    return saved.data
  }

  /**
   * What the file box does.
   *
   * On an order that exists the file goes up straight away. On one being
   * written it is held instead, because a file needs something to belong to
   * and the order has no number yet — see `save`, which sends them the moment
   * it does.
   */
  const chooseFiles = (fileList: FileList | null) => {
    if (!fileList?.length) return
    const chosen = Array.from(fileList)

    const room = MAX_FILES - attachments.length - pendingFiles.length - carriedFiles.length
    if (chosen.length > room) {
      setError(
        room === 0
          ? `This order already has ${MAX_FILES} files. Remove one before adding another.`
          : `Only ${room} more file${room === 1 ? '' : 's'} can be attached to this order.`
      )
      return
    }

    const tooBig = chosen.find((f) => f.size > MAX_FILE_MB * 1024 * 1024)
    if (tooBig) {
      setError(
        `${tooBig.name} is ${(tooBig.size / 1024 / 1024).toFixed(1)}MB. The limit is ${MAX_FILE_MB}MB.`
      )
      return
    }

    setError(null)
    if (record?.id) void uploadFiles(fileList)
    else setPendingFiles((prev) => [...prev, ...chosen])
  }

  const uploadFiles = async (fileList: FileList | null) => {
    if (!fileList?.length || !record?.id) return

    const chosen = Array.from(fileList)
    const room = MAX_FILES - attachments.length
    if (chosen.length > room) {
      setError(
        room === 0
          ? `This order already has ${MAX_FILES} files. Remove one before adding another.`
          : `Only ${room} more file${room === 1 ? '' : 's'} can be attached to this order.`
      )
      return
    }

    setUploading(true)
    setError(null)

    try {
      for (const file of chosen) {
        if (file.size > MAX_FILE_MB * 1024 * 1024) {
          throw new Error(
            `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)}MB. The limit is ${MAX_FILE_MB}MB.`
          )
        }

        const signed = await api.post<{
          success: boolean
          data: { uploadUrl: string; storagePath: string }
        }>(`/purchase/orders/${record.id}/attachments/upload-url`, {
          fileName: file.name,
          sizeBytes: file.size,
        })

        // Straight to storage. Not through lib/api, because this is not our
        // API and it must not carry our token.
        // The token is in the URL's query string, which is the whole
        // authorisation. No header, and deliberately not our own API token.
        const put = await fetch(signed.data.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        })
        if (!put.ok) {
          throw new Error(`${file.name} could not be sent. Check your connection and try again.`)
        }

        const saved = await api.post<{ success: boolean; data: Attachment }>(
          `/purchase/orders/${record.id}/attachments`,
          { fileName: file.name, storagePath: signed.data.storagePath }
        )
        setAttachments((prev) => [...prev, saved.data])
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Could not attach that file.'
      )
    } finally {
      setUploading(false)
    }
  }

  /** Links are signed on demand and expire, so one is fetched per click. */
  const openFile = async (id: string) => {
    try {
      const res = await api.get<{ success: boolean; data: { url: string } }>(
        `/purchase/attachments/${id}/link`
      )
      window.open(res.data.url, '_blank', 'noopener')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open that file.')
    }
  }

  const removeFile = async (file: Attachment) => {
    if (!confirm(`Remove ${file.fileName}?`)) return
    try {
      await api.delete(`/purchase/attachments/${file.id}`)
      setAttachments((prev) => prev.filter((f) => f.id !== file.id))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove that file.')
    }
  }

  const payload = () => ({
    supplierId,
    poType,
    // Read by the server on a new order only; an order never changes kind.
    isService: serviceMode,
    // The link, not the reference. The server fills `enquiryNo` and
    // `enquiryDate` from the enquiry's own PI row.
    enquiryId: enquiry?.id ?? null,
    enquiryQuoteId: quote?.id ?? null,
    quoteAttachmentIds: isEdit ? undefined : carriedFiles.map((f) => f.id),
    deliveryWarehouseId: deliverTo === 'CUSTOMER' ? null : warehouseId || null,
    deliveryCustomerId: deliverTo === 'CUSTOMER' ? deliveryCustomerId || null : null,
    poDate: poDate || undefined,
    deliveryDate: deliveryDate || null,
    // Which of the supplier's addresses. The server renders the text from the
    // row and keeps it on the order, so the words cannot come from here.
    supplierAddressId: supplierAddressId || null,
    reference: reference.trim() || null,
    kindAttention: kindAttention.trim() || null,
    orderedBy: orderedBy.trim() || null,
    remark: remark.trim() || null,
    // Only an order-level order has one. Sending whatever is in the box on an
    // item-level order would take the discount twice.
    discountAmount: poType === 'ORDER_LEVEL' ? num(discountAmount) : 0,
    // The kind, the figure before GST, and where its GST comes from — an
    // HSN / SAC code, typed by hand, or none.
    charges: totals.chargeRows
      .filter((c) => c.amount > 0)
      .map((c) => ({
        chargeTypeId: c.chargeTypeId,
        amount: num(charges[c.chargeTypeId]),
        amountMode: c.unit === '%' ? 'PERCENT' : 'FIXED',
        sourceChargeId: freshCharges.includes(c.chargeTypeId)
          ? undefined
          : record?.charges?.find((x) => x.chargeTypeId === c.chargeTypeId)?.id,
        fresh: freshCharges.includes(c.chargeTypeId) || undefined,
        taxOverride: taxOverridePayload(chargeOverrides[c.chargeTypeId]),
        gstMode: c.gstMode,
        hsnCodeId: c.gstMode === 'HSN' ? c.hsnCodeId : null,
        gstRate: c.gstRate,
      })),
    // 0 on every new order, and on an old one once its figure has moved onto
    // the "Other Charges" row. Only an old order whose charge master has no
    // such row still sends its figure here, so saving it loses nothing.
    otherCharges: num(legacyOther),
    notes: notes.trim() || null,
    terms: terms.trim() || null,
    brandId: brandId || null,
    outsideBrandId: outsideBrandId || null,
    /*
     * Only rows that have an item, and only the fields the API knows about.
     * The category narrowing and the code box are how a row found its item;
     * they are not part of the order and are dropped here.
     */
    lines: activeLines.map((l) => ({
      itemId: l.itemId,
      description: (l.description as string)?.trim() || null,
      // The line's note, on every colour row of it; none on a plain row.
      lineNote: l.groupOf ? (lines.find((h) => h.parentItemId === l.groupOf && !h.itemId)?.lineNote ?? '').trim() || null : null,
      styleNo: (l.styleNo as string)?.trim() || null,
      styleId: (l.styleId as string) || null,
      mrLineId: l.mrLineId || null,
      enquiryLineId: l.enquiryLineId || null,
      // Both, on every line, every time: the server rebuilds the lines from
      // this, and a link left off is a link lost. The reason only with a link.
      sampleMaterialId: l.sampleMaterialId || null,
      sampleOverReason: l.sampleMaterialId ? (l.sampleOverReason ?? '').trim() || null : null,
      qty: num(l.qty),
      // The pack the quantity and rate are in; the server knows its size.
      uomId: l.uomId || null,
      unitRate: num(l.unitRate),
      // A percentage whichever unit it was typed in — see `lineDiscountOf`.
      // Sent unrounded: the column keeps six decimals, so ₹100 off a line of
      // ₹333.33 is stored as the percentage that gives back exactly ₹100.
      discount: lineDiscountOf(l),
      gstRate: num(l.gstRate),
    })),
  })

  /**
   * `mode` decides what happens after the order is written.
   *
   * Saving a draft stops there. Saving the order marks it sent, which is a
   * second call on purpose — the order exists either way, so if marking it
   * sent fails the work is not lost, it is a draft waiting to be sent.
   */
  const save = async (mode: 'draft' | 'send' | 'print') => {
    setSaving(mode)
    setError(null)

    try {
      let id = record?.id
      // His PI scan is copied by the server; whatever did not make it comes back named.
      let carryFailed: Array<{ name: string; why: string }> = []
      if (isEdit && record) {
        await api.patch(`/purchase/orders/${record.id}`, payload())
      } else {
        const res = await api.post<{
          success: boolean
          data: { id: string }
          fileFailures?: Array<{ name: string; why: string }>
        }>('/purchase/orders', payload())
        id = res.data.id
        setCarriedFiles([])
        carryFailed = res.fileFailures ?? []
      }

      // Files chosen before the order existed. It has a number now, so they
      // have something to belong to.
      //
      // A failure here does not fail the save — the order is already written
      // and throwing it away over an attachment would be the worse outcome.
      // The names of whatever did not make it are reported instead, and they
      // can be added by reopening the order.
      if ((pendingFiles.length || carryFailed.length) && id) {
        // The reason is kept, not just the name. Naming a file that failed
        // without saying why leaves the person at the desk — and whoever they
        // ring about it — with nowhere at all to go.
        const failed: Array<{ name: string; why: string }> = [...carryFailed]
        for (const file of pendingFiles) {
          try {
            await uploadOne(file, id)
          } catch (err) {
            failed.push({
              name: file.name,
              why:
                err instanceof ApiError
                  ? err.message
                  : err instanceof Error
                    ? err.message
                    : 'no reason given',
            })
          }
        }
        setPendingFiles([])

        if (failed.length) {
          onSaved()
          setError(
            `The order was saved, but ${failed.length === 1 ? 'this file' : 'these files'} did not attach — ` +
              failed.map((f) => `${f.name}: ${f.why}`).join(' · ') +
              '. Reopen the order to try again.'
          )
          setSaving(null)
          return
        }
      }

      // Only a draft needs sending. An order that is already with the supplier
      // stays sent when it is corrected, and asking the server to send it a
      // second time fails — which would then tell the buyer, wrongly, that
      // their order is waiting as a draft.
      const alreadySent = isEdit && record?.status !== 'DRAFT'

      if (mode !== 'draft' && id && !alreadySent) {
        try {
          await api.patch(`/purchase/orders/${id}/send`, {})
        } catch (err) {
          onSaved()
          setError(
            err instanceof ApiError
              ? `The order was saved, but marking it sent failed: ${err.message} It is waiting as a draft.`
              : 'The order was saved as a draft, but marking it sent failed.'
          )
          setSaving(null)
          return
        }
      }

      /*
       * Printing opens the sheet in a second tab rather than printing from
       * here. The print page is a route of its own that fetches the saved
       * order, so it can only show what was actually written — printing from
       * the form's own state could put a sheet in the supplier's hands that
       * does not match the order on the system.
       *
       * Opened before the form closes, while this click is still the reason
       * anything is happening: a popup blocker refuses a window that no
       * longer traces back to a user action.
       */
      if (mode === 'print' && id) {
        window.open(`/print/purchase-order/${id}`, '_blank', 'noopener')
      }

      onSaved()
      onClose()
    } catch (err) {
      // Another order took part of a sample's need since its line was picked:
      // what is still needed is no longer known here, so every sample row
      // offers its reason box again for the buyer to say why.
      if (err instanceof ApiError && err.code === 'SAMPLE_OVER_ORDER')
        setLines((prev) => prev.map((l) => (l.sampleMaterialId ? { ...l, sampleOpen: null } : l)))
      setError(apiErrorMessage(err, 'Could not save. Is the API running?'))
    } finally {
      setSaving(null)
    }
  }

  // Sent and still-to-send together: the limit is five files on the order,
  // not five of each.
  const fileCount = attachments.length + pendingFiles.length + carriedFiles.length

  /** A delivery date before the order's own date — the server refuses it. */
  const deliveryEarly = Boolean(deliveryDate && poDate && deliveryDate < poDate)
  const incomplete = !supplierId || activeLines.length === 0 || unfinished.length > 0 || emptyLines.length > 0 || deliveryEarly
  const busy = saving !== null
  const orgAddress = [company?.address, company?.city, company?.pincode].filter(Boolean).join(', ')
  // Where the goods are actually going: the chosen warehouse, or our own
  // address when none is picked.
  const destination = warehouses.find((w) => w.id === warehouseId) ?? null

  /**
   * The order as GET /purchase/orders/:id/print would return it once saved,
   * built from the form as it stands, for the preview before saving (5 Dec
   * 2026). That endpoint is the spec, field for field.
   *
   * Every figure is the form's own, from priceDocument() — the sum the server
   * saves with — so nothing is worked out twice. What the server fills in on
   * save is filled in the way it does it: the HSN from the item master, the
   * supplier's billing address (the one picked, else the default, else the
   * master's own fields), each line's quantity in the item's own unit with its
   * pack beside it, the PI number off the quote, the delivery customer's
   * shipping address, no GST on the lines of an unregistered supplier, and the
   * tax rows the way poTaxMode reads the saved amounts. Only rows with an item
   * go in, as in `payload`. A new order has no number until it is written.
   *
   * On an edit, a supplier, item, store, customer or brand no longer in the
   * active lists this form loads falls back to what the saved order carries.
   */
  const buildPreview = (header: PrintHeader): PurchaseOrderPrint => {
    const r = totals.result
    const round2 = (n: number) => Math.round(n * 100) / 100

    const s: Partial<Option> =
      supplier ?? (record?.supplierId === supplierId ? (record?.supplier as Partial<Option> | undefined) : undefined) ?? {}
    const billedAt = chosenAddress ?? supplierAddresses[0]
    const supplierAddressText =
      (billedAt
        ? addressLine(billedAt)
        : [s.address, s.city, s.state, s.pincode]
            .map((p) => p?.trim())
            .filter(Boolean)
            .join(', ')) || null

    const unregistered = !s.gstin
    const sheetTaxMode: PurchaseOrderPrint['taxMode'] =
      r.igst > 0
        ? 'IGST'
        : r.cgst > 0
          ? 'CGST_SGST'
          : !s.gstin
            ? 'NONE'
            : !placeOfSupply || (s.stateCode || s.gstin.slice(0, 2)) === placeOfSupply
              ? 'CGST_SGST'
              : 'IGST'

    const sheetLines = lines.flatMap((l, i): PurchaseOrderPrint['order']['lines'] => {
      if (!l.itemId) return []
      const it = itemById.get(l.itemId)
      const saved = record?.lines?.find((x) => x.itemId === l.itemId) as
        | (PoLine & { uom?: { symbol: string } | null })
        | undefined
      const filed = categories.find((c) => c.id === (it?.categoryId ?? it?.category?.id))
      const parent = filed?.parentId ? categories.find((c) => c.id === filed.parentId) : null
      const listed = it?.category as { name: string; parent?: { name: string } | null } | null | undefined
      const category = filed
        ? { name: filed.name, parent: parent ? { name: parent.name } : null }
        : listed
          ? { name: listed.name, parent: listed.parent ? { name: listed.parent.name } : null }
          : (saved?.item?.category ?? null)
      const pack =
        packOf(l) ??
        (!it && l.uomId && saved?.uomId === l.uomId && saved.uom
          ? { symbol: saved.uom.symbol, factor: Number(saved.uomFactor) || 1 }
          : null)
      const factor = pack?.factor ?? 1
      const style = l.styleId
        ? (styles.find((x) => x.id === l.styleId) ?? record?.lines?.find((x) => x.style?.id === l.styleId)?.style ?? null)
        : null
      return [
        {
          id: `preview-${i}`,
          description: (l.description as string)?.trim() || null,
          styleNo: (l.styleNo as string)?.trim() || null,
          style: style ? { code: style.code ?? '', name: style.name } : null,
          hsnCode: (it ? it.hsnCode : saved?.item?.hsnCode) ?? null,
          qty: String(Math.round(num(l.qty) * factor * 1000) / 1000),
          uomFactor: factor,
          uom: pack ? { symbol: pack.symbol } : null,
          unitRate: String(num(l.unitRate)),
          discount: String(lineDiscountOf(l)),
          gstRate: String(unregistered ? 0 : num(l.gstRate)),
          amount: String(totals.lineAmounts[i] ?? 0),
          // Grouped under its fabric as on the printed order (8 Dec 2026).
          lineNote: l.groupOf ? (lines.find((h) => h.parentItemId === l.groupOf && !h.itemId)?.lineNote ?? '').trim() || null : null,
          item: {
            code: it?.code ?? saved?.item?.code ?? '',
            name: it?.name ?? saved?.item?.name ?? '',
            parentItemId: l.groupOf ? pidOf(l.groupOf) : null,
            parentItem: l.groupOf
              ? (() => {
                  const p = parentItems.find((x) => x.id === pidOf(l.groupOf))
                  return p ? { code: p.code ?? '', name: p.name } : (saved?.item?.parentItem ?? null)
                })()
              : null,
            designNo: it ? it.designNo : saved?.item?.designNo,
            color: it ? it.color : saved?.item?.color,
            size: it ? (it as { size?: string | null }).size : saved?.item?.size,
            uom: it?.uom ?? saved?.item?.uom ?? null,
            category,
          },
        },
      ]
    })

    const store =
      deliverTo === 'CUSTOMER' || !warehouseId
        ? null
        : (destination ?? (record?.deliveryWarehouseId === warehouseId ? record?.deliveryWarehouse : null) ?? null)
    const customer =
      deliveryCustomer ??
      (deliverTo === 'CUSTOMER' && deliveryCustomerId && record?.deliveryCustomerId === deliveryCustomerId
        ? (record?.deliveryCustomer as Partial<Option> | null | undefined)
        : null) ??
      null
    const customerAt = deliveryCustomer
      ? customerAddress
      : customer
        ? ((record as { deliveryAddress?: string | null } | null | undefined)?.deliveryAddress ?? null)
        : null
    const brand = brandId
      ? (brands.find((b) => b.id === brandId) ?? (record?.brand?.id === brandId ? record?.brand : null) ?? null)
      : null
    const outside = outsideBrandId
      ? (outsideBrands.find((b) => b.id === outsideBrandId) ??
        (record?.outsideBrand?.id === outsideBrandId ? record?.outsideBrand : null) ??
        null)
      : null

    return {
      company: header.company,
      template: header.template,
      order: {
        poNumber: record?.poNumber ?? PREVIEW_NUMBER,
        poDate: poDate || record?.poDate || new Date().toISOString(),
        deliveryDate: deliveryDate || null,
        poType,
        // An order never changes kind; a new one is what this form is raising.
        isService: record ? Boolean(record.isService) : serviceMode,
        // From the supplier's PI on the quote, never typed; an edit keeps its own.
        enquiryNo: record ? record.enquiryNo : (quote?.piNumber ?? null),
        enquiryDate: record ? record.enquiryDate : (quote?.piDate ?? null),
        reference: reference.trim() || null,
        supplierAddress: supplierAddressText,
        kindAttention: kindAttention.trim() || null,
        notes: notes.trim() || null,
        terms: terms.trim() || null,
        subtotal: String(round2(r.gross - r.lineDiscount)),
        discountAmount: String(r.orderDiscount),
        taxableAmount: String(r.goodsTaxable),
        cgst: String(r.cgst),
        sgst: String(r.sgst),
        igst: String(r.igst),
        roundOff: String(r.roundOff),
        otherCharges: String(r.untaxedExtra),
        // The charges `payload` sends, priced as the form priced them.
        charges: totals.chargeRows
          .filter((c) => c.amount > 0)
          .map((c) => ({
            taxSnapshot: c.priced?.taxSnapshot,
            amount: String(c.amount),
            gstRate: String(c.gstRate),
            chargeType: { name: chargeTypes.find((t) => t.id === c.chargeTypeId)?.name ?? c.name },
          })),
        totalAmount: String(r.total),
        supplier: {
          name: s.name ?? '',
          code: s.code ?? null,
          gstin: s.gstin ?? null,
          stateCode: s.stateCode ?? null,
          address: s.address ?? null,
          city: s.city ?? null,
          state: s.state ?? null,
          pincode: s.pincode ?? null,
          phone: s.phone ?? null,
          email: s.email ?? null,
          paymentTerms: s.paymentTerms ?? null,
          creditDays: s.creditDays ?? null,
        } as unknown as PurchaseOrderPrint['order']['supplier'],
        deliveryWarehouse: store ? { name: store.name, address: store.address ?? null } : null,
        deliveryCustomer: customer
          ? { name: customer.name ?? '', code: customer.code ?? '', gstin: customer.gstin ?? null }
          : null,
        deliveryAddress: customerAt,
        brand: brand ? { name: brand.name } : null,
        outsideBrand: outside ? { name: outside.name } : null,
        createdBy: record?.createdBy ?? null,
        lines: sheetLines,
      },
      totalInWords: amountInWords(r.total),
      taxMode: sheetTaxMode,
      taxByRate: r.byRate,
    }
  }

  /**
   * Rendered into `document.body` rather than where it sits in the page.
   *
   * `position: fixed` is only as good as its ancestors: a transform, a filter,
   * a backdrop-filter or a `contain` anywhere above it silently turns that
   * element into the containing block, and `inset-0` then means the corners of
   * *that* box rather than the corners of the screen. This form lives inside
   * the dashboard shell — sidebar, top bar, a padded main, an animated
   * wrapper — and any one of those acquiring such a property later would put a
   * band of undimmed page above the modal again, for a reason nobody would
   * think to look for.
   *
   * From the body there is nothing above it to get in the way.
   */
  /*
   * The buttons stay pressable while the order is incomplete. Pressed then,
   * nothing is sent: the bar says what is missing and the first missing box
   * is scrolled to and given the cursor — a greyed button that says nothing
   * leaves the clerk hunting (6 Nov 2026). Disabled only while saving, which
   * is also what stops a second press sending the order twice.
   */
  const revealMissing = () => {
    setShowMissing(true)
    const shown = (selector: string) =>
      [...(dialogRef.current?.querySelectorAll<HTMLElement>(selector) ?? [])].find(
        (el) => el.offsetParent !== null
      )
    const first = unfinished[0]
    const at = first ? lines.indexOf(first.line) + 1 : 1
    const target = !supplierId
      ? shown('#po-supplier')
      : deliveryEarly
        ? shown('#po-delivery')
        : emptyLines.length
          ? shown('[data-grid-row] [role="group"] button')
        : activeLines.length === 0
          ? shown('[aria-label="Row 1 item"]')
          : first
            ? shown(
                first.noQty || first.badQty
                  ? `[aria-label="${rowLabel(at - 1)} quantity"]`
                  : first.noRate
                    ? `[aria-label="${rowLabel(at - 1)} rate"]`
                    : `[aria-label="${rowLabel(at - 1)}: why more than the sample needs"]`
              )
            : undefined
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    target?.focus({ preventScroll: true })
  }
  // The same checks as ever; passed, the order is shown as it will print and
  // only Confirm & Save there saves it (5 Dec 2026).
  const attempt = (mode: 'draft' | 'send' | 'print') => {
    if (incomplete) revealMissing()
    else preview.open(mode)
  }

  /**
   * What Confirm & Save does besides saving, as `save` does it: a draft or a
   * new order is marked sent by "Confirm order" and by "Save and print"; one
   * already with the supplier stays sent. Printing opens the saved sheet.
   */
  const previewNote = (mode: 'draft' | 'send' | 'print' | undefined) => {
    const alreadySent = isEdit && record?.status !== 'DRAFT'
    const what = isEdit && record ? record.poNumber : 'the order'
    const numbered = isEdit ? '' : ' Its number is given when it saves.'
    if (mode === 'send' && !alreadySent) return `Saves ${what} and marks it sent to the supplier.${numbered}`
    if (mode === 'print')
      return alreadySent
        ? `Saves ${what} and opens it for printing.`
        : `Saves ${what}, marks it sent to the supplier and opens it for printing.${numbered}`
    return undefined
  }

  /*
   * One bar of buttons, at the foot only.
   *
   * A draft (or new) order: Save as draft (Ctrl+S) · Save and print ·
   * Confirm order, which saves and sends it. An order already sent can still
   * be changed until goods or a bill arrive, and stays sent — the server has
   * no way back to draft — so there it is Save and print · Save changes,
   * with Ctrl+S on Save changes.
   */
  const isSent = Boolean(isEdit && record?.status && record.status !== 'DRAFT')
  const primarySave = isSent ? (
    <button
      type="button"
      onClick={() => attempt('draft')}
      className="btn-primary"
      disabled={busy}
      data-hotkey="save"
      aria-keyshortcuts="Control+S Meta+S"
      title="Save changes (Ctrl+S)"
    >
      {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <SaveIcon size={15} />}
      Save changes
    </button>
  ) : (
    <button type="button" onClick={() => attempt('send')} className="btn-primary" disabled={busy}>
      {saving === 'send' ? <Loader2 size={15} className="animate-spin" /> : <SaveIcon size={15} />}
      Confirm order
    </button>
  )

  const saveActions = (
    <>
      {!isSent && (
        <button
          type="button"
          onClick={() => attempt('draft')}
          className="btn-secondary"
          disabled={busy}
          data-hotkey="save"
          aria-keyshortcuts="Control+S Meta+S"
          title="Save as draft (Ctrl+S)"
        >
          {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <SaveIcon size={15} />}
          {/* Short on a phone, so the choices share one row. */}
          <span className="sm:hidden">Draft</span>
          <span className="hidden sm:inline">Save as draft</span>
        </button>
      )}
      <button type="button" onClick={() => attempt('print')} className="btn-secondary" disabled={busy} title="Save and print">
        {saving === 'print' ? <Loader2 size={15} className="animate-spin" /> : <Printer size={15} />}
        <span className="sm:hidden">Print</span>
        <span className="hidden sm:inline">Save and print</span>
      </button>
      {primarySave}
    </>
  )

  return createPortal(
    <>
      {/* The overlay stops where the sidebar ends, so the menu is neither dimmed nor covered and
          the app can still be navigated with the form open. Stopping short of it beats raising the
          sidebar above the overlay: on a narrower screen a sidebar sitting on top would clip the
          left edge of a centred form. On a phone the sidebar already takes most of the width, so
          there the overlay covers everything as before. */}
      <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
        {/* `h-full`, not `max-h-full` and not a vh figure.

          A cap only says how tall the card may not be. This form's content
          came out a little shorter than the screen, so the card hugged it and
          the leftover was split above and below as centring slack — about
          27px of dimmed page over the top, which is what kept coming back
          however the cap was tuned.

          Filling the height instead makes the margin the padding and nothing
          else, top and bottom, by construction rather than by arithmetic:
          8px on a phone, 12px on a desktop. The body scrolls inside, which it
          did already. */}
        <div
          ref={dialogRef}
          className="glass-card po-form purchase-sheet flex h-full max-h-full w-full flex-col overflow-hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="po-dialog-title"
        >
          {/* Header — stays put while the body scrolls, so it is always clear what is being filled in */}
          <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
                <ShoppingCart size={19} className="text-primary" />
              </div>
              <div>
                <h2
                  id="po-dialog-title"
                  className="text-foreground truncate text-xl font-semibold tracking-tight"
                >
                  {serviceMode ? 'Service Purchase Order' : 'Purchase Order'}
                  {isEdit && record?.status && PO_STATUS[record.status] && (
                    <span className={`${PO_STATUS[record.status].cls} ml-2 align-middle text-xs font-medium`}>
                      {PO_STATUS[record.status].label}
                    </span>
                  )}
                </h2>
                {/* The number moves down here rather than into the heading. The
                  heading says what the form is; the line under it says which
                  one and what may be done to it. */}
                <p className="text-muted-foreground mt-0.5 text-[13px]">
                  {isEdit
                    ? `${record?.poNumber} — can be changed until goods are received or billed`
                    : serviceMode
                      ? 'Labour, job charges, repairs — billed when the work is done'
                      : 'New order to a supplier'}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button onClick={onClose} className="btn-ghost p-2" aria-label="Close">
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Body — the only thing that scrolls */}
          <div className="sheet-body flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {error && (
              <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
                <p className="text-sm text-red-400">{error}</p>
              </div>
            )}

            {/* 1 — What the order is and who it is to.

              Six fields, two rows of three, in the order the mill reads them:
              where it is going and which order this is, then who it is from
              and what to quote back. The supplier sits in here rather than in
              a box of its own — it is one dropdown, and a box to itself left a
              column of empty space beside it. */}
            {/* Where this order came from, when it came from an enquiry.

              Read-only on purpose. The PI number is what the printed order
              quotes back to the supplier, and it is taken off the recorded
              enquiry by the server rather than from anything typed here —
              so a price on an order always has a document behind it.

              The lapsed warning is a warning and not a block. The validity
              is the supplier's own statement about how long he will hold
              the rate, not a rule of ours, and he usually honours it anyway;
              refusing the order would mean retyping the whole thing by hand
              to place something he has already agreed to. */}
            {enquiry && quote && (
              <div className="border-border/70 bg-secondary/30 flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-lg border px-3 py-2">
                <span className="text-muted-foreground text-[11px]">
                  Raised from{' '}
                  <span className="text-foreground font-mono">{enquiry.enquiryNumber}</span>
                  {/* Which of them won, said out loud. An enquiry that went to
                    three suppliers gives three different prices, and an order
                    that named only the enquiry would not say whose it is on. */}
                  {enquiry.supplierCount > 1 && (
                    <>
                      {' · '}
                      <span className="text-foreground">{quote.supplier.name}</span>
                      {' of ' + enquiry.supplierCount}
                    </>
                  )}
                </span>
                {quote.piNumber && (
                  <span className="text-muted-foreground text-[11px]">
                    against PI <span className="text-foreground font-mono">{quote.piNumber}</span>
                    {quote.piDate && ' dated ' + new Date(quote.piDate).toLocaleDateString('en-IN')}
                  </span>
                )}
                {quote.piValidUntil &&
                  (new Date(quote.piValidUntil).getTime() < Date.now() ? (
                    <span className="text-[11px] font-medium text-amber-400">
                      his price lapsed on {new Date(quote.piValidUntil).toLocaleDateString('en-IN')}{' '}
                      — worth confirming before you send this
                    </span>
                  ) : (
                    <span className="text-muted-foreground text-[11px]">
                      price held to {new Date(quote.piValidUntil).toLocaleDateString('en-IN')}
                    </span>
                  ))}
                {/* Ordering the one that is not cheapest is a decision, not a
                  mistake — lead time and quality are not on that comparison —
                  but it should be a decision taken knowingly. */}
                {enquiry.best && enquiry.best.quoteId !== quote.id && (
                  <span className="text-[11px] font-medium text-amber-400">
                    {enquiry.best.supplierName} quoted less
                  </span>
                )}
              </div>
            )}
            <Section icon={FileText} title={serviceMode ? "Service Order Details" : "Purchase Order Details"}>
              {/* Supplier and dates first — what an order is decided by — then
                where it goes and how it is referred to. DOM order is the
                order on screen, so Tab follows what the eye reads. */}
              <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-[1.35fr_1fr_1fr_1fr]">
                <div>
                  <label className="form-label" htmlFor="po-supplier">
                    Supplier Name<span className="ml-0.5 text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <User
                      size={14}
                      className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                    />
                    <SmartSelect
                      id="po-supplier"
                      ref={firstFieldRef}
                      className="form-input pl-9"
                      value={supplierId}
                      onChange={(e) => setSupplierId(e.target.value)}
                      aria-describedby={supplierMissing ? 'po-supplier-error' : undefined}
                      onCreate={
                        can('masters', 'create') ? (typed) => setNewSupplier({ name: typed }) : undefined
                      }
                      createNoun="supplier"
                    >
                      <option value="">Choose supplier</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code ? `${s.code} — ${s.name}` : s.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </div>
                  {/* The full supplier form, the same as Masters → Suppliers,
                    over this order. Saved, the supplier joins the list and is
                    picked; nothing on the order is lost or reloaded. */}
                  <MasterFormDialog<Option>
                    open={newSupplier !== null}
                    onClose={() => setNewSupplier(null)}
                    onSaved={() => {}}
                    onCreated={(row) => {
                      setSuppliers((prev) =>
                        [...prev.filter((p) => p.id !== row.id), row].sort((a, b) =>
                          a.name.localeCompare(b.name)
                        )
                      )
                      setSupplierId(row.id)
                    }}
                    resource="suppliers"
                    fields={supplierFormFields}
                    initialValues={newSupplier?.name ? { name: newSupplier.name } : undefined}
                    title="Supplier"
                    columns={4}
                    wide
                    stacked
                  />
                  {/* A prompt, not an alarm. Saving without a supplier only
                    shows what is missing, so this still says which field is
                    holding the order back — but in the same grey a
                    blank box on a form nobody has filled in yet gets
                    everywhere else on this screen. Red is for a mistake
                    already made, and choosing nothing on a form just opened
                    is not one. */}
                  {supplierMissing ? (
                    <p id="po-supplier-error" className="text-muted-foreground mt-1 text-xs">
                      Choose the supplier to save this order
                    </p>
                  ) : null}
                </div>

                <div>
                  <label className="form-label" htmlFor="po-date">
                    PO date
                  </label>
                  {/* No calendar glyph of our own on this one. A date input
                    already draws the browser's picker button at its right end,
                    and that is the one that opens the calendar — ours sat on
                    the left doing nothing, so the field carried two calendars
                    and only one of them worked. */}
                  <input
                    id="po-date"
                    type="date"
                    className="form-input"
                    value={poDate}
                    onChange={(e) => setPoDate(e.target.value)}
                  />
                </div>

                <div>
                  <label className="form-label" htmlFor="po-delivery">
                    Delivery by
                  </label>
                  <input
                    id="po-delivery"
                    type="date"
                    className="form-input"
                    value={deliveryDate}
                    min={poDate || undefined}
                    onChange={(e) => setDeliveryDate(e.target.value)}
                    aria-invalid={deliveryEarly || undefined}
                    aria-describedby={deliveryEarly ? 'po-delivery-error' : undefined}
                  />
                  {deliveryEarly && (
                    <p id="po-delivery-error" className="warn-text mt-1 text-xs">
                      Delivery can&apos;t be before the order date.
                    </p>
                  )}
                </div>

                <div>
                  <label className="form-label" htmlFor="po-brand">
                    In House Brand
                  </label>
                  {/* Optional. A purchase for one of the mill's own brands is
                    tagged to it, for purchase and accounts reference; blank is
                    a common purchase. It does not split stock. */}
                  <SmartSelect
                    id="po-brand"
                    className="form-input"
                    value={brandId}
                    onChange={(e) => setBrandId(e.target.value)}
                  >
                    <option value="">Common — no brand</option>
                    {brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </SmartSelect>
                </div>

                <div>
                  <label className="form-label" htmlFor="po-location">
                    Location
                  </label>
                  {/* The icon is drawn over the control and the control padded to
                    clear it, rather than set beside it in a flex row. Outside
                    the border it would push each control a different distance
                    from its label and break the line the six fields make. */}
                  <div className="relative">
                    <MapPin
                      size={14}
                      className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                    />
                    <SmartSelect
                      id="po-location"
                      className="form-input pl-9"
                      value={warehouseId}
                      onChange={(e) => setWarehouseId(e.target.value)}
                      onCreate={can('masters', 'create') ? (typed) => setNewLocation(typed) : undefined}
                      createNoun="location"
                    >
                      <option value="">Head office</option>
                      {/* A sample store says so: goods bought for a sample
                        go there, and only those. */}
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {isSampleStore(w) ? `${w.name} (sample store)` : w.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </div>
                  {/* A location not in the list (8 Dec 2026, the owner): the Warehouses
                    form over this order; saved, it joins the list and is picked. */}
                  <MasterFormDialog<Option & { isActive?: boolean }>
                    open={newLocation !== null}
                    onClose={() => setNewLocation(null)}
                    onSaved={() => {}}
                    onCreated={(row) => {
                      // One saved switched off is in the master, but not offered for anything new.
                      if (row.isActive === false) return
                      setWarehouses((prev) => [...prev.filter((w) => w.id !== row.id), row].sort((a, b) => a.name.localeCompare(b.name)))
                      setWarehouseId(row.id)
                    }}
                    resource="warehouses"
                    fields={warehouseFormFields}
                    initialValues={newLocation ? { name: newLocation } : undefined}
                    title="Location (warehouse / store)"
                    stacked
                  />
                </div>

                <div>
                  <label className="form-label" htmlFor="po-number">
                    PO No<span className="ml-0.5 text-red-500">*</span>
                  </label>
                  {/* Read-only on purpose. The number comes from the counter in
                    Settings → Company when the order is written, so that two
                    clerks filling this form at the same moment cannot both be
                    handed the same one. What is shown on a new order is a
                    preview of what is next, not a reservation. */}
                  <input
                    id="po-number"
                    className="form-input font-mono"
                    value={isEdit ? (record?.poNumber ?? '') : nextPoNumber}
                    readOnly
                    placeholder="Allocated on save"
                    aria-describedby={isEdit ? undefined : 'po-number-note'}
                  />
                  {!isEdit && (
                    <p id="po-number-note" className="text-muted-foreground mt-1 text-xs">
                      Allocated when you save.
                    </p>
                  )}
                </div>

                <div>
                  <label className="form-label" htmlFor="po-reference">
                    Order ref
                  </label>
                  <div className="relative">
                    <FileText
                      size={14}
                      className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                    />
                    <input
                      id="po-reference"
                      className="form-input pl-9"
                      placeholder="Job number, indent slip, anything to quote back"
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <label className="form-label" htmlFor="po-outside-brand">
                    Outside Brand
                  </label>
                  {/* Optional, under the In House Brand box: the customer's brand
                    the purchase is for (Masters → Outside Brands), a reference
                    only. The order's number never comes from it. An edited
                    order keeps its own even if that brand was switched off. */}
                  <SmartSelect
                    id="po-outside-brand"
                    className="form-input"
                    value={outsideBrandId}
                    onChange={(e) => setOutsideBrandId(e.target.value)}
                    onCreate={can('masters.brands', 'create') ? (typed) => setOutsideForm(typed) : undefined}
                    createNoun="outside brand"
                  >
                    <option value="">None — not for a customer&apos;s brand</option>
                    {record?.outsideBrand && !outsideBrands.some((b) => b.id === record.outsideBrand?.id) && (
                      <option value={record.outsideBrand.id}>{record.outsideBrand.name}</option>
                    )}
                    {outsideBrands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </SmartSelect>
                  {/* "+ Add new": Masters → Outside Brands' own form over this order; saved, picked here. */}
                  {outsideForm !== null && (
                    <MasterQuickDialog<{ id: string; name: string; isActive?: boolean }>
                      resource="brands"
                      fields={outsideBrandFormFields}
                      title="Outside Brand"
                      columns={3}
                      typed={outsideForm}
                      onClose={() => setOutsideForm(null)}
                      onDone={(row) => {
                        setOutsideForm(null)
                        if (row.isActive === false) return
                        setOutsideBrands((list) =>
                          [...list.filter((b) => b.id !== row.id), { id: row.id, name: row.name }].sort((a, b) =>
                            a.name.localeCompare(b.name)
                          )
                        )
                        setOutsideBrandId(row.id)
                      }}
                    />
                  )}
                </div>

                <div>
                  <label className="form-label" htmlFor="po-attention">
                    Kind attention
                  </label>
                  {/* Who at the supplier the order is for, printed in the "To"
                    block. Filled from the supplier's contact person; what is
                    typed here stays on this order and leaves the supplier alone. */}
                  <div className="relative">
                    <User
                      size={14}
                      className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                    />
                    <input
                      id="po-attention"
                      className="form-input pl-9"
                      placeholder="The supplier's contact person"
                      maxLength={100}
                      value={kindAttention}
                      onChange={(e) => setKindAttention(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <label className="form-label" htmlFor="po-remark">
                    Remark
                  </label>
                  <div className="relative">
                    <MessageSquare
                      size={14}
                      className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                    />
                    <input
                      id="po-remark"
                      className="form-input pl-9"
                      placeholder="Internal note, not printed on the order"
                      value={remark}
                      onChange={(e) => setRemark(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <label className="form-label" htmlFor="po-ordered-by">
                    Ordered by
                  </label>
                  {/* Who in the mill asked for the goods (10 Dec 2026). It fills
                    the goods receipt's own "Ordered by" when the goods arrive.
                    On a service order, who asked for the work (11 Dec 2026). */}
                  <div className="relative">
                    <User
                      size={14}
                      className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                    />
                    <input
                      id="po-ordered-by"
                      className="form-input pl-9"
                      placeholder={serviceMode ? 'Who asked for this work' : 'Who asked for these goods'}
                      maxLength={80}
                      value={orderedBy}
                      onChange={(e) => setOrderedBy(e.target.value)}
                    />
                  </div>
                </div>
              </div>
              {/* Which indents this order fills — read off its lines, never typed. */}
              {(() => {
                const mrs = [...new Set(lines.map((l) => l.mrNumber).filter((n): n is string => Boolean(n)))]
                return mrs.length > 0 ? (
                  <p className="text-muted-foreground mt-2 text-xs">
                    Against indent{mrs.length > 1 ? 's' : ''}{' '}
                    <span className="text-foreground font-mono">{mrs.join(', ')}</span>
                  </p>
                ) : null
              })()}

              {/* Who the order is to, filled in from the supplier master.

                Full width under the six fields rather than tucked into the
                Supplier cell: an address is four lines and a dropdown is one,
                so inside the cell it would have stretched that row and left
                Reference and Remark sitting above a column of empty space.

                Not typed into. The master is the one place a supplier's
                address is kept, and a box here that could be edited would be a
                second version of it that nothing keeps in step — Change edits
                the master itself. */}
              {supplier && (
                <div className="border-border bg-secondary/40 mt-4 grid gap-x-8 gap-y-3 rounded-xl border px-4 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">
                        Bill to{chosenAddress?.label ? ` · ${chosenAddress.label}` : ''}
                      </span>
                      {/* The tax split follows the two GSTINs and decides what the
                        supplier may charge, so it is said beside them. */}
                      {supplier.gstin && taxMode && taxMode !== 'NONE' && (
                        <span className="border-primary/25 bg-primary/10 text-primary rounded-full border px-2 py-0.5 text-[10px] font-medium">
                          {taxMode === 'CGST_SGST' ? 'Within the state · CGST + SGST' : 'Other state · IGST'}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setAddressPickerOpen(true)}
                        className="text-primary ml-auto flex shrink-0 items-center gap-1 text-xs font-medium hover:underline"
                      >
                        <Pencil size={11} />
                        Change
                        {supplierAddresses.length > 1 && (
                          <span className="text-muted-foreground">({supplierAddresses.length})</span>
                        )}
                      </button>
                    </div>
                    <p className="text-foreground mt-1 text-sm font-semibold">{supplier.name}</p>
                    {billingLine ? (
                      <p className="text-muted-foreground text-[13px] leading-relaxed">{billingLine}</p>
                    ) : (
                      <p className="text-muted-foreground text-[13px]">
                        No address on this supplier — add it under{' '}
                        <a href="/masters/suppliers" target="_blank" rel="noreferrer" className="text-primary underline">
                          Masters → Suppliers
                        </a>
                        .
                      </p>
                    )}
                    {!supplier.gstin && (
                      <p className="warn-text mt-1 text-xs">No GSTIN on file — this order will carry no GST.</p>
                    )}
                  </div>
                  {supplierFacts.length > 0 && (
                    <dl className="grid grid-cols-2 content-center gap-x-6 gap-y-2.5 sm:grid-cols-4 lg:border-l lg:border-border lg:pl-8">
                      {supplierFacts.map((f) => (
                        <div key={f.label} className="min-w-0">
                          <dt className="text-muted-foreground text-[11px] font-medium">{f.label}</dt>
                          <dd className={`text-foreground truncate text-[13px] ${f.mono ? 'font-mono' : ''}`} title={f.value}>
                            {f.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              )}
            </Section>

            {/* 2 — The order's lines, entered where they are shown.

              One table, not a form above a table. Every field a line has is a
              column in it, and a row is typed left to right; "+ Add item row"
              puts a fresh one underneath. There used to be two sets of the
              same ten controls — one to enter a line, one to correct it — and
              about 180px of height spent saying everything twice.

              The row is filled in the order the question is actually asked:
              the category and its subcategory first, then the code and the
              item, which offer only what that category holds. The row number
              and its delete stay pinned to the left edge, so on a table
              scrolled sideways you can still tell row four from row five and
              still remove it. */}
            <Section
              icon={Package}
              title="Item Details"
              actions={
                <>
                  {/* Where the old ERP puts it: on the items bar, left of the
                    order type, so it is the first thing offered when there are
                    items to add rather than something found afterwards. */}
                  {/* Indents ask the store for goods; a service order has none. */}
                  {!serviceMode && (
                    <button
                      type="button"
                      className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors"
                      onClick={() => setIndentOpen(true)}
                    >
                      <ClipboardList size={14} /> Select from indent
                    </button>
                  )}
                  {/* The sampling room's needs, beside the indent's, where the
                    sampling module is switched on. A service order buys
                    labour, never a sample's material. */}
                  {!serviceMode && SAMPLING_ON && (
                    <button
                      type="button"
                      className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors"
                      onClick={() => setSampleNeedsOpen(true)}
                    >
                      <Layers size={14} /> Select from sample needs
                    </button>
                  )}
                  <label htmlFor="po-type" className="text-muted-foreground text-xs">
                    Order type
                  </label>
                  <SmartSelect
                    id="po-type"
                    className="form-input h-8 w-auto px-3 py-0 text-xs font-medium"
                    value={poType}
                    onChange={(e) => setPoType(e.target.value as PoType)}
                  >
                    <option value="ITEM_LEVEL">With discount at item level</option>
                    <option value="ORDER_LEVEL">With discount at order level</option>
                    <option value="NONE">Without discount</option>
                  </SmartSelect>
                </>
              }
            >
              {/* Lost when this section was rebuilt as one table, which left the
                discount mode stuck on whatever the order opened with and no
                way to change it. It sits in the title bar above: it decides
                which discount cells are live, so it is read before any figure
                is typed into them, and in a row of its own it was a third size
                of text on a line nobody needed. This sentence stays down here,
                over the cells it is about. */}
              {poType !== 'NONE' && (
                <p className="text-muted-foreground mb-2 text-xs">
                  {poType === 'ITEM_LEVEL'
                    ? 'A discount per line, in the Discount column — percent or rupees.'
                    : 'One discount off the whole order, typed under the table.'}
                </p>
              )}

              <div className="border-border bg-card hidden overflow-x-auto rounded-lg border sm:block">
                <table className={`sheet-table w-full table-fixed border-collapse text-sm ${poType === 'ITEM_LEVEL' ? 'min-w-[1524px]' : 'min-w-[1284px]'}`}>
                  <thead>
                    <tr className="bg-secondary">
                      {[
                        ['#', `${COL.num} text-center`],
                        ['Item & description', COL.itemDesc],
                        ['Style no.', COL.style],
                        ['Quantity', `${COL.qty} text-right`],
                        ['Rate', `${COL.rate} text-right`],
                        ...(poType === 'ITEM_LEVEL'
                          ? [
                              ['Discount', `${COL.discount} text-right`],
                              ['Net price', `${COL.net} text-right`],
                            ]
                          : []),
                        ['Amount', `${COL.amount} text-right`],
                        ['Tax %', `${COL.tax} text-right`],
                        ['', COL.remove],
                      ].map(([label, cls], k) => (
                        <th
                          key={`${label}-${k}`}
                          className={`${cls} border-border text-muted-foreground border-b px-2 py-2 text-left align-bottom text-[10px] font-semibold uppercase tracking-wider`}
                        >
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody data-grid>
                    {lines.map((line, i) => {
                      const cell = 'form-input h-9 w-full px-2.5 text-xs'
                      // A colour of a fabric line: its own row under the line, the line note after the last.
                      if (line.groupOf && headOf(line) >= 0) {
                        const last = !lines.slice(i + 1).some((l) => l.groupOf === line.groupOf)
                        return (
                          <Fragment key={i}>
                            {colourRow(line, i, cell)}
                            {last && noteRow(line.groupOf, cell)}
                          </Fragment>
                        )
                      }
                      if (line.parentItemId && !line.itemId) return fabricRow(line, i, cell)
                      return plainRow(line, i, cell)
                    })}
                  </tbody>
                </table>
              </div>

              {/* Same rows, one card each, for a screen too narrow for
                thirteen columns. The sideways-scrolling table above stays
                for a desk; here every field for a line sits under the last
                so nothing is typed sight-unseen off the right edge. */}
              <div className="space-y-3 sm:hidden">
                {lines.map((line, i) => {
                  if (line.groupOf && headOf(line) >= 0) return null
                  const item = itemById.get(line.itemId)
                  const filed = categories.find((c) => c.id === (item?.categoryId ?? parentItems.find((pi) => pi.id === pidOf(line.parentItemId))?.categoryId))
                      const view = {
                        ...line,
                        categoryId: line.categoryId || filed?.parentId || filed?.id || '',
                        subcategoryId: line.subcategoryId || (filed?.parentId ? filed.id : ''),
                      }

                      const subs = subCategoriesOf(view.categoryId)
                      const choices = itemsFor(view)
                      const money = priceOf(line)
                  const needsQty = Boolean(line.itemId) && num(line.qty) <= 0
                  const needsRate = Boolean(line.itemId) && String(line.unitRate).trim() === ''
                  const cell = 'form-input h-9 px-2 text-xs w-full'
                  const lastRate = line.itemId ? rateHistory[line.itemId]?.[0] : undefined
                  const fieldLabel =
                    'text-muted-foreground text-[10px] font-semibold uppercase tracking-wider'

                  return (
                    <div key={i} className="border-border bg-card rounded-lg border p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-muted-foreground text-xs font-semibold tabular-nums">
                          Line {nos[i]}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeRow(i)}
                          className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
                          aria-label={`Remove row ${nos[i] ?? i + 1}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className={fieldLabel}>Category</label>
                          <SmartSelect
                            className={cell}
                            value={view.categoryId}
                            onChange={(e) => chooseCategory(i, e.target.value)}
                            aria-label={`${rowLabel(i)} category`}
                          >
                            <option value="">All categories</option>
                            {topCategories.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </SmartSelect>
                        </div>
                        <div className="space-y-1">
                          <label className={fieldLabel}>Sub-category</label>
                          <SmartSelect
                            className={cell}
                            value={view.subcategoryId}
                            disabled={subs.length === 0}
                            onChange={(e) => chooseCategory(i, view.categoryId, e.target.value)}
                            aria-label={`${rowLabel(i)} subcategory`}
                          >
                            <option value="">{subs.length === 0 ? 'None' : 'All'}</option>
                            {subs.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </SmartSelect>
                        </div>
                      </div>

                      <div className="mt-2 space-y-1">
                        <label className={fieldLabel}>Item</label>
                        {/* Code and name side by side rather than stacked — the
                          code is short enough that giving it a full row of its
                          own on a phone was one more screen of scrolling per
                          line for nothing the width needed. */}
                        <div className="flex gap-1.5">
                          {/* `cell` carries `w-full`, which would fight a
                            flex-basis override here — spelled out without it
                            so the fixed code column and the flexible name
                            column actually hold the widths they are given. */}
                          <SmartSelect
                            className="form-input h-9 w-28 shrink-0 px-2 font-mono text-xs"
                            value={line.itemId || pidOf(line.parentItemId) || ''}
                            onChange={(e) => pickItemFor(i, e.target.value)}
                            aria-label={`${rowLabel(i)} item code`}
                            onCreate={!line.itemId && !line.parentItemId && can('masters', 'create') ? (typed) => openNewItem(i, typed, 'code') : undefined}
                            createNoun="item"
                          >
                            <option value="">Code</option>
                            {choices.map((it) => (
                              <option key={it.id} value={it.id} data-sub={withShade(it.name, it)}>
                                {it.code ?? it.name}
                              </option>
                            ))}
                          </SmartSelect>
                          <SmartSelect
                            className="form-input h-9 min-w-0 flex-1 px-2 text-xs"
                            value={line.itemId || pidOf(line.parentItemId) || ''}
                            onChange={(e) => pickItemFor(i, e.target.value)}
                            aria-label={`${rowLabel(i)} item`}
                            onCreate={!line.itemId && !line.parentItemId && can('masters', 'create') ? (typed) => openNewItem(i, typed, 'name') : undefined}
                            createNoun="item"
                          >
                            <option value="">
                              {choices.length === 0 ? 'Nothing matches' : 'Choose an item...'}
                            </option>
                            {/* As on the desktop row: a chosen item stands alone, and a new
                                item is offered only on an empty row. */}
                            {(line.itemId ? items.filter((it) => it.id === line.itemId) : line.parentItemId ? parentItems.filter((it) => it.id === pidOf(line.parentItemId)) : choices).map((it) => (
                              <option key={it.id} value={it.id} data-sub={withShade(it.code, it)}>
                                {it.name}
                              </option>
                            ))}
                          </SmartSelect>
                        </div>
                        {(item?.hsnCode || line.mrNumber || line.sampleRef) && (
                          <p className="flex flex-wrap items-center gap-x-2 font-mono text-[10px] leading-tight">
                            {item?.hsnCode && (
                              <span className="text-muted-foreground">{codeWordOf(item)} {item.hsnCode}</span>
                            )}
                            {line.mrNumber && (
                              <span
                                className="text-primary"
                                title={`Raised against ${line.mrNumber}`}
                              >
                                {line.mrNumber}
                              </span>
                            )}
                            {line.sampleRef && (
                              <span className="text-primary" title={`Bought for sample ${line.sampleRef}`}>
                                {line.sampleRef}
                              </span>
                            )}
                          </p>
                        )}
                        {fabricBoxes(line, i, cell)}
                        {sampleWhyBox(line, i, cell)}
                        {line.parentItemId && !line.itemId && fabricLine(line, i, true)}
                      </div>

                      {line.parentItemId && !line.itemId ? (
                        <div className="mt-2">{lineSummary(line, i)}</div>
                      ) : (
                      <>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className={fieldLabel}>Style no.</label>
                          <input
                            className={cell}
                            placeholder="Style"
                            value={(line.styleNo as string) ?? ''}
                            onChange={(e) => typeStyleFor(i, e.target.value)}
                            aria-label={`${rowLabel(i)} style number`}
                          />
                          {line.styleNo && !line.styleId && (
                            <p className="text-muted-foreground text-[10px]">Not in master</p>
                          )}
                        </div>
                        <div className="space-y-1">
                          <label className={fieldLabel}>Description</label>
                          <input
                            className={cell}
                            placeholder="Optional"
                            value={(line.description as string) ?? ''}
                            onChange={(e) => setLine(i, { description: e.target.value })}
                            aria-label={`${rowLabel(i)} description`}
                          />
                        </div>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className={fieldLabel}>Qty</label>
                          <StepInput
                            decimals
                            className={`${cell} ${needsQty ? 'border-amber-500/70' : ''}`}
                            placeholder="0"
                            value={String(line.qty)}
                            onValueChange={(v) => setLine(i, { qty: v })}
                            aria-label={`${rowLabel(i)} quantity`}
                            aria-invalid={!!lineQtyProblem(line)}
                          />
                          {unitPicker(line, i, 'left')}
                          <QtyProblem text={lineQtyProblem(line)} />
                        </div>
                        <div className="space-y-1">
                          <label className={fieldLabel}>Rate</label>
                          <StepInput
                            decimals
                            className={`${cell} ${needsRate ? 'border-amber-500/70' : ''}`}
                            placeholder="0.00"
                            value={String(line.unitRate)}
                            onValueChange={(v) => setLine(i, { unitRate: v })}
                            aria-label={`${rowLabel(i)} rate`}
                          />
                          {lastRate && (
                            <div>
                              <LastRate rate={rateFor(lastRate, packOf(line)?.factor ?? 1)} use={rateIsUntouched(line) ? () => setLine(i, { unitRate: String(rateFor(lastRate, packOf(line)?.factor ?? 1)) }) : undefined} />
                              <button
                                type="button"
                                onClick={() => setHistoryFor(line.itemId)}
                                className="text-primary whitespace-nowrap text-[10px] hover:underline"
                              >
                                View history
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {poType === 'ITEM_LEVEL' && (
                        <div className="space-y-1">
                          <label className={fieldLabel}>Discount</label>
                          {/* `cell` carries `w-full`, which fights a
                            fixed-width override the same way it did on the
                            item code cell — spelled out without it so the
                            unit select actually holds `w-14` instead of
                            stretching to match the number box and pushing
                            the row past the card's right edge. */}
                          <div className="flex items-stretch gap-1">
                            <StepInput
                              decimals
                              max={(line.discountUnit ?? '%') === '%' ? 100 : undefined}
                              className="form-input h-9 min-w-0 flex-1 px-2 text-xs"
                              placeholder="0"
                              disabled={poType !== 'ITEM_LEVEL'}
                              value={poType === 'ITEM_LEVEL' ? String(line.discount) : ''}
                              onValueChange={(v) => setLine(i, { discount: v })}
                              aria-label={`${rowLabel(i)} discount`}
                            />
                            <SmartSelect
                              className="form-input h-9 w-14 shrink-0 px-1 text-xs"
                              disabled={poType !== 'ITEM_LEVEL'}
                              value={line.discountUnit ?? '%'}
                              onChange={(e) =>
                                setLine(i, { discountUnit: e.target.value as '%' | 'INR' })
                              }
                              aria-label={`${rowLabel(i)} discount in percent or rupees`}
                            >
                              <option value="%">%</option>
                              <option value="INR">₹</option>
                            </SmartSelect>
                          </div>
                        </div>
                        )}
                        <div className="space-y-1">
                          <label className={fieldLabel}>Tax %</label>
                          <StepInput
                            decimals
                            max={100}
                            className={cell}
                            placeholder="0"
                            disabled={taxMode === 'NONE'}
                            value={taxMode === 'NONE' ? '' : String(line.gstRate)}
                            onValueChange={(v) => setLine(i, { gstRate: v })}
                            aria-label={`${rowLabel(i)} tax percent`}
                          />
                          {line.itemId && (
                            <label className="text-muted-foreground flex cursor-pointer items-center gap-1 text-[10px]">
                              <input
                                type="checkbox"
                                className="scale-75"
                                disabled={taxMode === 'NONE'}
                                checked={num(line.gstRate) === 0}
                                onChange={(e) =>
                                  setLine(i, {
                                    gstRate: e.target.checked
                                      ? '0'
                                      : item?.taxRate
                                        ? String(item.taxRate.rate)
                                        : '',
                                  })
                                }
                              />
                              Exempt
                            </label>
                          )}
                          {noGstHint(line)}
                        </div>
                      </div>

                      <div className="border-border/70 mt-2.5 flex items-center justify-between border-t pt-2">
                        <span className={fieldLabel}>Amount</span>
                        <div className="text-right">
                          <div className="font-medium tabular-nums">
                            {inr(totals.lineAmounts[i] ?? 0)}
                          </div>
                          {money.netPrice > 0 && (
                            <p className="text-muted-foreground text-[10px] tabular-nums leading-tight">
                              {inr(money.netPrice)} each
                            </p>
                          )}
                        </div>
                      </div>
                      </>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={addRow}
                  data-grid-add
                  aria-keyshortcuts="Alt+A"
                  title="Add item row (Alt+A)"
                  className="text-primary border-primary/40 hover:bg-primary/10 focus:ring-ring inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors duration-200 focus:outline-none focus:ring-2"
                >
                  <Plus size={14} /> Add item row
                </button>
                {/* A discount on the goods as a whole, so it sits with the goods. */}
                {poType === 'ORDER_LEVEL' && (
                  <div className="flex items-center gap-2">
                    <label htmlFor="po-discount" className="text-muted-foreground text-xs">
                      Discount on the whole order (₹)
                    </label>
                    <StepInput
                      id="po-discount"
                      decimals
                      className="form-input h-9 w-32 text-right"
                      placeholder="0.00"
                      value={discountAmount}
                      onValueChange={setDiscountAmount}
                    />
                  </div>
                )}
                {/* True as of 19 Sep 2026. It used to say indents were not
                  built, which stopped being true the day the button above it
                  appeared — and a form that tells the buyer a feature is
                  missing while offering it is a form nobody trusts the rest
                  of. */}
                <p className="text-muted-foreground text-xs">
                  {serviceMode ? (
                    'Pick the expense head for each service — labour, job charges, a repair.'
                  ) : activeLines.length ? (
                    // The owner's footer (8 Dec 2026): lines, rows on paper, goods before tax.
                    <>
                      <span className="text-foreground font-semibold">{lines.filter((l) => !l.groupOf && (l.itemId || l.parentItemId)).length}</span> items ·{' '}
                      <span className="text-foreground font-semibold">{activeLines.length}</span> PO lines when printed · Sub-total{' '}
                      <span className="text-foreground font-semibold tabular-nums">₹ {inr(totals.grossTotal)}</span>
                    </>
                  ) : (
                    <>
                      Type a row, or take what production has already asked for with{' '}
                      <span className="text-foreground font-medium">Select from indent</span>.
                    </>
                  )}
                </p>
              </div>
            </Section>

            {/* 4 — Where it goes, what is attached, and what it comes to.

              One row, two boxes: the delivery and its files on the left, the
              calculation on the right — the arrangement the form has always
              had, and the one the clerk checks left to right before saving. */}
            <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_25rem]">
              {/* The left column is stacked rather than left half-empty.

                The calculation beside it runs to a dozen rows once the charge
                master has anything in it, while the delivery box is four
                lines. Side by side on their own that left roughly 350px of
                nothing under the delivery box, the terms pushed below the
                whole row, and the form scrolling for no reason. The terms and
                the note move up into that space instead. */}
              <div className="min-w-0 space-y-3">
                {/* The extra charges, one row each: pick the charge, type the
                  amount. The GST comes from Masters → Charges and each row says
                  where its rate comes from; changing it is a separate step
                  behind the pencil, for users allowed to. */}
                <Section icon={Receipt} title="Charges">
                  <PurchaseChargesTable
                    rows={totals.chargeRows.map(
                      (c): ChargeTableRow => ({
                        key: c.chargeTypeId,
                        name: c.name,
                        unit: c.unit,
                        typed: charges[c.chargeTypeId] ?? '',
                        enteredAmount: c.enteredAmount,
                        config: c.config,
                        priced: c.priced,
                        unsavedChange: c.chargeTypeId in chargeOverrides,
                        savedAs:
                          !(c.chargeTypeId in chargeOverrides) &&
                          !freshCharges.includes(c.chargeTypeId) &&
                          record?.charges?.some((s) => s.chargeTypeId === c.chargeTypeId)
                            ? 'as saved on this order'
                            : undefined,
                      })
                    )}
                    split={taxMode}
                    goodsValue={totals.grossTotal}
                    canChangeTax={can('masters', 'edit')}
                    hsnOptions={hsnCodes}
                    addOptions={chargeTypes.filter((t) => !shownCharges.includes(t.id))}
                    onAmount={(id, v) => setCharges((prev) => ({ ...prev, [id]: v }))}
                    onUnit={(id, unit, typed) => {
                      setCharges((prev) => ({ ...prev, [id]: typed }))
                      setChargeUnit((prev) => ({ ...prev, [id]: unit }))
                    }}
                    onRemove={removeCharge}
                    onAdd={addCharge}
                    onTaxChange={(id, config) =>
                      setChargeOverrides((prev) => {
                        const next = { ...prev }
                        if (config) next[id] = config
                        else delete next[id]
                        return next
                      })
                    }
                    preview={previewCharge}
                    onMasterRate={async (id, rate) => {
                      // Masters → Charges first: if that is refused, nothing here changes.
                      try {
                        await api.patch(`/masters/charge-types/${id}`, {
                          defaultGstMode: 'MANUAL',
                          defaultGstRate: rate,
                          purchaseGstApplicability: 'APPLICABLE',
                        })
                      } catch (err) {
                        throw new Error(apiErrorMessage(err, 'Could not save to Masters → Charges'))
                      }
                      setChargeTypes((prev) =>
                        prev.map((t) =>
                          t.id === id
                            ? { ...t, defaultGstMode: 'MANUAL', defaultGstRate: rate, defaultHsnCodeId: null, defaultHsnCode: null, purchaseGstApplicability: 'APPLICABLE' }
                            : t
                        )
                      )
                      // This charge now takes the master's new setting, as a fresh entry.
                      setChargeOverrides((prev) => {
                        const next = { ...prev }
                        delete next[id]
                        return next
                      })
                      setFreshCharges((prev) => (prev.includes(id) ? prev : [...prev, id]))
                    }}
                    emptyHint={
                      chargeTypes.length === 0 ? (
                        <p className="text-muted-foreground text-xs">
                          No purchase charges are set up yet — add them under{' '}
                          <a href="/masters/charges" target="_blank" rel="noreferrer" className="text-primary underline">
                            Masters → Charges
                          </a>
                          .
                        </p>
                      ) : totals.chargeRows.length === 0 ? (
                        <p className="text-muted-foreground text-xs">
                          Freight, transport, packing… Type each as the figure before GST; its GST is added on top.
                        </p>
                      ) : null
                    }
                    footer={
                      retiredCharges.length > 0 ? (
                        <p className="warn-text text-xs">
                          {retiredCharges.map((c) => `${c.chargeType?.name ?? 'A charge'} (₹${Number(c.amount)})`).join(', ')}{' '}
                          {retiredCharges.length === 1 ? 'is' : 'are'} no longer a purchase charge in the master, so{' '}
                          {retiredCharges.length === 1 ? 'it is' : 'they are'} left off when you save. Add it again
                          under another charge if it still applies.
                        </p>
                      ) : null
                    }
                  />
                </Section>

                <Section
                  icon={Truck}
                  title="Deliver to"
                  foldable
                  openByDefault={false}
                  summary={
                    deliverTo === 'CUSTOMER'
                      ? deliveryCustomer
                        ? `Customer · ${deliveryCustomer.name}`
                        : 'Customer · not chosen yet'
                      : (destination?.name ?? company?.name ?? 'Your company')
                  }
                >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-4">
                        <label className="text-foreground flex cursor-pointer items-center gap-2 text-sm">
                          <input
                            type="radio"
                            name="po-deliver-to"
                            checked={deliverTo === 'ORGANIZATION'}
                            onChange={() => setDeliverTo('ORGANIZATION')}
                          />
                          Organization
                        </label>
                        <label className="text-foreground flex cursor-pointer items-center gap-2 text-sm">
                          <input
                            type="radio"
                            name="po-deliver-to"
                            checked={deliverTo === 'CUSTOMER'}
                            onChange={() => setDeliverTo('CUSTOMER')}
                          />
                          Customer
                        </label>
                      </div>

                      {deliverTo === 'CUSTOMER' ? (
                        <>
                          <SmartSelect
                            className="form-input"
                            value={deliveryCustomerId}
                            onChange={(e) => setDeliveryCustomerId(e.target.value)}
                            aria-label="Deliver to customer"
                          >
                            <option value="">Choose customer</option>
                            {customers.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.code ? `${c.code} — ${c.name}` : c.name}
                              </option>
                            ))}
                          </SmartSelect>

                          {deliveryCustomer && (
                            <div className="border-border bg-secondary rounded-lg border px-3 py-2">
                              <p className="text-foreground text-sm font-medium">
                                {deliveryCustomer.name}
                              </p>
                              <p className="text-muted-foreground text-xs">
                                {customerAddress || 'No address on this customer.'}
                              </p>
                              {/* Said because it used to work the other way. The
                                supplier still bills us, so the tax follows our
                                own state wherever the goods are sent — a
                                customer in another state does not turn it into
                                IGST (IGST Act s.10(1)(b), bill-to / ship-to). */}
                              {customerStateCode && (
                                <p className="text-muted-foreground mt-1 text-xs">
                                  Delivered in state {customerStateCode}. The supplier
                                  still bills us, so the GST follows our own state,
                                  not the customer&apos;s
                                  {supplier && taxMode === 'CGST_SGST'
                                    ? ' — CGST + SGST on this order.'
                                    : supplier && taxMode === 'IGST'
                                      ? ' — IGST on this order, as the supplier is in another state.'
                                      : '.'}
                                </p>
                              )}
                            </div>
                          )}
                        </>
                      ) : (
                        /* Shown, not repeated. An order has one destination, so a
                         second dropdown for it here would only mirror the Location
                         field above — change one and the other moves, which reads
                         as two settings that disagree. */
                        <div className="border-border bg-secondary rounded-lg border px-3 py-2">
                          <p className="text-foreground text-sm font-medium">
                            {destination?.name ?? company?.name ?? 'Your company'}
                          </p>
                          <p className="text-muted-foreground text-xs">
                            {destination?.address ||
                              orgAddress ||
                              'Address not set — add it in Settings → Company.'}
                          </p>
                          <button
                            type="button"
                            className="text-primary mt-1.5 flex items-center gap-1.5 text-xs hover:underline"
                            onClick={() => document.getElementById('po-location')?.focus()}
                            title="Delivering somewhere else? Change the Location field above."
                          >
                            <MapPin size={12} className="shrink-0" />
                            Location
                          </button>
                        </div>
                      )}
                    </div>
                </Section>

                <Section
                  icon={Paperclip}
                  title="Attachments"
                  foldable
                  openByDefault={false}
                  summary={
                    fileCount > 0 ? `${fileCount} attached` : 'None'
                  }
                >
                    <div className="space-y-2">
                      {/* One box whether or not the order exists yet. On a new
                        order the files are held and go up the moment it is saved,
                        so nobody has to save, reopen and come back for them. */}
                      <div className="space-y-2">
                        <label
                          onDragOver={(e) => {
                            e.preventDefault()
                            if (!uploading && fileCount < MAX_FILES) setDragOver(true)
                          }}
                          onDragLeave={() => setDragOver(false)}
                          onDrop={(e) => {
                            e.preventDefault()
                            setDragOver(false)
                            if (!uploading && fileCount < MAX_FILES)
                              chooseFiles(e.dataTransfer.files)
                          }}
                          className={`flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-3 ${
                            uploading || fileCount >= MAX_FILES
                              ? 'border-border bg-secondary cursor-not-allowed opacity-70'
                              : dragOver
                                ? 'border-primary bg-primary/10 cursor-pointer'
                                : 'border-border bg-secondary cursor-pointer hover:border-teal-500/40'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            {uploading ? (
                              <Loader2
                                size={18}
                                className="text-muted-foreground shrink-0 animate-spin"
                              />
                            ) : (
                              <UploadCloud size={18} className="text-muted-foreground shrink-0" />
                            )}
                            <span className="min-w-0">
                              <span className="text-foreground block truncate text-sm">
                                {uploading ? 'Sending...' : 'Choose files'}
                              </span>
                              <span className="text-muted-foreground block text-xs">
                                or drag and drop
                              </span>
                            </span>
                          </span>
                          <span className="text-muted-foreground shrink-0 text-xs">
                            {fileCount}/{MAX_FILES} · {MAX_FILE_MB}MB each
                          </span>
                          <input
                            type="file"
                            multiple
                            className="hidden"
                            disabled={uploading || fileCount >= MAX_FILES}
                            onChange={(e) => {
                              chooseFiles(e.target.files)
                              e.target.value = ''
                            }}
                          />
                        </label>

                        {fileCount === 0 ? (
                          <p className="text-muted-foreground text-xs">Nothing attached yet.</p>
                        ) : (
                          <ul className="space-y-1">
                            {attachments.map((f) => (
                              <li
                                key={f.id}
                                className="border-border bg-secondary flex items-center gap-2 rounded-lg border px-3 py-1.5"
                              >
                                <Paperclip size={13} className="text-muted-foreground shrink-0" />
                                <button
                                  type="button"
                                  className="text-primary min-w-0 flex-1 truncate text-left text-sm underline"
                                  onClick={() => void openFile(f.id)}
                                  title={`Open ${f.fileName}`}
                                >
                                  {f.fileName}
                                </button>
                                <span className="text-muted-foreground whitespace-nowrap text-[10px]">
                                  {(f.sizeBytes / 1024).toFixed(0)} KB
                                </span>
                                <button
                                  type="button"
                                  className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
                                  onClick={() => void removeFile(f)}
                                  aria-label={`Remove ${f.fileName}`}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </li>
                            ))}

                            {/* His PI scan, copied onto the order when it is saved.
                              Removable here, so it can be left off if wanted. */}
                            {carriedFiles.map((f) => (
                              <li
                                key={`carried-${f.id}`}
                                className="border-border bg-secondary flex items-center gap-2 rounded-lg border border-dashed px-3 py-1.5"
                              >
                                <Paperclip size={13} className="text-muted-foreground shrink-0" />
                                <span className="text-foreground min-w-0 flex-1 truncate text-sm">
                                  {f.fileName}
                                </span>
                                <span className="text-muted-foreground whitespace-nowrap text-[10px]">
                                  {(f.sizeBytes / 1024).toFixed(0)} KB · from his PI · on save
                                </span>
                                <button
                                  type="button"
                                  className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
                                  onClick={() =>
                                    setCarriedFiles((prev) => prev.filter((x) => x.id !== f.id))
                                  }
                                  aria-label={`Leave ${f.fileName} off this order`}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </li>
                            ))}

                            {/* Chosen but not yet sent. Marked so nobody believes a
                              file is safely filed before the order is saved. */}
                            {pendingFiles.map((f, i) => (
                              <li
                                key={`pending-${f.name}-${i}`}
                                className="border-border bg-secondary flex items-center gap-2 rounded-lg border border-dashed px-3 py-1.5"
                              >
                                <Paperclip size={13} className="text-muted-foreground shrink-0" />
                                <span className="text-foreground min-w-0 flex-1 truncate text-sm">
                                  {f.name}
                                </span>
                                <span className="text-muted-foreground whitespace-nowrap text-[10px]">
                                  {(f.size / 1024).toFixed(0)} KB · on save
                                </span>
                                <button
                                  type="button"
                                  className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
                                  onClick={() =>
                                    setPendingFiles((prev) => prev.filter((_, x) => x !== i))
                                  }
                                  aria-label={`Remove ${f.name}`}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>

                </Section>

                {/* 5 — What the order says. Two boxes side by side, as the mockup
                has them: the terms the supplier is held to, and the note printed
                under them. A counter on each, because both are capped by the
                server and finding that out on save costs you the typing. */}
                <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
                  <Section
                    icon={ScrollText}
                    title="Terms &amp; Conditions"
                    foldable
                    openByDefault={false}
                    summary={
                      terms.trim()
                        ? `Printed on the order — ${terms.trim().length} characters${termsDiffer ? ' · not the current terms in Settings' : ''}`
                        : standardTerms?.trim()
                          ? 'The current terms from Settings will be printed'
                          : 'None — nothing will be printed'
                    }
                  >
                    {/* An order keeps the terms it was saved with — Settings
                      changing later never rewrites it silently. One press brings
                      it up to today's wording when that is wanted. */}
                    {termsDiffer && terms.trim() && (
                      <div className="border-border bg-muted/40 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                        <span className="text-muted-foreground">
                          {record ? 'This order was saved with different terms from the ones now in Settings.' : 'These are not the standard terms from Settings.'}
                        </span>
                        <button
                          type="button"
                          className="text-primary font-medium hover:underline"
                          onClick={() => setTerms(standardTerms ?? '')}
                        >
                          Use the current terms from Settings
                        </button>
                      </div>
                    )}
                    <textarea
                      rows={3}
                      maxLength={TERMS_MAX}
                      className="form-input"
                      placeholder="Leave blank to use the terms set in Settings → Documents"
                      value={terms}
                      onChange={(e) => setTerms(e.target.value)}
                      aria-label="Terms and conditions"
                    />
                    <div className="mt-1 flex items-center justify-between gap-3 text-[11px]">
                      {/* Emailing is not built, so the Template & Email panel is gone;
                        the wording and printed blocks live in Settings → Documents. */}
                      <a href="/settings/documents" target="_blank" rel="noreferrer" className="text-primary underline">
                        Edit the printed wording
                      </a>
                      <span className="text-muted-foreground tabular-nums">
                        {terms.length}/{TERMS_MAX}
                      </span>
                    </div>
                  </Section>

                  <Section
                    icon={FileText}
                    title="Notes"
                    foldable
                    openByDefault={false}
                    summary={notes.trim() || 'Nothing written'}
                  >
                    <textarea
                      rows={3}
                      maxLength={NOTES_MAX}
                      className="form-input"
                      placeholder="Printed on the order the supplier receives"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      aria-label="Notes"
                    />
                    <p className="text-muted-foreground mt-1 text-right text-[11px] tabular-nums">
                      {notes.length}/{NOTES_MAX}
                    </p>
                  </Section>
                </div>

              </div>

              {/* The figures, read-only, every one from priceDocument() — the
                same sum the server saves and the print shows. */}
              <div className="lg:sticky lg:top-0">
                <Section icon={Calculator} title="Summary">
                  <PurchaseSummary
                    result={totals.result}
                    split={taxMode}
                    itemNames={activeLines.map((l) => {
                      const it = itemById.get(l.itemId)
                      return it ? nameWithShade(it) : 'Item'
                    })}
                    chargeNames={totals.chargeRows.map((c) => c.name)}
                  />
                </Section>
              </div>
            </div>
          </div>

          {/* Footer — stays put, so Save never has to be hunted for at the bottom of a long form */}
          <div className="sheet-foot border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
            {showMissing && incomplete && (
              <p
                role="alert"
                className="warn-text mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto"
              >
                <AlertCircle size={13} className="mt-px shrink-0" />
                <span>
                  {!supplierId
                    ? 'Choose a supplier to save this order.'
                    : deliveryEarly
                      ? "Delivery can't be before the order date."
                      : emptyLines.length
                        ? `Line ${lineNumbers(lines)[emptyLines[0]]}: tick at least one colour, or remove the line.`
                      : activeLines.length === 0
                      ? 'Add at least one item to save this order.'
                      : /* Named, with the empty cell outlined in the table, so a
                       long order does not have to be read twice to find it. */
                        `Still to fill in: ${unfinished
                          .slice(0, 3)
                          .map(
                            (r) =>
                              `${r.name} (${[
                                r.noQty && 'quantity',
                                r.badQty && 'a whole-number quantity',
                                r.noRate && 'rate',
                                r.noReason && 'why more than the sample needs',
                              ]
                                .filter(Boolean)
                                .join(' and ')})`
                          )
                          .join(', ')}${
                          unfinished.length > 3 ? ` and ${unfinished.length - 3} more` : ''
                        }.`}
                </span>
              </p>
            )}
            {/* Not on a phone: the ✕ in the header closes the form, and the
              row is kept for the three ways to save. */}
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary hidden sm:inline-flex"
              disabled={busy}
            >
              Cancel
            </button>
            {saveActions}
          </div>
        </div>
      </div>
      {/* Which of the supplier's places this order is billed to — and keeping
          that list right.

          A panel rather than a menu hanging off the Change link: the form
          scrolls and its sections clip, so a menu cut off by the edge of a box
          is worse than no menu. It also has room for the form, which a menu
          would not.

          Everything saved here is saved on the supplier. An address kept
          against one order would be typed again on the next one, and a
          correction made here would leave the master still wrong. */}
      {addressPickerOpen && supplier && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="po-address-title"
          onClick={() => setAddressPickerOpen(false)}
        >
          <div
            className="glass-card flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-border flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3">
              <div className="min-w-0">
                <h3 id="po-address-title" className="text-foreground text-sm font-semibold">
                  {addressFormFor === 'new'
                    ? 'New address'
                    : addressFormFor
                      ? 'Edit address'
                      : 'Billing address'}
                </h3>
                <p className="text-muted-foreground mt-0.5 truncate text-xs">{supplier.name}</p>
              </div>
              <button
                onClick={() => setAddressPickerOpen(false)}
                className="btn-ghost shrink-0 p-1.5"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto">
              {addressError && (
                <div className="m-3 mb-0 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-2.5">
                  <AlertCircle size={14} className="mt-0.5 shrink-0 text-red-400" />
                  <p className="text-xs text-red-400">{addressError}</p>
                </div>
              )}

              {/* The form replaces the list rather than appearing under it. On
                  a panel this size, a list and a form together is a scroll in
                  a box, and you cannot see what you are editing anyway. */}
              {addressFormFor ? (
                <div className="space-y-3 p-4">
                  <div>
                    <label className="form-label" htmlFor="po-new-addr-line">
                      Address<span className="ml-0.5 text-red-500">*</span>
                    </label>
                    <textarea
                      id="po-new-addr-line"
                      rows={2}
                      className="form-input"
                      placeholder="Building, street, area"
                      value={newAddress.address}
                      onChange={(e) => setNewAddress((p) => ({ ...p, address: e.target.value }))}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="form-label" htmlFor="po-new-addr-city">
                        City
                      </label>
                      <input
                        id="po-new-addr-city"
                        className="form-input h-9"
                        value={newAddress.city}
                        onChange={(e) => setNewAddress((p) => ({ ...p, city: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="form-label" htmlFor="po-new-addr-pincode">
                        Pincode
                      </label>
                      <input
                        id="po-new-addr-pincode"
                        className="form-input h-9"
                        value={newAddress.pincode}
                        onChange={(e) => setNewAddress((p) => ({ ...p, pincode: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="form-label" htmlFor="po-new-addr-state">
                        State
                      </label>
                      <input
                        id="po-new-addr-state"
                        className="form-input h-9"
                        value={newAddress.state}
                        onChange={(e) => setNewAddress((p) => ({ ...p, state: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="form-label" htmlFor="po-new-addr-statecode">
                        State code
                      </label>
                      {/* Two digits, and it decides the tax split — 27 is
                          Maharashtra, 07 is Delhi. A wrong one means the
                          supplier charges the wrong kind of GST, so it is
                          asked for rather than guessed from the state name. */}
                      <input
                        id="po-new-addr-statecode"
                        className="form-input h-9"
                        maxLength={2}
                        placeholder="27"
                        value={newAddress.stateCode}
                        onChange={(e) =>
                          setNewAddress((p) => ({ ...p, stateCode: e.target.value }))
                        }
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="form-label" htmlFor="po-new-addr-label">
                        Name it
                      </label>
                      <input
                        id="po-new-addr-label"
                        className="form-input h-9"
                        placeholder="Works, godown"
                        value={newAddress.label}
                        onChange={(e) => setNewAddress((p) => ({ ...p, label: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="form-label" htmlFor="po-new-addr-gstin">
                        GSTIN here
                      </label>
                      <input
                        id="po-new-addr-gstin"
                        className="form-input h-9 font-mono"
                        maxLength={15}
                        placeholder="Optional"
                        value={newAddress.gstin}
                        onChange={(e) => setNewAddress((p) => ({ ...p, gstin: e.target.value }))}
                      />
                    </div>
                  </div>

                  <label className="border-border bg-secondary flex cursor-pointer items-center gap-2 rounded-lg border p-2.5">
                    <input
                      type="checkbox"
                      checked={newAddress.isDefault}
                      onChange={(e) =>
                        setNewAddress((p) => ({ ...p, isDefault: e.target.checked }))
                      }
                    />
                    <span className="text-foreground text-xs">
                      Use this as {supplier.name}&apos;s usual address
                    </span>
                  </label>
                </div>
              ) : (
                <div className="space-y-2 p-3">
                  {supplierAddresses.length === 0 && (
                    <p className="text-muted-foreground px-1 py-6 text-center text-sm">
                      No addresses on this supplier yet.
                    </p>
                  )}

                  {supplierAddresses.map((a) => {
                    const picked = a.id === supplierAddressId
                    return (
                      <div
                        key={a.id}
                        className={`flex items-start gap-2.5 rounded-lg border p-2.5 ${
                          picked ? 'border-primary/50 bg-primary/5' : 'border-border bg-card'
                        }`}
                      >
                        {/* Choosing and editing are separate targets. One row
                            that both billed the order to an address and opened
                            it for editing would do the wrong one half the
                            time. */}
                        <button
                          type="button"
                          onClick={() => {
                            setSupplierAddressId(a.id)
                            setAddressPickerOpen(false)
                          }}
                          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                          aria-label={`Bill this order to ${a.label || a.address}`}
                        >
                          <span
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              picked ? 'border-primary bg-primary text-white' : 'border-border'
                            }`}
                          >
                            {picked && <Check size={11} />}
                          </span>
                          <span className="min-w-0">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="text-foreground text-sm font-medium">
                                {a.label || 'Address'}
                              </span>
                              {a.isDefault && (
                                <span className="text-muted-foreground text-[10px]">usual</span>
                              )}
                            </span>
                            <span className="text-muted-foreground mt-0.5 block text-xs leading-relaxed">
                              {addressLine(a)}
                            </span>
                            {a.gstin && (
                              <span className="text-muted-foreground mt-0.5 block font-mono text-[10px]">
                                GSTIN {a.gstin}
                              </span>
                            )}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => startEditAddress(a)}
                          className="btn-ghost shrink-0 p-1.5"
                          title="Edit this address on the supplier"
                          aria-label={`Edit ${a.label || a.address}`}
                        >
                          <Pencil size={13} />
                        </button>
                      </div>
                    )
                  })}

                  <button
                    type="button"
                    onClick={() => {
                      setNewAddress(BLANK_ADDRESS)
                      setAddressFormFor('new')
                      setAddressError(null)
                    }}
                    className="text-primary border-primary/40 hover:bg-primary/10 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed py-2 text-xs font-medium"
                  >
                    <Plus size={13} />
                    Add new address
                  </button>
                </div>
              )}
            </div>

            {addressFormFor ? (
              <div className="border-border flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3">
                <button
                  type="button"
                  onClick={() => {
                    setAddressFormFor(null)
                    setAddressError(null)
                  }}
                  className="btn-secondary"
                  disabled={savingAddress}
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => void saveAddress()}
                  className="btn-primary"
                  disabled={savingAddress || !newAddress.address.trim()}
                >
                  {savingAddress && <Loader2 size={15} className="animate-spin" />}
                  Save on supplier
                </button>
              </div>
            ) : (
              <div className="border-border text-muted-foreground shrink-0 border-t px-4 py-2.5 text-xs">
                Anything added or changed here is saved on the supplier.
              </div>
            )}
          </div>
        </div>
      )}
      {/* Everything this item has been bought at.

          Inside the same portal as the form and centred over it, because this
          is a lookup the buyer opens, reads and closes — nothing about the
          order is changed from here. Clicking the backdrop closes it: there is
          nothing to lose, and a panel you can only leave by finding the X is a
          panel people stop opening.

          Narrower than the form on purpose. Seven short columns spread across
          the full width read as a strip of scattered figures rather than a
          table, and with one past purchase in it there is very little to
          spread. */}
      {historyFor &&
        (() => {
          const rows = rateHistory[historyFor] ?? []
          // Orders in different packs compared per piece: last, lowest, highest.
          const mixed = rows.some((r) => (r.packFactor ?? 1) !== 1)
          const rates = rows.map((r) => (mixed ? (r.ratePerPiece ?? num(r.unitRate)) : num(r.unitRate)))
          return (
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
              role="dialog"
              aria-modal="true"
              aria-labelledby="po-history-title"
              onClick={() => setHistoryFor(null)}
            >
              <div
                className="glass-card flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="border-border flex shrink-0 items-start justify-between gap-4 border-b px-4 py-3">
                  <div className="flex items-start gap-3">
                    <div className="bg-primary/10 border-primary/20 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border">
                      <History size={17} className="text-primary" />
                    </div>
                    <div>
                      <h3 id="po-history-title" className="text-foreground text-base font-semibold">
                        Previous purchases
                      </h3>
                      <p className="text-muted-foreground mt-0.5 text-[13px]">
                        {(() => {
                          const it = itemById.get(historyFor)
                          return it ? nameWithShade(it) : 'This item'
                        })()}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setHistoryFor(null)}
                    className="btn-ghost shrink-0 p-2"
                    aria-label="Close the history"
                  >
                    <X size={16} />
                  </button>
                </div>

                {/* Only once there is a spread to describe. With a single past
                    purchase, last, lowest and highest are all the same figure,
                    and three boxes repeating it is padding. */}
                {rows.length > 1 && (
                  <div className="border-border grid shrink-0 grid-cols-1 border-b sm:grid-cols-3">
                    {[
                      ['Last rate', rates[0]],
                      ['Lowest', Math.min(...rates)],
                      ['Highest', Math.max(...rates)],
                    ].map(([label, value], n) => (
                      <div
                        key={String(label)}
                        className={`px-4 py-2.5 ${n > 0 ? 'border-border border-l' : ''}`}
                      >
                        <p className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">
                          {label}
                        </p>
                        <p className="text-foreground mt-0.5 text-base font-semibold tabular-nums">
                          {inr(value as number)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex-1 overflow-y-auto p-3">
                  {rows.length === 0 ? (
                    <p className="text-muted-foreground py-10 text-center text-sm">
                      This item has not been bought before.
                    </p>
                  ) : (
                    <div className="border-border overflow-hidden rounded-lg border">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-secondary border-border border-b">
                            {[
                              ['#', 'left'],
                              ['Purchase order', 'left'],
                              ['Supplier', 'left'],
                              ['Rate', 'right'],
                              ['Qty', 'right'],
                              ['Amount', 'right'],
                              ['Date', 'right'],
                            ].map(([h, align]) => (
                              <th
                                key={h}
                                className={`text-muted-foreground px-3 py-2 text-[10px] font-semibold uppercase tracking-wider ${
                                  align === 'right' ? 'text-right' : 'text-left'
                                }`}
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((h, n) => (
                            <tr
                              key={h.id}
                              className={`border-border/50 border-b last:border-0 ${
                                n % 2 === 1 ? 'zebra-row' : 'bg-card'
                              }`}
                            >
                              <td className="text-muted-foreground px-3 py-2 tabular-nums">
                                {n + 1}
                              </td>
                              <td className="px-3 py-2">
                                <span className="font-mono text-xs">{h.poNumber}</span>
                                {/* Said, not hidden. A cancelled order's rate
                                    was still quoted and is worth seeing, but
                                    presenting it as though the order stood
                                    would mislead. */}
                                {h.status === 'CANCELLED' && (
                                  <span className="text-muted-foreground ml-1.5 text-[10px]">
                                    cancelled
                                  </span>
                                )}
                              </td>
                              <td className="text-foreground truncate px-3 py-2">
                                {h.supplierName}
                              </td>
                              <td className="px-3 py-2 text-right font-medium tabular-nums">
                                {inr(num(h.unitRate))}
                                {h.packSymbol && (h.packFactor ?? 1) !== 1 && (
                                  <span className="text-muted-foreground block text-[10px] font-normal">
                                    / {h.packSymbol} of {h.packFactor} · {inr(h.ratePerPiece ?? 0)} each
                                  </span>
                                )}
                              </td>
                              <td className="text-muted-foreground px-3 py-2 text-right tabular-nums">
                                {num(h.qty)}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {inr(num(h.amount))}
                              </td>
                              <td className="text-muted-foreground whitespace-nowrap px-3 py-2 text-right text-xs">
                                {h.poDate
                                  ? new Date(h.poDate).toLocaleDateString('en-IN', {
                                      day: '2-digit',
                                      month: 'short',
                                      year: 'numeric',
                                    })
                                  : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="border-border text-muted-foreground shrink-0 border-t px-4 py-2.5 text-xs">
                  {rows.length === 1
                    ? 'One previous purchase.'
                    : `${rows.length} previous purchases, newest first.`}{' '}
                  Nothing here changes the order — the rate is always typed in.
                </div>
              </div>
            </div>
          )
        })()}

      {indentOpen && (
        <IndentItemsDialog
          onClose={() => setIndentOpen(false)}
          onAdd={addFromIndent}
          alreadyPicked={new Set(lines.map((l) => l.mrLineId).filter(Boolean) as string[])}
        />
      )}

      {sampleNeedsOpen && (
        <SampleNeedsDialog
          onClose={() => setSampleNeedsOpen(false)}
          onAdd={addFromSample}
          alreadyPicked={new Set(lines.map((l) => l.sampleMaterialId).filter(Boolean) as string[])}
        />
      )}

      {newItemFor !== null && (
        <NewItemDialog
          categories={categories.map((c) => ({
            id: c.id,
            name: c.name,
            parentId: c.parentId ?? null,
          }))}
          categoryId={lines[newItemFor]?.categoryId}
          subcategoryId={lines[newItemFor]?.subcategoryId}
          initialName={newItemSeed.name}
          initialCode={newItemSeed.code}
          onClose={() => setNewItemFor(null)}
          onCreated={(created: NewItem) => {
            const index = newItemFor
            setNewItemFor(null)

            /*
             * Added to the list this form is holding as well as to the master.
             * Without it the item exists on the server and not in the dropdown,
             * and the row that asked for it still cannot pick it — the master
             * list is fetched once, when the form opens.
             *
             * `categoryId` is spelled out because this form's items carry the
             * id flat while the master returns the category nested, and the
             * item box reads the flat one for the "Category › Sub" line.
             */
            const shade = created as NewItem & ShadeFields
            const option: Option = {
              id: created.id,
              code: created.code,
              name: created.name,
              hsnCode: created.hsnCode,
              uom: created.uom,
              category: created.category
                ? { id: created.category.id, name: created.category.name }
                : null,
              categoryId: created.category?.id ?? null,
              // The master sends the new item whole: its design and colour
              // fill the row's boxes at once, as a listed item's would.
              designNo: shade.designNo ?? null,
              color: shade.color ?? null,
              styleId: shade.styleId ?? null,
              standardRate: created.standardRate ?? null,
            }
            setItems((prev) => [...prev, option])

            /*
             * Set on the row directly rather than through `pickItemFor`, which
             * reads the item out of `itemById` — a map built from `items` by
             * the render that has not happened yet.
             *
             * The rate starts at the one just typed into the item, as it does
             * for every item on this form (the owner, 10 Dec 2026).
             */
            const cat = categories.find((c) => c.id === option.categoryId)
            const before = lines[index]
            setLine(index, {
              itemId: option.id,
              codeText: option.code ?? '',
              uomId: null,
              ...(rateIsUntouched(before) ? { unitRate: masterRateOf(option) } : {}),
              // Its GST is read back below; the last item's is not this one's.
              ...(before?.itemId ? { gstRate: '' } : {}),
              // A new item is not the sample's material: the row stops buying for it.
              ...(lines[index]?.sampleMaterialId ? SAMPLE_UNLINKED : {}),
              ...(cat
                ? cat.parentId
                  ? { categoryId: cat.parentId, subcategoryId: cat.id }
                  : { categoryId: cat.id, subcategoryId: '' }
                : {}),
            })

            /*
             * Read back as the item list sends it: saving an item answers with
             * the item alone, while the list adds the GST its HSN code carries
             * (lib/hsn on the server). The row's tax is filled from that, as
             * for any listed item, unless somebody typed one in the meantime.
             */
            void api
              .get<{ data: Option }>(`/masters/items/${option.id}`)
              .then(({ data: full }) => {
                setItems((prev) => prev.map((it) => (it.id === full.id ? { ...it, ...full, categoryId: option.categoryId } : it)))
                if (!full.taxRate) return
                setLines((prev) =>
                  prev.map((l) =>
                    l.itemId === full.id && String(l.gstRate ?? '').trim() === ''
                      ? { ...l, gstRate: String(Number(full.taxRate!.rate)) }
                      : l
                  )
                )
              })
              // Not read: the tax box is left for the buyer, and says why.
              .catch(() => {})
          }}
        />
      )}

      {/* The order as it will print; Confirm & Save runs the form's own save, once. */}
      <PreviewConfirmDialog
        preview={preview}
        docName={serviceMode ? 'Service Purchase Order' : 'Purchase Order'}
        docType="PO"
        number={record?.poNumber}
        actionNote={previewNote(preview.value)}
        onConfirm={(mode) => save(mode)}
      >
        {(header) => <PurchaseOrderDocument data={buildPreview(header)} />}
      </PreviewConfirmDialog>
    </>,
    document.body
  )
}
