'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, ArrowRight, Loader2, Lock, RefreshCw, Truck } from 'lucide-react'
import { MAKE_MODE_LABEL, type MakeMode } from '@ld-erp/shared'
import { api, ApiError } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'

/**
 * A manufacturing order's job work, one row per process sent out (or one for a complete outsource),
 * split per job worker: what went, what came back, what QC passed, and what is still out
 * (job work design Part 2). Read from GET /production/orders/:id/job-work. Sending, receiving and
 * settling stay on Job Work Out; each order here opens there.
 */
interface Qty {
  unit: string
  qty: number
}
type RowStatus = 'NOT_SENT' | 'SENT' | 'PART_BACK' | 'BACK' | 'SETTLED'
interface JobWorkRow {
  key: string
  process: string
  stages: string[]
  jobWorker: { id: string; name: string } | null
  orders: Array<{ id: string; orderNumber: string; source: 'STORE' | 'FLOOR'; status: string }>
  challans: Array<{ id: string; number: string; date: string }>
  sent: Qty[]
  received: Qty[]
  toInspect: Qty[]
  accepted: Qty[]
  rejected: Qty[]
  returned: Qty[]
  pending: Qty[]
  short: Qty[]
  status: RowStatus
}
interface MoJobWork {
  mode: MakeMode | null
  rows: JobWorkRow[]
}

const STATUS: Record<RowStatus, { label: string; cls: string }> = {
  NOT_SENT: { label: 'Not sent yet', cls: 'badge-neutral' },
  SENT: { label: 'At the job worker', cls: 'badge-info' },
  PART_BACK: { label: 'Part back', cls: 'badge-warning' },
  BACK: { label: 'All back', cls: 'badge-success' },
  SETTLED: { label: 'Settled', cls: 'badge-success' },
}

const num = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })
/** One figure, in each unit it is counted in: "1,200 pcs" or "250 m + 40 pcs". */
const show = (q: Qty[]) => (q.length ? q.map((x) => `${num(x.qty)} ${x.unit}`).join(' + ') : '—')
const any = (q: Qty[]) => q.some((x) => x.qty > 0)

const FIGURES: Array<{ key: keyof Pick<JobWorkRow, 'sent' | 'received' | 'toInspect' | 'accepted' | 'rejected' | 'returned' | 'pending' | 'short'>; label: string; hint: string }> = [
  { key: 'sent', label: 'Sent', hint: 'Went out on the challans' },
  { key: 'received', label: 'Received', hint: 'Came back from the job worker' },
  { key: 'toInspect', label: 'At QC', hint: 'Back, waiting for inspection' },
  { key: 'accepted', label: 'Accepted', hint: 'Passed QC (B grade included)' },
  { key: 'rejected', label: 'Rejected', hint: 'Failed QC, or damaged when checked' },
  { key: 'returned', label: 'Returned', hint: 'Sent back unworked (leftover)' },
  { key: 'pending', label: 'Pending', hint: 'Still with the job worker' },
  { key: 'short', label: 'Short', hint: 'Their challan says more came back than we counted' },
]

export function MoJobWorkTab({
  moId,
  makeMode,
  fixed,
  outsourceJobWorker,
}: {
  moId: string
  makeMode: MakeMode | null
  /** Work has gone out: how it's made can no longer change. */
  fixed: boolean
  outsourceJobWorker: { name: string } | null
}) {
  const [data, setData] = useState<MoJobWork | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setData((await api.get<{ data: MoJobWork }>(`/production/orders/${moId}/job-work`, { fresh: true })).data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the job work for this order.')
    } finally {
      setLoading(false)
    }
  }, [moId])
  useEffect(() => {
    void load()
  }, [load])

  const mode = data?.mode ?? makeMode
  const rows = data?.rows ?? []
  const hub = (
    <Link href="/inventory/job-work?view=orders" className="btn-secondary h-8 px-3 text-xs">
      Job Work Out <ArrowRight size={13} />
    </Link>
  )

  return (
    <div role="tabpanel" aria-label="Job work" className="space-y-3">
      <Section
        icon={Truck}
        title="Job work"
        actions={
          <span className="flex items-center gap-2">
            <button type="button" className="btn-ghost text-muted-foreground p-1.5" onClick={() => void load()} disabled={loading} aria-label="Read again" title="Read again">
              {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            </button>
            {hub}
          </span>
        }
      >
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <div>
            <div className="text-muted-foreground text-xs">How it&apos;s made</div>
            <div className="text-foreground mt-0.5 flex items-center gap-1.5 font-semibold" data-how-made>
              {mode ? MAKE_MODE_LABEL[mode] : 'As the routing has it'}
              {fixed && <Lock size={12} className="text-muted-foreground" aria-label="Fixed: work has gone out" />}
            </div>
          </div>
          {mode === 'COMPLETE_OUTSOURCE' && (
            <div>
              <div className="text-muted-foreground text-xs">Job worker</div>
              <div className="text-foreground mt-0.5 font-semibold">{outsourceJobWorker?.name ?? 'Picked when sent'}</div>
            </div>
          )}
        </div>

        {error && (
          <p className="text-destructive mt-3 flex items-start gap-1.5 text-sm" role="alert">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            {error}
          </p>
        )}
        {!data && !error ? (
          <div className="skeleton mt-3 h-16 w-full rounded-lg" />
        ) : data && rows.length === 0 ? (
          <p className="text-muted-foreground mt-3 text-sm">
            {mode === 'IN_HOUSE' ? 'Made in our factory: nothing on this order goes to a job worker.' : 'Nothing on this order is set to go to a job worker yet. Stages marked "Outside" in Set up stages show here.'}
          </p>
        ) : data ? (
          <>
            {/* Flush with the panel's edges, as the other tables in this window are. */}
            <div className="-mx-4 -mb-3.5 mt-3 hidden overflow-x-auto rounded-b-xl md:block">
              <table className="w-full text-sm" data-mo-job-work>
                <thead className="bg-secondary text-muted-foreground text-[11px] uppercase tracking-wide">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-semibold">Process</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Job worker</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Challans</th>
                    {FIGURES.map((f) => (
                      <th key={f.key} className="px-3 py-2.5 text-right font-semibold" title={f.hint}>
                        {f.label}
                      </th>
                    ))}
                    <th className="px-3 py-2.5 text-left font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className="border-border border-t align-top">
                      <td className="px-4 py-2">
                        <div className="text-foreground font-semibold">{r.process}</div>
                        {r.stages.length > 1 && <div className="text-muted-foreground text-xs">{r.stages.join(' → ')}</div>}
                        <Orders r={r} />
                      </td>
                      <td className="px-3 py-2">{r.jobWorker?.name ?? <span className="text-muted-foreground">Picked when sent</span>}</td>
                      <td className="px-3 py-2">
                        <Challans r={r} />
                      </td>
                      {FIGURES.map((f) => (
                        <td
                          key={f.key}
                          className={`px-3 py-2 text-right tabular-nums ${f.key === 'pending' && any(r.pending) ? 'warn-text font-semibold' : f.key === 'short' && any(r.short) ? 'text-destructive' : ''}`}
                          data-figure={f.key}
                        >
                          {show(r[f.key])}
                        </td>
                      ))}
                      <td className="px-3 py-2">
                        <span className={STATUS[r.status].cls}>{STATUS[r.status].label}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* On a phone: one card per process, its figures in two columns. */}
            <ol className="mt-3 space-y-2 md:hidden">
              {rows.map((r) => (
                <li key={r.key} className="border-border bg-card rounded-lg border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-foreground font-semibold">{r.process}</div>
                      <div className="text-muted-foreground text-xs">{r.jobWorker?.name ?? 'Job worker picked when sent'}</div>
                    </div>
                    <span className={`${STATUS[r.status].cls} shrink-0`}>{STATUS[r.status].label}</span>
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                    {FIGURES.map((f) => (
                      <div key={f.key} className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">{f.label}</dt>
                        <dd className="text-foreground tabular-nums">{show(r[f.key])}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="mt-2 text-xs">
                    <Challans r={r} />
                    <Orders r={r} />
                  </div>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </Section>
      <p className="text-muted-foreground text-xs">
        Sending, receiving back, QC and settling are done on Inventory → Job Work Out: each job work order above opens there.
      </p>
    </div>
  )
}

function Challans({ r }: { r: JobWorkRow }) {
  if (!r.challans.length) return <span className="text-muted-foreground">—</span>
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-0.5">
      {r.challans.map((c) => (
        <span key={c.id} className="whitespace-nowrap font-mono text-xs" title={formatDate(c.date)}>
          {c.number}
        </span>
      ))}
    </span>
  )
}

function Orders({ r }: { r: JobWorkRow }) {
  if (!r.orders.length) return null
  return (
    <span className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5">
      {r.orders.map((o) => (
        <Link key={o.id} href={`/inventory/job-work/orders/${o.id}`} className="text-primary font-mono text-xs hover:underline">
          {o.orderNumber}
        </Link>
      ))}
    </span>
  )
}
