'use client'

import { newRequestId } from '@/lib/utils'
import { ordersOf, poNumbersOf } from '@/lib/grnOrders'
import { useQtyRules } from '@/lib/qtyRules'
import { QtyProblem } from '@/components/ui/QtyProblem'
import { taxOverridePayload } from './ChargeTaxDetails'
import { PurchaseChargesTable, type ChargeTableRow } from './PurchaseChargesTable'
import { PurchaseSummary } from './PurchaseSummary'
import { chargeGstLabel } from './chargeRules'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  X,
  Loader2,
  AlertCircle,
  Plus,
  Trash2,
  Download,
  TriangleAlert,
  Receipt,
  Info,
  FileText,
  Package,
  Calculator,
  MapPin,
  Percent,
  Tag,
  Copy,
} from 'lucide-react'
import { api, apiErrorMessage, ApiError, can, currentUser, masterResource, type Paginated } from '@/lib/api'
import { isAdminRole, useAccess } from '@/lib/access'
import { fetchEveryPage } from '@/lib/export'
import { PreviewConfirmDialog, usePreviewConfirm, PREVIEW_NUMBER, type PrintHeader } from '@/components/print/preview'
import { PurchaseBillDocument, type PurchaseBillPrintData } from '@/components/print/docs/PurchaseBillDocument'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
// The same panel the order and receipt forms are built from, so all three
// read as one module rather than three people's ideas of a form.
import { Section } from '@/components/purchase/PurchaseOrderDialog'
import type { NoteDoc, NoteGst, NoteIssuer } from '@/components/purchase/noteTypes'
import type { NewItem } from '@/components/purchase/NewItemDialog'
import { ExpenseHeadDialog } from '@/components/purchase/ExpenseHeadDialog'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SuggestInput } from '@/components/ui/SuggestInput'
import { StepInput } from '@/components/ui/StepInput'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'
import { ExpenseTdsPanel, type TdsChoice } from '@/components/purchase/ExpenseTdsPanel'
import { type HsnOption } from '@/components/purchase/TaxBreakdown'
import { amountInWords, chargeConfigOf, chargeSnapshot, savedChargeConfig, type ChargeMasterConfig, type ChargeTaxSnapshot, priceDocument, type ChargeGstMode, type GstSplit } from '@ld-erp/shared'
import {
  CashPaymentSection,
  cashPaymentMissing,
  cashPaymentPayload,
  emptyCashPayment,
  type CashPayment,
} from '@/components/purchase/CashPaymentSection'

/** A pack a line can be billed in: a box of 20 pcs. */
export interface BillPack {
  uomId: string
  symbol: string
  factor: number
  decimalPlaces?: number
}

export interface BillLine {
  itemId: string
  grnLineId?: string | null
  description?: string | null
  qty: number | string
  /**
   * The pack the quantity and price are in (a box of 20 pcs); empty for the
   * item's own unit. The bill stores pieces and this beside them.
   */
  uomId?: string | null
  /** The receipt's pack, for a line pulled off a receipt: it is billed in that or in pieces. */
  pack?: BillPack | null
  /** Saved lines only: what one of its pack holds. */
  uomFactor?: number | string
  /** Saved lines only: the pack's symbol. */
  uom?: { id: string; symbol: string; decimalPlaces?: number } | null
  unitPrice: number | string
  discount: number | string
  gstRate: number | string
  /** Only set when the line came from a receipt — drives the variance notes. */
  acceptedQty?: number
  pendingQty?: number
  /**
   * How much of this line's quantity was refused at the gate, carried so the
   * form can say so while it is being billed — the bill still claims the
   * whole delivery, tax invoice and all, but the rejected part of it is a
   * debit note still to be raised, not goods that reached the rack.
   */
  rejectedQty?: number
  orderedRate?: number
  /**
   * What to do about a rate that does not match the order. Only ever set on a
   * line where the two actually differ; the API refuses the bill until every
   * such line carries one.
   */
  rateAction?: 'ACCEPT' | 'DEBIT_NOTE' | null
  grnNumber?: string
  /** The PO a goods line's receipt line was on, named beside the receipt (a Book GRN receipt holds several). */
  receiptPo?: string
  /** The service order line this bills, when it came from a service order. */
  poLineId?: string | null
  /** That order's number, for the hint under the line. */
  poNumber?: string
  /**
   * An expense line's brand (profit centre; empty is shared) and department
   * (cost centre), filled from the expense head's usual department.
   */
  costCentreId?: string | null
  departmentId?: string | null
}

export interface BillCharge {
  id?: string
  sourceChargeId?: string
  taxSnapshot?: ChargeTaxSnapshot | null
  amountMode?: 'FIXED' | 'PERCENT'
  taxOverride?: ChargeTaxSnapshot
  /** Added in this form: takes today's Masters → Charges setting, never a saved row's. */
  fresh?: boolean
  chargeTypeId: string
  amount: number | string
  /** Where gstRate comes from — see resolveBillCharges on the server. */
  gstMode: ChargeGstMode
  /** The HSN / SAC code chosen when gstMode is HSN. */
  hsnCodeId: string
  gstRate: number | string
}

/** A file hanging off an order or a receipt. The bill itself holds none. */
export interface BillAttachment {
  id: string
  fileName: string
  mimeType: string | null
  sizeBytes: number
  createdAt: string
}

/**
 * Whether a saved bill is an expense — the server's rule (lib/billKind), read
 * off the bill: every line an expense head or a service order's line, never
 * received; or a job worker's bill. A goods bill booked without its receipt
 * is still a goods bill, and opens as one.
 */
export function isExpenseBill(bill: PurchaseBill): boolean {
  if (bill.jobWorkChallanId) return true
  const lines = bill.lines ?? []
  return lines.every((l) => {
    if (l.grnLine || l.grnLineId) return false
    const cat = l.item?.category
    const group = cat?.parent?.itemGroup ?? cat?.itemGroup
    return group === 'EXPENSES' || Boolean(l.poLine?.po?.isService)
  })
}

export interface PurchaseBill {
  id: string
  billNumber: string
  supplierId: string
  poId: string | null
  /** A job worker's processing bill: the job-work challan it is for. */
  jobWorkChallanId?: string | null
  supplierInvoiceNo: string | null
  supplierInvoiceDate: string | null
  billDate: string
  dueDate: string | null
  subtotal: string | number
  discountAmount: string | number
  taxableAmount: string | number
  cgst: string | number
  sgst: string | number
  igst: string | number
  tdsSection: string | null
  tdsRate: string | number | null
  tdsAmount: string | number
  tdsSectionId?: string | null
  /** Worked out from the rate (true) or typed by hand. */
  tdsAuto?: boolean
  /** Which of our places booked it. Empty is head office. */
  warehouseId?: string | null
  tdsSectionRef?: { id: string; section: string; label: string } | null
  warehouse?: { id: string; name: string; code: string } | null
  isReverseCharge: boolean
  roundOff: string | number
  totalAmount: string | number
  paidAmount: string | number
  balanceAmount: string | number
  status: string
  notes: string | null
  supplier?: {
    id: string
    name: string
    code: string
    gstin: string | null
    stateCode: string | null
    isMsme?: boolean
    creditDays?: number
  }
  po?: { id: string; poNumber: string; attachments?: BillAttachment[] } | null
  createdBy?: { id: string; name: string } | null
  createdAt?: string
  lines?: Array<
    BillLine & {
      id: string
      item?: {
        id: string
        code: string
        name: string
        hsnCode: string | null
        uom?: { symbol: string } | null
        /** Its category's group: EXPENSES marks an expense head. */
        category?: { itemGroup?: string; parent?: { itemGroup?: string } | null } | null
      } & ShadeFields
      /** The order line it bills; a service order's line is an expense. */
      poLine?: { id: string; po?: { isService?: boolean; poNumber?: string } | null } | null
      hsnCode?: string | null
      taxableValue?: string | number
      cgst?: string | number
      sgst?: string | number
      igst?: string | number
      amount?: string | number
      grnLine?: {
        id: string
        receivedQty: string
        acceptedQty: string
        rejectedQty: string
        /** Already claimed by a note raised straight off the receipt, before this bill existed. */
        rejectedNotedQty?: number
        unitRate?: string | number
        poLine?: { po: { poNumber: string } | null } | null
        grn: { id: string; grnNumber: string; attachments?: BillAttachment[] }
      } | null
    }
  >
  charges?: Array<
    BillCharge & {
      id: string
      chargeType?: { id: string; name: string } | null
      cgst?: string | number
      sgst?: string | number
      igst?: string | number
    }
  >
  payments?: Array<{
    id: string
    paymentNumber: string
    paymentDate: string
    amount: string | number
    mode: string
    referenceNo: string | null
    chequeDate: string | null
    createdBy?: { id: string; name: string } | null
  }>
  /**
   * The debit and credit notes standing against this bill.
   *
   * Cancelled and rejected ones are left out by the API — they claim nothing,
   * and a bill listing four notes of which two are void reads as though the
   * supplier is being chased twice.
   */
  adjustments?: Array<{
    id: string
    noteNumber: string
    docType: NoteDoc
    issuedBy: NoteIssuer
    gstTreatment: NoteGst
    noteDate: string
    reason: string
    reasonNote: string | null
    effect: 'REDUCES_PAYABLE' | 'INCREASES_PAYABLE'
    supplierDocNo: string | null
    taxableAmount: string | number
    totalAmount: string | number
    status: string
  }>
  /** What POSTED notes have already taken off — positive reduces the payable. */
  noteAdjustment?: string | number
}

/** An item's design and colour (ShadeFields) tell same-name fabrics apart in the picker and under the line. */
interface Option extends Partial<ChargeMasterConfig>, ShadeFields {
  /** The packs an item is bought in (a box of 20 pcs), the usual one first. */
  buyUnits?: Array<{ factor: string | number; isDefault: boolean; uom: { id: string; symbol: string; decimalPlaces?: number } }>
  id: string
  code?: string
  name: string
  gstin?: string | null
  stateCode?: string | null
  hsnCode?: string | null
  standardRate?: string | number | null
  taxRate?: { rate: string | number } | null
  /** An expense head's usual department: its lines' cost centre. */
  departmentId?: string | null
  uom?: { symbol: string } | null
  defaultGstRate?: string | number | null
  applyOnPurchase?: boolean
  /** How a new row of this charge starts its GST, and the SAC it starts from when that is HSN. */
  defaultGstMode?: ChargeGstMode
  defaultHsnCodeId?: string | null
  /** Payment to an MSME supplier falls due within 45 days by law. */
  isMsme?: boolean
  /** The terms agreed with this supplier — what the due date is counted in. */
  creditDays?: number | null
  /** The supplier's Payment Terms in Supplier Master ("30 days from bill") — what the bill starts on. */
  paymentTerms?: string | null
  /** An item's category, nested as the master sends it — what marks an expense head. */
  category?: { id: string; name: string; parentId: string | null } | null
  /** A supplier's PAN — without one, the no-PAN TDS rate applies. */
  pan?: string | null
  /** The TDS section a supplier's or an expense head's bills usually fall under. */
  tdsSectionId?: string | null
}

/** An item named in a sentence: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const nameInWords = (it: Option | null | undefined) =>
  it ? (itemShade(it) ? `${it.name} (${itemShade(it)})` : it.name) : undefined

/** A service purchase order, as much of it as a bill is filled from. */
interface ServiceOrder {
  id: string
  poNumber: string
  supplierId: string
  deliveryWarehouseId: string | null
  lines: Array<{
    id: string
    itemId: string
    description: string | null
    unitRate: string | number
    discount: string | number | null
    gstRate: string | number | null
    pendingQty: string | number
    shortClosed: boolean
  }>
}

interface Category {
  id: string
  name: string
  parentId: string | null
}

/**
 * The supplier categories an expense bill is offered: whoever sends a bill for
 * a service rather than for goods. Fabric, thread, labels and the rest are
 * billed against a receipt, not here.
 */
const EXPENSE_SUPPLIER_CATEGORIES = new Set(['SERVICE', 'TRANSPORT', 'OTHER'])

/**
 * A supplier's category, as the supplier list sends it (a plain word). Read
 * apart from `Option.category`, which on an item is the category record.
 */
const supplierCategory = (s: Option): string => {
  const c = (s as unknown as { category?: unknown }).category
  return typeof c === 'string' ? c : ''
}

/** The item-list choice that opens "new expense head" instead of picking one. */
const ADD_EXPENSE_HEAD = '__new_expense__'

/**
 * Whether a category is where expense heads live: named for expenses, or
 * filed under one that is. Read off the name so the mill sets it up in
 * Masters like any other category — no switch to find, nothing to migrate.
 */
const EXPENSE_NAME = /expense/i

interface GrnOption {
  id: string
  grnNumber: string
  status: string
  /**
   * Shaped exactly as `/purchase/grn` returns it — the supplier arrives
   * nested inside the order, not flattened onto it.
   *
   * This was written as `supplierId` once, which is not a field the API has
   * ever sent. Nothing failed loudly: the filter below read `undefined`,
   * compared it against the chosen supplier, and quietly offered no receipts
   * at all, so a bill could never be started from one.
   */
  po?: {
    id: string
    poNumber: string
    supplier?: { id: string; name: string; code?: string } | null
  } | null
  /** Every PO the receipt is against — several for a Book GRN receipt (11 Dec 2026). */
  orders?: Array<{ id: string; poNumber: string }>
  /** The receipt's own supplier, the same for one PO or several. */
  supplier?: { id: string; name: string; code?: string } | null
  /** When the lorry arrived. */
  grnDate?: string | null
  /*
   * The supplier's own delivery challan — the number printed on the note that
   * travelled with the goods.
   *
   * This is what the accounts clerk has in front of them. The supplier's
   * invoice quotes his challan numbers, never our receipt numbers, so a
   * picker that offers only GRN numbers is asking them to translate between
   * two documents in their head — which is how the wrong delivery gets
   * billed.
   */
  challanNo?: string | null
  challanDate?: string | null
  /**
   * The supplier's invoice number as the gate wrote it down.
   *
   * Caught on the receipt long before accounts book anything, which is what
   * makes it worth filtering on: the clerk is holding that invoice, and this
   * is the mill's own record of having seen it arrive.
   */
  supplierInvoiceNo?: string | null
  /** The date on that invoice, when the gate wrote that down too. */
  supplierInvoiceDate?: string | null
  /** What is still unbilled on this receipt. Sent by `/purchase/grn`. */
  billing?: {
    acceptedQty: number | string
    billedQty: number | string
    pendingQty: number | string
    /** The unbilled part priced at the rate it came in at. An estimate. */
    pendingValue?: number | string
    status?: string
  } | null
}

const emptyLine = (): BillLine => ({
  itemId: '',
  grnLineId: null,
  qty: '',
  unitPrice: '',
  discount: '0',
  gstRate: '',
})

const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

const inr = (v: number) =>
  v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * The days in a supplier's Payment Terms, for the due date (owner, 11 Dec
 * 2026 — no fixed 45 any more; the terms come from Supplier Master). A number
 * followed by "day(s)", or a term that is only a number: "30 days from bill"
 * and "30" read 30, "50% advance, balance 30 days" reads 30 (never the 50),
 * and "Advance" has no days — '' — so the due date is left for the clerk.
 */
export function daysInTerms(term: string): string {
  const t = term.trim()
  if (/^\d{1,3}$/.test(t)) return String(Number(t))
  const m = /(\d{1,3})\s*-?\s*days?\b/i.exec(t)
  return m ? String(Number(m[1])) : ''
}

/**
 * Today on this computer's calendar, as `yyyy-mm-dd`. Not `toISOString`,
 * which is UTC: before 5:30 in the morning in India that is still yesterday,
 * and a bill dated today then looked later than the day it was entered.
 */
const todayLocal = () => {
  const d = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate())
}

/** Whole days from one `yyyy-mm-dd` date to another; null if either is missing. */
const daysBetween = (from: string, to: string) => {
  const a = new Date(from + 'T00:00:00').getTime()
  const b = new Date(to + 'T00:00:00').getTime()
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.round((b - a) / 86_400_000)
}

/**
 * A date this many days later, in the `yyyy-mm-dd` a date input wants.
 *
 * Built out of the local parts rather than `toISOString`, which converts to
 * UTC first: east of Greenwich that hands back the day before, so a bill dated
 * the 28th would fall due on the 11th rather than the 12th.
 */
const addDays = (iso: string, days: number) => {
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return ''
  d.setDate(d.getDate() + days)
  const two = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate())
}

/** A receipt's supplier: its own (Book GRN, 11 Dec 2026), else its one PO's. */
const supplierOfGrn = (g: GrnOption) => g.supplier ?? g.po?.supplier ?? null

export function PurchaseBillDialog({
  open,
  onClose,
  onSaved,
  record,
  initialGrnIds,
  expense,
  cash,
  fromServiceOrder,
  forJobWork,
}: {
  open: boolean
  onClose: () => void
  /** Saved; with the server's own sentence when it has one. */
  onSaved: (message?: string) => void
  record?: PurchaseBill | null
  /**
   * Receipts to gather onto the bill the moment the form opens, for the
   * "Add bill" and "Bill together" shortcuts on the goods receipt screen.
   *
   * A list rather than one, because a supplier routinely sends one invoice
   * for a week of deliveries — which is exactly what the receipts screen
   * lets somebody tick off and send here.
   *
   * The old ERP put an "Add Bill From GRN" button beside every receipt, which
   * is how the accounts team thinks about it — the receipt is on the desk and
   * the bill is raised against it. Reaching the same place by opening Bills,
   * pressing Book Bill, picking the supplier and then finding the receipt is
   * four steps to arrive where the button already was.
   */
  initialGrnIds?: string[] | null
  /**
   * A bill with no order and no receipt behind it — electricity, rent, a
   * repair, a service. The deliveries section goes, the lines are picked from
   * expense heads rather than stock items, and each line carries its own
   * description, because "Electricity" alone does not say which month.
   */
  expense?: boolean
  /**
   * Opens an expense with "Paid now" already ticked — the bill and its
   * payment saved together. The tick is on the form either way.
   */
  cash?: boolean
  /**
   * A service purchase order to bill. Its open lines fill the bill, each tied
   * to its order line so the order counts the work as done.
   */
  fromServiceOrder?: string | null
  /**
   * A job worker's bill for the processing on one job-work challan (29 Nov
   * 2026): an expense bill from that job worker, tied to the challan — the
   * job charge, kept apart from the value of the material sent.
   */
  forJobWork?: { challanId: string; challanNumber: string; jobWorkerId: string; process: string } | null
}) {
  const isEdit = Boolean(record)
  /*
   * A line from a goods receipt is billed at its order's rate: only an Admin or
   * Super Admin may change it (owner, 12 Dec 2026). The server refuses it too.
   */
  const access = useAccess()
  const mayChangeRate = access.superAdmin || isAdminRole(access.role ?? (currentUser() as { role?: string } | null)?.role)
  const rateLocked = (line: { grnLineId?: string | null }) => Boolean(line.grnLineId) && !mayChangeRate
  const RATE_LOCKED_NOTE = 'Only an Admin or Super Admin can change this rate'
  // An existing expense bill opens as one again for editing — decided by what
  // it bills, as the lists decide it, not by whether a receipt was picked.
  const expenseMode =
    Boolean(expense) ||
    Boolean(cash) ||
    Boolean(fromServiceOrder) ||
    Boolean(forJobWork) ||
    Boolean(isEdit && record && record.lines?.length && isExpenseBill(record)) ||
    Boolean(isEdit && record?.jobWorkChallanId)

  const [suppliers, setSuppliers] = useState<Option[]>([])
  const [items, setItems] = useState<Option[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  /** The line a new expense head is being created for, if any. */
  const [newHeadFor, setNewHeadFor] = useState<number | null>(null)
  const [chargeTypes, setChargeTypes] = useState<Option[]>([])
  /** Every active HSN / SAC code, offered to a charge taken "By HSN / SAC code". */
  const [hsnCodes, setHsnCodes] = useState<HsnOption[]>([])
  const [grns, setGrns] = useState<GrnOption[]>([])
  const [companyState, setCompanyState] = useState<string | null>(null)

  const [supplierId, setSupplierId] = useState('')
  /*
   * The chosen supplier, read by its own id (12 Dec 2026). The list of
   * suppliers is the first 200 active ones by name, and a supplier past it —
   * set by a ticked receipt, an order, a job-work challan or a saved bill —
   * was not found there: no tax mode (CGST + SGST shown for every bill), no
   * payment terms, no TDS default and no PAN check. The list now only offers
   * choices; the bill reads the supplier it is for.
   */
  const [chosenSupplier, setChosenSupplier] = useState<Option | null>(null)
  useEffect(() => {
    if (!open || !supplierId) {
      setChosenSupplier(null)
      return
    }
    let cancelled = false
    masterResource<Option>('suppliers')
      .get(supplierId)
      .then((r) => !cancelled && setChosenSupplier(r.data))
      .catch(() => !cancelled && setChosenSupplier(null))
    return () => {
      cancelled = true
    }
  }, [open, supplierId])
  const [poId, setPoId] = useState<string | null>(null)
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('')
  const [supplierInvoiceDate, setSupplierInvoiceDate] = useState('')
  const [billDate, setBillDate] = useState(() => todayLocal())
  const [dueDate, setDueDate] = useState('')
  /** Payment terms in days, counted from the date on the supplier's bill. */
  /** The gap, in days, from their bill date to the due date — from the terms, or a due date typed by hand. */
  const [termDays, setTermDays] = useState('')
  /** The Payment Terms shown on the bill: the supplier's, from Supplier Master. */
  const [paymentTerm, setPaymentTerm] = useState('')
  /** The supplier whose terms were last put on this bill — so they are put on once, not on every render. */
  const termsFor = useRef<string | null>(null)
  /** "+ Add new terms": what was typed, while the small window is open. */
  const [addingTerms, setAddingTerms] = useState<string | null>(null)
  const [savingTerms, setSavingTerms] = useState(false)
  const [discountAmount, setDiscountAmount] = useState('')
  const [isReverseCharge, setIsReverseCharge] = useState(false)
  /*
   * On a goods bill, TDS and the notes box have no controls on the form any
   * more. An expense bill has its own TDS box — see `tdsSectionId` below.
   *
   * The state stays, and so does the round trip: a bill already carrying a
   * section, a rate or a note is opened with them, sends them back unchanged
   * and keeps them. Dropping the state would have made editing any older bill
   * silently strip its TDS — a tax figure quietly deleted by opening a form
   * and pressing save is about the worst thing a form can do.
   */
  const [tdsSection, setTdsSection] = useState('')
  const [tdsRate, setTdsRate] = useState('')
  const [notes, setNotes] = useState('')
  /** Why a rate above the order was agreed. Asked for once, not per line. */
  const [rateVarianceReason, setRateVarianceReason] = useState('')
  const [lines, setLines] = useState<BillLine[]>([emptyLine()])
  const [charges, setCharges] = useState<BillCharge[]>([])
  /**
   * Which order's charges were carried onto the bill, so they can be checked.
   *
   * Kept as the order rather than as a sentence because the wording has to
   * change if a receipt from a second order joins the bill later: the
   * carried charges then sit on a bill with no single order, and the next
   * bill for the first order would be offered the same charges again.
   */
  const [chargeNote, setChargeNote] = useState<{ poId: string; poNumber: string } | null>(null)
  /** Which of our places booked it — "Location" on the old expense form. */
  const [warehouseId, setWarehouseId] = useState('')
  const [warehouses, setWarehouses] = useState<Array<{ id: string; name: string }>>([])
  /*
   * TDS on an expense bill: the section, whether the amount is worked out
   * from its rate (the old form's "Auto cal") or typed, and the typed figure.
   */
  const [tdsSectionId, setTdsSectionId] = useState('')
  const [tdsAuto, setTdsAuto] = useState(true)
  const [tdsTyped, setTdsTyped] = useState('')
  const [tdsSections, setTdsSections] = useState<TdsChoice[]>([])
  const [yearSoFar, setYearSoFar] = useState<{ taxable: number; bills: number; year: string } | null>(
    null
  )
  /**
   * Whether somebody chose the TDS section themselves. Until they do it follows
   * the supplier and the expense heads; after, it is theirs.
   */
  const tdsChosen = useRef(false)
  /**
   * "Paid now": the expense was settled on the spot, so the payment is saved
   * with the bill and it lands Paid. One form for both, rather than the old
   * ERP's two buttons for the same bill.
   */
  const [payNow, setPayNow] = useState(false)
  /** How it was paid, when it was paid now. */
  const [payment, setPayment] = useState<CashPayment>(() =>
    emptyCashPayment(todayLocal())
  )
  /** The service order being billed, by number, for the title. */
  const [serviceOrderNo, setServiceOrderNo] = useState<string | null>(null)

  /*
   * The three boxes over the delivery list, and the only state they keep.
   *
   * They narrow what the list shows; they are not part of the bill and none
   * of them is sent anywhere. Kept as plain values rather than derived,
   * because "no filter" and "filtered to the only option there is" have to
   * stay tellable apart — deriving them would silently re-pick a filter the
   * clerk had just cleared.
   */
  const [filterPo, setFilterPo] = useState('')
  const [filterBill, setFilterBill] = useState('')
  const [filterGrn, setFilterGrn] = useState('')
  /*
   * Whether the list is open with no filter on it.
   *
   * The table starts folded: a bill is raised against a delivery somebody is
   * holding the paperwork for, so the question is always "which one is this",
   * never "what is there". One press opens it anyway, because a clerk who has
   * lost the challan number still has to be able to look.
   */
  const [showAllReceipts, setShowAllReceipts] = useState(false)

  const [loadingReceipts, setLoadingReceipts] = useState(false)
  /** How many receipts the server holds for this supplier, page or no page. */
  const [receiptTotal, setReceiptTotal] = useState(0)

  const [pulling, setPulling] = useState(false)
  const [saving, setSaving] = useState(false)
  const qtyRules = useQtyRules()
  const [error, setError] = useState<string | null>(null)
  /*
   * Book bill / Book & pay / Save changes no longer save straight away (5 Dec
   * 2026): the form's own checks run, then the bill is shown exactly as it will
   * print, and only Confirm & Save there runs `save` — every path, new or edit,
   * goods bill, expense or cash expense.
   */
  const preview = usePreviewConfirm()
  // One per opening: a double press or a retry books one bill (owner, 11 Dec 2026). The window
  // stays mounted while shut, so a fresh one is made each time it opens — reusing it booked
  // nothing for the second bill of a visit (final review, 12 Dec 2026).
  const requestIdRef = useRef(newRequestId())
  /** Every PO the receipts pulled onto this bill are against: the header names one only when there is one. */
  const ordersOnBill = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!open) return
    requestIdRef.current = newRequestId()
    ordersOnBill.current = new Set()
  }, [open])
  /*
   * Their bill number already on a bill of this supplier, said before Preview
   * (owner, 11 Dec 2026: no duplicate bill). The save checks again.
   */
  const [invoiceTaken, setInvoiceTaken] = useState<string | null>(null)
  useEffect(() => {
    const no = supplierInvoiceNo.trim()
    if (!supplierId || !no) {
      setInvoiceTaken(null)
      return
    }
    let gone = false
    const t = setTimeout(() => {
      api
        .get<{ data: { billNumber: string } | null }>(
          `/purchase/bills/invoice-check?supplierId=${supplierId}&invoiceNo=${encodeURIComponent(no)}${record?.id ? `&exceptBillId=${record.id}` : ''}`,
        )
        .then((r) => !gone && setInvoiceTaken(r.data?.billNumber ?? null))
        .catch(() => {})
    }, 400)
    return () => {
      gone = true
      clearTimeout(t)
    }
  }, [supplierId, supplierInvoiceNo, record?.id])

  useEffect(() => {
    if (!open) return
    setSupplierId(record?.supplierId ?? '')
    setPoId(record?.poId ?? null)
    setSupplierInvoiceNo(record?.supplierInvoiceNo ?? '')
    setSupplierInvoiceDate(record?.supplierInvoiceDate?.slice(0, 10) ?? '')
    setBillDate(record?.billDate?.slice(0, 10) ?? todayLocal())
    // An existing bill keeps the due date it was saved with, and its terms
    // read back as the days between its bill date and that due date.
    setDueDate(record?.dueDate?.slice(0, 10) ?? '')
    {
      const saved = daysBetween(
        record?.supplierInvoiceDate?.slice(0, 10) ?? '',
        record?.dueDate?.slice(0, 10) ?? ''
      )
      setTermDays(saved !== null && saved >= 0 ? String(saved) : '')
    }
    // A saved bill keeps its own due date: its supplier's terms are shown, not put on it again.
    setPaymentTerm('')
    termsFor.current = record?.supplierId ?? null
    setAddingTerms(null)
    setDiscountAmount(num(record?.discountAmount) > 0 ? String(record?.discountAmount) : '')
    setIsReverseCharge(record?.isReverseCharge ?? false)
    setTdsSection(record?.tdsSection ?? '')
    setTdsRate(num(record?.tdsRate) > 0 ? String(record?.tdsRate) : '')
    setNotes(record?.notes ?? '')
    setWarehouseId(record?.warehouseId ?? '')
    setTdsSectionId(record?.tdsSectionId ?? '')
    setTdsAuto(record?.tdsAuto ?? true)
    setTdsTyped(record && record.tdsAuto === false ? String(record.tdsAmount) : '')
    // A saved bill's section was somebody's choice; a new one follows the supplier.
    tdsChosen.current = Boolean(record)
    setYearSoFar(null)
    setPayment(emptyCashPayment(record?.billDate?.slice(0, 10) ?? todayLocal()))
    setServiceOrderNo(null)
    setPayNow(Boolean(cash) && !record)
    setRateVarianceReason('')
    setFilterPo('')
    setFilterBill('')
    setFilterGrn('')
    setShowAllReceipts(false)
    autoBillNo.current = null
    setLines(
      record?.lines?.length
        ? record.lines.map((l) => ({
            itemId: l.itemId,
            grnLineId: l.grnLineId ?? null,
            poLineId: l.poLineId ?? null,
            description: l.description ?? '',
            // Saved in pieces; reopened in the pack it was billed in.
            qty: String(Math.round((num(l.qty) / (num(l.uomFactor ?? 1) || 1)) * 1000) / 1000),
            uomId: l.uomId ?? null,
            pack: l.uomId && l.uom ? { uomId: l.uomId, symbol: l.uom.symbol, factor: num(l.uomFactor ?? 1) || 1, decimalPlaces: l.uom.decimalPlaces } : null,
            unitPrice: String(l.unitPrice),
            discount: String(l.discount ?? 0),
            gstRate: String(l.gstRate ?? ''),
            acceptedQty: l.grnLine ? num(l.grnLine.acceptedQty) : undefined,
            grnNumber: l.grnLine?.grn?.grnNumber,
            receiptPo: l.grnLine?.poLine?.po?.poNumber,
            costCentreId: l.costCentreId ?? null,
            departmentId: l.departmentId ?? null,
          }))
        : [freshLine()]
    )
    /*
     * Each charge's GST as saved — except a charge saved before 13 Nov 2026
     * (gstMode missing or NONE, from the migration's backfill) that still
     * carries a real rate from before 6 Nov, when GST was already added on
     * top. That rate is read back as Manual rather than silently as None, so
     * resaving the bill without touching it keeps it, instead of a hidden
     * rate being dropped the moment anything is saved.
     */
    setCharges(
      record?.charges?.map((c) => ({
        chargeTypeId: c.chargeTypeId,
        amount: String(savedChargeConfig(c).inputAmount),
        sourceChargeId: c.id, taxSnapshot: savedChargeConfig(c), amountMode: savedChargeConfig(c).amountMode,
        gstMode:
          c.gstMode === 'HSN' || c.gstMode === 'MANUAL' ? c.gstMode : Number(c.gstRate ?? 0) > 0 ? 'MANUAL' : 'NONE',
        hsnCodeId: c.hsnCodeId ?? '',
        gstRate: Number(c.gstRate ?? 0) > 0 ? String(Number(c.gstRate)) : '',
      })) ?? []
    )
    setChargeNote(null)
    setError(null)
  }, [open, record])

  /*
   * Gathers the receipt the shortcut arrived with, once and once only.
   *
   * Waits for the receipt list to load, because the picker below is driven by
   * it and a bill that filled itself in while the box beside it still read
   * "choose a receipt" would look broken. The ref stops a re-render pulling
   * the same receipt twice, which the form would rightly refuse as a
   * duplicate.
   */
  /*
   * What is on the bill, readable without waiting for a render.
   *
   * Gathering several receipts in one go calls the puller in a loop, and
   * every call in that loop closes over the same render's `lines` and
   * `supplierId`. The second receipt would therefore be checked against a
   * bill it could not see the first one on — no duplicate caught, no
   * supplier compared. These carry the running truth instead.
   */
  const linesRef = useRef(lines)
  const supplierIdRef = useRef(supplierId)
  useEffect(() => {
    linesRef.current = lines
  }, [lines])
  useEffect(() => {
    supplierIdRef.current = supplierId
  }, [supplierId])


  const autoPulled = useRef<string | null>(null)
  useEffect(() => {
    if (!open || record || !initialGrnIds?.length) return
    // Keyed on the ids themselves, so a parent handing over a freshly built
    // array on every render does not gather the same receipts again.
    const key = initialGrnIds.join(',')
    if (autoPulled.current === key) return
    if (!grns.length) return

    autoPulled.current = key
    // Read together, then checked and added in order in one pass (pullReceipts).
    void pullReceipts(initialGrnIds)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record, initialGrnIds, grns])

  useEffect(() => {
    if (!open) autoPulled.current = null
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false

    void Promise.all([
      masterResource<Option>('suppliers').list({ limit: 500, active: true }),
      // Every item, not the first page: one item per design and colour fills 200 fast.
      everyItem<Option>({ active: true }),
      masterResource<Option>('charge-types')
        .list({ limit: 100, active: true })
        .catch(() => null),
      // Offered to a charge taken "By HSN / SAC code". Failing to load them
      // costs that one choice, not the form.
      masterResource<HsnOption>('hsn-codes')
        .list({ limit: 500, active: true })
        .catch(() => null),
      api
        .get<{ success: boolean; data: { stateCode: string | null } }>('/settings/company')
        .catch(() => null),
    ]).then(([s, i, c, hc, co]) => {
      if (cancelled) return
      setSuppliers((s as Paginated<Option>).data)
      setItems(i)
      // The charge master may have no screen yet; a bill without freight is
      // still a bill, so this degrades rather than breaking the form.
      setChargeTypes(
        c ? (c as Paginated<Option>).data.filter((x) => x.applyOnPurchase !== false) : []
      )
      setHsnCodes(hc ? (hc as Paginated<HsnOption>).data : [])
      setCompanyState(co?.data?.stateCode ?? null)
    })

    return () => {
      cancelled = true
    }
  }, [open])

  // Brands and departments, for an expense line's two tags. Only an expense bill asks.
  const [tagBrands, setTagBrands] = useState<Array<{ id: string; name: string }>>([])
  const [tagDepartments, setTagDepartments] = useState<Array<{ id: string; name: string }>>([])
  useEffect(() => {
    if (!open || !expenseMode) return
    let cancelled = false
    void Promise.all([
      api.get<{ data: Array<{ id: string; name: string; isActive: boolean; brand?: { type?: string } | null }> }>('/accounts/cost-centres').catch(() => ({ data: [] })),
      api.get<{ data: Array<{ id: string; name: string; isActive?: boolean }> }>('/masters/departments?limit=200&active=true&sort=name&order=asc').catch(() => ({ data: [] })),
    ]).then(([c, d]) => {
      if (cancelled) return
      setTagBrands(c.data.filter((x) => x.isActive && x.brand?.type !== 'CUSTOM'))
      setTagDepartments(d.data.filter((x) => x.isActive !== false))
    })
    return () => {
      cancelled = true
    }
  }, [open, expenseMode])

  // Categories, for telling expense heads from stock items: an expense bill
  // offers only the heads, and a goods bill leaves them out.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    // Every page: expense heads filed past the first 200 categories must still be told apart, or they
    // are hidden and their department and brand boxes go — a line saved without a department (audit M1).
    fetchEveryPage<Category>((page) => `/masters/item-categories?limit=200&active=true&page=${page}`)
      .then((r) => {
        if (!cancelled) setCategories(r.rows)
      })
      .catch(() => {
        // Without them every item is simply listed together.
      })
    return () => {
      cancelled = true
    }
  }, [open])

  // Locations, for the expense bill's "Location" box.
  useEffect(() => {
    if (!open || !expenseMode) return
    let cancelled = false
    masterResource<{ id: string; name: string }>('warehouses')
      .list({ limit: 100, active: true })
      .then((r) => {
        if (!cancelled) setWarehouses(r.data)
      })
      .catch(() => {
        // Head office alone is still an answer.
      })
    return () => {
      cancelled = true
    }
  }, [open, expenseMode])

  /*
   * The TDS sections with the rate in force on the bill's date — asked again
   * when the date moves, because a rate changes from a date and the bill is
   * worked out at the one that applied on its own day.
   */
  useEffect(() => {
    if (!open || !expenseMode) return
    let cancelled = false
    api
      .get<{ data: TdsChoice[] }>(`/purchase/tds/sections?date=${billDate}`)
      .then((r) => {
        if (!cancelled) setTdsSections(r.data)
      })
      .catch(() => {
        if (!cancelled) setTdsSections([])
      })
    return () => {
      cancelled = true
    }
  }, [open, expenseMode, billDate])

  // A cash expense is paid the day it is booked, unless somebody says otherwise.
  useEffect(() => {
    if (payNow) setPayment((p) => ({ ...p, paymentDate: billDate }))
  }, [payNow, billDate])

  const expenseCategoryIds = useMemo(() => {
    const named = new Set(categories.filter((c) => EXPENSE_NAME.test(c.name)).map((c) => c.id))
    for (const c of categories) if (c.parentId && named.has(c.parentId)) named.add(c.id)
    return named
  }, [categories])
  /** The top-level "Expenses" category, where a new head is filed by default. */
  const expenseCategory =
    categories.find((c) => !c.parentId && EXPENSE_NAME.test(c.name)) ??
    categories.find((c) => EXPENSE_NAME.test(c.name))
  /** The top of the expense tree, and the groups filed under it. */
  const expenseTop = expenseCategory?.parentId
    ? (categories.find((c) => c.id === expenseCategory.parentId) ?? expenseCategory)
    : (expenseCategory ?? null)
  const expenseGroups = expenseTop ? categories.filter((c) => c.parentId === expenseTop.id) : []
  const isExpenseHead = (it?: Option | null) =>
    Boolean(
      it?.category &&
      (expenseCategoryIds.has(it.category.id) ||
        (it.category.parentId != null && expenseCategoryIds.has(it.category.parentId)))
    )
  const expenseHeads = useMemo(
    () => items.filter((it) => isExpenseHead(it)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, expenseCategoryIds]
  )

  /**
   * The choices in a line's item picker. On an expense bill only the expense
   * heads are offered, with a way to add one — fabric and trims come in on a
   * goods receipt, not here. Every item is still offered while the mill has no
   * expense heads at all, so a bill can be booked before they are set up, and
   * a line already holding some other item (an older bill) keeps it listed.
   */
  const itemChoices = (currentId?: string) => {
    const others = items.filter(
      (it) => !isExpenseHead(it) && (expenseHeads.length === 0 || it.id === currentId)
    )
    return expenseMode ? (
      <>
        <option value="">Select...</option>
        {expenseHeads.length > 0 && (
          <optgroup label="Expense heads">
            {expenseHeads.map((it) => (
              <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
                {it.code ? `${it.code} — ${it.name}` : it.name}
              </option>
            ))}
          </optgroup>
        )}
        <option value={ADD_EXPENSE_HEAD}>+ Add a new expense head…</option>
        {others.length > 0 && (
          <optgroup label="Other items">
            {others.map((it) => (
              <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
                {it.code ? `${it.code} — ${it.name}` : it.name}
              </option>
            ))}
          </optgroup>
        )}
      </>
    ) : (
      <>
        <option value="">Select...</option>
        {/* A fabric's design and colour under its name: typing 1164 finds it.
          Purchase Bills books purchases only: the expense heads belong to
          the Expenses screen, and offering them here is what filed goods
          and expenses into each other's lists. A line already holding one
          (an older bill) keeps it listed. */}
        {items.filter((it) => !isExpenseHead(it) || it.id === currentId).map((it) => (
          <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
            {it.code ? `${it.code} — ${it.name}` : it.name}
          </option>
        ))}
      </>
    )
  }

  /** A fresh line: one of whatever it is, on an expense bill — a month's electricity is one. */
  const freshLine = (): BillLine => (expenseMode ? { ...emptyLine(), qty: '1' } : emptyLine())

  /**
   * The deliveries waiting to be billed, asked for again whenever the
   * supplier changes.
   *
   * It used to be one call on open, for the hundred most recent receipts in
   * the mill, filtered down to this supplier's on the screen. That is fine
   * while the mill has seven and quietly wrong once it has thousands: the
   * supplier's oldest unbilled delivery — which is precisely the one nobody
   * has got round to and the one he is chasing — falls off the end of the
   * page and the picker shows no sign that anything is missing. Asking the
   * server for his receipts bounds the list by the only thing that matters.
   *
   * `total` is kept so the strip below can say when even that was more than
   * one page. A picker that silently shows a subset is worse than one that
   * admits it.
   */
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoadingReceipts(true)
    api
      .get<Paginated<GrnOption>>(
        // unbilled=1: the server keeps only receipts with something left to bill,
        // so older unbilled deliveries are not pushed out by billed ones.
        `/purchase/grn?limit=100&unbilled=1${supplierId ? `&supplierId=${supplierId}` : ''}`
      )
      .then((r) => {
        if (cancelled) return
        setGrns(r.data ?? [])
        setReceiptTotal(r.pagination?.total ?? r.data?.length ?? 0)
      })
      .catch(() => {
        // Left as it was rather than emptied. A failed refresh should not
        // take the rows somebody has already ticked off the screen.
        if (!cancelled) setReceiptTotal(0)
      })
      .finally(() => {
        if (!cancelled) setLoadingReceipts(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, supplierId])

  /*
   * A filter cannot outlive the list it was picked from.
   *
   * Ticking a receipt settles the supplier, which fetches that supplier's
   * receipts, which can leave all three boxes pointing at numbers no longer
   * on the list. A `<select>` whose value matches none of its options renders
   * blank — so the box would read as cleared while still filtering the table
   * down to nothing, and the clerk would be looking at an empty list with no
   * filter on screen to explain it.
   */
  useEffect(() => {
    if (filterPo && !grns.some((g) => ordersOf(g).some((o) => o.id === filterPo))) setFilterPo('')
    if (filterBill && !grns.some((g) => (g.supplierInvoiceNo ?? '') === filterBill)) {
      setFilterBill('')
    }
    if (filterGrn && !grns.some((g) => g.id === filterGrn)) setFilterGrn('')
  }, [grns, filterPo, filterBill, filterGrn])

  // Escape closes this window only — not the ones behind it.
  useEscape(onClose, open)
  // Tab goes round inside the form, and focus goes back to the button that opened it.
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open)
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open])

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  /**
   * The packs a line can be in: for a line off a receipt, the receipt's pack
   * (or pieces); for a line typed by hand, the packs the item is bought in.
   */
  const packsOf = (line: BillLine): BillPack[] => {
    if (line.grnLineId) return line.pack ? [line.pack] : []
    return (itemById.get(line.itemId)?.buyUnits ?? []).map((u) => ({ uomId: u.uom.id, symbol: u.uom.symbol, factor: Number(u.factor), decimalPlaces: u.uom.decimalPlaces }))
  }
  const packOfLine = (line: BillLine) => (line.uomId ? (packsOf(line).find((p) => p.uomId === line.uomId) ?? null) : null)
  /** The line's quantity in the item's own unit: 2 boxes of 20 is 40 pcs. */
  const pcsOf = (line: BillLine) => num(line.qty) * (packOfLine(line)?.factor ?? 1)
  /** 2.5 boxes: checked against the pack it is typed in, else the item's own unit. */
  const lineQtyProblem = (line: BillLine) => {
    const p = packOfLine(line)
    return qtyRules.placesProblem(line.qty, p ? { uom: { symbol: p.symbol, decimalPlaces: p.decimalPlaces ?? null } } : itemById.get(line.itemId))
  }
  /**
   * Switching a line between its pack and pieces converts the quantity and
   * the price together, so its value stays as it was: 2 boxes at ₹99 become
   * 40 pcs at ₹4.95.
   */
  const switchUnit = (i: number, uomId: string | null) => {
    const line = lines[i]
    const from = packOfLine(line)?.factor ?? 1
    const to = uomId ? (packsOf(line).find((p) => p.uomId === uomId)?.factor ?? 1) : 1
    const q = num(line.qty)
    const r = num(line.unitPrice)
    setLine(i, {
      uomId,
      ...(q > 0 ? { qty: String(Math.round(((q * from) / to) * 1000) / 1000) } : {}),
      ...(r > 0 ? { unitPrice: String(Math.round(((r / from) * to) * 100) / 100) } : {}),
    })
  }
  /** Under a quantity box: the unit it is in — a choice when there is a pack — and what it comes to. */
  const unitPicker = (line: BillLine, i: number) => {
    const own = itemById.get(line.itemId)?.uom?.symbol ?? ''
    const packs = packsOf(line)
    const pack = packOfLine(line)
    if (!line.itemId) return null
    return (
      <div className="text-muted-foreground mt-0.5 text-right text-[10px]">
        {packs.length ? (
          <select
            className="form-input h-6 w-full py-0 text-[10px]"
            value={line.uomId ?? ''}
            onChange={(e) => switchUnit(i, e.target.value || null)}
            aria-label={`Line ${i + 1} unit`}
          >
            <option value="">{own}</option>
            {packs.map((p) => (
              <option key={p.uomId} value={p.uomId}>
                {p.symbol} ({p.factor.toLocaleString('en-IN')})
              </option>
            ))}
          </select>
        ) : (
          own
        )}
        {pack && num(line.qty) > 0 && (
          <p>
            = {Number(pcsOf(line).toFixed(3)).toLocaleString('en-IN')} {own}
          </p>
        )}
      </div>
    )
  }
  // The supplier the bill is for: read by its id; the list's copy only until that read is back.
  const supplier = chosenSupplier?.id === supplierId ? chosenSupplier : suppliers.find((s) => s.id === supplierId)
  // The box offers the chosen supplier too, when the list (its first 200) does not reach it.
  const offered = supplier && !suppliers.some((s) => s.id === supplier.id) ? [...suppliers, supplier] : suppliers
  /*
   * Who the supplier box offers. An expense bill lists only service, transport
   * and other suppliers, kept apart from the material ones; a bill already
   * made out to some other supplier keeps that one listed.
   */
  const supplierChoices = expenseMode
    ? offered.filter(
        (s) => EXPENSE_SUPPLIER_CATEGORIES.has(supplierCategory(s)) || s.id === supplierId
      )
    : offered

  /*
   * The payment due date: the date on the supplier's bill plus the days in
   * their Payment Terms (from Supplier Master; no fixed 45 since 11 Dec 2026).
   * Only ever from their bill date — never from the day the bill is entered
   * (billDate), which is our date, not theirs. With no bill date, or terms
   * without days ("Advance"), the box is left for the clerk.
   *
   * Worked out when the bill date or the terms change, not on every render, so
   * a saved bill reopens on the due date it was saved with.
   */
  const dueFor = (invoiceDate: string, days: string) =>
    invoiceDate && days.trim() !== '' ? addDays(invoiceDate, num(days)) : ''

  /** Their bill date changed: the due date follows it, at the same gap — or stays as typed when there is none. */
  const changeInvoiceDate = (date: string) => {
    setSupplierInvoiceDate(date)
    if (termDays.trim() !== '') setDueDate(dueFor(date, termDays))
  }

  /** The Payment Terms changed: the due date follows their days, or is cleared for the clerk when they have none. */
  const changeTerm = (term: string) => {
    setPaymentTerm(term)
    const days = daysInTerms(term)
    setTermDays(days)
    if (supplierInvoiceDate) setDueDate(dueFor(supplierInvoiceDate, days))
  }

  /*
   * The supplier's Payment Terms, put on the bill when the supplier is set —
   * by its box, a ticked delivery, an order or a job-work receipt alike. Once
   * per supplier: a saved bill opening keeps its own due date (only the terms
   * are shown), and a supplier set again does not undo a due date typed since.
   */
  useEffect(() => {
    if (!open) return
    // Read by its id (see chosenSupplier): a supplier past the list's first 200 has terms too.
    const s = chosenSupplier?.id === supplierId ? chosenSupplier : suppliers.find((x) => x.id === supplierId)
    if (!supplierId || !s) {
      setPaymentTerm('')
      if (!supplierId) termsFor.current = null
      return
    }
    const term = s.paymentTerms?.trim() ?? ''
    if (termsFor.current === supplierId) {
      setPaymentTerm(term)
      return
    }
    termsFor.current = supplierId
    changeTerm(term)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, supplierId, suppliers, chosenSupplier])

  /** "+ Add new terms": saved as the supplier's Payment Terms in Supplier Master, then put on this bill. */
  const saveTerms = async (term: string) => {
    if (!supplierId) return
    setSavingTerms(true)
    try {
      const res = await api.patch<{ data: { paymentTerms: string } }>(
        `/purchase/bills/supplier-terms/${supplierId}`,
        { paymentTerms: term }
      )
      const saved = res.data.paymentTerms
      setSuppliers((prev) => prev.map((x) => (x.id === supplierId ? { ...x, paymentTerms: saved } : x)))
      // The supplier the bill reads (by its id) takes the new terms too, or it would put the old ones back.
      setChosenSupplier((prev) => (prev && prev.id === supplierId ? { ...prev, paymentTerms: saved } : prev))
      changeTerm(saved)
      setAddingTerms(null)
    } catch (err) {
      setAddingTerms(null)
      setError(err instanceof ApiError ? err.message : 'Could not save the payment terms.')
    } finally {
      setSavingTerms(false)
    }
  }

  /*
   * A due date typed by hand — an extension agreed on the phone, say. The gap
   * follows it (19 Dec on a 4 Nov bill is 45 days), so a later change to the
   * bill date keeps the same agreed gap. The Payment Terms shown stay the
   * supplier's.
   */
  const changeDueDate = (date: string) => {
    setDueDate(date)
    const days = supplierInvoiceDate && date ? daysBetween(supplierInvoiceDate, date) : null
    if (days !== null && days >= 0) setTermDays(String(days))
  }

  /*
   * The TDS section follows the bill until somebody picks one: the supplier's
   * usual section first — it is what tells a company from an individual —
   * then the first expense head that has one.
   */
  const headSection =
    lines.map((l) => itemById.get(l.itemId)?.tdsSectionId).find((id): id is string => Boolean(id)) ?? ''
  useEffect(() => {
    if (!open || !expenseMode || tdsChosen.current) return
    const pick = supplier?.tdsSectionId || headSection || ''
    // A usual section that has since been retired is not offered.
    if (pick && !tdsSections.some((s) => s.id === pick)) return
    setTdsSectionId(pick)
  }, [open, expenseMode, supplier?.tdsSectionId, headSection, tdsSections])

  // What this supplier has billed so far this year, for the TDS limits.
  useEffect(() => {
    if (!open || !expenseMode || !supplierId) {
      setYearSoFar(null)
      return
    }
    let cancelled = false
    const qs = new URLSearchParams({ supplierId, date: billDate })
    if (tdsSectionId) qs.set('sectionId', tdsSectionId)
    if (record?.id) qs.set('excludeBillId', record.id)
    api
      .get<{ data: { taxable: number; bills: number; year: string } }>(
        `/purchase/tds/year-to-date?${qs}`
      )
      .then((r) => {
        if (!cancelled) setYearSoFar(r.data)
      })
      .catch(() => {
        if (!cancelled) setYearSoFar(null)
      })
    return () => {
      cancelled = true
    }
  }, [open, expenseMode, supplierId, billDate, tdsSectionId, record?.id])

  /*
   * Billing a service order: its open lines fill the bill, each tied to its
   * order line so the order counts the work as done. Once per opening.
   */
  const pulledOrder = useRef<string | null>(null)
  // A job worker's bill for a challan: the job worker, and a note naming the challan.
  useEffect(() => {
    if (!open || record || !forJobWork) return
    setSupplierId(forJobWork.jobWorkerId)
    setNotes((n) => n || `Processing (${forJobWork.process}) on ${forJobWork.challanNumber}`)
  }, [open, record, forJobWork])
  /** Each order's number by its id, for the note when its charges are carried over. */
  const poNumbers = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    if (!open) {
      pulledOrder.current = null
      return
    }
    if (record || !fromServiceOrder || pulledOrder.current === fromServiceOrder) return
    pulledOrder.current = fromServiceOrder
    void (async () => {
      try {
        const res = await api.get<{ data: ServiceOrder }>(`/purchase/orders/${fromServiceOrder}`)
        const po = res.data
        setServiceOrderNo(po.poNumber)
        setSupplierId(po.supplierId)
        poNumbers.current.set(po.id, po.poNumber)
        setPoId(po.id)
        if (po.deliveryWarehouseId) setWarehouseId(po.deliveryWarehouseId)
        const left = po.lines.filter((l) => !l.shortClosed && Number(l.pendingQty) > 0)
        if (!left.length) {
          setError(`Everything on ${po.poNumber} has already been billed.`)
          return
        }
        setLines(
          left.map((l) => ({
            itemId: l.itemId,
            grnLineId: null,
            poLineId: l.id,
            poNumber: po.poNumber,
            description: l.description ?? '',
            qty: String(Number(l.pendingQty)),
            unitPrice: String(l.unitRate),
            discount: String(l.discount ?? 0),
            gstRate: String(l.gstRate ?? ''),
            pendingQty: Number(l.pendingQty),
          }))
        )
      } catch (err) {
        setError(apiErrorMessage(err, 'Could not read that service order.'))
      }
    })()
  }, [open, record, fromServiceOrder])

  /*
   * The order's charges, carried onto its bill.
   *
   * Freight, packing or dyeing agreed on the purchase order is normally on
   * the supplier's bill too, at the GST rate the order gave it, so a new bill
   * against an order starts with whatever of those charges no earlier bill
   * has claimed yet. Only when the bill has no charges of its own, once per
   * order each time the form is opened — taking a carried charge off is not
   * undone by the next receipt — and never on an expense bill with no order.
   * The figures are a starting point: the note asks for them to be checked
   * against the paper bill, which is what is actually being booked.
   */
  const chargesPulledFor = useRef<Set<string>>(new Set())
  const chargesRef = useRef(charges)
  useEffect(() => {
    chargesRef.current = charges
  }, [charges])
  useEffect(() => {
    if (!open) {
      chargesPulledFor.current = new Set()
      /*
       * The form stays loaded while it is shut, so the order of the last bill
       * would otherwise still be here when it next opens — and this effect
       * runs before the opening reset gets to clear it. That stale run would
       * either mark the order as done (so its charges are not carried the
       * second time) or fetch them onto an unrelated new bill.
       */
      setPoId(null)
      return
    }
    if (record || !poId || chargesPulledFor.current.has(poId)) return
    chargesPulledFor.current.add(poId)
    const hasCharges = () => chargesRef.current.some((c) => c.chargeTypeId || num(c.amount) > 0)
    if (hasCharges()) return
    const forPo = poId
    // Turned off if the form is shut, or the bill's order changes, before
    // the answer comes back — its charges then belong to nothing on screen.
    let live = true
    let done = false
    void api
      .get<{
        success: boolean
        data: Array<{
          sourceChargeId?: string
          amountMode?: 'FIXED' | 'PERCENT'
          taxSnapshot?: ChargeTaxSnapshot | null
          chargeTypeId: string
          name: string
          amount: number | string
          gstMode?: ChargeGstMode | null
          hsnCodeId?: string | null
          gstRate: number | string
        }>
      }>(`/purchase/orders/${forPo}/unbilled-charges`)
      .then((res) => {
        done = true
        if (!live) return
        const rows = res.data.filter((c) => num(c.amount) > 0)
        // Somebody may have typed a charge in while this was on its way.
        if (!rows.length || hasCharges()) return
        // The order's own GST for each charge — see the note on the record
        // load above for why a legacy nonzero rate reads back as Manual.
        setCharges(
          rows.map((c) => ({
            chargeTypeId: c.chargeTypeId,
            amount: String(c.amount),
            sourceChargeId: c.sourceChargeId, taxSnapshot: savedChargeConfig(c), amountMode: c.amountMode ?? 'FIXED',
            gstMode:
              c.gstMode === 'HSN' || c.gstMode === 'MANUAL' ? c.gstMode : Number(c.gstRate ?? 0) > 0 ? 'MANUAL' : 'NONE',
            hsnCodeId: c.hsnCodeId ?? '',
            gstRate: Number(c.gstRate ?? 0) > 0 ? String(Number(c.gstRate)) : '',
          }))
        )
        setChargeNote({
          poId: forPo,
          poNumber: poNumbers.current.get(forPo) ?? 'the purchase order',
        })
      })
      // Quietly: the charges can still be added by hand.
      .catch(() => {
        done = true
      })
    return () => {
      live = false
      // An answer that never landed has not carried anything, so the order
      // may be tried again if it comes back.
      if (!done) chargesPulledFor.current.delete(forPo)
    }
  }, [open, record, poId])

  /**
   * The receipts already gathered onto this bill, in order, without repeats.
   *
   * Drives the wording around the picker: the box has to say whether pressing
   * it starts the bill or adds to it, and somebody halfway through gathering a
   * week of deliveries needs to see which ones are already on.
   */
  const billedReceipts = useMemo(
    () => [...new Set(lines.map((l) => l.grnNumber).filter(Boolean))] as string[],
    [lines]
  )

  const billedSet = useMemo(() => new Set(billedReceipts), [billedReceipts])

  /**
   * Every delivery this bill could be for — the ones already on it first,
   * then the rest still waiting.
   *
   * A dropdown picked one at a time hid the thing that matters most here: a
   * supplier's single invoice routinely covers a week of deliveries. Nobody
   * was told that, so everybody assumed one bill meant one delivery and rang
   * to ask. A list you tick says it without a word.
   */
  const receiptChoices = useMemo(() => {
    const mine = grns.filter(
      (g) =>
        g.status !== 'CANCELLED' &&
        (billedSet.has(g.grnNumber) ||
          ((!supplierId || supplierOfGrn(g)?.id === supplierId) &&
            // Nothing left to bill is nothing to offer — ticking it only ever
            // produced "already billed".
            (g.billing == null || Number(g.billing.pendingQty) > 0)))
    )
    // The ones on the bill first, then newest first — like the Goods Receipt list (owner, 12 Dec 2026:
    // oldest first put a receipt booked today last, under the fold, where nobody found it).
    return [...mine].sort(
      (a, b) =>
        Number(billedSet.has(b.grnNumber)) - Number(billedSet.has(a.grnNumber)) ||
        new Date(b.grnDate ?? 0).getTime() - new Date(a.grnDate ?? 0).getTime() ||
        b.grnNumber.localeCompare(a.grnNumber, 'en', { numeric: true })
    )
  }, [grns, supplierId, billedSet])

  /** Receipts on this bill that hold several POs (Book GRN): said under the list, so nobody takes their lines for a second bill. */
  const multiPoOnBill = useMemo(() => receiptChoices.filter((g) => billedSet.has(g.grnNumber) && ordersOf(g).length > 1), [receiptChoices, billedSet])

  /*
   * ── The three filters over the delivery list ─────────────────────────────
   *
   * The clerk holds the supplier's invoice. It quotes his challan numbers and
   * our order numbers; it never quotes our receipt numbers, because those are
   * ours and he has never seen them. So the list has to be reachable from any
   * of the three, and each box narrows the other two rather than standing on
   * its own — picking a challan with no idea which order it was against is
   * exactly the position the clerk is in.
   *
   * Each box's options are built from the receipts the *other* two boxes
   * allow, which is what keeps a filter from offering a choice that would
   * empty the list.
   */
  // A Book GRN receipt matches any of its POs.
  const matchesPo = (g: GrnOption) => !filterPo || ordersOf(g).some((o) => o.id === filterPo)
  const matchesBill = (g: GrnOption) => !filterBill || (g.supplierInvoiceNo ?? '') === filterBill
  const matchesGrn = (g: GrnOption) => !filterGrn || g.id === filterGrn

  const poChoices = useMemo(() => {
    const seen = new Map<string, string>()
    for (const g of receiptChoices) {
      if (!matchesBill(g) || !matchesGrn(g)) continue
      for (const o of ordersOf(g)) seen.set(o.id, o.poNumber)
    }
    return [...seen]
      .map(([id, poNumber]) => ({ id, poNumber }))
      .sort((a, b) => a.poNumber.localeCompare(b.poNumber))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptChoices, filterBill, filterGrn])

  /** The supplier invoice numbers the gate caught, narrowed like the rest. */
  const billChoices = useMemo(() => {
    const seen = new Set<string>()
    for (const g of receiptChoices) {
      if (!g.supplierInvoiceNo || !matchesPo(g) || !matchesGrn(g)) continue
      seen.add(g.supplierInvoiceNo)
    }
    return [...seen].sort((a, b) => a.localeCompare(b))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptChoices, filterPo, filterGrn])

  const grnChoices = useMemo(
    () => receiptChoices.filter((g) => matchesPo(g) && matchesBill(g)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [receiptChoices, filterPo, filterBill]
  )

  /** The rows the table actually shows — everything all four boxes allow. */
  const visibleReceipts = useMemo(
    () => receiptChoices.filter((g) => matchesPo(g) && matchesBill(g) && matchesGrn(g)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [receiptChoices, filterPo, filterBill, filterGrn]
  )

  /*
   * The supplier's bill numbers the gate wrote down, offered in Bill no.
   *
   * One invoice often covers several deliveries, and the number is usually
   * caught on only one of them — the clerk at the gate had the invoice for one
   * lorry and not the next. So every number on the receipts ticked onto this
   * bill is offered first, then the rest of the order's (or the supplier's,
   * with no order chosen). Still a free box: a bill the gate never saw is typed.
   */
  const billNoSuggestions = useMemo(() => {
    const byNo = new Map<string, { onBill: boolean; refs: string[] }>()
    for (const g of receiptChoices) {
      const no = g.supplierInvoiceNo?.trim()
      const onBill = billedSet.has(g.grnNumber)
      if (!no || !(onBill || matchesPo(g))) continue
      const entry = byNo.get(no) ?? { onBill: false, refs: [] }
      entry.onBill ||= onBill
      entry.refs.push(g.challanNo ? `${g.grnNumber} · challan ${g.challanNo}` : g.grnNumber)
      byNo.set(no, entry)
    }
    return [...byNo]
      .sort(([a, x], [b, y]) => Number(y.onBill) - Number(x.onBill) || a.localeCompare(b))
      .map(([value, e]) => ({ value, label: `${e.onBill ? 'On this bill — ' : ''}${e.refs.join(', ')}` }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptChoices, billedSet, filterPo])

  /** The date the gate wrote beside that bill number, if it wrote one. */
  const dateForBillNo = (no: string) =>
    receiptChoices
      .find((g) => g.supplierInvoiceNo?.trim() === no.trim() && g.supplierInvoiceDate)
      ?.supplierInvoiceDate?.slice(0, 10) ?? ''

  const typeBillNo = (no: string) => {
    setSupplierInvoiceNo(no)
    // Picking a number the gate caught brings its date, into an empty box only.
    const date = dateForBillNo(no)
    if (date && !supplierInvoiceDate) changeInvoiceDate(date)
  }

  /*
   * Filled in for the clerk when the receipts on the bill agree on one
   * number — the common case, one invoice for the deliveries ticked. Never
   * over anything typed, and not when they carry two different numbers:
   * which one is right is the clerk's call, and both are offered.
   */
  /** The supplier bill number (and date) the form filled in by itself — null once the clerk's own. */
  const autoBillNo = useRef<{ no: string; date: string } | null>(null)
  const onBillNos = [
    ...new Set(
      receiptChoices
        .filter((g) => billedSet.has(g.grnNumber))
        .map((g) => g.supplierInvoiceNo?.trim())
        .filter(Boolean) as string[]
    ),
  ]
  const onBillNosKey = onBillNos.join('|')
  /*
   * And taken back when its deliveries come off the bill (owner, 11 Dec 2026):
   * a number the form filled in clears once none of the ticked deliveries
   * carries it any more — becoming the one left, when one is — with the date
   * it brought, unless that date was changed since. A number the clerk typed
   * or picked is theirs: never filled over, never cleared.
   */
  useEffect(() => {
    const auto = autoBillNo.current
    const typed = supplierInvoiceNo.trim()
    if (typed && (!auto || typed !== auto.no)) {
      autoBillNo.current = null
      return
    }
    if (auto && onBillNos.includes(auto.no)) return
    let dateNow = supplierInvoiceDate
    if (auto) {
      setSupplierInvoiceNo('')
      if (auto.date && supplierInvoiceDate === auto.date) {
        changeInvoiceDate('')
        dateNow = ''
      }
      autoBillNo.current = null
    }
    if (onBillNos.length === 1) {
      const no = onBillNos[0]
      const date = dateForBillNo(no)
      const bringsDate = Boolean(date) && !dateNow
      setSupplierInvoiceNo(no)
      if (bringsDate) changeInvoiceDate(date)
      autoBillNo.current = { no, date: bringsDate ? date : '' }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onBillNosKey])

  /*
   * Whether there is anything to show the table for.
   *
   * A filter, an explicit "show all", or receipts already gathered onto the
   * bill — that last one matters most: clearing a filter after ticking
   * something must not take what is on the bill off the screen.
   */
  const anyReceiptFilter = Boolean(supplierId || filterPo || filterBill || filterGrn)
  const receiptsOpen = anyReceiptFilter || showAllReceipts || billedReceipts.length > 0

  /**
   * Gathers several receipts in one call to pullReceipts — read together,
   * added in one pass. Those already on the bill are skipped, read from the
   * ref rather than this render's `billedSet`, so none is asked for twice.
   */
  const pullMany = async (rows: GrnOption[]) => {
    const on = new Set(linesRef.current.map((l) => l.grnNumber).filter(Boolean))
    await pullReceipts(rows.filter((g) => !on.has(g.grnNumber)).map((g) => g.id))
  }

  /** Takes several deliveries off the bill in one update. */
  const dropMany = (grnNumbers: string[]) => {
    const gone = new Set(grnNumbers)
    setLines((prev) => {
      const kept = prev.filter((l) => !l.grnNumber || !gone.has(l.grnNumber))
      const next = kept.length ? kept : [emptyLine()]
      linesRef.current = next
      return next
    })
  }

  /*
   * Supplier Bill No and Receipt no. only filter (owner, 10 Dec 2026). They
   * used to tick the receipts under them and fill PO No and the old challan
   * box behind themselves, so "All receipts" took the receipt away but left
   * those filters on, and receipts were ticked nobody had chosen. Now each box
   * sets itself and nothing else, and only the checkboxes put a delivery on
   * the bill. Each box's list is still narrowed by the others.
   */
  // Choosing "All …" shows the whole list at once; it never folds it away again.
  const chooseBill = (no: string) => {
    setFilterBill(no)
    if (!no) setShowAllReceipts(true)
  }
  const chooseGrn = (id: string) => {
    setFilterGrn(id)
    if (!id) setShowAllReceipts(true)
  }

  /**
   * Clear filters: PO No, Receipt no. and Supplier Bill No back to all, and
   * the supplier too while nothing is ticked, then the whole list shown. With
   * deliveries ticked the supplier stays — it is the bill's own supplier and
   * the ticked deliveries are theirs (chooseSupplier refuses to change it).
   */
  const clearFilters = () => {
    setFilterPo('')
    setFilterBill('')
    setFilterGrn('')
    if (billedReceipts.length === 0 && supplierId) chooseSupplier('')
    setShowAllReceipts(true)
  }

  /*
   * Select all, in the table's heading: ticks every delivery the filters
   * leave on screen, or unticks them all when they are all ticked. Only a
   * click does it — no filter ever ticks anything. One bill is one supplier's,
   * so with deliveries of several suppliers on screen it says so instead.
   */
  const visibleOn = visibleReceipts.filter((g) => billedSet.has(g.grnNumber)).length
  const allVisibleOn = visibleReceipts.length > 0 && visibleOn === visibleReceipts.length
  const selectAll = () => {
    if (pulling || visibleReceipts.length === 0) return
    if (allVisibleOn) {
      dropMany(visibleReceipts.map((g) => g.grnNumber))
      return
    }
    const owners = new Set(visibleReceipts.map((g) => supplierOfGrn(g)?.id).filter(Boolean))
    if (owners.size > 1) {
      setError(
        `These ${visibleReceipts.length} deliveries are from ${owners.size} suppliers, and one bill is one supplier's. Pick the Supplier Name first, then Select all.`
      )
      return
    }
    setError(null)
    void pullMany(visibleReceipts)
  }

  /**
   * Picking the supplier — the top of the cascade.
   *
   * It is the same field the bill itself carries, not a filter of its own: a
   * bill is one supplier's demand for money, so "whose deliveries am I
   * looking at" and "whose bill is this" are one question and have to stay one
   * piece of state. The box in Bill Details below sets it through here too.
   *
   * Refused outright while deliveries are on the bill. Changing it used to be
   * allowed and did nothing but change the name at the top: the lines stayed,
   * still tied to the other supplier's receipts, and the bill went off to
   * somebody who had never sent those goods. Nothing downstream would have
   * caught it — the receipt link is what the goods are matched on, and it
   * would still have been perfectly consistent with itself.
   */
  const chooseSupplier = (id: string) => {
    if (id === supplierId) return
    if (billedReceipts.length > 0) {
      setError(
        `${billedReceipts.join(', ')} ${
          billedReceipts.length === 1 ? 'is' : 'are'
        } on this bill and ${
          billedReceipts.length === 1 ? 'belongs' : 'belong'
        } to the supplier it is already for. Untick ${
          billedReceipts.length === 1 ? 'it' : 'them'
        } before changing who the bill is from.`
      )
      return
    }
    setError(null)
    setSupplierId(id)
    // Everything below it was picked out of the other supplier's paperwork.
    setFilterPo('')
    setFilterBill('')
    setFilterGrn('')
    // "All suppliers" shows every waiting delivery rather than folding the list.
    setShowAllReceipts(!id)
  }

  /**
   * Picking an order only narrows. It does not tick anything: an order can
   * have a month of deliveries under it, and pulling all of them onto a bill
   * because somebody wanted to look at the list is not a filter, it is a
   * decision taken on their behalf.
   */
  const choosePo = (id: string) => {
    setFilterPo(id)
    if (!id) setShowAllReceipts(true)
    // Whatever was chosen beside it may not belong to this order any more.
    setFilterBill((prev) =>
      prev && receiptChoices.some((g) => ordersOf(g).some((o) => o.id === id) && (g.supplierInvoiceNo ?? '') === prev)
        ? prev
        : ''
    )
    setFilterGrn((prev) =>
      prev && receiptChoices.some((g) => g.id === prev && ordersOf(g).some((o) => o.id === id)) ? prev : ''
    )
  }

  /**
   * Takes a delivery back off the bill, and the lines it brought with it.
   *
   * Untickable matters as much as tickable: somebody who ticks the wrong
   * delivery should not have to close the form and start again.
   */
  const dropReceipt = (grnNumber: string) => {
    setLines((prev) => {
      const kept = prev.filter((l) => l.grnNumber !== grnNumber)
      const next = kept.length ? kept : [emptyLine()]
      linesRef.current = next
      return next
    })
  }

  const taxMode = !supplier
    ? null
    : !supplier.gstin && !isReverseCharge
      ? 'NONE'
      : (supplier.stateCode ?? supplier.gstin?.slice(0, 2)) === companyState
        ? 'CGST_SGST'
        : 'IGST'

  /** The chosen TDS section with its rate on the bill's date. */
  const tdsChoice = tdsSections.find((s) => s.id === tdsSectionId) ?? null
  const panMissing = Boolean(supplier) && !supplier?.pan?.trim()
  /** The rate deducted at: the no-PAN rate when there is no PAN and one is set. */
  const tdsRateInUse = tdsChoice
    ? panMissing && tdsChoice.noPanRate != null
      ? tdsChoice.noPanRate
      : tdsChoice.rate
    : 0

  /**
   * The rate actually applied to a charge: an HSN / SAC code's rate, a rate
   * typed by hand, or 0 when there is none.
   */
  const configForCharge = (c: BillCharge): ChargeTaxSnapshot => {
    const type = chargeTypes.find(t => t.id === c.chargeTypeId)
    const base = c.taxOverride ?? c.taxSnapshot ?? chargeConfigOf({ ...type, name: type?.name ?? 'Charge', defaultGstRate: type?.defaultGstRate ?? 0 }, 'purchase')
    return { ...base, amountMode: c.amountMode ?? 'FIXED', inputAmount: num(c.amount) }
  }
  const chargeRateOf = (c: BillCharge) => configForCharge(c).ownRate

  /*
   * The bill's figures, from the one calculation the server prices it with.
   *
   * priceDocument() is shared with the purchase order and with the API, so
   * the screen, the saved bill and the print cannot disagree by a rupee: the
   * order discount is spread over the lines by value, every line and every
   * charge is typed before GST and taxed at its own rate — by HSN / SAC code,
   * by hand, or not at all — added on top, and CGST and SGST are each worked
   * out at half the rate, with the total rounded to the rupee once, at the
   * end.
   *
   * Before a supplier is picked the tax is previewed as CGST + SGST (it adds
   * up the same either way); an unregistered supplier with no reverse charge
   * bills no GST at all. Under reverse charge the GST is worked out but left
   * out of what the supplier is paid — it is ours to pay to the government.
   */
  const priceSplit: GstSplit = taxMode ?? 'CGST_SGST'
  const priced = useMemo(
    () =>
      priceDocument({
        lines: lines.map((l) => ({
          qty: num(l.qty),
          rate: num(l.unitPrice),
          discountPct: num(l.discount),
          gstRate: num(l.gstRate),
        })),
        orderDiscount: num(discountAmount),
        charges: charges.map((c, i) => ({
          key: c.chargeTypeId || `row-${i}`,
          amount: num(c.amount),
          gstRate: chargeRateOf(c),
          config: configForCharge(c),
        })),
        split: priceSplit,
        reverseCharge: isReverseCharge,
      }),
    [lines, charges, discountAmount, priceSplit, isReverseCharge, hsnCodes, chargeTypes]
  )

  /** The figures the form shows, with TDS and what is left to pay on top. */
  const totals = useMemo(() => {
    // Each line's own value after its own discount, as the line shows it.
    const lineGross = priced.lines.map((l) => l.gross - l.discount)
    const subtotal = priced.gross - priced.lineDiscount
    const taxable = priced.taxable
    // On the value before GST and to the rupee, as the server books it: from
    // the section's rate on the bill's date, or as typed with Auto off. An
    // older bill with no section keeps the rate it was booked at.
    const tds = tdsChoice
      ? tdsAuto
        ? Math.round((taxable * tdsRateInUse) / 100)
        : num(tdsTyped)
      : Math.round((taxable * num(tdsRate)) / 100)

    return {
      lineGross,
      subtotal,
      discount: priced.orderDiscount,
      taxable,
      goodsTaxable: priced.goodsTaxable,
      chargeTotal: priced.chargeTotal,
      tax: priced.tax,
      cgst: priced.cgst,
      sgst: priced.sgst,
      igst: priced.igst,
      roundOff: priced.roundOff,
      total: priced.total,
      tds,
      balance: priced.total - tds,
    }
  }, [priced, tdsRate, tdsChoice, tdsAuto, tdsTyped, tdsRateInUse])

  /**
   * What one charge would come to under a tax configuration not yet applied —
   * the "Change tax" window's preview, priced with the same goods, discount
   * and split as the bill.
   */
  const previewBillCharge = (key: string, config: ChargeTaxSnapshot) => {
    const c = charges[Number(key)]
    const p = priceDocument({
      lines: lines.map((l) => ({
        qty: num(l.qty),
        rate: num(l.unitPrice),
        discountPct: num(l.discount),
        gstRate: num(l.gstRate),
      })),
      orderDiscount: num(discountAmount),
      split: priceSplit,
      reverseCharge: isReverseCharge,
      charges: [
        {
          key,
          amount: num(c?.amount),
          gstRate: config.ownRate,
          config: { ...config, amountMode: c?.amountMode ?? 'FIXED', inputAmount: num(c?.amount) },
        },
      ],
    }).charges[0]
    return { rate: chargeGstLabel(config, p, taxMode).rate, tax: p?.tax ?? 0 }
  }

  if (!open) return null

  const setLine = (index: number, patch: Partial<BillLine>) =>
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)))

  /**
   * A copy of one hand-added line straight under it. Like a line whose item
   * was picked by hand, it is matched to no receipt and no order, so nothing
   * upstream is billed twice.
   */
  const copyLine = (index: number) =>
    setLines((prev) => {
      const src = prev[index]
      if (!src) return prev
      const copy: BillLine = {
        ...src,
        grnLineId: null,
        poLineId: null,
        poNumber: undefined,
        acceptedQty: undefined,
        pendingQty: undefined,
        rejectedQty: undefined,
        orderedRate: undefined,
        rateAction: null,
        grnNumber: undefined,
      }
      return [...prev.slice(0, index + 1), copy, ...prev.slice(index + 1)]
    })

  /**
   * Clears a rate decision the moment the rate it was made about changes.
   *
   * Somebody who picks "book at the order's rate" and then retypes the rate
   * is answering a different question, and carrying the old answer forward
   * would raise a debit note for a difference nobody is looking at any more.
   */
  const setLineRate = (index: number, unitPrice: string) =>
    setLine(index, { unitPrice, rateAction: null })

  const pickItem = (index: number, itemId: string) => {
    if (itemId === ADD_EXPENSE_HEAD) {
      setNewHeadFor(index)
      return
    }
    const item = itemById.get(itemId)
    setLine(index, {
      itemId,
      // A manually added line is not matched to a receipt, or to an order.
      grnLineId: null,
      poLineId: null,
      poNumber: undefined,
      acceptedQty: undefined,
      pendingQty: undefined,
      orderedRate: undefined,
      grnNumber: undefined,
      unitPrice:
        lines[index].unitPrice || (item?.standardRate != null ? String(item.standardRate) : ''),
      gstRate: lines[index].gstRate || (item?.taxRate ? String(item.taxRate.rate) : ''),
      // An expense head's usual department, unless one was picked already.
      departmentId: lines[index].departmentId || item?.departmentId || null,
    })
  }

  /**
   * Adds a receipt's lines to the bill, so nobody retypes what they already
   * entered.
   *
   * Adds rather than replaces, and can be pressed again for another receipt.
   * Suppliers routinely bill a week of deliveries on one invoice, the mill's
   * old ERP let you tick several receipts and press Create Bill, and Mahesh
   * asked for that from day one — so a bill covers as many receipts as it
   * needs to. The three-way match already worked this way: it sums what has
   * been billed against each receipt line, from every bill, so nothing is
   * claimed twice however the lines were gathered.
   *
   * Two things are refused. A receipt from a different supplier, because a
   * bill is somebody's demand for money and it comes from one of them. And a
   * receipt already on this bill, which would double the quantity.
   */
  const pullFromGrn = (grnId: string) => pullReceipts([grnId])

  /*
   * Several receipts in one go (Select all, owner 10 Dec 2026). They used to
   * be read one after another, each waiting for the last and redrawing the
   * whole bill — 22 deliveries took the best part of a minute. Now every
   * receipt is asked for at once, then all of them are checked and added in
   * one pass, in the order given, against one running copy of the lines — so
   * a receipt is still never added twice, nor one from another supplier.
   */
  const pullReceipts = async (grnIds: string[]) => {
    const ids = grnIds.filter(Boolean)
    if (!ids.length) return
    setPulling(true)
    setError(null)
    const problems: string[] = []
    try {
      const results = await Promise.all(
        ids.map((id) =>
          api
            .get<{
              success: boolean
              data: {
                grn: { grnNumber: string }
                /** Its one PO; empty for a Book GRN receipt against several (then `orders`). */
                po: { id: string; poNumber: string; supplier: { id: string } } | null
                orders?: Array<{ id: string; poNumber: string }>
                supplier?: { id: string } | null
                lines: Array<{
                  grnLineId: string
                  item: { id: string; name: string }
                  /** The PO this receipt line was on. */
                  poNumber?: string | null
                  receivedQty: number
                  acceptedQty: number
                  rejectedQty: number
                  rejectedNotedQty: number
                  billedQty: number
                  pendingQty: number
                  orderedRate: number
                  gstRate: number
                  pack: BillPack | null
                }>
              }
            }>(`/purchase/bills/match/${id}`)
            .then((res) => res.data)
            .catch((err) => {
              problems.push(err instanceof ApiError ? err.message : 'Could not read that goods receipt.')
              return null
            })
        )
      )

      const lineSoFar = linesRef.current
      let supplierSoFar = supplierIdRef.current
      const pulledAll: BillLine[] = []
      const orders: string[] = []

      for (const d of results) {
        if (!d) continue
        const open = d.lines.filter((l) => l.pendingQty > 0)

        if (!open.length) {
          problems.push(
            `Everything on ${d.grn.grnNumber} has already been billed. Pick another receipt, or add the lines by hand.`
          )
          continue
        }

        const existing = [...lineSoFar, ...pulledAll].filter((l) => l.grnLineId)

        // The receipt's own supplier: the same for one PO or several (Book GRN, 11 Dec 2026).
        const receiptSupplier = d.supplier?.id ?? d.po?.supplier.id ?? ''
        if (existing.length && supplierSoFar && supplierSoFar !== receiptSupplier) {
          problems.push(
            `${d.grn.grnNumber} is from a different supplier. One bill is one supplier's demand for money — start a separate bill for it.`
          )
          continue
        }

        const already = new Set(existing.map((l) => l.grnLineId))
        const fresh = open.filter((l) => !already.has(l.grnLineId))

        if (!fresh.length) {
          problems.push(`${d.grn.grnNumber} is already on this bill.`)
          continue
        }

        supplierSoFar = receiptSupplier
        // Every PO the receipt is against: two orders on one bill leave its header PO empty below.
        for (const o of ordersOf(d)) {
          poNumbers.current.set(o.id, o.poNumber)
          orders.push(o.id)
        }
        pulledAll.push(...pulledLinesOf(d, fresh))
      }

      if (pulledAll.length) {
        supplierIdRef.current = supplierSoFar
        setSupplierId(supplierSoFar)

        /*
         * The order link only survives while the bill is about one order.
         *
         * Once receipts from two orders are on it the header cannot honestly
         * name one, and naming the first would make the bill look like it
         * settles an order it only half touches. The lines still carry their
         * receipt, and the receipt still carries its order, so nothing is lost
         * — it is only the shortcut at the top that goes.
         */
        // Every PO of every receipt on the bill so far — three POs from one Book GRN receipt included.
        setPoId((prev) => {
          if (prev && !ordersOnBill.current.size) ordersOnBill.current.add(prev as string)
          for (const id of orders) ordersOnBill.current.add(id)
          return ordersOnBill.current.size === 1 ? [...ordersOnBill.current][0] : ''
        })

        /*
         * Blank rows typed before the first pull are dropped, and only then.
         * A new bill opens with one empty line and keeping it would leave a row
         * with no item on a bill somebody is about to save.
         */
        setLines((prev) => {
          const keep = prev.filter((l) => l.grnLineId || l.itemId)
          const next = [...keep, ...pulledAll]
          linesRef.current = next
          return next
        })
      }
      if (problems.length) setError(problems.join(' '))
    } finally {
      setPulling(false)
    }
  }

  /** A receipt's unbilled lines as bill lines. */
  const pulledLinesOf = (
    d: { grn: { grnNumber: string } },
    fresh: Array<{
      grnLineId: string
      item: { id: string; name: string }
      poNumber?: string | null
      acceptedQty: number
      rejectedQty: number
      rejectedNotedQty: number
      pendingQty: number
      orderedRate: number
      gstRate: number
      pack: BillPack | null
    }>
  ): BillLine[] =>
    fresh.map((l) => {
      // Received in boxes of 20: billed in boxes when what is left divides
      // (40 pcs: 2 boxes at ₹99), else in pieces at the piece rate (₹4.95).
      const f = l.pack?.factor ?? 1
      const whole = !!l.pack && Math.abs(l.pendingQty / f - Math.round(l.pendingQty / f)) < 1e-9
      return {
        itemId: l.item.id,
        grnLineId: l.grnLineId,
        description: '',
        pack: l.pack,
        uomId: whole ? l.pack!.uomId : null,
        qty: String(whole ? Math.round(l.pendingQty / f) : l.pendingQty),
        unitPrice: String(whole || !l.pack ? l.orderedRate : Math.round((l.orderedRate / f) * 100) / 100),
        discount: '0',
        gstRate: String(l.gstRate),
        acceptedQty: l.acceptedQty,
        // What is still unclaimed, not the raw reject figure — a rejection
        // already noted straight off the receipt (before this bill existed)
        // has nothing left for the hint below to ask for.
        rejectedQty: Math.max(0, Math.round((l.rejectedQty - l.rejectedNotedQty) * 1000) / 1000),
        pendingQty: l.pendingQty,
        orderedRate: l.orderedRate,
        grnNumber: d.grn.grnNumber,
        receiptPo: l.poNumber ?? undefined,
      }
    })

  const submit = (e: React.FormEvent) => {
    e.preventDefault()

    /*
     * Say what is still missing, and take the person to the first of it. The
     * notice sits at the top of a form that by this point is usually scrolled
     * a long way past it, so neither half is any use without the other.
     */
    if (missing.length) {
      const what = missing.map((m) => m.what)
      setError(
        what.length === 1
          ? `Still to fill in: ${what[0]}.`
          : `Still to fill in: ${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}.`
      )
      const id = missing.find((m) => m.focus)?.focus
      requestAnimationFrame(() => {
        const el = document.getElementById(id ?? 'bill-form-error')
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        if (id) el?.focus({ preventScroll: true })
      })
      return
    }

    // Everything is filled in: show the bill as it will print. Confirm & Save
    // there runs `save` below; Back to Edit leaves the form as it is.
    preview.open()
  }

  /** The save itself, exactly as it always ran — now only from Confirm & Save. */
  const save = async () => {
    setSaving(true)
    setError(null)

    const payload = {
      supplierId,
      poId: poId || null,
      jobWorkChallanId: forJobWork?.challanId ?? record?.jobWorkChallanId ?? null,
      supplierInvoiceNo: supplierInvoiceNo.trim(),
      supplierInvoiceDate,
      billDate,
      dueDate: dueDate || null,
      discountAmount: num(discountAmount),
      isReverseCharge,
      tdsSection: tdsSection.trim() || null,
      tdsRate: num(tdsRate) || null,
      tdsSectionId: tdsSectionId || null,
      tdsAuto,
      tdsAmount: tdsSectionId && !tdsAuto ? num(tdsTyped) : null,
      warehouseId: warehouseId || null,
      notes: notes.trim() || null,
      lines: lines.map((l) => ({
        itemId: l.itemId,
        grnLineId: l.grnLineId || null,
        poLineId: l.poLineId || null,
        description: (l.description as string)?.trim() || null,
        qty: num(l.qty),
        // The pack the quantity and price are in, or none for the item's own unit.
        uomId: l.uomId ?? null,
        unitPrice: num(l.unitPrice),
        discount: num(l.discount),
        gstRate: num(l.gstRate),
        rateAction: l.rateAction ?? null,
        costCentreId: l.costCentreId || null,
        departmentId: l.departmentId || null,
      })),
      rateVarianceReason: rateVarianceReason.trim() || null,
      // The figure before GST, and where its GST comes from — an HSN / SAC
      // code, typed by hand, or none.
      charges: charges
        .filter((c) => c.chargeTypeId && num(c.amount) > 0)
        .map((c) => ({
          chargeTypeId: c.chargeTypeId,
          amount: num(c.amount),
          amountMode: c.amountMode ?? 'FIXED', sourceChargeId: c.fresh ? undefined : c.sourceChargeId, fresh: c.fresh || undefined, taxOverride: taxOverridePayload(c.taxOverride),
          gstMode: c.gstMode,
          hsnCodeId: c.gstMode === 'HSN' ? c.hsnCodeId || null : null,
          gstRate: chargeRateOf(c),
        })),
    }

    try {
      let message: string | undefined
      if (isEdit && record) {
        await api.patch(`/purchase/bills/${record.id}`, payload)
      } else if (payNow && expenseMode) {
        const res = await api.post<{ message?: string }>('/purchase/expenses/cash', {
          ...payload,
          payment: cashPaymentPayload(payment),
        })
        message = res.message
      } else {
        const res = await api.post<{ message?: string }>('/purchase/bills', { ...payload, requestId: requestIdRef.current })
        message = res.message
      }
      onSaved(message)
      onClose()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save. Is the API running?'))
    } finally {
      setSaving(false)
    }
  }

  /*
   * ── The preview (5 Dec 2026) ─────────────────────────────────────────────
   *
   * The bill as GET /purchase/bills/:id/print will hand it to the sheet once it
   * is saved, built from the form as it stands and the way the server builds
   * it on save (bookBill for a new bill or a cash expense, the PATCH for an
   * edit). The figures are the form's own priceDocument() result — the same
   * calculation the server books with. Only what the server alone decides
   * waits for the save: our bill number reads "Assigned on save".
   */

  /**
   * The order's rate in the unit the line is billed in, when the server will
   * find this line billed at a different one — findRateVariances' own sum and
   * tolerance. Null when it will not: a line off no receipt, no order rate, or
   * within a paisa of it. An edit is booked as sent, never compared.
   */
  const orderRateIfDifferent = (l: BillLine): number | null => {
    if (isEdit || !l.grnLineId || l.orderedRate == null) return null
    const r2 = (n: number) => Math.round(n * 100) / 100
    const ordered = r2((l.orderedRate / (l.pack?.factor || 1)) * (packOfLine(l)?.factor ?? 1))
    if (ordered <= 0 || Math.abs(r2(r2(num(l.unitPrice)) - ordered)) < 0.01) return null
    return ordered
  }

  const buildPreview = (header: PrintHeader): PurchaseBillPrintData => {
    const round2 = (n: number) => Math.round(n * 100) / 100
    // The charges the save sends: a type and an amount. Every line is sent.
    const kept = charges.filter((c) => c.chargeTypeId && num(c.amount) > 0)
    // A line taken back to the order's rate is booked at it (resolveRateVariances).
    const rates = lines.map((l) => {
      const ordered = orderRateIfDifferent(l)
      return l.rateAction === 'DEBIT_NOTE' && ordered != null ? ordered : num(l.unitPrice)
    })
    // The form's own figures, unless the save would book something other than
    // what is on screen — then the same calculation over what it books.
    const asOnScreen = kept.length === charges.length && rates.every((r, i) => r === num(lines[i].unitPrice))
    const p = asOnScreen
      ? priced
      : priceDocument({
          lines: lines.map((l, i) => ({
            qty: num(l.qty),
            rate: rates[i],
            discountPct: num(l.discount),
            gstRate: num(l.gstRate),
          })),
          orderDiscount: num(discountAmount),
          charges: kept.map((c, i) => ({
            key: c.chargeTypeId || `row-${i}`,
            amount: num(c.amount),
            gstRate: chargeRateOf(c),
            config: configForCharge(c),
          })),
          split: priceSplit,
          reverseCharge: isReverseCharge,
        })
    // TDS as `totals` works it out, on what is booked.
    const tds = asOnScreen
      ? totals.tds
      : tdsChoice
        ? tdsAuto
          ? Math.round((p.taxable * tdsRateInUse) / 100)
          : num(tdsTyped)
        : Math.round((p.taxable * num(tdsRate)) / 100)
    // A cash expense is paid in the same save, for what the bill leaves after
    // TDS, so its sheet shows nothing left to pay.
    const paidNow = payNow && expenseMode && !isEdit
    // The reason for a higher rate goes into the notes, as bookBill writes it.
    const typedNotes = notes.trim() || null
    const reason = rateVarianceReason.trim()
    const billNotes =
      reason && lines.some((l) => orderRateIfDifferent(l) != null)
        ? `${typedNotes ? typedNotes + '\n' : ''}Rate agreed: ${reason}`
        : typedNotes
    // Names, codes and HSN from the lists the form loaded; an edit's item no
    // longer active is still on the bill being edited.
    const itemOf = (id: string) => itemById.get(id) ?? record?.lines?.find((r) => r.itemId === id)?.item
    const sup = (supplier ?? record?.supplier ?? {}) as Record<string, unknown>
    const text = (v: unknown) => (v == null || v === '' ? null : String(v))
    const poNumber = poId ? (poNumbers.current.get(poId) ?? (record?.poId === poId ? record?.po?.poNumber : undefined)) : undefined
    const by = isEdit ? record?.createdBy?.name : (currentUser() as { name?: string } | null)?.name

    return {
      ...header,
      bill: {
        billNumber: record?.billNumber ?? PREVIEW_NUMBER,
        status: isEdit ? record?.status : undefined,
        supplierInvoiceNo: supplierInvoiceNo.trim() || null,
        supplierInvoiceDate: supplierInvoiceDate || null,
        billDate,
        dueDate: dueDate || null,
        notes: billNotes,
        subtotal: String(round2(p.gross - p.lineDiscount)),
        discountAmount: String(p.orderDiscount),
        taxableAmount: String(p.taxable),
        cgst: String(p.cgst),
        sgst: String(p.sgst),
        igst: String(p.igst),
        tdsSection: tdsChoice?.section ?? (tdsSection.trim() || null),
        tdsAmount: String(tds),
        isReverseCharge,
        roundOff: String(p.roundOff),
        totalAmount: String(p.total),
        balanceAmount: String(paidNow ? 0 : round2(p.total - tds)),
        supplier: Object.fromEntries(
          ['name', 'code', 'gstin', 'stateCode', 'address', 'city', 'state', 'pincode', 'phone', 'email'].map((k) => [k, text(sup[k])])
        ),
        po: poNumber ? { poNumber } : null,
        createdBy: by ? { name: by } : null,
        lines: lines.map((l, i) => {
          const item = itemOf(l.itemId)
          const pack = packOfLine(l)
          const pl = p.lines[i]
          return {
            id: `preview-line-${i}`,
            description: (l.description as string)?.trim() || null,
            hsnCode: item?.hsnCode ?? null,
            // Stored in the item's own unit beside the pack, as the save does.
            qty: String(pcsOf(l)),
            uomFactor: pack?.factor ?? 1,
            uom: pack ? { symbol: pack.symbol } : null,
            unitPrice: String(rates[i]),
            discount: String(num(l.discount)),
            gstRate: String(pl.gstRate),
            taxableValue: String(pl.taxable),
            cgst: String(pl.cgst),
            sgst: String(pl.sgst),
            igst: String(pl.igst),
            amount: String(pl.amount),
            item: {
              code: item?.code ?? '',
              name: item?.name ?? '',
              uom: item?.uom ?? null,
              designNo: item?.designNo,
              color: item?.color,
              size: item?.size,
              parameterValues: item?.parameterValues,
              styleId: item?.styleId,
            },
            grnLine: l.grnLineId && l.grnNumber ? { grn: { grnNumber: l.grnNumber } } : null,
          }
        }),
        charges: kept.map((c, i) => {
          const pc = p.charges[i]
          return {
            id: `preview-charge-${i}`,
            taxSnapshot: pc.taxSnapshot,
            amount: String(pc.amount),
            gstRate: String(pc.gstRate),
            cgst: String(pc.cgst),
            sgst: String(pc.sgst),
            igst: String(pc.igst),
            chargeType: { name: chargeTypes.find((t) => t.id === c.chargeTypeId)?.name ?? c.taxSnapshot?.name ?? 'Charge' },
          }
        }),
      },
      totalInWords: amountInWords(p.total),
      // As the print endpoint reads it off the saved figures.
      taxMode: p.igst > 0 ? 'IGST' : p.cgst > 0 ? 'CGST_SGST' : 'NONE',
      // GST by rate, goods and charges together: the buckets billTaxByRate
      // builds from the stored rows, here straight from the same pricing.
      taxByRate: p.byRate,
    }
  }

  // Billed beyond what arrived is booked as invoiced (9 Dec 2026): the box
  // says how much is short, and the server raises a draft debit note for it
  // (it refuses only a bill above both the order and what arrived). A rate
  // mismatch still blocks, because the answer is a choice only a person can make.
  const overBilled = lines.filter((l) => l.pendingQty != null && pcsOf(l) > l.pendingQty + 1e-9)
  const rateDrift = lines.filter(
    (l) => l.orderedRate != null && Math.abs(num(l.unitPrice) - l.orderedRate) > 0.005
  )

  /** Every mismatch has to be answered — the API refuses the bill otherwise. */
  const undecidedRates = rateDrift.filter((l) => !l.rateAction)

  /**
   * A reason is owed only for agreeing to pay *more*. Accepting a rate below
   * the order costs the mill nothing and needs no explaining.
   */
  const needsRateReason = rateDrift.some(
    (l) => l.rateAction === 'ACCEPT' && num(l.unitPrice) - (l.orderedRate ?? 0) > 0.005
  )

  /**
   * What is still outstanding, named the way somebody would say it, in the
   * order it appears on the form. This used to be a single boolean whose only
   * job was to switch the button off, so a press answered with nothing at all
   * — and the grey prompts under the two bill fields sit several screens above
   * wherever a person is standing when they reach for Book bill.
   */
  /**
   * An expense line's brand (empty: shared, allocated later) and department
   * (its cost centre, from the head's usual one). `focusId` goes on the
   * department box the "still to fill in" notice scrolls to.
   */
  const lineTags = (line: BillLine, i: number, size: 'h-7' | 'h-9', focusId?: string) => {
    if (!expenseMode || !isExpenseHead(itemById.get(line.itemId)) || (!tagBrands.length && !tagDepartments.length)) return null
    const noDept = !line.departmentId && tagDepartments.length > 0
    return (
      <div className="mt-1 grid grid-cols-2 gap-1">
        <SmartSelect
          className={`form-input ${size} text-xs`}
          value={line.costCentreId ?? ''}
          onChange={(e) => setLine(i, { costCentreId: e.target.value || null })}
          aria-label={`Line ${i + 1} brand`}
          title="Whose expense it is. Shared: split between the brands later."
        >
          <option value="">Brand: shared</option>
          {tagBrands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </SmartSelect>
        <SmartSelect
          id={focusId}
          className={`form-input ${size} text-xs ${noDept ? 'border-amber-500/70' : ''}`}
          value={line.departmentId ?? ''}
          onChange={(e) => setLine(i, { departmentId: e.target.value || null })}
          aria-label={`Line ${i + 1} department`}
          aria-invalid={noDept}
          title="The department that bears it: its cost centre."
        >
          <option value="">Department…</option>
          {tagDepartments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </SmartSelect>
      </div>
    )
  }

  const missing: Array<{ what: string; focus?: string }> = []
  if (!supplierId) missing.push({ what: 'the supplier', focus: 'bill-supplier' })
  // The supplier's invoice is on the desk when a bill is booked, so its
  // number and date are part of the document rather than optional extras.
  if (!supplierInvoiceNo.trim())
    missing.push({ what: 'their bill number', focus: 'bill-supplier-no' })
  if (!supplierInvoiceDate)
    missing.push({ what: 'the date on their bill', focus: 'bill-supplier-date' })
  if (invoiceTaken)
    missing.push({ what: `a different bill number — Invoice ${supplierInvoiceNo.trim()} is already booked as ${invoiceTaken}`, focus: 'bill-supplier-no' })
  if (lines.some((l) => !l.itemId)) missing.push({ what: 'an item on every line' })
  if (lines.some((l) => num(l.qty) <= 0)) missing.push({ what: 'a quantity on every line' })
  // 2.5 cartons: said under its box, and here so Save explains itself.
  const badQty = lines.findIndex((l) => lineQtyProblem(l))
  if (badQty >= 0) missing.push({ what: `a whole number on line ${badQty + 1} (${itemById.get(lines[badQty].itemId)?.name ?? 'its item'} is counted whole)` })
  if (expenseMode && tdsChoice && !tdsAuto && tdsTyped.trim() === '')
    missing.push({ what: 'the TDS amount', focus: 'bill-tds-amount' })
  // Every expense says which department bears it: its cost centre.
  const noDept = expenseMode && tagDepartments.length ? lines.findIndex((l) => l.itemId && isExpenseHead(itemById.get(l.itemId)) && !l.departmentId) : -1
  if (noDept >= 0) missing.push({ what: `the department on line ${noDept + 1}`, focus: `bill-line-dept-${noDept}` })
  if (payNow && expenseMode && !isEdit) missing.push(...cashPaymentMissing(payment))
  if (undecidedRates.length > 0) {
    const n = undecidedRates.length
    missing.push({
      what:
        n === 1
          ? 'what to do about the rate that does not match the order'
          : `what to do about the ${n} rates that do not match the order`,
    })
  }
  if (needsRateReason && !rateVarianceReason.trim())
    missing.push({ what: 'why the higher rate was agreed', focus: 'bill-rate-reason' })

  /*
   * Rendered on `document.body`, as the order and receipt dialogs already are.
   *
   * Left in the page it sat 32px from the top and 12px from the bottom, and no
   * amount of centring fixed it: an ancestor in the dashboard shell carries a
   * `backdrop-filter`, and that makes it the containing block for anything
   * `position: fixed` inside it. So `inset-0` was measuring from the top bar
   * rather than from the window, and the strip of page showing above the form
   * was the top bar's own height leaking through.
   */
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      {/* `h-full`, not a cap — see PurchaseOrderDialog for why: a cap only
        says how tall the card may not be, so a form shorter than the screen
        hugs its content and the leftover is split above and below as
        centring slack, which is the whitespace that used to show over the
        top of this one. Filling the height makes the margin the padding and
        nothing else. */}
      <div
        ref={dialogRef}
        // An expense bill has a handful of fields and one short table, so on a
        // wide screen it is held to a readable width and centred rather than
        // stretched edge to edge. A goods bill keeps the full width for its
        // deliveries table.
        className={`glass-card po-form purchase-sheet flex h-full max-h-full w-full flex-col overflow-hidden ${
          expenseMode ? 'max-w-6xl' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bill-dialog-title"
      >
        {newHeadFor !== null && (
          <ExpenseHeadDialog
            expenseCategory={expenseTop}
            groups={expenseGroups}
            onClose={() => setNewHeadFor(null)}
            onCreated={(created: NewItem, createdCategory) => {
              const index = newHeadFor
              setNewHeadFor(null)
              // The first head also made the "Expenses" category. Known here too,
              // so the new head is listed with the expense heads at once.
              if (createdCategory) setCategories((p) => [...p, createdCategory])
              // Into the list this form holds as well as the master, so the
              // line that asked for it can pick it straight away.
              const option: Option = {
                id: created.id,
                code: created.code,
                name: created.name,
                hsnCode: created.hsnCode,
                uom: created.uom,
                category: created.category,
                standardRate: created.standardRate ?? null,
              }
              setItems((p) => [...p, option])
              setLine(index, {
                itemId: created.id,
                grnLineId: null,
                unitPrice: created.standardRate
                  ? String(created.standardRate)
                  : (lines[index]?.unitPrice ?? ''),
              })
            }}
          />
        )}

        {/* "+ Add new terms" (owner, 11 Dec 2026): over the bill, which stays open behind it. */}
        {addingTerms !== null && (
          <ReasonDialog
            title="Add Payment Terms"
            description={
              <>
                Saved as <span className="text-foreground font-medium">{supplier?.name ?? 'this supplier'}</span>
                &apos;s Payment Terms in Supplier Master and used on this bill.
                {supplier?.paymentTerms?.trim() ? (
                  <span className="mt-1 block">
                    Replaces “{supplier.paymentTerms.trim()}”.
                  </span>
                ) : null}
              </>
            }
            confirmLabel="Save terms"
            placeholder="e.g. 30 days from bill"
            minLength={1}
            initialReason={addingTerms}
            busy={savingTerms}
            onConfirm={(term) => void saveTerms(term)}
            onCancel={() => setAddingTerms(null)}
          />
        )}

        {/* The bill as it will print, before anything is saved. An expense
            bill and a cash expense print on the purchase bill's own sheet. */}
        <PreviewConfirmDialog
          preview={preview}
          docName={expenseMode ? 'Expense Bill' : 'Purchase Bill'}
          docType="PB"
          number={isEdit ? record?.billNumber : undefined}
          actionNote={
            payNow && expenseMode && !isEdit
              ? 'Confirm & Save books the bill and records its payment, so it is saved as Paid. Its number is given when you save.'
              : !isEdit &&
                  lines.some((l) => {
                    const ordered = l.rateAction === 'DEBIT_NOTE' ? orderRateIfDifferent(l) : null
                    return ordered != null && num(l.unitPrice) > ordered
                  })
                ? 'Its number is given when you save, and a debit note for the rate difference is raised in draft.'
                : undefined
          }
          onConfirm={() => save()}
        >
          {(header) => <PurchaseBillDocument data={buildPreview(header)} />}
        </PreviewConfirmDialog>

        {/* Header — stays put while the body scrolls. */}
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="bg-primary/10 border-primary/20 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border">
              <Receipt size={16} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2
                id="bill-dialog-title"
                className="text-foreground truncate text-xl font-semibold tracking-tight"
              >
                {isEdit
                  ? `Edit ${record?.billNumber}`
                  : forJobWork
                    ? `Job worker's bill for ${forJobWork.challanNumber}`
                  : fromServiceOrder
                      ? `Bill ${serviceOrderNo ?? 'a Service Order'}`
                      : expenseMode
                        ? 'Book an Expense Bill'
                        : 'Book a Supplier Bill'}
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {isEdit
                  ? 'A bill can be changed until a payment is made against it'
                  : forJobWork
                    ? 'Their processing charges — a service with its own GST, kept apart from the value of the material.'
                  : fromServiceOrder
                      ? 'The order’s open lines are filled in. Bill what the supplier has charged for.'
                      : expenseMode
                        ? 'Electricity, rent, repairs, services — a bill with no order or receipt behind it.'
                    : 'Our reference number is given when you save. Type the supplier’s own number below.'}
              </p>
            </div>
          </div>
          {/* The primary action sits in the header as well as the footer, as
            it does on the goods receipt form — but desk only there too,
            wrapped in its own `hidden md:block`. Without a `min-w-0` chain
            above, the title never actually truncated despite carrying the
            class — a flex child's default min-width is its content's, not
            zero — and this button ran off the right edge of a phone
            instead of the header ever giving the title room to give up. */}
          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden md:block">
              <button type="submit" form="bill-form" className="btn-primary" disabled={saving}>
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Receipt size={15} />}
                {isEdit ? 'Save changes' : payNow && expenseMode ? 'Book & pay' : 'Book bill'}
              </button>
            </div>
            <button onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <form id="bill-form" onSubmit={submit} className="flex flex-1 flex-col overflow-hidden">
          {/* The same rhythm as the goods receipt and purchase order forms:
            px-4 py-2.5 and a tight gap between blocks. This was px-6 py-5 with
            space-y-5, which on a form this tall reads as a different app —
            twice the air of every other dialog, and a band of nothing under
            the header before anything to fill in. */}
          <div className="flex-1 space-y-2.5 overflow-y-auto px-5 py-3">
            {error && (
              <div
                id="bill-form-error"
                className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3"
              >
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
                <p className="text-sm text-red-400">{error}</p>
              </div>
            )}

            {!isEdit && !expenseMode && (
              <Section icon={Download} title="Deliveries Being Billed">
                {loadingReceipts && receiptChoices.length === 0 ? (
                  <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                    <Loader2 size={12} className="animate-spin" />
                    Looking for deliveries waiting to be billed...
                  </p>
                ) : receiptChoices.length === 0 ? (
                  <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
                    <Info size={12} className="mt-0.5 shrink-0 opacity-70" />
                    {supplierId
                      ? 'This supplier has nothing waiting to be billed. Type the bill by hand below.'
                      : 'No deliveries are waiting to be billed. Type the bill by hand below, or receive the goods first.'}
                  </p>
                ) : (
                  <>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <p className="text-muted-foreground text-[11px] leading-snug">
                        One bill can settle several deliveries — tick every one it covers. The
                        boxes below only filter the list; they never tick anything.
                      </p>
                      {/* Clear filters (owner, 10 Dec 2026): all four boxes back to all — the
                        supplier only while nothing is ticked — and the full list shown. */}
                      <button
                        type="button"
                        className="btn-secondary h-7 shrink-0 gap-1 px-2.5 text-xs"
                        onClick={clearFilters}
                        disabled={pulling}
                        title={
                          billedReceipts.length > 0 && supplierId
                            ? 'Clears PO No, Receipt no. and Supplier Bill No. The supplier stays while deliveries are ticked.'
                            : 'Clears Supplier Name, PO No, Receipt no. and Supplier Bill No, and shows every delivery waiting to be billed.'
                        }
                      >
                        <X size={13} aria-hidden />
                        Clear filters
                      </button>
                    </div>

                    {/* ── The ways in ──────────────────────────────────────
                      The clerk is holding the supplier's invoice. It carries
                      his name, his challan number, his own bill number and our
                      order number — and never our receipt number, which he has
                      never seen. A picker that offered only GRN numbers was
                      asking them to translate between two documents in their
                      head, which is how the wrong delivery gets billed.

                      The supplier leads, because it is the one box that is not
                      only a filter: it is the bill's own supplier, the same
                      field as the one in Bill Details below, and answering it
                      here is answering it there. */}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <label className="block">
                        <span className="form-label">
                          Supplier Name<span className="ml-0.5 text-red-400">*</span>
                        </span>
                        <SmartSelect
                          className="form-input h-8 text-xs"
                          value={supplierId}
                          onChange={(e) => chooseSupplier(e.target.value)}
                          disabled={pulling}
                        >
                          <option value="">All suppliers</option>
                          {suppliers.map((sup) => (
                            <option key={sup.id} value={sup.id}>
                              {sup.code ? `${sup.code} — ${sup.name}` : sup.name}
                            </option>
                          ))}
                        </SmartSelect>
                      </label>
                      <label className="block">
                        <span className="form-label">PO No</span>
                        <SmartSelect
                          className="form-input h-8 text-xs"
                          value={filterPo}
                          onChange={(e) => choosePo(e.target.value)}
                          disabled={pulling}
                        >
                          <option value="">All orders</option>
                          {poChoices.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.poNumber}
                            </option>
                          ))}
                        </SmartSelect>
                      </label>
                      {/* Receipt no. beside PO No, the challan box gone (owner, 10 Dec 2026): the
                        receipt list shows each delivery's challan number anyway. */}
                      <label className="block">
                        <span className="form-label">Receipt no. (ours)</span>
                        <SmartSelect
                          className="form-input h-8 text-xs"
                          value={filterGrn}
                          onChange={(e) => chooseGrn(e.target.value)}
                          disabled={pulling}
                        >
                          <option value="">All receipts</option>
                          {grnChoices.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.grnNumber}
                              {g.challanNo ? ` · ${g.challanNo}` : ''}
                            </option>
                          ))}
                        </SmartSelect>
                      </label>
                      <label className="block">
                        <span className="form-label">Supplier Bill No</span>
                        <SmartSelect
                          className="form-input h-8 text-xs"
                          value={filterBill}
                          onChange={(e) => chooseBill(e.target.value)}
                          disabled={pulling || billChoices.length === 0}
                          title={
                            billChoices.length === 0
                              ? 'None of these deliveries had a supplier bill number written down at the gate'
                              : undefined
                          }
                        >
                          <option value="">
                            {billChoices.length === 0 ? 'None recorded' : 'All bill numbers'}
                          </option>
                          {billChoices.map((b) => (
                            <option key={b} value={b}>
                              {b}
                            </option>
                          ))}
                        </SmartSelect>
                      </label>
                    </div>

                    {/* Folded until one of the boxes above is answered.

                      A bill is raised against a delivery somebody is holding
                      the paperwork for, so the question is always "which one
                      is this" and never "what is there" — and a list of every
                      unbilled delivery in the mill, open by default, is a wall
                      of numbers to scroll past on the way to the form. The
                      press below opens it anyway, because a clerk who has lost
                      the challan number still has to be able to look. */}
                    {!receiptsOpen ? (
                      <div className="border-border/70 mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-dashed px-3 py-2.5 text-xs">
                        <span className="text-muted-foreground">
                          {receiptChoices.length === 1
                            ? '1 delivery is waiting to be billed.'
                            : `${receiptChoices.length} deliveries are waiting to be billed.`}{' '}
                          Pick the supplier, PO No or receipt above to find the one on the invoice in your hand.
                        </span>
                        <button
                          type="button"
                          className="text-primary font-medium hover:underline"
                          onClick={() => setShowAllReceipts(true)}
                        >
                          Show them all
                        </button>
                      </div>
                    ) : (
                      <>
                        {/* ── What is waiting ──────────────────────────────
                          A table, not a strip of chips. "GRN-0009 PO-0006
                          650" read as a receipt, an order and six hundred and
                          fifty rupees; it was six hundred and fifty pieces,
                          and there was nowhere in it for the numbers the clerk
                          actually has in front of them. The order, the
                          challan, our receipt and their bill number come
                          first, in that order — the three the supplier quotes,
                          then ours — and every figure after them gets a column
                          with a heading over it. The money is named an
                          estimate because that is what it is: the supplier's
                          own invoice is what gets booked. */}
                        {/* The counts, so the list can be trusted: what the filters show, and
                          what is ticked — including any ticked delivery a filter now hides. */}
                        <p className="text-muted-foreground mt-2 text-[11px] tabular-nums">
                          Showing {visibleReceipts.length} of {receiptChoices.length}{' '}
                          {receiptChoices.length === 1 ? 'delivery' : 'deliveries'} ·{' '}
                          <span className={billedReceipts.length ? 'text-foreground font-medium' : ''}>
                            {billedReceipts.length} ticked
                          </span>
                          {billedReceipts.length > visibleOn && (
                            <span className="warn-text font-medium">
                              {' '}
                              ({billedReceipts.length - visibleOn} hidden by the filters — still on
                              the bill)
                            </span>
                          )}
                        </p>
                        <div className="border-border bg-card mt-1 max-h-60 overflow-auto rounded-lg border">
                          <table className="w-full min-w-[760px] border-collapse text-xs">
                            <thead className="sticky top-0 z-10">
                              <tr className="bg-secondary">
                                {/* Select all, before PO No (owner, 10 Dec 2026): ticks
                                  every delivery on screen, or unticks them all. */}
                                <th className="bg-secondary border-border text-muted-foreground w-14 border-b px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider">
                                  <label
                                    className="flex cursor-pointer items-center gap-1"
                                    title={
                                      allVisibleOn
                                        ? 'Untick every delivery shown'
                                        : 'Tick every delivery shown'
                                    }
                                  >
                                    <input
                                      type="checkbox"
                                      className="accent-primary size-3.5"
                                      checked={allVisibleOn}
                                      ref={(el) => {
                                        if (el) el.indeterminate = visibleOn > 0 && !allVisibleOn
                                      }}
                                      disabled={pulling || visibleReceipts.length === 0}
                                      onChange={selectAll}
                                      aria-label="Select all deliveries shown"
                                    />
                                    All
                                  </label>
                                </th>
                                {[
                                  ['PO No', 'w-24', 'left'],
                                  ['Challan', 'w-28', 'left'],
                                  ['Receipt', 'w-24', 'left'],
                                  ['Supplier bill', 'w-28', 'left'],
                                  ['Received', 'w-24', 'left'],
                                  ['Unbilled', 'w-24', 'right'],
                                  ['Est. value', 'w-28', 'right'],
                                ].map(([label, width, align], n) => (
                                  <th
                                    key={`${label}-${n}`}
                                    className={`${width} bg-secondary border-border text-muted-foreground border-b px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${
                                      align === 'right' ? 'text-right' : 'text-left'
                                    }`}
                                  >
                                    {label}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {visibleReceipts.length === 0 ? (
                                <tr>
                                  <td
                                    colSpan={8}
                                    className="text-muted-foreground px-2 py-6 text-center text-xs"
                                  >
                                    Nothing matches those filters. Change one, or press Clear filters.
                                  </td>
                                </tr>
                              ) : (
                                visibleReceipts.map((g, n) => {
                                  const on = billedSet.has(g.grnNumber)
                                  const left = Number(g.billing?.pendingQty ?? 0)
                                  const worth = Number(g.billing?.pendingValue ?? 0)
                                  const part = Number(g.billing?.billedQty ?? 0) > 0
                                  const flip = () => {
                                    if (pulling) return
                                    if (on) dropReceipt(g.grnNumber)
                                    else void pullFromGrn(g.id)
                                  }
                                  return (
                                    <tr
                                      key={g.id}
                                      onClick={flip}
                                      className={`border-border/50 cursor-pointer border-b last:border-0 ${
                                        on ? 'bg-primary/5' : n % 2 === 1 ? 'zebra-row' : ''
                                      }`}
                                    >
                                      <td className="px-2 py-1.5">
                                        <input
                                          type="checkbox"
                                          className="accent-primary size-3.5 align-middle"
                                          checked={on}
                                          disabled={pulling}
                                          onChange={flip}
                                          /* The whole row is the hit target.
                                            Without this the click lands twice
                                            — once on the box, once on the row
                                            — and the receipt goes on and
                                            straight back off again. */
                                          onClick={(e) => e.stopPropagation()}
                                          aria-label={`Bill ${g.grnNumber}${
                                            g.challanNo ? `, challan ${g.challanNo}` : ''
                                          }`}
                                        />
                                      </td>
                                      <td className="text-foreground px-2 py-1.5 font-mono">
                                        {ordersOf(g).length > 1 ? (
                                          <>
                                            {ordersOf(g).map((o) => (
                                              <span key={o.id} className="block">
                                                {o.poNumber}
                                              </span>
                                            ))}
                                            <span className="badge-info mt-0.5 inline-block font-sans text-[10px]">One receipt · {ordersOf(g).length} POs</span>
                                          </>
                                        ) : (
                                          poNumbersOf(g) || '—'
                                        )}
                                        {/* Only while the bill has no supplier
                                          — until then the list spans all of
                                          them and a receipt number says
                                          nothing about whose delivery it was. */}
                                        {!supplierId && supplierOfGrn(g)?.name && (
                                          <span className="text-muted-foreground block max-w-[10rem] truncate font-sans text-[10px]">
                                            {supplierOfGrn(g)!.name}
                                          </span>
                                        )}
                                      </td>
                                      <td
                                        className={`px-2 py-1.5 font-mono ${
                                          g.challanNo ? 'text-foreground' : 'text-muted-foreground'
                                        }`}
                                      >
                                        {g.challanNo || '—'}
                                      </td>
                                      <td className="text-muted-foreground px-2 py-1.5 font-mono">
                                        {g.grnNumber}
                                      </td>
                                      <td
                                        className={`px-2 py-1.5 font-mono ${
                                          g.supplierInvoiceNo
                                            ? 'text-foreground'
                                            : 'text-muted-foreground'
                                        }`}
                                      >
                                        {g.supplierInvoiceNo || '—'}
                                      </td>
                                      <td className="text-muted-foreground whitespace-nowrap px-2 py-1.5">
                                        {g.grnDate
                                          ? new Date(g.grnDate).toLocaleDateString('en-IN', {
                                              day: '2-digit',
                                              month: 'short',
                                              year: 'numeric',
                                            })
                                          : '—'}
                                      </td>
                                      <td className="px-2 py-1.5 text-right">
                                        <span className="text-foreground tabular-nums">
                                          {left.toLocaleString('en-IN')}
                                        </span>
                                        {/* Part-billed is the one that has
                                          caught people out: the receipt is on
                                          this list because something is still
                                          owed on it, not because nothing has
                                          been billed. Under the figure it
                                          qualifies, rather than in a column of
                                          its own that is empty on most rows. */}
                                        {part && (
                                          <span className="block text-[10px] warn-text">
                                            part billed
                                          </span>
                                        )}
                                      </td>
                                      <td className="text-muted-foreground px-2 py-1.5 text-right tabular-nums">
                                        {worth > 0 ? `₹${inr(worth)}` : '—'}
                                      </td>
                                    </tr>
                                  )
                                })
                              )}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}

                    <div className="text-muted-foreground mt-1.5 space-y-1 text-[11px]">
                      {multiPoOnBill.map((g) => (
                        <p key={g.id} className="text-foreground flex items-start gap-1.5">
                          <Info size={12} className="text-primary mt-px shrink-0" />
                          <span>
                            <span className="font-mono font-medium">{g.grnNumber}</span> covers {ordersOf(g).length} POs ({poNumbersOf(g)}): its
                            unbilled lines from each are below, each showing its PO. Remove any line this invoice does not cover — a
                            line is never billed twice.
                          </span>
                        </p>
                      ))}
                      <p className="flex items-center gap-1.5">
                        {pulling ? (
                          <>
                            <Loader2 size={11} className="animate-spin" />
                            Reading the delivery...
                          </>
                        ) : (
                          billedReceipts.length > 0 && (
                            <>
                              <Info size={11} className="shrink-0 opacity-70" />
                              {mayChangeRate
                                ? 'Quantities come from the receipt and are locked; change a rate only where their invoice differs.'
                                : 'Quantities come from the receipt and rates from the order; only an Admin or Super Admin can change a rate.'}
                            </>
                          )
                        )}
                      </p>
                      {/* Said out loud rather than left to be discovered. The
                        server pages at a hundred, and a picker quietly showing
                        a subset of what is owed is how a delivery goes unbilled
                        for a quarter. */}
                      {receiptTotal > grns.length && (
                        // warn-text: a darker amber on the light theme, readable on white (owner, 10 Dec 2026).
                        <p className="warn-text flex items-start gap-1.5 font-medium">
                          <TriangleAlert size={12} className="mt-px shrink-0" />
                          Showing the {grns.length} most recent unbilled receipts of {receiptTotal}
                          {supplierId ? ' for this supplier' : ''}. Pick the supplier first, or
                          start the bill from the delivery on the goods receipt screen.
                        </p>
                      )}
                    </div>
                  </>
                )}
              </Section>
            )}

            <Section icon={FileText} title="Bill Details">
              {/* `auto-fit`, not a fixed two columns — their bill's own
                number pairs with its date, and when we booked it pairs
                with when it falls due, on any phone wide enough to hold
                a date field without clipping it to "dd-mm-yyy". Supplier
                and the reverse charge note take `col-span-full` rather
                than a fixed span, so they stay full width whether the
                row beside them has resolved to one column or three —
                one carries a GSTIN line under it and the other a
                paragraph, and either beside a lone date field would read
                as unbalanced. */}
              <div
                className={`grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] gap-2.5 md:grid-cols-4 ${
                  // Six on an expense bill, whose form is held narrower: eight
                  // left the date boxes too tight for their own calendar icon.
                  // Location and reverse charge then share the second row.
                  expenseMode ? 'xl:grid-cols-6' : 'xl:grid-cols-7'
                }`}
              >
                <div className="col-span-full md:col-span-2">
                  <label className="form-label" htmlFor="bill-supplier">
                    Supplier Name<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <SmartSelect
                    id="bill-supplier"
                    className="form-input"
                    value={supplierId}
                    onChange={(e) => chooseSupplier(e.target.value)}
                  >
                    <option value="">Select...</option>
                    {supplierChoices.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code ? `${s.code} — ${s.name}` : s.name}
                      </option>
                    ))}
                  </SmartSelect>
                  {expenseMode && suppliers.length > 0 && supplierChoices.length === 0 && (
                    <p className="mt-1 text-xs warn-text">
                      No service suppliers yet. Add one in Masters → Suppliers with category
                      Service, Transport or Other.
                    </p>
                  )}
                  {supplier && (
                    <p className="text-muted-foreground mt-1 text-xs">
                      {supplier.gstin ? (
                        <>
                          GSTIN {supplier.gstin} ·{' '}
                          {taxMode === 'CGST_SGST'
                            ? 'within the state, CGST + SGST'
                            : 'other state, IGST'}
                        </>
                      ) : isReverseCharge ? (
                        'Not registered — the GST on this bill is ours to pay, not theirs'
                      ) : (
                        'No GSTIN on file — this bill will carry no GST'
                      )}
                    </p>
                  )}
                </div>

                <div className="xl:col-span-2">
                  {/* The bill is booked with their invoice on the desk, so this is
                the document's own number rather than an afterthought. It is
                also what stops the same invoice being booked twice. Two
                columns wide on a big screen: bill numbers like
                "BPF/INV/2210" were cut off once the Terms box joined the row. */}
                  <label className="form-label" htmlFor="bill-supplier-no">
                    Supplier Bill No<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <SuggestInput
                    id="bill-supplier-no"
                    className="form-input"
                    placeholder="As printed on their bill"
                    value={supplierInvoiceNo}
                    onValueChange={typeBillNo}
                    suggestions={billNoSuggestions}
                  />
                  {/* A prompt, not an alarm. An empty box on a form nobody has
                filled in yet has not gone wrong — it is simply not done, and
                amber on first sight reads as a mistake already made. */}
                  {!supplierInvoiceNo.trim() && (
                    <span className="text-muted-foreground mt-1 block text-xs">
                      Put the supplier’s bill number in
                    </span>
                  )}
                </div>

                <div>
                  <label className="form-label" htmlFor="bill-supplier-date">
                    Bill date<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <input
                    id="bill-supplier-date"
                    type="date"
                    className="form-input"
                    value={supplierInvoiceDate}
                    onChange={(e) => changeInvoiceDate(e.target.value)}
                  />
                  {!supplierInvoiceDate && (
                    <span className="text-muted-foreground mt-1 block text-xs">
                      Put the date on their bill
                    </span>
                  )}
                </div>

                {/* No "ERP entry date" box (owner, 10 Dec 2026): the day the bill is
                  entered is taken by itself — today for a new bill, the day it
                  was first booked for one being corrected (billDate). */}
                {/* Payment Terms (owner, 11 Dec 2026): the supplier's own, from Supplier Master —
                  one term per supplier — and "+ Add new terms" saves a new one back there
                  without leaving the bill. Their days set the due date beside it. */}
                <div>
                  <label className="form-label" htmlFor="bill-terms">
                    Payment Terms
                  </label>
                  <SmartSelect
                    id="bill-terms"
                    className="form-input"
                    value={paymentTerm}
                    onChange={(e) => changeTerm(e.target.value)}
                    onCreate={supplierId ? (typed) => setAddingTerms(typed) : undefined}
                    createNoun="payment terms"
                    disabled={!supplierId}
                  >
                    <option value="">
                      {!supplierId ? 'Pick the supplier first' : supplier?.paymentTerms?.trim() ? 'None' : 'No terms saved'}
                    </option>
                    {supplier?.paymentTerms?.trim() && (
                      <option value={supplier.paymentTerms.trim()}>{supplier.paymentTerms.trim()}</option>
                    )}
                  </SmartSelect>
                </div>

                <div>
                  <label className="form-label" htmlFor="bill-due">
                    Due date
                  </label>
                  <input
                    id="bill-due"
                    type="date"
                    className="form-input"
                    value={dueDate}
                    onChange={(e) => changeDueDate(e.target.value)}
                  />
                </div>

                {expenseMode && (
                  <div className="col-span-full md:col-span-2">
                    <label className="form-label" htmlFor="bill-location">
                      Location
                    </label>
                    <div className="relative">
                      <MapPin
                        size={15}
                        className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                      />
                      <SmartSelect
                        id="bill-location"
                        className="form-input pl-9"
                        value={warehouseId}
                        onChange={(e) => setWarehouseId(e.target.value)}
                      >
                        <option value="">Head office</option>
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </SmartSelect>
                    </div>
                  </div>
                )}

                <div
                  className={
                    expenseMode ? 'col-span-full flex items-end pb-2.5 md:col-span-2 xl:col-span-4' : 'col-span-full'
                  }
                >
                  <label
                    className="text-foreground inline-flex cursor-pointer items-center gap-2 text-sm"
                    title="Common on transport and on bills from unregistered parties"
                  >
                    <input
                      type="checkbox"
                      checked={isReverseCharge}
                      onChange={(e) => setIsReverseCharge(e.target.checked)}
                    />
                    Reverse charge
                    <span className="text-muted-foreground text-xs">
                      — we pay this bill’s GST to the government, not the supplier
                    </span>
                  </label>
                </div>
              </div>
            </Section>

            {(overBilled.length > 0 || rateDrift.length > 0) && (
              <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
                <TriangleAlert size={16} className="warn-text mt-0.5 shrink-0" />
                <div className="warn-text min-w-0 space-y-1 text-xs">
                  {overBilled.map((l, i) => {
                    const unit = itemById.get(l.itemId)?.uom?.symbol ?? ''
                    const billed = Number(pcsOf(l).toFixed(3))
                    const room = Number(l.pendingQty)
                    const short = Number((billed - room).toFixed(3))
                    return (
                      <p key={`o${i}`} className="break-words">
                        {nameInWords(itemById.get(l.itemId)) ?? 'A line'}: Billed {billed} {unit} · received {room} {unit}
                        {l.grnNumber ? ` on ${l.grnNumber}` : ''} · short {short} {unit} — a debit note for {short} {unit} plus
                        tax is raised in draft.
                      </p>
                    )
                  })}
                </div>
              </div>
            )}

            {/*
            The rate half of the three-way match.

            Quantity has always been checked against the receipt. The rate was
            not, so a supplier could bill the goods that did arrive at any
            price. Each mismatch now has to be answered before the bill saves:
            take their rate, with a reason, or hold them to the order's and
            claim the difference back.
          */}
            {rateDrift.length > 0 && (
              <div className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
                <div className="flex items-start gap-2">
                  <TriangleAlert size={15} className="mt-0.5 shrink-0 warn-text" />
                  <p className="text-sm warn-text">
                    {rateDrift.length === 1
                      ? 'One line is billed at a different rate than the order agreed.'
                      : `${rateDrift.length} lines are billed at a different rate than the order agreed.`}{' '}
                    Say what to do with each before saving.
                  </p>
                </div>

                {rateDrift.map((l) => {
                  const index = lines.indexOf(l)
                  const billed = num(l.unitPrice)
                  const ordered = l.orderedRate!
                  const diff = billed - ordered
                  const totalDiff = diff * num(l.qty)
                  const higher = diff > 0

                  return (
                    <div
                      key={`rv${index}`}
                      className="border-border bg-secondary/40 rounded-md border p-2.5"
                    >
                      <p className="text-foreground text-sm">
                        {itemById.get(l.itemId)?.name ?? 'A line'}
                      </p>
                      {itemShade(itemById.get(l.itemId)) && (
                        <p className="text-muted-foreground text-[11px]">{itemShade(itemById.get(l.itemId))}</p>
                      )}
                      <p className="text-muted-foreground mt-0.5 text-xs">
                        Order ₹{inr(ordered)} · billed ₹{inr(billed)} ·{' '}
                        <span className={higher ? 'warn-text' : 'text-emerald-400'}>
                          {higher ? '+' : ''}
                          {inr(diff)} each, {higher ? '+' : ''}
                          {inr(totalDiff)} on this line
                        </span>
                      </p>

                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setLine(index, { rateAction: 'ACCEPT' })}
                          className={`rounded-md border px-2.5 py-1.5 text-xs transition ${
                            l.rateAction === 'ACCEPT'
                              ? 'border-amber-500/60 bg-amber-500/15 warn-text'
                              : 'border-border text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          Accept ₹{inr(billed)}
                        </button>
                        <button
                          type="button"
                          onClick={() => setLine(index, { rateAction: 'DEBIT_NOTE' })}
                          className={`rounded-md border px-2.5 py-1.5 text-xs transition ${
                            l.rateAction === 'DEBIT_NOTE'
                              ? 'border-teal-500/60 bg-teal-500/15 teal-ink'
                              : 'border-border text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {higher
                            ? `Book ₹${inr(ordered)} and claim the difference`
                            : `Book ₹${inr(ordered)}`}
                        </button>
                      </div>

                      {l.rateAction === 'DEBIT_NOTE' && higher && (
                        <p className="text-muted-foreground mt-1.5 text-[11px]">
                          A debit note for ₹{inr(totalDiff)} plus tax is raised in draft. Nothing is
                          sent to the supplier until somebody sends it.
                        </p>
                      )}
                    </div>
                  )
                })}

                {needsRateReason && (
                  <label className="block">
                    <span className="form-label">Why the higher rate was agreed</span>
                    <input
                      id="bill-rate-reason"
                      className="form-input h-9"
                      value={rateVarianceReason}
                      onChange={(e) => setRateVarianceReason(e.target.value)}
                      placeholder="e.g. yarn price rose, agreed with the supplier on the phone"
                    />
                  </label>
                )}
              </div>
            )}

            {/* Lines */}
            <Section
              icon={Package}
              title={expenseMode ? 'Expense Details' : 'Item Details'}
              actions={
                <button
                  type="button"
                  onClick={() => setLines((p) => [...p, freshLine()])}
                  className="btn-secondary text-xs"
                  data-grid-add
                  aria-keyshortcuts="Alt+A"
                  title="Add line (Alt+A)"
                >
                  <Plus size={14} /> Add line
                </button>
              }
            >
              {expenseMode && categories.length > 0 && expenseHeads.length === 0 && (
                <p className="text-muted-foreground mb-2 flex items-start gap-1.5 text-xs">
                  <Info size={13} className="mt-px shrink-0" />
                  <span>
                    No expense heads yet. Add a category called &ldquo;Expenses&rdquo; in Masters →
                    Item Categories and put heads under it — Electricity, Rent, Repairs &amp;
                    Maintenance — or use &ldquo;+ Add a new expense head…&rdquo; in the list below.
                    Until then every item is listed.
                  </span>
                </p>
              )}
              <div className="border-border hidden overflow-x-auto rounded-lg border sm:block">
                <table className="w-full min-w-[900px] text-sm">
                  <thead>
                    <tr className="border-border bg-secondary/70 border-b">
                      {[
                        'Item',
                        expenseMode ? 'Description' : 'Against receipt',
                        'Qty',
                        'Rate',
                        'Disc %',
                        'GST %',
                        'Amount (₹)',
                        '',
                      ].map((h, i) => (
                        <th
                          key={h || i}
                          className={`text-muted-foreground px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${
                            ['Qty', 'Rate', 'Disc %', 'GST %', 'Amount (₹)'].includes(h)
                              ? 'text-right'
                              : 'text-left'
                          }`}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody data-grid>
                    {lines.map((line, i) => {
                      const item = itemById.get(line.itemId)
                      return (
                        <tr
                          key={i}
                          data-grid-row
                          className="border-border/50 border-b last:border-0 [&>td]:align-top"
                        >
                          <td className="min-w-[200px] px-3 py-1.5">
                            <SmartSelect
                              className="form-input h-8"
                              value={line.itemId}
                              onChange={(e) => pickItem(i, e.target.value)}
                              aria-label={`Line ${i + 1} item`}
                            >
                              {itemChoices(line.itemId)}
                            </SmartSelect>
                            {itemShade(item) && (
                              <p className="text-muted-foreground mt-0.5 text-[10px]">{itemShade(item)}</p>
                            )}
                            {item?.hsnCode && (
                              <p className="text-muted-foreground mt-0.5 font-mono text-[10px]">
                                {expenseMode ? 'HSN/SAC' : 'HSN'} {item.hsnCode}
                              </p>
                            )}
                            {expenseMode &&
                              item &&
                              !line.poLineId &&
                              categories.length > 0 &&
                              !isExpenseHead(item) && (
                                <p className="warn-text mt-0.5 text-[11px]">
                                  Not an expense head — goods should come in on a receipt
                                </p>
                              )}
                          </td>
                          <td className="min-w-[130px] px-3 py-1.5">
                            {expenseMode ? (
                              <>
                                <input
                                  className="form-input h-8"
                                  value={line.description ?? ''}
                                  onChange={(e) => setLine(i, { description: e.target.value })}
                                  placeholder="e.g. Sept 2026, meter 40231"
                                  aria-label={`Line ${i + 1} description`}
                                />
                                {line.poNumber && (
                                  <p className="text-muted-foreground mt-0.5 text-[10px]">
                                    {line.poNumber}
                                    {line.pendingQty != null ? ` · ${line.pendingQty} left to bill` : ''}
                                  </p>
                                )}
                                {lineTags(line, i, 'h-7', `bill-line-dept-${i}`)}
                              </>
                            ) : line.grnNumber ? (
                              <>
                                <span className="badge-info">{line.grnNumber}</span>
                                {line.receiptPo && (
                                  <span data-line-po className="text-muted-foreground ml-1.5 font-mono text-[10px]">
                                    {line.receiptPo}
                                  </span>
                                )}
                                {line.pendingQty != null && (
                                  <p className="text-muted-foreground mt-0.5 text-[10px]">
                                    {line.pendingQty} left to bill
                                  </p>
                                )}
                                {/* This bill claims the whole delivery, the
                                  rejected part included — so it is said here,
                                  where the person booking it can still act on
                                  it, rather than left for whoever reconciles
                                  the payment to notice on their own. */}
                                {Boolean(line.rejectedQty) && (
                                  <p className="mt-0.5 text-[10px] warn-text">
                                    {line.rejectedQty} rejected — raise a debit note for it
                                  </p>
                                )}
                              </>
                            ) : (
                              <span className="text-muted-foreground text-xs">Not matched</span>
                            )}
                          </td>
                          <td className="w-28 px-3 py-1.5">
                            {/* The wheel and the arrow keys move this by whole units.
                           Not 0.001, which moved it by a thousandth of a piece; and not 1,
                           which would refuse 1500.5 metres of fabric outright. It steps
                           by one while still accepting a decimal that is typed. */}
                            {line.grnLineId ? (
                              // Locked (owner, 10 Dec 2026): billed as it arrived on the receipt.
                              <input
                                disabled
                                className="form-input bg-secondary/60 text-muted-foreground h-8 cursor-not-allowed text-right tabular-nums"
                                value={String(line.qty)}
                                aria-label={`Line ${i + 1} quantity`}
                                title="From the receipt — the quantity cannot be changed here"
                              />
                            ) : (
                            <StepInput
                              decimals
                              className="form-input h-8 text-right"
                              value={String(line.qty)}
                              onValueChange={(v) => setLine(i, { qty: v })}
                              aria-label={`Line ${i + 1} quantity`}
                              aria-invalid={!!lineQtyProblem(line)}
                            />
                            )}
                            {unitPicker(line, i)}
                            <QtyProblem className="text-right" text={lineQtyProblem(line)} />
                          </td>
                          <td className="w-28 px-3 py-1.5">
                            <StepInput
                              decimals
                              className="form-input h-8 text-right"
                              value={String(line.unitPrice)}
                              onValueChange={(v) => setLineRate(i, v)}
                              aria-label={`Line ${i + 1} rate`}
                              disabled={rateLocked(line)}
                              title={rateLocked(line) ? RATE_LOCKED_NOTE : undefined}
                            />
                            {line.orderedRate != null && (
                              <p className="text-muted-foreground mt-0.5 text-right text-[10px]" title={rateLocked(line) ? RATE_LOCKED_NOTE : undefined}>
                                ordered {inr(line.orderedRate)}
                                {rateLocked(line) && ' · set by the order'}
                              </p>
                            )}
                            {rateLocked(line) && <span className="sr-only">{RATE_LOCKED_NOTE}</span>}
                          </td>
                          <td className="w-20 px-3 py-1.5">
                            <StepInput
                              decimals
                              max={100}
                              className="form-input h-8 text-right"
                              value={String(line.discount)}
                              onValueChange={(v) => setLine(i, { discount: v })}
                              aria-label={`Line ${i + 1} discount`}
                            />
                          </td>
                          <td className="w-20 px-3 py-1.5">
                            <StepInput
                              decimals
                              max={100}
                              className="form-input h-8 text-right"
                              disabled={taxMode === 'NONE'}
                              value={taxMode === 'NONE' ? '' : String(line.gstRate)}
                              onValueChange={(v) => setLine(i, { gstRate: v })}
                              aria-label={`Line ${i + 1} GST rate`}
                            />
                          </td>
                          <td className="w-32 px-3 py-2 text-right font-medium tabular-nums">
                            {inr(totals.lineGross[i] ?? 0)}
                          </td>
                          <td className="w-12 px-3 py-1.5">
                            <div className="flex items-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setLines((p) => (p.length === 1 ? p : p.filter((_, x) => x !== i)))
                                }
                                disabled={lines.length === 1}
                                className="btn-ghost text-muted-foreground p-1 hover:text-red-400 disabled:opacity-25"
                                aria-label={`Remove line ${i + 1}`}
                                aria-keyshortcuts="Alt+Delete"
                                data-grid-remove
                              >
                                <Trash2 size={13} />
                              </button>
                              {/* Hand-added lines only: one off a receipt or a
                                service order bills that line, once. */}
                              {!line.grnLineId && !line.grnNumber && !line.poLineId && (
                                <button
                                  type="button"
                                  className="btn-ghost text-muted-foreground hover:text-primary p-1"
                                  onClick={() => copyLine(i)}
                                  aria-label={`Copy row ${i + 1}`}
                                  title="Copy this line (Alt+C)"
                                  aria-keyshortcuts="Alt+C"
                                  data-grid-copy
                                >
                                  <Copy size={13} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* Same lines, one card each, for a screen too narrow for eight
              columns. Every field a line has sits under the last instead of
              off the right edge of a table nobody can widen on a phone. */}
              <div className="space-y-3 sm:hidden">
                {lines.map((line, i) => {
                  const item = itemById.get(line.itemId)
                  const fieldLabel =
                    'text-muted-foreground text-[10px] font-semibold uppercase tracking-wider'

                  return (
                    <div key={i} className="border-border bg-card rounded-lg border p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-muted-foreground text-xs font-semibold tabular-nums">
                          Line {i + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setLines((p) => (p.length === 1 ? p : p.filter((_, x) => x !== i)))
                          }
                          disabled={lines.length === 1}
                          className="btn-ghost text-muted-foreground p-1 hover:text-red-400 disabled:opacity-25"
                          aria-label={`Remove line ${i + 1}`}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>

                      <div className="space-y-1">
                        <label className={fieldLabel}>Item</label>
                        <SmartSelect
                          className="form-input h-9 w-full"
                          value={line.itemId}
                          onChange={(e) => pickItem(i, e.target.value)}
                          aria-label={`Line ${i + 1} item`}
                        >
                          {itemChoices(line.itemId)}
                        </SmartSelect>
                        {itemShade(item) && <p className="text-muted-foreground text-[10px]">{itemShade(item)}</p>}
                        {item?.hsnCode && (
                          <p className="text-muted-foreground font-mono text-[10px]">
                            {expenseMode ? 'HSN/SAC' : 'HSN'} {item.hsnCode}
                          </p>
                        )}
                        {expenseMode && item && !line.poLineId && categories.length > 0 && !isExpenseHead(item) && (
                          <p className="warn-text text-[11px]">
                            Not an expense head — goods should come in on a receipt
                          </p>
                        )}
                      </div>

                      <div className="mt-2">
                        <p className={fieldLabel}>
                          {expenseMode ? 'Description' : 'Against receipt'}
                        </p>
                        {expenseMode ? (
                          <>
                            <input
                              className="form-input h-9 w-full"
                              value={line.description ?? ''}
                              onChange={(e) => setLine(i, { description: e.target.value })}
                              placeholder="e.g. Sept 2026, meter 40231"
                              aria-label={`Line ${i + 1} description`}
                            />
                            {lineTags(line, i, 'h-9')}
                          </>
                        ) : line.grnNumber ? (
                          <>
                            <span className="badge-info">{line.grnNumber}</span>
                            {line.receiptPo && (
                              <span data-line-po className="text-muted-foreground ml-1.5 font-mono text-[10px]">
                                {line.receiptPo}
                              </span>
                            )}
                            {line.pendingQty != null && (
                              <p className="text-muted-foreground mt-0.5 text-[10px]">
                                {line.pendingQty} left to bill
                              </p>
                            )}
                            {Boolean(line.rejectedQty) && (
                              <p className="mt-0.5 text-[10px] warn-text">
                                {line.rejectedQty} rejected — raise a debit note for it
                              </p>
                            )}
                          </>
                        ) : (
                          <span className="text-muted-foreground text-xs">Not matched</span>
                        )}
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className={fieldLabel}>Qty</label>
                          {line.grnLineId ? (
                            // Locked (owner, 10 Dec 2026): billed as it arrived on the receipt.
                            <input
                              disabled
                              className="form-input bg-secondary/60 text-muted-foreground h-9 w-full cursor-not-allowed text-right tabular-nums"
                              value={String(line.qty)}
                              aria-label={`Line ${i + 1} quantity`}
                              title="From the receipt — the quantity cannot be changed here"
                            />
                          ) : (
                          <StepInput
                            decimals
                            className="form-input h-9 w-full text-right"
                            value={String(line.qty)}
                            onValueChange={(v) => setLine(i, { qty: v })}
                            aria-label={`Line ${i + 1} quantity`}
                            aria-invalid={!!lineQtyProblem(line)}
                          />
                          )}
                          {unitPicker(line, i)}
                          <QtyProblem className="text-right" text={lineQtyProblem(line)} />
                        </div>
                        <div className="space-y-1">
                          <label className={fieldLabel}>Rate</label>
                          <StepInput
                            decimals
                            className="form-input h-9 w-full text-right"
                            value={String(line.unitPrice)}
                            onValueChange={(v) => setLineRate(i, v)}
                            aria-label={`Line ${i + 1} rate`}
                            disabled={rateLocked(line)}
                            title={rateLocked(line) ? RATE_LOCKED_NOTE : undefined}
                          />
                          {line.orderedRate != null && (
                            <p className="text-muted-foreground text-right text-[10px]">
                              ordered {inr(line.orderedRate)}
                              {rateLocked(line) && ' · set by the order'}
                            </p>
                          )}
                          {rateLocked(line) && <p className="text-muted-foreground text-right text-[10px]">{RATE_LOCKED_NOTE}</p>}
                        </div>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className={fieldLabel}>Disc %</label>
                          <StepInput
                            decimals
                            max={100}
                            className="form-input h-9 w-full text-right"
                            value={String(line.discount)}
                            onValueChange={(v) => setLine(i, { discount: v })}
                            aria-label={`Line ${i + 1} discount`}
                          />
                        </div>
                        <div className="space-y-1">
                          <label className={fieldLabel}>GST %</label>
                          <StepInput
                            decimals
                            max={100}
                            className="form-input h-9 w-full text-right"
                            disabled={taxMode === 'NONE'}
                            value={taxMode === 'NONE' ? '' : String(line.gstRate)}
                            onValueChange={(v) => setLine(i, { gstRate: v })}
                            aria-label={`Line ${i + 1} GST rate`}
                          />
                        </div>
                      </div>

                      <div className="border-border/70 mt-2.5 flex items-center justify-between border-t pt-2">
                        <span className={fieldLabel}>Amount</span>
                        <span className="font-medium tabular-nums">
                          {inr(totals.lineGross[i] ?? 0)}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </Section>

            {/* The money, in two columns as on the purchase order: what can be
              changed on the left — the discount, the charges and, on an expense
              bill, the TDS — and the sum on the right, ending in what the
              supplier is actually paid. A goods bill has no TDS card; one
              already carrying TDS keeps it, and the sum still shows it. */}
            <div className="grid items-start gap-2.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
              <div className="space-y-2.5">
                <Section icon={Tag} title="Discount & Charges">
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <label htmlFor="bill-discount" className="text-muted-foreground text-sm">
                        Discount on the whole bill (₹)
                      </label>
                      <StepInput
                        id="bill-discount"
                        className="form-input h-8 w-36 text-right"
                        decimals
                        placeholder="0"
                        value={discountAmount}
                        onValueChange={setDiscountAmount}
                      />
                    </div>
                    {/* The same charges table as the order: pick, type the
                      amount; the GST comes from Masters → Charges, and is
                      changed only behind the pencil, by users allowed to. A
                      bill may carry the same charge twice, so rows are keyed
                      by position. */}
                    <PurchaseChargesTable
                      rows={charges.map(
                        (c, i): ChargeTableRow => ({
                          key: String(i),
                          name: c.taxSnapshot?.name ?? chargeTypes.find((ct) => ct.id === c.chargeTypeId)?.name ?? `Charge ${i + 1}`,
                          unit: c.amountMode === 'PERCENT' ? '%' : 'INR',
                          typed: String(c.amount),
                          enteredAmount: priced.charges[i]?.enteredAmount ?? num(c.amount),
                          config: configForCharge(c),
                          priced: priced.charges[i],
                          unsavedChange: Boolean(c.taxOverride),
                          savedAs:
                            c.taxOverride || !c.taxSnapshot
                              ? undefined
                              : c.sourceChargeId
                                ? 'as on the order'
                                : 'as saved on this bill',
                        })
                      )}
                      split={taxMode}
                      goodsValue={priced.goodsTaxable}
                      canChangeTax={can('masters', 'edit')}
                      hsnOptions={hsnCodes}
                      addOptions={chargeTypes.map((t) => ({ id: t.id, name: t.name }))}
                      onAmount={(key, v) =>
                        setCharges((rows) => rows.map((x, y) => (y === Number(key) ? { ...x, amount: v } : x)))
                      }
                      onUnit={(key, unit, typed) =>
                        setCharges((rows) =>
                          rows.map((x, y) =>
                            y === Number(key) ? { ...x, amountMode: unit === '%' ? 'PERCENT' : 'FIXED', amount: typed } : x
                          )
                        )
                      }
                      onRemove={(key) => setCharges((rows) => rows.filter((_, y) => y !== Number(key)))}
                      onAdd={(id) => {
                        const type = chargeTypes.find((ct) => ct.id === id)
                        // Its GST starts as the type sets under Masters → Charges; a
                        // usual SAC that has gone inactive falls back to manual.
                        const sacStillActive = type?.defaultGstMode === 'HSN' && hsnCodes.some((h) => h.id === type?.defaultHsnCodeId)
                        const mode: ChargeGstMode = type?.defaultGstMode === 'HSN' && !sacStillActive ? 'MANUAL' : (type?.defaultGstMode ?? 'MANUAL')
                        setCharges((rows) => [
                          ...rows,
                          {
                            chargeTypeId: id,
                            fresh: true,
                            amount: '',
                            gstMode: mode,
                            hsnCodeId: mode === 'HSN' ? (type?.defaultHsnCodeId ?? '') : '',
                            gstRate: Number(type?.defaultGstRate) > 0 ? String(Number(type?.defaultGstRate)) : '',
                          },
                        ])
                      }}
                      onTaxChange={(key, config) =>
                        setCharges((rows) =>
                          rows.map((x, y) => (y === Number(key) ? { ...x, taxOverride: config ?? undefined } : x))
                        )
                      }
                      preview={previewBillCharge}
                      onMasterRate={async (key, rate) => {
                        const id = charges[Number(key)]?.chargeTypeId
                        if (!id) return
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
                        // Every row of this charge on the bill takes the new setting.
                        setCharges((rows) =>
                          rows.map((x) =>
                            x.chargeTypeId === id
                              ? { ...x, taxOverride: undefined, taxSnapshot: undefined, fresh: true }
                              : x
                          )
                        )
                      }}
                      emptyHint={
                        charges.length === 0 ? (
                          <p className="text-muted-foreground text-xs">
                            Freight, transport, packing… Type each as the figure before GST; its GST is added on top.
                          </p>
                        ) : null
                      }
                      footer={
                        chargeNote && charges.length > 0 ? (
                          <p className="text-muted-foreground flex items-center gap-1 text-xs">
                            <Info size={12} className="shrink-0" />
                            {poId === chargeNote.poId
                              ? `Charges from ${chargeNote.poNumber} added — check them against the supplier's bill`
                              : `These charges came from ${chargeNote.poNumber}; this bill now covers more than one order — check them against the supplier's bill`}
                          </p>
                        ) : null
                      }
                    />
                  </div>
                </Section>

                {expenseMode && (
                  <Section icon={Percent} title="TDS">
                    <ExpenseTdsPanel
                      sections={tdsSections}
                      sectionId={tdsSectionId}
                      onSection={(id) => {
                        tdsChosen.current = true
                        setTdsSectionId(id)
                        if (!id) {
                          setTdsAuto(true)
                          setTdsTyped('')
                        }
                      }}
                      auto={tdsAuto}
                      onAuto={(a) => {
                        setTdsAuto(a)
                        // The typed box starts from the worked-out figure.
                        if (!a && !tdsTyped) setTdsTyped(String(totals.tds))
                      }}
                      typed={tdsTyped}
                      onTyped={setTdsTyped}
                      computed={Math.round((totals.taxable * tdsRateInUse) / 100)}
                      rate={tdsChoice ? tdsRateInUse : null}
                      panMissing={panMissing}
                      taxable={totals.taxable}
                      yearSoFar={yearSoFar}
                      onSectionAdded={(id) => {
                        tdsChosen.current = true
                        void api
                          .get<{ data: TdsChoice[] }>(`/purchase/tds/sections?date=${billDate}`)
                          .then((r) => {
                            setTdsSections(r.data)
                            setTdsSectionId(id)
                          })
                          .catch(() => setTdsSectionId(id))
                      }}
                    />
                  </Section>
                )}
              </div>

              <Section icon={Calculator} title="Summary">
                <div className="space-y-1.5 text-sm">
                  <PurchaseSummary
                    result={priced}
                    split={taxMode}
                    totalLabel="Bill total"
                    itemNames={lines.map((l) => {
                      const it = itemById.get(l.itemId)
                      return it ? [it.name, itemShade(it)].filter(Boolean).join(' · ') : (l.description ?? 'Line')
                    })}
                    chargeNames={charges.map((c, i) => c.taxSnapshot?.name ?? chargeTypes.find((ct) => ct.id === c.chargeTypeId)?.name ?? `Charge ${i + 1}`)}
                    extra={
                      <>
                        {isReverseCharge && totals.tax > 0 && (
                          <p className="text-xs warn-text">
                            Reverse charge: the ₹{inr(totals.tax)} of GST is ours to pay, not part of what
                            the supplier is paid.
                          </p>
                        )}
                        {(totals.tds > 0 || (expenseMode && tdsChoice)) && (
                          <>
                            <Row
                              label={`Less TDS${(tdsChoice?.section ?? tdsSection) ? ` · ${tdsChoice?.section ?? tdsSection}` : ''}`}
                              value={-totals.tds}
                            />
                            <div className="border-primary/25 bg-primary/10 flex items-center justify-between rounded-lg border px-3 py-2">
                              <span className="text-foreground font-semibold">Net payable</span>
                              <span className="text-primary text-lg font-semibold tabular-nums">
                                ₹{inr(totals.balance)}
                              </span>
                            </div>
                            <p className="text-muted-foreground text-xs">
                              Paying this settles the bill in full — the TDS goes to the government.
                            </p>
                          </>
                        )}
                      </>
                    }
                  />
                  {expenseMode && !isEdit && (
                    <label className="border-border flex cursor-pointer items-start gap-2 border-t pt-2.5">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={payNow}
                        onChange={(e) => setPayNow(e.target.checked)}
                      />
                      <span>
                        <span className="text-foreground font-medium">Paid now</span>
                        <span className="text-muted-foreground block text-xs">
                          Settled on the spot — the payment is saved with the bill and it shows as Paid.
                        </span>
                      </span>
                    </label>
                  )}
                </div>
              </Section>
            </div>

            {payNow && expenseMode && !isEdit && (
              <CashPaymentSection
                value={payment}
                onChange={(p) => setPayment((prev) => ({ ...prev, ...p }))}
                amount={totals.balance}
              />
            )}
          </div>

          {/* Footer — stays put, so Save is always one press away. */}
          <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-3 border-t px-5 py-3.5">
            <button type="button" onClick={onClose} className="btn-secondary" disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={saving} data-hotkey="save" aria-keyshortcuts="Control+S Meta+S">
              {saving && <Loader2 size={15} className="animate-spin" />}
              {isEdit ? 'Save changes' : payNow && expenseMode ? 'Book & pay' : 'Book bill'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-foreground tabular-nums">{inr(value)}</span>
    </div>
  )
}
