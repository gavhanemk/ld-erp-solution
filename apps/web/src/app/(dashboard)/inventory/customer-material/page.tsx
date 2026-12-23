'use client'

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import {
  Plus, Search, RefreshCw, AlertCircle, Ban, X, Download, Loader2, FileSpreadsheet, CalendarDays,
  List, LayoutDashboard, FileText, Boxes, AlertTriangle, Users, Warehouse as WarehouseIcon, PackageCheck,
  LineChart, Target, PieChart as PieIcon, Undo2, Printer, Ruler, Table2, Hourglass, XCircle, CheckCircle2,
  Pencil, Send, BadgeCheck, CornerUpLeft, RotateCcw, ShieldCheck, ClipboardCheck, Trash2, ChevronDown, ChevronRight, Tags,
} from 'lucide-react'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { api, ApiError, can, currentUser } from '@/lib/api'
import { CustomerMaterialDialog } from '@/components/inventory/CustomerMaterialDialog'
import { CustomerGrnQcDialog } from '@/components/inventory/CustomerGrnQcDialog'
import { ImportCustomerMaterialDialog } from '@/components/inventory/ImportCustomerMaterialDialog'
import { ApproveCustomerReceiptsDialog, type WaitingReceipt } from '@/components/inventory/ApproveCustomerReceiptsDialog'
import { CustomerReturnDialog } from '@/components/inventory/CustomerReturnDialog'
import { FilterMenu, type FilterChoice } from '@/components/masters/FilterMenu'
import { DashCard, Highlights, KpiTile, PALETTE, SplitBar, TONE } from '@/components/dashboard/DashKit'
import { Sparkline } from '@/components/inventory/InventoryDashboardCharts'
import { Pagination } from '@/components/tables/Pagination'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { ActionMenu } from '@/components/tables/ActionMenu'
import { RowPanel } from '@/components/tables/RowPanel'
import {
  AgeBars, CheckSteps, HeldDonut, HeldUnitTiles, MaterialBreakdown, MaterialFlow, RankBars, StoreBars, unitLine,
  type MaterialBreakRow, type UnitQty,
} from '@/components/inventory/MaterialCharts'
import { formatDate } from '@/lib/utils'
import { itemShade, itemShadeCols, type ShadeFields } from '@/lib/items'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { StickersReady, printDocStickers } from '@/components/packages/StickersReady'
import { OutwardStickers } from '@/components/packages/OutwardStickers'
import type { OutwardRef } from '@/components/packages/packageTypes'

/**
 * Material customers have sent in for us to work on.
 *
 * It is in our godown and it is not ours. The stock screen shows it under the
 * customer's name with no value against it, and the stock figure never counts
 * it — this screen is where it comes in and, if a receipt was wrong, goes back
 * off again.
 *
 * One row per item received, with the receipt's details beside the item's,
 * read once and narrowed here so the dropdowns, their counts, the figures and
 * the dashboard all agree. The dashboard also shows what is still with us,
 * from the ledger, since that is what the customer will ask about.
 */

interface LineRow extends ShadeFields {
  id: string
  receiptId: string
  grnNumber: string
  receiptDate: string
  challanNumber: string | null
  challanDate: string | null
  gateEntryNumber: string | null
  gateEntryDate?: string | null
  billNumber?: string | null
  billDate?: string | null
  vehicleNo: string | null
  transporter: string | null
  notes: string | null
  cancelledAt: string | null
  cancelReason: string | null
  /** DRAFT, SUBMITTED (waiting for QC), INSPECTED (waiting for stock approval), POSTED (approved, in stock) or CANCELLED. */
  status: string
  statusLabel: string
  inspectedAt?: string | null
  inspectedByName?: string | null
  postedAt: string | null
  postedByName?: string | null
  receivedById?: string | null
  correctionOfId: string | null
  customerId: string
  customerName: string
  soNumber: string | null
  warehouseId: string
  warehouseName: string
  receivedByName: string | null
  lineCount: number
  itemId: string
  itemCode: string
  itemName: string
  uom: string
  itemType: string
  mainCategoryId: string
  mainCategoryName: string
  subCategoryId: string | null
  subCategoryName: string | null
  departmentId: string | null
  departmentName: string | null
  challanQty: number
  receivedQty: number
  /** Of what arrived, how much failed the check: held, never issued, until released or sent back. */
  rejectedQty?: number
  rejectReason?: string | null
  /** Of the rejected, how much an approver released for use. */
  releasedQty?: number
  /** Still held on this line. */
  heldQty?: number
  batchNumber: string | null
  markings: string | null
  /** The receipt's lot, JWLOT-2627-00001. */
  receiptLotNo?: string | null
  /** This material's lot under it, JWLOT-2627-00001-02. */
  lotNumber?: string | null
  /** How many packages it came in, and what: "5 Rolls". */
  packageCount?: number
  packUnit?: string | null
}

interface HeldRow extends ShadeFields {
  itemId: string
  itemCode: string
  itemName: string
  uom: string
  warehouseId: string
  warehouseName: string
  customerId: string
  customerName: string
  qty: number
  /** Of `qty`, what is held (rejected at receipt): on the rack, not usable. */
  onHold?: number
  lastMovedAt: string | null
  mainCategoryId: string
  mainCategoryName: string
  subCategoryName: string | null
  departmentId: string | null
  departmentName: string | null
}

/** One item on a return to the customer. */
interface ReturnRow extends ShadeFields {
  id: string
  returnId: string
  returnNumber: string
  returnDate: string
  reason: string
  reasonLabel: string
  grnNumber: string | null
  vehicleNo: string | null
  transporter: string | null
  lrNumber: string | null
  notes: string | null
  cancelledAt: string | null
  cancelReason: string | null
  customerId: string
  customerName: string
  warehouseId: string
  warehouseName: string
  createdByName: string | null
  lineCount: number
  itemId: string
  itemCode: string
  itemName: string
  uom: string
  hsnCode: string | null
  mainCategoryId: string
  mainCategoryName: string
  subCategoryName: string | null
  departmentId: string | null
  departmentName: string | null
  qty: number
  lineNotes: string | null
}

/** The sideways bar, easy to find and grab, as on Goods Receipt. */
const EASY_SIDEWAYS_BAR = '[&::-webkit-scrollbar]:h-3 [&::-webkit-scrollbar-track]:bg-secondary [&::-webkit-scrollbar-track]:rounded-full'
/** Room kept under the receipts list for the page numbers, when it is fitted to the screen. */
const TABLE_FOOT_ROOM = 72

/** Receipts and returns share the fields the filters read, so one filter row serves both tabs. */
type AnyRow = LineRow | ReturnRow
const isReceipt = (r: AnyRow): r is LineRow => 'receivedQty' in r
const dateOf = (r: AnyRow) => (isReceipt(r) ? r.receiptDate : r.returnDate)

type FilterKey = 'customer' | 'store' | 'category' | 'department' | 'arrival' | 'status'

const arrivalOf = (r: LineRow) =>
  r.receivedQty === r.challanQty ? 'match' : r.receivedQty < r.challanQty ? 'short' : 'excess'

const ARRIVAL_LABEL: Record<string, string> = { match: 'Matched their challan', short: 'Short', excess: 'More than challan' }

/** A receipt's status, as the Status filter knows it: approved receipts are the "active" ones. */
const RECEIPT_STATE: Record<string, string> = { DRAFT: 'draft', SUBMITTED: 'qc', INSPECTED: 'approval', POSTED: 'active', CANCELLED: 'cancelled' }
const STATE_LABEL: Record<string, string> = { draft: 'Draft', qc: 'QC pending', approval: 'Waiting for stock approval', active: 'Approved, in stock', cancelled: 'Cancelled' }

const valueOf: Record<FilterKey, (r: AnyRow) => string> = {
  customer: (r) => r.customerId,
  store: (r) => r.warehouseId,
  category: (r) => r.mainCategoryId,
  department: (r) => r.departmentId ?? 'none',
  arrival: (r) => (isReceipt(r) ? arrivalOf(r) : 'n/a'),
  status: (r) => (r.cancelledAt ? 'cancelled' : isReceipt(r) ? (RECEIPT_STATE[r.status] ?? 'active') : 'active'),
}

const FILTERS: Array<{ key: FilterKey; label: string; labelOf: (r: AnyRow) => string; noneLabel?: string }> = [
  { key: 'customer', label: 'Customer', labelOf: (r) => r.customerName },
  { key: 'store', label: 'Store', labelOf: (r) => r.warehouseName },
  { key: 'category', label: 'Category', labelOf: (r) => r.mainCategoryName },
  { key: 'department', label: 'Department', labelOf: (r) => r.departmentName ?? '', noneLabel: 'No department' },
  { key: 'arrival', label: 'Arrival', labelOf: (r) => (isReceipt(r) ? ARRIVAL_LABEL[arrivalOf(r)] : '') },
  { key: 'status', label: 'Status', labelOf: (r) => (r.cancelledAt ? 'Cancelled' : isReceipt(r) ? (STATE_LABEL[RECEIPT_STATE[r.status] ?? 'active'] ?? 'Approved, in stock') : 'Active') },
]

const qtyFmt = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
/** An item named in a sentence, with its design and colour when it has them: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const named = (r: { itemName: string } & ShadeFields) => (itemShade(r) ? `${r.itemName} (${itemShade(r)})` : r.itemName)

// Days are India's days.
const dayKey = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000)
const localIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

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
  { key: 'custom', label: 'Custom dates' },
]

const PAGE = 50

type View = 'receipts' | 'returns' | 'dashboard'

function CustomerMaterialScreen() {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const view: View = params.get('view') === 'dashboard' ? 'dashboard' : params.get('view') === 'returns' ? 'returns' : 'receipts'
  const setView = (v: View) => {
    const next = new URLSearchParams(params.toString())
    if (v === 'receipts') next.delete('view')
    else next.set('view', v)
    const qs = next.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }

  const [rows, setRows] = useState<LineRow[]>([])
  const [held, setHeld] = useState<HeldRow[]>([])
  const [returns, setReturns] = useState<ReturnRow[]>([])
  const [returning, setReturning] = useState<null | { customerId: string; warehouseId: string; itemId?: string; grnId?: string; reason?: string }>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [dialog, setDialog] = useState(false)
  /** A draft or submitted receipt open for changes, by id. */
  const [editing, setEditing] = useState<string | null>(null)
  /** The receipt open for QC. */
  const [qcFor, setQcFor] = useState<string | null>(null)
  /** The receipt being cancelled: asked why in a window (2 Dec 2026), not the browser's prompt. */
  const [cancelling, setCancelling] = useState<LineRow | null>(null)
  /** A receipt, or the row it was opened from, being deleted for good. */
  const [deleting, setDeleting] = useState<LineRow | null>(null)
  const [deleteWhole, setDeleteWhole] = useState(true)
  /** A receipt just saved: its stickers, ready to print. */
  const [inward, setInward] = useState<InwardRef | null>(null)
  /** Stock that just went out: its labels, and the packages it came from. */
  const [outward, setOutward] = useState<OutwardRef | null>(null)
  const [importing, setImporting] = useState(false)
  /** The approve-several window: open with these ticked ([] for every receipt waiting), or shut. */
  const [approving, setApproving] = useState<string[] | null>(null)
  /** What the sheet just imported, to tick once the import window is shut. */
  const [justImported, setJustImported] = useState<string[]>([])

  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<Partial<Record<FilterKey, string[]>>>({})
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [preset, setPreset] = useState('all')
  const [page, setPage] = useState(1)

  const latest = useRef(0)
  const load = useCallback(async () => {
    const id = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const [res, back] = await Promise.all([
        api.get<{ data: LineRow[]; held: HeldRow[] }>('/inventory/customer-grn/lines'),
        api.get<{ data: ReturnRow[] }>('/inventory/customer-return/lines'),
      ])
      if (id !== latest.current) return
      setRows(res.data)
      setHeld(res.held ?? [])
      setReturns(back.data)
    } catch (err) {
      if (id !== latest.current) return
      setError(
        err instanceof ApiError
          ? err.status === 403
            ? 'Your role does not allow viewing Job Work In.'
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

  useEffect(() => {
    setPage(1)
  }, [search, picked, from, to])

  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const inPeriod = useCallback(
    (r: AnyRow) => {
      const d = dayKey(dateOf(r))
      return (!from || d >= from) && (!to || d <= to)
    },
    [from, to],
  )
  const matchesSearch = useCallback(
    (r: AnyRow) => {
      if (!words.length) return true
      const hay = (
        isReceipt(r)
          ? `${r.grnNumber} ${r.lotNumber ?? ''} ${r.challanNumber ?? ''} ${r.customerName} ${r.itemCode} ${r.itemName} ${itemShade(r)} ${r.warehouseName} ${r.markings ?? ''} ${r.vehicleNo ?? ''}`
          : `${r.returnNumber} ${r.grnNumber ?? ''} ${r.customerName} ${r.itemCode} ${r.itemName} ${itemShade(r)} ${r.warehouseName} ${r.reasonLabel} ${r.vehicleNo ?? ''} ${r.lrNumber ?? ''}`
      ).toLowerCase()
      return words.every((w) => hay.includes(w))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [search],
  )

  /** Whether a row passes every filter except `skip` (a filter never narrows its own counts). */
  const passes = useCallback(
    (r: AnyRow, skip?: FilterKey) =>
      inPeriod(r) &&
      matchesSearch(r) &&
      (Object.entries(picked) as Array<[FilterKey, string[]]>).every(
        // Arrival means nothing for a return, so it never hides one.
        ([k, values]) => k === skip || !values?.length || (k === 'arrival' && !isReceipt(r)) || values.includes(valueOf[k](r)),
      ),
    [picked, matchesSearch, inPeriod],
  )

  const shown = useMemo(() => rows.filter((r) => passes(r)), [rows, passes])
  const shownReturns = useMemo(() => returns.filter((r) => passes(r)), [returns, passes])

  const choicesFor = (key: FilterKey): FilterChoice[] | undefined => {
    if (loading && !rows.length) return undefined
    const def = FILTERS.find((f) => f.key === key)!
    const labels = new Map<string, string>()
    const counts = new Map<string, number>()
    for (const r of (view === 'returns' ? returns : rows) as AnyRow[]) {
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
    return values.map((v) => ({ key: f.key, value: v, text: `${f.label}: ${choices.find((c) => c.value === v)?.label ?? '…'}` }))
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

  /*
   * The four figures, each for what the other filters leave and each a filter
   * itself. Receipts are counted once however many items they hold.
   */
  const figures = useMemo(() => {
    const noStatus = rows.filter((r) => passes(r, 'status'))
    const noArrival = rows.filter((r) => passes(r, 'arrival'))
    return {
      receipts: new Set(shown.filter((r) => r.status === 'POSTED').map((r) => r.receiptId)).size,
      forQc: new Set(noStatus.filter((r) => r.status === 'SUBMITTED').map((r) => r.receiptId)).size,
      forApproval: new Set(noStatus.filter((r) => r.status === 'INSPECTED').map((r) => r.receiptId)).size,
      drafts: new Set(noStatus.filter((r) => r.status === 'DRAFT').map((r) => r.receiptId)).size,
      items: shown.length,
      customers: new Set(shown.map((r) => r.customerId)).size,
      mismatched: noArrival.filter((r) => !r.cancelledAt && arrivalOf(r) !== 'match').length,
      cancelled: new Set(noStatus.filter((r) => r.cancelledAt).map((r) => r.receiptId)).size,
    }
  }, [rows, shown, passes])

  // What is still with us, narrowed by the filters that apply to it.
  const heldShown = useMemo(() => {
    const only = (key: FilterKey, v: string) => !picked[key]?.length || picked[key]!.includes(v)
    return held.filter(
      (h) =>
        only('customer', h.customerId) &&
        only('store', h.warehouseId) &&
        only('category', h.mainCategoryId) &&
        only('department', h.departmentId ?? 'none') &&
        (!words.length ||
          words.every((w) => `${h.customerName} ${h.itemCode} ${h.itemName} ${itemShade(h)} ${h.warehouseName}`.toLowerCase().includes(w))),
    )
  }, [held, picked, words])

  /*
   * Cancel asks why in a window of its own (2 Dec 2026). It was the browser's
   * prompt, which quietly did nothing with a reason under five letters — so a
   * cancel looked as if it had not worked. Done, the rows say so at once and
   * the list catches up behind, rather than the screen waiting on a reload.
   */
  const cancel = (r: LineRow) => setCancelling(r)
  const confirmCancel = async (reason: string) => {
    const r = cancelling
    if (!r) return
    setBusy(r.receiptId)
    setError(null)
    setMessage(null)
    try {
      const res = await api.patch<{ message?: string }>(`/inventory/customer-grn/${r.receiptId}/cancel`, { reason })
      const at = new Date().toISOString()
      setRows((prev) => prev.map((x) => (x.receiptId === r.receiptId ? { ...x, status: 'CANCELLED', statusLabel: 'Cancelled', cancelledAt: at, cancelReason: reason } : x)))
      if (res.message) setMessage(res.message)
      void load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel it.')
    } finally {
      setCancelling(null)
      setBusy(null)
    }
  }

  /*
   * Delete for good (2 Dec 2026): a test or a mistake that never reached
   * stock, the whole receipt or the one row it was opened from. One approved
   * into stock stays on record as cancelled; the server says so, and refuses
   * one with a return, a job work challan or a corrected copy against it.
   */
  const mayDelete = can('inventory', 'delete')
  const neverInStock = (r: LineRow) => r.status !== 'POSTED' && !r.postedAt
  const openDelete = (r: LineRow) => {
    setDeleteWhole(r.lineCount === 1)
    setDeleting(r)
  }
  const confirmDelete = async (reason: string) => {
    const r = deleting
    if (!r) return
    const whole = deleteWhole || r.lineCount === 1
    setBusy(r.receiptId)
    setError(null)
    setMessage(null)
    try {
      const res = whole
        ? await api.delete<{ message?: string }>(`/inventory/customer-grn/${r.receiptId}`, { reason })
        : await api.delete<{ message?: string }>(`/inventory/customer-grn/${r.receiptId}/lines/${r.id}`, { reason })
      setRows((prev) =>
        whole
          ? prev.filter((x) => x.receiptId !== r.receiptId)
          : prev.filter((x) => x.id !== r.id).map((x) => (x.receiptId === r.receiptId ? { ...x, lineCount: x.lineCount - 1 } : x)),
      )
      if (res.message) setMessage(res.message)
      void load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete it.')
    } finally {
      setDeleting(null)
      setBusy(null)
    }
  }

  const mayApprove = can('inventory', 'approve')
  const mayQc = can('inventory', 'edit')
  const me = (currentUser() as { id?: string } | null)?.id ?? null
  /** Waiting for stock approval with no QC on record: it came from a sheet, which skips QC. */
  const fromSheet = (r: LineRow) => r.status === 'INSPECTED' && !r.inspectedAt

  // Every receipt waiting for stock approval, one each, for approving several at once.
  const waiting = useMemo(() => {
    const by = new Map<string, WaitingReceipt>()
    for (const r of rows) {
      if (r.status !== 'INSPECTED' || r.cancelledAt) continue
      let w = by.get(r.receiptId)
      if (!w) {
        w = {
          id: r.receiptId,
          grnNumber: r.grnNumber,
          receiptDate: r.receiptDate,
          customerName: r.customerName,
          warehouseName: r.warehouseName,
          challanNumber: r.challanNumber,
          soNumber: r.soNumber,
          imported: !r.inspectedAt,
          inspectedByName: r.inspectedByName ?? null,
          lines: [],
        }
        by.set(r.receiptId, w)
      }
      w.lines.push({ itemName: named(r), uom: r.uom, received: r.receivedQty, rejected: r.rejectedQty ?? 0, rejectReason: r.rejectReason ?? null })
    }
    return [...by.values()].sort((a, b) => a.receiptDate.localeCompare(b.receiptDate) || a.grnNumber.localeCompare(b.grnNumber))
  }, [rows])

  /**
   * What can be done with a receipt where it stands: a draft is finished and
   * handed to QC, QC checks it, an approver approves it into stock, and one in
   * stock is corrected.
   */
  const receiptActions = (r: LineRow) => {
    const spin = busy === r.receiptId
    const icon = (i: ReactNode) => (spin ? <Loader2 size={14} className="animate-spin" /> : i)
    const all = `all ${r.lineCount} ${r.lineCount === 1 ? 'item' : 'items'}`
    const items: Array<{ key: string; label: string; icon: ReactNode; onClick?: () => void; href?: string; newTab?: boolean; danger?: boolean; disabled?: boolean }> = []
    if (r.status === 'DRAFT') {
      items.push({ key: 'edit', label: 'Edit', icon: <Pencil size={14} />, onClick: () => setEditing(r.receiptId), disabled: spin })
      items.push({ key: 'submit', label: 'Hand over for QC', icon: icon(<Send size={14} />), onClick: () => void submit(r), disabled: spin })
      items.push({ key: 'cancel', label: `Cancel (${all})`, icon: icon(<Ban size={14} />), onClick: () => void cancel(r), danger: true, disabled: spin })
    } else if (r.status === 'SUBMITTED') {
      // QC is someone other than whoever received it, unless an approver.
      if (mayQc && (mayApprove || r.receivedById !== me)) items.push({ key: 'qc', label: 'Record QC', icon: <ClipboardCheck size={14} />, onClick: () => setQcFor(r.receiptId), disabled: spin })
      // Whoever received it, or an approver, may still put the count right.
      if (r.receivedById === me || mayApprove) items.push({ key: 'edit', label: 'Change what was received', icon: <Pencil size={14} />, onClick: () => setEditing(r.receiptId), disabled: spin })
      if (mayQc) items.push({ key: 'back', label: 'Send back to receiving', icon: icon(<CornerUpLeft size={14} />), onClick: () => void sendBack(r), disabled: spin })
      items.push({ key: 'cancel', label: `Cancel (${all})`, icon: icon(<Ban size={14} />), onClick: () => void cancel(r), danger: true, disabled: spin })
    } else if (r.status === 'INSPECTED') {
      if (mayApprove) items.push({ key: 'post', label: 'Approve into stock', icon: icon(<BadgeCheck size={14} />), onClick: () => void post(r), disabled: spin })
      // A sheet's receipt skips QC: if it is wrong, it goes back to receiving to be put right.
      if (mayQc && !fromSheet(r)) items.push({ key: 'qc', label: mayApprove ? 'Review QC' : 'Check QC again', icon: <ClipboardCheck size={14} />, onClick: () => setQcFor(r.receiptId), disabled: spin })
      if (mayApprove) items.push({ key: 'back', label: fromSheet(r) ? 'Send back to receiving' : 'Send back to QC', icon: icon(<CornerUpLeft size={14} />), onClick: () => void sendBack(r), disabled: spin })
      items.push({ key: 'cancel', label: `Cancel (${all})`, icon: icon(<Ban size={14} />), onClick: () => void cancel(r), danger: true, disabled: spin })
    } else if (r.status === 'POSTED') {
      items.push({ key: 'print', label: 'Print receipt', icon: <Printer size={14} />, href: `/print/customer-grn/${r.receiptId}`, newTab: true })
      // The roll / package stickers made when it was approved, any time after (owner, 11 Dec 2026) — as on Goods Receipt.
      items.push({ key: 'stickers', label: 'Print stickers', icon: <Tags size={14} />, onClick: () => void printDocStickers({ type: 'CUSTOMER_GRN', id: r.receiptId }).then(setMessage) })
      if ((r.heldQty ?? 0) > 0) {
        if (mayApprove) items.push({ key: 'release', label: `Release from hold (${qtyFmt(r.heldQty ?? 0)} ${r.uom})`, icon: icon(<ShieldCheck size={14} />), onClick: () => void release(r), disabled: spin })
        items.push({ key: 'return', label: 'Send rejected back to customer', icon: <Undo2 size={14} />, onClick: () => setReturning({ customerId: r.customerId, warehouseId: r.warehouseId, itemId: r.itemId, grnId: r.receiptId, reason: 'REJECTED' }) })
      }
      items.push({ key: 'correct', label: 'Cancel & correct', icon: icon(<RotateCcw size={14} />), onClick: () => void correct(r), disabled: spin })
      items.push({ key: 'cancel', label: `Cancel receipt (${all})`, icon: icon(<Ban size={14} />), onClick: () => void cancel(r), danger: true, disabled: spin })
    } else {
      items.push({ key: 'print', label: 'Print receipt', icon: <Printer size={14} />, href: `/print/customer-grn/${r.receiptId}`, newTab: true })
    }
    if (mayDelete && neverInStock(r)) items.push({ key: 'delete', label: 'Delete for good…', icon: icon(<Trash2 size={14} />), onClick: () => openDelete(r), danger: true, disabled: spin })
    return items
  }

  /** Which receipt's items are open under it. */
  const [openReceipt, setOpenReceipt] = useState<string | null>(null)

  /** A receipt's quantities added up, one figure per unit — never mixed. */
  const byUnit = (lines: LineRow[]) => {
    const m = new Map<string, { uom: string; challan: number; received: number; rejected: number }>()
    for (const l of lines) {
      const t = m.get(l.uom) ?? { uom: l.uom, challan: 0, received: 0, rejected: 0 }
      t.challan += l.challanQty
      t.received += l.receivedQty
      t.rejected += l.rejectedQty ?? 0
      m.set(l.uom, t)
    }
    return [...m.values()]
  }

  /** Where the receipt stands, as one badge; what lies behind it on hover. */
  const statusCell = (r: LineRow): ReactNode => {
    if (r.cancelledAt || r.status === 'CANCELLED') return <span className="badge-neutral" title={r.cancelReason ?? 'Cancelled'}>Cancelled</span>
    if (r.status === 'DRAFT') return <span className="badge-neutral" title="Not handed over: not on the books yet">Draft</span>
    if (r.status === 'SUBMITTED') {
      // Handed over and not checked yet: pressed, it opens the check, for whoever may do it.
      return mayQc && (mayApprove || r.receivedById !== me) ? (
        <button
          type="button"
          className="badge-warning cursor-pointer hover:opacity-80"
          title={`No QC on ${r.grnNumber} yet — press to check it now. On hold, not in stock.`}
          onClick={(ev) => {
            ev.stopPropagation()
            setQcFor(r.receiptId)
          }}
        >
          QC pending
        </button>
      ) : (
        <span className="badge-warning" title="Waiting for QC: on hold, not in stock">
          QC pending
        </span>
      )
    }
    if (r.status === 'INSPECTED')
      return (
        <span className="badge-warning" title={`${fromSheet(r) ? 'From a sheet, no QC' : `QC by ${r.inspectedByName ?? '—'}`}; not in stock yet`}>
          Waiting for approval
        </span>
      )
    return (
      <span
        className="badge-success"
        title={[r.inspectedByName ? `QC by ${r.inspectedByName}` : 'No QC on record', r.postedByName ? `approved by ${r.postedByName}` : '', r.correctionOfId ? 'corrected copy' : '']
          .filter(Boolean)
          .join(' · ')}
      >
        Approved
      </span>
    )
  }

  /** The receipt's own menu: what acts on the whole receipt. An item's own actions are on its row below. */
  const receiptMenu = (r: LineRow) =>
    receiptActions(r)
      .filter((a) => a.key !== 'release' && a.key !== 'return')
      .map((a) =>
        a.key === 'delete'
          ? {
              ...a,
              label: r.lineCount > 1 ? 'Delete the receipt for good…' : a.label,
              onClick: () => {
                setDeleteWhole(true)
                setDeleting(r)
              },
            }
          : a,
      )

  /** An item's own actions on its row in What arrived: its held rejects, or deleting just it. */
  const lineMenu = (l: LineRow) => [
    ...receiptActions(l).filter((a) => a.key === 'release' || a.key === 'return'),
    ...(mayDelete && neverInStock(l) && l.lineCount > 1
      ? [
          {
            key: 'delete-line',
            label: 'Delete this item for good…',
            icon: <Trash2 size={14} />,
            onClick: () => {
              setDeleteWhole(false)
              setDeleting(l)
            },
            danger: true,
            disabled: busy === l.receiptId,
          },
        ]
      : []),
  ]

  /** Runs one action on a receipt and reloads; the server's message is shown either way. */
  const act = async (r: LineRow, run: () => Promise<{ message?: string }>, fallback: string) => {
    setBusy(r.receiptId)
    setError(null)
    setMessage(null)
    try {
      const res = await run()
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback)
    } finally {
      setBusy(null)
    }
  }

  const submit = (r: LineRow) => act(r, () => api.post(`/inventory/customer-grn/${r.receiptId}/submit`, {}), 'Could not hand it over.')
  const post = (r: LineRow) => {
    const lines = rows.filter((x) => x.receiptId === r.receiptId)
    const said = lines
      .map((x) => `• ${named(x)}: ${qtyFmt(x.receivedQty - (x.rejectedQty ?? 0))} ${x.uom} passed${x.rejectedQty ? `, ${qtyFmt(x.rejectedQty)} rejected (${x.rejectReason ?? 'no reason'})` : ''}`)
      .join('\n')
    if (!confirm(`Approve ${r.grnNumber} into stock?\n\n${fromSheet(r) ? 'From a sheet, with no QC' : `QC${r.inspectedByName ? ` (${r.inspectedByName})` : ''} found`}:\n${said}\n\nWhat passed becomes ${r.customerName}'s usable stock; anything rejected is held apart. Its stickers are made now, and it is never edited again.`)) return
    return act(
      r,
      async () => {
        const res = await api.post<{ message?: string; data: { id: string } }>(`/inventory/customer-grn/${r.receiptId}/post`, {})
        setInward({ type: 'CUSTOMER_GRN', id: res.data.id })
        return res
      },
      'Could not approve it.',
    )
  }
  const sendBack = (r: LineRow) => {
    const toReceiving = r.status === 'SUBMITTED' || fromSheet(r)
    const reason = prompt(toReceiving ? `What needs putting right on ${r.grnNumber}? It goes back to receiving as a draft.` : `What should QC check again on ${r.grnNumber}?`)
    if (!reason || reason.trim().length < 5) return
    return act(
      r,
      () => api.post(`/inventory/customer-grn/${r.receiptId}/send-back`, { reason: reason.trim(), ...(fromSheet(r) ? { to: 'RECEIVING' } : {}) }),
      'Could not send it back.',
    )
  }
  const correct = (r: LineRow) => {
    const reason = prompt(
      `What was wrong with ${r.grnNumber}?\n\nIt is cancelled — refused if any of it has been issued or sent back — and a copy opens as a draft for you to put right and post.`,
    )
    if (!reason || reason.trim().length < 5) return
    return act(
      r,
      async () => {
        const res = await api.post<{ message?: string; data: { id: string } }>(`/inventory/customer-grn/${r.receiptId}/correct`, { reason: reason.trim() })
        setEditing(res.data.id)
        return res
      },
      'Could not correct it.',
    )
  }
  const release = (r: LineRow) => {
    const held = r.heldQty ?? 0
    const qtyText = prompt(`How much of the ${qtyFmt(held)} ${r.uom} of ${named(r)} held on ${r.grnNumber} can be used after all?`, String(held))
    if (!qtyText) return
    const qty = Number(qtyText)
    if (!(qty > 0) || qty > held + 1e-9) return setError(`Enter a quantity above nought and no more than the ${qtyFmt(held)} ${r.uom} held.`)
    const reason = prompt(`Why can it be used? This is kept with the receipt.`)
    if (!reason || reason.trim().length < 5) return
    return act(r, () => api.post(`/inventory/customer-grn/${r.receiptId}/release`, { lineId: r.id, qty, reason: reason.trim() }), 'Could not release it.')
  }

  /** What the filters leave, as a spreadsheet: every item row with its receipt. */
  const exportRows = async () => {
    setExporting(true)
    try {
      const XLSX = await import('xlsx')
      if (view === 'returns') {
        const book = XLSX.utils.book_new()
        const sheet = XLSX.utils.json_to_sheet(
          shownReturns.map((r) => ({
            Return: r.returnNumber,
            'Returned On': dayKey(r.returnDate),
            Customer: r.customerName,
            'Against Receipt': r.grnNumber ?? '',
            Reason: r.reasonLabel,
            'From Store': r.warehouseName,
            'Item Code': r.itemCode,
            'Item Name': r.itemName,
            'Design No.': itemShadeCols(r).designNo,
            Colour: itemShadeCols(r).colour,
            Size: itemShadeCols(r).size,
            Category: r.mainCategoryName,
            'Sub Category': r.subCategoryName ?? '',
            HSN: r.hsnCode ?? '',
            Qty: r.qty,
            Unit: r.uom,
            'Vehicle No': r.vehicleNo ?? '',
            Transport: r.transporter ?? '',
            'LR No': r.lrNumber ?? '',
            Status: r.cancelledAt ? 'Cancelled' : 'Returned',
            'Cancel Reason': r.cancelReason ?? '',
            'Returned By': r.createdByName ?? '',
            Note: [r.notes, r.lineNotes].filter(Boolean).join(' · '),
          })),
        )
        sheet['!cols'] = [14, 12, 26, 15, 26, 20, 14, 30, 12, 14, 8, 18, 18, 10, 10, 7, 13, 16, 12, 10, 26, 18, 30].map((wch) => ({ wch }))
        XLSX.utils.book_append_sheet(book, sheet, 'Returned To Customers')
        XLSX.writeFile(book, `customer-returns-${dayKey(new Date())}.xlsx`)
        return
      }
      const sheet = XLSX.utils.json_to_sheet(
        shown.map((r) => ({
          Receipt: r.grnNumber,
          'Receipt Lot': r.receiptLotNo ?? '',
          'Received On': dayKey(r.receiptDate),
          Customer: r.customerName,
          'Their Challan No': r.challanNumber ?? '',
          'Their Challan Date': r.challanDate ? dayKey(r.challanDate) : '',
          'Against Order': r.soNumber ?? '',
          Store: r.warehouseName,
          'Gate Entry No': r.gateEntryNumber ?? '',
          'Gate Entry Date': r.gateEntryDate ? dayKey(r.gateEntryDate) : '',
          'Their Bill No': r.billNumber ?? '',
          'Their Bill Date': r.billDate ? dayKey(r.billDate) : '',
          'Vehicle No': r.vehicleNo ?? '',
          Transport: r.transporter ?? '',
          'Item Code': r.itemCode,
          'Item Name': r.itemName,
          'Design No.': itemShadeCols(r).designNo,
          Colour: itemShadeCols(r).colour,
          Size: itemShadeCols(r).size,
          'Lot No': r.lotNumber ?? '',
          Category: r.mainCategoryName,
          'Sub Category': r.subCategoryName ?? '',
          Department: r.departmentName ?? '',
          'Their Challan Qty': r.challanQty,
          'Arrived Qty': r.receivedQty,
          'Short / Excess': Number((r.receivedQty - r.challanQty).toFixed(3)),
          'Rejected Qty': r.rejectedQty ?? 0,
          'Accepted Qty': Number((r.receivedQty - (r.rejectedQty ?? 0)).toFixed(3)),
          Unit: r.uom,
          'Their Markings': r.markings ?? '',
          Status: r.cancelledAt ? 'Cancelled' : 'Active',
          'Cancel Reason': r.cancelReason ?? '',
          'Received By': r.receivedByName ?? '',
          Note: r.notes ?? '',
        })),
      )
      sheet['!cols'] = [15, 18, 12, 26, 16, 14, 14, 20, 13, 13, 13, 13, 13, 16, 14, 30, 12, 14, 8, 21, 18, 18, 14, 12, 12, 12, 11, 11, 7, 18, 10, 26, 18, 30].map((wch) => ({ wch }))
      const book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, sheet, 'Job Work In')
      if (heldShown.length) {
        XLSX.utils.book_append_sheet(
          book,
          XLSX.utils.json_to_sheet(
            heldShown.map((h) => ({
              Customer: h.customerName,
              'Item Code': h.itemCode,
              'Item Name': h.itemName,
              'Design No.': itemShadeCols(h).designNo,
              Colour: itemShadeCols(h).colour,
              Size: itemShadeCols(h).size,
              Category: h.mainCategoryName,
              Store: h.warehouseName,
              'Still Here': h.qty,
              Unit: h.uom,
              'Last Moved': h.lastMovedAt ? dayKey(h.lastMovedAt) : '',
            })),
          ),
          'Still With Us',
        )
      }
      XLSX.writeFile(book, `customer-material-${dayKey(new Date())}.xlsx`)
    } catch {
      setError('The export could not be made.')
    } finally {
      setExporting(false)
    }
  }

  // ── dashboard figures ──
  const trend = useMemo(() => {
    const live = shown.filter((r) => !r.cancelledAt)
    const back = shownReturns.filter((r) => !r.cancelledAt)
    if (!live.length && !back.length) return []
    const days = [...live.map((r) => dayKey(r.receiptDate)), ...back.map((r) => dayKey(r.returnDate))].sort()
    const start = new Date(`${from || days[0]}T00:00:00`)
    const end = new Date(`${to || days[days.length - 1]}T00:00:00`)
    const span = Math.round((end.getTime() - start.getTime()) / 86400000) + 1
    const unit = span <= 45 ? 'day' : span <= 200 ? 'week' : 'month'
    const keyOf = (d: Date) => {
      if (unit === 'day') return localIso(d)
      if (unit === 'month') return localIso(d).slice(0, 7)
      const m = new Date(d)
      m.setDate(m.getDate() - ((m.getDay() + 6) % 7))
      return localIso(m)
    }
    const map = new Map<string, { key: string; label: string; from: string; to: string; received: number; returned: number; receipts: number; ids: Set<string> }>()
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const k = keyOf(d)
      const cur = map.get(k)
      if (cur) cur.to = localIso(d)
      else {
        const label =
          unit === 'month'
            ? d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
            : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
        map.set(k, { key: k, label, from: localIso(d), to: localIso(d), received: 0, returned: 0, receipts: 0, ids: new Set() })
      }
    }
    for (const r of live) {
      const b = map.get(keyOf(new Date(`${dayKey(r.receiptDate)}T00:00:00`)))
      if (!b) continue
      b.received += 1
      b.ids.add(r.receiptId)
      b.receipts = b.ids.size
    }
    for (const r of back) {
      const b = map.get(keyOf(new Date(`${dayKey(r.returnDate)}T00:00:00`)))
      if (b) b.returned += 1
    }
    return [...map.values()]
  }, [shown, shownReturns, from, to])

  const slices = (key: FilterKey, labelOf: (r: LineRow) => string) => {
    const m = new Map<string, { value: string; label: string; count: number }>()
    for (const r of shown) {
      if (r.cancelledAt) continue
      const v = valueOf[key](r)
      const cur = m.get(v) ?? { value: v, label: labelOf(r), count: 0 }
      cur.count += 1
      m.set(v, cur)
    }
    return [...m.values()].sort((a, b) => b.count - a.count)
  }
  const live = shown.filter((r) => !r.cancelledAt)
  const arrival = {
    match: live.filter((r) => arrivalOf(r) === 'match').length,
    short: live.filter((r) => arrivalOf(r) === 'short').length,
    excess: live.filter((r) => arrivalOf(r) === 'excess').length,
  }
  const storeCols = (() => {
    const m = new Map<string, { value: string; label: string; received: number; held: number }>()
    for (const r of live) {
      const cur = m.get(r.warehouseId) ?? { value: r.warehouseId, label: r.warehouseName, received: 0, held: 0 }
      cur.received += 1
      m.set(r.warehouseId, cur)
    }
    for (const h of heldShown) {
      const cur = m.get(h.warehouseId) ?? { value: h.warehouseId, label: h.warehouseName, received: 0, held: 0 }
      cur.held += 1
      m.set(h.warehouseId, cur)
    }
    return [...m.values()].sort((a, b) => b.received + b.held - (a.received + a.held))
  })()


  /*
   * A row per receipt, its items in the panel under it (10 Dec 2026, the
   * owner: "like purchase — the first row basic details, expanded each item
   * and lot"): the lines that pass the filters, grouped by their receipt in
   * the order they came.
   */
  const receiptsShown = useMemo(() => {
    const m = new Map<string, LineRow[]>()
    for (const r of shown) {
      const g = m.get(r.receiptId)
      if (g) g.push(r)
      else m.set(r.receiptId, [r])
    }
    return [...m.values()]
  }, [shown])
  const pages = Math.ceil(receiptsShown.length / PAGE) || 1
  const pageReceipts = receiptsShown.slice((page - 1) * PAGE, page * PAGE)
  const returnPages = Math.ceil(shownReturns.length / PAGE) || 1
  const returnPageRows = shownReturns.slice((page - 1) * PAGE, page * PAGE)
  const liveReturns = shownReturns.filter((r) => !r.cancelledAt)

  /* ── the dashboard's figures, from what the filters leave ── */
  const today = dayKey(new Date())
  /** Quantities per unit, biggest first: metres are never added to pieces. */
  const sumBy = (xs: Array<{ uom: string; qty: number }>): UnitQty => {
    const m = new Map<string, number>()
    for (const x of xs) if (x.qty) m.set(x.uom, (m.get(x.uom) ?? 0) + x.qty)
    return [...m.entries()].map(([uom, qty]) => ({ uom, qty: Math.round(qty * 1000) / 1000 })).sort((a, b) => b.qty - a.qty)
  }
  const heldQty = sumBy(heldShown.map((h) => ({ uom: h.uom, qty: h.qty })))
  const receivedQty = sumBy(live.map((r) => ({ uom: r.uom, qty: r.receivedQty })))
  const returnedQty = sumBy(liveReturns.map((r) => ({ uom: r.uom, qty: r.qty })))
  const rejectedLines = live.filter((r) => (r.rejectedQty ?? 0) > 0)
  const rejectedQty = sumBy(rejectedLines.map((r) => ({ uom: r.uom, qty: r.rejectedQty ?? 0 })))
  const receiptCount = new Set(live.map((r) => r.receiptId)).size
  const returnCount = new Set(liveReturns.map((r) => r.returnId)).size

  const heldByCustomer = (() => {
    const m = new Map<string, { id: string; name: string; lines: number; rows: Array<{ uom: string; qty: number }> }>()
    for (const h of heldShown) {
      const cur = m.get(h.customerId) ?? { id: h.customerId, name: h.customerName, lines: 0, rows: [] }
      cur.lines += 1
      cur.rows.push({ uom: h.uom, qty: h.qty })
      m.set(h.customerId, cur)
    }
    return [...m.values()].map((c) => ({ id: c.id, name: c.name, lines: c.lines, qty: sumBy(c.rows) })).sort((a, b) => b.lines - a.lines)
  })()

  const unitTiles = (() => {
    const uoms = new Set([...heldQty, ...receivedQty, ...returnedQty].map((q) => q.uom))
    const of = (q: UnitQty, u: string) => q.find((x) => x.uom === u)?.qty ?? 0
    return [...uoms]
      .map((u) => ({
        uom: u,
        held: of(heldQty, u),
        items: new Set(heldShown.filter((h) => h.uom === u).map((h) => h.itemId)).size,
        received: of(receivedQty, u),
        returned: of(returnedQty, u),
      }))
      .sort((a, b) => b.held - a.held || b.received - a.received)
  })()

  const ageOf = (h: HeldRow) => (h.lastMovedAt ? Math.max(0, daysBetween(dayKey(h.lastMovedAt), today)) : 0)
  const ageBuckets = [
    { key: '30', label: '0–30 days', max: 30 },
    { key: '60', label: '31–60', max: 60 },
    { key: '90', label: '61–90', max: 90 },
    { key: '180', label: '91–180', max: 180 },
    { key: 'old', label: 'Over 180', max: Infinity },
  ].map((b, i, all) => ({
    key: b.key,
    label: b.label,
    lines: heldShown.filter((h) => ageOf(h) <= b.max && (i === 0 || ageOf(h) > all[i - 1].max)).length,
  }))
  const oldest = heldShown.reduce<HeldRow | null>((o, h) => (!o || ageOf(h) > ageOf(o) ? h : o), null)
  const avgAge = heldShown.length ? Math.round(heldShown.reduce((t, h) => t + ageOf(h), 0) / heldShown.length) : 0

  const customerRank = (() => {
    const m = new Map<string, { id: string; name: string; value: number; rows: Array<{ uom: string; qty: number }> }>()
    for (const r of live) {
      const cur = m.get(r.customerId) ?? { id: r.customerId, name: r.customerName, value: 0, rows: [] }
      cur.value += 1
      cur.rows.push({ uom: r.uom, qty: r.receivedQty })
      m.set(r.customerId, cur)
    }
    return [...m.values()]
      .map((c) => ({ id: c.id, name: c.name, value: c.value, tag: `${c.value} · ${unitLine(sumBy(c.rows), 1)}` }))
      .sort((a, b) => b.value - a.value)
  })()

  /** Category › sub-category and department › category, from receipts in the period and what is here now. */
  const breakdown = (() => {
    type Place = { itemId: string; mainCategoryName: string; subCategoryName: string | null; departmentName: string | null }
    type Acc = { name: string; items: Set<string>; lines: number; received: Array<{ uom: string; qty: number }>; held: Array<{ uom: string; qty: number }>; kids: Map<string, Acc> }
    const mk = (name: string): Acc => ({ name, items: new Set(), lines: 0, received: [], held: [], kids: new Map() })
    const build = (top: (r: Place) => string, sub: (r: Place) => string): MaterialBreakRow[] => {
      const m = new Map<string, Acc>()
      const at = (r: Place) => {
        const t = m.get(top(r)) ?? mk(top(r))
        m.set(t.name, t)
        const k = t.kids.get(sub(r)) ?? mk(sub(r))
        t.kids.set(k.name, k)
        return [t, k]
      }
      for (const r of live)
        for (const a of at(r)) {
          a.items.add(r.itemId)
          a.lines += 1
          a.received.push({ uom: r.uom, qty: r.receivedQty })
        }
      for (const h of heldShown)
        for (const a of at(h)) {
          a.items.add(h.itemId)
          a.held.push({ uom: h.uom, qty: h.qty })
        }
      const total = live.length || 1
      const out = (a: Acc): MaterialBreakRow => ({
        name: a.name,
        items: a.items.size,
        lines: a.lines,
        received: sumBy(a.received),
        held: sumBy(a.held),
        share: Math.round((a.lines / total) * 100),
      })
      const order = (x: Acc, y: Acc) => y.lines - x.lines || y.held.length - x.held.length || x.name.localeCompare(y.name)
      return [...m.values()].sort(order).map((a) => ({ ...out(a), children: [...a.kids.values()].sort(order).map(out) }))
    }
    return {
      categories: build((r) => r.mainCategoryName, (r) => r.subCategoryName ?? 'No sub-category'),
      departments: build((r) => r.departmentName ?? 'No department', (r) => r.mainCategoryName),
    }
  })()

  const pct = (n: number) => (live.length ? Math.round((n / live.length) * 100) : 0)
  const highlights = [
    heldByCustomer[0] && {
      icon: Users,
      tone: TONE.sky,
      text: (
        <>
          <span className="font-semibold">{heldByCustomer[0].name}</span> has the most with us — {unitLine(heldByCustomer[0].qty)}
        </>
      ),
    },
    live.length > 0 &&
      (arrival.short
        ? { icon: AlertTriangle, tone: TONE.rose, text: `${arrival.short} of ${live.length} items arrived short of their challan` }
        : { icon: CheckCircle2, tone: TONE.emerald, text: 'Nothing arrived short of its challan' }),
    rejectedLines.length > 0 && {
      icon: XCircle,
      tone: TONE.rose,
      text: `${unitLine(rejectedQty)} rejected at QC, waiting to go back`,
    },
    oldest &&
      ageOf(oldest) > 0 && {
        icon: Hourglass,
        tone: ageOf(oldest) > 90 ? TONE.rose : TONE.amber,
        text: (
          <>
            {oldest.customerName}&apos;s <span className="font-semibold">{named(oldest)}</span> has not moved for {ageOf(oldest)}{' '}
            {ageOf(oldest) === 1 ? 'day' : 'days'}
          </>
        ),
      },
    returnCount > 0 && { icon: Undo2, tone: TONE.violet, text: `${unitLine(returnedQty)} sent back on ${returnCount} ${returnCount === 1 ? 'return' : 'returns'}` },
  ].filter(Boolean) as Array<{ icon: React.ElementType; tone: string; text: React.ReactNode }>

  const cancelReturn = async (r: ReturnRow) => {
    const reason = prompt(
      `Why is ${r.returnNumber} being cancelled?\n\nAll ${r.lineCount} ${r.lineCount === 1 ? 'item' : 'items'} on it come back onto our racks under ${r.customerName}'s name.`,
    )
    if (!reason || reason.trim().length < 5) return
    setBusy(r.returnId)
    setError(null)
    setMessage(null)
    try {
      const res = await api.patch<{ message?: string }>(`/inventory/customer-return/${r.returnId}/cancel`, { reason: reason.trim() })
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(null)
    }
  }

  const filterBar = (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-10 min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
          <Search size={14} className="text-muted-foreground" />
          <input
            className="flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            placeholder="Search receipt, challan, item..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search Job Work In"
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
            title="Received from"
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
            title="Received up to"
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
        {FILTERS.filter((f) => f.key !== 'department' && !(view === 'returns' && f.key === 'arrival')).map((f) => (
          <FilterMenu
            key={f.key}
            label={f.label}
            choices={choicesFor(f.key)}
            selected={picked[f.key] ?? []}
            onChange={(next) => setFilter(f.key, next)}
          />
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
            {view === 'returns' ? `${shownReturns.length} of ${returns.length}` : `${shown.length} of ${rows.length}`} items
          </span>
        </div>
      )}
    </div>
  )

  return (
    <div className="space-y-4">
      {/* The title, the two tabs beside it, and the buttons on the right: one line. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <h1 className="page-title">Job Work In</h1>
          <div className="flex rounded-lg border border-border bg-secondary p-1" role="tablist">
            {([
              { key: 'receipts', label: 'Receipts', icon: List },
              { key: 'returns', label: 'Returns', icon: Undo2 },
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
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          {/* A customer's whole account of their material, to print or send them. */}
          <Link
            href={`/print/customer-material-statement${picked.customer?.length === 1 ? `?customerId=${picked.customer[0]}` : ''}`}
            target="_blank"
            className="btn-secondary"
            title="Everything received, used, returned and still here, for one customer"
          >
            <FileText size={15} /> Statement
          </Link>
          <button className="btn-secondary" onClick={() => setImporting(true)} title="Receipts from a spreadsheet">
            <FileSpreadsheet size={15} /> Import
          </button>
          <button
            className="btn-secondary"
            onClick={() => void exportRows()}
            disabled={exporting || (view === 'returns' ? shownReturns.length === 0 : shown.length === 0)}
            title={narrowed ? 'Export the rows the filters leave' : 'Export every row'}
          >
            {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Export
          </button>
          <button
            className="btn-secondary"
            onClick={() => setReturning({ customerId: '', warehouseId: '' })}
            disabled={!held.length}
            title={held.length ? "Send a customer's material back to them" : 'Nothing received on Job Work In is with us to return'}
          >
            <Undo2 size={15} /> Return material
          </button>
          <button className="btn-primary" onClick={() => setDialog(true)} data-hotkey="new" aria-keyshortcuts="Alt+N">
            <Plus size={15} /> Receive material
          </button>
        </div>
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

      {/* The search, the period and the dropdowns, the same on both tabs.
          Raised so an open dropdown lies over the cards and charts. */}
      <div className="glass-card relative z-30 p-0">{filterBar}</div>

      {view === 'receipts' && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiTile
              compact
              icon={FileText}
              tone={TONE.teal}
              label="Receipts"
              value={String(figures.receipts)}
              sub={`${figures.customers} ${figures.customers === 1 ? 'customer' : 'customers'}${narrowed ? ' · click to show all' : ''}`}
              onClick={clearAll}
              title="Clear every filter"
            />
            <KpiTile compact icon={Boxes} tone={TONE.blue} label="Items received" value={String(figures.items)} sub="in the receipts below" />
            <KpiTile
              compact
              icon={AlertTriangle}
              tone={TONE.amber}
              label="Not as per challan"
              value={String(figures.mismatched)}
              valueClass={figures.mismatched ? 'text-amber-500' : 'text-foreground'}
              sub={isSet('arrival', ['short', 'excess']) ? 'showing only these · click to show all' : 'items short or more than their challan'}
              onClick={() => toggleTo('arrival', ['short', 'excess'])}
              active={isSet('arrival', ['short', 'excess'])}
            />
            <KpiTile
              compact
              icon={Ban}
              tone={TONE.rose}
              label="Cancelled"
              value={String(figures.cancelled)}
              sub={isSet('status', ['cancelled']) ? 'showing only these · click to show all' : 'receipts taken back off the books'}
              onClick={() => toggleTo('status', ['cancelled'])}
              active={isSet('status', ['cancelled'])}
            />
          </div>

          {/* Receipts not in stock yet: QC's to check, an approver's to approve, a draft its writer's to finish. */}
          {(figures.forQc > 0 || figures.forApproval > 0 || figures.drafts > 0) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-sm text-foreground">
              <Hourglass size={15} className="shrink-0 text-amber-600" />
              {figures.forQc > 0 && (
                <button type="button" className="font-medium hover:underline" onClick={() => toggleTo('status', ['qc'])}>
                  {figures.forQc} {figures.forQc === 1 ? 'receipt is' : 'receipts are'} waiting for QC
                </button>
              )}
              {figures.forApproval > 0 && (
                <button type="button" className="font-medium hover:underline" onClick={() => toggleTo('status', ['approval'])}>
                  {figures.forApproval} waiting for stock approval
                </button>
              )}
              {mayApprove && waiting.length > 0 && (
                <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={() => setApproving([])}>
                  <BadgeCheck size={13} /> Approve {waiting.length === 1 ? 'it' : 'several'}
                </button>
              )}
              {figures.drafts > 0 && (
                <button type="button" className="text-muted-foreground hover:underline" onClick={() => toggleTo('status', ['draft'])}>
                  {figures.drafts} {figures.drafts === 1 ? 'draft' : 'drafts'} not handed over
                </button>
              )}
              <span className="text-xs text-muted-foreground">Their material is on hold — not in stock — until approved.</span>
            </div>
          )}

          <div className="glass-card overflow-hidden p-0">
            {loading && !rows.length ? (
              <p className="px-4 py-8 text-sm text-muted-foreground">Loading...</p>
            ) : shown.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  {narrowed ? 'Nothing matches that.' : 'Nothing received yet. When a customer sends material in, book it with Receive material.'}
                </p>
              </div>
            ) : (
              <div className={`transition-opacity ${loading ? 'opacity-60' : ''}`}>
                {/* A size container, so "What arrived" can be exactly as wide as the list on screen (100cqw).
                  Fitted to the screen with a chunky sideways bar, so the bar is in view without scrolling the
                  page down to the last receipt (owner, 11 Dec 2026) — as on Goods Receipt. */}
                <ScrollableTable fitScreen={TABLE_FOOT_ROOM} minHeight={200} className={`[container-type:inline-size] ${EASY_SIDEWAYS_BAR}`}>
                <table className="data-table table-compact min-w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th style={{ width: 30 }} />
                      <th className="whitespace-nowrap">Receipt No</th>
                      <th className="whitespace-nowrap">Received Date</th>
                      <th className="whitespace-nowrap">Customer Name</th>
                      <th className="whitespace-nowrap">Their Challan</th>
                      <th className="whitespace-nowrap">Location</th>
                      <th className="whitespace-nowrap">Lot No</th>
                      <th className="whitespace-nowrap">Items</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Challan Qty</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Received Qty</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Short / Extra</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Rejected</th>
                      <th className="whitespace-nowrap">Status</th>
                      <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageReceipts.map((lines, i) => {
                      const r = lines[0]
                      const expanded = openReceipt === r.receiptId
                      const toggle = () => setOpenReceipt(expanded ? null : r.receiptId)
                      const totals = byUnit(lines)
                      const stack = (cell: (t: (typeof totals)[number]) => ReactNode) => (
                        <div className="space-y-0.5">
                          {totals.map((t) => (
                            <div key={t.uom} className="whitespace-nowrap">
                              {cell(t)}
                            </div>
                          ))}
                        </div>
                      )
                      const rejected = totals.filter((t) => t.rejected > 0)
                      /** Whether any item on this receipt has its own actions, for What arrived's Actions column. */
                      const itemActions = expanded && lines.some((l) => lineMenu(l).length > 0)
                      return (
                        <Fragment key={r.receiptId}>
                          <tr className={r.cancelledAt ? 'opacity-60' : undefined} data-row tabIndex={i === 0 ? 0 : -1}>
                            <td>
                              <button
                                type="button"
                                className="btn-ghost p-1"
                                onClick={toggle}
                                aria-label={`${expanded ? 'Hide' : 'Show'} the items on ${r.grnNumber}`}
                                aria-expanded={expanded}
                                data-row-open
                              >
                                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            </td>
                            <td className="whitespace-nowrap font-mono text-xs font-semibold text-teal-400">{r.grnNumber}</td>
                            <td className="whitespace-nowrap text-xs" title={r.receivedByName ? `Received by ${r.receivedByName}` : undefined}>
                              {formatDate(r.receiptDate)}
                            </td>
                            <td className="whitespace-nowrap text-sm" title={r.soNumber ? `For ${r.soNumber}` : undefined}>
                              {r.customerName}
                              {r.soNumber && <span className="text-[11px] text-sky-400"> · {r.soNumber}</span>}
                            </td>
                            <td className="whitespace-nowrap text-xs">
                              {r.challanNumber ?? <span className="text-muted-foreground">—</span>}
                              {r.challanDate && <span className="text-muted-foreground"> · {formatDate(r.challanDate)}</span>}
                            </td>
                            <td className="whitespace-nowrap text-xs">{r.warehouseName}</td>
                            <td className="whitespace-nowrap font-mono text-[11px]">{r.receiptLotNo ?? <span className="text-muted-foreground">—</span>}</td>
                            <td className="min-w-[180px]">
                              <button type="button" className="block w-full text-left hover:text-teal-400" onClick={toggle} title={lines.map((l) => named(l)).join('\n')}>
                                <div className="max-w-[220px] truncate text-sm font-medium">{lines.map((l) => named(l)).join(', ')}</div>
                                <div className="text-[11px] text-muted-foreground">
                                  {lines.length} {lines.length === 1 ? 'item' : 'items'}
                                  {lines.length < r.lineCount && ` of ${r.lineCount}`}
                                </div>
                              </button>
                            </td>
                            <td className="text-right tabular-nums text-muted-foreground">
                              {stack((t) => (
                                <>
                                  {qtyFmt(t.challan)} <span className="text-xs">{t.uom}</span>
                                </>
                              ))}
                            </td>
                            <td className="text-right font-semibold tabular-nums">
                              {stack((t) => (
                                <>
                                  {qtyFmt(t.received)} <span className="text-xs font-normal text-muted-foreground">{t.uom}</span>
                                </>
                              ))}
                            </td>
                            <td className="text-right text-sm tabular-nums">
                              {totals.every((t) => t.received === t.challan) ? (
                                <span className="badge-success">matches</span>
                              ) : (
                                stack((t) => {
                                  const d = t.received - t.challan
                                  return d === 0 ? (
                                    <span className="text-muted-foreground">—</span>
                                  ) : (
                                    <span className={d > 0 ? 'text-amber-400' : 'text-red-400'}>
                                      {d > 0 ? '+' : '−'}
                                      {qtyFmt(Math.abs(d))} {t.uom}
                                    </span>
                                  )
                                })
                              )}
                            </td>
                            <td className="text-right text-sm tabular-nums">
                              {rejected.length ? (
                                <div className="space-y-0.5">
                                  {rejected.map((t) => (
                                    <div key={t.uom} className="whitespace-nowrap text-red-500">
                                      {qtyFmt(t.rejected)} {t.uom}
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap">{statusCell(r)}</td>
                            <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                              <ActionMenu label={`Actions for ${r.grnNumber}`} items={receiptMenu(r)} />
                            </td>
                          </tr>

                          {expanded && (
                            <tr>
                              <td colSpan={14} className="bg-secondary/40 !p-0">
                                <div className="sticky left-0 px-2 pb-2" style={{ width: '100cqw' }}>
                                  <RowPanel
                                    icon={FileText}
                                    title="What arrived"
                                    note={`${lines.length} ${lines.length === 1 ? 'item' : 'items'} on ${r.grnNumber}${r.receiptLotNo ? ` · receipt lot ${r.receiptLotNo}` : ''}`}
                                  >
                                    {/* Its own sideways bar, chunky and in view, so every column after Markings
                                      can be reached when the panel is narrower than the table (owner, 11 Dec 2026). */}
                                    <div className={`overflow-x-auto ${EASY_SIDEWAYS_BAR}`}>
                                    <table className="subtable subtable-grid w-full">
                                      <thead className="sticky top-0 z-10">
                                        <tr>
                                          <th className="text-right">#</th>
                                          <th>Code</th>
                                          <th>Item</th>
                                          <th>Lot No.</th>
                                          <th>Category</th>
                                          <th>Sub-category</th>
                                          <th>Dept.</th>
                                          <th>Packages</th>
                                          <th className="text-right">Challan</th>
                                          <th className="text-right">Arrived</th>
                                          <th>Unit</th>
                                          <th className="text-right">Short / extra</th>
                                          <th className="text-right">Rejected</th>
                                          <th>Markings</th>
                                          {/* An item's own actions (its held rejects, deleting just it) — named, and
                                            only there when some item on the receipt has one. */}
                                          {itemActions && <th className="text-right">Actions</th>}
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {lines.map((l, k) => {
                                          const d = l.receivedQty - l.challanQty
                                          const more = lineMenu(l)
                                          return (
                                            <tr key={l.id}>
                                              <td className="text-right tabular-nums text-muted-foreground">{k + 1}</td>
                                              <td className="whitespace-nowrap font-mono text-xs text-teal-500">{l.itemCode}</td>
                                              <td className="min-w-[160px]">
                                                <Link href={`/inventory/stock/${l.itemId}`} className="font-medium text-foreground hover:text-teal-400">
                                                  {l.itemName}
                                                </Link>
                                                {itemShade(l) && <span className="text-muted-foreground"> · {itemShade(l)}</span>}
                                              </td>
                                              <td className="whitespace-nowrap font-mono text-[11px]">{l.lotNumber ?? <span className="text-muted-foreground">—</span>}</td>
                                              <td className="whitespace-nowrap">{l.mainCategoryName}</td>
                                              <td className="whitespace-nowrap">{l.subCategoryName ?? <span className="text-muted-foreground">—</span>}</td>
                                              <td className="whitespace-nowrap">{l.departmentName ?? <span className="text-muted-foreground">—</span>}</td>
                                              <td className="whitespace-nowrap">
                                                {l.packageCount ? (
                                                  `${l.packageCount} ${(l.packUnit ?? 'package').toLowerCase()}${l.packageCount === 1 ? '' : /(s|x|z|ch|sh)$/i.test(l.packUnit ?? '') ? 'es' : 's'}`
                                                ) : (
                                                  <span className="text-muted-foreground">—</span>
                                                )}
                                              </td>
                                              <td className="text-right tabular-nums text-muted-foreground">{qtyFmt(l.challanQty)}</td>
                                              <td className="text-right font-semibold tabular-nums">{qtyFmt(l.receivedQty)}</td>
                                              <td className="text-muted-foreground">{l.uom}</td>
                                              <td className="whitespace-nowrap text-right tabular-nums">
                                                {d === 0 ? (
                                                  <span className="text-emerald-600 dark:text-emerald-400">matches</span>
                                                ) : (
                                                  <span className={d > 0 ? 'text-amber-500' : 'text-red-500'}>
                                                    {d > 0 ? '+' : '−'}
                                                    {qtyFmt(Math.abs(d))}
                                                  </span>
                                                )}
                                              </td>
                                              <td
                                                className="whitespace-nowrap text-right tabular-nums"
                                                title={l.rejectReason ?? undefined}
                                              >
                                                {l.rejectedQty ? <span className="text-red-500">{qtyFmt(l.rejectedQty)}</span> : <span className="text-muted-foreground">—</span>}
                                                {l.status === 'POSTED' && (l.heldQty ?? 0) > 0 && <span className="ml-1 text-[10px] text-amber-600">({qtyFmt(l.heldQty ?? 0)} held)</span>}
                                              </td>
                                              <td className="max-w-[180px] truncate text-muted-foreground" title={l.markings ?? undefined}>
                                                {l.markings ?? '—'}
                                              </td>
                                              {itemActions && (
                                                <td className="whitespace-nowrap text-right">
                                                  {more.length > 0 && <ActionMenu label={`Actions for ${l.itemCode} on ${r.grnNumber}`} items={more} />}
                                                </td>
                                              )}
                                            </tr>
                                          )
                                        })}
                                      </tbody>
                                    </table>
                                    </div>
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
        </>
      )}

      {view === 'returns' && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiTile
              compact
              icon={Undo2}
              tone={TONE.teal}
              label="Returns"
              value={String(new Set(liveReturns.map((r) => r.returnId)).size)}
              sub={`${new Set(liveReturns.map((r) => r.customerId)).size} ${new Set(liveReturns.map((r) => r.customerId)).size === 1 ? 'customer' : 'customers'}${narrowed ? ' · click to show all' : ''}`}
              onClick={clearAll}
              title="Clear every filter"
            />
            <KpiTile compact icon={Boxes} tone={TONE.blue} label="Items returned" value={String(liveReturns.length)} sub="one row each below" />
            <KpiTile
              compact
              icon={PackageCheck}
              tone={TONE.sky}
              label="Still with us"
              value={String(held.length)}
              sub="item and store together · see the dashboard"
            />
            <KpiTile
              compact
              icon={Ban}
              tone={TONE.rose}
              label="Cancelled"
              value={String(new Set(shownReturns.filter((r) => r.cancelledAt).map((r) => r.returnId)).size)}
              sub={isSet('status', ['cancelled']) ? 'showing only these · click to show all' : 'returns taken back'}
              onClick={() => toggleTo('status', ['cancelled'])}
              active={isSet('status', ['cancelled'])}
            />
          </div>

          <div className="glass-card overflow-hidden p-0">
            {loading && !returns.length ? (
              <p className="px-4 py-8 text-sm text-muted-foreground">Loading...</p>
            ) : shownReturns.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  {narrowed
                    ? 'Nothing matches that.'
                    : "Nothing returned yet. When a customer's material goes back to them unworked, send it with Return material."}
                </p>
              </div>
            ) : (
              <div className={`transition-opacity ${loading ? 'opacity-60' : ''}`}>
                <ScrollableTable>
                <table className="data-table table-compact min-w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th className="whitespace-nowrap">Return</th>
                      <th className="whitespace-nowrap">Customer</th>
                      <th className="whitespace-nowrap">Why</th>
                      <th className="whitespace-nowrap">From store</th>
                      <th className="whitespace-nowrap">Code</th>
                      <th className="whitespace-nowrap">Item</th>
                      <th className="whitespace-nowrap">Category</th>
                      <th className="whitespace-nowrap">HSN</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Qty</th>
                      <th className="whitespace-nowrap">Vehicle</th>
                      <th className="whitespace-nowrap">Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {returnPageRows.map((r, i) => (
                      <tr key={r.id} className={r.cancelledAt ? 'opacity-60' : undefined} data-row tabIndex={i === 0 ? 0 : -1}>
                        <td className="whitespace-nowrap">
                          <a
                            data-row-open
                            href={`/print/customer-return/${r.returnId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-xs font-semibold text-teal-400 hover:underline"
                            title="Open the printed challan"
                          >
                            {r.returnNumber}
                          </a>
                          <div className="text-[10px] text-muted-foreground" title={r.createdByName ? `By ${r.createdByName}` : undefined}>
                            {formatDate(r.returnDate)}
                          </div>
                        </td>
                        <td className="min-w-[120px] text-sm">
                          {r.customerName}
                          {r.grnNumber && <div className="text-[10px] text-sky-400">against {r.grnNumber}</div>}
                        </td>
                        <td className="max-w-[180px] text-xs" title={r.notes ?? undefined}>
                          {r.reasonLabel}
                          {r.notes && <div className="truncate text-[10px] text-muted-foreground">{r.notes}</div>}
                        </td>
                        <td className="min-w-[90px] text-xs">{r.warehouseName}</td>
                        <td className="whitespace-nowrap font-mono text-xs text-teal-500">{r.itemCode}</td>
                        <td className="min-w-[150px]">
                          <Link href={`/inventory/stock/${r.itemId}`} className="text-sm font-medium text-foreground hover:text-teal-400">
                            {r.itemName}
                          </Link>
                          {itemShade(r) && <div className="text-xs text-muted-foreground">{itemShade(r)}</div>}
                          {r.lineNotes && <div className="text-[10px] text-muted-foreground">{r.lineNotes}</div>}
                        </td>
                        <td className="text-xs">{r.mainCategoryName}</td>
                        <td className="font-mono text-xs text-muted-foreground">{r.hsnCode ?? '—'}</td>
                        <td className="whitespace-nowrap text-right font-semibold tabular-nums">
                          {qtyFmt(r.qty)} <span className="text-xs font-normal text-muted-foreground">{r.uom}</span>
                        </td>
                        <td className="whitespace-nowrap text-xs">
                          {r.vehicleNo ?? <span className="text-muted-foreground">—</span>}
                          {r.lrNumber && <div className="text-[10px] text-muted-foreground">LR {r.lrNumber}</div>}
                        </td>
                        <td className="whitespace-nowrap">
                          {r.cancelledAt ? <span className="badge-neutral">Cancelled</span> : <span className="badge-success">Returned</span>}
                          {r.cancelReason && (
                            <div className="max-w-[160px] truncate text-[10px] text-muted-foreground" title={r.cancelReason}>
                              {r.cancelReason}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap text-right">
                          <div className="flex justify-end gap-1.5">
                            {/* Print is always there; cancel only while the return stands. */}
                            <ActionMenu
                              label={`Actions for ${r.returnNumber}`}
                              items={[
                                { key: 'print', label: 'View / print', icon: <Printer size={14} />, href: `/print/customer-return/${r.returnId}`, newTab: true },
                                ...(r.cancelledAt
                                  ? []
                                  : [
                                      {
                                        key: 'cancel',
                                        label: `Cancel return (all ${r.lineCount} ${r.lineCount === 1 ? 'item' : 'items'})`,
                                        icon: busy === r.returnId ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />,
                                        onClick: () => void cancelReturn(r),
                                        danger: true,
                                        disabled: busy === r.returnId,
                                      },
                                    ]),
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </ScrollableTable>
              </div>
            )}
            <Pagination page={page} pages={returnPages} onPageChange={setPage} />
          </div>
        </>
      )}

      {view === 'dashboard' && (
        <>
          <Highlights items={highlights.slice(0, 5)} />

          {/* ── The figures that matter most, as on the purchase and inventory dashboards ── */}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
            <KpiTile
              icon={Users}
              tone={TONE.sky}
              label="Customers' material here"
              value={String(heldByCustomer.length)}
              sub={`${heldShown.length} ${heldShown.length === 1 ? 'item' : 'items'} in ${new Set(heldShown.map((h) => h.warehouseId)).size} ${new Set(heldShown.map((h) => h.warehouseId)).size === 1 ? 'store' : 'stores'}`}
            >
              <SplitBar parts={heldByCustomer.map((c, i) => ({ value: c.lines, colour: PALETTE[i % PALETTE.length], label: `${c.name}: ${c.lines}` }))} />
            </KpiTile>
            <KpiTile
              icon={Ruler}
              tone={TONE.blue}
              label="Quantity with us"
              value={heldQty[0] ? qtyFmt(heldQty[0].qty) : '—'}
              sub={heldQty[0] ? `${heldQty[0].uom}${heldQty.length > 1 ? ` · plus ${unitLine(heldQty.slice(1), 2)}` : ''}` : 'nothing of theirs here'}
            >
              <SplitBar parts={unitTiles.filter((u) => u.items).map((u, i) => ({ value: u.items, colour: PALETTE[i % PALETTE.length], label: `${u.uom}: ${u.items} items` }))} />
            </KpiTile>
            <KpiTile
              icon={FileText}
              tone={TONE.teal}
              label="Received"
              value={String(live.length)}
              sub={live.length ? `items on ${receiptCount} ${receiptCount === 1 ? 'receipt' : 'receipts'} · ${unitLine(receivedQty, 1)}` : 'nothing received'}
              onClick={() => setView('receipts')}
              title="See the receipts"
            >
              <Sparkline data={trend.map((t) => t.received)} />
            </KpiTile>
            <KpiTile
              icon={Undo2}
              tone={TONE.violet}
              label="Returned"
              value={String(liveReturns.length)}
              sub={liveReturns.length ? `items on ${returnCount} ${returnCount === 1 ? 'return' : 'returns'} · ${unitLine(returnedQty, 1)}` : 'nothing sent back'}
              onClick={() => setView('returns')}
              title="See the returns"
            >
              <Sparkline data={trend.map((t) => t.returned)} colour={TONE.violet} />
            </KpiTile>
            <KpiTile
              icon={AlertTriangle}
              tone={TONE.rose}
              label="Arrived short"
              value={String(arrival.short)}
              valueClass={arrival.short ? 'text-rose-500' : 'text-foreground'}
              sub={
                isSet('arrival', ['short'])
                  ? 'showing only these · click to show all'
                  : live.length
                    ? `${pct(arrival.short)}% of items · click to filter`
                    : 'nothing received'
              }
              onClick={() => toggleTo('arrival', ['short'])}
              active={isSet('arrival', ['short'])}
            >
              <SplitBar
                parts={[
                  { value: arrival.match, colour: TONE.emerald, label: `matched: ${arrival.match}` },
                  { value: arrival.short, colour: TONE.rose, label: `short: ${arrival.short}` },
                  { value: arrival.excess, colour: TONE.amber, label: `more than challan: ${arrival.excess}` },
                ]}
              />
            </KpiTile>
            <KpiTile
              icon={XCircle}
              tone={TONE.orange}
              label="Rejected, to go back"
              value={rejectedLines.length ? unitLine(rejectedQty, 1) : '0'}
              valueClass={rejectedLines.length ? 'text-rose-500' : 'text-foreground'}
              sub={
                rejectedLines.length
                  ? `${rejectedLines.length} ${rejectedLines.length === 1 ? 'item' : 'items'} — send back on a return challan`
                  : 'nothing rejected at the gate'
              }
            />
          </div>

          {/* ── What came in and went back, and whose is here ── */}
          <div className="grid gap-5 xl:grid-cols-3">
            <DashCard
              className="xl:col-span-2"
              icon={LineChart}
              title="Received and returned over time"
              hint="Items booked in and sent back each period — click a bar to see only that period"
            >
              <MaterialFlow
                data={trend}
                onPick={(f, t) => {
                  setFrom(f)
                  setTo(t)
                  setPreset('custom')
                }}
              />
            </DashCard>
            <DashCard icon={PieIcon} title="Still with us, by customer" hint="Pick a customer to see only theirs">
              <HeldDonut data={heldByCustomer} picked={picked.customer ?? []} onPick={(id) => toggleOne('customer', id)} />
            </DashCard>
          </div>

          {/* ── Quantity, unit by unit, and how it checked against their paperwork ── */}
          <div className="grid gap-5 xl:grid-cols-3">
            <DashCard className="xl:col-span-2" icon={Ruler} title="Still with us, by unit" hint="Metres with metres, pieces with pieces — and how much went back in the period">
              <HeldUnitTiles data={unitTiles} />
            </DashCard>
            <DashCard icon={Target} title="Against their challan" hint="What arrived, checked against their paperwork — pick a step to see those items">
              <CheckSteps
                steps={[
                  {
                    label: 'Matched their challan',
                    value: String(arrival.match),
                    sub: `${pct(arrival.match)}% of items`,
                    share: pct(arrival.match),
                    colour: TONE.emerald,
                    onClick: () => toggleTo('arrival', ['match']),
                    active: isSet('arrival', ['match']),
                  },
                  {
                    label: 'Arrived short',
                    value: String(arrival.short),
                    sub: `${pct(arrival.short)}% of items`,
                    share: pct(arrival.short),
                    colour: TONE.rose,
                    onClick: () => toggleTo('arrival', ['short']),
                    active: isSet('arrival', ['short']),
                  },
                  {
                    label: 'More than their challan',
                    value: String(arrival.excess),
                    sub: `${pct(arrival.excess)}% of items`,
                    share: pct(arrival.excess),
                    colour: TONE.amber,
                    onClick: () => toggleTo('arrival', ['excess']),
                    active: isSet('arrival', ['excess']),
                  },
                  {
                    label: 'Rejected at the gate',
                    value: String(rejectedLines.length),
                    sub: rejectedLines.length ? `${unitLine(rejectedQty)} — still in their stock until it goes back` : 'nothing rejected',
                    share: pct(rejectedLines.length),
                    colour: TONE.orange,
                  },
                ]}
              />
            </DashCard>
          </div>

          {/* ── Category, sub-category and department ── */}
          <DashCard
            icon={Table2}
            title="Category, sub-category and department"
            hint="Items, lines and quantity — received in the period, and still with us now. Open a row to see what is inside it"
          >
            <MaterialBreakdown categories={breakdown.categories} departments={breakdown.departments} />
          </DashCard>

          {/* ── Customers, stores and how long it has been here ── */}
          <div className="grid gap-5 lg:grid-cols-3">
            <DashCard icon={Users} title="Biggest customers" hint="Items received in the period — pick one to see only theirs">
              <RankBars
                data={customerRank}
                picked={picked.customer ?? []}
                onPick={(id) => toggleOne('customer', id)}
                name="Items received"
                empty="Nothing received in this period."
              />
            </DashCard>
            <DashCard icon={WarehouseIcon} title="By store" hint="Items received in the period, and items there now — pick a store to filter">
              <StoreBars
                data={storeCols.map((c) => ({ id: c.value, name: c.label, received: c.received, held: c.held }))}
                picked={picked.store ?? []}
                onPick={(id) => toggleOne('store', id)}
              />
            </DashCard>
            <DashCard icon={Hourglass} title="How long it has been here" hint="Items still with us, by days since they last moved">
              <AgeBars data={ageBuckets} />
              {heldShown.length > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Average <span className="font-semibold text-foreground">{avgAge} {avgAge === 1 ? 'day' : 'days'}</span> since it last moved
                </p>
              )}
            </DashCard>
          </div>

          {/* What the customer will ask about: what of theirs is still here. */}
          <div className="glass-card overflow-hidden rounded-xl p-0">
            <div className="flex items-start gap-3 px-5 pt-5">
              <span className="bg-primary/10 text-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
                <WarehouseIcon size={16} />
              </span>
              <div>
                <h3 className="text-[15px] font-semibold leading-tight text-foreground">Still with us</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">What of each customer&apos;s is in our stores today, from the stock ledger</p>
              </div>
            </div>
            {heldShown.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-muted-foreground">Nothing received on Job Work In is in our stores.</p>
            ) : (
              <ScrollableTable className="mt-2">
                <table className="data-table table-compact min-w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th className="whitespace-nowrap">Customer</th>
                      <th className="whitespace-nowrap">Code</th>
                      <th className="whitespace-nowrap">Item</th>
                      <th className="whitespace-nowrap">Category</th>
                      <th className="whitespace-nowrap">Store</th>
                      <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>Still here</th>
                      <th className="whitespace-nowrap">Last moved</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {[...heldShown]
                      .sort((a, b) => a.customerName.localeCompare(b.customerName) || a.itemName.localeCompare(b.itemName))
                      .map((h) => (
                        <tr key={`${h.customerId}-${h.itemId}-${h.warehouseId}`}>
                          <td className="text-sm text-sky-400">{h.customerName}</td>
                          <td className="whitespace-nowrap font-mono text-xs text-teal-500">{h.itemCode}</td>
                          <td className="min-w-[180px] text-sm font-medium text-foreground">
                            {h.itemName}
                            {itemShade(h) && <div className="text-xs font-normal text-muted-foreground">{itemShade(h)}</div>}
                          </td>
                          <td className="text-xs">{h.mainCategoryName}</td>
                          <td className="text-xs">{h.warehouseName}</td>
                          <td className="whitespace-nowrap text-right font-semibold tabular-nums">
                            {qtyFmt(h.qty)} <span className="text-xs font-normal text-muted-foreground">{h.uom}</span>
                          </td>
                          <td className="whitespace-nowrap text-xs text-muted-foreground">
                            {h.lastMovedAt ? formatDate(h.lastMovedAt) : '—'}
                          </td>
                          <td className="whitespace-nowrap text-right">
                            <div className="flex justify-end gap-1.5">
                              <Link
                                href={`/print/customer-material-statement?customerId=${h.customerId}`}
                                target="_blank"
                                className="btn-secondary h-7 px-2.5 text-xs"
                                title={`${h.customerName}'s material statement`}
                              >
                                <FileText size={13} /> Statement
                              </Link>
                              <button
                                type="button"
                                className="btn-primary h-7 px-2.5 text-xs"
                                onClick={() => setReturning({ customerId: h.customerId, warehouseId: h.warehouseId, itemId: h.itemId })}
                                title={`Send this back to ${h.customerName}`}
                              >
                                <Undo2 size={13} /> Return
                              </button>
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

      {(dialog || editing) && (
        <CustomerMaterialDialog
          receiptId={editing}
          onClose={() => {
            setDialog(false)
            setEditing(null)
          }}
          onSaved={(msg, stickers, next) => {
            setDialog(false)
            setEditing(null)
            setMessage(msg)
            if (stickers) setInward(stickers)
            // Handed over with "QC now": its QC check opens straight away.
            if (next?.qcFor) setQcFor(next.qcFor)
            void load()
          }}
        />
      )}
      {cancelling && (
        <ReasonDialog
          title={`Cancel ${cancelling.grnNumber}?`}
          description={
            cancelling.status === 'POSTED'
              ? `All ${cancelling.lineCount} ${cancelling.lineCount === 1 ? 'item' : 'items'} on it come back off the books. If any of ${cancelling.customerName}'s material has already gone to the floor or back to them, this is refused.`
              : `All ${cancelling.lineCount} ${cancelling.lineCount === 1 ? 'item' : 'items'} on it. It never reached stock, so nothing comes off the books.`
          }
          confirmLabel="Cancel receipt"
          cancelLabel="Keep it"
          danger
          placeholder="e.g. Entered twice by mistake"
          busy={busy === cancelling.receiptId}
          onConfirm={(reason) => void confirmCancel(reason)}
          onCancel={() => setCancelling(null)}
        />
      )}
      {deleting && (
        <ReasonDialog
          title={`Delete ${deleteWhole || deleting.lineCount === 1 ? deleting.grnNumber : 'this row'} for good?`}
          description={
            deleteWhole || deleting.lineCount === 1
              ? `${deleting.grnNumber} and all ${deleting.lineCount} ${deleting.lineCount === 1 ? 'row' : 'rows'} on it are removed and cannot be brought back. It never reached stock, so nothing else changes. If it is the newest receipt, the next one takes its number.`
              : `${named(deleting)} comes off ${deleting.grnNumber}; its other ${deleting.lineCount - 1} ${deleting.lineCount - 1 === 1 ? 'row stays' : 'rows stay'}. This cannot be undone.`
          }
          confirmLabel="Delete for good"
          cancelLabel="Keep it"
          danger
          minLength={3}
          placeholder="e.g. Test entry"
          busy={busy === deleting.receiptId}
          onConfirm={(reason) => void confirmDelete(reason)}
          onCancel={() => setDeleting(null)}
        >
          {deleting.lineCount > 1 && (
            <div className="space-y-2" role="radiogroup" aria-label="What to delete">
              {[
                { whole: false, label: 'Only this row', hint: named(deleting) },
                { whole: true, label: `The whole receipt (all ${deleting.lineCount} rows)`, hint: deleting.grnNumber },
              ].map((o) => (
                <label
                  key={String(o.whole)}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm ${deleteWhole === o.whole ? 'border-primary bg-primary/5' : 'border-border'}`}
                >
                  <input type="radio" className="mt-0.5" checked={deleteWhole === o.whole} onChange={() => setDeleteWhole(o.whole)} />
                  <span className="min-w-0">
                    <span className="text-foreground block font-medium">{o.label}</span>
                    <span className="text-muted-foreground block truncate text-xs">{o.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </ReasonDialog>
      )}
      {qcFor && (
        <CustomerGrnQcDialog
          receiptId={qcFor}
          onClose={() => setQcFor(null)}
          onDone={(msg, stickers) => {
            setQcFor(null)
            setMessage(msg)
            if (stickers) setInward(stickers)
            void load()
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
      {returning && (
        <CustomerReturnDialog
          held={held.map((h) => ({ ...h, customerName: h.customerName ?? 'Customer' }))}
          receipts={[...new Map(rows.filter((r) => r.status === 'POSTED').map((r) => [r.receiptId, { id: r.receiptId, grnNumber: r.grnNumber, customerId: r.customerId, date: r.receiptDate }])).values()]}
          start={returning.customerId ? returning : undefined}
          onClose={() => setReturning(null)}
          onSaved={(msg, out) => {
            setReturning(null)
            setMessage(msg)
            if (out) setOutward(out)
            setView('returns')
            void load()
          }}
        />
      )}
      {importing && (
        <ImportCustomerMaterialDialog
          onClose={() => {
            setImporting(false)
            // An approver goes straight on to approving what the sheet made.
            if (mayApprove && justImported.length) setApproving(justImported)
            setJustImported([])
          }}
          onImported={(ids) => {
            setMessage(
              ids.length
                ? `Imported ${ids.length} ${ids.length === 1 ? 'receipt' : 'receipts'}. ${ids.length === 1 ? 'It waits' : 'They wait'} for stock approval${mayApprove ? '' : ' by an approver'}; nothing is in stock until then.`
                : 'Nothing new to import.',
            )
            setJustImported(ids)
            void load()
          }}
        />
      )}
      {approving && (
        <ApproveCustomerReceiptsDialog
          receipts={waiting}
          preselect={approving}
          onClose={() => setApproving(null)}
          onApproved={(m) => {
            setMessage(m)
            void load()
          }}
        />
      )}
    </div>
  )
}

// useSearchParams needs a Suspense boundary or the route opts out of static rendering.
export default function CustomerMaterialPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
      <CustomerMaterialScreen />
    </Suspense>
  )
}
