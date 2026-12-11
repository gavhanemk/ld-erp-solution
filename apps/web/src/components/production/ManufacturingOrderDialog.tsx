'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, CheckCircle2, ClipboardList, Factory, FileText, Hash, Info, Loader2, Save, Tag, Wand2, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { loadInHouseBrands, numberHint, suggestedBrand, type OwnBrand } from '@/components/sales/brand'
import { fetchEveryPage } from '@/lib/export'
import { DIRECT_PURPOSES, type DirectPurpose } from '@/components/production/moCustomer'
import { DirectMoLines, directProblem, directTotal, newDirectLine, type DirectLine, type DirectStyle, type StyleInfo } from '@/components/production/DirectMoLines'

interface Plannable {
  id: string
  soNumber: string
  deliveryDate: string | null
  customer: string
  ordered: number
  planned: number
  toPlan: number
}

interface PlanLine {
  soLineId: string
  item: { id: string; code: string; name: string }
  style: { id: string; code: string; name: string } | null
  color: string | null
  bom: { id: string; version: string; color: string | null } | null
  problem: string | null
  ordered: number
  planned: number
  remaining: number
  sizes: Array<{ sizeId: string; code: string; ordered: number; planned: number; remaining: number }>
}

interface Plan {
  order: {
    id: string
    soNumber: string
    status: string
    isJobWork: boolean
    deliveryDate: string | null
    customer: { name: string }
    brand: { name: string }
  }
  lines: PlanLine[]
}

interface SavedMo {
  id: string
  moNumber: string
  status: string
  soId: string | null
  brandId: string
  /** ORDER from a sales order; STOCK, SAMPLE or CUSTOMER for a direct one. */
  purpose: 'ORDER' | DirectPurpose
  /** A direct order made for a customer: who. */
  customerId: string | null
  /** Made from the customer's own material (job work). */
  isJobWork: boolean
  routingId: string | null
  plannedStartDate: string | null
  plannedEndDate: string | null
  notes: string | null
  lines: Array<{ soLineId: string | null; styleId: string; color: string; totalQty: number; sizes: Array<{ sizeId: string; qty: number }> }>
}

/** For a sales order, or direct: with no order — for stock, a customer, or samples. */
type Mode = 'order' | 'direct'

/** A routing the order could take, with why not when it does not fit. */
type Draft = Record<string, { sizes: Record<string, string>; qty: string }>

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')
const pcs = (n: number) => n.toLocaleString('en-IN')

function Field({ label, icon: Icon, htmlFor, className = '', children }: { label: string; icon?: React.ElementType; htmlFor?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <label className="form-label" htmlFor={htmlFor}>
        {label}
      </label>
      {Icon ? (
        <div className="relative">
          <Icon size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2" />
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  )
}

/**
 * A manufacturing order: what the factory is to make for a confirmed sales
 * order — or, direct, for stock or samples, with no order: then the style,
 * colour and sizes are picked here, under one of our own brands.
 *
 * Pick the order and its lines come in with their style, colour and approved
 * BOM, and per size what was ordered, what earlier manufacturing orders have
 * already planned, and what is left — which is what the boxes start at. Make
 * less to split the order across several runs, or more to cut an allowance.
 * Saved as a draft to check, or released to the floor straight away.
 *
 * A line whose item has no style cannot be made here: the BOM, and so the
 * materials, hang off the style. The form says which and how to fix it.
 */
export function ManufacturingOrderDialog({
  open,
  soId: presetOrder,
  moId,
  onClose,
  onSaved,
}: {
  open: boolean
  /** The sales order to plan, when opened from it. */
  soId?: string | null
  /** A draft to change, instead of a new order. */
  moId?: string | null
  onClose: () => void
  onSaved: (message: string, moId: string) => void
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const [orders, setOrders] = useState<Plannable[]>([])
  const [saved, setSaved] = useState<SavedMo | null>(null)
  const [soId, setSoId] = useState('')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [draft, setDraft] = useState<Draft>({})
  const [start, setStart] = useState('')
  const [finish, setFinish] = useState('')
  const [notes, setNotes] = useState('')
  const [routingId, setRoutingId] = useState('')
  // A direct order: its brand (one of our own), what it is for, and its styles.
  const [mode, setMode] = useState<Mode>('order')
  const [brands, setBrands] = useState<OwnBrand[]>([])
  const [brandId, setBrandId] = useState('')
  const [brandPicked, setBrandPicked] = useState(false)
  const [purpose, setPurpose] = useState<DirectPurpose>('STOCK')
  const [customers, setCustomers] = useState<Array<{ id: string; name: string; code: string | null; billingCity: string | null }>>([])
  const [customerId, setCustomerId] = useState('')
  const [isJobWork, setIsJobWork] = useState(false)
  const [directStyles, setDirectStyles] = useState<DirectStyle[]>([])
  const [directLines, setDirectLines] = useState<DirectLine[]>([newDirectLine()])
  const [infos, setInfos] = useState<Record<string, StyleInfo>>({})
  const [loading, setLoading] = useState(false)
  const [loadingPlan, setLoadingPlan] = useState(false)
  const [saving, setSaving] = useState<'draft' | 'release' | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Escape closes this window only — not the ones behind it.
  useEscape(() => {
    if (!saving) onClose()
  }, open)
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open])
  // Tab goes round inside the form, and focus goes back to the button that opened it.
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open)

  // Opening: the orders that can be planned, and the draft being changed.
  useEffect(() => {
    if (!open) return
    let alive = true
    setError(null)
    setSaved(null)
    setPlan(null)
    setDraft({})
    setStart(new Date().toISOString().slice(0, 10))
    setFinish('')
    setNotes('')
    setSoId('')
    setRoutingId('')
    setMode('order')
    setBrandId('')
    setBrandPicked(false)
    setPurpose('STOCK')
    setCustomerId('')
    setIsJobWork(false)
    setDirectLines([newDirectLine()])
    setLoading(true)
    void (async () => {
      try {
        const [list, mo, styles, own, custs] = await Promise.all([
          api.get<{ data: Plannable[] }>('/production/plannable'),
          moId ? api.get<{ data: SavedMo }>(`/production/orders/${moId}`) : Promise.resolve(null),
          api.get<{ data: DirectStyle[] }>('/production/direct/styles').catch(() => ({ data: [] as DirectStyle[] })),
          loadInHouseBrands().catch(() => [] as OwnBrand[]),
          fetchEveryPage<{ id: string; name: string; code: string | null; billingCity: string | null }>((p) => `/masters/customers?active=true&limit=200&page=${p}`).catch(() => ({
            rows: [] as Array<{ id: string; name: string; code: string | null; billingCity: string | null }>,
          })),
        ])
        if (!alive) return
        setOrders(list.data)
        setDirectStyles(styles.data)
        setBrands(own)
        setCustomers([...custs.rows].sort((a, b) => a.name.localeCompare(b.name)))
        if (mo) {
          setSaved(mo.data)
          setSoId(mo.data.soId ?? '')
          // No sales order: a direct one, opened at its own brand, purpose and styles.
          if (!mo.data.soId) {
            setMode('direct')
            setBrandId(mo.data.brandId)
            setBrandPicked(true)
            setPurpose(mo.data.purpose === 'ORDER' ? 'STOCK' : mo.data.purpose)
            setCustomerId(mo.data.customerId ?? '')
            setIsJobWork(!!mo.data.isJobWork)
            setDirectLines(
              mo.data.lines.map((l) => ({
                ...newDirectLine(l.styleId, l.color),
                sizes: Object.fromEntries(l.sizes.map((z) => [z.sizeId, String(z.qty)])),
                qty: l.sizes.length ? '' : String(l.totalQty),
              }))
            )
          }
          setStart(day(mo.data.plannedStartDate))
          setFinish(day(mo.data.plannedEndDate))
          setNotes(mo.data.notes ?? '')
          setRoutingId(mo.data.routingId ?? '')
        } else if (presetOrder) {
          setSoId(presetOrder)
        }
      } catch (err) {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not load the orders.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [open, moId, presetOrder])

  // Each order picked: its lines as production plans them.
  useEffect(() => {
    if (!open || !soId || mode !== 'order') {
      setPlan(null)
      return
    }
    let alive = true
    setLoadingPlan(true)
    const qs = new URLSearchParams({ soId })
    if (saved) qs.set('moId', saved.id)
    api
      .get<{ data: Plan }>(`/production/plan?${qs}`)
      .then((res) => {
        if (!alive) return
        setPlan(res.data)
        if (!saved) setFinish((f) => f || day(res.data.order.deliveryDate))
        // A draft opens at its own pieces; a new one at what is left.
        const next: Draft = {}
        for (const l of res.data.lines) {
          const mine = saved?.lines.find((x) => x.soLineId === l.soLineId)
          next[l.soLineId] = saved
            ? {
                sizes: Object.fromEntries((mine?.sizes ?? []).map((s) => [s.sizeId, String(s.qty)])),
                qty: mine && !mine.sizes.length ? String(mine.totalQty) : '',
              }
            : l.style
              ? {
                  sizes: Object.fromEntries(l.sizes.map((s) => [s.sizeId, s.remaining > 0 ? String(s.remaining) : ''])),
                  qty: !l.sizes.length && l.remaining > 0 ? String(l.remaining) : '',
                }
              : { sizes: {}, qty: '' }
        }
        setDraft(next)
      })
      .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not load the order.'))
      .finally(() => alive && setLoadingPlan(false))
    return () => {
      alive = false
    }
  }, [open, soId, saved, mode])

  const rows = useMemo(
    () =>
      (plan?.lines ?? []).map((l) => {
        const d = draft[l.soLineId] ?? { sizes: {}, qty: '' }
        const make = l.sizes.length ? l.sizes.reduce((t, s) => t + (Number(d.sizes[s.sizeId]) || 0), 0) : Number(d.qty) || 0
        return { l, d, make, over: make > l.remaining }
      }),
    [plan, draft]
  )
  const direct = mode === 'direct'
  const directTotals = directLines.map((l) => directTotal(l, infos[l.styleId]))
  const total = direct ? directTotals.reduce((t, n) => t + n, 0) : rows.reduce((t, r) => t + r.make, 0)
  const blocked = rows.find((r) => r.make > 0 && !r.l.style)
  const directIssue = direct
    ? directLines.map((l) => directProblem(l, infos[l.styleId], directStyles.find((x) => x.id === l.styleId)?.code ?? 'This style')).find((x) => !!x) ?? null
    : null
  // Until someone picks a brand, a direct order's follows its styles: Stich Code styles, Stich Code.
  const lineBrandIds = useMemo(
    () => directLines.filter((l) => l.styleId).map((l) => directStyles.find((x) => x.id === l.styleId)?.brandId ?? null),
    [directLines, directStyles]
  )
  useEffect(() => {
    if (!direct || brandPicked || !brands.length) return
    const next = suggestedBrand(brands, lineBrandIds, false)
    if (next && next !== brandId) setBrandId(next)
  }, [direct, brandPicked, brands, lineBrandIds, brandId])
  const addInfo = useMemo(() => (id: string, info: StyleInfo) => setInfos((m) => ({ ...m, [id]: info })), [])


  const fillLeft = () => {
    if (!plan) return
    const next: Draft = {}
    for (const l of plan.lines) {
      next[l.soLineId] = l.style
        ? { sizes: Object.fromEntries(l.sizes.map((s) => [s.sizeId, s.remaining > 0 ? String(s.remaining) : ''])), qty: !l.sizes.length && l.remaining > 0 ? String(l.remaining) : '' }
        : { sizes: {}, qty: '' }
    }
    setDraft(next)
  }

  const setLine = (id: string, patch: Partial<Draft[string]>) => setDraft((d) => ({ ...d, [id]: { ...(d[id] ?? { sizes: {}, qty: '' }), ...patch } }))

  const blocker = direct
    ? !brandId
      ? 'Pick the brand it is made under.'
      : purpose === 'CUSTOMER' && !customerId
        ? 'Pick the customer it is made for.'
      : directIssue
        ? directIssue
        : total <= 0
          ? 'Put the pieces to make on at least one style.'
          : finish && start && finish < start
            ? 'It cannot finish before it starts.'
            : null
    : !soId
    ? 'Pick the sales order to make.'
    : !plan
      ? null
      : blocked
        ? blocked.l.problem
        : total <= 0
          ? 'Put the pieces to make against at least one line.'
          : finish && start && finish < start
            ? 'It cannot finish before it starts.'
            : null
  // The stages are loaded on the order once its materials have been issued, not here.
  const releaseBlocker = blocker

  const save = async (release: boolean) => {
    if ((release ? releaseBlocker : blocker) || !ready) return
    setSaving(release ? 'release' : 'draft')
    setError(null)
    const head = {
      plannedStartDate: start || null,
      plannedEndDate: finish || null,
      notes: notes.trim() || null,
      routingId: routingId || null,
    }
    const body = direct
      ? {
          ...head,
          brandId,
          purpose,
          customerId: purpose === 'CUSTOMER' ? customerId : null,
          isJobWork: purpose === 'CUSTOMER' && isJobWork,
          lines: directLines
            .map((l, i) => ({ l, info: infos[l.styleId], n: directTotals[i] }))
            .filter((x) => x.n > 0)
            .map(({ l, info, n }) => ({
              styleId: l.styleId,
              color: l.color || null,
              sizes: info?.sizes.length ? info.sizes.map((z) => ({ sizeId: z.id, qty: Number(l.sizes[z.id]) || 0 })).filter((z) => z.qty > 0) : undefined,
              qty: info?.sizes.length ? undefined : n,
            })),
        }
      : {
          ...head,
          lines: rows
            .filter((r) => r.make > 0)
            .map((r) => ({
              soLineId: r.l.soLineId,
              sizes: r.l.sizes.length ? r.l.sizes.map((s) => ({ sizeId: s.sizeId, qty: Number(r.d.sizes[s.sizeId]) || 0 })).filter((s) => s.qty > 0) : undefined,
              qty: r.l.sizes.length ? undefined : r.make,
            })),
        }
    try {
      let id: string
      let message: string
      if (saved) {
        const res = await api.patch<{ message?: string; data: { id: string } }>(`/production/orders/${saved.id}`, body)
        id = res.data.id
        message = res.message ?? `${saved.moNumber} saved.`
        if (release) {
          const r2 = await api.post<{ message?: string }>(`/production/orders/${saved.id}/release`, {})
          message = r2.message ?? message
        }
      } else {
        const res = await api.post<{ message?: string; data: { id: string } }>('/production/orders', { ...body, soId: direct ? null : soId, release })
        id = res.data.id
        message = res.message ?? 'Manufacturing order saved.'
      }
      onSaved(message, id)
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the manufacturing order.')
    } finally {
      setSaving(null)
    }
  }

  if (!open || !mounted) return null
  const o = direct ? undefined : plan?.order
  const busy = saving !== null || loading
  /** What the form has to have before it can be saved: an order's plan, or nothing more for a direct one. */
  const ready = direct || !!plan
  /** Already on the floor: its plan is changed in place, not saved as a draft or released again. */
  const released = !!saved && saved.status !== 'DRAFT'

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div ref={dialogRef} className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="mo-title">
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <Factory size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="mo-title" className="text-foreground truncate text-xl font-semibold tracking-tight">
                Manufacturing Order
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {saved
                  ? released
                    ? `${saved.moNumber} — released; its plan can be changed until the store issues material to it`
                    : `${saved.moNumber} — a draft can be changed until it is released`
                  : o
                    ? `Making ${o.soNumber} for ${o.customer.name}`
                    : direct
                      ? `Direct — made for ${purpose === 'SAMPLE' ? 'samples' : purpose === 'CUSTOMER' ? (customers.find((c) => c.id === customerId)?.name ?? 'a customer') : 'stock'}, with no sales order`
                      : 'What the factory is to make for a sales order'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {released ? (
              <button type="button" className="btn-primary hidden md:inline-flex" onClick={() => void save(false)} disabled={busy || !!blocker || !ready}>
                {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save changes
              </button>
            ) : (
              <button type="button" className="btn-primary hidden md:inline-flex" onClick={() => void save(true)} disabled={busy || !!releaseBlocker || !ready} title={releaseBlocker ?? undefined}>
                {saving === 'release' ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Save &amp; release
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
              <Section icon={FileText} title="Basic Details">
                {/* A new order: for a sales order, or direct. A saved one stays what it is. */}
                {!saved && (
                  <div className="mb-3 flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Made for">
                    <span className="form-label mb-0 mr-1">Made for</span>
                    {(
                      [
                        ['order', 'A sales order'],
                        ['direct', 'Direct (no sales order)'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="radio"
                        aria-checked={mode === key}
                        className={mode === key ? 'btn-primary h-8 px-3 text-xs' : 'btn-secondary h-8 px-3 text-xs'}
                        onClick={() => {
                          setMode(key)
                          setError(null)
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {/*
                  The sales order's grid (2 Dec 2026): six across on a wide screen,
                  four on a laptop. The number first, as on every document; the
                  order and the customer two wide; the notes half a row rather
                  than stretched across the whole form.
                */}
                <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6">
                  <Field label="MO no." icon={Hash}>
                    <div className="form-input text-muted-foreground truncate pl-9 font-mono">{saved?.moNumber ?? numberHint(direct ? brands.find((b) => b.id === brandId) : brands.find((b) => b.name === o?.brand.name))}</div>
                  </Field>
                  {direct ? (
                    <>
                      <Field label="Brand" icon={Tag} htmlFor="mo-brand">
                        <SmartSelect
                          id="mo-brand"
                          className="form-input pl-9"
                          value={brandId}
                          onChange={(e) => {
                            setBrandId(e.target.value)
                            setBrandPicked(true)
                          }}
                        >
                          {!brandId && <option value="">Choose the brand</option>}
                          {brands.map((b) => (
                            <option key={b.id} value={b.id} data-sub={b.isDefault ? 'B2B and job work' : (b.code ?? undefined)}>
                              {b.name}
                            </option>
                          ))}
                        </SmartSelect>
                      </Field>
                      <Field label="Purpose" htmlFor="mo-purpose">
                        <SmartSelect id="mo-purpose" className="form-input" value={purpose} onChange={(e) => setPurpose((DIRECT_PURPOSES.find((x) => x.value === e.target.value)?.value ?? 'STOCK') as DirectPurpose)}>
                          {DIRECT_PURPOSES.map((x) => (
                            <option key={x.value} value={x.value} data-sub={x.sub}>
                              {x.label}
                            </option>
                          ))}
                        </SmartSelect>
                      </Field>
                      {purpose === 'CUSTOMER' && (
                        <Field label="Customer" htmlFor="mo-customer" className="sm:col-span-2">
                          <SmartSelect id="mo-customer" className="form-input" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                            <option value="">Choose the customer</option>
                            {customers.map((c) => (
                              <option key={c.id} value={c.id} data-sub={c.billingCity ?? undefined}>
                                {c.code ? `${c.code} — ${c.name}` : c.name}
                              </option>
                            ))}
                          </SmartSelect>
                        </Field>
                      )}
                      {purpose === 'CUSTOMER' && (
                        <label className="flex items-center gap-2 text-sm sm:col-span-2">
                          <input type="checkbox" checked={isJobWork} onChange={(e) => setIsJobWork(e.target.checked)} />
                          Made from the customer&apos;s own material (job work)
                        </label>
                      )}
                    </>
                  ) : (
                  <Field label="Sales order" icon={ClipboardList} htmlFor="mo-so" className="sm:col-span-2">
                    <SmartSelect id="mo-so" className="form-input pl-9" value={soId} onChange={(e) => setSoId(e.target.value)} disabled={!!saved}>
                      <option value="">Choose an order to make</option>
                      {/* The order being changed stays pickable even when nothing is left to plan on it. */}
                      {saved && plan && !orders.some((x) => x.id === plan.order.id) && <option value={plan.order.id}>{plan.order.soNumber}</option>}
                      {orders.map((x) => (
                        <option key={x.id} value={x.id} data-sub={`${x.customer} · ${pcs(x.toPlan)} pcs to plan${x.deliveryDate ? ` · due ${formatDate(x.deliveryDate)}` : ''}`}>
                          {x.soNumber}
                        </option>
                      ))}
                    </SmartSelect>
                  </Field>
                  )}
                  <Field label="Planned start" htmlFor="mo-start">
                    <input id="mo-start" type="date" className="form-input" value={start} onChange={(e) => setStart(e.target.value)} />
                  </Field>
                  <Field label="Planned finish" htmlFor="mo-finish">
                    <input id="mo-finish" type="date" className="form-input" value={finish} min={start || undefined} onChange={(e) => setFinish(e.target.value)} />
                  </Field>
                  <Field label="Notes for the floor" htmlFor="mo-notes" className="sm:col-span-2 2xl:col-span-3">
                    <input id="mo-notes" className="form-input" maxLength={1000} value={notes} placeholder="Cutting priority, special checks" onChange={(e) => setNotes(e.target.value)} />
                  </Field>
                </div>
                {o && (
                  <div className="border-border bg-secondary/30 mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border px-3 py-2 text-xs">
                    <span className="text-foreground font-medium">{o.customer.name}</span>
                    <span className="text-muted-foreground">{o.brand.name}</span>
                    {o.deliveryDate && <span className="text-muted-foreground">Delivery due {formatDate(o.deliveryDate)}</span>}
                    {o.isJobWork && <span className="badge-purple">Job work · the customer&apos;s fabric</span>}
                  </div>
                )}
              </Section>

              <Section
                icon={Factory}
                title="What to make"
                actions={
                  direct ? (
                    <span className="text-muted-foreground text-xs tabular-nums">{pcs(total)} pcs</span>
                  ) : plan ? (
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground text-xs tabular-nums">{pcs(total)} pcs</span>
                      <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={fillLeft}>
                        <Wand2 size={13} /> Fill what&apos;s left
                      </button>
                    </div>
                  ) : undefined
                }
              >
                {direct ? (
                  <DirectMoLines styles={directStyles} lines={directLines} infos={infos} onChange={setDirectLines} onInfo={addInfo} disabled={saving !== null} />
                ) : !soId ? (
                  <p className="text-muted-foreground text-sm">Pick a confirmed sales order. Its lines come in with what is still to make.</p>
                ) : loadingPlan || !plan ? (
                  <div className="skeleton h-40 w-full rounded-lg" />
                ) : (
                  <div className="space-y-3" data-grid>
                    {rows.map(({ l, d, make, over }) => (
                      <div key={l.soLineId} data-grid-row className={`border-border bg-card rounded-lg border p-3 ${!l.style ? 'opacity-80' : ''}`}>
                        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                          <div className="min-w-0">
                            <p className="text-foreground text-sm font-medium">
                              <span className="font-mono text-xs">{l.item.code}</span> — {l.item.name}
                            </p>
                            <p className="text-muted-foreground text-[11px]">
                              {l.style ? (
                                <>
                                  Style <span className="font-mono">{l.style.code}</span>
                                  {l.color ? ` · ${l.color}` : ''} ·{' '}
                                  {l.bom ? (
                                    <span className="text-primary">
                                      BOM v{l.bom.version}
                                      {l.bom.color ? ` ${l.bom.color}` : ' (all colours)'}
                                    </span>
                                  ) : (
                                    <span className="warn-text">no approved BOM</span>
                                  )}
                                </>
                              ) : (
                                <span className="warn-text">No style</span>
                              )}
                            </p>
                          </div>
                          <p className="text-muted-foreground text-xs tabular-nums">
                            Ordered {pcs(l.ordered)} · Planned {pcs(l.planned)} · <span className="text-foreground font-medium">Left {pcs(l.remaining)}</span>
                          </p>
                        </div>
                        {l.problem && (
                          <p className={`mt-1.5 flex items-start gap-1.5 text-xs ${l.style ? 'text-muted-foreground' : 'warn-text'}`}>
                            <Info size={13} className="mt-px shrink-0" />
                            {l.problem}
                          </p>
                        )}
                        {l.style && (
                          <div className="mt-2 overflow-x-auto">
                            <table className="subtable w-auto">
                              <thead>
                                <tr>
                                  <th className="text-left" />
                                  {l.sizes.length ? (
                                    l.sizes.map((s) => (
                                      <th key={s.sizeId} className="w-16 text-center">
                                        {s.code}
                                      </th>
                                    ))
                                  ) : (
                                    <th className="w-24 text-center">Pieces</th>
                                  )}
                                  <th className="w-16 text-right">Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                <tr>
                                  <td className="text-muted-foreground pr-4 text-xs">Left to make</td>
                                  {l.sizes.length ? (
                                    l.sizes.map((s) => (
                                      <td key={s.sizeId} className="text-center text-xs tabular-nums">
                                        {pcs(s.remaining)}
                                      </td>
                                    ))
                                  ) : (
                                    <td className="text-center text-xs tabular-nums">{pcs(l.remaining)}</td>
                                  )}
                                  <td className="text-right text-xs tabular-nums">{pcs(l.remaining)}</td>
                                </tr>
                                <tr>
                                  <td className="text-foreground pr-4 text-xs font-medium">Make now</td>
                                  {l.sizes.length ? (
                                    l.sizes.map((s) => (
                                      <td key={s.sizeId} className="px-1 py-1">
                                        <StepInput
                                          className={`form-input h-8 w-14 px-1 text-center text-xs tabular-nums ${(Number(d.sizes[s.sizeId]) || 0) > s.remaining ? 'border-primary/60' : ''}`}
                                          value={d.sizes[s.sizeId] ?? ''}
                                          placeholder="0"
                                          aria-label={`${l.item.code} size ${s.code}, make now`}
                                          onValueChange={(v) => setLine(l.soLineId, { sizes: { ...d.sizes, [s.sizeId]: v } })}
                                        />
                                      </td>
                                    ))
                                  ) : (
                                    <td className="px-1 py-1">
                                      <StepInput
                                        className="form-input h-8 w-20 px-1 text-center text-xs tabular-nums"
                                        value={d.qty}
                                        placeholder="0"
                                        aria-label={`${l.item.code}, make now`}
                                        onValueChange={(v) => setLine(l.soLineId, { qty: v })}
                                      />
                                    </td>
                                  )}
                                  <td className="text-foreground text-right text-xs font-semibold tabular-nums">{pcs(make)}</td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        )}
                        {over && <p className="text-muted-foreground mt-1.5 text-xs">More than is left on the order — an allowance for cutting losses is fine.</p>}
                      </div>
                    ))}
                  </div>
                )}
              </Section>

            </>
          )}
        </div>

        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
          {(blocker ?? (ready ? releaseBlocker : null)) && !loading && (
            <p className="warn-text mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto">
              <AlertCircle size={13} className="mt-px shrink-0" />
              <span>{blocker ?? releaseBlocker}</span>
            </p>
          )}
          <button type="button" onClick={onClose} className="btn-secondary hidden sm:inline-flex" disabled={saving !== null}>
            Cancel
          </button>
          {released ? (
            <button
              type="button"
              className="btn-primary"
              onClick={() => void save(false)}
              disabled={busy || !!blocker || !ready}
              data-hotkey="save"
              aria-keyshortcuts="Control+S Meta+S"
              title="Save the changes (Ctrl+S)"
            >
              {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save changes
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void save(false)}
                disabled={busy || !!blocker || !ready}
                data-hotkey="save"
                aria-keyshortcuts="Control+S Meta+S"
                title="Save as draft (Ctrl+S)"
              >
                {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                <span className="sm:hidden">Draft</span>
                <span className="hidden sm:inline">Save as draft</span>
              </button>
              <button type="button" className="btn-primary" onClick={() => void save(true)} disabled={busy || !!releaseBlocker || !ready} title={releaseBlocker ?? undefined}>
                {saving === 'release' ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Save &amp; release
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
