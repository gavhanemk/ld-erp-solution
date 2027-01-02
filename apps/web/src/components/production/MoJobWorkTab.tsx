'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, ArrowRight, ClipboardCheck, ClipboardList, FileText, Loader2, Lock, PackageOpen, Pencil, RefreshCw, Route, Scale, Send, Shirt, Truck } from 'lucide-react'
import { MAKE_MODE_LABEL, type MakeMode } from '@ld-erp/shared'
import { api, ApiError, can } from '@/lib/api'
import { formatDate, formatRupees } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { RouteSummary, RouteTable, routeTotals, type RouteRow } from '@/components/production/JobWorkRoute'
import { RequestJobWorkOutDialog } from '@/components/production/RequestJobWorkOutDialog'
import { EditJobWorkOutRequestDialog } from '@/components/production/EditJobWorkOutRequestDialog'
import { ReceiveJobWorkDialog } from '@/components/inventory/JobWorkDialogs'
import { InspectDialog } from '@/components/inventory/jobWorkOrders/InspectDialog'
import { MoGarmentsBackDialog } from '@/components/production/MoGarmentsBackDialog'
import { MoSettleDialog } from '@/components/production/MoSettleDialog'

/**
 * A manufacturing order's job work, one row per process sent out (or one for a complete outsource),
 * split per job worker: what went, what came back, what QC passed, and what is still out
 * (job work design Part 2). Read from GET /production/orders/:id/job-work. Its materials are asked for from here
 * (Request Job Work Out, 31 Dec 2026: the store approves it and sends it out on Inventory → Job Work Out), and come
 * back here against its challans (Part 4, Receive), every receipt held for QC until inspected (Inspect).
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
  /** `from`: the store it left from; Receive back's Into store starts there. */
  challans: Array<{ id: string; number: string; date: string; from?: { id: string; name: string } }>
  sent: Qty[]
  received: Qty[]
  toInspect: Qty[]
  accepted: Qty[]
  rejected: Qty[]
  returned: Qty[]
  pending: Qty[]
  short: Qty[]
  status: RowStatus
  receiveOrderId: string | null
  toInspectReceipts: Array<{ id: string; number: string }>
  /** The order Settle opens on (Part 5): its materials, used by the pieces back, and what is left. */
  settleOrderId: string | null
  /** The Service Purchase Order behind this job work: the job worker's bill is booked on it. */
  servicePo: { id: string; poNumber: string; status: string } | null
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
  /** A complete outsource: the garments back so far, in pieces (Part 4). */
  garments: { planned: number; received: number; atQc: number; passed: number; rework: number; rejected: number; due: number } | null
  /**
   * Per outside process (owner, 2 Jan 2027): how many materials still have something to request, and its open
   * requests, each with whether it can still be edited (a line nothing has gone on) and whether anything went.
   */
  requestState?: Array<{ target: string; process: string; toRequest: number; requests: Array<{ id: string; orderNumber: string; status: string; editable: boolean; sentAny: boolean }> }>
}

/** A Job Work Out request's status, as the MO's Job work tab says it. */
const REQUEST_STATUS: Record<string, { label: string; cls: string }> = {
  DRAFT: { label: 'Waiting for approval', cls: 'badge-warning' },
  RELEASED: { label: 'Approved', cls: 'badge-info' },
  IN_PROGRESS: { label: 'At the job worker', cls: 'badge-purple' },
  OPEN: { label: 'At the job worker', cls: 'badge-purple' },
}

const STATUS: Record<RowStatus, { label: string; cls: string }> = {
  NOT_SENT: { label: 'Not sent yet', cls: 'badge-neutral' },
  SENT: { label: 'At the job worker', cls: 'badge-info' },
  PART_BACK: { label: 'Partially received', cls: 'badge-warning' },
  BACK: { label: 'Received', cls: 'badge-success' },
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
  moNumber,
  makeMode,
  fixed,
  outsourceJobWorker,
}: {
  moId: string
  /** For the Job Work Out list opened on this order's own. */
  moNumber?: string
  makeMode: MakeMode | null
  /** Work has gone out: how it's made can no longer change. */
  fixed: boolean
  outsourceJobWorker: { name: string } | null
}) {
  const [data, setData] = useState<MoJobWork | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  /** Request Job Work Out open: what goes out, asked of the store. */
  const [requesting, setRequesting] = useState(false)
  /** A request open in Edit request: its job work order. */
  const [editingRequest, setEditingRequest] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Receive back, or QC, open for a row. */
  const [receiving, setReceiving] = useState<JobWorkRow | null>(null)
  const [inspecting, setInspecting] = useState<JobWorkRow | null>(null)
  /** Garments back from a complete outsource: Receive garments, or their Incoming QC. */
  const [garmentsMode, setGarmentsMode] = useState<'receive' | 'inspect' | null>(null)
  /** Settle open for a row (Part 5). */
  const [settling, setSettling] = useState<JobWorkRow | null>(null)
  const mayReceive = can('inventory', 'create')
  const mayRequest = can('production', 'create') || can('inventory', 'create')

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
  // This order's own Job Work Out orders and challans (owner, 2 Jan 2027), with a chip there to show them all.
  const hub = (
    <Link
      href={`/inventory/job-work?view=orders&mo=${encodeURIComponent(moId)}${moNumber ? `&moNo=${encodeURIComponent(moNumber)}` : ''}`}
      className="btn-secondary h-8 px-3 text-xs"
      title="This order's job work orders and challans"
      data-jwo-hub-link
    >
      Job Work Out <ArrowRight size={13} />
    </Link>
  )
  // Request Job Work Out stays on while anything is left to request; each item is asked once (owner, 2 Jan 2027).
  const state = data?.requestState ?? null
  const leftToRequest = state ? state.reduce((t, s) => t + s.toRequest, 0) : null
  const allRequested = leftToRequest === 0
  const requests = (state ?? []).flatMap((s) => s.requests.map((r) => ({ ...r, process: s.process })))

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
            {rows.length > 0 && mode !== 'IN_HOUSE' && mayRequest && (
              <button
                type="button"
                className="btn-primary h-8 px-3 text-xs"
                onClick={() => (setNotice(null), setRequesting(true))}
                disabled={allRequested}
                title={
                  allRequested
                    ? 'Everything still to send is requested. Edit the request to change it.'
                    : leftToRequest
                      ? `${leftToRequest} ${leftToRequest === 1 ? 'material has' : 'materials have'} something left to request`
                      : undefined
                }
                data-request-jwo
              >
                <Send size={13} /> Request Job Work Out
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

        {requests.length > 0 && (
          <div className="border-border mt-3 rounded-lg border" data-jwo-requests>
            <div className="text-muted-foreground border-border flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-[11px] font-semibold uppercase tracking-wide">
              <span>Job Work Out requests</span>
              <span className="font-normal normal-case tracking-normal">
                {allRequested ? 'Everything still to send is requested' : leftToRequest ? `${leftToRequest} ${leftToRequest === 1 ? 'material' : 'materials'} left to request` : ''}
              </span>
            </div>
            <ul className="divide-border divide-y">
              {requests.map((r) => {
                const st = REQUEST_STATUS[r.status] ?? { label: r.status, cls: 'badge-neutral' }
                return (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm" data-jwo-request-row={r.orderNumber}>
                    <Link href={`/inventory/job-work/orders/${r.id}`} className="text-primary font-mono text-xs hover:underline">
                      {r.orderNumber}
                    </Link>
                    <span className="text-muted-foreground text-xs">{r.process}</span>
                    <span className={`${st.cls} text-[10px]`}>{st.label}</span>
                    {r.sentAny && !r.editable && (
                      <span className="text-muted-foreground basis-full text-xs sm:basis-auto">
                        All sent. To redo it: cancel its challans (the goods come back to the store), cancel the request, then request again.
                      </span>
                    )}
                    {r.editable && mayRequest && (
                      <button type="button" className="btn-secondary ml-auto h-7 px-2.5 text-xs" onClick={() => (setNotice(null), setEditingRequest(r.id))} data-jwo-edit-request={r.orderNumber}>
                        <Pencil size={12} /> Edit request
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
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
                        {mayReceive && <RowActions r={r} onReceive={() => (setNotice(null), setReceiving(r))} onInspect={() => (setNotice(null), setInspecting(r))} onSettle={() => (setNotice(null), setSettling(r))} />}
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
                  {mayReceive && <RowActions r={r} onReceive={() => (setNotice(null), setReceiving(r))} onInspect={() => (setNotice(null), setInspecting(r))} onSettle={() => (setNotice(null), setSettling(r))} />}
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </Section>

      {/* A complete outsource: the garments it makes, back by colour and size, through Incoming QC onto our floor. */}
      {data?.garments && completeRow && completeRow.challans.length > 0 && (
        <Section
          icon={Shirt}
          title="Garments back"
          actions={
            mayReceive && (
              <span className="flex items-center gap-2">
                {data.garments.atQc > 0 && (
                  <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => (setNotice(null), setGarmentsMode('inspect'))} data-garments-qc-open>
                    <ClipboardCheck size={13} /> Incoming QC ({data.garments.atQc.toLocaleString('en-IN')} pcs)
                  </button>
                )}
                {completeRow.receiveOrderId && (
                  <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => (setNotice(null), setGarmentsMode('receive'))} data-garments-receive-open>
                    <PackageOpen size={13} /> Receive garments
                  </button>
                )}
              </span>
            )
          }
        >
          <dl className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6" data-garments-summary>
            {(
              [
                ['Ordered', data.garments.planned, 'Pieces this order makes'],
                ['Back', data.garments.received, 'Counted in at our gate'],
                ['At Incoming QC', data.garments.atQc, 'Back, waiting to be checked'],
                ['Passed', data.garments.passed, 'On our floor at Final QC (B-grade included)'],
                ['Rejected', data.garments.rejected, 'Rejected or damaged at Incoming QC, held on the floor'],
                ['Still due', data.garments.due, 'Not back yet, or gone back for rework'],
              ] as const
            ).map(([label, v, hint]) => (
              <div key={label} className="border-border bg-secondary/40 rounded-lg border px-3 py-2" title={hint} data-garments-figure={label}>
                <dt className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{label}</dt>
                <dd className={`mt-0.5 font-semibold tabular-nums ${label === 'Still due' && v > 0 ? 'warn-text' : 'text-foreground'}`}>{v.toLocaleString('en-IN')} pcs</dd>
              </div>
            ))}
          </dl>
          {data.garments.rework > 0 && <p className="text-muted-foreground mt-2 text-xs">{data.garments.rework.toLocaleString('en-IN')} {data.garments.rework === 1 ? 'piece' : 'pieces'} went back to the job worker for rework, counted as still due.</p>}
        </Section>
      )}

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
        Request Job Work Out asks the store to send this order&apos;s materials to the job worker — no requisition for outside work. The store approves the request on Inventory → Job Work Out, then scans the materials and sends them out, on one challan or several. Receive takes back what comes back against those challans; every receipt waits for QC (Inspect) before any of it can be used.
        {mode === 'COMPLETE_OUTSOURCE' && ' On a complete outsource, the garments come back with Receive garments and pass Incoming QC onto our floor at Final QC; leftover material comes back with Leftover back.'}{' '}
        Settle, on each row, books what the pieces back used by the BOM and splits what is left: returned, consumed beyond the allowance, or short. The job worker&apos;s bill is booked on the
        row&apos;s service purchase order, and debit notes raised, on its job work order (Bill and debit notes).
      </p>
      {settling?.settleOrderId && (
        <MoSettleDialog
          moId={moId}
          orderId={settling.settleOrderId}
          onClose={() => {
            setSettling(null)
            void load()
          }}
          onSaved={(message) => {
            setSettling(null)
            setNotice(message)
            void load()
          }}
        />
      )}
      {garmentsMode && (
        <MoGarmentsBackDialog
          moId={moId}
          mode={garmentsMode}
          onClose={() => {
            setGarmentsMode(null)
            void load()
          }}
          onSaved={(message) => {
            setGarmentsMode(null)
            setNotice(message)
            void load()
          }}
        />
      )}
      {receiving?.receiveOrderId && receiving.jobWorker && (
        <ReceiveJobWorkDialog
          jobWorker={receiving.jobWorker}
          orderId={receiving.receiveOrderId}
          sentFrom={Object.fromEntries(receiving.challans.flatMap((c) => (c.from ? [[c.number, c.from] as const] : [])))}
          onClose={() => {
            setReceiving(null)
            void load()
          }}
          onSaved={(message) => {
            setReceiving(null)
            setNotice(message)
            void load()
          }}
        />
      )}
      {inspecting && inspecting.toInspectReceipts.length > 0 && (
        <InspectDialog
          returnIds={inspecting.toInspectReceipts.map((x) => x.id)}
          jobWorkerId={inspecting.jobWorker?.id}
          onClose={() => setInspecting(null)}
          onSaved={(message) => {
            setInspecting(null)
            setNotice(message)
            void load()
          }}
        />
      )}
      {requesting && <RequestJobWorkOutDialog moId={moId} onClose={() => setRequesting(false)} />}
      {editingRequest && (
        <EditJobWorkOutRequestDialog
          moId={moId}
          orderId={editingRequest}
          onClose={() => setEditingRequest(null)}
          onSaved={(message) => {
            setEditingRequest(null)
            setNotice(message)
            void load()
          }}
        />
      )}
    </div>
  )
}

/** Receive against the row's challans while anything is still out; Inspect what waits for QC. */
function RowActions({ r, onReceive, onInspect, onSettle }: { r: JobWorkRow; onReceive: () => void; onInspect: () => void; onSettle: () => void }) {
  const canReceive = !!r.receiveOrderId && !!r.jobWorker && any(r.pending)
  const qc = r.toInspectReceipts.length
  // Settle once anything has gone out on a challan (Part 5): what is used, back and left, any time after a receipt.
  const canSettle = !!r.settleOrderId && r.challans.length > 0 && r.status !== 'SETTLED'
  if (!canReceive && !qc && !canSettle) return null
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5">
      {canReceive && (
        <button type="button" className="btn-secondary h-7 px-2 text-[11px]" onClick={onReceive} data-receive-row={r.process}>
          <PackageOpen size={12} /> {r.key.startsWith('complete') ? 'Leftover back' : 'Receive'}
        </button>
      )}
      {qc > 0 && (
        <button type="button" className="btn-secondary h-7 px-2 text-[11px]" onClick={onInspect} data-inspect-row={r.process} title={r.toInspectReceipts.map((x) => x.number).join(', ')}>
          <ClipboardCheck size={12} /> Inspect{qc > 1 ? ` (${qc})` : ''}
        </button>
      )}
      {canSettle && (
        <button type="button" className="btn-secondary h-7 px-2 text-[11px]" onClick={onSettle} data-settle-row={r.process}>
          <Scale size={12} /> Settle
        </button>
      )}
    </span>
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
      {r.servicePo && (
        <Link href={`/purchase/orders?q=${encodeURIComponent(r.servicePo.poNumber)}`} className="text-muted-foreground hover:text-primary inline-flex items-center gap-0.5 font-mono text-xs" title="The service purchase order: the job worker's bill is booked on it" data-spo={r.servicePo.poNumber}>
          <FileText size={11} />
          {r.servicePo.poNumber}
        </Link>
      )}
      {r.orders.map((o) => (
        <Link key={o.id} href={`/inventory/job-work/orders/${o.id}`} className="text-primary font-mono text-xs hover:underline" data-jwo-order={o.orderNumber}>
          {o.orderNumber}
          {o.status === 'DRAFT' && <span className="badge-warning ml-1 font-sans font-normal">waits for approval</span>}
        </Link>
      ))}
    </span>
  )
}
