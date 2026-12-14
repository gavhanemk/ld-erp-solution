'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertCircle, CheckCircle2, ExternalLink, Factory, Loader2, Pencil, Printer, Search, Send, X } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { Pagination } from '@/components/tables/Pagination'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { JobWorkOrderDialog } from './JobWorkOrderDialog'
import { SendJobWorkDialog } from '../JobWorkDialogs'
import { ORDER_STATUS, itemLabel, qty, rateText, type JobWorkOrder, type OrderStatus } from './orderTypes'

/*
 * The Orders tab of Job Work Out (docs/15 §8.2): every job work order, newest
 * first — made from a store, and since Phase 5 the Production Floor's too,
 * marked Floor (R58). A row opens the order; a draft can be changed or
 * released from its menu. A floor order's bundles go out and come back on the
 * floor, so its menu leads there.
 */

const SOURCE_FILTERS: Array<{ value: '' | 'STORE' | 'FLOOR'; label: string }> = [
  { value: '', label: 'Store and floor' },
  { value: 'STORE', label: 'From a store' },
  { value: 'FLOOR', label: 'Production Floor' },
]

const STATUS_FILTERS: Array<{ value: '' | OrderStatus; label: string }> = [
  { value: '', label: 'Every status' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'RELEASED', label: 'Released' },
  { value: 'IN_PROGRESS', label: 'At job worker' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'CLOSED', label: 'Closed' },
  { value: 'CANCELLED', label: 'Cancelled' },
]

export function JobWorkOrdersTab({ createOpen, onCreateClose }: { createOpen: boolean; onCreateClose: () => void }) {
  const router = useRouter()
  const [rows, setRows] = useState<JobWorkOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'' | OrderStatus>('')
  const [source, setSource] = useState<'' | 'STORE' | 'FLOOR'>('')
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(1)
  const [editing, setEditing] = useState<JobWorkOrder | null>(null)
  const [releasing, setReleasing] = useState<string | null>(null)
  const [sending, setSending] = useState<JobWorkOrder | null>(null)
  const seesMoney = can('purchase', 'view')
  const mayEdit = can('inventory', 'edit')
  const maySend = can('inventory', 'create')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const params = new URLSearchParams({ page: String(page), limit: '25' })
    if (q.trim()) params.set('q', q.trim())
    if (status) params.set('status', status)
    if (source) params.set('source', source)
    try {
      const res = await api.get<{ data: JobWorkOrder[]; pagination: { totalPages: number } }>(`/inventory/job-work/orders?${params.toString()}`, { fresh: true })
      setRows(res.data)
      setPages(res.pagination.totalPages)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load the orders.'))
    } finally {
      setLoading(false)
    }
  }, [page, q, status, source])

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 250 : 0)
    return () => clearTimeout(t)
  }, [load, q])

  const release = async (o: JobWorkOrder) => {
    setReleasing(o.id)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/inventory/job-work/orders/${o.id}/release`, {})
      setMessage(res.message)
      void load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setReleasing(null)
    }
  }

  const actions = (o: JobWorkOrder): RowAction[] =>
    o.source === 'FLOOR'
      ? [
          { key: 'open', label: 'Open', icon: <ExternalLink size={14} />, href: `/inventory/job-work/orders/${o.id}` },
          ...(o.floorLink ? [{ key: 'floor', label: 'On the Production Floor', icon: <Factory size={14} />, href: o.floorLink }] : []),
        ]
      : [
    { key: 'open', label: 'Open', icon: <ExternalLink size={14} />, href: `/inventory/job-work/orders/${o.id}` },
    ...(o.status === 'DRAFT' && mayEdit
      ? [
          { key: 'edit', label: 'Change', icon: <Pencil size={14} />, onClick: () => setEditing(o) },
          { key: 'release', label: 'Release', icon: <CheckCircle2 size={14} />, onClick: () => void release(o) },
        ]
      : []),
    ...((o.status === 'RELEASED' || o.status === 'IN_PROGRESS') && maySend
      ? [{ key: 'send', label: 'Send out', icon: <Send size={14} />, onClick: () => setSending(o) }]
      : []),
    { key: 'print', label: 'Print order', icon: <Printer size={14} />, href: `/print/job-work-order/${o.id}`, newTab: true },
        ]

  const goesOut = (o: JobWorkOrder) => {
    if (o.source === 'FLOOR') return `Bundles${o.step ? ` for ${o.step.name}` : ''}`
    const names = o.lines.map((l) => itemLabel(l.inputItem))
    return names.length > 1 ? `${names[0]} +${names.length - 1}` : (names[0] ?? '—')
  }
  // One unit across the lines: sent of planned, in it; several: line by line on the order.
  const planned = (o: JobWorkOrder) => {
    if (o.source === 'FLOOR') return 'On the floor'
    const units = [...new Set(o.lines.map((l) => l.inputItem.uom?.symbol ?? ''))]
    if (units.length !== 1) return `${o.lines.length} lines`
    return `${qty(o.lines.reduce((s, l) => s + l.sentQty, 0))} / ${qty(o.lines.reduce((s, l) => s + l.plannedQty, 0))} ${units[0]}`
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search size={14} className="text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            className="form-input pl-8"
            placeholder="Order, job worker, process, item, MO…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setPage(1)
            }}
          />
        </div>
        <SmartSelect
          className="form-input w-44"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as '' | OrderStatus)
            setPage(1)
          }}
        >
          {STATUS_FILTERS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </SmartSelect>
        <SmartSelect
          className="form-input w-44"
          value={source}
          onChange={(e) => {
            setSource(e.target.value as '' | 'STORE' | 'FLOOR')
            setPage(1)
          }}
        >
          {SOURCE_FILTERS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </SmartSelect>
        {loading && <Loader2 size={15} className="text-muted-foreground animate-spin" />}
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

      <div className="glass-card overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th className="whitespace-nowrap">Order No</th>
              <th>Status</th>
              <th>Job worker</th>
              <th>Process</th>
              <th>For</th>
              <th>Goes out</th>
              <th className="whitespace-nowrap" style={{ textAlign: 'right' }}>
                Sent / planned
              </th>
              {seesMoney && <th>Rate</th>}
              <th className="whitespace-nowrap">Due back</th>
              <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ textAlign: 'right' }}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={seesMoney ? 10 : 9} className="text-muted-foreground py-8 text-center text-sm">
                  {q || status || source ? 'No order matches. Clear the search or pick another status.' : 'No job work orders yet. Create one when goods need to go to an outside unit.'}
                </td>
              </tr>
            )}
            {rows.map((o) => {
              const s = ORDER_STATUS[o.status]
              return (
                <tr key={o.id} className="cursor-pointer" onClick={() => router.push(`/inventory/job-work/orders/${o.id}`)}>
                  <td className="whitespace-nowrap font-mono text-xs font-semibold text-teal-400">
                    <Link href={`/inventory/job-work/orders/${o.id}`} onClick={(e) => e.stopPropagation()}>
                      {o.orderNumber}
                    </Link>
                    {o.source === 'FLOOR' && (
                      <span className="badge-info ml-1.5 font-sans text-[10px] font-medium" title="The Production Floor's: its bundles go out and come back on the floor">
                        Floor
                      </span>
                    )}
                    <span className="text-muted-foreground block font-sans text-[11px] font-normal">{formatDate(o.createdAt)}</span>
                  </td>
                  <td className="whitespace-nowrap">
                    <span className={s.cls} title={o.status === 'CANCELLED' ? (o.cancelReason ?? undefined) : undefined}>
                      {s.label}
                    </span>
                    {releasing === o.id && <Loader2 size={13} className="text-muted-foreground ml-1 inline animate-spin" />}
                  </td>
                  <td className="min-w-[120px] text-sm">{o.jobWorker.name}</td>
                  <td className="min-w-[120px] text-sm">{o.process?.name ?? '—'}</td>
                  <td className="whitespace-nowrap text-xs">{o.mo?.moNumber ?? o.so?.soNumber ?? <span className="text-muted-foreground">Stock</span>}</td>
                  <td className="max-w-[200px] truncate text-sm" title={o.lines.map((l) => itemLabel(l.inputItem)).join('\n')}>
                    {goesOut(o)}
                  </td>
                  <td className="whitespace-nowrap text-right text-sm tabular-nums">{planned(o)}</td>
                  {seesMoney && (
                    <td className="whitespace-nowrap text-sm">
                      {o.needsRate ? <span className="badge-warning">No rate</span> : (rateText(o.rate, o.rateBasis) ?? '—')}
                    </td>
                  )}
                  <td className="whitespace-nowrap text-xs">{o.expectedBy ? formatDate(o.expectedBy) : <span className="text-muted-foreground">—</span>}</td>
                  <td className="border-border bg-card sticky right-0 z-[4] whitespace-nowrap border-l text-right" onClick={(e) => e.stopPropagation()}>
                    <ActionMenu label={`Actions for ${o.orderNumber}`} items={actions(o)} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && <Pagination page={page} pages={pages} onPageChange={setPage} busy={loading} />}

      {sending && (
        <SendJobWorkDialog
          orderId={sending.id}
          onClose={() => setSending(null)}
          onSaved={(msg) => {
            setSending(null)
            setMessage(msg)
            void load()
          }}
        />
      )}

      {(createOpen || editing) && (
        <JobWorkOrderDialog
          order={editing ?? undefined}
          onClose={() => {
            setEditing(null)
            onCreateClose()
          }}
          onSaved={(saved, msg) => {
            if (editing) {
              setEditing(null)
              setMessage(msg)
              void load()
            } else {
              onCreateClose()
              router.push(`/inventory/job-work/orders/${saved.id}`)
            }
          }}
        />
      )}
    </div>
  )
}
