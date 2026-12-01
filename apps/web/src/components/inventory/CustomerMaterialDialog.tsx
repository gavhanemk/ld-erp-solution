'use client'

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, Loader2, AlertCircle, Plus, Trash2, Copy, PackageOpen, FileText, Truck, Boxes, Save, Send, ScanBarcode } from 'lucide-react'
import { api, ApiError, apiErrorMessage, masterResource } from '@/lib/api'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { CustomerRollsEditor, isFilled, rollsTotal, type RollDraft } from './CustomerRollsEditor'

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
 * or one waiting for QC, again to put the count right. The Rejected and
 * Accepted columns are shown so the line reads as the old form did: rejected
 * is filled in at QC, so until then everything received is accepted.
 *
 * Colour-wise and size-wise (1 Dec 2026), as the old ERP took it: the item
 * list offers an item with colour and size variants once, as itself
 * ("FAB-002 · Dream Cotton · 3 colours"). Picking it turns the line into a
 * group — the item on top, a row per colour (or colour and size) under it,
 * each with its own quantities, value, markings and rolls. A colour may be on
 * two rows (two lots). Each row is saved as that variant's own line, so it
 * goes into the customer's stock as that colour and size; a row left without
 * a quantity is not saved. Opened again, lines of one item's variants are
 * shown together under it.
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
  markings: string
  /** The value per unit their own challan gives: carried onto any job-work challan sending it on. */
  declaredUnitValue: string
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
  submittedBy?: { name: string } | null
  lines: Array<{
    itemId: string
    challanQty: string | number
    receivedQty: string | number
    markings: string | null
    declaredUnitValue?: string | number | null
    rolls?: Array<{ barcode: string; meters: string | number; designNo: string | null; lotNo: string | null }>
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
const fmt = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
const num = (v: string) => Number(v) || 0

export function CustomerMaterialDialog({
  receiptId = null,
  onClose,
  onSaved,
}: {
  /** A draft or handed-over receipt to open again; none for a new one. */
  receiptId?: string | null
  onClose: () => void
  /** `stickers`: the receipt just saved, for its sticker window. */
  onSaved: (message: string, stickers?: InwardRef) => void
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
        setItems(i)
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
            rolls: (l.rolls ?? []).map((r) => ({
              barcode: r.barcode,
              meters: String(Number(r.meters)),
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
   * the Navy row — its rolls listed there, its markings saying "Lot 1, Lot 2".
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
   * each of its colours, quantities empty — anything already typed is kept on
   * the first; a plain item keeps one line, and the typed figures with it.
   */
  const pickItem = (e: number, itemId: string, place?: { main: string; sub: string } | null) =>
    setEntries((prev) =>
      prev.map((x, i) => {
        if (i !== e) return x
        const at = place ? { categoryId: place.main, subCategoryId: place.sub } : {}
        const kept = x.lines.find(typedOn) ?? x.lines[0] ?? emptyLine()
        const vs = itemId ? variantsOf(itemId) : []
        if (vs.length) {
          const rows = vs.map((v, k) => (k === 0 && typedOn(kept) ? { ...kept, itemId: v.id } : emptyLine(v.id)))
          return { ...x, ...at, itemId, group: true, lines: rows }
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
   */
  const itemsFor = (x: Entry) =>
    items.filter((it) => {
      if (it.parentItemId && it.id !== x.itemId) return false
      const p = placeOf(it)
      return (!x.categoryId || p.main === x.categoryId) && (!x.subCategoryId || p.sub === x.subCategoryId)
    })

  const save = async (action: 'DRAFT' | 'SUBMIT') => {
    setError(null)
    if (!customerId) return setError('Whose material is this?')
    if (!warehouseId) return setError('Which store did it go into?')
    // A colour row with a quantity but no colour picked: which one is asked, never guessed.
    const noColour = numbered.find((n) => entries[n.e].group && !n.itemId && num(n.line.receivedQty) > 0)
    if (noColour) return setError(`Line ${noColour.no}: pick which colour or size it is.`)
    // Each item (each colour) once on a receipt, as the server keeps it: said here with the screen's own line numbers.
    const twice = filled.find((n, k) => filled.findIndex((m) => m.itemId === n.itemId) !== k)
    if (twice) {
      const first = filled.find((m) => m.itemId === twice.itemId)!
      return setError(
        `Line ${twice.no}${twice.what}: that is already on line ${first.no}. A receipt takes each item${twice.what ? ' and colour' : ''} once — put the whole quantity on one line (its markings can name both lots).`,
      )
    }
    if (filled.length === 0) return setError('Enter what arrived on at least one line.')
    // Their challan's figure is what any shortage is measured against, so it
    // is asked for rather than copied from what was measured.
    const noChallan = filled.find((n) => !(num(n.line.challanQty) > 0))
    if (noChallan) return setError(`Line ${noChallan.no}${noChallan.what}: enter the quantity on their challan, so a shortage shows.`)
    // Rolls, where listed: each with its barcode and metres, adding up to what arrived.
    for (const { e, j, line: l, no, what } of filled) {
      const rolls = l.rolls.filter(isFilled)
      const bad = rolls.findIndex((r) => !r.barcode.trim() || !(Number(r.meters) > 0))
      if (bad >= 0) {
        setLine(e, j, { rollsOpen: true })
        return setError(`Line ${no}${what}, roll ${bad + 1}: enter its barcode and metres, or remove it.`)
      }
      if (rolls.length && Math.abs(rollsTotal(rolls) - num(l.receivedQty)) > 0.0005) {
        setLine(e, j, { rollsOpen: true })
        return setError(`Line ${no}${what}: the rolls add up to ${rollsTotal(rolls)}, but ${num(l.receivedQty)} is entered as received. Make the two agree.`)
      }
    }

    setSaving(action)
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
            markings: l.markings || null,
            // Empty when their challan gives no value — never sent as zero.
            declaredUnitValue: num(l.declaredUnitValue) > 0 ? num(l.declaredUnitValue) : null,
            rolls: l.rolls.filter(isFilled).map((r) => ({
              barcode: r.barcode.trim(),
              meters: Number(r.meters),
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
      onSaved(res.message ?? `${res.data.grnNumber} saved.`)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save. Try again.'))
    } finally {
      setSaving(null)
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
  // The main button hands it to QC; it goes into stock after QC and approval.
  const primary = 'SUBMIT' as const
  const saveButton = (
    <button type="submit" form="customer-material-form" className="btn-primary" disabled={!!saving}>
      {spin('SUBMIT', <Send size={15} />)}
      {saved?.status === 'SUBMITTED' ? 'Save — waiting for QC' : 'Hand over for QC'}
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
          void save(primary)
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
                {saved ? saved.grnNumber : 'Receive customer material'}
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
              <label className="block min-w-0">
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
              <label className="block min-w-0">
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
                <input
                  type="date"
                  className="form-input"
                  value={challanDate}
                  onChange={(e) => setChallanDate(e.target.value)}
                />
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
                <input
                  type="date"
                  className="form-input"
                  value={receiptDate}
                  onChange={(e) => setReceiptDate(e.target.value)}
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Gate entry (G.E.) no.</span>
                <input
                  className="form-input"
                  value={gateEntryNumber}
                  onChange={(e) => setGateEntryNumber(e.target.value)}
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Gate entry (G.E.) date</span>
                <input
                  type="date"
                  className="form-input"
                  value={gateEntryDate}
                  onChange={(e) => setGateEntryDate(e.target.value)}
                />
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
                  className="form-input"
                  value={transporter}
                  onChange={(e) => setTransporter(e.target.value)}
                />
              </label>
              <label className="block min-w-0 sm:col-span-2 lg:col-span-2">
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
            <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
              <table className="data-table w-full [&>tbody>tr>td]:px-3 [&>thead>tr>th]:px-3">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}>#</th>
                    <th>Category · Sub-category · Item</th>
                    <th style={{ textAlign: 'right' }}>Challan qty</th>
                    <th style={{ textAlign: 'right' }}>Received qty</th>
                    <th style={{ textAlign: 'right' }} title="QC enters what is rejected, in the next step">
                      Rejected qty
                    </th>
                    <th style={{ textAlign: 'right' }} title="What arrived, less what QC rejects">
                      Accepted qty
                    </th>
                    <th style={{ textAlign: 'right' }}>Short / excess</th>
                    <th style={{ textAlign: 'right' }} title="The value per unit their own challan gives — printed on any job-work challan that sends it on">
                      Value / unit (their challan)
                    </th>
                    <th>Markings / remarks</th>
                    <th style={{ width: 80 }} />
                  </tr>
                </thead>
                <tbody data-grid>
                  {entries.map((x, e) => {
                    const n = e + 1
                    const item = items.find((it) => it.id === x.itemId)
                    const subs = x.categoryId ? subCategoriesOf(x.categoryId) : []
                    const choices = itemsFor(x)
                    const vs = x.group ? variantsOf(x.itemId) : []
                    // What a row picks: "colour", "size", or "colour / size" when the variants have both.
                    const hasColour = vs.some((v) => v.color)
                    const hasSize = vs.some((v) => v.size)
                    const rowWord = hasColour && hasSize ? 'colour / size' : hasSize ? 'size' : 'colour'

                    const picker = (
                      /* Category and sub-category narrow the item list, as on the old form. */
                      <td className="min-w-[300px]">
                        <div className="grid grid-cols-2 gap-1.5">
                          <SmartSelect
                            className="form-input h-9"
                            value={x.categoryId}
                            onChange={(ev) => {
                              const categoryId = ev.target.value
                              const keep = item && (!categoryId || placeOf(item).main === categoryId)
                              if (keep) setEntry(e, { categoryId, subCategoryId: '' })
                              else {
                                setEntry(e, { categoryId, subCategoryId: '' })
                                pickItem(e, '')
                              }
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
                            className="form-input h-9"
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
                          {choices.map((it) => {
                            const its = variantsOf(it.id)
                            return (
                              <option key={it.id} value={it.id} data-sub={its.length ? `${comesIn(its)} — a row each` : itemShade(it) || undefined}>
                                {it.code ? `${it.code} · ` : ''}
                                {it.name}
                                {its.length ? ` · ${comesIn(its)}` : ''}
                              </option>
                            )
                          })}
                        </SmartSelect>
                      </td>
                    )

                    /**
                     * The remove and copy buttons of a line: the item's (all its rows) or one colour row's.
                     * A colour row has no copy — a colour is on one row only.
                     */
                    const actions = (no: string, onRemove: () => void, onCopy?: () => void) => (
                      <td className="text-right">
                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            className="btn-ghost text-muted-foreground p-1.5 hover:text-red-400"
                            onClick={onRemove}
                            aria-label={`Remove line ${no}`}
                            aria-keyshortcuts="Alt+Delete"
                            data-grid-remove
                          >
                            <Trash2 size={15} />
                          </button>
                          {onCopy ? (
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5 hover:text-primary"
                              onClick={onCopy}
                              aria-label={`Copy row ${no}`}
                              title="Copy this line (Alt+C)"
                              aria-keyshortcuts="Alt+C"
                              data-grid-copy
                            >
                              <Copy size={15} />
                            </button>
                          ) : (
                            <span className="inline-block w-[27px]" aria-hidden />
                          )}
                        </div>
                      </td>
                    )

                    /** A line's quantity, rejected, accepted, short/excess, value and markings cells. */
                    const qtyCells = (l: Line, j: number, no: string, uom: string) => {
                      const diff = num(l.receivedQty) - num(l.challanQty)
                      const rollCount = l.rolls.filter(isFilled).length
                      const qtyInput = (field: 'challanQty' | 'receivedQty', label: string) => (
                        <div className="relative">
                          <StepInput
                            className="form-input h-9 pr-10 text-right"
                            decimals
                            value={l[field]}
                            onValueChange={(v) => setLine(e, j, { [field]: v })}
                            aria-label={`${label} on line ${no}`}
                          />
                          {uom && (
                            <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">
                              {uom}
                            </span>
                          )}
                        </div>
                      )
                      return (
                        <>
                          <td className="min-w-[110px]">{qtyInput('challanQty', 'Challan quantity')}</td>
                          <td className="min-w-[110px]">{qtyInput('receivedQty', 'Received quantity')}</td>
                          {/* Rejected is QC's to say, in the next step; until then all that arrived is accepted. */}
                          <td className="text-muted-foreground whitespace-nowrap pt-4 text-right text-xs" title="QC enters what is rejected, in the next step">
                            at QC
                          </td>
                          <td className="whitespace-nowrap pt-4 text-right text-sm tabular-nums" title="What arrived, less what QC rejects">
                            {l.receivedQty ? `${fmt(num(l.receivedQty))} ${uom}` : <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className="whitespace-nowrap pt-4 text-right text-sm tabular-nums">
                            {!l.challanQty || !l.receivedQty ? (
                              <span className="text-muted-foreground">—</span>
                            ) : diff === 0 ? (
                              <span className="badge-success">matches</span>
                            ) : (
                              <span className={diff > 0 ? 'text-amber-500' : 'text-red-500'}>
                                {diff > 0 ? '+' : ''}
                                {fmt(diff)} {uom}
                              </span>
                            )}
                          </td>
                          <td className="min-w-[120px]">
                            <div className="relative">
                              <span className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs">₹</span>
                              <StepInput
                                decimals
                                className="form-input h-9 pl-6 text-right"
                                value={l.declaredUnitValue}
                                onValueChange={(v) => setLine(e, j, { declaredUnitValue: v })}
                                placeholder="As on their challan"
                                aria-label={`Value per unit on their challan, line ${no}`}
                              />
                            </div>
                          </td>
                          <td className="min-w-[150px]">
                            <input
                              className="form-input h-9 placeholder:text-muted-foreground/60"
                              value={l.markings}
                              onChange={(ev) => setLine(e, j, { markings: ev.target.value })}
                              placeholder="e.g. Lot 7, navy"
                              aria-label={`Markings or remarks on line ${no}`}
                            />
                            {/* Their rolls, roll by roll, when each carries a barcode. */}
                            <button
                              type="button"
                              className={`mt-1.5 inline-flex items-center gap-1.5 text-xs ${rollCount ? 'text-primary font-medium' : 'text-muted-foreground hover:text-primary'}`}
                              onClick={() => setLine(e, j, { rollsOpen: !l.rollsOpen })}
                              aria-expanded={l.rollsOpen}
                              title="Each roll's barcode, metres, design and lot, for the job challan"
                            >
                              <ScanBarcode size={13} />
                              {rollCount
                                ? `${rollCount} ${rollCount === 1 ? 'roll' : 'rolls'} · ${fmt(rollsTotal(l.rolls.filter(isFilled)))} ${uom}`
                                : 'Rolls with barcodes'}
                            </button>
                          </td>
                        </>
                      )
                    }

                    const rollsRow = (l: Line, j: number, no: string, uom: string) =>
                      l.rollsOpen && (
                        <tr>
                          <td />
                          <td colSpan={9} className="pb-3">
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
                          <tr data-grid-row className="align-top">
                            <td className="text-muted-foreground pt-4 text-xs tabular-nums">{n}</td>
                            {picker}
                            {qtyCells(l, 0, String(n), uom)}
                            {actions(String(n), () => removeEntry(e), () => copyEntry(e))}
                          </tr>
                          {rollsRow(l, 0, String(n), uom)}
                        </Fragment>
                      )
                    }

                    // An item with colours: the item on top, its totals beside it, a row per colour under it.
                    const parentUom = item?.uom?.symbol ?? ''
                    const total = (f: 'challanQty' | 'receivedQty') => x.lines.reduce((s, l) => s + num(l[f]), 0)
                    const totalCell = (v: number) => (
                      <td className="text-muted-foreground whitespace-nowrap pt-4 text-right text-xs tabular-nums" title="The rows below, added up">
                        {v ? `${fmt(v)} ${parentUom}` : '—'}
                      </td>
                    )
                    const short = total('receivedQty') - total('challanQty')
                    // The colours on its rows: each offered once, and "Add" only while one is left.
                    const used = new Set(x.lines.map((l) => l.itemId).filter(Boolean))
                    const free = vs.some((v) => !used.has(v.id)) && !x.lines.some((l) => !l.itemId)
                    return (
                      <Fragment key={x.key}>
                        <tr data-grid-row className="align-top">
                          <td className="text-muted-foreground pt-4 text-xs tabular-nums">{n}</td>
                          {picker}
                          {totalCell(total('challanQty'))}
                          {totalCell(total('receivedQty'))}
                          <td />
                          {totalCell(total('receivedQty'))}
                          <td className="text-muted-foreground whitespace-nowrap pt-4 text-right text-xs tabular-nums">
                            {total('challanQty') > 0 && total('receivedQty') > 0 && short !== 0 ? `${short > 0 ? '+' : ''}${fmt(short)} ${parentUom}` : ''}
                          </td>
                          <td colSpan={2} className="text-muted-foreground pt-4 text-xs">
                            A row per {rowWord} below; a row left empty is not saved. Two lots of one {rowWord} go on its one row.
                          </td>
                          {actions(String(n), () => removeEntry(e))}
                        </tr>
                        {x.lines.map((l, j) => {
                          const v = items.find((it) => it.id === l.itemId)
                          const uom = v?.uom?.symbol ?? parentUom
                          const no = `${n}.${j + 1}`
                          return (
                            <Fragment key={l.key}>
                              <tr data-grid-row className="align-top">
                                <td className="text-muted-foreground pt-4 text-xs tabular-nums">{no}</td>
                                <td className="min-w-[300px]">
                                  <div className="border-primary/30 ml-1 border-l-2 pl-3">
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
                                    {v?.code && <span className="text-muted-foreground mt-0.5 block px-1 font-mono text-[11px]" title="The variant's own code">{v.code}</span>}
                                  </div>
                                </td>
                                {qtyCells(l, j, no, uom)}
                                {actions(no, () => removeRow(e, j))}
                              </tr>
                              {rollsRow(l, j, no, uom)}
                            </Fragment>
                          )
                        })}
                        {free && (
                        <tr>
                          <td />
                          <td colSpan={9} className="pb-3 pt-0">
                            <button
                              type="button"
                              className="text-primary inline-flex items-center gap-1.5 text-xs font-medium hover:underline"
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
              </table>
            </div>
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
          {saved?.status !== 'SUBMITTED' && draftButton}
          {saveButton}
        </div>
      </form>
    </div>,
    document.body,
  )
}
