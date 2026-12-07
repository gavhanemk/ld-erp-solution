'use client'

import { packsFor } from '@ld-erp/shared'
import { useQtyRules } from '@/lib/qtyRules'
import { QtyProblem } from '@/components/ui/QtyProblem'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  ClipboardList,
  Copy,
  FileText,
  Loader2,
  MapPin,
  Package,
  Paperclip,
  Plus,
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
import { VariantGroupPicker, usedParameters, type GroupInfo } from '@/components/purchase/VariantGroupPicker'
import { cartesian, type Value } from '@/components/masters/variantCombos'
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
  qty: 'w-24',
  rate: 'w-28',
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

  const [lines, setLines] = useState<Line[]>(
    record
      ? record.lines.map((l) => ({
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
        }))
      : // Always one row to type into. An empty table has nowhere to start.
        [blank()]
  )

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
      <div className="text-muted-foreground mt-0.5 text-right text-[10px]">
        {item.buyUnits?.length ? (
          <select
            className="form-input h-6 w-full px-1 py-0 text-[10px]"
            value={l.uomId ?? ''}
            onChange={(e) => setLine(l.key, { uomId: e.target.value || null })}
            aria-label={`Row ${i + 1} unit`}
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
    setLines((prev) => {
      const head = prev.find((l) => l.key === key && isHead(l))
      const left = prev.filter((l) => l.key !== key && (!head || l.groupOf !== head.parentItemId))
      return left.length ? left : [blank()]
    })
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
      return [...prev.slice(0, index + 1), copy, ...prev.slice(index + 1)]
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
        setLine(key, { itemId: '', codeText: '', uom: '', uomId: null, parentItemId: undefined, picked: undefined })
        return
      }
      // An item made in colours and sizes: the row becomes its heading, with its colours and
      // sizes to tick; each combination ticked is a line under it.
      const parent = parentItems.find((p) => p.id === itemId)
      if (parent) {
        if (linesRef.current.some((l) => l.key !== key && l.parentItemId === itemId)) {
          setError(`${parent.name} is already on another row. Tick its colours and sizes there.`)
          return
        }
        const pcat = categories.find((c) => c.id === parent.category?.id)
        if (row?.parentItemId) dropGroup(row.parentItemId)
        setLine(key, {
          itemId: '',
          parentItemId: itemId,
          picked: {},
          codeText: parent.code,
          uom: '',
          uomId: null,
          categoryId: pcat?.parentId ?? pcat?.id ?? '',
          subcategoryId: pcat?.parentId ? pcat.id : '',
        })
        void loadGroup(itemId)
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
        uomId: item?.buyUnits?.find((u) => u.isDefault)?.uom.id ?? null,
        categoryId: cat?.parentId ?? cat?.id ?? '',
        subcategoryId: cat?.parentId ? cat.id : '',
      })
    },
    // loadGroup and dropGroup only call the API and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, parentItems, categories, setLine]
  )

  /** A parent's colours, sizes and variants (GET /masters/items/:id/variants). */
  const loadGroup = async (parentId: string) => {
    try {
      const r = await api.get<{ data: GroupInfo }>(`/masters/items/${parentId}/variants`)
      setGroupInfo((g) => ({ ...g, [parentId]: r.data }))
      return r.data
    } catch (err) {
      setGroupProblem((p) => ({ ...p, [parentId]: apiErrorMessage(err, 'Its colours and sizes could not be loaded.') }))
      return null
    }
  }

  /** A line on one variant, filled as picking that variant by hand fills a row. */
  const variantLine = (item: Item, parentId: string): Line => {
    const cat = categories.find((c) => c.id === item.category?.id)
    return {
      ...blank(),
      itemId: item.id,
      codeText: item.code,
      groupOf: parentId,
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
   * What is ticked on a heading row, put into lines (7 Dec 2026), as on the
   * order: one line per colour × size ticked, under the heading. A combination
   * the item is not made in yet is made on it first (Masters → Items, POST
   * variants) — the owner: a new colour or size goes to the item and the
   * master, then onto the enquiry. Unticking takes its lines off; a line
   * already on the enquiry is kept as it is.
   */
  const applyPicks = async (parentId: string, picked: Record<string, string[]>) => {
    setError(null)
    setGroupProblem((p) => ({ ...p, [parentId]: null }))
    setLines((prev) => prev.map((l) => (l.parentItemId === parentId && !l.itemId ? { ...l, picked } : l)))
    let info = groupInfo[parentId] ?? (await loadGroup(parentId))
    if (!info) return
    const params = usedParameters(info)
    const combos = cartesian(params, picked)
    const match = (c: Record<string, string>) => info!.variants.find((v) => params.every((p) => v.values[p.id]?.id === c[p.id]))
    const missing = combos.filter((c) => !match(c))
    const off = combos.map(match).filter((v): v is GroupInfo['variants'][number] => Boolean(v && !v.isActive))
    const fetched = new Map<string, Item>()
    if (missing.length || off.length) {
      const n = missing.length + off.length
      if (!can('masters', 'create')) {
        setGroupProblem((p) => ({ ...p, [parentId]: `${n} of the combinations ticked ${n === 1 ? 'is' : 'are'} not made for this item yet. Adding ${n === 1 ? 'it' : 'them'} needs Masters → create.` }))
      } else {
        setGroupBusy(parentId)
        try {
          const r = await api.post<{ data: GroupInfo }>(`/masters/items/${parentId}/variants`, {
            combinations: missing,
            switchOn: off.map((v) => v.id),
          })
          info = { parameters: r.data.parameters, variants: r.data.variants }
          setGroupInfo((g) => ({ ...g, [parentId]: info! }))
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
    const want = cartesian(params, picked)
      .map((c) => info!.variants.find((v) => v.isActive && params.every((p) => v.values[p.id]?.id === c[p.id])))
      .filter((v): v is GroupInfo['variants'][number] => Boolean(v))
      .map((v) => v.id)
    setLines((prev) => {
      const wanted = new Set(want)
      // Unticked: off the enquiry. Ticked and already on it (here or on its own row): kept as it is.
      let next = prev.filter((l) => l.groupOf !== parentId || wanted.has(l.itemId))
      next = next.map((l) => (wanted.has(l.itemId) && !l.groupOf ? { ...l, groupOf: parentId } : l))
      const have = new Set(next.map((l) => l.itemId))
      const add = want
        .filter((id) => !have.has(id))
        .map((id) => items.find((it) => it.id === id) ?? fetched.get(id))
        .filter((it): it is Item => Boolean(it))
        .map((it) => variantLine(it, parentId))
      if (!add.length) return next
      const head = next.findIndex((l) => l.parentItemId === parentId && !l.itemId)
      let at = head
      for (let i = head + 1; i < next.length && next[i].groupOf === parentId; i++) at = i
      return [...next.slice(0, at + 1), ...add, ...next.slice(at + 1)]
    })
  }

  /** A colour or size added from the row: into the master's list here, then ticked. */
  const valueAdded = (parentId: string, parameterId: string, v: Value) => {
    setGroupInfo((g) => {
      const info = g[parentId]
      if (!info) return g
      return { ...g, [parentId]: { ...info, parameters: info.parameters.map((p) => (p.id === parameterId ? { ...p, values: [...p.values, v] } : p)) } }
    })
    const head = lines.find((l) => l.parentItemId === parentId && !l.itemId)
    const picked = head?.picked ?? {}
    void applyPicks(parentId, { ...picked, [parameterId]: [...(picked[parameterId] ?? []), v.id] })
  }

  /** A heading row's colour & size pickers, under its item; none on any other row. */
  const groupPicker = (l: Line) =>
    isHead(l) ? (
      <VariantGroupPicker
        info={groupInfo[l.parentItemId!]}
        picked={l.picked ?? {}}
        onChange={(next) => void applyPicks(l.parentItemId!, next)}
        onValueAdded={(pid, v) => valueAdded(l.parentItemId!, pid, v)}
        busy={groupBusy === l.parentItemId}
        problem={groupProblem[l.parentItemId!] ?? null}
      />
    ) : null

  /** A line made from a heading row: its colour and size, in place of the category and item boxes. */
  const groupLabel = (l: Line) => {
    const it = items.find((x) => x.id === l.itemId)
    const words = [it?.color, it?.size].filter(Boolean).join(' · ')
    return (
      <div className="flex h-8 items-center gap-2 pl-2 text-xs">
        <span className="text-muted-foreground">↳</span>
        <span className="text-foreground font-semibold">{words || it?.name}</span>
        <span className="text-muted-foreground font-mono text-[10px]">{it?.code}</span>
      </div>
    )
  }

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
      setLines((prev) => [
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
            expectedRate: '',
            description: '',
            mrLineId: p.row.mrLineId,
            mrNumber: p.row.mrNumber,
          }
        }),
      ])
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

  const estimate = useMemo(
    () => lines.reduce((t, l) => t + num(l.qty) * num(l.expectedRate), 0),
    [lines]
  )

  const problems = useMemo(() => {
    const out: string[] = []
    if (lines.length === 0) out.push('Add at least one item')
    if (lines.some((l) => !l.itemId && !isHead(l))) out.push('Every line needs an item')
    const bare = lines.findIndex((l) => isHead(l) && !lines.some((x) => x.groupOf === l.parentItemId))
    if (bare >= 0) out.push(`Row ${bare + 1}: tick its colours and sizes`)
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
      reachable, full height, and `po-form` so the labels and fields match the
      order, bill and receipt forms rather than inventing a third look. */
    <div className="fixed inset-0 z-40 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div
        ref={dialogRef}
        className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="enquiry-dialog-title"
      >
        {/* The same chrome the order, receipt, bill and payment forms wear. */}
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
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
          <div className="flex shrink-0 items-center gap-2">
            {/* Desktop only, as on Receive goods: on a phone the footer
              already has it, and a second copy here squeezed the title to
              "New Pur…". */}
            <button
              type="button"
              className="btn-primary hidden md:inline-flex"
              onClick={() => void openPreview()}
              disabled={saving || problems.length > 0}
            >
              {saving && <Loader2 size={15} className="animate-spin" />}
              {editing ? 'Save changes' : 'Raise enquiry'}
            </button>
            <button onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {error && (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          {/* Said once, and small. An enquiry that reads like an order is the
            one way this document could do harm, so the line stays — but at the
            weight of a caption rather than a banner, because it is the same
            sentence every time and nobody needs it twice. */}
          <p className="text-muted-foreground text-[11px]">
            Nothing here commits the mill. No stock is expected, nothing is owed, and the indent
            this answers still shows as needing to be ordered until a purchase order is raised.
          </p>

          <Section icon={FileText} title="Basic Details">
            {/* Six short fields in one row at a desk, not two rows of three.
              Every one of them is a date, a code or a line — nothing here holds
              a sentence — so three columns spent half the width on whitespace
              and pushed the item table, which is the part being worked on,
              below the fold. Three columns on a tablet; on a phone, side by side only
              while each box is 160px or more — any narrower and the location and
              reference boxes clip to "Head offic" and "Job no, indent sli". */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-x-3 gap-y-2 md:grid-cols-3 xl:grid-cols-6">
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
              <div>
                <label className="form-label" htmlFor="enq-no">
                  Purchase Enquiry No.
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
                <label className="form-label" htmlFor="enq-date">
                  Enquiry Date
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
                <label className="form-label" htmlFor="enq-ref">
                  Reference
                </label>
                <input
                  id="enq-ref"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="Job no, indent slip, your own reference"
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
                <label className="form-label" htmlFor="enq-remark">
                  Remark
                </label>
                <input
                  id="enq-remark"
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  placeholder="Internal — never printed"
                  className="form-input"
                />
              </div>
            </div>
          </Section>

          <Section
            icon={Package}
            title="Items"
            actions={
              <>
                <button
                  type="button"
                  onClick={() => setIndentOpen(true)}
                  className="btn-ghost text-xs"
                  title="What production has asked for and nobody has ordered yet"
                >
                  <ClipboardList size={14} />
                  Select Items From Indent Items
                </button>
                <button
                  type="button"
                  onClick={addLine}
                  className="btn-ghost text-xs"
                  data-grid-add
                  aria-keyshortcuts="Alt+A"
                  title="Add line (Alt+A)"
                >
                  <Plus size={14} />
                  Add line
                </button>
              </>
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
                <div className="space-y-3 sm:hidden">
                  {lines.map((l, i) => {
                    const fieldLabel =
                      'text-muted-foreground text-[10px] font-semibold uppercase tracking-wider'
                    return (
                      <div key={l.key} className="border-border bg-card rounded-lg border p-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-muted-foreground text-xs font-semibold tabular-nums">
                            Line {i + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeLine(l.key)}
                            className="btn-ghost p-1 text-red-400"
                            aria-label={`Remove row ${i + 1}`}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>

                        {l.groupOf ? groupLabel(l) : (
                        <>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <label className={fieldLabel}>Category</label>
                            <SmartSelect
                              value={l.categoryId}
                              onChange={(e) => narrow(l.key, { categoryId: e.target.value })}
                              className="form-input h-9 w-full"
                              aria-label={`Row ${i + 1} category`}
                            >
                              <option value="">All</option>
                              {topCategories.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </SmartSelect>
                          </div>
                          <div className="space-y-1">
                            <label className={fieldLabel}>Subcategory</label>
                            <SmartSelect
                              value={l.subcategoryId}
                              onChange={(e) => narrow(l.key, { subcategoryId: e.target.value })}
                              disabled={subsOf(l.categoryId).length === 0}
                              className="form-input h-9 w-full"
                              aria-label={`Row ${i + 1} subcategory`}
                            >
                              <option value="">
                                {subsOf(l.categoryId).length === 0 ? 'None' : 'All'}
                              </option>
                              {subsOf(l.categoryId).map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </SmartSelect>
                          </div>
                        </div>

                        <div className="mt-2 space-y-1">
                          <label className={fieldLabel}>Item</label>
                          <SmartSelect
                            value={l.itemId || l.parentItemId || ''}
                            onChange={(e) => pickItem(l.key, e.target.value)}
                            disabled={loadingRefs}
                            className="form-input h-9 w-full"
                            aria-label={`Row ${i + 1} item`}
                          >
                            <option value="">{loadingRefs ? 'Loading…' : 'Items'}</option>
                            {/* A chosen item stands alone here — its code already decided it.
                                A new item is offered only on an empty row; on a chosen one it
                                would replace the item, code and all. */}
                            {!l.itemId && !l.parentItemId && <option value={ADD_NEW}>+ Add a new item…</option>}
                            {(l.itemId ? items.filter((it) => it.id === l.itemId) : l.parentItemId ? parentItems.filter((it) => it.id === l.parentItemId) : itemsFor(l)).map((it) => (
                              <option key={it.id} value={it.id} data-sub={withShade(it.code, it)}>
                                {it.name}
                              </option>
                            ))}
                          </SmartSelect>
                          {shadeOf(l) && (
                            <p className="text-muted-foreground text-[10px]">{shadeOf(l)}</p>
                          )}
                          {l.mrNumber && (
                            <p className="text-muted-foreground text-[10px]">
                              against indent {l.mrNumber}
                            </p>
                          )}
                        </div>

                        <div className="mt-2 space-y-1">
                          <label className={fieldLabel}>Item code</label>
                          <SmartSelect
                            value={l.itemId || l.parentItemId || ''}
                            onChange={(e) => pickItem(l.key, e.target.value)}
                            disabled={loadingRefs}
                            className="form-input h-9 w-full font-mono"
                            aria-label={`Row ${i + 1} item code`}
                          >
                            <option value="">Or pick by code</option>
                            {itemsFor(l).map((it) => (
                              <option key={it.id} value={it.id} data-sub={withShade(it.name, it)}>
                                {it.code}
                              </option>
                            ))}
                          </SmartSelect>
                          {groupPicker(l)}
                        </div>
                        </>
                        )}

                        {isHead(l) ? (
                          <p className="text-muted-foreground mt-2 text-[11px]">Quantity and expected rate go on each colour / size line below.</p>
                        ) : (
                        <>
                        <div className="mt-2 space-y-1">
                          <label className={fieldLabel}>Description</label>
                          <input
                            value={l.description}
                            onChange={(e) => setLine(l.key, { description: e.target.value })}
                            placeholder="If it differs"
                            className="form-input h-9 w-full"
                            aria-label={`Row ${i + 1} description`}
                          />
                        </div>

                        <div className="mt-2 grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <label className={fieldLabel}>Qty{l.uom ? ` (${l.uom})` : ''}</label>
                            <StepInput
                              decimals
                              value={l.qty}
                              onValueChange={(v) => setLine(l.key, { qty: v })}
                              className="form-input h-9 w-full text-right"
                              aria-label={`Row ${i + 1} quantity`}
                              aria-invalid={!!lineQtyProblem(l)}
                            />
                            {unitPicker(l, i)}
                            <QtyProblem text={lineQtyProblem(l)} />
                          </div>
                          <div className="space-y-1">
                            <label className={fieldLabel}>Expected rate</label>
                            <StepInput
                              decimals
                              value={l.expectedRate}
                              onValueChange={(v) => setLine(l.key, { expectedRate: v })}
                              placeholder="—"
                              className="form-input h-9 w-full text-right"
                              aria-label={`Row ${i + 1} expected rate`}
                            />
                          </div>
                        </div>
                        </>
                        )}
                      </div>
                    )
                  })}
                </div>

                <div className="border-border bg-card hidden overflow-x-auto rounded-lg border sm:block">
                  <table className="w-full min-w-[1000px] table-fixed border-collapse text-sm">
                    <thead>
                      <tr className="bg-secondary">
                        {[
                          ['#', COL.num, 'left'],
                          ['Category', COL.category, 'left'],
                          ['Item code', COL.code, 'left'],
                          ['Item', COL.item, 'left'],
                          ['Description', COL.description, 'left'],
                          ['Qty', COL.qty, 'right'],
                          ['Expected rate', COL.rate, 'right'],
                          ['', COL.remove, 'left'],
                        ].map(([label, width, align], i) => (
                          <th
                            key={label + '-' + i}
                            className={`${width} border-border text-muted-foreground border-b px-2 py-1.5 align-bottom text-[10px] font-semibold uppercase tracking-wider ${
                              align === 'right' ? 'text-right' : 'text-left'
                            }`}
                          >
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody data-grid>
                      {lines.map((l, i) => (
                        <tr key={l.key} data-grid-row className="border-border/60 border-b last:border-0">
                          <td className="text-muted-foreground px-2 py-1.5 align-top text-[11px]">
                            {i + 1}
                          </td>
                          {/* Category over subcategory, stacked in one column.
                          They are how a row finds its item, not part of the
                          enquiry — neither is sent to the server — and as two
                          full columns they took 256px of the row to narrow a
                          dropdown. The order form settled this the same way. */}
                          {l.groupOf ? (
                            <>
                              <td />
                              <td colSpan={2} className="px-2 py-1.5 align-top">
                                {groupLabel(l)}
                              </td>
                            </>
                          ) : (
                          <>
                          <td className="px-2 py-1.5 align-top">
                            <SmartSelect
                              value={l.categoryId}
                              onChange={(e) => narrow(l.key, { categoryId: e.target.value })}
                              className="form-input"
                              aria-label={`Row ${i + 1} category`}
                            >
                              <option value="">All categories</option>
                              {topCategories.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </SmartSelect>
                            <SmartSelect
                              value={l.subcategoryId}
                              onChange={(e) => narrow(l.key, { subcategoryId: e.target.value })}
                              disabled={subsOf(l.categoryId).length === 0}
                              className="form-input mt-1"
                              aria-label={`Row ${i + 1} subcategory`}
                            >
                              <option value="">
                                {subsOf(l.categoryId).length === 0 ? 'None' : 'All'}
                              </option>
                              {subsOf(l.categoryId).map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </SmartSelect>
                          </td>
                          {/* Second, and offering only what the category above it
                          holds. Still a box to type into — somebody who knows
                          the code should be able to type it and move on — but
                          the list behind it suggests only the codes in scope,
                          so the three controls narrow in one direction. */}
                          <td className="px-2 py-1.5 align-top">
                            {/* The same searchable dropdown as the rest of the
                              row: type a code or part of a name, each code
                              with its item's name under it. */}
                            <SmartSelect
                              value={l.itemId || l.parentItemId || ''}
                              onChange={(e) => pickItem(l.key, e.target.value)}
                              disabled={loadingRefs}
                              className="form-input font-mono"
                              aria-label={`Row ${i + 1} item code`}
                            >
                              <option value="">Items Code</option>
                              {itemsFor(l).map((it) => (
                                <option key={it.id} value={it.id} data-sub={withShade(it.name, it)}>
                                  {it.code}
                                </option>
                              ))}
                            </SmartSelect>
                          </td>
                          <td className="px-2 py-1.5 align-top">
                            <SmartSelect
                              value={l.itemId || l.parentItemId || ''}
                              onChange={(e) => pickItem(l.key, e.target.value)}
                              disabled={loadingRefs}
                              className="form-input"
                              aria-label={`Row ${i + 1} item`}
                            >
                              <option value="">{loadingRefs ? 'Loading…' : 'Items'}</option>
                              {/* A chosen item stands alone here — its code already decided it.
                                  A new item is offered only on an empty row. */}
                              {!l.itemId && !l.parentItemId && <option value={ADD_NEW}>+ Add a new item…</option>}
                              {(l.itemId ? items.filter((it) => it.id === l.itemId) : l.parentItemId ? parentItems.filter((it) => it.id === l.parentItemId) : itemsFor(l)).map((it) => (
                                <option key={it.id} value={it.id} data-sub={withShade(it.code, it)}>
                                  {it.name}
                                </option>
                              ))}
                            </SmartSelect>
                            {shadeOf(l) && (
                              <p className="text-muted-foreground mt-0.5 text-[10px]">{shadeOf(l)}</p>
                            )}
                            {l.mrNumber && (
                              <p className="text-muted-foreground mt-0.5 text-[10px]">
                                against indent {l.mrNumber}
                              </p>
                            )}
                            {groupPicker(l)}
                          </td>
                          </>
                          )}
                          {/* A heading row carries no figures of its own: each
                            ticked colour and size is its own line below it. */}
                          {isHead(l) ? (
                            <td colSpan={3} className="text-muted-foreground px-2 py-2 align-top text-[11px]">
                              Quantity and expected rate go on each colour / size line below.
                            </td>
                          ) : (
                          <>
                          <td className="px-2 py-1.5 align-top">
                            <input
                              value={l.description}
                              onChange={(e) => setLine(l.key, { description: e.target.value })}
                              placeholder="If it differs"
                              className="form-input"
                              aria-label={`Row ${i + 1} description`}
                            />
                          </td>
                          <td className="px-2 py-1.5 align-top">
                            <StepInput
                              decimals
                              value={l.qty}
                              onValueChange={(v) => setLine(l.key, { qty: v })}
                              className="form-input text-right"
                              aria-label={`Row ${i + 1} quantity`}
                              aria-invalid={!!lineQtyProblem(l)}
                            />
                            {unitPicker(l, i)}
                            <QtyProblem className="text-right" text={lineQtyProblem(l)} />
                          </td>
                          {/* Ours, not theirs. What a supplier quotes is recorded
                          against his PI number and never typed on this form. */}
                          <td className="px-2 py-1.5 align-top">
                            <StepInput
                              decimals
                              value={l.expectedRate}
                              onValueChange={(v) => setLine(l.key, { expectedRate: v })}
                              placeholder="—"
                              className="form-input text-right"
                              aria-label={`Row ${i + 1} expected rate`}
                            />
                          </td>
                          </>
                          )}
                          <td className="px-2 py-1.5 align-top">
                            <div className="flex items-center">
                              <button
                                type="button"
                                onClick={() => removeLine(l.key)}
                                className="btn-ghost p-1 text-red-400"
                                aria-label={`Remove row ${i + 1}`}
                                aria-keyshortcuts="Alt+Delete"
                                data-grid-remove
                              >
                                <Trash2 size={13} />
                              </button>
                              {!isHead(l) && <button
                                type="button"
                                className="btn-ghost text-muted-foreground hover:text-primary p-1"
                                onClick={() => copyLine(i)}
                                aria-label={`Copy row ${i + 1}`}
                                title="Copy this line (Alt+C)"
                                aria-keyshortcuts="Alt+C"
                                data-grid-copy
                              >
                                <Copy size={13} />
                              </button>}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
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

        <div className="border-border flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-5 py-3.5">
          <div className="min-w-0">
            {/* Labelled an estimate every time it is shown. It is built from
              rates nobody has agreed to, and a bare total here would read as a
              price. */}
            <p className="text-muted-foreground text-[11px]">Our own estimate</p>
            <p className="text-foreground text-sm font-semibold tabular-nums">
              ₹
              {estimate.toLocaleString('en-IN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
              <span className="text-muted-foreground ml-1.5 text-[11px] font-normal">
                before tax · not a quotation
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {problems.length > 0 && (
              <p className="text-muted-foreground max-w-[280px] text-right text-[11px]">
                {problems[0]}
              </p>
            )}
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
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
              {saving && <Loader2 size={15} className="animate-spin" />}
              {editing ? 'Save changes' : 'Raise enquiry'}
            </button>
          </div>
        </div>
      </div>

      {newItemFor && (
        <NewItemDialog
          categories={categories}
          categoryId={newItemFor.categoryId}
          subcategoryId={newItemFor.subcategoryId}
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
