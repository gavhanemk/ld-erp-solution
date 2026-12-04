'use client'

import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, Loader2, AlertCircle, Plus, Trash2, Copy, PackageOpen, FileText, Truck, Boxes, Save, Send, ScanBarcode, Info } from 'lucide-react'
import { api, ApiError, apiErrorMessage, can, currentUser, masterResource } from '@/lib/api'
import { everyItem, isExpenseItem, itemShade, type ShadeFields } from '@/lib/items'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { CustomerRollsEditor, isFilled, rollsTotal, type RollDraft } from './CustomerRollsEditor'
import { HandOverQcPrompt } from './HandOverQcPrompt'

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
 */

interface Option {
  id: string
  name: string
  code?: string
}

interface Category {
  id: string
  name: string
  parentId?: string | null
  parent?: { id: string; name: string } | null
}

interface ItemOption extends Option, ShadeFields {
  uom?: { symbol: string } | null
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
  /** "Lot / marking": the lot number or marking on their rolls or bales. */
  markings: string
  /** "Rate on their challan": the value per unit their own challan gives, carried onto any job-work challan sending it on. */
  declaredUnitValue: string
  /*
   * Not asked for on this screen, but carried: a line that has one (from a
   * sheet) keeps it when the receipt is saved again, since saving replaces
   * its lines.
   */
  batchNumber: string
  /** The customer's rolls on this line, roll by roll, when they carry barcodes. */
  rolls: RollDraft[]
  rollsOpen: boolean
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
  rolls: [],
  rollsOpen: false,
})

const emptyEntry = (): Entry => ({ key: newKey(), categoryId: '', subCategoryId: '', itemId: '', group: false, lines: [emptyLine()] })

/** Anything typed on a line, so it is carried when the item changes rather than lost. */
const typedOn = (l: Line) => Boolean(l.challanQty || l.receivedQty || l.markings || l.declaredUnitValue || l.rolls.length)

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
    batchNumber?: string | null
    rolls?: Array<{ barcode: string | null; meters: string | number | null; designNo: string | null; lotNo: string | null }>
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

/** The help on "Rate on their challan", on its heading and its box. */
const RATE_HELP =
  "The value per unit written on the customer's challan. Used on job-work papers (ITC-04); it is not our cost and is never added to our stock value."
/** The help on "Lot / marking". */
const LOT_HELP = 'The lot number or marking on their rolls or bales, so the store can match them.'
/** A heading over figures sits right, over them: set inline, which no table rule outranks. */
const RIGHT: CSSProperties = { textAlign: 'right' }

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
  const [transporter, setTransporter] = useState('')
  const [notes, setNotes] = useState('')
  const [entries, setEntries] = useState<Entry[]>([emptyEntry()])
  /** The receipt being changed, when it is one already saved. */
  const [saved, setSaved] = useState<Saved | null>(null)

  const [saving, setSaving] = useState<null | 'DRAFT' | 'SUBMIT'>(null)
  const [error, setError] = useState<string | null>(null)
  /** "Hand over for QC" pressed and the receipt checked: QC now or later is being asked, and which was chosen. */
  const [asking, setAsking] = useState(false)
  const [handing, setHanding] = useState<null | 'now' | 'later'>(null)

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
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])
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

  useEffect(() => {
    if (!receiptId || loadingLists) return
    let cancelled = false
    void (async () => {
      try {
        const res = await api.get<{ data: Saved }>(`/inventory/customer-grn/${receiptId}`)
        if (cancelled) return
        const r = res.data
        setSaved(r)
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
            rolls: (l.rolls ?? []).map((r) => ({
              barcode: r.barcode ?? '',
              meters: r.meters == null ? '' : String(Number(r.meters)),
              designNo: r.designNo ?? '',
              lotNo: r.lotNo ?? '',
            })),
            rollsOpen: false,
          }
          if (parent) {
            const g = groupOf.get(parent.id)
            if (g) g.lines.push(line)
            else {
              const place = placeOf(parent)
              const e: Entry = { key: newKey(), categoryId: place.main, subCategoryId: place.sub, itemId: parent.id, group: true, lines: [line] }
              groupOf.set(parent.id, e)
              out.push(e)
            }
            continue
          }
          const place = it ? placeOf(it) : { main: '', sub: '' }
          out.push({ key: newKey(), categoryId: place.main, subCategoryId: place.sub, itemId: l.itemId, group: false, lines: [line] })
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
  /** A copy of a line without its rolls: a roll comes in once. */
  const copyOf = (l: Line): Line => ({ ...l, key: newKey(), rolls: [], rollsOpen: false })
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
      prev.map((x, i) => (i === e ? { ...x, lines: x.lines.length === 1 ? [emptyLine()] : x.lines.filter((_, k) => k !== j) } : x)),
    )

  /** Each parent's variants, in their values' order. */
  const variantsByParent = useMemo(() => {
    const m = new Map<string, ItemOption[]>()
    for (const it of items) if (it.parentItemId) m.set(it.parentItemId, [...(m.get(it.parentItemId) ?? []), it])
    for (const list of m.values()) list.sort(byValues)
    return m
  }, [items])
  const variantsOf = (parentId: string) => variantsByParent.get(parentId) ?? []

  /**
   * The item picked on a line. A parent turns it into a group with a row for
   * each of its colours, every row empty; a plain item keeps one line, and
   * the typed figures with it.
   */
  const pickItem = (e: number, itemId: string, place?: { main: string; sub: string } | null) =>
    setEntries((prev) =>
      prev.map((x, i) => {
        if (i !== e) return x
        const at = place ? { categoryId: place.main, subCategoryId: place.sub } : {}
        const kept = x.lines.find(typedOn) ?? x.lines[0] ?? emptyLine()
        const vs = itemId ? variantsOf(itemId) : []
        if (vs.length) {
          // Every colour row starts empty: nothing typed is moved onto a colour (3 Dec 2026).
          return { ...x, ...at, itemId, group: true, lines: vs.map((v) => emptyLine(v.id)) }
        }
        return { ...x, ...at, itemId, group: false, lines: [{ ...kept, itemId }] }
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

  /**
   * The receipt's totals, one per unit — never metres and pieces added
   * together: what their challans say and what was received, over every line
   * with an item and a figure.
   */
  const totalsByUnit = () => {
    const byUnit = new Map<string, { challan: number; received: number }>()
    for (const n of numbered) {
      if (!n.itemId || !(num(n.line.challanQty) > 0 || num(n.line.receivedQty) > 0)) continue
      const it = items.find((x) => x.id === n.itemId)
      const parent = entries[n.e].group ? items.find((x) => x.id === entries[n.e].itemId) : undefined
      const unit = it?.uom?.symbol ?? parent?.uom?.symbol ?? ''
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
  })

  /** Main categories that have at least one item. */
  const mainCategories = useMemo(() => {
    const m = new Map<string, string>()
    for (const it of items) {
      const c = it.category
      if (!c) continue
      const main = c.parent ?? (c.parentId ? null : c)
      if (main) m.set(main.id, main.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [items])

  /** Sub-categories under a main category that have items. */
  const subCategoriesOf = (mainId: string) => {
    const m = new Map<string, string>()
    for (const it of items) {
      const c = it.category
      if (c && (c.parent?.id ?? c.parentId) === mainId) m.set(c.id, c.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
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
   * numbers — or null when it can go. A line's rolls with a problem are
   * opened, so the problem is in view.
   */
  const problem = (): string | null => {
    if (!customerId) return 'Whose material is this?'
    if (!warehouseId) return 'Which store did it go into?'
    // A colour row with a quantity but no colour picked: which one is asked, never guessed.
    const noColour = numbered.find((n) => entries[n.e].group && !n.itemId && num(n.line.receivedQty) > 0)
    if (noColour) return `Line ${noColour.no}: pick which colour or size it is.`
    // Each item (each colour) once on a receipt, as the server keeps it.
    const twice = filled.find((n, k) => filled.findIndex((m) => m.itemId === n.itemId) !== k)
    if (twice) {
      const first = filled.find((m) => m.itemId === twice.itemId)!
      return `Line ${twice.no}${twice.what}: that is already on line ${first.no}. A receipt takes each item${twice.what ? ' and colour' : ''} once — put the whole quantity on one line (its lot / marking can name both lots).`
    }
    if (filled.length === 0) return 'Enter what arrived on at least one line.'
    // Their challan's figure is what any shortage is measured against, so it
    // is asked for rather than copied from what was measured.
    const noChallan = filled.find((n) => !(num(n.line.challanQty) > 0))
    if (noChallan) return `Line ${noChallan.no}${noChallan.what}: enter the quantity on their challan, so a shortage shows.`
    // Rolls, where listed: nothing on a roll is required at receiving (3 Dec
    // 2026) — barcodes and stickers come after QC. Metres typed must be a
    // real figure, and when every roll has them they add up to what arrived.
    for (const { e, j, line: l, no, what } of filled) {
      const rolls = l.rolls.filter(isFilled)
      const bad = rolls.findIndex((r) => r.meters.trim() !== '' && !(Number(r.meters) > 0))
      if (bad >= 0) {
        setLine(e, j, { rollsOpen: true })
        return `Line ${no}${what}, roll ${bad + 1}: its metres should be more than 0. Correct it, or leave it empty.`
      }
      if (rolls.length && rolls.every((r) => r.meters.trim() !== '') && Math.abs(rollsTotal(rolls) - num(l.receivedQty)) > 0.0005) {
        setLine(e, j, { rollsOpen: true })
        return `Line ${no}${what}: the rolls add up to ${rollsTotal(rolls)}, but ${num(l.receivedQty)} is entered as received. Make the two agree.`
      }
    }
    return null
  }

  /** The main button: checked as any save is, then QC now or later is asked before anything is handed over. */
  const handOver = () => {
    setError(null)
    const wrong = problem()
    if (wrong) return setError(wrong)
    setAsking(true)
  }

  /** `qc`: handing over, and whether QC is to open straight after ("now"). */
  const save = async (action: 'DRAFT' | 'SUBMIT', qc?: 'now' | 'later') => {
    setError(null)
    const wrong = problem()
    if (wrong) {
      setAsking(false)
      return setError(wrong)
    }

    setSaving(action)
    if (qc) setHanding(qc)
    try {
      const body = {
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
          notes: notes || null,
          // Each colour row is its own line, on its variant — never on the parent.
          lines: filled.map(({ line: l, itemId }) => ({
            itemId,
            challanQty: num(l.challanQty),
            receivedQty: num(l.receivedQty),
            // "Lot / marking" on the screen.
            markings: l.markings.trim() || null,
            // Empty when their challan gives no value — never sent as zero.
            declaredUnitValue: num(l.declaredUnitValue) > 0 ? num(l.declaredUnitValue) : null,
            batchNumber: l.batchNumber || null,
            rolls: l.rolls.filter(isFilled).map((r) => ({
              barcode: r.barcode.trim() || null,
              meters: r.meters.trim() ? Number(r.meters) : null,
              designNo: r.designNo.trim() || null,
              lotNo: r.lotNo.trim() || null,
            })),
          })),
          action,
        }
      const res = saved
        ? await api.patch<{ message?: string; data: { id: string; grnNumber: string; status: string } }>(`/inventory/customer-grn/${saved.id}`, body)
        : await api.post<{ message?: string; data: { id: string; grnNumber: string; status: string } }>('/inventory/customer-grn', body)
      // Stickers are made only when it is approved into stock, after QC.
      // QC now: the page opens the QC check for it, once this window is shut.
      onSaved(res.message ?? `${res.data.grnNumber} saved.`, undefined, qc === 'now' && canQcNow && res.data.status === 'SUBMITTED' ? { qcFor: res.data.id } : undefined)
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
  const spin = (a: 'DRAFT' | 'SUBMIT', icon: ReactNode) => (saving === a ? <Loader2 size={15} className="animate-spin" /> : icon)
  /*
   * The main button hands it to QC; it goes into stock after QC and approval.
   * Handing over asks QC now or later first; one already waiting for QC is
   * only saved again, with nothing to ask.
   */
  const waiting = saved?.status === 'SUBMITTED'
  const primaryAction = () => (waiting ? void save('SUBMIT') : handOver())
  const saveButton = (
    <button type="submit" form="customer-material-form" className="btn-primary" disabled={!!saving}>
      {spin('SUBMIT', <Send size={15} />)}
      {waiting ? 'Save — waiting for QC' : 'Hand over for QC'}
    </button>
  )
  const draftButton = (
    <button
      type="button"
      className="btn-secondary"
      onClick={() => void save('DRAFT')}
      disabled={!!saving}
      data-hotkey="save"
      aria-keyshortcuts="Control+S Meta+S"
      title="Save draft (Ctrl+S)"
    >
      {spin('DRAFT', <Save size={15} />)} Save draft
    </button>
  )

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <form
        ref={dialogRef}
        id="customer-material-form"
        onSubmit={(e) => {
          e.preventDefault()
          primaryAction()
        }}
        noValidate
        className="glass-card po-form flex max-h-full w-full max-w-7xl flex-col self-center overflow-hidden"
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
            <div className="hidden md:block">{saveButton}</div>
            <button type="button" onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {error && (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          <Section icon={FileText} title="Customer & their challan">
            <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block min-w-0 sm:col-span-2">
                <span className="form-label">
                  Customer <span className="text-red-400">*</span>
                </span>
                <SmartSelect
                  className="form-input"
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
              </label>
              <label className="block min-w-0 sm:col-span-2">
                <span className="form-label">Against order</span>
                <SmartSelect
                  className="form-input"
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
              </label>
              <label className="block min-w-0">
                <span className="form-label">Their challan (D.C.) no.</span>
                <input
                  className="form-input placeholder:text-muted-foreground/60"
                  value={challanNumber}
                  onChange={(e) => setChallanNumber(e.target.value)}
                  placeholder="As on their paperwork"
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Their challan (D.C.) date</span>
                <input type="date" className="form-input" value={challanDate} onChange={(e) => setChallanDate(e.target.value)} />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Their bill no.</span>
                <input
                  className="form-input placeholder:text-muted-foreground/60"
                  value={billNumber}
                  onChange={(e) => setBillNumber(e.target.value)}
                  placeholder="If a bill came with it"
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Their bill date</span>
                <input type="date" className="form-input" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
              </label>
            </div>
          </Section>

          <Section icon={Truck} title="Arrival">
            <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block min-w-0">
                <span className="form-label">
                  Into which store <span className="text-red-400">*</span>
                </span>
                <SmartSelect
                  className="form-input"
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                  disabled={loadingLists}
                >
                  <option value="">Choose…</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Received on</span>
                <input type="date" className="form-input" value={receiptDate} onChange={(e) => setReceiptDate(e.target.value)} />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Gate entry (G.E.) no.</span>
                <input
                  className="form-input placeholder:text-muted-foreground/60"
                  value={gateEntryNumber}
                  onChange={(e) => setGateEntryNumber(e.target.value)}
                  placeholder="From the gate register"
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Gate entry (G.E.) date</span>
                <input type="date" className="form-input" value={gateEntryDate} onChange={(e) => setGateEntryDate(e.target.value)} />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Vehicle number</span>
                <input
                  className="form-input placeholder:text-muted-foreground/60"
                  value={vehicleNo}
                  onChange={(e) => setVehicleNo(e.target.value)}
                  placeholder="e.g. MH04AB1234"
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Transport</span>
                <input
                  className="form-input placeholder:text-muted-foreground/60"
                  value={transporter}
                  onChange={(e) => setTransporter(e.target.value)}
                  placeholder="Transporter's name"
                />
              </label>
              <label className="block min-w-0 sm:col-span-2">
                <span className="form-label">Note</span>
                <input
                  className="form-input placeholder:text-muted-foreground/60"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Anything the store should know"
                />
              </label>
            </div>
          </Section>

          <Section
            icon={Boxes}
            title="Items"
            actions={
              <button
                type="button"
                className="btn-secondary h-8 text-xs"
                onClick={() => setEntries((prev) => [...prev, emptyEntry()])}
                data-grid-add
                aria-keyshortcuts="Alt+A"
                title="Add item (Alt+A)"
              >
                <Plus size={14} /> Add item
              </button>
            }
          >
            {/* What the two renamed columns mean, for the boxes under them to point at. */}
            <span id="cgrn-rate-help" className="sr-only">
              {RATE_HELP}
            </span>
            <span id="cgrn-lot-help" className="sr-only">
              {LOT_HELP}
            </span>
            {/*
             * Fixed column widths (a colgroup under table-fixed), so a long item
             * name or a wide number never pushes the columns about. Every
             * figure column and its heading sit right; the headings are set
             * right inline, which no table rule can override.
             */}
            <div className="-mx-4 -mt-3 overflow-x-auto">
              <table className="line-table w-full min-w-[1040px] table-fixed text-sm [&>tbody>tr>td]:px-2 [&>tbody>tr>td]:py-2 [&>thead>tr>th]:px-2 [&_tr>*:first-child]:pl-4 [&_tr>*:last-child]:pr-4">
                <colgroup>
                  <col style={{ width: 48 }} />
                  <col />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 112 }} />
                  <col style={{ width: 120 }} />
                  <col style={{ width: 164 }} />
                  <col style={{ width: 116 }} />
                  <col style={{ width: 96 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Item</th>
                    <th style={RIGHT}>Challan qty</th>
                    <th style={RIGHT}>Received qty</th>
                    <th style={RIGHT} title="What was received against their challan">
                      Short / excess
                    </th>
                    <th style={RIGHT} title={RATE_HELP}>
                      <span className="inline-flex cursor-help items-center gap-1">
                        Rate on their challan
                        <Info size={12} aria-hidden className="shrink-0 opacity-60" />
                      </span>
                    </th>
                    <th title={LOT_HELP}>
                      <span className="inline-flex cursor-help items-center gap-1">
                        Lot / marking
                        <Info size={12} aria-hidden className="shrink-0 opacity-60" />
                      </span>
                    </th>
                    <th>
                      <span className="sr-only">Rolls, copy and remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody data-grid>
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
                       * category, its list grouped under each category.
                       */
                      <td>
                        <div className="grid grid-cols-2 gap-1.5">
                          <SmartSelect
                            className="form-input h-8 text-[13px]"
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
                            className="form-input h-8 text-[13px]"
                            value={x.subCategoryId}
                            onChange={(ev) => {
                              const subCategoryId = ev.target.value
                              const keep = item && (!subCategoryId || placeOf(item).sub === subCategoryId)
                              setEntry(e, { subCategoryId })
                              if (!keep) pickItem(e, '')
                            }}
                            disabled={!x.categoryId || subs.length === 0}
                            aria-label={`Sub-category on line ${n}`}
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
                        </div>
                        <SmartSelect
                          className="form-input mt-1.5 h-9"
                          value={x.itemId}
                          onChange={(ev) => {
                            const picked = items.find((it) => it.id === ev.target.value)
                            // Picking an item fills in its category and sub-category.
                            pickItem(e, ev.target.value, picked ? placeOf(picked) : null)
                          }}
                          disabled={loadingLists}
                          aria-label={`Item on line ${n}`}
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
                      </td>
                    )

                    /** A line's number, level with its boxes. */
                    const numberCell = (no: string) => (
                      <td>
                        <div className="text-muted-foreground flex h-9 items-center text-xs tabular-nums">{no}</div>
                      </td>
                    )

                    /**
                     * The last cell of a row: its rolls with barcodes (a quantity
                     * row only), a copy (a plain item only — a colour is on one
                     * row only) and remove. Each in its own place, so the remove
                     * buttons stand in one column down the table.
                     */
                    const actions = (no: string, onRemove: () => void, opts: { rolls?: { line: Line; j: number; uom: string }; onCopy?: () => void } = {}) => {
                      const r = opts.rolls
                      const rolls = r ? r.line.rolls.filter(isFilled) : []
                      const slot = <span className="inline-block w-7" aria-hidden />
                      return (
                        <td>
                          <div className="flex h-9 items-center justify-end gap-0.5">
                            {r ? (
                              <button
                                type="button"
                                className={`btn-ghost relative p-1.5 ${rolls.length ? 'text-primary' : 'text-muted-foreground hover:text-primary'}`}
                                onClick={() => setLine(e, r.j, { rollsOpen: !r.line.rollsOpen })}
                                aria-expanded={r.line.rollsOpen}
                                aria-label={`Rolls with barcodes on line ${no}${rolls.length ? `: ${rolls.length}` : ''}`}
                                title={
                                  rolls.length
                                    ? `Rolls with barcodes: ${rolls.length} ${rolls.length === 1 ? 'roll' : 'rolls'}, ${fmt(rollsTotal(rolls))} ${r.uom}`.trim()
                                    : "Rolls with barcodes — each roll's barcode, metres, design and lot, for the job challan"
                                }
                              >
                                <ScanBarcode size={15} />
                                {rolls.length > 0 && (
                                  <span className="bg-primary text-primary-foreground absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 text-center text-[10px] font-semibold leading-4 tabular-nums">
                                    {rolls.length}
                                  </span>
                                )}
                              </button>
                            ) : (
                              slot
                            )}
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

                    /** A line's challan, received, short/excess, rate and lot cells. */
                    const qtyCells = (l: Line, j: number, no: string, uom: string) => {
                      // Nothing is typed against a line until its item (or colour) is picked.
                      const ready = !!l.itemId
                      const notYet = ready ? undefined : x.group ? 'Pick the colour first' : 'Pick the item first'
                      const qtyInput = (field: 'challanQty' | 'receivedQty', label: string) => (
                        <div className="relative">
                          <StepInput
                            className="form-input h-9 pl-2 pr-9 text-right tabular-nums disabled:cursor-not-allowed disabled:opacity-50"
                            decimals
                            value={l[field]}
                            onValueChange={(v) => setLine(e, j, { [field]: v })}
                            disabled={!ready}
                            title={notYet}
                            aria-label={`${label} on line ${no}`}
                          />
                          {uom && (
                            <span className="text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs">
                              {uom}
                            </span>
                          )}
                        </div>
                      )
                      return (
                        <>
                          <td>{qtyInput('challanQty', 'Challan quantity')}</td>
                          <td>{qtyInput('receivedQty', 'Received quantity')}</td>
                          <td>
                            <div className="flex h-9 items-center justify-end whitespace-nowrap text-xs tabular-nums">
                              <ShortExcess challan={num(l.challanQty)} received={num(l.receivedQty)} unit={uom} />
                            </div>
                          </td>
                          <td>
                            {/* Their value per unit, the unit in the box: "₹ 95 per mtr". Never our cost. */}
                            <div className="relative">
                              <span className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs">₹</span>
                              <StepInput
                                decimals
                                className={`form-input h-9 pl-6 text-right tabular-nums placeholder:text-muted-foreground/60 disabled:cursor-not-allowed disabled:opacity-50 ${uom ? 'pr-14' : ''}`}
                                value={l.declaredUnitValue}
                                onValueChange={(v) => setLine(e, j, { declaredUnitValue: v })}
                                placeholder="e.g. 95"
                                disabled={!ready}
                                title={notYet ?? RATE_HELP}
                                aria-label={`Rate on their challan, line ${no}`}
                                aria-describedby="cgrn-rate-help"
                              />
                              {uom && (
                                <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 whitespace-nowrap text-[11px]">
                                  per {uom}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <input
                              className="form-input h-9 placeholder:text-muted-foreground/60 disabled:cursor-not-allowed disabled:opacity-50"
                              value={l.markings}
                              onChange={(ev) => setLine(e, j, { markings: ev.target.value })}
                              placeholder="e.g. Lot 7"
                              disabled={!ready}
                              title={notYet ?? LOT_HELP}
                              aria-label={`Lot or marking on line ${no}`}
                              aria-describedby="cgrn-lot-help"
                            />
                          </td>
                        </>
                      )
                    }

                    /*
                     * Rows of one item read as one block: the rule is drawn
                     * under its last row only, not between the item and its
                     * colours, nor above a line's open rolls.
                     */
                    const joined = { borderBottomColor: 'transparent' }

                    const rollsRow = (l: Line, j: number, no: string, uom: string, style?: CSSProperties) =>
                      l.rollsOpen && (
                        <tr style={style}>
                          <td />
                          <td colSpan={7} className="pb-3">
                            <CustomerRollsEditor
                              rolls={l.rolls}
                              onChange={(rolls) => setLine(e, j, { rolls })}
                              received={num(l.receivedQty)}
                              unit={uom}
                              lineNo={no}
                              onUseTotal={(total) => setLine(e, j, { receivedQty: String(total) })}
                            />
                          </td>
                        </tr>
                      )

                    if (!x.group) {
                      const l = x.lines[0]
                      const uom = item?.uom?.symbol ?? ''
                      return (
                        <Fragment key={x.key}>
                          {/* Level with the item box: the category boxes above it are only its filter. */}
                          <tr data-grid-row className="align-bottom" style={l.rollsOpen ? joined : undefined}>
                            {numberCell(String(n))}
                            {picker}
                            {qtyCells(l, 0, String(n), uom)}
                            {actions(String(n), () => removeEntry(e), { rolls: { line: l, j: 0, uom }, onCopy: () => copyEntry(e) })}
                          </tr>
                          {rollsRow(l, 0, String(n), uom)}
                        </Fragment>
                      )
                    }

                    // An item with colours: the item on top, its rows' totals beside it, a row per colour under it.
                    const parentUom = item?.uom?.symbol ?? ''
                    const total = (f: 'challanQty' | 'receivedQty') => x.lines.reduce((s, l) => s + num(l[f]), 0)
                    const totalCell = (v: number) => (
                      <td>
                        {/* "Total" above the figure, level with the category boxes; the figure level with the item box. */}
                        <p className="text-muted-foreground mb-1.5 flex h-8 items-end justify-end pr-2 text-[11px]">Total</p>
                        <div className="text-foreground flex h-9 items-center justify-end whitespace-nowrap pr-2 text-sm font-semibold tabular-nums" title="The rows below, added up">
                          {v ? `${fmt(v)} ${parentUom}`.trim() : <span className="text-muted-foreground font-normal">—</span>}
                        </div>
                      </td>
                    )
                    // The colours on its rows: each offered once, and "Add" only while one is left.
                    const used = new Set(x.lines.map((l) => l.itemId).filter(Boolean))
                    const free = vs.some((v) => !used.has(v.id)) && !x.lines.some((l) => !l.itemId)
                    /** The thin line down the left of an item's colour rows, tying them to it. */
                    const guide = <span aria-hidden className="border-primary/30 pointer-events-none absolute bottom-0 left-5 top-0 border-l" />
                    return (
                      <Fragment key={x.key}>
                        <tr data-grid-row className="align-bottom" style={joined}>
                          {numberCell(String(n))}
                          {picker}
                          {totalCell(total('challanQty'))}
                          {totalCell(total('receivedQty'))}
                          <td>
                            <div className="flex h-9 items-center justify-end whitespace-nowrap text-xs tabular-nums">
                              <ShortExcess challan={total('challanQty')} received={total('receivedQty')} unit={parentUom} />
                            </div>
                          </td>
                          <td />
                          <td />
                          {actions(String(n), () => removeEntry(e))}
                        </tr>
                        {x.lines.map((l, j) => {
                          const v = items.find((it) => it.id === l.itemId)
                          const uom = v?.uom?.symbol ?? parentUom
                          const no = `${n}.${j + 1}`
                          const lastRow = j === x.lines.length - 1 && !free
                          return (
                            <Fragment key={l.key}>
                              <tr data-grid-row className="bg-secondary/40 align-top" style={lastRow && !l.rollsOpen ? undefined : joined}>
                                {numberCell(no)}
                                <td className="relative">
                                  {guide}
                                  <div className="pl-5">
                                    <SmartSelect
                                      className="form-input h-9"
                                      value={l.itemId}
                                      onChange={(ev) => setLine(e, j, { itemId: ev.target.value })}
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
                                      <span className="text-muted-foreground mt-0.5 block px-1 font-mono text-[11px]" title="The variant's own code">
                                        {v.code}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                {qtyCells(l, j, no, uom)}
                                {actions(no, () => removeRow(e, j), { rolls: { line: l, j, uom } })}
                              </tr>
                              {rollsRow(l, j, no, uom, lastRow ? undefined : joined)}
                            </Fragment>
                          )
                        })}
                        {free && (
                          <tr className="bg-secondary/40">
                            <td />
                            <td colSpan={7} className="relative pt-0">
                              {guide}
                              <button
                                type="button"
                                className="text-primary ml-5 inline-flex items-center gap-1.5 text-xs font-medium hover:underline"
                                onClick={() => setEntry(e, { lines: [...x.lines, emptyLine()] })}
                                title={`Another row under ${item?.code ?? 'this item'}, for a ${rowWord} not on a row yet`}
                              >
                                <Plus size={13} /> Add a {rowWord}
                              </button>
                            </td>
                          </tr>
                        )}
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
                        <td className="pr-4">{stack((t) => `${fmt(t.challan)} ${t.unit}`.trim())}</td>
                        <td className="pr-4">{stack((t) => `${fmt(t.received)} ${t.unit}`.trim())}</td>
                        <td className="text-xs font-normal">{stack((t) => <ShortExcess challan={t.challan} received={t.received} unit={t.unit} />)}</td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  )
                })()}
              </table>
            </div>
            <p className="text-muted-foreground mt-2.5 text-xs leading-relaxed">
              An item with colours or sizes gets a row for each; a row left empty is not saved. Rate on their challan is their
              value per unit, for job-work papers — never our cost.
            </p>
          </Section>

          {saved?.inspectionNotes && (
            <p className="text-muted-foreground rounded-lg border border-border px-3 py-2 text-sm">{saved.inspectionNotes}</p>
          )}
        </div>

        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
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
          onNow={() => void save('SUBMIT', 'now')}
          onLater={() => void save('SUBMIT', 'later')}
          onCancel={() => setAsking(false)}
        />
      )}
    </div>,
    document.body,
  )
}
