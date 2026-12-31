'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, ClipboardList, Factory, Loader2, Send } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatRupees, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import type { ProcessLine } from '@/components/inventory/processPlan'

/*
 * An order's Job Work Out request (31 Dec 2026, the owner: "From the MO, generate a Job Work Out request for the
 * materials that need to be sent to the job worker", then "Redirect the user to Inventory → Job Work Out"). What goes
 * out and to whom, the materials it asks for, and a note; Request makes the job work order as a draft that waits for
 * the store's approval, and opens it. Asked again, the open request is brought up to date.
 */

interface Target {
  key: string
  complete: boolean
  process: string
  stages: string[]
  jobWorker: { id: string; name: string } | null
  rate: number | null
}
interface OutData {
  mo: { id: string; moNumber: string; status: string; totalPlannedQty: number } | null
  targets: Target[]
  target: Target | null
  lines: ProcessLine[]
  jobWorkers: Array<{ id: string; name: string }>
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const r3 = (v: number) => Math.round(v * 1000) / 1000

export function RequestJobWorkOutDialog({ moId, startTarget, onClose }: { moId: string; startTarget?: string | null; onClose: () => void }) {
  const router = useRouter()
  const [data, setData] = useState<OutData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [jobWorkerId, setJobWorkerId] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const requestId = useRef(newRequestId())

  const read = useCallback(
    async (key: string | null) => {
      setLoading(true)
      setError(null)
      try {
        const res = await api.get<{ data: OutData }>(`/production/orders/${moId}/job-work-out${key ? `?target=${encodeURIComponent(key)}` : ''}`, { fresh: true })
        setData(res.data)
        setJobWorkerId(res.data.target?.jobWorker?.id ?? '')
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
    const asked = Number(l.requestedQty)
    // What has gone out already, with what a requisition for our own floor asks for.
    const sent = Number(l.issuedQty)
    return { l, asked, sent, owed: r3(Math.max(0, asked - sent)), unit: l.item.uom.symbol }
  })
  const owed = rows.filter((r) => r.owed > 0)
  const blockedWhy =
    mo?.status === 'DRAFT' ? `Release ${mo.moNumber} first: nothing goes out for a draft order.` : !jobWorkerId ? 'Pick the job worker it goes to.' : !owed.length ? 'Nothing is left to send for this process.' : ''

  const request = async () => {
    if (busy || !target) return
    if (blockedWhy) return setError(blockedWhy)
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: { id: string } }>(`/production/orders/${moId}/job-work-out/request`, {
        target: target.key,
        jobWorkerId,
        notes: notes.trim() || null,
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      router.push(`/inventory/job-work/orders/${res.data.id}?asked=1`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not raise the request.')
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={ClipboardList}
      title="Request Job Work Out"
      subtitle={mo ? `${mo.moNumber}${target ? ` · ${target.process}` : ''}` : 'Ask the store to send this order’s materials to the job worker'}
      width="max-w-3xl"
      primaryInHeader={false}
      onClose={onClose}
      busy={busy}
      error={error}
      footerNote="The store approves it on Inventory → Job Work Out, then scans and sends it out."
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void request()} disabled={busy || loading || !target} data-jwo-request-send>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Request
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
            <Section icon={Factory} title="What goes out">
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
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="border-border bg-secondary/40 rounded-lg border px-3 py-2">
                    <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{target.complete ? 'Complete outsource' : 'Outside process'}</div>
                    <div className="text-foreground mt-0.5 font-semibold">{target.complete ? target.stages.join(' → ') : target.process}</div>
                    {target.rate != null && mo && (
                      <div className="text-muted-foreground text-xs">
                        {formatRupees(target.rate)}/pc × {fmt(mo.totalPlannedQty)} pcs
                      </div>
                    )}
                  </div>
                  <label className="block min-w-0">
                    <span className="form-label">Job worker</span>
                    <select className="form-input" value={jobWorkerId} onChange={(e) => setJobWorkerId(e.target.value)} aria-label="Job worker" data-jwo-request-worker>
                      <option value="">Pick the job worker</option>
                      {data.jobWorkers.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                          {w.id === target.jobWorker?.id ? ' (on the order)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            </Section>
            <Section icon={ClipboardList} title="Materials asked for">
              {!rows.length ? (
                <p className="flex items-start gap-2 text-sm">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" /> No material of {mo?.moNumber} is for {target.process}. Check the BOM.
                </p>
              ) : (
                <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
                  <table className="data-table" data-jwo-request-lines>
                    <thead>
                      <tr>
                        <th>Material</th>
                        <th>Whose</th>
                        <th style={{ textAlign: 'right' }}>Needed</th>
                        <th style={{ textAlign: 'right' }} title="Sent already, or asked for on a requisition for our floor">Sent or on a requisition</th>
                        <th style={{ textAlign: 'right' }}>Asked for now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.l.id} data-jwo-request-line={r.l.item.code}>
                          <td className="text-sm">
                            {r.l.item.name.trim()}
                            <span className="text-muted-foreground block font-mono text-[11px]">{r.l.item.code}</span>
                          </td>
                          <td className="whitespace-nowrap text-sm">{r.l.ownership === 'CUSTOMER_OWNED' ? `${r.l.ownerCustomer?.name ?? 'Customer'}'s` : 'Ours'}</td>
                          <td className="whitespace-nowrap text-right text-sm tabular-nums">
                            {fmt(r.asked)} {r.unit}
                          </td>
                          <td className="whitespace-nowrap text-right text-sm tabular-nums">{fmt(r.sent)}</td>
                          <td className={`whitespace-nowrap text-right text-sm tabular-nums ${r.owed > 0 ? 'font-semibold' : 'text-muted-foreground'}`}>
                            {fmt(r.owed)} {r.unit}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
            <label className="block">
              <span className="form-label">Note for the store</span>
              <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="Anything the store should know" />
            </label>
            {blockedWhy && <p className="warn-text text-xs">{blockedWhy}</p>}
          </>
        )}
      </div>
    </FormFrame>
  )
}
