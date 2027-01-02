'use client'

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import {
  Printer, Plus, Search, RefreshCw, AlertCircle, Ban, X, Download, Loader2, CalendarDays, List,
  LayoutDashboard, PackageCheck, Truck, AlarmClock, ShieldAlert, Recycle, Timer, Send, Factory, Hourglass,
  LineChart, Target, Users, PieChart as PieIcon, Layers, FileMinus, FileText, CheckCircle2, ClipboardList, ClipboardCheck,
  ChevronDown, ChevronRight } from 'lucide-react'
import { api, ApiError, apiErrorMessage, can } from '@/lib/api'
import { SendJobWorkDialog, ReceiveJobWorkDialog } from '@/components/inventory/JobWorkDialogs'
import { JobWorkOrdersTab } from '@/components/inventory/jobWorkOrders/JobWorkOrdersTab'
import { JobWorkOrderDialog } from '@/components/inventory/jobWorkOrders/JobWorkOrderDialog'
import { ToInspectTab } from '@/components/inventory/jobWorkOrders/ToInspectTab'
import { CloseByHandDialog } from '@/components/inventory/jobWorkOrders/CloseByHandDialog'
import { TransportDialog } from '@/components/inventory/jobWorkOrders/TransportDialog'
import { SampleChallans } from '@/components/inventory/SampleChallans'
import type { ToInspect } from '@/components/inventory/jobWorkOrders/orderTypes'
import { SettleTab } from '@/components/inventory/jobWorkOrders/SettleTab'
import { FilterMenu, type FilterChoice } from '@/components/masters/FilterMenu'
import { DashCard, Highlights, KpiTile, TONE, inr, qtyFmt, qtyLine } from '@/components/dashboard/DashKit'
import { Pagination } from '@/components/tables/Pagination'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { RowPanel } from '@/components/tables/RowPanel'
import { PERIODS, periodRange } from '@/components/inventory/jobWorkOrders/periods'
import {
  DaysOutBars, DueDonut, GstClock, ProcessPie, SentBackTrend, WasteColumns, WorkerBars,
} from '@/components/inventory/JobWorkCharts'
import { formatDate } from '@/lib/utils'
import { itemShade, itemShadeCols, type ShadeFields } from '@/lib/items'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { StickersReady } from '@/components/packages/StickersReady'
import { OutwardStickers } from '@/components/packages/OutwardStickers'
import type { OutwardRef } from '@/components/packages/packageTypes'

/**
 * Our own material out at an outside unit.
 *
 * It never stops being ours — it has moved to a store standing for their
 * floor, so the stock screen still shows it. This screen answers what the
 * production manager asks: what is out, with whom, since when, is it late,
 * and how close is it to the GST one-year limit.
 *
 * Read as one row per item sent, with the challan's details beside the item's,
 * and narrowed here so the dropdowns, their counts, the figures and the
 * dashboard all agree. The Challans list shows them a row per challan, its
 * items in the panel under it (12 Dec 2026, the owner: as Job Work In).
 */

type Status = 'PENDING_APPROVAL' | 'SENT' | 'PARTLY_BACK' | 'CLOSED' | 'CANCELLED'

interface LineRow extends ShadeFields {
  id: string
  challanId: string
  challanNumber: string
  challanDate: string
  process: string
  status: Status
  /** What it went against: its job work order (and that order's MO or sales order). */
  orderId: string | null
  orderNumber: string | null
  moNumber: string | null
  /** The MO it is for, on the challan or its job work order: the MO's own list. */
  moId?: string | null
  soNumber: string | null
  purpose: 'FRESH' | 'REWORK'
  /** A rework challan: the challan and receipt its pieces came back on. */
  reworkOf: { challanNumber: string; returnNumber: string } | null
  /** Sent on from another job worker: the challans it came off. */
  sentOnFrom: string[]
  /** 0 the first time; 1, 2… back for rework. */
  reworkRound: number
  cancelReason: string | null
  expectedBackOn: string | null
  vehicleNo: string | null
  transporter: string | null
  lrNumber: string | null
  notes: string | null
  sentByName: string | null
  lineCount: number
  jobWorkerId: string
  jobWorkerName: string
  jobWorkerCity: string | null
  fromWarehouseId: string
  fromWarehouseName: string
  toWarehouseId: string
  toWarehouseName: string
  itemId: string
  itemCode: string
  itemName: string
  itemType: string
  uom: string
  hsnCode: string | null
  /** The item's GST rate, from the item master: shown, never charged (job work is not a supply). */
  gstRate: number | null
  mainCategoryId: string
  mainCategoryName: string
  subCategoryId: string | null
  subCategoryName: string | null
  departmentId: string | null
  departmentName: string | null
  sentQty: number
  unitRate: number
  settledQty: number
  backSameQty: number
  madeInto: Array<{ itemName: string; uom: string; qty: number } & ShadeFields>
  wastedQty: number
  /** Spoiled at the unit, and of that not yet charged on a debit note. */
  damagedQty?: number
  damagedUncharged?: number
  stillOutQty: number
  /** Section 143's date, from the principal's own challan (29 Nov 2026). */
  gstReturnBy: string | null
  eWayBillNo: string | null
  eWayBillDate: string | null
  eWayRequired: boolean | null
  eWayReason: string | null
  lrDate: string | null
  declaredUnitValue: number | null
  rejectedQty: number
  closeReason: string | null
  onwardQty: number
  onwardTo: Array<{ challanNumber: string; jobWorkerName: string; qty: number }>
  fromJobWorkerName: string | null
  bills: Array<{ id: string; billNumber: string; totalAmount: number }>
  returnNumbers: string[]
  /** The receipts against this line, still standing. */
  returns?: Array<{ id: string; returnNumber: string; receiveNumber?: string | null }>
  lastReturnAt: string | null
  settledBy: Array<{ at: string; qty: number }>
}

type FilterKey = 'worker' | 'process' | 'category' | 'subCategory' | 'department' | 'due' | 'gst' | 'status' | 'from'

// Days are India's days.
const dayKey = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const localIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const daysBetween = (from: string, to: string) =>
  Math.round((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86400000)

/**
 * The GST limit. Inputs sent for job work have to come back within a year of
 * the challan (section 143), or they are treated as supplied on the day they
 * left and the tax falls due. Capital goods get three years; nothing sent from
 * this screen is capital goods.
 */
const GST_DAYS = 365

/**
 * A challan's return status, in the challan's own words (1 Jan 2027, the owner: "Sent, Partially Received, Received
 * and Short Received"). Short received: closed, with some of it wasted, damaged or written off at the job worker.
 */
type Shown = Status | 'SHORT'
const STATUS_LABEL: Record<Shown, string> = {
  PENDING_APPROVAL: 'Awaiting approval',
  SENT: 'Sent',
  PARTLY_BACK: 'Partially received',
  CLOSED: 'Received',
  SHORT: 'Short received',
  CANCELLED: 'Cancelled',
}
const STATUS_CLASS: Record<Shown, string> = {
  PENDING_APPROVAL: 'badge-warning',
  SENT: 'badge-info',
  PARTLY_BACK: 'badge-warning',
  CLOSED: 'badge-success',
  SHORT: 'badge-warning',
  CANCELLED: 'badge-neutral',
}
const DUE_LABEL: Record<string, string> = {
  overdue: 'Overdue',
  soon: 'Due within 7 days',
  ontime: 'Not yet due',
  nodate: 'No due date',
  back: 'All back',
  cancelled: 'Cancelled',
  pending: 'Awaiting approval',
}
/** The GST limit's words, by the warning days set in Settings → Preferences → Job work (D13). */
const gstLabels = (warn: number): Record<string, string> => ({
  past: 'Past the one-year limit',
  near: `Within ${warn} days of the limit`,
  ok: `More than ${warn} days left`,
  na: 'Nothing out',
})

/** The settings the dashboard bands and flags by, until the server's arrive. */
type Thresholds = { ageing: [number, number, number]; gstWarnDays: number; inspectWaitDays: number }
const DEFAULT_THRESHOLDS: Thresholds = { ageing: [30, 60, 90], gstWarnDays: 60, inspectWaitDays: 3 }

/** Today's job work alerts (docs/15 §17). */
type JobWorkAlert = { key: string; tone: 'bad' | 'warn'; title: string; message: string; count: number; href: string }
const OUT_STATES = ['overdue', 'soon', 'ontime', 'nodate']

// The period picker is shared with the Orders tab (components/inventory/jobWorkOrders/periods).
const presetRange = periodRange
const PRESETS = PERIODS

const PAGE = 50
/** The sideways scrollbar under the Challans list: thicker, on a track, easy to catch (as Goods Receipt). */
const EASY_SIDEWAYS_BAR = '[&::-webkit-scrollbar]:h-3 [&::-webkit-scrollbar-track]:bg-secondary [&::-webkit-scrollbar-track]:rounded-full'

type View = 'orders' | 'challans' | 'inspect' | 'settle' | 'dashboard'

/** Per-unit totals, largest first: quantities in different units are never added. */
function byUnit(rows: Array<{ uom: string; qty: number }>) {
  const m = new Map<string, number>()
  for (const r of rows) if (r.qty) m.set(r.uom, (m.get(r.uom) ?? 0) + r.qty)
  return [...m.entries()].map(([uom, qty]) => ({ uom, qty: Math.round(qty * 1000) / 1000 })).sort((a, b) => b.qty - a.qty)
}

function JobWorkScreen() {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const asked = params.get('view')
  const view: View = asked === 'dashboard' || asked === 'orders' || asked === 'inspect' || asked === 'settle' ? asked : 'challans'
  const setView = (v: View) => {
    const next = new URLSearchParams(params.toString())
    if (v === 'challans') next.delete('view')
    else next.set('view', v)
    const qs = next.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }

  const [rows, setRows] = useState<LineRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [sending, setSending] = useState(false)
  // New order on the Orders tab (owner, 2 Jan 2027): the same form as Send out's New order; the tab reads again after.
  const [makingOrder, setMakingOrder] = useState(false)
  const [ordersTick, setOrdersTick] = useState(0)
  // A new job work order (the Orders tab's window).
  // Receive back: from a challan's row (its job worker picked, its lines first), or for any job worker.
  const [receiving, setReceiving] = useState<{ challanId: string | null } | null>(null)
  // What waits for inspection and for rework: the To inspect tab, and the count on it.
  const [inspect, setInspect] = useState<ToInspect | null>(null)
  const [inspectLoading, setInspectLoading] = useState(true)
  const [inspectError, setInspectError] = useState<string | null>(null)
  const mayReceive = can('inventory', 'create')
  /** Stock that just went out: its labels, and the packages it came from. */
  const [outward, setOutward] = useState<OutwardRef | null>(null)
  /** A return just saved: stickers for what came back, ready to print. */
  const [inward, setInward] = useState<InwardRef | null>(null)
  // The job worker's processing bill being booked for a challan.
  // The Settle tab opened for one job worker (from a challan's row), or for all.
  const [settleWorker, setSettleWorker] = useState<string | null>(null)
  // Ageing bands and the GST warning from Settings (D13), and today's alerts.
  const [thr, setThr] = useState<Thresholds>(DEFAULT_THRESHOLDS)
  const [alerts, setAlerts] = useState<JobWorkAlert[]>([])
  useEffect(() => {
    let alive = true
    api
      .get<{ data: Thresholds }>('/inventory/job-work/orders/thresholds')
      .then((r) => alive && setThr({ ageing: r.data.ageing, gstWarnDays: r.data.gstWarnDays, inspectWaitDays: r.data.inspectWaitDays }))
      .catch(() => undefined)
    api
      .get<{ data: JobWorkAlert[] }>('/inventory/job-work/orders/alerts')
      .then((r) => alive && setAlerts(r.data))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  const GST_LABEL = useMemo(() => gstLabels(thr.gstWarnDays), [thr.gstWarnDays])
  // One MO's orders and challans (?mo=…, the MO's Job work tab, owner 2 Jan 2027), cleared with its chip.
  const moFilter = params.get('mo')
  const moLabel = params.get('moNo')
  const clearMo = () => {
    const next = new URLSearchParams(params.toString())
    next.delete('mo')
    next.delete('moNo')
    const qs = next.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }
  // …or for one order: the Production Floor's "Settle & bills" link (?view=settle&order=…).
  const settleOrder = view === 'settle' ? params.get('order') : null
  const showAllSettle = () => {
    setSettleWorker(null)
    const next = new URLSearchParams(params.toString())
    next.delete('order')
    router.replace(`${pathname}?${next.toString()}`, { scroll: false })
  }

  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<Partial<Record<FilterKey, string[]>>>({})
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [preset, setPreset] = useState('all')
  const [page, setPage] = useState(1)
  /** The challan whose items are open under its row. */
  const [openChallan, setOpenChallan] = useState<string | null>(null)

  const today = dayKey(new Date())

  const latest = useRef(0)
  const load = useCallback(async () => {
    const id = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ data: LineRow[] }>('/inventory/job-work/lines')
      if (id !== latest.current) return
      setRows(res.data)
    } catch (err) {
      if (id !== latest.current) return
      setError(
        err instanceof ApiError
          ? err.status === 403
            ? 'Your role does not allow viewing job work.'
            : err.message
          : 'Could not reach the server. Is the API running?',
      )
    } finally {
      if (id === latest.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const loadInspect = useCallback(async () => {
    setInspectLoading(true)
    try {
      const res = await api.get<{ data: ToInspect }>('/inventory/job-work/receipts/to-inspect', { fresh: true })
      setInspect(res.data)
      setInspectError(null)
    } catch (err) {
      setInspectError(apiErrorMessage(err, 'Could not load what waits for inspection.'))
    } finally {
      setInspectLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadInspect()
  }, [loadInspect])

  /** Receipts waiting for inspection: the count on the To inspect tab. */
  const toInspectCount = useMemo(() => new Set(inspect?.lines.map((l) => l.returnId) ?? []).size, [inspect])

  useEffect(() => {
    setPage(1)
  }, [search, picked, from, to])

  /* ── what each row is, worked out once ── */
  // A closed challan with anything wasted, damaged or written off on any of its lines came back short.
  const shortChallans = useMemo(
    () => new Set(rows.filter((r) => r.status === 'CLOSED' && (r.wastedQty > 0 || (r.damagedQty ?? 0) > 0 || Boolean(r.closeReason))).map((r) => r.challanId)),
    [rows],
  )
  const shownStatus = (r: LineRow): Shown => (r.status === 'CLOSED' && shortChallans.has(r.challanId) ? 'SHORT' : r.status)
  const facts = useMemo(() => {
    const m = new Map<string, { due: string; gst: string; daysOut: number; daysLate: number; gstLeft: number; valueOut: number }>()
    for (const r of rows) {
      const sentDay = dayKey(r.challanDate)
      const out = r.stillOutQty > 0
      const daysOut = daysBetween(sentDay, out || !r.lastReturnAt ? today : dayKey(r.lastReturnAt))
      const dueDay = r.expectedBackOn ? dayKey(r.expectedBackOn) : null
      const daysLate = dueDay ? daysBetween(dueDay, today) : 0
      const due =
        r.status === 'CANCELLED'
          ? 'cancelled'
          : r.status === 'PENDING_APPROVAL'
            ? 'pending'
            : !out
            ? 'back'
            : !dueDay
              ? 'nodate'
              : daysLate > 0
                ? 'overdue'
                : daysLate >= -7
                  ? 'soon'
                  : 'ontime'
      // Section 143, as stored when sent — from the principal's own challan, never reset. Tools and dies have no date.
      const gstLeft = r.gstReturnBy ? daysBetween(today, dayKey(r.gstReturnBy)) : Number.POSITIVE_INFINITY
      const gst = !out || !r.gstReturnBy ? 'na' : gstLeft < 0 ? 'past' : gstLeft <= thr.gstWarnDays ? 'near' : 'ok'
      m.set(r.id, { due, gst, daysOut, daysLate, gstLeft, valueOut: r.stillOutQty * r.unitRate })
    }
    return m
  }, [rows, today, thr.gstWarnDays])
  const fact = (r: LineRow) => facts.get(r.id)!

  const valueOf: Record<FilterKey, (r: LineRow) => string> = useMemo(
    () => ({
      worker: (r) => r.jobWorkerId,
      process: (r) => r.process.trim().toLowerCase(),
      category: (r) => r.mainCategoryId,
      subCategory: (r) => r.subCategoryId ?? 'none',
      department: (r) => r.departmentId ?? 'none',
      due: (r) => facts.get(r.id)?.due ?? 'back',
      gst: (r) => facts.get(r.id)?.gst ?? 'na',
      status: (r) => shownStatus(r),
      from: (r) => r.fromWarehouseId,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [facts, shortChallans],
  )

  const FILTERS: Array<{ key: FilterKey; label: string; menu: boolean; labelOf: (r: LineRow) => string; noneLabel?: string }> = [
    { key: 'worker', label: 'Job worker', menu: true, labelOf: (r) => r.jobWorkerName },
    { key: 'process', label: 'Work', menu: true, labelOf: (r) => r.process.trim() },
    { key: 'category', label: 'Category', menu: true, labelOf: (r) => r.mainCategoryName },
    { key: 'due', label: 'Due back', menu: true, labelOf: (r) => DUE_LABEL[valueOf.due(r)] },
    { key: 'status', label: 'Status', menu: true, labelOf: (r) => STATUS_LABEL[shownStatus(r)] },
    { key: 'from', label: 'Sent from', menu: false, labelOf: (r) => r.fromWarehouseName },
    { key: 'subCategory', label: 'Sub-category', menu: false, labelOf: (r) => r.subCategoryName ?? '', noneLabel: 'No sub-category' },
    { key: 'department', label: 'Department', menu: false, labelOf: (r) => r.departmentName ?? '', noneLabel: 'No department' },
    { key: 'gst', label: 'GST limit', menu: false, labelOf: (r) => GST_LABEL[valueOf.gst(r)] },
  ]

  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const inPeriod = useCallback(
    (r: LineRow) => {
      const d = dayKey(r.challanDate)
      return (!from || d >= from) && (!to || d <= to)
    },
    [from, to],
  )
  const matchesSearch = useCallback(
    (r: LineRow) => {
      if (!words.length) return true
      const hay = `${r.challanNumber} ${r.jobWorkerName} ${r.process} ${r.itemCode} ${r.itemName} ${itemShade(r)} ${r.hsnCode ?? ''} ${r.vehicleNo ?? ''} ${r.lrNumber ?? ''} ${r.returnNumbers.join(' ')} ${(r.returns ?? []).map((x) => x.receiveNumber ?? '').join(' ')}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [search],
  )

  /** Whether a row passes every filter except `skip` (a filter never narrows its own counts). */
  const passes = useCallback(
    (r: LineRow, skip?: FilterKey) =>
      (!moFilter || r.moId === moFilter) &&
      inPeriod(r) &&
      matchesSearch(r) &&
      (Object.entries(picked) as Array<[FilterKey, string[]]>).every(
        ([k, values]) => k === skip || !values?.length || values.includes(valueOf[k](r)),
      ),
    [picked, matchesSearch, inPeriod, valueOf, moFilter],
  )

  const shown = useMemo(() => rows.filter((r) => passes(r)), [rows, passes])

  const choicesFor = (key: FilterKey): FilterChoice[] | undefined => {
    if (loading && !rows.length) return undefined
    const def = FILTERS.find((f) => f.key === key)!
    const labels = new Map<string, string>()
    const counts = new Map<string, number>()
    for (const r of rows) {
      const v = valueOf[key](r)
      if (!labels.has(v)) labels.set(v, v === 'none' ? (def.noneLabel ?? 'Not set') : def.labelOf(r))
      if (passes(r, key)) counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    return [...labels.entries()]
      .map(([value, label]) => ({ value, label, count: counts.get(value) ?? 0 }))
      .sort((a, b) => (a.value === 'none' ? 1 : b.value === 'none' ? -1 : a.label.localeCompare(b.label)))
  }

  const setFilter = (key: FilterKey, values: string[]) => setPicked((p) => ({ ...p, [key]: values }))
  const sameAs = (a: string[] | undefined, b: string[]) => (a?.length ?? 0) === b.length && b.every((v) => a?.includes(v))
  const toggleTo = (key: FilterKey, values: string[]) =>
    setPicked((p) => ({ ...p, [key]: sameAs(p[key], values) ? [] : values }))
  const isSet = (key: FilterKey, values: string[]) => sameAs(picked[key], values)
  const toggleOne = (key: FilterKey, value: string) =>
    setPicked((p) => {
      const cur = p[key] ?? []
      return { ...p, [key]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value] }
    })

  const chips = FILTERS.flatMap((f) => {
    const values = picked[f.key] ?? []
    if (!values.length) return []
    const choices = choicesFor(f.key) ?? []
    return values.map((v) => ({
      key: f.key,
      value: v,
      text: `${f.label}: ${choices.find((c) => c.value === v)?.label ?? DUE_LABEL[v] ?? GST_LABEL[v] ?? '…'}`,
    }))
  })
  const narrowed = chips.length > 0 || words.length > 0 || !!from || !!to
  const clearAll = () => {
    setPicked({})
    setSearch('')
    setFrom('')
    setTo('')
    setPreset('all')
  }
  const pickPreset = (key: string) => {
    setPreset(key)
    if (key === 'custom') return
    const r = presetRange(key)
    setFrom(r.from)
    setTo(r.to)
  }

  /* ── the figures ── */
  const live = useMemo(() => shown.filter((r) => r.status !== 'CANCELLED'), [shown])
  const outRows = useMemo(() => live.filter((r) => r.stillOutQty > 0), [live])
  const figures = useMemo(() => {
    const challansOf = (rs: LineRow[]) => new Set(rs.map((r) => r.challanId)).size
    const noDue = rows.filter((r) => passes(r, 'due') && r.status !== 'CANCELLED')
    const noGst = rows.filter((r) => passes(r, 'gst') && r.status !== 'CANCELLED')
    const overdue = noDue.filter((r) => fact(r).due === 'overdue')
    const gstNear = noGst.filter((r) => ['near', 'past'].includes(fact(r).gst))
    const settledValue = live.reduce((t, r) => t + r.settledQty * r.unitRate, 0)
    const wasteValue = live.reduce((t, r) => t + r.wastedQty * r.unitRate, 0)
    const settledQty = live.reduce((t, r) => t + r.settledQty, 0)
    const wastedQty = live.reduce((t, r) => t + r.wastedQty, 0)
    return {
      valueOut: outRows.reduce((t, r) => t + fact(r).valueOut, 0),
      qtyOut: byUnit(outRows.map((r) => ({ uom: r.uom, qty: r.stillOutQty }))),
      challansOut: challansOf(outRows),
      workersOut: new Set(outRows.map((r) => r.jobWorkerId)).size,
      overdueChallans: challansOf(overdue),
      overdueValue: overdue.reduce((t, r) => t + fact(r).valueOut, 0),
      gstChallans: challansOf(gstNear),
      gstPast: challansOf(gstNear.filter((r) => fact(r).gst === 'past')),
      wasteValue,
      wasteQty: byUnit(live.map((r) => ({ uom: r.uom, qty: r.wastedQty }))),
      wastePct: settledQty ? (wastedQty / settledQty) * 100 : 0,
      settledValue,
      sentValue: live.reduce((t, r) => t + r.sentQty * r.unitRate, 0),
      sentQty: byUnit(live.map((r) => ({ uom: r.uom, qty: r.sentQty }))),
      challans: challansOf(live),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, live, outRows, passes, facts])

  /** Every line of a challan, whatever the filters, for the take-back dialog and the cancel rule. */
  const challanLines = useCallback((challanId: string) => rows.filter((r) => r.challanId === challanId), [rows])

  const cancel = async (r: LineRow) => {
    const reason = prompt(
      `Why is ${r.challanNumber} being cancelled?\n\nAll ${r.lineCount} ${r.lineCount === 1 ? 'item' : 'items'} on it will be brought back to ${r.fromWarehouseName}.`,
    )
    if (!reason || reason.trim().length < 5) return
    setBusy(r.challanId)
    setError(null)
    setMessage(null)
    try {
      const res = await api.patch<{ message?: string }>(`/inventory/job-work/${r.challanId}/cancel`, { reason: reason.trim() })
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(null)
    }
  }

  /** A manager approving a value the sender typed: the goods leave now, their rolls' stickers with them. */
  const approve = async (r: LineRow) => {
    if (!confirm(`Approve the value on ${r.challanNumber}? The goods then leave for ${r.jobWorkerName}.`)) return
    setBusy(r.challanId)
    setError(null)
    setMessage(null)
    try {
      const send = (fifoReason?: string) => api.post<{ message?: string }>(`/inventory/job-work/${r.challanId}/approve`, fifoReason ? { fifoReason } : {})
      let res: { message?: string }
      try {
        res = await send()
      } catch (err) {
        // Newer rolls picked before older ones on the rack: the manager says why.
        if (!(err instanceof ApiError) || !/newer\. Take/.test(err.message)) throw err
        const why = prompt(`${err.message}\n\nWhy should these rolls go first?`)
        if (!why || !why.trim()) return
        res = await send(why.trim())
      }
      await load()
      setMessage(res.message ?? `${r.challanNumber} approved.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not approve it.')
    } finally {
      setBusy(null)
    }
  }

  /** The job worker will not return the rest: written off as lost there, with a loss reason (D2). */
  const [closing, setClosing] = useState<{ id: string; challanNumber: string; jobWorkerName: string; stillOut: string; sentByName: string | null } | null>(null)
  // Transport and the e-way bill, added after the challan was saved.
  const [transport, setTransport] = useState<LineRow | null>(null)

  /** A receipt entered by mistake: what it brought in goes out again, and the challan is open again. */
  const cancelReceipt = async (r: LineRow, ret: { id: string; returnNumber: string }) => {
    // Saved in one Receive back with others: they are cancelled together, so say which.
    const receive = await api
      .get<{ data: { receiveNumber: string | null; receipts: Array<{ returnNumber: string; cancelledAt: string | null; challan: { challanNumber: string } }> } }>(
        `/inventory/job-work/receipts/receive/${encodeURIComponent(ret.returnNumber)}`,
        { fresh: true },
      )
      .then((res) => res.data)
      .catch(() => null)
    const others = (receive?.receipts ?? []).filter((x) => !x.cancelledAt && x.returnNumber !== ret.returnNumber)
    const reason = prompt(
      others.length
        ? `Why is ${receive?.receiveNumber} being cancelled?\n\n${ret.returnNumber} was saved in one receive with ${others.map((x) => `${x.returnNumber} (on ${x.challan.challanNumber})`).join(', ')}, so they are cancelled together. What they brought into the store goes out again, and their challans show it as still at ${r.jobWorkerName}.`
        : `Why is ${ret.returnNumber} being cancelled?\n\nWhat it brought into the store goes out again, and ${r.challanNumber} shows it as still at ${r.jobWorkerName}.`,
    )
    if (!reason || reason.trim().length < 5) return
    setBusy(ret.id)
    setError(null)
    setMessage(null)
    try {
      const res = await api.patch<{ message?: string }>(`/inventory/job-work/returns/${ret.id}/cancel`, { reason: reason.trim() })
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(null)
    }
  }

  /** What the filters leave, as a spreadsheet: every item row with its challan, and what is still out. */
  const exportRows = async () => {
    setExporting(true)
    try {
      const XLSX = await import('xlsx')
      const sheet = XLSX.utils.json_to_sheet(
        shown.map((r) => {
          const f = fact(r)
          return {
            Challan: r.challanNumber,
            'Sent On': dayKey(r.challanDate),
            'Job Worker': r.jobWorkerName,
            City: r.jobWorkerCity ?? '',
            Work: r.process,
            'Sent From': r.fromWarehouseName,
            'Their Store': r.toWarehouseName,
            'Item Code': r.itemCode,
            'Item Name': r.itemName,
            'Design No.': itemShadeCols(r).designNo,
            Colour: itemShadeCols(r).colour,
            Size: itemShadeCols(r).size,
            Category: r.mainCategoryName,
            'Sub Category': r.subCategoryName ?? '',
            Department: r.departmentName ?? '',
            HSN: r.hsnCode ?? '',
            'GST (%)': r.gstRate ?? '',
            Unit: r.uom,
            'Sent Qty': r.sentQty,
            Rate: r.unitRate,
            'Value Sent': Math.round(r.sentQty * r.unitRate * 100) / 100,
            'Settled Qty': r.settledQty,
            'Came Back As Itself': r.backSameQty,
            'Made Into': r.madeInto.map((m) => `${qtyFmt(m.qty)} ${m.uom} ${m.itemName}${itemShade(m) ? ` (${itemShade(m)})` : ''}`).join('; '),
            'Wasted Qty': r.wastedQty,
            'Still Out Qty': r.stillOutQty,
            'Value Still Out': Math.round(f.valueOut * 100) / 100,
            'Due Back': r.expectedBackOn ? dayKey(r.expectedBackOn) : '',
            'Due State': DUE_LABEL[f.due],
            'Days Out': r.status === 'CANCELLED' ? '' : f.daysOut,
            'GST Days Left': r.stillOutQty > 0 && Number.isFinite(f.gstLeft) ? f.gstLeft : '',
            Status: STATUS_LABEL[shownStatus(r)],
            Returns: r.returnNumbers.join(', '),
            'Vehicle No': r.vehicleNo ?? '',
            'LR No': r.lrNumber ?? '',
            'Sent By': r.sentByName ?? '',
            'Cancel Reason': r.cancelReason ?? '',
            Note: r.notes ?? '',
          }
        }),
      )
      sheet['!cols'] = [14, 11, 24, 12, 18, 18, 18, 14, 30, 12, 14, 8, 16, 16, 14, 10, 6, 10, 9, 12, 10, 10, 26, 9, 10, 12, 11, 16, 8, 10, 10, 18, 12, 12, 16, 22, 26].map((wch) => ({ wch }))
      const book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, sheet, 'Job Work')

      // What each job worker still holds, item by item.
      const held = new Map<string, { worker: string; code: string; item: string; designNo: string; colour: string; size: string; uom: string; qty: number; value: number; oldest: number }>()
      for (const r of outRows) {
        const k = `${r.jobWorkerId}|${r.itemId}`
        const cur = held.get(k) ?? { worker: r.jobWorkerName, code: r.itemCode, item: r.itemName, ...itemShadeCols(r), uom: r.uom, qty: 0, value: 0, oldest: 0 }
        cur.qty += r.stillOutQty
        cur.value += fact(r).valueOut
        cur.oldest = Math.max(cur.oldest, fact(r).daysOut)
        held.set(k, cur)
      }
      if (held.size) {
        XLSX.utils.book_append_sheet(
          book,
          XLSX.utils.json_to_sheet(
            [...held.values()]
              .sort((a, b) => a.worker.localeCompare(b.worker) || b.value - a.value)
              .map((h) => ({
                'Job Worker': h.worker,
                'Item Code': h.code,
                'Item Name': h.item,
                'Design No.': h.designNo,
                Colour: h.colour,
                Size: h.size,
                'Still Out': Math.round(h.qty * 1000) / 1000,
                Unit: h.uom,
                Value: Math.round(h.value * 100) / 100,
                'Oldest (days)': h.oldest,
              })),
          ),
          'Still Out',
        )
      }
      XLSX.writeFile(book, `job-work-${today}.xlsx`)
    } catch {
      setError('The export could not be made.')
    } finally {
      setExporting(false)
    }
  }

  /* ── dashboard figures ── */
  const trend = useMemo(() => {
    if (!live.length) return []
    const days = live.map((r) => dayKey(r.challanDate)).sort()
    const start = new Date(`${from || days[0]}T00:00:00`)
    const end = new Date(`${to || today}T00:00:00`)
    const span = Math.round((end.getTime() - start.getTime()) / 86400000) + 1
    const unit = span <= 45 ? 'day' : span <= 200 ? 'week' : 'month'
    const keyOf = (d: Date) => {
      if (unit === 'day') return localIso(d)
      if (unit === 'month') return localIso(d).slice(0, 7)
      const m = new Date(d)
      m.setDate(m.getDate() - ((m.getDay() + 6) % 7))
      return localIso(m)
    }
    const map = new Map<string, { key: string; label: string; from: string; to: string; sent: number; back: number; challans: number; ids: Set<string> }>()
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const k = keyOf(d)
      const cur = map.get(k)
      if (cur) cur.to = localIso(d)
      else {
        const label =
          unit === 'month'
            ? d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
            : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
        map.set(k, { key: k, label, from: localIso(d), to: localIso(d), sent: 0, back: 0, challans: 0, ids: new Set() })
      }
    }
    const bucket = (day: string) => map.get(keyOf(new Date(`${day}T00:00:00`)))
    for (const r of live) {
      const b = bucket(dayKey(r.challanDate))
      if (b) {
        b.sent += r.sentQty * r.unitRate
        b.ids.add(r.challanId)
        b.challans = b.ids.size
      }
      for (const s of r.settledBy) {
        const c = bucket(dayKey(s.at))
        if (c) c.back += s.qty * r.unitRate
      }
    }
    return [...map.values()].map((b) => ({ ...b, sent: Math.round(b.sent), back: Math.round(b.back) }))
  }, [live, from, to, today])

  const dueSlices = useMemo(
    () =>
      OUT_STATES.map((k) => {
        const rs = outRows.filter((r) => fact(r).due === k)
        return { key: k, label: DUE_LABEL[k], value: Math.round(rs.reduce((t, r) => t + fact(r).valueOut, 0)), lines: rs.length }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [outRows, facts],
  )

  const workers = useMemo(() => {
    const m = new Map<string, { id: string; name: string; onTime: number; late: number; lines: number }>()
    for (const r of outRows) {
      const cur = m.get(r.jobWorkerId) ?? { id: r.jobWorkerId, name: r.jobWorkerName, onTime: 0, late: 0, lines: 0 }
      if (fact(r).due === 'overdue') cur.late += fact(r).valueOut
      else cur.onTime += fact(r).valueOut
      cur.lines += 1
      m.set(r.jobWorkerId, cur)
    }
    return [...m.values()]
      .map((w) => ({ ...w, onTime: Math.round(w.onTime), late: Math.round(w.late) }))
      .sort((a, b) => b.onTime + b.late - (a.onTime + a.late))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outRows, facts])

  const ageing = useMemo(() => {
    const [a1, a2, a3] = thr.ageing
    const buckets = [
      { key: `0–${a1}`, label: `0 to ${a1} days`, max: a1 },
      { key: `${a1 + 1}–${a2}`, label: `${a1 + 1} to ${a2} days`, max: a2 },
      { key: `${a2 + 1}–${a3}`, label: `${a2 + 1} to ${a3} days`, max: a3 },
      { key: `${a3}+`, label: `Over ${a3} days`, max: Infinity },
    ].map((b) => ({ ...b, value: 0, lines: 0 }))
    for (const r of outRows) {
      const b = buckets.find((x) => fact(r).daysOut <= x.max)!
      b.value += fact(r).valueOut
      b.lines += 1
    }
    return buckets.map((b) => ({ key: b.key, label: b.label, value: Math.round(b.value), lines: b.lines }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outRows, facts, thr.ageing])

  const processes = useMemo(() => {
    const m = new Map<string, { value: string; label: string; amount: number; challans: number; ids: Set<string> }>()
    for (const r of live) {
      const v = valueOf.process(r)
      const cur = m.get(v) ?? { value: v, label: r.process.trim(), amount: 0, challans: 0, ids: new Set<string>() }
      cur.amount += r.sentQty * r.unitRate
      cur.ids.add(r.challanId)
      cur.challans = cur.ids.size
      m.set(v, cur)
    }
    return [...m.values()].map((p) => ({ ...p, amount: Math.round(p.amount) })).sort((a, b) => b.amount - a.amount)
  }, [live, valueOf])

  const gstClock = useMemo(() => {
    const m = new Map<string, { challanId: string; challanNumber: string; jobWorkerName: string; daysGone: number; daysLeft: number; value: number }>()
    for (const r of outRows) {
      const cur = m.get(r.challanId) ?? {
        challanId: r.challanId,
        challanNumber: r.challanNumber,
        jobWorkerName: r.jobWorkerName,
        daysGone: GST_DAYS - fact(r).gstLeft,
        daysLeft: fact(r).gstLeft,
        value: 0,
      }
      cur.value += fact(r).valueOut
      m.set(r.challanId, cur)
    }
    return [...m.values()].sort((a, b) => a.daysLeft - b.daysLeft)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outRows, facts])

  const waste = useMemo(() => {
    const m = new Map<string, { id: string; name: string; settled: number; wasted: number; wasteValue: number }>()
    for (const r of live) {
      if (!r.settledQty) continue
      const cur = m.get(r.jobWorkerId) ?? { id: r.jobWorkerId, name: r.jobWorkerName, settled: 0, wasted: 0, wasteValue: 0 }
      // Share of the value settled, so metres and pieces can sit in one figure.
      cur.settled += r.settledQty * (r.unitRate || 1)
      cur.wasted += r.wastedQty * (r.unitRate || 1)
      cur.wasteValue += r.wastedQty * r.unitRate
      m.set(r.jobWorkerId, cur)
    }
    return [...m.values()]
      .map((w) => ({ id: w.id, name: w.name, pct: w.settled ? Math.round((w.wasted / w.settled) * 1000) / 10 : 0, wasteValue: Math.round(w.wasteValue) }))
      .sort((a, b) => b.pct - a.pct)
  }, [live])

  const byCategory = useMemo(() => {
    const m = new Map<string, { id: string; name: string; value: number; lines: number; qty: Array<{ uom: string; qty: number }> }>()
    for (const r of outRows) {
      const cur = m.get(r.mainCategoryId) ?? { id: r.mainCategoryId, name: r.mainCategoryName, value: 0, lines: 0, qty: [] }
      cur.value += fact(r).valueOut
      cur.lines += 1
      cur.qty.push({ uom: r.uom, qty: r.stillOutQty })
      m.set(r.mainCategoryId, cur)
    }
    return [...m.values()].map((c) => ({ ...c, qty: byUnit(c.qty) })).sort((a, b) => b.value - a.value)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outRows, facts])

  /** The challans somebody should ring about today: late, or near the GST limit. */
  const chase = useMemo(() => {
    const m = new Map<string, { r: LineRow; value: number; qty: Array<{ uom: string; qty: number }>; daysLate: number; gstLeft: number; daysOut: number; due: string }>()
    for (const r of outRows) {
      const f = fact(r)
      if (f.due !== 'overdue' && f.due !== 'soon' && f.gst === 'ok') continue
      const cur = m.get(r.challanId) ?? { r, value: 0, qty: [], daysLate: f.daysLate, gstLeft: f.gstLeft, daysOut: f.daysOut, due: f.due }
      cur.value += f.valueOut
      cur.qty.push({ uom: r.uom, qty: r.stillOutQty })
      m.set(r.challanId, cur)
    }
    return [...m.values()]
      .map((c) => ({ ...c, qty: byUnit(c.qty) }))
      // Most urgent first: past the GST limit, near it, late, then due this week.
      .sort((a, b) => {
        const tier = (c: { gstLeft: number; due: string }) => (c.gstLeft < 0 ? 0 : c.gstLeft <= thr.gstWarnDays ? 1 : c.due === 'overdue' ? 2 : 3)
        const key = (c: { gstLeft: number; daysLate: number; due: string }) => (tier(c) < 2 ? c.gstLeft : -c.daysLate)
        return tier(a) - tier(b) || key(a) - key(b)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outRows, facts])

  const highlights = useMemo(() => {
    const items: Array<{ icon: React.ElementType; text: React.ReactNode; tone?: string }> = []
    const total = workers.reduce((t, w) => t + w.onTime + w.late, 0)
    if (workers.length && total) {
      const w = workers[0]
      items.push({
        icon: Factory,
        text: (
          <>
            <b className="font-semibold">{w.name}</b> holds {Math.round(((w.onTime + w.late) / total) * 100)}% of what is out
          </>
        ),
      })
    }
    if (figures.overdueChallans)
      items.push({ icon: AlarmClock, tone: TONE.rose, text: `${figures.overdueChallans} ${figures.overdueChallans === 1 ? 'challan is' : 'challans are'} past the due-back date (${inr(figures.overdueValue)})` })
    const oldest = [...outRows].sort((a, b) => fact(b).daysOut - fact(a).daysOut)[0]
    if (oldest) items.push({ icon: Hourglass, tone: TONE.amber, text: `Oldest out: ${oldest.challanNumber} at ${oldest.jobWorkerName}, ${fact(oldest).daysOut} days` })
    if (figures.gstChallans)
      items.push({ icon: ShieldAlert, tone: TONE.amber, text: `${figures.gstChallans} ${figures.gstChallans === 1 ? 'challan is' : 'challans are'} within ${thr.gstWarnDays} days of the GST one-year limit` })
    if (figures.wastePct) items.push({ icon: Recycle, tone: TONE.violet, text: `Waste runs at ${figures.wastePct.toFixed(1)}% of what came back` })
    return items
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers, figures, outRows, facts])

  const avgDaysOut = useMemo(() => {
    const byChallan = new Map<string, number>()
    for (const r of outRows) byChallan.set(r.challanId, Math.max(byChallan.get(r.challanId) ?? 0, fact(r).daysOut))
    const all = [...byChallan.values()]
    return all.length ? Math.round(all.reduce((t, d) => t + d, 0) / all.length) : 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outRows, facts])

  /*
   * A row per challan, its items in the panel under it (12 Dec 2026, the owner:
   * as Job Work In — the first row the basic details, expanded each item): the
   * lines that pass the filters, grouped by their challan in the order they came.
   */
  const challansShown = useMemo(() => {
    const m = new Map<string, LineRow[]>()
    for (const r of shown) {
      const g = m.get(r.challanId)
      if (g) g.push(r)
      else m.set(r.challanId, [r])
    }
    return [...m.values()]
  }, [shown])
  const pages = Math.ceil(challansShown.length / PAGE) || 1
  const pageChallans = challansShown.slice((page - 1) * PAGE, page * PAGE)
  /** A challan's own standing: its most pressing line still out (due back, GST), its value still out. */
  const challanFact = (lines: LineRow[]) => {
    const outs = lines.filter((l) => l.stillOutQty > 0)
    const fs = (outs.length ? outs : lines).map(fact)
    const rank: Record<string, number> = { overdue: 0, soon: 1, ontime: 2, nodate: 3, back: 4, pending: 5, cancelled: 6 }
    const gstRank: Record<string, number> = { past: 0, near: 1, ok: 2, na: 3 }
    return {
      out: outs.length > 0,
      due: fs.reduce((a, b) => (rank[b.due] < rank[a.due] ? b : a)).due,
      gst: fs.reduce((a, b) => (gstRank[b.gst] < gstRank[a.gst] ? b : a)).gst,
      daysLate: Math.max(...fs.map((x) => x.daysLate)),
      daysOut: Math.max(...fs.map((x) => x.daysOut)),
      gstLeft: Math.min(...fs.map((x) => x.gstLeft)),
      valueOut: outs.reduce((t, l) => t + fact(l).valueOut, 0),
    }
  }
  const receivingLines = receiving?.challanId ? challanLines(receiving.challanId) : []
  /** The store each challan left from: Receive back's Into store starts there. */
  const sentFrom = useMemo(() => Object.fromEntries(rows.map((r) => [r.challanNumber, { id: r.fromWarehouseId, name: r.fromWarehouseName }])), [rows])
  /** After Receive back, an inspection or a rework: both lists read again. */
  const reloadAll = () => {
    void load()
    void loadInspect()
  }

  const filterBar = (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-10 min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
          <Search size={14} className="text-muted-foreground" />
          <input
            className="flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            placeholder="Search challan, job worker, item..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search job work"
            data-hotkey="search"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="text-muted-foreground">
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex h-10 items-center gap-1 rounded-lg border border-border bg-secondary px-2">
          <CalendarDays size={14} className="shrink-0 text-muted-foreground" />
          <input
            type="date"
            className="w-[118px] bg-transparent text-sm text-foreground outline-none"
            value={from}
            max={to || undefined}
            onChange={(e) => {
              setFrom(e.target.value)
              setPreset('custom')
            }}
            aria-label="From"
            title="Sent from"
          />
          <span className="text-xs text-muted-foreground">to</span>
          <input
            type="date"
            className="w-[118px] bg-transparent text-sm text-foreground outline-none"
            value={to}
            min={from || undefined}
            onChange={(e) => {
              setTo(e.target.value)
              setPreset('custom')
            }}
            aria-label="To"
            title="Sent up to"
          />
        </div>
        <SmartSelect
          className="h-10 cursor-pointer rounded-lg border border-border bg-secondary px-2 text-sm text-foreground outline-none"
          value={preset}
          onChange={(e) => pickPreset(e.target.value)}
          aria-label="Period"
        >
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </SmartSelect>
        {FILTERS.filter((f) => f.menu).map((f) => (
          <FilterMenu key={f.key} label={f.label} choices={choicesFor(f.key)} selected={picked[f.key] ?? []} onChange={(next) => setFilter(f.key, next)} />
        ))}
      </div>
      {narrowed && (
        <div className="flex flex-wrap items-center gap-1.5">
          {chips.map((c) => (
            <button
              key={`${c.key}-${c.value}`}
              type="button"
              onClick={() => setFilter(c.key, (picked[c.key] ?? []).filter((v) => v !== c.value))}
              className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-foreground"
            >
              {c.text} <X size={11} />
            </button>
          ))}
          <button type="button" onClick={clearAll} className="text-xs text-teal-500 hover:underline">
            Clear all
          </button>
          <span className="ml-auto text-xs text-muted-foreground">
            {shown.length} of {rows.length} items
          </span>
        </div>
      )}
    </div>
  )

  const outTile = (
    <KpiTile
      icon={Truck}
      tone={TONE.teal}
      label="Still out at job workers"
      value={inr(figures.valueOut)}
      sub={
        figures.challansOut
          ? `${qtyLine(figures.qtyOut, 2)} · ${figures.challansOut} ${figures.challansOut === 1 ? 'challan' : 'challans'}`
          : 'nothing out at the moment'
      }
      onClick={() => toggleTo('due', OUT_STATES)}
      active={isSet('due', OUT_STATES)}
      title="Show only what is still out"
    />
  )

  return (
    <div className="space-y-4">
      {/* Two rows, aligned at any width (owner, 15 Dec 2026: the header looked unstructured):
          the title and the buttons, then the tabs and today's alerts. */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="page-title">Job Work Out</h1>
            <p className="text-muted-foreground text-xs">Goods sent to job workers on a Job Work Challan, received back and inspected</p>
          </div>
          <div className="ml-auto">
            {view === 'orders' ? (
              <div className="flex flex-wrap items-center gap-2">
                {mayReceive && (
                  <button className="btn-secondary" onClick={() => setReceiving({ challanId: null })}>
                    <PackageCheck size={15} /> Receive back
                  </button>
                )}
                {/* No challan without a confirmed order (owner, 2 Jan 2027): made here, or from Send out. */}
                {can('inventory', 'create') && (
                  <button className="btn-secondary" onClick={() => setMakingOrder(true)} data-jwo-new-order>
                    <Plus size={15} /> New order
                  </button>
                )}
                <button className="btn-primary" onClick={() => setSending(true)} data-hotkey="new" aria-keyshortcuts="Alt+N">
                  <Send size={15} /> Send out
                </button>
              </div>
            ) : view === 'inspect' ? (
              <div className="flex flex-wrap items-center gap-2">
                <button className="btn-ghost" onClick={() => void loadInspect()} disabled={inspectLoading} title="Refresh">
                  <RefreshCw size={15} className={inspectLoading ? 'animate-spin' : undefined} />
                </button>
                {mayReceive && (
                  <button className="btn-primary" onClick={() => setReceiving({ challanId: null })} data-hotkey="new" aria-keyshortcuts="Alt+N">
                    <PackageCheck size={15} /> Receive back
                  </button>
                )}
              </div>
            ) : view === 'settle' ? null : (
              <div className="flex flex-wrap items-center gap-2">
                <button className="btn-ghost" onClick={() => void load()} disabled={loading} title="Refresh">
                  <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
                </button>
                <button
                  className="btn-secondary"
                  onClick={() => void exportRows()}
                  disabled={exporting || shown.length === 0}
                  title={narrowed ? 'Export the rows the filters leave' : 'Export every row'}
                >
                  {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Export
                </button>
                {/* One job worker's account: sent, back, wasted, still with them. */}
                <Link
                  href={`/print/job-work-statement${picked.worker?.length === 1 ? `?jobWorkerId=${picked.worker[0]}` : ''}`}
                  target="_blank"
                  className="btn-secondary"
                  title="What a job worker was sent, what came back and what they still hold"
                >
                  <FileText size={15} /> Statement
                </Link>
                {mayReceive && (
                  <button className="btn-secondary" onClick={() => setReceiving({ challanId: null })}>
                    <PackageCheck size={15} /> Receive back
                  </button>
                )}
                <button className="btn-primary" onClick={() => setSending(true)} data-hotkey="new" aria-keyshortcuts="Alt+N">
                  <Send size={15} /> Send out
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex rounded-lg border border-border bg-secondary p-1" role="tablist">
            {([
              { key: 'orders', label: 'Orders', icon: ClipboardList },
              { key: 'challans', label: 'Challans', icon: List },
              { key: 'inspect', label: 'To inspect', icon: ClipboardCheck },
              ...(can('purchase', 'view') ? [{ key: 'settle' as const, label: 'Settle & bills', icon: FileMinus }] : []),
              { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            ] as const).map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={view === t.key}
                onClick={() => setView(t.key)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
                  view === t.key ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <t.icon size={15} /> {t.label}
                {t.key === 'inspect' && toInspectCount > 0 && (
                  <span className="badge-warning ml-0.5 px-1.5 py-0 text-[10px] tabular-nums" title={`${toInspectCount} ${toInspectCount === 1 ? 'receipt waits' : 'receipts wait'} for inspection`}>
                    {toInspectCount}
                  </span>
                )}
              </button>
            ))}
          </div>
          {alerts.length > 0 && (
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2" aria-label="Job work alerts">
              {alerts.map((a) => (
                <Link key={a.key} href={a.href} title={a.message} className={`${a.tone === 'bad' ? 'badge-danger' : 'badge-warning'} inline-flex items-center gap-1.5 hover:underline`}>
                  <ShieldAlert size={12} aria-hidden /> {a.title}
                  <span className="tabular-nums font-semibold">{a.count}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      {moFilter && (view === 'orders' || view === 'challans') && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-jwo-mo-chip>
          <span className="text-muted-foreground">Showing only</span>
          <span className="border-primary/40 bg-primary/10 text-foreground inline-flex items-center gap-1.5 rounded-full border py-0.5 pl-3 pr-1 text-xs font-semibold">
            {moLabel ?? rows.find((r) => r.moId === moFilter)?.moNumber ?? 'one MO'}
            <button type="button" className="hover:bg-secondary rounded-full p-0.5" onClick={clearMo} aria-label="Show every MO" title="Show every MO" data-jwo-mo-chip-clear>
              <X size={12} />
            </button>
          </span>
        </div>
      )}

      {view === 'orders' && <JobWorkOrdersTab key={ordersTick} moId={moFilter} />}

      {view === 'settle' && (
        <>
          {(settleWorker || settleOrder) && (
            <p className="text-muted-foreground text-xs">
              Showing {settleOrder ? 'one order' : 'one job worker'}.{' '}
              <button type="button" className="text-foreground underline" onClick={showAllSettle}>
                Show all
              </button>
            </p>
          )}
          <SettleTab key={settleOrder ?? 'all'} orderId={settleOrder ?? undefined} jobWorkerId={settleOrder ? null : settleWorker} onChanged={() => void load()} />
        </>
      )}

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="flex-1 text-sm text-red-400">{error}</p>
          <button type="button" onClick={() => setError(null)} className="text-red-400" aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
      {message && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3">
          <p className="text-sm text-emerald-400">{message}</p>
        </div>
      )}

      {view === 'inspect' && (
        <ToInspectTab
          data={inspect}
          loading={inspectLoading}
          error={inspectError}
          waitDays={thr.inspectWaitDays}
          onSaved={(m) => {
            setMessage(m)
            reloadAll()
          }}
        />
      )}

      {/* The search, the period and the dropdowns of Challans and the Dashboard, the same on both.
          Orders, To inspect and Settle & bills have their own. Raised so an open dropdown lies over the cards and charts. */}
      {(view === 'challans' || view === 'dashboard') && <div className="glass-card relative z-30 p-0">{filterBar}</div>}

      {view === 'challans' && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {outTile}
            <KpiTile
              icon={AlarmClock}
              tone={TONE.rose}
              label="Overdue"
              value={String(figures.overdueChallans)}
              valueClass={figures.overdueChallans ? 'text-rose-500' : 'text-foreground'}
              sub={
                isSet('due', ['overdue'])
                  ? 'showing only these · click to show all'
                  : figures.overdueChallans
                    ? `${inr(figures.overdueValue)} past the due-back date`
                    : 'nothing past its due-back date'
              }
              onClick={() => toggleTo('due', ['overdue'])}
              active={isSet('due', ['overdue'])}
            />
            <KpiTile
              icon={ShieldAlert}
              tone={TONE.amber}
              label="Near the GST limit"
              value={String(figures.gstChallans)}
              valueClass={figures.gstPast ? 'text-rose-500' : figures.gstChallans ? 'text-amber-500' : 'text-foreground'}
              sub={
                isSet('gst', ['near', 'past'])
                  ? 'showing only these · click to show all'
                  : figures.gstPast
                    ? `${figures.gstPast} already past one year`
                    : `challans within ${thr.gstWarnDays} days of one year out`
              }
              onClick={() => toggleTo('gst', ['near', 'past'])}
              active={isSet('gst', ['near', 'past'])}
            />
            <KpiTile
              icon={Recycle}
              tone={TONE.violet}
              label="Wasted at job workers"
              value={inr(figures.wasteValue)}
              sub={figures.wastePct ? `${figures.wastePct.toFixed(1)}% of what came back · ${qtyLine(figures.wasteQty, 2)}` : 'no waste recorded'}
            />
          </div>

          <div className="glass-card overflow-hidden p-0">
            {loading && !rows.length ? (
              <p className="px-4 py-8 text-sm text-muted-foreground">Loading...</p>
            ) : shown.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  {narrowed
                    ? 'Nothing matches that.'
                    : 'Nothing sent out yet. When material goes to an outside unit for cutting, dyeing or stitching, send it out from here. It stays on the stock screen, at their store.'}
                </p>
              </div>
            ) : (
              <div className={`transition-opacity ${loading ? 'opacity-60' : ''}`}>
                {/* A size container, so "What went" can be exactly as wide as the list on screen (100cqw). */}
                <ScrollableTable fitScreen={72} className={`[container-type:inline-size] ${EASY_SIDEWAYS_BAR}`}>
                <table className="data-table table-compact min-w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th style={{ width: 30 }} />
                      <th className="whitespace-nowrap">Challan No.</th>
                      <th className="whitespace-nowrap">Challan Date</th>
                      <th className="whitespace-nowrap">Job Worker</th>
                      <th className="leading-tight" style={{ minWidth: 72 }}>Job Work Order</th>
                      <th className="whitespace-nowrap">Item Name</th>
                      <th className="leading-tight" style={{ textAlign: 'right', minWidth: 72 }}>Quantity Sent</th>
                      <th className="leading-tight" style={{ textAlign: 'right', minWidth: 84 }}>Quantity Received</th>
                      <th className="leading-tight" style={{ textAlign: 'right', minWidth: 108 }}>Pending with Vendor</th>
                      <th className="leading-tight" style={{ minWidth: 96 }}>Expected Return Date</th>
                      <th className="leading-tight" style={{ minWidth: 84 }} title="Section 143: goods sent for job work must come back within a year, or tax falls due">
                        GST Return Deadline
                      </th>
                      <th className="whitespace-nowrap">Status</th>
                      <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageChallans.map((lines, i) => {
                      const r = lines[0]
                      const all = challanLines(r.challanId)
                      const f = challanFact(lines)
                      const expanded = openChallan === r.challanId
                      const toggle = () => setOpenChallan(expanded ? null : r.challanId)
                      const open = r.status === 'SENT' || r.status === 'PARTLY_BACK'
                      const untouched = (r.status === 'SENT' || r.status === 'PENDING_APPROVAL') && all.every((l) => l.settledQty === 0)
                      const sent = byUnit(lines.map((l) => ({ uom: l.uom, qty: l.sentQty })))
                      const back = byUnit(lines.map((l) => ({ uom: l.uom, qty: l.settledQty })))
                      const stillOut = byUnit(lines.map((l) => ({ uom: l.uom, qty: l.stillOutQty })))
                      const sentValue = lines.reduce((t, l) => t + l.sentQty * l.unitRate, 0)
                      const onward = lines.flatMap((l) => l.onwardTo)
                      const stack = (xs: Array<{ uom: string; qty: number }>, strong = false) => (
                        <div className="space-y-0.5">
                          {xs.map((t) => (
                            <div key={t.uom} className="whitespace-nowrap">
                              <span className={strong ? 'font-semibold' : undefined}>{qtyFmt(t.qty)}</span> <span className="text-xs text-muted-foreground">{t.uom}</span>
                            </div>
                          ))}
                        </div>
                      )
                      // Print is always there; cancel only while nothing has come back.
                      const actions: RowAction[] = [
                        { key: 'print', label: 'View / print', icon: <Printer size={14} />, href: `/print/job-work/${r.challanId}`, newTab: true },
                      ]
                      if (r.orderId) actions.push({ key: 'order', label: `Open ${r.orderNumber}`, icon: <ClipboardList size={14} />, href: `/inventory/job-work/orders/${r.orderId}` })
                      // The e-way bill number often comes after the lorry is booked.
                      if (r.status !== 'CANCELLED' && can('inventory', 'edit'))
                        actions.push({ key: 'transport', label: r.eWayRequired && !r.eWayBillNo ? 'Add e-way bill (needed)' : 'Transport & e-way bill', icon: <Truck size={14} />, onClick: () => setTransport(r) })
                      // Their bill and what they pay for are settled from their charges (Phase 4, D8): the Settle tab, for this job worker.
                      if (r.orderId && r.status !== 'CANCELLED' && r.status !== 'PENDING_APPROVAL' && can('purchase', 'view'))
                        actions.push({
                          key: 'settle',
                          label: `Settle and bill ${r.jobWorkerName}`,
                          icon: <FileText size={14} />,
                          onClick: () => {
                            setSettleWorker(r.jobWorkerId)
                            setView('settle')
                          },
                        })
                      // Each receipt against the challan, once, for one entered by mistake.
                      const receipts = [...new Map(all.flatMap((l) => l.returns ?? []).map((x) => [x.id, x])).values()]
                      if (can('inventory', 'edit'))
                        for (const ret of receipts)
                          actions.push({
                            key: `cancel-${ret.id}`,
                            label: `Cancel receipt ${ret.returnNumber}`,
                            icon: busy === ret.id ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />,
                            onClick: () => void cancelReceipt(r, ret),
                            danger: true,
                            disabled: busy === ret.id,
                          })
                      // A value the sender typed: a manager approves it, and the goods leave.
                      if (r.status === 'PENDING_APPROVAL' && can('inventory', 'approve'))
                        actions.push({
                          key: 'approve',
                          label: 'Approve value — send it',
                          icon: busy === r.challanId ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />,
                          onClick: () => void approve(r),
                          disabled: busy === r.challanId,
                        })
                      // The rest will not come back: close it, written off as lost there.
                      if (open && all.some((l) => l.stillOutQty > 0) && can('inventory', 'approve'))
                        actions.push({
                          key: 'close',
                          label: 'Close — the rest will not come back',
                          icon: busy === r.challanId ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />,
                          onClick: () =>
                            setClosing({
                              id: r.challanId,
                              challanNumber: r.challanNumber,
                              jobWorkerName: r.jobWorkerName,
                              sentByName: r.sentByName,
                              stillOut: all
                                .filter((l) => l.stillOutQty > 0)
                                .map((l) => `${qtyFmt(l.stillOutQty)} ${l.uom} ${l.itemName}`)
                                .join(', '),
                            }),
                          disabled: busy === r.challanId,
                        })
                      if (untouched)
                        actions.push({
                          key: 'cancel',
                          label: r.status === 'PENDING_APPROVAL' ? 'Cancel — do not send' : 'Cancel challan',
                          icon: busy === r.challanId ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />,
                          onClick: () => void cancel(r),
                          danger: true,
                          disabled: busy === r.challanId,
                        })
                      return (
                        <Fragment key={r.challanId}>
                          <tr className={r.status === 'CANCELLED' ? 'opacity-60' : undefined} data-row tabIndex={i === 0 ? 0 : -1}>
                            <td>
                              <button
                                type="button"
                                className="btn-ghost p-1"
                                onClick={toggle}
                                aria-label={`${expanded ? 'Hide' : 'Show'} the items on ${r.challanNumber}`}
                                aria-expanded={expanded}
                                data-row-open
                              >
                                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            </td>
                            <td className="whitespace-nowrap">
                              <a
                                href={`/print/job-work/${r.challanId}`}
                                target="_blank"
                                rel="noreferrer"
                                className="font-mono text-xs font-semibold text-foreground hover:underline"
                                title="Open the printed challan"
                              >
                                {r.challanNumber}
                              </a>
                              {r.purpose === 'REWORK' && <span className="badge-warning ml-1.5">Rework</span>}
                            </td>
                            <td className="whitespace-nowrap text-sm" title={r.sentByName ? `Sent by ${r.sentByName}` : undefined}>
                              {formatDate(r.challanDate)}
                            </td>
                            <td className="whitespace-nowrap text-sm" title={`${r.fromJobWorkerName ?? r.fromWarehouseName} → ${r.toWarehouseName}`}>
                              <div className="max-w-[190px] truncate">{r.jobWorkerName}</div>
                              <div className="max-w-[190px] truncate text-[11px] capitalize text-muted-foreground">{r.process}</div>
                            </td>
                            <td className="whitespace-nowrap text-xs">
                              {r.orderNumber ? (
                                <Link href={`/inventory/job-work/orders/${r.orderId}`} className="font-mono text-[11px] text-foreground hover:underline" title="Open the job work order">
                                  {r.orderNumber}
                                </Link>
                              ) : (
                                <span className="text-muted-foreground">No order</span>
                              )}
                              {(r.moNumber || r.soNumber) && (
                                <div className="mt-1 max-w-[170px] truncate text-[11px] text-muted-foreground" title={`For ${[r.moNumber, r.soNumber].filter(Boolean).join(' · ')}`}>
                                  For {[r.moNumber, r.soNumber].filter(Boolean).join(' · ')}
                                </div>
                              )}
                              {r.reworkOf && (
                                <div className="warn-text mt-1 max-w-[170px] truncate text-[11px] font-medium" title={`Rework of ${r.reworkOf.challanNumber}: pieces that came back on ${r.reworkOf.returnNumber}`}>
                                  Rework of {r.reworkOf.challanNumber}
                                </div>
                              )}
                              {r.sentOnFrom.length > 0 && (
                                <div className="mt-1 max-w-[170px] truncate text-[11px] text-muted-foreground" title={`Sent on from ${r.sentOnFrom.join(', ')}`}>
                                  Sent on from {r.sentOnFrom.join(', ')}
                                </div>
                              )}
                            </td>
                            <td className="min-w-[150px]">
                              <button type="button" className="block w-full text-left hover:text-teal-400" onClick={toggle} title={lines.map((l) => `${l.itemName}${itemShade(l) ? ` (${itemShade(l)})` : ''}`).join('\n')}>
                                <div className="max-w-[180px] truncate text-sm font-medium">{lines.map((l) => l.itemName).join(', ')}</div>
                                <div className="text-[11px] text-muted-foreground">
                                  {lines.length} {lines.length === 1 ? 'item' : 'items'}
                                  {lines.length < r.lineCount && ` of ${r.lineCount}`}
                                </div>
                              </button>
                            </td>
                            <td className="text-right tabular-nums">
                              {stack(sent)}
                              {sentValue > 0 && <div className="text-[11px] text-muted-foreground">{inr(sentValue)}</div>}
                            </td>
                            <td className="text-right tabular-nums">{back.length ? stack(back) : <span className="text-muted-foreground">—</span>}</td>
                            <td className="text-right tabular-nums">
                              {f.out ? (
                                <>
                                  {stack(stillOut, true)}
                                  {f.valueOut > 0 && <div className="text-[11px] text-muted-foreground">{inr(f.valueOut)}</div>}
                                </>
                              ) : r.status === 'CANCELLED' ? (
                                <span className="text-muted-foreground">—</span>
                              ) : r.status === 'PENDING_APPROVAL' ? (
                                <span className="badge-warning whitespace-nowrap">Not sent yet</span>
                              ) : (
                                <span className="text-muted-foreground">0</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap text-xs">
                              {r.expectedBackOn ? formatDate(r.expectedBackOn) : <span className="text-muted-foreground">—</span>}
                              {f.out && (f.due === 'overdue' || f.due === 'soon') && (
                                <div className={`text-[11px] ${f.due === 'overdue' ? 'font-semibold text-rose-500' : f.due === 'soon' ? 'warn-text font-medium' : 'text-muted-foreground'}`}>
                                  {f.due === 'overdue'
                                    ? `${f.daysLate} ${f.daysLate === 1 ? 'day' : 'days'} late`
                                    : f.due === 'soon'
                                      ? f.daysLate === 0
                                        ? 'due today'
                                        : `due in ${-f.daysLate} ${f.daysLate === -1 ? 'day' : 'days'}`
                                      : null}
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap text-xs tabular-nums" title="Section 143: back within a year of first going out, or tax falls due">
                              {f.out ? (
                                <span className={f.gst === 'past' ? 'font-semibold text-rose-500' : f.gst === 'near' ? 'warn-text font-semibold' : 'text-foreground'}>
                                  {!Number.isFinite(f.gstLeft) ? 'No deadline' : f.gstLeft < 0 ? `${-f.gstLeft} days past` : `${f.gstLeft} days left`}
                                </span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap">
                              <span className={STATUS_CLASS[shownStatus(r)]}>{STATUS_LABEL[shownStatus(r)]}</span>
                              {onward.length > 0 && (
                                <div className="max-w-[180px] truncate text-[11px] text-muted-foreground" title={onward.map((x) => `${qtyFmt(x.qty)} to ${x.jobWorkerName} on ${x.challanNumber}`).join('\n')}>
                                  sent on to {[...new Set(onward.map((x) => x.jobWorkerName))].join(', ')}
                                </div>
                              )}
                              {r.bills.length > 0 && (
                                <div className="max-w-[180px] truncate text-[11px] text-muted-foreground" title="The job worker's processing bills">
                                  Billed: {r.bills.map((b) => `${b.billNumber} ${inr(b.totalAmount)}`).join(', ')}
                                </div>
                              )}
                              {r.cancelReason && (
                                <div className="max-w-[160px] truncate text-[11px] text-muted-foreground" title={r.cancelReason}>
                                  {r.cancelReason}
                                </div>
                              )}
                            </td>
                            <td className="border-border bg-card sticky right-0 z-[4] whitespace-nowrap border-l text-right">
                              <div className="flex justify-end gap-1.5">
                                {open && mayReceive && (
                                  <button
                                    type="button"
                                    className="btn-primary h-7 px-2.5 text-xs"
                                    onClick={() => setReceiving({ challanId: r.challanId })}
                                    title="Record what has come back"
                                    aria-label={`Receive back ${r.challanNumber}`}
                                  >
                                    <PackageCheck size={13} /> Receive
                                  </button>
                                )}
                                <ActionMenu label={`Actions for ${r.challanNumber}`} items={actions} />
                              </div>
                            </td>
                          </tr>

                          {expanded && (
                            <tr>
                              <td colSpan={13} className="bg-secondary/40 !p-0">
                                <div className="sticky left-0 px-2 pb-2" style={{ width: '100cqw' }}>
                                  <RowPanel
                                    icon={Truck}
                                    title="Items Sent"
                                    note={`${lines.length} ${lines.length === 1 ? 'item' : 'items'} on ${r.challanNumber} · ${r.fromJobWorkerName ?? r.fromWarehouseName} → ${r.toWarehouseName}${r.sentByName ? ` · sent by ${r.sentByName}` : ''}`}
                                  >
                                    <table className="subtable subtable-grid w-full">
                                      <thead className="sticky top-0 z-10">
                                        <tr>
                                          <th className="text-right">#</th>
                                          <th>Item Code</th>
                                          <th>Item Name</th>
                                          <th>Category</th>
                                          <th>Sub-category</th>
                                          <th>HSN</th>
                                          <th className="text-right" title="The item's GST rate, from the item master. No tax is charged: sending goods for job work is not a supply.">
                                            GST (%)
                                          </th>
                                          <th className="text-right">Quantity Sent</th>
                                          <th>Unit</th>
                                          <th className="text-right">Value</th>
                                          <th className="text-right">Quantity Received</th>
                                          <th className="text-right">Wasted</th>
                                          <th className="text-right">Damaged</th>
                                          <th className="text-right">Pending with Vendor</th>
                                          <th>Receipt No.</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {lines.map((l, k) => (
                                          <tr key={l.id}>
                                            <td className="text-right tabular-nums text-muted-foreground">{k + 1}</td>
                                            <td className="teal-ink whitespace-nowrap font-mono text-xs">{l.itemCode}</td>
                                            <td className="min-w-[180px]">
                                              <Link href={`/inventory/stock/${l.itemId}`} className="font-medium text-foreground hover:text-teal-400">
                                                {l.itemName}
                                              </Link>
                                              {itemShade(l) && <span className="text-muted-foreground"> · {itemShade(l)}</span>}
                                              {l.reworkRound > 0 && <span className="badge-warning ml-1.5">rework round {l.reworkRound}</span>}
                                            </td>
                                            <td className="whitespace-nowrap">{l.mainCategoryName}</td>
                                            <td className="whitespace-nowrap">{l.subCategoryName ?? <span className="text-muted-foreground">—</span>}</td>
                                            <td className="whitespace-nowrap font-mono text-[11px]">{l.hsnCode ?? <span className="text-muted-foreground">—</span>}</td>
                                            <td className="whitespace-nowrap text-right tabular-nums">{l.gstRate != null ? `${l.gstRate}%` : <span className="text-muted-foreground">—</span>}</td>
                                            <td className="text-right font-semibold tabular-nums">{qtyFmt(l.sentQty)}</td>
                                            <td className="text-muted-foreground">{l.uom}</td>
                                            <td className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{l.unitRate > 0 ? inr(l.sentQty * l.unitRate) : '—'}</td>
                                            <td className="whitespace-nowrap text-right tabular-nums">
                                              {l.settledQty ? qtyFmt(l.settledQty) : <span className="text-muted-foreground">—</span>}
                                              {l.madeInto.map((m) => (
                                                <div key={m.itemName} className="text-[11px] text-muted-foreground">
                                                  as {qtyFmt(m.qty)} {m.uom} {m.itemName}
                                                  {itemShade(m) ? ` (${itemShade(m)})` : ''}
                                                </div>
                                              ))}
                                              {l.onwardQty > 0 && (
                                                <div className="text-[11px] text-muted-foreground" title={l.onwardTo.map((x) => `${qtyFmt(x.qty)} to ${x.jobWorkerName} on ${x.challanNumber}`).join('\n')}>
                                                  {qtyFmt(l.onwardQty)} sent on to {[...new Set(l.onwardTo.map((x) => x.jobWorkerName))].join(', ')}
                                                </div>
                                              )}
                                            </td>
                                            <td className="whitespace-nowrap text-right tabular-nums">
                                              {l.wastedQty ? (
                                                <span className="text-rose-500">
                                                  {qtyFmt(l.wastedQty)}
                                                  {l.settledQty > 0 && <span className="text-[10px]"> · {((l.wastedQty / l.settledQty) * 100).toFixed(1)}%</span>}
                                                </span>
                                              ) : (
                                                <span className="text-muted-foreground">—</span>
                                              )}
                                            </td>
                                            <td className="whitespace-nowrap text-right tabular-nums">
                                              {l.damagedQty ? <span className="text-rose-500">{qtyFmt(l.damagedQty)}</span> : <span className="text-muted-foreground">—</span>}
                                            </td>
                                            <td className="whitespace-nowrap text-right tabular-nums">
                                              {l.stillOutQty > 0 ? (
                                                <>
                                                  <span className="font-semibold">{qtyFmt(l.stillOutQty)}</span>
                                                  {fact(l).valueOut > 0 && <div className="text-[11px] text-muted-foreground">{inr(fact(l).valueOut)}</div>}
                                                </>
                                              ) : l.status === 'CANCELLED' || l.status === 'PENDING_APPROVAL' ? (
                                                <span className="text-muted-foreground">—</span>
                                              ) : (
                                                <span className="text-muted-foreground">0</span>
                                              )}
                                            </td>
                                            <td className="whitespace-nowrap text-xs">
                                              {(l.returns ?? []).length ? (
                                                <div className="space-y-0.5">
                                                  {(l.returns ?? []).map((x) =>
                                                    x.receiveNumber ? (
                                                      <a
                                                        key={x.id}
                                                        href={`/print/job-work-receive/${x.receiveNumber}`}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="teal-ink block font-mono text-[11px] hover:underline"
                                                        title={`In ${x.receiveNumber}: print the receive`}
                                                      >
                                                        {x.returnNumber}
                                                      </a>
                                                    ) : (
                                                      <span key={x.id} className="block font-mono text-[11px]">
                                                        {x.returnNumber}
                                                      </span>
                                                    ),
                                                  )}
                                                </div>
                                              ) : (
                                                <span className="text-muted-foreground">—</span>
                                              )}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </RowPanel>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
                </ScrollableTable>
              </div>
            )}
            <Pagination page={page} pages={pages} onPageChange={setPage} />
          </div>
          {/* Sample pieces out with job workers, sent and received on the sample. */}
          <SampleChallans search={search} />
        </>
      )}

      {view === 'dashboard' && (
        <>
          <Highlights items={highlights} />

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {outTile}
            <KpiTile
              icon={Timer}
              tone={TONE.amber}
              label="Average days out"
              value={figures.challansOut ? `${avgDaysOut} days` : '—'}
              sub={figures.challansOut ? `across ${figures.challansOut} open ${figures.challansOut === 1 ? 'challan' : 'challans'}` : 'nothing out at the moment'}
            />
            <KpiTile
              icon={Send}
              tone={TONE.blue}
              label="Sent out"
              value={inr(figures.sentValue)}
              sub={figures.challans ? `${qtyLine(figures.sentQty, 2)} · ${figures.challans} ${figures.challans === 1 ? 'challan' : 'challans'}` : 'nothing sent in this period'}
            />
            <KpiTile
              icon={Recycle}
              tone={TONE.violet}
              label="Waste rate"
              value={figures.wastePct ? `${figures.wastePct.toFixed(1)}%` : '0%'}
              valueClass={figures.wastePct > 5 ? 'text-rose-500' : 'text-foreground'}
              sub={`${inr(figures.wasteValue)} of ${inr(figures.settledValue)} settled back`}
            />
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <DashCard className="lg:col-span-2" icon={LineChart} title="Sent and back over time" hint="Value sent out, and value settled by returns. Click a bar to see that period.">
              <SentBackTrend
                data={trend}
                onPick={(f, t) => {
                  setFrom(f)
                  setTo(t)
                  setPreset('custom')
                }}
              />
            </DashCard>
            <DashCard icon={Target} title="Against the due-back date" hint="What is still out, by value. Click to filter.">
              <DueDonut data={dueSlices} picked={picked.due ?? []} onPick={(k) => toggleOne('due', k)} />
            </DashCard>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <DashCard icon={Users} title="Out by job worker" hint="Value still with each unit, late part in red. Click to filter.">
              <WorkerBars data={workers} picked={picked.worker ?? []} onPick={(id) => toggleOne('worker', id)} />
            </DashCard>
            <DashCard icon={Hourglass} title="How long it has been out" hint="Value still out, by days since the challan">
              <DaysOutBars data={ageing} />
            </DashCard>
            <DashCard icon={PieIcon} title="By kind of work" hint="Value sent for each process. Click to filter.">
              <ProcessPie data={processes} picked={picked.process ?? []} onPick={(v) => toggleOne('process', v)} />
            </DashCard>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <DashCard icon={ShieldAlert} title="GST one-year clock" hint="Inputs must be back within a year of the challan, or tax falls due">
              <GstClock data={gstClock} />
            </DashCard>
            <DashCard icon={Recycle} title="Waste by job worker" hint="Share of what came back that was lost. Over 5% in red.">
              <WasteColumns data={waste} />
            </DashCard>
            <DashCard icon={Layers} title="Still out, by category" hint="Quantity for each unit, and value. Click to filter.">
              {byCategory.length === 0 ? (
                <p className="py-16 text-center text-xs text-muted-foreground">Nothing is out at the moment.</p>
              ) : (
                <div className="space-y-3">
                  {byCategory.map((c) => {
                    const top = byCategory[0].value || 1
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleOne('category', c.id)}
                        className={`block w-full text-left transition-colors hover:text-primary ${picked.category?.includes(c.id) ? 'font-semibold' : ''}`}
                      >
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="truncate text-foreground">{c.name}</span>
                          <span className="shrink-0 font-semibold tabular-nums text-foreground">{inr(c.value)}</span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                          <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(3, (c.value / top) * 100)}%` }} />
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {c.qty.map((q) => (
                            <span key={q.uom} className="rounded bg-secondary px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                              {qtyFmt(q.qty)} {q.uom}
                            </span>
                          ))}
                          <span className="px-1 py-0.5 text-[10px] text-muted-foreground">{c.lines} lines</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </DashCard>
          </div>

          {/* Who to ring today. */}
          <div className="glass-card overflow-hidden rounded-xl p-0">
            <div className="flex items-start gap-3 px-5 pt-5">
              <span className="bg-primary/10 text-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
                <AlarmClock size={16} />
              </span>
              <div>
                <h3 className="text-[15px] font-semibold leading-tight text-foreground">Needs chasing</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">Challans late, due within a week, or within {thr.gstWarnDays} days of the GST limit</p>
              </div>
            </div>
            {chase.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-muted-foreground">Nothing to chase. Everything out is on time.</p>
            ) : (
              <ScrollableTable className="mt-2">
                <table className="data-table table-compact min-w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th className="whitespace-nowrap">Challan</th>
                      <th className="whitespace-nowrap">Job worker</th>
                      <th className="whitespace-nowrap">Work</th>
                      <th className="whitespace-nowrap">Still out</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Value</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Days out</th>
                      <th className="whitespace-nowrap">Due back</th>
                      <th className="whitespace-nowrap">GST limit</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {chase.map((c) => (
                      <tr key={c.r.challanId}>
                        <td className="whitespace-nowrap">
                          <a
                            href={`/print/job-work/${c.r.challanId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-xs font-semibold text-teal-400 hover:underline"
                            title="Open the printed challan"
                          >
                            {c.r.challanNumber}
                          </a>
                        </td>
                        <td className="text-sm">{c.r.jobWorkerName}</td>
                        <td className="text-xs capitalize">{c.r.process}</td>
                        <td className="text-xs tabular-nums">{qtyLine(c.qty)}</td>
                        <td className="text-right text-sm font-semibold tabular-nums">{inr(c.value)}</td>
                        <td className="text-right text-sm tabular-nums">{c.daysOut}</td>
                        <td className="whitespace-nowrap text-xs">
                          {c.r.expectedBackOn ? formatDate(c.r.expectedBackOn) : '—'}
                          {c.due === 'overdue' && <div className="text-[10px] font-semibold text-rose-500">{c.daysLate} days late</div>}
                          {c.due === 'soon' && <div className="text-[10px] text-amber-500">{c.daysLate === 0 ? 'due today' : `due in ${-c.daysLate} days`}</div>}
                        </td>
                        <td className={`whitespace-nowrap text-xs tabular-nums ${c.gstLeft < 0 ? 'font-semibold text-rose-500' : c.gstLeft <= thr.gstWarnDays ? 'font-semibold text-amber-500' : 'text-muted-foreground'}`}>
                          {!Number.isFinite(c.gstLeft) ? 'No deadline' : c.gstLeft < 0 ? `${-c.gstLeft} days past` : `${c.gstLeft} days left`}
                        </td>
                        <td className="whitespace-nowrap text-right">
                          <div className="flex justify-end gap-1.5">
                            {mayReceive && (
                              <button
                                type="button"
                                className="btn-primary h-7 px-2.5 text-xs"
                                onClick={() => setReceiving({ challanId: c.r.challanId })}
                                title="Record what has come back"
                                aria-label={`Receive back ${c.r.challanNumber}`}
                              >
                                <PackageCheck size={13} /> Receive back
                              </button>
                            )}
                            <ActionMenu
                              label={`Actions for ${c.r.challanNumber}`}
                              items={[
                                { key: 'print', label: 'View / print', icon: <Printer size={14} />, href: `/print/job-work/${c.r.challanId}`, newTab: true },
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollableTable>
            )}
          </div>
        </>
      )}

      {closing && (
        <CloseByHandDialog
          challan={closing}
          onClose={() => setClosing(null)}
          onSaved={(msg) => {
            setClosing(null)
            setMessage(msg)
            void load()
          }}
        />
      )}

      {transport && (
        <TransportDialog
          challanNumber={transport.challanNumber}
          eWayNote={transport.eWayReason}
          initial={{
            vehicleNo: transport.vehicleNo,
            transporter: transport.transporter,
            lrNumber: transport.lrNumber,
            lrDate: transport.lrDate,
            eWayBillNo: transport.eWayBillNo,
            eWayBillDate: transport.eWayBillDate,
          }}
          saveUrl={`/inventory/job-work/${transport.challanId}/transport`}
          onClose={() => setTransport(null)}
          onSaved={(msg) => {
            setTransport(null)
            setMessage(msg)
            void load()
          }}
        />
      )}

      {makingOrder && (
        <JobWorkOrderDialog
          onClose={() => setMakingOrder(false)}
          onSaved={(_o, msg) => {
            setMakingOrder(false)
            setMessage(msg)
            setOrdersTick((n) => n + 1)
          }}
        />
      )}
      {sending && (
        <SendJobWorkDialog
          onClose={() => setSending(false)}
          onSaved={(msg, out) => {
            setSending(false)
            setMessage(msg)
            if (out) setOutward(out)
            void load()
          }}
        />
      )}

      {/* By job worker. From a challan's row its job worker comes picked; a challan made before orders keeps its own form. */}
      {receiving && (!receiving.challanId || receivingLines.length > 0) && (
        <ReceiveJobWorkDialog
          challan={
            receiving.challanId && receivingLines.length
              ? {
                  id: receiving.challanId,
                  challanNumber: receivingLines[0].challanNumber,
                  process: receivingLines[0].process,
                  jobWorker: { id: receivingLines[0].jobWorkerId, name: receivingLines[0].jobWorkerName },
                  fromWarehouse: { id: receivingLines[0].fromWarehouseId, name: receivingLines[0].fromWarehouseName },
                  lines: receivingLines.map((l) => ({
                    id: l.id,
                    qty: l.sentQty,
                    outstanding: l.stillOutQty,
                    item: { id: l.itemId, name: l.itemName, uom: { symbol: l.uom }, designNo: l.designNo, color: l.color, styleId: l.styleId },
                  })),
                }
              : undefined
          }
          sentFrom={sentFrom}
          onClose={() => setReceiving(null)}
          onSaved={(msg, stickers) => {
            setReceiving(null)
            setMessage(msg)
            if (stickers) setInward(stickers)
            reloadAll()
          }}
        />
      )}
      {outward && (
        <OutwardStickers
          source={outward}
          onClose={() => setOutward(null)}
          onDone={(m) => {
            setOutward(null)
            setMessage(m)
          }}
        />
      )}
      {inward && (
        <StickersReady
          source={inward}
          onClose={() => setInward(null)}
          onDone={(m) => {
            setInward(null)
            setMessage(m)
          }}
        />
      )}
    </div>
  )
}

// useSearchParams needs a Suspense boundary or the route opts out of static rendering.
export default function JobWorkPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
      <JobWorkScreen />
    </Suspense>
  )
}
