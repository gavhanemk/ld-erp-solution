'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, ArrowRight, ClipboardList, Loader2, Lock, RefreshCw, Route, Send, Truck } from 'lucide-react'
import { MAKE_MODE_LABEL, type MakeMode } from '@ld-erp/shared'
import { api, ApiError } from '@/lib/api'
import { formatDate, formatRupees } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { RouteSummary, RouteTable, routeTotals, type RouteRow } from '@/components/production/JobWorkRoute'
import { MoJobWorkOutDialog } from '@/components/production/MoJobWorkOutDialog'

/**
 * A manufacturing order's job work, one row per process sent out (or one for a complete outsource),
 * split per job worker: what went, what came back, what QC passed, and what is still out
 * (job work design Part 2). Read from GET /production/orders/:id/job-work. Its materials go out from here on
 * the Job Work Out challan (Part 3, Send material); receiving, QC and settling stay on Job Work Out, where each
 * order here opens.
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
  rate: number | null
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
interface RouteStage {
  sequence: number
  name: string
  kind: string
  isQc: boolean
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  jobWorker: { id: string; name: string } | null
  rate: number | null
  role: 'COMPLETE' | 'FINAL_QC' | null
}
interface MoJobWork {
  mode: MakeMode | null
  pieces: number
  rows: JobWorkRow[]
  route: RouteStage[]
  routing: { id: string; code: string; name: string } | null
  routeFrom: 'ORDER' | 'ROUTING' | 'SUGGESTED' | null
  labour: number | null
  seesCosts: boolean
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
  /** Send material open: the order's Job Work Out window. */
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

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
  const costs = !!data?.seesCosts
  const pieces = data?.pieces ?? 0
  const completeRow = mode === 'COMPLETE_OUTSOURCE' ? rows.find((r) => r.key.startsWith('complete')) : undefined
  const routeRows: RouteRow[] = (data?.route ?? []).map((s) => ({
    key: `${s.sequence}`,
    sequence: s.sequence,
    name: s.name,
    kind: s.kind,
    isQc: s.isQc,
    execution: s.execution,
    role: s.role,
    jobWorkerName: s.jobWorker?.name ?? null,
    rate: s.rate,
  }))
  const totals = routeTotals(routeRows, mode, completeRow?.rate ?? null)
  const count = (st: RowStatus[]) => rows.filter((r) => st.includes(r.status)).length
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
            {rows.length > 0 && mode !== 'IN_HOUSE' && (
              <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => (setNotice(null), setSending(true))} data-send-material>
                <Send size={13} /> Send material
              </button>
            )}
            {hub}
          </span>
        }
      >
        {/* The order's choice and where its job work stands, at a glance. */}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div className="border-border bg-secondary/40 rounded-lg border px-3 py-2">
            <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">How it&apos;s made</div>
            <div className="text-foreground mt-0.5 flex items-center gap-1.5 font-semibold" data-how-made>
              {mode ? MAKE_MODE_LABEL[mode] : 'As the routing has it'}
              {fixed && <Lock size={12} className="text-muted-foreground" aria-label="Fixed: work has gone out" />}
            </div>
            <div className="text-muted-foreground truncate text-[11px]">{fixed ? 'Fixed: work has gone out' : 'Can change until work goes out'}</div>
          </div>
          <div className="border-border bg-secondary/40 rounded-lg border px-3 py-2">
            <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{mode === 'COMPLETE_OUTSOURCE' ? 'Job worker' : 'Outside processes'}</div>
            <div className="text-foreground mt-0.5 font-semibold">
              {mode === 'COMPLETE_OUTSOURCE' ? (outsourceJobWorker?.name ?? completeRow?.jobWorker?.name ?? 'Picked when sent') : rows.length ? `${rows.length} process${rows.length === 1 ? '' : 'es'}` : 'None'}
            </div>
            {costs && completeRow?.rate != null && <div className="text-muted-foreground text-[11px] tabular-nums">{formatRupees(completeRow.rate)}/pc for the whole garment</div>}
          </div>
          <div className="border-border bg-secondary/40 rounded-lg border px-3 py-2">
            <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">Out now</div>
            <div className="text-foreground mt-0.5 font-semibold tabular-nums">{count(['SENT', 'PART_BACK'])}</div>
            <div className="text-muted-foreground text-[11px]">{count(['NOT_SENT'])} not sent yet</div>
          </div>
          <div className="border-border bg-secondary/40 rounded-lg border px-3 py-2">
            <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">Back</div>
            <div className="text-foreground mt-0.5 font-semibold tabular-nums">{count(['BACK', 'SETTLED'])}</div>
            <div className="text-muted-foreground text-[11px]">{count(['SETTLED'])} settled</div>
          </div>
        </div>

        {notice && (
          <p className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-foreground" role="status" data-send-notice>
            {notice}
          </p>
        )}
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
            <h3 className="text-foreground mt-4 flex items-center gap-1.5 text-sm font-semibold">
              <ClipboardList size={14} className="text-muted-foreground" /> Orders and challans
            </h3>
            {/* Flush with the panel's edges, as the other tables in this window are. */}
            <div className="-mx-4 -mb-3.5 mt-2 hidden overflow-x-auto rounded-b-xl md:block">
              <table className="w-full text-sm" data-mo-job-work>
                <thead className="bg-secondary text-muted-foreground text-[11px] uppercase tracking-wide">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-semibold">Process</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Job worker</th>
                    {costs && <th className="px-3 py-2.5 text-right font-semibold">₹ / pc</th>}
                    {costs && <th className="px-3 py-2.5 text-right font-semibold" title={`The rate × the order's ${pieces.toLocaleString('en-IN')} pieces`}>Cost</th>}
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
                      {costs && <td className="px-3 py-2 text-right tabular-nums">{r.rate != null ? formatRupees(r.rate) : '—'}</td>}
                      {costs && <td className="px-3 py-2 text-right font-medium tabular-nums">{r.rate != null && pieces ? formatRupees(r.rate * pieces) : '—'}</td>}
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
                        <span className={`${STATUS[r.status].cls} whitespace-nowrap`}>{STATUS[r.status].label}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* On a phone: one card per process, its figures in two columns. */}
            <ol className="mt-2 space-y-2 md:hidden">
              {rows.map((r) => (
                <li key={r.key} className="border-border bg-card rounded-lg border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-foreground font-semibold">{r.process}</div>
                      <div className="text-muted-foreground text-xs">
                        {r.jobWorker?.name ?? 'Job worker picked when sent'}
                        {costs && r.rate != null && ` · ${formatRupees(r.rate)}/pc`}
                      </div>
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

      {/* The whole route: what stays on our floor and what goes out, with pieces and costs. */}
      {data && routeRows.length > 0 && (
        <Section icon={Route} title="Route — our floor and job workers">
          <div className="space-y-3" data-mo-route>
            <p className="text-muted-foreground text-xs">
              {data.routeFrom === 'ORDER'
                ? `The order's own stages${data.routing ? `, from ${data.routing.code}` : ''}.`
                : `Planned from ${data.routing?.code ?? 'the routing'}${data.routeFrom === 'SUGGESTED' ? ', the routing Set up stages will offer' : ''}: the stages are loaded once material is issued.`}
            </p>
            <RouteSummary totals={totals} pieces={pieces} seesCosts={costs} labour={data.labour} />
            <RouteTable
              rows={routeRows}
              pieces={pieces}
              mode={mode}
              seesCosts={costs}
              completeWorkerName={outsourceJobWorker?.name ?? completeRow?.jobWorker?.name ?? null}
              completeRate={completeRow?.rate ?? null}
            />
          </div>
        </Section>
      )}
      <p className="text-muted-foreground text-xs">
        Send material sends this order&apos;s materials to the job worker on a Job Work Out challan — no requisition for outside work. Receiving back, QC and settling are done on Inventory → Job Work Out: each job work order above opens there.
      </p>
      {sending && (
        <MoJobWorkOutDialog
          moId={moId}
          onClose={() => {
            setSending(false)
            void load()
          }}
          onDone={(message) => {
            setNotice(message)
            void load()
          }}
        />
      )}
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
