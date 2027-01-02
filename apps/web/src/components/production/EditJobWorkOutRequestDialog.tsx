'use client'

import { useCallback, useEffect, useState } from 'react'
import { ClipboardList, Loader2, Lock, Package, Save, Trash2, Undo2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'

/*
 * Edit a Job Work Out request until it is sent (owner, 2 Jan 2027: "the request is editable until sent"). Each line
 * nothing has gone on can be changed or taken off; a line something has gone on is locked at what went (it can grow,
 * never go below). A line the order no longer needs comes off on save. Saved on the same JWO number. Adding a
 * material is Request Job Work Out, which tops this request up.
 */

interface EditLine {
  key: string
  item: { id: string; code: string; name: string; unit: string; places: number }
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  owner: string | null
  planned: number
  sent: number
  max: number
  locked: boolean
  stale: boolean
}
interface EditData {
  order: { id: string; orderNumber: string; status: string }
  target: { key: string; process: string }
  lines: EditLine[]
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function EditJobWorkOutRequestDialog({ moId, orderId, onClose, onSaved }: { moId: string; orderId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [data, setData] = useState<EditData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  // Each line's quantity as typed; a line taken off is left out.
  const [qty, setQty] = useState<Record<string, string>>({})

  const read = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ data: EditData }>(`/production/orders/${moId}/job-work-out/request/${orderId}`, { fresh: true })
      setData(res.data)
      setQty(Object.fromEntries(res.data.lines.filter((l) => !l.stale).map((l) => [l.key, String(l.planned)])))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read the request.')
    } finally {
      setLoading(false)
    }
  }, [moId, orderId])
  useEffect(() => {
    void read()
  }, [read])

  const rows = (data?.lines ?? []).map((l) => {
    const on = !l.stale && qty[l.key] !== undefined
    const n = Number(qty[l.key] || 0)
    return { l, on, n, below: on && n < l.sent - 1e-9, over: on && n > l.max + 1e-9, empty: on && !(n > 0) }
  })
  const kept = rows.filter((r) => r.on)
  const bad = kept.find((r) => r.below || r.over || r.empty)
  const blockedWhy = !kept.length
    ? `Nothing would be left on ${data?.order.orderNumber ?? 'it'}. Cancel the request instead.`
    : bad?.below
      ? `${bad.l.item.name.trim()}: ${fmt(bad.l.sent)} ${bad.l.item.unit} has gone already, so it cannot ask less.`
      : bad?.over
        ? `${bad.l.item.name.trim()}: at most ${fmt(bad.l.max)} ${bad.l.item.unit} (what the order still needs).`
        : bad
          ? `${bad.l.item.name.trim()}: type how much it asks, or take it off.`
          : ''

  const save = async () => {
    if (busy || !data) return
    if (blockedWhy) {
      setTried(true)
      return setError(blockedWhy)
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.patch<{ message: string }>(`/production/orders/${moId}/job-work-out/request/${orderId}`, { lines: kept.map((r) => ({ key: r.l.key, qty: r.n })) })
      onSaved(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the request.')
      setBusy(false)
    }
  }

  const num = 'whitespace-nowrap text-right text-sm tabular-nums'
  return (
    <FormFrame
      icon={ClipboardList}
      title={data ? `Edit request ${data.order.orderNumber}` : 'Edit request'}
      subtitle={data ? data.target.process : 'What the request asks the store to send'}
      width="max-w-4xl"
      primaryInHeader={false}
      onClose={onClose}
      busy={busy}
      error={error}
      footerNote={tried && blockedWhy ? <span className="warn-text">{blockedWhy}</span> : 'Saved on the same number. To add a material, use Request Job Work Out: it adds to this request.'}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy || loading || !data} data-jwo-edit-save>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save request
        </button>
      }
    >
      <div data-jwo-edit>
        {loading && !data ? (
          <div className="skeleton h-24 w-full rounded-lg" />
        ) : !data ? null : (
          <Section icon={Package} title="Materials on the request">
            <p className="text-muted-foreground mb-3 text-sm">Change what a line asks, or take it off. A line something has gone on cannot ask less than what went.</p>
            <div className="-mx-4 -mb-3.5 overflow-x-auto">
              <table className="data-table w-full table-fixed" data-jwo-edit-lines>
                <colgroup>
                  <col />
                  <col style={{ width: '9.5rem' }} />
                  <col style={{ width: '7.5rem' }} />
                  <col style={{ width: '8rem' }} />
                  <col style={{ width: '10rem' }} />
                  <col style={{ width: '3.5rem' }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Material</th>
                    <th>Whose</th>
                    <th style={{ textAlign: 'right' }}>Sent</th>
                    <th style={{ textAlign: 'right' }} title="What it asks now, plus what the order still has to request">
                      Up to
                    </th>
                    <th style={{ textAlign: 'right' }}>Asks</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const theirs = r.l.ownership === 'CUSTOMER_OWNED'
                    return (
                      <tr key={r.l.key} className={r.l.stale || !r.on ? 'opacity-60' : undefined} data-jwo-edit-line={r.l.item.code}>
                        <td className="min-w-0 text-sm">
                          <span className={`block truncate ${r.l.stale ? 'line-through' : ''}`} title={r.l.item.name.trim()}>
                            {r.l.item.name.trim()}
                          </span>
                          <span className="text-muted-foreground block font-mono text-[11px]">{r.l.item.code}</span>
                          {r.l.stale && (
                            <span className="warn-text block text-[11px]" data-jwo-edit-stale>
                              No longer needed on the order: comes off on save
                            </span>
                          )}
                        </td>
                        <td>
                          <span className={`inline-block max-w-full truncate rounded-full px-2 py-0.5 text-xs font-medium ${theirs ? 'badge-purple' : 'bg-secondary text-muted-foreground'}`}>
                            {theirs ? `${r.l.owner ?? 'Customer'}'s` : 'Ours'}
                          </span>
                        </td>
                        <td className={num}>
                          {r.l.sent > 0 ? (
                            <span className="inline-flex items-center gap-1" title="Something has gone on this line: it cannot ask less than this">
                              <Lock size={11} className="text-muted-foreground" /> {fmt(r.l.sent)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className={num}>
                          {r.l.stale ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            <>
                              {fmt(r.l.max)} <span className="text-muted-foreground text-xs">{r.l.item.unit}</span>
                            </>
                          )}
                        </td>
                        <td>
                          {r.l.stale ? null : r.on ? (
                            <div className="flex items-center justify-end gap-1.5">
                              <StepInput
                                decimals={r.l.item.places > 0}
                                className={`form-input h-8 text-right text-sm tabular-nums ${r.below || r.over || (tried && r.empty) ? 'border-accent' : ''}`}
                                value={qty[r.l.key] ?? ''}
                                min={r.l.sent}
                                max={r.l.max}
                                placeholder="0"
                                onValueChange={(v) => setQty((p) => ({ ...p, [r.l.key]: v }))}
                                aria-label={`${r.l.item.name.trim()} asked`}
                                data-jwo-edit-qty={r.l.item.code}
                              />
                              <span className="text-muted-foreground w-8 shrink-0 truncate text-xs">{r.l.item.unit}</span>
                            </div>
                          ) : (
                            <span className="text-muted-foreground block text-right text-xs">Taken off</span>
                          )}
                        </td>
                        <td className="text-right">
                          {r.l.stale || r.l.locked ? null : r.on ? (
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5"
                              onClick={() => setQty((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== r.l.key)))}
                              aria-label={`Take ${r.l.item.name.trim()} off`}
                              title="Take it off the request"
                              data-jwo-edit-remove={r.l.item.code}
                            >
                              <Trash2 size={14} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5"
                              onClick={() => setQty((p) => ({ ...p, [r.l.key]: String(r.l.planned) }))}
                              aria-label={`Put ${r.l.item.name.trim()} back`}
                              title="Put it back"
                            >
                              <Undo2 size={14} />
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Section>
        )}
      </div>
    </FormFrame>
  )
}
