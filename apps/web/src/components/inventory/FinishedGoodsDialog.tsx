'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Loader2, PackagePlus, Plus, Shirt, Trash2, Warehouse as WarehouseIcon, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { formatRupees, newRequestId } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SizeQtyGrid, sumSizes, type SizeOption } from '@/components/sales/SizeQtyGrid'
import { useEscape } from '@/lib/useEscape'
import { BundleScanBox, type ScannedBundle } from '@/components/production/floor/BundleScanBox'
import { ContractorField } from '@/components/production/floor/FloorPicks'

interface ItemOption {
  id: string
  code: string
  name: string
  color: string | null
  styleId: string | null
}
interface StyleOption {
  id: string
  sizeGroupId: string | null
}
interface SizeGroupOption {
  id: string
  sizes: Array<SizeOption & { sequence: number }>
}
interface WarehouseOption {
  id: string
  name: string
}
interface OrderOption {
  id: string
  soNumber: string
  status: string
  isJobWork?: boolean
  customer: { name: string }
}
type Rate = { rate: number; source: 'BOM' | 'STANDARD'; bomVersion: string | null } | null

interface LineDraft {
  key: string
  itemId: string
  sizes: Record<string, string>
  qty: string
  /** "B" for B-grade pieces: made, but not first quality. Kept apart in stock. */
  grade: 'A' | 'B'
}

let lineKey = 0
const blankLine = (): LineDraft => ({ key: `f${++lineKey}`, itemId: '', sizes: {}, qty: '', grade: 'A' })
const today = () => new Date().toISOString().slice(0, 10)

/**
 * Finished goods in: packed pieces into the finished-goods store, by item and
 * size. Each piece goes in at the style's approved BOM cost, else the item's
 * standard rate; the form shows which before anything is saved, and an item
 * with neither cannot be put in until one is set.
 */
export function FinishedGoodsDialog({
  open,
  onClose,
  onSaved,
  presetMoId = null,
}: {
  open: boolean
  onClose: () => void
  onSaved: (message: string) => void
  /** Opened from a manufacturing order: it is picked, and what its last step has passed comes in filled. */
  presetMoId?: string | null
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const [items, setItems] = useState<ItemOption[]>([])
  const [styles, setStyles] = useState<StyleOption[]>([])
  const [sizeGroups, setSizeGroups] = useState<SizeGroupOption[]>([])
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([])
  const [orders, setOrders] = useState<OrderOption[]>([])
  const [loading, setLoading] = useState(false)

  const [warehouseId, setWarehouseId] = useState('')
  const [receiptDate, setReceiptDate] = useState(today())
  const [soId, setSoId] = useState('')
  /** The manufacturing order packed for, among the order's open ones. */
  const [moId, setMoId] = useState('')
  const [mos, setMos] = useState<Array<{ id: string; moNumber: string; totalPlannedQty: number; totalPackedQty: number; purpose?: string }>>([])
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<LineDraft[]>([blankLine()])
  const [rates, setRates] = useState<Record<string, Rate>>({})

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Bundles scanned in (docs/16 R20–R22), who packed them (R37), and the order's last step for the pick.
  const [scannedIds, setScannedIds] = useState<Set<string>>(new Set())
  const [contractorId, setContractorId] = useState('')
  const [lastStepId, setLastStepId] = useState<string | null>(null)
  type StepBrief = { id: string; last: boolean; kind: string; isQcStep: boolean; execution: string }
  const stepsOf = useRef(new Map<string, StepBrief[]>())

  /*
   * An order picked: its manufacturing orders on the floor, so the pieces
   * count as packed against the right one. With exactly one, it is picked.
   * Someone without production rights simply does not see the box.
   */
  const pickOrder = (id: string) => {
    setSoId(id)
    setMoId('')
    setMos([])
    if (!id) return
    api
      .get<{ data: Array<{ id: string; moNumber: string; status: string; totalPlannedQty: number; totalPackedQty: number }> }>(
        `/production/orders?soId=${id}&limit=50`
      )
      .then((res) => {
        const live = res.data.filter((m) => !['DRAFT', 'CLOSED', 'COMPLETED'].includes(m.status))
        setMos(live)
        if (live.length === 1) setMoId(live[0].id)
      })
      .catch(() => {})
  }

  // Not for one order: the direct manufacturing orders (stock or samples) on the floor, to pack against.
  useEffect(() => {
    if (!open || soId) return
    let alive = true
    api
      .get<{ data: Array<{ id: string; moNumber: string; status: string; totalPlannedQty: number; totalPackedQty: number; purpose?: string }> }>('/production/orders?direct=1&limit=50')
      .then((res) => {
        if (alive) setMos(res.data.filter((m) => !['DRAFT', 'CLOSED', 'COMPLETED'].includes(m.status)))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, soId])

  // Escape closes this window only — not the ones behind it.
  useEscape(() => {
    if (!saving) onClose()
  }, open)
  // One id from opening the form to its save: a double click or a retry
  // reaches the server as the same request and receives the pieces once.
  const requestId = useRef(newRequestId())
  useEffect(() => {
    if (open) requestId.current = newRequestId()
  }, [open])
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    let alive = true
    setError(null)
    setReceiptDate(today())
    setSoId('')
    setMoId('')
    setMos([])
    setNotes('')
    setLines([blankLine()])
    setRates({})
    setScannedIds(new Set())
    setContractorId('')
    setLoading(true)
    void (async () => {
      try {
        const [it, st, sg, wh, so, lastIn] = await Promise.all([
          fetchEveryPage<ItemOption>((p) => `/masters/items?type=FINISHED_GOOD&active=true&limit=200&page=${p}&sort=name&order=asc`),
          // Production styles only: one still in sampling cannot be received as finished goods.
          fetchEveryPage<StyleOption>((p) => `/masters/styles?limit=200&stage=PRODUCTION&page=${p}`),
          fetchEveryPage<SizeGroupOption>((p) => `/masters/size-groups?limit=200&page=${p}`),
          api.get<{ data: WarehouseOption[] }>('/masters/warehouses?active=true&limit=100'),
          api.get<{ data: OrderOption[] }>('/sales/orders/options?open=1').catch(() => ({ data: [] as OrderOption[] })),
          api.get<{ data: Array<{ warehouseId: string }> }>('/finished-goods?limit=1').catch(() => ({ data: [] as Array<{ warehouseId: string }> })),
        ])
        if (!alive) return
        setItems(it.rows)
        setStyles(st.rows)
        setSizeGroups(sg.rows)
        setWarehouses(wh.data)
        setOrders(so.data.filter((o) => ['CONFIRMED', 'IN_PRODUCTION', 'PARTIALLY_DISPATCHED'].includes(o.status)))
        // Where finished goods went in last time (the mill keeps them in "Store",
        // not a store of their own); else one named for them; else the only one.
        const last = wh.data.find((w) => w.id === lastIn.data[0]?.warehouseId)
        const fg = last ?? wh.data.find((w) => /finish/i.test(w.name)) ?? (wh.data.length === 1 ? wh.data[0] : null)
        setWarehouseId(fg?.id ?? '')
        if (presetMoId) await fillFromOrder(presetMoId, () => alive, it.rows)
      } catch (err) {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not load the items, sizes and stores.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
    // fillFromOrder is a plain function of this render; re-running on it would refetch for nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, presetMoId])

  /*
   * From a manufacturing order with a route: the order and the manufacturing
   * order picked, and a line per garment with what its last step has passed,
   * size by size — and a B-grade line for what was set aside as B-grade. The
   * server takes exactly these off the floor, so nothing is typed twice.
   */
  async function fillFromOrder(id: string, alive: () => boolean, itemList: ItemOption[]) {
    type MoBrief = {
      id: string
      moNumber: string
      soId: string | null
      purpose?: string
      totalPlannedQty: number
      totalPackedQty: number
      steps: Array<{ id: string }>
      lines: Array<{ id: string; styleId: string; color: string; soLine: { item: { id: string } } | null }>
    }
    type FlowBrief = {
      steps: Array<{ id: string; last: boolean; kind: string; isQcStep: boolean; execution: string }>
      // sizes: a bundle holding pieces made as another size (since 12 Nov 2026) says each size's pieces at a place.
      bundles: Array<{
        line: { id: string } | null
        size: { id: string } | null
        places: Array<{ stepId: string; bucket: string; vendorId: string | null; qty: number; sizes?: Array<{ sizeId: string | null; qty: number }> }>
      }>
    }
    const mo = (await api.get<{ data: MoBrief }>(`/production/orders/${id}`)).data
    if (!alive()) return
    setSoId(mo.soId ?? '')
    setMos([{ id: mo.id, moNumber: mo.moNumber, totalPlannedQty: mo.totalPlannedQty, totalPackedQty: mo.totalPackedQty, purpose: mo.purpose }])
    setMoId(mo.id)
    if (!mo.steps.length) return
    const flow = (await api.get<{ data: FlowBrief }>(`/production/orders/${id}/flow`)).data
    if (!alive()) return
    const last = new Set(flow.steps.filter((s) => s.last).map((s) => s.id))
    // A working last step on our own floor (packing) packs straight from in hand, as the server does.
    const fromHand = new Set(flow.steps.filter((s) => s.last && s.kind !== 'CUTTING' && !s.isQcStep && s.kind !== 'QC' && s.execution === 'IN_HOUSE').map((s) => s.id))
    // An order's line is its item; a direct order's (stock or samples), the style's finished item in that colour.
    const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
    const itemOfLine = new Map(
      mo.lines.map((l) => [l.id, l.soLine?.item.id ?? itemList.find((i) => i.styleId === l.styleId && same(i.color, l.color))?.id ?? ''])
    )
    const ready = new Map<string, { sizes: Record<string, number>; total: number }>()
    const add = (key: string, sizeId: string | null, n: number) => {
      const r = ready.get(key) ?? { sizes: {}, total: 0 }
      if (sizeId) r.sizes[sizeId] = (r.sizes[sizeId] ?? 0) + n
      r.total += n
      ready.set(key, r)
    }
    for (const b of flow.bundles) {
      const itemId = b.line ? itemOfLine.get(b.line.id) : ''
      if (!itemId) continue
      for (const p of b.places) {
        if (p.vendorId || p.qty <= 0) continue
        // Each size as the pieces are now; a bundle of one size is all its own.
        const parts = p.sizes?.length ? p.sizes : [{ sizeId: b.size?.id ?? null, qty: p.qty }]
        for (const part of parts) {
          if ((p.bucket === 'DONE' && last.has(p.stepId)) || (p.bucket === 'WIP' && fromHand.has(p.stepId))) add(`${itemId}|A`, part.sizeId, part.qty)
          if (p.bucket === 'B_GRADE') add(`${itemId}|B`, part.sizeId, part.qty)
        }
      }
    }
    const filled = [...ready.entries()].map(([key, r]) => {
      const [itemId, grade] = key.split('|')
      return {
        ...blankLine(),
        itemId,
        grade: grade as 'A' | 'B',
        sizes: Object.fromEntries(Object.entries(r.sizes).map(([s, n]) => [s, String(n)])),
        qty: String(r.total),
      }
    })
    if (filled.length) setLines(filled.sort((a, b) => a.itemId.localeCompare(b.itemId) || a.grade.localeCompare(b.grade)))
  }

  /** An order's steps, read once: which is last, and whether it packs straight from in hand. */
  async function stepsFor(id: string) {
    const had = stepsOf.current.get(id)
    if (had) return had
    const steps = (await api.get<{ data: { steps: StepBrief[] } }>(`/production/orders/${id}/flow`)).data.steps
    stepsOf.current.set(id, steps)
    return steps
  }
  // The order's last step: whose contractors the "Packed by" pick offers.
  useEffect(() => {
    setLastStepId(null)
    if (!open || !moId) return
    let alive = true
    stepsFor(moId)
      .then((steps) => alive && setLastStepId(steps.find((s) => s.last)?.id ?? null))
      .catch(() => {})
    return () => {
      alive = false
    }
    // stepsFor reads a ref: re-running on it would refetch for nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, moId])

  /*
   * A bundle scanned (docs/16 R20–R22): what it has ready at the order's last
   * step joins the line of its item and grade, size by size; the order is
   * picked from it. A bundle of another order, one scanned twice, or one with
   * nothing ready is refused, saying where it is.
   */
  async function addScanned(b: ScannedBundle): Promise<{ tone: 'ok' | 'info' | 'warn'; text: string }> {
    if (scannedIds.has(b.id)) return { tone: 'info', text: `${b.code} is already on this receipt: added once.` }
    if (moId && b.moId !== moId) return { tone: 'warn', text: `${b.code} is on ${b.moNumber}, not the manufacturing order picked. ${b.where}` }
    const steps = await stepsFor(b.moId)
    const last = new Set(steps.filter((s) => s.last).map((s) => s.id))
    const fromHand = new Set(steps.filter((s) => s.last && s.kind !== 'CUTTING' && !s.isQcStep && s.kind !== 'QC' && s.execution === 'IN_HOUSE').map((s) => s.id))
    const same = (x: string | null | undefined, y: string | null | undefined) => (x ?? '').trim().toLowerCase() === (y ?? '').trim().toLowerCase()
    const itemId = b.itemId ?? items.find((i) => i.styleId === b.styleId && same(i.color, b.color))?.id ?? ''
    if (!itemId) return { tone: 'warn', text: `${b.code}: no finished item for ${b.style} ${b.color} in Masters → Items. Add it, then scan again.` }
    const ready: Record<'A' | 'B', Record<string, number>> = { A: {}, B: {} }
    let readyTotal = 0
    for (const p of b.places) {
      if (p.vendorId || p.qty <= 0) continue
      const grade = (p.bucket === 'DONE' && last.has(p.stepId)) || (p.bucket === 'WIP' && fromHand.has(p.stepId)) ? 'A' : p.bucket === 'B_GRADE' ? 'B' : null
      if (!grade) continue
      for (const part of p.sizes.length ? p.sizes : [{ sizeId: b.sizeId, qty: p.qty }]) {
        if (part.qty <= 0) continue
        ready[grade][part.sizeId ?? ''] = (ready[grade][part.sizeId ?? ''] ?? 0) + part.qty
        readyTotal += part.qty
      }
    }
    if (!readyTotal) return { tone: 'warn', text: `${b.where} Nothing of it is ready for finished goods.` }
    // The order, picked from the bundle when none is yet.
    if (!moId) {
      const mo = (await api.get<{ data: { id: string; moNumber: string; soId: string | null; purpose?: string; totalPlannedQty: number; totalPackedQty: number } }>(`/production/orders/${b.moId}`)).data
      setSoId(mo.soId ?? '')
      setMos([{ id: mo.id, moNumber: mo.moNumber, totalPlannedQty: mo.totalPlannedQty, totalPackedQty: mo.totalPackedQty, purpose: mo.purpose }])
      setMoId(mo.id)
    }
    const run = runOf(itemById.get(itemId))
    setLines((ls) => {
      // An empty first line is taken over rather than left blank above the scanned ones.
      let next = [...ls]
      if (next.length === 1 && !next[0].itemId) next = []
      for (const grade of ['A', 'B'] as const) {
        const sizesReady = ready[grade]
        const n = Object.values(sizesReady).reduce((s, q) => s + q, 0)
        if (!n) continue
        const at = next.findIndex((l) => l.itemId === itemId && l.grade === grade)
        const line = at >= 0 ? { ...next[at] } : { ...blankLine(), itemId, grade }
        if (run) {
          const sizes = { ...line.sizes }
          for (const [sizeId, q] of Object.entries(sizesReady)) if (sizeId) sizes[sizeId] = String((Number(sizes[sizeId]) || 0) + q)
          line.sizes = sizes
        } else {
          line.qty = String((Number(line.qty) || 0) + n)
        }
        if (at >= 0) next[at] = line
        else next.push(line)
      }
      return next
    })
    setScannedIds((s) => new Set(s).add(b.id))
    return { tone: 'ok', text: `${b.code} added: ${readyTotal.toLocaleString('en-IN')} pcs ready.` }
  }

  // The value each picked item goes in at, asked of the server as items are picked.
  const pickedIds = useMemo(() => [...new Set(lines.map((l) => l.itemId).filter(Boolean))].sort().join(','), [lines])
  useEffect(() => {
    if (!open || !pickedIds) return
    let alive = true
    api
      // With the MO, its own BOM versions: what the receipt will value the pieces at.
      .get<{ data: Record<string, Rate> }>(`/finished-goods/rates?itemIds=${pickedIds}${moId ? `&moId=${moId}` : ''}`)
      .then((res) => alive && setRates((r) => ({ ...r, ...res.data })))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, pickedIds, moId])

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const groupOfStyle = useMemo(() => new Map(styles.map((s) => [s.id, s.sizeGroupId])), [styles])
  const sizesOfGroup = useMemo(
    () => new Map(sizeGroups.map((g) => [g.id, [...g.sizes].sort((a, b) => a.sequence - b.sequence)])),
    [sizeGroups]
  )
  const runOf = (item: ItemOption | undefined): SizeOption[] | null => {
    const g = item?.styleId ? groupOfStyle.get(item.styleId) : null
    const run = g ? sizesOfGroup.get(g) : null
    return run && run.length ? run : null
  }

  // An order picked from a scanned bundle or the manufacturing order, past the
  // open orders listed (their first 300): read on its own, so whether it is job
  // work is known and the box shows it (12 Dec 2026).
  useEffect(() => {
    if (!open || !soId || orders.some((o) => o.id === soId)) return
    let alive = true
    api
      .get<{ data: OrderOption }>(`/sales/orders/${soId}`)
      .then((r) => {
        if (!alive) return
        const o = r.data
        setOrders((os) => (os.some((x) => x.id === o.id) ? os : [{ id: o.id, soNumber: o.soNumber, status: o.status, isJobWork: o.isJobWork, customer: { name: o.customer?.name ?? '' } }, ...os]))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, soId, orders])

  // Packed for a job-work order: made from the customer's fabric, so the
  // customer's garments, counted at no value of ours.
  const jobWork = !!orders.find((o) => o.id === soId)?.isJobWork

  const priced = lines.map((l) => {
    const item = itemById.get(l.itemId)
    const run = runOf(item)
    const qty = run ? sumSizes(l.sizes) : Number(l.qty) || 0
    const rate = l.itemId ? rates[l.itemId] : undefined
    return { line: l, item, run, qty, rate, value: rate && !jobWork ? qty * rate.rate : 0 }
  })
  const filled = priced.filter((p) => p.line.itemId)
  const pieces = filled.reduce((s, p) => s + p.qty, 0)
  const value = filled.reduce((s, p) => s + p.value, 0)

  const blocker = !warehouseId
    ? 'Pick the finished-goods store.'
    : filled.length === 0
      ? 'Add at least one item.'
      : filled.find((p) => p.qty <= 0)
        ? `Put in the pieces for ${filled.find((p) => p.qty <= 0)!.item?.code}.`
        : !jobWork && filled.find((p) => p.rate === null)
          ? `${filled.find((p) => p.rate === null)!.item?.code} has no approved BOM cost and no standard rate, so it cannot be valued.`
          : null

  const setLine = (key: string, patch: Partial<LineDraft>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    // One receipt line per item and size, the way stock holds it.
    const body = {
      receiptDate,
      warehouseId,
      soId: soId || null,
      moId: moId || null,
      notes: notes.trim() || null,
      // Scanned bundles are packed first; who packed; the phone's clock (docs/16 R20–R23).
      bundleIds: scannedIds.size ? [...scannedIds] : null,
      scanned: scannedIds.size > 0,
      contractorId: contractorId || undefined,
      capturedAt: new Date().toISOString(),
      lines: filled.flatMap((p): Array<{ itemId: string; sizeId: string | null; qty: number; grade: 'A' | 'B' }> =>
        p.run
          ? p.run
              .map((s) => ({ itemId: p.line.itemId, sizeId: s.id, qty: Number(p.line.sizes[s.id]) || 0, grade: p.line.grade }))
              .filter((x) => x.qty > 0)
          : [{ itemId: p.line.itemId, sizeId: null, qty: p.qty, grade: p.line.grade }]
      ),
    }
    try {
      const res = await api.post<{ message?: string }>('/finished-goods', { ...body, requestId: requestId.current })
      onSaved(res.message ?? 'Finished goods put into stock.')
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the receipt.')
    } finally {
      setSaving(false)
    }
  }

  if (!open || !mounted) return null

  const rateWords = (r: Rate | undefined) =>
    r === undefined ? '…' : r === null ? 'No rate' : `₹${r.rate.toLocaleString('en-IN')} · ${r.source === 'BOM' ? `BOM v${r.bomVersion}` : 'standard rate'}`

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="fgr-title">
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <PackagePlus size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="fgr-title" className="text-foreground truncate text-xl font-semibold tracking-tight">
                Finished Goods In
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                Packed pieces into the finished-goods store · the number is given when you save
              </p>
            </div>
          </div>
          <button onClick={onClose} className="btn-ghost p-2" aria-label="Close" disabled={saving}>
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {error && (
            <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
              <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
              <p className="text-destructive text-sm">{error}</p>
            </div>
          )}
          {loading ? (
            <div className="skeleton h-64 w-full rounded-xl" />
          ) : (
            <>
              <Section icon={WarehouseIcon} title="Where and when">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <label className="min-w-0">
                    <span className="form-label">Finished-goods store</span>
                    <SmartSelect className="form-input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                      <option value="">Choose a store</option>
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </label>
                  <label className="min-w-0">
                    <span className="form-label">Date packed</span>
                    <input type="date" className="form-input" value={receiptDate} max={today()} onChange={(e) => setReceiptDate(e.target.value || today())} />
                  </label>
                  <label className="min-w-0">
                    <span className="form-label">Packed for order (optional)</span>
                    <SmartSelect className="form-input" value={soId} onChange={(e) => pickOrder(e.target.value)}>
                      <option value="">Not for one order</option>
                      {orders.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.soNumber} · {o.customer.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </label>
                  {mos.length > 0 && (
                    <label className="min-w-0">
                      <span className="form-label">Manufacturing order</span>
                      <SmartSelect className="form-input" value={moId} onChange={(e) => setMoId(e.target.value)}>
                        <option value="">Not against one</option>
                        {mos.map((m) => (
                          <option
                            key={m.id}
                            value={m.id}
                            data-sub={`${m.purpose === 'SAMPLE' ? 'Samples · ' : m.purpose === 'STOCK' ? 'For stock · ' : m.purpose === 'CUSTOMER' ? 'For a customer, no order · ' : ''}${m.totalPackedQty} of ${m.totalPlannedQty} pcs packed`}
                          >
                            {m.moNumber}
                          </option>
                        ))}
                      </SmartSelect>
                    </label>
                  )}
                  {lastStepId && (
                    <div className="min-w-0">
                      <ContractorField stepId={lastStepId} value={contractorId} onChange={setContractorId} label="Packed by (contractor)" />
                    </div>
                  )}
                  <label className={`min-w-0 ${lastStepId ? 'md:col-span-2' : 'md:col-span-3'}`}>
                    <span className="form-label">Notes</span>
                    <input className="form-input" maxLength={500} value={notes} placeholder="Carton numbers, packing lot" onChange={(e) => setNotes(e.target.value)} />
                  </label>
                </div>
              </Section>

              {/* Bundles scanned in (docs/16 R20): what each has ready joins its item's line. */}
              <Section icon={PackagePlus} title="Scan bundles">
                <BundleScanBox rows={[]} scanned={scannedIds} onAdd={() => {}} what="this receipt" onUnknown={addScanned} />
                {scannedIds.size > 0 && (
                  <p className="text-muted-foreground mt-1.5 text-xs">
                    {scannedIds.size} {scannedIds.size === 1 ? 'bundle' : 'bundles'} scanned: their pieces are packed first.
                  </p>
                )}
              </Section>

              <Section
                icon={Shirt}
                title="Pieces packed"
                actions={<span className="text-muted-foreground text-xs tabular-nums">{pieces.toLocaleString('en-IN')} pcs · {formatRupees(value)}</span>}
              >
                <div className="space-y-3">
                  {priced.map((p, i) => (
                    <div key={p.line.key} className="border-border bg-card space-y-2.5 rounded-lg border p-3">
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="min-w-0 flex-1 basis-64">
                          <span className="form-label">Item (style and colour)</span>
                          <SmartSelect
                            className="form-input"
                            value={p.line.itemId}
                            onChange={(e) => setLine(p.line.key, { itemId: e.target.value, sizes: {}, qty: '' })}
                            aria-label={`Line ${i + 1} item`}
                          >
                            <option value="">Choose an item</option>
                            {items.map((it) => (
                              <option key={it.id} value={it.id}>
                                {it.code} — {it.name}
                                {it.color ? ` (${it.color})` : ''}
                              </option>
                            ))}
                          </SmartSelect>
                        </label>
                        <label className="w-36 shrink-0">
                          <span className="form-label">Grade</span>
                          <SmartSelect
                            className="form-input"
                            value={p.line.grade}
                            onChange={(e) => setLine(p.line.key, { grade: e.target.value === 'B' ? 'B' : 'A' })}
                            aria-label={`Line ${i + 1} grade`}
                          >
                            <option value="A">Good (first quality)</option>
                            <option value="B">B-grade</option>
                          </SmartSelect>
                        </label>
                        <div className="text-xs">
                          <span className="form-label">Value per piece</span>
                          <span className={`block py-2 tabular-nums ${!jobWork && p.rate === null ? 'warn-text' : 'text-foreground'}`}>
                            {!p.line.itemId ? '—' : jobWork ? "Customer's · ₹0" : rateWords(p.rate)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn-ghost mb-0.5 p-2"
                          aria-label={`Remove line ${i + 1}`}
                          onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((l) => l.key !== p.line.key) : [blankLine()]))}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                      {p.line.itemId &&
                        (p.run ? (
                          <SizeQtyGrid
                            sizes={p.run}
                            values={p.line.sizes}
                            name={`Line ${i + 1}`}
                            onChange={(sizeId, v) => setLine(p.line.key, { sizes: { ...p.line.sizes, [sizeId]: v } })}
                          />
                        ) : (
                          <input
                            className="form-input w-32 text-right tabular-nums"
                            inputMode="numeric"
                            value={p.line.qty}
                            placeholder="Pieces"
                            aria-label={`Line ${i + 1} pieces`}
                            title="This item's style has no size run, so the pieces are one figure"
                            onChange={(e) => setLine(p.line.key, { qty: e.target.value.replace(/[^\d]/g, '') })}
                          />
                        ))}
                      {p.line.itemId && (
                        <p className="text-muted-foreground text-[11px] tabular-nums">
                          {p.qty.toLocaleString('en-IN')} pcs{p.rate ? ` · ${formatRupees(p.value)}` : ''}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
                <button type="button" className="btn-secondary mt-3" onClick={() => setLines((ls) => [...ls, blankLine()])}>
                  <Plus size={15} /> Add item
                </button>
              </Section>
            </>
          )}
        </div>

        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
          {blocker && !loading && (
            <p className="warn-text mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto">
              <AlertCircle size={13} className="mt-px shrink-0" />
              <span>{blocker}</span>
            </p>
          )}
          <button type="button" onClick={onClose} className="btn-secondary hidden sm:inline-flex" disabled={saving}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || loading || !!blocker}>
            {saving ? <Loader2 size={15} className="animate-spin" /> : <PackagePlus size={15} />} Put into stock
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
