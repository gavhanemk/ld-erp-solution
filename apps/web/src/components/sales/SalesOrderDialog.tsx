'use client'

import { lockBodyScroll } from '@/lib/scrollLock'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  Copy,
  FileText,
  Handshake,
  Hash,
  Loader2,
  MapPin,
  Package,
  Paperclip,
  Plus,
  Receipt,
  Save,
  Send,
  ShieldAlert,
  ShoppingBag,
  StickyNote,
  Tag,
  Pencil,
  Trash2,
  User,
  UserRound,
  X,
} from 'lucide-react'
import { api, ApiError, can, currentUser } from '@/lib/api'
import { GST_STATES } from '@/lib/gstStates'
import { amountInWords } from '@ld-erp/shared'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import { SalesOrderDocument, type SalesOrderPrint } from '@/components/print/docs/SalesOrderDocument'
import { fetchEveryPage } from '@/lib/export'
import { formatDate, formatRupees } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { Section } from '@/components/purchase/Section'
import { AttachmentsBox, type AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SuggestInput } from '@/components/ui/SuggestInput'
import { StepInput } from '@/components/ui/StepInput'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { loadInHouseBrands, numberHint, otherBrandLines, suggestedBrand, type OwnBrand } from '@/components/sales/brand'
import { SizeQtyGrid, type SizeOption } from './SizeQtyGrid'
import { ColourPicker } from './ColourPicker'
import { ColourSizeGrid } from './ColourSizeGrid'
import { BomLinks, OrderBomWindow, type OrderBomAsk } from '@/components/masters/OrderBomWindow'
import { JOB_WORK_SAC, orderTotals, sacRateIn } from './orderTotals'
import { SaleCharges, chargeDraftsOf, chargesToPrice, chargesToSave, type SaleChargeDraft } from './SaleCharges'
import {
  CustomerPanel,
  billingAddressOf,
  deliveryAddressOf,
  taxModeWords,
  type CustomerContext,
  type CustomerOption,
} from './CustomerPanel'
import { isAdminRole } from '@/lib/access'
import { CustomerMasterDialog } from './CustomerMasterDialog'
import { useSalespersonPicker } from './SalespersonSelect'
import { MasterQuickDialog } from '@/components/masters/MasterQuickDialog'
import { outsideBrandFormFields } from '@/components/masters/brandFormFields'
import { brokerFormFields } from '@/components/masters/brokerFormFields'

/** Whose material an order is made from (31 Dec 2026). */
type MaterialSource = 'CUSTOMER' | 'OURS' | 'MIXED'

interface ItemOption {
  id: string
  code: string
  name: string
  color: string | null
  categoryId: string | null
  styleId: string | null
  style: { id: string; code: string; name: string } | null
  hsnCode: string | null
  imageUrl: string | null
  /** The rate the item's HSN code carries, sent here by the items list. */
  taxRate: { rate: string | number } | null
  hsn: { gstRate: string | number; priceLimit: string | number | null; rateAbove: string | number | null } | null
  /** The garment this is one colour of (a variant); none for the garment itself or a plain item. */
  parentItemId?: string | null
  /** Its unit, as the printed order shows it. */
  uom?: { symbol: string } | null
}

interface CategoryOption {
  id: string
  name: string
  parentId: string | null
}

interface StyleOption {
  id: string
  code: string
  name: string
  /** Whose style it is: LD Cotton Mills or VHAGAR. */
  brandType?: string | null
  /** The brand it is made under: Stich Code apart from LD Cotton Mills. */
  brandId?: string | null
  sizeGroupId: string | null
  colors: string[] | null
  fabricType: string | null
  /** The fabric item it is made of, when linked: its name is the style's fabric. */
  fabricItem?: { name: string } | null
  imageUrl: string | null
}

interface SizeGroupOption {
  id: string
  name: string
  gender: string | null
  isActive?: boolean
  sizes: Array<SizeOption & { sequence: number }>
}

/** A code in the HSN / SAC master, for the rate a job charge's SAC carries. */
interface HsnOption {
  code: string
  gstRate: string | number
  isActive?: boolean
}

interface BrokerOption {
  id: string
  /** SELF is the master's record for a direct sale. */
  code?: string | null
  name: string
  brokeragePercent: string | number | null
}

interface ChargeTypeOption {
  id: string
  name: string
  defaultGstRate: string | number
  isActive: boolean
  applyOnSale: boolean
  /** How a sale takes the charge unless its row says otherwise. */
  taxTreatment?: 'INCLUSIVE' | 'EXCLUSIVE' | 'NON_TAXABLE'
  /** Taxed at the goods' rate; false: at defaultGstRate. */
  followsGoodsRate?: boolean
}

/**
 * A line's BOM price, as GET /sales/quotations/bom-price gives it: the approved
 * BOM's (null: none with a price or cost). A draft comes back with its version
 * and no figures, only so the line can say it waits for approval.
 */
/** A line's BOMs to open from the order: its style and colour, the approved one, and one waiting for approval. */
interface BomLinkInfo {
  styleId: string
  colour: string | null
  approved: { id: string; version: string; color: string | null } | null
  draft: { id: string; version: string; color: string | null } | null
}

interface BomPrice {
  version: string
  status: string
  color: string | null
  cost: number | null
  price: number | null
  marginPercent: number | null
}

/** One line as it is being typed: strings, because that is what boxes hold. */
interface LineDraft {
  key: string
  /** The saved line this is, on an amendment; none for a line added now. */
  id?: string
  /**
   * The garment picked, when it comes in colours (9 Dec 2026, the owner: the
   * garment is one item, its colours picked on the line). Each colour picked
   * is a line of its own with `itemId` that colour's item — saved, made and
   * dispatched as before — and the lines sharing this show as one row. Before
   * a colour is picked the row is one line with no `itemId`.
   */
  parentItemId?: string
  /** What the row is narrowed by. Filled from the item once one is picked. */
  categoryId: string
  subcategoryId: string
  styleId: string
  /** The style number as typed, or as filled in from the item. */
  styleCode: string
  itemId: string
  /**
   * The size run picked on the line, for a garment whose style has none.
   * A style with its own run always uses that one.
   */
  sizeGroupId: string
  /** Pieces by size id. */
  sizes: Record<string, string>
  /** Pieces, for a line with no size run. */
  qty: string
  unitPrice: string
  /**
   * The rate is to come from the item's BOM ('pending', until its price is
   * read) or did ('filled'). Typing a rate clears it, so a typed rate is never
   * replaced.
   */
  bomRate?: 'pending' | 'filled'
  discount: string
  /** Typed only for an item that is not one colour of a style. */
  color: string
  gender: string
  fabric: string
  /**
   * The fabric was filled in, not typed (26 Dec 2026, the owner): the one the
   * BOM has for this colour, else the style's. It follows the line's colour
   * until someone picks or types another.
   */
  fabricAuto?: boolean
  printName: string
  description: string
  taxExempt: boolean
  /** On a job-work order: the SAC/HSN and GST rate the job charge is billed under. */
  jobHsn: string
  jobGst: string
  /** What a B-grade piece is billed at; empty bills it at the line's rate. */
  bGradeRate: string
  /**
   * The job worker this garment goes to and their charge per piece (31 Dec 2026, the owner: "if Job Work Charges and
   * Job Worker Name are entered in BOM, pre-fill both in SO and MO, keep both editable"). An MO made from the order
   * starts from them. Never printed for the customer.
   */
  jobWorkerId: string
  jobWorkRate: string
  /** Filled in from the line's approved BOM, not picked or typed: it follows the BOM until someone does. */
  jobWorkAuto?: boolean
}

/** The approved BOM's job worker and job work charge, as GET /sales/quotations/bom-price gives them. */
interface BomJobWork {
  jobWorkerId: string | null
  jobWorkerName: string | null
  rate: number | null
}

type ChargeDraft = SaleChargeDraft

/** A saved order as the detail returns it — what the form reopens from. */
interface SavedOrder {
  id: string
  /** The customer's brand it is made for, a reference only (Masters → Outside Brands). */
  outsideBrandId?: string | null
  soNumber: string
  status: string
  version: number
  createdById: string
  /** Who raised and who confirmed it: the names its printout signs with. */
  createdBy?: { name: string } | null
  approvedBy?: { name: string } | null
  approvedAt?: string | null
  sentForApprovalAt: string | null
  customerId: string
  brandId: string
  orderDate: string
  deliveryDate: string | null
  customerPORef: string | null
  customerPODate: string | null
  deliveryAddress: string | null
  billingAddress: string | null
  reference: string | null
  placeOfSupplyCode: string | null
  salesperson: string | null
  brokerId: string | null
  brokeragePercent: string | number | null
  discountAmount: string | number
  otherCharges: string | number
  isJobWork: boolean
  ownMaterialBilling?: 'IN_JOB_CHARGE' | 'BILLED'
  materialSource?: MaterialSource | null
  ownMaterialMarkupPct?: string | number | null
  notes: string | null
  terms: string | null
  charges: Array<{ chargeTypeId: string; amount: string | number; gstRate: string | number; taxTreatment?: 'INCLUSIVE' | 'EXCLUSIVE' | 'NON_TAXABLE' }>
  lines: Array<{
    id: string
    itemId: string
    styleCode: string | null
    color: string | null
    gender: string | null
    fabric: string | null
    printName: string | null
    description: string | null
    taxExempt: boolean
    totalQty: string | number
    unitPrice: string | number
    discount: string | number
    hsnCode?: string | null
    gstRate?: string | number
    bGradeRate?: string | number | null
    jobWorkerId?: string | null
    jobWorker?: { id: string; name: string } | null
    jobWorkRate?: string | number | null
    sizes: Array<{ sizeId: string; qty: string | number }>
  }>
}

type LastRates = Record<string, { unitPrice: number; soNumber: string; orderDate: string }>

/** What Save hands the preview, and Confirm & Save hands `save`: which button, and a credit release's reason. */
type SaveArgs = { confirm: boolean; reason?: string }

const GENDERS: Array<[string, string]> = [
  ['MALE', "Men's"],
  ['FEMALE', "Women's"],
  ['UNISEX', 'Unisex'],
]

let lineKey = 0
const blankLine = (): LineDraft => ({
  key: `l${++lineKey}`,
  categoryId: '',
  subcategoryId: '',
  styleId: '',
  styleCode: '',
  itemId: '',
  sizeGroupId: '',
  sizes: {},
  qty: '',
  unitPrice: '',
  discount: '',
  color: '',
  gender: '',
  fabric: '',
  printName: '',
  description: '',
  taxExempt: false,
  jobHsn: '',
  jobGst: '',
  bGradeRate: '',
  jobWorkerId: '',
  jobWorkRate: '',
  jobWorkAuto: true,
})

/**
 * Saved or quoted lines, each one colour's item: those of one garment marked
 * with it and put together, where its first colour was, so they show as one
 * row with its colours (9 Dec 2026).
 */
const groupColours = (lines: LineDraft[], itemMap: Map<string, ItemOption>): LineDraft[] => {
  const marked = lines.map((l) => {
    const parent = itemMap.get(l.itemId)?.parentItemId
    return parent ? { ...l, parentItemId: parent } : l
  })
  const out: LineDraft[] = []
  for (const l of marked) {
    if (l.parentItemId && out.some((o) => o.parentItemId === l.parentItemId)) continue
    out.push(...(l.parentItemId ? marked.filter((m) => m.parentItemId === l.parentItemId) : [l]))
  }
  return out
}

const today = () => new Date().toISOString().slice(0, 10)
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')
const round2 = (n: number) => Math.round(n * 100) / 100

const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const num = (v: string | number | null | undefined) => (v == null || v === '' ? '' : String(Number(v)))

/**
 * Column widths of the line table, as on the purchase order form: the item and
 * where it is filed in one column that takes the room left, the row's buttons
 * at its end.
 */
const COL = {
  num: 'w-10',
  item: '',
  style: 'w-36',
  colour: 'w-40',
  // Lakhs of pieces and crores of rupees fit without running onto the next column (16 Dec 2026).
  qty: 'w-24',
  rate: 'w-28',
  discount: 'w-16',
  tax: 'w-14',
  amount: 'w-36',
  actions: 'w-16',
} as const

function TotalRow({ label, value, quiet = false }: { label: string; value: string; quiet?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={`tabular-nums ${quiet ? 'text-muted-foreground' : 'text-foreground'}`}>{value}</span>
    </div>
  )
}

/** A label and a control with its icon drawn inside, as on the purchase order form. */
function Field({
  label,
  icon: Icon,
  htmlFor,
  required = false,
  className = '',
  help,
  children,
}: {
  label: string
  icon?: React.ElementType
  htmlFor?: string
  required?: boolean
  className?: string
  help?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <label className="form-label" htmlFor={htmlFor}>
        {label}
        {required && <span className="text-destructive ml-0.5">*</span>}
      </label>
      {Icon ? (
        <div className="relative">
          <Icon
            size={14}
            className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
          />
          {children}
        </div>
      ) : (
        children
      )}
      {help && <p className="text-muted-foreground mt-1 text-[11px] leading-snug">{help}</p>}
    </div>
  )
}

/** A small caption over a box inside a line's detail row. */
function Mini({ label, className = '', children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="text-muted-foreground mb-1 block text-xs font-medium">{label}</span>
      {children}
    </label>
  )
}

/**
 * The sales order form: a new order, a draft not yet confirmed, or an
 * amendment to a confirmed order (`amend`), which keeps the old version.
 *
 * Laid out like the purchase order form and carrying what the mill's old
 * system did. Basic Details in five columns: order no., date, customer, type
 * and broker; then brokerage, the buyer's PO and the salesperson; then
 * where it goes and when; then the bill-to address and a reference. The
 * customer is read back under them, with the place of supply.
 *
 * A line is found the way Purchase finds one, every box tied to the others:
 * category and sub-category narrow the items and styles, and picking an item
 * by code or name fills the rest. Under each line sit its sizes (the style's
 * run, or one picked for a garment with none), fabric, print name,
 * description and whether it is exempt from GST. Every number box steps with
 * the mouse wheel and the arrow keys, and none goes below nothing.
 *
 * Charges are picked from Masters → Charges, each with its own GST, as on the
 * purchase bill; other charges carry no tax. Files and terms sit beside the
 * totals. Saving is Save as draft, or Confirm order — a manager is involved
 * only when the customer is over their credit limit or blacklisted.
 *
 * GST is shown as the server will charge it, but the server works it out
 * again on save — this screen's figures are a preview, never the record.
 */
export function SalesOrderDialog({
  open,
  orderId,
  fromQuoteId = null,
  fromMoId = null,
  amend = false,
  onClose,
  onSaved,
}: {
  open: boolean
  /** A draft to change or an order to amend, or null for a new order. */
  orderId: string | null
  /** A quotation the new order is won from: the form opens filled in from it. */
  fromQuoteId?: string | null
  /**
   * A direct manufacturing order with no sales order of its own yet (16 Dec
   * 2026, the owner: "Link to a sales order" had nowhere to go when none
   * existed): the form opens filled in with what it makes, and confirming it
   * links the two the same way picking it from that list would.
   */
  fromMoId?: string | null
  /** Amend a confirmed order rather than edit a draft. */
  amend?: boolean
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  // ── The lists the form picks from ─────────────────────────────────────
  const [customers, setCustomers] = useState<CustomerOption[]>([])
  const [brokers, setBrokers] = useState<BrokerOption[]>([])
  const [items, setItems] = useState<ItemOption[]>([])
  const [categories, setCategories] = useState<CategoryOption[]>([])
  const [styles, setStyles] = useState<StyleOption[]>([])
  const [sizeGroups, setSizeGroups] = useState<SizeGroupOption[]>([])
  const [chargeTypes, setChargeTypes] = useState<ChargeTypeOption[]>([])
  const [hsnIndex, setHsnIndex] = useState<Map<string, HsnOption>>(new Map())
  const [loadingLists, setLoadingLists] = useState(false)

  // ── The order ──────────────────────────────────────────────────────────
  const [saved, setSaved] = useState<SavedOrder | null>(null)
  const [isJobWork, setIsJobWork] = useState(false)
  /** Job work: our own trims used on it covered by the job charge, or billed to the customer, as agreed. */
  const [ownBilling, setOwnBilling] = useState<'IN_JOB_CHARGE' | 'BILLED'>('IN_JOB_CHARGE')
  /** Whose material it is made from (31 Dec 2026): null on an order saved before, until it is picked. */
  const [materialSource, setMaterialSource] = useState<MaterialSource | null>(null)
  /** Our material billed at our cost plus this much (%). */
  const [markup, setMarkup] = useState('')
  // An order from before shows as it was saved: job work is the customer's material.
  const sourceShown: MaterialSource = materialSource ?? (isJobWork ? 'CUSTOMER' : 'OURS')
  /** Whose material: Customer's and Mixed are job work; Mixed bills what we give. */
  const pickSource = (s: MaterialSource) => {
    setMaterialSource(s)
    setIsJobWork(s !== 'OURS')
    if (s === 'MIXED') setOwnBilling('BILLED')
  }
  const [customerId, setCustomerId] = useState('')
  // The Customer master's form over this one: a new customer, or the picked one's details changed.
  const [customerForm, setCustomerForm] = useState<{ editId?: string; typed?: string } | null>(null)
  // Bumped when the picked customer's details change, so their credit and GST are read again.
  const [customerVersion, setCustomerVersion] = useState(0)
  // The Agents & Brokers form over this one: a new broker, or the picked one's details changed.
  const [brokerForm, setBrokerForm] = useState<{ editId?: string; typed?: string } | null>(null)
  // The own brand the order is made under, carried by everything made for it.
  const [brands, setBrands] = useState<OwnBrand[]>([])
  const [brandId, setBrandId] = useState('')
  /** Picked by hand (or from a saved order or quotation): no longer follows the styles. */
  const [brandPicked, setBrandPicked] = useState(false)
  /**
   * The customer's brand the order is for (Masters → Outside Brands): a
   * reference only — the number comes from the in house brand (16 Dec 2026,
   * the owner). Follows the styles until picked; its MOs take it.
   */
  const [outsideBrands, setOutsideBrands] = useState<Array<{ id: string; name: string }>>([])
  const [outsideBrandId, setOutsideBrandId] = useState('')
  const [outsidePicked, setOutsidePicked] = useState(false)
  /** "+ Add new" in the Outside brand box: what was typed. */
  const [outsideForm, setOutsideForm] = useState<string | null>(null)
  const [orderDate, setOrderDate] = useState(today())
  // The number a new order will take, shown before it is saved (9 Dec 2026); given on save.
  const [nextNumber, setNextNumber] = useState('')
  const [deliveryDate, setDeliveryDate] = useState('')
  const [poRef, setPoRef] = useState('')
  const [poDate, setPoDate] = useState('')
  const [reference, setReference] = useState('')
  const [brokerId, setBrokerId] = useState('')
  const [brokerPct, setBrokerPct] = useState('')
  const [salesperson, setSalesperson] = useState('')
  // The Salesperson box: Masters → Salespersons, added to and changed from here (9 Dec 2026).
  const salespersonPicker = useSalespersonPicker({ open, id: 'so-salesperson', value: salesperson, onChange: setSalesperson, className: 'form-input pl-9', placeholder: 'Who took the order' })
  const [deliveryAddress, setDeliveryAddress] = useState('')
  const [billingAddress, setBillingAddress] = useState('')
  /** A state picked for this order, or '' for the customer's own. */
  const [placeOfSupply, setPlaceOfSupply] = useState('')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState('')
  const [billDiscount, setBillDiscount] = useState('')
  const [charges, setCharges] = useState<ChargeDraft[]>([])
  const [otherCharges, setOtherCharges] = useState('')
  const [lines, setLines] = useState<LineDraft[]>([blankLine()])
  const filesRef = useRef<AttachmentsBoxHandle>(null)
  /** The quotation this order comes from, as it opened. */
  const [fromQuote, setFromQuote] = useState<{ id: string; quoteNumber: string } | null>(null)
  const [fromMo, setFromMo] = useState<{ id: string; moNumber: string } | null>(null)

  // Once somebody has changed one of these by hand, picking a different
  // customer no longer overwrites it.
  const [typeTouched, setTypeTouched] = useState(false)
  const [brokerTouched, setBrokerTouched] = useState(false)
  const [addressTouched, setAddressTouched] = useState(false)
  const [billingTouched, setBillingTouched] = useState(false)

  const [context, setContext] = useState<CustomerContext | null>(null)
  const [contextLoading, setContextLoading] = useState(false)
  const [lastRates, setLastRates] = useState<LastRates>({})
  /** Each line's BOM price, by item, style and colour; read once each. */
  const [bomPrices, setBomPrices] = useState<Record<string, BomPrice | null>>({})
  const bomAsked = useRef(new Set<string>())
  /** Each line's BOMs to open, by the same key. */
  const [bomLinkMap, setBomLinkMap] = useState<Record<string, BomLinkInfo | null>>({})
  /** The fabric each line's BOM has for its colour, by the same key (null: none). */
  const [bomFabricMap, setBomFabricMap] = useState<Record<string, string | null>>({})
  /** The job worker and job work charge each line's approved BOM names, by the same key (null: none). */
  const [bomJobWorkMap, setBomJobWorkMap] = useState<Record<string, BomJobWork | null>>({})
  /** Suppliers marked Job worker, for a line's job worker; and the names of any a saved line still names. */
  const [jobWorkers, setJobWorkers] = useState<Array<{ id: string; name: string }>>([])
  const [jobWorkerNames, setJobWorkerNames] = useState<Record<string, string>>({})
  /** The job work charge is a cost: shown and typed only by those who may see costs. */
  const seesJobWorkRate = can('masters.costing', 'view')
  /** A line's BOM opened over the order (16 Dec 2026): made, changed or approved here; then the line reads its BOM again. */
  const [bomAsk, setBomAsk] = useState<{ ask: OrderBomAsk; line: LineDraft } | null>(null)
  /** The order type the last time it was looked at, so a change to job work can be seen. */
  const wasJobWork = useRef(false)
  const bomKey = (l: LineDraft) => `${l.itemId}|${l.styleCode.trim().toLowerCase()}|${l.color.trim().toLowerCase()}`

  const [saving, setSaving] = useState<'draft' | 'confirm' | 'amend' | null>(null)
  /** Set when confirming needs a reason to release a credit hold: what to show. */
  const [releaseAsk, setReleaseAsk] = useState<string | null>(null)
  const preview = usePreviewConfirm<SaveArgs>()
  /** Why a confirmed order is changing. Kept with the version it replaces. */
  const [amendReason, setAmendReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  // Escape closes this form only (not the windows behind it), and the page
  // behind does not scroll while the form is up.
  useEscape(() => {
    if (!saving && !releaseAsk) onClose()
  }, open)
  // The first box has focus on open, Tab goes round inside, and focus goes
  // back to the button that opened it.
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open)
  useEffect(() => {
    if (!open) return
    return lockBodyScroll()
  }, [open])

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  /** A garment's colours: its variants, each its own item, by colour. */
  const coloursOf = useMemo(() => {
    const m = new Map<string, ItemOption[]>()
    for (const it of items) if (it.parentItemId) m.set(it.parentItemId, [...(m.get(it.parentItemId) ?? []), it])
    for (const list of m.values()) list.sort((a, b) => (a.color ?? a.code).localeCompare(b.color ?? b.code))
    return m
  }, [items])
  /** Whether "Same rate for all colours" is off for a garment's row, by the garment. */
  const [ownRates, setOwnRates] = useState<Record<string, boolean>>({})
  const styleById = useMemo(() => new Map(styles.map((s) => [s.id, s])), [styles])
  const groupById = useMemo(() => new Map(sizeGroups.map((g) => [g.id, g])), [sizeGroups])
  /** The brand each garment's style is made under, for the brand the order is suggested under. */
  const lineBrandIds = useMemo(
    () =>
      lines
        .filter((l) => l.itemId || l.styleCode.trim())
        .map((l) => {
          const typed = l.styleCode.trim().toLowerCase()
          const style = styleById.get(l.styleId) ?? (typed ? styles.find((x) => x.code.toLowerCase() === typed) : undefined) ?? styleById.get(itemById.get(l.itemId)?.styleId ?? '')
          return style?.brandId ?? null
        }),
    [lines, styleById, styles, itemById]
  )
  // Until someone picks a brand, it follows the garments: Stich Code styles, Stich Code.
  useEffect(() => {
    if (brandPicked || !brands.length) return
    const next = suggestedBrand(brands, lineBrandIds, isJobWork)
    if (next && next !== brandId) setBrandId(next)
  }, [brandPicked, brands, lineBrandIds, isJobWork, brandId])
  useEffect(() => {
    if (outsidePicked) return
    const first = lineBrandIds[0] ?? null
    const theirs = first && lineBrandIds.every((id) => id === first) && outsideBrands.some((b) => b.id === first) ? first : ''
    if (theirs !== outsideBrandId) setOutsideBrandId(theirs)
  }, [outsidePicked, lineBrandIds, outsideBrands, outsideBrandId])
  const brand = brands.find((b) => b.id === brandId)
  const otherBrand = otherBrandLines(brand, lineBrandIds, brands)
  const sizesOfGroup = useMemo(
    () => new Map(sizeGroups.map((g) => [g.id, [...g.sizes].sort((a, b) => a.sequence - b.sequence)])),
    [sizeGroups]
  )
  /** Size runs that have sizes in them, to pick from on a line. */
  const sizeCodeById = useMemo(() => new Map(sizeGroups.flatMap((g) => g.sizes.map((z) => [z.id, z.code] as const))), [sizeGroups])
  const runChoices = useMemo(() => sizeGroups.filter((g) => g.sizes.length > 0 && g.isActive !== false), [sizeGroups])
  const chargeTypeById = useMemo(() => new Map(chargeTypes.map((c) => [c.id, c])), [chargeTypes])

  /** Where an item is filed: its category, or a sub-category and the parent above it. */
  const filingOf = (item: ItemOption | undefined, cats: CategoryOption[] = categories) => {
    const cat = cats.find((c) => c.id === item?.categoryId)
    if (!cat) return { categoryId: '', subcategoryId: '' }
    return cat.parentId ? { categoryId: cat.parentId, subcategoryId: cat.id } : { categoryId: cat.id, subcategoryId: '' }
  }

  /** A reopened garment whose colours have different rates keeps "Same rate for all colours" off. */
  const withOwnRates = (ls: LineDraft[]) => {
    const own: Record<string, boolean> = {}
    for (const l of ls) {
      if (l.parentItemId && ls.some((m) => m.parentItemId === l.parentItemId && Number(m.unitPrice) !== Number(l.unitPrice))) own[l.parentItemId] = true
    }
    setOwnRates(own)
    return ls
  }

  /*
   * Opening: a clean form, the lists, and — for a draft or an amendment — the
   * order itself. Everything is fetched fresh each time, so a customer or item
   * added a minute ago in Masters is there to pick.
   */
  useEffect(() => {
    if (!open) return
    let alive = true
    setError(null)
    setSaved(null)
    setIsJobWork(false)
    setOwnBilling('IN_JOB_CHARGE')
    setMaterialSource('OURS')
    setMarkup('')
    setCustomerId('')
    setBrandId('')
    setBrandPicked(false)
    setOrderDate(today())
    setDeliveryDate('')
    setPoRef('')
    setPoDate('')
    setReference('')
    setOutsideBrandId('')
    setOutsidePicked(false)
    setOutsideForm(null)
    setBrokerId('')
    setBrokerPct('')
    setSalesperson('')
    setDeliveryAddress('')
    setBillingAddress('')
    setPlaceOfSupply('')
    setNotes('')
    setTerms('')
    setBillDiscount('')
    setCharges([])
    setOtherCharges('')
    setLines([blankLine()])
    setOwnRates({})
    setTypeTouched(false)
    setBrokerTouched(false)
    setAddressTouched(false)
    setBillingTouched(false)
    setContext(null)
    setLastRates({})
    setBomPrices({})
    setBomLinkMap({})
    setBomFabricMap({})
    setBomJobWorkMap({})
    bomAsked.current.clear()
    setAmendReason('')
    setFromQuote(null)
    setFromMo(null)
    setLoadingLists(true)

    void (async () => {
      try {
        const [c, br, it, cat, st, sg, ct, hsn, order, ownBrands, outside] = await Promise.all([
          fetchEveryPage<CustomerOption>((p) => `/masters/customers?active=true&limit=200&page=${p}`),
          fetchEveryPage<BrokerOption>((p) => `/masters/brokers?active=true&limit=200&page=${p}`),
          fetchEveryPage<ItemOption>(
            (p) => `/masters/items?type=FINISHED_GOOD&active=true&limit=200&page=${p}&sort=name&order=asc`
          ),
          fetchEveryPage<CategoryOption>((p) => `/masters/item-categories?limit=200&page=${p}`),
          // Production styles only: one still in sampling cannot be ordered.
          fetchEveryPage<StyleOption>((p) => `/masters/styles?limit=200&stage=PRODUCTION&page=${p}`),
          fetchEveryPage<SizeGroupOption>((p) => `/masters/size-groups?limit=200&page=${p}`),
          // The charge rows are the charge master's: a failure costs the
          // charges box, not the form.
          fetchEveryPage<ChargeTypeOption>((p) => `/masters/charge-types?limit=200&page=${p}`).catch(() => ({
            rows: [] as ChargeTypeOption[],
          })),
          // For the rate of a job charge's SAC; without it the usual rate shows.
          fetchEveryPage<HsnOption>((p) => `/masters/hsn-codes?limit=200&page=${p}`).catch(() => ({ rows: [] as HsnOption[] })),
          orderId ? api.get<{ data: SavedOrder }>(`/sales/orders/${orderId}`) : Promise.resolve(null),
          loadInHouseBrands().catch(() => [] as OwnBrand[]),
          fetchEveryPage<{ id: string; name: string }>((p) => `/masters/brands?active=true&type=CUSTOM&limit=200&page=${p}`).catch(() => ({ rows: [] as Array<{ id: string; name: string }> })),
        ])
        const quote =
          !orderId && fromQuoteId
            ? await api
                .get<{
                  data: {
                    id: string
                    quoteNumber: string
                    customerId: string
                    brandId: string
                    outsideBrandId?: string | null
                    isJobWork: boolean
                    customerRef: string | null
                    salesperson: string | null
                    discountAmount: string | number
                    terms: string | null
                    notes: string | null
                    lines: Array<{
                      itemId: string
                      styleCode: string | null
                      color: string | null
                      description: string | null
                      qty: string | number
                      unitPrice: string | number
                      discount: string | number
                      /** Size by size, when the quotation was split; none when it was priced by the piece only. */
                      sizes?: Array<{ sizeId: string; qty: string | number }>
                    }>
                    charges?: Array<{ chargeTypeId: string; amount: string | number; taxTreatment?: 'INCLUSIVE' | 'EXCLUSIVE' | 'NON_TAXABLE' }>
                  }
                }>(`/sales/quotations/${fromQuoteId}`)
                .then((r) => r.data)
            : null
        const moPrefill =
          !orderId && fromMoId
            ? await api
                .get<{
                  data: {
                    moNumber: string
                    customerId: string | null
                    brandId: string
                    outsideBrandId: string | null
                    isJobWork: boolean
                    materialSource?: MaterialSource | null
                    lines: Array<{
                      styleId: string
                      styleCode: string
                      color: string | null
                      itemId: string | null
                      totalQty: number
                      sizes: Array<{ sizeId: string; qty: number }>
                    }>
                  }
                }>(`/production/orders/${fromMoId}/so-prefill`)
                .then((r) => r.data)
            : null
        if (!alive) return
        const itemMap = new Map(it.rows.map((i) => [i.id, i]))
        const styleMap = new Map(st.rows.map((s) => [s.id, s]))
        const groupOfSize = new Map(sg.rows.flatMap((g) => g.sizes.map((s) => [s.id, g.id] as const)))
        const customerList = [...c.rows].sort((x, y) => x.name.localeCompare(y.name))
        setCustomers(customerList)
        setBrands(ownBrands)
        setOutsideBrands([...outside.rows].sort((x, y) => x.name.localeCompare(y.name)))
        setBrokers([...br.rows].sort((x, y) => x.name.localeCompare(y.name)))
        setItems(it.rows)
        setCategories([...cat.rows].sort((x, y) => x.name.localeCompare(y.name)))
        setStyles([...st.rows].sort((x, y) => x.code.localeCompare(y.code)))
        setSizeGroups(sg.rows)
        const hsnMap = new Map(hsn.rows.filter((h) => h.isActive !== false).map((h) => [h.code.replace(/\s+/g, ''), h]))
        setHsnIndex(hsnMap)
        setChargeTypes(
          ct.rows.filter((x) => x.isActive && x.applyOnSale).sort((x, y) => x.name.localeCompare(y.name))
        )

        if (order) {
          const o = order.data
          setSaved(o)
          setBrandId(o.brandId)
          setBrandPicked(true)
          setOutsideBrandId(o.outsideBrandId ?? '')
          setOutsidePicked(true)
          setIsJobWork(o.isJobWork)
          setOwnBilling(o.ownMaterialBilling ?? 'IN_JOB_CHARGE')
          setMaterialSource(o.materialSource ?? null)
          setMarkup(Number(o.ownMaterialMarkupPct ?? 0) ? String(Number(o.ownMaterialMarkupPct)) : '')
          setCustomerId(o.customerId)
          setOrderDate(day(o.orderDate))
          setDeliveryDate(day(o.deliveryDate))
          setPoRef(o.customerPORef ?? '')
          setPoDate(day(o.customerPODate))
          setReference(o.reference ?? '')
          setBrokerId(o.brokerId ?? '')
          setBrokerPct(o.brokeragePercent != null ? String(Number(o.brokeragePercent)) : '')
          setSalesperson(o.salesperson ?? '')
          setDeliveryAddress(o.deliveryAddress ?? '')
          const cust = customerList.find((x) => x.id === o.customerId)
          setBillingAddress(o.billingAddress ?? (cust ? billingAddressOf(cust) : ''))
          // Kept only when it is not simply the customer's own state.
          const own = cust ? cust.shippingStateCode || cust.billingStateCode || cust.gstin?.slice(0, 2) : null
          setPlaceOfSupply(o.placeOfSupplyCode && o.placeOfSupplyCode !== own ? o.placeOfSupplyCode : '')
          setNotes(o.notes ?? '')
          setTerms(o.terms ?? '')
          setBillDiscount(Number(o.discountAmount) > 0 ? String(Number(o.discountAmount)) : '')
          setOtherCharges(Number(o.otherCharges) > 0 ? String(Number(o.otherCharges)) : '')
          setCharges(chargeDraftsOf(o.charges))
          // A job worker a saved line names, by name, even one no longer listed as a job worker.
          setJobWorkerNames((m) => ({ ...m, ...Object.fromEntries(o.lines.filter((l) => l.jobWorker).map((l) => [l.jobWorker!.id, l.jobWorker!.name])) }))
          setLines(
            o.lines.length
              ? withOwnRates(groupColours(o.lines.map((l) => {
                  const item = itemMap.get(l.itemId)
                  const styleRun = item?.styleId ? styleMap.get(item.styleId)?.sizeGroupId : null
                  return {
                    ...blankLine(),
                    id: l.id,
                    ...filingOf(item, cat.rows),
                    styleId: item?.styleId ?? '',
                    styleCode: l.styleCode ?? (item?.styleId ? (styleMap.get(item.styleId)?.code ?? '') : ''),
                    itemId: l.itemId,
                    // A garment with no run of its own: the run its sizes came from.
                    sizeGroupId: !styleRun && l.sizes.length ? (groupOfSize.get(l.sizes[0].sizeId) ?? '') : '',
                    sizes: Object.fromEntries(l.sizes.map((s) => [s.sizeId, String(Number(s.qty))])),
                    qty: l.sizes.length ? '' : String(Number(l.totalQty)),
                    unitPrice: String(Number(l.unitPrice)),
                    discount: Number(l.discount) > 0 ? String(Number(l.discount)) : '',
                    color: item?.color ? '' : (l.color ?? ''),
                    gender: l.gender ?? '',
                    fabric: l.fabric ?? '',
                    printName: l.printName ?? '',
                    description: l.description ?? '',
                    taxExempt: l.taxExempt,
                    jobHsn: o.isJobWork ? (l.hsnCode ?? '') : '',
                    // An override only when it is not simply what the SAC carries,
                    // so reopening a draft does not freeze the rate.
                    jobGst:
                      o.isJobWork && !l.taxExempt && l.gstRate != null && Number(l.gstRate) !== sacRateIn(hsnMap, l.hsnCode)
                        ? String(Number(l.gstRate))
                        : '',
                    bGradeRate: l.bGradeRate != null ? String(Number(l.bGradeRate)) : '',
                    jobWorkerId: l.jobWorkerId ?? '',
                    jobWorkRate: l.jobWorkRate != null ? String(Number(l.jobWorkRate)) : '',
                    // Nothing named on the saved line: it follows the BOM, as a new line does.
                    jobWorkAuto: !l.jobWorkerId && l.jobWorkRate == null,
                  }
                }), itemMap))
              : [blankLine()]
          )
          // A saved draft's choices are its own: do not overwrite them.
          setTypeTouched(true)
          setBrokerTouched(true)
          setAddressTouched(true)
          setBillingTouched(true)
        } else if (quote) {
          // Won from a quotation: its customer, terms, garments, rates and, on
          // a line quoted size by size, its sizes. A line quoted by the piece
          // only (and every line of a quotation saved before sizes) still has
          // its pieces to split, when its garment is made in sizes.
          setFromQuote({ id: quote.id, quoteNumber: quote.quoteNumber })
          const cust = customerList.find((x) => x.id === quote.customerId)
          setCustomerId(quote.customerId)
          if (cust) {
            setDeliveryAddress(deliveryAddressOf(cust))
            setBillingAddress(billingAddressOf(cust))
            setBrokerId(cust.brokerId ?? '')
            setBrokerPct(cust.brokeragePercent != null ? String(Number(cust.brokeragePercent)) : '')
          }
          pickSource(quote.isJobWork ? 'CUSTOMER' : 'OURS')
          // The quotation's brand goes on to the order.
          if (quote.brandId) {
            setBrandId(quote.brandId)
            setBrandPicked(true)
          }
          // And its outside brand, a reference, as quoted.
          if (quote.outsideBrandId) {
            setOutsideBrandId(quote.outsideBrandId)
            setOutsidePicked(true)
          }
          setReference(quote.quoteNumber)
          setSalesperson(quote.salesperson ?? '')
          setBillDiscount(Number(quote.discountAmount) > 0 ? String(Number(quote.discountAmount)) : '')
          setTerms(quote.terms ?? '')
          setNotes(quote.notes ?? '')
          // Its charges as quoted: the same figures, each with its GST as it was.
          setCharges(chargeDraftsOf(quote.charges))
          setLines(
            withOwnRates(groupColours(quote.lines.map((l) => {
              const item = itemMap.get(l.itemId)
              const styleRun = item?.styleId ? styleMap.get(item.styleId)?.sizeGroupId : null
              const sizes = l.sizes ?? []
              return {
                ...blankLine(),
                ...filingOf(item, cat.rows),
                styleId: item?.styleId ?? '',
                styleCode: l.styleCode ?? '',
                itemId: l.itemId,
                // The quotation's split, size for size (the same size ids). A
                // garment with no run of its own takes the run its sizes came from.
                sizeGroupId: !styleRun && sizes.length ? (groupOfSize.get(sizes[0].sizeId) ?? '') : '',
                sizes: Object.fromEntries(sizes.map((s) => [s.sizeId, String(Number(s.qty))])),
                qty: styleRun || sizes.length ? '' : String(Number(l.qty)),
                unitPrice: String(Number(l.unitPrice)),
                discount: Number(l.discount) > 0 ? String(Number(l.discount)) : '',
                color: item?.color ? '' : (l.color ?? ''),
                description: l.description ?? '',
                // The fabric its BOM has for the colour, once read.
                fabricAuto: true,
              }
            }), itemMap))
          )
          setTypeTouched(true)
          setBrokerTouched(true)
          setAddressTouched(true)
          setBillingTouched(true)
        } else if (moPrefill) {
          // For a manufacturing order with no sales order yet: its customer (when it
          // has one), brand, outside brand and job-work flag, and a line for each
          // style and colour it makes, the finished item already resolved.
          setFromMo({ id: fromMoId!, moNumber: moPrefill.moNumber })
          if (moPrefill.customerId) {
            setCustomerId(moPrefill.customerId)
            const cust = customerList.find((x) => x.id === moPrefill.customerId)
            if (cust) {
              setDeliveryAddress(deliveryAddressOf(cust))
              setBillingAddress(billingAddressOf(cust))
              setBrokerId(cust.brokerId ?? '')
              setBrokerPct(cust.brokeragePercent != null ? String(Number(cust.brokeragePercent)) : '')
            }
          }
          pickSource(moPrefill.materialSource ?? (moPrefill.isJobWork ? 'CUSTOMER' : 'OURS'))
          setBrandId(moPrefill.brandId)
          setBrandPicked(true)
          if (moPrefill.outsideBrandId) {
            setOutsideBrandId(moPrefill.outsideBrandId)
            setOutsidePicked(true)
          }
          setReference(moPrefill.moNumber)
          setLines(
            withOwnRates(groupColours(moPrefill.lines.map((l) => {
              const item = l.itemId ? itemMap.get(l.itemId) : undefined
              const styleRun = styleMap.get(l.styleId)?.sizeGroupId
              return {
                ...blankLine(),
                ...filingOf(item, cat.rows),
                styleId: l.styleId,
                styleCode: l.styleCode,
                itemId: l.itemId ?? '',
                sizeGroupId: !styleRun && l.sizes.length ? (groupOfSize.get(l.sizes[0].sizeId) ?? '') : '',
                sizes: Object.fromEntries(l.sizes.map((s) => [s.sizeId, String(s.qty)])),
                qty: styleRun || l.sizes.length ? '' : String(l.totalQty),
                color: item?.color ? '' : (l.color ?? ''),
                fabricAuto: true,
              }
            }), itemMap))
          )
          setTypeTouched(true)
          setBrokerTouched(true)
          setAddressTouched(true)
          setBillingTouched(true)
        }
      } catch (err) {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not load the customers, items and sizes.')
      } finally {
        if (alive) setLoadingLists(false)
      }
    })()

    return () => {
      alive = false
    }
    // filingOf reads only its arguments here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, orderId, fromQuoteId, fromMoId])

  // A new order: the number it will take under its brand and date, read again when either changes.
  useEffect(() => {
    if (!open || orderId || saved) {
      setNextNumber('')
      return
    }
    let alive = true
    const q = new URLSearchParams({ date: orderDate, ...(brandId ? { brandId } : {}) })
    api
      .get<{ data: { number: string | null } }>(`/sales/orders/next-number?${q.toString()}`)
      .then((r) => alive && setNextNumber(r.data.number ?? ''))
      // Without it the box keeps its "given when saved" hint.
      .catch(() => alive && setNextNumber(''))
    return () => {
      alive = false
    }
  }, [open, orderId, saved, brandId, orderDate])

  // Each customer (or place of supply) picked: how they are taxed, their
  // credit, and their last rates.
  useEffect(() => {
    if (!open || !customerId) {
      setContext(null)
      setLastRates({})
      return
    }
    let alive = true
    setContextLoading(true)
    const qs = placeOfSupply ? `?state=${placeOfSupply}` : ''
    void Promise.all([
      api.get<{ data: CustomerContext }>(`/sales/customers/${customerId}/context${qs}`),
      api.get<{ data: LastRates }>(`/sales/customers/${customerId}/last-rates`).catch(() => ({ data: {} })),
    ])
      .then(([ctx, rates]) => {
        if (!alive) return
        setContext(ctx.data)
        setLastRates(rates.data)
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not check the customer.')
      })
      .finally(() => {
        if (alive) setContextLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, customerId, placeOfSupply, customerVersion])

  const customer = customers.find((c) => c.id === customerId) ?? null

  /**
   * A line's size run: its style's own when it has one (`fixed`), else the run
   * picked on the line, else none — and then the pieces are one figure.
   */
  const runOf = (line: LineDraft, item: ItemOption | undefined) => {
    const styleRun = item?.styleId ? styleById.get(item.styleId)?.sizeGroupId : null
    const groupId = styleRun || line.sizeGroupId || null
    const run = groupId ? sizesOfGroup.get(groupId) : null
    return { run: run && run.length ? (run as SizeOption[]) : null, fixed: !!styleRun, groupId }
  }

  /** A customer picked — or `row`, one just added or changed in the Customer form, not yet in the list. */
  const pickCustomer = (id: string, row?: CustomerOption) => {
    setCustomerId(id)
    setPlaceOfSupply('')
    const c = row ?? customers.find((x) => x.id === id)
    if (!c) return
    if (!typeTouched) pickSource(c.type === 'JOB_WORK' ? 'CUSTOMER' : 'OURS')
    if (!addressTouched) setDeliveryAddress(deliveryAddressOf(c))
    if (!billingTouched) setBillingAddress(billingAddressOf(c))
    if (!brokerTouched) {
      // The same order the server falls back in: the broker's own rate, then
      // the rate agreed with the customer.
      const broker = brokers.find((b) => b.id === c.brokerId)
      setBrokerId(c.brokerId ?? '')
      const pct = broker?.brokeragePercent ?? c.brokeragePercent
      setBrokerPct(pct != null ? String(Number(pct)) : '')
    }
  }

  /**
   * A customer saved in the Customer form: into the list, and onto this order
   * — a new one picked, a changed one's addresses and broker followed (unless
   * changed here by hand) and their credit and GST read again.
   */
  const customerSaved = (c: CustomerOption) => {
    setCustomers((list) => [...list.filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name)))
    pickCustomer(c.id, c)
    setCustomerVersion((v) => v + 1)
  }

  /** A broker picked — or `row`, one just added or changed in the Agent form, not yet in the list. */
  const pickBroker = (id: string, row?: BrokerOption) => {
    setBrokerTouched(true)
    setBrokerId(id)
    const broker = row ?? brokers.find((b) => b.id === id)
    setBrokerPct(broker?.brokeragePercent != null ? String(Number(broker.brokeragePercent)) : id ? '' : '0')
  }

  // ── Finding a line's item: every box tied to the others ───────────────
  /**
   * The categories the order's items are filed under, with the groups above
   * them (16 Dec 2026, the owner): a sales order sells finished goods, so
   * Expenses, Fixed Assets and empty categories are not offered.
   */
  const filed = useMemo(() => {
    const byId = new Map(categories.map((c) => [c.id, c]))
    const ids = new Set<string>()
    for (const it of items) {
      for (let c = it.categoryId ? byId.get(it.categoryId) : undefined; c && !ids.has(c.id); c = c.parentId ? byId.get(c.parentId) : undefined) ids.add(c.id)
    }
    return ids
  }, [categories, items])
  const topCategories = useMemo(() => categories.filter((c) => !c.parentId && filed.has(c.id)), [categories, filed])
  const subCategoriesOf = (categoryId: string) => (categoryId ? categories.filter((c) => c.parentId === categoryId && filed.has(c.id)) : [])

  /** The items a row's category and sub-category allow, before its style narrows them. */
  const itemsInFiling = (line: Pick<LineDraft, 'categoryId' | 'subcategoryId'>) => {
    const children = new Set(subCategoriesOf(line.categoryId).map((c) => c.id))
    return items.filter((it) => {
      // A garment's colours are picked in its Colour box, not as items of their own.
      if (it.parentItemId) return false
      if (line.subcategoryId) return it.categoryId === line.subcategoryId
      if (line.categoryId) return it.categoryId === line.categoryId || children.has(it.categoryId ?? '')
      return true
    })
  }

  /** The styles a row's Style no. offers: those with an item its category and sub-category allow, A to Z. */
  const styleChoices = (line: Pick<LineDraft, 'categoryId' | 'subcategoryId'>) => {
    const have = new Set(itemsInFiling(line).map((it) => it.styleId).filter(Boolean))
    return styles.filter((st) => have.has(st.id)).sort((a, b) => a.code.localeCompare(b.code))
  }

  /** The items one row may choose from: its filing, then its style. */
  const itemsFor = (line: LineDraft) =>
    itemsInFiling(line).filter((it) => !line.styleId || it.styleId === line.styleId)

  /**
   * A change to a line. On a garment's colours, everything but what each
   * colour has of its own — its item, its sizes and pieces, and its rate when
   * "Same rate for all colours" is off — is the row's, so it goes to them all.
   */
  const setLine = (key: string, patch: Partial<LineDraft>) =>
    setLines((ls) => {
      const parent = ls.find((l) => l.key === key)?.parentItemId
      if (!parent) return ls.map((l) => (l.key === key ? { ...l, ...patch } : l))
      const own = ownRates[parent]
      const shared = Object.fromEntries(
        Object.entries(patch).filter(([k]) => !['key', 'id', 'itemId', 'sizes', 'qty', 'fabric', 'fabricAuto'].includes(k) && !(own && (k === 'unitPrice' || k === 'bomRate'))),
      ) as Partial<LineDraft>
      return ls.map((l) => (l.key === key ? { ...l, ...patch } : l.parentItemId === parent ? { ...l, ...shared } : l))
    })

  /** Puts `next` where the lines of `keys` were (a garment's colours are one row). */
  const replaceLines = (ls: LineDraft[], keys: Set<string>, next: LineDraft[]) => {
    const at = ls.findIndex((l) => keys.has(l.key))
    const rest = ls.filter((l) => !keys.has(l.key))
    return [...rest.slice(0, at), ...next, ...rest.slice(at)]
  }

  /** The lines a row is: a garment's colours, or the one line. */
  const rowOf = (line: LineDraft) => (line.parentItemId ? lines.filter((l) => l.parentItemId === line.parentItemId) : [line])

  /**
   * The colours picked for a garment's row (9 Dec 2026): each a line of its
   * own, in the garment's colour order. One kept keeps its sizes and pieces;
   * a new one starts with the row's rate. None picked leaves the row with the
   * garment and no colour yet.
   */
  const pickColours = (parentId: string, ids: string[]) => {
    setError(null)
    setLines((ls) => {
      const mine = ls.filter((l) => l.parentItemId === parentId)
      if (!mine.length) return ls
      const base = mine[0]
      const want = (coloursOf.get(parentId) ?? []).filter((v) => ids.includes(v.id))
      const fresh = (key: string): LineDraft => ({ ...base, key, id: undefined, itemId: '', sizes: {}, qty: '' })
      const next = want.length
        ? want.map((v, n) => {
            const kept = mine.find((l) => l.itemId === v.id)
            if (kept) return kept
            // The row's first line, while it has no colour yet, becomes the first colour.
            const key = n === 0 && !mine.some((l) => l.itemId) ? base.key : blankLine().key
            // Its fabric is that colour's, from the BOM once read: never another colour's.
            return { ...fresh(key), itemId: v.id, fabric: styleFabricOf(v.id), fabricAuto: true }
          })
        : [fresh(base.key)]
      return replaceLines(ls, new Set(mine.map((l) => l.key)), next)
    })
  }

  /** The fabric an item's style is made of, as the style master has it. */
  const styleFabricOf = (itemId: string) => {
    const style = styleById.get(itemById.get(itemId)?.styleId ?? '')
    return style?.fabricItem?.name || style?.fabricType || ''
  }

  /**
   * What a newly picked item brings to its line: gender from its size run,
   * fabric from its style — then the one its BOM has for the colour, once
   * read. A fabric typed or picked on the line stays.
   */
  const defaultsFrom = (item: ItemOption | undefined, line: LineDraft): Partial<LineDraft> => {
    const style = item?.styleId ? styleById.get(item.styleId) : undefined
    const run = style?.sizeGroupId ? groupById.get(style.sizeGroupId) : undefined
    const auto = !line.fabric.trim() || !!line.fabricAuto
    return {
      gender: line.gender || run?.gender || '',
      fabric: auto ? (item ? styleFabricOf(item.id) : '') : line.fabric,
      fabricAuto: auto,
    }
  }

  /** Whether an item (or a garment, or one of its colours) is on a row other than `rowKeys`. */
  const onOtherRow = (itemId: string, rowKeys: Set<string>) => {
    const colours = new Set((coloursOf.get(itemId) ?? []).map((v) => v.id))
    return lines.some((l) => !rowKeys.has(l.key) && (l.itemId === itemId || l.parentItemId === itemId || colours.has(l.itemId)))
  }

  /**
   * Picking the item by its code or its name fills the rest of the row from
   * it. A garment that comes in colours waits for its colours, picked in the
   * row's Colour box (9 Dec 2026); anything else is the row's one item.
   */
  const pickItem = (key: string, itemId: string) => {
    setError(null)
    const line = lines.find((l) => l.key === key)
    if (!line) return
    const rowKeys = new Set(rowOf(line).map((l) => l.key))
    // The row as one line again, a garment's colours and all.
    const single = (patch: Partial<LineDraft>) =>
      setLines((ls) => replaceLines(ls, rowKeys, [{ ...line, parentItemId: undefined, ...patch }]))
    if (!itemId) {
      single({ itemId: '', sizes: {}, qty: '', sizeGroupId: '' })
      return
    }
    if ((line.parentItemId || line.itemId) === itemId) return
    // The same garment on two rows is nearly always a slip, and makes the
    // order hard to check against the buyer's PO.
    if (onOtherRow(itemId, rowKeys)) {
      setError(`${itemById.get(itemId)?.code ?? 'That item'} is already on another row. Change the pieces there instead.`)
      return
    }
    const item = itemById.get(itemId)
    const before = itemById.get(line.parentItemId || line.itemId)
    // Another colour of the same style keeps the size run, so its sizes stay.
    const sameRun = !!before?.styleId && before.styleId === item?.styleId
    const patch: Partial<LineDraft> = {
      itemId,
      ...filingOf(item),
      styleId: item?.styleId ?? '',
      // The item's own style when it has one; a typed one stays otherwise.
      styleCode: (item?.styleId ? styleById.get(item.styleId)?.code : null) ?? line.styleCode,
      ...defaultsFrom(item, line),
      ...(!sameRun ? { sizes: {}, qty: '', sizeGroupId: '' } : {}),
      ...rateFromBom(line, itemId),
    }
    if (coloursOf.has(itemId)) {
      // A garment in colours: no colour picked yet, so no item and no pieces on the row.
      single({ ...patch, itemId: '', parentItemId: itemId, sizes: {}, qty: '' })
      return
    }
    single(patch)
  }

  /**
   * A new item on a line takes its rate from its BOM's selling price, when
   * the line has no rate typed (or its rate came from the last item's BOM).
   */
  const rateFromBom = (line: LineDraft, itemId: string): Partial<LineDraft> => {
    if (line.itemId === itemId) return {}
    if (line.bomRate === 'filled') return { unitPrice: '', bomRate: 'pending' }
    return line.unitPrice.trim() === '' || Number(line.unitPrice) === 0 ? { bomRate: 'pending' } : {}
  }

  /** A narrower box keeps the item only if the item still fits it. */
  const narrow = (key: string, patch: Partial<LineDraft>) => {
    const line = lines.find((l) => l.key === key)
    if (!line) return
    const next = { ...line, ...patch }
    const current = line.parentItemId || line.itemId
    const keeps = !!current && itemsFor(next).some((it) => it.id === current)
    if (keeps) {
      setLine(key, patch)
      return
    }
    // The item (a garment with its colours) no longer fits: the row is one empty line again.
    const rowKeys = new Set(rowOf(line).map((l) => l.key))
    setLines((ls) => replaceLines(ls, rowKeys, [{ ...next, parentItemId: undefined, itemId: '', sizes: {}, qty: '', sizeGroupId: '' }]))
  }

  /**
   * The style number typed. One that is in the style master narrows the items
   * to that style, and with only one colour picks it; anything else is kept
   * as typed and narrows nothing.
   */
  const typeStyle = (key: string, styleCode: string) => {
    const line = lines.find((l) => l.key === key)
    if (!line) return
    const typed = styleCode.trim().toLowerCase()
    const styleId = (typed && styles.find((st) => st.code.toLowerCase() === typed)?.id) || ''
    const next = { ...line, styleCode, styleId }
    const choices = itemsFor(next)
    const rowKeys = new Set(rowOf(line).map((l) => l.key))
    if (styleId && choices.length === 1 && !onOtherRow(choices[0].id, rowKeys)) {
      // The style's one item: picked, as if from the list (a garment in colours then waits for them).
      if ((line.parentItemId || line.itemId) === choices[0].id) setLine(key, { styleCode, styleId })
      else pickItem(key, choices[0].id)
      return
    }
    // An item of a different style no longer fits once a known style is typed.
    narrow(key, { styleCode, styleId })
  }

  /** A size run picked on a line whose style has none. */
  const pickRun = (key: string, sizeGroupId: string) => {
    const line = lines.find((l) => l.key === key)
    if (!line) return
    const group = groupById.get(sizeGroupId)
    setLine(key, { sizeGroupId, sizes: {}, qty: '', gender: line.gender || group?.gender || '' })
  }

  // ── Figures, as the server will work them out ─────────────────────────
  // The same steps and the same rounding as prepareOrder and the charges'
  // pricing, so the total shown is the total saved.
  const totals = useMemo(() => {
    const priced = lines.map((l) => {
      const item = itemById.get(l.itemId)
      const { run, fixed, groupId } = runOf(l, item)
      // Only the run's own sizes count: a size since taken off the style's run
      // is neither counted nor sent.
      const qty = run ? run.reduce((s, z) => s + (Number(l.sizes[z.id]) || 0), 0) : Number(l.qty) || 0
      const dropped = run ? Object.entries(l.sizes).filter(([id, v]) => (Number(v) || 0) > 0 && !run.some((z) => z.id === id)) : []
      const rate = Number(l.unitPrice) || 0
      const disc = Math.min(100, Math.max(0, Number(l.discount) || 0))
      return { line: l, item, run, fixed, groupId, qty, rate, disc, dropped }
    })
    const t = orderTotals({
      lines: priced.map((p) => ({
        qty: p.qty,
        rate: p.rate,
        disc: p.disc,
        taxExempt: p.line.taxExempt,
        jobGst: p.line.jobGst,
        jobHsn: p.line.jobHsn,
        hsn: p.item?.hsn ?? null,
        itemRate: p.item?.taxRate ? Number(p.item.taxRate.rate) : null,
      })),
      isJobWork,
      hsnIndex,
      billDiscount: Number(billDiscount) || 0,
      // Each charge as its row says: GST included in the figure, added on top, or none.
      charges: chargesToPrice(charges, chargeTypeById),
      intra: context?.placeOfSupply?.isIntraState,
      otherCharges: Number(otherCharges) || 0,
      brokerPct: Number(brokerPct) || 0,
    })
    return {
      ...t,
      lines: priced.map((p, i) => ({ ...p, gst: t.lines[i].gst, amount: t.lines[i].amount })),
      pieces: priced.reduce((s, p) => s + p.qty, 0),
    }
    // runOf reads the maps listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, itemById, styleById, sizesOfGroup, billDiscount, brokerPct, context, charges, chargeTypeById, otherCharges, hsnIndex, isJobWork])

  // ── What still stops a save ────────────────────────────────────────────
  const filled = totals.lines.filter((p) => p.line.itemId)
  const unfinished = filled.filter((p) => p.qty <= 0 || p.line.unitPrice.trim() === '')
  const noGst = filled.filter((p) => p.gst === null)
  const chargeNoType = charges.find((c) => !chargeTypeById.get(c.chargeTypeId) && !c.config && (Number(c.amount) || 0) > 0)
  // A garment picked whose colours are not, yet.
  const noColours = lines.find((l) => l.parentItemId && !l.itemId)
  // Save was pressed with something missing: the footer line turns red.
  const [triedSave, setTriedSave] = useState(false)
  const blocker = !customerId
    ? 'Choose a customer to save this order.'
    : context?.placeOfSupplyProblem
      ? context.placeOfSupplyProblem
      : noColours
        ? `Pick the colours of ${itemById.get(noColours.parentItemId ?? '')?.code ?? 'the garment'} in its Colour box, or Select all.`
      : filled.length === 0
        ? 'Add at least one item.'
        : unfinished.length
          ? `Still to fill in: ${unfinished
              .slice(0, 3)
              .map(
                (p) =>
                  `${p.item?.code ?? 'an item'} (${[p.qty <= 0 && 'pieces', p.line.unitPrice.trim() === '' && 'rate']
                    .filter(Boolean)
                    .join(' and ')})`
              )
              .join(', ')}${unfinished.length > 3 ? ` and ${unfinished.length - 3} more` : ''}.`
          : noGst.length
            ? `${noGst[0].item?.code} has no HSN code or GST rate. Set one on the item in Masters, or tick Tax exempt.`
            : chargeNoType
              ? 'Pick which charge the amount in the totals is for.'
              : amend && amendReason.trim().length < 5
                ? 'Say why the order is changing, in a few words, to save the amendment.'
                : null

  const busy = saving !== null || loadingLists

  /*
   * Over the credit limit, or blacklisted, with this order on top: worked out
   * from what the server sent about the customer, so it follows the total as
   * lines are typed. Only then is a manager involved at all.
   */
  const me = currentUser() as { id?: string; role?: string; name?: string } | null
  const credit = context?.credit
  const creditHeld =
    !!credit &&
    (credit.isBlacklisted ||
      (credit.limit != null && credit.unpaid + credit.openOrders + totals.total - (credit.onAccount ?? 0) > credit.limit))
  // The same rule as the server: the Admin, or an approver who did not raise it.
  const mayRelease = isAdminRole(me?.role) || (can('sales', 'approve') && !!saved && saved.createdById !== me?.id)

  /**
   * Save, Confirm, Send to manager, Save amendment: the form's checks — and,
   * over the credit limit, the reason for releasing the hold — then the order
   * as it will print. Only Confirm & Save there runs `save`.
   */
  const attempt = (confirm: boolean, creditReleaseReason?: string) => {
    if (blocker) return void setTriedSave(true)
    // Releasing a hold needs a reason; asked before the preview, which then shows the order confirmed.
    if (confirm && !amend && creditHeld && mayRelease && !creditReleaseReason) {
      setReleaseAsk(
        credit?.isBlacklisted
          ? 'This customer is blacklisted. Confirming anyway releases the hold; your reason is kept on the order.'
          : 'This order takes the customer over their credit limit. Confirming anyway releases the hold; your reason is kept on the order.'
      )
      return
    }
    setError(null)
    preview.open({ confirm, reason: creditReleaseReason })
  }

  /**
   * The order as the print page will draw it, from the form as it stands:
   * priced by the same engine the server saves with, the band the saved order
   * would carry (draft, credit hold, or none once confirmed), its own number
   * when it has one and "Assigned on save" when not.
   */
  const buildPreview = (header: PrintHeader, args: SaveArgs): SalesOrderPrint => {
    const t = totals
    const c = customer
    const now = new Date().toISOString()
    const byMe = me?.name ? { name: me.name } : null
    // What Confirm does here, as the server will: confirm, or put it on credit hold for a manager.
    const held = args.confirm && !amend && creditHeld && !(mayRelease && args.reason)
    const confirmed = amend ? saved?.status !== 'DRAFT' : args.confirm && !held
    const placeOfSupplyCode = context?.placeOfSupply?.code ?? (placeOfSupply || null)
    const chargeRows = chargesToPrice(charges, chargeTypeById).flatMap((row) => {
      const p = t.chargeByKey.get(row.key)
      const draft = charges.find((x) => x.key === row.key)
      if (!p || !draft) return []
      const config = draft.taxOverride ?? draft.config ?? null
      const name = config?.name || chargeTypeById.get(draft.chargeTypeId)?.name || 'Charge'
      return [{
        id: row.key,
        taxSnapshot: config ? { ...config, parts: p.parts } : null,
        amount: String(p.amount),
        netAmount: String(p.net),
        taxTreatment: p.treatment,
        gstRate: String(p.gstRate),
        cgst: String(p.cgst),
        sgst: String(p.sgst),
        igst: String(p.igst),
        chargeType: { name },
      }]
    })
    return {
      ...header,
      totalInWords: amountInWords(t.total),
      taxMode: t.igst > 0 ? 'IGST' : t.cgst > 0 ? 'CGST_SGST' : 'NONE',
      placeOfSupplyState: placeOfSupplyCode ? (GST_STATES[placeOfSupplyCode] ?? null) : null,
      order: {
        soNumber: saved?.soNumber ?? PREVIEW_NUMBER,
        status: amend ? (saved?.status ?? 'CONFIRMED') : confirmed ? 'CONFIRMED' : 'DRAFT',
        version: amend && saved ? saved.version + 1 : (saved?.version ?? 1),
        orderDate,
        deliveryDate: deliveryDate || null,
        customerPORef: poRef.trim() || null,
        customerPODate: poDate || null,
        deliveryAddress: deliveryAddress.trim() || null,
        billingAddress: billingAddress.trim() || null,
        reference: reference.trim() || null,
        salesperson: salesperson.trim() || null,
        placeOfSupplyCode,
        isJobWork,
        notes: notes.trim() || null,
        terms: terms.trim() || null,
        otherCharges: String(t.other),
        charges: chargeRows,
        subtotal: String(t.subtotal),
        discountAmount: String(t.discount),
        taxableAmount: String(t.taxable),
        cgst: String(t.cgst),
        sgst: String(t.sgst),
        igst: String(t.igst),
        roundOff: String(t.roundOff),
        totalAmount: String(t.total),
        sentForApprovalAt: held ? now : null,
        approvedAt: confirmed ? (saved?.approvedAt ?? now) : null,
        cancelledAt: null,
        cancelReason: null,
        shortClosedAt: null,
        shortCloseReason: null,
        customer: {
          name: c?.name ?? '',
          gstin: c?.gstin ?? null,
          phone: c?.phone ?? null,
          billingAddress: c?.billingAddress ?? null,
          billingCity: c?.billingCity ?? null,
          billingState: c?.billingState ?? null,
          billingStateCode: c?.billingStateCode ?? null,
          billingPincode: c?.billingPincode ?? null,
        },
        brand: { name: brand?.name ?? '' },
        createdBy: saved ? (saved.createdBy ?? null) : byMe,
        approvedBy: confirmed ? (amend ? (saved?.approvedBy ?? byMe) : byMe) : null,
        cancelledBy: null,
        shortClosedBy: null,
        // As the server keeps them: the colour and style from the item when the line has none.
        lines: filled.map((p) => ({
          id: p.line.key,
          styleCode: p.line.styleCode.trim() || p.item?.style?.code || null,
          color: p.item?.color || p.line.color.trim() || null,
          totalQty: String(p.qty),
          unitPrice: String(p.rate),
          discount: String(p.disc),
          gstRate: String(p.gst ?? 0),
          hsnCode: isJobWork ? p.line.jobHsn.trim() || JOB_WORK_SAC : (p.item?.hsnCode ?? null),
          amount: String(p.amount),
          gender: p.line.gender || null,
          fabric: p.line.fabric.trim() || null,
          printName: p.line.printName.trim() || null,
          description: p.line.description.trim() || null,
          taxExempt: p.line.taxExempt,
          item: {
            code: p.item?.code ?? '',
            name: p.item?.name ?? '',
            color: p.item?.color ?? null,
            hsnCode: p.item?.hsnCode ?? null,
            uom: p.item?.uom ?? null,
            style: p.item?.style ? { code: p.item.style.code, name: p.item.style.name } : null,
          },
          sizes: p.run
            ? p.run
                .map((s) => ({ id: s.id, qty: String(Number(p.line.sizes[s.id]) || 0), size: { code: s.code, sequence: (s as SizeOption & { sequence?: number }).sequence ?? null } }))
                .filter((s) => Number(s.qty) > 0)
            : [],
        })),
      },
    }
  }

  const save = async (confirm: boolean, creditReleaseReason?: string) => {
    if (blocker) return
    // Releasing a hold needs a reason; ask before anything is sent.
    if (confirm && !amend && creditHeld && mayRelease && !creditReleaseReason) {
      setReleaseAsk(
        credit?.isBlacklisted
          ? 'This customer is blacklisted. Confirming anyway releases the hold; your reason is kept on the order.'
          : 'This order takes the customer over their credit limit. Confirming anyway releases the hold; your reason is kept on the order.'
      )
      return
    }
    setSaving(amend ? 'amend' : confirm ? 'confirm' : 'draft')
    setError(null)
    const body = {
      customerId,
      brandId: brandId || null,
      outsideBrandId: outsideBrandId || null,
      isJobWork,
      ownMaterialBilling: isJobWork ? ownBilling : 'IN_JOB_CHARGE',
      // Left out on an order from before until somebody picks it, so it reads as it always did.
      ...(materialSource ? { materialSource } : {}),
      ownMaterialMarkupPct: isJobWork && ownBilling === 'BILLED' ? Number(markup) || 0 : 0,
      orderDate,
      deliveryDate: deliveryDate || null,
      customerPORef: poRef.trim() || null,
      customerPODate: poDate || null,
      reference: reference.trim() || null,
      deliveryAddress: deliveryAddress.trim() || null,
      billingAddress: billingAddress.trim() || null,
      placeOfSupplyCode: placeOfSupply || null,
      salesperson: salesperson.trim() || null,
      brokerId: brokerId || null,
      brokeragePercent: brokerId ? Number(brokerPct) || 0 : 0,
      discountAmount: Number(billDiscount) || 0,
      notes: notes.trim() || null,
      terms: terms.trim() || null,
      charges: chargesToSave(charges, chargeTypeById),
      otherCharges: totals.other,
      quotationId: fromQuote?.id ?? null,
      confirm,
      creditReleaseReason: creditReleaseReason ?? null,
      // Rows with no item picked are a blank row, not a line.
      lines: filled.map((p) => ({
        // On an amendment each saved line keeps its id, so it stays the same
        // line from one version to the next.
        ...(amend && p.line.id ? { id: p.line.id } : {}),
        itemId: p.line.itemId,
        styleCode: p.line.styleCode.trim() || null,
        color: p.item?.color || p.line.color.trim() || null,
        gender: p.line.gender || null,
        fabric: p.line.fabric.trim() || null,
        printName: p.line.printName.trim() || null,
        description: p.line.description.trim() || null,
        taxExempt: p.line.taxExempt,
        jobHsnCode: isJobWork ? p.line.jobHsn.trim() || null : null,
        jobGstRate: isJobWork && p.line.jobGst !== '' ? Number(p.line.jobGst) : null,
        bGradeRate: p.line.bGradeRate !== '' ? Number(p.line.bGradeRate) : null,
        jobWorkerId: p.line.jobWorkerId || null,
        // Left out by one who may not see costs: the server keeps the line's charge as it was.
        ...(seesJobWorkRate ? { jobWorkRate: p.line.jobWorkRate !== '' ? Number(p.line.jobWorkRate) : null } : {}),
        totalQty: p.qty,
        unitPrice: p.rate,
        discount: p.disc,
        sizes: p.run
          ? p.run.map((s) => ({ sizeId: s.id, qty: Number(p.line.sizes[s.id]) || 0 })).filter((s) => s.qty > 0)
          : undefined,
      })),
    }
    try {
      const res =
        saved && amend
          ? await api.post<{ message?: string; data: { id: string } }>(`/sales/orders/${saved.id}/amend`, {
              ...body,
              confirm: undefined,
              // Asked for when the change takes the customer over their credit limit.
              creditReleaseReason: creditReleaseReason || undefined,
              reason: amendReason.trim(),
            })
          : saved
            ? await api.patch<{ message?: string; data: { id: string } }>(`/sales/orders/${saved.id}`, body)
            : await api.post<{ message?: string; data: { id: string } }>('/sales/orders', body)
      // Files chosen before the order existed go now it has an id. A file
      // that fails does not undo the order: it is named instead.
      const { failed } = (await filesRef.current?.uploadPending(res.data.id)) ?? { failed: [] }
      let base = res.message ?? (confirm ? 'Order confirmed.' : 'Order saved as a draft.')
      // A brand-new order made for a direct MO, confirmed: link the two now,
      // the same as picking this order from "Link to a sales order" would. A
      // draft cannot be linked yet (the MO stays unlinked; the owner links it
      // from the MO once this order is confirmed).
      if (fromMo && !saved && confirm) {
        try {
          const link = await api.post<{ message?: string }>(`/production/orders/${fromMo.id}/link`, { soId: res.data.id })
          base = link.message ?? `${base} Linked to ${fromMo.moNumber}.`
        } catch (err) {
          base = `${base} ${err instanceof ApiError ? err.message : `Could not link it to ${fromMo.moNumber}: link it from there.`}`
        }
      }
      onSaved(
        failed.length
          ? `${base} ${failed.length === 1 ? 'A file' : `${failed.length} files`} did not attach: ${failed.join(', ')}.`
          : base
      )
      onClose()
    } catch (err) {
      // The server found the hold this screen did not (the customer's figures
      // moved since they were fetched): ask for the reason rather than fail.
      if (err instanceof ApiError && err.code === 'CREDIT_HOLD' && mayRelease) {
        setReleaseAsk(err.message)
      } else {
        setError(err instanceof ApiError ? err.message : 'Could not save the order.')
      }
    } finally {
      setSaving(null)
    }
  }

  /** A line's BOM price, and its BOMs to open, read from the server. */
  const readBom = (l: LineDraft) => {
    const k = bomKey(l)
    const q = new URLSearchParams({ itemId: l.itemId })
    if (l.styleCode.trim()) q.set('styleCode', l.styleCode.trim())
    if (l.color.trim()) q.set('color', l.color.trim())
    api
      .get<{ data: BomPrice | null; links?: BomLinkInfo | null; fabric?: string | null; jobWork?: BomJobWork | null }>(`/sales/quotations/bom-price?${q.toString()}`)
      .then((r) => {
        setBomPrices((m) => ({ ...m, [k]: r.data }))
        setBomLinkMap((m) => ({ ...m, [k]: r.links ?? null }))
        setBomFabricMap((m) => ({ ...m, [k]: r.fabric ?? null }))
        setBomJobWorkMap((m) => ({ ...m, [k]: r.jobWork ?? null }))
        const w = r.jobWork
        if (w?.jobWorkerId && w.jobWorkerName) setJobWorkerNames((m) => ({ ...m, [w.jobWorkerId!]: w.jobWorkerName! }))
      })
      .catch(() => {
        setBomPrices((m) => ({ ...m, [k]: null }))
        setBomFabricMap((m) => ({ ...m, [k]: null }))
        setBomJobWorkMap((m) => ({ ...m, [k]: null }))
      })
  }

  // Each line's BOM price, read once per item, style and colour.
  useEffect(() => {
    for (const l of lines) {
      if (!l.itemId) continue
      const k = bomKey(l)
      if (bomAsked.current.has(k)) continue
      bomAsked.current.add(k)
      readBom(l)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines])

  // A rate waiting on its BOM: the BOM's selling price once read, on an own
  // order. A job-work order bills a job charge, not the garment's price, so
  // there the price is only offered beside the box, and the line waits: made
  // an own order again, it fills in.
  useEffect(() => {
    setLines((ls) => {
      let changed = false
      const next = ls.map((l) => {
        if (l.bomRate !== 'pending') return l
        const k = bomKey(l)
        if (!(k in bomPrices)) return l
        const b = bomPrices[k]
        if (!b || b.price == null) {
          changed = true
          return { ...l, bomRate: undefined }
        }
        if (isJobWork) return l
        changed = true
        return { ...l, unitPrice: String(b.price), bomRate: 'filled' as const }
      })
      return changed ? next : ls
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bomPrices, lines, isJobWork])

  // The job worker and charge follow the line's approved BOM (31 Dec 2026, the owner: "pre-fill both fields, keep both
  // editable"): filled in once its BOM is read, again when the line's style or colour changes, until someone picks or
  // types one. Only the job worker for one who may not see costs.
  useEffect(() => {
    setLines((ls) => {
      let changed = false
      const next = ls.map((l) => {
        if (!l.jobWorkAuto || !l.itemId) return l
        const k = bomKey(l)
        if (!(k in bomJobWorkMap)) return l
        const j = bomJobWorkMap[k]
        const worker = j?.jobWorkerId ?? ''
        const rate = seesJobWorkRate ? (j?.rate != null ? String(j.rate) : '') : l.jobWorkRate
        if (worker === l.jobWorkerId && rate === l.jobWorkRate) return l
        changed = true
        return { ...l, jobWorkerId: worker, jobWorkRate: rate }
      })
      return changed ? next : ls
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bomJobWorkMap, lines])

  // The suppliers marked Job worker, once, for the lines' job worker box.
  useEffect(() => {
    if (!open) return
    let alive = true
    fetchEveryPage<{ id: string; name: string }>((p) => `/masters/suppliers?active=true&isJobWorker=true&limit=200&page=${p}`)
      .then((r) => alive && setJobWorkers([...r.rows].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open])

  // A filled-in fabric follows the line's colour (26 Dec 2026, the owner): the
  // fabric its BOM has for that colour once read, else the style's. One picked
  // or typed on the line is never replaced.
  useEffect(() => {
    setLines((ls) => {
      let changed = false
      const next = ls.map((l) => {
        if (!l.fabricAuto || !l.itemId) return l
        const k = bomKey(l)
        if (!(k in bomFabricMap)) return l
        const want = bomFabricMap[k] || styleFabricOf(l.itemId)
        if (want === l.fabric) return l
        changed = true
        return { ...l, fabric: want }
      })
      return changed ? next : ls
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bomFabricMap, lines])

  // Made a job-work order: a rate that came from a BOM is the garment's price,
  // not a job charge, so it is taken out (still offered beside the box).
  useEffect(() => {
    if (wasJobWork.current === isJobWork) return
    wasJobWork.current = isJobWork
    if (!isJobWork) return
    setLines((ls) =>
      ls.some((l) => l.bomRate === 'filled') ? ls.map((l) => (l.bomRate === 'filled' ? { ...l, unitPrice: '', bomRate: 'pending' as const } : l)) : ls,
    )
  }, [isJobWork])

  if (!open || !mounted) return null

  const rateLabel = isJobWork ? 'Job charge' : 'Rate'

  /** Under the rate: the BOM's selling price, and a press to use it when the rate differs. */
  /** Says the job worker and charge are the line's BOM's, while they still are. */
  const jobWorkHint = (line: LineDraft) => {
    const j = line.itemId ? bomJobWorkMap[bomKey(line)] : undefined
    if (!line.jobWorkAuto || !j || (!line.jobWorkerId && !line.jobWorkRate)) return null
    return (
      <span className="text-muted-foreground pb-2 text-[11px]" data-job-work-from-bom>
        From the BOM: change it here if this order goes to another job worker. The MO made from this order starts from it.
      </span>
    )
  }

  const bomHint = (line: LineDraft) => {
    if (!line.itemId) return null
    const b = bomPrices[bomKey(line)]
    if (b?.status === 'DRAFT') {
      return (
        <span className="warn-text mt-0.5 block text-right text-[10px] leading-tight" title="A draft BOM's price is not used until it is approved">
          BOM v{b.version} is a draft — not used
        </span>
      )
    }
    if (!b || b.price == null) return null
    if (Math.abs(Number(line.unitPrice || 0) - b.price) < 0.005) {
      return (
        <span className="text-primary mt-0.5 block text-right text-[10px] leading-tight" title={`The selling price on its BOM, v${b.version}`}>
          From BOM
        </span>
      )
    }
    const price = b.price
    return (
      <button
        type="button"
        className="text-primary mt-0.5 block w-full whitespace-nowrap text-right text-[10px] leading-tight hover:underline"
        onClick={() => setLine(line.key, { unitPrice: String(price), bomRate: 'filled' })}
        title={
          isJobWork
            ? 'The BOM price is for the whole garment, our fabric and trims included; a job charge is usually less. Use it only if it is what this customer pays.'
            : `The selling price on its BOM, v${b.version}`
        }
      >
        Use BOM ₹{price.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
      </button>
    )
  }
  /** Under the rate: make, open or change the line's BOM over the order, as the person may. */
  const bomLinksHint = (line: LineDraft) => {
    if (!line.itemId) return null
    const L = bomLinkMap[bomKey(line)]
    if (!L) return null
    return (
      <span className="mt-0.5 block text-right text-[10px] leading-tight">
        <BomLinks bom={L.approved} draft={L.draft} styleId={L.styleId} colour={L.colour} noBomText="No BOM yet" actionsOnly onAsk={(ask) => setBomAsk({ ask, line })} />
      </span>
    )
  }
  const taxMode = taxModeWords(context)
  const cell = 'form-input h-8 px-2 text-xs'

  const lastRateHint = (itemId: string) => {
    const r = lastRates[itemId]
    if (!r) return null
    return (
      <span
        className="text-muted-foreground mt-0.5 block text-right text-[10px] leading-tight"
        title={`On ${r.soNumber}, ${formatDate(r.orderDate)}`}
      >
        Last ₹{inr(r.unitPrice)}
      </span>
    )
  }

  /** A row taken off: a garment's row goes with all its colours. */
  const removeLine = (key: string) =>
    setLines((ls) => {
      const parent = ls.find((l) => l.key === key)?.parentItemId
      const left = ls.filter((l) => l.key !== key && !(parent && l.parentItemId === parent))
      return left.length ? left : [blankLine()]
    })

  /** "Same rate for all colours" for a garment's row; switched back on, every colour takes the row's first rate. */
  const setSameRate = (parentId: string, same: boolean) => {
    setOwnRates((o) => ({ ...o, [parentId]: !same }))
    if (!same) return
    setLines((ls) => {
      const first = ls.find((l) => l.parentItemId === parentId)
      return first ? ls.map((l) => (l.parentItemId === parentId ? { ...l, unitPrice: first.unitPrice, bomRate: first.bomRate } : l)) : ls
    })
  }

  /** A garment's colour lines, as the totals priced them (the row's first line first). */
  const coloursRow = (parentId: string) => totals.lines.filter((x) => x.line.parentItemId === parentId)
  /** The rows on screen: each line, and a garment's colours as one row (its first line). */
  const tableRows = totals.lines.filter(
    (p, n) => !p.line.parentItemId || totals.lines.findIndex((x) => x.line.parentItemId === p.line.parentItemId) === n,
  )
  /**
   * A copy of a line, put just under it. It is a new line: no saved line id,
   * so none of the original's dispatches or production go with it.
   */
  const copyLine = (key: string) =>
    setLines((ls) => {
      const at = ls.findIndex((l) => l.key === key)
      if (at < 0) return ls
      const copy: LineDraft = { ...ls[at], key: blankLine().key, id: undefined, sizes: { ...ls[at].sizes } }
      return [...ls.slice(0, at + 1), copy, ...ls.slice(at + 1)]
    })

  /** The fabrics a line can pick: those its styles are made in, A to Z. */
  const fabricChoices = [...new Set(styles.map((s) => s.fabricItem?.name ?? s.fabricType).filter((f): f is string => !!f?.trim()))].sort((a, b) =>
    a.localeCompare(b),
  )

  /**
   * A line's fabric: the ERP's searchable dropdown (owner, 16 Dec 2026), the
   * styles' fabrics and the one its BOM has for its colour to pick from, and
   * one not in the list typed in the search and used as it is. Filled in
   * from the BOM until picked or typed (26 Dec 2026).
   */
  const fabricBox = (line: LineDraft, label: string) => {
    const fromBom = line.itemId ? bomFabricMap[bomKey(line)] : null
    return (
      <SmartSelect
        className={cell}
        value={line.fabric}
        title={line.fabricAuto && fromBom && line.fabric === fromBom ? "The fabric this colour's BOM has. Change it if this order is made in another." : undefined}
        onChange={(e) => setLine(line.key, { fabric: e.target.value, fabricAuto: false })}
        onCreate={(typed) => typed && setLine(line.key, { fabric: typed.slice(0, 80), fabricAuto: false })}
        createText={(typed) => (typed ? `Use “${typed}”` : 'Type a fabric that is not in the list')}
        aria-label={label}
      >
        <option value="">Select fabric</option>
        {[...new Set([...(fromBom ? [fromBom] : []), ...fabricChoices, ...(line.fabric ? [line.fabric] : [])])].map((v) => (
          <option key={v} value={v} data-sub={v === fromBom ? 'From the BOM' : undefined}>
            {v}
          </option>
        ))}
      </SmartSelect>
    )
  }

  /** The boxes of one row, shared by the table and the phone cards. */
  const boxes = (p: (typeof totals.lines)[number], i: number, compact: boolean) => {
    const line = p.line
    const subs = subCategoriesOf(line.categoryId)
    const choices = itemsFor(line)
    const c = compact ? cell : 'form-input'
    const style = p.item?.styleId ? styleById.get(p.item.styleId) : undefined
    // The other colours of this style, each its own item (made before a garment's colours were its variants).
    const siblings = p.item?.color && p.item.styleId ? items.filter((it) => it.styleId === p.item!.styleId && it.color && !it.parentItemId) : []
    // A garment in colours: the row is its colour lines (9 Dec 2026).
    const parent = line.parentItemId
    const row = parent ? coloursRow(parent) : [p]
    const picked = row.filter((x) => x.line.itemId)
    const own = !!parent && !!ownRates[parent]
    const rowQty = row.reduce((s, x) => s + x.qty, 0)
    return {
      category: (
        <SmartSelect
          className={c}
          value={line.categoryId}
          onChange={(e) => narrow(line.key, { categoryId: e.target.value, subcategoryId: '' })}
          aria-label={`Row ${i + 1} category`}
        >
          <option value="">All categories</option>
          {topCategories.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.name}
            </option>
          ))}
        </SmartSelect>
      ),
      subcategory: (
        <SmartSelect
          className={c}
          value={line.subcategoryId}
          disabled={subs.length === 0}
          onChange={(e) => narrow(line.key, { subcategoryId: e.target.value })}
          aria-label={`Row ${i + 1} sub-category`}
        >
          <option value="">{subs.length === 0 ? 'No sub-category' : 'All sub-categories'}</option>
          {subs.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.name}
            </option>
          ))}
        </SmartSelect>
      ),
      code: (
        <SmartSelect
          className={`${c} font-mono`}
          value={parent || line.itemId}
          onChange={(e) => pickItem(line.key, e.target.value)}
          aria-label={`Row ${i + 1} item code`}
        >
          <option value="">Item code</option>
          {choices.map((it) => (
            <option key={it.id} value={it.id} data-sub={it.name}>
              {it.code}
            </option>
          ))}
        </SmartSelect>
      ),
      name: (
        <SmartSelect
          className={c}
          value={parent || line.itemId}
          onChange={(e) => pickItem(line.key, e.target.value)}
          aria-label={`Row ${i + 1} item name`}
        >
          <option value="">{choices.length === 0 ? 'Nothing matches' : 'Item name'}</option>
          {choices.map((it) => (
            <option key={it.id} value={it.id} data-sub={it.code}>
              {it.name}
              {it.color ? ` (${it.color})` : ''}
            </option>
          ))}
        </SmartSelect>
      ),
      // The styles to pick from, searchable (16 Dec 2026, the owner): those with an item the
      // line's category allows. Picking one narrows the items to it, or picks its only one. A
      // buyer's style no. that is not in Masters is typed in the search and used as it is.
      style: (
        <SmartSelect
          className={`${c} font-mono`}
          value={line.styleCode}
          title={line.styleId ? styleById.get(line.styleId)?.name : undefined}
          onChange={(e) => typeStyle(line.key, e.target.value)}
          onCreate={(typed) => typed && typeStyle(line.key, typed.slice(0, 50))}
          createText={(typed) => (typed ? `Use “${typed}”` : 'Type a style no. not in the list')}
          aria-label={`Row ${i + 1} style number`}
        >
          <option value="">Style no.</option>
          {styleChoices(line).map((st) => (
            <option key={st.id} value={st.code} data-sub={st.name}>
              {st.code}
            </option>
          ))}
          {line.styleCode && !styleChoices(line).some((st) => st.code === line.styleCode) && <option value={line.styleCode}>{line.styleCode}</option>}
        </SmartSelect>
      ),
      // An item that is one colour of a style switches to another colour's
      // item; a garment with no colour of its own takes one typed here.
      colour: parent ? (
        // The garment's colours: one, several or all, as the order needs.
        <ColourPicker
          className={c}
          label={`Row ${i + 1} colours`}
          choices={(coloursOf.get(parent) ?? []).map((v) => ({ id: v.id, colour: v.color || v.code, code: v.code }))}
          picked={picked.map((x) => x.line.itemId)}
          onChange={(ids) => pickColours(parent, ids)}
        />
      ) : !line.itemId ? (
        <input className={c} disabled placeholder="Colour" aria-label={`Row ${i + 1} colour`} />
      ) : p.item?.color ? (
        siblings.length > 1 ? (
          <SmartSelect
            className={c}
            value={line.itemId}
            onChange={(e) => pickItem(line.key, e.target.value)}
            aria-label={`Row ${i + 1} colour`}
          >
            {siblings.map((it) => (
              <option key={it.id} value={it.id} data-sub={it.code}>
                {it.color}
              </option>
            ))}
          </SmartSelect>
        ) : (
          <div className={`${c} flex items-center truncate`} title={p.item.color}>
            {p.item.color}
          </div>
        )
      ) : (
        <SuggestInput
          className={c}
          value={line.color}
          maxLength={50}
          placeholder="Colour"
          suggestions={(style?.colors ?? []).map((v) => ({ value: v }))}
          onValueChange={(v) => setLine(line.key, { color: v })}
          aria-label={`Row ${i + 1} colour`}
        />
      ),
      gender: (
        <SmartSelect
          className={c}
          value={line.gender}
          disabled={!line.itemId}
          onChange={(e) => setLine(line.key, { gender: e.target.value })}
          aria-label={`Row ${i + 1} gender`}
        >
          <option value="">Gender</option>
          {GENDERS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </SmartSelect>
      ),
      pieces: parent ? (
        // A garment's colours: what they add up to, typed in the grid under the row.
        <div
          className={`border-border bg-secondary/40 flex h-8 items-center justify-end rounded-md border px-2 text-sm font-semibold tabular-nums ${picked.length && rowQty <= 0 ? 'warn-text' : 'text-foreground'}`}
          title="Its colours add up to this"
        >
          {rowQty ? rowQty.toLocaleString('en-IN') : '0'}
        </div>
      ) : p.run ? (
        // With a size run the pieces are what the sizes add up to.
        <div
          className={`border-border bg-secondary/40 flex h-8 items-center justify-end rounded-md border px-2 text-sm font-semibold tabular-nums ${
            line.itemId && p.qty <= 0 ? 'warn-text' : 'text-foreground'
          }`}
          title="The sizes add up to this"
        >
          {p.qty ? p.qty.toLocaleString('en-IN') : '0'}
        </div>
      ) : (
        <StepInput
          className={`${c} text-right tabular-nums ${line.itemId && p.qty <= 0 ? 'border-destructive/50' : ''}`}
          value={line.qty}
          placeholder="0"
          disabled={!line.itemId}
          aria-label={`Row ${i + 1} pieces`}
          onValueChange={(v) => setLine(line.key, { qty: v })}
        />
      ),
      rate: own ? (
        <div className="text-muted-foreground flex h-8 items-center justify-end text-xs" title="Each colour has its own rate, in the grid under the row">
          By colour
        </div>
      ) : (
        <StepInput
          decimals
          className={`${c} text-right tabular-nums ${line.itemId && line.unitPrice.trim() === '' ? 'border-destructive/50' : ''}`}
          value={line.unitPrice}
          placeholder="0.00"
          aria-label={`Row ${i + 1} ${rateLabel}`}
          onValueChange={(v) => setLine(line.key, { unitPrice: v, bomRate: undefined })}
        />
      ),
      discount: (
        <StepInput
          decimals
          max={100}
          className={`${c} text-right tabular-nums`}
          value={line.discount}
          placeholder="0"
          aria-label={`Row ${i + 1} discount percent`}
          onValueChange={(v) => setLine(line.key, { discount: v })}
        />
      ),
      // A garment's colours by size, under its row: each colour's pieces, and its rate when not the same for all.
      colourGrid: parent ? (
        <ColourSizeGrid
          name={`Row ${i + 1}`}
          rateLabel={rateLabel}
          run={p.run}
          pickerInHead
          totals={false}
          sameRate={!own}
          onSameRate={(same) => setSameRate(parent, same)}
          onRemove={(key) => {
            const gone = picked.find((x) => x.line.key === key)?.line.itemId
            pickColours(parent, picked.map((x) => x.line.itemId).filter((id) => id && id !== gone))
          }}
          rows={picked.map((x) => ({
            key: x.line.key,
            colour: x.item?.color || x.item?.code || '',
            code: x.item?.code ?? '',
            sizes: x.line.sizes,
            qty: x.line.qty,
            pieces: x.qty,
            rate: x.line.unitPrice,
            amount: x.amount,
          }))}
          onSize={(key, sizeId, v) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, sizes: { ...l.sizes, [sizeId]: v } } : l)))}
          onQty={(key, v) => setLine(key, { qty: v })}
          onRate={(key, v) => setLine(key, { unitPrice: v, bomRate: undefined })}
          // Each colour's own fabric (26 Dec 2026, the owner): the one its BOM has for it, changed here.
          extra={{
            head: 'Fabric',
            cell: (key) => {
              const x = picked.find((y) => y.line.key === key)
              return x ? fabricBox(x.line, `Row ${i + 1}, ${x.item?.color || x.item?.code || ''} fabric`) : null
            },
          }}
        />
      ) : null,
      /** The row's amount: a garment's colours together. */
      rowAmount: row.reduce((s, x) => s + x.amount, 0),
      // The size run: the style's own, or one picked here.
      runPicker: p.fixed ? (
        <div className="text-foreground flex h-9 items-center truncate text-xs" title="The style's own size run">
          {groupById.get(p.groupId ?? '')?.name}
        </div>
      ) : (
        <SmartSelect
          className="form-input h-9 w-full px-2 text-xs"
          value={line.sizeGroupId}
          onChange={(e) => pickRun(line.key, e.target.value)}
          aria-label={`Row ${i + 1} size run`}
        >
          {/* A hint, not a choice: until a run is picked the pieces are one figure (9 Dec 2026). */}
          <option value="" hidden>
            Select size run
          </option>
          {[
            ...runChoices,
            ...(line.sizeGroupId && !runChoices.some((g) => g.id === line.sizeGroupId) && groupById.get(line.sizeGroupId)
              ? [groupById.get(line.sizeGroupId)!]
              : []),
          ].map((g) => (
            <option key={g.id} value={g.id} data-sub={g.sizes.map((s) => s.code).join(' ')}>
              {g.name}
            </option>
          ))}
        </SmartSelect>
      ),
      fabric: fabricBox(line, `Row ${i + 1} fabric`),
      printName: (
        <input
          className={cell}
          value={line.printName}
          maxLength={80}
          placeholder="e.g. Paisley Blue"
          title="The print or design name the buyer orders by. It prints on the order, challan, invoice and work card, and on the buyer's sticker."
          onChange={(e) => setLine(line.key, { printName: e.target.value })}
          aria-label={`Row ${i + 1} print or design name`}
        />
      ),
      description: (
        <input
          className={cell}
          value={line.description}
          maxLength={500}
          placeholder="Anything else about this line: labels, packing, wash"
          onChange={(e) => setLine(line.key, { description: e.target.value })}
          aria-label={`Row ${i + 1} description`}
        />
      ),
      jobHsn: (
        <input
          className={`${cell} font-mono`}
          value={line.jobHsn}
          maxLength={20}
          placeholder={JOB_WORK_SAC}
          onChange={(e) => setLine(line.key, { jobHsn: e.target.value.replace(/[^\d]/g, '') })}
          aria-label={`Row ${i + 1} SAC or HSN for the job charge`}
          title="Job work is billed as a service. Leave empty for SAC 998822."
        />
      ),
      jobGst: (
        <StepInput
          decimals
          max={28}
          className={`${cell} text-right tabular-nums`}
          value={line.jobGst}
          placeholder={String(sacRateIn(hsnIndex, line.jobHsn))}
          onValueChange={(v) => setLine(line.key, { jobGst: v })}
          aria-label={`Row ${i + 1} GST % on the job charge`}
        />
      ),
      bRate: (
        <StepInput
          decimals
          className={`${cell} text-right tabular-nums`}
          value={line.bGradeRate}
          placeholder={line.unitPrice || 'same'}
          onValueChange={(v) => setLine(line.key, { bGradeRate: v })}
          aria-label={`Row ${i + 1} B-grade rate`}
          title="What a B-grade piece is billed at. Empty bills it at the line's rate."
        />
      ),
      jobWorker: (
        <SmartSelect
          className={c}
          value={line.jobWorkerId}
          onChange={(e) => setLine(line.key, { jobWorkerId: e.target.value, jobWorkAuto: false })}
          aria-label={`Row ${i + 1} job worker`}
        >
          <option value="">None</option>
          {jobWorkers.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
          {line.jobWorkerId && !jobWorkers.some((w) => w.id === line.jobWorkerId) && (
            <option value={line.jobWorkerId}>{jobWorkerNames[line.jobWorkerId] ?? 'Job worker'}</option>
          )}
        </SmartSelect>
      ),
      jobWorkRate: (
        <StepInput
          decimals
          className={`${c} text-right tabular-nums`}
          value={line.jobWorkRate}
          placeholder="0.00"
          onValueChange={(v) => setLine(line.key, { jobWorkRate: v, jobWorkAuto: false })}
          aria-label={`Row ${i + 1} job work rate`}
          title="What the job worker charges a piece. An MO made from this order starts from it."
        />
      ),
      exempt: (
        <label className="flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs">
          <input
            type="checkbox"
            className="accent-primary h-3.5 w-3.5"
            checked={line.taxExempt}
            onChange={(e) => setLine(line.key, { taxExempt: e.target.checked })}
          />
          Tax exempt
        </label>
      ),
    }
  }

  const primary = amend ? (
    <button type="button" className="btn-primary" onClick={() => attempt(false)} disabled={busy} data-hotkey="save" aria-keyshortcuts="Control+S Meta+S">
      {saving === 'amend' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
      Save amendment
    </button>
  ) : creditHeld && !mayRelease ? (
    <button
      type="button"
      className="btn-primary"
      onClick={() => attempt(true)}
      disabled={busy}
      title="Over the credit limit: a manager has to OK it in Pending Approvals"
    >
      {saving === 'confirm' ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
      Send to manager
    </button>
  ) : (
    <button type="button" className="btn-primary" onClick={() => attempt(true)} disabled={busy}>
      {saving === 'confirm' ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
      Confirm order
    </button>
  )

  // Placed by the order type in Basic Details (2 Dec 2026): beside the buyer's PO on an own order, by the addresses on job work.
  const salespersonField = (
    <Field label="Salesperson" icon={UserRound} htmlFor="so-salesperson" help={salespersonPicker.editLink}>
      {salespersonPicker.select}
    </Field>
  )

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div
        ref={dialogRef}
        className="glass-card po-form order-form flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="so-dialog-title"
      >
        {/* Header — stays put while the body scrolls. */}
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <ShoppingBag size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="so-dialog-title" className="text-foreground truncate text-xl font-semibold tracking-tight">
                Sales Order
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {saved && amend
                  ? `Amending ${saved.soNumber} · version ${saved.version} is kept in its history`
                  : saved
                    ? `${saved.soNumber} — a draft can be changed until it is confirmed`
                    : fromQuote
                      ? // The sizes come over from a quotation split size by size; only a line quoted by the piece is left to split.
                        `New order from quotation ${fromQuote.quoteNumber} — ${
                          totals.lines.some((p) => p.line.itemId && p.run && p.qty <= 0) ? 'split the pieces by size' : 'check the sizes and figures'
                        }, then save`
                      : fromMo
                        ? `For ${fromMo.moNumber} — check the figures, then Confirm order to link them`
                        : 'New order from a customer'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden md:block">{primary}</div>
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close" disabled={saving !== null}>
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Body — the only part that scrolls. */}
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {error && (
            <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
              <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
              <p className="text-destructive text-sm">{error}</p>
            </div>
          )}

          {loadingLists ? (
            <div className="space-y-3">
              <div className="skeleton h-40 w-full rounded-xl" />
              <div className="skeleton h-56 w-full rounded-xl" />
            </div>
          ) : (
            <>
              {/* 1 — Who the order is from, what it answers to, where it goes. */}
              <Section icon={FileText} title="Basic Details">
                {/*
                  Six across on a wide screen, four on a laptop (2 Dec 2026), each box as wide as
                  what it holds: the customer and the two addresses two wide, the
                  rest one. Rows fill exactly for both kinds of order:
                    own:  order no · date · customer · brand · type
                          PO no · PO date · delivery · salesperson · broker · brokerage
                          ship to · bill to · reference
                    job:  the same first row
                          our trims · PO no · PO date · delivery · broker · brokerage
                          ship to · bill to · salesperson · reference
                  It was five across, with the salesperson stretched over a whole
                  row on job work and each address over four of the five.
                */}
                <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6">
                  <Field label="Order no." icon={Hash} htmlFor="so-number">
                    <input
                      id="so-number"
                      className="form-input pl-9 font-mono"
                      value={saved?.soNumber ?? nextNumber}
                      placeholder={numberHint(brand)}
                      title={saved ? undefined : 'The next order number. It is given when the order is saved: if another order is saved first, this one takes the next.'}
                      readOnly
                    />
                  </Field>
                  <Field label="Order date" htmlFor="so-date" required>
                    <input
                      id="so-date"
                      type="date"
                      className="form-input"
                      value={orderDate}
                      onChange={(e) => setOrderDate(e.target.value || today())}
                    />
                  </Field>
                  <Field
                    label="Customer Name"
                    icon={User}
                    htmlFor="so-customer"
                    required
                    className="sm:col-span-2"
                    help={
                      customerId && can('masters', 'edit') ? (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                          onClick={() => setCustomerForm({ editId: customerId })}
                        >
                          <Pencil size={11} /> Edit customer details
                        </button>
                      ) : undefined
                    }
                  >
                    <SmartSelect
                      id="so-customer"
                      className="form-input pl-9"
                      value={customerId}
                      onChange={(e) => pickCustomer(e.target.value)}
                      disabled={amend}
                      title={amend ? 'The customer cannot change on an amendment' : undefined}
                      // A customer not yet in Masters is added here, without leaving the order.
                      createNoun="customer"
                      onCreate={can('masters', 'create') && !amend ? (typed) => setCustomerForm({ typed }) : undefined}
                    >
                      {/* The hint in the box only, not a choice in the list (9 Dec 2026). */}
                      <option value="" hidden>
                        Choose a customer
                      </option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id} data-sub={c.billingCity ?? undefined}>
                          {c.code ? `${c.code} — ${c.name}` : c.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </Field>
                  <Field
                    label="In house brand"
                    icon={Tag}
                    htmlFor="so-brand"
                    required
                    help={
                      otherBrand > 0 ? (
                        <span className="warn-text">
                          {otherBrand} {otherBrand === 1 ? 'garment is' : 'garments are'} another brand&apos;s style. One order carries one brand: put{' '}
                          {otherBrand === 1 ? 'it' : 'them'} on an order of their own.
                        </span>
                      ) : brandPicked ? undefined : (
                        'Follows the styles until you pick one'
                      )
                    }
                  >
                    <SmartSelect
                      id="so-brand"
                      className="form-input pl-9"
                      value={brandId}
                      onChange={(e) => {
                        setBrandId(e.target.value)
                        setBrandPicked(true)
                      }}
                    >
                      {!brandId && <option value="">Choose the in house brand</option>}
                      {brands.map((b) => (
                        <option key={b.id} value={b.id} data-sub={b.isDefault ? 'B2B and job work' : (b.code ?? undefined)}>
                          {b.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </Field>
                  <Field
                    label="Outside brand"
                    icon={Tag}
                    htmlFor="so-outside"
                    help={!outsidePicked && outsideBrandId ? "The styles' brand: change it if need be" : 'For reference: the number follows the in house brand'}
                  >
                    <SmartSelect
                      id="so-outside"
                      className="form-input pl-9"
                      value={outsideBrandId}
                      onChange={(e) => {
                        setOutsideBrandId(e.target.value)
                        setOutsidePicked(true)
                      }}
                      createNoun="outside brand"
                      onCreate={can('masters.brands', 'create') ? (typed) => setOutsideForm(typed) : undefined}
                    >
                      <option value="">None — not for a customer&apos;s brand</option>
                      {outsideBrands.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </Field>
                  <Field
                    label="Order type"
                    icon={Package}
                    htmlFor="so-type"
                    help={
                      sourceShown === 'MIXED'
                        ? 'The customer sends some materials, we give the rest. Pick whose each one is on the MO.'
                        : isJobWork
                          ? 'The customer sends their fabric; we bill the job charge.'
                          : undefined
                    }
                  >
                    <SmartSelect
                      id="so-type"
                      className="form-input pl-9"
                      value={sourceShown}
                      onChange={(e) => {
                        pickSource(e.target.value as MaterialSource)
                        setTypeTouched(true)
                      }}
                    >
                      <option value="OURS" data-sub="We buy the fabric and trims">Our material</option>
                      <option value="CUSTOMER" data-sub="Made from the customer's own fabric and trims">Customer&apos;s material (job work)</option>
                      <option value="MIXED" data-sub="The customer sends some, we give the rest and bill it">Mixed: theirs and ours</option>
                    </SmartSelect>
                  </Field>
                  {isJobWork && (
                    <Field
                      label="Our material on it"
                      icon={Package}
                      htmlFor="so-own-material"
                      help={
                        sourceShown === 'MIXED'
                          ? 'Mixed: what we give is billed to the customer at what it cost us, added to each invoice.'
                          : ownBilling === 'BILLED'
                            ? 'Its cost is shown on the order and offered as a charge on each invoice.'
                            : 'The job charge covers our trims and thread; their cost is still tracked on the order.'
                      }
                    >
                      <SmartSelect
                        id="so-own-material"
                        className="form-input pl-9"
                        value={ownBilling}
                        disabled={sourceShown === 'MIXED'}
                        onChange={(e) => setOwnBilling(e.target.value as 'IN_JOB_CHARGE' | 'BILLED')}
                      >
                        <option value="IN_JOB_CHARGE">In the job charge</option>
                        <option value="BILLED">Billed separately (agreed with the customer)</option>
                      </SmartSelect>
                    </Field>
                  )}
                  {isJobWork && ownBilling === 'BILLED' && (
                    <Field label="Markup on our material (%)" htmlFor="so-markup" help="Added to what it cost us. Leave it empty to bill at cost.">
                      <input
                        id="so-markup"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={100}
                        step="0.01"
                        className="form-input"
                        value={markup}
                        placeholder="0"
                        onChange={(e) => setMarkup(e.target.value)}
                      />
                    </Field>
                  )}
                  <Field label="Buyer PO no." icon={FileText} htmlFor="so-po">
                    <input
                      id="so-po"
                      className="form-input pl-9"
                      value={poRef}
                      maxLength={60}
                      placeholder="As on the buyer's PO"
                      onChange={(e) => setPoRef(e.target.value)}
                    />
                  </Field>
                  <Field label="Buyer PO date" htmlFor="so-po-date">
                    <input id="so-po-date" type="date" className="form-input" value={poDate} onChange={(e) => setPoDate(e.target.value)} />
                  </Field>
                  <Field label="Shipment / delivery date" htmlFor="so-delivery">
                    <input
                      id="so-delivery"
                      type="date"
                      className="form-input"
                      value={deliveryDate}
                      min={orderDate || undefined}
                      onChange={(e) => setDeliveryDate(e.target.value)}
                    />
                  </Field>
                  {!isJobWork && salespersonField}
                  <Field
                    label="Broker"
                    icon={Handshake}
                    htmlFor="so-broker"
                    help={
                      brokerId && can('masters', 'edit') ? (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                          onClick={() => setBrokerForm({ editId: brokerId })}
                        >
                          <Pencil size={11} /> Edit broker details
                        </button>
                      ) : undefined
                    }
                  >
                    <SmartSelect
                      id="so-broker"
                      className="form-input pl-9"
                      value={brokerId}
                      onChange={(e) => pickBroker(e.target.value)}
                      // An agent not yet in Masters is added here, without leaving the order.
                      createNoun="broker"
                      onCreate={can('masters', 'create') ? (typed) => setBrokerForm({ typed }) : undefined}
                    >
                      <option value="">Direct (no broker)</option>
                      {/* The master's SELF record is a direct sale too: "Direct (no broker)" says it once (9 Dec 2026).
                        Still shown where an order or its customer already names it. */}
                      {brokers
                        .filter((b) => (b.code ?? '').trim().toUpperCase() !== 'SELF' || b.id === brokerId)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                    </SmartSelect>
                  </Field>
                  <Field label="Brokerage %" htmlFor="so-brokerage">
                    <StepInput
                      id="so-brokerage"
                      decimals
                      max={100}
                      className="form-input text-right tabular-nums"
                      value={brokerId ? brokerPct : ''}
                      disabled={!brokerId}
                      placeholder={brokerId ? '0' : '—'}
                      onValueChange={(v) => {
                        setBrokerTouched(true)
                        setBrokerPct(v)
                      }}
                    />
                  </Field>
                  <Field label="Ship to (deliver to)" icon={MapPin} htmlFor="so-address" className="sm:col-span-2">
                    <input
                      id="so-address"
                      className="form-input pl-9"
                      value={deliveryAddress}
                      maxLength={500}
                      placeholder="From the customer's shipping address; change it for this order only"
                      onChange={(e) => {
                        setAddressTouched(true)
                        setDeliveryAddress(e.target.value)
                      }}
                    />
                  </Field>
                  <Field label="Bill to" icon={Receipt} htmlFor="so-billing" className="sm:col-span-2">
                    <input
                      id="so-billing"
                      className="form-input pl-9"
                      value={billingAddress}
                      maxLength={500}
                      placeholder="From the customer's billing address; change it for this order only"
                      onChange={(e) => {
                        setBillingTouched(true)
                        setBillingAddress(e.target.value)
                      }}
                    />
                  </Field>
                  {isJobWork && salespersonField}
                  <Field label="Reference" icon={Hash} htmlFor="so-reference">
                    <input
                      id="so-reference"
                      className="form-input pl-9"
                      value={reference}
                      maxLength={80}
                      placeholder="Optional"
                      onChange={(e) => setReference(e.target.value)}
                    />
                  </Field>
                </div>

                {customer && (
                  <div className="mt-3">
                    <CustomerPanel
                      customer={customer}
                      context={context}
                      loading={contextLoading}
                      orderValue={totals.total}
                      placeOfSupply={placeOfSupply}
                      onPlaceOfSupply={setPlaceOfSupply}
                    />
                  </div>
                )}
              </Section>

              {/* 2 — The lines, entered where they are shown, as on the
                purchase order. Under each picked line: its sizes, fabric,
                print name, description and tax exemption. */}
              <Section
                icon={Package}
                title="Item Details"
                actions={
                  <span className="bg-primary/10 text-primary rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums">
                    {totals.pieces.toLocaleString('en-IN')} pcs
                  </span>
                }
              >
                {items.length === 0 && (
                  <p className="warn-text mb-3 flex items-start gap-1.5 text-xs">
                    <AlertCircle size={13} className="mt-px shrink-0" />
                    No finished-goods items yet. Add each style and colour as an item in Masters → Items first.
                  </p>
                )}

                {/* At a desk, one table laid out as the purchase order's: a line is
                  one row, the item and where it is filed in one wide column, and
                  under it a panel with its sizes, then its details. */}
                <div className="border-border bg-card hidden overflow-x-auto rounded-lg border sm:block">
                  <table className="w-full min-w-[1300px] table-fixed border-collapse text-sm">
                    <thead>
                      <tr className="bg-secondary">
                        {[
                          ['#', `${COL.num} sticky left-0 z-20 bg-secondary`, 'center'],
                          ['Item & Description', COL.item, 'left'],
                          ['Style No.', COL.style, 'left'],
                          ['Colour', COL.colour, 'left'],
                          ['Pieces', COL.qty, 'right'],
                          [`${rateLabel} ₹/Pc`, COL.rate, 'right'],
                          ['Disc %', COL.discount, 'right'],
                          ['GST', COL.tax, 'right'],
                          ['Amount', COL.amount, 'right'],
                          ['Actions', COL.actions, 'right'],
                        ].map(([label, width, align], i) => (
                          <th
                            key={`${label}-${i}`}
                            className={`${width} border-border text-foreground/80 border-b px-2 py-2.5 align-bottom text-xs font-semibold ${
                              align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left'
                            }`}
                          >
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody data-grid>
                      {tableRows.map((p, i) => {
                        const f = boxes(p, i, true)
                        const zebra = i % 2 === 1 ? 'zebra-row' : 'bg-card'
                        const picked = !!(p.line.itemId || p.line.parentItemId)
                        const label = 'text-muted-foreground mb-1 block text-xs font-medium'
                        return (
                          // Keyed by the garment on a garment's row, so ticking a colour that comes first does not redraw it.
                          <Fragment key={p.line.parentItemId ? `g-${p.line.parentItemId}` : p.line.key}>
                            <tr data-grid-row className={`${zebra} [&>td]:px-2 [&>td]:pt-2 ${picked ? '[&>td]:pb-1.5' : '[&>td]:pb-2'} [&>td]:align-top`}>
                              <td className={`${COL.num} sticky left-0 z-10 bg-inherit`}>
                                <div className="text-foreground flex h-8 items-center justify-center text-sm font-semibold tabular-nums">{i + 1}</div>
                              </td>
                              <td className={COL.item}>
                                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1.3fr)] gap-1.5">
                                  {f.category}
                                  {f.subcategory}
                                  {f.code}
                                  {f.name}
                                </div>
                                {p.item?.hsnCode && (
                                  <p className="text-muted-foreground mt-1 font-mono text-[10px] leading-tight">HSN {p.item.hsnCode}</p>
                                )}
                              </td>
                              <td className={COL.style}>{f.style}</td>
                              <td className={COL.colour}>{f.colour}</td>
                              <td className={COL.qty}>{f.pieces}</td>
                              <td className={COL.rate}>
                                {f.rate}
                                {lastRateHint(p.line.itemId)}
                                {bomHint(p.line)}
                                {bomLinksHint(p.line)}
                              </td>
                              <td className={COL.discount}>{f.discount}</td>
                              <td className={COL.tax}>
                                <div className="flex h-8 items-center justify-end text-xs tabular-nums">
                                  {p.line.taxExempt ? (
                                    <span className="text-muted-foreground" title="Tax exempt">
                                      Nil
                                    </span>
                                  ) : p.gst != null ? (
                                    `${p.gst}%`
                                  ) : p.line.itemId ? (
                                    <span className="warn-text">none</span>
                                  ) : (
                                    '—'
                                  )}
                                </div>
                              </td>
                              <td className={COL.amount}>
                                <div className="text-foreground flex h-8 items-center justify-end text-sm font-semibold tabular-nums">
                                  {f.rowAmount ? inr(f.rowAmount) : '—'}
                                </div>
                              </td>
                              <td className={COL.actions}>
                                <div className="flex h-8 items-center justify-end gap-0.5">
                                  <button
                                    type="button"
                                    onClick={() => removeLine(p.line.key)}
                                    className="btn-ghost text-muted-foreground hover:text-destructive p-1"
                                    aria-label={`Remove row ${i + 1}`}
                                    aria-keyshortcuts="Alt+Delete"
                                    data-grid-remove
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                  {/* A garment is on an order once; its colours are added in its row. */}
                                  {!p.line.parentItemId && (
                                    <button
                                      type="button"
                                      onClick={() => copyLine(p.line.key)}
                                      className="btn-ghost text-muted-foreground hover:text-primary p-1"
                                      aria-label={`Copy row ${i + 1}`}
                                      title="Copy this line (Alt+C)"
                                      aria-keyshortcuts="Alt+C"
                                      data-grid-copy
                                    >
                                      <Copy size={14} />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                            {/* The rest of the line, in a panel under it: its sizes, then
                              what the old system's columns held. */}
                            {picked && (
                              <tr data-grid-row="sizes" className={zebra}>
                                <td className="sticky left-0 z-10 bg-inherit" />
                                <td colSpan={9} className="px-2 pb-3 pt-0">
                                  <div className="border-border bg-card rounded-lg border">
                                    <div className="bg-secondary/40 flex flex-wrap items-end gap-x-4 gap-y-2 rounded-t-lg px-3 py-3">
                                      <div className="w-48 shrink-0">
                                        <span className="text-primary mb-1 block text-xs font-semibold">Size Run</span>
                                        {f.runPicker}
                                      </div>
                                      {f.colourGrid && <div className="min-w-0 basis-full">{f.colourGrid}</div>}
                                      {!f.colourGrid && p.run && (
                                        <>
                                          <SizeQtyGrid pick
                                            sizes={p.run}
                                            values={p.line.sizes}
                                            name={`Row ${i + 1}`}
                                            onChange={(sizeId, v) =>
                                              setLine(p.line.key, { sizes: { ...p.line.sizes, [sizeId]: v } })
                                            }
                                          />
                                          <div className="ml-auto shrink-0 text-right">
                                            <span className={label}>Total</span>
                                            <div
                                              className={`flex h-9 items-center justify-end text-sm font-semibold tabular-nums ${p.qty <= 0 ? 'warn-text' : 'text-foreground'}`}
                                            >
                                              {p.qty.toLocaleString('en-IN')} pcs
                                            </div>
                                          </div>
                                        </>
                                      )}
                                      {p.dropped.length > 0 && (
                                        <span className="warn-text basis-full text-[11px]">
                                          Size{p.dropped.length > 1 ? 's' : ''}{' '}
                                          {p.dropped.map(([id, v]) => `${sizeCodeById.get(id) ?? '?'} (${Number(v)} pcs)`).join(', ')} no longer in
                                          this style&apos;s size run: not counted. Move the pieces to a size in the run.
                                        </span>
                                      )}
                                    </div>
                                    <div
                                      className="border-border grid items-end gap-3 border-t px-3 py-2.5"
                                      style={{
                                        gridTemplateColumns: `${p.line.parentItemId ? '' : '11rem '}${isJobWork ? '11rem 7rem minmax(0, 1fr) 6rem 5rem 7rem auto' : '11rem 7rem minmax(0, 1fr) 7rem auto'}`,
                                      }}
                                    >
                                      {/* A garment's colours each have their fabric in the grid above. */}
                                      {!p.line.parentItemId && <Mini label="Fabric">{f.fabric}</Mini>}
                                      <Mini label="Print / Design Name">{f.printName}</Mini>
                                      <Mini label="Gender">{f.gender}</Mini>
                                      <Mini label="Description">{f.description}</Mini>
                                      {isJobWork && (
                                        <>
                                          <Mini label="SAC / HSN">{f.jobHsn}</Mini>
                                          <Mini label="GST %">{f.jobGst}</Mini>
                                        </>
                                      )}
                                      <Mini label="B-Grade Rate">{f.bRate}</Mini>
                                      <div className="min-w-0">
                                        <span className={label}>GST</span>
                                        {f.exempt}
                                      </div>
                                    </div>
                                    {p.line.styleId && (
                                      <div className="border-border flex flex-wrap items-end gap-3 border-t px-3 py-2.5" data-so-job-work>
                                        <div className="w-56">
                                          <Mini label="Job worker">{f.jobWorker}</Mini>
                                        </div>
                                        {seesJobWorkRate && (
                                          <div className="w-28">
                                            <Mini label="Job work ₹/pc">{f.jobWorkRate}</Mini>
                                          </div>
                                        )}
                                        {jobWorkHint(p.line)}
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* On a phone, a card per line. */}
                <div className="space-y-3 sm:hidden">
                  {tableRows.map((p, i) => {
                    const f = boxes(p, i, false)
                    const rowQty = p.line.parentItemId ? coloursRow(p.line.parentItemId).reduce((s, x) => s + x.qty, 0) : p.qty
                    return (
                      <div key={p.line.parentItemId ? `g-${p.line.parentItemId}` : p.line.key} className="border-border bg-card space-y-2.5 rounded-lg border p-3">
                        <div className="flex items-center justify-between">
                          <span className="text-muted-foreground text-xs font-semibold">Row {i + 1}</span>
                          <div className="flex items-center">
                            <button
                              type="button"
                              className="btn-ghost p-1.5"
                              onClick={() => removeLine(p.line.key)}
                              aria-label={`Remove row ${i + 1}`}
                            >
                              <Trash2 size={14} />
                            </button>
                            {!p.line.parentItemId && (
                              <button
                                type="button"
                                className="btn-ghost p-1.5"
                                onClick={() => copyLine(p.line.key)}
                                aria-label={`Copy row ${i + 1}`}
                                title="Copy this line"
                              >
                                <Copy size={14} />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {f.category}
                          {f.subcategory}
                          {f.code}
                          {f.style}
                        </div>
                        {f.name}
                        {(p.line.itemId || p.line.parentItemId) && (
                          <>
                            <div className="grid grid-cols-2 gap-2">
                              {f.colour}
                              {f.gender}
                            </div>
                            <Mini label="Size Run">{f.runPicker}</Mini>
                            {f.colourGrid ? (
                              f.colourGrid
                            ) : p.run ? (
                              <SizeQtyGrid pick
                                layout="grid"
                                sizes={p.run}
                                values={p.line.sizes}
                                name={`Row ${i + 1}`}
                                onChange={(sizeId, v) => setLine(p.line.key, { sizes: { ...p.line.sizes, [sizeId]: v } })}
                              />
                            ) : (
                              <Mini label="Pieces">{f.pieces}</Mini>
                            )}
                          </>
                        )}
                        <div className="grid grid-cols-2 gap-2">
                          <Mini label={`${rateLabel} ₹/pc`}>
                            {f.rate}
                            {lastRateHint(p.line.itemId)}
                            {bomHint(p.line)}
                            {bomLinksHint(p.line)}
                          </Mini>
                          <Mini label="Disc %">{f.discount}</Mini>
                        </div>
                        {p.line.itemId && (
                          <>
                            <div className="grid grid-cols-2 gap-2">
                              {!p.line.parentItemId && <Mini label="Fabric">{f.fabric}</Mini>}
                              <Mini label="Print / Design Name">{f.printName}</Mini>
                            </div>
                            <Mini label="Description">{f.description}</Mini>
                            <div className="grid grid-cols-3 gap-2">
                              {isJobWork && <Mini label="SAC / HSN">{f.jobHsn}</Mini>}
                              {isJobWork && <Mini label="GST %">{f.jobGst}</Mini>}
                              <Mini label="B-Grade Rate">{f.bRate}</Mini>
                            </div>
                            {p.line.styleId && (
                              <div className={`grid gap-2 ${seesJobWorkRate ? 'grid-cols-2' : 'grid-cols-1'}`} data-so-job-work>
                                <Mini label="Job worker">{f.jobWorker}</Mini>
                                {seesJobWorkRate && <Mini label="Job work ₹/pc">{f.jobWorkRate}</Mini>}
                              </div>
                            )}
                            {p.line.styleId && jobWorkHint(p.line)}
                            {f.exempt}
                          </>
                        )}
                        <div className="border-border flex items-center justify-between border-t pt-2 text-xs">
                          <span className="text-muted-foreground tabular-nums">
                            {rowQty.toLocaleString('en-IN')} pcs
                            {p.line.taxExempt ? ' · Tax exempt' : p.gst != null ? ` · GST ${p.gst}%` : ''}
                          </span>
                          <span className="text-foreground font-semibold tabular-nums">₹{inr(f.rowAmount)}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>

                <button
                  type="button"
                  className="btn-secondary mt-3 h-8 px-3 text-xs"
                  onClick={() => setLines((ls) => [...ls, blankLine()])}
                  data-grid-add
                  aria-keyshortcuts="Alt+A"
                  title="Add item row (Alt+A)"
                >
                  <Plus size={14} /> Add item row
                </button>
              </Section>

              {/* 3 — Notes, terms and files beside the figures. */}
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_440px]">
                <div className="space-y-3">
                  <Section icon={StickyNote} title="Notes and terms">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <label className="block">
                        <span className="form-label">Notes (printed on the order)</span>
                        <textarea
                          className="form-input min-h-[6rem]"
                          rows={4}
                          maxLength={1000}
                          value={notes}
                          placeholder="Packing instructions, labels, special checks"
                          onChange={(e) => setNotes(e.target.value)}
                        />
                      </label>
                      <label className="block">
                        <span className="form-label">Terms and conditions</span>
                        <textarea
                          className="form-input min-h-[6rem]"
                          rows={4}
                          maxLength={2000}
                          value={terms}
                          placeholder="Leave empty to print the standard terms"
                          onChange={(e) => setTerms(e.target.value)}
                        />
                      </label>
                    </div>
                    <p className="text-muted-foreground mt-2 text-[11px]">
                      Printed on the Sales Order template.{' '}
                      <a href="/settings/documents" target="_blank" rel="noreferrer" className="text-primary underline">
                        Edit the template and the standard terms
                      </a>
                      .
                    </p>
                  </Section>
                  <Section icon={Paperclip} title="Attachments">
                    <AttachmentsBox
                      ref={filesRef}
                      basePath="/sales/orders"
                      linkBasePath="/sales/order-attachments"
                      recordId={saved?.id}
                      onError={setError}
                    />
                  </Section>
                </div>

                <Section icon={Calculator} title="Totals">
                  <div className="space-y-1.5 text-sm">
                    <TotalRow label="Total pieces" value={totals.pieces.toLocaleString('en-IN')} />
                    <TotalRow label="Gross value (pieces × rate)" value={inr(totals.gross)} />
                    {totals.lineDiscount > 0 && <TotalRow label="Less discount on the lines" value={`− ${inr(totals.lineDiscount)}`} quiet />}
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="so-bill-discount" className="text-muted-foreground">
                        Less discount on the whole order (₹)
                      </label>
                      <StepInput
                        id="so-bill-discount"
                        decimals
                        className="form-input h-8 w-28 text-right tabular-nums"
                        value={billDiscount}
                        placeholder="0.00"
                        onValueChange={setBillDiscount}
                      />
                    </div>
                    <TotalRow label="Taxable value of the goods" value={inr(totals.taxable)} />

                    {/* Charges from Masters → Charges, each with how GST sits on its
                      figure — the same box the quotation uses. */}
                    <SaleCharges types={chargeTypes} rows={charges} priced={totals.chargeByKey} onChange={setCharges} />

                    {totals.chargeTaxable > 0 && <TotalRow label="Taxable value with the charges" value={inr(totals.taxable + totals.chargeTaxable)} />}
                    {context?.placeOfSupply ? (
                      context.placeOfSupply.isIntraState ? (
                        <>
                          <TotalRow label="CGST" value={inr(totals.cgst)} />
                          <TotalRow label="SGST" value={inr(totals.sgst)} />
                        </>
                      ) : (
                        <TotalRow label="IGST" value={inr(totals.igst)} />
                      )
                    ) : (
                      <TotalRow label="GST" value={inr(totals.taxTotal)} />
                    )}
                    {totals.gstByRate.some((r) => r.rate > 0) && (
                      <div className="border-border text-muted-foreground space-y-0.5 rounded-md border border-dashed px-2.5 py-1.5 text-[11px] tabular-nums">
                        {totals.gstByRate.map((r) => (
                          <div key={r.rate} className="flex justify-between gap-3">
                            <span>
                              GST {r.rate}% on {inr(r.taxable)}
                            </span>
                            <span>{r.rate > 0 ? inr(r.tax) : 'Nil'}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="so-other" className="text-muted-foreground">
                        Other charges (no GST)
                      </label>
                      <StepInput
                        id="so-other"
                        decimals
                        className="form-input h-8 w-28 text-right tabular-nums"
                        value={otherCharges}
                        placeholder="0.00"
                        onValueChange={setOtherCharges}
                      />
                    </div>
                    {Math.abs(totals.roundOff) >= 0.005 && <TotalRow label="Rounding" value={inr(totals.roundOff)} quiet />}
                    <div className="border-primary/20 bg-primary/5 mt-2 flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
                      <span className="text-foreground font-semibold">Net total</span>
                      <span className="text-foreground whitespace-nowrap text-lg font-semibold tabular-nums">
                        {formatRupees(totals.total)}
                      </span>
                    </div>
                    {brokerId && Number(brokerPct) > 0 && (
                      <p className="text-muted-foreground pt-1 text-xs">
                        Brokerage {Number(brokerPct)}% · {formatRupees(totals.brokerage)} on the taxable value of the goods. Internal:
                        not printed.
                      </p>
                    )}
                    {!taxMode && (
                      <p className="text-muted-foreground pt-1 text-xs">
                        Choose a customer to see whether the tax splits into CGST + SGST or is IGST.
                      </p>
                    )}
                  </div>
                </Section>
              </div>
            </>
          )}
        </div>

        {/* Footer — stays put, so Save never has to be hunted for. */}
        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
          {blocker && !loadingLists ? (
            <p
              className={`mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto ${triedSave ? 'font-medium text-red-400' : 'warn-text'}`}
              role={triedSave ? 'alert' : undefined}
              data-save-problem
            >
              <AlertCircle size={13} className="mt-px shrink-0" />
              <span>{blocker}</span>
            </p>
          ) : creditHeld && !amend ? (
            <p className="warn-text mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto">
              <ShieldAlert size={13} className="mt-px shrink-0" />
              <span>
                {credit?.isBlacklisted ? 'This customer is blacklisted' : 'Over the credit limit'}:{' '}
                {mayRelease ? 'confirming asks for a reason to release the hold.' : 'it goes to a manager to OK before it is confirmed.'}
              </span>
            </p>
          ) : null}
          {amend && (
            <input
              className="form-input h-9 min-w-0 basis-full sm:max-w-sm sm:basis-auto"
              value={amendReason}
              maxLength={500}
              placeholder="Why it is changing, e.g. buyer added 200 pcs"
              aria-label="Reason for the amendment"
              onChange={(e) => setAmendReason(e.target.value)}
            />
          )}
          <button type="button" onClick={onClose} className="btn-secondary hidden sm:inline-flex" disabled={saving !== null}>
            Cancel
          </button>
          {!amend && (
            <button
              type="button"
              className="btn-secondary"
              // A draft saves straight away, with no preview (31 Dec 2026, the owner: "save the SO directly. Do not
              // show Preview or Confirm options"). Confirming still shows the preview first.
              onClick={() => {
                if (blocker) return void setTriedSave(true)
                setError(null)
                void save(false)
              }}
              disabled={busy}
              data-hotkey="save"
              aria-keyshortcuts="Control+S Meta+S"
              title="Save as draft (Ctrl+S)"
            >
              {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              <span className="sm:hidden">Draft</span>
              <span className="hidden sm:inline">Save as draft</span>
            </button>
          )}
          {primary}
        </div>
      </div>
      {releaseAsk && (
        <ReasonDialog
          title="Release the credit hold?"
          description={releaseAsk}
          confirmLabel={amend ? 'Release and save the change' : 'Release and confirm'}
          placeholder="Payment of ₹2 L promised by Friday"
          busy={saving !== null}
          onCancel={() => setReleaseAsk(null)}
          onConfirm={(reason) => {
            setReleaseAsk(null)
            attempt(true, reason)
          }}
        />
      )}
      <PreviewConfirmDialog
        preview={preview}
        docName="Sales Order"
        docType="SO"
        number={saved?.soNumber}
        confirmLabel={amend ? 'Save Amendment' : preview.value?.confirm ? 'Confirm & Save' : 'Save as Draft'}
        actionNote={
          amend
            ? `Saves the change as version ${(saved?.version ?? 1) + 1}.`
            : preview.value?.confirm
              ? creditHeld && !(mayRelease && preview.value.reason)
                ? 'Over the credit limit: saves it and sends it to a manager to OK.'
                : preview.value.reason
                  ? 'Releases the credit hold and confirms the order; your reason is kept on it.'
                  : 'Saves and confirms the order.'
              : 'Saves the order as a draft, not yet confirmed.'
        }
        onConfirm={(a) => save(a.confirm, a.reason)}
      >
        {(header, a) => <SalesOrderDocument data={buildPreview(header, a)} />}
      </PreviewConfirmDialog>
      {/* A line's BOM over the order: made, changed or approved here; closed, the line reads its BOM price again. */}
      <OrderBomWindow ask={bomAsk?.ask ?? null} onClose={() => setBomAsk(null)} onChanged={() => bomAsk && readBom(bomAsk.line)} />
      {/* "+ Add new" in the Outside brand box: Masters → Outside Brands' own form over the order; saved, picked here. */}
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
            setOutsideBrands((list) => [...list.filter((b) => b.id !== row.id), { id: row.id, name: row.name }].sort((a, b) => a.name.localeCompare(b.name)))
            setOutsideBrandId(row.id)
            setOutsidePicked(true)
          }}
        />
      )}
      {customerForm && (
        <CustomerMasterDialog
          editId={customerForm.editId}
          typed={customerForm.typed}
          onClose={() => setCustomerForm(null)}
          onDone={customerSaved}
        />
      )}
      {salespersonPicker.dialog}
      {brokerForm && (
        <MasterQuickDialog<BrokerOption>
          resource="brokers"
          fields={brokerFormFields}
          title="Agent"
          wide
          editId={brokerForm.editId}
          typed={brokerForm.typed}
          onClose={() => setBrokerForm(null)}
          onDone={(b) => {
            // Saved in Masters → Agents & Brokers: in the list, picked, its brokerage % with it.
            setBrokers((list) => [...list.filter((x) => x.id !== b.id), b].sort((x, y) => x.name.localeCompare(y.name)))
            pickBroker(b.id, b)
          }}
        />
      )}
    </div>,
    document.body
  )
}
