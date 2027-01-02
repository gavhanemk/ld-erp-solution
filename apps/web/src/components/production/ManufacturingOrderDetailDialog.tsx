'use client'

import { lockBodyScroll } from '@/lib/scrollLock'
import { qtyProblem } from '@ld-erp/shared'
import { QtyProblem } from '@/components/ui/QtyProblem'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Ban, CheckCircle2, ChevronDown, ChevronUp, ClipboardList, Factory, History, Info, Layers, Link2, Loader2, Lock, PackageCheck, Pencil, Ruler, Send, Trash2, Undo2, X, Scissors } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { useMoCancelled } from './useMoCancelled'
import { StagesDialog } from './StagesDialog'
import { MoDetailsDialog } from './MoDetailsDialog'
import { LinkMoDialog } from './LinkMoDialog'
import { SalesOrderDialog } from '@/components/sales/SalesOrderDialog'
import { MoFlowStrip, currentMoTab, type JobWorkFacts, type MoFlowFacts, type MoTab } from './MoFlowStrip'
import { BomLinks, OrderBomWindow, type OrderBomAsk } from '@/components/masters/OrderBomWindow'
import { MoProductionPanel } from './floor/MoProductionPanel'
import { MoExtraMaterial } from './MoExtraMaterial'
import { MoRequisitionStatus } from './MoRequisitionStatus'
import { MoStandardUse } from './MoStandardUse'
import { MoJourney } from './MoJourney'
import type { SizeOption } from '@/components/sales/SizeQtyGrid'
import { Dot } from '@/components/purchase/VariantChips'
import { bundleShort, fabricName, PROGRESS, type Flow, type SizeChangeEntry } from './floor/types'
import { useMaterial } from './floor/StageMaterial'
import { MaterialProcessDialog } from './MaterialProcessDialog'
import { NotNeededDialog } from './NotNeededDialog'
import { itemShade, type ShadeFields } from '@/lib/items'
import { FLOOR_NOTE, LIVE_MO, moStage } from './status'
import { directFor } from '@/components/production/moCustomer'
import { MoJobWorkTab } from './MoJobWorkTab'
import { RequestJobWorkOutDialog } from './RequestJobWorkOutDialog'
import type { MakeMode } from '@ld-erp/shared'

interface MoDetail {
  id: string
  moNumber: string
  /** The old order reference an opening gave it, shown beside its number. */
  openingRef?: string | null
  status: string
  /** Where the work stands: materials not asked, asked, issued, in production, packing… (MO_STAGE). */
  stage?: string
  plannedStartDate: string | null
  plannedEndDate: string | null
  totalPlannedQty: number
  totalPackedQty: number
  notes: string | null
  closedAt: string | null
  closeReason: string | null
  createdAt: string
  createdBy: { name: string } | null
  closedBy: { name: string } | null
  brand: { name: string }
  /** The customer's brand it is made under, when it has one. */
  outsideBrand?: { id: string; name: string } | null
  /** ORDER from a sales order; STOCK, SAMPLE or CUSTOMER for a direct one. */
  purpose?: 'ORDER' | 'STOCK' | 'SAMPLE' | 'CUSTOMER'
  /** A direct order made for a customer: who. */
  customer?: { id: string; name: string } | null
  so: {
    id: string
    soNumber: string
    status: string
    isJobWork: boolean
    deliveryDate: string | null
    customerPORef: string | null
    customer: { name: string }
    shortClosedAt?: string | null
    shortCloseReason?: string | null
    cancelledAt?: string | null
    cancelReason?: string | null
  } | null
  lines: Array<{
    id: string
    color: string
    totalQty: number
    style: { id: string; code: string; name: string }
    soLine: { item: { code: string; name: string } } | null
    /** The finished item its pieces are booked in as — the order line's own, or (a direct line) the one its style and colour already match. */
    item: { code: string; name: string } | null
    bom: { id: string; version: string; color: string | null; status: string } | null
    /** That colour's BOM still waiting for approval, to open and approve from here too. */
    draft: { id: string; version: string; color?: string | null } | null
    /** The style's currently approved BOM — may be a newer version than `bom`, if this line's has gone obsolete since. */
    current: { id: string; version: string; color?: string | null } | null
    sizes: Array<{ id: string; qty: number; size: { id: string; code: string; sequence: number } }>
  }>
  routing: { id: string; code: string; name: string; version: number } | null
  steps: Array<{ id: string; sequence: number; name: string; kind: string; execution: string; isQcStep: boolean; skippedAt: string | null; department: { name: string } }>
  progress: string | null
  /** Why its plan can no longer be changed (material issued, cut, packed, finished); null while it can. */
  editBlock?: string | null
  /**
   * Why its details (dates, note, job card details, lays with cutting
   * contractors) can no longer be changed — cutting complete, or finished;
   * null while they can, which is until cutting is complete.
   */
  detailsBlock?: string | null
  heldAt: string | null
  /** Made from the customer's own material: from its sales order, or a direct job-work MO. */
  isJobWork?: boolean
  /** Whose material (31 Dec 2026): the customer's, ours or mixed; null on orders from before. */
  materialSource?: 'CUSTOMER' | 'OURS' | 'MIXED' | null
  /** How it's made (job work design Part 2): empty while not chosen. */
  makeMode?: MakeMode | null
  outsourceJobWorker?: { id: string; code: string; name: string } | null
  /** Work has gone out to a job worker: how it's made is fixed. */
  howMadeFixed?: boolean
  /** Job work orders raised for it, cancelled ones left out. */
  jobWorkOrderCount?: number
  /** Why it is on hold: a floor hold, or its sales order's cancellation waiting for approval. */
  holdReason?: string | null
  totalStitchedQty?: number
  totalFinishedQty?: number
  materialRequisitions: Array<{
    id: string
    mrNumber: string
    status: string
    requestDate: string
    issuedAt: string | null
    closedAt: string | null
    department: { name: string }
    _count: { lines: number }
  }>
  fgReceipts: Array<{ id: string; fgrNumber: string; receiptDate: string; cancelledAt: string | null; lines: Array<{ qty: string | number }> }>
  cuttingOrders?: Array<{
    id: string
    cutOrderNumber: string
    cutDate: string
    status: string
    fabricUsed: string | number | null
    wastage: string | number | null
    actualPieces: number
    lotNo?: string | null
    cutterName?: string | null
    moLine?: { color: string; style: { code: string } } | null
    _count?: { bundles: number }
    fabricItem: ({ code: string; name: string; uom: { symbol: string } | null } & ShadeFields) | null
    panelItem: { code: string } | null
  }>
  totalCutQty?: number
}

interface PlanRow {
  key: string
  /** Item and department: what the "ours / customer's" switch is keyed by. */
  baseKey: string
  defaultOwnership: 'OWNED' | 'CUSTOMER_OWNED'
  issued: number
  /**
   * places: how many after the point its quantities may carry (0: whole numbers only).
   * designNo / color: a fabric's design and colour, a thread's colour — same-name materials told apart.
   */
  item: { id: string; code: string; name: string; type: string; uom: string | null; places?: number } & ShadeFields
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  department: { id: string; name: string } | null
  /** The style this need belongs to; null only for an approved extra no particular style's BOM asked for. */
  styleId: string | null
  styleCode: string | null
  styleName: string | null
  required: number
  inStock: number
  /** Of inStock's own total, how much another order has already asked for (pending, not yet approved). */
  claimedElsewhere: number
  requested: number
  toRequest: number
  short: number
  stores: Array<{ id: string; name: string; qty: number }>
  defaultStoreId: string | null
  /** The process the material is most likely for, to start the plan filled in. */
  defaultProcessId: string | null
  /** The process chosen for it on this order (26 Dec 2026), and the BOM line's own department. */
  processId?: string | null
  bomDepartment?: { id: string; name: string } | null
  /** The requisitions it was asked on; open = still something to issue. */
  mrs?: Array<{ id: string; mrNumber: string; open: boolean }>
  /** Not needed on this order (29 Dec 2026): why, who and when. It asks for nothing more. */
  notNeeded?: { reason: string; by: string | null; at: string } | null
  /** Of what is asked, still waiting for approval; and what was refused (not counted as asked). */
  waitingApproval?: number
  refused?: number
  /**
   * For a process done outside, or the complete outsource (job work Part 3): it goes to the job worker on the
   * order's Job Work Out challan, never on a requisition.
   */
  outside?: { key: string; process: string; jobWorker: { id: string; name: string } | null; sent?: number } | null
}

interface MaterialPlan {
  mo: {
    so: { id: string; soNumber: string; customerId: string; isJobWork: boolean; customer: { name: string } } | null
    isJobWork?: boolean
    /** Whose material: the sales order's when it has one, else the MO's own. */
    materialSource?: 'CUSTOMER' | 'OURS' | 'MIXED' | null
    /** Whose material a line may be: the order's customer, or a direct job-work MO's. */
    owner?: { id: string; name: string } | null
  }
  rows: PlanRow[]
  /** Something has gone out on the order's Job Work Out: its materials count as gone, for Set up stages. */
  jobWorkOutSent?: boolean
  missing: Array<{ style: string; color: string; pieces: number }>
  warehouses: Array<{ id: string; name: string }>
  departments: Array<{ id: string; name: string }>
  /** The processes of this order's route, in floor order; the department that asks is each one's own. */
  processes: Array<{ id: string; name: string; kind: string; department: { id: string; name: string } }>
}

type Ask = Record<string, { on: boolean; qty: string; processId: string; warehouseId: string }>

/**
 * An order's sizes as GET /production/orders/:id/sizes gives them: each line's
 * plan, what size changes at stitching moved (+ into a size, − out of it), the
 * revised count the floor is making, and what Finished Goods In has packed;
 * with every size change, newest first. The sales order keeps the buyer's
 * sizes: the delivery challan decides how many of each to send.
 */
interface OrderSizes {
  lines: Array<{
    moLineId: string
    style: string
    color: string
    totalQty: number
    sizes: Array<{ sizeId: string; code: string; planned: number; changed: number; revised: number; packed: number; toPack: number }>
  }>
  history: SizeChangeEntry[]
}

const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const pcs = (n: number) => n.toLocaleString('en-IN')

/**
 * One manufacturing order: what is being made, the materials it needs, the
 * requisitions raised for them, and what has been packed.
 *
 * The material plan multiplies each line's pieces, size by size, by its
 * approved BOM — wastage already in — and sets every material against what
 * the stores hold and what this order has already asked for. "Raise
 * requisitions" sends what is still to ask for to the store, one requisition
 * per department, where it is approved, issued from stock or passed to
 * Purchase in the ordinary way.
 */
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

export function ManufacturingOrderDetailDialog({
  moId,
  onClose,
  onEdit,
  onChanged,
  notice = null,
  openOn = null,
}: {
  moId: string | null
  onClose: () => void
  onEdit: (id: string) => void
  onChanged: (message: string) => void
  /** A save just made in the order's form: confirmed at the top as the window opens. */
  notice?: string | null
  /** The tab to open on, e.g. Job work from a sales order's Job Work Out; else the step the order has reached. */
  openOn?: MoTab | null
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const [mo, setMo] = useState<MoDetail | null>(null)
  // An item's process being changed on this order (26 Dec 2026): the window that says what moves.
  const [processChange, setProcessChange] = useState<{ itemId: string; bomDepartmentId: string; operationId: string } | null>(null)
  /** A material being marked not needed on this order (29 Dec 2026, the owner). */
  const [notNeeded, setNotNeeded] = useState<PlanRow | null>(null)
  /** Material that goes to a job worker on this order (Part 3): which outside part the window opens on. */
  const [sendOut, setSendOut] = useState<string | null>(null)
  // Work allowed ahead of its material (26 Dec 2026): the header says "Material pending"; read again as the order is.
  const material = useMaterial(mo?.steps?.length ? mo.id : null, mo)
  const [plan, setPlan] = useState<MaterialPlan | null>(null)
  /** A complete outsource's work out and back, for the steps. */
  const [jw, setJw] = useState<JobWorkFacts | null>(null)
  const [ask, setAsk] = useState<Ask>({})
  const [requiredDate, setRequiredDate] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingPlan, setLoadingPlan] = useState(false)
  const [busy, setBusy] = useState<'release' | 'raise' | 'close' | 'short' | 'unlink' | null>(null)
  const [closing, setClosing] = useState(false)
  /** The reason the Close box starts with: its sales order's, when that is what ended it. */
  const [closeWith, setCloseWith] = useState('')
  const [completingShort, setCompletingShort] = useState(false)
  const [cancellingCut, setCancellingCut] = useState<{ id: string; cutOrderNumber: string } | null>(null)
  /** Its sizes, planned → changed at stitching → packed, for an order with stages; null until read or without stages. */
  const [sizes, setSizes] = useState<OrderSizes | null>(null)
  const [settingRoute, setSettingRoute] = useState(false)
  /** The Materials tab's own two views: what's needed, or how each requisition for it stands. */
  const [materialsView, setMaterialsView] = useState<'required' | 'requisitions' | 'colour'>('required')
  /** Which of "Materials from the BOM"'s per-style groups are folded away; open by default. */
  const [closedMaterialGroups, setClosedMaterialGroups] = useState<Set<string>>(new Set())
  /** The Order tab's own two views: the plan, or its whole history from quotation onward. */
  const [orderView, setOrderView] = useState<'plan' | 'history'>('plan')
  /** A line's BOM, asked open from "What is being made": view, change or approve, without leaving this order. */
  const [bomAsk, setBomAsk] = useState<OrderBomAsk | null>(null)
  /** The line, if any, taking the style's current BOM in place of one just gone obsolete. */
  const [switchingBomLine, setSwitchingBomLine] = useState<string | null>(null)
  /** The step tab picked by hand, for this order; until then it opens on the step the order has reached. */
  const [tabPick, setTabPick] = useState<{ moId: string; tab: MoTab } | null>(null)
  const [flow, setFlow] = useState<Flow | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  /** Why Edit did nothing, once it was pressed on an order that can no longer be changed. */
  const [editNote, setEditNote] = useState<string | null>(null)
  /** The details window, open: Edit on an order whose plan is fixed but whose cutting is not complete. */
  const [editingDetails, setEditingDetails] = useState(false)

  /** The floor picture, for an order with a route. */
  const loadFlow = useCallback(async (id: string) => {
    try {
      setFlow((await api.get<{ data: Flow }>(`/production/orders/${id}/flow`)).data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the production route.')
    }
  }, [])

  const load = useCallback(
    async (id: string) => {
      setLoading(true)
      try {
        const data = (await api.get<{ data: MoDetail }>(`/production/orders/${id}`)).data
        setMo(data)
        setEditNote(null)
        // Made by a job worker: the steps follow its work out and back (the Job work tab's figures), read quietly.
        if (data.makeMode === 'COMPLETE_OUTSOURCE') {
          void api
            .get<{ data: { rows: Array<{ orders: Array<{ status: string }>; challans: unknown[]; jobWorker: { name: string } | null }>; garments: { planned: number; received: number; atQc: number; due: number } | null } }>(
              `/production/orders/${id}/job-work`,
              { fresh: true },
            )
            .then(({ data: w }) =>
              setJw({
                requested: w.rows.some((r) => r.orders.length > 0),
                approved: w.rows.some((r) => r.orders.some((o) => o.status !== 'DRAFT' && o.status !== 'CANCELLED')),
                sent: w.rows.some((r) => r.challans.length > 0),
                jobWorker: w.rows.find((r) => r.jobWorker)?.jobWorker?.name ?? null,
                planned: w.garments?.planned ?? data.totalPlannedQty,
                received: w.garments?.received ?? 0,
                atQc: w.garments?.atQc ?? 0,
                due: w.garments?.due ?? data.totalPlannedQty,
              }),
            )
            .catch(() => setJw(null))
        } else setJw(null)
        if (data.steps?.length) {
          // Its sizes alongside, quietly: a failure leaves the Sizes section out, never the window.
          void api
            .get<{ data: OrderSizes }>(`/production/orders/${id}/sizes`)
            .then((res) => setSizes(res.data))
            .catch(() => setSizes(null))
          await loadFlow(id)
        } else {
          setFlow(null)
          setSizes(null)
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not open that manufacturing order.')
      } finally {
        setLoading(false)
      }
    },
    [loadFlow],
  )

  // A row being turned to the other owner ("this fabric is ours after all"): saved on the order.
  const [flipping, setFlipping] = useState<string | null>(null)
  // The materials table, to find its Ask now boxes by row, and the button after them, for Enter.
  const tableRef = useRef<HTMLTableElement>(null)
  const raiseRef = useRef<HTMLButtonElement>(null)

  const loadPlan = useCallback(async (id: string, flipped: Set<string> = new Set()) => {
    setLoadingPlan(true)
    try {
      const qs = flipped.size ? `?swap=${encodeURIComponent([...flipped].join(','))}` : ''
      const res = await api.get<{ data: MaterialPlan }>(`/production/orders/${id}/materials${qs}`)
      setPlan(res.data)
      setAsk(
        Object.fromEntries(
          res.data.rows.map((r) => [
            r.key,
            { on: r.toRequest > 0 && !r.outside, qty: r.toRequest > 0 && !r.outside ? String(r.toRequest) : '', processId: r.defaultProcessId ?? '', warehouseId: r.defaultStoreId ?? '' },
          ])
        )
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not work out the materials.')
    } finally {
      setLoadingPlan(false)
    }
  }, [])

  useEffect(() => {
    if (!moId) return
    setError(null)
    // Opened straight after a save in the form: that save is confirmed here, where the person now is.
    setMessage(notice)
    setOrderView('plan')
    setMo(null)
    setFlow(null)
    setSizes(null)
    setPlan(null)
    setRequiredDate('')
    void load(moId)
    void loadPlan(moId)
  }, [moId, load, loadPlan])

  /**
   * Turns a plan row to the other owner (31 Dec 2026, the owner: "specify which materials are supplied by the
   * customer and which are supplied by us"), saved on the order so every screen and requisition reads the same.
   */
  const flip = async (r: PlanRow) => {
    if (!moId || flipping) return
    setFlipping(r.key)
    setError(null)
    try {
      const res = await api.put<{ message?: string }>(`/production/orders/${moId}/material-owner`, { key: r.baseKey, theirs: r.ownership !== 'CUSTOMER_OWNED' })
      if (res.message) setMessage(res.message)
      await loadPlan(moId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change whose material this is.')
    } finally {
      setFlipping(null)
    }
  }

  // Escape closes this window only — not the ones behind it.
  useEscape(() => {
    if (!busy && !closing) onClose()
  }, Boolean(moId))
  useEffect(() => {
    if (!moId) return
    return lockBodyScroll()
  }, [moId])

  const refresh = async (msg: string) => {
    setMessage(msg)
    setError(null)
    onChanged(msg)
    if (moId) {
      await load(moId)
      await loadPlan(moId)
    }
  }

  // A direct order taken over by a sales order, or given back to stock.
  const [linking, setLinking] = useState(false)
  // No open order fits it yet: a new one, filled in with what it makes.
  const [creatingSoForMo, setCreatingSoForMo] = useState(false)
  const unlinkIt = async () => {
    if (!mo?.so) return
    if (!window.confirm(`Give ${mo.moNumber} back to ${directFor(mo)}? It is no longer made for ${mo.so.soNumber}.`)) return
    setBusy('unlink')
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/unlink`, {})
      await refresh(res.message ?? `${mo.moNumber} is made for stock again.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not give it back.')
    } finally {
      setBusy(null)
    }
  }

  /** A line stuck on a BOM version just made obsolete takes the style's current approved one instead. */
  const useCurrentBom = async (lineId: string, bomId: string) => {
    if (!mo) return
    setSwitchingBomLine(lineId)
    setError(null)
    try {
      const res = await api.patch<{ message?: string }>(`/production/orders/${mo.id}/lines/${lineId}/bom`, { bomId })
      await refresh(res.message ?? 'That colour now uses the current BOM.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not switch it to the current BOM.')
    } finally {
      setSwitchingBomLine(null)
    }
  }

  const releaseIt = async () => {
    if (!mo) return
    setBusy('release')
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/release`, {})
      await refresh(res.message ?? `${mo.moNumber} released.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not release it.')
    } finally {
      setBusy(null)
    }
  }

  const closeIt = async (reason: string) => {
    if (!mo) return
    setBusy('close')
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/close`, { reason })
      setClosing(false)
      await refresh(res.message ?? `${mo.moNumber} closed.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not close it.')
      setClosing(false)
    } finally {
      setBusy(null)
    }
  }

  /** Cancelled: put back (the window stays), or deleted (it closes: the order is gone or in the bin). */
  const cancelled = useMoCancelled(
    (msg, what) => {
      if (what === 'undo') return void refresh(msg)
      onChanged(msg)
      onClose()
    },
    (msg) => setError(msg),
  )

  /** Finished with fewer pieces than planned: completed, not called off. */
  const completeShort = async (reason: string) => {
    if (!mo) return
    setBusy('short')
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/complete-short`, { reason })
      setCompletingShort(false)
      await refresh(res.message ?? `${mo.moNumber} completed.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not complete it.')
      setCompletingShort(false)
    } finally {
      setBusy(null)
    }
  }

  const planRows = plan?.rows ?? []
  const firstTicked = planRows.find((r) => ask[r.key]?.on)
  const chosen = useMemo(
    () =>
      (plan?.rows ?? [])
        .map((r) => ({ r, a: ask[r.key] }))
        .filter((x) => x.a?.on && (Number(x.a.qty) || 0) > 0),
    [plan, ask]
  )
  const live = !!mo && LIVE_MO.includes(mo.status)
  const mayRaise = can('production', 'create')
  // A production manager or a requisition approver decides that a material is not needed on the order.
  const mayDrop = can('production', 'approve') || can('inventory', 'approve')
  const neededAgain = async (r: PlanRow) => {
    if (!mo) return
    try {
      const res = await api.delete<{ message?: string }>(
        `/production/orders/${mo.id}/materials/not-needed?itemId=${encodeURIComponent(r.item.id)}&bomDepartmentId=${encodeURIComponent(r.bomDepartment?.id ?? '')}`,
      )
      await refresh(res.message ?? `${r.item.name.trim()} is needed again.`)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not change it.')
    }
  }
  /** What is still asked for a row and not issued, in words, for the Not needed window. */
  const stillOf = (r: PlanRow) => {
    const left = Math.max(0, r.requested - r.issued)
    const open = (r.mrs ?? []).filter((m) => m.open).map((m) => m.mrNumber)
    return left > 1e-9 && open.length ? `${qty(left)} ${r.item.uom ?? ''} on ${open.join(', ')}` : null
  }
  /** 2.5 cartons asked for: what is wrong, said under its box and above Raise. */
  const askProblem = (r: { item: { places?: number } }, v: string | undefined) =>
    v && Number(v) > 0 ? qtyProblem(v, { decimalPlaces: r.item.places ?? null }) : null
  const raiseBlocker = !mo
    ? null
    : mo.status === 'DRAFT'
      ? 'Release it before asking the store for materials.'
      : !live
        ? null
        : chosen.length === 0
          ? planRows.length > 0 && planRows.every((r) => r.toRequest <= 0)
            ? planRows.some((r) => r.requested > 0)
              ? 'Everything this order needs has already been asked for: see Requisition status. More than planned is asked for in Inventory → Requisitions.'
              : 'Nothing more is needed from the store for this order: its pieces have used their materials already.'
            : firstTicked
              ? `Type how much to ask for under Ask now for ${firstTicked.item.code}.`
              : 'Tick the materials to ask for, or tick the box at the top for all of them.'
          : chosen.find((x) => !x.a.processId)
            ? `Say which process ${chosen.find((x) => !x.a.processId)!.r.item.code} is for.`
            : chosen.find((x) => !x.a.warehouseId)
              ? `Say which store to ask for ${chosen.find((x) => !x.a.warehouseId)!.r.item.code}.`
              : chosen.find((x) => askProblem(x.r, x.a.qty))
                ? `${chosen.find((x) => askProblem(x.r, x.a.qty))!.r.item.code}: ${askProblem(chosen.find((x) => askProblem(x.r, x.a.qty))!.r, chosen.find((x) => askProblem(x.r, x.a.qty))!.a.qty)}`
                : null

  const raise = async () => {
    if (!mo || raiseBlocker) return
    setBusy('raise')
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/requisitions`, {
        requiredDate: requiredDate || null,
        lines: chosen.map(({ r, a }) => ({
          itemId: r.item.id,
          processId: a.processId,
          warehouseId: a.warehouseId,
          qty: Number(a.qty),
          ownership: r.ownership,
          ownerCustomerId: r.ownerCustomerId,
          styleNo: r.styleCode,
        })),
      })
      await refresh(res.message ?? 'Requisitions raised.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not raise the requisitions.')
    } finally {
      setBusy(null)
    }
  }

  if (!moId || !mounted) return null
  const s = mo ? moStage(mo.stage, mo.status) : null
  const share = mo && mo.totalPlannedQty > 0 ? Math.min(100, Math.round((mo.totalPackedQty / mo.totalPlannedQty) * 100)) : 0
  // Every size any line is made in, in one run, in order — each colour's own card shows one chip a
  // size rather than writing its sizes out in words.
  const sizeRun: SizeOption[] | null = (() => {
    const m = new Map<string, SizeOption & { seq: number }>()
    for (const l of mo?.lines ?? []) for (const z of l.sizes) if (!m.has(z.size.id)) m.set(z.size.id, { id: z.size.id, code: z.size.code, label: z.size.code, seq: z.size.sequence })
    const list = [...m.values()].sort((a, b) => a.seq - b.seq)
    return list.length ? list : null
  })()
  // "What is being made" grouped by style, each with its own colours (16 Dec 2026, the owner: "when
  // there are many items and each item has colour variants" — an order with several styles should read
  // as that many groups, not one flat list of colours with no style of its own to sit under).
  const styleGroups = (() => {
    const m = new Map<string, { style: { id: string; code: string; name: string }; lines: MoDetail['lines']; total: number }>()
    for (const l of mo?.lines ?? []) {
      const g = m.get(l.style.id) ?? { style: l.style, lines: [], total: 0 }
      g.lines.push(l)
      g.total += l.totalQty
      m.set(l.style.id, g)
    }
    return [...m.values()]
  })()
  const setRow = (key: string, patch: Partial<Ask[string]>) => setAsk((a) => ({ ...a, [key]: { ...a[key], ...patch } }))
  /*
   * Ticking a row asks for what is still left to ask for (needed less what
   * is already asked), so nobody types the same figure twice; unticking
   * empties it. A row already asked for in full has nothing to tick: the
   * server takes no more than is left.
   */
  const tickPatch = (r: PlanRow, on: boolean, current?: Ask[string]): Partial<Ask[string]> =>
    on ? { on, qty: Number(current?.qty) > 0 ? current!.qty : String(r.toRequest) } : { on, qty: '' }
  const tick = (r: PlanRow, on: boolean) => setRow(r.key, tickPatch(r, on, ask[r.key]))
  // Tick all, of one style's rows at a time (each group's header checkbox) — raise one style's
  // materials now and leave another's for later, rather than always all or nothing.
  const tickAll = (rows: PlanRow[], on: boolean) => {
    const askable = rows.filter((r) => r.toRequest > 0 && !r.outside)
    setAsk((a) => ({ ...a, ...Object.fromEntries(askable.map((r) => [r.key, { ...a[r.key], ...tickPatch(r, on, a[r.key]) }])) }))
  }
  // "Materials from the BOM" grouped by style (17 Dec 2026, the owner: style-wise, not one flat list
  // only told apart by a caption on every row) — the same reasoning as "What's being made": several
  // styles on one order read as that many groups. An approved extra no style's BOM called for has
  // none to group under, so it keeps its own, last.
  const materialGroups = (() => {
    const m = new Map<string, { key: string; styleCode: string | null; styleName: string | null; rows: PlanRow[] }>()
    for (const r of planRows) {
      const key = r.styleId ?? '\0extra'
      const g = m.get(key) ?? { key, styleCode: r.styleCode, styleName: r.styleName, rows: [] }
      g.rows.push(r)
      m.set(key, g)
    }
    return [...m.values()].sort((a, b) => (a.key === '\0extra' ? 1 : b.key === '\0extra' ? -1 : 0))
  })()
  // Ask-now boxes keep one running order across every style's table, so Enter still steps from
  // the last row of one group straight into the first of the next.
  const rowIndex = new Map(planRows.map((r, i) => [r.key, i]))
  /**
   * Enter in an Ask now box goes down to the next one (past rows all asked
   * for, which have none), and from the last one to Raise requisitions.
   */
  const askEnter = (i: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const boxes = [...(tableRef.current?.querySelectorAll<HTMLInputElement>('[data-ask-row]') ?? [])]
    const next = boxes.find((b) => Number(b.dataset.askRow) > i)
    if (next) {
      next.focus()
      next.select()
    } else raiseRef.current?.focus()
  }

  /**
   * Cuttings recorded the old way, before the order had stages: not cancelled and without bundles,
   * as the server counts them when it refuses to load stages (CUT_WITHOUT_ROUTE).
   */
  const moOpen = !!mo && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED'
  const cutWithoutStages = mo && moOpen && !mo.steps?.length ? (mo.cuttingOrders ?? []).filter((c) => c.status !== 'CANCELLED' && !c._count?.bundles).map((c) => c.cutOrderNumber) : []
  /** Requisitions still asking the store: not rejected, and not closed with nothing issued. */
  const raised = !!mo?.materialRequisitions.some((m) => m.status !== 'REJECTED' && (!m.closedAt || !!m.issuedAt))
  const facts: MoFlowFacts | null = mo
    ? {
        hasSalesOrder: !!mo.so,
        status: mo.status,
        requisitionsRaised: raised,
        materialsIssued: mo.materialRequisitions.some((m) => !!m.issuedAt) || !!plan?.rows.some((r) => r.issued > 0) || !!plan?.jobWorkOutSent,
        materialItems: plan?.rows.filter((r) => r.required > 0).length ?? 0,
        materialItemsIssued: plan?.rows.filter((r) => r.required > 0 && r.issued >= r.required - 0.0005).length ?? 0,
        stagesSetUp: !!mo.steps?.length,
        cutStarted: !!mo.cuttingOrders?.length || (mo.totalCutQty ?? 0) > 0,
        cutWithoutStages: cutWithoutStages,
        planned: mo.totalPlannedQty,
        packed: mo.totalPackedQty,
        orderClosed: mo.stage === 'ORDER_CLOSED',
        moNumber: mo.moNumber,
        jobWork: (!!mo.makeMode && mo.makeMode !== 'IN_HOUSE') || !!mo.steps?.some((x) => x.execution === 'OUTSOURCED') || (mo.jobWorkOrderCount ?? 0) > 0,
        completeOutsource: mo.makeMode === 'COMPLETE_OUTSOURCE',
        jw,
      }
    : null
  const picked = mo && tabPick?.moId === mo.id ? tabPick.tab : (openOn ?? null)
  // Job work asked for, on an order with nothing going out, opens where the order has reached.
  const tab: MoTab = picked && (picked !== 'jobwork' || facts?.jobWork) ? picked : facts ? currentMoTab(facts) : 'order'
  /** Its sales order is over (short-closed, cancelled or completed) while this order is still open: when, and why. */
  const soOver =
    mo?.so && (mo.so.status === 'COMPLETED' || mo.so.status === 'CANCELLED') && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED'
      ? mo.so.status === 'CANCELLED'
        ? { word: 'cancelled', when: mo.so.cancelledAt ?? null, why: mo.so.cancelReason ?? null }
        : mo.so.shortClosedAt
          ? { word: 'short-closed', when: mo.so.shortClosedAt, why: mo.so.shortCloseReason ?? null }
          : { word: 'completed', when: null, why: null }
      : null
  const pickTab = (t: MoTab) => mo && setTabPick({ moId: mo.id, tab: t })

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="mo-detail-title">
        <div className="border-border flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <Factory size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="mo-detail-title" className="text-foreground font-mono text-xl font-semibold tracking-tight">
                  {mo?.moNumber ?? 'Manufacturing order'}
                </h2>
                {mo?.openingRef && <span className="text-muted-foreground font-mono text-sm">old ref {mo.openingRef}</span>}
                {s && (
                  <span className={s.cls} title={s.hint}>
                    {s.label}
                  </span>
                )}
                {mo?.steps?.length && mo.status !== 'DRAFT' && mo.status !== 'CLOSED' && mo.progress && FLOOR_NOTE.has(mo.progress) ? (
                  <span className={(PROGRESS[mo.progress ?? 'NOT_STARTED'] ?? PROGRESS.NOT_STARTED).cls}>{(PROGRESS[mo.progress ?? 'NOT_STARTED'] ?? PROGRESS.NOT_STARTED).label}</span>
                ) : null}
                {mo?.heldAt && <span className="badge-warning">On hold</span>}
                {(material?.pendingOpen ?? 0) > 0 && (
                  <span className="badge-warning" title="Work allowed ahead of its material: clears once the store issues it" data-mo-material-pending>
                    Material pending
                  </span>
                )}
                {(mo?.isJobWork || mo?.so?.isJobWork) && (
                  <span
                    className="badge-purple"
                    data-mo-source={plan?.mo.materialSource ?? mo?.materialSource ?? 'CUSTOMER'}
                    title={(plan?.mo.materialSource ?? mo?.materialSource) === 'MIXED' ? 'The customer sends some materials, we give the rest' : "Made from the customer's own fabric and trims"}
                  >
                    {(plan?.mo.materialSource ?? mo?.materialSource) === 'MIXED' ? 'Mixed material' : 'Customer\u2019s material'}
                  </span>
                )}
              </div>
              {mo && (
                <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                  {mo.so
                    ? `${mo.so.soNumber} · ${mo.so.customer.name}${mo.purpose && mo.purpose !== 'ORDER' ? ` · raised direct, for ${directFor(mo)}` : ''}`
                    : `Direct — for ${directFor(mo)}, no sales order`}{' '}
                  · {mo.brand.name}
                  {mo.outsideBrand ? ` · for ${mo.outsideBrand.name}` : ''}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {mo && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED' && can('production', 'edit') && (() => {
              /*
               * Edit opens the plan (pieces, sizes, dates, routing) until the
               * store issues material; after that, the details (dates, note, job
               * card details, lays with cutting contractors) until cutting is
               * complete. Only once both are closed does it show a lock — and it
               * stays pressable, saying what is in the way, rather than a button
               * that silently does nothing.
               */
              const detailsOnly = !!mo.editBlock && !mo.detailsBlock
              const locked = !!mo.editBlock && !!mo.detailsBlock
              return (
                <button
                  className="btn-secondary"
                  onClick={() => (locked ? setEditNote(mo.detailsBlock ?? mo.editBlock ?? null) : detailsOnly ? setEditingDetails(true) : onEdit(mo.id))}
                  disabled={busy !== null}
                  aria-disabled={locked}
                  title={
                    locked
                      ? `Cannot be edited: ${mo.detailsBlock}`
                      : detailsOnly
                        ? 'Change the details: dates, note, lot no., metres, ratio, and the lays with cutting contractors. Open until cutting is complete; pieces and routing are fixed.'
                        : 'Change the plan: pieces, sizes, dates, routing. Open until the store issues material to it.'
                  }
                >
                  {locked ? <Lock size={15} /> : <Pencil size={15} />} {mo.status === 'DRAFT' ? 'Edit draft' : detailsOnly ? 'Edit details' : 'Edit'}
                </button>
              )
            })()}
            {mo && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED' && can('production', 'edit') && (
              <button
                // A real button like its neighbours, in red (owner's review, 22 Dec 2026).
                className="btn-secondary border-destructive/40 text-destructive hover:bg-destructive/5"
                onClick={() => {
                  setCloseWith('')
                  setClosing(true)
                }}
                disabled={busy !== null}
                title="Call this manufacturing order off. Nothing is deleted: it stays in the list as Cancelled, with your reason."
              >
                <Ban size={15} /> Cancel MO
              </button>
            )}
            {mo && !mo.so && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED' && can('production', 'edit') && (
              <button className="btn-secondary" onClick={() => setLinking(true)} disabled={busy !== null} title="A sales order has come for these pieces: make this MO for it">
                <Link2 size={15} /> Link to a sales order
              </button>
            )}
            {mo?.so && mo.purpose && mo.purpose !== 'ORDER' && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED' && can('production', 'edit') && (
              <button className="btn-secondary" onClick={() => void unlinkIt()} disabled={busy !== null} title={`Raised for ${directFor(mo)}: no longer make it for ${mo.so.soNumber}`}>
                {busy === 'unlink' ? <Loader2 size={15} className="animate-spin" /> : <Undo2 size={15} />} Unlink from {mo.so.soNumber}
              </button>
            )}
            {mo?.status === 'DRAFT' && can('production', 'edit') && (
              <button className="btn-primary" onClick={() => void releaseIt()} disabled={busy !== null}>
                {busy === 'release' ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Release
              </button>
            )}
            {mo && mo.status !== 'DRAFT' && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED' && mo.totalPackedQty > 0 && mo.totalPackedQty < mo.totalPlannedQty && can('production', 'edit') && (
              <button className="btn-secondary" onClick={() => setCompletingShort(true)} disabled={busy !== null} title="Some pieces will not be made: finish with what is packed">
                <CheckCircle2 size={15} /> Complete with {mo.totalPackedQty.toLocaleString('en-IN')}
              </button>
            )}
            {mo && mo.status === 'CLOSED' && can('production', 'edit') && (
              <button className="btn-secondary" onClick={() => void cancelled.undo(mo)} disabled={busy !== null || cancelled.busy} title="Put it back as it was before it was cancelled">
                <Undo2 size={15} /> Undo cancel
              </button>
            )}
            {mo && mo.status === 'CLOSED' && can('production', 'delete') && (
              <button className="btn-ghost text-destructive" onClick={() => cancelled.askDelete(mo)} disabled={busy !== null || cancelled.busy} title="Delete it: to the recycle bin, or permanently">
                <Trash2 size={15} /> Delete
              </button>
            )}
            <span className="bg-border mx-1 hidden h-6 w-px sm:block" aria-hidden />
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close this window" title="Close this window" disabled={busy !== null}>
              <X size={18} />
            </button>
          </div>
        </div>

        {mo && facts && <MoFlowStrip facts={facts} tab={tab} onTab={pickTab} onSetUpStages={moOpen && can('production', 'edit') ? () => setSettingRoute(true) : undefined} />}
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {error && (
            <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
              <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
              <p className="text-destructive text-sm">{error}</p>
            </div>
          )}
          {message && (
            <div className="border-primary/40 bg-primary/5 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
              <p className="text-primary flex min-w-0 items-start gap-2 text-sm">
                <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                <span>{message}</span>
              </p>
              <button
                type="button"
                className="btn-secondary h-8 shrink-0 px-3 text-xs"
                onClick={() => {
                  pickTab('order')
                  setOrderView('history')
                }}
              >
                <History size={13} /> See history
              </button>
            </div>
          )}
          {mo?.heldAt && mo.status !== 'CLOSED' && mo.status !== 'COMPLETED' && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <Lock size={16} className="mt-0.5 shrink-0 text-amber-600" />
              <p className="text-foreground text-sm">
                <b>On hold</b>
                {mo.holdReason ? `: ${mo.holdReason}` : ''}. Nothing is issued, cut, moved or packed for it{' '}
                {mo.holdReason?.startsWith('Cancellation requested for')
                  ? 'until the cancellation is approved or withdrawn, on its sales order.'
                  : 'until it is resumed.'}
              </p>
            </div>
          )}
          {mo?.so && soOver && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <div className="flex min-w-0 items-start gap-3">
                <Ban size={16} className="mt-0.5 shrink-0 text-amber-600" />
                <p className="text-foreground text-sm">
                  <b>
                    {mo.so.soNumber} is {soOver.word}
                  </b>
                  {soOver.when ? ` on ${formatDate(soOver.when)}` : ''}
                  {soOver.why ? ` (${soOver.why})` : ''}, so nothing more is made for it.{' '}
                  {mo.stage === 'ORDER_CLOSED'
                    ? 'Nothing was issued, cut or packed on this order, so cancel it.'
                    : 'Finish what is already on the floor, or cancel this order.'}
                </p>
              </div>
              {can('production', 'edit') && (
                <button
                  type="button"
                  className="btn-secondary h-8 shrink-0 px-3 text-xs"
                  onClick={() => {
                    setCloseWith(`${mo.so!.soNumber} ${soOver.word}${soOver.why ? `: ${soOver.why}` : ''}`)
                    setClosing(true)
                  }}
                  disabled={busy !== null}
                >
                  <Ban size={13} /> Cancel this MO
                </button>
              )}
            </div>
          )}
          {editNote && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <Lock size={16} className="mt-0.5 shrink-0 text-amber-600" />
              <p className="text-foreground text-sm">
                <b>This order cannot be edited.</b> {editNote}
              </p>
            </div>
          )}
          {loading && !mo ? (
            <div className="skeleton h-72 w-full rounded-xl" />
          ) : mo ? (
            <>
              {mo.status === 'CLOSED' && (
                <div className="border-border bg-secondary/40 rounded-lg border p-3 text-sm">
                  Cancelled {mo.closedAt ? formatDate(mo.closedAt) : ''}
                  {mo.closedBy ? ` by ${mo.closedBy.name}` : ''}
                  {mo.closeReason ? ` — ${mo.closeReason}` : ''}
                </div>
              )}
              {tab === 'order' && (
                <div role="tabpanel" aria-label="Order" className="space-y-3">
                  <div className="border-border bg-secondary inline-flex rounded-lg border p-0.5" role="tablist" aria-label="Order view">
                    {(
                      [
                        ['plan', 'Order plan'],
                        ['history', 'Order history'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={orderView === key}
                        onClick={() => setOrderView(key)}
                        className={`rounded-md px-3 py-1.5 text-sm ${orderView === key ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {orderView === 'plan' && (
                  <>
                  <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
                    {[
                      ['Planned', `${pcs(mo.totalPlannedQty)} pcs`],
                      ['Cut', `${pcs(mo.totalCutQty ?? 0)} pcs${mo.steps?.length && mo.totalFinishedQty ? ` · ${pcs(mo.totalFinishedQty)} through` : ''}`],
                      ['Packed', `${pcs(mo.totalPackedQty)} pcs · ${share}%`],
                      ['Planned dates', `${mo.plannedStartDate ? formatDate(mo.plannedStartDate) : '—'} → ${mo.plannedEndDate ? formatDate(mo.plannedEndDate) : '—'}`],
                      ['Order delivery', mo.so?.deliveryDate ? formatDate(mo.so.deliveryDate) : '—'],
                    ].map(([label, value]) => (
                      <div key={label} className="glass-card p-3">
                        <p className="text-muted-foreground text-[11px]">{label}</p>
                        <p className="text-foreground mt-0.5 text-sm font-semibold tabular-nums">{value}</p>
                        {label === 'Packed' && (
                          <div className="bg-secondary mt-1.5 h-1.5 rounded-full" aria-hidden>
                            <div className="bg-primary h-1.5 rounded-full" style={{ width: `${share}%` }} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  {mo.notes && <p className="text-muted-foreground text-sm">Notes: {mo.notes}</p>}

                  <Section icon={Layers} title="What's being made">
                    <div className="space-y-4">
                      {styleGroups.map((g) => (
                        <div key={g.style.id} className="space-y-2">
                          {styleGroups.length > 1 && (
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-primary font-mono text-sm font-semibold">{g.style.code}</span>
                              <span className="text-foreground text-sm">{g.style.name}</span>
                              <span className="text-muted-foreground ml-auto text-xs">
                                {g.lines.length} {g.lines.length === 1 ? 'colour' : 'colours'} · {pcs(g.total)} pcs
                              </span>
                            </div>
                          )}
                          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                            {g.lines.map((l) => {
                              const sizeQty = new Map(l.sizes.map((z) => [z.size.id, z.qty]))
                              return (
                                <div key={l.id} className="glass-card space-y-3 p-3">
                                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                                    <div className="min-w-0">
                                      <p className="flex items-center gap-1.5 text-sm font-semibold">
                                        <Dot name={l.color || ''} />
                                        {l.color || l.style.code}
                                      </p>
                                      <p className="text-muted-foreground mt-0.5 text-xs">
                                        <span className="text-primary font-mono">{l.style.code}</span>
                                        {l.item && <span> · {l.item.code}</span>}
                                      </p>
                                    </div>
                                    <div className="text-right">
                                      <p className="text-foreground text-lg font-semibold leading-none tabular-nums">{pcs(l.totalQty)}</p>
                                      <p className="text-muted-foreground mt-1 text-[11px]">pcs</p>
                                    </div>
                                  </div>
                                  {sizeRun && (
                                    <div className="flex flex-wrap gap-1.5">
                                      {sizeRun
                                        .filter((s) => sizeQty.has(s.id))
                                        .map((s) => (
                                          <div key={s.id} className="border-border bg-secondary/50 min-w-[3.5rem] rounded-lg border px-2.5 py-1.5 text-center">
                                            <p className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wide">{s.code}</p>
                                            <p className="text-foreground text-sm font-semibold tabular-nums">{pcs(sizeQty.get(s.id)!)}</p>
                                          </div>
                                        ))}
                                    </div>
                                  )}
                                  <div className="border-border flex flex-wrap items-center gap-x-2 border-t pt-2 text-xs">
                                    <BomLinks bom={l.bom} draft={l.draft} styleId={l.style.id} colour={l.color} onAsk={setBomAsk} />
                                    {l.bom?.status === 'OBSOLETE' && l.current && l.current.id !== l.bom.id && !mo.editBlock && can('production', 'edit') && (
                                      <button
                                        type="button"
                                        className="text-primary font-medium hover:underline disabled:opacity-60"
                                        disabled={switchingBomLine === l.id}
                                        onClick={() => void useCurrentBom(l.id, l.current!.id)}
                                        title={`v${l.bom.version} was replaced by v${l.current.version}: take this colour onto it`}
                                      >
                                        {switchingBomLine === l.id ? <Loader2 size={12} className="inline animate-spin" /> : null} Use v{l.current.version} instead
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      ))}
                      {mo.lines.length > 1 && (
                        <p className="text-muted-foreground text-right text-xs">
                          {styleGroups.length > 1 && `${styleGroups.length} styles · `}
                          {mo.lines.length} colours · <span className="text-foreground font-semibold">{pcs(mo.lines.reduce((t, l) => t + l.totalQty, 0))} pcs</span> total
                        </p>
                      )}
                    </div>
                  </Section>

                  {!!mo.steps?.length && sizes && (sizes.history.length > 0 || sizes.lines.some((l) => l.sizes.some((z) => z.packed > 0))) && (
                    <OrderSizesSection sizes={sizes} />
                  )}
                  </>
                  )}
                  {orderView === 'history' && <MoJourney moId={mo.id} />}
                </div>
              )}
              {tab === 'materials' && (
                <div role="tabpanel" aria-label="Materials" className="space-y-3">
                  <div className="border-border bg-secondary inline-flex rounded-lg border p-0.5" role="tablist" aria-label="Materials view">
                    {(
                      [
                        ['required', 'Materials required'],
                        ['requisitions', 'Requisition status'],
                        // Each colour's materials at its BOM's quantities (21 Dec 2026).
                        ['colour', 'BOM by colour'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={materialsView === key}
                        onClick={() => setMaterialsView(key)}
                        className={`rounded-md px-3 py-1.5 text-sm ${materialsView === key ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        {label}
                        {key === 'requisitions' && mo.materialRequisitions.length > 0 && (
                          <span className="bg-primary/10 text-primary ml-1.5 rounded-full px-1.5 text-[11px] font-semibold tabular-nums">{mo.materialRequisitions.length}</span>
                        )}
                      </button>
                    ))}
                  </div>
                  {materialsView === 'required' && (
                  <>
                  <Section
                    id="mo-materials"
                    icon={ClipboardList}
                    title="Materials from the BOM"
                    actions={
                      plan && live && mayRaise && mo?.stage !== 'ORDER_CLOSED' ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="text-muted-foreground flex items-center gap-1.5 text-xs">
                            Needed by
                            <input type="date" className="form-input h-7 w-36 py-0 text-xs" value={requiredDate} onChange={(e) => setRequiredDate(e.target.value)} />
                          </label>
                          <button ref={raiseRef} type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => void raise()} disabled={busy !== null || !!raiseBlocker}>
                            {busy === 'raise' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} Raise requisitions
                          </button>
                        </div>
                      ) : undefined
                    }
                  >
                    {loadingPlan && !plan ? (
                      <div className="skeleton h-32 w-full rounded-lg" />
                    ) : !plan ? null : (
                      <>
                        {plan.missing.length > 0 && (
                          <p className="warn-text mb-2 flex items-start gap-1.5 text-xs">
                            <AlertCircle size={13} className="mt-px shrink-0" />
                            No approved BOM for {plan.missing.map((m) => `${m.style}${m.color ? ` ${m.color}` : ''} (${pcs(m.pieces)} pcs)`).join(', ')}: their materials are not worked out. Approve a BOM in
                            Masters → Bill of Materials.
                          </p>
                        )}
                        {plan.rows.length === 0 ? (
                          <p className="text-muted-foreground text-sm">Nothing to work out.</p>
                        ) : (
                          <div ref={tableRef} className="space-y-3">
                            {materialGroups.map((g) => {
                              const askable = g.rows.filter((r) => r.toRequest > 0)
                              const tickedCount = askable.filter((r) => ask[r.key]?.on).length
                              const shortCount = g.rows.filter((r) => r.short > 0).length
                              const closed = closedMaterialGroups.has(g.key)
                              return (
                                <div key={g.key}>
                                  {materialGroups.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setClosedMaterialGroups((s) => {
                                          const next = new Set(s)
                                          if (next.has(g.key)) next.delete(g.key)
                                          else next.add(g.key)
                                          return next
                                        })
                                      }
                                      className="hover:text-primary mb-1.5 flex w-full min-w-0 items-center gap-2 text-left"
                                      aria-expanded={!closed}
                                    >
                                      {closed ? (
                                        <ChevronDown size={14} className="text-muted-foreground shrink-0" />
                                      ) : (
                                        <ChevronUp size={14} className="text-muted-foreground shrink-0" />
                                      )}
                                      {g.styleCode ? (
                                        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                                          <span className="text-primary font-mono text-sm font-semibold">{g.styleCode}</span>
                                          <span className="text-foreground truncate text-sm font-medium">{g.styleName}</span>
                                        </span>
                                      ) : (
                                        <span className="text-foreground text-sm font-medium">Extra material</span>
                                      )}
                                      <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                                        {g.rows.length} {g.rows.length === 1 ? 'material' : 'materials'}
                                        {shortCount > 0 && <span className="warn-text font-medium"> · {shortCount} short</span>}
                                      </span>
                                    </button>
                                  )}
                                  {!closed && (
                                    <div className="border-border overflow-x-auto rounded-lg border">
                                      <table className="data-table w-full min-w-[1080px]">
                                        <thead>
                                          <tr className="bg-secondary">
                                            {live && mayRaise && (
                                              <th style={{ width: 32 }}>
                                                <input
                                                  type="checkbox"
                                                  className="accent-primary"
                                                  checked={askable.length > 0 && tickedCount === askable.length}
                                                  ref={(el) => {
                                                    if (el) el.indeterminate = tickedCount > 0 && tickedCount < askable.length
                                                  }}
                                                  disabled={askable.length === 0}
                                                  onChange={(e) => tickAll(g.rows, e.target.checked)}
                                                  aria-label={`Ask for all of ${g.styleCode ?? 'this'}'s materials`}
                                                  title={askable.length === 0 ? 'All asked for already' : tickedCount === askable.length ? 'Untick all' : 'Tick all'}
                                                />
                                              </th>
                                            )}
                                            <th>Material</th>
                                            <th>For process</th>
                                            <th style={{ textAlign: 'right' }}>Needed</th>
                                            <th style={{ textAlign: 'right' }}>In stock</th>
                                            <th style={{ textAlign: 'right' }} title="Already in requisitions raised for this order">
                                              Already asked
                                            </th>
                                            <th style={{ textAlign: 'right' }}>Issued</th>
                                            <th style={{ textAlign: 'right' }}>Short</th>
                                            {live && mayRaise && (
                                              <>
                                                <th style={{ textAlign: 'right' }}>Ask now</th>
                                                <th>From store</th>
                                              </>
                                            )}
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {g.rows.map((r) => {
                                            const a = ask[r.key]
                                            const i = rowIndex.get(r.key) ?? 0
                                            return (
                                              <tr key={r.key}>
                                                {live && mayRaise && (
                                                  <td>
                                                    <input
                                                      type="checkbox"
                                                      className="accent-primary"
                                                      checked={!!a?.on && !r.outside}
                                                      disabled={r.toRequest <= 0 || !!r.outside}
                                                      onChange={(e) => tick(r, e.target.checked)}
                                                      aria-label={`Ask for ${r.item.code}`}
                                                      title={r.outside ? `Goes to the job worker on the Job Work Out, not on a requisition` : r.toRequest <= 0 ? 'Already asked for in full' : undefined}
                                                    />
                                                  </td>
                                                )}
                                                <td>
                                                  <div className={`text-sm font-medium ${r.notNeeded ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                                                    <span className="font-mono text-xs">{r.item.code}</span> — {r.item.name}
                                                  </div>
                                                  {/* Which design and colour: two fabrics of one name can both be on the plan. */}
                                                  {itemShade(r.item) && <div className="text-muted-foreground text-[11px]">{itemShade(r.item)}</div>}
                                                  {/* Not needed on this order (29 Dec 2026, the owner): why, who, when; or the link to say so. */}
                                                  {r.notNeeded ? (
                                                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]" data-not-needed={r.item.code}>
                                                      <span className="badge badge-neutral">Not needed</span>
                                                      <span className="text-muted-foreground">
                                                        {r.notNeeded.reason}
                                                        {r.notNeeded.by ? ` — ${r.notNeeded.by}` : ''}, {formatDate(r.notNeeded.at)}
                                                      </span>
                                                      {live && mayDrop && (
                                                        <button
                                                          type="button"
                                                          className="border-border bg-card text-foreground hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium no-underline transition-colors"
                                                          onClick={() => void neededAgain(r)}
                                                          title="The order asks for it again; raise its requisition from this table"
                                                          data-needed-again={r.item.code}
                                                        >
                                                          <Undo2 size={12} className="shrink-0" /> Needed again
                                                        </button>
                                                      )}
                                                    </div>
                                                  ) : (
                                                    live &&
                                                    mayDrop && (
                                                      <button
                                                        type="button"
                                                        className="text-muted-foreground hover:text-primary mt-0.5 text-[11px] hover:underline"
                                                        onClick={() => setNotNeeded(r)}
                                                        title="This order can be made without it"
                                                        data-not-needed-open={r.item.code}
                                                      >
                                                        Not needed on this order?
                                                      </button>
                                                    )
                                                  )}
                                                  {((live && mayRaise && plan.mo.owner) || r.ownership === 'CUSTOMER_OWNED') && (
                                                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                                      {live && mayRaise && plan.mo.owner ? (
                                                        // Whose cloth this is: the plan's guess, switchable.
                                                        <button
                                                          type="button"
                                                          className={`${r.ownership === 'CUSTOMER_OWNED' ? 'badge-purple' : 'badge-neutral'} cursor-pointer hover:opacity-80`}
                                                          onClick={() => void flip(r)}
                                                          disabled={loadingPlan || !!flipping}
                                                          data-flip-owner={r.item.code}
                                                          title={`Switch to ${r.ownership === 'CUSTOMER_OWNED' ? 'our own stock' : `${plan.mo.owner.name}'s stock`}`}
                                                        >
                                                          {r.ownership === 'CUSTOMER_OWNED' ? `${plan.mo.owner.name}'s` : 'Ours'} ⇄
                                                        </button>
                                                      ) : (
                                                        r.ownership === 'CUSTOMER_OWNED' && <span className="badge-purple">Customer&apos;s</span>
                                                      )}
                                                    </div>
                                                  )}
                                                </td>
                                                <td className="text-xs">
                                                  {live && mayRaise ? (
                                                    <SmartSelect
                                                      className="form-input h-8 w-36 py-0 text-xs"
                                                      value={a?.processId ?? ''}
                                                      // Kept on the order (26 Dec 2026): a change opens the window that says what moves with it.
                                                      onChange={(e) => e.target.value && e.target.value !== (a?.processId ?? '') && setProcessChange({ itemId: r.item.id, bomDepartmentId: r.bomDepartment?.id ?? r.department?.id ?? '', operationId: e.target.value })}
                                                      aria-label={`Process for ${r.item.code}`}
                                                    >
                                                      <option value="">Process…</option>
                                                      {plan.processes.map((p) => (
                                                        <option key={p.id} value={p.id} data-sub={`Asked by ${p.department.name}`}>
                                                          {p.name}
                                                        </option>
                                                      ))}
                                                    </SmartSelect>
                                                  ) : (
                                                    r.department?.name ?? '—'
                                                  )}
                                                  {/* Its process not one of this order's stages: never checked at any stage. */}
                                                  {material?.noStage.some((x) => x.itemId === r.item.id) && (
                                                    <p className="warn-text mt-1 max-w-[16rem] text-[11px] leading-snug" data-no-stage>
                                                      {r.department?.name ?? 'Its process'} is not a stage on this order: this material won&apos;t be checked at any stage.
                                                    </p>
                                                  )}
                                                </td>
                                                <td className="text-right text-xs tabular-nums">
                                                  {qty(r.required)} {r.item.uom ?? ''}
                                                </td>
                                                <td className="text-right text-xs tabular-nums">
                                                  {qty(r.inStock)}
                                                  {r.claimedElsewhere > 0 && (
                                                    <span className="warn-text ml-1 text-[10px]" title={`${qty(r.claimedElsewhere)} ${r.item.uom ?? ''} of this is already asked for on another order, not yet approved — so it may not stay free`}>
                                                      ⚠
                                                    </span>
                                                  )}
                                                </td>
                                                <td className="text-right text-xs tabular-nums">
                                                  {r.requested > 0 ? qty(r.requested) : '—'}
                                                  {(r.waitingApproval ?? 0) > 0 && (
                                                    <div className="warn-text text-[10px]" title="Asked for, not approved yet">
                                                      {qty(r.waitingApproval!)} waiting approval
                                                    </div>
                                                  )}
                                                </td>
                                                <td className={`text-right text-xs tabular-nums ${r.issued > 0 && r.issued >= r.required - 1e-9 ? 'text-primary' : ''}`} title={r.required > 0 ? `${Math.round((r.issued / r.required) * 100)}% of what is needed` : undefined}>
                                                  {r.issued > 0 ? qty(r.issued) : '—'}
                                                </td>
                                                <td className={`text-right text-xs tabular-nums ${r.short > 0 ? 'warn-text font-medium' : 'text-muted-foreground'}`}>{r.short > 0 ? qty(r.short) : '—'}</td>
                                                {live && mayRaise && (
                                                  <>
                                                    <td className="w-32 text-right">
                                                      {r.outside ? (
                                                        // An outside process's material (Part 3): no requisition; it is asked for on the order's Job Work Out request.
                                                        <div className="flex flex-col items-end gap-1" data-goes-outside={r.item.code}>
                                                          <span className="badge badge-info whitespace-nowrap" title={r.outside.jobWorker ? `To ${r.outside.jobWorker.name}` : undefined}>
                                                            Job Work Out · {r.outside.process}
                                                          </span>
                                                          {(r.outside.sent ?? 0) > 0 && (
                                                            <span className="text-muted-foreground text-[10px] tabular-nums" data-sent-outside={r.item.code}>
                                                              {qty(r.outside.sent!)} sent
                                                            </span>
                                                          )}
                                                          {(can('production', 'create') || can('inventory', 'create')) && (
                                                            <button type="button" className="text-primary text-[11px] font-medium hover:underline" onClick={() => setSendOut(r.outside!.key)} data-send-outside={r.item.code}>
                                                              Request Job Work Out
                                                            </button>
                                                          )}
                                                        </div>
                                                      ) : r.toRequest > 0 ? (
                                                        <StepInput
                                                          data-ask-row={i}
                                                          decimals
                                                          className="form-input h-8 w-28 px-2 text-right text-xs tabular-nums"
                                                          value={a?.qty ?? ''}
                                                          placeholder="0"
                                                          max={r.toRequest}
                                                          title={`${qty(r.toRequest)} still to ask for`}
                                                          onValueChange={(v) => setRow(r.key, { qty: v, on: Number(v) > 0 })}
                                                          onKeyDown={askEnter(i)}
                                                          aria-label={`Ask for ${r.item.code}, quantity`}
                                                          aria-invalid={!!askProblem(r, a?.qty)}
                                                        />
                                                      ) : null}
                                                      {r.toRequest > 0 && !r.outside && <QtyProblem className="w-28 text-left" text={askProblem(r, a?.qty)} />}
                                                      {r.toRequest > 0 && !r.outside && (r.refused ?? 0) > 0 && (
                                                        <p className="mt-0.5 w-28 text-left text-[10px] font-medium text-red-500" data-refused-note>
                                                          {qty(r.refused!)} refused earlier — ask again
                                                        </p>
                                                      )}
                                                      {r.toRequest > 0 || r.outside ? null : r.notNeeded ? (
                                                        <span className="text-muted-foreground text-xs">Not needed</span>
                                                      ) : (
                                                        // All asked: where the store stands with it (26 Dec 2026) — green only when all of it is issued.
                                                        <IssueStatus r={r} />
                                                      )}
                                                    </td>
                                                    <td>
                                                      {/* An outside process's material: the store is picked as it is sent, in the Job Work Out window. */}
                                                      {r.outside ? (
                                                        <span className="text-muted-foreground text-xs">Picked when sent</span>
                                                      ) : (
                                                        <SmartSelect className="form-input h-8 w-44 py-0 text-xs" value={a?.warehouseId ?? ''} onChange={(e) => setRow(r.key, { warehouseId: e.target.value })}>
                                                          <option value="">Store…</option>
                                                          {plan.warehouses.map((w) => {
                                                            const held = r.stores.find((x) => x.id === w.id)
                                                            return (
                                                              <option key={w.id} value={w.id} data-sub={held ? `${qty(held.qty)} in stock` : 'none in stock'}>
                                                                {w.name}
                                                              </option>
                                                            )
                                                          })}
                                                        </SmartSelect>
                                                      )}
                                                    </td>
                                                  </>
                                                )}
                                              </tr>
                                            )
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        )}
                        <div className="text-muted-foreground mt-2 space-y-1 text-xs">
                          <p className="flex items-start gap-1.5">
                            <Info size={13} className="mt-px shrink-0" />
                            Needed = pieces × what one piece takes on the BOM, wastage included.
                          </p>
                          {plan.mo.owner && (
                            <p>
                              {plan.mo.owner.name}&apos;s own material is drawn from their stock, not ours. Click &quot;Ours&quot; / &quot;{plan.mo.owner.name}&apos;s&quot; on a row to switch it.
                            </p>
                          )}
                          <p>Process says who asks the store for it. It starts filled in on its own; change it only if this material should go through a different one.</p>
                          <p>Raise requisitions sends one per process. The store issues what it has in stock; anything short of that goes to Purchase.</p>
                        </div>
                        {live && mayRaise && raiseBlocker && <p className="warn-text mt-1 text-xs">{raiseBlocker}</p>}
                        {mo.status === 'DRAFT' && <p className="text-muted-foreground mt-1 text-xs">Release it to ask the store for these.</p>}
                      </>
                    )}
                  </Section>

                  <MoExtraMaterial
                    moId={mo.id}
                    moNumber={mo.moNumber}
                    live={live}
                    materials={[...new Map((plan?.rows ?? []).map((r) => [r.item.id, { id: r.item.id, code: r.item.code, name: r.item.name, unit: r.item.uom, shade: itemShade(r.item) }])).values()]}
                    onChanged={() => void loadPlan(mo.id)}
                  />
                  </>
                  )}
                  {materialsView === 'requisitions' && <MoRequisitionStatus moNumber={mo.moNumber} requisitions={mo.materialRequisitions} />}
                  {materialsView === 'colour' && <MoStandardUse moId={mo.id} />}
                </div>
              )}
              {tab === 'stages' && (
                <div role="tabpanel" aria-label="Stages and production" className="space-y-3">
                  <MoProductionPanel
                    mo={{ id: mo.id, moNumber: mo.moNumber, status: mo.status, heldAt: mo.heldAt, progress: mo.progress, steps: mo.steps ?? [] }}
                    flow={flow}
                    materialsIssued={mo.materialRequisitions.some((m) => !!m.issuedAt) || !!plan?.rows.some((r) => r.issued > 0) || !!plan?.jobWorkOutSent}
                    requisitionsRaised={raised}
                    cutWithoutStages={cutWithoutStages}
                    packed={mo.totalPackedQty}
                    due={mo.plannedEndDate}
                    onLoadStages={() => setSettingRoute(true)}
                    onChanged={(msg) => void refresh(msg)}
                  />
                  {/*
                   * Cuttings recorded the old way, before the order had stages: listed, and each can still be
                   * cancelled, which is how such an order can take stages. No more are recorded here (6 Nov
                   * 2026): every order is cut on its cutting sheet once its stages are set up.
                   */}
                  {!mo.steps?.length && !!mo.cuttingOrders?.length && (
                    <Section icon={Scissors} title="Cutting">
                      <div className="divide-border divide-y text-sm">
                        {mo.cuttingOrders.map((c) => (
                          <div key={c.id} className={`flex flex-wrap items-center justify-between gap-3 py-1.5 ${c.status === 'CANCELLED' ? 'opacity-60' : ''}`}>
                            <span className="min-w-0">
                              <span className="font-mono text-xs">{c.cutOrderNumber}</span> <span className="text-muted-foreground text-xs">{formatDate(c.cutDate)}</span>
                              {c.fabricItem && (
                                <span className="text-muted-foreground block text-[11px]">
                                  {fabricName(c.fabricItem)}: {Number(c.fabricUsed ?? 0)} used, {Number(c.wastage ?? 0)} waste {c.fabricItem.uom?.symbol ?? ''}
                                  {c.panelItem ? ` · panels into stock as ${c.panelItem.code}` : ''}
                                </span>
                              )}
                            </span>
                            <span className="flex items-center gap-2 text-xs tabular-nums">
                              {c.status === 'CANCELLED' ? 'Cancelled' : `${pcs(c.actualPieces)} pcs`}
                              {c.status !== 'CANCELLED' && can('production', 'edit') && (
                                <button type="button" className="btn-ghost text-muted-foreground hover:text-destructive p-1" onClick={() => setCancellingCut(c)} aria-label={`Cancel ${c.cutOrderNumber}`}>
                                  <Ban size={13} />
                                </button>
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                      <p className="text-muted-foreground mt-2 text-xs">Cut before stages were set up. New cutting is recorded on the cutting sheet, once an order&apos;s stages are set up.</p>
                    </Section>
                  )}
                </div>
              )}
              {tab === 'jobwork' && (
                <MoJobWorkTab moId={mo.id} moNumber={mo.moNumber} makeMode={mo.makeMode ?? null} fixed={!!mo.howMadeFixed} outsourceJobWorker={mo.outsourceJobWorker ?? null} />
              )}
              {tab === 'packed' && (
                <div role="tabpanel" aria-label="Packed and dispatch" className="space-y-3">
                  <Section icon={PackageCheck} title="Packed (Finished Goods In)">
                    {mo.fgReceipts.length === 0 ? (
                      <p className="text-muted-foreground text-sm">Nothing booked in against it yet. Packed garments go in under Inventory → Finished Goods In, against this order.</p>
                    ) : (
                      <div className="divide-border divide-y text-sm">
                        {mo.fgReceipts.map((f) => (
                          <div key={f.id} className={`flex items-center justify-between gap-3 py-1.5 ${f.cancelledAt ? 'opacity-60' : ''}`}>
                            <span>
                              <span className="font-mono text-xs">{f.fgrNumber}</span> <span className="text-muted-foreground text-xs">{formatDate(f.receiptDate)}</span>
                            </span>
                            <span className="text-xs tabular-nums">
                              {f.cancelledAt ? 'Cancelled' : `${pcs(f.lines.reduce((t, l) => t + Number(l.qty), 0))} pcs`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </Section>
                  <p className="text-muted-foreground text-sm">Once everything is packed, send it from Sales → Delivery challan, then bill it from Sales → Invoices.</p>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
      {editingDetails && mo && (
        <MoDetailsDialog
          moId={mo.id}
          onClose={() => setEditingDetails(false)}
          onSaved={(msg) => {
            setEditingDetails(false)
            void refresh(msg)
          }}
        />
      )}
      {settingRoute && mo && (
        <StagesDialog
          moId={mo.id}
          moNumber={mo.moNumber}
          styleIds={[...new Set(mo.lines.map((l) => l.style.id))]}
          onClose={() => setSettingRoute(false)}
          onSaved={(msg) => {
            setSettingRoute(false)
            void refresh(msg)
          }}
        />
      )}
      <OrderBomWindow
        ask={bomAsk}
        onClose={() => setBomAsk(null)}
        // Saved on any step of the BOM's own wizard (Materials, Costing, Pricing) — quietly
        // caught up here too, never closed: closing is only for its own Close/Cancel/finish.
        onChanged={() => {
          if (mo) void load(mo.id)
        }}
      />
      {notNeeded && mo && (
        <NotNeededDialog
          moId={mo.id}
          moNumber={mo.moNumber}
          item={notNeeded.item}
          target={{ itemId: notNeeded.item.id, bomDepartmentId: notNeeded.bomDepartment?.id ?? '' }}
          still={stillOf(notNeeded)}
          onClose={() => setNotNeeded(null)}
          onSaved={(msg) => {
            setNotNeeded(null)
            void refresh(msg)
          }}
        />
      )}
      {sendOut && mo && <RequestJobWorkOutDialog moId={mo.id} startTarget={sendOut} onClose={() => setSendOut(null)} />}
      {processChange && mo && (
        <MaterialProcessDialog
          moId={mo.id}
          {...processChange}
          onClose={() => setProcessChange(null)}
          onSaved={(msg) => {
            setProcessChange(null)
            void refresh(msg)
          }}
        />
      )}
      {cancellingCut && mo && (
        <ReasonDialog
          title={`Cancel ${cancellingCut.cutOrderNumber}?`}
          description="Its pieces come off the order's cut count, and any panels it put into a store come out again (refused if they have already gone on)."
          confirmLabel="Cancel the cutting"
          danger
          onCancel={() => setCancellingCut(null)}
          onConfirm={(reason) => {
            const c = cancellingCut
            setCancellingCut(null)
            void api
              .post<{ message?: string }>(`/production/cutting/${c.id}/cancel`, { reason })
              .then((res) => refresh(res.message ?? `${c.cutOrderNumber} cancelled.`))
              .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not cancel it.'))
          }}
        />
      )}
      {completingShort && mo && (
        <ReasonDialog
          title={`Complete ${mo.moNumber} with ${mo.totalPackedQty} of ${mo.totalPlannedQty}?`}
          description={`What was packed stands and the order is marked completed. The other ${mo.totalPlannedQty - mo.totalPackedQty} pieces are free to plan again on the sales order, or to short-close there.`}
          confirmLabel="Complete it"
          placeholder="3 pieces damaged at embroidery"
          busy={busy === 'short'}
          onCancel={() => setCompletingShort(false)}
          onConfirm={(reason) => void completeShort(reason)}
        />
      )}
      {linking && mo && (
        <LinkMoDialog
          moId={mo.id}
          moNumber={mo.moNumber}
          onCancel={() => setLinking(false)}
          onLinked={(msg) => {
            setLinking(false)
            void refresh(msg)
          }}
          onNewOrder={() => {
            setLinking(false)
            setCreatingSoForMo(true)
          }}
        />
      )}
      {creatingSoForMo && mo && (
        <SalesOrderDialog
          open
          orderId={null}
          fromMoId={mo.id}
          onClose={() => setCreatingSoForMo(false)}
          onSaved={(msg) => {
            setCreatingSoForMo(false)
            void refresh(msg)
          }}
        />
      )}
      {closing && mo && (
        <ReasonDialog
          title={`Cancel ${mo.moNumber}?`}
          description="Nothing is deleted: it stays in the list as Cancelled, struck through, with your reason, and its pieces can be planned again. Undo cancel puts it back; Delete removes it. Its requisitions the store has issued nothing on close with it, and any stock held for them is free again. What was already issued, cut or packed stays as it is."
          confirmLabel="Cancel the MO"
          cancelLabel="Keep it"
          placeholder="Buyer changed the fabric"
          initialReason={closeWith}
          danger
          busy={busy === 'close'}
          onCancel={() => setClosing(false)}
          onConfirm={(reason) => void closeIt(reason)}
        />
      )}
      {cancelled.dialog}
    </div>,
    document.body
  )
}

/** "+20", "−20", or a dash: the pieces a size gained or gave up to size changes. */
const signed = (n: number) => (n > 0 ? `+${pcs(n)}` : n < 0 ? `−${pcs(-n)}` : '—')

/** "20 pcs M → L (B003 → B061)": one bundle's pieces made as another size, into a new bundle. */
// Inside its own bundle since 12 Nov 2026 ("in B006"); into a new bundle before ("B006 → B042").
const moveText = (m: SizeChangeEntry['moves'][number]) =>
  `${pcs(m.qty)} pcs ${m.from.size} → ${m.to.size} (${m.from.code === m.to.code ? `in ${bundleShort(m.from.code)}` : `${bundleShort(m.from.code)} → ${bundleShort(m.to.code)}`})`

/**
 * The order's sizes line by line: planned, changed at stitching, revised,
 * packed and still to pack, with each line's size changes under it. Shown on
 * an order with stages once it has a size change or something packed.
 */
function OrderSizesSection({ sizes }: { sizes: OrderSizes }) {
  const lines = sizes.lines.filter((l) => l.sizes.length > 0)
  const many = lines.length > 1
  const num = 'text-right text-xs tabular-nums'
  return (
    <Section icon={Ruler} title="Sizes">
      <div className="space-y-4">
        {lines.map((l) => {
          const changes = sizes.history.filter((h) => h.moLineId === l.moLineId)
          const sum = (k: 'planned' | 'changed' | 'revised' | 'packed' | 'toPack') => l.sizes.reduce((t, z) => t + z[k], 0)
          const trend = (n: number) => <span className={n > 0 ? 'trend-up' : n < 0 ? 'trend-down' : 'text-muted-foreground'}>{signed(n)}</span>
          return (
            <div key={l.moLineId} className="space-y-2">
              {many && (
                <p className="text-foreground text-sm font-medium">
                  <span className="font-mono">{l.style}</span>
                  {l.color ? ` · ${l.color}` : ''}
                </p>
              )}
              <div className="border-border max-w-2xl overflow-x-auto rounded-lg border">
                <table className="data-table table-compact w-full min-w-[440px]">
                  <thead>
                    <tr className="bg-secondary">
                      <th>Size</th>
                      <th style={{ textAlign: 'right' }}>Planned</th>
                      <th style={{ textAlign: 'right' }} title="Pieces made as another size at stitching: + into this size, − out of it">
                        Changed
                      </th>
                      <th style={{ textAlign: 'right' }} title="Planned, with the changes: what the floor is making">
                        Revised
                      </th>
                      <th style={{ textAlign: 'right' }} title="Booked in through Inventory → Finished Goods In, B-grade included">
                        Packed
                      </th>
                      <th style={{ textAlign: 'right' }}>To pack</th>
                    </tr>
                  </thead>
                  <tbody>
                    {l.sizes.map((z) => (
                      <tr key={z.sizeId}>
                        <td className="text-xs font-medium">{z.code}</td>
                        <td className={num}>{pcs(z.planned)}</td>
                        <td className={num}>{trend(z.changed)}</td>
                        <td className={`${num} font-semibold`}>{pcs(z.revised)}</td>
                        <td className={num}>{z.packed ? pcs(z.packed) : '—'}</td>
                        <td className={num}>{z.toPack ? pcs(z.toPack) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-border bg-secondary/40 border-t">
                      <td className="text-foreground px-3 py-2 text-xs font-semibold">Total</td>
                      <td className={`${num} px-3 py-2 font-semibold`}>{pcs(sum('planned'))}</td>
                      <td className={`${num} px-3 py-2`}>{trend(sum('changed'))}</td>
                      <td className={`${num} px-3 py-2 font-semibold`}>{pcs(sum('revised'))}</td>
                      <td className={`${num} px-3 py-2 font-semibold`}>{sum('packed') ? pcs(sum('packed')) : '—'}</td>
                      <td className={`${num} px-3 py-2 font-semibold`}>{sum('toPack') ? pcs(sum('toPack')) : '—'}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              {changes.length > 0 && (
                <div className="max-w-2xl">
                  <p className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">Size changes</p>
                  <ul className="divide-border divide-y">
                    {changes.map((h) => (
                      <li key={h.eventId} className="py-1.5">
                        <p className="text-sm">
                          <span className={`font-medium ${h.undone ? 'text-muted-foreground line-through' : 'text-foreground'}`}>{h.moves.map(moveText).join(', ')}</span>
                          <span className="text-muted-foreground text-xs" title={`Recorded by ${h.by}, ${when(h.at)}`}>
                            {' '}
                            · at {h.step.name} · {h.personName ?? h.by} · {formatDate(h.date)}
                          </span>
                        </p>
                        <p className="text-muted-foreground text-xs">{h.reason}</p>
                        {h.undone && (
                          <p className="warn-text text-xs">
                            Undone by {h.undone.by ?? 'someone'} on {formatDate(h.undone.at)}
                            {h.undone.reason ? ` — ${h.undone.reason}` : ''}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )
        })}
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <Info size={13} className="mt-px shrink-0" />
          The sales order keeps the buyer&apos;s sizes. Finished Goods In takes the revised sizes, and the delivery challan decides how many of each to send.
        </p>
      </div>
    </Section>
  )
}

/** Where the store stands with a material asked for in full (26 Dec 2026, the owner); opens its requisition. */
function IssueStatus({ r }: { r: PlanRow }) {
  const q = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
  const mr = r.mrs?.find((m) => m.open) ?? r.mrs?.[0]
  const all = r.issued >= r.requested - 1e-9 && r.requested > 0
  // Where it stands with approval and the store (29 Dec 2026: a status on each material); nothing asked, nothing to say.
  const waiting = (r.waitingApproval ?? 0) > 1e-9
  const text =
    r.requested <= 0
      ? 'Nothing needed'
      : all
        ? 'Fully issued'
        : waiting
          ? r.issued > 1e-9
            ? `Part issued · ${q(r.waitingApproval!)} waiting approval`
            : 'Waiting for approval'
          : r.issued > 1e-9
            ? `Partially issued: ${q(r.issued)} of ${q(r.requested)}`
            : 'Approved · to issue'
  const cls = r.requested <= 0 ? 'text-muted-foreground' : all ? 'text-emerald-600' : waiting ? 'warn-text' : 'text-primary'
  return mr ? (
    <a href={`/inventory/requisitions?open=${encodeURIComponent(mr.id)}`} className={`${cls} text-xs font-medium underline-offset-2 hover:underline`} title={`Open ${mr.mrNumber}`} data-issue-status>
      {text}
    </a>
  ) : (
    <span className={`${cls} text-xs font-medium`} data-issue-status>
      {text}
    </span>
  )
}
