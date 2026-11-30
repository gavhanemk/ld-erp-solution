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
 * or one waiting for QC, again to put the count right.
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
}

interface Line {
  categoryId: string
  subCategoryId: string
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

const emptyLine = (): Line => ({
  categoryId: '',
  subCategoryId: '',
  itemId: '',
  challanQty: '',
  receivedQty: '',
  markings: '',
  declaredUnitValue: '',
  rolls: [],
  rollsOpen: false,
})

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
  const [lines, setLines] = useState<Line[]>([emptyLine()])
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
          everyItem<ItemOption>({ active: true, sort: 'name', order: 'asc' }),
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
        setLines(
          r.lines.map((l) => {
            const it = items.find((x) => x.id === l.itemId)
            const place = it ? placeOf(it) : { main: '', sub: '' }
            return {
              categoryId: place.main,
              subCategoryId: place.sub,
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
          }),
        )
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not open the receipt.')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [receiptId, loadingLists, items])

  const setLine = (index: number, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)))
  /** A copy of a line, put just under it — without its rolls: a roll comes in once. */
  const copyLine = (index: number) =>
    setLines((prev) => (prev[index] ? [...prev.slice(0, index + 1), { ...prev[index], rolls: [], rollsOpen: false }, ...prev.slice(index + 1)] : prev))

  const theirOrders = orders.filter((o) => o.customerId === customerId)
  const filled = lines.filter((l) => l.itemId && num(l.receivedQty) > 0)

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

  /** Items matching the line's category and sub-category, where chosen. */
  const itemsFor = (l: Line) =>
    items.filter((it) => {
      const p = placeOf(it)
      return (!l.categoryId || p.main === l.categoryId) && (!l.subCategoryId || p.sub === l.subCategoryId)
    })

  const save = async (action: 'DRAFT' | 'SUBMIT') => {
    setError(null)
    if (!customerId) return setError('Whose material is this?')
    if (!warehouseId) return setError('Which store did it go into?')
    if (filled.length === 0) return setError('Enter what arrived on at least one line.')
    // Their challan's figure is what any shortage is measured against, so it
    // is asked for rather than copied from what was measured.
    const noChallan = filled.find((l) => !(num(l.challanQty) > 0))
    if (noChallan) return setError(`Line ${lines.indexOf(noChallan) + 1}: enter the quantity on their challan, so a shortage shows.`)
    // Rolls, where listed: each with its barcode and metres, adding up to what arrived.
    for (const l of filled) {
      const rolls = l.rolls.filter(isFilled)
      const n = lines.indexOf(l) + 1
      const bad = rolls.findIndex((r) => !r.barcode.trim() || !(Number(r.meters) > 0))
      if (bad >= 0) {
        setLine(n - 1, { rollsOpen: true })
        return setError(`Line ${n}, roll ${bad + 1}: enter its barcode and metres, or remove it.`)
      }
      if (rolls.length && Math.abs(rollsTotal(rolls) - num(l.receivedQty)) > 0.0005) {
        setLine(n - 1, { rollsOpen: true })
        return setError(`Line ${n}: the rolls add up to ${rollsTotal(rolls)}, but ${num(l.receivedQty)} is entered as received. Make the two agree.`)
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
          lines: filled.map((l) => ({
            itemId: l.itemId,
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
                onClick={() => setLines((prev) => [...prev, emptyLine()])}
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
                    <th style={{ textAlign: 'right' }}>Short / excess</th>
                    <th style={{ textAlign: 'right' }} title="The value per unit their own challan gives — printed on any job-work challan that sends it on">
                      Value / unit (their challan)
                    </th>
                    <th>Markings / remarks</th>
                    <th style={{ width: 80 }} />
                  </tr>
                </thead>
                <tbody data-grid>
                  {lines.map((line, i) => {
                    const diff = num(line.receivedQty) - num(line.challanQty)
                    const item = items.find((x) => x.id === line.itemId)
                    const uom = item?.uom?.symbol ?? ''
                    const subs = line.categoryId ? subCategoriesOf(line.categoryId) : []
                    const choices = itemsFor(line)
                    const qtyInput = (field: 'challanQty' | 'receivedQty', label: string) => (
                      <div className="relative">
                        <StepInput
                          className="form-input h-9 pr-10 text-right"
                          decimals
                          value={line[field]}
                          onValueChange={(v) => setLine(i, { [field]: v })}
                          aria-label={`${label} on line ${i + 1}`}
                        />
                        {uom && (
                          <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">
                            {uom}
                          </span>
                        )}
                      </div>
                    )
                    const rollCount = line.rolls.filter(isFilled).length
                    return (
                      <Fragment key={i}>
                      <tr data-grid-row className="align-top">
                        <td className="text-muted-foreground pt-4 text-xs tabular-nums">{i + 1}</td>
                        {/* Category and sub-category narrow the item list, as on the old form. */}
                        <td className="min-w-[300px]">
                          <div className="grid grid-cols-2 gap-1.5">
                            <SmartSelect
                              className="form-input h-9"
                              value={line.categoryId}
                              onChange={(e) => {
                                const categoryId = e.target.value
                                const keep = item && (!categoryId || placeOf(item).main === categoryId)
                                setLine(i, { categoryId, subCategoryId: '', itemId: keep ? line.itemId : '' })
                              }}
                              disabled={loadingLists}
                              aria-label={`Category on line ${i + 1}`}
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
                              value={line.subCategoryId}
                              onChange={(e) => {
                                const subCategoryId = e.target.value
                                const keep = item && (!subCategoryId || placeOf(item).sub === subCategoryId)
                                setLine(i, { subCategoryId, itemId: keep ? line.itemId : '' })
                              }}
                              disabled={!line.categoryId || subs.length === 0}
                              aria-label={`Sub-category on line ${i + 1}`}
                            >
                              <option value="">
                                {!line.categoryId ? 'Sub-category' : subs.length ? 'All sub-categories' : 'No sub-categories'}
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
                            value={line.itemId}
                            onChange={(e) => {
                              const picked = items.find((x) => x.id === e.target.value)
                              // Picking an item fills in its category and sub-category.
                              const place = picked ? placeOf(picked) : null
                              setLine(i, {
                                itemId: e.target.value,
                                ...(place ? { categoryId: place.main, subCategoryId: place.sub } : {}),
                              })
                            }}
                            disabled={loadingLists}
                            aria-label={`Item on line ${i + 1}`}
                          >
                            <option value="">Choose an item… ({choices.length})</option>
                            {choices.map((it) => (
                              <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
                                {it.code ? `${it.code} · ` : ''}
                                {it.name}
                              </option>
                            ))}
                          </SmartSelect>
                        </td>
                        <td className="min-w-[110px]">{qtyInput('challanQty', 'Challan quantity')}</td>
                        <td className="min-w-[110px]">{qtyInput('receivedQty', 'Received quantity')}</td>
                        <td className="whitespace-nowrap pt-4 text-right text-sm tabular-nums">
                          {!line.challanQty || !line.receivedQty ? (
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
                              value={line.declaredUnitValue}
                              onValueChange={(v) => setLine(i, { declaredUnitValue: v })}
                              placeholder="As on their challan"
                              aria-label={`Value per unit on their challan, line ${i + 1}`}
                            />
                          </div>
                        </td>
                        <td className="min-w-[150px]">
                          <input
                            className="form-input h-9 placeholder:text-muted-foreground/60"
                            value={line.markings}
                            onChange={(e) => setLine(i, { markings: e.target.value })}
                            placeholder="e.g. Lot 7, navy"
                            aria-label={`Markings or remarks on line ${i + 1}`}
                          />
                          {/* Their rolls, roll by roll, when each carries a barcode. */}
                          <button
                            type="button"
                            className={`mt-1.5 inline-flex items-center gap-1.5 text-xs ${rollCount ? 'text-primary font-medium' : 'text-muted-foreground hover:text-primary'}`}
                            onClick={() => setLine(i, { rollsOpen: !line.rollsOpen })}
                            aria-expanded={line.rollsOpen}
                            title="Each roll's barcode, metres, design and lot, for the job challan"
                          >
                            <ScanBarcode size={13} />
                            {rollCount
                              ? `${rollCount} ${rollCount === 1 ? 'roll' : 'rolls'} · ${fmt(rollsTotal(line.rolls.filter(isFilled)))} ${uom}`
                              : 'Rolls with barcodes'}
                          </button>
                        </td>
                        <td className="text-right">
                          <div className="flex items-center justify-end">
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5 hover:text-red-400"
                              onClick={() =>
                                setLines((prev) =>
                                  prev.length === 1 ? [emptyLine()] : prev.filter((_, x) => x !== i)
                                )
                              }
                              aria-label={`Remove line ${i + 1}`}
                              aria-keyshortcuts="Alt+Delete"
                              data-grid-remove
                            >
                              <Trash2 size={15} />
                            </button>
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5 hover:text-primary"
                              onClick={() => copyLine(i)}
                              aria-label={`Copy row ${i + 1}`}
                              title="Copy this line (Alt+C)"
                              aria-keyshortcuts="Alt+C"
                              data-grid-copy
                            >
                              <Copy size={15} />
                            </button>
                          </div>
                        </td>
                      </tr>
                      {line.rollsOpen && (
                        <tr>
                          <td />
                          <td colSpan={7} className="pb-3">
                            <CustomerRollsEditor
                              rolls={line.rolls}
                              onChange={(rolls) => setLine(i, { rolls })}
                              received={num(line.receivedQty)}
                              unit={uom}
                              lineNo={i + 1}
                              onUseTotal={(total) => setLine(i, { receivedQty: String(total) })}
                            />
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
            {filled.length} {filled.length === 1 ? 'item' : 'items'} · QC checks it next; stock and stickers are made when it is approved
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
