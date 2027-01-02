'use client'

import { lockBodyScroll } from '@/lib/scrollLock'
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, Loader2, AlertCircle, Plus, Trash2, Copy, PackageOpen, FileText, Truck, Boxes, Save, Send, Info, Layers, User, ClipboardList, Receipt, MapPin, DoorOpen, Car, MessageSquare, type LucideIcon } from 'lucide-react'
import { api, ApiError, apiErrorMessage, can, currentUser, masterResource } from '@/lib/api'
import { everyItem, isExpenseItem, itemShade, type ShadeFields } from '@/lib/items'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { uomFormFields } from '@/components/masters/uomFormFields'
import { warehouseFormFields } from '@/components/masters/warehouseFormFields'
import { transporterFormFields } from '@/components/masters/transporterFormFields'
import { subCategoryFormFields } from '@/components/masters/categoryFormFields'
import { itemFormFields } from '@/components/masters/itemFormFields'
import { withVariantPicker } from '@/components/masters/variantField'
import { ValuePicker } from '@/components/masters/VariantMatrix'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { HandOverQcPrompt } from './HandOverQcPrompt'
import { PreviewConfirmDialog, usePreviewConfirm } from '@/components/print/preview'
import { CustomerGrnDocument, type CustomerGrnPrint } from '@/components/print/docs/CustomerGrnDocument'
import { LotLineCard, emptyLot, lotFromSaved, lotProblem, packWord, packsOf, resizeRolls, unkeyed, type LotDraft } from './CustomerLotConfig'
import { lotsPreview } from './jobWorkInLots'

/**
 * Booking in a customer's own material.
 *
 * Their challan quantity and what actually arrived are both asked for, because
 * the gap between the two is the thing worth telling them about. The store
 * keeper types what they counted; the difference is worked out here.
 *
 * The fields follow the old system's "GRN JW Customer" form: their challan
 * (D.C.) and bill, the gate entry, and per line the category, sub-category and
 * item, then challan, received and short/excess.
 *
 * This is receiving only. What is rejected, and why, is QC's to say in the
 * next step (CustomerGrnQcDialog), and an approver then approves it into
 * stock. Saved as a draft or handed over for QC; the same form opens a draft,
 * or one waiting for QC, again to put the count right.
 *
 * Redesigned 1 Dec 2026 at the owner's word: a compact item table of Item,
 * Challan qty, Received qty, Short/excess, Rate on their challan, Lot /
 * marking and a narrow actions column (rolls with barcodes, copy, remove).
 * The Rejected and Accepted columns went: they are QC's, and QC still records
 * what is rejected. "Value / unit (their challan)" is now "Rate on their
 * challan" and "Markings / remarks" is "Lot / marking" — the same fields,
 * saved as before, named so the store understands them. "Hand over for QC"
 * asks "QC now" or "QC later" (HandOverQcPrompt); both hand it over exactly
 * as before, and QC now opens the QC check for it straight after.
 *
 * Colour-wise and size-wise (1 Dec 2026), as the old ERP took it: the item
 * list offers an item with colour and size variants once, as itself
 * ("FAB-002 · Dream Cotton · 3 colours"). Picking it turns the line into a
 * group — the item on top with the rows' totals, a row per colour (or colour
 * and size) under it, each with its own quantities, rate, lot and rolls. Each
 * row is saved as that variant's own line, so it goes into the customer's
 * stock as that colour and size; a row left without a quantity is not saved.
 * Opened again, lines of one item's variants are shown together under it.
 *
 * In four numbered sections since 4 Dec 2026, at the owner's word: Customer
 * Details, Inward Details, Item Details and Lot Configuration, all on one
 * page that scrolls — tried as steps with Next first, and turned down the
 * same day (docs/superpowers/specs/2026-12-04-job-work-in-4-step-receiving-design.md).
 * The store is "Location", the item's unit shows in its own UOM column, and
 * the Lot / marking box and the roll-by-roll list with their barcodes are
 * gone from the form. A roll list or marking already on a receipt is still
 * sent back as it was when it is saved again; Lot Configuration shows such a
 * roll list and lets it be cleared when it no longer adds up.
 *
 * UOM is the item's own unit, from the Item master: every quantity on the
 * line is in it. Another unit picked there only offers to make it the item's
 * own in the Item master, while the item has no stock — for an item set up in
 * the wrong unit. Customer challan no. and challan date are required.
 *
 * Transport is picked from Masters → Transporters (5 Dec 2026), and one not
 * there is added from here, without closing the form. An old receipt's typed
 * name shows as the choice until one is picked.
 *
 * Lot Configuration since 5 Dec 2026, at the owner's word (CustomerLotConfig):
 * for each line, what it came packed in (Roll, Box, Packet… from Units of
 * Measure) and a row per package with what it holds and its unique key, with
 * tools to fill many at once. Saved as the line's packages, one each. They
 * add up to what was received before the receipt is handed over for QC; a
 * draft may be saved half done. The lot number and keys are the server's.
 */

interface Option {
  id: string
  name: string
  code?: string
}

/** What an item or category usually comes packed in (its "Usual package"): a unit's name, or the kind of package. */
interface UsualPack {
  packUnit?: string | null
  packType?: string | null
}

interface Category extends UsualPack {
  id: string
  name: string
  parentId?: string | null
  parent?: ({ id: string; name: string } & UsualPack) | null
  /** Its tab of Items & Products (a main category's): a new item under it starts in it. */
  itemGroup?: string | null
  isActive?: boolean
}

/** A unit of Masters → Units of Measure. */
interface Uom {
  id: string
  name: string
  symbol: string
  isActive?: boolean
}

interface ItemOption extends Option, ShadeFields, UsualPack {
  /** Raw material, trim, finished good…: sent back unchanged when only its unit is changed from here. */
  type?: string
  uom?: { id: string; symbol: string; name?: string; decimalPlaces?: number } | null
  /** Places after the point its quantities take, where the item sets its own. */
  decimalPlaces?: number | null
  category?: Category | null
  /** Set on a variant: the item it is a colour or size of. */
  parentItemId?: string | null
}

/** One quantity line: a plain item's, or one colour row of an item with variants. */
interface Line {
  key: string
  /** A colour row's variant; on a plain item's line, unused (the entry's item is saved). */
  itemId: string
  challanQty: string
  receivedQty: string
  /** The old "Lot / marking", no longer asked for: carried so a re-save keeps it. */
  markings: string
  /** "Rate on challan": the value per unit their own challan gives, carried onto any job-work challan sending it on. */
  declaredUnitValue: string
  /*
   * Not asked for on this screen, but carried: a line that has one (from a
   * sheet) keeps it when the receipt is saved again, since saving replaces
   * its lines.
   */
  batchNumber: string
  /**
   * Its Lot Configuration: what it came packed in and what each package
   * holds. A roll list already on the line (an old receipt, a sheet import, a
   * corrected copy) opens in it, its barcodes kept.
   */
  lot: LotDraft
}

/**
 * A line of the Items table as picked: a plain item with its one quantity
 * line, or an item with variants (`group`) with a row per colour under it.
 */
interface Entry {
  key: string
  categoryId: string
  subCategoryId: string
  /** The plain item, or the parent of the colour rows. */
  itemId: string
  group: boolean
  lines: Line[]
  /**
   * Another unit picked in the UOM box: making it the item's own, in the Item
   * master, is being offered. Empty: the item's own unit, which every
   * quantity on the line is in.
   */
  pendingUnit: string
}

let keySeq = 0
const newKey = () => `k${++keySeq}`

const emptyLine = (itemId = ''): Line => ({
  key: newKey(),
  itemId,
  challanQty: '',
  receivedQty: '',
  markings: '',
  declaredUnitValue: '',
  batchNumber: '',
  lot: emptyLot(),
})

/** In the item's own unit: no other offered. */
const OWN_UNIT = { pendingUnit: '' }

const emptyEntry = (): Entry => ({ key: newKey(), categoryId: '', subCategoryId: '', itemId: '', group: false, lines: [emptyLine()], ...OWN_UNIT })

/** Anything typed on a line, so it is carried when the item changes rather than lost. */
const typedOn = (l: Line) => Boolean(l.challanQty || l.receivedQty || l.markings || l.declaredUnitValue || packsOf(l.lot).length)

/** A variant by its values, "Black" or "Black · 18L"; one with none, by its code. */
const variantLabel = (v: ItemOption) =>
  [v.color, v.size, ...(v.parameterValues ?? []).map((p) => p.value.name)].filter(Boolean).join(' · ') || v.code || v.name

/** A parent's variants in their colours' then sizes' order, as the master lists them. */
const byValues = (a: ItemOption, b: ItemOption) =>
  (a.color ?? '').localeCompare(b.color ?? '') ||
  (a.size ?? '').localeCompare(b.size ?? '', undefined, { numeric: true }) ||
  (a.code ?? '').localeCompare(b.code ?? '')

/** What a parent comes in, for its name in the item list: "3 colours", "2 colours × 3 sizes", "4 variants". */
function comesIn(variants: ItemOption[]) {
  const colours = new Set(variants.map((v) => v.color).filter(Boolean)).size
  const sizes = new Set(variants.map((v) => v.size).filter(Boolean)).size
  const word = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  if (colours && sizes) return `${word(colours, 'colour')} × ${word(sizes, 'size')}`
  if (colours) return word(colours, 'colour')
  if (sizes) return word(sizes, 'size')
  return word(variants.length, 'variant')
}

/** A saved receipt, as GET /inventory/customer-grn/:id gives it, for opening it again. */
interface Saved {
  id: string
  grnNumber: string
  status: string
  statusLabel?: string
  customerId: string
  /** The customer and the order, as the receipt itself names them (read with it, by their ids). */
  customer?: { id: string; name: string; code?: string | null } | null
  so?: { id: string; soNumber: string } | null
  soId: string | null
  warehouseId: string
  receiptDate: string
  challanNumber: string | null
  challanDate: string | null
  gateEntryNumber: string | null
  gateEntryDate: string | null
  billNumber: string | null
  billDate: string | null
  vehicleNo: string | null
  transporter: string | null
  /** From the Transport master; empty on a receipt with only a typed name. */
  transporterId?: string | null
  /** The receipt's own lot, given on its first save; its materials' lots are under it. */
  lotNo?: string | null
  /** How many materials have a lot under it: the next new one takes the number after. */
  lotSeq?: number
  notes: string | null
  inspectionNotes: string | null
  receivedById?: string | null
  submittedBy?: { name: string } | null
  lines: Array<{
    itemId: string
    challanQty: string | number
    receivedQty: string | number
    markings: string | null
    declaredUnitValue?: string | number | null
    packUomId?: string | null
    batchNumber?: string | null
    /** Its lot, given on the first save; nextRollNo is the number a package added to it takes. */
    lot?: { lotNumber: string; nextRollNo?: number } | null
    rolls?: Array<{
      barcode: string | null
      meters: string | number | null
      designNo: string | null
      lotNo: string | null
      rollNo?: number | null
      rollKey?: string | null
    }>
  }>
}

/** A date as the date box wants it, on India's calendar. */
const dayOf = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '')

/** The main category and sub-category of an item: a category with a parent is a sub-category. */
const placeOf = (it: ItemOption) => {
  const c = it.category
  if (!c) return { main: '', sub: '' }
  return c.parentId || c.parent ? { main: c.parent?.id ?? c.parentId ?? '', sub: c.id } : { main: c.id, sub: '' }
}
/** "Raw Materials › Fabric": an item's main category and sub-category, for its group and caption. */
const categoryPath = (it: ItemOption) => {
  const c = it.category
  if (!c) return 'No category'
  return c.parent ? `${c.parent.name} › ${c.name}` : c.name
}

/** Items under their category headings, the headings in name order. */
function groupByCategory(list: ItemOption[]): Array<[string, ItemOption[]]> {
  const m = new Map<string, ItemOption[]>()
  for (const it of list) {
    const path = categoryPath(it)
    m.set(path, [...(m.get(path) ?? []), it])
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b))
}
const fmt = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
const num = (v: string) => Number(v) || 0

/** The help on "Rate on challan", on its heading and its box. */
const RATE_HELP =
  "The value per unit written on the customer's challan. Used on job-work papers (ITC-04); it is not our cost and is never added to our stock value."
/** The help on "Lot No.": a lot shown before saving is what saving will give. */
const LOT_HELP =
  'Each material gets its own lot under the receipt’s lot. Grey numbers are given on save: if another Job Work In is saved first, this one takes the next number.'
/** A heading over figures sits right, over them: set inline, which no table rule outranks. */
const RIGHT: CSSProperties = { textAlign: 'right' }

/** A box with an icon in it, as on the PO form (FormBits IconField), inside its label so the label still focuses it. */
function IconBox({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="icon-field relative block">
      <Icon size={15} aria-hidden className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2" />
      {children}
    </span>
  )
}

/** Received against their challan, in a word: "matches", "−2 mtr" short, "+3 mtr" over; nothing until both are typed. */
function ShortExcess({ challan, received, unit }: { challan: number; received: number; unit: string }) {
  if (!(challan > 0) || !(received > 0)) return <span className="text-muted-foreground">—</span>
  const diff = Math.round((received - challan) * 1000) / 1000
  // Shown as the app's tags (3 Dec 2026): green matches, amber short, teal excess.
  if (diff === 0) return <span className="badge-success">matches</span>
  return (
    <span className={diff < 0 ? 'badge-warning' : 'badge-info'} title={diff < 0 ? 'Short of their challan' : 'More than their challan'}>
      {`${diff < 0 ? 'short' : 'excess'} ${fmt(Math.abs(diff))} ${unit}`.trim()}
    </span>
  )
}

export function CustomerMaterialDialog({
  receiptId = null,
  onClose,
  onSaved,
}: {
  /** A draft or handed-over receipt to open again; none for a new one. */
  receiptId?: string | null
  onClose: () => void
  /**
   * `stickers`: the receipt just saved, for its sticker window.
   * `qcFor`: handed over with "QC now" — the receipt to open in the QC check.
   */
  onSaved: (message: string, stickers?: InwardRef, next?: { qcFor: string }) => void
}) {
  const [customers, setCustomers] = useState<Option[]>([])
  const [items, setItems] = useState<ItemOption[]>([])
  const [warehouses, setWarehouses] = useState<Option[]>([])
  const [orders, setOrders] = useState<Array<{ id: string; soNumber: string; customerId: string }>>(
    []
  )
  const [loadingLists, setLoadingLists] = useState(true)
  /** Masters → Units of Measure, for the UOM box. */
  const [units, setUnits] = useState<Uom[]>([])
  /**
   * "+ Add new unit" typed: the unit's form is open, for the UOM box of item
   * line `entry`, or the "Packed in" box of line `pack` under Lot Configuration.
   */
  const [newUnit, setNewUnit] = useState<{ name: string; entry?: number; pack?: { e: number; j: number } } | null>(null)
  /** "+ Add new location" typed in the Location box: Masters → Warehouses & Stores' form is open, with what was typed. */
  const [newStore, setNewStore] = useState<string | null>(null)
  /** Masters → Transporters, for the Transport box. */
  const [transporters, setTransporters] = useState<Option[]>([])
  /** "+ Add new transporter" typed in the Transport box: Masters → Transporters' form is open, with what was typed. */
  const [newTransporter, setNewTransporter] = useState<string | null>(null)
  /** Masters → Item Categories: every category and sub-category, so one with no items yet is offered too. */
  const [categories, setCategories] = useState<Category[]>([])
  /** "+ Add new" typed in an item line's Sub-category or Item box: that master's form is open, for this line. */
  const [newSub, setNewSub] = useState<{ name: string; entry: number } | null>(null)
  const [newItem, setNewItem] = useState<{ name: string; entry: number } | null>(null)
  const mayAddMasters = can('masters', 'create')
  // Made once: the item form takes its starting values again whenever its fields change.
  const itemFields = useMemo(() => withVariantPicker(itemFormFields), [])
  /** Each item's count of stock movements, to say whether its unit can still change: 'checking' while asked. */
  const [moves, setMoves] = useState<Record<string, number | 'checking' | 'unknown'>>({})
  /** The item line whose unit is being changed in the Item master just now. */
  const [changingUnit, setChangingUnit] = useState<number | null>(null)
  /** What was changed in the Item master from here, said under the items. */
  const [notice, setNotice] = useState<string | null>(null)
  const mayEditItems = can('masters', 'edit')

  const [customerId, setCustomerId] = useState('')
  const [soId, setSoId] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const [receiptDate, setReceiptDate] = useState('')
  const [challanNumber, setChallanNumber] = useState('')
  const [challanDate, setChallanDate] = useState('')
  const [gateEntryNumber, setGateEntryNumber] = useState('')
  const [gateEntryDate, setGateEntryDate] = useState('')
  const [billNumber, setBillNumber] = useState('')
  const [billDate, setBillDate] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  /** The transporter's name: the one picked, or the name typed on an old receipt. */
  const [transporter, setTransporter] = useState('')
  const [transporterId, setTransporterId] = useState('')
  const [notes, setNotes] = useState('')
  const [entries, setEntries] = useState<Entry[]>([emptyEntry()])
  /** The receipt being changed, when it is one already saved. */
  const [saved, setSaved] = useState<Saved | null>(null)
  /** The lot a receipt with none yet would be given, shown with its materials' lots before saving (owner, 2 Jan 2027). */
  const [nextLot, setNextLot] = useState<string | null>(null)
  /** The receipt number a new receipt would take, shown as the PO form shows its PO No. */
  const [nextGrn, setNextGrn] = useState<string | null>(null)

  const [saving, setSaving] = useState<null | 'DRAFT' | 'SUBMIT'>(null)
  const [error, setError] = useState<string | null>(null)
  /** "Hand over for QC" pressed and the receipt checked: QC now or later is being asked, and which was chosen. */
  const [asking, setAsking] = useState(false)
  const [handing, setHanding] = useState<null | 'now' | 'later'>(null)
  /** The receipt is being drawn on the server for the preview. */
  const [previewing, setPreviewing] = useState<null | 'DRAFT' | 'SUBMIT'>(null)
  const preview = usePreviewConfirm<{ action: 'DRAFT' | 'SUBMIT'; qc?: 'now' | 'later'; sheet: CustomerGrnPrint; body: ReturnType<typeof bodyOf> }>()

  // QC now, for whoever may do this receipt's QC: the list's "Record QC" rule
  // (and the server's) — QC rights, and someone other than whoever received
  // it unless an approver. A new receipt is received by whoever saves it.
  const me = (currentUser() as { id?: string } | null)?.id ?? null
  const mayQc = can('inventory', 'edit')
  const mayApprove = can('inventory', 'approve')
  const receiver = saved ? (saved.receivedById ?? null) : me
  const canQcNow = mayQc && (mayApprove || receiver !== me)
  const whyNotQcNow = !mayQc ? 'Ask someone who does QC.' : 'You received it, so ask someone who does QC.'

  // Escape closes this window only (not one behind it, nor while saving); the
  // page behind does not scroll; Tab goes round inside, and focus goes back
  // to the button that opened it.
  useEscape(() => {
    if (!saving) onClose()
  })
  useEffect(() => {
    return lockBodyScroll()
  }, [])
  // The receipt number and lot it would be given, read again when the receipt date changes (a date's own
  // year's series). Read only: both are still given on save.
  const hasLot = Boolean(saved?.lotNo)
  useEffect(() => {
    if (hasLot) return
    let live = true
    api
      .get<{ data: { grnNumber: string | null; lotNo: string | null } }>(`/inventory/customer-grn/next-numbers${receiptDate ? `?date=${receiptDate}` : ''}`, { fresh: true })
      .then((res) => {
        if (!live) return
        setNextLot(res.data.lotNo)
        setNextGrn(res.data.grnNumber)
      })
      .catch(() => {
        if (!live) return
        setNextLot(null)
        setNextGrn(null)
      })
    return () => {
      live = false
    }
  }, [receiptDate, hasLot])
  const dialogRef = useRef<HTMLFormElement>(null)
  useDialogFocus(dialogRef)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [c, i, w, so] = await Promise.all([
          masterResource<Option>('customers').list({ limit: 300 }),
          // Active only: a switched-off item or store is not offered for anything new.
          // Every item, not the first 200: one fabric item a design and colour reaches that soon.
          // Parents too: one is picked as itself, and its colours come as rows under it.
          everyItem<ItemOption>({ active: true, sort: 'name', order: 'asc' }, { parents: true }),
          masterResource<Option>('warehouses').list({ limit: 100, active: true }),
          // The picker list, open to the store, which has no sales permission.
          // Open job-work orders only: the customer's material comes in for those.
          api.get<{ data: Array<{ id: string; soNumber: string; customerId: string; isJobWork?: boolean }> }>(
            '/sales/orders/options?open=1'
          ),
        ])
        if (cancelled) return
        setCustomers(c.data)
        // Material only: an expense head (labour, repairs) is never stock.
        setItems(i.filter((it) => !isExpenseItem(it)))
        setWarehouses(w.data)
        // One store to choose from: chosen already.
        if (w.data.length === 1) setWarehouseId(w.data[0].id)
        setOrders(so.data.filter((o) => o.isJobWork))
      } catch {
        if (!cancelled) setError('Could not load customers, items and stores.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // The categories on their own: without them the lists come from the items alone, as before.
  useEffect(() => {
    api
      .get<{ data: Category[] }>('/masters/item-categories?limit=200')
      .then((r) => setCategories(r.data.filter((c) => c.isActive !== false)))
      .catch(() => setCategories([]))
  }, [])

  // The transporters on their own: without them the Transport box is empty, and the rest still works.
  useEffect(() => {
    masterResource<Option>('transporters')
      .list({ limit: 500, active: true })
      .then((r) => setTransporters(r.data))
      .catch(() => setTransporters([]))
  }, [])

  // The units on their own: without them the UOM box shows the item's unit only, and the rest still works.
  useEffect(() => {
    api
      .get<{ data: Uom[] }>('/masters/uoms?limit=200')
      .then((r) => setUnits(r.data.filter((u) => u.isActive !== false).sort((a, b) => a.symbol.localeCompare(b.symbol))))
      .catch(() => setUnits([]))
  }, [])

  useEffect(() => {
    if (!receiptId || loadingLists) return
    let cancelled = false
    void (async () => {
      try {
        const res = await api.get<{ data: Saved }>(`/inventory/customer-grn/${receiptId}`)
        if (cancelled) return
        const r = res.data
        setSaved(r)
        // The receipt's own customer and order (12 Dec 2026): the lists hold the first 200 customers
        // and the open job-work orders, so one past them, or an order since completed, showed blank
        // and the QC hand-over printed no customer. They join the lists from the receipt itself.
        const cust = r.customer
        if (cust) setCustomers((cs) => (cs.some((c) => c.id === cust.id) ? cs : [...cs, { id: cust.id, name: cust.name, code: cust.code ?? undefined }]))
        const so = r.so
        if (so) setOrders((os) => (os.some((o) => o.id === so.id) ? os : [...os, { id: so.id, soNumber: so.soNumber, customerId: r.customerId }]))
        setCustomerId(r.customerId)
        setSoId(r.soId ?? '')
        setWarehouseId(r.warehouseId)
        setReceiptDate(dayOf(r.receiptDate))
        setChallanNumber(r.challanNumber ?? '')
        setChallanDate(dayOf(r.challanDate))
        setGateEntryNumber(r.gateEntryNumber ?? '')
        setGateEntryDate(dayOf(r.gateEntryDate))
        setBillNumber(r.billNumber ?? '')
        setBillDate(dayOf(r.billDate))
        setVehicleNo(r.vehicleNo ?? '')
        setTransporter(r.transporter ?? '')
        setTransporterId(r.transporterId ?? '')
        setNotes(r.notes ?? '')
        // Lines of one item's colours are shown together, under that item,
        // where the first of them was; any other line stands on its own.
        const out: Entry[] = []
        const groupOf = new Map<string, Entry>()
        for (const l of r.lines) {
          const it = items.find((x) => x.id === l.itemId)
          const parent = it?.parentItemId ? items.find((x) => x.id === it.parentItemId) : undefined
          const line: Line = {
            key: newKey(),
            itemId: l.itemId,
            challanQty: String(Number(l.challanQty)),
            receivedQty: String(Number(l.receivedQty)),
            markings: l.markings ?? '',
            declaredUnitValue: l.declaredUnitValue == null ? '' : String(Number(l.declaredUnitValue)),
            batchNumber: l.batchNumber ?? '',
            // Its lot and packages, each with its key; a roll list's barcodes kept with their rolls.
            lot: lotFromSaved(l.packUomId, l.lot?.lotNumber, l.rolls ?? []),
          }
          if (parent) {
            const g = groupOf.get(parent.id)
            if (g) g.lines.push(line)
            else {
              const place = placeOf(parent)
              const e: Entry = { key: newKey(), categoryId: place.main, subCategoryId: place.sub, itemId: parent.id, group: true, lines: [line], ...OWN_UNIT }
              groupOf.set(parent.id, e)
              out.push(e)
            }
            continue
          }
          const place = it ? placeOf(it) : { main: '', sub: '' }
          out.push({ key: newKey(), categoryId: place.main, subCategoryId: place.sub, itemId: l.itemId, group: false, lines: [line], ...OWN_UNIT })
        }
        setEntries(out.length ? out : [emptyEntry()])
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not open the receipt.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [receiptId, loadingLists, items])

  const setEntry = (e: number, patch: Partial<Entry>) =>
    setEntries((prev) => prev.map((x, i) => (i === e ? { ...x, ...patch } : x)))
  const setLine = (e: number, j: number, patch: Partial<Line>) =>
    setEntries((prev) => prev.map((x, i) => (i === e ? { ...x, lines: x.lines.map((l, k) => (k === j ? { ...l, ...patch } : l)) } : x)))
  /** A copy of a line without its packages (a roll comes in once) or its lot, packed the same way. */
  const copyOf = (l: Line): Line => ({ ...l, key: newKey(), lot: { ...emptyLot(), packUomId: l.lot.packUomId } })
  /** A line's Lot Configuration changed. */
  const setLot = (e: number, j: number, patch: Partial<LotDraft>) =>
    setEntries((prev) => prev.map((x, i) => (i === e ? { ...x, lines: x.lines.map((l, k) => (k === j ? { ...l, lot: { ...l.lot, ...patch } } : l)) } : x)))
  /** A copy of an item's line, put just under it. */
  const copyEntry = (e: number) =>
    setEntries((prev) =>
      prev[e] ? [...prev.slice(0, e + 1), { ...prev[e], key: newKey(), lines: prev[e].lines.map(copyOf) }, ...prev.slice(e + 1)] : prev,
    )
  const removeEntry = (e: number) => setEntries((prev) => (prev.length === 1 ? [emptyEntry()] : prev.filter((_, x) => x !== e)))
  /*
   * A colour is on one row only. A receipt takes each item once (the server
   * refuses it twice, and QC's held stock and the roll stickers are counted
   * item by item), and a colour is its own item: a second lot of Navy goes on
   * the Navy row — its rolls listed there, its lot / marking saying "Lot 1, Lot 2".
   */
  /** A colour row taken off; the last one leaves an empty row to pick a colour on. */
  const removeRow = (e: number, j: number) =>
    setEntries((prev) =>
      prev.map((x, i) => (i === e ? { ...x, lines: x.lines.length === 1 && !x.group ? [emptyLine()] : x.lines.filter((_, k) => k !== j) } : x)),
    )

  /** Each parent's variants, in their values' order. */
  const variantsByParent = useMemo(() => {
    const m = new Map<string, ItemOption[]>()
    for (const it of items) if (it.parentItemId) m.set(it.parentItemId, [...(m.get(it.parentItemId) ?? []), it])
    for (const list of m.values()) list.sort(byValues)
    return m
  }, [items])
  const variantsOf = (parentId: string) => variantsByParent.get(parentId) ?? []

  /*
   * The UOM box: the item's own unit, from its master, which every quantity
   * on the line is in. Another unit picked there offers to make it the item's
   * own in the Item master — for an item set up in the wrong unit — while it
   * has never moved in stock, without closing the form. How it came packed is
   * Lot Configuration's (5 Dec 2026): no conversion is asked here.
   */
  /** The item a line counts: the plain item, or the parent of its colour rows. */
  const entryItem = (x: Entry) => items.find((it) => it.id === x.itemId)
  /** The item's own unit, from its master. */
  const ownUnit = (x: Entry) => entryItem(x)?.uom ?? null
  /** The items whose unit a line's would change: the item, and its colours with it. */
  const unitItemIds = (x: Entry) => (x.group ? [x.itemId, ...variantsOf(x.itemId).map((v) => v.id)] : [x.itemId])
  /** Colours in units of their own, unlike their item's: left in their own units, nothing to pick. */
  const mixedUnits = (x: Entry) => x.group && variantsOf(x.itemId).some((v) => v.uom && v.uom.id !== ownUnit(x)?.id)
  /** The unit a row is in: the row's own (a colour's), or its item's. */
  const rowUnit = (x: Entry, itemId: string) => items.find((it) => it.id === itemId)?.uom?.symbol ?? ownUnit(x)?.symbol ?? ''

  /** Whether the line's items have ever moved in stock, asked once per item: a unit with stock in it stays. */
  const checkMoves = (x: Entry) => {
    for (const id of unitItemIds(x)) {
      if (moves[id] !== undefined && moves[id] !== 'unknown') continue
      setMoves((prev) => ({ ...prev, [id]: 'checking' }))
      api
        .get<{ pagination: { total: number } }>(`/inventory/ledger?itemId=${encodeURIComponent(id)}&limit=1`)
        .then((r) => setMoves((prev) => ({ ...prev, [id]: r.pagination.total })))
        .catch(() => setMoves((prev) => ({ ...prev, [id]: 'unknown' })))
    }
  }
  /** The line's items' stock movements together: 'checking' while any is asked. */
  const movesOf = (x: Entry): number | 'checking' | 'unknown' => {
    const all = unitItemIds(x).map((id) => moves[id])
    if (all.some((m) => m === undefined || m === 'checking')) return 'checking'
    if (all.some((m) => m === 'unknown')) return 'unknown'
    return all.reduce<number>((s, m) => s + (m as number), 0)
  }

  /** A unit picked in the UOM box: the item's own, or another, for making it the item's own in the Item master. */
  const pickUnit = (e: number, uomId: string) => {
    const x = entries[e]
    if (!x) return
    setEntry(e, { pendingUnit: !uomId || uomId === ownUnit(x)?.id ? '' : uomId })
    if (uomId && uomId !== ownUnit(x)?.id) checkMoves(x)
  }

  /**
   * The unit picked made the item's own, in the Item master (its colours with
   * it), as Masters → Items would save it. Only while it has never moved in
   * stock — asked again just before — since stock already counted in the old
   * unit would otherwise be read in the new one.
   */
  const changeItemUnit = async (e: number) => {
    const x = entries[e]
    const item = x && entryItem(x)
    const to = x && units.find((u) => u.id === x.pendingUnit)
    if (!x || !item || !to) return
    const ids = unitItemIds(x)
    setChangingUnit(e)
    setError(null)
    setNotice(null)
    let done = 0
    try {
      const counts = await Promise.all(
        ids.map((id) => api.get<{ pagination: { total: number } }>(`/inventory/ledger?itemId=${encodeURIComponent(id)}&limit=1`).then((r) => r.pagination.total)),
      )
      setMoves((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id, k) => [id, counts[k]])) }))
      if (counts.some((n) => n > 0)) return
      for (const id of ids) {
        // Its type sent as it is: a save without one works the type out again
        // from the category, which could turn a finished good into a raw material.
        const type = items.find((it) => it.id === id)?.type
        await api.patch(`/masters/items/${id}`, { uomId: to.id, ...(type ? { type } : {}) })
        done++
      }
      setItems((prev) => prev.map((it) => (ids.includes(it.id) ? { ...it, uom: { id: to.id, symbol: to.symbol, name: to.name } } : it)))
      // Its own unit now: what is typed is read in it.
      setEntries((prev) => prev.map((y) => (y.key === x.key ? { ...y, ...OWN_UNIT } : y)))
      const colours = ids.length - 1
      setNotice(`Saved in the Item master: ${item.code ? `${item.code} · ` : ''}${item.name}${colours ? ` and its ${colours} ${colours === 1 ? 'colour' : 'colours'}` : ''} now counted in ${to.symbol}.`)
    } catch (err) {
      const msg = apiErrorMessage(err, "Could not change the item's unit.")
      setError(done ? `${msg} ${done} of ${ids.length} were changed already — check the item in Masters → Items.` : msg)
    } finally {
      setChangingUnit(null)
    }
  }

  /*
   * What a line usually comes packed in, offered in Lot Configuration until
   * one is picked: the item's "Sticker package", its parent's for a colour,
   * else its sub-category's then category's "Usual package" — matched to a
   * unit of Units of Measure by name. None when nothing matches: never guessed.
   */
  const usualPackId = (itemId: string) => {
    const it = items.find((x) => x.id === itemId)
    const parent = it?.parentItemId ? items.find((x) => x.id === it.parentItemId) : undefined
    const cat = (it ?? parent)?.category
    const sub = cat ? (categories.find((c) => c.id === cat.id) ?? cat) : undefined
    const main = sub?.parentId ? (categories.find((c) => c.id === sub.parentId) ?? sub.parent ?? undefined) : undefined
    for (const p of [it, parent, sub, main]) {
      const name = (p?.packUnit || (p?.packType && p.packType !== 'OTHER' ? p.packType : '') || '').trim().toLowerCase()
      if (!name) continue
      const u = units.find((x) => x.name.toLowerCase() === name || x.symbol.toLowerCase() === name)
      if (u) return u.id
    }
    return ''
  }
  /** What a line is packed in: as picked, or its usual package. */
  const packOf = (l: Line, itemId: string) => l.lot.packUomId || usualPackId(itemId)

  /*
   * Rate on challan once per item (8 Dec 2026, the owner: "user will add the
   * rate once for that item"): typed on the item's row, it goes on every colour
   * row; a colour row added later takes it on save. Saved per line as before.
   */
  const itemRate = (x: Entry) => (x.group ? (x.lines.find((l) => num(l.declaredUnitValue) > 0)?.declaredUnitValue ?? '') : (x.lines[0]?.declaredUnitValue ?? ''))
  const setItemRate = (e: number, v: string) =>
    setEntries((prev) => prev.map((x, i) => (i === e ? { ...x, lines: x.lines.map((l) => ({ ...l, declaredUnitValue: v })) } : x)))

  /**
   * The item picked on a line. A parent turns it into a group with a row for
   * each of its colours, every row empty; a plain item keeps one line, and
   * the typed figures with it.
   */
  const pickItem = (e: number, itemId: string, place?: { main: string; sub: string } | null, variants?: ItemOption[]) =>
    setEntries((prev) =>
      prev.map((x, i) => {
        if (i !== e) return x
        const at = place ? { categoryId: place.main, subCategoryId: place.sub } : {}
        // Another item starts in its own unit.
        const unit = itemId === x.itemId ? {} : OWN_UNIT
        const kept = x.lines.find(typedOn) ?? x.lines[0] ?? emptyLine()
        // An item just added brings its own list: this one may not have it yet.
        const vs = variants ?? (itemId ? variantsOf(itemId) : [])
        if (vs.length) {
          /*
           * No colour rows yet (10 Dec 2026, the owner: "all colours get selected
           * by default"): the colours that came are ticked in the item's Colours
           * box, a row each. Nothing typed is moved onto a colour.
           */
          return { ...x, ...at, ...unit, itemId, group: true, lines: [] }
        }
        // Its packages stay; a lot and keys given to another item do not come with them.
        return { ...x, ...at, ...unit, itemId, group: false, lines: [{ ...kept, itemId, lot: kept.itemId === itemId ? kept.lot : unkeyed(kept.lot) }] }
      }),
    )

  const theirOrders = orders.filter((o) => o.customerId === customerId)
  /** Every line to save, with its number on the screen: 3 for an item, 3.2 for its second colour row. */
  const numbered = entries.flatMap((x, e) =>
    x.lines.map((l, j) => {
      const itemId = x.group ? l.itemId : x.itemId
      const v = x.group ? items.find((it) => it.id === l.itemId) : undefined
      return { e, j, line: l, itemId, no: x.group ? `${e + 1}.${j + 1}` : String(e + 1), what: v ? ` (${variantLabel(v)})` : '' }
    }),
  )
  const filled = numbered.filter((n) => n.itemId && num(n.line.receivedQty) > 0)

  /*
   * The lots and keys saving will give, shown before it (owner, 2 Jan 2027):
   * only the lines that are saved, in their order. Saving keeps a material's
   * lot by its item, so a line taken off and added again shows its old lot.
   */
  const keptLots = new Map((saved?.lines ?? []).flatMap((l) => (l.lot ? [[l.itemId, l.lot] as const] : [])))
  const lotView = lotsPreview(
    filled.map(({ line: l, itemId }) => {
      const kept = keptLots.get(itemId)
      return {
        key: l.key,
        lotNumber: l.lot.lotNumber || kept?.lotNumber || '',
        nextRollNo: kept?.nextRollNo,
        rolls: l.lot.rolls.map((r) => ({ rollNo: r.rollNo, rollKey: r.rollKey })),
      }
    }),
    { lotNo: saved?.lotNo ?? null, lotSeq: saved?.lotSeq ?? 0 },
    nextLot,
  )
  /** A line's lot is its own once a save gave it; until then it is what saving would give. */
  const lotGiven = (l: Line, itemId: string) => Boolean(l.lot.lotNumber || keptLots.has(itemId))

  /**
   * The receipt's totals, one per unit — never metres and pieces added
   * together: what their challans say and what was received, over every line
   * with an item and a figure.
   */
  const totalsByUnit = () => {
    const byUnit = new Map<string, { challan: number; received: number }>()
    for (const n of numbered) {
      if (!n.itemId || !(num(n.line.challanQty) > 0 || num(n.line.receivedQty) > 0)) continue
      // In the unit typed: their challan's when one is picked.
      const unit = rowUnit(entries[n.e], n.itemId)
      const t = byUnit.get(unit) ?? { challan: 0, received: 0 }
      byUnit.set(unit, { challan: t.challan + num(n.line.challanQty), received: t.received + num(n.line.receivedQty) })
    }
    return [...byUnit].map(([unit, t]) => ({ unit, ...t }))
  }

  /** What is being handed over, shown on the QC question: what was received, a total per unit. */
  const handOverSummary = () => ({
    customer: customers.find((c) => c.id === customerId)?.name ?? '',
    challan: challanNumber.trim(),
    store: warehouses.find((w) => w.id === warehouseId)?.name ?? '',
    lines: filled.length,
    received: totalsByUnit()
      .filter((t) => t.received > 0)
      .map((t) => `${fmt(t.received)}${t.unit ? ` ${t.unit}` : ''}`),
    // Each line going, for the window's items table (29 Dec 2026): its item, its packages and its quantities.
    items: filled.map((n) => {
      const it = items.find((x) => x.id === n.itemId)
      const pack = units.find((u) => u.id === packOf(n.line, n.itemId))
      return {
        no: n.no,
        name: `${it?.name ?? 'Item'}${n.what}`,
        code: it?.code ?? '',
        packages: n.line.lot.rolls.filter((r) => num(r.meters) > 0).length,
        packUnit: pack?.symbol || pack?.name || '',
        challan: num(n.line.challanQty),
        received: num(n.line.receivedQty),
        unit: rowUnit(entries[n.e], n.itemId),
      }
    }),
  })

  /*
   * Main categories and sub-categories from Masters → Item Categories (4 Dec
   * 2026), so one with no items yet — or one just added from here — is
   * offered, with any an item already has (one since switched off) as well.
   * Expense heads are not material, so their category is not offered.
   */
  const mainCategories = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of categories) if (!c.parentId && c.itemGroup !== 'EXPENSES') m.set(c.id, c.name)
    for (const it of items) {
      const c = it.category
      if (!c) continue
      const main = c.parent ?? (c.parentId ? null : c)
      if (main) m.set(main.id, main.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [items, categories])

  /** Sub-categories under a main category: the master's, and any an item is filed under. */
  const subCategoriesOf = (mainId: string) => {
    const m = new Map<string, string>()
    for (const c of categories) if (c.parentId === mainId) m.set(c.id, c.name)
    for (const it of items) {
      const c = it.category
      if (c && (c.parent?.id ?? c.parentId) === mainId) m.set(c.id, c.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }

  /** An item just added from here: the items are fetched again (with any colours it was given), and it is picked on its line. */
  const itemAdded = async (e: number, id: string) => {
    try {
      const fresh = (await everyItem<ItemOption>({ active: true, sort: 'name', order: 'asc' }, { parents: true })).filter((it) => !isExpenseItem(it))
      setItems(fresh)
      const it = fresh.find((x) => x.id === id)
      if (it) pickItem(e, id, placeOf(it), fresh.filter((v) => v.parentItemId === id).sort(byValues))
    } catch {
      setError('The item was saved in Masters → Items, but the list could not be fetched again. Close and open the form to pick it.')
    }
  }

  /**
   * Items matching the line's category and sub-category, where chosen: plain
   * items and parents, not each variant — a parent's colours are its rows.
   * (A variant already on the line stays offered, should its parent be off.)
   * Category and sub-category came back on 4 Dec 2026 at the owner's request.
   */
  const itemsFor = (x: Entry) =>
    items.filter((it) => {
      if (it.parentItemId && it.id !== x.itemId) return false
      const p = placeOf(it)
      return (!x.categoryId || p.main === x.categoryId) && (!x.subCategoryId || p.sub === x.subCategoryId)
    })

  /**
   * What stops the receipt being saved, said with the screen's own line
   * numbers — or null when it can go. `forHandOver`: handing it over for QC,
   * when Lot Configuration has to be complete and add up; a draft may be
   * saved with it half done.
   */
  const problem = (forHandOver: boolean): string | null => {
    if (!customerId) return 'Whose material is this?'
    // Their challan's number and date are required (4 Dec 2026, at the owner's word).
    if (!challanNumber.trim()) return 'Enter the customer challan no.'
    if (!challanDate) return 'Enter the challan date.'
    if (!warehouseId) return 'Which location did it go into?'
    // A colour row with a quantity but no colour picked: which one is asked, never guessed.
    const noColour = numbered.find((n) => entries[n.e].group && !n.itemId && num(n.line.receivedQty) > 0)
    if (noColour) return `Line ${noColour.no}: pick which colour or size it is.`
    // Each item (each colour) once on a receipt, as the server keeps it.
    const twice = filled.find((n, k) => filled.findIndex((m) => m.itemId === n.itemId) !== k)
    if (twice) {
      const first = filled.find((m) => m.itemId === twice.itemId)!
      return `Line ${twice.no}${twice.what}: that is already on line ${first.no}. A receipt takes each item${twice.what ? ' and colour' : ''} once — put the whole quantity on one line, or a second lot on another receipt.`
    }
    if (filled.length === 0) return 'Enter what arrived on at least one line.'
    // Their challan's figure is what any shortage is measured against, so it
    // is asked for rather than copied from what was measured.
    const noChallan = filled.find((n) => !(num(n.line.challanQty) > 0))
    if (noChallan) return `Line ${noChallan.no}${noChallan.what}: enter the quantity on their challan, so a shortage shows.`
    // Lot Configuration: what it came packed in and what each package holds,
    // adding up to what was received, before it goes to QC.
    for (const { e, line: l, itemId, no, what } of filled) {
      const wrong = lotProblem(l.lot, units.find((u) => u.id === packOf(l, itemId)), num(l.receivedQty), rowUnit(entries[e], itemId), forHandOver)
      if (wrong) return `Line ${no}${what}: ${wrong}. See Lot Configuration.`
    }
    return null
  }

  // What is wrong is shown at the top of the page: brought into view, as the
  // button pressed may be a long way down it.
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [error])

  /** The main button: checked as any save is, then QC now or later is asked before anything is handed over. */
  const handOver = () => {
    setError(null)
    const wrong = problem(true)
    if (wrong) return setError(wrong)
    setAsking(true)
  }

  /** The receipt as the server is sent it: by the preview, and by the save. */
  const bodyOf = (action: 'DRAFT' | 'SUBMIT') => ({
    customerId,
    soId: soId || null,
    warehouseId,
    receiptDate: receiptDate || undefined,
    challanNumber: challanNumber || null,
    challanDate: challanDate || null,
    gateEntryNumber: gateEntryNumber || null,
    gateEntryDate: gateEntryDate || null,
    billNumber: billNumber || null,
    billDate: billDate || null,
    vehicleNo: vehicleNo || null,
    transporter: transporter || null,
    // Picked from the master: the server saves its name as the transporter too.
    transporterId: transporterId || null,
    notes: notes || null,
    // Each colour row is its own line, on its variant — never on the parent.
    lines: filled.map(({ e, line: l, itemId }) => ({
      itemId,
      challanQty: num(l.challanQty),
      receivedQty: num(l.receivedQty),
      // "Lot / marking" on the screen.
      markings: l.markings.trim() || null,
      // Empty when their challan gives no value — never sent as zero.
      declaredUnitValue: num(l.declaredUnitValue) > 0 ? num(l.declaredUnitValue) : num(itemRate(entries[e])) > 0 ? num(itemRate(entries[e])) : null,
      batchNumber: l.batchNumber || null,
      // Lot Configuration: what it came packed in, and each package with what it holds (a draft's may be blank).
      packUomId: packOf(l, itemId) || null,
      rolls: packsOf(l.lot).map((r) => ({
        barcode: r.barcode.trim() || null,
        meters: num(r.meters) > 0 ? num(r.meters) : null,
        designNo: r.designNo.trim() || null,
        lotNo: r.lotNo.trim() || null,
        // The number it was given, so it keeps its key; the key itself is the server's.
        rollNo: r.rollNo,
      })),
    })),
    action,
  })

  /**
   * Save draft, Hand over for QC, Save — waiting for QC: the form's checks (and
   * for a hand-over, QC now or later, asked first), then the receipt as it will
   * print (16 Dec 2026). The server runs this very save and rolls it back to
   * draw it — nothing is kept — so what it would refuse is said here, before
   * any preview. Confirm & Save there sends exactly what was previewed.
   */
  const attempt = async (action: 'DRAFT' | 'SUBMIT', qc?: 'now' | 'later') => {
    if (saving || previewing) return
    setError(null)
    const wrong = problem(action === 'SUBMIT')
    if (wrong) {
      setAsking(false)
      return setError(wrong)
    }
    setPreviewing(action)
    if (qc) setHanding(qc)
    try {
      const body = bodyOf(action)
      const res = await api.post<{ data: CustomerGrnPrint }>('/inventory/customer-grn/preview', { ...body, ...(saved ? { id: saved.id } : {}) })
      setAsking(false)
      preview.open({ action, qc, sheet: res.data, body })
    } catch (err) {
      setAsking(false)
      setError(apiErrorMessage(err, 'Could not prepare the preview.'))
    } finally {
      setPreviewing(null)
      setHanding(null)
    }
  }

  /** `qc`: handing over, and whether QC is to open straight after ("now"); `previewed`, exactly what the preview showed. */
  const save = async (action: 'DRAFT' | 'SUBMIT', qc?: 'now' | 'later', previewed?: ReturnType<typeof bodyOf>) => {
    setError(null)
    const wrong = previewed ? null : problem(action === 'SUBMIT')
    if (wrong) {
      setAsking(false)
      return setError(wrong)
    }

    setSaving(action)
    if (qc) setHanding(qc)
    try {
      const body = previewed ?? bodyOf(action)
      const res = saved
        ? await api.patch<{ message?: string; data: { id: string; grnNumber: string; status: string } }>(`/inventory/customer-grn/${saved.id}`, body)
        : await api.post<{ message?: string; data: { id: string; grnNumber: string; status: string } }>('/inventory/customer-grn', body)
      // Stickers are made only when it is approved into stock, after QC.
      // QC now: the page opens the QC check for it, once this window is shut.
      onSaved(
        res.message ?? `${res.data.grnNumber} saved.`,
        undefined,
        qc === 'now' && canQcNow && res.data.status === 'SUBMITTED' ? { qcFor: res.data.id } : undefined,
      )
    } catch (err) {
      setAsking(false)
      setError(apiErrorMessage(err, 'Could not save. Try again.'))
    } finally {
      setSaving(null)
      setHanding(null)
    }
  }

  /*
   * The same frame as the master and purchase forms: a header with the icon
   * tile and the save button, titled sections, a footer always in reach.
   *
   * Portalled to <body>. Drawn inside the page it sat in whatever box the page
   * transition had made, so `fixed` measured from that box and a strip of the
   * page showed above the dimmed cover.
   */
  const spin = (a: 'DRAFT' | 'SUBMIT', icon: ReactNode) => (saving === a || previewing === a ? <Loader2 size={15} className="animate-spin" /> : icon)
  /*
   * The main button hands it to QC; it goes into stock after QC and approval.
   * Handing over asks QC now or later first; one already waiting for QC is
   * only saved again, with nothing to ask.
   */
  const waiting = saved?.status === 'SUBMITTED'
  const primaryAction = () => (waiting ? void attempt('SUBMIT') : handOver())
  const saveButton = (
    <button type="submit" form="customer-material-form" className="btn-primary" disabled={!!saving || !!previewing}>
      {spin('SUBMIT', <Send size={15} />)}
      {waiting ? 'Save — waiting for QC' : 'Hand over for QC'}
    </button>
  )
  const draftButton = (
    <button
      type="button"
      className="btn-secondary"
      onClick={() => void attempt('DRAFT')}
      disabled={!!saving || !!previewing}
      data-hotkey="save"
      aria-keyshortcuts="Control+S Meta+S"
      title="Save draft (Ctrl+S)"
    >
      {spin('DRAFT', <Save size={15} />)} Save draft
    </button>
  )

  return createPortal(
    // The whole width beside the sidebar (4 Dec 2026): a narrow window pushed
    // the fields onto more rows and made the store scroll.
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-1.5 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-2">
      <form
        ref={dialogRef}
        id="customer-material-form"
        onSubmit={(e) => {
          e.preventDefault()
          primaryAction()
        }}
        noValidate
        className="glass-card po-form purchase-sheet flex max-h-full w-full flex-col self-center overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="customer-material-title"
      >
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <PackageOpen size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="customer-material-title" className="text-foreground truncate text-xl font-semibold tracking-tight">
                {saved ? saved.grnNumber : 'New Job Work In'}
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {saved
                  ? `${saved.statusLabel ?? saved.status}${saved.submittedBy ? ` · handed over by ${saved.submittedBy.name}` : ''} · on hold, not in stock, until QC and approval`
                  : 'Receiving: what came. QC checks it next, then an approver puts it into stock'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto px-2.5 py-2.5">
          {error && (
            <div ref={errorRef} className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          {/*
           * Receipt Details (owner, 2 Jan 2027: "structured like our PO form"): the PO's one card of four
           * columns, the party and the numbers first, then their paperwork, then where it came in. The
           * receipt's number and lot are shown as the PO shows its PO No: read only, given on save.
           */}
          <Section icon={FileText} title="Receipt Details">
            <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-[1.35fr_1fr_1fr_1fr]" data-receipt-details>
              <label className="block min-w-0">
                <span className="form-label">
                  Customer <span className="text-red-400">*</span>
                </span>
                <IconBox icon={User}>
                  <SmartSelect
                    className="form-input pl-9"
                    value={customerId}
                    onChange={(e) => {
                      setCustomerId(e.target.value)
                      setSoId('')
                    }}
                    disabled={loadingLists}
                  >
                    <option value="">Choose…</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </SmartSelect>
                </IconBox>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Against order</span>
                <IconBox icon={ClipboardList}>
                  <SmartSelect
                    className="form-input pl-9"
                    value={soId}
                    onChange={(e) => setSoId(e.target.value)}
                    disabled={!customerId}
                  >
                    <option value="">Not against an order</option>
                    {theirOrders.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.soNumber}
                      </option>
                    ))}
                  </SmartSelect>
                </IconBox>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Receipt No</span>
                <input
                  className="form-input font-mono"
                  value={saved ? saved.grnNumber : (nextGrn ?? '')}
                  readOnly
                  placeholder="Allocated on save"
                  title="The receipt's number comes from Settings → Company when it is saved, so two people saving at once never get the same one."
                />
                {!saved && <span className="text-muted-foreground mt-1 block text-xs">Allocated when you save.</span>}
              </label>
              <label className="block min-w-0">
                <span className="form-label">Lot No</span>
                <input className="form-input font-mono" value={saved?.lotNo ?? lotView.receiptLot ?? ''} readOnly placeholder="Allocated on save" title={LOT_HELP} />
                {!saved?.lotNo && <span className="text-muted-foreground mt-1 block text-xs">Allocated when you save.</span>}
              </label>

              <label className="block min-w-0">
                <span className="form-label">
                  Customer challan no. <span className="text-red-400">*</span>
                </span>
                <IconBox icon={FileText}>
                  <input
                    className="form-input pl-9 placeholder:text-muted-foreground/60"
                    value={challanNumber}
                    onChange={(e) => setChallanNumber(e.target.value)}
                    placeholder="As on their paperwork"
                    aria-required="true"
                  />
                </IconBox>
              </label>
              <label className="block min-w-0">
                <span className="form-label">
                  Challan date <span className="text-red-400">*</span>
                </span>
                <input
                  type="date"
                  className="form-input"
                  value={challanDate}
                  onChange={(e) => setChallanDate(e.target.value)}
                  aria-required="true"
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Customer bill no.</span>
                <IconBox icon={Receipt}>
                  <input
                    className="form-input pl-9 placeholder:text-muted-foreground/60"
                    value={billNumber}
                    onChange={(e) => setBillNumber(e.target.value)}
                    placeholder="If a bill came with it"
                  />
                </IconBox>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Bill date</span>
                <input type="date" className="form-input" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
              </label>

              <label className="block min-w-0">
                <span className="form-label">
                  Location <span className="text-red-400">*</span>
                </span>
                {/* Masters → Warehouses & Stores; one not on it is added there from here, and picked. */}
                <IconBox icon={MapPin}>
                  <SmartSelect
                    className="form-input pl-9"
                    value={warehouseId}
                    onChange={(e) => setWarehouseId(e.target.value)}
                    disabled={loadingLists}
                    onCreate={can('masters', 'create') ? (typed) => setNewStore(typed) : undefined}
                    createNoun="location"
                  >
                    <option value="">Choose…</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </SmartSelect>
                </IconBox>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Received on</span>
                <input type="date" className="form-input" value={receiptDate} onChange={(e) => setReceiptDate(e.target.value)} />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Gate entry (G.E.) no.</span>
                <IconBox icon={DoorOpen}>
                  <input
                    className="form-input pl-9 placeholder:text-muted-foreground/60"
                    value={gateEntryNumber}
                    onChange={(e) => setGateEntryNumber(e.target.value)}
                    placeholder="From the gate register"
                  />
                </IconBox>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Gate entry (G.E.) date</span>
                <input type="date" className="form-input" value={gateEntryDate} onChange={(e) => setGateEntryDate(e.target.value)} />
              </label>

              <label className="block min-w-0">
                <span className="form-label">Vehicle number</span>
                <IconBox icon={Car}>
                  <input
                    className="form-input pl-9 placeholder:text-muted-foreground/60"
                    value={vehicleNo}
                    onChange={(e) => setVehicleNo(e.target.value)}
                    placeholder="e.g. MH04AB1234"
                  />
                </IconBox>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Transport</span>
                {/* Masters → Transporters; one not on it is added there from here, and picked. */}
                <IconBox icon={Truck}>
                  <SmartSelect
                    className="form-input pl-9"
                    value={transporterId}
                    onChange={(e) => {
                      const id = e.target.value
                      setTransporterId(id)
                      setTransporter(id ? (transporters.find((t) => t.id === id)?.name ?? transporter) : '')
                    }}
                    disabled={loadingLists}
                    onCreate={can('masters', 'create') ? (typed) => setNewTransporter(typed) : undefined}
                    createNoun="transporter"
                  >
                    {/* An old receipt's typed name stays the choice until one is picked from the master. */}
                    <option value="" data-sub={!transporterId && transporter ? 'As typed on this receipt' : undefined}>
                      {!transporterId && transporter ? transporter : 'Choose…'}
                    </option>
                    {/* The one on the receipt, even when switched off in the master since. */}
                    {transporterId && !transporters.some((t) => t.id === transporterId) && <option value={transporterId}>{transporter || 'Transporter'}</option>}
                    {transporters.map((t) => (
                      <option key={t.id} value={t.id} data-sub={t.code || undefined}>
                        {t.name}
                      </option>
                    ))}
                  </SmartSelect>
                </IconBox>
              </label>
              <label className="block min-w-0 lg:col-span-2">
                <span className="form-label">Notes</span>
                <IconBox icon={MessageSquare}>
                  <input
                    className="form-input pl-9 placeholder:text-muted-foreground/60"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Anything the store should know"
                  />
                </IconBox>
              </label>
            </div>
          </Section>

          {/* Add item is under the last item (owner, 2 Jan 2027), not up here: no scrolling back up for it. */}
          <Section icon={Boxes} title="Item Details">
            {/* What the rate column means, for the boxes under it to point at. */}
            <span id="cgrn-rate-help" className="sr-only">
              {RATE_HELP}
            </span>
            {/*
             * Fixed column widths (a colgroup under table-fixed), so a long item
             * name or a wide number never pushes the columns about. Every
             * figure column and its heading sit right; the headings are set
             * right inline, which no table rule can override.
             */}
            <div className="border-border bg-card overflow-x-auto rounded-lg border" data-item-table>
              <table className="line-table sheet-table w-full min-w-[1360px] table-fixed text-sm [&>tbody>tr>td]:px-2 [&>tbody>tr>td]:py-2 [&>thead>tr>th]:px-2 [&_tr>*:first-child]:pl-4 [&_tr>*:last-child]:pr-4">
                <colgroup>
                  <col style={{ width: 48 }} />
                  <col />
                  <col style={{ width: 168 }} />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 88 }} />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 168 }} />
                  <col style={{ width: 152 }} />
                  <col style={{ width: 72 }} />
                </colgroup>
                <thead>
                  <tr className="uppercase">
                    <th>#</th>
                    <th>Item</th>
                    <th title={LOT_HELP}>
                      <span className="inline-flex cursor-help items-center gap-1">
                        Lot No.
                        <Info size={12} aria-hidden className="shrink-0 opacity-60" />
                      </span>
                    </th>
                    <th style={RIGHT}>Challan qty</th>
                    <th style={RIGHT}>Received qty</th>
                    <th title="The item's own unit, from the Item master: every quantity on the line is in it">UOM</th>
                    <th style={RIGHT} title="What was received against their challan">
                      Short / excess
                    </th>
                    <th title="How many rolls, boxes or packets came, and what they are: a box opens under the line for each one's quantity">
                      Packages
                    </th>
                    <th style={RIGHT} title={RATE_HELP}>
                      <span className="inline-flex cursor-help items-center gap-1">
                        Rate on challan
                        <Info size={12} aria-hidden className="shrink-0 opacity-60" />
                      </span>
                    </th>
                    <th>
                      <span className="sr-only">Copy and remove</span>
                    </th>
                  </tr>
                </thead>
                {/* Moves like a spreadsheet (owner, 2 Jan 2027): ↑ ↓ down a column, ← → along a line (KeyboardLayer). */}
                <tbody data-grid data-grid-arrows>
                  {entries.map((x, e) => {
                    const n = e + 1
                    const item = items.find((it) => it.id === x.itemId)
                    const choices = itemsFor(x)
                    const vs = x.group ? variantsOf(x.itemId) : []
                    // What a row picks: "colour", "size", or "colour / size" when the variants have both.
                    const hasColour = vs.some((v) => v.color)
                    const hasSize = vs.some((v) => v.size)
                    const rowWord = hasColour && hasSize ? 'colour / size' : hasSize ? 'size' : 'colour'

                    const subs = x.categoryId ? subCategoriesOf(x.categoryId) : []
                    const picker = (
                      /*
                       * Category and sub-category narrow the item list, as on the old form
                       * (back on 4 Dec 2026); the item box still searches by code, name or
                       * category, its list grouped under each category. The three sit side
                       * by side, one row a line, and wrap the item box under them only
                       * when the window is too narrow.
                       */
                      <td>
                        <div className="flex flex-wrap gap-1.5">
                          <SmartSelect
                            className="form-input h-9 w-36 text-[13px]"
                            value={x.categoryId}
                            onChange={(ev) => {
                              const categoryId = ev.target.value
                              const keep = item && (!categoryId || placeOf(item).main === categoryId)
                              setEntry(e, { categoryId, subCategoryId: '' })
                              if (!keep) pickItem(e, '')
                            }}
                            disabled={loadingLists}
                            aria-label={`Category on line ${n}`}
                          >
                            <option value="">All categories</option>
                            {mainCategories.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </SmartSelect>
                          <SmartSelect
                            className="form-input h-9 w-36 text-[13px]"
                            value={x.subCategoryId}
                            onChange={(ev) => {
                              const subCategoryId = ev.target.value
                              const keep = item && (!subCategoryId || placeOf(item).sub === subCategoryId)
                              setEntry(e, { subCategoryId })
                              if (!keep) pickItem(e, '')
                            }}
                            // Open once a category is picked, even with none under it yet: one can be added.
                            disabled={!x.categoryId || (subs.length === 0 && !mayAddMasters)}
                            aria-label={`Sub-category on line ${n}`}
                            onCreate={mayAddMasters && x.categoryId ? (typed) => setNewSub({ name: typed, entry: e }) : undefined}
                            createNoun="sub-category"
                          >
                            <option value="">
                              {!x.categoryId ? 'Sub-category' : subs.length ? 'All sub-categories' : 'No sub-categories'}
                            </option>
                            {subs.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </SmartSelect>
                          <SmartSelect
                            className="form-input h-9 min-w-[14rem] flex-1"
                            value={x.itemId}
                            onChange={(ev) => {
                              const picked = items.find((it) => it.id === ev.target.value)
                              // Picking an item fills in its category and sub-category.
                              pickItem(e, ev.target.value, picked ? placeOf(picked) : null)
                            }}
                            disabled={loadingLists}
                            aria-label={`Item on line ${n}`}
                            onCreate={mayAddMasters ? (typed) => setNewItem({ name: typed, entry: e }) : undefined}
                            createNoun="item"
                          >
                            <option value="">Choose an item… ({choices.length})</option>
                            {groupByCategory(choices).map(([path, its]) => (
                              <optgroup key={path} label={path}>
                                {its.map((it) => {
                                  const vs = variantsOf(it.id)
                                  return (
                                    <option key={it.id} value={it.id} data-sub={vs.length ? `${comesIn(vs)} — a row each` : itemShade(it) || undefined}>
                                      {it.code ? `${it.code} · ` : ''}
                                      {it.name}
                                      {vs.length ? ` · ${comesIn(vs)}` : ''}
                                    </option>
                                  )
                                })}
                              </optgroup>
                            ))}
                          </SmartSelect>
                        </div>
                      </td>
                    )

                    /** A line's number, level with its boxes. */
                    const numberCell = (no: string) => (
                      <td>
                        <div className="text-muted-foreground flex h-9 items-center text-xs tabular-nums">{no}</div>
                      </td>
                    )

                    /** A line's lot: its own once a save gave it, else (grey) what saving will give; none until it has a received quantity. */
                    const lotCell = (l: Line, itemId: string) => {
                      const lot = lotView.lotOf[l.key]
                      const given = lotGiven(l, itemId)
                      return (
                        <td>
                          <div className="flex h-9 min-w-0 items-center" data-lot-cell={lot ?? ''}>
                            {lot ? (
                              <span className={`truncate font-mono text-xs ${given ? 'text-foreground' : 'text-muted-foreground'}`} title={given ? `Lot ${lot}` : `Lot ${lot}: given on save`}>
                                {lot}
                              </span>
                            ) : (
                              <span className="text-muted-foreground text-xs" title="A lot is given once its received quantity is typed">
                                —
                              </span>
                            )}
                          </div>
                        </td>
                      )
                    }

                    /**
                     * The last cell of a row: a copy (a plain item only — a
                     * colour is on one row only) and remove. Each in its own
                     * place, so the remove buttons stand in one column down
                     * the table.
                     */
                    const actions = (no: string, onRemove: () => void, opts: { onCopy?: () => void } = {}) => {
                      const slot = <span className="inline-block w-7" aria-hidden />
                      return (
                        <td>
                          <div className="flex h-9 items-center justify-end gap-0.5">
                            {opts.onCopy ? (
                              <button
                                type="button"
                                className="btn-ghost text-muted-foreground hover:text-primary p-1.5"
                                onClick={opts.onCopy}
                                aria-label={`Copy row ${no}`}
                                title="Copy this line (Alt+C)"
                                aria-keyshortcuts="Alt+C"
                                data-grid-copy
                              >
                                <Copy size={15} />
                              </button>
                            ) : (
                              slot
                            )}
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5 hover:text-red-400"
                              onClick={onRemove}
                              aria-label={`Remove line ${no}`}
                              title="Remove (Alt+Delete)"
                              aria-keyshortcuts="Alt+Delete"
                              data-grid-remove
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </td>
                      )
                    }

                    /** A colour row's unit: its item's, picked on the item's row above. */
                    const uomCell = (uom: string) => (
                      <td>
                        <div className="text-muted-foreground flex h-9 items-center px-2 text-xs" title="Its own unit, from the Item master">
                          {uom || '—'}
                        </div>
                      </td>
                    )

                    const own = ownUnit(x)
                    const mixed = mixedUnits(x)
                    /**
                     * The UOM box on the item's row: the item's own unit, which
                     * every quantity on it is in. Another unit picked offers to
                     * make it the item's own in the Item master (unitStrip).
                     */
                    const unitPicker = (
                      <td>
                        <SmartSelect
                          className="form-input h-9 px-2 text-[13px]"
                          value={x.pendingUnit || own?.id || ''}
                          onChange={(ev) => pickUnit(e, ev.target.value)}
                          disabled={loadingLists || !item || !own || mixed || !mayEditItems}
                          title={
                            !item
                              ? 'Pick the item first'
                              : mixed
                                ? 'Its colours are counted in units of their own'
                                : `${item.code || item.name} is counted in ${own?.symbol ?? '—'} in the Item master${mayEditItems ? '; pick another to change that, while it has no stock' : ''}`
                          }
                          aria-label={`UOM on line ${n}`}
                          onCreate={can('masters', 'create') && mayEditItems && item && !mixed ? (typed) => setNewUnit({ name: typed, entry: e }) : undefined}
                          createNoun="unit"
                        >
                          {!own && <option value="">—</option>}
                          {/* The item's own unit, even when it is switched off in the master. */}
                          {own && !units.some((u) => u.id === own.id) && <option value={own.id}>{own.symbol}</option>}
                          {units.map((u) => (
                            <option key={u.id} value={u.id} data-sub={u.id === own?.id ? `${u.name} · the item's own` : u.name}>
                              {u.symbol}
                            </option>
                          ))}
                        </SmartSelect>
                      </td>
                    )

                    /**
                     * Under an item when another unit is picked in its UOM box:
                     * make it the item's own in the Item master, or keep the
                     * one it has. Never while it has stock in its unit.
                     */
                    const unitStrip = () => {
                      const to = units.find((u) => u.id === x.pendingUnit)
                      if (!x.pendingUnit || !item || !own || !to) return null
                      const m = movesOf(x)
                      const what = `${item.code || item.name}${x.group ? ' and its colours' : ''}`
                      const keep = (
                        <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => pickUnit(e, own.id)}>
                          Keep {own.symbol}
                        </button>
                      )
                      let say: ReactNode
                      if (changingUnit === e)
                        say = (
                          <span className="text-muted-foreground inline-flex items-center gap-1.5">
                            <Loader2 size={13} className="animate-spin" /> Changing in the Item master…
                          </span>
                        )
                      else if (m === 'checking') say = <span className="text-muted-foreground">Checking its stock…</span>
                      else if (m === 'unknown')
                        say = (
                          <>
                            <span className="text-muted-foreground">Could not check its stock, so its unit stays {own.symbol}. Try again, or change it in Masters → Items.</span>
                            {keep}
                          </>
                        )
                      else if (m > 0)
                        say = (
                          <>
                            <span className="text-muted-foreground" title={`It has ${m} stock ${m === 1 ? 'movement' : 'movements'} in ${own.symbol}; changing its unit would misread that stock.`}>
                              {what} already has stock in {own.symbol}, so its unit stays. Say how it came packed in its Packages box.
                            </span>
                            {keep}
                          </>
                        )
                      else
                        say = (
                          <>
                            <span className="text-foreground">
                              Change {what} from {own.symbol} to {to.symbol} in the Item master? The quantities on this line are then in {to.symbol}.
                            </span>
                            <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={() => void changeItemUnit(e)}>
                              Yes, change
                            </button>
                            {keep}
                          </>
                        )
                      return (
                        <tr className="bg-primary/5">
                          <td />
                          <td colSpan={9} className="!py-1.5">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">{say}</div>
                          </td>
                        </tr>
                      )
                    }

                    /** The rate box: their value per unit, "₹ 95 per mtr". Never our cost. */
                    const rateCell = (no: string, uom: string, ready: boolean) => (
                      <td>
                        <div className="relative">
                          <span className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs">₹</span>
                          <StepInput
                            decimals
                            className={`form-input h-9 pl-6 text-right tabular-nums placeholder:text-muted-foreground/60 disabled:cursor-not-allowed disabled:opacity-50 ${uom ? 'pr-14' : ''}`}
                            value={itemRate(x)}
                            onValueChange={(v) => setItemRate(e, v)}
                            placeholder="e.g. 95"
                            disabled={!ready}
                            title={ready ? `${RATE_HELP}${x.group ? ' One rate for all its colours.' : ''}` : 'Pick the item first'}
                            aria-label={`Rate on challan, line ${no}`}
                            aria-describedby="cgrn-rate-help"
                          />
                          {uom && (
                            <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 whitespace-nowrap text-[11px]">
                              per {uom}
                            </span>
                          )}
                        </div>
                      </td>
                    )

                    /** A line's challan, received, UOM, short/excess and packages cells, then the rate cell given. */
                    const qtyCells = (l: Line, j: number, no: string, uom: string, unitCell: ReactNode, rate: ReactNode) => {
                      // Nothing is typed against a line until its item (or colour) is picked.
                      const ready = !!l.itemId
                      const notYet = ready ? undefined : x.group ? 'Pick the colour first' : 'Pick the item first'
                      const qtyInput = (field: 'challanQty' | 'receivedQty', label: string) => (
                        <StepInput
                          className="form-input h-9 px-2 text-right tabular-nums disabled:cursor-not-allowed disabled:opacity-50"
                          decimals
                          value={l[field]}
                          onValueChange={(v) => setLine(e, j, { [field]: v })}
                          disabled={!ready}
                          title={notYet}
                          aria-label={`${label} on line ${no}`}
                        />
                      )
                      const packId = packOf(l, l.itemId)
                      const packName = units.find((u) => u.id === packId)?.name
                      return (
                        <>
                          <td>{qtyInput('challanQty', 'Challan quantity')}</td>
                          <td>{qtyInput('receivedQty', 'Received quantity')}</td>
                          {unitCell}
                          <td>
                            <div className="flex h-9 items-center justify-end whitespace-nowrap text-xs tabular-nums">
                              <ShortExcess challan={num(l.challanQty)} received={num(l.receivedQty)} unit={uom} />
                            </div>
                          </td>
                          <td>
                            {/* How many came, and in what: a box per one opens under the line. */}
                            <div className="flex items-center gap-1">
                              <StepInput
                                className="form-input h-9 w-14 shrink-0 px-2 text-right tabular-nums disabled:cursor-not-allowed disabled:opacity-50"
                                value={l.lot.rolls.length ? String(l.lot.rolls.length) : ''}
                                onValueChange={(v) => setLot(e, j, { rolls: resizeRolls(l.lot, num(v)) })}
                                disabled={!ready}
                                placeholder="0"
                                title={notYet ?? `How many ${packWord(packName, 2)} came`}
                                aria-label={`Number of packages, line ${no}`}
                              />
                              <SmartSelect
                                className="form-input h-9 min-w-0 flex-1 px-2 text-[13px]"
                                value={packId}
                                onChange={(ev) => setLot(e, j, { packUomId: ev.target.value })}
                                disabled={!ready}
                                aria-label={`Packed in, line ${no}`}
                                onCreate={can('masters', 'create') ? (typed) => setNewUnit({ name: typed, pack: { e, j } }) : undefined}
                                createNoun="unit"
                              >
                                <option value="">Packed in…</option>
                                {units.map((u) => (
                                  <option key={u.id} value={u.id} data-sub={u.id === usualPackId(l.itemId) ? `${u.symbol} · its usual package` : u.symbol}>
                                    {u.name}
                                  </option>
                                ))}
                              </SmartSelect>
                            </div>
                          </td>
                          {rate}
                        </>
                      )
                    }

                    /*
                     * Rows of one item read as one block: the rule is drawn
                     * under its last row only, not between the item and its
                     * colours.
                     */
                    const joined = { borderBottomColor: 'transparent' }

                    if (!x.group) {
                      const l = x.lines[0]
                      const uom = rowUnit(x, x.itemId)
                      return (
                        <Fragment key={x.key}>
                          {/* Level with the item box: the category boxes above it are only its filter. */}
                          <tr data-grid-row className="align-bottom">
                            {numberCell(String(n))}
                            {picker}
                            {lotCell(l, x.itemId)}
                            {qtyCells(l, 0, String(n), uom, unitPicker, rateCell(String(n), uom, !!l.itemId))}
                            {actions(String(n), () => removeEntry(e), { onCopy: () => copyEntry(e) })}
                          </tr>
                          {unitStrip()}
                        </Fragment>
                      )
                    }

                    // An item with colours: the item on top, its rows' totals beside it, a row per colour under it.
                    const parentUom = rowUnit(x, x.itemId)
                    const total = (f: 'challanQty' | 'receivedQty') => x.lines.reduce((s, l) => s + num(l[f]), 0)
                    const totalCell = (v: number) => (
                      <td>
                        {/* "Total" in small type before the figure, level with the item box. */}
                        <div className="text-foreground flex h-9 items-center justify-end gap-1.5 whitespace-nowrap pr-2 text-sm font-semibold tabular-nums" title="The rows below, added up">
                          <span className="text-muted-foreground text-[11px] font-normal">Total</span>
                          {v ? fmt(v) : <span className="text-muted-foreground font-normal">—</span>}
                        </div>
                      </td>
                    )
                    // The colours on its rows: each offered once, and "Add" only while one is left.
                    const used = new Set(x.lines.map((l) => l.itemId).filter(Boolean))
                    const order = (id: string) => vs.findIndex((v) => v.id === id)
                    const toggleColour = (id: string) => {
                      const at = x.lines.findIndex((l) => l.itemId === id)
                      if (at < 0) {
                        setEntry(e, { lines: [...x.lines, emptyLine(id)].sort((a, b) => order(a.itemId) - order(b.itemId)) })
                        return
                      }
                      const l = x.lines[at]
                      const typed = num(l.challanQty) > 0 || num(l.receivedQty) > 0 || l.lot.rolls.length > 0
                      const name = variantLabel(vs[order(id)] ?? ({} as ItemOption))
                      if (typed && !confirm(`Take ${name} off this receipt? What is typed on its row goes with it.`)) return
                      setEntry(e, { lines: x.lines.filter((_, k) => k !== at) })
                    }
                    const colourWord = rowWord === 'colour / size' ? 'Colour / size' : rowWord === 'size' ? 'Size' : 'Colour'
                    /** The thin line down the left of an item's colour rows, tying them to it. */
                    const guide = <span aria-hidden className="border-primary/30 pointer-events-none absolute bottom-0 left-5 top-0 border-l" />
                    return (
                      <Fragment key={x.key}>
                        <tr data-grid-row className="align-bottom" style={joined}>
                          {numberCell(String(n))}
                          {picker}
                          <td>
                            {/* Its colours' lots are on their rows: here only how many. */}
                            <div className="text-muted-foreground flex h-9 items-center text-xs" title="Each colour or size is its own lot, on its row below">
                              {(() => {
                                const lots = x.lines.filter((l) => lotView.lotOf[l.key]).length
                                return lots ? `${lots} ${lots === 1 ? 'lot' : 'lots'}` : '—'
                              })()}
                            </div>
                          </td>
                          {totalCell(total('challanQty'))}
                          {totalCell(total('receivedQty'))}
                          {unitPicker}
                          <td>
                            <div className="flex h-9 items-center justify-end whitespace-nowrap text-xs tabular-nums">
                              <ShortExcess challan={total('challanQty')} received={total('receivedQty')} unit={parentUom} />
                            </div>
                          </td>
                          <td>
                            <div className="text-foreground flex h-9 items-center gap-1.5 whitespace-nowrap px-1 text-sm font-semibold tabular-nums" title="The packages on the rows below, added up">
                              <span className="text-muted-foreground text-[11px] font-normal">Total</span>
                              {x.lines.reduce((s2, l) => s2 + l.lot.rolls.length, 0) || <span className="text-muted-foreground font-normal">—</span>}
                            </div>
                          </td>
                          {rateCell(String(n), parentUom, !!x.itemId)}
                          {actions(String(n), () => removeEntry(e))}
                        </tr>
                        {unitStrip()}
                        {/* Which colours came: a row each, below. */}
                        <tr className="bg-secondary/40" style={x.lines.length ? joined : undefined}>
                          <td />
                          <td colSpan={9} className="relative !py-2">
                            {guide}
                            <div className="max-w-xl pl-5">
                              <ValuePicker
                                parameter={{ id: `colours-${x.key}`, code: 'COLOUR', name: colourWord, values: [] }}
                                values={vs.map((v) => ({ id: v.id, name: variantLabel(v), code: v.code ?? '' }))}
                                isTicked={(id) => used.has(id)}
                                isMade={() => false}
                                onToggle={toggleColour}
                                readOnly={false}
                                mayAdd={false}
                                onAdded={() => undefined}
                              />
                            </div>
                          </td>
                        </tr>
                        {x.lines.map((l, j) => {
                          const v = items.find((it) => it.id === l.itemId)
                          const uom = rowUnit(x, l.itemId)
                          const no = `${n}.${j + 1}`
                          const lastRow = j === x.lines.length - 1
                          return (
                            <Fragment key={l.key}>
                              <tr data-grid-row className="bg-secondary/40 align-top" style={lastRow ? undefined : joined}>
                                {numberCell(no)}
                                <td className="relative">
                                  {guide}
                                  {/* The colour box no wider than a colour needs, its code beside it. */}
                                  <div className="flex items-center gap-2 pl-5">
                                    <SmartSelect
                                      className="form-input h-9 w-56 shrink-0"
                                      value={l.itemId}
                                      onChange={(ev) =>
                                        // Another colour is another item: its lot and keys are its own.
                                        setLine(e, j, { itemId: ev.target.value, lot: ev.target.value === l.itemId ? l.lot : unkeyed(l.lot) })
                                      }
                                      aria-label={`${rowWord[0].toUpperCase()}${rowWord.slice(1)} on line ${no}`}
                                    >
                                      <option value="">Pick a {rowWord}…</option>
                                      {vs.map((it) => (
                                        <option
                                          key={it.id}
                                          value={it.id}
                                          disabled={it.id !== l.itemId && used.has(it.id)}
                                          data-sub={[it.code, it.id !== l.itemId && used.has(it.id) ? 'already on a row above or below' : ''].filter(Boolean).join(' · ') || undefined}
                                        >
                                          {variantLabel(it)}
                                        </option>
                                      ))}
                                    </SmartSelect>
                                    {v?.code && (
                                      <span className="text-muted-foreground min-w-0 truncate font-mono text-[11px]" title="The variant's own code">
                                        {v.code}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                {lotCell(l, l.itemId)}
                                {qtyCells(l, j, no, uom, uomCell(uom), <td />)}
                                {actions(no, () => removeRow(e, j))}
                              </tr>
                            </Fragment>
                          )
                        })}
                      </Fragment>
                    )
                  })}
                </tbody>
                {/* The receipt's totals under the table: one figure per unit, never mixed. */}
                {(() => {
                  const totals = totalsByUnit()
                  if (!totals.length) return null
                  const stack = (f: (t: (typeof totals)[number]) => ReactNode) => (
                    <div className="space-y-1">
                      {totals.map((t) => (
                        <div key={t.unit} className="flex h-6 items-center justify-end whitespace-nowrap tabular-nums">
                          {f(t)}
                        </div>
                      ))}
                    </div>
                  )
                  return (
                    <tfoot>
                      <tr className="border-border bg-secondary/60 border-t-2 align-top text-sm font-semibold [&>td]:px-2 [&>td]:py-2.5">
                        <td />
                        <td className="text-foreground">
                          <div className="flex h-6 items-center">
                            Total · {filled.length} {filled.length === 1 ? 'line' : 'lines'}
                          </div>
                        </td>
                        {/* The lots under the receipt's lot: one per material. */}
                        <td className="text-muted-foreground text-xs font-normal">
                          <div className="flex h-6 items-center">
                            {Object.keys(lotView.lotOf).length ? `${Object.keys(lotView.lotOf).length} ${Object.keys(lotView.lotOf).length === 1 ? 'lot' : 'lots'}` : ''}
                          </div>
                        </td>
                        <td className="pr-4">{stack((t) => fmt(t.challan))}</td>
                        <td className="pr-4">{stack((t) => fmt(t.received))}</td>
                        {/* Each total's unit in the UOM column, level with its figures. */}
                        <td className="text-muted-foreground text-xs font-normal">
                          <div className="space-y-1">
                            {totals.map((t) => (
                              <div key={t.unit} className="flex h-6 items-center">
                                {t.unit || '—'}
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="text-xs font-normal">{stack((t) => <ShortExcess challan={t.challan} received={t.received} unit={t.unit} />)}</td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  )
                })()}
              </table>
            </div>
            {/* Right under the items, as on the PO (owner, 2 Jan 2027): no scrolling back up for it. */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setEntries((prev) => [...prev, emptyEntry()])}
                data-grid-add
                aria-keyshortcuts="Alt+A"
                title="Add item row (Alt+A)"
                className="text-primary border-primary/40 hover:bg-primary/10 focus:ring-ring inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors duration-200 focus:outline-none focus:ring-2"
              >
                <Plus size={14} /> Add item row
              </button>
              <span className="text-muted-foreground text-xs">Alt+A, or ↓ past the last line. ↑ ↓ ← → move between the boxes.</span>
            </div>
            {notice && (
              <p className="mt-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600" role="status">
                {notice}
              </p>
            )}
          </Section>

          <Section
            icon={Layers}
            title="Lot Configuration"
            actions={
              saved?.lotNo ? (
                <span className="text-muted-foreground text-xs">
                  Receipt lot <span className="text-foreground font-mono font-semibold">{saved.lotNo}</span>
                </span>
              ) : lotView.receiptLot ? (
                <span className="text-muted-foreground text-xs" title={LOT_HELP} data-receipt-lot-preview>
                  Receipt lot <span className="font-mono font-semibold">{lotView.receiptLot}</span> · given on save
                </span>
              ) : (
                <span className="text-muted-foreground text-xs italic">Receipt lot given on save</span>
              )
            }
          >
            {filled.length === 0 ? (
              <p className="text-muted-foreground border-border rounded-lg border border-dashed py-6 text-center text-sm">
                Nothing entered yet. Fill in Item Details above.
              </p>
            ) : (
              <div className="space-y-2.5">
                {filled.map(({ e, j, line: l, itemId, no, what }) => {
                  const it = items.find((v) => v.id === itemId)
                  const parent = entries[e].group ? items.find((v) => v.id === entries[e].itemId) : undefined
                  const head = parent ?? it
                  return (
                    <LotLineCard
                      key={l.key}
                      no={no}
                      title={`${head?.code ? `${head.code} · ` : ''}${head?.name ?? ''}${what}`}
                      unit={rowUnit(entries[e], itemId)}
                      places={it?.decimalPlaces ?? it?.uom?.decimalPlaces ?? 3}
                      received={num(l.receivedQty)}
                      packName={units.find((u) => u.id === packOf(l, itemId))?.name}
                      lot={l.lot}
                      onChange={(patch) => setLot(e, j, patch)}
                      lotPreview={lotView.lotOf[l.key]}
                      keyOf={(k) => lotView.keysOf[l.key]?.[k] ?? null}
                      compactHead
                    />
                  )
                })}
              </div>
            )}
          </Section>

          {saved?.inspectionNotes && (
            <p className="text-muted-foreground rounded-lg border border-border px-3 py-2 text-sm">{saved.inspectionNotes}</p>
          )}
        </div>

        <div className="sheet-foot border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
          <span className="text-muted-foreground mr-auto hidden text-xs sm:inline">
            {filled.length} {filled.length === 1 ? 'line' : 'lines'} · QC checks it next; stock and stickers are made when it is approved
          </span>
          <button type="button" onClick={onClose} className="btn-secondary" disabled={!!saving}>
            Close
          </button>
          {!waiting && draftButton}
          {saveButton}
        </div>
      </form>

      {/* Handing over: QC now, or later? Both hand it over the same way. */}
      {asking && (
        <HandOverQcPrompt
          grnNumber={saved?.grnNumber ?? null}
          summary={handOverSummary()}
          canQcNow={canQcNow}
          whyNot={whyNotQcNow}
          busy={handing}
          onNow={() => void attempt('SUBMIT', 'now')}
          onLater={() => void attempt('SUBMIT', 'later')}
          onCancel={() => setAsking(false)}
        />
      )}

      <PreviewConfirmDialog
        preview={preview}
        docName="Job Work In receipt"
        docType="CGRN"
        number={saved?.grnNumber}
        actionNote={
          preview.value?.action === 'DRAFT'
            ? 'Saves the receipt as a draft; nothing goes into stock.'
            : waiting
              ? 'Saves the changes; it stays waiting for QC.'
              : 'Saves the receipt and hands it over for QC; it goes into stock after QC and approval.'
        }
        onConfirm={(a) => save(a.action, a.qc, a.body)}
      >
        {(_header, a) => <CustomerGrnDocument data={a.sheet} />}
      </PreviewConfirmDialog>

      {/* A unit not in the list, added to Masters → Units of Measure and picked where it was typed: a line's UOM, or what it came packed in. */}
      <MasterFormDialog<Uom>
        open={newUnit !== null}
        onClose={() => setNewUnit(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          setUnits((prev) => [...prev.filter((u) => u.id !== row.id), row].sort((a, b) => a.symbol.localeCompare(b.symbol)))
          if (newUnit?.pack) setLot(newUnit.pack.e, newUnit.pack.j, { packUomId: row.id })
          else if (newUnit?.entry != null) pickUnit(newUnit.entry, row.id)
        }}
        resource="uoms"
        fields={uomFormFields}
        initialValues={newUnit ? { name: newUnit.name } : undefined}
        title="Unit of measure"
        stacked
      />

      {/* A location not in the list, added to Masters → Warehouses & Stores as there, and picked. */}
      <MasterFormDialog<Option & { isActive?: boolean }>
        open={newStore !== null}
        onClose={() => setNewStore(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          // A store saved switched off is in the master, but not offered for anything new.
          if (row.isActive === false) return
          setWarehouses((prev) => [...prev.filter((w) => w.id !== row.id), row].sort((a, b) => a.name.localeCompare(b.name)))
          setWarehouseId(row.id)
        }}
        resource="warehouses"
        fields={warehouseFormFields}
        initialValues={newStore ? { name: newStore } : undefined}
        title="Warehouse / store"
        stacked
      />

      {/* A transporter not in the list, added to Masters → Transporters as there, and picked. */}
      <MasterFormDialog<Option & { isActive?: boolean }>
        open={newTransporter !== null}
        onClose={() => setNewTransporter(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          // One saved switched off is in the master, but not offered for anything new.
          if (row.isActive === false) return
          setTransporters((prev) => [...prev.filter((t) => t.id !== row.id), row].sort((a, b) => a.name.localeCompare(b.name)))
          setTransporterId(row.id)
          setTransporter(row.name)
        }}
        resource="transporters"
        fields={transporterFormFields}
        initialValues={newTransporter ? { name: newTransporter } : undefined}
        title="Transporter"
        stacked
      />

      {/* A sub-category not in the list, added to Masters → Item Categories as there, under the line's category, and picked. */}
      <MasterFormDialog<Category>
        open={newSub !== null}
        onClose={() => setNewSub(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          if (row.isActive === false || !newSub) return
          setCategories((prev) => [...prev.filter((c) => c.id !== row.id), row])
          const e = newSub.entry
          // Under the category picked in its form, should that have been changed there.
          setEntry(e, { categoryId: row.parentId ?? entries[e]?.categoryId ?? '', subCategoryId: row.id })
          // A new sub-category has no items yet: the item picked is not in it.
          if (entries[e]?.itemId) pickItem(e, '')
        }}
        resource="item-categories"
        fields={subCategoryFormFields}
        initialValues={newSub ? { name: newSub.name, parentId: entries[newSub.entry]?.categoryId || undefined } : undefined}
        title="Subcategory"
      />

      {/* An item not in the list, added to Masters → Items & Products with its form, in the line's category, and picked. */}
      <MasterFormDialog<{ id: string }>
        open={newItem !== null}
        onClose={() => setNewItem(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          if (newItem) void itemAdded(newItem.entry, row.id)
        }}
        resource="items"
        fields={itemFields}
        initialValues={
          newItem
            ? (() => {
                const x = entries[newItem.entry]
                const main = categories.find((c) => c.id === x?.categoryId)
                return {
                  name: newItem.name,
                  // As Item Categories starts a new item: in the category and sub-category being looked at.
                  ...(x?.categoryId ? { group: main?.itemGroup ?? undefined, mainCategoryId: x.categoryId } : {}),
                  ...(x?.subCategoryId ? { subCategoryId: x.subCategoryId } : {}),
                }
              })()
            : undefined
        }
        title="Item"
        columns={4}
      />
    </div>,
    document.body,
  )
}
