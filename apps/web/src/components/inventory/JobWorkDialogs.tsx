'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { newRequestId } from '@/lib/utils'
import { Loader2, Plus, Trash2, Copy, Send, Undo2, Factory, Truck, Boxes, FileText, ScanLine } from 'lucide-react'
import { api, ApiError, masterResource } from '@/lib/api'
import { everyItem, isExpenseItem, itemShade, type ShadeFields } from '@/lib/items'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import type { InwardRef } from '@/components/packages/InwardStickers'
import type { OutwardRef } from '@/components/packages/packageTypes'

/**
 * Sending material out to an outside unit, and taking it back.
 *
 * The material may be ours, or a customer's — cut panels from their fabric
 * going out for embroidery. Each line says whose it is; a customer's stays
 * theirs at the unit and comes back as theirs. Coming back, every piece
 * settled is good, damaged at the unit, or wasted, and the three must add up
 * to what is being settled.
 *
 * Two dialogs rather than one screen doing both, because they happen weeks
 * apart and to different people: the store sends the cloth, and whoever is on
 * the gate when the lorry returns books it back.
 *
 * Both sit in the same frame as every other form — the title bar with its
 * icon and main button, white titled sections, a footer that stays in reach.
 */

interface Option {
  id: string
  name: string
}

interface Category {
  id: string
  name: string
  parentId?: string | null
  parent?: { id: string; name: string } | null
}

interface ItemOption extends Option, ShadeFields {
  code?: string
  uom?: { symbol: string } | null
  category?: Category | null
}

/** One balance the store it leaves from holds: an item, whose it is, its size. */
interface Held {
  itemId: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  ownerName: string | null
  sizeId: string | null
  sizeCode: string | null
  qty: number
}

const OURS = 'OWNED||'
const heldKey = (h: Pick<Held, 'ownership' | 'ownerCustomerId' | 'sizeId'>) => `${h.ownership}|${h.ownerCustomerId ?? ''}|${h.sizeId ?? ''}`
const parseWhose = (k: string) => {
  const [ownership, ownerCustomerId, sizeId] = k.split('|')
  return {
    ownership: (ownership || 'OWNED') as 'OWNED' | 'CUSTOMER_OWNED',
    ownerCustomerId: ownerCustomerId || null,
    sizeId: sizeId || null,
  }
}

interface OrderOption {
  id: string
  soNumber: string
  customerId: string
  customer?: { name: string } | null
}

const num = (v: string) => Number(v) || 0
/** An item in a sentence, with its design and colour: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const named = (i: { name: string } & ShadeFields) => (itemShade(i) ? `${i.name} (${itemShade(i)})` : i.name)
const fmt = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })

/** The main category and sub-category of an item: a category with a parent is a sub-category. */
const placeOf = (it: ItemOption) => {
  const c = it.category
  if (!c) return { main: '', sub: '' }
  return c.parentId || c.parent ? { main: c.parent?.id ?? c.parentId ?? '', sub: c.id } : { main: c.id, sub: '' }
}

/** A roll (sticker) in the store it leaves, as the job-work picker lists it. */
interface RollOption {
  id: string
  code: string
  barcode: string
  qty: number
  lotNo: string | null
  designNo: string | null
  receiptNumber: string | null
  partyChallanNo: string | null
  partyChallanDate: string | null
  receivedOn: string
  /** Per unit, as the customer's receipt declared it. */
  value: number | null
  /** Rolls off the same receipt are the same age. */
  receipt: string
}

interface RollsInfo {
  rolls: RollOption[]
  /** The value a line takes when no rolls are picked. */
  value: { value: number | null; source: 'STOCK' | 'RECEIPT' | null }
}

interface PickedRoll {
  packageId: string
  qty: string
  baleNo: string
}

interface OutLine {
  categoryId: string
  subCategoryId: string
  itemId: string
  qty: string
  /** Whose stock and which size: "OWNED||" for our own, unsized. */
  whose: string
  /** A customer's rolls going out, picked by sticker (29 Nov 2026). */
  rolls: PickedRoll[]
  /** The material unit value as typed: only when none is known, or to change it. */
  value: string
  changeValue: boolean
}

const emptyOut = (): OutLine => ({ categoryId: '', subCategoryId: '', itemId: '', qty: '', whose: OURS, rolls: [], value: '', changeValue: false })
const money = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dmy = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB') : '')

/**
 * A customer's rolls in the store, to tick (or scan) the ones going out:
 * barcode, metres, lot and design, and the receipt and their own challan each
 * came in on — oldest receipt first, as first-in-first-out takes them.
 */
function RollPicker({
  info,
  picked,
  onChange,
  uom,
}: {
  info: RollsInfo
  picked: PickedRoll[]
  onChange: (next: PickedRoll[]) => void
  uom: string
}) {
  const [scan, setScan] = useState('')
  const [want, setWant] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const pickedOf = new Map(picked.map((p) => [p.packageId, p]))
  const add = (r: RollOption) => [...picked, { packageId: r.id, qty: String(r.qty), baleNo: '' }]
  const toggle = (r: RollOption) => onChange(pickedOf.has(r.id) ? picked.filter((p) => p.packageId !== r.id) : add(r))
  const total = picked.reduce((t, p) => t + num(p.qty), 0)

  const onScan = () => {
    const code = scan.trim()
    if (!code) return
    const r = info.rolls.find((x) => x.barcode === code || x.code === code)
    if (!r) setNote(`${code} is not one of these rolls in this store.`)
    else if (pickedOf.has(r.id)) setNote(`${r.barcode} is already picked.`)
    else {
      onChange(add(r))
      setNote(null)
    }
    setScan('')
  }
  // Oldest receipt first, whole rolls, until the metres wanted are covered.
  const pickOldest = () => {
    const target = num(want)
    if (target <= 0) return
    const next: PickedRoll[] = []
    let got = 0
    for (const r of info.rolls) {
      if (got >= target - 1e-9) break
      next.push({ packageId: r.id, qty: String(r.qty), baleNo: pickedOf.get(r.id)?.baleNo ?? '' })
      got += r.qty
    }
    onChange(next)
  }

  return (
    <div className="rounded-md border border-border bg-muted/30 p-2.5">
      <div className="mb-2 flex flex-wrap items-end gap-2">
        <div className="text-xs font-medium text-foreground">
          Rolls going out — {picked.length} of {info.rolls.length} picked · {fmt(total)} {uom}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="relative">
            <ScanLine size={14} className="text-muted-foreground pointer-events-none absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              className="form-input h-8 w-48 pl-7 text-xs"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  onScan()
                }
              }}
              placeholder="Scan or type a barcode"
              aria-label="Scan a roll"
            />
          </div>
          <StepInput decimals className="form-input h-8 w-28 text-right text-xs" value={want} onValueChange={setWant} placeholder={`${uom || 'qty'} wanted`} aria-label="Quantity wanted" />
          <button type="button" className="btn-secondary h-8 text-xs" onClick={pickOldest} disabled={num(want) <= 0}>
            Pick oldest
          </button>
          <button type="button" className="btn-ghost h-8 text-xs" onClick={() => onChange([])} disabled={!picked.length}>
            Clear
          </button>
        </div>
      </div>
      {note && <p className="mb-1.5 text-[11px] text-red-500">{note}</p>}
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-xs [&_td]:px-2 [&_th]:px-2 [&_th]:font-medium">
          <thead className="text-muted-foreground text-left">
            <tr>
              <th className="w-7 py-1" />
              <th className="py-1">Barcode</th>
              <th className="py-1 text-right">{uom || 'Qty'}</th>
              <th className="py-1">Lot</th>
              <th className="py-1">Design</th>
              <th className="py-1">Their challan</th>
              <th className="py-1">Receipt</th>
              <th className="py-1">Bale No</th>
              <th className="py-1 text-right">Sending</th>
            </tr>
          </thead>
          <tbody>
            {info.rolls.map((r) => {
              const pick = pickedOf.get(r.id)
              return (
                <tr key={r.id} className={`border-t border-border/60 ${pick ? 'bg-primary/5' : ''}`}>
                  <td className="py-1">
                    <input type="checkbox" checked={Boolean(pick)} onChange={() => toggle(r)} aria-label={`Send roll ${r.barcode}`} />
                  </td>
                  <td className="py-1 font-mono">{r.barcode}</td>
                  <td className="py-1 text-right tabular-nums">{fmt(r.qty)}</td>
                  <td className="py-1">{r.lotNo ?? '—'}</td>
                  <td className="py-1">{r.designNo ?? '—'}</td>
                  <td className="py-1">{r.partyChallanNo ? `${r.partyChallanNo}${r.partyChallanDate ? ` · ${dmy(r.partyChallanDate)}` : ''}` : '—'}</td>
                  <td className="py-1">{r.receiptNumber ?? '—'}</td>
                  <td className="py-1">
                    {pick && (
                      <input
                        className="form-input h-7 w-20 text-xs"
                        value={pick.baleNo}
                        onChange={(e) => onChange(picked.map((p) => (p.packageId === r.id ? { ...p, baleNo: e.target.value } : p)))}
                        aria-label={`Bale for roll ${r.barcode}`}
                      />
                    )}
                  </td>
                  <td className="py-1 text-right">
                    {pick && (
                      <StepInput
                        decimals
                        className={`form-input h-7 w-24 text-right text-xs ${num(pick.qty) > r.qty + 1e-9 ? 'border-red-500/60' : ''}`}
                        value={pick.qty}
                        onValueChange={(v) => onChange(picked.map((p) => (p.packageId === r.id ? { ...p, qty: v } : p)))}
                        aria-label={`Quantity sent from roll ${r.barcode}`}
                      />
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** A required field's label, with the red star the other forms use. */
const Req = ({ children }: { children: React.ReactNode }) => (
  <span className="form-label">
    {children}
    <span className="ml-0.5 text-red-500">*</span>
  </span>
)

export function SendJobWorkDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void
  /** `outward`: the challan just saved, for its labels. */
  onSaved: (message: string, outward?: OutwardRef) => void
}) {
  const [workers, setWorkers] = useState<Option[]>([])
  const [items, setItems] = useState<ItemOption[]>([])
  const [warehouses, setWarehouses] = useState<Option[]>([])
  const [held, setHeld] = useState<Held[]>([])
  const [orders, setOrders] = useState<OrderOption[]>([])
  const [soId, setSoId] = useState('')
  const [loadingLists, setLoadingLists] = useState(true)

  const [jobWorkerId, setJobWorkerId] = useState('')
  const [process, setProcess] = useState('')
  const [fromWarehouseId, setFromWarehouseId] = useState('')
  const [toWarehouseId, setToWarehouseId] = useState('')
  const [expectedBackOn, setExpectedBackOn] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [transporter, setTransporter] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [lrDate, setLrDate] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [eWayBillDate, setEWayBillDate] = useState('')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<OutLine[]>([emptyOut()])
  // Each line's rolls and known value, by store, item, owner and order.
  const [rollInfo, setRollInfo] = useState<Record<string, RollsInfo>>({})
  const [fifoReason, setFifoReason] = useState('')
  // A store standing for job workers' floors: the units with material out in it.
  const [atStore, setAtStore] = useState<Array<{ id: string; name: string; challans: number }>>([])
  const [fromJobWorkerId, setFromJobWorkerId] = useState('')

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One id for this form until it saves: a double click or a retry reaches
  // the server as the same request and sends the goods out once.
  const requestId = useRef(newRequestId())

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [s, i, w, o] = await Promise.all([
          // Active only: a switched-off unit, item or store is not offered for anything new.
          masterResource<Option>('suppliers').list({ limit: 200, active: true, sort: 'name', order: 'asc' }),
          // Every item, not the first 200: one fabric item a design and colour reaches that soon.
          everyItem<ItemOption>({ active: true, sort: 'name', order: 'asc' }),
          masterResource<Option>('warehouses').list({ limit: 100, active: true }),
          // Open sales orders, for the optional "for order" link. Without Sales rights, none.
          api.get<{ data: OrderOption[] }>('/sales/orders/options?open=1').catch(() => ({ data: [] as OrderOption[] })),
        ])
        if (cancelled) return
        setWorkers(s.data)
        // Material only: an expense head (labour, repairs) is never stock.
        setItems(i.filter((it) => !isExpenseItem(it)))
        setWarehouses(w.data)
        setOrders(o.data)
      } catch {
        if (!cancelled) setError('Could not load units, items and stores.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Leaving a job worker's floor: it is sent on from that unit (section 143(1)(a)).
  useEffect(() => {
    if (!fromWarehouseId) {
      setAtStore([])
      setFromJobWorkerId('')
      return
    }
    let cancelled = false
    api
      .get<{ data: Array<{ id: string; name: string; challans: number }> }>(`/inventory/job-work/at-store?warehouseId=${fromWarehouseId}`)
      .then((res) => {
        if (cancelled) return
        setAtStore(res.data)
        setFromJobWorkerId((was) => (res.data.some((w) => w.id === was) ? was : res.data.length === 1 ? res.data[0].id : ''))
      })
      .catch(() => {
        if (!cancelled) setAtStore([])
      })
    return () => {
      cancelled = true
    }
  }, [fromWarehouseId])

  // What the store it leaves from holds, by item, owner and size.
  useEffect(() => {
    if (!fromWarehouseId) {
      setHeld([])
      return
    }
    let cancelled = false
    api
      .get<{ data: Held[] }>(`/inventory/held?warehouseId=${fromWarehouseId}`)
      .then((res) => {
        if (cancelled) return
        setHeld(res.data)
        setLines((ls) =>
          ls.map((l) => {
            const choices = res.data.filter((h) => h.itemId === l.itemId)
            if (!l.itemId || choices.some((h) => heldKey(h) === l.whose)) return l
            return { ...l, whose: choices.length === 1 ? heldKey(choices[0]) : OURS }
          })
        )
      })
      .catch(() => {
        if (!cancelled) setHeld([])
      })
    return () => {
      cancelled = true
    }
  }, [fromWarehouseId])

  const infoKey = (l: OutLine) => (l.itemId && fromWarehouseId ? `${fromWarehouseId}|${l.itemId}|${l.whose}|${soId}` : '')
  useEffect(() => {
    const wanted = [...new Set(lines.map(infoKey).filter((k) => k && !(k in rollInfo)))]
    if (!wanted.length) return
    let cancelled = false
    void Promise.all(
      wanted.map(async (k) => {
        const [warehouseId, itemId, ownership, ownerCustomerId, sizeId, order] = k.split('|')
        const qs = new URLSearchParams({ warehouseId, itemId, ownership: ownership || 'OWNED', ...(ownerCustomerId ? { ownerCustomerId } : {}), ...(sizeId ? { sizeId } : {}), ...(order ? { soId: order } : {}) })
        const res = await api.get<{ data: RollsInfo }>(`/inventory/job-work/rolls?${qs}`).catch(() => ({ data: { rolls: [], value: { value: null, source: null } } as RollsInfo }))
        return [k, res.data] as const
      }),
    ).then((got) => {
      if (!cancelled) setRollInfo((prev) => ({ ...prev, ...Object.fromEntries(got) }))
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, fromWarehouseId, soId])

  /** A customer's line with stickered rolls in the store: its rolls are picked, not typed. */
  const rollsOf = (l: OutLine) => {
    const info = rollInfo[infoKey(l)]
    return parseWhose(l.whose).ownership === 'CUSTOMER_OWNED' && info?.rolls.length ? info : null
  }
  const qtyOf = (l: OutLine) => (l.rolls.length ? Math.round(l.rolls.reduce((t, r) => t + num(r.qty), 0) * 1000) / 1000 : num(l.qty))
  /** The value per unit the line takes: from the rolls' receipts, the store's value, or none known. */
  const knownValue = (l: OutLine): { value: number | null; from: string } => {
    const info = rollInfo[infoKey(l)]
    if (!info) return { value: null, from: '' }
    if (l.rolls.length) {
      const picked = l.rolls.map((p) => ({ p, r: info.rolls.find((x) => x.id === p.packageId) }))
      if (picked.some((x) => x.r?.value == null)) return { value: null, from: "a roll's receipt gives no value" }
      const q = qtyOf(l)
      return { value: q > 0 ? Math.round((picked.reduce((t, x) => t + x.r!.value! * num(x.p.qty), 0) / q) * 10000) / 10000 : null, from: "the customer's receipt" }
    }
    return info.value.value != null
      ? { value: info.value.value, from: info.value.source === 'STOCK' ? 'its stock value' : "the customer's receipt" }
      : { value: null, from: '' }
  }
  /** Newer rolls picked while older ones stay on the rack: first-in-first-out needs a reason. */
  const outOfOrder = lines.some((l) => {
    const info = rollsOf(l)
    if (!info || !l.rolls.length) return false
    const picked = new Set(l.rolls.map((r) => r.packageId))
    const lastPicked = Math.max(...info.rolls.map((r, i) => (picked.has(r.id) ? i : -1)))
    return info.rolls.some((r, i) => i < lastPicked && !picked.has(r.id) && r.receipt !== info.rolls[lastPicked].receipt)
  })

  const setLine = (index: number, patch: Partial<OutLine>) =>
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)))
  /** A copy of a line, put just under it. */
  const copyLine = (index: number) =>
    setLines((prev) => (prev[index] ? [...prev.slice(0, index + 1), { ...prev[index] }, ...prev.slice(index + 1)] : prev))

  const filled = lines.filter((l) => l.itemId && qtyOf(l) > 0)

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

  const subCategoriesOf = (mainId: string) => {
    const m = new Map<string, string>()
    for (const it of items) {
      const c = it.category
      if (c && (c.parent?.id ?? c.parentId) === mainId) m.set(c.id, c.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }

  const itemsFor = (l: OutLine) =>
    items.filter((it) => {
      const p = placeOf(it)
      return (!l.categoryId || p.main === l.categoryId) && (!l.subCategoryId || p.sub === l.subCategoryId)
    })

  /** What the store it leaves from holds of an item, for the owner and size the line chose. */
  const onHand = (l: OutLine) => held.find((h) => h.itemId === l.itemId && heldKey(h) === l.whose)?.qty ?? 0

  const fromName = warehouses.find((w) => w.id === fromWarehouseId)?.name

  const save = async () => {
    setError(null)
    if (!jobWorkerId) return setError('Which unit is doing the work?')
    if (process.trim().length < 2) return setError('Say what the work is — cutting, dyeing, stitching.')
    if (!fromWarehouseId) return setError('Which store does it leave?')
    if (!toWarehouseId) return setError("Which store stands for the unit's floor?")
    if (fromWarehouseId === toWarehouseId) return setError('It has to go to a different store from the one it leaves.')
    if (atStore.length && !fromJobWorkerId) return setError(`${fromName} is a job worker's floor. Say which job worker it is being sent on from.`)
    if (fromJobWorkerId && fromJobWorkerId === jobWorkerId) return setError('It is already with that unit. Pick the unit it goes on to.')
    if (filled.length === 0) return setError('Add at least one item with a quantity.')
    const over = filled.find((l) => qtyOf(l) > onHand(l) + 1e-9)
    if (over) {
      const it = items.find((x) => x.id === over.itemId)
      return setError(`${fromName} has only ${fmt(onHand(over))} ${it?.uom?.symbol ?? ''} of ${it ? named(it) : 'that item'} for that owner.`)
    }
    // A customer's material goes out only for their own order.
    const order = orders.find((o) => o.id === soId)
    const wrong = order && filled.find((l) => parseWhose(l.whose).ownerCustomerId && parseWhose(l.whose).ownerCustomerId !== order.customerId)
    if (wrong) return setError(`${order!.soNumber} is ${order!.customer?.name ?? 'another customer'}'s order; another customer's material cannot go out against it.`)
    // A customer's fabric in stickered rolls goes out roll by roll.
    const unpicked = lines.find((l) => l.itemId && rollsOf(l) && !l.rolls.length && num(l.qty) > 0)
    if (unpicked) {
      const it = items.find((x) => x.id === unpicked.itemId)
      return setError(`Pick the rolls of ${it ? named(it) : 'that item'} going out — tick them or scan their barcodes.`)
    }
    // Never sent without a value: type one where none is known.
    const noValue = filled.find((l) => knownValue(l).value == null && num(l.value) <= 0)
    if (noValue) {
      const it = items.find((x) => x.id === noValue.itemId)
      return setError(`No value is known for ${it ? named(it) : 'that item'}. Type its material unit value — a manager approves it before the goods leave.`)
    }

    setSaving(true)
    try {
      const res = await api.post<{ message?: string; data: { id: string; challanNumber: string; status: string } }>('/inventory/job-work', {
        jobWorkerId,
        process: process.trim(),
        fromWarehouseId,
        toWarehouseId,
        fromJobWorkerId: atStore.length ? fromJobWorkerId || null : null,
        fifoReason: fifoReason.trim() || null,
        expectedBackOn: expectedBackOn || null,
        vehicleNo: vehicleNo || null,
        transporter: transporter.trim() || null,
        lrNumber: lrNumber || null,
        lrDate: lrDate || null,
        eWayBillNo: eWayBillNo.trim() || null,
        eWayBillDate: eWayBillDate || null,
        notes: notes || null,
        soId: soId || null,
        lines: filled.map((l) => {
          const known = knownValue(l).value
          const typed = num(l.value)
          return {
            itemId: l.itemId,
            qty: qtyOf(l),
            ...parseWhose(l.whose),
            // Sent only when typed: where none is known, or to change it — a manager then approves.
            ...((known == null || l.changeValue) && typed > 0 ? { declaredUnitValue: typed } : {}),
            ...(l.rolls.length ? { rolls: l.rolls.map((r) => ({ packageId: r.packageId, qty: num(r.qty), baleNo: r.baleNo.trim() || null })) } : {}),
          }
        }),
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      // The picked rolls' stickers moved with the goods on the server.
      onSaved(res.message ?? `${res.data.challanNumber} saved.`, { type: 'JOB_WORK', id: res.data.id })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }

  const sendButton = (
    <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || loadingLists}>
      {saving ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
      Send it out
    </button>
  )

  const storeSelect = (value: string, onChange: (v: string) => void, other: string, label: string) => (
    <SmartSelect className="form-input" value={value} onChange={(e) => onChange(e.target.value)} disabled={loadingLists} aria-label={label}>
      <option value="">{loadingLists ? 'Loading...' : 'Choose a store...'}</option>
      {warehouses
        .filter((w) => w.id !== other)
        .map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
    </SmartSelect>
  )

  return (
    <FormFrame
      icon={Send}
      title="Send out for job work"
      subtitle="The goods stay whoever's they are — ours, or the customer's. They move to the store standing for that unit's floor, so the stock screen still shows them, just somewhere else."
      width="max-w-6xl"
      primary={sendButton}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={`${filled.length} ${filled.length === 1 ? 'item' : 'items'} to send. A delivery challan is made for the lorry.`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Factory} title="Job worker & work">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block min-w-0">
            <Req>Unit doing the work</Req>
            <SmartSelect className="form-input" value={jobWorkerId} onChange={(e) => setJobWorkerId(e.target.value)} disabled={loadingLists} autoFocus>
              <option value="">{loadingLists ? 'Loading...' : 'Choose a unit...'}</option>
              {workers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block min-w-0">
            <Req>What is the work</Req>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={process}
              onChange={(e) => setProcess(e.target.value)}
              placeholder="Cutting, stitching, dyeing — navy"
            />
          </label>
          <label className="block min-w-0">
            <Req>Leaves from</Req>
            {storeSelect(fromWarehouseId, setFromWarehouseId, toWarehouseId, 'Leaves from')}
          </label>
          <label className="block min-w-0">
            <Req>Goes to</Req>
            {storeSelect(toWarehouseId, setToWarehouseId, fromWarehouseId, 'Goes to')}
            <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">The store that stands for the unit&apos;s floor.</span>
          </label>
          {atStore.length > 0 && (
            // Material at a job worker sent straight on to another (section 143(1)(a)):
            // their challans count it as settled, and it keeps its GST date.
            <label className="block min-w-0 sm:col-span-2">
              <Req>Sent on from (the unit it is with now)</Req>
              <SmartSelect className="form-input" value={fromJobWorkerId} onChange={(e) => setFromJobWorkerId(e.target.value)} aria-label="Sent on from">
                <option value="">Choose the job worker…</option>
                {atStore.map((w) => (
                  <option key={w.id} value={w.id} data-sub={`${w.challans} open ${w.challans === 1 ? 'challan' : 'challans'}`}>
                    {w.name}
                  </option>
                ))}
              </SmartSelect>
              <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
                {fromName} is a job worker&apos;s floor: this sends it straight on to the next unit, settled on their challans, its GST date unchanged.
              </span>
            </label>
          )}
        </div>
      </Section>

      <Section icon={Truck} title="Dispatch">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block min-w-0">
            <span className="form-label">Expected back</span>
            <input type="date" className="form-input" value={expectedBackOn} onChange={(e) => setExpectedBackOn(e.target.value)} />
            <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">As agreed with the unit. The GST date is worked out by itself.</span>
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
            <span className="form-label">Transporter</span>
            <input className="form-input" value={transporter} onChange={(e) => setTransporter(e.target.value)} placeholder="Who carries it" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR date</span>
            <input type="date" className="form-input" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill no.</span>
            <input className="form-input" value={eWayBillNo} onChange={(e) => setEWayBillNo(e.target.value)} placeholder="12 digits" />
            <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">Needed for any job work to another state, whatever the value.</span>
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill date</span>
            <input type="date" className="form-input" value={eWayBillDate} onChange={(e) => setEWayBillDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">For order</span>
            <SmartSelect className="form-input" value={soId} onChange={(e) => setSoId(e.target.value)} disabled={loadingLists} aria-label="For sales order">
              <option value="">No order</option>
              {orders.map((o) => (
                <option key={o.id} value={o.id} data-sub={o.customer?.name}>
                  {o.soNumber}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block min-w-0 sm:col-span-2 lg:col-span-4">
            <span className="form-label">Note</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Anything the unit should know"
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
            onClick={() => setLines((prev) => [...prev, emptyOut()])}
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
                <th>Whose stock</th>
                <th style={{ textAlign: 'right' }}>{fromName ? `In ${fromName}` : 'In the store'}</th>
                <th style={{ textAlign: 'right' }}>Quantity to send</th>
                <th style={{ textAlign: 'right' }}>Material unit value</th>
                <th style={{ width: 80 }} />
              </tr>
            </thead>
            <tbody data-grid>
              {lines.map((line, i) => {
                const item = items.find((x) => x.id === line.itemId)
                const uom = item?.uom?.symbol ?? ''
                const subs = line.categoryId ? subCategoriesOf(line.categoryId) : []
                const choices = itemsFor(line)
                const have = line.itemId && fromWarehouseId ? onHand(line) : null
                const owners = held.filter((h) => h.itemId === line.itemId)
                const over = have !== null && qtyOf(line) > have + 1e-9
                const rollsHere = rollsOf(line)
                const known = knownValue(line)
                const typing = known.value == null || line.changeValue
                return (
                  <Fragment key={i}>
                  <tr data-grid-row className="align-top">
                    <td className="text-muted-foreground pt-4 text-xs tabular-nums">{i + 1}</td>
                    {/* Category and sub-category narrow the item list, as on the other forms. */}
                    <td className="min-w-[320px]">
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
                          <option value="">{!line.categoryId ? 'Sub-category' : subs.length ? 'All sub-categories' : 'No sub-categories'}</option>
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
                          const offered = held.filter((h) => h.itemId === e.target.value)
                          setLine(i, {
                            itemId: e.target.value,
                            rolls: [],
                            whose: offered.length === 1 ? heldKey(offered[0]) : OURS,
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
                    <td className="min-w-[200px] pt-1.5">
                      <SmartSelect
                        className="form-input h-9"
                        value={line.whose}
                        onChange={(e) => setLine(i, { whose: e.target.value, rolls: [] })}
                        disabled={!line.itemId}
                        aria-label={`Whose stock on line ${i + 1}`}
                      >
                        {!owners.some((h) => heldKey(h) === OURS) && <option value={OURS}>Ours</option>}
                        {owners.map((h) => (
                          <option key={heldKey(h)} value={heldKey(h)}>
                            {h.ownership === 'CUSTOMER_OWNED' ? `${h.ownerName ?? 'Customer'}'s` : 'Ours'}
                            {h.sizeCode ? ` · size ${h.sizeCode}` : ''}
                          </option>
                        ))}
                      </SmartSelect>
                    </td>
                    <td className="whitespace-nowrap pt-4 text-right text-sm tabular-nums">
                      {have === null ? (
                        <span className="text-muted-foreground">{line.itemId ? 'pick the store' : '—'}</span>
                      ) : (
                        <span className={have > 0 ? 'text-foreground' : 'text-red-500'}>
                          {fmt(have)} {uom}
                        </span>
                      )}
                    </td>
                    <td className="min-w-[130px]">
                      {rollsHere ? (
                        // A customer's rolls: the quantity is what is picked below.
                        <div className="pt-2.5 text-right text-sm tabular-nums">
                          <span className="font-medium text-foreground">
                            {fmt(qtyOf(line))} {uom}
                          </span>
                          <div className="text-muted-foreground text-[11px]">
                            {line.rolls.length ? `from ${line.rolls.length} ${line.rolls.length === 1 ? 'roll' : 'rolls'}` : 'pick the rolls below'}
                          </div>
                        </div>
                      ) : (
                        <div className="relative">
                          <StepInput
                            decimals
                            className={`form-input h-9 pr-10 text-right ${over ? 'border-red-500/60' : ''}`}
                            value={line.qty}
                            onValueChange={(v) => setLine(i, { qty: v })}
                            aria-label={`Quantity on line ${i + 1}`}
                          />
                          {uom && (
                            <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{uom}</span>
                          )}
                        </div>
                      )}
                      {over && <p className="mt-1 text-right text-[11px] text-red-500">More than the store has</p>}
                    </td>
                    {/* The value printed on the challan: never assumed zero. Typed, it waits for a manager. */}
                    <td className="min-w-[150px]">
                      {!line.itemId ? (
                        <span className="text-muted-foreground block pt-2.5 text-right text-sm">—</span>
                      ) : typing ? (
                        <>
                          <div className="relative">
                            <span className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs">₹</span>
                            <StepInput
                              decimals
                              className={`form-input h-9 pl-6 text-right ${known.value == null && num(line.value) <= 0 ? 'border-amber-500/60' : ''}`}
                              value={line.value}
                              onValueChange={(v) => setLine(i, { value: v })}
                              aria-label={`Material unit value on line ${i + 1}`}
                            />
                          </div>
                          <p className="mt-1 text-right text-[11px] leading-snug text-amber-600">
                            {known.value == null ? `Not known${known.from ? ` (${known.from})` : ''} — ` : ''}a manager approves it before the goods leave
                          </p>
                          {line.changeValue && (
                            <button type="button" className="btn-ghost h-6 w-full justify-end px-0 text-[11px]" onClick={() => setLine(i, { changeValue: false, value: '' })}>
                              Keep ₹{money(known.value ?? 0)}
                            </button>
                          )}
                        </>
                      ) : (
                        <div className="pt-1.5 text-right">
                          <div className="text-sm font-medium tabular-nums text-foreground">₹{money(known.value!)}</div>
                          <div className="text-muted-foreground text-[11px]">from {known.from}</div>
                          <button type="button" className="btn-ghost h-6 px-0 text-[11px]" onClick={() => setLine(i, { changeValue: true, value: String(known.value) })}>
                            Change
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="pt-1.5 text-right">
                      <div className="flex items-center justify-end">
                        <button
                          type="button"
                          className="btn-ghost text-muted-foreground p-1.5 hover:text-red-400"
                          onClick={() => setLines((prev) => (prev.length === 1 ? [emptyOut()] : prev.filter((_, x) => x !== i)))}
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
                  {rollsHere && (
                    <tr>
                      <td />
                      <td colSpan={6} className="pb-3 pt-0">
                        <RollPicker info={rollsHere} picked={line.rolls} onChange={(next) => setLine(i, { rolls: next })} uom={uom} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
        {outOfOrder && (
          <label className="mt-4 block">
            <span className="form-label">Why newer rolls first?</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={fifoReason}
              onChange={(e) => setFifoReason(e.target.value)}
              placeholder="Older rolls are still on the rack — matching lot or shade, the customer's choice… (store manager)"
            />
          </label>
        )}
      </Section>
    </FormFrame>
  )
}

interface ChallanLine {
  id: string
  qty: string | number
  outstanding: number
  item: { id: string; name: string; uom: { symbol: string } | null } & ShadeFields
}

interface ReturnEntry {
  consumed: string
  itemId: string
  received: string
  /** Came back but not passed: into the store held, apart from the good. */
  rejected: string
  damaged: string
  wasted: string
  warehouseId: string
}

/** Good + rejected + damaged + wasted against what is being settled, when the same thing came back. */
const balanceOf = (e: ReturnEntry | undefined, sentItemId: string) => {
  if (!e || e.itemId !== sentItemId || num(e.consumed) <= 0) return null
  const accounted = Math.round((num(e.received) + num(e.rejected) + num(e.damaged) + num(e.wasted)) * 1000) / 1000
  return { accounted, ok: Math.abs(accounted - num(e.consumed)) < 1e-9 }
}

export function ReceiveJobWorkDialog({
  challan,
  onClose,
  onSaved,
}: {
  challan: {
    id: string
    challanNumber: string
    process: string
    jobWorker: { name: string }
    fromWarehouse: { id: string; name: string }
    lines: ChallanLine[]
  }
  onClose: () => void
  /** `stickers`: the return just saved, for its sticker window. */
  onSaved: (message: string, stickers?: InwardRef) => void
}) {
  const [items, setItems] = useState<ItemOption[]>([])
  const [warehouses, setWarehouses] = useState<Option[]>([])
  /** A line's starting values: all that is still out comes back good, into the store it left. */
  const startOf = (l: ChallanLine): ReturnEntry => ({
    consumed: l.outstanding > 0 ? String(l.outstanding) : '',
    itemId: l.item.id,
    received: l.outstanding > 0 ? String(l.outstanding) : '',
    rejected: '',
    damaged: '',
    wasted: '',
    warehouseId: challan.fromWarehouse.id,
  })
  // Filled the moment the form opens, from the challan itself (1 Dec 2026). They used to be filled
  // only once the item and store lists had loaded, which wiped out anything typed in that moment.
  const [entries, setEntries] = useState<Record<string, ReturnEntry>>(() => Object.fromEntries(challan.lines.map((l) => [l.id, startOf(l)])))
  // A line new to the challan gets its starting values; a line already there keeps what was typed.
  useEffect(() => {
    setEntries((prev) => Object.fromEntries(challan.lines.map((l) => [l.id, prev[l.id] ?? startOf(l)])))
    // startOf reads only the challan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challan])
  const [theirChallanNo, setTheirChallanNo] = useState('')
  const [theirChallanDate, setTheirChallanDate] = useState('')
  const [returnDate, setReturnDate] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [notes, setNotes] = useState('')
  const [loadingLists, setLoadingLists] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [i, w] = await Promise.all([
          everyItem<ItemOption>({ active: true, sort: 'name', order: 'asc' }),
          masterResource<Option>('warehouses').list({ limit: 100, active: true }),
        ])
        if (cancelled) return
        // The items sent are always offered, even if one has since been switched off.
        const sent = challan.lines.map((l) => l.item).filter((s) => !i.some((x) => x.id === s.id))
        setItems([...sent, ...i.filter((it) => !isExpenseItem(it))])
        setWarehouses(w.data)
        // The quantities are not touched here: they were filled when the form opened, and may have been changed since.
      } catch {
        if (!cancelled) setError('Could not load items and stores.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [challan])

  const setEntry = (id: string, patch: Partial<ReturnEntry>) => setEntries((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))

  const settling = challan.lines.filter((l) => num(entries[l.id]?.consumed ?? '') > 0)

  const save = async () => {
    setError(null)
    const lines = challan.lines.map((l) => ({ line: l, e: entries[l.id] })).filter(({ e }) => e && num(e.consumed) > 0)

    if (lines.length === 0) return setError('Enter what came back on at least one line.')
    if (lines.some(({ e }) => !e.warehouseId)) return setError('Every line needs a store to go into.')
    const over = lines.find(({ line, e }) => num(e.consumed) > line.outstanding + 1e-9)
    if (over) return setError(`Only ${fmt(over.line.outstanding)} ${over.line.item.uom?.symbol ?? ''} of ${named(over.line.item)} is still out.`)
    const unbalanced = lines.find(({ line, e }) => balanceOf(e, line.item.id)?.ok === false)
    if (unbalanced) {
      const e = unbalanced.e
      return setError(
        `${named(unbalanced.line.item)}: ${fmt(num(e.received))} good + ${fmt(num(e.rejected))} rejected + ${fmt(num(e.damaged))} damaged + ${fmt(num(e.wasted))} wasted has to come to the ${fmt(num(e.consumed))} being settled.`,
      )
    }

    setSaving(true)
    try {
      const res = await api.post<{ message?: string; data: { challanNumber: string }; returnId?: string }>(`/inventory/job-work/${challan.id}/returns`, {
        theirChallanNo: theirChallanNo || null,
        theirChallanDate: theirChallanDate || null,
        ...(returnDate ? { returnDate } : {}),
        vehicleNo: vehicleNo.trim() || null,
        lrNumber: lrNumber.trim() || null,
        eWayBillNo: eWayBillNo.trim() || null,
        notes: notes || null,
        lines: lines.map(({ line, e }) => ({
          challanLineId: line.id,
          consumedQty: num(e.consumed),
          itemId: e.itemId,
          receivedQty: num(e.received),
          rejectedQty: num(e.rejected),
          damagedQty: num(e.damaged),
          wastedQty: num(e.wasted),
          warehouseId: e.warehouseId,
        })),
      })
      onSaved(res.message ?? 'Return saved.', res.returnId ? { type: 'JOB_WORK_RETURN', id: res.returnId } : undefined)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }

  const takeButton = (
    <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || loadingLists}>
      {saving ? <Loader2 size={15} className="animate-spin" /> : <Undo2 size={15} />}
      Take it back
    </button>
  )

  const qtyInput = (value: string, onChange: (v: string) => void, label: string, uom: string, disabled: boolean, bad = false) => (
    <div className="relative">
      <StepInput
        decimals
        className={`form-input h-9 pr-10 text-right ${bad ? 'border-red-500/60' : ''}`}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        placeholder="0"
        aria-label={label}
      />
      {uom && <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{uom}</span>}
    </div>
  )

  return (
    <FormFrame
      icon={Undo2}
      title={`Take back ${challan.challanNumber}`}
      subtitle={`${challan.process} at ${challan.jobWorker.name}. Good + rejected + damaged + wasted must add up to what is being settled. Rejected comes into the store held, apart from the good; damaged pieces can be charged to the unit on a debit note. If the unit made something of it, change the item that came back.`}
      width="max-w-6xl"
      primary={takeButton}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={`${settling.length} of ${challan.lines.length} ${challan.lines.length === 1 ? 'line' : 'lines'} being settled.`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={FileText} title="Their paperwork">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
          <label className="block min-w-0">
            <span className="form-label">Their challan no.</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={theirChallanNo}
              onChange={(e) => setTheirChallanNo(e.target.value)}
              placeholder="As on their paperwork"
              autoFocus
            />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Their challan date</span>
            <input type="date" className="form-input" value={theirChallanDate} onChange={(e) => setTheirChallanDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Came back on</span>
            <input type="date" className="form-input" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Vehicle number</span>
            <input className="form-input" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill no.</span>
            <input className="form-input" value={eWayBillNo} onChange={(e) => setEWayBillNo(e.target.value)} />
          </label>
          <label className="block min-w-0 sm:col-span-3 lg:col-span-6">
            <span className="form-label">Note</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Anything worth remembering about this lot"
            />
          </label>
        </div>
      </Section>

      <Section icon={Boxes} title="Items">
        <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
          <table className="data-table w-full [&>tbody>tr>td]:px-3 [&>thead>tr>th]:px-3">
            <thead>
              <tr>
                <th style={{ width: 36 }}>#</th>
                <th>Sent</th>
                <th style={{ textAlign: 'right' }}>Still out</th>
                <th style={{ textAlign: 'right' }}>Settling</th>
                <th>Came back as</th>
                <th style={{ textAlign: 'right' }}>Good back</th>
                <th style={{ textAlign: 'right' }}>Rejected</th>
                <th style={{ textAlign: 'right' }}>Damaged</th>
                <th style={{ textAlign: 'right' }}>Wasted</th>
                <th>Into store</th>
              </tr>
            </thead>
            <tbody data-grid>
              {challan.lines.map((l, i) => {
                const e = entries[l.id]
                const done = l.outstanding <= 0
                const sentUom = l.item.uom?.symbol ?? ''
                const backUom = items.find((x) => x.id === e?.itemId)?.uom?.symbol ?? sentUom
                return (
                  <tr key={l.id} data-grid-row className={done ? 'opacity-60' : undefined}>
                    <td className="text-muted-foreground text-xs tabular-nums">{i + 1}</td>
                    <td className="min-w-[180px]">
                      <div className="text-sm font-medium text-foreground">{l.item.name}</div>
                      {itemShade(l.item) && <div className="text-muted-foreground text-xs">{itemShade(l.item)}</div>}
                      <div className="text-muted-foreground text-[11px]">
                        {fmt(Number(l.qty))} {sentUom} sent
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-right text-sm tabular-nums">
                      {done ? (
                        <span className="badge-success">all back</span>
                      ) : (
                        <span className="font-medium text-amber-500">
                          {fmt(l.outstanding)} {sentUom}
                        </span>
                      )}
                    </td>
                    <td className="min-w-[120px]">
                      {qtyInput(
                        e?.consumed ?? '',
                        (v) => setEntry(l.id, { consumed: v }),
                        `Quantity of ${l.item.name} being settled`,
                        sentUom,
                        done,
                        num(e?.consumed ?? '') > l.outstanding + 1e-9,
                      )}
                    </td>
                    <td className="min-w-[200px]">
                      <SmartSelect
                        className="form-input h-9"
                        value={e?.itemId ?? ''}
                        onChange={(ev) => setEntry(l.id, { itemId: ev.target.value })}
                        disabled={done || loadingLists}
                        aria-label={`What came back for ${l.item.name}`}
                      >
                        {items.map((it) => (
                          <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
                            {it.name}
                          </option>
                        ))}
                      </SmartSelect>
                    </td>
                    <td className="min-w-[120px]">
                      {qtyInput(e?.received ?? '', (v) => setEntry(l.id, { received: v }), `Good quantity back for ${l.item.name}`, backUom, done, balanceOf(e, l.item.id)?.ok === false)}
                      {balanceOf(e, l.item.id)?.ok === false && (
                        <p className="mt-1 text-right text-[11px] text-red-500">
                          adds up to {fmt(balanceOf(e, l.item.id)!.accounted)}, not {fmt(num(e!.consumed))}
                        </p>
                      )}
                    </td>
                    <td className="min-w-[110px]">
                      {qtyInput(e?.rejected ?? '', (v) => setEntry(l.id, { rejected: v }), `Came back rejected for ${l.item.name}`, backUom, done)}
                    </td>
                    <td className="min-w-[110px]">
                      {qtyInput(e?.damaged ?? '', (v) => setEntry(l.id, { damaged: v }), `Damaged at the unit for ${l.item.name}`, backUom, done)}
                    </td>
                    <td className="min-w-[110px]">
                      {qtyInput(e?.wasted ?? '', (v) => setEntry(l.id, { wasted: v }), `Wasted for ${l.item.name}`, sentUom, done)}
                    </td>
                    <td className="min-w-[160px]">
                      <SmartSelect
                        className="form-input h-9"
                        value={e?.warehouseId ?? ''}
                        onChange={(ev) => setEntry(l.id, { warehouseId: ev.target.value })}
                        disabled={done || loadingLists}
                        aria-label={`Store for ${l.item.name}`}
                      >
                        <option value="">Choose a store...</option>
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </SmartSelect>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>
    </FormFrame>
  )
}
