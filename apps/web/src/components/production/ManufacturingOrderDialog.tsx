'use client'

import { lockBodyScroll } from '@/lib/scrollLock'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, CalendarDays, Check, CheckCircle2, ClipboardList, Factory, FileText, Hash, Info, Loader2, Lock, Save, Split, Tag, UserRound, Wand2, X } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { MasterQuickDialog } from '@/components/masters/MasterQuickDialog'
import { inHouseBrandFormFields, outsideBrandFormFields } from '@/components/masters/brandFormFields'
import { CustomerMasterDialog } from '@/components/sales/CustomerMasterDialog'
import { formatDate } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { loadInHouseBrands, numberHint, suggestedBrand, type OwnBrand } from '@/components/sales/brand'
import { fetchEveryPage } from '@/lib/export'
import { DIRECT_PURPOSES, type DirectPurpose } from '@/components/production/moCustomer'
import { DirectMoLines, directProblem, directTotal, groupDirectLines, newDirectLine, type DirectLine, type DirectStyle, type StyleInfo } from '@/components/production/DirectMoLines'
import { ColourSizeGrid } from '@/components/sales/ColourSizeGrid'
import { BomLinks, OrderBomWindow, bomRights, type OrderBomAsk } from '@/components/masters/OrderBomWindow'
import { BomSummaryWindow, type BomSummaryColour } from '@/components/masters/BomSummaryWindow'
import { newRequestId } from '@/lib/utils'
import { PreviewConfirmDialog, usePreviewConfirm } from '@/components/print/preview'
import type { MoSummary } from '@/components/production/MoSummaryCard'
import { ManufacturingOrderDocument } from '@/components/print/docs/ManufacturingOrderDocument'
import { HowMadeField, howMadeBody, howMadeProblem, noHowMade, type HowMade } from '@/components/production/HowMadeField'
import { MAKE_MODE_LABEL, type MakeMode } from '@ld-erp/shared'

interface Plannable {
  id: string
  soNumber: string
  deliveryDate: string | null
  customerId?: string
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
  /** A BOM for the line still waiting for approval. */
  draft?: { id: string; version: string; color: string | null } | null
  problem: string | null
  ordered: number
  planned: number
  remaining: number
  sizes: Array<{ sizeId: string; code: string; ordered: number; planned: number; remaining: number }>
  /** The job worker and charge on the order line (31 Dec 2026): How it's made starts from them. */
  jobWork?: { jobWorkerId: string | null; jobWorkerName: string | null; rate: number | null } | null
}

interface Plan {
  order: {
    id: string
    soNumber: string
    status: string
    isJobWork: boolean
    /** Whose material it is made from (31 Dec 2026); null on orders from before. */
    materialSource?: 'CUSTOMER' | 'OURS' | 'MIXED' | null
    deliveryDate: string | null
    customer: { name: string }
    brand: { id: string; name: string }
    /** The customer's brand the order is for, a reference the MO takes by default. */
    outsideBrand?: { id: string; name: string } | null
  }
  lines: PlanLine[]
}

interface SavedMo {
  id: string
  moNumber: string
  status: string
  soId: string | null
  brandId: string
  /** The customer's brand it is made under, when it has one (Masters → Outside Brands). */
  outsideBrandId?: string | null
  /** ORDER from a sales order; STOCK, SAMPLE or CUSTOMER for a direct one. */
  purpose: 'ORDER' | DirectPurpose
  /** A direct order made for a customer: who. */
  customerId: string | null
  /** Made from the customer's own material. */
  isJobWork: boolean
  /** Whose material (31 Dec 2026): the customer's, ours or mixed; null on orders from before. */
  materialSource?: 'CUSTOMER' | 'OURS' | 'MIXED' | null
  /** How it's made (job work design Part 2); empty on an order made before the choice. */
  makeMode?: MakeMode | null
  outsourceJobWorker?: { id: string; name: string } | null
  outsourceRate?: string | number | null
  /** Something has gone out to a job worker: how it is made stays as it is. */
  howMadeFixed?: string | null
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

/** A box and its label, as on the sales order and quotation: a star when it must be filled, a note under it. */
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

const TH = 'border-border text-muted-foreground border-b px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider'
/** A group's caption inside a section: Order, Schedule & notes. */
const GROUP = 'text-muted-foreground mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider'

/** What a new order is made for, as two choices that say what each means. */
const MADE_FOR = [
  { key: 'order', label: 'A sales order', text: "Plan a confirmed order: its lines come in with what is still to make", icon: ClipboardList },
  { key: 'direct', label: 'Direct (no sales order)', text: 'For stock, samples or a customer, with no sales order', icon: Factory },
] as const

/**
 * An order line group's sizes, in order: the sizes each colour was ordered
 * in, merged so a size missing from one colour still falls where it belongs.
 */
function unionSizes(lines: PlanLine[]) {
  const order: Array<{ id: string; code: string; label: string }> = []
  for (const l of [...lines].sort((a, b) => b.sizes.length - a.sizes.length)) {
    l.sizes.forEach((s, i) => {
      if (order.some((o) => o.id === s.sizeId)) return
      const prev = l.sizes.slice(0, i).reverse().find((p) => order.some((o) => o.id === p.sizeId))
      order.splice(prev ? order.findIndex((o) => o.id === prev.sizeId) + 1 : 0, 0, { id: s.sizeId, code: s.code, label: s.code })
    })
  }
  return order.length ? order : null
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
  jobWork,
  onClose,
  onSaved,
}: {
  open: boolean
  /** The sales order to plan, when opened from it. */
  soId?: string | null
  /** Opened from Job Work Out on the sales order: How it's made starts at some processes outside, or the BOM's. */
  jobWork?: boolean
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
  /**
   * The customer the sales order is picked under (29 Dec 2026, the owner): picking one lists only their orders still
   * to plan; picking an order fills it in. Empty: every customer's orders.
   */
  const [soCustomerId, setSoCustomerId] = useState('')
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
  /** A direct order for a customer: whose material it is made from; null on one saved before, until picked. */
  const [materialSource, setMaterialSource] = useState<'CUSTOMER' | 'OURS' | 'MIXED' | null>(null)
  // Whose material (owner, 2 Jan 2027): picked on a new order, never assumed; one saved from before reads as it did.
  const sourceShown: 'CUSTOMER' | 'OURS' | 'MIXED' | '' = materialSource ?? (saved && !saved.soId && saved.purpose === 'CUSTOMER' ? (isJobWork ? 'CUSTOMER' : 'OURS') : '')
  // How it's made (job work design Part 2): our factory, some processes outside, or a complete outsource.
  const [howMade, setHowMade] = useState<HowMade>(noHowMade)
  // The customer's brand it is made under (Masters → Outside Brands): follows the styles until picked.
  const [outsideBrands, setOutsideBrands] = useState<Array<{ id: string; name: string }>>([])
  const [outsideBrandId, setOutsideBrandId] = useState('')
  const [outsidePicked, setOutsidePicked] = useState(false)

  // A new MO: the number it will take under its brand, shown before saving as the
  // sales order and quotation show theirs (16 Dec 2026, the owner). Read again when
  // the brand changes; the number itself is given on save.
  const [nextNumber, setNextNumber] = useState('')
  // Nothing picked yet: the default in-house brand's (29 Dec 2026, the owner: "user should able to see mo no in form before saving").
  const numberBrand = (mode === 'direct' ? brandId : (plan?.order.brand.id ?? '')) || suggestedBrand(brands, [], false)
  useEffect(() => {
    if (!open || moId || saved || !numberBrand) {
      setNextNumber('')
      return
    }
    let alive = true
    api
      .get<{ data: { number: string | null } }>(`/production/orders/next-number?brandId=${encodeURIComponent(numberBrand)}`)
      .then((r) => alive && setNextNumber(r.data.number ?? ''))
      // Without it the box keeps its "given when saved" hint.
      .catch(() => alive && setNextNumber(''))
    return () => {
      alive = false
    }
  }, [open, moId, saved, numberBrand])
  /** A master's form over this one, from "+ Add new" in a box: which, and what was typed. */
  const [quick, setQuick] = useState<{ kind: 'own' | 'outside' | 'customer'; typed: string } | null>(null)
  // A line's BOM opened over the order: made, changed or approved here.
  const [bomAsk, setBomAsk] = useState<OrderBomAsk | null>(null)
  /** The BOM summary open over the form (29 Dec 2026, the owner): a style's colours with a BOM, and the one clicked. */
  const [bomView, setBomView] = useState<{ styleId: string; colours: BomSummaryColour[]; start: number } | null>(null)
  const [directStyles, setDirectStyles] = useState<DirectStyle[]>([])
  const [directLines, setDirectLines] = useState<DirectLine[]>([newDirectLine()])
  const [infos, setInfos] = useState<Record<string, StyleInfo>>({})
  const [loading, setLoading] = useState(false)
  const [loadingPlan, setLoadingPlan] = useState(false)
  const [saving, setSaving] = useState<'draft' | 'release' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Save was pressed with something still missing: the note in the footer says what, in red. */
  const [tried, setTried] = useState(false)

  // Escape closes this window only — not the ones behind it.
  useEscape(() => {
    if (!saving) onClose()
  }, open)
  useEffect(() => {
    if (!open) return
    return lockBodyScroll()
  }, [open])
  // Tab goes round inside the form, and focus goes back to the button that opened it.
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open)

  // Opening: the orders that can be planned, and the draft being changed.
  useEffect(() => {
    if (!open) return
    let alive = true
    setError(null)
    setTried(false)
    setSaved(null)
    setPlan(null)
    setDraft({})
    setStart(new Date().toISOString().slice(0, 10))
    setFinish('')
    setNotes('')
    setSoId('')
    setSoCustomerId('')
    setRoutingId('')
    setMode('order')
    setBrandId('')
    setBrandPicked(false)
    setPurpose('STOCK')
    setCustomerId('')
    setIsJobWork(false)
    setMaterialSource(null)
    setHowMade(noHowMade)
    setOutsideBrandId('')
    setOutsidePicked(false)
    setQuick(null)
    setDirectLines([newDirectLine()])
    setLoading(true)
    void (async () => {
      try {
        const [list, mo, styles, own, custs, outside] = await Promise.all([
          api.get<{ data: Plannable[] }>('/production/plannable'),
          moId ? api.get<{ data: SavedMo }>(`/production/orders/${moId}`) : Promise.resolve(null),
          api.get<{ data: DirectStyle[] }>('/production/direct/styles').catch(() => ({ data: [] as DirectStyle[] })),
          loadInHouseBrands().catch(() => [] as OwnBrand[]),
          fetchEveryPage<{ id: string; name: string; code: string | null; billingCity: string | null }>((p) => `/masters/customers?active=true&limit=200&page=${p}`).catch(() => ({
            rows: [] as Array<{ id: string; name: string; code: string | null; billingCity: string | null }>,
          })),
          fetchEveryPage<{ id: string; name: string }>((p) => `/masters/brands?active=true&type=CUSTOM&limit=200&page=${p}`).catch(() => ({ rows: [] as Array<{ id: string; name: string }> })),
        ])
        if (!alive) return
        setOrders(list.data)
        setDirectStyles(styles.data)
        setBrands(own)
        setCustomers([...custs.rows].sort((a, b) => a.name.localeCompare(b.name)))
        setOutsideBrands([...outside.rows].sort((a, b) => a.name.localeCompare(b.name)))
        if (mo) {
          setSaved(mo.data)
          setOutsideBrandId(mo.data.outsideBrandId ?? '')
          setOutsidePicked(true)
          setSoId(mo.data.soId ?? '')
          // No sales order: a direct one, opened at its own brand, purpose and styles.
          if (!mo.data.soId) {
            setMode('direct')
            setBrandId(mo.data.brandId)
            setBrandPicked(true)
            setPurpose(mo.data.purpose === 'ORDER' ? 'STOCK' : mo.data.purpose)
            setCustomerId(mo.data.customerId ?? '')
            setIsJobWork(!!mo.data.isJobWork)
            setMaterialSource(mo.data.materialSource ?? null)
            // A style's colours, saved one after another, come back as one row.
            setDirectLines(
              groupDirectLines(
                mo.data.lines.map((l) => ({
                  ...newDirectLine(l.styleId, l.color),
                  sizes: Object.fromEntries(l.sizes.map((z) => [z.sizeId, String(z.qty)])),
                  qty: l.sizes.length ? '' : String(l.totalQty),
                })),
              ),
            )
          }
          setStart(day(mo.data.plannedStartDate))
          setFinish(day(mo.data.plannedEndDate))
          setNotes(mo.data.notes ?? '')
          setRoutingId(mo.data.routingId ?? '')
          setHowMade({
            mode: mo.data.makeMode ?? null,
            jobWorkerId: mo.data.outsourceJobWorker?.id ?? '',
            rate: mo.data.outsourceRate != null ? String(Number(mo.data.outsourceRate)) : '',
            rows: null,
          })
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
        // A new MO for an order carries the order's outside brand, unless one is picked here.
        if (!saved && !outsidePicked) setOutsideBrandId(res.data.order.outsideBrand?.id ?? '')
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
  // The order's lines by style, as the sales order shows them: a style's colours one row.
  const groups = useMemo(() => {
    const out: Array<{ key: string; rows: typeof rows }> = []
    for (const r of rows) {
      const k = r.l.style ? `s:${r.l.style.id}` : `l:${r.l.soLineId}`
      const g = out.find((x) => x.key === k)
      if (g) g.rows.push(r)
      else out.push({ key: k, rows: [r] })
    }
    return out
  }, [rows])
  const direct = mode === 'direct'
  const directTotals = directLines.map((l) => directTotal(l, infos[l.styleId]))
  // The BOM How it's made starts from on a new order: its first line's (job work design Part 2).
  const firstBomId = saved
    ? undefined
    : mode === 'direct'
      ? (directLines.map((l) => infos[l.styleId]?.colours.find((c) => c.color === l.color)?.bom?.id).find(Boolean) ?? null)
      : (rows.find((r) => r.make > 0 && r.l.bom)?.l.bom?.id ?? rows.find((r) => r.l.bom)?.l.bom?.id ?? null)
  // The style that BOM is for: a routing edited or made from How it's made is that style's.
  const firstStyleId = saved
    ? (saved.lines[0]?.styleId ?? null)
    : mode === 'direct'
      ? ((firstBomId ? directLines.find((l) => infos[l.styleId]?.colours.find((c) => c.color === l.color)?.bom?.id === firstBomId)?.styleId : undefined) ??
        directLines.find((l) => l.styleId)?.styleId ??
        null)
      : ((firstBomId ? rows.find((r) => r.l.bom?.id === firstBomId)?.l.style?.id : undefined) ?? rows.find((r) => r.l.style)?.l.style?.id ?? null)
  // The job worker and charge on that BOM's order line, when the order names them (31 Dec 2026).
  const orderJobWork = saved || mode === 'direct' ? null : ((firstBomId ? rows.find((r) => r.l.bom?.id === firstBomId)?.l.jobWork : null) ?? null)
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
  // Until someone picks one, the outside brand follows the styles: a customer's brand all of them are made under.
  useEffect(() => {
    if (!direct || outsidePicked) return
    const picked = directLines.map((l) => directStyles.find((x) => x.id === l.styleId)).filter((x): x is DirectStyle => !!x)
    const theirs = picked.length && picked.every((x) => x.brand?.type === 'CUSTOM' && x.brandId === picked[0].brandId) ? (picked[0].brandId ?? '') : ''
    const next = theirs && outsideBrands.some((b) => b.id === theirs) ? theirs : ''
    if (next !== outsideBrandId) setOutsideBrandId(next)
  }, [direct, outsidePicked, directLines, directStyles, outsideBrands, outsideBrandId])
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

  // A BOM made, changed or approved over the order: the plan read again for its BOMs, the pieces typed kept.
  const refreshPlan = () => {
    if (!soId) return
    const qs = new URLSearchParams({ soId })
    if (saved) qs.set('moId', saved.id)
    api
      .get<{ data: Plan }>(`/production/plan?${qs}`)
      .then((res) => setPlan(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the order again.'))
  }

  const setLine = (id: string, patch: Partial<Draft[string]>) => setDraft((d) => ({ ...d, [id]: { ...(d[id] ?? { sizes: {}, qty: '' }), ...patch } }))

  const blocker = howMadeProblem(howMade) ?? (direct
    ? !brandId
      ? 'Pick the brand it is made under.'
      : purpose === 'CUSTOMER' && !customerId
        ? 'Pick the customer it is made for.'
      : purpose === 'CUSTOMER' && !sourceShown
        ? "Pick whose material it is: ours, the customer's, or mixed."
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
            : null)
  // The stages are loaded on the order once its materials have been issued, not here.
  const releaseBlocker = blocker

  // The form's three parts, for the steps over it: done, still needing something (and what), or nothing to do yet.
  const styleCount = direct
    ? new Set(directLines.filter((l, i) => l.styleId && directTotals[i] > 0).map((l) => l.styleId)).size
    : groups.filter((g) => g.rows.some((r) => r.make > 0)).length
  const basicTodo = direct ? !brandId || (purpose === 'CUSTOMER' && !customerId) : !soId
  const datesWrong = !!(finish && start && finish < start)
  const makeTodo = direct ? !!directIssue || total <= 0 : !!soId && (!!blocked || total <= 0)
  const howTodo = !!howMadeProblem(howMade)
  type StepState = 'done' | 'todo' | 'idle'
  const formSteps: Array<{ id: string; label: string; state: StepState; hint?: string }> = [
    {
      id: 'mo-sec-basic',
      label: 'Basic details',
      state: basicTodo || datesWrong ? 'todo' : 'done',
      hint: datesWrong ? 'finish is before start' : basicTodo ? (direct ? (!brandId ? 'pick the brand' : 'pick the customer') : 'pick the sales order') : direct ? brands.find((b) => b.id === brandId)?.name : plan?.order.soNumber,
    },
    {
      id: 'mo-sec-make',
      label: 'What to make',
      state: !direct && !soId ? 'idle' : makeTodo ? 'todo' : 'done',
      hint: total > 0 ? `${pcs(total)} pcs${makeTodo ? ' · needs a look' : ''}` : !direct && !soId ? undefined : 'no pieces yet',
    },
    {
      id: 'mo-sec-how',
      label: "How it's made",
      state: howTodo ? 'todo' : howMade.mode ? 'done' : 'idle',
      hint: howTodo ? 'tick a process' : howMade.mode ? MAKE_MODE_LABEL[howMade.mode] : 'not chosen yet',
    },
  ]

  /** The order as the server is sent it: by the preview, and by the save (create or edit — release is asked separately). */
  const bodyOf = () => {
    const head = {
      plannedStartDate: start || null,
      plannedEndDate: finish || null,
      notes: notes.trim() || null,
      routingId: routingId || null,
      outsideBrandId: outsideBrandId || null,
      ...howMadeBody(howMade),
    }
    return direct
      ? {
          ...head,
          brandId,
          purpose,
          customerId: purpose === 'CUSTOMER' ? customerId : null,
          isJobWork: purpose === 'CUSTOMER' && isJobWork,
          // Left out on an order from before until somebody picks it, so it reads as it always did.
          ...(purpose === 'CUSTOMER' && materialSource ? { materialSource } : {}),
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
  }

  // One id for a new order until it saves (16 Dec 2026): a press again after a lost answer is told
  // it went through, never saved twice. Editing always sets the state to what the form now holds, so
  // a retry there lands on the same result and needs no such guard.
  const createRequestId = useRef(newRequestId())
  /** The summary is being drawn on the server for the preview. */
  const [drawing, setDrawing] = useState(false)
  const preview = usePreviewConfirm<{ release: boolean; sheet: MoSummary; body: ReturnType<typeof bodyOf> }>()

  /**
   * Save as draft / Save & release: the form's checks, then the order's
   * summary as it will be saved (17 Dec 2026). The server runs this very save
   * and rolls it back to draw it — nothing is kept — so what it would refuse
   * is said here, before any preview. Confirm & Save there sends exactly what
   * was previewed.
   */
  const attempt = async (release: boolean) => {
    if ((release ? releaseBlocker : blocker) || !ready) {
      setTried(true)
      return
    }
    if (saving || drawing) return
    setError(null)
    setDrawing(true)
    const body = bodyOf()
    try {
      const res = await api.post<{ data: MoSummary }>(saved ? `/production/orders/${saved.id}/preview` : '/production/orders/preview', {
        ...body,
        ...(saved ? { release } : { soId: direct ? null : soId, release, requestId: createRequestId.current }),
      })
      preview.open({ release, sheet: res.data, body })
    } catch (err) {
      // Saved already — its answer got lost on the way back: the save itself answers with it.
      if (!saved && err instanceof ApiError && err.code === 'ALREADY_SAVED') {
        await save(release, body)
        return
      }
      setError(err instanceof ApiError ? err.message : 'Could not prepare the preview.')
    } finally {
      setDrawing(false)
    }
  }

  /** `previewed`: exactly what the preview showed. */
  const save = async (release: boolean, previewed?: ReturnType<typeof bodyOf>) => {
    if (!previewed && ((release ? releaseBlocker : blocker) || !ready)) {
      setTried(true)
      return
    }
    setSaving(release ? 'release' : 'draft')
    setError(null)
    const body = previewed ?? bodyOf()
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
        const res = await api.post<{ message?: string; data: { id: string } }>('/production/orders', { ...body, soId: direct ? null : soId, release, requestId: createRequestId.current })
        createRequestId.current = newRequestId()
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
  /** The customers with an order still to plan, from the orders themselves, with how many each has. */
  const orderCustomers = (() => {
    const m = new Map<string, { id: string; name: string; n: number }>()
    for (const x of orders) {
      const id = x.customerId ?? x.customer
      const c = m.get(id) ?? { id, name: x.customer, n: 0 }
      c.n += 1
      m.set(id, c)
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
  })()
  const customerOf = (id: string) => {
    const x = orders.find((y) => y.id === id)
    return x ? (x.customerId ?? x.customer) : ''
  }
  // The order picked (or opened with) fills its customer in.
  const pickedCustomer = soId ? customerOf(soId) : ''
  const shownCustomer = soCustomerId || pickedCustomer
  const shownOrders = shownCustomer ? orders.filter((x) => (x.customerId ?? x.customer) === shownCustomer) : orders
  const busy = saving !== null || loading
  /** What the form has to have before it can be saved: an order's plan, or nothing more for a direct one. */
  const ready = direct || !!plan
  /** Already on the floor: its plan is changed in place, not saved as a draft or released again. */
  const released = !!saved && saved.status !== 'DRAFT'

  /** The customer's brand it is made under: on a direct order and one for a sales order alike. */
  const outsideField = (
    <Field label="Outside brand" icon={Tag} htmlFor="mo-outside" help={!outsidePicked && outsideBrandId ? "The styles' brand: change it if need be" : undefined}>
      <SmartSelect
        id="mo-outside"
        className="form-input pl-9"
        value={outsideBrandId}
        onChange={(e) => {
          setOutsideBrandId(e.target.value)
          setOutsidePicked(true)
        }}
        onCreate={can('masters.brands', 'create') ? (typed) => setQuick({ kind: 'outside', typed }) : undefined}
        createNoun="outside brand"
      >
        <option value="">None — not for a customer&apos;s brand</option>
        {outsideBrands.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </SmartSelect>
    </Field>
  )

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div ref={dialogRef} className="glass-card po-form order-form flex h-full max-h-full w-full flex-col overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="mo-title">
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
              <button type="button" className="btn-primary hidden md:inline-flex" onClick={() => void attempt(false)} disabled={busy || drawing}>
                {saving === 'draft' || drawing ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save changes
              </button>
            ) : (
              <button type="button" className="btn-primary hidden md:inline-flex" onClick={() => void attempt(true)} disabled={busy || drawing} title={releaseBlocker ?? undefined}>
                {saving === 'release' || drawing ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Save &amp; release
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
              {/*
                The form's three parts as steps (31 Dec 2026, the owner: easy to navigate): each says whether it is
                done, or what it still needs, and takes you to it.
              */}
              <nav aria-label="Parts of the order" className="border-border bg-card sticky top-0 z-20 flex flex-wrap items-center gap-1 rounded-xl border p-1.5 shadow-sm" data-mo-steps>
                {formSteps.map((st, i) => (
                  <Fragment key={st.id}>
                    {i > 0 && <span className="bg-border hidden h-px w-4 sm:block" aria-hidden />}
                    <button
                      type="button"
                      className="hover:bg-secondary flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors"
                      onClick={() => document.getElementById(st.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                      data-step-state={st.state}
                    >
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                          st.state === 'done' ? 'bg-primary text-primary-foreground' : st.state === 'todo' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400' : 'bg-secondary text-muted-foreground'
                        }`}
                      >
                        {st.state === 'done' ? <Check size={11} strokeWidth={3} /> : i + 1}
                      </span>
                      <span className="text-foreground text-sm font-medium">{st.label}</span>
                      {st.hint && <span className={`truncate text-xs ${st.state === 'todo' ? 'warn-text' : 'text-muted-foreground'}`}>{st.hint}</span>}
                    </button>
                  </Fragment>
                ))}
              </nav>
              <Section icon={FileText} title="Basic Details" id="mo-sec-basic">
                {/* A new order: for a sales order, or direct. A saved one stays what it is. */}
                {!saved && (
                  <div className="mb-4 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Made for">
                    {MADE_FOR.map(({ key, label, text, icon: Icon }) => {
                      const on = mode === key
                      return (
                        <button
                          key={key}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          aria-label={label}
                          onClick={() => {
                            setMode(key)
                            setError(null)
                          }}
                          className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${on ? 'border-primary bg-primary/[0.06] ring-primary/30 ring-2' : 'border-border bg-card hover:border-primary/50'}`}
                        >
                          <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${on ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'}`}>
                            <Icon size={15} />
                          </span>
                          <span className="min-w-0">
                            <span className="text-foreground block text-sm font-semibold">{label}</span>
                            <span className="text-muted-foreground block text-xs leading-snug">{text}</span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
                {/*
                  Two groups side by side (31 Dec 2026, the owner: clear sections, fields lined up): what the order is —
                  its number, what it is made for and under which brands — and when it runs, with the floor's notes.
                  Every box the same width in its group, so the labels line up across a row.
                */}
                <div className="grid gap-x-6 gap-y-4 lg:grid-cols-5">
                  <div className="min-w-0 lg:col-span-3" role="group" aria-labelledby="mo-group-order">
                    <p id="mo-group-order" className={GROUP}>
                      <ClipboardList size={12} /> Order
                    </p>
                    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
                      <Field label="MO no." icon={Hash}>
                        {/* Locked: the system gives it, nobody types it. */}
                        <div
                          className={`form-input bg-secondary/60 flex cursor-not-allowed items-center gap-2 pl-9 font-mono ${saved?.moNumber || nextNumber ? 'text-foreground' : 'text-muted-foreground'}`}
                          title={saved ? 'Given by the system; it cannot be changed.' : 'The next MO number, given by the system; it cannot be changed. If another MO is saved first, this one takes the next.'}
                          aria-readonly="true"
                          data-mo-number
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {saved?.moNumber ?? (nextNumber || numberHint(direct ? brands.find((b) => b.id === brandId) : brands.find((b) => b.name === o?.brand.name)))}
                          </span>
                          <Lock size={13} className="text-muted-foreground shrink-0" aria-hidden />
                        </div>
                      </Field>
                      {direct ? (
                        <>
                          <Field label="Purpose" htmlFor="mo-purpose">
                            <SmartSelect id="mo-purpose" className="form-input" value={purpose} onChange={(e) => setPurpose((DIRECT_PURPOSES.find((x) => x.value === e.target.value)?.value ?? 'STOCK') as DirectPurpose)}>
                              {DIRECT_PURPOSES.map((x) => (
                                <option key={x.value} value={x.value} data-sub={x.sub}>
                                  {x.label}
                                </option>
                              ))}
                            </SmartSelect>
                          </Field>
                          <Field label="In house brand" icon={Tag} htmlFor="mo-brand" required help={brandPicked ? undefined : 'Follows the styles until you pick one'}>
                            <SmartSelect
                              id="mo-brand"
                              className="form-input pl-9"
                              value={brandId}
                              onChange={(e) => {
                                setBrandId(e.target.value)
                                setBrandPicked(true)
                              }}
                              onCreate={can('masters.brands', 'create') ? (typed) => setQuick({ kind: 'own', typed }) : undefined}
                              createNoun="in house brand"
                            >
                              {!brandId && <option value="">Choose the in house brand</option>}
                              {brands.map((b) => (
                                <option key={b.id} value={b.id} data-sub={b.isDefault ? 'B2B and job work' : (b.code ?? undefined)}>
                                  {b.name}
                                </option>
                              ))}
                            </SmartSelect>
                          </Field>
                          {outsideField}
                          {purpose === 'CUSTOMER' && (
                            <Field label="Customer" htmlFor="mo-customer" className="sm:col-span-2" required>
                              <SmartSelect
                                id="mo-customer"
                                className="form-input"
                                value={customerId}
                                onChange={(e) => setCustomerId(e.target.value)}
                                onCreate={can('masters.customers', 'create') ? (typed) => setQuick({ kind: 'customer', typed }) : undefined}
                                createNoun="customer"
                              >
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
                            <Field label="Material" htmlFor="mo-jobwork" required>
                              <SmartSelect
                                id="mo-jobwork"
                                className={`form-input ${tried && !sourceShown ? 'border-destructive' : ''}`}
                                value={sourceShown}
                                onChange={(e) => {
                                  const s = e.target.value as 'CUSTOMER' | 'OURS' | 'MIXED' | ''
                                  setMaterialSource(s || null)
                                  setIsJobWork(s === 'CUSTOMER' || s === 'MIXED')
                                }}
                              >
                                <option value="">Choose whose material</option>
                                <option value="OURS" data-sub="We buy the fabric and trims">Our material</option>
                                <option value="CUSTOMER" data-sub="Made from the customer's own fabric and trims">Customer&apos;s material</option>
                                <option value="MIXED" data-sub="The customer sends some, we give the rest">Mixed: theirs and ours</option>
                              </SmartSelect>
                            </Field>
                          )}
                        </>
                      ) : (
                        <>
                          {/* Customer and sales order in step (29 Dec 2026, the owner): a customer lists only their orders still to plan; an order fills its customer in. */}
                          <Field label="Customer" icon={UserRound} htmlFor="mo-so-customer">
                            {saved ? (
                              <div id="mo-so-customer" className="form-input text-foreground truncate pl-9" title={o?.customer.name}>
                                {o?.customer.name || '—'}
                              </div>
                            ) : (
                              <SmartSelect
                                id="mo-so-customer"
                                className="form-input pl-9"
                                value={shownCustomer}
                                onChange={(e) => {
                                  const id = e.target.value
                                  setSoCustomerId(id)
                                  // An order of another customer goes; their own stays. All customers starts again.
                                  if (soId && (!id || customerOf(soId) !== id)) setSoId('')
                                }}
                                aria-label="Customer"
                              >
                                <option value="">All customers</option>
                                {orderCustomers.map((c) => (
                                  <option key={c.id} value={c.id} data-sub={`${c.n} ${c.n === 1 ? 'order' : 'orders'} to plan`}>
                                    {c.name}
                                  </option>
                                ))}
                              </SmartSelect>
                            )}
                          </Field>
                          <Field label="Sales order" icon={ClipboardList} htmlFor="mo-so" required>
                            <SmartSelect
                              id="mo-so"
                              className="form-input pl-9"
                              value={soId}
                              onChange={(e) => {
                                setSoId(e.target.value)
                                if (e.target.value) setSoCustomerId(customerOf(e.target.value))
                              }}
                              disabled={!!saved}
                            >
                              <option value="">{shownCustomer ? `Choose their order (${shownOrders.length})` : 'Choose an order to make'}</option>
                              {/* The order being changed stays pickable even when nothing is left to plan on it. */}
                              {saved && plan && !orders.some((x) => x.id === plan.order.id) && <option value={plan.order.id}>{plan.order.soNumber}</option>}
                              {shownOrders.map((x) => (
                                <option key={x.id} value={x.id} data-sub={`${x.customer} · ${pcs(x.toPlan)} pcs to plan${x.deliveryDate ? ` · due ${formatDate(x.deliveryDate)}` : ''}`}>
                                  {x.soNumber}
                                </option>
                              ))}
                            </SmartSelect>
                          </Field>
                          {/* Set on the sales order, not picked again here — a plain readout, same spot as the editable box on a direct order. */}
                          <Field label="In house brand" icon={Tag} htmlFor="mo-brand" help="Follows the sales order">
                            <div id="mo-brand" className="form-input text-foreground truncate pl-9" title={o?.brand.name}>
                              {o?.brand.name || '—'}
                            </div>
                          </Field>
                          {outsideField}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="min-w-0 lg:col-span-2" role="group" aria-labelledby="mo-group-when">
                    <p id="mo-group-when" className={GROUP}>
                      <CalendarDays size={12} /> Schedule &amp; notes
                    </p>
                    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                      <Field label="Planned start" htmlFor="mo-start">
                        <input id="mo-start" type="date" className="form-input" value={start} onChange={(e) => setStart(e.target.value)} />
                      </Field>
                      <Field label="Planned finish" htmlFor="mo-finish">
                        <input id="mo-finish" type="date" className="form-input" value={finish} min={start || undefined} onChange={(e) => setFinish(e.target.value)} />
                      </Field>
                      <Field label="Notes for the floor" htmlFor="mo-notes" className="sm:col-span-2">
                        <textarea
                          id="mo-notes"
                          className="form-input min-h-[2.5rem] resize-y py-2"
                          rows={2}
                          maxLength={1000}
                          value={notes}
                          placeholder="Cutting priority, special checks"
                          onChange={(e) => setNotes(e.target.value)}
                        />
                      </Field>
                    </div>
                  </div>
                </div>
                {o && (
                  <div className="border-border bg-secondary/30 mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border px-3 py-2 text-xs">
                    <span className="text-foreground font-medium">{o.customer.name}</span>
                    <span className="text-muted-foreground">{o.brand.name}</span>
                    {o.deliveryDate && <span className="text-muted-foreground">Delivery due {formatDate(o.deliveryDate)}</span>}
                    {o.isJobWork && <span className="badge-purple">{o.materialSource === 'MIXED' ? 'Mixed material' : 'Customer\u2019s material'}</span>}
                  </div>
                )}
              </Section>

              <Section
                icon={Factory}
                title="What to make"
                id="mo-sec-make"
                actions={
                  direct ? (
                    <span className="bg-primary/10 text-primary rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums">{pcs(total)} pcs</span>
                  ) : plan ? (
                    <div className="flex items-center gap-2">
                      <span className="bg-primary/10 text-primary rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums">{pcs(total)} pcs</span>
                      <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={fillLeft}>
                        <Wand2 size={13} /> Fill what&apos;s left
                      </button>
                    </div>
                  ) : undefined
                }
              >
                {direct ? (
                  <DirectMoLines styles={directStyles} lines={directLines} infos={infos} onChange={setDirectLines} onInfo={addInfo} onStyles={setDirectStyles} disabled={saving !== null} />
                ) : !soId ? (
                  <p className="text-muted-foreground text-sm">Pick a confirmed sales order. Its lines come in with what is still to make.</p>
                ) : loadingPlan || !plan ? (
                  <div className="skeleton h-40 w-full rounded-lg" />
                ) : (
                  // The order's lines as the direct ones show: a row per style, its colours by size under it,
                  // each box with what is still left to make of that size under it.
                  <div className="border-border overflow-x-auto rounded-lg border">
                    <table className="w-full min-w-[900px] table-fixed border-collapse text-sm">
                      <thead>
                        <tr className="bg-secondary">
                          {[
                            ['Style', 'w-72'],
                            ['Colours', 'w-48'],
                            ['Item & BOM', ''],
                            ['Ordered · Left', 'w-44 text-right'],
                            ['Make now', 'w-24 text-right'],
                          ].map(([label, cls], i) => (
                            <th key={i} className={`${cls} ${TH} ${cls.includes('right') ? '' : 'text-left'}`}>
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody data-grid>
                        {groups.map((g, i) => {
                          const first = g.rows[0].l
                          const made = g.rows.filter((r) => r.l.style)
                          const run = unionSizes(made.map((r) => r.l))
                          const ordered = g.rows.reduce((t, r) => t + r.l.ordered, 0)
                          const left = g.rows.reduce((t, r) => t + r.l.remaining, 0)
                          const make = g.rows.reduce((t, r) => t + r.make, 0)
                          const noBom = made.filter((r) => !r.l.bom).length
                          const zebra = i % 2 ? 'zebra-row' : 'bg-card'
                          // The style's colours with an approved BOM, the pieces typed for each: the BOM summary's tabs.
                          const withBom = made.filter((r) => r.l.bom)
                          const viewBom = (l: PlanLine) => () =>
                            setBomView({
                              styleId: l.style!.id,
                              start: Math.max(0, withBom.findIndex((r) => r.l.soLineId === l.soLineId)),
                              colours: withBom.map(({ l: x, d, make: n }) => ({
                                colour: x.color,
                                bom: x.bom!,
                                draft: x.draft,
                                pieces: n,
                                sizes: x.sizes.map((s) => ({ sizeId: s.sizeId, code: s.code, qty: Number(d.sizes[s.sizeId]) || 0 })),
                              })),
                            })
                          const itemBom = (l: PlanLine) => (
                            <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                              <span className="text-primary shrink-0 font-mono" title={`${l.item.code} — ${l.item.name}`}>
                                {l.item.code}
                              </span>
                              {l.style && <BomLinks bom={l.bom} draft={l.draft} styleId={l.style.id} colour={l.color} onAsk={setBomAsk} onView={l.bom && can('masters', 'view') ? viewBom(l) : undefined} />}
                            </div>
                          )
                          return (
                            <Fragment key={g.key}>
                              <tr data-grid-row className={`${zebra} [&>td]:px-2 [&>td]:py-1.5 [&>td]:align-top ${!first.style ? 'opacity-80' : ''}`}>
                                <td>
                                  <div className="flex min-h-9 flex-col justify-center text-xs">
                                    {first.style ? (
                                      <span className="text-foreground truncate" title={first.style.name}>
                                        <span className="font-mono font-medium">{first.style.code}</span> — {first.style.name}
                                      </span>
                                    ) : (
                                      <span className="warn-text">No style</span>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  <span className="text-foreground flex min-h-9 items-center text-xs" title={g.rows.map((r) => r.l.color || r.l.item.code).join(', ')}>
                                    <span className="truncate">{g.rows.map((r) => r.l.color || '—').join(', ')}</span>
                                  </span>
                                </td>
                                <td>
                                  {g.rows.length === 1 ? (
                                    itemBom(first)
                                  ) : (
                                    <span className={`flex min-h-9 items-center text-xs ${noBom ? 'warn-text' : 'text-primary'}`}>
                                      {noBom ? `${noBom} of ${made.length} colours without an approved BOM — see below` : 'Every colour has its BOM'}
                                    </span>
                                  )}
                                </td>
                                <td className="text-right">
                                  <span className="text-muted-foreground flex min-h-9 items-center justify-end text-xs tabular-nums">
                                    {pcs(ordered)} ·&nbsp;<span className="text-foreground font-medium">{pcs(left)} left</span>
                                  </span>
                                </td>
                                <td className="text-right">
                                  <span className={`flex min-h-9 items-center justify-end text-sm font-semibold tabular-nums ${make > left ? 'text-primary' : 'text-foreground'}`}>{pcs(make)}</span>
                                </td>
                              </tr>
                              <tr data-grid-row="sizes" className={zebra}>
                                <td colSpan={5} className="px-2 pb-2.5 pt-0">
                                  <div className="border-border bg-secondary/40 space-y-2 rounded-lg border px-3 py-2">
                                    {made.length > 0 && (
                                      <ColourSizeGrid
                                        name={first.style?.code ?? first.item.code}
                                        money={false}
                                        run={run}
                                        disabled={saving !== null}
                                        rows={made.map(({ l, d, make: n }) => ({
                                          key: l.soLineId,
                                          colour: l.color || l.item.code,
                                          code: l.item.code,
                                          sizes: d.sizes,
                                          qty: d.qty,
                                          pieces: n,
                                          rate: '',
                                          amount: 0,
                                          only: run ? l.sizes.map((s) => s.sizeId) : undefined,
                                          hints: run ? Object.fromEntries(l.sizes.map((s) => [s.sizeId, `left ${pcs(s.remaining)}`])) : { qty: `left ${pcs(l.remaining)}` },
                                          marked: run ? Object.fromEntries(l.sizes.map((s) => [s.sizeId, (Number(d.sizes[s.sizeId]) || 0) > s.remaining])) : { qty: n > l.remaining },
                                        }))}
                                        onSize={(key, sizeId, v) => setDraft((dr) => ({ ...dr, [key]: { ...(dr[key] ?? { sizes: {}, qty: '' }), sizes: { ...(dr[key]?.sizes ?? {}), [sizeId]: v } } }))}
                                        onQty={(key, v) => setLine(key, { qty: v })}
                                        extra={g.rows.length > 1 ? { head: 'Item & BOM', cell: (key) => itemBom(made.find((r) => r.l.soLineId === key)!.l) } : undefined}
                                      />
                                    )}
                                    {g.rows
                                      .filter((r) => r.l.problem)
                                      .map((r) => (
                                        <p key={r.l.soLineId} className={`flex items-start gap-1.5 text-xs ${r.l.style ? 'text-muted-foreground' : 'warn-text'}`}>
                                          <Info size={13} className="mt-px shrink-0" />
                                          {g.rows.length > 1 && <span className="font-medium">{r.l.color || r.l.item.code}:</span>} {r.l.problem}
                                        </p>
                                      ))}
                                    {g.rows.some((r) => r.over) && <p className="text-muted-foreground text-xs">More than is left on the order — an allowance for cutting losses is fine.</p>}
                                  </div>
                                </td>
                              </tr>
                            </Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Section>

              {/* How it's made, after what is made: its stages, job workers, rates and costs come from the style's BOM
                  and routing (job work design Part 2, 31 Dec 2026). */}
              <Section icon={Split} title="How it's made" id="mo-sec-how">
                <HowMadeField
                  value={howMade}
                  onChange={setHowMade}
                  bomId={firstBomId}
                  moId={saved?.id ?? null}
                  pieces={total}
                  preset={jobWork ? 'SOME_OUTSIDE' : null}
                  fixed={saved?.howMadeFixed ?? null}
                  styleId={firstStyleId}
                  orderJobWork={orderJobWork}
                />
              </Section>

              {bomView && (
                <BomSummaryWindow
                  colours={bomView.colours}
                  start={bomView.start}
                  onClose={() => setBomView(null)}
                  onChange={
                    bomRights().change
                      ? (c) => {
                          const styleId = bomView.styleId
                          setBomView(null)
                          setBomAsk({ bomId: c.draft?.id ?? c.bom.id, styleId, colour: c.colour })
                        }
                      : undefined
                  }
                />
              )}
              <OrderBomWindow ask={bomAsk} onClose={() => setBomAsk(null)} onChanged={refreshPlan} />
              {/* "+ Add new" in a box: the master's own form over this order. Saved, it is picked here. */}
              {quick?.kind === 'own' && (
                <MasterQuickDialog<{ id: string; name: string }>
                  resource="brands"
                  fields={inHouseBrandFormFields('')}
                  title="In House Brand"
                  typed={quick.typed}
                  onClose={() => setQuick(null)}
                  onDone={(row) => {
                    setQuick(null)
                    void loadInHouseBrands()
                      .then((list) => {
                        setBrands(list)
                        if (list.some((b) => b.id === row.id)) {
                          setBrandId(row.id)
                          setBrandPicked(true)
                        }
                      })
                      .catch(() => {})
                  }}
                />
              )}
              {quick?.kind === 'outside' && (
                <MasterQuickDialog<{ id: string; name: string; isActive?: boolean }>
                  resource="brands"
                  fields={outsideBrandFormFields}
                  title="Outside Brand"
                  columns={3}
                  typed={quick.typed}
                  onClose={() => setQuick(null)}
                  onDone={(row) => {
                    setQuick(null)
                    if (row.isActive === false) return
                    setOutsideBrands((list) => [...list.filter((b) => b.id !== row.id), { id: row.id, name: row.name }].sort((a, b) => a.name.localeCompare(b.name)))
                    setOutsideBrandId(row.id)
                    setOutsidePicked(true)
                  }}
                />
              )}
              {quick?.kind === 'customer' && (
                <CustomerMasterDialog
                  typed={quick.typed}
                  onClose={() => setQuick(null)}
                  onDone={(c) => {
                    setQuick(null)
                    setCustomers((list) => [...list.filter((x) => x.id !== c.id), { id: c.id, name: c.name, code: c.code, billingCity: c.billingCity }].sort((a, b) => a.name.localeCompare(b.name)))
                    setCustomerId(c.id)
                  }}
                />
              )}
            </>
          )}
        </div>

        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
          {(blocker ?? (ready ? releaseBlocker : null)) && !loading ? (
            <p className={`${tried ? 'text-destructive' : 'warn-text'} mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto`}>
              <AlertCircle size={13} className="mt-px shrink-0" />
              <span>{blocker ?? releaseBlocker}</span>
            </p>
          ) : (
            !loading &&
            ready &&
            total > 0 && (
              // Nothing left to fill in: what is being saved, in a line.
              <p className="text-muted-foreground mr-auto hidden items-center gap-1.5 text-xs sm:flex" data-mo-ready>
                <CheckCircle2 size={13} className="text-primary shrink-0" />
                <span>
                  <span className="text-foreground font-medium">{pcs(total)} pcs</span> · {styleCount} {styleCount === 1 ? 'style' : 'styles'} ·{' '}
                  {howMade.mode ? MAKE_MODE_LABEL[howMade.mode] : 'made as its stages say'}
                </span>
              </p>
            )
          )}
          <button type="button" onClick={onClose} className="btn-secondary hidden sm:inline-flex" disabled={saving !== null}>
            Cancel
          </button>
          {released ? (
            <button
              type="button"
              className="btn-primary"
              onClick={() => void attempt(false)}
              disabled={busy || drawing}
              data-hotkey="save"
              aria-keyshortcuts="Control+S Meta+S"
              title="Save the changes (Ctrl+S)"
            >
              {saving === 'draft' || drawing ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save changes
            </button>
          ) : (
            <>
              {/* Save as draft saves straight away, with no preview (31 Dec 2026, the owner); Save & release shows it first. */}
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void save(false)}
                disabled={busy || drawing}
                data-hotkey="save"
                aria-keyshortcuts="Control+S Meta+S"
                title="Save as draft (Ctrl+S)"
              >
                {saving === 'draft' || drawing ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                <span className="sm:hidden">Draft</span>
                <span className="hidden sm:inline">Save as draft</span>
              </button>
              <button type="button" className="btn-primary" onClick={() => void attempt(true)} disabled={busy || drawing} title={releaseBlocker ?? undefined}>
                {saving === 'release' || drawing ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Save &amp; release
              </button>
            </>
          )}
        </div>
      </div>
      <PreviewConfirmDialog
        preview={preview}
        docName="Manufacturing Order"
        docType="MO"
        number={saved?.moNumber}
        actionNote={
          preview.value?.release ? 'Saves the order and releases it to the floor.' : saved ? 'Saves the changes to this order.' : 'Saves the order as a draft.'
        }
        onConfirm={(a) => save(a.release, a.body)}
      >
        {/* Laid out as the sales order's preview is (26 Dec 2026, the owner): the letterhead, who it is for, the lines. */}
        {(header, a) => <ManufacturingOrderDocument header={header} data={a.sheet} />}
      </PreviewConfirmDialog>
    </div>,
    document.body
  )
}
