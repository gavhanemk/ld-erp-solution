'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, ChevronRight, ClipboardList, Factory, Loader2, Package, Send, Shirt } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatRupees, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import type { ProcessLine } from '@/components/inventory/processPlan'
import { BomMismatchNotice } from './BomMismatch'

/*
 * An order's Job Work Out request (31 Dec 2026, the owner: "From the MO, generate a Job Work Out request for the
 * materials that need to be sent to the job worker", then "Redirect the user to Inventory → Job Work Out"). What goes
 * out and to whom, the materials picked to send — all of them, or only some, or part of one ("allow users to select
 * which materials they want to send") — and a note. Request makes the job work order as a draft that waits for the
 * store's approval, and opens it. Asked again, the open request takes the materials picked now; the store sends what
 * was asked, in one lot or on several challans.
 */

interface Target {
  key: string
  complete: boolean
  process: string
  stages: string[]
  jobWorker: { id: string; name: string } | null
  rate: number | null
}
/** A material as the plan gives it, with the request window's own figures. */
type OutLine = ProcessLine & {
  need?: { required: number; sent: number; onRequisitions: number; owed: number; onRequest: number; sendable: number; toRequest?: number }
}
interface OutData {
  mo: { id: string; moNumber: string; status: string; totalPlannedQty: number } | null
  targets: Target[]
  target: Target | null
  lines: OutLine[]
  jobWorkers: Array<{ id: string; name: string }>
  /** What must come back, by colour and size, and what the MO's orders for this work ask already (Part A). */
  pieces?: Piece[]
  workType?: string | null
}
/** One colour and size of the MO: its pieces, and how many its job work orders for this work ask already. */
interface Piece {
  moLineId: string
  sizeId: string | null
  style: string
  color: string
  size: string | null
  qty: number
  onOrders: number
}
const pk = (p: { moLineId: string; sizeId: string | null }) => `${p.moLineId}|${p.sizeId ?? ''}`

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const r3 = (v: number) => Math.round(v * 1000) / 1000

/** What is still to send of a material: needed, less what went and what a requisition asks for. */
function owedOf(l: OutLine) {
  return l.need ? l.need.owed : r3(Math.max(0, Number(l.requestedQty) - Number(l.issuedQty)))
}
/** What can still be requested (owner, 2 Jan 2027): still to send, less what an open request asks and has not sent. */
function askOf(l: OutLine) {
  return l.need ? (l.need.toRequest ?? r3(Math.max(0, l.need.owed - l.need.onRequest))) : owedOf(l)
}

export function RequestJobWorkOutDialog({ moId, startTarget, onClose }: { moId: string; startTarget?: string | null; onClose: () => void }) {
  const router = useRouter()
  const [data, setData] = useState<OutData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [jobWorkerId, setJobWorkerId] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  // The materials picked to send now, and how much of each (a material's key → its quantity, as typed).
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [tried, setTried] = useState(false)
  // What must come back from this job worker, by colour and size (Part A, 2 Jan 2027): by default what no other job
  // worker's order for this work has. The materials follow the pieces until they are changed by hand.
  const [pieceQty, setPieceQty] = useState<Record<string, string>>({})
  const [piecesTouched, setPiecesTouched] = useState(false)
  // The materials whose quantity was typed by hand: they stay as typed when the pieces change; the rest follow the BOM.
  const [handSet, setHandSet] = useState<Set<string>>(new Set())
  // The pieces changed after the materials were changed by hand (Part A point 10): say they no longer match the BOM.
  const [piecesAfterHand, setPiecesAfterHand] = useState(false)
  const requestId = useRef(newRequestId())

  const read = useCallback(
    async (key: string | null) => {
      setLoading(true)
      setError(null)
      try {
        const res = await api.get<{ data: OutData }>(`/production/orders/${moId}/job-work-out${key ? `?target=${encodeURIComponent(key)}` : ''}`, { fresh: true })
        setData(res.data)
        setJobWorkerId(res.data.target?.jobWorker?.id ?? '')
        // Everything still to request starts picked, at what is left: untick or lower what is not going yet.
        const start: Record<string, string> = {}
        for (const l of res.data.lines) if (askOf(l) > 0) start[l.id] = String(askOf(l))
        setPicked(start)
        setPieceQty(Object.fromEntries((res.data.pieces ?? []).map((p) => [pk(p), String(Math.max(0, p.qty - p.onOrders))])))
        setPiecesTouched(false)
        setHandSet(new Set())
        setPiecesAfterHand(false)
        setTried(false)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not read what goes out for this order.')
      } finally {
        setLoading(false)
      }
    },
    [moId],
  )
  useEffect(() => {
    void read(startTarget ?? null)
  }, [read, startTarget])

  const target = data?.target ?? null
  const mo = data?.mo ?? null
  const rows = (data?.lines ?? []).map((l) => {
    const n = l.need
    const required = n?.required ?? Number(l.requestedQty)
    // What has gone out already, with what a requisition for our own floor asks for.
    const gone = n ? r3(n.sent + n.onRequisitions) : Number(l.issuedQty)
    const owed = owedOf(l)
    const ask = askOf(l)
    const on = picked[l.id] !== undefined
    const qty = Number(picked[l.id] || 0)
    return { l, required, gone, owed, ask, onRequest: n?.onRequest ?? 0, unit: l.item.uom.symbol, on, qty, over: on && qty > ask + 1e-9, empty: on && !(qty > 0) }
  })
  const open = rows.filter((r) => r.ask > 0)
  const chosen = rows.filter((r) => r.on)
  const anyOnRequest = rows.some((r) => r.onRequest > 0)
  const allOn = open.length > 0 && open.every((r) => r.on)
  const someOn = chosen.length > 0 && !allOn
  const bad = chosen.find((r) => r.over || r.empty)
  const pieces = data?.pieces ?? []
  const showPieces = pieces.length > 0 && data?.workType !== 'FABRIC_PROCESS'
  const piecesNow = pieces.map((p) => ({ p, n: Number(pieceQty[pk(p)] || 0), left: Math.max(0, p.qty - p.onOrders) }))
  const piecesTotal = piecesNow.reduce((t, x) => t + x.n, 0)
  const leftTotal = piecesNow.reduce((t, x) => t + x.left, 0)
  const moTotal = piecesNow.reduce((t, x) => t + x.p.qty, 0)
  const onOthers = piecesNow.reduce((t, x) => t + x.p.onOrders, 0)
  // More than the MO makes across its orders: said, not refused (owner, 2 Jan 2027).
  const overPieces = piecesNow.filter((x) => x.n + x.p.onOrders > x.p.qty)
  /** What the BOM needs of a material for these pieces: its share of the MO's need, never more than is left to request. */
  const bomOf = (r: (typeof rows)[number], total: number) => (moTotal > 0 ? Math.min(r.ask, r3((r.required * total) / moTotal)) : r.ask)
  /** Pieces typed: each ticked material not changed by hand follows the BOM; one changed by hand stays, and is said. */
  const setPiece = (key: string, v: string) => {
    const next = { ...pieceQty, [key]: v }
    setPieceQty(next)
    setPiecesTouched(true)
    if (moTotal <= 0) return
    const total = pieces.reduce((t, p) => t + Number(next[pk(p)] || 0), 0)
    setPicked((cur) =>
      Object.fromEntries(
        Object.entries(cur).map(([id, q]) => {
          const r = open.find((x) => x.l.id === id)
          return [id, r && !handSet.has(id) ? String(bomOf(r, total)) : q]
        }),
      ),
    )
    if (handSet.size) setPiecesAfterHand(true)
  }
  const offBom = showPieces && piecesAfterHand ? chosen.filter((r) => handSet.has(r.l.id) && Math.abs(r.qty - bomOf(r, piecesTotal)) > 0.0005) : []
  const resetToBom = () => {
    setPicked((cur) => ({ ...cur, ...Object.fromEntries(chosen.map((r) => [r.l.id, String(bomOf(r, piecesTotal))])) }))
    setHandSet(new Set())
    setPiecesAfterHand(false)
  }
  const blockedWhy =
    showPieces && piecesTotal <= 0
      ? 'Type how many pieces this job worker makes, under What must come back.'
      : mo?.status === 'DRAFT'
      ? `Release ${mo.moNumber} first: nothing goes out for a draft order.`
      : !jobWorkerId
        ? 'Pick the job worker it goes to.'
        : !open.length
          ? rows.some((r) => r.owed > 0)
            ? 'Everything still to send is on a request already. Edit that request to change it.'
            : 'Nothing is left to send for this process.'
          : !chosen.length
            ? 'Tick at least one material to send.'
            : bad?.over
              ? `${bad.l.item.name.trim()}: only ${fmt(bad.ask)} ${bad.unit} is left to request.`
              : bad
                ? `${bad.l.item.name.trim()}: type how much goes, or untick it.`
                : ''

  const toggle = (id: string, ask: number) => {
    setPicked((p) => {
      const next = { ...p }
      if (next[id] !== undefined) delete next[id]
      else next[id] = String(ask)
      return next
    })
  }
  const toggleAll = () => {
    setPicked(allOn ? {} : Object.fromEntries(open.map((r) => [r.l.id, picked[r.l.id] ?? String(r.ask)])))
  }

  const request = async () => {
    if (busy || !target) return
    if (blockedWhy) {
      setTried(true)
      return setError(blockedWhy)
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: { id: string } }>(`/production/orders/${moId}/job-work-out/request`, {
        target: target.key,
        jobWorkerId,
        notes: notes.trim() || null,
        lines: chosen.map((r) => ({ key: r.l.id, qty: r.qty })),
        // Left out unchanged: the server takes what no other order has, as shown.
        ...(showPieces && piecesTouched ? { outputs: piecesNow.filter((x) => x.n > 0).map((x) => ({ moLineId: x.p.moLineId, sizeId: x.p.sizeId, qty: x.n })) } : {}),
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      router.push(`/inventory/job-work/orders/${res.data.id}?asked=1`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not raise the request.')
      setBusy(false)
    }
  }

  const num = 'whitespace-nowrap text-right text-sm tabular-nums'
  return (
    <FormFrame
      icon={ClipboardList}
      title="Request Job Work Out"
      subtitle={mo ? `${mo.moNumber}${target ? ` · ${target.process}` : ''}` : 'Ask the store to send this order’s materials to the job worker'}
      width="max-w-6xl"
      primaryInHeader={false}
      onClose={onClose}
      busy={busy}
      error={error}
      footerNote={
        tried && blockedWhy ? (
          <span className="warn-text">{blockedWhy}</span>
        ) : (
          'The store approves it on Inventory → Job Work Out, then scans and sends it, in one lot or on several challans.'
        )
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void request()} disabled={busy || loading || !target} data-jwo-request-send>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Request
          {chosen.length ? ` ${chosen.length} ${chosen.length === 1 ? 'material' : 'materials'}` : ''}
        </button>
      }
    >
      <div className="space-y-4" data-jwo-request>
        {loading && !data ? (
          <div className="skeleton h-24 w-full rounded-lg" />
        ) : !data ? null : !target ? (
          <p className="text-sm">Nothing on {mo?.moNumber ?? 'this order'} is done outside.</p>
        ) : (
          <>
            <Section icon={Factory} title="Work and job worker">
              <div className="space-y-3">
                {data.targets.length > 1 && (
                  <div className="flex flex-wrap gap-2" role="tablist" aria-label="Outside process">
                    {data.targets.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        role="tab"
                        aria-selected={t.key === target.key}
                        className={`rounded-lg border px-3 py-2 text-left text-sm transition-colors ${t.key === target.key ? 'border-primary bg-primary/10 text-foreground' : 'border-border hover:bg-secondary/60 text-muted-foreground'}`}
                        onClick={() => t.key !== target.key && void read(t.key)}
                        disabled={busy}
                        data-jwo-request-target={t.key}
                      >
                        <span className="block font-semibold">{t.process}</span>
                        <span className="block text-xs">{t.jobWorker?.name ?? 'Job worker not named'}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="grid items-start gap-4 md:grid-cols-2">
                  {/* What the job worker does: the stages as steps, and what it costs. */}
                  <div className="border-border bg-secondary/40 rounded-lg border p-3">
                    <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{target.complete ? 'Complete outsource' : 'Outside process'}</div>
                    <div className="mt-2 flex flex-wrap items-center gap-1">
                      {(target.complete && target.stages.length ? target.stages : [target.process]).map((s, i) => (
                        <span key={`${s}-${i}`} className="inline-flex items-center gap-1">
                          {i > 0 && <ChevronRight size={13} className="text-muted-foreground" aria-hidden />}
                          <span className="border-border bg-card text-foreground rounded-md border px-2 py-0.5 text-xs font-medium">{s}</span>
                        </span>
                      ))}
                    </div>
                    {target.rate != null && mo && (
                      <div className="text-muted-foreground mt-2.5 text-xs">
                        {formatRupees(target.rate)}/pc × {fmt(mo.totalPlannedQty)} pcs ={' '}
                        <b className="text-foreground font-semibold">{formatRupees(target.rate * mo.totalPlannedQty)}</b>
                      </div>
                    )}
                  </div>
                  <div className="space-y-3">
                    <label className="block min-w-0">
                      <span className="form-label">Job worker</span>
                      <select
                        className={`form-input ${tried && !jobWorkerId ? 'border-accent' : ''}`}
                        value={jobWorkerId}
                        onChange={(e) => setJobWorkerId(e.target.value)}
                        aria-label="Job worker"
                        data-jwo-request-worker
                      >
                        <option value="">Pick the job worker</option>
                        {data.jobWorkers.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                            {w.id === target.jobWorker?.id ? ' (on the order)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="form-label">Note for the store</span>
                      <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="Optional" />
                    </label>
                  </div>
                </div>
              </div>
            </Section>

            {showPieces && (
              <Section
                icon={Shirt}
                title="What must come back"
                actions={
                  <span className="text-muted-foreground text-xs" data-jwo-request-pieces-total>
                    {piecesTotal.toLocaleString('en-IN')} of {moTotal.toLocaleString('en-IN')} pieces{onOthers > 0 ? ` · ${onOthers.toLocaleString('en-IN')} on other orders` : ''}
                  </span>
                }
              >
                <p className="text-muted-foreground mb-3 text-sm">
                  The pieces this job worker makes, by colour and size. An MO split between job workers: each order lists only its own.
                </p>
                <div className="-mx-4 -mb-3.5 overflow-x-auto">
                  <table className="data-table w-full" data-jwo-request-pieces>
                    <thead>
                      <tr>
                        <th>Colour</th>
                        <th>Size</th>
                        <th style={{ textAlign: 'right' }}>In the MO</th>
                        <th style={{ textAlign: 'right' }}>On other orders</th>
                        <th style={{ textAlign: 'right', width: '11rem' }}>This job worker</th>
                      </tr>
                    </thead>
                    <tbody>
                      {piecesNow.map(({ p, n }) => (
                        <tr key={pk(p)} data-jwo-request-piece={`${p.color}|${p.size ?? ''}`}>
                          <td className="text-sm">
                            {p.color} <span className="text-muted-foreground font-mono text-[11px]">{p.style}</span>
                          </td>
                          <td className="text-sm">{p.size ?? '—'}</td>
                          <td className={num}>{p.qty.toLocaleString('en-IN')}</td>
                          <td className={num}>{p.onOrders > 0 ? p.onOrders.toLocaleString('en-IN') : <span className="text-muted-foreground">—</span>}</td>
                          <td>
                            <StepInput
                              className={`form-input h-8 text-right text-sm tabular-nums ${n + p.onOrders > p.qty ? 'border-accent' : ''}`}
                              value={pieceQty[pk(p)] ?? ''}
                              placeholder="0"
                              onValueChange={(v) => setPiece(pk(p), v)}
                              aria-label={`${p.color} ${p.size ?? ''} pieces`}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {overPieces.length > 0 && (
                  <p className="warn-text mt-5 text-xs" data-jwo-request-pieces-over>
                    More than the MO makes across its job work orders: {overPieces.map((x) => `${x.p.color}${x.p.size ? ` ${x.p.size}` : ''} ${x.n + x.p.onOrders} of ${x.p.qty}`).join(', ')}. It can still be requested.
                  </p>
                )}
              </Section>
            )}

            <Section
              icon={Package}
              title="Materials to send"
              actions={
                rows.length ? (
                  <span className="text-muted-foreground text-xs" data-jwo-request-count>
                    {chosen.length} of {open.length} picked
                  </span>
                ) : undefined
              }
            >
              {!rows.length ? (
                <p className="flex items-start gap-2 text-sm">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" /> No material of {mo?.moNumber} is for {target.process}. Check the BOM.
                </p>
              ) : (
                <>
                  <p className="text-muted-foreground mb-3 text-sm">
                    Tick what goes now and how much. Leave out what is not ready: it can be asked for later, on the same request. What an open request asks already is not asked again.
                  </p>
                  <BomMismatchNotice
                    pieces={piecesTotal}
                    rows={offBom.map((r) => ({ key: r.l.id, name: r.l.item.name.trim(), unit: r.unit, typed: r.qty, bom: bomOf(r, piecesTotal) }))}
                    onReset={resetToBom}
                  />
                  <div className="-mx-4 -mb-3.5 overflow-x-auto">
                    <table className="data-table w-full table-fixed" data-jwo-request-lines>
                      <colgroup>
                        <col style={{ width: '3rem' }} />
                        <col />
                        <col style={{ width: '9.5rem' }} />
                        <col style={{ width: '7.5rem' }} />
                        <col style={{ width: '8rem' }} />
                        {anyOnRequest && <col style={{ width: '8rem' }} />}
                        <col style={{ width: '8rem' }} />
                        <col style={{ width: '10rem' }} />
                      </colgroup>
                      <thead>
                        <tr>
                          <th>
                            <input
                              type="checkbox"
                              className="accent-primary h-4 w-4 align-middle"
                              checked={allOn}
                              ref={(el) => {
                                if (el) el.indeterminate = someOn
                              }}
                              onChange={toggleAll}
                              disabled={!open.length || busy}
                              aria-label={allOn ? 'Untick every material' : 'Tick every material'}
                              data-jwo-request-all
                            />
                          </th>
                          <th>Material</th>
                          <th>Whose</th>
                          <th style={{ textAlign: 'right' }}>Needed</th>
                          <th style={{ textAlign: 'right' }} title="Sent already, or asked for on a requisition for our floor">
                            Sent · on req.
                          </th>
                          {anyOnRequest && (
                            <th style={{ textAlign: 'right' }} title="On the open request, not sent yet">
                              On request
                            </th>
                          )}
                          <th style={{ textAlign: 'right' }} title="Still to send, less what an open request asks already">
                            Still to request
                          </th>
                          <th style={{ textAlign: 'right' }}>Request now</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => {
                          const theirs = r.l.ownership === 'CUSTOMER_OWNED'
                          const done = r.ask <= 0
                          return (
                            <tr key={r.l.id} className={done ? 'opacity-60' : r.on ? 'bg-primary/5' : undefined} data-jwo-request-line={r.l.item.code}>
                              <td>
                                <input
                                  type="checkbox"
                                  className="accent-primary h-4 w-4 align-middle"
                                  checked={r.on}
                                  disabled={done || busy}
                                  onChange={() => toggle(r.l.id, r.ask)}
                                  aria-label={`Send ${r.l.item.name.trim()}`}
                                  data-jwo-request-pick={r.l.item.code}
                                />
                              </td>
                              <td className="min-w-0 text-sm">
                                <span className="block truncate" title={r.l.item.name.trim()}>
                                  {r.l.item.name.trim()}
                                </span>
                                <span className="text-muted-foreground block font-mono text-[11px]">{r.l.item.code}</span>
                              </td>
                              <td>
                                <span
                                  className={`inline-block max-w-full truncate rounded-full px-2 py-0.5 text-xs font-medium ${theirs ? 'bg-violet-500/10 text-violet-700 dark:text-violet-300' : 'bg-secondary text-muted-foreground'}`}
                                  title={theirs ? `${r.l.ownerCustomer?.name ?? 'Customer'}'s material` : 'Our own'}
                                >
                                  {theirs ? `${r.l.ownerCustomer?.name ?? 'Customer'}'s` : 'Ours'}
                                </span>
                              </td>
                              <td className={num}>
                                {fmt(r.required)} <span className="text-muted-foreground text-xs">{r.unit}</span>
                              </td>
                              <td className={num}>{fmt(r.gone)}</td>
                              {anyOnRequest && <td className={num}>{r.onRequest > 0 ? fmt(r.onRequest) : <span className="text-muted-foreground">—</span>}</td>}
                              <td className={`${num} ${done ? 'text-muted-foreground' : 'font-semibold'}`} data-jwo-request-left={r.l.item.code}>
                                {done ? (r.owed <= 0 ? 'Sent in full' : 'All on request') : fmt(r.ask)}
                              </td>
                              <td>
                                {done ? null : r.on ? (
                                  <div className="flex items-center justify-end gap-1.5">
                                    <StepInput
                                      decimals
                                      className={`form-input h-8 text-right text-sm tabular-nums ${r.over || (tried && r.empty) ? 'border-accent' : ''}`}
                                      value={picked[r.l.id] ?? ''}
                                      max={r.ask}
                                      placeholder="0"
                                      onValueChange={(v) => {
                                        setHandSet((h) => new Set(h).add(r.l.id))
                                        setPicked((p) => ({ ...p, [r.l.id]: v }))
                                      }}
                                      aria-label={`${r.l.item.name.trim()} to send now`}
                                      data-jwo-request-qty={r.l.item.code}
                                    />
                                    <span className="text-muted-foreground w-8 shrink-0 truncate text-xs">{r.unit}</span>
                                  </div>
                                ) : (
                                  <span className="text-muted-foreground block text-right text-xs">Not now</span>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Section>
          </>
        )}
      </div>
    </FormFrame>
  )
}
