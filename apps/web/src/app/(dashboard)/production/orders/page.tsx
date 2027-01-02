'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Ban,
  Calculator,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shirt,
  Trash2,
  Undo2,
} from 'lucide-react'
import { api, ApiError, can, masterResource, type Paginated } from '@/lib/api'
import { Pagination } from '@/components/tables/Pagination'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { RowPanel } from '@/components/tables/RowPanel'
import { useAppSettings } from '@/lib/appSettings'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { FLOOR_NOTE, MO_STAGE, moStage } from '@/components/production/status'
import { PROGRESS } from '@/components/production/floor/types'
import { ManufacturingOrderDialog } from '@/components/production/ManufacturingOrderDialog'
import { ManufacturingOrderDetailDialog } from '@/components/production/ManufacturingOrderDetailDialog'
import type { MoTab } from '@/components/production/MoFlowStrip'
import { MoDetailsDialog } from '@/components/production/MoDetailsDialog'
import { MoCostSheetDialog } from '@/components/production/MoCostSheetDialog'
import { BrandTag } from '@/components/sales/brand'
import { useMoCancelled } from '@/components/production/useMoCancelled'

interface MoRow {
  id: string
  moNumber: string
  /** The old order reference an opening gave it, shown beside its number. */
  openingRef?: string | null
  status: string
  /** Where the work stands: materials not asked, asked, issued, in production, packing… (MO_STAGE). */
  stage: string
  /** Part issued or issued: the materials its BOM asks for, and how many are issued in full. */
  materialItems: number | null
  materialItemsInFull: number | null
  /** Its plan can still change: nothing issued to it, cut or packed yet. */
  editable?: boolean
  /** Why it cannot, in a few words. */
  editBlock?: string | null
  brand: { id: string; name: string; type: string }
  /** Made from the customer's own material (the order's, or its sales order's). */
  customersMaterial?: boolean
  /** How it's made: our factory, some processes outside, or a complete outsource; none on an order before the choice. */
  makeMode?: 'IN_HOUSE' | 'SOME_OUTSIDE' | 'COMPLETE_OUTSOURCE' | null
  soId: string | null
  customer: string | null
  soNumber: string | null
  /** ORDER from a sales order; STOCK, SAMPLE or CUSTOMER for a direct one. */
  purpose?: 'ORDER' | 'STOCK' | 'SAMPLE' | 'CUSTOMER'
  deliveryDate: string | null
  styles: string[]
  /** Its own lines — style, colour, sizes and BOM — for the row that opens under it. */
  lines: MoLineRow[]
  withoutBom: number
  requisitions: number
  plannedStartDate: string | null
  plannedEndDate: string | null
  closeReason: string | null
  totalPlannedQty: number
  totalPackedQty: number
  totalCutQty: number
  /** Where the work stands across its route, for an order with one. */
  progress: string | null
  routing: string | null
  routed: boolean
  held: boolean
  holdReason: string | null
}

interface MoLineRow {
  id: string
  style: string
  styleName: string
  color: string | null
  /** The finished-good item this line makes — the order's own, or the style's colour variant. */
  itemCode: string | null
  itemName: string | null
  totalQty: number
  sizes: { code: string; qty: number }[]
  bomStatus: string | null
}

const pcs = (n: number) => n.toLocaleString('en-IN')

const BOM_BADGE: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: 'BOM approved', cls: 'badge-success' },
  DRAFT: { label: 'BOM draft', cls: 'badge-warning' },
  OBSOLETE: { label: 'BOM outdated', cls: 'badge-neutral' },
}

/** A line's style, colour, size run and BOM — the detail under a manufacturing order's row. */
function MoLines({ mo }: { mo: MoRow }) {
  return (
    <table className="subtable w-full">
      <thead className="sticky top-0 z-10">
        <tr>
          <th className="col-wide">Style</th>
          <th>Colour</th>
          <th className="col-wide">Item</th>
          <th className="col-full">BOM</th>
          <th className="col-roomy">Sizes</th>
          <th className="text-right">Planned</th>
        </tr>
      </thead>
      <tbody>
        {mo.lines.map((l) => {
          const bom = l.bomStatus ? BOM_BADGE[l.bomStatus] : null
          return (
            <tr key={l.id}>
              <td className="col-wide">
                <div className="text-foreground font-mono">{l.style}</div>
                <div className="text-muted-foreground text-[10px]">{l.styleName}</div>
              </td>
              <td className="text-foreground">{l.color ?? <span className="text-muted-foreground">—</span>}</td>
              <td className="col-wide">
                {l.itemCode ? (
                  <>
                    <div className="text-foreground font-mono">{l.itemCode}</div>
                    <div className="text-muted-foreground text-[10px]">{l.itemName}</div>
                  </>
                ) : (
                  <span className="text-muted-foreground">No item set</span>
                )}
              </td>
              <td className="col-full">{bom ? <span className={bom.cls}>{bom.label}</span> : <span className="warn-text">No BOM yet</span>}</td>
              <td className="col-roomy text-muted-foreground text-xs">
                {l.sizes.length ? l.sizes.map((s) => `${s.code}: ${pcs(s.qty)}`).join(' · ') : '—'}
              </td>
              <td className="text-foreground text-right font-medium tabular-nums">{pcs(l.totalQty)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/** A cancelled order's text: struck through and faded, until it is deleted or put back. */
const STRUCK = 'line-through decoration-1 opacity-60'

/**
 * Beside the stage: on hold, or, once it is being made, what the floor says
 * needs a look (QC pending, rework, count short) or that every piece is through.
 */
function FloorState({ mo }: { mo: MoRow }) {
  if (mo.held) {
    return (
      <span className="badge-warning" title={mo.holdReason ?? undefined}>
        On hold
      </span>
    )
  }
  if (!mo.routed || !['IN_PRODUCTION', 'PACKING'].includes(mo.stage) || !mo.progress || !FLOOR_NOTE.has(mo.progress)) return null
  const p = PROGRESS[mo.progress]
  return p ? <span className={p.cls}>{p.label}</span> : null
}

/**
 * How it is made and whose material, on the row (owner, 2 Jan 2027: "how will users get to know from the row"): a
 * complete outsource or some processes outside, and the customer's own material, as the MO window's header says.
 */
function JobWorkTags({ mo, className = '', own = false }: { mo: MoRow; className?: string; own?: boolean }) {
  const made = mo.makeMode === 'COMPLETE_OUTSOURCE' ? 'Complete outsource' : mo.makeMode === 'SOME_OUTSIDE' ? 'Some outside' : null
  if (!made && !mo.customersMaterial) return null
  return (
    // own: on a line of its own under the MO number (the table), so the row keeps its width.
    <span className={`${own ? 'flex' : 'inline-flex'} flex-wrap items-center gap-1 ${className}`} data-mo-jobwork-tags>
      {made && (
        <span className="badge-purple text-[10px]" title={made === 'Complete outsource' ? 'A job worker makes the whole garment; Final QC and Packing are ours' : 'Some of its processes are done by job workers'}>
          {made}
        </span>
      )}
      {mo.customersMaterial && (
        <span className="badge-info text-[10px]" title="Made from the customer's own material (job work)">
          Job work
        </span>
      )}
    </span>
  )
}

/** What has been asked of the store for it, and how much of that is issued. */
function Materials({ mo }: { mo: MoRow }) {
  const n = mo.requisitions
  const asked = `${n} ${n === 1 ? 'requisition' : 'requisitions'}`
  if (mo.withoutBom > 0) return <span className="warn-text whitespace-nowrap">{mo.withoutBom} without a BOM</span>
  switch (mo.stage) {
    case 'DRAFT':
      return <span className="text-muted-foreground whitespace-nowrap">After release</span>
    case 'NOT_ASKED':
      return <span className="warn-text whitespace-nowrap">Not asked for yet</span>
    // A complete outsource: its materials go on Job Work Out.
    case 'JW_NOT_ASKED':
      return (
        <div className="whitespace-nowrap">
          <span className="warn-text">Job Work Out not requested</span>
          <div className="text-muted-foreground text-[11px]">From the MO's Job work tab</div>
        </div>
      )
    case 'JW_ASKED':
      return (
        <div className="whitespace-nowrap">
          <span className="text-foreground">Job Work Out requested</span>
          <div className="text-muted-foreground text-[11px]">Nothing sent yet</div>
        </div>
      )
    case 'JW_PART_SENT':
      return (
        <div className="whitespace-nowrap" title="Materials on its Job Work Out, and how many are sent to the job worker in full">
          <span className="warn-text">
            {mo.materialItemsInFull ?? 0} of {mo.materialItems ?? 0} sent in full
          </span>
          <div className="text-muted-foreground text-[11px]">to the job worker</div>
        </div>
      )
    case 'JW_SENT':
      return (
        <div className="whitespace-nowrap">
          <span className="text-foreground">All {mo.materialItems ?? ''} sent in full</span>
          <div className="text-muted-foreground text-[11px]">to the job worker</div>
        </div>
      )
    case 'ASKED':
      return (
        <div className="whitespace-nowrap">
          <span className="text-foreground">{asked}</span>
          <div className="text-muted-foreground text-[11px]">Nothing issued yet</div>
        </div>
      )
    case 'PART_ISSUED':
      return (
        <div className="whitespace-nowrap" title="Items the BOM asks for, and how many of them the store has issued in full">
          <span className="warn-text">
            {mo.materialItemsInFull ?? 0} of {mo.materialItems ?? 0} issued in full
          </span>
          <div className="text-muted-foreground text-[11px]">{asked}</div>
        </div>
      )
    case 'ISSUED':
      return (
        <div className="whitespace-nowrap">
          <span className="text-foreground">All {mo.materialItems ?? ''} issued in full</span>
          <div className="text-muted-foreground text-[11px]">{asked}</div>
        </div>
      )
    default:
      return n > 0 ? <span className="text-foreground whitespace-nowrap">{asked}</span> : <span className="text-muted-foreground">—</span>
  }
}

const FINISH_FILTERS: Record<string, string> = {
  overdue: 'Overdue',
  week: 'Next 7 days',
  month: 'This month',
}

/**
 * Manufacturing orders: what the factory is making, and for which order.
 *
 * Each is raised from a confirmed sales order (New MO, or Plan production on
 * the order) — or direct, with no order, for stock or samples — released to the floor, and its materials worked out from the
 * BOM and asked of the store. Packed is what has been booked into finished
 * goods against it. Links in: ?make=<sales order id> opens a new one for
 * that order; ?open=<id> opens one; ?stage=<stage> lists those at it.
 */
export default function ManufacturingOrdersPage() {
  const { rowsPerPage } = useAppSettings()
  const [rows, setRows] = useState<MoRow[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [stage, setStage] = useState('')
  // Every order shows at first; Hide completed is the user's to tick (28 Dec 2026, the owner).
  const [openOnly, setOpenOnly] = useState(false)
  const [customerId, setCustomerId] = useState('')
  const [brandId, setBrandId] = useState('')
  const [type, setType] = useState('')
  const [due, setDue] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [customers, setCustomers] = useState<Array<{ id: string; name: string }>>([])
  const [brands, setBrands] = useState<Array<{ id: string; name: string }>>([])
  const [page, setPage] = useState(1)

  const [form, setForm] = useState<{ open: boolean; soId: string | null; moId: string | null; jobWork?: boolean }>({ open: false, soId: null, moId: null })
  const [viewId, setViewId] = useState<string | null>(null)
  /** The tab the order's window opens on: Job work, from a sales order's Job Work Out (?tab=jobwork). */
  const [viewTab, setViewTab] = useState<MoTab | null>(null)
  /** The MO whose cost sheet is open: BOM against actual. */
  const [costing, setCosting] = useState<MoRow | null>(null)
  /** The order whose details window is open: plan fixed, cutting not complete. */
  const [detailsId, setDetailsId] = useState<string | null>(null)
  /** A save just made in the form, confirmed in the window it opens. */
  const [savedNote, setSavedNote] = useState<string | null>(null)
  /** One whose sales order is over, being closed. */
  const [closing, setClosing] = useState<MoRow | null>(null)
  const [closeBusy, setCloseBusy] = useState(false)
  /** The one order whose lines are open underneath it, in the desktop table. */
  const [expanded, setExpanded] = useState<string | null>(null)

  const mayCreate = can('production', 'create')
  const mayEdit = can('production', 'edit')
  const mayDelete = can('production', 'delete')

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const make = params.get('make')
    const openId = params.get('open')
    const at = params.get('stage')
    const jobWork = params.get('jobWork') === '1'
    if (make && can('production', 'create')) setForm({ open: true, soId: make, moId: null, jobWork })
    if (openId) setViewId(openId)
    if (openId && params.get('tab') === 'jobwork') setViewTab('jobwork')
    if (at && MO_STAGE[at]) setStage(at)
  }, [])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [c, b] = await Promise.all([
          masterResource<{ id: string; name: string }>('customers').list({ limit: 500 }),
          masterResource<{ id: string; name: string }>('brands').list({ limit: 100, type: 'LD_COTTON_MILLS,VHAGAR' }),
        ])
        if (cancelled) return
        setCustomers([...c.data].sort((x, y) => x.name.localeCompare(y.name)))
        setBrands([...b.data].sort((x, y) => x.name.localeCompare(y.name)))
      } catch {
        // The two filters come up empty; the list itself still works.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const latestLoad = useRef(0)
  const load = useCallback(async () => {
    const ticket = ++latestLoad.current
    setLoading(true)
    try {
      const qs = new URLSearchParams({ page: String(page), limit: String(rowsPerPage) })
      if (debounced) qs.set('q', debounced)
      if (stage) qs.set('stage', stage)
      else if (openOnly) {
        qs.set('open', '1')
        // A cancelled one stays in sight, struck through, until it is deleted.
        qs.set('cancelled', '1')
      }
      if (customerId) qs.set('customerId', customerId)
      if (brandId) qs.set('brandId', brandId)
      if (type) qs.set('type', type)
      if (due) qs.set('due', due)
      if (fromDate) qs.set('from', fromDate)
      if (toDate) qs.set('to', toDate)
      const res = await api.get<Paginated<MoRow>>(`/production/orders?${qs}`)
      if (ticket !== latestLoad.current) return
      setRows(res.data)
      setTotal(res.pagination.total)
    } catch (err) {
      if (ticket !== latestLoad.current) return
      setError(
        err instanceof ApiError
          ? err.status === 403
            ? 'Your role does not allow viewing manufacturing orders.'
            : err.message
          : 'Could not reach the server. Is the API running?'
      )
      setRows([])
    } finally {
      if (ticket === latestLoad.current) setLoading(false)
    }
  }, [page, rowsPerPage, debounced, stage, openOnly, customerId, brandId, type, due, fromDate, toDate])

  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    setPage(1)
  }, [debounced, stage, openOnly, customerId, brandId, type, due, fromDate, toDate])

  const anyFilter = Boolean(search || customerId || brandId || type || due || fromDate || toDate)
  const clearFilters = () => {
    setSearch('')
    setCustomerId('')
    setBrandId('')
    setType('')
    setDue('')
    setFromDate('')
    setToDate('')
  }

  const release = async (mo: MoRow) => {
    if (!window.confirm(`Release ${mo.moNumber} to the floor?${mo.soNumber ? ` ${mo.soNumber} goes into production.` : ''}`)) return
    setError(null)
    setMessage(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/release`, {})
      setMessage(res.message ?? `${mo.moNumber} released.`)
      void load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not release it.')
    }
  }

  const closeMo = async (mo: MoRow, reason: string) => {
    setCloseBusy(true)
    setError(null)
    setMessage(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${mo.id}/close`, { reason })
      setMessage(res.message ?? `${mo.moNumber} closed.`)
      setClosing(null)
      void load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not close it.')
      setClosing(null)
    } finally {
      setCloseBusy(false)
    }
  }

  /** A cancelled one: Undo cancel, or Delete to the recycle bin or for good. */
  const cancelled = useMoCancelled(
    (msg) => {
      setError(null)
      setMessage(msg)
      void load()
    },
    (msg) => {
      setMessage(null)
      setError(msg)
    },
  )

  /**
   * A click anywhere on an order's line opens it, as its number does — but not a click on the sales
   * order's link, the Actions menu or anything else in the line that does its own thing.
   */
  const openFromRow = (e: React.MouseEvent, id: string) => {
    if ((e.target as HTMLElement).closest('a, button, input, select, textarea, [role="menu"], [role="menuitem"], [role="dialog"]')) return
    setViewId(id)
  }

  const rowActions = (mo: MoRow): RowAction[] => {
    const items: RowAction[] = [{ key: 'view', label: 'Open — materials and progress', icon: <Eye size={15} />, onClick: () => setViewId(mo.id) }]
    if (mo.status !== 'DRAFT' && can('purchase', 'view')) {
      items.push({ key: 'cost', label: 'Cost sheet — BOM against actual', icon: <Calculator size={15} />, onClick: () => setCosting(mo) })
    }
    // Editable until the store issues material to it (or cutting or packing starts), released or not.
    if (mayEdit && mo.editable) {
      items.push({ key: 'edit', label: mo.status === 'DRAFT' ? 'Edit draft' : 'Edit', icon: <Pencil size={15} />, onClick: () => setForm({ open: true, soId: null, moId: mo.id }) })
    } else if (mayEdit && mo.editBlock && mo.status !== 'COMPLETED' && mo.status !== 'CLOSED') {
      // Its plan is fixed, but its details stay open until cutting is complete
      // (the server has the last word, counting lays still with contractors).
      const cutDone = mo.totalPlannedQty > 0 && mo.totalCutQty >= mo.totalPlannedQty
      items.push(
        cutDone
          ? // Shown, greyed, with what is in the way: a missing Edit reads as a fault.
            { key: 'edit', label: 'Edit', icon: <Pencil size={15} />, disabled: true, hint: `Cannot be edited: cutting is complete on ${mo.moNumber}.` }
          : { key: 'edit', label: 'Edit details — lot no., fabric, dates', icon: <Pencil size={15} />, onClick: () => setDetailsId(mo.id) },
      )
    }
    if (mo.status === 'DRAFT' && mayEdit && mo.stage !== 'ORDER_CLOSED') {
      items.push({ key: 'release', label: 'Release to the floor', icon: <CheckCircle2 size={15} />, onClick: () => void release(mo) })
    }
    // Its sales order is over and nothing was made on it: all that is left is closing it.
    if (mo.stage === 'ORDER_CLOSED' && mayEdit) {
      items.push({ key: 'close', label: 'Cancel MO — its sales order is closed', icon: <Ban size={15} />, danger: true, onClick: () => setClosing(mo) })
    }
    if (mo.status === 'CLOSED') {
      if (mayEdit) items.push({ key: 'undo-cancel', label: 'Undo cancel', icon: <Undo2 size={15} />, onClick: () => void cancelled.undo(mo) })
      if (mayDelete) items.push({ key: 'delete', label: 'Delete', icon: <Trash2 size={15} />, danger: true, onClick: () => cancelled.askDelete(mo) })
    }
    return items
  }

  const pages = Math.ceil(total / rowsPerPage) || 1

  return (
    <div className="space-y-5">
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Manufacturing Orders</h1>
          <p className="page-subtitle hidden sm:block">What the factory is making, for which sales order, and the materials it needs</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          {mayCreate && (
            <button className="btn-primary" onClick={() => setForm({ open: true, soId: null, moId: null })} data-hotkey="new" aria-keyshortcuts="Alt+N">
              <Plus size={15} /> <span className="hidden sm:inline">New MO</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      {message && (
        <div className="border-primary/40 bg-primary/5 rounded-lg border p-3">
          <p className="text-primary text-sm">{message}</p>
        </div>
      )}

      <div className="glass-card overflow-hidden p-0">
        {/* Two rows on a phone, one flowing row at a desk: the grouping
          wrappers are `sm:contents`, so above a phone they stop existing and
          their children rejoin one wrapping row. One set of controls, not one
          per layout — the same shape as Sales Orders. */}
        <div className="border-border flex flex-col gap-2 border-b px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex flex-col gap-2 sm:contents">
            <div className="border-field-edge bg-field flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 py-1.5 sm:min-w-[170px] sm:max-w-[230px] sm:basis-0 sm:px-2.5">
              <Search size={14} className="text-muted-foreground hidden shrink-0 sm:block" />
              <input
                className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
                placeholder="MO, sales order, customer, style..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search manufacturing orders"
                data-hotkey="search"
              />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <input
                type="date"
                className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[10px] sm:w-[7.75rem] sm:flex-none sm:px-3 sm:text-xs"
                value={fromDate}
                max={toDate || undefined}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="MO date from"
              />
              <span className="text-muted-foreground hidden text-xs sm:inline">to</span>
              <input
                type="date"
                className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[10px] sm:w-[7.75rem] sm:flex-none sm:px-3 sm:text-xs"
                value={toDate}
                min={fromDate || undefined}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="MO date to"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:contents">
            <SmartSelect
              className="form-input h-8 min-w-0 px-1.5 py-0 text-[11px] sm:w-36 sm:px-3 sm:text-xs"
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              aria-label="Filter by customer"
            >
              <option value="">All customers</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SmartSelect>
            <SmartSelect
              className="form-input h-8 min-w-0 px-1.5 py-0 text-[11px] sm:w-32 sm:px-3 sm:text-xs"
              value={brandId}
              onChange={(e) => setBrandId(e.target.value)}
              aria-label="Filter by brand"
            >
              <option value="">All brands</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </SmartSelect>
            <SmartSelect
              className="form-input h-8 min-w-0 px-1.5 py-0 text-[11px] sm:w-32 sm:px-3 sm:text-xs"
              value={type}
              onChange={(e) => setType(e.target.value)}
              aria-label="Filter by order type"
            >
              <option value="">All types</option>
              <option value="own">Own order</option>
              <option value="job-work">Customer&apos;s material</option>
              <option value="complete">Complete outsource</option>
              <option value="some-outside">Some processes outside</option>
            </SmartSelect>
            <SmartSelect className="form-input h-8 min-w-0 px-1.5 py-0 text-[11px] sm:w-44 sm:px-3 sm:text-xs" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Filter by status">
              <option value="">{openOnly ? 'Open and cancelled' : 'All statuses'}</option>
              {Object.entries(MO_STAGE).map(([v, s]) => (
                <option key={v} value={v}>
                  {s.label}
                </option>
              ))}
            </SmartSelect>
            <SmartSelect
              className="form-input h-8 min-w-0 px-1.5 py-0 text-[11px] sm:w-36 sm:px-3 sm:text-xs"
              value={due}
              onChange={(e) => setDue(e.target.value)}
              aria-label="Filter by finish date"
            >
              <option value="">Any finish date</option>
              {Object.entries(FINISH_FILTERS).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </SmartSelect>
          </div>

          <div className="flex items-center gap-2 sm:contents">
            <label className="text-muted-foreground flex cursor-pointer items-center gap-1.5 text-xs">
              <input type="checkbox" className="accent-primary" checked={openOnly} disabled={!!stage} onChange={(e) => setOpenOnly(e.target.checked)} />
              Hide completed
            </label>
            {anyFilter && (
              <button className="btn-ghost h-8 shrink-0 px-2 text-xs" onClick={clearFilters}>
                Clear
              </button>
            )}
            <span className="text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
              {total} {total === 1 ? 'order' : 'orders'}
            </span>
          </div>
        </div>

        {loading && rows.length === 0 ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="skeleton h-10 w-full rounded-lg" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-muted-foreground text-sm">
              {search || stage ? 'No manufacturing orders match these filters.' : 'None open. Press New MO — for a sales order, or direct for stock or samples — or Plan production on a confirmed sales order.'}
            </p>
          </div>
        ) : (
          <div className="list-scope">
            <div className="list-cards divide-border divide-y">
              {rows.map((mo) => {
                const s = moStage(mo.stage, mo.status)
                const share = mo.totalPlannedQty > 0 ? Math.min(100, Math.round((mo.totalPackedQty / mo.totalPlannedQty) * 100)) : 0
                const struck = mo.status === 'CLOSED' ? STRUCK : ''
                return (
                  <div key={mo.id} className="cursor-pointer p-3" onClick={(e) => openFromRow(e, mo.id)} data-cancelled={mo.status === 'CLOSED' || undefined}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <button type="button" className={`text-primary font-mono text-xs font-semibold hover:underline ${struck}`} onClick={() => setViewId(mo.id)}>
                            {mo.moNumber}
                          </button>
                          {mo.openingRef && <span className="text-muted-foreground font-mono text-[11px]">old ref {mo.openingRef}</span>}
                          <span className={s.cls} title={mo.closeReason ?? s.hint}>
                            {s.label}
                          </span>
                          <FloorState mo={mo} />
                          <BrandTag brand={mo.brand} />
                          <JobWorkTags mo={mo} />
                        </div>
                        <p className={`text-foreground mt-1 font-medium leading-snug ${struck}`}>{mo.customer ?? (mo.purpose === 'SAMPLE' ? 'Samples' : 'For stock')}</p>
                        <p className={`text-muted-foreground text-[11px] ${struck}`}>
                          {mo.soNumber ?? (mo.purpose === 'SAMPLE' ? 'Samples' : mo.purpose === 'CUSTOMER' ? 'No sales order' : 'For stock')} · {mo.styles.slice(0, 2).join(', ')}
                          {mo.styles.length > 2 ? ` +${mo.styles.length - 2}` : ''}
                        </p>
                      </div>
                      <span className={`text-foreground shrink-0 text-right font-semibold tabular-nums ${struck}`}>{pcs(mo.totalPlannedQty)} pcs</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                      <span className={`text-muted-foreground ${struck}`}>
                        Cut {pcs(mo.totalCutQty)} · packed {share}% · finish {mo.plannedEndDate ? formatDate(mo.plannedEndDate) : '—'}
                      </span>
                      <ActionMenu label={`Actions for ${mo.moNumber}`} items={rowActions(mo)} />
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="list-rows w-full">
              <table className="data-table w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th style={{ width: 30 }} />
                    <th>MO</th>
                    <th>Customer</th>
                    <th>Sales order</th>
                    <th className="col-wide">Styles</th>
                    <th style={{ textAlign: 'right' }}>Planned</th>
                    <th className="col-roomy">Packed</th>
                    <th className="col-wide">Materials</th>
                    <th>Start date</th>
                    <th>Finish by</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((mo, i) => {
                    const s = moStage(mo.stage, mo.status)
                    const share = mo.totalPlannedQty > 0 ? Math.min(100, Math.round((mo.totalPackedQty / mo.totalPlannedQty) * 100)) : 0
                    const late = mo.plannedEndDate && new Date(mo.plannedEndDate) < new Date(new Date().toDateString()) && !['COMPLETED', 'CLOSED'].includes(mo.status)
                    // Cancelled: struck through until it is deleted or put back.
                    const struck = mo.status === 'CLOSED' ? STRUCK : ''
                    const open = expanded === mo.id
                    return (
                      <Fragment key={mo.id}>
                      <tr data-row tabIndex={i === 0 ? 0 : -1} className="cursor-pointer" onClick={(e) => openFromRow(e, mo.id)} data-cancelled={mo.status === 'CLOSED' || undefined}>
                        <td>
                          <button
                            type="button"
                            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                              mo.lines.length === 0 ? 'text-muted-foreground cursor-not-allowed opacity-50' : 'bg-primary/10 text-primary hover:bg-primary/20'
                            }`}
                            onClick={() => setExpanded(open ? null : mo.id)}
                            disabled={mo.lines.length === 0}
                            title={open ? 'Hide items' : 'Show items'}
                            aria-label={`${open ? 'Hide' : 'Show'} items on ${mo.moNumber}`}
                            aria-expanded={open}
                          >
                            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          </button>
                        </td>
                        <td className="whitespace-nowrap">
                          <button type="button" className={`text-primary font-mono text-xs font-semibold hover:underline ${struck}`} onClick={() => setViewId(mo.id)} data-row-open>
                            {mo.moNumber}
                          </button>
                          <BrandTag brand={mo.brand} className="ml-1.5" />
                          <JobWorkTags mo={mo} className="mt-1" own />
                          {mo.openingRef && <div className="text-muted-foreground font-mono text-[11px]">old ref {mo.openingRef}</div>}
                        </td>
                        <td className={`max-w-[15rem] truncate font-medium text-foreground ${struck}`}>
                          {mo.customer ?? (mo.purpose === 'SAMPLE' ? 'Samples' : 'For stock')}
                        </td>
                        <td className={`whitespace-nowrap ${struck}`}>
                          {mo.soNumber ? (
                            <a href={`/sales/orders?q=${encodeURIComponent(mo.soNumber)}`} className="text-primary font-mono text-xs hover:underline">
                              {mo.soNumber}
                            </a>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className={`col-wide max-w-[14rem] text-xs ${struck}`}>
                          <span className="font-mono">{mo.styles.slice(0, 2).join(', ')}</span>
                          {mo.styles.length > 2 && <span className="text-muted-foreground"> +{mo.styles.length - 2}</span>}
                        </td>
                        <td className={`text-right font-semibold tabular-nums ${struck}`}>{pcs(mo.totalPlannedQty)}</td>
                        <td className={`col-roomy ${struck}`}>
                          <div className="flex min-w-[7.5rem] flex-col gap-1">
                            <div className="bg-secondary h-1.5 rounded-full" aria-hidden>
                              <div className="bg-primary h-1.5 rounded-full" style={{ width: `${share}%` }} />
                            </div>
                            <span className="text-muted-foreground text-[11px] tabular-nums">
                              {pcs(mo.totalPackedQty)} of {pcs(mo.totalPlannedQty)}
                              {mo.totalCutQty ? ` · ${pcs(mo.totalCutQty)} cut` : ''}
                            </span>
                          </div>
                        </td>
                        <td className={`col-wide text-xs ${struck}`}>
                          <Materials mo={mo} />
                        </td>
                        <td className={`whitespace-nowrap text-xs ${struck}`}>
                          {mo.plannedStartDate ? (
                            <div className="text-muted-foreground flex items-center gap-1">
                              <CalendarDays size={11} className="shrink-0" />
                              {formatDate(mo.plannedStartDate)}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className={`whitespace-nowrap text-xs ${late ? 'text-destructive font-medium' : ''} ${struck}`}>
                          {mo.plannedEndDate ? formatDate(mo.plannedEndDate) : '—'}
                          {late && <div className="text-[11px]">late</div>}
                        </td>
                        <td>
                          <div className="flex flex-col items-start gap-1">
                            <span className={`${s.cls} whitespace-nowrap`} title={mo.closeReason ?? s.hint}>
                              {s.label}
                            </span>
                            <FloorState mo={mo} />
                          </div>
                        </td>
                        <td className="whitespace-nowrap text-right">
                          <div className="flex justify-end">
                            <ActionMenu label={`Actions for ${mo.moNumber}`} items={rowActions(mo)} />
                          </div>
                        </td>
                      </tr>
                      {open && mo.lines.length > 0 && (
                        <tr>
                          <td colSpan={12} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                            <RowPanel icon={Shirt} title="Styles on this order" note={`${mo.lines.length} ${mo.lines.length === 1 ? 'line' : 'lines'} on ${mo.moNumber}`}>
                              <MoLines mo={mo} />
                            </RowPanel>
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <Pagination page={page} pages={pages} onPageChange={setPage} busy={loading} />

        <div className="border-border bg-secondary/40 flex items-start gap-2 border-t px-4 py-2">
          <Info size={14} className="text-primary mt-0.5 shrink-0" />
          <p className="text-muted-foreground text-xs">
            Status follows the work: Draft → Materials not asked → Materials asked → Part issued → Materials issued → In production → Packing →
            Completed. A complete outsource: Job work not requested → Job work requested → Part sent → At job worker → In production (garments back) →
            Packing. Open one to see the materials its BOM needs and ask the store for them. Packed counts what is booked into Finished Goods In
            against it.
          </p>
        </div>
      </div>

      {cancelled.dialog}
      {closing && (
        <ReasonDialog
          title={`Cancel ${closing.moNumber}?`}
          description={`${closing.soNumber ?? 'Its sales order'} is closed and nothing was issued, cut or packed on this order. Nothing is deleted: it stays in the list as Cancelled, struck through, with your reason; its requisitions close with it.`}
          confirmLabel="Cancel the MO"
          cancelLabel="Keep it"
          initialReason={`${closing.soNumber ?? 'The sales order'} is closed: nothing more is made for it`}
          danger
          busy={closeBusy}
          onCancel={() => setClosing(null)}
          onConfirm={(reason) => void closeMo(closing, reason)}
        />
      )}

      <ManufacturingOrderDialog
        open={form.open}
        soId={form.soId}
        moId={form.moId}
        jobWork={form.jobWork}
        onClose={() => setForm({ open: false, soId: null, moId: null })}
        onSaved={(msg, id) => {
          setMessage(msg)
          setError(null)
          void load()
          setSavedNote(msg)
          // Made from a sales order's Job Work Out: the new order opens on its Job work tab.
          setViewTab(form.jobWork ? 'jobwork' : null)
          setViewId(id)
        }}
      />
      {costing && <MoCostSheetDialog moId={costing.id} moNumber={costing.moNumber} onClose={() => setCosting(null)} />}
      <ManufacturingOrderDetailDialog
        moId={viewId}
        notice={savedNote}
        openOn={viewTab}
        onClose={() => {
          setViewId(null)
          setViewTab(null)
          setSavedNote(null)
        }}
        onEdit={(id) => {
          setViewId(null)
          setSavedNote(null)
          setForm({ open: true, soId: null, moId: id })
        }}
        onChanged={(msg) => {
          setMessage(msg)
          void load()
        }}
      />
      {detailsId && (
        <MoDetailsDialog
          moId={detailsId}
          onClose={() => setDetailsId(null)}
          onSaved={(msg) => {
            setDetailsId(null)
            setMessage(msg)
            void load()
          }}
        />
      )}
    </div>
  )
}
