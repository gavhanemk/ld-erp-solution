'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, ArrowLeft, Ban, CheckCircle2, Loader2, Pencil, PencilLine, Printer, RefreshCw, X } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { JobWorkOrderDialog } from '@/components/inventory/jobWorkOrders/JobWorkOrderDialog'
import { AmendOrderDialog, CancelOrderDialog } from '@/components/inventory/jobWorkOrders/OrderDialogs'
import { ORDER_STATUS, itemLabel, qty, rateText, type JobWorkOrder } from '@/components/inventory/jobWorkOrders/orderTypes'

/*
 * One job work order (docs/15 §8.3): who does what, at what rate, by when, and
 * what goes out on it. What can be done depends on where it stands: a draft is
 * changed and released; a released order is amended or cancelled while nothing
 * has gone out on it. Its challans, receipts, inspections and bills join this
 * page as those are tied to orders.
 */

type History = { id: string; at: string; by: string | null; what: string }

export default function JobWorkOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [order, setOrder] = useState<JobWorkOrder | null>(null)
  const [history, setHistory] = useState<History[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [dialog, setDialog] = useState<null | 'edit' | 'amend' | 'cancel'>(null)
  const [releasing, setReleasing] = useState(false)
  const mayEdit = can('inventory', 'edit')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [o, h] = await Promise.all([
        api.get<{ data: JobWorkOrder }>(`/inventory/job-work/orders/${id}`, { fresh: true }),
        api.get<{ data: History[] }>(`/inventory/job-work/orders/${id}/history`, { fresh: true }).catch(() => ({ data: [] as History[] })),
      ])
      setOrder(o.data)
      setHistory(h.data)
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

  const s = order ? ORDER_STATUS[order.status] : null
  const open = order && ['RELEASED', 'IN_PROGRESS'].includes(order.status)

  return (
    <div className="space-y-5">
      <div className="page-header flex-wrap gap-3">
        <div className="min-w-0">
          <Link href="/inventory/job-work?view=orders" className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs">
            <ArrowLeft size={13} /> Job work orders
          </Link>
          <h1 className="page-title mt-1 flex flex-wrap items-center gap-2">
            {order?.orderNumber ?? 'Job work order'}
            {s && <span className={s.cls}>{s.label}</span>}
            {order?.needsRate && order.status !== 'CANCELLED' && <span className="badge-warning">No rate — set it before billing</span>}
            {order?.isLegacy && <span className="badge-neutral">Legacy</span>}
          </h1>
          {order && (
            <p className="page-subtitle">
              {order.jobWorker.name} · {order.process?.name ?? '—'}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          {order && (
            <Link href={`/print/job-work-order/${order.id}`} target="_blank" className="btn-secondary">
              <Printer size={15} /> Print order
            </Link>
          )}
          {order?.status === 'DRAFT' && mayEdit && (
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
          {open && mayEdit && (
            <>
              {order.status === 'RELEASED' && (
                <button className="btn-secondary" onClick={() => setDialog('cancel')}>
                  <Ban size={15} /> Cancel
                </button>
              )}
              <button className="btn-primary" onClick={() => setDialog('amend')}>
                <PencilLine size={15} /> Amend
              </button>
            </>
          )}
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
        <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-400" />
          <p className="flex-1 text-sm">{message}</p>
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
          <div className="glass-card grid grid-cols-1 gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Fact label="Job worker">
              <Link href={`/print/job-work-statement?jobWorkerId=${order.jobWorker.id}`} target="_blank" className="hover:text-teal-400">
                {order.jobWorker.name}
              </Link>
            </Fact>
            <Fact label="Process">{order.process?.name ?? '—'}</Fact>
            <Fact label="For">{order.mo ? `${order.mo.moNumber}${order.so ? ` · ${order.so.soNumber}` : ''}` : order.so ? `${order.so.soNumber} · ${order.so.customer}` : 'Stock'}</Fact>
            <Fact label="Due back">{order.expectedBy ? formatDate(order.expectedBy) : '—'}</Fact>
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
            <Fact label="What comes back">{order.mode === 'CONVERTS' ? 'Something else made from it, by a yield' : 'The same item, one step on'}</Fact>
            <Fact label="Process loss allowed">{qty(order.lossNormPct)}%</Fact>
            <Fact label="Inspection">{order.inspectionRequired ? 'What comes back is inspected' : 'Not inspected: received counts as passed'}</Fact>
            <Fact label="Made">
              {formatDate(order.createdAt)} · {order.createdBy.name}
            </Fact>
            {order.releasedAt && (
              <Fact label="Released">
                {formatDate(order.releasedAt)}
                {order.releasedBy ? ` · ${order.releasedBy}` : ''}
              </Fact>
            )}
            {order.cancelledAt && (
              <Fact label="Cancelled">
                {formatDate(order.cancelledAt)}
                {order.cancelledBy ? ` · ${order.cancelledBy}` : ''}
                {order.cancelReason && <span className="text-muted-foreground block text-xs">{order.cancelReason}</span>}
              </Fact>
            )}
            {order.notes && (
              <Fact label="Note" wide>
                {order.notes}
              </Fact>
            )}
          </div>

          <div className="glass-card overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 28 }}>#</th>
                  <th>Goes out</th>
                  <th>Whose</th>
                  <th style={{ textAlign: 'right' }}>Planned</th>
                  {order.mode === 'CONVERTS' && (
                    <>
                      <th>Comes back as</th>
                      <th style={{ textAlign: 'right' }}>Per unit</th>
                    </>
                  )}
                  <th style={{ textAlign: 'right' }}>Expected back</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {order.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="text-muted-foreground text-xs">{l.lineNo}</td>
                    <td className="text-sm">
                      {itemLabel(l.inputItem)}
                      <span className="text-muted-foreground block font-mono text-[11px]">{l.inputItem.code}</span>
                    </td>
                    <td className="whitespace-nowrap text-sm">{l.ownership === 'CUSTOMER_OWNED' ? `${l.ownerCustomer?.name ?? 'Customer'}'s` : 'Ours'}</td>
                    <td className="whitespace-nowrap text-right text-sm tabular-nums">
                      {qty(l.plannedQty)} {l.inputItem.uom?.symbol}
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
                    <td className="text-muted-foreground text-xs">{l.notes ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="glass-card p-4">
            <h2 className="mb-2 text-sm font-semibold">History</h2>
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
          </div>
        </>
      )}

      {order && dialog === 'edit' && <JobWorkOrderDialog order={order} onClose={() => setDialog(null)} onSaved={saved} />}
      {order && dialog === 'amend' && <AmendOrderDialog order={order} onClose={() => setDialog(null)} onSaved={saved} />}
      {order && dialog === 'cancel' && <CancelOrderDialog order={order} onClose={() => setDialog(null)} onSaved={saved} />}
    </div>
  )
}

function Fact({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'sm:col-span-2 lg:col-span-4' : undefined}>
      <span className="text-muted-foreground block text-xs">{label}</span>
      <div>{children}</div>
    </div>
  )
}
