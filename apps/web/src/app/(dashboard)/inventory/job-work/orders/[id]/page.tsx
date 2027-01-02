'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Ban,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Download,
  ExternalLink,
  Factory,
  FileText,
  Filter,
  History as HistoryIcon,
  Layers,
  Loader2,
  MoreHorizontal,
  PackageCheck,
  Pencil,
  PencilLine,
  Printer,
  Receipt as ReceiptIcon,
  RefreshCw,
  Scale,
  Search,
  Send,
  Truck,
  X,
} from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { downloadRows } from '@/lib/export'
import { Section } from '@/components/purchase/Section'
import { JobWorkOrderDialog } from '@/components/inventory/jobWorkOrders/JobWorkOrderDialog'
import { EditJobWorkOutRequestDialog } from '@/components/production/EditJobWorkOutRequestDialog'
import { JOB_WORK_TYPE_WORDS, MustComeBackSection, WastageCell } from '@/components/inventory/jobWorkOrders/MustComeBack'
import { FillInDialog } from '@/components/inventory/jobWorkOrders/OldOrders'
import { AmendOrderDialog, CancelOrderDialog } from '@/components/inventory/jobWorkOrders/OrderDialogs'
import { CancelInspectionDialog, InspectDialog } from '@/components/inventory/jobWorkOrders/InspectDialog'
import { ReceiveJobWorkDialog, SendJobWorkDialog } from '@/components/inventory/JobWorkDialogs'
import { MoJobWorkOutDialog } from '@/components/production/MoJobWorkOutDialog'
import { StickersReady } from '@/components/packages/StickersReady'
import { SettleTab } from '@/components/inventory/jobWorkOrders/SettleTab'
import { ScrapSection } from '@/components/inventory/jobWorkOrders/ScrapSection'
import { MaterialBalance } from '@/components/inventory/jobWorkOrders/MaterialBalance'
import type { InwardRef } from '@/components/packages/InwardStickers'
import {
  ORDER_STATUS,
  PAID_BY,
  itemLabel,
  qty,
  rateText,
  type InspectionStatus,
  type JobWorkOrder,
  type OrderChallan,
  type OrderInspection,
  type OrderReceipt,
} from '@/components/inventory/jobWorkOrders/orderTypes'

/*
 * One job work order (docs/15 §8.3): who does what, at what rate, by when, and
 * what goes out on it. What can be done depends on where it stands: a draft is
 * changed and released; a released order is sent out on, received back on,
 * amended, or cancelled while nothing has gone out on it. Its challans are
 * listed with it, and its receipts with their inspections; bills join this
 * page as those are tied to orders.
 *
 * An MO's Job Work Out request (31 Dec 2026, the owner) is one of these too: a draft that waits for approval
 * (Inventory's approve right, never by the one who raised it, except the Admin), then sent out lot by lot through
 * the MO's own picking — scan, Issue now, Add without scanning — each send a challan of its own.
 */

type History = { id: string; at: string; by: string | null; what: string }
/** The parts of the order, one at a time (owner's reference, 2 Jan 2027). */
type OrderTab = 'items' | 'balance' | 'dispatches' | 'receipts' | 'history' | 'settle'

/** A challan's status, in the words of the challans list. */
const CHALLAN_STATUS: Record<OrderChallan['status'], { label: string; cls: string }> = {
  PENDING_APPROVAL: { label: 'Waiting for approval', cls: 'badge-warning' },
  SENT: { label: 'Sent', cls: 'badge-purple' },
  PARTLY_BACK: { label: 'Partially received', cls: 'badge-info' },
  CLOSED: { label: 'Received', cls: 'badge-success' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-neutral' },
}

/** Where a receipt line stands with inspection. */
const INSPECTION: Record<InspectionStatus, { label: string; cls: string }> = {
  TO_INSPECT: { label: 'To inspect', cls: 'badge-warning' },
  INSPECTED: { label: 'Inspected', cls: 'badge-success' },
  NOT_REQUIRED: { label: 'No inspection', cls: 'badge-neutral' },
}

/** An inspection's outcomes in a line, unit by unit: "285 pcs passed · 9 pcs rework · 4 pcs rejected". */
const outcomes = (q: OrderInspection) =>
  q.byUnit
    .map(
      (t) =>
        [
          [t.passed, 'passed'],
          [t.rework, 'rework'],
          [t.rejected, 'rejected'],
          [t.damaged, 'damaged'],
          [t.bGrade, 'B-grade'],
        ]
          .filter(([n]) => Number(n) > 0)
          .map(([n, w]) => `${qty(Number(n))}${t.unit ? ` ${t.unit}` : ''} ${w}`)
          .join(' · ') || `${qty(t.inspected)}${t.unit ? ` ${t.unit}` : ''} inspected`,
    )
    .join(' · ')

export default function JobWorkOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [order, setOrder] = useState<JobWorkOrder | null>(null)
  const [history, setHistory] = useState<History[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  // Part F: an old order filled in from its own page.
  const [fillingIn, setFillingIn] = useState(false)
  // Bumped when the order changes elsewhere on the page, so the Settle section reads it again.
  const [settleKey, setSettleKey] = useState(0)
  const [dialog, setDialog] = useState<null | 'edit' | 'amend' | 'cancel' | 'send' | 'receive' | 'editRequest'>(null)
  // A receipt being inspected, an inspection being cancelled, and stickers for what just came back.
  const [inspecting, setInspecting] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState<OrderInspection | null>(null)
  const [inward, setInward] = useState<InwardRef | null>(null)
  const [releasing, setReleasing] = useState(false)
  const [tab, setTab] = useState<OrderTab>('items')
  const [search, setSearch] = useState('')
  const [pendingOnly, setPendingOnly] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const mayEdit = can('inventory', 'edit')
  const maySend = can('inventory', 'create')

  // Each read of the order: the material balance reads its figures again with it.
  const [reads, setReads] = useState(0)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [o, h] = await Promise.all([
        api.get<{ data: JobWorkOrder }>(`/inventory/job-work/orders/${id}`, { fresh: true }),
        api.get<{ data: History[] }>(`/inventory/job-work/orders/${id}/history`, { fresh: true }).catch(() => ({ data: [] as History[] })),
      ])
      setOrder(o.data)
      setHistory(h.data)
      setReads((k) => k + 1)
      setError(null)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load the order.'))
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])
  // Just requested from the MO's Job work tab.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('asked')) setMessage('Requested. It waits for approval here; once approved, Send out scans and sends its materials.')
  }, [])

  const release = async () => {
    setReleasing(true)
    setError(null)
    try {
      const res = await api.post<{ data: JobWorkOrder; message: string }>(`/inventory/job-work/orders/${id}/release`, {})
      setMessage(res.message)
      void load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setReleasing(false)
    }
  }

  const saved = (_o: JobWorkOrder, msg: string) => {
    setDialog(null)
    setMessage(msg)
    void load()
  }

  // An MO's Job Work Out request: approved, then sent through the MO's own picking.
  const moRequest = !!order?.moScope && !!order.mo
  const s = order ? (moRequest && order.status === 'DRAFT' ? { label: 'Waiting for approval', cls: 'badge-warning' } : ORDER_STATUS[order.status]) : null
  // A Production Floor order (R58): its bundles go out and come back on the floor; here it is amended, settled and billed.
  const floor = order?.source === 'FLOOR'
  const open = order && !floor && ['RELEASED', 'IN_PROGRESS'].includes(order.status)
  // Something to receive means something actually went out: a cancelled-challan order has none, even
  // while its own status is still RELEASED/IN_PROGRESS (owner, 17 Dec 2026 — the button was showing
  // with nothing of this order's own to receive).
  const sentSomething = (order?.challans ?? []).some((c) => c.status !== 'CANCELLED')
  const floorOpen = floor && ['IN_PROGRESS', 'OPEN'].includes(order.status)
  // An MO's request is edited until it is sent (owner, 2 Jan 2027): while a line has nothing gone on it.
  const requestLive = moRequest && !!order && ['DRAFT', 'RELEASED', 'IN_PROGRESS', 'OPEN'].includes(order.status)
  // Its due back and rate are changed there too (owner, 2 Jan 2027: one button, Amend is for the hub's own orders).
  const mayEditRequest = requestLive && (can('production', 'create') || can('inventory', 'create'))
  const allSent = requestLive && sentSomething && !(order?.lines ?? []).some((l) => !(Number(l.sentQty) > 0))
  const closeOrder = async () => {
    if (!order) return
    setClosing(true)
    setError(null)
    setMessage(null)
    try {
      const res = await api.post<{ message?: string }>(`/inventory/job-work/orders/${order.id}/close`, {})
      setMessage(res.message ?? `${order.orderNumber} closed.`)
      await load()
      setSettleKey((k) => k + 1)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not close it.'))
    } finally {
      setClosing(false)
    }
  }
  // Loss and unworked are in what went out; one unit across the lines is shown, several are not added.
  const inUnits = [...new Set(order?.lines.map((l) => l.inputItem.uom?.symbol ?? '') ?? [])]
  const inUnit = order?.mode === 'SAME_ITEM' ? null : inUnits.length === 1 ? inUnits[0] : ''
  /** The store each challan left from, by name: Receive back's Into store starts there. */
  const sentFrom = Object.fromEntries((order?.challans ?? []).map((c) => [c.challanNumber, { name: c.from }]))
  const done = (msg: string) => {
    setMessage(msg)
    void load()
  }

  // Orders & Quantities: the lines found by the search, and only those still to send when the filter is on.
  const needle = search.trim().toLowerCase()
  // A request's line taken off that a cancelled challan still names asks nothing: not shown (2 Jan 2027).
  const takenOff = (l: JobWorkOrder['lines'][number]) => !!order?.moScope && !(Number(l.plannedQty) > 0) && !(Number(l.sentQty) > 0)
  const shownLines = (order?.lines ?? []).filter(
    (l) => !takenOff(l) && (!pendingOnly || l.toSendQty > 0) && (!needle || `${itemLabel(l.inputItem)} ${l.inputItem.code ?? ''}`.toLowerCase().includes(needle)),
  )
  // Lines the MO no longer needs and nothing went on (its material changed, say): flagged, left out of the figures.
  const stale = new Set(order?.staleLineIds ?? [])
  const liveLines = (order?.lines ?? []).filter((l) => !stale.has(l.id) && !takenOff(l))
  const [removingStale, setRemovingStale] = useState(false)
  const removeStale = async () => {
    if (!order?.mo || removingStale) return
    setRemovingStale(true)
    setError(null)
    try {
      const res = await api.patch<{ message: string }>(`/production/orders/${order.mo.id}/job-work-out/request/${order.id}`, {
        lines: liveLines.map((l) => ({ key: `${l.inputItem.id}|${l.ownership}|${l.ownerCustomer?.id ?? ''}`, qty: Number(l.plannedQty) })),
      })
      setMessage(res.message)
      void load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setRemovingStale(false)
    }
  }
  /** A figure per unit, never metres and pieces added together: "50 mtr · 500 doz · 500 pcs". */
  const perUnit = (pick: (l: JobWorkOrder['lines'][number]) => number) => {
    const by = new Map<string, number>()
    for (const l of liveLines) {
      const u = l.inputItem.uom?.symbol ?? ''
      by.set(u, (by.get(u) ?? 0) + pick(l))
    }
    return [...by].map(([u, n]) => ({ n, u }))
  }
  const dispatches = (order?.challans ?? []).length
  const receiptCount = (order?.receipts ?? []).length
  const maySettle = !!order && can('purchase', 'view') && order.status !== 'DRAFT' && order.status !== 'CANCELLED'
  const tabs: Array<{ key: OrderTab; label: string; icon: React.ElementType; count?: number }> = [
    { key: 'items', label: 'Orders & Quantities', icon: Boxes },
    ...(!floor
      ? [
          { key: 'balance' as const, label: 'Material Balance', icon: Scale },
          { key: 'dispatches' as const, label: 'Dispatches', icon: Truck, count: dispatches },
          { key: 'receipts' as const, label: 'Receipts', icon: PackageCheck, count: receiptCount },
        ]
      : []),
    { key: 'history', label: 'History', icon: HistoryIcon },
    ...(maySettle ? [{ key: 'settle' as const, label: 'Settle & bill', icon: ReceiptIcon }] : []),
  ]
  const downloadLines = () =>
    void downloadRows({
      rows: shownLines,
      name: `${order?.orderNumber ?? 'job-work-order'}-items`,
      format: 'csv',
      columns: [
        { header: '#', value: (l) => l.lineNo },
        { header: 'Item', value: (l) => itemLabel(l.inputItem) },
        { header: 'Code', value: (l) => l.inputItem.code ?? '' },
        { header: 'Whose stock', value: (l) => (l.ownership === 'CUSTOMER_OWNED' ? `${l.ownerCustomer?.name ?? 'Customer'}'s` : 'Ours') },
        { header: moRequest ? 'Requested' : 'Planned', value: (l) => l.plannedQty },
        { header: 'Sent', value: (l) => l.sentQty },
        { header: 'Still to send', value: (l) => l.toSendQty },
        { header: 'Unit', value: (l) => l.inputItem.uom?.symbol ?? '' },
        { header: 'Expected back', value: (l) => l.expectedOutputQty },
        { header: 'Back in', value: (l) => l.outputItem.uom?.symbol ?? '' },
        { header: 'Note', value: (l) => l.notes ?? '' },
      ],
    })

  return (
    <div className="space-y-5">
      {/* The owner's reference (2 Jan 2027): the number large with its status, the actions on the right. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {/* The app's breadcrumb is above the page already: here only the way back to the list. */}
          <Link href="/inventory/job-work?view=orders" className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm">
            <ArrowLeft size={13} /> Job work orders
          </Link>
          <h1 className="text-foreground mt-2 flex flex-wrap items-center gap-2.5 text-[28px] font-bold leading-tight tracking-tight">
            {order?.orderNumber ?? 'Job work order'}
            {s && <span className={`${s.cls} text-xs`}>{s.label}</span>}
            {order?.needsRate && order.status !== 'CANCELLED' && <span className="badge-warning text-xs">No rate — set it before billing</span>}
            {order?.isLegacy && <span className="badge-neutral text-xs">Legacy</span>}
          </h1>
          {order && (
            <p className="text-muted-foreground mt-1 text-[15px]">
              {order.jobWorker.name} · {order.moScope === 'COMPLETE' ? 'Complete outsource' : (order.process?.name ?? '—')}
              {order.workType ? ` · ${JOB_WORK_TYPE_WORDS[order.workType]}` : ''}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {order && !floor && (
            <Link href={`/print/job-work-order/${order.id}`} target="_blank" className="btn-secondary">
              <Printer size={15} /> Print order
            </Link>
          )}
          {floor && order.floorLink && (
            <Link href={order.floorLink} className="btn-secondary">
              <Factory size={15} /> On the Production Floor
            </Link>
          )}
          {floorOpen && can('purchase', 'approve') && (
            <button className="btn-secondary" onClick={() => setDialog('amend')} title="The rate (an approved change) and the due date">
              <PencilLine size={15} /> Amend
            </button>
          )}
          {order?.status === 'DRAFT' && mayEdit && !moRequest && (
            <>
              <button className="btn-secondary" onClick={() => setDialog('cancel')}>
                <Ban size={15} /> Cancel
              </button>
              <button className="btn-secondary" onClick={() => setDialog('edit')}>
                <Pencil size={15} /> Change
              </button>
              <button className="btn-primary" onClick={() => void release()} disabled={releasing}>
                {releasing ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Release
              </button>
            </>
          )}
          {/* The request's materials come from the MO: changed here until sent, approved or cancelled. */}
          {mayEditRequest && (
            <button className="btn-secondary" onClick={() => setDialog('editRequest')} title="What it asks, its due back and its rate" data-jwo-edit-request-page>
              <Pencil size={15} /> Edit request
            </button>
          )}
          {order?.status === 'DRAFT' && moRequest && (
            <>
              {mayEdit && (
                <button className="btn-secondary" onClick={() => setDialog('cancel')}>
                  <Ban size={15} /> Cancel
                </button>
              )}
              {can('inventory', 'approve') && (
                <button
                  className="btn-primary"
                  onClick={() => void release()}
                  disabled={releasing}
                  title="Approve it: its materials can then be sent out"
                  data-jwo-approve
                >
                  {releasing ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Approve
                </button>
              )}
            </>
          )}
          {open && mayEdit && (
            <>
              {order.status === 'RELEASED' && (
                <button className="btn-secondary" onClick={() => setDialog('cancel')}>
                  <Ban size={15} /> Cancel
                </button>
              )}
              {!moRequest && (
                <button className="btn-secondary" onClick={() => setDialog('amend')}>
                  <PencilLine size={15} /> Amend
                </button>
              )}
            </>
          )}
          {/* Closed once nothing is out, everything is billed or waived, and every proposal decided (R38). */}
          {order && !floor && ['RELEASED', 'IN_PROGRESS', 'COMPLETED', 'OPEN'].includes(order.status) && can('inventory', 'approve') && (
            <button className="btn-secondary" onClick={() => void closeOrder()} disabled={closing} title="Closes it once nothing is still out, every charge is billed or waived and every item on Settle is decided">
              {closing ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} Close order
            </button>
          )}
          {open && maySend && (
            <>
              {sentSomething && (
                <button className="btn-secondary" onClick={() => setDialog('receive')}>
                  <PackageCheck size={15} /> Receive back
                </button>
              )}
              <button className="btn-primary" onClick={() => setDialog('send')} data-jwo-send-out>
                <Send size={15} /> Send out
              </button>
            </>
          )}
          {/* What is seldom needed: read it again, the job worker's statement. */}
          <div
            className="relative"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMoreOpen(false)
            }}
          >
            <button className="btn-secondary px-2.5" onClick={() => setMoreOpen((o) => !o)} aria-label="More" aria-haspopup="menu" aria-expanded={moreOpen} title="More">
              <MoreHorizontal size={16} />
            </button>
            {moreOpen && (
              <div role="menu" className="border-border bg-card absolute right-0 top-11 z-30 min-w-[220px] rounded-xl border p-1 text-left shadow-xl">
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-secondary text-foreground flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm"
                  onClick={() => {
                    setMoreOpen(false)
                    void load()
                  }}
                  disabled={loading}
                >
                  <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} /> Refresh
                </button>
                {order && (
                  <Link
                    role="menuitem"
                    href={`/print/job-work-statement?jobWorkerId=${order.jobWorker.id}`}
                    target="_blank"
                    className="hover:bg-secondary text-foreground flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm"
                    onClick={() => setMoreOpen(false)}
                  >
                    <FileText size={14} /> {order.jobWorker.name}&apos;s statement
                  </Link>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {allSent && (
        <p className="text-muted-foreground border-border bg-secondary/40 rounded-lg border px-3 py-2 text-sm" data-jwo-redo-note>
          Everything on this request has gone out. To redo it: cancel its challans (the goods come back to the store), cancel this request, then request again from {order?.mo?.moNumber ?? 'the MO'}.
        </p>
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
        <div className="border-primary/30 bg-primary/10 flex items-start gap-3 rounded-xl border px-4 py-3">
          <CheckCircle2 size={17} className="text-primary mt-0.5 shrink-0" />
          <p className="text-foreground flex-1 text-sm font-medium">{message}</p>
          <button type="button" onClick={() => setMessage(null)} className="text-muted-foreground" aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}

      {loading && !order && (
        <div className="glass-card space-y-2 p-4">
          <div className="skeleton h-4 w-1/3" />
          <div className="skeleton h-4 w-2/3" />
          <div className="skeleton h-4 w-1/2" />
        </div>
      )}

      {order && (
        <>
          {/* Order Details: what it is, at a glance, as the reference lays it out. */}
          <section className="border-border bg-card overflow-hidden rounded-2xl border" data-jwo-details>
            <div className="grid lg:grid-cols-[15rem_minmax(0,1fr)]">
              <div className="border-border flex items-center gap-3 border-b p-5 lg:flex-col lg:items-start lg:border-b-0 lg:border-r">
                <span className="bg-primary/10 text-primary flex h-12 w-12 shrink-0 items-center justify-center rounded-xl">
                  <Factory size={22} />
                </span>
                <div>
                  <h2 className="text-foreground text-lg font-bold">Order Details</h2>
                  <p className="text-muted-foreground text-sm">Key information for this job work order</p>
                </div>
              </div>
              <div className="divide-border divide-y">
                <div className="divide-border grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x">
                  <Fact label="Job worker">{order.jobWorker.name}</Fact>
                  <Fact label="Process">{order.moScope === 'COMPLETE' ? 'Complete outsource: the whole garment' : (order.process?.name ?? '—')}</Fact>
                  <Fact label={order.mo ? 'Purpose (MO)' : 'Purpose'}>
                    {order.mo ? (
                      <Link href={`/production/orders?open=${order.mo.id}&tab=jobwork`} target="_blank" className="text-primary inline-flex items-center gap-1 font-semibold hover:underline" title="Open the MO">
                        {order.mo.moNumber}
                        <ExternalLink size={13} />
                      </Link>
                    ) : order.so ? (
                      `${order.so.soNumber} · ${order.so.customer}`
                    ) : (
                      'Stock'
                    )}
                    {order.mo && order.so && <span className="text-muted-foreground block text-xs">{order.so.soNumber}</span>}
                  </Fact>
                  <Fact label="Due back">{order.expectedBy ? formatDate(order.expectedBy) : '—'}</Fact>
                </div>
                <div className="divide-border grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x">
                  <Fact label="Rate">
                    {order.needsRate ? (
                      <span className="badge-warning">No rate</span>
                    ) : order.rate != null ? (
                      <>
                        <span className="font-semibold">{rateText(order.rate, order.rateBasis)}</span>
                        {order.rateSource && <span className="text-muted-foreground block text-xs">{order.rateSource}</span>}
                      </>
                    ) : (
                      <span className="text-muted-foreground">Not shown</span>
                    )}
                  </Fact>
                  <Fact label="What comes back">
                    {/* A complete outsource's garments come back on the MO's Job work tab (Part 4); here only leftover material. */}
                    {order.moScope === 'COMPLETE'
                      ? 'Finished garments, received on the MO’s Job work tab; leftover material here'
                      : order.mode === 'CONVERTS'
                        ? 'Something else made from it, by a yield'
                        : 'The same item, one step on'}
                  </Fact>
                  <Fact label="Process loss allowed">{qty(order.lossNormPct)}%</Fact>
                  <Fact label="Inspection">{order.inspectionRequired ? 'What comes back is inspected' : 'Not inspected: received counts as passed'}</Fact>
                </div>
                <div className="flex flex-wrap gap-x-10 gap-y-3 px-5 py-4 text-sm">
                  <Stamp icon={CalendarDays} label="Created">
                    {formatDate(order.createdAt)} · {order.createdBy.name}
                  </Stamp>
                  {order.releasedAt && (
                    <Stamp icon={Send} label="Released">
                      {formatDate(order.releasedAt)}
                      {order.releasedBy ? ` · ${order.releasedBy}` : ''}
                    </Stamp>
                  )}
                  {order.cancelledAt && (
                    <Stamp icon={Ban} label="Cancelled">
                      {formatDate(order.cancelledAt)}
                      {order.cancelledBy ? ` · ${order.cancelledBy}` : ''}
                      {order.cancelReason && <span className="text-muted-foreground block text-xs">{order.cancelReason}</span>}
                    </Stamp>
                  )}
                  {order.notes && (
                    <Stamp icon={FileText} label="Note" wide>
                      {order.notes}
                    </Stamp>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* One part of the order at a time (owner's reference, 2 Jan 2027). */}
          <div className="border-border flex gap-1 overflow-x-auto border-b" role="tablist" aria-label="Parts of the order">
            {tabs.map((t) => {
              const on = tab === t.key
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setTab(t.key)}
                  className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3.5 py-2.5 text-sm font-semibold transition-colors ${
                    on ? 'border-primary text-primary' : 'text-muted-foreground hover:text-foreground border-transparent'
                  }`}
                  data-jwo-tab={t.key}
                >
                  <t.icon size={16} />
                  {t.label}
                  {t.count ? <span className={`rounded-full px-1.5 text-[11px] ${on ? 'bg-primary/15' : 'bg-secondary'}`}>{t.count}</span> : null}
                </button>
              )
            })}
          </div>

          {tab === 'items' && floor && (
            <Section icon={Boxes} title="Items">
              <p className="text-muted-foreground text-sm">
                Bundles of {order.mo?.moNumber ?? 'the MO'}
                {order.step ? ` for ${order.step.name}` : ''} go to {order.jobWorker.name} and come back on the Production Floor, on that stage&apos;s sheet. What they are owed
                for the pieces passed, and what they pay for damaged ones, is settled and billed under Settle &amp; bill.
              </p>
            </Section>
          )}

          {tab === 'items' && !floor && (
            <div className="space-y-4">
              {stale.size > 0 && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm" data-jwo-stale>
                  <AlertCircle size={15} className="shrink-0 text-amber-600" />
                  <span className="text-foreground min-w-0 flex-1">
                    {stale.size} {stale.size === 1 ? 'line is' : 'lines are'} no longer needed on {order.mo?.moNumber ?? 'the MO'} (its material changed) and nothing went on{' '}
                    {stale.size === 1 ? 'it' : 'them'}: left out of the totals.
                    {liveLines.length === 0 ? ' Nothing else is on this request: cancel it.' : ''}
                  </span>
                  {mayEditRequest && liveLines.length > 0 && (
                    <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => void removeStale()} disabled={removingStale} data-jwo-stale-remove>
                      {removingStale ? <Loader2 size={13} className="animate-spin" /> : null} Remove {stale.size === 1 ? 'it' : 'them'}
                    </button>
                  )}
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Figure icon={Layers} label="Total items" values={[{ n: liveLines.length, u: '' }]} />
                <Figure icon={Send} label={moRequest ? 'Total requested' : 'Total planned'} values={perUnit((l) => l.plannedQty)} />
                <Figure icon={Truck} label="Total sent" values={perUnit((l) => l.sentQty)} />
                <Figure icon={Boxes} label="Still to send" values={perUnit((l) => l.toSendQty)} tone="primary" />
              </div>

              <section className="border-border bg-card overflow-hidden rounded-2xl border">
                <div className="border-border flex flex-wrap items-center gap-3 border-b px-4 py-3">
                  <span className="bg-primary/10 text-primary flex h-8 w-8 items-center justify-center rounded-lg">
                    <Boxes size={16} />
                  </span>
                  <h2 className="text-foreground text-[17px] font-bold">Items &amp; Quantities</h2>
                  <span className="bg-secondary text-muted-foreground rounded-full px-2.5 py-0.5 text-xs font-medium">
                    {liveLines.length} {liveLines.length === 1 ? 'item' : 'items'}
                  </span>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <label className="relative block">
                      <Search size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                      <input className="form-input h-9 w-60 pl-8 text-sm" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search items…" aria-label="Search items" />
                    </label>
                    <button
                      type="button"
                      className={`btn-secondary h-9 px-2.5 ${pendingOnly ? 'border-primary/50 text-primary bg-primary/10' : ''}`}
                      onClick={() => setPendingOnly((v) => !v)}
                      aria-pressed={pendingOnly}
                      title={pendingOnly ? 'Showing only what is still to send: show every item' : 'Show only what is still to send'}
                    >
                      <Filter size={15} />
                    </button>
                    <button type="button" className="btn-secondary h-9 px-2.5" onClick={downloadLines} title="Download these items (CSV)" aria-label="Download items">
                      <Download size={15} />
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr className="uppercase">
                        <th style={{ width: 44 }}>#</th>
                        <th>Item</th>
                        <th>Whose stock</th>
                        <th style={{ textAlign: 'right' }}>{moRequest ? 'Requested' : 'Planned'}</th>
                        <th style={{ textAlign: 'right' }}>Sent</th>
                        <th style={{ textAlign: 'right' }}>Still to send</th>
                        {order.mode === 'CONVERTS' && (
                          <>
                            <th>Comes back as</th>
                            <th style={{ textAlign: 'right' }}>Per unit</th>
                          </>
                        )}
                        <th style={{ textAlign: 'right' }}>Expected back</th>
                        <th style={{ textAlign: 'right' }} title="Wastage allowed at settle, % of what the pieces use">
                          Wastage
                        </th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownLines.map((l) => (
                        <tr key={l.id} data-jwo-line={l.inputItem.code} className={stale.has(l.id) ? 'opacity-60' : undefined} data-jwo-stale-line={stale.has(l.id) ? l.inputItem.code : undefined}>
                          <td className="text-muted-foreground text-sm">{l.lineNo}</td>
                          <td className="text-sm">
                            <span className="text-foreground font-semibold">{itemLabel(l.inputItem)}</span>
                            <span className="text-muted-foreground block font-mono text-[11px]">{l.inputItem.code}</span>
                          </td>
                          <td className="whitespace-nowrap text-sm">
                            <span className={l.ownership === 'CUSTOMER_OWNED' ? 'badge-info' : 'badge-success'}>
                              {l.ownership === 'CUSTOMER_OWNED' ? `${l.ownerCustomer?.name ?? 'Customer'}'s` : 'Ours'}
                            </span>
                            {stale.has(l.id) && <span className="badge-warning ml-1.5 text-[10px]">No longer needed</span>}
                          </td>
                          <td className="whitespace-nowrap text-right text-sm tabular-nums">
                            {qty(l.plannedQty)} {l.inputItem.uom?.symbol}
                          </td>
                          <td className="whitespace-nowrap text-right text-sm tabular-nums" data-jwo-sent-qty>{qty(l.sentQty)}</td>
                          <td className={`bg-primary/5 whitespace-nowrap text-right text-sm tabular-nums ${l.toSendQty > 0 && !stale.has(l.id) ? 'text-primary font-bold' : 'text-muted-foreground'}`} data-jwo-to-send>
                            {stale.has(l.id) ? '—' : qty(l.toSendQty)}
                          </td>
                          {order.mode === 'CONVERTS' && (
                            <>
                              <td className="text-sm">{itemLabel(l.outputItem)}</td>
                              <td className="whitespace-nowrap text-right text-sm tabular-nums">{qty(l.yieldPerInput)}</td>
                            </>
                          )}
                          <td className="whitespace-nowrap text-right text-sm tabular-nums">
                            {qty(l.expectedOutputQty)} {l.outputItem.uom?.symbol}
                          </td>
                          <td>
                            <WastageCell order={order} line={l} bomWaste={(order.bomWasteItemIds ?? []).includes(l.inputItem.id)} onChanged={(msg) => (setMessage(msg), void load())} />
                          </td>
                          <td className="text-muted-foreground text-xs">{l.notes || '—'}</td>
                        </tr>
                      ))}
                      {shownLines.length === 0 && (
                        <tr>
                          <td colSpan={order.mode === 'CONVERTS' ? 11 : 9} className="text-muted-foreground py-6 text-center text-sm">
                            {pendingOnly ? 'Nothing is still to send.' : 'No item matches that search.'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <MustComeBackSection order={order} onFillIn={() => setFillingIn(true)} />
              {fillingIn && (
                <FillInDialog
                  orderId={order.id}
                  onClose={() => setFillingIn(false)}
                  onSaved={(msg) => {
                    setFillingIn(false)
                    setMessage(msg)
                    void load()
                  }}
                />
              )}

              <section className="border-border bg-card flex flex-wrap items-center gap-4 rounded-2xl border px-4 py-3.5">
                <span className="bg-primary/10 text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
                  <Scale size={19} />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-foreground text-[15px] font-bold">Material Balance</h3>
                  <p className="text-muted-foreground text-sm">Where everything sent is now, and what happened to what came back. Each row adds up; the tick shows it does.</p>
                </div>
                <button type="button" className="btn-secondary" onClick={() => setTab('balance')}>
                  View balance <ArrowRight size={15} />
                </button>
              </section>
            </div>
          )}

          {tab === 'balance' && !floor && <MaterialBalance orderId={order.id} version={reads} />}

          {tab === 'dispatches' && !floor && (
          <Section icon={Truck} title="Dispatches">
            {(order.challans ?? []).length === 0 ? (
              <p className="text-muted-foreground text-sm">Nothing has gone out on it yet.{open && maySend ? ' Send out sends the goods on this order.' : ''}</p>
            ) : (
              <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Challan No</th>
                    <th>Date</th>
                    <th>From</th>
                    <th>What went</th>
                    <th>E-way bill</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(order.challans ?? []).map((c) => {
                    const st = CHALLAN_STATUS[c.status]
                    return (
                      <tr key={c.id}>
                        <td className="whitespace-nowrap font-mono text-xs font-semibold text-teal-400">
                          <Link href={`/print/job-work/${c.id}`} target="_blank" title="Print the challan">
                            {c.challanNumber}
                          </Link>
                          {c.purpose === 'REWORK' && (
                            <span className="badge-warning ml-1.5 font-sans font-normal" title="Pieces sent back from inspection for rework, at no new charge">
                              Rework
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap text-xs">{formatDate(c.challanDate)}</td>
                        <td className="whitespace-nowrap text-sm">{c.from}</td>
                        <td className="text-sm">{c.lines.map((l) => `${qty(l.qty)} ${l.unit} ${l.item}`.trim()).join(' · ')}</td>
                        <td className="whitespace-nowrap text-xs">{c.eWayBillNo ?? (c.eWayRequired ? <span className="badge-warning">Needed</span> : <span className="text-muted-foreground">Not needed</span>)}</td>
                        <td className="whitespace-nowrap">
                          <span className={st.cls}>{st.label}</span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              </div>
            )}
          </Section>
          )}

          {tab === 'receipts' && !floor && (
            <>
          <Section icon={PackageCheck} title="Receipts">
            {(order.receipts ?? []).length === 0 ? (
              <p className="text-muted-foreground text-sm">Nothing has come back on it yet.{open && maySend ? ' Receive back records what arrives.' : ''}</p>
            ) : (
              <div className="-mx-4 -mb-3.5 -mt-3 divide-y divide-border">
                {(order.receipts ?? []).map((r) => (
                  <Receipt
                    key={r.id}
                    receipt={r}
                    inUnit={inUnit}
                    mayInspect={maySend}
                    mayCancel={mayEdit}
                    onInspect={() => setInspecting(r.id)}
                    onCancel={(q) => setCancelling(q)}
                  />
                ))}
              </div>
            )}
          </Section>
              {/* What became of each receipt's process loss (Phase 7). */}
              <ScrapSection orderId={order.id} />
            </>
          )}

          {tab === 'history' && (
          <Section icon={HistoryIcon} title="History">
            {history.length === 0 ? (
              <p className="text-muted-foreground text-sm">Nothing recorded yet.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {history.map((h) => (
                  <li key={h.id} className="flex flex-wrap gap-x-2">
                    <span className="text-muted-foreground whitespace-nowrap text-xs">{formatDate(h.at, 'long')}</span>
                    <span>{h.what}</span>
                    {h.by && <span className="text-muted-foreground text-xs">· {h.by}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          )}

          {/* Settle (Phase 4): what the job worker pays for, charges not billed, and the bill. */}
          {tab === 'settle' && maySettle && (
            <Section icon={ReceiptIcon} title="Settle and bill">
              <SettleTab key={settleKey} orderId={order.id} onChanged={() => void load()} />
            </Section>
          )}
        </>
      )}

      {order && dialog === 'edit' && <JobWorkOrderDialog order={order} onClose={() => setDialog(null)} onSaved={saved} />}

      {order && dialog === 'amend' && <AmendOrderDialog order={order} onClose={() => setDialog(null)} onSaved={saved} />}
      {order && dialog === 'cancel' && <CancelOrderDialog order={order} onClose={() => setDialog(null)} onSaved={saved} />}
      {order && dialog === 'editRequest' && order.mo && <EditJobWorkOutRequestDialog moId={order.mo.id} orderId={order.id} onClose={() => setDialog(null)} onSaved={(msg) => saved(order, msg)} />}
      {order && dialog === 'send' && moRequest && order.mo && (
        <MoJobWorkOutDialog
          moId={order.mo.id}
          startTarget={order.moScope === 'COMPLETE' ? 'complete' : order.process ? `op:${order.process.id}` : null}
          request={{ orderNumber: order.orderNumber, jobWorker: { id: order.jobWorker.id, name: order.jobWorker.name } }}
          onClose={() => {
            setDialog(null)
            void load()
          }}
          onDone={(msg) => {
            setMessage(msg)
            void load()
          }}
        />
      )}
      {order && dialog === 'send' && !moRequest && (
        <SendJobWorkDialog
          orderId={order.id}
          onClose={() => setDialog(null)}
          onSaved={(msg) => {
            setDialog(null)
            setMessage(msg)
            void load()
          }}
        />
      )}
      {order && dialog === 'receive' && (
        <ReceiveJobWorkDialog
          jobWorker={{ id: order.jobWorker.id, name: order.jobWorker.name }}
          orderId={order.id}
          sentFrom={sentFrom}
          onClose={() => setDialog(null)}
          onSaved={(msg, stickers) => {
            setDialog(null)
            if (stickers) setInward(stickers)
            done(msg)
          }}
        />
      )}
      {order && inspecting && (
        <InspectDialog
          returnIds={[inspecting]}
          jobWorkerId={order.jobWorker.id}
          onClose={() => setInspecting(null)}
          onSaved={(msg) => {
            setInspecting(null)
            done(msg)
          }}
        />
      )}
      {cancelling && (
        <CancelInspectionDialog
          inspection={cancelling}
          onClose={() => setCancelling(null)}
          onSaved={(msg) => {
            setCancelling(null)
            done(msg)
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

/** One receipt on the order: what came back on each line, and its inspections. */
function Receipt({
  receipt: r,
  inUnit,
  mayInspect,
  mayCancel,
  onInspect,
  onCancel,
}: {
  receipt: OrderReceipt
  /** The unit of what went out (loss, unworked) on an order that makes something else; '' when the lines differ. */
  inUnit: string | null
  mayInspect: boolean
  mayCancel: boolean
  onInspect: () => void
  onCancel: (q: OrderInspection) => void
}) {
  const waiting = !r.cancelled && r.lines.some((l) => l.inspectionStatus === 'TO_INSPECT')
  // An inspection's figures are added up over its lines: shown with a unit only when they share one.
  const units = [...new Set(r.lines.map((l) => l.unit))]
  const unit = units.length === 1 ? units[0] : ''
  return (
    <div className={`px-4 py-3 ${r.cancelled ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
          <span className="font-mono font-semibold text-teal-400">{r.returnNumber}</span>
          {r.receiveNumber && (
            <Link href={`/print/job-work-receive/${r.receiveNumber}`} target="_blank" className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1" title="Print the receive: every receipt it made, on one sheet">
              in <span className="font-mono">{r.receiveNumber}</span> <Printer size={11} />
            </Link>
          )}
          <span className="text-muted-foreground">{formatDate(r.returnDate)}</span>
          <span className="text-foreground">their challan {r.theirChallanNo ?? 'none'}</span>
          <span className="text-muted-foreground">· on {r.challanNumber}</span>
          {r.cancelled && <span className="badge-neutral">Cancelled</span>}
        </div>
        {waiting && mayInspect && (
          <button type="button" className="btn-primary h-7 px-2.5 text-xs" onClick={onInspect}>
            <ClipboardCheck size={13} /> Inspect
          </button>
        )}
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th>Came back</th>
              <th style={{ textAlign: 'right' }}>Received</th>
              <th style={{ textAlign: 'right' }}>Their challan said</th>
              <th style={{ textAlign: 'right' }}>Process loss</th>
              <th style={{ textAlign: 'right' }}>Damaged, not returned</th>
              <th style={{ textAlign: 'right' }}>Unworked</th>
              <th>Inspection</th>
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l, i) => {
              const lossUnit = inUnit ?? l.unit
              const st = INSPECTION[l.inspectionStatus]
              const differs = l.theirQty != null && Math.abs(l.theirQty - l.received) > 0.0005
              return (
                <tr key={i}>
                  <td className="text-sm">{l.item}</td>
                  <td className="whitespace-nowrap text-right text-sm tabular-nums">
                    {qty(l.received)} <span className="text-muted-foreground text-xs">{l.unit}</span>
                  </td>
                  <td className={`whitespace-nowrap text-right text-sm tabular-nums ${differs ? 'font-semibold text-amber-500' : ''}`}>
                    {l.theirQty == null ? <span className="text-muted-foreground">—</span> : qty(l.theirQty)}
                  </td>
                  <td className="whitespace-nowrap text-right text-sm tabular-nums">
                    {l.processLoss ? (
                      <>
                        {qty(l.processLoss)} <span className="text-muted-foreground text-xs">{lossUnit}</span>
                        {l.excessLoss > 0 && (
                          <span className="block text-[11px] font-semibold text-amber-500" title="Above the order's allowed loss: for the job worker's bill">
                            {qty(l.excessLoss)} excess{l.excessLossValue > 0 ? ` · ₹${l.excessLossValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-right text-sm tabular-nums">
                    {l.damagedNotReturned ? (
                      <>
                        {qty(l.damagedNotReturned)} <span className="text-muted-foreground text-xs">{l.unit}</span>
                        {l.damagedReason && (
                          <span className="text-muted-foreground block text-[11px]" title={l.damagedPaidBy ? PAID_BY[l.damagedPaidBy] : undefined}>
                            {l.damagedReason}
                            {l.damagedPaidBy ? ` · ${PAID_BY[l.damagedPaidBy].toLowerCase()}` : ''}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-right text-sm tabular-nums">
                    {l.unworked ? (
                      <>
                        {qty(l.unworked)} <span className="text-muted-foreground text-xs">{lossUnit}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap">
                    <span className={st.cls}>{st.label}</span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {r.inspections.length > 0 && (
        <ul className="mt-2 space-y-1">
          {r.inspections.map((q) => (
            <li key={q.id} className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs ${q.cancelled ? 'opacity-60' : ''}`}>
              <ClipboardCheck size={13} className="text-muted-foreground" />
              <span className="font-mono font-semibold text-foreground">{q.inspectionNumber}</span>
              <span className="text-muted-foreground">{formatDate(q.inspectionDate)}</span>
              <span className="tabular-nums text-foreground">{outcomes(q)}</span>
              {q.cancelled ? (
                <span className="badge-neutral">Cancelled</span>
              ) : (
                mayCancel &&
                !r.cancelled && (
                  <button type="button" className="btn-ghost h-6 px-1.5 text-[11px] text-red-400" onClick={() => onCancel(q)} aria-label={`Cancel ${q.inspectionNumber}`}>
                    <Ban size={12} /> Cancel
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** One fact in the Order Details card's columns. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 px-5 py-3.5">
      <span className="text-muted-foreground block text-xs">{label}</span>
      <div className="text-foreground mt-0.5 text-sm font-medium">{children}</div>
    </div>
  )
}

/** Created, released, a note: with its icon, under the facts. */
function Stamp({ icon: Icon, label, children, wide = false }: { icon: React.ElementType; label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`flex min-w-0 items-start gap-2.5 ${wide ? 'flex-1 basis-80' : ''}`}>
      <Icon size={17} className="text-muted-foreground mt-0.5 shrink-0" />
      <div className="min-w-0">
        <span className="text-muted-foreground block text-xs">{label}</span>
        <div className="text-foreground">{children}</div>
      </div>
    </div>
  )
}

/** A summary figure: one per unit, never different units added together. */
function Figure({ icon: Icon, label, values, tone }: { icon: React.ElementType; label: string; values: Array<{ n: number; u: string }>; tone?: 'primary' }) {
  return (
    <div className="border-border bg-card flex items-center gap-3.5 rounded-2xl border px-4 py-3.5" data-jwo-figure={label}>
      <span className="bg-primary/10 text-primary flex h-11 w-11 shrink-0 items-center justify-center rounded-xl">
        <Icon size={20} />
      </span>
      <div className="min-w-0">
        <span className="text-muted-foreground block text-sm">{label}</span>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          {values.length === 0 ? (
            <span className="text-muted-foreground text-2xl font-bold">—</span>
          ) : (
            values.map((v) => (
              <span key={v.u} className="whitespace-nowrap">
                <span className={`text-2xl font-bold tabular-nums ${tone === 'primary' ? 'text-primary' : 'text-foreground'}`}>{qty(v.n)}</span>
                {v.u && <span className="text-muted-foreground ml-1 text-sm">{v.u}</span>}
              </span>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
