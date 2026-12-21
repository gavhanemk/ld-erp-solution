'use client'

import { packsFor } from '@ld-erp/shared'
import { useQtyRules } from '@/lib/qtyRules'
import { QtyProblem } from '@/components/ui/QtyProblem'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  ClipboardList,
  Copy,
  FileText,
  Loader2,
  MapPin,
  MessageSquare,
  Package,
  Paperclip,
  Plus,
  Save as SaveIcon,
  Search,
  Trash2,
  Truck,
  X,
} from 'lucide-react'
import { api, apiErrorMessage, can, currentUser } from '@/lib/api'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { supplierFormFields } from '@/components/masters/supplierFormFields'
import { Section } from '@/components/purchase/Section'
import { AttachmentsBox, type AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { IndentItemsDialog, indentReference, type IndentPick, type IndentRow } from '@/components/purchase/IndentItemsDialog'
import { NewItemDialog, type NewItem } from '@/components/purchase/NewItemDialog'
import type { EnquiryRecord } from '@/components/purchase/enquiryTypes'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { usedParameters, type GroupInfo } from '@/components/purchase/VariantGroupPicker'
import { Dot, VariantChips, madeValues } from '@/components/purchase/VariantChips'
import { cartesian, type Value } from '@/components/masters/variantCombos'
import { freshLineKey, keepsRow, lineNumbers, newCombos, parentOfKey, pickedFrom, regroup, savedLineKeys } from '@/lib/poGroups'
import { warehouseFormFields } from '@/components/masters/warehouseFormFields'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import {
  PurchaseEnquiryDocument,
  type EnquiryRecipient,
  type PurchaseEnquiryPrintData,
} from '@/components/print/docs/PurchaseEnquiryDocument'

/**
 * Raising or correcting a purchase enquiry.
 *
 * Laid out as the mill's old ERP lays it out, because the people using this
 * spent years on that form: Location, Purchase Enquiry No., Reference, Enquiry
 * Date and Remark across the head; *Select Items From Indent Items* over the
 * item table; Item Code, Category, Subcategory and Item down it; and the
 * suppliers at the foot. The number is the one box that is read-only — it is
 * allotted by the server on save, so two people raising an enquiry at once
 * cannot be handed the same one.
 *
 * Deliberately smaller than the order form, which runs to four thousand lines.
 * An enquiry has no tax to split, no discount to place, no delivery address to
 * freeze and no charges to resolve, because none of that has been agreed yet —
 * the whole document is a question. Putting the order form's totals block on it
 * would be inventing figures nobody has quoted.
 *
 * No rate any supplier gave is typed here. What each of them says goes in
 * against his own PI number through `RecordQuoteDialog`, so a price on the
 * system always has a document behind it.
 */

/** A supplier master row; the address fields are read only by the preview's To block. */
interface Supplier {
  id: string
  code: string
  name: string
  phone?: string | null
  email?: string | null
  gstin?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  stateCode?: string | null
  pincode?: string | null
}

/** A supplier's address row (Masters → Suppliers → addresses), the default first. */
interface SupplierAddress {
  address: string | null
  city: string | null
  state: string | null
  stateCode: string | null
  pincode: string | null
}

/** What the printed sheet carries that the form does not hold: whom each copy goes to, and who raised it. */
type SheetParts = Pick<PurchaseEnquiryPrintData, 'recipients' | 'preparedBy'>

interface Category {
  id: string
  name: string
  parentId: string | null
  /** Which tab of Items & Products it is under; EXPENSES for the expense heads. */
  itemGroup?: string | null
}

/** With its Design No. and Colour: same-name fabrics differ only by these. */
interface Item extends ShadeFields {
  id: string
  code: string
  name: string
  hsnCode: string | null
  uom: { symbol: string } | null
  /** The packs it is bought in (a box of 20 pcs), the usual one first. */
  buyUnits?: Array<{ factor: string | number; isDefault: boolean; uom: { id: string; symbol: string; decimalPlaces?: number } }>
  category: { id: string; name: string; parentId: string | null } | null
  /** On a variant its parent; on a parent how many colour / size variants it has. */
  parentItemId?: string | null
  _count?: { variants?: number } | null
  /** The rate typed on it in the Items master, per its own unit. */
  standardRate?: string | number | null
}

/**
 * The rate on the item in the Items master, in the unit a line is asked in
 * (owner, 10 Dec 2026, as on the order form): a box of 20 is 20 × the piece
 * rate. Empty when the master has none.
 */
const masterRateOf = (item: Pick<Item, 'standardRate' | 'buyUnits'> | undefined, uomId?: string | null): string => {
  const rate = Number(item?.standardRate ?? 0)
  if (!item || !(rate > 0)) return ''
  const pack = uomId ? item.buyUnits?.find((u) => u.uom.id === uomId) : undefined
  return String(Math.round(rate * (pack ? Number(pack.factor) : 1) * 100) / 100)
}

/** The pack an item is usually bought in, or null for its own unit. */
const defaultPackOf = (item: Pick<Item, 'buyUnits'> | undefined) => item?.buyUnits?.find((u) => u.isDefault)?.uom.id ?? null

/**
 * A rate box nobody has typed in: empty, or still holding its item's master
 * rate in the line's unit. Only such a box follows the item or the unit; a
 * rate typed by hand is never overwritten.
 */
const rateUntouched = (line: { expectedRate: string; itemId: string; uomId: string | null } | undefined, items: Item[]) => {
  const typed = String(line?.expectedRate ?? '').trim()
  return typed === '' || (line != null && typed === masterRateOf(items.find((i) => i.id === line.itemId), line.uomId))
}

/** A picker's sub-line — the code, or the name — with the item's design and colour after it, so both can be searched. */
const withShade = (text: string, it: ShadeFields & { _count?: { variants?: number } | null }) =>
  [text, itemShade(it), it._count?.variants ? `${it._count.variants} colours / sizes — pick which` : null].filter(Boolean).join(' · ')

interface Warehouse {
  id: string
  name: string
  address?: string | null
}

/** One editable row. `id` is kept so the server can tell a correction from a swap. */
interface Line {
  key: string
  id: string | null
  itemId: string
  /** What was typed in the Item Code box, which may not have matched anything yet. */
  codeText: string
  categoryId: string
  subcategoryId: string
  qty: string
  /** The item's unit, shown under the quantity so a figure says what it counts. */
  uom: string
  /** The pack it is asked in (a box of 20 pcs); null for the item's own unit. */
  uomId: string | null
  expectedRate: string
  description: string
  mrLineId: string | null
  mrNumber: string | null
  /**
   * An item made in colours and sizes (7 Dec 2026) is a heading row: no item
   * of its own, `parentItemId` and what is ticked (`picked`, parameter → values).
   * Each combination ticked is a line under it, on its variant, with
   * `groupOf` the parent. None of the three is sent to the server.
   */
  parentItemId?: string
  picked?: Record<string, string[]>
  groupOf?: string
  /** On a heading row: "Same rate for all colours" and its expected rate. On by default. */
  sameRate?: boolean
  sameRateValue?: string
}

/** A heading row of an item made in colours and sizes: its lines are under it. */
const isHead = (l: Line) => Boolean(l.parentItemId && !l.itemId)

/*
 * The widths of the item table.
 *
 * Declared rather than left to the browser: `table-fixed` needs a number per
 * column, and without one the cells size themselves off whatever is typed in
 * them — which is how the code box ended up at 140px of a 1600px row while
 * three full-width dropdowns stacked in the cell beside it.
 *
 * Only the item name and the description hold anything sentence-shaped; the
 * rest are a code, a figure or a short dropdown and gain nothing from being
 * wider. Their sum is the table's `min-w`, so a narrow screen scrolls rather
 * than crushing eight columns into what it has.
 */
const COL = {
  num: 'w-8',
  code: 'w-32',
  category: 'w-44',
  item: 'w-72',
  description: 'w-44',
  qty: 'w-32',
  rate: 'w-36',
  // Item & Description as on the order: category, item and description in one cell.
  itemDesc: 'w-[40rem]',
  amount: 'w-36',
  // Remove and copy, side by side.
  remove: 'w-16',
} as const

const num = (v: string) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

const iso = (d: string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : '')

let seq = 0
const nextKey = () => 'l' + ++seq

/**
 * An empty row.
 *
 * Out here rather than inside the component because the form opens with one
 * already on it, and the state initialiser that makes it runs before anything
 * declared in the component body exists.
 */
/**
 * A fabric's heading row for colour rows that arrive without one (a reopened
 * enquiry, an indent). "Same rate" on, unless its colours already carry
 * different expected rates — then off, so nothing saved is touched.
 */
const headingFrom = (parentId: string, first: Line, code: string, rates: string[]): Line => {
  const kinds = new Set(rates.map((r) => r.trim()))
  return {
    ...blank(),
    parentItemId: parentId,
    picked: undefined,
    codeText: code,
    categoryId: first.categoryId,
    subcategoryId: first.subcategoryId,
    sameRate: kinds.size <= 1,
    sameRateValue: kinds.size === 1 ? (rates[0] ?? '').trim() : '',
  }
}

/**
 * A fabric line's key (21 Dec 2026, as on the order): the fabric's id for its
 * first line, `id#2` for the next, so each line keeps its own colours. A row's
 * `parentItemId` and `groupOf` hold the key; the fabric is pidOf(key).
 */
const pidOf = parentOfKey

const blank = (): Line => ({
  key: nextKey(),
  id: null,
  itemId: '',
  codeText: '',
  categoryId: '',
  subcategoryId: '',
  qty: '',
  uom: '',
  uomId: null,
  expectedRate: '',
  description: '',
  mrLineId: null,
  mrNumber: null,
})

export function PurchaseEnquiryDialog({
  record,
  onClose,
  onSaved,
}: {
  record: EnquiryRecord | null
  onClose: () => void
  /** The id comes back so the list can open the new enquiry straight away. */
  onSaved: (message: string, id?: string) => void
}) {
  const editing = Boolean(record)

  const [enquiryDate, setEnquiryDate] = useState(
    iso(record?.enquiryDate) || new Date().toISOString().slice(0, 10)
  )
  const [requiredDate, setRequiredDate] = useState(iso(record?.requiredDate))
  const [locationId, setLocationId] = useState(record?.locationId ?? '')
  const [reference, setReference] = useState(record?.reference ?? '')
  // The indent lines taken, and the reference they last wrote: the box follows
  // them until somebody types in it themselves.
  const [indentRows, setIndentRows] = useState<IndentRow[]>([])
  const [autoReference, setAutoReference] = useState<string | null>(null)
  const [notes, setNotes] = useState(record?.notes ?? '')
  const [terms, setTerms] = useState(record?.terms ?? '')
  const [remark, setRemark] = useState(record?.remark ?? '')

  /*
   * Who to ask. Only settable while raising: once the enquiry exists the
   * suppliers are added and removed from the comparison panel, where their
   * answers live — a form that could silently drop a supplier would take his
   * recorded PI with him.
   */
  const [supplierIds, setSupplierIds] = useState<string[]>([])

  const [lines, setLines] = useState<Line[]>(() => {
    if (!record) return [blank()]
    const savedKeys = savedLineKeys(record.lines.map((l) => ({ itemId: l.itemId, item: { parentItemId: l.item.parentItemId } })))
    const rows: Line[] = record.lines.map((l, at) => ({
          key: nextKey(),
          id: l.id,
          itemId: l.itemId,
          codeText: l.item.code,
          categoryId: '',
          subcategoryId: '',
          // Stored in pieces; reopened in the pack it was asked in.
          qty: String(Math.round((Number(l.qty) / (Number(l.uomFactor ?? 1) || 1)) * 1000) / 1000),
          uom: l.item.uom?.symbol ?? '',
          uomId: l.uomId ?? null,
          expectedRate: l.expectedRate == null ? '' : String(Number(l.expectedRate)),
          description: l.description ?? '',
          mrLineId: l.mrLineId,
          mrNumber: l.mrLine?.mr.mrNumber ?? null,
          // One of the fabric's lines, where the enquiry has it twice.
          groupOf: savedKeys[at],
        }))
    const codes = new Map(record.lines.map((l) => [l.item.parentItemId ?? '', l.item.parentItem?.code ?? '']))
    return regroup(
      rows,
      (r) => r.groupOf,
      (p, first) => headingFrom(p, first, codes.get(pidOf(p)) ?? '', rows.filter((r) => r.groupOf === p).map((r) => r.expectedRate))
    )
  })

  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  // Narrows the tick-list of suppliers, and names a supplier to add when it
  // finds nobody. The supplier form open over this one, if any.
  const [supplierQuery, setSupplierQuery] = useState('')
  const [newSupplier, setNewSupplier] = useState<{ name: string } | null>(null)
  /** The suppliers the search leaves, with every ticked one kept in view. */
  const shownSuppliers = useMemo(() => {
    const words = supplierQuery.toLowerCase().split(/\s+/).filter(Boolean)
    return suppliers.filter(
      (s) =>
        supplierIds.includes(s.id) || words.every((w) => `${s.name} ${s.code}`.toLowerCase().includes(w))
    )
  }, [suppliers, supplierIds, supplierQuery])
  const [items, setItems] = useState<Item[]>([])
  // Items made in colours and sizes (their variants are in `items`): picked once, then by colour and size.
  const [parentItems, setParentItems] = useState<Item[]>([])
  /** Each heading row's item: its colours, sizes and variants, once loaded. */
  const [groupInfo, setGroupInfo] = useState<Record<string, GroupInfo>>({})
  /** The item whose new colour / size is being made on it right now. */
  const [groupBusy, setGroupBusy] = useState<string | null>(null)
  /** What went wrong on a heading row, said under its pickers. */
  const [groupProblem, setGroupProblem] = useState<Record<string, string | null>>({})
  const [categories, setCategories] = useState<Category[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [loadingRefs, setLoadingRefs] = useState(true)
  const [indentOpen, setIndentOpen] = useState(false)
  /** Which row asked for a brand-new item, or null when nobody has. */
  const [newItemFor, setNewItemFor] = useState<Line | null>(null)
  /** What was typed when "+ Add new item" was pressed: the new item's starting name or code. */
  const [newItemSeed, setNewItemSeed] = useState<{ name?: string; code?: string }>({})
  /** A location typed into the Location box that is not in the list yet: its Warehouses form is open. */
  const [newLocation, setNewLocation] = useState<string | null>(null)
  /** The fabrics whose colours have been asked for, so each is fetched once. */
  const groupAsked = useRef(new Set<string>())
  /** The last rate of each colour, for the colour list; one request per fabric. */
  const lastAsked = useRef(new Set<string>())
  const [lastRates, setLastRates] = useState<Record<string, { unitRate: string | number; ratePerPiece?: number; poDate: string | null } | null>>({})
  const [saving, setSaving] = useState(false)
  const qtyRules = useQtyRules()
  /** 2.5 cartons on a line: what is wrong, said under its box. */
  /** The pack a line is asked in, from the item's list. */
  const packOfLine = (l: { itemId: string; uomId: string | null }) =>
    l.uomId ? (items.find((i) => i.id === l.itemId)?.buyUnits?.find((u) => u.uom.id === l.uomId) ?? null) : null
  /** 2.5 boxes: checked against the pack it is typed in, else the item's own unit. */
  const lineQtyProblem = (l: { itemId: string; uom: string; uomId: string | null; qty: string }) => {
    const p = packOfLine(l)
    return qtyRules.placesProblem(l.qty, p ? { uom: { symbol: p.uom.symbol, decimalPlaces: p.uom.decimalPlaces } } : { id: l.itemId, uom: { symbol: l.uom } })
  }
  /** Under a quantity box: the unit — a choice when the item is bought in packs — and what it comes to. */
  const unitPicker = (l: Line, i: number) => {
    const item = items.find((it) => it.id === l.itemId)
    const pack = packOfLine(l)
    if (!item) return null
    return (
      <div className="text-muted-foreground mt-0.5 text-right text-xs">
        {item.buyUnits?.length ? (
          <select
            className="form-input h-7 w-full px-1 py-0 text-xs"
            value={l.uomId ?? ''}
            onChange={(e) => {
              const uomId = e.target.value || null
              // A rate still the item master's follows the unit; one typed by hand stays.
              const follow = rateUntouched(l, items) && l.expectedRate.trim() !== ''
              setLine(l.key, { uomId, ...(follow ? { expectedRate: masterRateOf(item, uomId) } : {}) })
            }}
            aria-label={`${rowLabel(i)} unit`}
          >
            <option value="">{l.uom}</option>
            {item.buyUnits.map((u) => (
              <option key={u.uom.id} value={u.uom.id}>
                {u.uom.symbol} ({Number(u.factor).toLocaleString('en-IN')})
              </option>
            ))}
          </select>
        ) : (
          l.uom
        )}
        {pack && num(l.qty) > 0 && (
          <p>
            = {(num(l.qty) * Number(pack.factor)).toLocaleString('en-IN')} {l.uom}
          </p>
        )}
      </div>
    )
  }
  const [error, setError] = useState<string | null>(null)
  const filesRef = useRef<AttachmentsBoxHandle>(null)

  useEffect(() => {
    let alive = true
    Promise.all([
      api.get<{ data: Supplier[] }>('/masters/suppliers?limit=500&active=true'),
      // Every page: the list answers 200 a request, and one asked for 1000
      // quietly got the first 200 names.
      // Parents too (7 Dec 2026): one made in colours and sizes is picked once, then by colour and size.
      everyItem<Item>({ active: true }, { parents: true }),
      api.get<{ data: Category[] }>('/masters/item-categories?limit=500'),
      api.get<{ data: Warehouse[] }>('/masters/warehouses?limit=200&active=true'),
    ])
      .then(([s, i, c, w]) => {
        if (!alive) return
        setSuppliers(s.data)
        setItems(i.filter((it) => !it._count?.variants))
        setParentItems(i.filter((it) => (it._count?.variants ?? 0) > 0))
        setCategories(c.data)
        setWarehouses(w.data)
      })
      .catch(() => {
        if (alive) setError('Could not load the masters. Close and try again.')
      })
      .finally(() => {
        if (alive) setLoadingRefs(false)
      })
    return () => {
      alive = false
    }
  }, [])

  /*
   * The expense heads — Expenses and what is filed under it: labour, job
   * charges, repairs (5 Dec 2026). A service bought, never material a supplier
   * is asked to quote for, so an enquiry does not offer them, as a goods order
   * does not. A row an older enquiry already has on one keeps it.
   */
  const expenseCategoryIds = useMemo(() => {
    const heads = new Set(
      categories
        .filter((c) => !c.parentId && (c.itemGroup === 'EXPENSES' || /expense/i.test(c.name)))
        .map((c) => c.id)
    )
    for (const c of categories) if (c.parentId && heads.has(c.parentId)) heads.add(c.id)
    return heads
  }, [categories])
  const keepsExpenses = lines.some((l) => expenseCategoryIds.has(l.categoryId))
  const topCategories = useMemo(
    () => categories.filter((c) => !c.parentId && (keepsExpenses || !expenseCategoryIds.has(c.id))),
    [categories, keepsExpenses, expenseCategoryIds]
  )
  const subsOf = useCallback(
    (parentId: string) => categories.filter((c) => c.parentId === parentId),
    [categories]
  )

  const addLine = useCallback(() => setLines((p) => [...p, blank()]), [])

  const setLine = useCallback((key: string, patch: Partial<Line>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  }, [])

  const removeLine = useCallback((key: string) => {
    const row = linesRef.current.find((l) => l.key === key)
    if (row && isHead(row)) {
      const rows = linesRef.current.filter((l) => l.groupOf === row.parentItemId)
      if (rows.some((l) => num(l.qty) > 0 || l.mrLineId) && !window.confirm(`Remove this line and its ${rows.length} colour row${rows.length === 1 ? '' : 's'}?`)) return
    }
    setLines((prev) => {
      const head = prev.find((l) => l.key === key && isHead(l))
      const left = prev.filter((l) => l.key !== key && (!head || l.groupOf !== head.parentItemId))
      return left.length ? left : [blank()]
    })
    // linesRef is a ref; reading it needs no dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * A copy of one row straight under it: what was typed, but not the saved
   * line's id or the indent line it came off, so the copy is not counted
   * against that request a second time.
   */
  const copyLine = useCallback((index: number) => {
    setLines((prev) => {
      const src = prev[index]
      if (!src) return prev
      const copy: Line = { ...src, key: nextKey(), id: null, mrLineId: null, mrNumber: null, parentItemId: undefined, picked: undefined, groupOf: undefined }
      // A fabric line's copy goes under its last colour, so the colours stay with their line.
      let at = index
      if (src.parentItemId && !src.itemId) prev.forEach((x, k) => {
        if (k > at && x.groupOf === src.parentItemId) at = k
      })
      return [...prev.slice(0, at + 1), copy, ...prev.slice(at + 1)]
    })
  }, [])

  /**
   * Typing a code straight into the Item Code box, as the old form allows.
   *
   * Matched exactly and case-insensitively, and only on an exact match — a
   * partial match that guessed would put the wrong item on an enquiry that goes
   * out to three suppliers. What was typed is kept either way, so nothing is
   * silently discarded and the dropdown beside it is still there to pick from.
   */
  /** Items on offer for a row, narrowed by whatever category it has chosen. */
  const itemsFor = useCallback(
    (l: Line) => {
      // No expense heads to choose from; one already on the row stays. A colour / size variant
      // is not listed on its own: its parent is, once, and picking it asks which colours and sizes.
      const material = [...items.filter((i) => !i.parentItemId || i.id === l.itemId), ...parentItems].filter(
        (i) => i.id === l.itemId || !expenseCategoryIds.has(i.category?.id ?? '')
      )
      const want = l.subcategoryId || l.categoryId
      if (!want) return material
      const ids = new Set([want, ...subsOf(want).map((c) => c.id)])
      return material.filter((i) => (i.category ? ids.has(i.category.id) : false))
    },
    [items, parentItems, subsOf, expenseCategoryIds]
  )

  /**
   * The chosen item's Design No. and Colour, said under the Item box: the box
   * shows the name alone, and three "Cotton Twill" rows would read the same.
   * A saved line's own item stands in when the item is no longer active.
   */
  const shadeOf = (l: Line) =>
    l.itemId
      ? itemShade(items.find((it) => it.id === l.itemId) ?? record?.lines.find((rl) => rl.itemId === l.itemId)?.item)
      : ''

  /*
   * The rows as they are right now, for the handlers that need to read one
   * without being rebuilt every time any of them changes.
   *
   * Adding a new item from a row has to know which row it came from; taking
   * that from `lines` would put the whole array in its dependencies and
   * rebuild every row's handlers on every keystroke.
   */
  const linesRef = useRef<Line[]>(lines)
  linesRef.current = lines

  /** Items on offer for a row, narrowed by whatever category it has chosen. */
  /**
   * Picking an item fills in everything that describes it.
   *
   * The code box and both category boxes follow, so a row never sits there
   * saying "Category: Fabric" over an item filed under Trims. The three
   * controls are one question asked three ways, and whichever of them the buyer
   * answers, the other two have to agree with it.
   */
  /**
   * A value the item list carries that is not an item.
   *
   * Picking it opens the new-item window instead of setting the row. A row in
   * the dropdown is where somebody looks when the thing they want is not in
   * the dropdown — a button elsewhere on the panel is not, and they abandon
   * the form or pick a near-enough item instead. The second is worse: six
   * months on, the purchase history says the mill bought something it did not.
   */
  const ADD_NEW = '__new__'

  const pickItem = useCallback(
    (key: string, itemId: string) => {
      if (itemId === ADD_NEW) {
        setNewItemFor(linesRef.current.find((l) => l.key === key) ?? null)
        return
      }
      // Cleared to choose again: the category the row was narrowed to stays,
      // so the lists still show only what it holds.
      const row = linesRef.current.find((l) => l.key === key)
      if (!itemId) {
        // A heading row cleared: its lines go with it.
        if (row?.parentItemId) dropGroup(row.parentItemId)
        setLine(key, {
          itemId: '',
          codeText: '',
          uom: '',
          uomId: null,
          parentItemId: undefined,
          picked: undefined,
          // The item's master rate goes with it; a rate typed by hand stays.
          ...(row && rateUntouched(row, items) ? { expectedRate: '' } : {}),
        })
        return
      }
      // An item made in colours and sizes: the row becomes its heading, with its colours and
      // sizes to tick; each combination ticked is a line under it.
      const parent = parentItems.find((p) => p.id === itemId)
      if (parent) {
        // A fabric may go on more than one line (21 Dec 2026, as on the order): another
        // line of it gets a key of its own (FAB-025#2), so its colours stay apart.
        const lineKey = freshLineKey(itemId, linesRef.current.filter((l) => l.key !== key).map((l) => l.parentItemId))
        const pcat = categories.find((c) => c.id === parent.category?.id)
        if (row?.parentItemId) dropGroup(row.parentItemId)
        setLine(key, {
          itemId: '',
          parentItemId: lineKey,
          picked: {},
          // "Same rate for all colours" starts on (the owner, 8 Dec 2026), at the item master's rate (10 Dec 2026).
          sameRate: true,
          sameRateValue: masterRateOf(parent, defaultPackOf(parent)),
          codeText: parent.code,
          uom: '',
          uomId: null,
          categoryId: pcat?.parentId ?? pcat?.id ?? '',
          subcategoryId: pcat?.parentId ? pcat.id : '',
        })
        void loadGroup(lineKey)
        return
      }
      // A heading row given a plain item instead: its lines go with the parent.
      if (row?.parentItemId) {
        dropGroup(row.parentItemId)
        setLine(key, { parentItemId: undefined, picked: undefined })
      }
      const item = items.find((i) => i.id === itemId)
      const cat = categories.find((c) => c.id === item?.category?.id)
      setLine(key, {
        itemId,
        codeText: item?.code ?? '',
        uom: item?.uom?.symbol ?? '',
        // Asked in the pack it is usually bought in; its own unit when it has none.
        uomId: defaultPackOf(item),
        categoryId: cat?.parentId ?? cat?.id ?? '',
        subcategoryId: cat?.parentId ? cat.id : '',
        // The expected rate starts at the item master's (owner, 10 Dec 2026): a box
        // still empty, or still the previous item's master rate, takes it; one
        // typed by hand stays. It is the mill's own figure, and stays editable.
        ...(rateUntouched(row, items) ? { expectedRate: masterRateOf(item, defaultPackOf(item)) } : {}),
      })
    },
    // loadGroup and dropGroup only call the API and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, parentItems, categories, setLine]
  )

  /** A parent's colours, sizes and variants (GET /masters/items/:id/variants). */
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

  /**
   * A line on one variant, filled as picking that variant by hand fills a row:
   * at the line's rate when "Same rate" is on, else at the variant's own
   * master rate (10 Dec 2026).
   */
  const variantLine = (item: Item, parentId: string, rate: string | null = null): Line => {
    const cat = categories.find((c) => c.id === item.category?.id)
    return {
      ...blank(),
      itemId: item.id,
      codeText: item.code,
      groupOf: parentId,
      expectedRate: rate ?? masterRateOf(item, defaultPackOf(item)),
      uom: item.uom?.symbol ?? '',
      uomId: item.buyUnits?.find((u) => u.isDefault)?.uom.id ?? null,
      categoryId: cat?.parentId ?? cat?.id ?? '',
      subcategoryId: cat?.parentId ? cat.id : '',
    }
  }

  /** A heading row's lines, taken off with it. */
  const dropGroup = (parentId?: string) => {
    if (!parentId) return
    setLines((prev) => prev.filter((l) => l.groupOf !== parentId))
  }

  /**
   * Rows taken onto the enquiry (an indent) put with their fabric: a colour
   * joins the line its fabric already has, or starts one. Headings with
   * nothing under them yet keep their place.
   */
  const withGroups = (rows: Line[]): Line[] => {
    const heads = new Map<string, Line>()
    const marks = new Set<Line>()
    const firstLine = new Map<string, string>()
    for (const r of rows) if (isHead(r) && !firstLine.has(pidOf(r.parentItemId))) firstLine.set(pidOf(r.parentItemId), r.parentItemId!)
    const marked = rows.map((r) => {
      if (isHead(r)) {
        heads.set(r.parentItemId!, r)
        const m: Line = { ...blank(), groupOf: r.parentItemId }
        marks.add(m)
        return m
      }
      const fabric = r.itemId ? items.find((it) => it.id === r.itemId)?.parentItemId ?? undefined : undefined
      const parent = r.groupOf ?? (fabric ? (firstLine.get(fabric) ?? fabric) : undefined)
      return parent ? { ...r, groupOf: parent } : r
    })
    const out = regroup(marked, (r) => r.groupOf, (p, first) => {
      const head = heads.get(p)
      if (!head) {
        const code = parentItems.find((x) => x.id === pidOf(p))?.code ?? ''
        return headingFrom(p, first, code, marked.filter((r) => r.groupOf === p).map((r) => r.expectedRate))
      }
      const info = groupInfo[pidOf(p)]
      const onOrder = new Set(marked.filter((r) => r.groupOf === p).map((r) => r.itemId))
      const now = info ? pickedFrom(info.variants.filter((v) => onOrder.has(v.id))) : {}
      const picked = info
        ? Object.fromEntries([...new Set([...Object.keys(head.picked ?? {}), ...Object.keys(now)])].map((k) => [k, [...new Set([...(head.picked?.[k] ?? []), ...(now[k] ?? [])])]]))
        : undefined
      return { ...head, picked }
    })
    return out.filter((r) => !marks.has(r))
  }

  /**
   * What is ticked on a heading row, put into lines, as on the order (8 Dec
   * 2026): only what the tick adds is added — never the old gaps of a reopened
   * enquiry — and a combination the item is not made in yet is made on it
   * first. Unticking a colour with a quantity or an indent behind it asks first.
   */
  const applyPicks = async (parentId: string, picked: Record<string, string[]>) => {
    setError(null)
    setGroupProblem((p) => ({ ...p, [parentId]: null }))
    // `parentId` is the line's key; the fabric itself, for its colours and the master, is pidOf(parentId).
    let info = groupInfo[pidOf(parentId)] ?? (await loadGroup(parentId))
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
    const leaves = (l: Line) => {
      if (l.groupOf !== parentId) return false
      const vals = valuesOf(l.itemId)
      return vals ? !keepsRow(vals, picked) : false
    }
    const asks = lines.filter(leaves).filter((l) => num(l.qty) > 0 || l.mrLineId)
    if (asks.length) {
      const words = asks
        .map((l) => `${colourWords(l)}${num(l.qty) > 0 ? ` (${l.qty} asked for)` : ''}${l.mrNumber ? `, from indent ${l.mrNumber}` : ''}`)
        .join('; ')
      if (!window.confirm(`Remove ${words} from this enquiry?`)) return
    }
    setLines((prev) => prev.map((l) => (l.parentItemId === parentId && !l.itemId ? { ...l, picked } : l)))
    const add = newCombos(cartesian(params, before), cartesian(params, picked))
    const match = (c: Record<string, string>) => info!.variants.find((v) => params.every((p) => v.values[p.id]?.id === c[p.id]))
    const missing = add.filter((c) => !match(c))
    const off = add.map(match).filter((v): v is GroupInfo['variants'][number] => Boolean(v && !v.isActive))
    const fetched = new Map<string, Item>()
    if (missing.length || off.length) {
      const n = missing.length + off.length
      if (!can('masters', 'create')) {
        setGroupProblem((p) => ({ ...p, [parentId]: `${n} of the combinations ticked ${n === 1 ? 'is' : 'are'} not made for this item yet. Adding ${n === 1 ? 'it' : 'them'} needs Masters → create.` }))
      } else {
        setGroupBusy(parentId)
        try {
          const r = await api.post<{ data: GroupInfo }>(`/masters/items/${pidOf(parentId)}/variants`, {
            combinations: missing,
            switchOn: off.map((v) => v.id),
          })
          info = { parameters: r.data.parameters, variants: r.data.variants }
          setGroupInfo((g) => ({ ...g, [pidOf(parentId)]: info! }))
          // The new variants as items, to put on lines and to know their unit.
          const known = new Set(items.map((it) => it.id))
          for (const v of info.variants.filter((x) => x.isActive && !known.has(x.id))) {
            const one = await api.get<{ data: Item }>(`/masters/items/${v.id}`)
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
    const rate = head?.sameRate ? (head.sameRateValue ?? '') : null
    setLines((prev) => {
      const wanted = new Set(want)
      // Unticked: off the enquiry. A ticked variant already on its own row joins the line.
      let next = prev.filter((l) => !leaves(l)).map((l) => (wanted.has(l.itemId) && !l.groupOf ? { ...l, groupOf: parentId } : l))
      // Already on this line, so not made again; the same colour on another line of the fabric is that line's own.
      const have = new Set(next.filter((l) => l.groupOf === parentId).map((l) => l.itemId))
      const fresh = want
        .filter((id) => !have.has(id))
        .map((id) => items.find((it) => it.id === id) ?? fetched.get(id))
        .filter((it): it is Item => Boolean(it))
        .map((it) => variantLine(it, parentId, rate))
      next = withGroups(next)
      if (!fresh.length) return next
      const at = next.findIndex((l) => l.parentItemId === parentId && !l.itemId)
      let end = at
      for (let i = at + 1; i < next.length && next[i].groupOf === parentId; i++) end = i
      return [...next.slice(0, end + 1), ...fresh, ...next.slice(end + 1)]
    })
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

  /** "Same rate for all colours": the expected rate written into every colour row of the line. */
  const applySameRate = (parentId: string, rate: string) =>
    setLines((prev) => prev.map((l) => (l.groupOf === parentId ? { ...l, expectedRate: rate } : l)))

  /** The last rate paid for a colour (any variant with that value); undefined while loading, null when never ordered. */
  const chipRate = (parentId: string, paramId: string, valueId: string): number | null | undefined => {
    const info = groupInfo[pidOf(parentId)]
    if (!info) return undefined
    let best: { unitRate: string | number; ratePerPiece?: number; poDate: string | null } | null = null
    for (const v of info.variants) {
      if (!v.isActive || v.values[paramId]?.id !== valueId) continue
      if (!(v.id in lastRates)) return undefined
      const last = lastRates[v.id]
      if (last && (!best || String(last.poDate ?? '') > String(best.poDate ?? ''))) best = last
    }
    return best ? Math.round((best.ratePerPiece ?? Number(best.unitRate)) * 100) / 100 : null
  }

  /** Each row's line number: fabric lines and plain rows are numbered, colour rows are not. */
  const nos = lineNumbers(lines)
  const headOf = (l: Line) => (l.groupOf ? lines.findIndex((h) => h.parentItemId === l.groupOf && !h.itemId) : -1)
  /** A colour row in words: its colour and size. */
  const colourWords = (l: Line) => {
    const it = items.find((x) => x.id === l.itemId)
    return [it?.color, it?.size].filter(Boolean).join(' · ') || it?.code || 'Colour'
  }
  /** What a row's boxes are called: "Row 2 quantity", or "Line 1 RED quantity" on a colour row. */
  const rowLabel = (i: number): string => {
    const l = lines[i]
    if (!l) return `${rowLabel(i)}`
    const h = headOf(l)
    if (h < 0) return `Row ${nos[i] ?? i + 1}`
    const words = colourWords(l)
    const before = lines.filter((x, j) => j < i && x.groupOf === l.groupOf && colourWords(x) === words).length
    return `Line ${nos[h]} ${words}${before ? ` (${before + 1})` : ''}`
  }
  /** A colour row's colour (and size) as a tag, its code, and the indent it answers. */
  const colourTag = (l: Line) => (
    <div className="flex min-h-8 flex-wrap items-center gap-1.5">
      <span className="border-primary/40 bg-primary/10 text-foreground rounded border px-2 py-0.5 text-xs font-semibold">{colourWords(l)}</span>
      <span className="text-muted-foreground font-mono text-xs">{items.find((x) => x.id === l.itemId)?.code}</span>
      {l.mrNumber && <span className="text-primary font-mono text-xs">{l.mrNumber}</span>}
    </div>
  )
  /** A fabric line's colours added up: quantity (one unit only), amount, colours. */
  const groupFigures = (parentId: string) => {
    const rows = lines.filter((l) => l.groupOf === parentId)
    const units = new Set(rows.map((l) => (l.uomId ? packOfLine(l)?.uom.symbol : l.uom) ?? ''))
    const qty = rows.reduce((s, l) => s + num(l.qty), 0)
    const amount = rows.reduce((s, l) => s + num(l.qty) * num(l.expectedRate), 0)
    return {
      rows,
      qty: rows.length && units.size === 1 ? `${Math.round(qty * 1000) / 1000} ${[...units][0]}`.trim() : '',
      qtyAll: qty,
      amount,
      colours: new Set(rows.map((l) => l.itemId)).size,
    }
  }
  const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  /* One row's boxes: quantity (with its unit) and expected rate. */
  const qtyBox = (l: Line, i: number, cls: string) => (
    <>
      <StepInput
        decimals
        value={l.qty}
        onValueChange={(v) => setLine(l.key, { qty: v })}
        className={`${cls} text-right ${l.itemId && num(l.qty) <= 0 ? 'border-amber-500/70' : ''}`}
        aria-label={`${rowLabel(i)} quantity`}
        aria-invalid={!!lineQtyProblem(l)}
      />
      {unitPicker(l, i)}
      <QtyProblem className="text-right" text={lineQtyProblem(l)} />
    </>
  )
  const rateBox = (l: Line, i: number, cls: string) => (
    <StepInput
      decimals
      value={l.expectedRate}
      onValueChange={(v) => setLine(l.key, { expectedRate: v })}
      placeholder="—"
      className={`${cls} text-right`}
      aria-label={`${rowLabel(i)} expected rate`}
    />
  )
  const descBox = (l: Line, i: number, cls: string) => (
    <input
      value={l.description}
      onChange={(e) => setLine(l.key, { description: e.target.value })}
      placeholder="Description (optional, if it differs)"
      className={cls}
      aria-label={`${rowLabel(i)} description`}
    />
  )

  /**
   * A fabric bought in colours, as one line (8 Dec 2026, as on the order): its
   * colour (and size) dropdowns and "Same rate for all colours" (on by
   * default). On a desk its colours are rows of the table under it; on a
   * phone (`compact`) they follow here as small blocks with the line's total.
   */
  const fabricLine = (l: Line, i: number, compact = false) => {
    const p = l.parentItemId!
    const g = groupFigures(p)
    const cls = compact ? 'form-input h-9 w-full px-2 text-xs' : 'form-input h-8 w-full px-2 text-xs'
    return (
      <>
        <VariantChips
          info={groupInfo[pidOf(p)]}
          picked={l.picked ?? {}}
          onChange={(next) => void applyPicks(p, next)}
          onValueAdded={(pid, v) => valueAdded(p, pid, v)}
          rateOf={(pid, vid) => chipRate(p, pid, vid)}
          busy={groupBusy === p}
          problem={groupProblem[p] ?? null}
          layout={compact ? 'stack' : 'grid'}
          summary={compact ? undefined : `${g.colours} of ${madeOf(p).count} ${madeOf(p).word}s picked`}
        />
        {compact && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-grid-free>
            {sameRateSwitch(l)}
            <span className="text-foreground">Same expected rate for all colours</span>
            <StepInput
              decimals
              className="form-input h-8 w-24 px-2 text-right text-xs"
              placeholder="Set for all"
              disabled={!l.sameRate}
              value={l.sameRateValue ?? ''}
              onValueChange={(v) => setSameRate(l, v)}
              aria-label={`Line ${nos[i]} same rate`}
            />
          </div>
        )}
        {compact && g.rows.length > 0 && (
          <div className="mt-2 space-y-2">
            {lines.map((c, j) =>
              c.groupOf === p ? (
                <div key={c.key} className="border-border rounded-lg border p-2">
                  {colourTag(c)}
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    <div className="col-span-2">{descBox(c, j, cls)}</div>
                    <div>{qtyBox(c, j, cls)}</div>
                    <div>{rateBox(c, j, cls)}</div>
                  </div>
                  <p className="mt-1 text-right text-xs font-medium tabular-nums">{inr(num(c.qty) * num(c.expectedRate))}</p>
                </div>
              ) : null
            )}
            <p className="flex justify-between text-xs font-semibold">
              <span>
                Line {nos[i]} total · {g.colours} colour{g.colours === 1 ? '' : 's'}
              </span>
              <span className="tabular-nums">{[g.qty, inr(g.amount)].filter(Boolean).join(' · ')}</span>
            </p>
          </div>
        )}
      </>
    )
  }

  /** "Same rate for all colours": while it is on, the line's box sets every colour's expected rate as it is typed. */
  const setSameRate = (l: Line, value: string) => {
    setLine(l.key, { sameRateValue: value })
    if (l.sameRate && l.parentItemId && value.trim() !== '') applySameRate(l.parentItemId, value)
  }
  const toggleSameRate = (l: Line) => {
    const on = !l.sameRate
    setLine(l.key, { sameRate: on })
    if (on && l.parentItemId && String(l.sameRateValue ?? '').trim() !== '') applySameRate(l.parentItemId, String(l.sameRateValue))
  }
  const sameRateSwitch = (l: Line, small = false) => (
    <button
      type="button"
      role="switch"
      aria-checked={!!l.sameRate}
      aria-label="Same rate for all colours"
      onClick={() => toggleSameRate(l)}
      className={`relative inline-flex shrink-0 items-center rounded-full border transition-colors ${small ? 'h-4 w-7' : 'h-5 w-9'} ${l.sameRate ? 'bg-primary border-primary' : 'bg-secondary border-border'}`}
    >
      <span className={`bg-card inline-block rounded-full shadow transition-transform ${small ? 'h-3 w-3' : 'h-4 w-4'} ${l.sameRate ? (small ? 'translate-x-3' : 'translate-x-4') : 'translate-x-0.5'}`} />
    </button>
  )

  /** A colour row's ✕: that colour off the line, asking first when it has a quantity or an indent. */
  const removeColourRow = (j: number) => {
    const l = lines[j]
    if (!l?.groupOf) return
    const p = l.groupOf
    if ((num(l.qty) > 0 || l.mrLineId) && !window.confirm(`Remove ${colourWords(l)}${num(l.qty) > 0 ? ` (${l.qty} asked for)` : ''}${l.mrNumber ? `, from indent ${l.mrNumber}` : ''} from this enquiry?`)) return
    setLines((prev) => {
      const next = prev.filter((x) => x.key !== l.key)
      const info = groupInfo[pidOf(p)]
      if (!info) return next
      const onOrder = new Set(next.filter((x) => x.groupOf === p).map((x) => x.itemId))
      const picked = pickedFrom(info.variants.filter((v) => onOrder.has(v.id)))
      return next.map((x) => (x.parentItemId === p && !x.itemId ? { ...x, picked } : x))
    })
  }

  /** How many colours (the first parameter's values) a fabric is made in, and that parameter's name. */
  const madeOf = (parentId: string) => {
    const info = groupInfo[pidOf(parentId)]
    const first = info ? usedParameters(info)[0] : undefined
    return { count: info && first ? madeValues(first, info).length : 0, word: (first?.name ?? 'Colour').toLowerCase() }
  }

  /** A row's four item pickers in one line: category, subcategory, item code, item. */
  const pickers = (l: Line, i: number, cls: string) => (
    <div className="grid grid-cols-[1fr_1fr_1fr_1.5fr] gap-1.5 [&>*]:min-w-0">
      {categoryBox(l, i, cls)}
      {subcategoryBox(l, i, cls)}
      {codeBox(l, i, `${cls} font-mono`)}
      {itemBox(l, i, cls)}
    </div>
  )

  /* The structured item grid (8 Dec 2026, the owner's image), as on the order:
     # | Item & description | Quantity | Expected rate | Amount | actions. */
  const ROW = 'border-border/50 border-b [&>td]:px-2 [&>td]:py-2 [&>td]:align-top'

  /** A fabric line's own row: pickers and colour chips; its colours' totals in their columns. */
  const fabricRow = (l: Line, i: number, cls: string) => {
    const p = l.parentItemId!
    const g = groupFigures(p)
    const unit = g.qty.replace(/^[\d.,]+\s*/, '')
    return (
      <tr key={l.key} data-grid-row data-grid-nocol="" className={`bg-secondary/40 ${ROW}`}>
        <td className={COL.num}>
          <div className="text-foreground flex h-9 items-center justify-center text-sm font-semibold tabular-nums">{nos[i]}</div>
        </td>
        <td className={COL.itemDesc}>
          {pickers(l, i, cls)}
          {(shadeOf(l) || l.mrNumber) && (
            <p className="text-muted-foreground mt-1 text-xs">{[shadeOf(l), l.mrNumber ? `against indent ${l.mrNumber}` : ''].filter(Boolean).join(' · ')}</p>
          )}
          {fabricLine(l, i)}
        </td>
        <td className={`${COL.qty} text-right`}>
          {g.rows.length > 0 && (
            <div className="flex flex-col items-end pt-0.5 leading-snug">
              <span className="text-muted-foreground text-xs">Total</span>
              <span className="text-foreground text-sm font-medium tabular-nums">{g.qty ? `${Math.round(g.qtyAll * 1000) / 1000} ${unit}` : 'Mixed units'}</span>
            </div>
          )}
        </td>
        <td className={COL.rate} data-grid-free>
          <StepInput
            decimals
            className={`${cls} text-right`}
            placeholder="Set for all"
            disabled={!l.sameRate}
            value={l.sameRateValue ?? ''}
            onValueChange={(v) => setSameRate(l, v)}
            aria-label={`Line ${nos[i]} same rate`}
          />
          <div className="text-muted-foreground mt-1 flex items-center justify-end gap-1.5 text-xs">
            {sameRateSwitch(l, true)}
            Same for all
          </div>
        </td>
        <td className={`${COL.amount} text-right`}>
          {g.rows.length > 0 && (
            <div className="flex flex-col items-end pt-0.5 leading-snug">
              <span className="text-muted-foreground text-xs">Total</span>
              <span className="text-foreground text-sm font-medium tabular-nums">₹ {inr(g.amount)}</span>
              {g.qty && g.qtyAll > 0 && g.amount > 0 && (
                <span className="text-muted-foreground text-xs tabular-nums">
                  avg ₹{inr(g.amount / g.qtyAll)} / {unit}
                </span>
              )}
            </div>
          )}
        </td>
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
              onClick={() => removeLine(l.key)}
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
  const colourRow = (l: Line, j: number, cls: string) => {
    // One expected rate for every colour (its line's switch): shown here, set on the line.
    const sameForAll = Boolean(lines.find((h) => h.parentItemId === l.groupOf && !h.itemId)?.sameRate)
    return (
    <tr key={l.key} data-grid-row className={ROW}>
      <td className={COL.num} />
      <td className={`${COL.itemDesc} !py-0`}>
        <div className="border-primary/50 flex items-start gap-3 border-l-2 py-2 pl-3">
          <div className="flex w-52 shrink-0 items-center gap-1.5 pt-1.5">
            <Dot name={items.find((x) => x.id === l.itemId)?.color ?? colourWords(l)} />
            <span className="border-primary/40 bg-primary/10 text-foreground rounded border px-2 py-0.5 text-xs font-semibold">{colourWords(l)}</span>
            <span className="text-muted-foreground truncate font-mono text-xs">{items.find((x) => x.id === l.itemId)?.code}</span>
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <input
              value={l.description}
              onChange={(e) => setLine(l.key, { description: e.target.value })}
              placeholder="Colour note (optional)"
              className={cls}
              aria-label={`${rowLabel(j)} description`}
            />
            {l.mrNumber && <p className="text-primary font-mono text-xs">{l.mrNumber}</p>}
          </div>
        </div>
      </td>
      <td className={COL.qty}>{qtyBox(l, j, cls)}</td>
      <td className={COL.rate}>
        {sameForAll ? (
          <div className="flex h-9 flex-col items-end justify-center pr-2.5 leading-snug">
            <span className="text-foreground text-sm tabular-nums">{String(l.expectedRate).trim() !== '' ? inr(num(l.expectedRate)) : '—'}</span>
            <span className="text-muted-foreground text-xs">same for all</span>
          </div>
        ) : (
          rateBox(l, j, cls)
        )}
      </td>
      <td className={COL.amount}>
        <div className="flex h-9 items-center justify-end font-medium tabular-nums">{inr(num(l.qty) * num(l.expectedRate))}</div>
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

  /** An item without colours: one row, the same columns. */
  const plainRow = (l: Line, i: number, cls: string) => (
    <tr key={l.key} data-grid-row className={ROW}>
      <td className={COL.num}>
        <div className="text-foreground flex h-9 items-center justify-center text-sm font-semibold tabular-nums">{nos[i]}</div>
      </td>
      <td className={COL.itemDesc}>
        {pickers(l, i, cls)}
        {(shadeOf(l) || l.mrNumber) && (
          <p className="text-muted-foreground mt-1 text-xs">{[shadeOf(l), l.mrNumber ? `against indent ${l.mrNumber}` : ''].filter(Boolean).join(' · ')}</p>
        )}
        {l.itemId && <div className="mt-1.5">{descBox(l, i, cls)}</div>}
      </td>
      <td className={COL.qty}>{qtyBox(l, i, cls)}</td>
      <td className={COL.rate}>{rateBox(l, i, cls)}</td>
      <td className={COL.amount}>
        <div className="flex h-9 items-center justify-end font-medium tabular-nums">{inr(num(l.qty) * num(l.expectedRate))}</div>
      </td>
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
            onClick={() => removeLine(l.key)}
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

  /** "+ Add new item" from a row's Item code or Item name list: code-looking text starts the code. */
  const openNewItem = (row: Line, typed: string, from: 'code' | 'name') => {
    const text = typed.trim()
    const looksLikeCode = from === 'code' && text !== '' && !/\s/.test(text) && /[\d-]/.test(text)
    setNewItemSeed(looksLikeCode ? { code: text.toUpperCase() } : text ? { name: text } : {})
    setNewItemFor(row)
  }

  /* A row's category, subcategory, item code and item boxes, the same on a desk and a phone. */
  const categoryBox = (l: Line, i: number, cls: string) => (
    <SmartSelect value={l.categoryId} onChange={(e) => narrow(l.key, { categoryId: e.target.value })} className={cls} aria-label={`${rowLabel(i)} category`}>
      <option value="">All categories</option>
      {topCategories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </SmartSelect>
  )
  const subcategoryBox = (l: Line, i: number, cls: string) => (
    <SmartSelect
      value={l.subcategoryId}
      onChange={(e) => narrow(l.key, { subcategoryId: e.target.value })}
      disabled={subsOf(l.categoryId).length === 0}
      className={cls}
      aria-label={`${rowLabel(i)} subcategory`}
    >
      <option value="">{subsOf(l.categoryId).length === 0 ? 'None' : 'All'}</option>
      {subsOf(l.categoryId).map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </SmartSelect>
  )
  // "+ Add new item" at the foot of both lists, on a row with no item yet (8 Dec 2026, as on the order).
  const mayAddItem = (l: Line) => !l.itemId && !l.parentItemId && can('masters', 'create')
  const codeBox = (l: Line, i: number, cls: string) => (
    <SmartSelect
      value={l.itemId || pidOf(l.parentItemId) || ''}
      onChange={(e) => pickItem(l.key, e.target.value)}
      disabled={loadingRefs}
      className={cls}
      aria-label={`${rowLabel(i)} item code`}
      onCreate={mayAddItem(l) ? (typed) => openNewItem(l, typed, 'code') : undefined}
      createNoun="item"
    >
      <option value="">Item code</option>
      {itemsFor(l).map((it) => (
        <option key={it.id} value={it.id} data-sub={withShade(it.name, it)}>
          {it.code}
        </option>
      ))}
    </SmartSelect>
  )
  const itemBox = (l: Line, i: number, cls: string) => (
    <SmartSelect
      value={l.itemId || pidOf(l.parentItemId) || ''}
      onChange={(e) => pickItem(l.key, e.target.value)}
      disabled={loadingRefs}
      className={cls}
      aria-label={`${rowLabel(i)} item`}
      onCreate={mayAddItem(l) ? (typed) => openNewItem(l, typed, 'name') : undefined}
      createNoun="item"
    >
      <option value="">{loadingRefs ? 'Loading…' : 'Choose an item…'}</option>
      {(l.itemId ? items.filter((it) => it.id === l.itemId) : l.parentItemId ? parentItems.filter((it) => it.id === pidOf(l.parentItemId)) : itemsFor(l)).map((it) => (
        <option key={it.id} value={it.id} data-sub={withShade(it.code, it)}>
          {it.name}
        </option>
      ))}
    </SmartSelect>
  )

  /**
   * Narrowing the category, which can invalidate the item already chosen.
   *
   * The item is cleared only when it genuinely no longer belongs under what was
   * picked. Clearing it on every change would punish a buyer who chose the item
   * first and then set the category to match — which is the commoner way round,
   * because the code is what is on the indent slip in their hand.
   */
  const narrow = useCallback(
    (key: string, patch: { categoryId?: string; subcategoryId?: string }) => {
      setLines((prev) =>
        prev.map((l) => {
          if (l.key !== key) return l
          const next = { ...l, ...patch }
          if (patch.categoryId !== undefined) next.subcategoryId = ''
          const want = next.subcategoryId || next.categoryId
          if (want && next.itemId) {
            const item = items.find((i) => i.id === next.itemId)
            const ids = new Set([
              want,
              ...categories.filter((c) => c.parentId === want).map((c) => c.id),
            ])
            if (!item?.category || !ids.has(item.category.id)) {
              // The item's master rate goes with it; a rate typed by hand stays.
              if (rateUntouched(l, items)) next.expectedRate = ''
              next.itemId = ''
              next.codeText = ''
              next.uom = ''
            }
          }
          return next
        })
      )
    },
    [items, categories]
  )

  /*
   * Lines taken off the indent list.
   *
   * The same picker the order form uses, because it answers the same question —
   * what has production asked for that nobody has bought. Taking them onto an
   * enquiry rather than straight onto an order is the honest route when the
   * rate is not known: the request keeps its link to the job through
   * `mrLineId`, and that travels on to the order when one is raised.
   *
   * Blank rows already on the form are cleared out first: the form opens with
   * one empty row, and keeping it would leave a row with no item on an enquiry
   * somebody is about to raise — which the footer then refuses to save,
   * pointing at a row they never typed in.
   */
  const takeIndent = useCallback(
    (picks: IndentPick[]) => {
      setIndentOpen(false)
      setLines((prev) => withGroups([
        ...prev.filter((l) => l.itemId || l.parentItemId),
        ...picks.map((p) => {
          const cat = categories.find(
            (c) => c.id === (p.row.item as { category?: { id: string } }).category?.id
          )
          return {
            key: nextKey(),
            id: null,
            itemId: p.row.item.id,
            codeText: p.row.item.code,
            categoryId: cat?.parentId ?? cat?.id ?? '',
            subcategoryId: cat?.parentId ? cat.id : '',
            // The indent is in pieces; asked in the usual pack, in whole packs (30 pcs in boxes of 20: 2).
            ...(() => {
              const pack = items.find((it) => it.id === p.row.item.id)?.buyUnits?.find((u) => u.isDefault)
              return {
                qty: String(pack ? packsFor(p.qty, Number(pack.factor), pack.uom.decimalPlaces ?? 0) : p.qty),
                uomId: pack?.uom.id ?? null,
              }
            })(),
            uom: p.row.item.uom?.symbol ?? '',
            // At the item master's rate, in the pack it is asked in (10 Dec 2026).
            expectedRate: (() => {
              const it = items.find((x) => x.id === p.row.item.id)
              return masterRateOf(it, defaultPackOf(it))
            })(),
            description: '',
            mrLineId: p.row.mrLineId,
            mrNumber: p.row.mrNumber,
          }
        }),
      ]))
      const taken = [...indentRows.filter((r) => !picks.some((p) => p.row.mrLineId === r.mrLineId)), ...picks.map((p) => p.row)]
      setIndentRows(taken)
      if (!reference.trim() || reference === autoReference) {
        const text = indentReference(taken)
        setReference(text)
        setAutoReference(text)
      }
    },
    [categories, indentRows, reference, autoReference]
  )

  /*
   * Every heading row's colours, loaded once; on a reopened enquiry or a line
   * an indent made, its ticks worked out from the colour rows under it; a
   * colour row that came without its line put with its fabric (8 Dec 2026).
   */
  useEffect(() => {
    if (lines.some((l) => l.itemId && !l.groupOf && items.find((it) => it.id === l.itemId)?.parentItemId)) {
      setLines((prev) => withGroups(prev))
      return
    }
    for (const h of lines) {
      if (!isHead(h)) continue
      const p = h.parentItemId!
      const info = groupInfo[pidOf(p)]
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
  }, [lines, groupInfo, items])

  /* The last rate of each colour of a fabric on the enquiry, for its colour list: one request for all of them. */
  useEffect(() => {
    const ids = Object.values(groupInfo)
      .flatMap((g) => g.variants.filter((v) => v.isActive).map((v) => v.id))
      .filter((id) => !lastAsked.current.has(id))
    if (!ids.length) return
    for (const id of ids) lastAsked.current.add(id)
    void api
      .post<{ data: Record<string, { unitRate: string | number; ratePerPiece?: number; poDate: string | null } | null> }>('/purchase/last-rates', { itemIds: ids })
      .then((res) => setLastRates((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, res.data[id] ?? null])) })))
      .catch(() => setLastRates((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, null])) })))
  }, [groupInfo])

  const estimate = useMemo(
    () => lines.reduce((t, l) => t + num(l.qty) * num(l.expectedRate), 0),
    [lines]
  )

  const problems = useMemo(() => {
    const out: string[] = []
    if (lines.length === 0) out.push('Add at least one item')
    if (lines.some((l) => !l.itemId && !isHead(l))) out.push('Every line needs an item')
    const bare = lines.findIndex((l) => isHead(l) && !lines.some((x) => x.groupOf === l.parentItemId))
    if (bare >= 0) out.push(`Line ${lineNumbers(lines)[bare]}: tick at least one colour, or remove the line`)
    if (lines.some((l) => !isHead(l) && num(l.qty) <= 0)) out.push('Every line needs a quantity above zero')
    const half = lines.findIndex((l) => !isHead(l) && lineQtyProblem(l))
    if (half >= 0) out.push(`Row ${half + 1}: ${lineQtyProblem(lines[half])}`)
    if (requiredDate && enquiryDate && requiredDate < enquiryDate) {
      out.push('The date needed cannot be before the enquiry date')
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, requiredDate, enquiryDate, qtyRules.places])

  const save = useCallback(async () => {
    if (problems.length) return
    setSaving(true)
    setError(null)

    const payload = {
      enquiryDate,
      requiredDate: requiredDate || null,
      locationId: locationId || null,
      reference: reference.trim() || null,
      notes: notes.trim() || null,
      terms: terms.trim() || null,
      remark: remark.trim() || null,
      lines: lines.filter((l) => !isHead(l)).map((l) => ({
        // Sent only when the line already exists, so the server can tell a
        // corrected line from a replaced one — and its guard on what has been
        // ordered has something to match against.
        ...(l.id ? { id: l.id } : {}),
        itemId: l.itemId,
        description: l.description.trim() || null,
        qty: num(l.qty),
        // The pack it is asked in; the server knows its size.
        uomId: l.uomId,
        expectedRate: l.expectedRate === '' ? null : num(l.expectedRate),
        mrLineId: l.mrLineId,
      })),
      ...(editing ? {} : { supplierIds }),
    }

    try {
      if (record) {
        const res = await api.patch<{ data: EnquiryRecord }>(
          '/purchase/enquiries/' + record.id,
          payload
        )
        onSaved(res.data.enquiryNumber + ' updated.', res.data.id)
      } else {
        const res = await api.post<{ data: EnquiryRecord }>('/purchase/enquiries', payload)
        // Files chosen before the enquiry existed have somewhere to go now.
        const pending = await filesRef.current?.uploadPending(res.data.id)
        onSaved(
          res.data.enquiryNumber +
            ' raised' +
            (supplierIds.length
              ? ' for ' + supplierIds.length + ' supplier' + (supplierIds.length > 1 ? 's' : '')
              : '') +
            '.' +
            (pending?.failed.length
              ? ' These files did not send: ' + pending.failed.join(', ')
              : ''),
          res.data.id
        )
      }
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save the enquiry.'))
    } finally {
      setSaving(false)
    }
  }, [
    problems,
    enquiryDate,
    requiredDate,
    locationId,
    reference,
    notes,
    terms,
    remark,
    lines,
    supplierIds,
    editing,
    record,
    onSaved,
  ])

  /*
   * Preview, then Confirm & Save (5 Dec 2026). Raise enquiry / Save changes
   * (and Ctrl+S) check the form as before, then show the requisition as it
   * will print; only Confirm & Save in that window runs `save` above.
   */
  const preview = usePreviewConfirm()
  const [sheetParts, setSheetParts] = useState<SheetParts | null>(null)

  /*
   * What the sheet needs that the form does not hold, fetched once and kept.
   *
   * A saved enquiry's suppliers and its author come from its own print
   * payload — the form cannot change either — so the preview names exactly
   * whom the printed copies will. A new one is prepared by whoever is signed
   * in. Started when the form opens, so Save does not wait on it; a failure
   * is not kept, and leaves a gap on the preview rather than refusing it.
   */
  const loads = useRef<{
    printed?: Promise<SheetParts | null>
    me?: Promise<SheetParts['preparedBy']>
    addresses: Map<string, Promise<SupplierAddress | null>>
  }>({ addresses: new Map() })
  const recordId = record?.id
  const loadPrinted = useCallback(() => {
    const cache = loads.current
    if (!recordId) return Promise.resolve(null)
    cache.printed ??= api
      .get<{ data: PurchaseEnquiryPrintData }>('/purchase/enquiries/' + recordId + '/print')
      .then((res) => ({ recipients: res.data.recipients, preparedBy: res.data.preparedBy }))
      .catch(() => {
        cache.printed = undefined
        return null
      })
    return cache.printed
  }, [recordId])
  const loadMe = useCallback(() => {
    const cache = loads.current
    cache.me ??= api
      .get<{ user: { name: string; phone?: string | null; email?: string | null } }>('/auth/me')
      .then((res) => ({ name: res.user.name, phone: res.user.phone ?? null, email: res.user.email ?? null }))
      .catch(() => {
        cache.me = undefined
        const u = currentUser() as { name?: string; email?: string | null } | null
        return u?.name ? { name: u.name, phone: null, email: u.email ?? null } : null
      })
    return cache.me
  }, [])
  useEffect(() => {
    void (recordId ? loadPrinted() : loadMe())
  }, [recordId, loadPrinted, loadMe])

  /**
   * Whom each copy goes to, and who prepared it — as the print endpoint reads
   * them: a supplier's own address, or his default address row when he keeps
   * it there instead.
   */
  const gatherSheetParts = useCallback(async (): Promise<SheetParts> => {
    const asPrinted = (key: string, s: Supplier, alt: SupplierAddress | null): EnquiryRecipient => ({
      quoteId: key,
      code: s.code,
      name: s.name,
      phone: s.phone ?? null,
      email: s.email ?? null,
      gstin: s.gstin ?? null,
      address: s.address ?? alt?.address ?? null,
      city: s.city ?? alt?.city ?? null,
      state: s.state ?? alt?.state ?? null,
      stateCode: s.stateCode ?? alt?.stateCode ?? null,
      pincode: s.pincode ?? alt?.pincode ?? null,
    })
    if (record) {
      const printed = await loadPrinted()
      if (printed) return printed
      // Its print payload could not be had: what the form and the masters hold.
      return {
        recipients: record.quotes.map((q) =>
          asPrinted(q.id, suppliers.find((s) => s.id === q.supplierId) ?? q.supplier, null)
        ),
        preparedBy: record.createdBy ? { name: record.createdBy.name, phone: null, email: null } : null,
      }
    }
    const cache = loads.current
    const chosen = supplierIds
      .map((id) => suppliers.find((s) => s.id === id))
      .filter((s): s is Supplier => Boolean(s))
    const [recipients, preparedBy] = await Promise.all([
      Promise.all(
        chosen.map(async (s) => {
          if (s.address) return asPrinted(s.id, s, null)
          let row = cache.addresses.get(s.id)
          if (!row) {
            row = api
              .get<{ data: SupplierAddress[] }>('/masters/suppliers/' + s.id + '/addresses')
              .then((res) => res.data[0] ?? null)
              .catch(() => {
                cache.addresses.delete(s.id)
                return null
              })
            cache.addresses.set(s.id, row)
          }
          return asPrinted(s.id, s, await row)
        })
      ),
      loadMe(),
    ])
    return { recipients, preparedBy }
  }, [record, suppliers, supplierIds, loadPrinted, loadMe])

  /** Save, as the buttons and Ctrl+S press it: the form's own checks, then the preview. */
  const opening = useRef(false)
  const openPreview = async () => {
    if (problems.length || opening.current) return
    opening.current = true
    try {
      setSheetParts(await gatherSheetParts())
      preview.open()
    } finally {
      opening.current = false
    }
  }

  /**
   * The form as it stands, in the shape `GET /purchase/enquiries/:id/print`
   * returns: the lines as `save` sends them, each stored in the item's own
   * unit with the pack it was asked in beside it (toStock on the server), the
   * HSN off the item as the server copies it, and no number until one is given.
   */
  const buildPreview = (header: PrintHeader): PurchaseEnquiryPrintData => {
    const shipTo = warehouses.find((w) => w.id === locationId)
    return {
      company: header.company,
      template: header.template,
      enquiry: {
        enquiryNumber: record?.enquiryNumber ?? PREVIEW_NUMBER,
        enquiryDate,
        requiredDate: requiredDate || null,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
        terms: terms.trim() || null,
        lines: lines.filter((l) => !isHead(l)).map((l) => {
          const item =
            items.find((it) => it.id === l.itemId) ?? record?.lines.find((rl) => rl.itemId === l.itemId)?.item
          const pack = packOfLine(l)
          const factor = pack ? Number(pack.factor) || 1 : 1
          return {
            id: l.key,
            description: l.description.trim() || null,
            hsnCode: item?.hsnCode ?? null,
            qty: String(Math.round(num(l.qty) * factor * 1000) / 1000),
            uomFactor: factor,
            uom: pack ? { id: pack.uom.id, symbol: pack.uom.symbol } : null,
            item: { ...item, code: item?.code ?? l.codeText, name: item?.name ?? '', uom: item?.uom ?? null },
          }
        }),
      },
      recipients: sheetParts?.recipients ?? [],
      shipTo: shipTo ? { name: shipTo.name, address: shipTo.address ?? null } : null,
      // Settings → Documents' Bill To, sent with the letterhead.
      billTo: header.billTo ?? null,
      preparedBy: sheetParts?.preparedBy ?? null,
    }
  }
  const copies = sheetParts?.recipients.length ?? 0

  /** Escape closes this window only — not the ones behind it. */
  useEscape(() => {
    if (!saving) onClose()
  })
  // The page behind does not scroll; Tab goes round inside, and focus goes
  // back to the button that opened it.
  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)

  return createPortal(
    /* The module's own shell: offset past the sidebar so the menu stays
      reachable, full height, and `po-form purchase-sheet` so the labels and the
      white boxes match the order (21 Dec 2026, the owner's reference). */
    <div className="fixed inset-0 z-40 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div
        ref={dialogRef}
        className="glass-card po-form purchase-sheet flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="enquiry-dialog-title"
      >
        {/* The same chrome the order, receipt, bill and payment forms wear. */}
        <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <FileText size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2
                id="enquiry-dialog-title"
                className="text-foreground truncate text-xl font-semibold tracking-tight"
              >
                {editing ? 'Correct ' + record!.enquiryNumber : 'New Purchase Enquiry'}
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {editing
                  ? 'Quantities the suppliers have already been asked about. Rates they quoted are kept.'
                  : 'Quantities now, prices when they answer. The number is allotted on save.'}
              </p>
            </div>
          </div>
          {/* Only the ✕ up here, as on the order: the ways to save are at the foot. */}
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="sheet-body flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          <Section icon={FileText} title="Purchase Enquiry Details">
            {/* As the order's details (21 Dec 2026, the owner's reference): four
              across at a desk, two on a tablet, one on a phone; the dates
              first, then where it goes and how it is referred to. */}
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="form-label" htmlFor="enq-date">
                  Enquiry date
                </label>
                <input
                  id="enq-date"
                  type="date"
                  value={enquiryDate}
                  onChange={(e) => setEnquiryDate(e.target.value)}
                  className="form-input"
                />
              </div>
              <div>
                <label className="form-label" htmlFor="enq-needed">
                  Needed by
                </label>
                <input
                  id="enq-needed"
                  type="date"
                  value={requiredDate}
                  onChange={(e) => setRequiredDate(e.target.value)}
                  className="form-input"
                />
              </div>
              <div>
                <label className="form-label" htmlFor="enq-location">
                  Location
                </label>
                <div className="relative">
                  <MapPin
                    size={14}
                    className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                  />
                  <SmartSelect
                    id="enq-location"
                    value={locationId}
                    onChange={(e) => setLocationId(e.target.value)}
                    className="form-input pl-9"
                    onCreate={can('masters', 'create') ? (typed) => setNewLocation(typed) : undefined}
                    createNoun="location"
                  >
                    <option value="">Head office</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </SmartSelect>
                </div>
                {/* A location not in the list (8 Dec 2026, as on the order): the Warehouses form over
                  this enquiry; saved, it joins the list and is picked. */}
                <MasterFormDialog<Warehouse & { isActive?: boolean }>
                  open={newLocation !== null}
                  onClose={() => setNewLocation(null)}
                  onSaved={() => {}}
                  onCreated={(row) => {
                    if (row.isActive === false) return
                    setWarehouses((prev) => [...prev.filter((w) => w.id !== row.id), row].sort((x, y) => x.name.localeCompare(y.name)))
                    setLocationId(row.id)
                  }}
                  resource="warehouses"
                  fields={warehouseFormFields}
                  initialValues={newLocation ? { name: newLocation } : undefined}
                  title="Location (warehouse / store)"
                  stacked
                />
              </div>
              <div>
                <label className="form-label" htmlFor="enq-no">
                  Enquiry No
                </label>
                {/* Read-only, and said so. The number is allotted by the server
                  on save so two people raising an enquiry at the same moment
                  cannot be handed the same one. */}
                <input
                  id="enq-no"
                  value={record?.enquiryNumber ?? 'Allotted on save'}
                  readOnly
                  disabled
                  className="form-input font-mono"
                />
              </div>
              <div>
                <label className="form-label" htmlFor="enq-ref">
                  Reference
                </label>
                <div className="relative">
                  <FileText
                    size={14}
                    className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                  />
                  <input
                    id="enq-ref"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="Job no, indent slip, your own reference"
                  className="form-input pl-9"
                  />
                </div>
              </div>
              <div>
                <label className="form-label" htmlFor="enq-remark">
                  Remark
                </label>
                <div className="relative">
                  <MessageSquare
                    size={14}
                    className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                  />
                  <input
                    id="enq-remark"
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  placeholder="Internal — never printed"
                  className="form-input pl-9"
                  />
                </div>
              </div>
            </div>
          </Section>

          <Section
            icon={Package}
            title="Item Details"
            actions={
              // As on the order: the indent on the items bar, the new row under the table.
              <button
                type="button"
                onClick={() => setIndentOpen(true)}
                className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors"
                title="What production has asked for and nobody has ordered yet"
              >
                <ClipboardList size={14} /> Select from indent
              </button>
            }
          >
            {lines.length === 0 ? (
              <div className="border-border/70 rounded-lg border border-dashed p-6 text-center">
                <p className="text-muted-foreground text-sm">Nothing on the enquiry yet.</p>
                <p className="text-muted-foreground mt-1 text-xs">
                  Take the lines off an indent, or add them by hand.
                </p>
              </div>
            ) : (
              /* A fixed-width table, sized like the order form's.
                 `table-fixed` with a declared width per column, and a `min-w`
                 that is their sum — so a narrow screen scrolls sideways rather
                 than crushing eight columns into whatever it has, and every row
                 lines up with the header above it whatever is typed in it.
                 The previous layout let the cells size themselves, which put
                 the code box at 140px of a 1600px row and stacked three
                 full-width dropdowns in the cell beside it.

                 On a phone the same lines are cards instead: one field under
                 the next, so the quantity is reached by scrolling down, not by
                 dragging the table sideways. Same state, same handlers. */
              <>
                {/* Phone: one card per line; a fabric's colours inside its card. */}
                <div className="space-y-3 sm:hidden">
                  {lines.map((l, i) => {
                    if (l.groupOf && headOf(l) >= 0) return null
                    const fieldLabel = 'text-muted-foreground text-[10px] font-semibold uppercase tracking-wider'
                    const head = isHead(l)
                    return (
                      <div key={l.key} className="border-border bg-card rounded-lg border p-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-muted-foreground text-xs font-semibold tabular-nums">Line {nos[i]}</span>
                          <button type="button" onClick={() => removeLine(l.key)} className="btn-ghost p-1 text-red-400" aria-label={`Remove row ${nos[i] ?? i + 1}`}>
                            <Trash2 size={13} />
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <label className={fieldLabel}>Category</label>
                            {categoryBox(l, i, 'form-input h-9 w-full')}
                          </div>
                          <div className="space-y-1">
                            <label className={fieldLabel}>Subcategory</label>
                            {subcategoryBox(l, i, 'form-input h-9 w-full')}
                          </div>
                        </div>
                        <div className="mt-2 space-y-1">
                          <label className={fieldLabel}>Item</label>
                          {itemBox(l, i, 'form-input h-9 w-full')}
                          {codeBox(l, i, 'form-input h-9 w-full font-mono')}
                          {shadeOf(l) && <p className="text-muted-foreground text-[10px]">{shadeOf(l)}</p>}
                          {l.mrNumber && <p className="text-muted-foreground text-[10px]">against indent {l.mrNumber}</p>}
                        </div>
                        {head ? (
                          fabricLine(l, i, true)
                        ) : (
                          <>
                            <div className="mt-2">{descBox(l, i, 'form-input h-9 w-full')}</div>
                            <div className="mt-2 grid grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <label className={fieldLabel}>Qty</label>
                                {qtyBox(l, i, 'form-input h-9 w-full')}
                              </div>
                              <div className="space-y-1">
                                <label className={fieldLabel}>Expected rate</label>
                                {rateBox(l, i, 'form-input h-9 w-full')}
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })}
                </div>

                {/* Desk: the structured grid (8 Dec 2026, the owner's image), as on the order —
                  # | Item & description | Quantity | Expected rate | Amount | actions; a fabric's
                  colours are rows under it, tied to it by a green bar. */}
                <div className="border-border bg-card hidden overflow-x-auto rounded-lg border sm:block">
                  <table className="sheet-table w-full min-w-[1160px] table-fixed border-collapse text-sm">
                    <thead>
                      <tr className="bg-secondary">
                        {[
                          ['#', `${COL.num} text-center`],
                          ['Item & description', COL.itemDesc],
                          ['Quantity', `${COL.qty} text-right`],
                          ['Expected rate', `${COL.rate} text-right`],
                          ['Amount', `${COL.amount} text-right`],
                          ['', COL.remove],
                        ].map(([label, cls], k) => (
                          <th
                            key={label + '-' + k}
                            className={`${cls} border-border text-muted-foreground border-b px-2 py-2 text-left align-bottom text-[10px] font-semibold uppercase tracking-wider`}
                          >
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody data-grid>
                      {lines.map((l, i) => {
                        const cls = 'form-input h-9 w-full px-2.5 text-xs'
                        if (l.groupOf && headOf(l) >= 0) return colourRow(l, i, cls)
                        if (isHead(l)) return fabricRow(l, i, cls)
                        return plainRow(l, i, cls)
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* Under the table, as on the order: a new row, and what the lines come to. */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={addLine}
                data-grid-add
                aria-keyshortcuts="Alt+A"
                title="Add item row (Alt+A)"
                className="text-primary border-primary/40 hover:bg-primary/10 focus:ring-ring inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors duration-200 focus:outline-none focus:ring-2"
              >
                <Plus size={14} /> Add item row
              </button>
              {/* Labelled an estimate every time it is shown: it is built from
                rates nobody has agreed to, and a bare total would read as a price. */}
              <p className="text-muted-foreground text-xs">
                <span className="text-foreground font-semibold">{lines.filter((l) => !l.groupOf && (l.itemId || l.parentItemId)).length}</span> items ·{' '}
                <span className="text-foreground font-semibold">{lines.filter((l) => l.itemId).length}</span> lines when printed · Estimate{' '}
                <span className="text-foreground font-semibold tabular-nums">
                  ₹ {estimate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>{' '}
                before tax · not a quotation
              </p>
            </div>
          </Section>

          {/* The three side panels in one row.
            None of them is the work — the items above are — and stacked they
            pushed the save buttons two screens down on a form whose commonest
            use is four lines and one supplier. Three across at a desk, two on a
            tablet, one on a phone. They are no longer foldable: a panel that is
            already a third of a row and open is quicker to read than a closed
            strip that has to be found and pressed first. */}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {!editing && (
              <Section
                icon={Truck}
                title="Suppliers to ask"
                summary={supplierIds.length ? supplierIds.length + ' chosen' : 'None yet'}
              >
                <p className="text-muted-foreground mb-2 text-xs">
                  Tick everybody you want a rate from. Asking two or three is what makes the
                  comparison worth reading — and you can add more once it is raised.
                </p>
                {/* Add new first, then search: a supplier the mill has never
                  dealt with is added here and ticked, without leaving the
                  enquiry. Ticked suppliers stay in view whatever is searched. */}
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  {can('masters', 'create') && (
                    <button
                      type="button"
                      className="btn-secondary h-8 px-2.5 text-xs"
                      onClick={() => setNewSupplier({ name: supplierQuery.trim() })}
                    >
                      <Plus size={13} />
                      {supplierQuery.trim() ? `Add “${supplierQuery.trim()}”` : 'Add new supplier'}
                    </button>
                  )}
                  <label className="relative min-w-[10rem] flex-1">
                    <Search
                      size={13}
                      className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                    />
                    <input
                      value={supplierQuery}
                      onChange={(e) => setSupplierQuery(e.target.value)}
                      placeholder="Search suppliers…"
                      className="form-input h-8 pl-8 text-xs"
                      aria-label="Search suppliers"
                    />
                  </label>
                </div>
                <div className="grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                  {shownSuppliers.length === 0 && supplierQuery.trim() && (
                    <p className="text-muted-foreground col-span-full px-1 py-2 text-xs">
                      No supplier matches “{supplierQuery.trim()}”.
                    </p>
                  )}
                  {shownSuppliers.map((s) => {
                    const on = supplierIds.includes(s.id)
                    return (
                      <label
                        key={s.id}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                          on
                            ? 'border-primary/40 bg-primary/5'
                            : 'border-border/70 hover:bg-secondary/40'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() =>
                            setSupplierIds((prev) =>
                              prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id]
                            )
                          }
                          className="accent-primary"
                        />
                        <span className="min-w-0 truncate">{s.name}</span>
                      </label>
                    )
                  })}
                </div>
                {/* The full supplier form, the same as Masters → Suppliers,
                  over this enquiry. Saved, the supplier joins the list ticked. */}
                <MasterFormDialog<Supplier>
                  open={newSupplier !== null}
                  onClose={() => setNewSupplier(null)}
                  onSaved={() => {}}
                  onCreated={(row) => {
                    setSuppliers((prev) =>
                      [...prev.filter((p) => p.id !== row.id), row].sort((a, b) =>
                        a.name.localeCompare(b.name)
                      )
                    )
                    setSupplierIds((prev) => (prev.includes(row.id) ? prev : [...prev, row.id]))
                    setSupplierQuery('')
                  }}
                  resource="suppliers"
                  fields={supplierFormFields}
                  initialValues={newSupplier?.name ? { name: newSupplier.name } : undefined}
                  title="Supplier"
                  columns={4}
                  wide
                  stacked
                />
              </Section>
            )}

            <Section icon={Paperclip} title="Attachments">
              <p className="text-muted-foreground mb-2 text-xs">
                Drawings and specifications, which go to everybody asked. A supplier&rsquo;s own
                proforma invoice is filed against him when you record it, not here.
              </p>
              <AttachmentsBox
                ref={filesRef}
                basePath="/purchase/enquiries"
                linkBasePath="/purchase/enquiries/attachments"
                recordId={record?.id}
                filter={(a) => !(a as { quoteId?: string | null }).quoteId}
                onError={setError}
              />
            </Section>

            <Section icon={FileText} title="Notes and terms">
              <div className="space-y-3">
                <div>
                  <label className="form-label" htmlFor="enq-notes">
                    Notes to the suppliers
                  </label>
                  <textarea
                    id="enq-notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    rows={3}
                    className="form-input"
                    placeholder="Printed on their copies"
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="enq-terms">
                    Terms
                  </label>
                  <textarea
                    id="enq-terms"
                    value={terms}
                    onChange={(e) => setTerms(e.target.value)}
                    rows={3}
                    className="form-input"
                    placeholder="Printed on their copies"
                  />
                </div>
              </div>
            </Section>
          </div>
        </div>

        {/* The foot, as on the order: what is still missing, then the buttons, on the right. */}
        <div className="sheet-foot border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3.5">
          {problems.length > 0 && (
            <p className="text-muted-foreground mr-1 max-w-[320px] text-right text-xs">
              {problems[0]}
            </p>
          )}
          <button type="button" className="btn-secondary hidden sm:inline-flex" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void openPreview()}
            disabled={saving || problems.length > 0}
            className="btn-primary"
            data-hotkey="save"
            aria-keyshortcuts="Control+S Meta+S"
          >
            {saving ? <Loader2 size={15} className="animate-spin" /> : <SaveIcon size={15} />}
            {editing ? 'Save changes' : 'Raise enquiry'}
          </button>
        </div>
      </div>

      {newItemFor && (
        <NewItemDialog
          categories={categories}
          categoryId={newItemFor.categoryId}
          subcategoryId={newItemFor.subcategoryId}
          initialName={newItemSeed.name}
          initialCode={newItemSeed.code}
          onClose={() => setNewItemFor(null)}
          onCreated={(item) => {
            const row = newItemFor
            setNewItemFor(null)
            /*
             * Added to the list this form is holding as well as to the master.
             * Without it the item exists on the server and not in the dropdown,
             * and the row that asked for it still cannot select it — the master
             * list is fetched once, when the form opens.
             */
            setItems((prev) => [...prev, item as unknown as Item])
            const cat = categories.find((c) => c.id === item.category?.id)
            setLine(row.key, {
              itemId: item.id,
              codeText: item.code,
              uom: item.uom?.symbol ?? '',
              uomId: null,
              categoryId: cat?.parentId ?? cat?.id ?? '',
              subcategoryId: cat?.parentId ? cat.id : '',
              // Offered as the expected rate where the master carries one. It
              // is the mill's own figure, which is exactly what that column
              // holds — and it stays editable.
              ...(item.standardRate && Number(item.standardRate) > 0 && !row.expectedRate
                ? { expectedRate: String(Number(item.standardRate)) }
                : {}),
            })
          }}
        />
      )}

      {indentOpen && (
        <IndentItemsDialog
          onClose={() => setIndentOpen(false)}
          onAdd={takeIndent}
          alreadyPicked={new Set(lines.map((l) => l.mrLineId).filter(Boolean) as string[])}
        />
      )}

      <PreviewConfirmDialog
        preview={preview}
        docName="Purchase Enquiry"
        docType="ENQ"
        number={record?.enquiryNumber}
        actionNote={
          <>
            {record ? (
              <>
                Saving updates <span className="text-foreground font-medium">{record.enquiryNumber}</span>.
              </>
            ) : (
              'The enquiry number is given when you save.'
            )}
            {copies > 1 && ` One copy for each of the ${copies} suppliers, each with his own address.`}
          </>
        }
        onConfirm={() => save()}
      >
        {(header) => {
          const data = buildPreview(header)
          // Asked of several suppliers, it prints once for each, his own
          // address in the To block: the preview shows every copy.
          return data.recipients.length > 1 ? (
            data.recipients.map((r) => <PurchaseEnquiryDocument key={r.quoteId} data={data} picked={r.quoteId} />)
          ) : (
            <PurchaseEnquiryDocument data={data} />
          )
        }}
      </PreviewConfirmDialog>
    </div>,
    document.body
  )
}
