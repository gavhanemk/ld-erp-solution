'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { AlertTriangle, Ban, CheckCircle2, FileMinus, Hourglass, Info, Loader2, Receipt, RefreshCw, Scale, Search, Trash2, X, type LucideIcon } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { formatDate, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { inr, qtyFmt } from '@/components/dashboard/DashKit'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { Pagination } from '@/components/tables/Pagination'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { FilterMenu, type FilterChoice } from '@/components/masters/FilterMenu'
import { JobWorkBillDialog } from './JobWorkBillDialog'

/*
 * Settle & bills (docs/15 §15, Phase 4), one list at a time (owner, 15 Dec 2026:
 * the lists one below another read as one table):
 *   - The job worker pays for: goods damaged, rejected, lost or wasted beyond the
 *     order's allowance, at the value frozen on the receipt — raised as a debit
 *     note (one job worker, one kind) or dismissed with a reason.
 *   - Received, not billed: what the job workers earned at the order's rate and
 *     have not billed — their bill is booked from these; waive what will not be.
 *   - Bills to approve: bills above the order's rate, for someone else to approve.
 *   - Settled (one order's page): what was raised or dismissed.
 * Each has its own heading, purpose, filters and table. Nothing here works out a
 * figure: every amount is the server's.
 */

export interface Proposal {
  id: string
  kind: 'DAMAGED' | 'REJECTED' | 'LOST' | 'EXCESS_LOSS'
  status: 'OPEN' | 'RAISED' | 'DISMISSED'
  qty: number
  /** The quantity's unit (pcs, mtr), when known. */
  unit: string | null
  /** Extra wastage, explained: wasted at the job worker, how much of it the order allowed, and its loss %. */
  loss: { wasted: number; allowed: number; pct: number } | null
  valuePerUnit: number
  amount: number
  orderId: string
  orderNumber: string
  process: string | null
  jobWorker: { id: string; name: string }
  reason: string | null
  item: string | null
  receipt: string | null
  challan: string | null
  store: string | null
  note: { id: string; noteNumber: string; status: string } | null
  dismissReason: string | null
  decidedBy: string | null
  decidedAt: string | null
}
export interface Charge {
  id: string
  source: 'INSPECTION' | 'RECEIPT' | 'LUMP_SUM'
  chargeDate: string
  orderId: string
  orderNumber: string
  process: string | null
  jobWorker: { id: string; name: string }
  item: { code: string; name: string; uom: { symbol: string } | null } | null
  receipt: string | null
  inspection: string | null
  pieces: number
  qty: number
  basis: string
  rate: number | null
  amount: number | null
  valueAdded: number
  store: string | null
  grade: string | null
  waived: boolean
  waiveReason: string | null
  billedQty: number
  unbilledQty: number
  unbilledAmount: number | null
  bills: Array<{ id: string; billNumber: string; supplierInvoiceNo: string | null; qty: number; rate: number; amount: number; reason: string | null }>
}
interface BillRequest {
  id: string
  supplierInvoiceNo: string
  invoiceDate: string
  total: number
  requestedAt: string
  jobWorker: { id: string; name: string }
  requestedBy: { id: string; name: string }
}

/** What each kind is called, in plain words, and what it means (the legend on the list). */
export const KIND_WORDS: Record<Proposal['kind'], string> = {
  DAMAGED: 'Damaged',
  REJECTED: 'Rejected',
  LOST: 'Lost',
  EXCESS_LOSS: 'Extra wastage',
}
const KIND_MEANS: Record<Proposal['kind'], string> = {
  DAMAGED: 'spoiled at the job worker, and the loss reason says they pay',
  REJECTED: 'failed our inspection, and the loss reason says they pay',
  LOST: 'never came back; written off when the order was closed by hand',
  EXCESS_LOSS: "wasted more than the order allows (its loss %); only the part above the allowance is charged",
}
const KIND_CLASS: Record<Proposal['kind'], string> = {
  DAMAGED: 'badge-danger',
  REJECTED: 'badge-warning',
  LOST: 'badge-danger',
  EXCESS_LOSS: 'badge-info',
}
export const BASIS_UNIT: Record<string, string> = { PER_PIECE: 'pcs', PER_DOZEN: 'dozen', PER_METRE: 'm', PER_KG: 'kg', PER_1000_STITCHES: 'thousand stitches', LUMP_SUM: 'lump sum' }
const BASIS_EACH: Record<string, string> = { PER_PIECE: 'a piece', PER_DOZEN: 'a dozen', PER_METRE: 'a metre', PER_KG: 'a kg', PER_1000_STITCHES: 'per 1,000 stitches', LUMP_SUM: 'lump sum' }

type View = 'pays' | 'bill' | 'approve' | 'settled'
const PAGE = 50

/** Money to the paisa, for what is charged or billed (the tab figures round; these do not). */
const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const dash = <span className="text-muted-foreground">—</span>
/** Every word typed found in one of the row's fields. */
const found = (typed: string, ...fields: Array<string | null | undefined>) => !typed || fields.some((f) => !!f && f.toLowerCase().includes(typed))
const choicesOf = (pairs: Array<[string, string]>): FilterChoice[] =>
  [...new Map(pairs).entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))

/** A window asking for a one-line reason (dismiss, waive, turn down). */
function ReasonWindow({ title, subtitle, action, onClose, onSave }: { title: string; subtitle: string; action: string; onClose: () => void; onSave: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (reason.trim().length < 5) {
      setError('Still needed: why — one line is enough.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(reason.trim())
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save it.'))
      setSaving(false)
    }
  }
  return (
    <FormFrame
      icon={Ban}
      title={title}
      subtitle={subtitle}
      width="max-w-lg"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} {action}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <label className="block">
        <span className="form-label">Why *</span>
        <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="One line is enough" />
      </label>
    </FormFrame>
  )
}

/** The heading of one list: what it is, what to do on it, and its buttons. */
function ListHead({ icon: Icon, title, purpose, todo, children }: { icon: LucideIcon; title: string; purpose: ReactNode; todo?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
      <div className="min-w-0 max-w-3xl">
        <h3 className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
          <Icon size={16} className="text-primary" /> {title}
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{purpose}</p>
        {todo && (
          <p className="mt-1 text-xs text-foreground">
            <span className="font-medium">What to do: </span>
            {todo}
          </p>
        )}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

/** The search box and the dropdown filters of one list. */
function ListFilters({ search, onSearch, placeholder, children, shown, total, noun, onClear }: { search: string; onSearch: (v: string) => void; placeholder: string; children: ReactNode; shown: number; total: number; noun: string; onClear: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
      <div className="flex h-9 min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
        <Search size={14} className="text-muted-foreground" />
        <input className="flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground" placeholder={placeholder} value={search} onChange={(e) => onSearch(e.target.value)} aria-label={placeholder} />
        {search && (
          <button type="button" onClick={() => onSearch('')} aria-label="Clear search" className="text-muted-foreground">
            <X size={14} />
          </button>
        )}
      </div>
      {children}
      <span className="ml-auto text-xs text-muted-foreground">
        {shown === total ? `${total} ${noun}` : `${shown} of ${total} ${noun}`}
        {shown !== total && (
          <button type="button" onClick={onClear} className="ml-2 text-teal-500 hover:underline">
            Clear filters
          </button>
        )}
      </span>
    </div>
  )
}

export function SettleTab({ orderId, jobWorkerId, onChanged }: { orderId?: string; jobWorkerId?: string | null; onChanged?: () => void }) {
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [charges, setCharges] = useState<Charge[]>([])
  const [requests, setRequests] = useState<BillRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [asking, setAsking] = useState<{ kind: 'dismiss' | 'waive' | 'reject'; id: string; label: string } | null>(null)
  const [billing, setBilling] = useState<{ jobWorkerId: string | null } | null>(null)
  const [view, setView] = useState<View>('pays')
  // Each list keeps its own search and filters.
  const [paysQ, setPaysQ] = useState('')
  const [paysWorker, setPaysWorker] = useState<string[]>([])
  const [paysKind, setPaysKind] = useState<string[]>([])
  const [paysPage, setPaysPage] = useState(1)
  const [billQ, setBillQ] = useState('')
  const [billWorker, setBillWorker] = useState<string[]>([])
  const [billProcess, setBillProcess] = useState<string[]>([])
  const [billRate, setBillRate] = useState<string[]>([])
  const [billPage, setBillPage] = useState(1)
  const mayRaise = can('purchase', 'create')
  const mayApprove = can('purchase', 'approve')
  const mayDecideStock = can('inventory', 'approve')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const url = orderId ? `/inventory/job-work/orders/${orderId}/settle` : `/inventory/job-work/orders/settle?open=1${jobWorkerId ? `&jobWorkerId=${jobWorkerId}` : ''}`
      const [settle, waiting] = await Promise.all([
        api.get<{ data: { proposals: Proposal[]; charges: Charge[] } }>(url, { fresh: true }),
        orderId ? Promise.resolve({ data: [] as BillRequest[] }) : api.get<{ data: BillRequest[] }>('/inventory/job-work/orders/bills/requests', { fresh: true }).catch(() => ({ data: [] as BillRequest[] })),
      ])
      setProposals(settle.data.proposals)
      setCharges(settle.data.charges)
      setRequests(waiting.data.filter((r) => !jobWorkerId || r.jobWorker.id === jobWorkerId))
      setPicked([])
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load Settle & bills.'))
    } finally {
      setLoading(false)
    }
  }, [orderId, jobWorkerId])
  useEffect(() => {
    void load()
  }, [load])

  const open = useMemo(() => proposals.filter((p) => p.status === 'OPEN'), [proposals])
  const decided = useMemo(() => proposals.filter((p) => p.status !== 'OPEN'), [proposals])
  const unbilled = useMemo(() => charges.filter((c) => !c.waived && c.unbilledQty > 0), [charges])
  const fig = useMemo(
    () => ({
      toCharge: open.reduce((t, p) => t + p.amount, 0),
      notBilled: unbilled.reduce((t, c) => t + (c.unbilledAmount ?? 0), 0),
      rateMissing: unbilled.filter((c) => c.rate == null).length,
    }),
    [open, unbilled],
  )

  /* ── The job worker pays for: filtered, a page at a time ── */
  const paysTyped = paysQ.trim().toLowerCase()
  const paysShown = open.filter(
    (p) =>
      (!paysWorker.length || paysWorker.includes(p.jobWorker.id)) &&
      (!paysKind.length || paysKind.includes(p.kind)) &&
      found(paysTyped, p.orderNumber, p.receipt, p.challan, p.jobWorker.name, p.item, p.reason, p.process, p.store, KIND_WORDS[p.kind]),
  )
  const paysPages = Math.max(1, Math.ceil(paysShown.length / PAGE))
  const paysAt = Math.min(paysPage, paysPages)
  const paysRows = paysShown.slice((paysAt - 1) * PAGE, paysAt * PAGE)

  // One debit note is for one job worker and one kind: once a row is ticked, only its like can be.
  const pickedRows = open.filter((p) => picked.includes(p.id))
  const anchor = pickedRows[0] ?? null
  const fits = (p: Proposal) => !anchor || (anchor.jobWorker.id === p.jobWorker.id && anchor.kind === p.kind)
  const pickable = paysShown.filter(fits)
  const allPickable = pickable.length > 0 && pickable.every((p) => picked.includes(p.id))
  const oneKindShown = new Set(paysShown.map((p) => `${p.jobWorker.id}|${p.kind}`)).size === 1
  const pickedAmount = pickedRows.reduce((t, p) => t + p.amount, 0)
  const toggleAll = () => {
    if (allPickable) setPicked((x) => x.filter((id) => !pickable.some((p) => p.id === id)))
    else if (anchor || oneKindShown) setPicked((x) => [...new Set([...x, ...pickable.map((p) => p.id)])])
  }

  /* ── Received, not billed ── */
  const billTyped = billQ.trim().toLowerCase()
  const billShown = unbilled.filter(
    (c) =>
      (!billWorker.length || billWorker.includes(c.jobWorker.id)) &&
      (!billProcess.length || (!!c.process && billProcess.includes(c.process))) &&
      (!billRate.length || billRate.includes(c.rate == null ? 'missing' : 'set')) &&
      found(billTyped, c.orderNumber, c.receipt, c.inspection, c.jobWorker.name, c.item?.name, c.item?.code, c.process, c.store),
  )
  const billPages = Math.max(1, Math.ceil(billShown.length / PAGE))
  const billAt = Math.min(billPage, billPages)
  const billRows = billShown.slice((billAt - 1) * PAGE, billAt * PAGE)
  const billShownAmount = billShown.reduce((t, c) => t + (c.unbilledAmount ?? 0), 0)
  const billWorkers = new Set(billShown.map((c) => c.jobWorker.id))

  const run = async (key: string, fn: () => Promise<{ message?: string }>) => {
    setBusy(key)
    setError(null)
    setMessage(null)
    try {
      const res = await fn()
      setMessage(res.message ?? 'Done.')
      await load()
      onChanged?.()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not do that.'))
    } finally {
      setBusy(null)
    }
  }
  const raise = () => {
    if (!picked.length) {
      setError('Tick what goes on the debit note first: rows of one job worker and one kind.')
      return
    }
    void run('raise', () => api.post('/inventory/job-work/orders/settle/raise', { proposalIds: picked, requestId: newRequestId() }))
  }

  const payActions = (p: Proposal): RowAction[] => [
    ...(p.kind === 'REJECTED' && mayDecideStock
      ? [
          {
            key: 'bgrade',
            label: 'Keep as B-grade (nothing charged)',
            icon: <Scale size={14} />,
            onClick: () => void run(`b-${p.id}`, () => api.post(`/inventory/job-work/orders/settle/${p.id}/b-grade`, {})),
          },
        ]
      : []),
    ...(p.kind === 'REJECTED'
      ? [
          {
            key: 'scrap',
            label: 'Move to the scrap store',
            icon: <Trash2 size={14} />,
            onClick: () => void run(`s-${p.id}`, () => api.post(`/inventory/job-work/orders/settle/${p.id}/scrap`, {})),
          },
        ]
      : []),
    ...(mayApprove
      ? [
          {
            key: 'dismiss',
            label: 'Dismiss (do not charge)',
            icon: <Ban size={14} />,
            danger: true,
            onClick: () => setAsking({ kind: 'dismiss', id: p.id, label: `${KIND_WORDS[p.kind].toLowerCase()} ${qtyFmt(p.qty)}${p.unit ? ` ${p.unit}` : ''} on ${p.orderNumber}` }),
          },
        ]
      : []),
    { key: 'order', label: `Open ${p.orderNumber}`, icon: <FileMinus size={14} />, href: `/inventory/job-work/orders/${p.orderId}` },
  ]

  const billActions = (c: Charge): RowAction[] => [
    ...(mayRaise ? [{ key: 'book', label: `Book ${c.jobWorker.name}'s bill`, icon: <Receipt size={14} />, onClick: () => setBilling({ jobWorkerId: c.jobWorker.id }) }] : []),
    ...(mayApprove
      ? [
          {
            key: 'waive',
            label: 'Waive (will not be billed)',
            icon: <Ban size={14} />,
            danger: true,
            onClick: () => setAsking({ kind: 'waive', id: c.id, label: `${qtyFmt(c.unbilledQty)} ${BASIS_UNIT[c.basis]} on ${c.orderNumber}` }),
          },
        ]
      : []),
    { key: 'order', label: `Open ${c.orderNumber}`, icon: <FileMinus size={14} />, href: `/inventory/job-work/orders/${c.orderId}` },
  ]

  const tabs: Array<{ key: View; label: string; icon: LucideIcon; count: number; amount?: number }> = [
    { key: 'pays', label: 'The job worker pays for', icon: FileMinus, count: open.length, amount: fig.toCharge },
    { key: 'bill', label: 'Received, not billed', icon: Receipt, count: unbilled.length, amount: fig.notBilled },
    ...(orderId ? [] : [{ key: 'approve' as const, label: 'Bills to approve', icon: Hourglass, count: requests.length }]),
    ...(orderId ? [{ key: 'settled' as const, label: 'Settled', icon: CheckCircle2, count: decided.length }] : []),
  ]

  return (
    <div className="space-y-3">
      {/* One list at a time. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-lg border border-border bg-secondary p-1" role="tablist" aria-label="Settle & bills">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={view === t.key}
              onClick={() => setView(t.key)}
              className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors ${view === t.key ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <t.icon size={15} /> {t.label}
              <span className={`rounded-full px-1.5 text-[11px] tabular-nums ${view === t.key ? 'bg-primary/10 text-primary' : 'bg-card text-muted-foreground'}`}>
                {t.count}
                {t.amount != null && t.count > 0 ? ` · ${inr(t.amount)}` : ''}
              </span>
            </button>
          ))}
        </div>
        <button className="btn-ghost ml-auto" onClick={() => void load()} disabled={loading} title="Refresh">
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-red-500" />
          <p className="flex-1 text-sm">{error}</p>
          <button type="button" onClick={() => setError(null)} className="text-muted-foreground" aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}
      {message && (
        <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-500" />
          <p className="flex-1 text-sm">{message}</p>
          <button type="button" onClick={() => setMessage(null)} className="text-muted-foreground" aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}

      {/* ── The job worker pays for ── */}
      {view === 'pays' && (
        <div className="glass-card overflow-hidden p-0">
          <ListHead
            icon={FileMinus}
            title="The job worker pays for"
            purpose="Goods the job worker spoiled, lost or wasted beyond what the order allows. Their value, as recorded when the goods came back, is recovered from the job worker with a debit note."
            todo={
              <>
                tick the rows to charge (one job worker and one type at a time), then press <span className="font-medium">Raise debit note</span>. Use the row menu to dismiss what you will not
                charge, or to keep rejected goods as B-grade or move them to scrap.
              </>
            }
          >
            {mayRaise && (
              <button className="btn-primary" onClick={raise} disabled={busy === 'raise'} title={picked.length ? undefined : 'Tick what to charge first'}>
                {busy === 'raise' ? <Loader2 size={15} className="animate-spin" /> : <FileMinus size={15} />} Raise debit note
              </button>
            )}
          </ListHead>

          {/* What each type means, and why it is on this list. */}
          <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 border-b border-border bg-secondary/40 px-4 py-2.5 text-xs sm:grid-cols-2">
            {(Object.keys(KIND_WORDS) as Proposal['kind'][]).map((k) => (
              <div key={k} className="flex items-baseline gap-2">
                <span className={`${KIND_CLASS[k]} shrink-0`}>{KIND_WORDS[k]}</span>
                <span className="text-muted-foreground">{KIND_MEANS[k]}</span>
              </div>
            ))}
          </div>

          <ListFilters
            search={paysQ}
            onSearch={(v) => {
              setPaysQ(v)
              setPaysPage(1)
            }}
            placeholder="Search order, receipt, job worker, item..."
            shown={paysShown.length}
            total={open.length}
            noun={open.length === 1 ? 'item' : 'items'}
            onClear={() => {
              setPaysQ('')
              setPaysWorker([])
              setPaysKind([])
              setPaysPage(1)
            }}
          >
            <FilterMenu
              label="Job worker"
              choices={choicesOf(open.map((p) => [p.jobWorker.id, p.jobWorker.name]))}
              selected={paysWorker}
              onChange={(v) => {
                setPaysWorker(v)
                setPaysPage(1)
              }}
            />
            <FilterMenu
              label="Type"
              choices={(Object.keys(KIND_WORDS) as Proposal['kind'][]).filter((k) => open.some((p) => p.kind === k)).map((k) => ({ value: k, label: KIND_WORDS[k] }))}
              selected={paysKind}
              onChange={(v) => {
                setPaysKind(v)
                setPaysPage(1)
              }}
            />
          </ListFilters>

          {picked.length > 0 && anchor && (
            <div className="flex flex-wrap items-center gap-2 border-b border-primary/20 bg-primary/5 px-4 py-2 text-sm">
              <CheckCircle2 size={15} className="text-primary" />
              <span>
                <span className="font-semibold tabular-nums">{picked.length}</span> ticked for one debit note to <span className="font-medium">{anchor.jobWorker.name}</span> ·{' '}
                {KIND_WORDS[anchor.kind]} · <span className="font-semibold tabular-nums">{rupees(pickedAmount)}</span>
              </span>
              <button type="button" className="text-xs text-teal-500 hover:underline" onClick={() => setPicked([])}>
                Untick all
              </button>
            </div>
          )}

          {paysShown.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              {loading ? 'Loading…' : open.length ? 'Nothing matches that.' : 'Nothing to charge: the job workers owe nothing on these orders.'}
            </p>
          ) : (
            <ScrollableTable>
              <table className="data-table table-compact min-w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th style={{ width: 36 }}>
                      <input
                        type="checkbox"
                        checked={allPickable}
                        disabled={!anchor && !oneKindShown}
                        onChange={toggleAll}
                        aria-label="Tick every row shown"
                        title={!anchor && !oneKindShown ? 'Filter to one job worker and one type, or tick one row first, to tick them all' : 'Tick every row shown of this job worker and type'}
                      />
                    </th>
                    <th className="whitespace-nowrap">Type</th>
                    <th className="whitespace-nowrap">Job Worker</th>
                    <th className="whitespace-nowrap">Order No</th>
                    <th className="whitespace-nowrap">Receipt No</th>
                    <th className="whitespace-nowrap">Item</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Quantity
                    </th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Value Each
                    </th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Amount
                    </th>
                    <th className="whitespace-nowrap">Why</th>
                    <th className="whitespace-nowrap" title="Where the goods are now: a store of ours, or still with the job worker">Now At</th>
                    <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {paysRows.map((p) => {
                    const ok = fits(p)
                    const on = picked.includes(p.id)
                    return (
                      <tr key={p.id} className={on ? 'bg-primary/5' : !ok ? 'opacity-50' : undefined}>
                        <td>
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={!ok}
                            onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.id] : x.filter((y) => y !== p.id)))}
                            aria-label={`Charge ${KIND_WORDS[p.kind].toLowerCase()} on ${p.orderNumber}`}
                            title={ok ? undefined : 'One debit note is for one job worker and one type: untick the others first'}
                          />
                        </td>
                        <td className="whitespace-nowrap">
                          <span className={KIND_CLASS[p.kind]} title={KIND_MEANS[p.kind]}>
                            {KIND_WORDS[p.kind]}
                          </span>
                        </td>
                        <td className="whitespace-nowrap text-sm">{p.jobWorker.name}</td>
                        <td className="whitespace-nowrap">
                          <Link href={`/inventory/job-work/orders/${p.orderId}`} className="font-mono text-xs font-semibold text-foreground hover:underline" title={p.process ?? undefined}>
                            {p.orderNumber}
                          </Link>
                        </td>
                        <td className="whitespace-nowrap font-mono text-xs" title={p.challan ? `Came back on challan ${p.challan}` : undefined}>
                          {p.receipt ?? dash}
                        </td>
                        <td className="max-w-[200px] truncate text-sm" title={p.item ?? undefined}>
                          {p.item ?? '—'}
                        </td>
                        <td className="whitespace-nowrap text-right tabular-nums">
                          {qtyFmt(p.qty)} <span className="text-xs text-muted-foreground">{p.unit ?? ''}</span>
                        </td>
                        <td className="whitespace-nowrap text-right tabular-nums">₹{p.valuePerUnit.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                        <td className="whitespace-nowrap text-right font-semibold tabular-nums">{rupees(p.amount)}</td>
                        <td className="min-w-[170px] max-w-[230px] text-xs">
                          {p.kind === 'EXCESS_LOSS' && p.loss ? (
                            <span title={`The order allows ${qtyFmt(p.loss.pct)}% wastage. ${qtyFmt(p.loss.wasted)} was wasted, so ${qtyFmt(p.qty)} is over the limit and charged.`}>
                              Wasted {qtyFmt(p.loss.wasted)} {p.unit ?? ''}, allowed {qtyFmt(p.loss.allowed)} ({qtyFmt(p.loss.pct)}%)
                            </span>
                          ) : (
                            (p.reason ?? dash)
                          )}
                        </td>
                        <td className="whitespace-nowrap text-xs">{p.store ?? <span className="text-muted-foreground">Job worker</span>}</td>
                        <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                          {busy && busy.endsWith(p.id) ? <Loader2 size={14} className="inline animate-spin text-muted-foreground" /> : <ActionMenu label={`Actions for ${p.orderNumber}`} items={payActions(p)} />}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-secondary/60 font-medium">
                    <td colSpan={8} className="text-right text-xs text-muted-foreground">
                      Total of the {paysShown.length} {paysShown.length === 1 ? 'item' : 'items'} shown
                    </td>
                    <td className="whitespace-nowrap text-right font-semibold tabular-nums">{rupees(paysShown.reduce((t, p) => t + p.amount, 0))}</td>
                    <td colSpan={3} />
                  </tr>
                </tfoot>
              </table>
            </ScrollableTable>
          )}
          {paysPages > 1 && (
            <div className="border-t border-border px-4 py-2">
              <Pagination page={paysAt} pages={paysPages} onPageChange={setPaysPage} />
            </div>
          )}
        </div>
      )}

      {/* ── Received, not billed ── */}
      {view === 'bill' && (
        <div className="glass-card overflow-hidden p-0">
          <ListHead
            icon={Receipt}
            title="Received, not billed"
            purpose="What the job workers have earned for work we received and accepted, at the order's rate, that is not on a bill yet. It is what their bills should come to."
            todo={
              <>
                when a job worker&apos;s bill arrives, press <span className="font-medium">Book job worker&apos;s bill</span> (or use the row menu) and pick these rows. Waive what they will not
                bill. Rows with <span className="badge-warning">No rate yet</span> wait until the rate is set on the order.
              </>
            }
          >
            {mayRaise && (
              <button className="btn-primary" onClick={() => setBilling({ jobWorkerId: jobWorkerId ?? (billWorkers.size === 1 ? [...billWorkers][0] : null) })}>
                <Receipt size={15} /> Book job worker&apos;s bill
              </button>
            )}
          </ListHead>

          <ListFilters
            search={billQ}
            onSearch={(v) => {
              setBillQ(v)
              setBillPage(1)
            }}
            placeholder="Search order, receipt, inspection, job worker, item..."
            shown={billShown.length}
            total={unbilled.length}
            noun={unbilled.length === 1 ? 'row' : 'rows'}
            onClear={() => {
              setBillQ('')
              setBillWorker([])
              setBillProcess([])
              setBillRate([])
              setBillPage(1)
            }}
          >
            <FilterMenu
              label="Job worker"
              choices={choicesOf(unbilled.map((c) => [c.jobWorker.id, c.jobWorker.name]))}
              selected={billWorker}
              onChange={(v) => {
                setBillWorker(v)
                setBillPage(1)
              }}
            />
            <FilterMenu
              label="Process"
              choices={choicesOf(unbilled.filter((c) => c.process).map((c) => [c.process!, c.process!]))}
              selected={billProcess}
              onChange={(v) => {
                setBillProcess(v)
                setBillPage(1)
              }}
            />
            <FilterMenu
              label="Rate"
              choices={[
                { value: 'set', label: 'Rate set' },
                { value: 'missing', label: 'No rate yet' },
              ]}
              selected={billRate}
              onChange={(v) => {
                setBillRate(v)
                setBillPage(1)
              }}
            />
          </ListFilters>

          {fig.rateMissing > 0 && (
            <div className="flex items-start gap-2 border-b border-border bg-amber-500/5 px-4 py-2 text-xs">
              <Info size={14} className="mt-0.5 shrink-0 text-amber-600" />
              <span>
                <span className="font-semibold tabular-nums">{fig.rateMissing}</span> {fig.rateMissing === 1 ? 'row has' : 'rows have'} no rate yet, so no amount. Set the rate on the order (open it →
                Amend); billing them waits until then.
              </span>
            </div>
          )}

          {billShown.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : unbilled.length ? 'Nothing matches that.' : 'Nothing to bill: every charge is billed or waived.'}</p>
          ) : (
            <ScrollableTable>
              <table className="data-table table-compact min-w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th className="whitespace-nowrap">Date</th>
                    <th className="whitespace-nowrap">Job Worker</th>
                    <th className="whitespace-nowrap">Order No</th>
                    <th className="whitespace-nowrap">Receipt No</th>
                    <th className="whitespace-nowrap">Inspection No</th>
                    <th className="whitespace-nowrap">Item</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Pieces
                    </th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      To Bill
                    </th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Rate
                    </th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Amount
                    </th>
                    <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {billRows.map((c) => (
                    <tr key={c.id}>
                      <td className="whitespace-nowrap text-xs">{formatDate(c.chargeDate)}</td>
                      <td className="whitespace-nowrap text-sm">{c.jobWorker.name}</td>
                      <td className="whitespace-nowrap">
                        <Link href={`/inventory/job-work/orders/${c.orderId}`} className="font-mono text-xs font-semibold text-foreground hover:underline" title={c.process ?? undefined}>
                          {c.orderNumber}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap font-mono text-xs">{c.receipt ?? (c.source === 'LUMP_SUM' ? <span className="font-sans text-muted-foreground">Lump sum</span> : dash)}</td>
                      <td className="whitespace-nowrap font-mono text-xs">{c.inspection ?? <span className="font-sans text-muted-foreground" title="Charged on receipt: this order is not inspected">—</span>}</td>
                      <td className="max-w-[200px] truncate text-sm" title={c.item ? `${c.item.code} · ${c.item.name}` : undefined}>
                        {c.item?.name ?? '—'}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">{qtyFmt(c.pieces)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        {qtyFmt(c.unbilledQty)} <span className="text-xs text-muted-foreground">{BASIS_UNIT[c.basis]}</span>
                        {c.billedQty > 0 && <div className="text-[11px] text-muted-foreground">{qtyFmt(c.billedQty)} billed already</div>}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        {c.rate == null ? (
                          <span className="badge-warning">No rate yet</span>
                        ) : (
                          <>
                            ₹{c.rate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <span className="text-xs text-muted-foreground">{BASIS_EACH[c.basis]}</span>
                          </>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        <div className="font-semibold">{c.unbilledAmount == null ? dash : rupees(c.unbilledAmount)}</div>
                        {/* How much of the charge went into the value of the goods in stock; the rest is an expense. */}
                        <div className="text-[11px] text-muted-foreground" title={c.valueAdded > 0 ? `Added to the value of the goods in ${c.store ?? 'stock'}` : 'The goods are no longer in stock, so the charge is an expense only'}>
                          {c.valueAdded > 0 ? `${rupees(c.valueAdded)} in stock value` : 'expense only'}
                        </div>
                      </td>
                      <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                        <ActionMenu label={`Actions for ${c.orderNumber}`} items={billActions(c)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-secondary/60 font-medium">
                    <td colSpan={9} className="text-right text-xs text-muted-foreground">
                      Total of the {billShown.length} {billShown.length === 1 ? 'row' : 'rows'} shown{fig.rateMissing ? ' (rows with no rate yet count nothing)' : ''}
                    </td>
                    <td className="whitespace-nowrap text-right font-semibold tabular-nums">{rupees(billShownAmount)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </ScrollableTable>
          )}
          {billPages > 1 && (
            <div className="border-t border-border px-4 py-2">
              <Pagination page={billAt} pages={billPages} onPageChange={setBillPage} />
            </div>
          )}
        </div>
      )}

      {/* ── Bills above the order's rate, waiting ── */}
      {view === 'approve' && (
        <div className="glass-card overflow-hidden p-0">
          <ListHead
            icon={Hourglass}
            title="Bills to approve"
            purpose="Job workers' bills keyed at a rate above the order's rate. They are not booked until someone who approves purchases (not the person who keyed the bill) approves them."
            todo={
              <>
                check the rate against what was agreed, then <span className="font-medium">Approve</span> (the bill is booked) or <span className="font-medium">Turn down</span> with a reason.
              </>
            }
          />
          {requests.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : 'No bill waits for approval.'}</p>
          ) : (
            <ScrollableTable>
              <table className="data-table table-compact min-w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th className="whitespace-nowrap">Job Worker</th>
                    <th className="whitespace-nowrap">Their Bill No</th>
                    <th className="whitespace-nowrap">Bill Date</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Amount
                    </th>
                    <th className="whitespace-nowrap">Keyed By</th>
                    <th className="whitespace-nowrap">Keyed On</th>
                    <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="whitespace-nowrap text-sm">{r.jobWorker.name}</td>
                      <td className="whitespace-nowrap font-mono text-xs">{r.supplierInvoiceNo}</td>
                      <td className="whitespace-nowrap text-xs">{formatDate(r.invoiceDate)}</td>
                      <td className="whitespace-nowrap text-right font-semibold tabular-nums">{rupees(r.total)}</td>
                      <td className="whitespace-nowrap text-sm">{r.requestedBy.name}</td>
                      <td className="whitespace-nowrap text-xs">{formatDate(r.requestedAt)}</td>
                      <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                        {mayApprove ? (
                          <div className="flex justify-end gap-1">
                            <button className="btn-primary h-7 px-2.5 text-xs" disabled={!!busy} onClick={() => void run(`a-${r.id}`, () => api.post(`/inventory/job-work/orders/bills/requests/${r.id}/approve`, {}))}>
                              {busy === `a-${r.id}` ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} Approve
                            </button>
                            <button className="btn-ghost h-7 px-2 text-xs" disabled={!!busy} onClick={() => setAsking({ kind: 'reject', id: r.id, label: `${r.jobWorker.name}'s bill ${r.supplierInvoiceNo}` })}>
                              <Ban size={13} /> Turn down
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">Needs purchase approval</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          )}
        </div>
      )}

      {/* ── Settled, on one order's page ── */}
      {view === 'settled' && (
        <div className="glass-card overflow-hidden p-0">
          <ListHead icon={CheckCircle2} title="Settled" purpose="What was charged to the job worker on a debit note, or dismissed, on this order." />
          {decided.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : 'Nothing settled on this order yet.'}</p>
          ) : (
            <ScrollableTable>
              <table className="data-table table-compact min-w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th className="whitespace-nowrap">Type</th>
                    <th className="whitespace-nowrap">Receipt No</th>
                    <th className="whitespace-nowrap">Item</th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Quantity
                    </th>
                    <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                      Amount
                    </th>
                    <th className="whitespace-nowrap">Decision</th>
                    <th className="whitespace-nowrap">By</th>
                    <th className="whitespace-nowrap">On</th>
                  </tr>
                </thead>
                <tbody>
                  {decided.map((p) => (
                    <tr key={p.id}>
                      <td className="whitespace-nowrap">
                        <span className={KIND_CLASS[p.kind]}>{KIND_WORDS[p.kind]}</span>
                      </td>
                      <td className="whitespace-nowrap font-mono text-xs">{p.receipt ?? dash}</td>
                      <td className="max-w-[220px] truncate text-sm">{p.item ?? '—'}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        {qtyFmt(p.qty)} <span className="text-xs text-muted-foreground">{p.unit ?? ''}</span>
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">{rupees(p.amount)}</td>
                      <td className="text-sm">
                        {p.status === 'RAISED' ? (
                          p.note && p.note.status !== 'POSTED' ? (
                            <span className="badge-warning" title="Raised; accounts post it">Debit note {p.note.noteNumber}: not posted yet</span>
                          ) : (
                            <span className="badge-success">Debit note {p.note?.noteNumber}</span>
                          )
                        ) : (
                          <span title={p.dismissReason ?? undefined}>Dismissed: {p.dismissReason}</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-sm">{p.decidedBy ?? '—'}</td>
                      <td className="whitespace-nowrap text-xs">{p.decidedAt ? formatDate(p.decidedAt) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          )}
        </div>
      )}

      {asking && (
        <ReasonWindow
          title={asking.kind === 'dismiss' ? 'Dismiss — nothing charged' : asking.kind === 'waive' ? 'Waive what is not billed' : 'Turn the bill down'}
          subtitle={asking.label}
          action={asking.kind === 'dismiss' ? 'Dismiss' : asking.kind === 'waive' ? 'Waive' : 'Turn down'}
          onClose={() => setAsking(null)}
          onSave={async (reason) => {
            const url =
              asking.kind === 'dismiss'
                ? `/inventory/job-work/orders/settle/${asking.id}/dismiss`
                : asking.kind === 'waive'
                  ? `/inventory/job-work/orders/charges/${asking.id}/waive`
                  : `/inventory/job-work/orders/bills/requests/${asking.id}/reject`
            const res = await api.post<{ message?: string }>(url, { reason })
            setAsking(null)
            setMessage(res.message ?? 'Done.')
            await load()
            onChanged?.()
          }}
        />
      )}
      {billing && (
        <JobWorkBillDialog
          jobWorkerId={billing.jobWorkerId}
          onClose={() => setBilling(null)}
          onSaved={(msg) => {
            setBilling(null)
            setMessage(msg)
            void load()
            onChanged?.()
          }}
        />
      )}
    </div>
  )
}
