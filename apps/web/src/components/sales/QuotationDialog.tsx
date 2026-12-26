'use client'

import { lockBodyScroll } from '@/lib/scrollLock'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Calculator, Copy, FileText, Hash, Loader2, Lock, Package, Pencil, Plus, Save, Send, StickyNote, Tag, Trash2, User, X } from 'lucide-react'
import { loadInHouseBrands, numberHint, otherBrandLines, suggestedBrand, type OwnBrand } from '@/components/sales/brand'
import { api, ApiError, apiErrorMessage, can, currentUser } from '@/lib/api'
import { GST_STATES } from '@/lib/gstStates'
import { amountInWords } from '@ld-erp/shared'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import { QuotationDocument, type QuotationPrint } from '@/components/print/docs/QuotationDocument'
import { fetchEveryPage } from '@/lib/export'
import { formatRupees } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { Section } from '@/components/purchase/Section'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { BomFormDialog, type Bom } from '@/components/masters/BomFormDialog'
import { BRAND_LABEL, styleFormFields } from '@/components/masters/styleFormFields'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { SuggestInput } from '@/components/ui/SuggestInput'
import type { CustomerContext, CustomerOption } from './CustomerPanel'
import { JOB_WORK_SAC, orderTotals } from './orderTotals'
import { SaleCharges, chargeDraftsOf, chargesToPrice, chargesToSave, type SaleChargeDraft, type SaleChargeType } from './SaleCharges'
import { SizeQtyGrid, type SizeOption } from './SizeQtyGrid'
import { CustomerMasterDialog } from './CustomerMasterDialog'
import { MasterQuickDialog } from '@/components/masters/MasterQuickDialog'
import { outsideBrandFormFields } from '@/components/masters/brandFormFields'
import { ColourPicker } from './ColourPicker'
import { ColourSizeGrid } from './ColourSizeGrid'
import { useSalespersonPicker } from './SalespersonSelect'

interface ItemOption {
  id: string
  code: string
  name: string
  color: string | null
  /** Where it is filed: the row's Category and Sub-category boxes narrow the items by it. */
  categoryId: string | null
  /** The garment this is one colour of (a variant); none for the garment itself or a plain item. */
  parentItemId?: string | null
  /** The style the item is one colour of; its size run is the one the server holds the sizes to. */
  styleId: string | null
  style: { code: string } | null
  taxRate: { rate: string | number } | null
  hsn: { gstRate: string | number; priceLimit: string | number | null; rateAbove: string | number | null } | null
  /** As the printed quotation shows them (the items list sends both). */
  hsnCode?: string | null
  uom?: { symbol: string } | null
}

/** A BOM's cost and selling price per piece, as the styles list sends it. */
interface StyleBom {
  id: string
  status: string
  color: string | null
  /** Every colour it is for (8 Dec 2026: one BOM may cover several). */
  colors?: string[]
  version: string
  cost: number | null
  price: number | null
  /** A colour-wise BOM's own figures for each colour (21 Dec 2026): a line prices from its colour's. */
  byColour?: Array<{ colour: string; cost: number | null; price: number | null }>
}

interface StyleOption {
  id: string
  code: string
  name: string
  brandType: keyof typeof BRAND_LABEL
  /** The brand it is made under, by the brand itself: the picker groups by it. */
  brandId?: string | null
  brand?: { id: string; name: string; type: string } | null
  category: string | null
  /** The style's own size run: its lines are quoted size by size in it. */
  sizeGroupId: string | null
  colors: string[]
  items: Array<{ id: string; color: string | null }>
  boms: StyleBom[]
}

interface CategoryOption {
  id: string
  name: string
  parentId: string | null
}

/** Where an item is filed: its category, or a sub-category and the parent above it. */
function filingOf(item: Pick<ItemOption, 'categoryId'> | undefined, cats: CategoryOption[]) {
  const cat = cats.find((c) => c.id === item?.categoryId)
  if (!cat) return { categoryId: '', subcategoryId: '' }
  return cat.parentId ? { categoryId: cat.parentId, subcategoryId: cat.id } : { categoryId: cat.id, subcategoryId: '' }
}

/** A size run from Masters → Size Runs, with its sizes. */
interface SizeGroupOption {
  id: string
  name: string
  isActive?: boolean
  sizes: Array<SizeOption & { sequence: number }>
}

interface LineDraft {
  key: string
  /**
   * The garment picked, when it comes in colours (26 Dec 2026, the owner: as
   * on the order, the item is picked first and then its colours). Each colour
   * picked is a line of its own with `itemId` that colour's item, saved as
   * before; the lines sharing this show as one row. Before a colour is picked
   * the row is one line with no `itemId`.
   */
  parentItemId?: string
  /** What the row is narrowed by; filled from the item once one is picked. */
  categoryId: string
  subcategoryId: string
  styleId: string
  itemId: string
  styleCode: string
  color: string
  description: string
  /** Pieces, for a line with no size run. With one, the pieces are what the sizes add up to. */
  qty: string
  /** The size run picked on the line, for a garment whose style has none. */
  sizeGroupId: string
  /** Pieces by size id. */
  sizes: Record<string, string>
  unitPrice: string
  discount: string
  /** The rate is the BOM's price, so it follows the style and colour until typed over. */
  rateFromBom: boolean
}

/**
 * Saved lines, each one colour's item: those of one garment marked with it
 * and put together, where its first colour was, so they show as one row with
 * its colours — as the order form does.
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

interface SavedQuote {
  id: string
  /** The customer's brand it is quoted for, a reference only (Masters → Outside Brands). */
  outsideBrandId?: string | null
  quoteNumber: string
  status: string
  /** Who made it: the name its printout signs with. */
  createdBy?: { name: string } | null
  customerId: string
  brandId: string
  quoteDate: string
  validUntil: string | null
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
    /** Size by size; none on a line quoted by the piece only (and on quotations saved before sizes). */
    sizes?: Array<{ sizeId: string; qty: string | number }>
  }>
  charges?: Array<{ chargeTypeId: string; amount: string | number; taxTreatment?: 'INCLUSIVE' | 'EXCLUSIVE' | 'NON_TAXABLE' | null }>
}

let lineKey = 0
const blank = (): LineDraft => ({ key: `q${++lineKey}`, categoryId: '', subcategoryId: '', styleId: '', itemId: '', styleCode: '', color: '', description: '', qty: '', sizeGroupId: '', sizes: {}, unitPrice: '', discount: '', rateFromBom: true })
const today = () => new Date().toISOString().slice(0, 10)
const inDays = (n: number) => {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return d.toISOString().slice(0, 10)
}
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()

/**
 * The BOM a line prices from, chosen as the server chooses it: the approved
 * BOM for that colour, else the approved one for all colours. A draft is never
 * priced from (12 Dec 2026); draftBom only names it, so the rate is typed.
 */
function pickBom(boms: StyleBom[], color: string, status: 'APPROVED' | 'DRAFT' = 'APPROVED'): StyleBom | null {
  const pool = boms.filter((b) => b.status === status)
  // A BOM may cover several colours (8 Dec 2026): any of them is that colour's.
  const covers = (b: StyleBom) => same(b.color, color) || (b.colors ?? []).some((c) => same(c, color))
  const bom = (color.trim() ? pool.find(covers) : undefined) ?? pool.find((b) => !b.color?.trim() && !(b.colors ?? []).length) ?? null
  // A colour-wise BOM: the line's colour's own cost and price, as the server works the guide out.
  const own = bom?.byColour?.find((c) => same(c.colour, color))
  return bom && own ? { ...bom, cost: own.cost, price: own.price } : bom
}
const draftBom = (boms: StyleBom[], color: string) => pickBom(boms, color, 'DRAFT')

/**
 * A line's own size run: the run of the style its item is one colour of (the
 * server holds the sizes to that one, as on an order), else the run of the
 * style picked on the line. Null when neither has one: a run may then be
 * picked on the line, or the line stays pieces only.
 */
function styleRunIn(list: StyleOption[], item: Pick<ItemOption, 'styleId'> | undefined, styleCode: string): string | null {
  const own = item?.styleId ? list.find((x) => x.id === item.styleId) : undefined
  const picked = styleCode.trim() ? list.find((x) => same(x.code, styleCode)) : undefined
  return own?.sizeGroupId || picked?.sizeGroupId || null
}

/** What the style dropdown says under each style: its BOM price, or why there is none. */
function bomNote(st: StyleOption) {
  const priced = st.boms.filter((b) => b.price != null)
  if (priced.length) {
    // A colour-wise BOM's price colour by colour (the same unless it is priced by colour).
    const prices = [...new Set(priced.flatMap((b) => (b.byColour?.length ? b.byColour.map((c) => c.price ?? (b.price as number)) : [b.price as number])))]
    return `BOM price ₹${prices.length === 1 ? inr(prices[0]) : `${inr(Math.min(...prices))}–${inr(Math.max(...prices))}`}`
  }
  if (st.boms.some((b) => b.cost != null)) return 'BOM costed, no selling price yet'
  return 'No BOM yet'
}

function Field({
  label,
  icon: Icon,
  htmlFor,
  required,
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
          <Icon size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2" />
          {children}
        </div>
      ) : (
        children
      )}
      {help && <p className="text-muted-foreground mt-1 text-[11px] leading-snug">{help}</p>}
    </div>
  )
}

/** A small label over a box, as under a line on the order form. */
function Mini({ label, className = '', children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="text-muted-foreground mb-1 block text-xs font-medium">{label}</span>
      {children}
    </label>
  )
}

/**
 * A quotation: the price offered before the customer orders.
 *
 * Laid out like the order form, shorter: who it is for and how long it holds,
 * then the garments. Each line is picked as on the order (26 Dec 2026, the
 * owner): the item by its category, code or name, then its colours — a
 * garment's colours are one row, never items of their own. The item's style
 * is where the BOM is: its colour's selling price, set on the BOM's Pricing
 * step, is the rate. A style with no finished item yet is picked in Style no.
 * and quoted as another item. Where the style has a BOM the
 * rate is the BOM's and is changed only there: "Change price on BOM" opens the
 * BOM on its Pricing step over this form, and the saved price comes back into
 * every line that uses it. A buyer's own deal is the line's discount. Only a
 * style with no BOM yet takes a typed rate. The margin over cost shows under
 * the rate. A job-work quotation (picked as Type, or set by a job-work
 * customer) takes a typed job charge instead: the BOM's price and cost are the
 * garment's, fabric and all, and the customer sends the fabric. A
 * style not in the master yet is added from the dropdown without leaving the
 * form. GST is shown as the order will charge it. Saved as a draft, or saved
 * and marked sent once it has gone to the buyer.
 */
export function QuotationDialog({
  open,
  quoteId,
  onClose,
  onSaved,
}: {
  open: boolean
  quoteId: string | null
  onClose: () => void
  onSaved: (message: string, id: string) => void
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const [customers, setCustomers] = useState<CustomerOption[]>([])
  const [items, setItems] = useState<ItemOption[]>([])
  /** The item categories, for the row's Category and Sub-category boxes. */
  const [categories, setCategories] = useState<CategoryOption[]>([])
  const [styles, setStyles] = useState<StyleOption[]>([])
  // The size runs, for a line's sizes: its style's own, or one picked on the line.
  const [sizeGroups, setSizeGroups] = useState<SizeGroupOption[]>([])
  const [newStyle, setNewStyle] = useState<{ key: string; typed: string } | null>(null)
  // The BOM opened over the form to change its price, and the one being fetched.
  const [bomEdit, setBomEdit] = useState<Bom | null>(null)
  const [bomLoading, setBomLoading] = useState<string | null>(null)
  const [saved, setSaved] = useState<SavedQuote | null>(null)
  /** Save or Save & send pressed, the checks passed: the quotation as it will print, `true` when sending. */
  const preview = usePreviewConfirm<boolean>()
  const [customerId, setCustomerId] = useState('')
  // The Customer master's form over this one: a new customer, or the picked one's details changed.
  const [customerForm, setCustomerForm] = useState<{ editId?: string; typed?: string } | null>(null)
  // Bumped when the picked customer's details change, so their GST is read again.
  const [customerVersion, setCustomerVersion] = useState(0)
  // The own brand the quotation (and the order it becomes) is under.
  const [brands, setBrands] = useState<OwnBrand[]>([])
  const [brandId, setBrandId] = useState('')
  /** Picked by hand, or from the saved quotation: no longer follows the styles. */
  const [brandPicked, setBrandPicked] = useState(false)
  /**
   * The customer's brand it is quoted for (Masters → Outside Brands): a
   * reference only, carried to the order — the number follows the in house
   * brand (16 Dec 2026, the owner). Follows the styles until picked.
   */
  const [outsideBrands, setOutsideBrands] = useState<Array<{ id: string; name: string }>>([])
  const [outsideBrandId, setOutsideBrandId] = useState('')
  const [outsidePicked, setOutsidePicked] = useState(false)
  /** "+ Add new" in the Outside brand box: what was typed. */
  const [outsideForm, setOutsideForm] = useState<string | null>(null)
  const [quoteDate, setQuoteDate] = useState(today())
  // The number a new quotation will take, shown before it is saved (9 Dec 2026); given on save.
  const [nextNumber, setNextNumber] = useState('')
  const [validUntil, setValidUntil] = useState(inDays(15))
  const [isJobWork, setIsJobWork] = useState(false)
  /** Type picked by hand, or from the saved quotation: no longer follows the customer. */
  const [typeTouched, setTypeTouched] = useState(false)
  const [customerRef, setCustomerRef] = useState('')
  const [salesperson, setSalesperson] = useState('')
  // The Salesperson box: Masters → Salespersons, added to and changed from here (9 Dec 2026).
  const salespersonPicker = useSalespersonPicker({ open, id: 'qt-sp', value: salesperson, onChange: setSalesperson, className: 'form-input', placeholder: 'Who took the enquiry' })
  const [billDiscount, setBillDiscount] = useState('')
  const [terms, setTerms] = useState('')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<LineDraft[]>([blank()])
  /** Whether "Same rate for all colours" is off for a garment's row, by the garment. */
  const [ownRates, setOwnRates] = useState<Record<string, boolean>>({})
  // Transport, freight, packing: the same charges box and pricing as the order.
  const [chargeTypes, setChargeTypes] = useState<SaleChargeType[]>([])
  const [charges, setCharges] = useState<SaleChargeDraft[]>([])
  // For the SAC rate of a job-work quotation's lines, as the server reads it.
  const [hsnIndex, setHsnIndex] = useState<Map<string, { gstRate: string | number }>>(new Map())
  // How the customer is taxed: CGST + SGST within the state, IGST across.
  const [context, setContext] = useState<CustomerContext | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState<'draft' | 'send' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Save was pressed with something still missing: the note under the form says what, in red. */
  const [tried, setTried] = useState(false)

  // Escape closes this window only — not the ones behind it.
  useEscape(() => {
    if (!saving && !bomEdit && !newStyle) onClose()
  }, open)
  useEffect(() => {
    if (!open) return
    return lockBodyScroll()
  }, [open])
  // Tab goes round inside the form, and focus goes back to the button that opened it.
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open)

  useEffect(() => {
    if (!open) return
    let alive = true
    setError(null)
    setTried(false)
    setSaved(null)
    setCustomerId('')
    setBrandId('')
    setBrandPicked(false)
    setQuoteDate(today())
    setValidUntil(inDays(15))
    setIsJobWork(false)
    setTypeTouched(false)
    setCustomerRef('')
    setOutsideBrandId('')
    setOutsidePicked(false)
    setOutsideForm(null)
    setSalesperson('')
    setBillDiscount('')
    setTerms('')
    setNotes('')
    setLines([blank()])
    setOwnRates({})
    setCharges([])
    setLoading(true)
    void (async () => {
      try {
        const [c, it, cat, st, sg, q, ct, hsn, ownBrands, outside] = await Promise.all([
          fetchEveryPage<CustomerOption>((p) => `/masters/customers?active=true&limit=200&page=${p}`),
          fetchEveryPage<ItemOption>((p) => `/masters/items?type=FINISHED_GOOD&active=true&limit=200&page=${p}&sort=name&order=asc`),
          // A failure costs the Category boxes only: every item is still offered.
          fetchEveryPage<CategoryOption>((p) => `/masters/item-categories?limit=200&page=${p}`).catch(() => ({ rows: [] as CategoryOption[] })),
          api.get<{ data: StyleOption[] }>('/sales/quotations/styles'),
          // As the order form reads them: a quotation's sizes are the order's.
          fetchEveryPage<SizeGroupOption>((p) => `/masters/size-groups?limit=200&page=${p}`),
          quoteId ? api.get<{ data: SavedQuote }>(`/sales/quotations/${quoteId}`) : Promise.resolve(null),
          // A failure costs the charges box, not the form.
          fetchEveryPage<SaleChargeType>((p) => `/masters/charge-types?limit=200&page=${p}`).catch(() => ({ rows: [] as SaleChargeType[] })),
          fetchEveryPage<{ code: string; gstRate: string | number; isActive?: boolean }>((p) => `/masters/hsn-codes?limit=200&page=${p}`).catch(() => ({
            rows: [] as Array<{ code: string; gstRate: string | number; isActive?: boolean }>,
          })),
          loadInHouseBrands().catch(() => [] as OwnBrand[]),
          fetchEveryPage<{ id: string; name: string }>((p) => `/masters/brands?active=true&type=CUSTOM&limit=200&page=${p}`).catch(() => ({ rows: [] as Array<{ id: string; name: string }> })),
        ])
        if (!alive) return
        setCustomers([...c.rows].sort((x, y) => x.name.localeCompare(y.name)))
        setBrands(ownBrands)
        setOutsideBrands([...outside.rows].sort((a, b) => a.name.localeCompare(b.name)))
        setItems(it.rows)
        setCategories([...cat.rows].sort((x, y) => x.name.localeCompare(y.name)))
        setStyles(st.data)
        setSizeGroups(sg.rows)
        setChargeTypes(ct.rows.filter((x) => x.isActive && x.applyOnSale).sort((x, y) => x.name.localeCompare(y.name)))
        setHsnIndex(new Map(hsn.rows.filter((h) => h.isActive !== false).map((h) => [h.code.replace(/\s+/g, ''), h])))
        if (q) {
          const s = q.data
          setSaved(s)
          setCustomerId(s.customerId)
          setBrandId(s.brandId)
          setBrandPicked(true)
          setOutsideBrandId(s.outsideBrandId ?? '')
          setOutsidePicked(true)
          setQuoteDate(day(s.quoteDate))
          setValidUntil(day(s.validUntil))
          setIsJobWork(s.isJobWork)
          setTypeTouched(true)
          setCustomerRef(s.customerRef ?? '')
          setSalesperson(s.salesperson ?? '')
          setBillDiscount(Number(s.discountAmount) > 0 ? String(Number(s.discountAmount)) : '')
          setTerms(s.terms ?? '')
          setNotes(s.notes ?? '')
          setCharges(chargeDraftsOf(s.charges))
          const itemMap = new Map(it.rows.map((i) => [i.id, i]))
          const groupOfSize = new Map(sg.rows.flatMap((g) => g.sizes.map((z) => [z.id, g.id] as const)))
          const loaded = groupColours(
            s.lines.map((l) => {
              const sizes = l.sizes ?? []
              const item = itemMap.get(l.itemId)
              const hasRun = !!styleRunIn(st.data, item, l.styleCode ?? '')
              return {
                key: `q${++lineKey}`,
                ...filingOf(item, cat.rows),
                styleId: item?.styleId ?? '',
                itemId: l.itemId,
                styleCode: l.styleCode ?? '',
                color: l.color ?? '',
                description: l.description ?? '',
                // Kept as saved even with sizes: should the run be gone, the pieces still stand.
                qty: String(Number(l.qty)),
                // A garment with no run of its own: the run its sizes came from.
                sizeGroupId: !hasRun && sizes.length ? (groupOfSize.get(sizes[0].sizeId) ?? '') : '',
                sizes: Object.fromEntries(sizes.map((z) => [z.sizeId, String(Number(z.qty))])),
                unitPrice: String(Number(l.unitPrice)),
                discount: Number(l.discount) > 0 ? String(Number(l.discount)) : '',
                rateFromBom: false,
              }
            }),
            itemMap,
          )
          setLines(loaded)
          // A row whose colours were quoted at different rates keeps "Same rate for all colours" off.
          const own: Record<string, boolean> = {}
          for (const l of loaded) if (l.parentItemId && loaded.some((m) => m.parentItemId === l.parentItemId && Number(m.unitPrice) !== Number(l.unitPrice))) own[l.parentItemId] = true
          setOwnRates(own)
        }
      } catch (err) {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not load the customers and items.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [open, quoteId])

  // A new quotation: the number it will take under its brand and date, read again when either changes.
  useEffect(() => {
    if (!open || quoteId || saved) {
      setNextNumber('')
      return
    }
    let alive = true
    const q = new URLSearchParams({ date: quoteDate, ...(brandId ? { brandId } : {}) })
    api
      .get<{ data: { number: string | null } }>(`/sales/quotations/next-number?${q.toString()}`)
      .then((r) => alive && setNextNumber(r.data.number ?? ''))
      // Without it the box keeps its "given when saved" hint.
      .catch(() => alive && setNextNumber(''))
    return () => {
      alive = false
    }
  }, [open, quoteId, saved, brandId, quoteDate])

  // The customer picked: whether the quotation is CGST + SGST or IGST, as the server will price it.
  useEffect(() => {
    if (!open || !customerId) {
      setContext(null)
      return
    }
    let alive = true
    api
      .get<{ data: CustomerContext }>(`/sales/customers/${customerId}/context`)
      .then((res) => {
        if (alive) setContext(res.data)
      })
      // Without it the GST shows as one figure; the server still splits it on save.
      .catch(() => {
        if (alive) setContext(null)
      })
    return () => {
      alive = false
    }
  }, [open, customerId, customerVersion])

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const chargeTypeById = useMemo(() => new Map(chargeTypes.map((c) => [c.id, c])), [chargeTypes])

  const styleByCode = useMemo(() => new Map(styles.map((st) => [st.code.toLowerCase(), st])), [styles])
  /** The brand each garment's style is made under, for the brand it is suggested under. */
  const lineBrandIds = useMemo(
    () =>
      lines
        .filter((l) => l.itemId || l.styleCode.trim())
        .map((l) => {
          const typed = l.styleCode.trim().toLowerCase()
          const style = typed ? styleByCode.get(typed) : styles.find((x) => x.items.some((i) => i.id === l.itemId))
          return style?.brandId ?? null
        }),
    [lines, styleByCode, styles]
  )
  // Until someone picks a brand, it follows the garments: Stich Code styles, Stich Code.
  useEffect(() => {
    if (brandPicked || !brands.length) return
    const next = suggestedBrand(brands, lineBrandIds, isJobWork)
    if (next && next !== brandId) setBrandId(next)
  }, [brandPicked, brands, lineBrandIds, isJobWork, brandId])
  // The outside brand follows the styles until picked: a customer's brand every garment's style is made under.
  useEffect(() => {
    if (outsidePicked) return
    const first = lineBrandIds[0] ?? null
    const theirs = first && lineBrandIds.every((id) => id === first) && outsideBrands.some((b) => b.id === first) ? first : ''
    if (theirs !== outsideBrandId) setOutsideBrandId(theirs)
  }, [outsidePicked, lineBrandIds, outsideBrands, outsideBrandId])
  const brand = brands.find((b) => b.id === brandId)
  const otherBrand = otherBrandLines(brand, lineBrandIds, brands)
  /** The style picker's groups: one per brand, by name, a style with none last. */
  const styleGroupsOf = (list: StyleOption[]) => {
    const groups = new Map<string, { label: string; styles: StyleOption[] }>()
    for (const x of list) {
      const key = x.brand?.id ?? ''
      const g = groups.get(key) ?? { label: x.brand?.name ?? BRAND_LABEL[x.brandType] ?? 'No brand', styles: [] }
      g.styles.push(x)
      groups.set(key, g)
    }
    return [...groups.entries()].sort(([a, x], [b, y]) => (a === '' ? 1 : b === '' ? -1 : x.label.localeCompare(y.label))).map(([key, g]) => ({ key, ...g }))
  }

  /** A garment's colours: its variants, each its own item, by colour. */
  const coloursOf = useMemo(() => {
    const m = new Map<string, ItemOption[]>()
    for (const it of items) if (it.parentItemId) m.set(it.parentItemId, [...(m.get(it.parentItemId) ?? []), it])
    for (const list of m.values()) list.sort((a, b) => (a.color ?? a.code).localeCompare(b.color ?? b.code))
    return m
  }, [items])

  /** The categories the quotation's items are filed under, with the groups above them. */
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

  /** The items a row's category and sub-category allow: a garment, never one of its colours. */
  const itemsInFiling = (line: Pick<LineDraft, 'categoryId' | 'subcategoryId'>) => {
    const children = new Set(subCategoriesOf(line.categoryId).map((c) => c.id))
    return items.filter((it) => {
      // A garment's colours are picked in its Colour box, not as items of their own (26 Dec 2026, the owner).
      if (it.parentItemId) return false
      if (line.subcategoryId) return it.categoryId === line.subcategoryId
      if (line.categoryId) return it.categoryId === line.categoryId || children.has(it.categoryId ?? '')
      return true
    })
  }

  /**
   * The items one row may choose from: its filing, then its style. A style
   * with no finished item yet narrows nothing: it is quoted as another item.
   */
  const itemsFor = (line: LineDraft) => {
    const inFiling = itemsInFiling(line)
    if (!line.styleId) return inFiling
    const ofStyle = inFiling.filter((it) => it.styleId === line.styleId)
    return ofStyle.length || items.some((it) => it.styleId === line.styleId) ? ofStyle : inFiling
  }

  /**
   * The styles a row's Style no. offers: those with an item its category and
   * sub-category allow, and those with no finished item yet.
   */
  const styleChoices = (line: Pick<LineDraft, 'categoryId' | 'subcategoryId'>) => {
    const have = new Set(itemsInFiling(line).map((it) => it.styleId))
    const made = new Set(items.map((it) => it.styleId))
    return styles.filter((st) => have.has(st.id) || !made.has(st.id))
  }

  /**
   * A change to a line. On a garment's colours, what is the row's — its
   * description, size run and discount, and its rate while "Same rate for all
   * colours" is on — goes to them all; each colour keeps its own sizes,
   * pieces and item.
   */
  const setLine = (key: string, patch: Partial<LineDraft>) =>
    setLines((ls) => {
      const parent = ls.find((l) => l.key === key)?.parentItemId
      if (!parent) return ls.map((l) => (l.key === key ? { ...l, ...patch } : l))
      const own = ownRates[parent]
      const shared = Object.fromEntries(
        Object.entries(patch).filter(([k]) => ['description', 'sizeGroupId', 'discount'].includes(k) || (!own && (k === 'unitPrice' || k === 'rateFromBom'))),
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
  const rowIn = (ls: LineDraft[], line: LineDraft) => (line.parentItemId ? ls.filter((l) => l.parentItemId === line.parentItemId) : [line])
  const rowOf = (line: LineDraft) => rowIn(lines, line)

  /** A copy of a line, put just under it, its sizes too. A garment is quoted once: its colours are added in its row. */
  const copyLine = (key: string) =>
    setLines((ls) => {
      const at = ls.findIndex((l) => l.key === key)
      if (at < 0 || ls[at].parentItemId) return ls
      return [...ls.slice(0, at + 1), { ...ls[at], key: blank().key, sizes: { ...ls[at].sizes } }, ...ls.slice(at + 1)]
    })

  /** A row taken off: a garment's row goes with all its colours. */
  const removeRow = (key: string) =>
    setLines((ls) => {
      const line = ls.find((l) => l.key === key)
      if (!line) return ls
      const gone = new Set(rowIn(ls, line).map((l) => l.key))
      const left = ls.filter((l) => !gone.has(l.key))
      return left.length ? left : [blank()]
    })

  /** "Same rate for all colours" for a garment's row; switched back on, every colour takes the row's first rate. */
  const setSameRate = (parent: string, same: boolean) => {
    setOwnRates((o) => ({ ...o, [parent]: !same }))
    if (!same) return
    setLines((ls) => {
      const first = ls.find((l) => l.parentItemId === parent)
      return first ? ls.map((l) => (l.parentItemId === parent ? { ...l, unitPrice: first.unitPrice, rateFromBom: first.rateFromBom } : l)) : ls
    })
  }

  // ── Sizes ──────────────────────────────────────────────────────────────
  const groupById = useMemo(() => new Map(sizeGroups.map((g) => [g.id, g])), [sizeGroups])
  const sizesOfGroup = useMemo(() => new Map(sizeGroups.map((g) => [g.id, [...g.sizes].sort((a, b) => a.sequence - b.sequence)])), [sizeGroups])
  const sizeCodeById = useMemo(() => new Map(sizeGroups.flatMap((g) => g.sizes.map((z) => [z.id, z.code] as const))), [sizeGroups])
  /** Size runs that have sizes in them, to pick from on a line. */
  const runChoices = useMemo(() => sizeGroups.filter((g) => g.sizes.length > 0 && g.isActive !== false), [sizeGroups])

  /**
   * A line's size run: its style's own when it has one (`fixed`), else the
   * run picked on the line, else none — and then the pieces are one figure.
   * A garment's row before its colours are picked reads the garment's.
   */
  const runOf = (line: LineDraft) => {
    const styleRun = styleRunIn(styles, itemById.get(line.itemId || line.parentItemId || ''), line.styleCode)
    const groupId = styleRun || line.sizeGroupId || null
    const run = groupId ? sizesOfGroup.get(groupId) : null
    return { run: run && run.length ? (run as SizeOption[]) : null, fixed: !!styleRun, groupId }
  }

  /**
   * A line's rate once its item, style or colour changed: the selling price
   * on its style's BOM for that colour, whatever was there. A rate typed for
   * a style with no BOM stays; one left from a BOM goes when there is none.
   * Job work bills a typed job charge: the BOM's price is the garment's,
   * fabric and all.
   */
  const withBomRate = (before: LineDraft, next: LineDraft): LineDraft => {
    const st = next.styleCode.trim() ? styleByCode.get(next.styleCode.trim().toLowerCase()) : undefined
    const bom = st && !isJobWork ? pickBom(st.boms, next.color) : null
    const moved = !same(before.styleCode, next.styleCode) || !same(before.color, next.color)
    if (bom) {
      if (moved || before.rateFromBom || !before.unitPrice.trim()) return { ...next, unitPrice: bom.price != null ? String(bom.price) : '', rateFromBom: true }
      return next
    }
    return before.rateFromBom ? { ...next, unitPrice: '', rateFromBom: false } : next
  }

  /** Whether an item (or a garment, or one of its colours) is on a row other than `rowKeys`. */
  const onOtherRow = (itemId: string, rowKeys: Set<string>) => {
    const colours = new Set((coloursOf.get(itemId) ?? []).map((v) => v.id))
    return lines.some((l) => !rowKeys.has(l.key) && (l.itemId === itemId || l.parentItemId === itemId || colours.has(l.itemId)))
  }

  /**
   * The item picked by its code or its name (26 Dec 2026, the owner: as on
   * the order): the row takes its filing and its style, and its rate from the
   * style's BOM. A garment that comes in colours waits for its colours,
   * picked in the row's Colour box; anything else is the row's one item.
   */
  const pickItem = (key: string, itemId: string) => {
    setError(null)
    const line = lines.find((l) => l.key === key)
    if (!line) return
    const rowKeys = new Set(rowOf(line).map((l) => l.key))
    const single = (next: LineDraft) => setLines((ls) => replaceLines(ls, rowKeys, [next]))
    if (!itemId) {
      single({ ...line, parentItemId: undefined, itemId: '', sizes: {}, qty: '', sizeGroupId: '' })
      return
    }
    if ((line.parentItemId || line.itemId) === itemId) return
    // The same garment on two rows is nearly always a slip, as on the order.
    if (onOtherRow(itemId, rowKeys)) {
      setError(`${itemById.get(itemId)?.code ?? 'That item'} is already on another row. Change the pieces there instead.`)
      return
    }
    const item = itemById.get(itemId)
    const before = itemById.get(line.parentItemId || line.itemId)
    // Another colour of the same style keeps the size run, so its sizes stay.
    const sameRun = !!before?.styleId && before.styleId === item?.styleId
    const inColours = coloursOf.has(itemId)
    const next: LineDraft = {
      ...line,
      ...filingOf(item, categories),
      // A garment in colours: no colour picked yet, so no item and no pieces on the row.
      parentItemId: inColours ? itemId : undefined,
      itemId: inColours ? '' : itemId,
      styleId: item?.styleId ?? '',
      // The item's own style when it has one; a style picked for an item with none stays.
      styleCode: item?.style?.code ?? line.styleCode,
      color: inColours ? '' : item?.color || (before?.color ? '' : line.color),
      ...(!sameRun || inColours ? { sizes: {}, qty: '', sizeGroupId: sameRun ? line.sizeGroupId : '' } : {}),
    }
    single(withBomRate(line, next))
  }

  /** A colour typed for an item that is not one colour of a garment: the rate follows its BOM for that colour. */
  const setColour = (key: string, color: string) => setLines((ls) => ls.map((l) => (l.key === key ? withBomRate(l, { ...l, color }) : l)))

  /**
   * The colours picked for a garment's row (9 Dec 2026): each a line of its
   * own, that colour's item, in the garment's colour order, priced from its
   * style's BOM for that colour. One kept keeps its sizes and pieces. None
   * picked leaves the row with the garment and no colour yet.
   */
  const pickColours = (parentId: string, ids: string[]) => {
    setError(null)
    setLines((ls) => {
      const mine = ls.filter((l) => l.parentItemId === parentId)
      if (!mine.length) return ls
      const base = mine[0]
      const want = (coloursOf.get(parentId) ?? []).filter((v) => ids.includes(v.id))
      const fresh = (key: string): LineDraft => ({ ...base, key, itemId: '', color: '', sizes: {}, qty: '' })
      const next = want.length
        ? want.map((v, n) => {
            const kept = mine.find((l) => l.itemId === v.id)
            if (kept) return kept
            // The row's first line, while it has no colour yet, becomes the first colour.
            const line = fresh(n === 0 && !mine.some((l) => l.itemId) ? base.key : blank().key)
            return withBomRate(line, { ...line, itemId: v.id, color: v.color ?? '' })
          })
        : [fresh(base.key)]
      return replaceLines(ls, new Set(mine.map((l) => l.key)), next)
    })
  }

  /** A narrower Category, Sub-category or Style no.: the item stays only if it still fits. */
  const narrow = (key: string, patch: Partial<LineDraft>) => {
    const line = lines.find((l) => l.key === key)
    if (!line) return
    const next = { ...line, ...patch }
    const current = line.parentItemId || line.itemId
    const rowKeys = new Set(rowOf(line).map((l) => l.key))
    if (current && itemsFor(next).some((it) => it.id === current)) {
      // The item stays: every colour of the row takes the change, priced from the style's BOM again.
      setLines((ls) => ls.map((l) => (rowKeys.has(l.key) ? withBomRate(l, { ...l, ...patch }) : l)))
      return
    }
    // The item (a garment with its colours) no longer fits: the row is one line with no item again.
    setLines((ls) => replaceLines(ls, rowKeys, [withBomRate(line, { ...next, parentItemId: undefined, itemId: '', color: '', sizes: {}, qty: '', sizeGroupId: '' })]))
  }

  /**
   * The style number picked. A style with one finished item picks it (a
   * garment in colours then waits for them); one with several narrows the
   * items to them; one with none yet is quoted as the item on the row.
   */
  const typeStyle = (key: string, styleCode: string, list = styles) => {
    const line = lines.find((l) => l.key === key)
    if (!line) return
    const st = styleCode.trim() ? list.find((x) => same(x.code, styleCode)) : undefined
    const styleId = st?.id ?? ''
    const own = styleId ? itemsFor({ ...line, styleId }).filter((it) => it.styleId === styleId) : []
    if (own.length === 1 && !onOtherRow(own[0].id, new Set(rowOf(line).map((l) => l.key)))) {
      if ((line.parentItemId || line.itemId) !== own[0].id) pickItem(key, own[0].id)
      return
    }
    narrow(key, { styleCode, styleId })
  }

  /** A size run picked on a line whose style has none: for every colour of its row, their sizes afresh. */
  const pickRun = (key: string, sizeGroupId: string) =>
    setLines((ls) => {
      const line = ls.find((l) => l.key === key)
      const keys = new Set(line ? rowIn(ls, line).map((l) => l.key) : [key])
      return ls.map((l) => (keys.has(l.key) ? { ...l, sizeGroupId, sizes: {} } : l))
    })

  /**
   * Own order or job work. A job-work quotation bills a job charge on the
   * customer's fabric, so a rate that is a BOM's garment price is cleared for
   * the job charge to be typed; made an own order again, every line with a
   * BOM takes the BOM's price, as it does there.
   */
  const changeType = (job: boolean) => {
    setIsJobWork(job)
    setLines((ls) =>
      ls.map((l) => {
        const st = styles.find((x) => same(x.code, l.styleCode))
        const b = st ? pickBom(st.boms, l.color) : null
        if (!b) return l
        return job ? { ...l, unitPrice: '', rateFromBom: false } : { ...l, unitPrice: b.price != null ? String(b.price) : '', rateFromBom: true }
      }),
    )
  }

  /** The customer picked: a job-work customer makes it a job-work quotation, until Type is picked by hand. */
  const pickCustomer = (id: string, list = customers) => {
    setCustomerId(id)
    const c = list.find((x) => x.id === id)
    if (c && !typeTouched && (c.type === 'JOB_WORK') !== isJobWork) changeType(c.type === 'JOB_WORK')
  }

  /** Opens the BOM over the form, on its Pricing step. */
  const openBom = async (bomId: string) => {
    setBomLoading(bomId)
    setError(null)
    try {
      setBomEdit((await api.get<{ data: Bom }>(`/masters/bom/${bomId}`)).data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open the BOM.')
    } finally {
      setBomLoading(null)
    }
  }

  /** A BOM saved over the form: its price goes into every line priced from it. */
  const bomSaved = async (bomId: string) => {
    try {
      const fresh = (await api.get<{ data: StyleOption[] }>('/sales/quotations/styles')).data
      setStyles(fresh)
      setLines((ls) =>
        ls.map((l) => {
          const st = fresh.find((x) => same(x.code, l.styleCode))
          const b = st ? pickBom(st.boms, l.color) : null
          return b?.id === bomId ? { ...l, unitPrice: b.price != null ? String(b.price) : '', rateFromBom: true } : l
        })
      )
    } catch {
      setError('The BOM was saved, but its new price could not be read back. Close and reopen the quotation.')
    }
  }

  const totals = useMemo(() => {
    const priced = lines.map((l) => {
      const item = itemById.get(l.itemId)
      const { run, fixed, groupId } = runOf(l)
      // With a size run the pieces are what its sizes add up to; a size no
      // longer in the run is neither counted nor sent, and is named below the line.
      const qty = run ? run.reduce((s, z) => s + (Number(l.sizes[z.id]) || 0), 0) : Number(l.qty) || 0
      const dropped = run ? Object.entries(l.sizes).filter(([id, v]) => (Number(v) || 0) > 0 && !run.some((z) => z.id === id)) : []
      const rate = Number(l.unitPrice) || 0
      const disc = Math.min(100, Number(l.discount) || 0)
      const style = l.styleCode.trim() ? (styleByCode.get(l.styleCode.trim().toLowerCase()) ?? null) : null
      // On job work the rate is a typed job charge: no BOM price, lock or margin.
      return { l, item, style, run, fixed, groupId, dropped, qty, rate, disc, bom: style && !isJobWork ? pickBom(style.boms, l.color) : null }
    })
    // The same engine the server prices the quotation with, and the order
    // made from it: discounts, each line's GST, each charge as its row says.
    const t = orderTotals({
      lines: priced.map((p) => ({
        qty: p.qty,
        rate: p.rate,
        disc: p.disc,
        taxExempt: false,
        jobGst: '',
        jobHsn: '',
        hsn: p.item?.hsn ?? null,
        itemRate: p.item?.taxRate ? Number(p.item.taxRate.rate) : null,
      })),
      isJobWork,
      hsnIndex,
      billDiscount: Number(billDiscount) || 0,
      charges: chargesToPrice(charges, chargeTypeById),
      intra: context?.placeOfSupply?.isIntraState,
      otherCharges: 0,
      brokerPct: 0,
    })
    const withGst = priced.map((p, i) => {
      const net = p.rate * (1 - p.disc / 100)
      const margin = p.bom?.cost != null && net > 0 ? Math.round(((net - p.bom.cost) / net) * 1000) / 10 : null
      return { ...p, amount: t.lines[i].amount, gst: p.item ? t.lines[i].gst : null, margin }
    })
    return { ...t, lines: withGst, pieces: priced.reduce((s, p) => s + p.qty, 0) }
    // runOf reads the styles, items and size runs listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, itemById, billDiscount, styleByCode, styles, sizesOfGroup, isJobWork, hsnIndex, charges, chargeTypeById, context])

  const filled = totals.lines.filter((p) => p.l.itemId || p.l.parentItemId || p.l.styleCode.trim())
  const noColours = filled.find((p) => p.l.parentItemId && !p.l.itemId)
  const noItem = filled.find((p) => !p.l.itemId)
  const noPrice = filled.find((p) => p.bom && !p.l.unitPrice.trim())
  const noSizes = filled.find((p) => p.run && p.qty <= 0)
  const unfinished = filled.find((p) => p.qty <= 0 || p.l.unitPrice.trim() === '')
  const chargeNoType = charges.find((c) => !chargeTypeById.get(c.chargeTypeId) && !c.config && (Number(c.amount) || 0) > 0)
  /** What still stops a save, and the line it is on (scrolled to when Save is pressed). */
  const problem: { text: string; lineKey?: string } | null = !customerId
    ? { text: 'Choose the customer.' }
    : filled.length === 0
      ? { text: 'Add at least one garment.' }
      : noColours
        ? { text: `Pick the colours of ${itemById.get(noColours.l.parentItemId ?? '')?.code ?? 'the garment'} in its Colour box, or Select all.`, lineKey: noColours.l.key }
        : noItem
        ? { text: `${noItem.l.styleCode ? `${noItem.l.styleCode}: choose its item` : 'Choose the item of each line'} — it carries the HSN code and GST.`, lineKey: noItem.l.key }
        : noPrice
          ? { text: `${noPrice.l.styleCode} has no selling price on its BOM yet. Use "Set price on BOM" under its rate.`, lineKey: noPrice.l.key }
          : noSizes
            ? { text: `${noSizes.l.styleCode || noSizes.item?.code || 'A line'}: type its pieces size by size, under the line.`, lineKey: noSizes.l.key }
            : unfinished
              ? { text: `Every line needs pieces and ${isJobWork ? 'a job charge' : 'a rate'}.`, lineKey: unfinished.l.key }
              : validUntil && validUntil < quoteDate
                ? { text: 'It cannot expire before it is made.' }
                : chargeNoType
                  ? { text: 'Pick which charge the amount in the totals is for.' }
                  : null
  const blocker = problem?.text ?? null

  /** Save stays pressable: pressed too early, it says what is missing and goes to it. */
  const sayProblem = () => {
    if (problem) {
      setTried(true)
      if (problem.lineKey) {
        // A colour of a garment's row is found by its row.
        const parent = lines.find((l) => l.key === problem.lineKey)?.parentItemId
        const at = parent ? `g-${parent}` : problem.lineKey
        const row = dialogRef.current?.querySelector<HTMLElement>(`[data-qt-line="${at}"]`)
        row?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        // Straight into the first size box when it is the sizes that are missing.
        if (noSizes && problem.lineKey === noSizes.l.key) row?.parentElement?.querySelector<HTMLInputElement>(`[data-qt-sizes="${at}"] input`)?.focus({ preventScroll: true })
      }
    }
  }

  /** Save, Save & send: the checks, then the quotation as it will print; Confirm & Save there runs `save`. */
  const attempt = (send: boolean) => {
    if (problem) return sayProblem()
    setError(null)
    preview.open(send)
  }

  /**
   * The quotation as the print page will draw it, from the form as it stands:
   * priced by the same engine the server saves with, the draft band until it
   * is sent, its own number when it has one and "Assigned on save" when not.
   */
  const buildPreview = (header: PrintHeader, send: boolean): QuotationPrint => {
    const t = totals
    const c = customers.find((x) => x.id === customerId)
    const me = currentUser() as { name?: string } | null
    const placeOfSupplyCode = context?.placeOfSupply?.code ?? null
    const chargeRows = chargesToPrice(charges, chargeTypeById).flatMap((row) => {
      const p = t.chargeByKey.get(row.key)
      const draft = charges.find((x) => x.key === row.key)
      if (!p || !draft) return []
      const config = draft.taxOverride ?? draft.config ?? null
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
        chargeType: { name: config?.name || chargeTypeById.get(draft.chargeTypeId)?.name || 'Charge' },
      }]
    })
    return {
      ...header,
      taxMode: t.igst > 0 ? 'IGST' : t.cgst > 0 ? 'CGST_SGST' : 'NONE',
      placeOfSupplyState: placeOfSupplyCode ? (GST_STATES[placeOfSupplyCode] ?? null) : null,
      totalInWords: amountInWords(t.total),
      quote: {
        quoteNumber: saved?.quoteNumber ?? PREVIEW_NUMBER,
        quoteDate,
        validUntil: validUntil || null,
        // Sending a draft sends it; a quotation already sent stays as it is.
        status: send && (!saved || saved.status === 'DRAFT') ? 'SENT' : (saved?.status ?? 'DRAFT'),
        isJobWork,
        customerRef: customerRef.trim() || null,
        salesperson: salesperson.trim() || null,
        placeOfSupplyCode,
        subtotal: String(t.subtotal),
        discountAmount: String(t.discount),
        taxableAmount: String(t.taxable),
        cgst: String(t.cgst),
        sgst: String(t.sgst),
        igst: String(t.igst),
        roundOff: String(t.roundOff),
        totalAmount: String(t.total),
        terms: terms.trim() || null,
        notes: notes.trim() || null,
        customer: {
          name: c?.name ?? '',
          gstin: c?.gstin ?? null,
          phone: c?.phone ?? null,
          billingAddress: c?.billingAddress ?? null,
          billingCity: c?.billingCity ?? null,
          billingState: c?.billingState ?? null,
          billingPincode: c?.billingPincode ?? null,
        },
        brand: { name: brand?.name ?? '' },
        createdBy: saved ? (saved.createdBy ?? null) : me?.name ? { name: me.name } : null,
        // As the server keeps them: the style and colour from the item when the line has none.
        lines: filled.map((p) => ({
          id: p.l.key,
          styleCode: p.l.styleCode.trim() || p.item?.style?.code || null,
          color: p.l.color.trim() || p.item?.color || null,
          description: p.l.description.trim() || null,
          qty: String(p.qty),
          unitPrice: String(p.rate),
          discount: String(p.disc),
          gstRate: String(p.gst ?? 0),
          hsnCode: isJobWork ? JOB_WORK_SAC : (p.item?.hsnCode ?? null),
          amount: String(p.amount),
          item: { code: p.item?.code ?? '', name: p.item?.name ?? '', color: p.item?.color ?? null, hsnCode: p.item?.hsnCode ?? null, uom: p.item?.uom ?? null },
          sizes: p.run
            ? p.run
                .map((z) => ({ qty: String(Number(p.l.sizes[z.id]) || 0), size: { code: z.code, sequence: (z as SizeOption & { sequence?: number }).sequence ?? null } }))
                .filter((z) => Number(z.qty) > 0)
            : [],
        })),
        charges: chargeRows,
      },
    }
  }

  const save = async (send: boolean) => {
    if (problem) return sayProblem()
    setSaving(send ? 'send' : 'draft')
    setError(null)
    const body = {
      customerId,
      brandId: brandId || null,
      outsideBrandId: outsideBrandId || null,
      quoteDate,
      validUntil: validUntil || null,
      isJobWork,
      customerRef: customerRef.trim() || null,
      salesperson: salesperson.trim() || null,
      discountAmount: Number(billDiscount) || 0,
      terms: terms.trim() || null,
      notes: notes.trim() || null,
      send,
      lines: filled.map((p) => ({
        itemId: p.l.itemId,
        styleCode: p.l.styleCode.trim() || null,
        color: p.l.color.trim() || null,
        description: p.l.description.trim() || null,
        qty: p.qty,
        unitPrice: p.rate,
        discount: p.disc,
        // Size by size when the line has a run: they add up to qty, as the server checks.
        sizes: p.run ? p.run.map((z) => ({ sizeId: z.id, qty: Number(p.l.sizes[z.id]) || 0 })).filter((z) => z.qty > 0) : undefined,
      })),
      charges: chargesToSave(charges, chargeTypeById),
    }
    try {
      const res = saved
        ? await api.patch<{ message?: string; data: { id: string } }>(`/sales/quotations/${saved.id}`, body)
        : await api.post<{ message?: string; data: { id: string } }>('/sales/quotations', body)
      onSaved(res.message ?? 'Quotation saved.', res.data.id)
      onClose()
    } catch (err) {
      // A refused size or total names itself, not just "Validation error".
      setError(apiErrorMessage(err, 'Could not save the quotation.'))
    } finally {
      setSaving(null)
    }
  }

  const canPrice = can('masters', 'approve') && can('masters.costing', 'view')

  if (!open || !mounted) return null
  const cell = 'form-input h-8 px-2 text-xs'
  /** The rows on screen: each line, and a garment's colours as one row (its first line). */
  const tableRows = totals.lines.filter((p, n) => !p.l.parentItemId || totals.lines.findIndex((x) => x.l.parentItemId === p.l.parentItemId) === n)
  const busy = saving !== null || loading

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      {/* The Purchase Order's look (26 Dec 2026, the owner: "make the quotation structured and professional"). */}
      <div ref={dialogRef} className="glass-card po-form order-form purchase-sheet flex h-full max-h-full w-full flex-col overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="qt-title">
        <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <FileText size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="qt-title" className="text-foreground truncate text-xl font-semibold tracking-tight">
                Quotation
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">{saved ? `${saved.quoteNumber} — can be changed until it is won or lost` : 'A price offered before the customer orders'}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {(!saved || saved.status === 'DRAFT') && (
              <button type="button" className="btn-primary hidden md:inline-flex" onClick={() => attempt(true)} disabled={busy}>
                {saving === 'send' ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Save &amp; mark sent
              </button>
            )}
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close" disabled={saving !== null}>
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {error && (
            <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
              <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
              <p className="text-destructive text-sm">{error}</p>
            </div>
          )}
          {loading ? (
            <div className="skeleton h-72 w-full rounded-xl" />
          ) : (
            <>
              <Section icon={FileText} title="Basic details">
                {/*
                  The sales order's grid (2 Dec 2026): six across on a wide screen,
                  four on a laptop; the customer and the buyer's reference two wide,
                  the rest one. It was five across, with the customer squeezed into
                  one and the salesperson stretched over two.
                */}
                <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6">
                  <Field label="Quotation no." icon={Hash}>
                    <div
                      className={`form-input truncate pl-9 font-mono ${saved?.quoteNumber || nextNumber ? 'text-foreground' : 'text-muted-foreground'}`}
                      title={saved ? undefined : 'The next quotation number. It is given when the quotation is saved: if another is saved first, this one takes the next.'}
                    >
                      {saved?.quoteNumber ?? (nextNumber || numberHint(brand))}
                    </div>
                  </Field>
                  <Field label="Date" htmlFor="qt-date" required>
                    <input id="qt-date" type="date" className="form-input" value={quoteDate} onChange={(e) => setQuoteDate(e.target.value || today())} />
                  </Field>
                  <Field
                    label="Customer"
                    icon={User}
                    htmlFor="qt-customer"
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
                      id="qt-customer"
                      className="form-input pl-9"
                      value={customerId}
                      onChange={(e) => pickCustomer(e.target.value)}
                      // A customer not yet in Masters is added here, without leaving the quotation.
                      createNoun="customer"
                      onCreate={can('masters', 'create') ? (typed) => setCustomerForm({ typed }) : undefined}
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
                    htmlFor="qt-brand"
                    required
                    help={
                      otherBrand > 0 ? (
                        <span className="warn-text">
                          {otherBrand} {otherBrand === 1 ? 'garment is' : 'garments are'} another brand&apos;s style. One quotation carries one brand: put{' '}
                          {otherBrand === 1 ? 'it' : 'them'} on a quotation of their own.
                        </span>
                      ) : brandPicked ? undefined : (
                        'Follows the styles until you pick one'
                      )
                    }
                  >
                    <SmartSelect
                      id="qt-brand"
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
                    htmlFor="qt-outside"
                    help={!outsidePicked && outsideBrandId ? "The styles' brand: change it if need be" : 'For reference: the number follows the in house brand'}
                  >
                    <SmartSelect
                      id="qt-outside"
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
                  <Field label="Type" htmlFor="qt-type">
                    <SmartSelect
                      id="qt-type"
                      className="form-input"
                      value={isJobWork ? 'job' : 'own'}
                      onChange={(e) => {
                        changeType(e.target.value === 'job')
                        setTypeTouched(true)
                      }}
                    >
                      <option value="own">Own order</option>
                      <option value="job">Job work</option>
                    </SmartSelect>
                  </Field>
                  <Field label="Valid until" htmlFor="qt-valid">
                    <input id="qt-valid" type="date" className="form-input" value={validUntil} min={quoteDate} onChange={(e) => setValidUntil(e.target.value)} />
                  </Field>
                  <Field label="Salesperson" htmlFor="qt-sp" help={salespersonPicker.editLink}>
                    {salespersonPicker.select}
                  </Field>
                  <Field label="Buyer's reference" htmlFor="qt-ref" className="sm:col-span-2">
                    <input id="qt-ref" className="form-input" maxLength={80} value={customerRef} placeholder="Their enquiry, email or tech pack" onChange={(e) => setCustomerRef(e.target.value)} />
                  </Field>
                </div>
              </Section>

              <Section icon={Package} title="Garments and rates" actions={<span className="bg-primary/10 text-primary rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums">{totals.pieces.toLocaleString('en-IN')} pcs</span>}>
                <p className="text-muted-foreground mb-2.5 text-xs">
                  {isJobWork ? (
                    <>Job work: the customer sends the fabric, so type the job charge per piece. The BOM&apos;s selling price is for our own garments and is not used here.</>
                  ) : (
                    <>
                      Pick the item, then its colours, and the rate comes from the selling price on its BOM. To change that price, use <b className="text-foreground font-medium">Change price on BOM</b> under the rate. For one buyer&apos;s
                      special deal, give a discount in Disc %.
                    </>
                  )}
                </p>
                <div className="border-border overflow-x-auto rounded-lg border">
                  <table className="sheet-table w-full min-w-[1060px] table-fixed border-collapse text-sm">
                    {/* The last column (copy, remove) is pinned to the right edge, so it is in view however wide the table. */}
                    <thead>
                      <tr className="bg-secondary">
                        {[
                          // As on the order (26 Dec 2026, the owner): the item first, then its style and colours.
                          ['#', 'w-10 text-center'],
                          ['Item & description', ''],
                          ['Style no.', 'w-28'],
                          ['Colour', 'w-28'],
                          ['Pieces', 'w-20 text-right'],
                          [isJobWork ? 'Job charge ₹/pc' : 'Rate ₹/pc', 'w-28 text-right'],
                          ['Disc %', 'w-16 text-right'],
                          ['GST %', 'w-14 text-right'],
                          ['Amount ₹', 'w-28 text-right'],
                          ['', 'w-16 sticky right-0 z-10 bg-secondary'],
                        ].map(([label, cls], i) => (
                          <th key={i} className={`${cls} border-border text-muted-foreground border-b px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${cls.includes('right') || cls.includes('center') ? '' : 'text-left'}`}>
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody data-grid>
                      {tableRows.map((p, i) => {
                        const st = p.style
                        const bomPrice = p.bom?.price ?? null
                        const offBom = bomPrice != null && Math.abs(p.rate - bomPrice) >= 0.005
                        const zebra = i % 2 ? 'zebra-row' : 'bg-card'
                        const picked = !!(p.l.itemId || p.l.parentItemId || p.l.styleCode.trim())
                        // A garment's colours, as one row (9 Dec 2026): its lines, and what the row shows for them.
                        const parent = p.l.parentItemId
                        const rowKey = parent ? `g-${parent}` : p.l.key
                        const row = parent ? totals.lines.filter((x) => x.l.parentItemId === parent) : [p]
                        const colours = row.filter((x) => x.l.itemId)
                        const own = !!parent && !!ownRates[parent]
                        const ratesDiffer = colours.some((x) => Math.abs(x.rate - p.rate) >= 0.005)
                        const byColourRate = colours.length > 1 && (own || ratesDiffer)
                        const rowQty = row.reduce((s, x) => s + x.qty, 0)
                        const rowAmount = row.reduce((s, x) => s + x.amount, 0)
                        const subs = subCategoriesOf(p.l.categoryId)
                        const choices = itemsFor(p.l)
                        const offered = styleChoices(p.l)
                        const garment = itemById.get(parent || p.l.itemId)
                        // The other colours of this style, each its own item (made before a garment's colours were its variants).
                        const siblings = p.item?.color && p.item.styleId ? items.filter((it) => it.styleId === p.item!.styleId && it.color && !it.parentItemId) : []
                        return (
                          // Keyed by its row, so ticking a colour that comes first does not redraw the row (and close its colour list).
                          <Fragment key={rowKey}>
                            <tr data-grid-row data-qt-line={rowKey} className={`${zebra} [&>td]:px-2 [&>td]:py-1.5 [&>td]:align-top`}>
                              <td className="text-muted-foreground text-center text-xs font-medium tabular-nums">
                                <div className="flex h-8 items-center justify-center">{i + 1}</div>
                              </td>
                              <td>
                                {/* The item as on the order: where it is filed, then its code and its name —
                                  on two lines, so the row fits a laptop's screen. */}
                                <div className="grid grid-cols-2 gap-1.5">
                                  <SmartSelect className={cell} value={p.l.categoryId} onChange={(e) => narrow(p.l.key, { categoryId: e.target.value, subcategoryId: '' })} aria-label={`Row ${i + 1} category`}>
                                    <option value="">All categories</option>
                                    {topCategories.map((cat) => (
                                      <option key={cat.id} value={cat.id}>
                                        {cat.name}
                                      </option>
                                    ))}
                                  </SmartSelect>
                                  <SmartSelect className={cell} value={p.l.subcategoryId} disabled={subs.length === 0} onChange={(e) => narrow(p.l.key, { subcategoryId: e.target.value })} aria-label={`Row ${i + 1} sub-category`}>
                                    <option value="">{subs.length === 0 ? 'No sub-category' : 'All sub-categories'}</option>
                                    {subs.map((cat) => (
                                      <option key={cat.id} value={cat.id}>
                                        {cat.name}
                                      </option>
                                    ))}
                                  </SmartSelect>
                                </div>
                                <div className="mt-1.5 grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.7fr)] gap-1.5">
                                  <SmartSelect className={`${cell} font-mono`} value={parent || p.l.itemId} onChange={(e) => pickItem(p.l.key, e.target.value)} aria-label={`Row ${i + 1} item code`}>
                                    <option value="">Item code</option>
                                    {choices.map((it) => (
                                      <option key={it.id} value={it.id} data-sub={it.name}>
                                        {it.code}
                                      </option>
                                    ))}
                                  </SmartSelect>
                                  <SmartSelect className={cell} value={parent || p.l.itemId} onChange={(e) => pickItem(p.l.key, e.target.value)} aria-label={`Row ${i + 1} item name`}>
                                    <option value="">{choices.length === 0 ? 'Nothing matches' : 'Item name'}</option>
                                    {choices.map((it) => (
                                      <option key={it.id} value={it.id} data-sub={it.code}>
                                        {it.name}
                                        {it.color ? ` (${it.color})` : ''}
                                      </option>
                                    ))}
                                  </SmartSelect>
                                </div>
                                <input className={`${cell} mt-1.5`} maxLength={500} value={p.l.description} placeholder="Description (optional)" onChange={(e) => setLine(p.l.key, { description: e.target.value })} aria-label={`Row ${i + 1} description`} />
                                {garment?.hsnCode && <p className="text-muted-foreground mt-1 font-mono text-[10px] leading-tight">HSN {garment.hsnCode}</p>}
                              </td>
                              <td>
                                {/* The item's own style, filled in; a style with no finished item yet is picked here. */}
                                <SmartSelect
                                  className={`${cell} font-mono`}
                                  value={p.l.styleCode}
                                  title={st?.name}
                                  onChange={(e) => typeStyle(p.l.key, e.target.value)}
                                  onCreate={can('masters', 'create') ? (typed) => setNewStyle({ key: p.l.key, typed }) : undefined}
                                  createNoun="style"
                                  aria-label={`Row ${i + 1} style number`}
                                >
                                  <option value="">Style no.</option>
                                  {p.l.styleCode && !offered.some((x) => same(x.code, p.l.styleCode)) && (
                                    <option value={p.l.styleCode}>
                                      {p.l.styleCode}
                                      {st ? '' : ' (not in the style master)'}
                                    </option>
                                  )}
                                  {/* One group per brand, by the brand itself; a style with none last. */}
                                  {styleGroupsOf(offered).map((g) => (
                                    <optgroup key={g.key || 'none'} label={g.label}>
                                      {g.styles.map((x) => (
                                        <option key={x.id} value={x.code} data-sub={`${x.name} · ${bomNote(x)}`}>
                                          {x.code}
                                        </option>
                                      ))}
                                    </optgroup>
                                  ))}
                                </SmartSelect>
                              </td>
                              <td>
                                {parent ? (
                                  // The garment's colours: one, several or all, each with its BOM price.
                                  <ColourPicker
                                    className={cell}
                                    label={`Row ${i + 1} colours`}
                                    choices={(coloursOf.get(parent) ?? []).map((v) => {
                                      const b = st && !isJobWork ? pickBom(st.boms, v.color ?? '') : null
                                      return { id: v.id, colour: v.color || v.code, code: b?.price != null ? `${v.code} · ₹${inr(b.price)}` : v.code }
                                    })}
                                    picked={colours.map((x) => x.l.itemId)}
                                    onChange={(ids) => pickColours(parent, ids)}
                                  />
                                ) : !p.l.itemId ? (
                                  <input className={cell} disabled placeholder="Colour" aria-label={`Row ${i + 1} colour`} />
                                ) : p.item?.color ? (
                                  siblings.length > 1 ? (
                                    <SmartSelect className={cell} value={p.l.itemId} onChange={(e) => pickItem(p.l.key, e.target.value)} aria-label={`Row ${i + 1} colour`}>
                                      {siblings.map((it) => (
                                        <option key={it.id} value={it.id} data-sub={it.code}>
                                          {it.color}
                                        </option>
                                      ))}
                                    </SmartSelect>
                                  ) : (
                                    <div className={`${cell} flex items-center truncate`} title={p.item.color}>
                                      {p.item.color}
                                    </div>
                                  )
                                ) : (
                                  <SuggestInput
                                    className={cell}
                                    value={p.l.color}
                                    maxLength={50}
                                    placeholder="Colour"
                                    suggestions={(st?.colors ?? []).map((v) => ({ value: v }))}
                                    onValueChange={(v) => setColour(p.l.key, v)}
                                    aria-label={`Row ${i + 1} colour`}
                                  />
                                )}
                              </td>
                              <td>
                                {parent ? (
                                  // A garment's colours: what they add up to, typed in the grid under the row.
                                  <div className={`flex h-8 items-center justify-end text-xs font-semibold tabular-nums ${colours.length && rowQty <= 0 ? 'warn-text' : 'text-foreground'}`} title="Its colours add up to this" aria-label={`Row ${i + 1} pieces, the colours added up`}>
                                    {rowQty.toLocaleString('en-IN')}
                                  </div>
                                ) : p.run ? (
                                  // With a size run the pieces are what the sizes under the line add up to.
                                  <div className={`flex h-8 items-center justify-end text-xs font-semibold tabular-nums ${p.qty <= 0 ? 'warn-text' : 'text-foreground'}`} title="The sizes under this line add up to this" aria-label={`Row ${i + 1} pieces, the sizes added up`}>
                                    {p.qty.toLocaleString('en-IN')}
                                  </div>
                                ) : (
                                  <StepInput className={`${cell} text-right tabular-nums`} value={p.l.qty} placeholder="0" onValueChange={(v) => setLine(p.l.key, { qty: v })} aria-label={`Row ${i + 1} pieces`} />
                                )}
                              </td>
                              <td>
                                {byColourRate ? (
                                  <div className="text-muted-foreground flex h-8 items-center justify-end text-xs" title="Each colour has its own rate, in the grid under the row">
                                    By colour
                                  </div>
                                ) : p.bom ? (
                                  // Priced on the BOM: shown here, changed there.
                                  <div className={`${cell} bg-secondary/60 text-foreground flex items-center justify-end gap-1.5 tabular-nums`} title="This rate comes from the BOM. Change it on the BOM." aria-label={`Row ${i + 1} rate, from the BOM`}>
                                    <Lock size={11} className="text-muted-foreground shrink-0" />
                                    {p.l.unitPrice.trim() ? inr(p.rate) : '—'}
                                  </div>
                                ) : (
                                  <StepInput decimals className={`${cell} text-right tabular-nums`} value={p.l.unitPrice} placeholder="0.00" onValueChange={(v) => setLine(p.l.key, { unitPrice: v, rateFromBom: false })} aria-label={`Row ${i + 1} rate`} />
                                )}
                                <div className="mt-0.5 space-y-0.5 text-right text-[10px] leading-snug">
                                  {!st || isJobWork ? null : !p.bom ? (
                                    <span className={draftBom(st.boms, p.l.color) ? 'warn-text' : 'text-muted-foreground'}>
                                      {(() => {
                                        const d = draftBom(st.boms, p.l.color)
                                        if (d) return `BOM v${d.version} is a draft — approve it to use its price, or type the rate`
                                        const approved = st.boms.filter((b) => b.status === 'APPROVED')
                                        return approved.length
                                          ? `BOM is for ${[...new Set(approved.flatMap((b) => [b.color, ...(b.colors ?? [])]).filter(Boolean))].join(', ')} — pick the colour`
                                          : 'No approved BOM for this style yet — type the rate'
                                      })()}
                                    </span>
                                  ) : (
                                    <>
                                      {bomPrice == null ? (
                                        <div className="warn-text">No selling price on the BOM yet{p.bom.cost != null ? ` · cost ₹${inr(p.bom.cost)}` : ''}</div>
                                      ) : offBom ? (
                                        <button type="button" className="text-primary block w-full text-right hover:underline" onClick={() => setLine(p.l.key, { unitPrice: String(bomPrice), rateFromBom: true })} title="This quotation was saved at an older price. Take the BOM's price now.">
                                          BOM price now ₹{inr(bomPrice)} · use it
                                        </button>
                                      ) : (
                                        p.margin != null && (
                                          <div className={p.margin < 0 ? 'text-destructive font-medium' : p.margin < 10 ? 'warn-text' : 'text-muted-foreground'}>
                                            cost ₹{inr(p.bom.cost ?? 0)} · {p.margin}% margin
                                          </div>
                                        )
                                      )}
                                      {canPrice ? (
                                        <button type="button" className="text-primary inline-flex items-center gap-1 font-medium hover:underline disabled:opacity-50" onClick={() => void openBom(p.bom!.id)} disabled={bomLoading !== null}>
                                          {bomLoading === p.bom.id ? <Loader2 size={10} className="animate-spin" /> : <Pencil size={10} />}
                                          {bomPrice == null ? 'Set price on BOM' : 'Change price on BOM'}
                                        </button>
                                      ) : (
                                        <div className="text-muted-foreground">Priced on the BOM by a manager</div>
                                      )}
                                    </>
                                  )}
                                </div>
                              </td>
                              <td>
                                <StepInput decimals max={100} className={`${cell} text-right tabular-nums`} value={p.l.discount} placeholder="0" onValueChange={(v) => setLine(p.l.key, { discount: v })} aria-label={`Row ${i + 1} discount`} />
                              </td>
                              <td className="text-right text-xs tabular-nums">
                                <div className="flex h-8 items-center justify-end">{p.gst != null ? `${p.gst}%` : p.l.itemId ? <span className="warn-text">none</span> : '—'}</div>
                              </td>
                              <td className="text-foreground text-right text-xs font-semibold tabular-nums">
                                <div className="flex h-8 items-center justify-end">{rowAmount ? inr(rowAmount) : '—'}</div>
                              </td>
                              {/* Copy and remove at the row's end, as on the Purchase Order. */}
                              <td className={`${zebra} sticky right-0 z-10`}>
                                <div className="flex h-8 items-center justify-center gap-0.5">
                                  {/* A garment is quoted once; its colours are added in its row. */}
                                  {!parent && (
                                    <button type="button" className="btn-ghost text-muted-foreground hover:text-primary p-1" onClick={() => copyLine(p.l.key)} aria-label={`Copy row ${i + 1}`} title="Copy this line (Alt+C)" aria-keyshortcuts="Alt+C" data-grid-copy>
                                      <Copy size={13} />
                                    </button>
                                  )}
                                  <button type="button" className="btn-ghost text-muted-foreground hover:text-destructive p-1" onClick={() => removeRow(p.l.key)} aria-label={`Remove row ${i + 1}`} title="Remove this line (Alt+Delete)" aria-keyshortcuts="Alt+Delete" data-grid-remove>
                                    <Trash2 size={13} />
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {/* Under the line, its pieces size by size: the style's own
                              size run, or one picked here for a garment with none. */}
                            {picked && (
                              <tr data-grid-row="sizes" className={zebra}>
                                <td />
                                <td colSpan={9} className="px-2 pb-2.5 pt-0">
                                  <div data-qt-sizes={rowKey} className="border-border bg-secondary/40 flex flex-wrap items-end gap-x-4 gap-y-2 rounded-lg border px-3 py-2">
                                    <Mini label="Size Run">
                                      {p.fixed ? (
                                        <span className="text-muted-foreground flex h-8 items-center text-[11px]">{groupById.get(p.groupId ?? '')?.name ?? 'The style’s own'}</span>
                                      ) : (
                                        <SmartSelect className={`${cell} w-48`} value={p.l.sizeGroupId} onChange={(e) => pickRun(p.l.key, e.target.value)} aria-label={`Row ${i + 1} size run`}>
                                          {/* A hint, not a choice: until a run is picked the pieces are one figure (9 Dec 2026). */}
                                          <option value="" hidden>
                                            Select size run
                                          </option>
                                          {[
                                            ...runChoices,
                                            ...(p.l.sizeGroupId && !runChoices.some((g) => g.id === p.l.sizeGroupId) && groupById.get(p.l.sizeGroupId) ? [groupById.get(p.l.sizeGroupId)!] : []),
                                          ].map((g) => (
                                            <option key={g.id} value={g.id} data-sub={g.sizes.map((z) => z.code).join(' ')}>
                                              {g.name}
                                            </option>
                                          ))}
                                        </SmartSelect>
                                      )}
                                    </Mini>
                                    {parent ? (
                                      // The garment's colours by size (9 Dec 2026): Enter goes down a size's column.
                                      <div className="min-w-0 basis-full">
                                        <ColourSizeGrid
                                          name={`Row ${i + 1}`}
                                          rateLabel={isJobWork ? 'Job charge' : 'Rate'}
                                          run={p.run}
                                          sameRate={!own}
                                          showRates={byColourRate}
                                          canSameRate={colours.some((x) => !x.bom)}
                                          onSameRate={(same) => setSameRate(parent, same)}
                                          onRemove={(key) => {
                                            const gone = colours.find((x) => x.l.key === key)?.l.itemId
                                            pickColours(parent, colours.map((x) => x.l.itemId).filter((id) => id && id !== gone))
                                          }}
                                          empty="Pick the colours this quotation is for in the Colour box above: one or several, or Select all."
                                          rows={colours.map((x) => ({
                                            key: x.l.key,
                                            colour: x.item?.color || x.l.color || x.item?.code || '',
                                            code: x.item?.code ?? '',
                                            sizes: x.l.sizes,
                                            qty: x.l.qty,
                                            pieces: x.qty,
                                            rate: x.l.unitPrice,
                                            amount: x.amount,
                                            rateLocked: !!x.bom,
                                          }))}
                                          onSize={(key, sizeId, v) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, sizes: { ...l.sizes, [sizeId]: v } } : l)))}
                                          onQty={(key, v) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, qty: v } : l)))}
                                          onRate={(key, v) => setLine(key, { unitPrice: v, rateFromBom: false })}
                                        />
                                      </div>
                                    ) : p.run ? (
                                      <>
                                        <SizeQtyGrid pick sizes={p.run} values={p.l.sizes} name={`Row ${i + 1}`} onChange={(sizeId, v) => setLine(p.l.key, { sizes: { ...p.l.sizes, [sizeId]: v } })} />
                                        <span className={`ml-auto self-center text-xs font-semibold tabular-nums ${p.qty <= 0 ? 'warn-text' : 'text-foreground'}`}>
                                          {p.qty > 0 ? `= ${p.qty.toLocaleString('en-IN')} pcs` : 'Type the pieces under each size'}
                                        </span>
                                      </>
                                    ) : null}
                                    {p.dropped.length > 0 && (
                                      <span className="warn-text basis-full text-[11px]">
                                        Size{p.dropped.length > 1 ? 's' : ''} {p.dropped.map(([id, v]) => `${sizeCodeById.get(id) ?? '?'} (${Number(v)} pcs)`).join(', ')} no longer in this
                                        style&apos;s size run: not counted. Move the pieces to a size in the run.
                                      </span>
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
                <button type="button" className="btn-secondary mt-3 h-8 px-3 text-xs" onClick={() => setLines((ls) => [...ls, blank()])} data-grid-add aria-keyshortcuts="Alt+A" title="Add item row (Alt+A)">
                  <Plus size={14} /> Add item row
                </button>
                {salespersonPicker.dialog}
                {customerForm && (
                  <CustomerMasterDialog
                    editId={customerForm.editId}
                    typed={customerForm.typed}
                    onClose={() => setCustomerForm(null)}
                    onDone={(c) => {
                      // Saved in Masters → Customers: in the list, picked, and their GST read again.
                      setCustomers((list) => [...list.filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name)))
                      pickCustomer(c.id, [c])
                      setCustomerVersion((v) => v + 1)
                    }}
                  />
                )}
                {/* The full style form, the same as Masters → Styles, over
                  this quotation. Saved, the style is picked on the line that
                  asked for it; nothing typed here is lost. */}
                <MasterFormDialog<{ id: string; code: string }>
                  open={newStyle !== null}
                  onClose={() => setNewStyle(null)}
                  onSaved={() => {}}
                  onCreated={(row) => {
                    const key = newStyle?.key
                    void api
                      .get<{ data: StyleOption[] }>('/sales/quotations/styles')
                      .then((res) => {
                        setStyles(res.data)
                        if (key) typeStyle(key, row.code, res.data)
                      })
                      .catch(() => {})
                  }}
                  resource="styles"
                  fields={styleFormFields}
                  initialValues={{
                    // The code is made by the system now, so what was searched
                    // for becomes the name — unless it was a code nobody has.
                    ...(newStyle?.typed && !/^[A-Za-z0-9]+(-[A-Za-z0-9]+)+$/.test(newStyle.typed.trim()) ? { name: newStyle.typed.trim() } : {}),
                    isActive: true,
                  }}
                  title="Style"
                  columns={4}
                  wide
                  stacked
                />
              </Section>

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_400px]">
                <Section icon={StickyNote} title="Terms and notes">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <label className="block">
                      <span className="form-label">Terms (printed)</span>
                      <textarea className="form-input min-h-[6rem]" rows={4} maxLength={2000} value={terms} placeholder="Leave empty to print the standard terms" onChange={(e) => setTerms(e.target.value)} />
                    </label>
                    <label className="block">
                      <span className="form-label">Notes (printed)</span>
                      <textarea className="form-input min-h-[6rem]" rows={4} maxLength={1000} value={notes} placeholder="Delivery lead time, MOQ, packing" onChange={(e) => setNotes(e.target.value)} />
                    </label>
                  </div>
                </Section>
                <Section icon={Calculator} title="Totals">
                  <div className="space-y-1.5 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Value</span>
                      <span className="tabular-nums">{inr(totals.subtotal)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Discount on the whole (₹)</span>
                      <StepInput decimals className="form-input h-8 w-28 text-right tabular-nums" value={billDiscount} placeholder="0.00" onValueChange={setBillDiscount} />
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{charges.length ? 'Taxable value of the goods' : 'Taxable value'}</span>
                      <span className="tabular-nums">{inr(totals.taxable)}</span>
                    </div>
                    {/* Charges from Masters → Charges, each with how GST sits on its
                      figure — the same box the order uses, carried over to it. */}
                    <SaleCharges types={chargeTypes} rows={charges} priced={totals.chargeByKey} onChange={setCharges} idPrefix="Quotation charge" />
                    {totals.chargeTaxable > 0 && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Taxable value with the charges</span>
                        <span className="tabular-nums">{inr(totals.taxable + totals.chargeTaxable)}</span>
                      </div>
                    )}
                    {(context?.placeOfSupply
                      ? context.placeOfSupply.isIntraState
                        ? [
                            ['CGST', totals.cgst],
                            ['SGST', totals.sgst],
                          ]
                        : [['IGST', totals.igst]]
                      : [['GST', totals.taxTotal]]
                    ).map(([label, value]) => (
                      <div key={label} className="flex justify-between">
                        <span className="text-muted-foreground">{label}</span>
                        <span className="tabular-nums">{inr(Number(value))}</span>
                      </div>
                    ))}
                    {Math.abs(totals.roundOff) >= 0.005 && (
                      <div className="text-muted-foreground flex justify-between text-xs">
                        <span>Rounding</span>
                        <span className="tabular-nums">{inr(totals.roundOff)}</span>
                      </div>
                    )}
                    <div className="border-primary/20 bg-primary/5 mt-2 flex items-center justify-between rounded-lg border px-3 py-2.5">
                      <span className="text-foreground font-semibold">Quoted total</span>
                      <span className="text-foreground text-lg font-semibold tabular-nums">{formatRupees(totals.total)}</span>
                    </div>
                    {!context?.placeOfSupply && (
                      <p className="text-muted-foreground text-xs">GST is split CGST + SGST or IGST by the customer&apos;s state when saved.</p>
                    )}
                  </div>
                </Section>
              </div>
            </>
          )}
        </div>

        {/* The BOM, opened on its Pricing step over this form. Saved, its
          price comes back into the lines; closed, nothing here is lost. */}
        {bomEdit &&
          createPortal(
            <BomFormDialog
              open
              stacked
              startStep={3}
              record={bomEdit}
              onClose={() => setBomEdit(null)}
              onSaved={() => void bomSaved(bomEdit.id)}
            />,
            document.body
          )}

        <div className="sheet-foot border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
          {blocker && !loading && (
            <p className={`${tried ? 'text-destructive font-medium' : 'warn-text'} mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto`} role={tried ? 'alert' : undefined}>
              <AlertCircle size={13} className="mt-px shrink-0" />
              <span>{blocker}</span>
            </p>
          )}
          <button type="button" onClick={onClose} className="btn-secondary hidden sm:inline-flex" disabled={saving !== null}>
            Cancel
          </button>
          <button type="button" className={saved && saved.status !== 'DRAFT' ? 'btn-primary' : 'btn-secondary'} onClick={() => attempt(false)} disabled={busy} data-hotkey="save" aria-keyshortcuts="Control+S Meta+S" title={saved && saved.status !== 'DRAFT' ? 'Save (Ctrl+S)' : 'Save as draft (Ctrl+S)'}>
            {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} {saved && saved.status !== 'DRAFT' ? 'Save' : 'Save as draft'}
          </button>
          {(!saved || saved.status === 'DRAFT') && (
            <button type="button" className="btn-primary" onClick={() => attempt(true)} disabled={busy}>
              {saving === 'send' ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Save &amp; mark sent
            </button>
          )}
        </div>
      </div>
      <PreviewConfirmDialog
        preview={preview}
        docName="Quotation"
        docType="QT"
        number={saved?.quoteNumber}
        actionNote={
          preview.value && (!saved || saved.status === 'DRAFT')
            ? 'Saves the quotation and marks it sent.'
            : saved && saved.status !== 'DRAFT'
              ? undefined
              : 'Saves the quotation as a draft, not yet sent.'
        }
        onConfirm={(send) => save(send)}
      >
        {(header, send) => <QuotationDocument data={buildPreview(header, send)} />}
      </PreviewConfirmDialog>
    </div>,
    document.body
  )
}
