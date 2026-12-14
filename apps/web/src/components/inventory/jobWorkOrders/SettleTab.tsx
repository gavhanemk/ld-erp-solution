'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Ban, CheckCircle2, FileMinus, Hourglass, Loader2, Receipt, RefreshCw, Scale, Trash2, X } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { formatDate, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { KpiTile, TONE, inr, qtyFmt } from '@/components/dashboard/DashKit'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { JobWorkBillDialog } from './JobWorkBillDialog'

/*
 * Settle (docs/15 §15, Phase 4): what the job worker pays for — damaged,
 * rejected, lost, process loss above the allowance — raised as a debit note
 * or dismissed with a reason; charges not yet billed (book the bill, or waive
 * what will not be billed); bills above the order's rate waiting for someone
 * else to approve them. On the hub across orders, or for one order.
 */

export interface Proposal {
  id: string
  kind: 'DAMAGED' | 'REJECTED' | 'LOST' | 'EXCESS_LOSS'
  status: 'OPEN' | 'RAISED' | 'DISMISSED'
  qty: number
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

export const KIND_WORDS: Record<Proposal['kind'], string> = {
  DAMAGED: 'Damaged',
  REJECTED: 'Rejected',
  LOST: 'Lost',
  EXCESS_LOSS: 'Loss above allowance',
}
const KIND_CLASS: Record<Proposal['kind'], string> = {
  DAMAGED: 'badge-danger',
  REJECTED: 'badge-warning',
  LOST: 'badge-danger',
  EXCESS_LOSS: 'badge-info',
}
export const BASIS_UNIT: Record<string, string> = { PER_PIECE: 'pcs', PER_DOZEN: 'dozen', PER_METRE: 'm', PER_KG: 'kg', LUMP_SUM: 'lump sum' }

/** Money to the paisa, for what is charged or billed (the tiles round; these do not). */
const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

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
  const mayRaise = can('purchase', 'create')
  const mayApprove = can('purchase', 'approve')
  const mayDecideStock = can('inventory', 'approve')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const url = orderId ? `/inventory/job-work/orders/${orderId}/settle` : `/inventory/job-work/orders/settle?open=1${jobWorkerId ? `&jobWorkerId=${jobWorkerId}` : ''}`
      const [view, waiting] = await Promise.all([
        api.get<{ data: { proposals: Proposal[]; charges: Charge[] } }>(url, { fresh: true }),
        orderId ? Promise.resolve({ data: [] as BillRequest[] }) : api.get<{ data: BillRequest[] }>('/inventory/job-work/orders/bills/requests', { fresh: true }).catch(() => ({ data: [] as BillRequest[] })),
      ])
      setProposals(view.data.proposals)
      setCharges(view.data.charges)
      setRequests(waiting.data.filter((r) => !jobWorkerId || r.jobWorker.id === jobWorkerId))
      setPicked([])
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load the Settle list.'))
    } finally {
      setLoading(false)
    }
  }, [orderId, jobWorkerId])
  useEffect(() => {
    void load()
  }, [load])

  const open = proposals.filter((p) => p.status === 'OPEN')
  const decided = proposals.filter((p) => p.status !== 'OPEN')
  const unbilled = charges.filter((c) => !c.waived && c.unbilledQty > 0)
  const fig = useMemo(
    () => ({
      toCharge: open.reduce((t, p) => t + p.amount, 0),
      notBilled: unbilled.reduce((t, c) => t + (c.unbilledAmount ?? 0), 0),
      rateMissing: unbilled.filter((c) => c.rate == null).length,
    }),
    [open, unbilled],
  )
  const pickedRows = open.filter((p) => picked.includes(p.id))
  const pickProblem =
    pickedRows.length && new Set(pickedRows.map((p) => p.jobWorker.id)).size > 1
      ? 'Pick one job worker at a time: one debit note is for one job worker.'
      : pickedRows.length && new Set(pickedRows.map((p) => p.kind)).size > 1
        ? 'Pick one kind at a time — damaged, rejected, lost or loss above allowance.'
        : null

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
    if (pickProblem) {
      setError(pickProblem)
      return
    }
    void run('raise', () => api.post('/inventory/job-work/orders/settle/raise', { proposalIds: picked, requestId: newRequestId() }))
  }

  return (
    <div className="space-y-4">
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

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiTile icon={FileMinus} tone={TONE.rose} label="The job worker pays for" value={inr(fig.toCharge)} sub={`${open.length} ${open.length === 1 ? 'item' : 'items'} to raise or dismiss`} />
        <KpiTile icon={Receipt} tone={TONE.teal} label="Received, not billed" value={inr(fig.notBilled)} sub={`${unbilled.length} ${unbilled.length === 1 ? 'charge' : 'charges'}${fig.rateMissing ? ` · ${fig.rateMissing} waiting for a rate` : ''}`} />
        <KpiTile icon={Hourglass} tone={TONE.amber} label="Bills waiting for approval" value={String(requests.length)} sub="billed above the order's rate" />
      </div>

      {/* What the job worker pays for */}
      <div className="glass-card overflow-hidden rounded-xl p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
          <div>
            <h3 className="text-[15px] font-semibold text-foreground">The job worker pays for</h3>
            <p className="text-muted-foreground text-xs">Tick what goes on one debit note — one job worker, one kind. Valued as frozen on the receipt.</p>
          </div>
          <div className="flex items-center gap-2">
            <button className="btn-ghost" onClick={() => void load()} disabled={loading} title="Refresh">
              <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
            </button>
            {mayRaise && (
              <button className="btn-primary" onClick={raise} disabled={busy === 'raise'} title={picked.length ? undefined : 'Tick what to charge first'}>
                {busy === 'raise' ? <Loader2 size={15} className="animate-spin" /> : <FileMinus size={15} />} Raise debit note{picked.length ? ` (${picked.length})` : ''}
              </button>
            )}
          </div>
        </div>
        {pickProblem && <p className="px-4 pt-2 text-xs text-amber-600">{pickProblem}</p>}
        {open.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">{loading ? 'Loading…' : 'Nothing waits: the job workers owe nothing on these orders.'}</p>
        ) : (
          <ScrollableTable className="mt-3">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th style={{ width: 34 }} />
                  <th>What</th>
                  <th>Job Worker</th>
                  <th>Order</th>
                  <th>Item</th>
                  <th style={{ textAlign: 'right' }}>Quantity</th>
                  <th style={{ textAlign: 'right' }}>Value Each</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th>Loss Reason</th>
                  <th>Where</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {open.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <input type="checkbox" checked={picked.includes(p.id)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.id] : x.filter((y) => y !== p.id)))} aria-label={`Charge ${p.orderNumber}`} />
                    </td>
                    <td className="whitespace-nowrap">
                      <span className={KIND_CLASS[p.kind]}>{KIND_WORDS[p.kind]}</span>
                    </td>
                    <td className="whitespace-nowrap text-sm">{p.jobWorker.name}</td>
                    <td className="whitespace-nowrap">
                      <Link href={`/inventory/job-work/orders/${p.orderId}`} className="badge-info font-mono hover:underline">
                        {p.orderNumber}
                      </Link>
                      <div className="text-muted-foreground mt-1 text-[11px]">{[p.receipt, p.challan].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="max-w-[220px] truncate text-sm" title={p.item ?? undefined}>
                      {p.item ?? '—'}
                    </td>
                    <td className="whitespace-nowrap text-right tabular-nums">{qtyFmt(p.qty)}</td>
                    <td className="whitespace-nowrap text-right tabular-nums">₹{p.valuePerUnit.toLocaleString('en-IN', { maximumFractionDigits: 4 })}</td>
                    <td className="whitespace-nowrap text-right font-semibold tabular-nums">{rupees(p.amount)}</td>
                    <td className="max-w-[180px] truncate text-xs" title={p.reason ?? undefined}>
                      {p.reason ?? <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="whitespace-nowrap text-xs">{p.store ?? <span className="text-muted-foreground">at the job worker</span>}</td>
                    <td className="whitespace-nowrap text-right">
                      <div className="flex justify-end gap-1">
                        {p.kind === 'REJECTED' && mayDecideStock && (
                          <button className="btn-ghost px-2 text-xs" disabled={!!busy} onClick={() => void run(`b-${p.id}`, () => api.post(`/inventory/job-work/orders/settle/${p.id}/b-grade`, {}))} title="Keep them as B-grade: the job worker earns the charge, nothing is charged to them">
                            <Scale size={13} /> B-grade
                          </button>
                        )}
                        {p.kind === 'REJECTED' && (
                          <button className="btn-ghost px-2 text-xs" disabled={!!busy} onClick={() => void run(`s-${p.id}`, () => api.post(`/inventory/job-work/orders/settle/${p.id}/scrap`, {}))} title="Move them to the scrap store; the debit note is still to raise">
                            <Trash2 size={13} /> Scrap
                          </button>
                        )}
                        {mayApprove && (
                          <button className="btn-ghost px-2 text-xs" disabled={!!busy} onClick={() => setAsking({ kind: 'dismiss', id: p.id, label: `${KIND_WORDS[p.kind].toLowerCase()} ${qtyFmt(p.qty)} on ${p.orderNumber}` })}>
                            <Ban size={13} /> Dismiss
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        )}
      </div>

      {/* Charges not billed */}
      <div className="glass-card overflow-hidden rounded-xl p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
          <div>
            <h3 className="text-[15px] font-semibold text-foreground">Received, not billed</h3>
            <p className="text-muted-foreground text-xs">What the job workers earned at the order's rate and have not billed yet. Their bill is booked from these.</p>
          </div>
          {mayRaise && (
            <button className="btn-secondary" onClick={() => setBilling({ jobWorkerId: jobWorkerId ?? (unbilled.length && new Set(unbilled.map((c) => c.jobWorker.id)).size === 1 ? unbilled[0].jobWorker.id : null) })}>
              <Receipt size={15} /> Book job worker&apos;s bill
            </button>
          )}
        </div>
        {unbilled.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">{loading ? 'Loading…' : 'Nothing to bill.'}</p>
        ) : (
          <ScrollableTable className="mt-3">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th>Date</th>
                  <th>Job Worker</th>
                  <th>Order</th>
                  <th>Item</th>
                  <th style={{ textAlign: 'right' }}>Pieces</th>
                  <th style={{ textAlign: 'right' }}>Not Billed</th>
                  <th style={{ textAlign: 'right' }}>Rate</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th>In Stock Value</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {unbilled.map((c) => (
                  <tr key={c.id}>
                    <td className="whitespace-nowrap text-sm">{formatDate(c.chargeDate)}</td>
                    <td className="whitespace-nowrap text-sm">{c.jobWorker.name}</td>
                    <td className="whitespace-nowrap">
                      <Link href={`/inventory/job-work/orders/${c.orderId}`} className="badge-info font-mono hover:underline">
                        {c.orderNumber}
                      </Link>
                      <div className="text-muted-foreground mt-1 text-[11px]">{c.inspection ?? c.receipt ?? (c.source === 'LUMP_SUM' ? 'lump sum' : '')}</div>
                    </td>
                    <td className="max-w-[220px] truncate text-sm" title={c.item?.name}>
                      {c.item?.name ?? '—'}
                    </td>
                    <td className="whitespace-nowrap text-right tabular-nums">{qtyFmt(c.pieces)}</td>
                    <td className="whitespace-nowrap text-right tabular-nums">
                      {qtyFmt(c.unbilledQty)} {BASIS_UNIT[c.basis]}
                      {c.billedQty > 0 && <div className="text-muted-foreground text-[11px]">{qtyFmt(c.billedQty)} billed</div>}
                    </td>
                    <td className="whitespace-nowrap text-right tabular-nums">{c.rate == null ? <span className="badge-warning">Rate missing</span> : `₹${c.rate}`}</td>
                    <td className="whitespace-nowrap text-right font-semibold tabular-nums">{c.unbilledAmount == null ? '—' : rupees(c.unbilledAmount)}</td>
                    <td className="whitespace-nowrap text-xs">{c.valueAdded > 0 ? `${rupees(c.valueAdded)} in ${c.store ?? 'stock'}` : <span className="text-muted-foreground">expense only</span>}</td>
                    <td className="whitespace-nowrap text-right">
                      {mayApprove && (
                        <button className="btn-ghost px-2 text-xs" disabled={!!busy} onClick={() => setAsking({ kind: 'waive', id: c.id, label: `${qtyFmt(c.unbilledQty)} ${BASIS_UNIT[c.basis]} on ${c.orderNumber}` })}>
                          <Ban size={13} /> Waive
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        )}
      </div>

      {/* Bills above the order's rate, waiting */}
      {requests.length > 0 && (
        <div className="glass-card overflow-hidden rounded-xl p-0">
          <div className="px-4 pt-4">
            <h3 className="text-[15px] font-semibold text-foreground">Bills waiting for approval</h3>
            <p className="text-muted-foreground text-xs">Billed above the order&apos;s rate. Someone who approves purchases — not the person who keyed it — approves it, and it is booked then.</p>
          </div>
          <ScrollableTable className="mt-3">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th>Job Worker</th>
                  <th>Their Bill No.</th>
                  <th>Bill Date</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th>Keyed By</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap text-sm">{r.jobWorker.name}</td>
                    <td className="whitespace-nowrap font-mono text-xs">{r.supplierInvoiceNo}</td>
                    <td className="whitespace-nowrap text-sm">{formatDate(r.invoiceDate)}</td>
                    <td className="whitespace-nowrap text-right font-semibold tabular-nums">{rupees(r.total)}</td>
                    <td className="whitespace-nowrap text-sm">
                      {r.requestedBy.name}
                      <div className="text-muted-foreground text-[11px]">{formatDate(r.requestedAt)}</div>
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {mayApprove && (
                        <div className="flex justify-end gap-1">
                          <button className="btn-primary px-2 py-1 text-xs" disabled={!!busy} onClick={() => void run(`a-${r.id}`, () => api.post(`/inventory/job-work/orders/bills/requests/${r.id}/approve`, {}))}>
                            {busy === `a-${r.id}` ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} Approve
                          </button>
                          <button className="btn-ghost px-2 text-xs" disabled={!!busy} onClick={() => setAsking({ kind: 'reject', id: r.id, label: `${r.jobWorker.name}'s bill ${r.supplierInvoiceNo}` })}>
                            <Ban size={13} /> Turn down
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        </div>
      )}

      {/* Decided, on one order's tab */}
      {orderId && decided.length > 0 && (
        <div className="glass-card overflow-hidden rounded-xl p-0">
          <div className="px-4 pt-4">
            <h3 className="text-[15px] font-semibold text-foreground">Decided</h3>
          </div>
          <ScrollableTable className="mt-3">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th>What</th>
                  <th>Item</th>
                  <th style={{ textAlign: 'right' }}>Quantity</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th>Decision</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {decided.map((p) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap">
                      <span className={KIND_CLASS[p.kind]}>{KIND_WORDS[p.kind]}</span>
                    </td>
                    <td className="max-w-[220px] truncate text-sm">{p.item ?? '—'}</td>
                    <td className="whitespace-nowrap text-right tabular-nums">{qtyFmt(p.qty)}</td>
                    <td className="whitespace-nowrap text-right tabular-nums">{rupees(p.amount)}</td>
                    <td className="text-sm">{p.status === 'RAISED' ? <span className="badge-success">Debit note {p.note?.noteNumber}</span> : <span title={p.dismissReason ?? undefined}>Dismissed: {p.dismissReason}</span>}</td>
                    <td className="whitespace-nowrap text-sm">
                      {p.decidedBy ?? '—'}
                      {p.decidedAt && <div className="text-muted-foreground text-[11px]">{formatDate(p.decidedAt)}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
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
