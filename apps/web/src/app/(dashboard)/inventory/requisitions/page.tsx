'use client'

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  Plus, Search, RefreshCw, AlertCircle, Check, X, PackageCheck, ChevronDown, ChevronRight, Ban, Printer, FileText,
  Download, Loader2, CalendarDays, Hourglass, ShoppingCart, AlarmClock, List, Lock, Undo2, ThumbsUp, Factory } from 'lucide-react'
import { api, ApiError, can, currentUser, type Paginated } from '@/lib/api'
import { indexRequisitions, searchRequisitions } from '@/lib/requisitionSearch'
import { RequisitionDialog } from '@/components/inventory/RequisitionDialog'
import { ProcessDialog, type ProcessTab } from '@/components/inventory/ProcessDialog'
import { approvalOf, approvedLines, waitingLines, type Approval } from '@/components/inventory/processPlan'
import { BulkRequisitionDialog, type BulkAction } from '@/components/inventory/BulkRequisitionDialog'
import { ReservationsView } from '@/components/inventory/ReservationsView'
import { IndentsView } from '@/components/inventory/IndentsView'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { FilterMenu, type FilterChoice } from '@/components/masters/FilterMenu'
import { KpiTile, TONE } from '@/components/dashboard/DashKit'
import { Pagination } from '@/components/tables/Pagination'
import { RowPanel } from '@/components/tables/RowPanel'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { FloorReturnDialog } from '@/components/inventory/FloorReturnDialog'
import { formatDate, itemsPreview } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { StickersReady } from '@/components/packages/StickersReady'
import { OutwardStickers } from '@/components/packages/OutwardStickers'
import type { OutwardRef } from '@/components/packages/packageTypes'
import { BrandTag } from '@/components/sales/brand'
import { isAdminRole } from '@/lib/access'
import { itemShade, itemShadeCols, type ShadeFields } from '@/lib/items'

/**
 * Material requisitions: asked for, allowed, handed over.
 *
 * Three states rather than two, because "approved" and "issued" are genuinely
 * different days in a mill. A requisition approved on Monday and still sitting
 * unissued on Thursday is a cutting room waiting, and lumping it in with the
 * ones already collected would hide that completely.
 *
 * The list is filtered on the screen, like job work and customer material: the
 * whole set is small, and a filter can then say how many each choice leaves.
 */

interface Line {
  id: string
  requestedQty: string | number
  issuedQty: string | number
  /** Came back from the floor unused. */
  returnedQty?: string | number
  /** Off the rack, or to be bought. Absent on rows written before the choice
      existed, which all meant the rack. */
  fulfilment?: 'FROM_STOCK' | 'PURCHASE'
  /** How much of the line the store decided to buy. Null on lines decided before it could be set. */
  purchaseQty?: string | number | null
  purpose: string | null
  item: ShadeFields & {
    id: string
    code: string
    name: string
    uom: { symbol: string }
    category?: { name: string; parent: { name: string } | null } | null
  }
  warehouse: { id: string; name: string }
  ownership?: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomer?: { id: string; name: string } | null
  /** Stock held on the rack for this line. */
  reservations?: Array<{ id: string; warehouseId: string; qty: string | number }>
  /** What this line could take from the stores now: our stock less what others reserved, or the customer's stock. */
  available?: number
  /** The garment style it is for, when given. */
  styleNo?: string | null
  /** Each material approved, waiting or refused on its own (29 Dec 2026). */
  approval?: Approval
  decidedBy?: { id: string; name: string } | null
  decidedAt?: string | null
  refuseReason?: string | null
}

interface Requisition {
  id: string
  mrNumber: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  requestDate: string
  requiredDate: string | null
  issuedAt: string | null
  rejectionReason: string | null
  notes: string | null
  department: { id: string; name: string; code?: string }
  raisedBy: { id: string; name: string } | null
  approvedBy: { id: string; name: string } | null
  /** The sales order the material is for, and its customer. */
  so?: { id: string; soNumber: string; customer: { id: string; name: string } } | null
  /** The manufacturing order it was raised from, when it was. */
  mo?: { id: string; moNumber: string; brand?: { name: string; type: string } | null } | null
  issuedBy: { id: string; name: string } | null
  /** Cancelled, or closed with part still owed: nothing more is issued. */
  closedAt: string | null
  closeReason: string | null
  closedBy: { id: string; name: string } | null
  lines: Line[]
}

const dayKey = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000)

/** Something from the store is still owed on it, and some has been handed over. */
const partlyIssued = (mr: Requisition) =>
  mr.lines.some((l) => Number(l.issuedQty) > 0) &&
  mr.lines.some((l) => Number(l.issuedQty) < Number(l.requestedQty))

/** How much of a line is to be bought; the whole line where it was marked before a quantity could be set. */
const buyQtyOf = (l: Line) =>
  l.purchaseQty !== null && l.purchaseQty !== undefined
    ? Number(l.purchaseQty)
    : // Only marked "buy": what is still owed, not the whole line again.
      l.fulfilment === 'PURCHASE'
      ? Math.max(0, Number(l.requestedQty) - Number(l.issuedQty))
      : 0

const qtyFmt = (v: number) =>
  v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })

/**
 * Where a requisition stands. One word each, in the order they happen, so the
 * status filter and the figures read the same as the badge on the row.
 */
type StageKey = 'approval' | 'arrived' | 'handover' | 'split' | 'partly' | 'purchase' | 'issued' | 'closed' | 'cancelled' | 'refused'

const STAGE: Record<StageKey, { label: string; cls: string; who: string }> = {
  approval: { label: 'Waiting for approval', cls: 'badge-warning', who: 'Approver' },
  arrived: { label: 'Arrived — ready to issue', cls: 'badge-success', who: 'Store' },
  handover: { label: 'Pending', cls: 'badge-info', who: 'Store' },
  split: { label: 'Part to issue, rest with buyer', cls: 'badge-info', who: 'Store' },
  partly: { label: 'Partially issued', cls: 'badge-warning', who: 'Store' },
  purchase: { label: 'Waiting for purchase', cls: 'badge-info', who: 'Buyer' },
  issued: { label: 'Fully issued', cls: 'badge-success', who: '' },
  closed: { label: 'Closed — part issued', cls: 'badge-neutral', who: '' },
  cancelled: { label: 'Cancelled', cls: 'badge-neutral', who: '' },
  refused: { label: 'Refused', cls: 'badge-danger', who: '' },
}
const STAGE_ORDER = Object.keys(STAGE) as StageKey[]
/** Still somebody's to do. */
const OPEN_STAGES: StageKey[] = ['approval', 'arrived', 'handover', 'split', 'partly', 'purchase']

function stageKey(mr: Requisition): StageKey {
  if (mr.closedAt) return mr.lines.some((l) => Number(l.issuedQty) > 0) ? 'closed' : 'cancelled'
  if (mr.status === 'REJECTED') return 'refused'
  if (mr.status === 'PENDING') return 'approval'
  if (mr.issuedAt) return 'issued'
  // The store's part is its approved materials (29 Dec 2026: a status on each material).
  const owedLines = approvedLines(mr).filter((l) => Number(l.issuedQty) < Number(l.requestedQty))
  // Every approved one handed over and some still waiting: the approver's move.
  if (!owedLines.length && waitingLines(mr).length) return 'approval'
  // Everything still owed is on the indent: the next move is the buyer's.
  if (owedLines.length && owedLines.every((l) => buyQtyOf(l) >= Number(l.requestedQty) - Number(l.issuedQty) - 1e-9))
    // Bought, and some of it is now in the store: the store's move, not the buyer's.
    return owedLines.some((l) => (l.available ?? 0) > 0) ? 'arrived' : 'purchase'
  if (partlyIssued(mr)) return 'partly'
  // Some of it is in the store to give now and the rest is on the indent: the
  // store's move first, and the badge says the buyer has the rest.
  return owedLines.some((l) => buyQtyOf(l) > 0) ? 'split' : 'handover'
}

/**
 * What happens next, and who has to do it, in a sentence.
 *
 * The status on its own was not enough. "Waiting for approval" is true, but it
 * leaves the person who raised it looking for a button that is deliberately not
 * there — so this says whose move it is and where they make it.
 */
function nextStep(mr: Requisition, key: StageKey, isMine: boolean, iApproved: boolean, admin: boolean): string | undefined {
  switch (key) {
    case 'closed':
    case 'cancelled':
      return `${mr.closeReason ?? ''}${mr.closedBy ? ` — ${mr.closedBy.name}` : ''}` || undefined
    case 'approval':
      return isMine
        ? admin
          ? 'You raised it. As admin you can approve it yourself, or leave it for someone else.'
          : 'You raised it, so somebody else has to approve it — on this screen or from the dashboard.'
        : 'Yours to approve or refuse.'
    case 'arrived':
      return 'The goods bought for it have come in and are in the store. Press Process to issue them.'
    case 'purchase':
      return `${mr.lines.some((l) => Number(l.issuedQty) > 0) ? 'Part issued; the rest' : 'What is owed'} is on the indent for the buyer. When it arrives on a goods receipt, press Process to issue it.`
    case 'partly': {
      const full = mr.lines.filter((l) => Number(l.issuedQty) >= Number(l.requestedQty)).length
      return `${full} of ${mr.lines.length} ${mr.lines.length === 1 ? 'line' : 'lines'} issued in full. Press Process to issue the rest, or close it if it is no longer wanted.`
    }
    case 'split':
      return 'Part of it is in the store to issue now; the rest is on the indent for the buyer. Press Process to issue what is here.'
    case 'handover':
      // Raised, approved and issued by three different people (the Admin may
      // do all three), so the two who have had their say are told whose turn it is.
      return (isMine || iApproved) && !admin
        ? `You ${isMine ? 'raised' : 'approved'} it, so somebody else in the store issues it. You can still press Process to reserve or buy.`
        : 'Press Process to issue it, reserve it, or buy what is short.'
    default:
      return undefined
  }
}

/**
 * Asked, issued and still owed, per unit. Metres and pieces are never added
 * together; a requisition for both shows both. Lines to be bought are owed by
 * the buyer, not the store, so they are counted apart.
 */
function qtyByUnit(lines: Line[]) {
  const m = new Map<string, { uom: string; asked: number; issued: number; owed: number; toBuy: number }>()
  for (const l of lines) {
    const u = l.item.uom.symbol
    const cur = m.get(u) ?? { uom: u, asked: 0, issued: 0, owed: 0, toBuy: 0 }
    const asked = Number(l.requestedQty)
    const issued = Number(l.issuedQty)
    cur.asked += asked
    cur.issued += issued
    cur.owed += Math.max(0, asked - issued)
    cur.toBuy += buyQtyOf(l)
    m.set(u, cur)
  }
  return [...m.values()]
}

type UnitGroup = ReturnType<typeof qtyByUnit>[number]

/** The item panel's columns, as shares of the row, so the table fits the panel it opens in. */
const ITEM_COLS = [
  { label: 'Item', width: '17%' },
  // A fabric's own design and colour: same-name items told apart.
  { label: 'Design No.', width: '7%' },
  { label: 'Colour', width: '7%' },
  { label: 'Code', width: '8%' },
  { label: 'Style no.', width: '7%' },
  { label: 'What for', width: '8%' },
  { label: 'In stock', width: '8%', numeric: true },
  { label: 'Asked', width: '7%', numeric: true },
  { label: 'Issued', width: '8%', numeric: true },
  { label: 'Reserved', width: '8%', numeric: true },
  { label: 'Buying', width: '7%', numeric: true },
  { label: 'Still needed', width: '8%', numeric: true },
]

/** An item's name with its design no. and colour, for one-line lists and hints. */
const itemText = (i: ShadeFields & { name: string }) => {
  const shade = itemShade(i)
  return shade ? `${i.name} (${shade})` : i.name
}
/** One figure per unit on one line: "1,000 mtr · 250 pcs", or null when all are nil. */
const unitLine = (groups: UnitGroup[], pick: (g: UnitGroup) => number) => {
  const parts = groups
    .map((g) => ({ uom: g.uom, v: pick(g) }))
    .filter((g) => g.v > 0)
    .map((g) => `${qtyFmt(g.v)} ${g.uom}`)
  return parts.length ? parts.join(' · ') : null
}

/** When it is wanted by, against today. Only an open requisition can be late. */
type NeedKey = 'late' | 'soon' | 'later' | 'nodate' | 'done'
const NEED_LABEL: Record<NeedKey, string> = {
  late: 'Past the needed-by date',
  soon: 'Needed within 3 days',
  later: 'Needed later',
  nodate: 'No date given',
  done: 'Finished',
}

function presetRange(p: string): { from: string; to: string } {
  const now = new Date()
  const today = dayKey(now)
  const back = (days: number) => dayKey(new Date(now.getTime() - days * 86400000))
  switch (p) {
    case 'today':
      return { from: today, to: today }
    case '7d':
      return { from: back(6), to: today }
    case '30d':
      return { from: back(29), to: today }
    case 'month':
      return { from: `${today.slice(0, 8)}01`, to: today }
    case 'fy': {
      const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0)
      return { from: `${y}-04-01`, to: today }
    }
    default:
      return { from: '', to: '' }
  }
}

const PRESETS = [
  { key: 'all', label: 'All time' },
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: 'month', label: 'This month' },
  { key: 'fy', label: 'This FY' },
]

const PAGE = 50

type FilterKey = 'stage' | 'department' | 'raisedBy' | 'store' | 'category' | 'need'

export default function RequisitionsPage() {
  return (
    <Suspense>
      <RequisitionsScreen />
    </Suspense>
  )
}

function RequisitionsScreen() {
  // Two tabs: the requisitions themselves, and the stock held for them.
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  type View = 'list' | 'indents' | 'reservations'
  const asked = params.get('view')
  const view: View = asked === 'reservations' || asked === 'indents' ? asked : 'list'
  const setView = (v: View) => {
    const next = new URLSearchParams(params.toString())
    if (v !== 'list') next.set('view', v)
    else next.delete('view')
    const qs = next.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }

  const me = currentUser()
  // The Admin may approve a requisition they raised themselves; the server says the same.
  const admin = isAdminRole(me?.role)

  const [rows, setRows] = useState<Requisition[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedSearch(search), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const changeSearch = (value: string) => {
    setSearch(value)
    if (!value.trim()) setAppliedSearch('')
  }
  // Arriving from a manufacturing order, which links to its requisitions by number.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q')
    if (q) {
      setSearch(q)
      setAppliedSearch(q)
    }
  }, [])
  const [picked, setPicked] = useState<Partial<Record<FilterKey, string[]>>>({})
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [preset, setPreset] = useState('all')
  const [page, setPage] = useState(1)

  const [open, setOpen] = useState<string | null>(null)
  const [dialog, setDialog] = useState(false)
  // The requisition being handed over, and the one a reason is being asked for.
  const [fulfilling, setFulfilling] = useState<Requisition | null>(null)
  /**
   * "Process all" on an MO's group: the requisitions to move between, by id,
   * each opened in the ordinary Process window in turn. Read back from the
   * list, so after each issue the figures in the switcher are fresh.
   */
  const [fulfilGroup, setFulfilGroup] = useState<string[] | null>(null)
  const [processTab, setProcessTab] = useState<ProcessTab>('issue')
  // Bumped after a save, so the Indents and Reservations tabs read again.
  const [saved, setSaved] = useState(0)
  const [asking, setAsking] = useState<{ mr: Requisition; kind: 'reject' | 'close' } | null>(null)
  const [returning, setReturning] = useState<Requisition | null>(null)
  // ?return=<id>: from a sales order's cancellation, to record its unused material coming back.
  const returnAsked = params.get('return')
  // ?open=<id>: from a manufacturing order's own Requisitions list, straight to that one.
  const openAsked = params.get('open')
  // ?process=<id>: the Process window reopens here after a refresh — kept live
  // (never stripped) while it is open, unlike `open`, `return` and `q` above,
  // which are a one-time arrival and spent the moment they are read.
  const processAsked = params.get('process')
  const consumedProcess = useRef<string | null>(null)
  // ?q=<text>: a search already typed elsewhere (an order's own number, say) — "Open all in Inventory".
  const qAsked = params.get('q')
  /** Stock that just went out: its labels, and the packages it came from. */
  const [outward, setOutward] = useState<OutwardRef | null>(null)
  /** Several requisitions taken through one step together. */
  const [bulk, setBulk] = useState<BulkAction | null>(null)
  /** One requisition's Approve (29 Dec 2026, the owner): the Approve window for it, to approve all or only some of it. */
  const [approveOne, setApproveOne] = useState<Requisition | null>(null)
  /** The requisitions of one MO (or sales order) taken through one step together, from its group header. */
  const [orderBulk, setOrderBulk] = useState<{ action: BulkAction; mrs: Requisition[] } | null>(null)
  /** A return from the floor just saved: stickers for what came back, ready to print. */
  const [inward, setInward] = useState<InwardRef | null>(null)

  const today = dayKey(new Date())

  const latest = useRef(0)
  const load = useCallback(async () => {
    const id = ++latest.current
    setLoading(true)
    setError(null)
    try {
      // Every requisition, a page of 200 at a time: the filters and their counts work on the whole set.
      const all: Requisition[] = []
      for (let p = 1; ; p++) {
        const res = await api.get<Paginated<Requisition>>(`/inventory/requisitions?limit=200&page=${p}`)
        if (id !== latest.current) return
        all.push(...res.data)
        if (p >= res.pagination.pages) break
      }
      if (id !== latest.current) return
      setRows(all)
    } catch (err) {
      if (id !== latest.current) return
      // The server already says exactly what is wrong and, for a plain
      // permission gap, what to do about it (Settings → People) — a
      // generic line here only hid that and left the real cause a guess.
      setError(err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?')
      setRows([])
    } finally {
      if (id === latest.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Opened to record a return: once the requisitions are in, its return window opens, and the link is spent.
  useEffect(() => {
    if (!returnAsked || !rows.length) return
    const mr = rows.find((r) => r.id === returnAsked)
    if (mr) setReturning(mr)
    const next = new URLSearchParams(params.toString())
    next.delete('return')
    router.replace(next.toString() ? `${pathname}?${next}` : pathname)
  }, [returnAsked, rows, params, pathname, router])

  useEffect(() => {
    if (!openAsked || !rows.length) return
    const mr = rows.find((r) => r.id === openAsked)
    if (mr) {
      // Narrowed to just this one, so it's on the first page whatever else is filtered or sorted.
      setOpen(mr.id)
      setSearch(mr.mrNumber)
      setAppliedSearch(mr.mrNumber)
    }
    const next = new URLSearchParams(params.toString())
    next.delete('open')
    router.replace(next.toString() ? `${pathname}?${next}` : pathname)
  }, [openAsked, rows, params, pathname, router])

  // Arriving (or refreshing) with ?process=<id>: open straight to it. Guarded
  // by a ref, not just `processAsked`, so a later save — which reloads `rows` —
  // never reopens a window the person has since closed.
  useEffect(() => {
    if (!processAsked || !rows.length || consumedProcess.current === processAsked) return
    const mr = rows.find((r) => r.id === processAsked)
    if (mr) {
      consumedProcess.current = processAsked
      setProcessTab('issue')
      setFulfilling(mr)
    }
  }, [processAsked, rows])

  // Keeps ?process= matching the Process window's own open/closed state, from
  // every place that opens it — so a refresh always lands back on it, and
  // closing it always clears the address.
  useEffect(() => {
    // Arrived with ?process= and the list not read yet: kept, so the window still opens once it is (28 Dec 2026).
    if (!fulfilling && processAsked && consumedProcess.current !== processAsked) return
    const next = new URLSearchParams(params.toString())
    if (fulfilling) next.set('process', fulfilling.id)
    else next.delete('process')
    const qs = next.toString()
    if (qs === params.toString()) return
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
    // Only when the window itself opens or closes — not on every address change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fulfilling, pathname, router])

  useEffect(() => {
    if (!qAsked) return
    setSearch(qAsked)
    setAppliedSearch(qAsked)
    const next = new URLSearchParams(params.toString())
    next.delete('q')
    router.replace(next.toString() ? `${pathname}?${next}` : pathname)
    // Once, from the address it opened with — not whenever `params` or the others change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setPage(1)
  }, [appliedSearch, picked, from, to])

  /* ── what each row is, worked out once ── */
  const facts = useMemo(() => {
    const m = new Map<string, { stage: StageKey; need: NeedKey; daysLate: number; groups: UnitGroup[]; waiting: number }>()
    for (const mr of rows) {
      const stage = stageKey(mr)
      // Materials still waiting for approval, on a part approved requisition as well as a new one.
      const waiting = waitingLines(mr).length
      const due = mr.requiredDate ? dayKey(mr.requiredDate) : null
      const daysLate = due ? daysBetween(due, today) : 0
      const need: NeedKey = !OPEN_STAGES.includes(stage)
        ? 'done'
        : !due
          ? 'nodate'
          : daysLate > 0
            ? 'late'
            : daysLate >= -3
              ? 'soon'
              : 'later'
      m.set(mr.id, { stage, need, daysLate, groups: qtyByUnit(mr.lines), waiting })
    }
    return m
  }, [rows, today])
  const fact = (mr: Requisition) => facts.get(mr.id)!

  /** The values a row has for each filter; a requisition can draw on several stores and categories. */
  const valuesOf: Record<FilterKey, (mr: Requisition) => string[]> = useMemo(
    () => ({
      stage: (mr) => {
        const f = facts.get(mr.id)
        return f && f.waiting > 0 && f.stage !== 'approval' ? [f.stage, 'approval'] : [f?.stage ?? 'issued']
      },
      department: (mr) => [mr.department.id],
      raisedBy: (mr) => [mr.raisedBy?.id ?? 'none'],
      store: (mr) => [...new Set(mr.lines.map((l) => l.warehouse.id))],
      category: (mr) => [...new Set(mr.lines.map((l) => l.item.category?.parent?.name ?? l.item.category?.name ?? 'none'))],
      need: (mr) => [facts.get(mr.id)?.need ?? 'done'],
    }),
    [facts],
  )

  const FILTERS: Array<{ key: FilterKey; label: string; labelOf: (mr: Requisition, value: string) => string; order?: string[] }> = [
    { key: 'stage', label: 'Status', labelOf: (_, v) => STAGE[v as StageKey].label, order: STAGE_ORDER },
    { key: 'department', label: 'Department', labelOf: (mr) => mr.department.name },
    { key: 'raisedBy', label: 'Raised by', labelOf: (mr) => mr.raisedBy?.name ?? 'Not recorded' },
    { key: 'store', label: 'Store', labelOf: (mr, v) => mr.lines.find((l) => l.warehouse.id === v)?.warehouse.name ?? v },
    { key: 'category', label: 'Category', labelOf: (_, v) => (v === 'none' ? 'No category' : v) },
    { key: 'need', label: 'Needed by', labelOf: (_, v) => NEED_LABEL[v as NeedKey], order: Object.keys(NEED_LABEL) },
  ]

  const searchIndex = useMemo(
    () => indexRequisitions(rows, (mr) => STAGE[facts.get(mr.id)!.stage].label),
    [rows, facts],
  )
  const matchingIds = useMemo(() => searchRequisitions(searchIndex, appliedSearch), [searchIndex, appliedSearch])
  const matchesSearch = useCallback(
    (mr: Requisition) => matchingIds.has(mr.id),
    [matchingIds],
  )
  const inPeriod = useCallback(
    (mr: Requisition) => {
      const d = dayKey(mr.requestDate)
      return (!from || d >= from) && (!to || d <= to)
    },
    [from, to],
  )

  /** Whether a row passes every filter except `skip` (a filter never narrows its own counts). */
  const passes = useCallback(
    (mr: Requisition, skip?: FilterKey) =>
      inPeriod(mr) &&
      matchesSearch(mr) &&
      (Object.entries(picked) as Array<[FilterKey, string[]]>).every(
        ([k, values]) => k === skip || !values?.length || valuesOf[k](mr).some((v) => values.includes(v)),
      ),
    [picked, matchesSearch, inPeriod, valuesOf],
  )

  const shown = useMemo(() => rows.filter((mr) => passes(mr)), [rows, passes])

  const choicesFor = (key: FilterKey): FilterChoice[] | undefined => {
    if (loading && !rows.length) return undefined
    const def = FILTERS.find((f) => f.key === key)!
    const labels = new Map<string, string>()
    const counts = new Map<string, number>()
    for (const mr of rows) {
      const ok = passes(mr, key)
      for (const v of valuesOf[key](mr)) {
        if (!labels.has(v)) labels.set(v, def.labelOf(mr, v))
        if (ok) counts.set(v, (counts.get(v) ?? 0) + 1)
      }
    }
    const rank = (v: string) => (def.order ? def.order.indexOf(v) : 0)
    return [...labels.entries()]
      .map(([value, label]) => ({ value, label, count: counts.get(value) ?? 0 }))
      .sort((a, b) =>
        def.order
          ? rank(a.value) - rank(b.value)
          : a.value === 'none'
            ? 1
            : b.value === 'none'
              ? -1
              : a.label.localeCompare(b.label),
      )
  }

  const setFilter = (key: FilterKey, values: string[]) => setPicked((p) => ({ ...p, [key]: values }))
  const sameAs = (a: string[] | undefined, b: string[]) => (a?.length ?? 0) === b.length && b.every((v) => a?.includes(v))
  const toggleTo = (key: FilterKey, values: string[]) =>
    setPicked((p) => ({ ...p, [key]: sameAs(p[key], values) ? [] : values }))
  const isSet = (key: FilterKey, values: string[]) => sameAs(picked[key], values)

  const chips = FILTERS.flatMap((f) => {
    const values = picked[f.key] ?? []
    if (!values.length) return []
    const choices = choicesFor(f.key) ?? []
    return values.map((v) => ({ key: f.key, value: v, text: `${f.label}: ${choices.find((c) => c.value === v)?.label ?? '…'}` }))
  })
  const narrowed = chips.length > 0 || !!appliedSearch.trim() || !!from || !!to
  const clearAll = () => {
    setPicked({})
    changeSearch('')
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

  /* ── the figures: each counts what the other filters leave, so a tile never hides itself ── */
  const figures = useMemo(() => {
    const byStage = rows.filter((mr) => passes(mr, 'stage'))
    const inStage = (keys: StageKey[]) => byStage.filter((mr) => keys.includes(fact(mr).stage) || (keys.includes('approval') && fact(mr).waiting > 0))
    const approval = inStage(['approval'])
    const handover = inStage(['arrived', 'handover', 'split', 'partly'])
    const purchase = inStage(['purchase'])
    const late = rows.filter((mr) => passes(mr, 'need') && fact(mr).need === 'late')
    // Totals per unit across the requisitions, never adding metres to pieces.
    const sum = (rs: Requisition[], pick: (g: UnitGroup) => number) => {
      const m = new Map<string, number>()
      for (const g of rs.flatMap((mr) => fact(mr).groups)) m.set(g.uom, (m.get(g.uom) ?? 0) + pick(g))
      const parts = [...m.entries()].filter(([, v]) => v > 0).map(([uom, v]) => `${qtyFmt(v)} ${uom}`)
      return parts.length ? parts.join(' · ') : null
    }
    const oldest = approval.length ? Math.max(...approval.map((mr) => daysBetween(dayKey(mr.requestDate), today))) : 0
    return {
      approval: approval.length,
      oldestApproval: oldest,
      handover: handover.length,
      handoverQty: sum(handover, (g) => Math.max(0, g.owed - g.toBuy)),
      purchase: purchase.length,
      purchaseQty: sum(purchase, (g) => g.toBuy),
      late: late.length,
      mostLate: late.length ? Math.max(...late.map((mr) => fact(mr).daysLate)) : 0,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, passes, facts, today])

  const act = async (mr: Requisition, what: 'approve' | 'reject' | 'close', reason?: string) => {
    setBusy(mr.id)
    setError(null)
    setMessage(null)
    try {
      const res =
        what === 'close'
          ? await api.post<{ message?: string }>(`/inventory/requisitions/${mr.id}/close`, { reason })
          : await api.patch<{ message?: string }>(
              `/inventory/requisitions/${mr.id}/${what}`,
              what === 'reject' ? { reason } : {},
            )
      setAsking(null)
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setAsking(null)
      setError(err instanceof ApiError ? err.message : 'Could not save.')
    } finally {
      setBusy(null)
    }
  }

  /** What the filters leave, as a spreadsheet: one row per item, with its requisition beside it. */
  const exportRows = async () => {
    setExporting(true)
    try {
      const XLSX = await import('xlsx')
      const sheet = XLSX.utils.json_to_sheet(
        shown.flatMap((mr) => {
          const f = fact(mr)
          return mr.lines.map((l) => {
            const asked = Number(l.requestedQty)
            const issued = Number(l.issuedQty)
            const open = OPEN_STAGES.includes(f.stage)
            return {
              Requisition: mr.mrNumber,
              Date: dayKey(mr.requestDate),
              Department: mr.department.name,
              'Raised By': mr.raisedBy?.name ?? '',
              'Approved By': mr.approvedBy?.name ?? '',
              'Sales Order': mr.so?.soNumber ?? '',
              Customer: mr.so?.customer.name ?? '',
              'Needed By': mr.requiredDate ? dayKey(mr.requiredDate) : '',
              Status: STAGE[f.stage].label,
              'Waiting On': STAGE[f.stage].who,
              'Item Code': l.item.code,
              'Item Name': l.item.name,
              'Design No.': itemShadeCols(l.item).designNo,
              Colour: itemShadeCols(l.item).colour,
              Size: itemShadeCols(l.item).size,
              Category: l.item.category?.parent?.name ?? l.item.category?.name ?? '',
              'Sub Category': l.item.category?.parent ? l.item.category.name : '',
              Whose: l.ownership === 'CUSTOMER_OWNED' ? (l.ownerCustomer?.name ?? 'Customer') : 'Our own',
              Store: l.warehouse.name,
              Unit: l.item.uom.symbol,
              Asked: asked,
              Issued: issued,
              'Still Owed': open ? Math.max(0, asked - issued) : 0,
              'To Buy': buyQtyOf(l),
              'What For': l.purpose ?? '',
              Note: mr.notes ?? '',
              'Refusal / Close Reason': mr.rejectionReason ?? mr.closeReason ?? '',
            }
          })
        }),
      )
      sheet['!cols'] = [16, 11, 16, 18, 18, 14, 24, 11, 20, 10, 14, 30, 12, 12, 8, 16, 16, 16, 22, 6, 9, 9, 10, 9, 22, 24, 26].map((wch) => ({ wch }))
      const book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, sheet, 'Requisitions')
      XLSX.writeFile(book, `material-requisitions-${today}.xlsx`)
    } catch {
      setError('Could not build the spreadsheet.')
    } finally {
      setExporting(false)
    }
  }

  // The person who raised it may withdraw it; the store or an approver may
  // close it. The server holds the same rule.
  const mayClose = (mr: Requisition, isMine: boolean) =>
    !mr.closedAt &&
    mr.status !== 'REJECTED' &&
    !mr.issuedAt &&
    (isMine || can('inventory', 'edit') || can('inventory', 'approve'))

  /** What one row needs to draw itself, worked out once for the card and the table alike. */
  const rowFacts = (mr: Requisition) => {
    // The server refuses these too; hiding a button just avoids offering a door that is certain to be shut.
    const isMine = Boolean(me?.id && mr.raisedBy?.id === me.id)
    const iApproved = Boolean(me?.id && mr.approvedBy?.id === me.id)
    const f = fact(mr)
    const s = { ...STAGE[f.stage], next: nextStep(mr, f.stage, isMine, iApproved, admin), waiting: f.stage === 'purchase' }
    // Something still waiting for approval: a new requisition, or the rest of a part approved one.
    const canDecide = f.waiting > 0 && !mr.closedAt && (!isMine || admin)
    // Approved with something still owed: the store hands it over, buys it, or both — its approved materials only.
    const canFulfil =
      mr.status === 'APPROVED' && !mr.closedAt && approvedLines(mr).some((l) => Number(l.issuedQty) < Number(l.requestedQty))
    const actions: RowAction[] = []
    // Part approved: the row's button is Approve; the store's Process is here.
    if (canDecide && canFulfil)
      actions.push({ key: 'process', label: 'Process the approved', icon: <PackageCheck size={14} />, onClick: () => (setProcessTab('issue'), setFulfilling(mr)) })
    if (canDecide)
      actions.push({
        key: 'refuse',
        label: mr.status === 'APPROVED' ? 'Refuse what is waiting' : 'Refuse',
        icon: <X size={14} />,
        onClick: () => setAsking({ mr, kind: 'reject' }),
        danger: true,
      })
    if (mr.status === 'APPROVED')
      actions.push({ key: 'slip', label: 'Print issue slip', icon: <Printer size={14} />, href: `/print/material-issue/${mr.id}`, newTab: true })
    // Leftover from the floor goes back against the requisition it was issued on;
    // the same window lists the returns made, to cancel one entered by mistake.
    const canReturn = mr.lines.some((l) => Number(l.issuedQty) - Number(l.returnedQty ?? 0) > 1e-9)
    const hasReturns = mr.lines.some((l) => Number(l.returnedQty ?? 0) > 1e-9)
    if (can('inventory', 'create') && (canReturn || hasReturns))
      actions.push({ key: 'return', label: canReturn ? 'Return unused to store' : 'Returns from the floor', icon: <Undo2 size={14} />, onClick: () => setReturning(mr) })
    if (mayClose(mr, isMine))
      actions.push({
        key: 'close',
        label: partlyIssued(mr) ? 'Close — the rest is not needed' : 'Cancel requisition',
        icon: <Ban size={14} />,
        onClick: () => setAsking({ mr, kind: 'close' }),
        danger: true,
      })
    return { ...f, isMine, iApproved, s, canDecide, canFulfil, actions }
  }
  type Facts = ReturnType<typeof rowFacts>

  /** The one thing most likely to be done next to this row, as a button. */
  const primaryAction = (mr: Requisition, r: Facts) =>
    r.canDecide ? (
      <button className="btn-primary h-7 px-2.5 text-xs" onClick={() => setApproveOne(mr)} disabled={busy === mr.id}>
        <Check size={13} /> Approve
      </button>
    ) : r.canFulfil ? (
      <button
        className={`${r.s.waiting ? 'btn-secondary' : 'btn-primary'} h-7 px-2.5 text-xs`}
        onClick={() => (setProcessTab('issue'), setFulfilling(mr))}
        disabled={busy === mr.id}
        title={r.s.waiting ? 'Waiting on the buyer; open it to see what has happened, or change the plan' : 'Issue it, buy what is short, or both'}
      >
        <PackageCheck size={13} /> Process
      </button>
    ) : null

  /** The panel under an opened row: every line as a proper table, as on the purchase lists. */
  const itemPanel = (mr: Requisition, r: Facts) => {
    return (
      <RowPanel icon={FileText} title="Item Details" note={`${mr.lines.length} ${mr.lines.length === 1 ? 'line' : 'lines'} on ${mr.mrNumber}`}>
        <table className="subtable w-full table-fixed">
          <thead className="sticky top-0 z-10">
            <tr>
              {ITEM_COLS.map((c) => (
                <th key={c.label} style={{ width: c.width }} className={c.numeric ? 'text-right' : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {mr.lines.map((l) => {
              const asked = Number(l.requestedQty)
              const issued = Number(l.issuedQty)
              const owed = Math.max(0, asked - issued)
              const buying = buyQtyOf(l)
              const held = (l.reservations ?? []).reduce((t, r) => t + Number(r.qty), 0)
              return (
                <tr key={l.id}>
                  <td>
                    <div className="text-foreground truncate text-xs font-medium" title={l.item.name}>
                      {l.item.name}
                    </div>
                    {approvalOf(l, mr) === 'PENDING' && <div className="warn-text truncate text-[10px] font-medium">Waiting for approval</div>}
                    {approvalOf(l, mr) === 'REJECTED' && (
                      <div className="truncate text-[10px] font-medium text-red-500" title={l.refuseReason ?? undefined}>
                        Refused{l.refuseReason ? `: ${l.refuseReason}` : ''}
                        {l.decidedBy ? ` — ${l.decidedBy.name}` : ''}
                      </div>
                    )}
                    {l.ownership === 'CUSTOMER_OWNED' && (
                      <div className="truncate text-[10px] text-sky-500">{l.ownerCustomer?.name ?? 'Customer'}&apos;s material</div>
                    )}
                  </td>
                  <td className="truncate text-xs" title={itemShadeCols(l.item).designNo || undefined}>
                    {itemShadeCols(l.item).designNo || <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="truncate text-xs" title={itemShadeCols(l.item).colour || undefined}>
                    {itemShadeCols(l.item).colour || <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="text-muted-foreground whitespace-nowrap font-mono text-xs">{l.item.code}</td>
                  <td className="truncate font-mono text-xs" title={l.styleNo ?? undefined}>
                    {l.styleNo ?? <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="truncate text-xs" title={l.purpose ?? undefined}>
                    {l.purpose ?? <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="whitespace-nowrap text-right text-xs tabular-nums">
                    <span className={(l.available ?? 0) + 1e-9 >= owed || owed === 0 ? 'font-semibold text-emerald-600' : 'font-semibold text-red-500'}>
                      {qtyFmt(l.available ?? 0)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap text-right text-xs tabular-nums">
                    {qtyFmt(asked)} {l.item.uom.symbol}
                  </td>
                  <td className="whitespace-nowrap text-right text-xs tabular-nums">
                    {issued > 0 ? <span className="text-emerald-500">{qtyFmt(issued)}</span> : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="whitespace-nowrap text-right text-xs tabular-nums">
                    {held > 0 ? <span className="text-violet-500">{qtyFmt(held)}</span> : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="whitespace-nowrap text-right text-xs tabular-nums">
                    {buying > 0 ? <span className="text-sky-500">{qtyFmt(buying)}</span> : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="whitespace-nowrap text-right text-xs tabular-nums">
                    {mr.closedAt || mr.status === 'REJECTED' || owed === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <span className="text-amber-500">{qtyFmt(owed)}</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="border-border text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2 text-[11px]">
          <span>
            {r.s.next && <>{r.s.next} </>}
            {mr.so && <>For {mr.so.customer.name} ({mr.so.soNumber}). </>}
            {mr.approvedBy && <>Approved by {mr.approvedBy.name}. </>}
            {mr.issuedBy && mr.issuedAt && <>Issued by {mr.issuedBy.name} on {formatDate(mr.issuedAt)}. </>}
            {mr.closedAt && (
              <>
                {mr.lines.some((l) => Number(l.issuedQty) > 0) ? 'Closed' : 'Cancelled'}
                {mr.closedBy && <> by {mr.closedBy.name}</>} on {formatDate(mr.closedAt)}
                {mr.closeReason && <>: {mr.closeReason}</>}.{' '}
              </>
            )}
            {mr.status === 'REJECTED' && mr.rejectionReason && <>Refused: {mr.rejectionReason}. </>}
            {mr.notes && <>Note: {mr.notes}</>}
          </span>
          {r.canFulfil && (
            <button className="btn-primary ml-auto h-7 px-2.5 text-xs" onClick={() => (setProcessTab('issue'), setFulfilling(mr))}>
              <PackageCheck size={13} /> Process
            </button>
          )}
        </div>
      </RowPanel>
    )
  }

  /** "Needed by", red once the day has gone while it is still open. */
  const neededBy = (mr: Requisition, r: Facts) =>
    mr.requiredDate ? (
      <span className={r.need === 'late' ? 'font-medium text-red-500' : r.need === 'soon' ? 'text-amber-500' : undefined}>
        {formatDate(mr.requiredDate)}
        {r.need === 'late' && <span className="block text-[10px]">{r.daysLate} {r.daysLate === 1 ? 'day' : 'days'} late</span>}
      </span>
    ) : (
      <span className="text-muted-foreground">—</span>
    )

  const dash = <span className="text-muted-foreground">—</span>
  /** A figure per unit, one unit to a line, so a column stays narrow when a requisition mixes metres and pieces. */
  const unitStack = (groups: UnitGroup[], pick: (g: UnitGroup) => number, cls?: string) => {
    const parts = groups.filter((g) => pick(g) > 0)
    return parts.length
      ? parts.map((g) => (
          <div key={g.uom} className={cls}>
            {qtyFmt(pick(g))} {g.uom}
          </div>
        ))
      : dash
  }

  // The requisitions of one MO sit together, under a header naming the MO and
  // its sales order; those for a sales order with no MO group under the order.
  // A group sits where its newest requisition would.
  const orderKey = (mr: Requisition) => (mr.mo ? `mo:${mr.mo.id}` : mr.so ? `so:${mr.so.id}` : null)
  const groups = new Map<string, Requisition[]>()
  const byOrder: Requisition[] = []
  for (const mr of shown) {
    const k = orderKey(mr) ?? `mr:${mr.id}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(mr)
  }
  for (const list of groups.values()) byOrder.push(...list)

  const pages = Math.ceil(byOrder.length / PAGE) || 1
  const pageRows = byOrder.slice((page - 1) * PAGE, page * PAGE)
  /** The first requisition of its order's group on this page: a header goes above it. */
  const startsGroup = (i: number) => {
    const k = orderKey(pageRows[i])
    return !!k && (i === 0 || orderKey(pageRows[i - 1]) !== k)
  }

  // Several at once, from what the list shows: an MO raises one requisition
  // per department, and each through its own window was slow work.
  const owedOf = (l: Line) => Math.max(0, Number(l.requestedQty) - Number(l.issuedQty))
  const shortNotBought = (l: Line) => owedOf(l) - (l.available ?? 0) > 1e-9 && buyQtyOf(l) + 1e-9 < owedOf(l) - (l.available ?? 0)
  const together: Record<BulkAction, Requisition[]> = {
    approve: can('inventory', 'approve') ? shown.filter((mr) => fact(mr).waiting > 0) : [],
    indent: can('inventory', 'edit') ? shown.filter((mr) => ['handover', 'split', 'partly'].includes(fact(mr).stage) && mr.lines.some(shortNotBought)) : [],
    // Not one raised against a sales order with no MO: it is linked to its MO first, in Process.
    issue: can('inventory', 'edit')
      ? shown.filter(
          (mr) =>
            !(mr.so && !mr.mo) &&
            ['arrived', 'handover', 'split', 'partly'].includes(fact(mr).stage) &&
            mr.lines.some((l) => owedOf(l) > 1e-9 && (l.available ?? 0) > 0),
        )
      : [],
  }
  // No "For" column: the customer and order are in each group's header.
  const COLS = 12

  /**
   * Above an MO's (or sales order's) requisitions, on one line: the MO, its
   * sales order and customer, and how many requisitions. "Approve all" and
   * "Process all" show only when two or more can take that step — one is done
   * from its own row. Process all opens the ordinary Process window, with the
   * group's requisitions to move between at its top.
   */
  const orderHead = (mr: Requisition) => {
    const k = orderKey(mr)!
    const mine = groups.get(k) ?? []
    const approve = together.approve.filter((m) => orderKey(m) === k)
    // The same test as each row's own Process button.
    const process = mine.filter((m) => {
      const f = rowFacts(m)
      return !f.canDecide && f.canFulfil
    })
    const Icon = mr.mo ? Factory : FileText
    return (
      <>
        <Icon size={15} className="text-primary shrink-0" />
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
          {mr.mo && (
            <a href={`/production/orders?open=${mr.mo.id}`} className="text-primary font-mono font-semibold hover:underline" title="Open the manufacturing order">
              {mr.mo.moNumber}
            </a>
          )}
          {mr.mo?.brand && <BrandTag brand={mr.mo.brand} />}
          {mr.so && (
            <>
              {mr.mo && <span className="text-muted-foreground">·</span>}
              <a
                href={`/sales/orders?q=${encodeURIComponent(mr.so.soNumber)}`}
                className={`font-mono hover:underline ${mr.mo ? 'text-muted-foreground' : 'text-foreground font-semibold'}`}
                title="Open the sales order"
              >
                {mr.so.soNumber}
              </a>
              <span className="text-muted-foreground">·</span>
              <span className="text-foreground font-medium">{mr.so.customer.name}</span>
            </>
          )}
        </span>
        <span className="border-border bg-card text-muted-foreground rounded-full border px-2 py-0.5 text-[11px] tabular-nums">
          {mine.length} {mine.length === 1 ? 'requisition' : 'requisitions'}
        </span>
        {!mr.mo && mine.some((m) => !m.closedAt && m.status !== 'REJECTED' && !m.issuedAt) && (
          <span className="warn-text text-xs" title="Raised before requisitions had to come from an MO">
            No MO: link each to its MO in Process before issuing
          </span>
        )}
        {(approve.length > 1 || process.length > 1) && (
          <span className="ml-auto flex gap-1.5">
            {approve.length > 1 && (
              <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setOrderBulk({ action: 'approve', mrs: approve })}>
                <ThumbsUp size={13} /> Approve all ({approve.length})
              </button>
            )}
            {process.length > 1 && (
              <button
                type="button"
                className="btn-secondary h-7 px-2.5 text-xs"
                title="Open them one after another in the Process window: stock, packets and scanning, as for one"
                onClick={() => {
                  setFulfilGroup(process.map((m) => m.id))
                  setProcessTab('issue')
                  setFulfilling(process[0])
                }}
              >
                <PackageCheck size={13} /> Process all ({process.length})
              </button>
            )}
          </span>
        )}
      </>
    )
  }
  /**
   * At the top of the Process window opened by "Process all": the MO's
   * requisitions, each with what it still has to give. Pressing one opens it
   * in the same window, from fresh.
   */
  const groupSwitcher = (ids: string[], currentId: string) => {
    const list = ids.map((id) => rows.find((m) => m.id === id)).filter((m): m is Requisition => !!m)
    const head = list[0]
    if (!head) return undefined
    // Short on more than one of these, or ready to issue on more than one — both
    // right from the Process window, not only reachable from the list behind it.
    const forIndent = list.filter((m) => ['handover', 'split', 'partly'].includes(fact(m).stage) && m.lines.some(shortNotBought))
    const forIssue = list.filter(
      (m) =>
        !(m.so && !m.mo) &&
        ['arrived', 'handover', 'split', 'partly'].includes(fact(m).stage) &&
        m.lines.some((l) => owedOf(l) > 1e-9 && (l.available ?? 0) > 0),
    )
    return (
      <div className="border-border bg-card rounded-xl border px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
          <p className="text-sm">
            <span className="text-primary font-mono font-semibold">{head.mo?.moNumber ?? head.so?.soNumber}</span>
            {head.mo && head.so && <span className="text-muted-foreground font-mono"> · {head.so.soNumber}</span>}
            {head.so && <span className="text-foreground font-medium"> · {head.so.customer.name}</span>}
            <span className="text-muted-foreground"> — {list.length} requisitions to process. Pick one to work on it alone, or act on several at once below.</span>
          </p>
          <span className="flex shrink-0 flex-wrap gap-1.5">
            {forIssue.length > 1 && (
              <button
                type="button"
                className="btn-secondary h-7 px-2.5 text-xs"
                onClick={() => setOrderBulk({ action: 'issue', mrs: forIssue })}
                title="Everything ready to issue across this order's requisitions, in one table"
              >
                <PackageCheck size={13} /> Bulk issue ({forIssue.length})
              </button>
            )}
            {forIndent.length > 1 && (
              <button
                type="button"
                className="btn-secondary h-7 px-2.5 text-xs"
                onClick={() => setOrderBulk({ action: 'indent', mrs: forIndent })}
                title="Every short material across this order's requisitions, in one table"
              >
                <ShoppingCart size={13} /> Bulk purchase ({forIndent.length})
              </button>
            )}
          </span>
        </div>
        <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" role="tablist" aria-label="Requisitions of this order">
          {list.map((m, n) => {
            const f = rowFacts(m)
            const owed = unitLine(f.groups, (g) => g.owed)
            const here = m.id === currentId
            const p = itemsPreview(m.lines.map((l) => itemText(l.item)))
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={here}
                onClick={() => !here && (setProcessTab('issue'), setFulfilling(m))}
                className={`bg-card flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                  here ? 'border-primary ring-primary ring-1' : 'border-border hover:bg-secondary/60'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                    !owed ? 'bg-primary text-primary-foreground' : here ? 'border-primary text-primary border-2' : 'bg-secondary text-muted-foreground'
                  }`}
                >
                  {!owed ? <Check size={13} /> : n + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm">
                    <span className={`font-mono font-semibold ${here ? 'text-primary' : 'text-foreground'}`}>{m.mrNumber}</span>
                    <span className="text-muted-foreground"> · {m.department.name}</span>
                  </span>
                  <span className="text-foreground block truncate text-xs" title={p.full}>
                    {p.shown}
                    {p.extra}
                  </span>
                  {m.lines.some((l) => l.ownership === 'CUSTOMER_OWNED') && (
                    <span className="badge-purple mt-0.5">
                      {m.lines.every((l) => l.ownership === 'CUSTOMER_OWNED') ? "Customer's material" : "Partly customer’s material"}
                    </span>
                  )}
                  <span className={`block text-[11px] ${owed ? 'warn-text' : 'text-muted-foreground'}`}>{owed ? `${owed} to give` : 'All issued'}</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  /** A row inside an order's group: a thin line down the left ties it to the header. */
  const inGroup = (mr: Requisition) => (orderKey(mr) ? 'border-l-2 border-l-primary/40' : '')

  // The same requisitions "Process all" would gather, worked out from the one
  // now open rather than waiting for that button: so its own order's bulk
  // issue / bulk purchase show up in the Process window however it was
  // opened — not only when it was opened by "Process all" itself. Against
  // `rows`, not `shown`, so a filter on the list behind does not hide a
  // sibling requisition from its own order.
  const autoGroup =
    fulfilling && orderKey(fulfilling)
      ? rows.filter((m) => orderKey(m) === orderKey(fulfilling) && !rowFacts(m).canDecide && rowFacts(m).canFulfil).map((m) => m.id)
      : null
  const groupIds = fulfilGroup ?? autoGroup

  return (
    <div className="space-y-3">
      {/* The title, the two tabs beside it, and the buttons on the right: one line, as on Job Work. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <h1 className="page-title">Material Requisitions</h1>
          <div className="flex rounded-lg border border-border bg-secondary p-1" role="tablist">
            {([
              { key: 'list', label: 'Requisitions', icon: List },
              { key: 'indents', label: 'Indents', icon: ShoppingCart },
              { key: 'reservations', label: 'Reservations', icon: Lock },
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
              </button>
            ))}
          </div>
        </div>
        {view === 'list' && (
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          <button
            className="btn-secondary"
            onClick={() => void exportRows()}
            disabled={exporting || shown.length === 0}
            title={narrowed ? 'Export the requisitions the filters leave' : 'Export every requisition'}
          >
            {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Export
          </button>
          <button className="btn-primary" onClick={() => setDialog(true)} data-hotkey="new" aria-keyshortcuts="Alt+N">
            <Plus size={15} /> New requisition
          </button>
        </div>
        )}
      </div>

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

      {view === 'reservations' && <ReservationsView key={saved} />}
      {view === 'indents' && (
        <IndentsView
          key={saved}
          onProcess={(id) => {
            const found = rows.find((r) => r.id === id)
            if (found) {
              setProcessTab('buy')
              setFulfilling(found)
            }
          }}
        />
      )}

      {view === 'list' && (
      <>
      {/* Each tile is a filter: click to show only those, click again to show all. One short row, so the table starts high. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile
          icon={Hourglass}
          tone={TONE.amber}
          label="Waiting for approval"
          compact
          value={String(figures.approval)}
          valueClass={figures.approval ? 'text-amber-500' : 'text-foreground'}
          sub={
            isSet('stage', ['approval'])
              ? 'showing only these · click to show all'
              : figures.approval
                ? `oldest raised ${figures.oldestApproval === 0 ? 'today' : `${figures.oldestApproval} ${figures.oldestApproval === 1 ? 'day' : 'days'} ago`}`
                : 'nothing to approve'
          }
          onClick={() => toggleTo('stage', ['approval'])}
          active={isSet('stage', ['approval'])}
        />
        <KpiTile
          icon={PackageCheck}
          tone={TONE.teal}
          label="To be issued"
          compact
          value={String(figures.handover)}
          sub={
            isSet('stage', ['arrived', 'handover', 'split', 'partly'])
              ? 'showing only these · click to show all'
              : figures.handover
                ? `${figures.handoverQty ?? 'nothing'} for the store to give`
                : 'nothing waiting at the store'
          }
          onClick={() => toggleTo('stage', ['arrived', 'handover', 'split', 'partly'])}
          active={isSet('stage', ['arrived', 'handover', 'split', 'partly'])}
        />
        <KpiTile
          icon={ShoppingCart}
          tone={TONE.sky}
          label="Waiting for purchase"
          compact
          value={String(figures.purchase)}
          sub={
            isSet('stage', ['purchase'])
              ? 'showing only these · click to show all'
              : figures.purchase
                ? `${figures.purchaseQty ?? 'nothing'} on the indent`
                : 'nothing waiting on the buyer'
          }
          onClick={() => toggleTo('stage', ['purchase'])}
          active={isSet('stage', ['purchase'])}
        />
        <KpiTile
          icon={AlarmClock}
          tone={TONE.rose}
          label="Past the needed-by date"
          compact
          value={String(figures.late)}
          valueClass={figures.late ? 'text-rose-500' : 'text-foreground'}
          sub={
            isSet('need', ['late'])
              ? 'showing only these · click to show all'
              : figures.late
                ? `the latest is ${figures.mostLate} ${figures.mostLate === 1 ? 'day' : 'days'} late`
                : 'nothing late'
          }
          onClick={() => toggleTo('need', ['late'])}
          active={isSet('need', ['late'])}
        />
      </div>

      {/* The list, its toolbar on top: search, period and filters on the left; what can be done to
          several at once, and how many, on the right. Not clipped, so an open filter lies over the rows. */}
      <div className="glass-card p-0">
        <div className="border-border relative z-30 flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <div className="flex h-8 w-full items-center gap-2 rounded-lg border border-border bg-secondary px-2.5 sm:w-64">
            <Search size={14} className="shrink-0 text-muted-foreground" />
            <input
              className="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              placeholder="Search MR, MO, order, item..."
              value={search}
              onChange={(e) => changeSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  setAppliedSearch(search)
                }
              }}
              aria-label="Search requisitions"
              title="Search by requisition, MO, sales order, customer, department or item"
              data-hotkey="search"
            />
            {search && (
              <button type="button" onClick={() => changeSearch('')} aria-label="Clear search" className="text-muted-foreground">
                <X size={14} />
              </button>
            )}
          </div>
          <SmartSelect
            className="h-8 cursor-pointer rounded-lg border border-border bg-secondary px-2 text-xs text-foreground outline-none"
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
          {FILTERS.filter((f) => ['stage', 'department', 'need'].includes(f.key)).map((f) => (
            <FilterMenu key={f.key} small label={f.label} choices={choicesFor(f.key)} selected={picked[f.key] ?? []} onChange={(next) => setFilter(f.key, next)} />
          ))}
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
          {narrowed && (
            <button type="button" onClick={clearAll} className="text-xs text-teal-500 hover:underline">
              Clear all
            </button>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {together.approve.length > 0 && (
              <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setBulk('approve')} title="Several at once, from the list shown">
                <ThumbsUp size={13} /> Approve {together.approve.length}
              </button>
            )}
            {/* Always there (29 Dec 2026, the owner: "restore Bulk Issue and Bulk Purchase"): with nothing to act on, each opens and says so. */}
            {can('inventory', 'edit') && (
              <button
                type="button"
                className="btn-secondary h-8 px-3 text-xs"
                onClick={() => setBulk('issue')}
                title="Everything ready to issue across the requisitions shown, in one table — tick and issue in one go"
                data-bulk-issue
              >
                <PackageCheck size={13} /> Bulk issue ({together.issue.length})
              </button>
            )}
            {can('inventory', 'edit') && (
              <button
                type="button"
                className="btn-secondary h-8 px-3 text-xs"
                onClick={() => setBulk('indent')}
                title="Every short material across the requisitions shown, in one table — tick what to buy and save it in one go"
                data-bulk-purchase
              >
                <ShoppingCart size={13} /> Bulk purchase ({together.indent.length})
              </button>
            )}
            <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
              {narrowed ? `${shown.length} of ${rows.length}` : rows.length} {rows.length === 1 ? 'requisition' : 'requisitions'}
            </span>
          </div>
        </div>
        <div className="overflow-hidden rounded-b-xl">
        {loading && rows.length === 0 ? (
          <p className="px-4 py-8 text-sm text-muted-foreground">Loading...</p>
        ) : shown.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">
              {narrowed ? 'Nothing matches that.' : 'Nothing here. A requisition is how the cutting room asks the store for fabric.'}
            </p>
          </div>
        ) : (
          <div className={`list-scope transition-opacity ${loading ? 'opacity-60' : ''}`}>
            {/* On a phone each requisition is a card; the table is for a wider list. */}
            <div className="list-cards divide-border divide-y">
              {pageRows.map((mr, gi) => {
                const r = rowFacts(mr)
                const expanded = open === mr.id
                return (
                  <Fragment key={mr.id}>
                  {startsGroup(gi) && (
                    <div className="bg-secondary/60 border-l-primary/40 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-l-2 px-3 py-2">{orderHead(mr)}</div>
                  )}
                  <div className={`p-3 ${inGroup(mr)}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-teal-400">{mr.mrNumber}</span>
                          <span className={r.s.cls}>{r.s.label}</span>
                          {r.waiting > 0 && r.stage !== 'approval' && <span className="badge badge-warning">{r.waiting} to approve</span>}
                        </div>
                        <p className="text-foreground mt-1 font-medium leading-snug">{mr.department.name}</p>
                      </div>
                      <span className="text-muted-foreground shrink-0 text-right text-xs">
                        {mr.lines.length} {mr.lines.length === 1 ? 'item' : 'items'}
                      </span>
                    </div>
                    <dl className="mt-2.5 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                      <dt className="text-muted-foreground">Date</dt>
                      <dd className="text-foreground min-w-0">{formatDate(mr.requestDate)}</dd>
                      <dt className="text-muted-foreground">Raised by</dt>
                      <dd className="text-foreground min-w-0">{mr.raisedBy?.name ?? '—'}</dd>
                      {mr.requiredDate && (
                        <>
                          <dt className="text-muted-foreground">Needed by</dt>
                          <dd className="min-w-0">{neededBy(mr, r)}</dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">Asked</dt>
                      <dd className="text-foreground min-w-0 tabular-nums">{unitLine(r.groups, (g) => g.asked) ?? '—'}</dd>
                      <dt className="text-muted-foreground">Issued</dt>
                      <dd className="min-w-0 tabular-nums text-emerald-500">{unitLine(r.groups, (g) => g.issued) ?? dash}</dd>
                      <dt className="text-muted-foreground">Still needed</dt>
                      <dd className="min-w-0 tabular-nums text-amber-500">
                        {OPEN_STAGES.includes(r.stage) ? (unitLine(r.groups, (g) => g.owed) ?? dash) : dash}
                      </dd>
                      {OPEN_STAGES.includes(r.stage) && unitLine(r.groups, (g) => g.toBuy) && (
                        <>
                          <dt className="text-muted-foreground">To buy</dt>
                          <dd className="min-w-0 tabular-nums text-sky-500">{unitLine(r.groups, (g) => g.toBuy)}</dd>
                        </>
                      )}
                      {r.s.who && (
                        <>
                          <dt className="text-muted-foreground">Waiting on</dt>
                          <dd className="text-foreground min-w-0">{r.s.who}</dd>
                        </>
                      )}
                    </dl>
                    {r.s.next && <p className="text-muted-foreground mt-2 text-[11px]">{r.s.next}</p>}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <button
                        onClick={() => setOpen(expanded ? null : mr.id)}
                        className="bg-primary/10 text-primary hover:bg-primary/20 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors"
                        aria-expanded={expanded}
                      >
                        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        {expanded ? 'Hide items' : 'Show items'}
                      </button>
                      <div className="flex items-center gap-1.5">
                        {primaryAction(mr, r)}
                        {r.actions.length > 0 && <ActionMenu label={`Actions for ${mr.mrNumber}`} items={r.actions} />}
                      </div>
                    </div>
                    {expanded && <div className="mt-2.5">{itemPanel(mr, r)}</div>}
                  </div>
                  </Fragment>
                )
              })}
            </div>

            <div className="list-rows w-full">
              <ScrollableTable>
                <table className="data-table table-compact min-w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th style={{ width: 30 }} />
                      <th className="whitespace-nowrap">Req. No.</th>
                      <th className="whitespace-nowrap">Date</th>
                      <th className="whitespace-nowrap">Department</th>
                      <th className="whitespace-nowrap">Items</th>
                      <th className="whitespace-nowrap">Needed by</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Asked</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Issued</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Still needed</th>
                      <th className="whitespace-nowrap">Stock</th>
                      <th className="whitespace-nowrap">Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((mr, i) => {
                      const r = rowFacts(mr)
                      const expanded = open === mr.id
                      const live = OPEN_STAGES.includes(r.stage)
                      const p = itemsPreview(mr.lines.map((l) => itemText(l.item)))
                      // Lines still needed that the stores cannot cover in full.
                      const openLines = live ? mr.lines.filter((l) => Number(l.requestedQty) - Number(l.issuedQty) > 1e-9) : []
                      const short = openLines.filter((l) => (l.available ?? 0) + 1e-9 < Number(l.requestedQty) - Number(l.issuedQty))
                      return (
                        <Fragment key={mr.id}>
                          {startsGroup(i) && (
                            <tr className="bg-secondary/60 border-t border-t-border">
                              <td colSpan={COLS} className="border-l-primary/40 border-l-2 !p-0">
                                <div className="sticky left-0 flex w-[calc(100cqw-2px)] flex-wrap items-center gap-x-2.5 gap-y-1.5 px-4 py-2">{orderHead(mr)}</div>
                              </td>
                            </tr>
                          )}
                          <tr data-row tabIndex={i === 0 ? 0 : -1}>
                            <td className={inGroup(mr)}>
                              <button
                                data-row-open
                                className="bg-primary/10 text-primary hover:bg-primary/20 flex h-7 w-7 items-center justify-center rounded-lg transition-colors"
                                onClick={() => setOpen(expanded ? null : mr.id)}
                                title={expanded ? 'Hide items' : 'Show items'}
                                aria-label={`${expanded ? 'Hide' : 'Show'} items on ${mr.mrNumber}`}
                                aria-expanded={expanded}
                              >
                                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            </td>
                            <td className="whitespace-nowrap">
                              {mr.status === 'APPROVED' ? (
                                <a
                                  href={`/print/material-issue/${mr.id}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="font-mono text-xs font-semibold text-teal-400 hover:underline"
                                  title="Open the issue slip"
                                >
                                  {mr.mrNumber}
                                </a>
                              ) : (
                                <span className="font-mono text-xs font-semibold text-teal-400">{mr.mrNumber}</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap text-xs">{formatDate(mr.requestDate)}</td>
                            <td className="whitespace-nowrap text-xs">{mr.department.name}</td>
                            <td className="text-xs">
                              <div className="text-foreground max-w-[11rem] truncate" title={p.full}>
                                {p.shown}
                                {p.extra && <span className="text-muted-foreground">{p.extra}</span>}
                              </div>
                              {mr.lines.some((l) => l.ownership === 'CUSTOMER_OWNED') && (
                                <div className="mt-0.5">
                                  <span className="badge-purple">
                                    {mr.lines.every((l) => l.ownership === 'CUSTOMER_OWNED') ? "Customer's material" : 'Partly customer’s material'}
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap text-xs">{neededBy(mr, r)}</td>
                            <td className="whitespace-nowrap text-right text-xs tabular-nums">{unitStack(r.groups, (g) => g.asked)}</td>
                            <td className="whitespace-nowrap text-right text-xs tabular-nums">{unitStack(r.groups, (g) => g.issued, 'text-emerald-500')}</td>
                            <td className="whitespace-nowrap text-right text-xs tabular-nums">
                              {live ? unitStack(r.groups, (g) => g.owed, 'font-medium text-amber-500') : dash}
                            </td>
                            <td className="whitespace-nowrap text-xs" title={short.map((l) => `${itemText(l.item)}: ${qtyFmt(l.available ?? 0)} ${l.item.uom.symbol} in stock`).join('\n') || undefined}>
                              {!openLines.length ? (
                                dash
                              ) : short.length ? (
                                <span className="font-semibold text-red-500">
                                  Short on {short.length} of {openLines.length}
                                </span>
                              ) : (
                                <span className="font-semibold text-emerald-600">In stock</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap">
                              <span className={r.s.cls} title={r.s.next}>
                                {r.s.label}
                              </span>
                              {r.waiting > 0 && r.stage !== 'approval' && (
                                <div className="mt-1">
                                  <span className="badge badge-warning" data-waiting-count title={`${r.waiting} ${r.waiting === 1 ? 'material is' : 'materials are'} still waiting for approval`}>
                                    {r.waiting} to approve
                                  </span>
                                </div>
                              )}
                              {mr.status === 'REJECTED' && mr.rejectionReason && (
                                <div className="text-muted-foreground max-w-[200px] truncate text-[10px]" title={mr.rejectionReason}>
                                  {mr.rejectionReason}
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap text-right">
                              <div className="flex justify-end gap-1.5">
                                {primaryAction(mr, r)}
                                {r.actions.length > 0 && <ActionMenu label={`Actions for ${mr.mrNumber}`} items={r.actions} />}
                              </div>
                            </td>
                          </tr>

                          {expanded && (
                            <tr>
                              <td colSpan={COLS} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                                {/* Sized to the visible row, not the scrolling table; see the purchase lists. */}
                                <div className="w-[100cqw]">{itemPanel(mr, r)}</div>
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
            <Pagination page={page} pages={pages} onPageChange={setPage} />
          </div>
        )}
        </div>
      </div>
      </>
      )}

      {fulfilling && (
        <ProcessDialog
          key={fulfilling.id}
          mr={fulfilling}
          startTab={processTab}
          switcher={groupIds && groupIds.length > 1 ? groupSwitcher(groupIds, fulfilling.id) : undefined}
          onClose={() => {
            setFulfilling(null)
            setFulfilGroup(null)
          }}
          // The window stays open after a save; the list and tabs behind refresh.
          onDone={(msg, out) => {
            setSaved((n) => n + 1)
            setMessage(msg)
            if (out) setOutward(out)
            void load()
          }}
        />
      )}

      {returning && (
        <FloorReturnDialog
          mr={returning}
          onClose={() => setReturning(null)}
          onSaved={(msg, stickers) => {
            setReturning(null)
            setMessage(msg)
            if (stickers) setInward(stickers)
            void load()
          }}
        />
      )}
      {orderBulk && (
        <BulkRequisitionDialog
          action={orderBulk.action}
          mrs={orderBulk.mrs}
          onClose={() => setOrderBulk(null)}
          onDone={() => void load()}
          onLabels={(o) => setOutward(o)}
        />
      )}
      {approveOne && (
        <BulkRequisitionDialog
          action="approve"
          mrs={[approveOne]}
          onClose={() => setApproveOne(null)}
          onDone={() => void load()}
          onLabels={(o) => setOutward(o)}
        />
      )}
      {bulk && (
        <BulkRequisitionDialog
          action={bulk}
          mrs={together[bulk]}
          onClose={() => setBulk(null)}
          onDone={() => void load()}
          onLabels={(o) => setOutward(o)}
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
      {asking && (
        <ReasonDialog
          title={
            asking.kind === 'reject'
              ? `Refuse ${asking.mr.mrNumber}?`
              : `${partlyIssued(asking.mr) ? 'Close' : 'Cancel'} ${asking.mr.mrNumber}?`
          }
          description={
            asking.kind === 'reject'
              ? 'Whoever raised it sees the reason, so say what they should do instead.'
              : partlyIssued(asking.mr)
                ? 'What was issued stays issued. The rest is no longer owed, and nothing more can be issued against it.'
                : 'Nothing has been issued. It comes off the list, and nothing can be issued against it.'
          }
          confirmLabel={
            asking.kind === 'reject' ? 'Refuse' : partlyIssued(asking.mr) ? 'Close it' : 'Cancel it'
          }
          danger
          minLength={5}
          placeholder={asking.kind === 'reject' ? 'e.g. Use the offcuts from lot 12 first' : 'e.g. Order for this style was dropped'}
          busy={busy === asking.mr.id}
          onConfirm={(reason) => void act(asking.mr, asking.kind, reason)}
          onCancel={() => setAsking(null)}
        />
      )}

      {dialog && (
        <RequisitionDialog
          onClose={() => setDialog(false)}
          onSaved={(msg) => {
            setDialog(false)
            setMessage(msg)
            void load()
          }}
        />
      )}
    </div>
  )
}
