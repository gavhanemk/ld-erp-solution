'use client'

import { useCallback, useEffect, useState } from 'react'
import { CalendarClock, ClipboardList, Loader2, Lock, Package, Save, Shirt, Trash2, Undo2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { BASIS_WORDS, rateText, type RateBasis } from '@/components/inventory/jobWorkOrders/orderTypes'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { BomMismatchNotice } from './BomMismatch'

/*
 * Edit a Job Work Out request until it is sent (owner, 2 Jan 2027: "the request is editable until sent"). Each line
 * nothing has gone on can be changed or taken off; a line something has gone on is locked at what went (it can grow,
 * never go below). A line the order no longer needs comes off on save. Saved on the same JWO number. Adding a
 * material is Request Job Work Out, which tops this request up. Its due back and rate are changed here too (owner,
 * 2 Jan 2027: one button on an MO's request, not Amend and Edit request), by Amend's own rules for the rate.
 */

const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '')
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

interface EditLine {
  key: string
  item: { id: string; code: string; name: string; unit: string; places: number }
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  owner: string | null
  planned: number
  sent: number
  /** What the BOM needs of it for the MO's pieces of this work. */
  required: number | null
  max: number
  locked: boolean
  stale: boolean
}
interface EditData {
  order: { id: string; orderNumber: string; status: string; expectedBy: string | null; rate: number | null; rateBasis: RateBasis; createdById: string; workType: string | null }
  target: { key: string; process: string }
  lines: EditLine[]
  /** What must come back, by colour and size: asked on this order, and on the MO's other orders for this work (Part A). */
  pieces: Array<{ moLineId: string; sizeId: string | null; style: string; color: string; size: string | null; qty: number; asked: number; others: number }>
}
const pk = (p: { moLineId: string; sizeId: string | null }) => `${p.moLineId}|${p.sizeId ?? ''}`

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function EditJobWorkOutRequestDialog({ moId, orderId, onClose, onSaved }: { moId: string; orderId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [data, setData] = useState<EditData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  // Each line's quantity as typed; a line taken off is left out.
  const [qty, setQty] = useState<Record<string, string>>({})
  // Its due back and a new rate, as Amend had them.
  const [expectedBy, setExpectedBy] = useState('')
  const [rate, setRate] = useState('')
  const [rateReason, setRateReason] = useState('')
  const [rateFrom, setRateFrom] = useState(todayIst())
  const mayChangeRate = can('purchase', 'approve')
  // What must come back from this job worker (Part A): sent only when changed here.
  const [pieceQty, setPieceQty] = useState<Record<string, string>>({})
  const [piecesTouched, setPiecesTouched] = useState(false)

  const read = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ data: EditData }>(`/production/orders/${moId}/job-work-out/request/${orderId}`, { fresh: true })
      setData(res.data)
      setQty(Object.fromEntries(res.data.lines.filter((l) => !l.stale).map((l) => [l.key, String(l.planned)])))
      setExpectedBy(day(res.data.order.expectedBy))
      setPieceQty(Object.fromEntries(res.data.pieces.map((x) => [pk(x), String(x.asked)])))
      setPiecesTouched(false)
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
  // The pieces changed here (Part A point 10): materials that no longer match the BOM for them are said, with Reset.
  const pieceTotal = (data?.pieces ?? []).reduce((t, x) => t + Number(pieceQty[pk(x)] || 0), 0)
  const moTotal = (data?.pieces ?? []).reduce((t, x) => t + x.qty, 0)
  const bomOf = (l: EditLine) => (l.required == null || moTotal <= 0 ? null : Math.min(l.max, Math.max(l.sent, Math.round(((l.required * pieceTotal) / moTotal) * 1000) / 1000)))
  const offBom = piecesTouched && data?.order.workType !== 'FABRIC_PROCESS' ? kept.filter((r) => bomOf(r.l) != null && Math.abs(r.n - bomOf(r.l)!) > 0.0005) : []
  const resetToBom = () => setQty((p) => ({ ...p, ...Object.fromEntries(kept.map((r) => [r.l.key, String(bomOf(r.l) ?? r.n)])) }))
  // Only an order that already had a rate asks from when: one without takes it on everything.
  const asksFrom = rate !== '' && data?.order.rate != null
  const rateWhy =
    rate === ''
      ? ''
      : !(Number(rate) > 0)
        ? 'A rate is more than zero.'
        : rateReason.trim().length < 5
          ? 'Say why the rate is changing — one line is enough.'
          : asksFrom && !rateFrom
            ? 'Pick the day the new rate starts.'
            : asksFrom && rateFrom > todayIst()
              ? 'A new rate starts today at the latest.'
              : ''
  const blockedWhy = rateWhy
    ? rateWhy
    : !kept.length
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
      const res = await api.patch<{ message: string }>(`/production/orders/${moId}/job-work-out/request/${orderId}`, {
        lines: kept.map((r) => ({ key: r.l.key, qty: r.n })),
        ...(expectedBy !== day(data.order.expectedBy) ? { expectedBy: expectedBy || null } : {}),
        ...(rate !== '' ? { rate: Number(rate), rateReason: rateReason.trim(), ...(asksFrom ? { rateFrom } : {}) } : {}),
        ...(piecesTouched ? { outputs: data.pieces.map((x) => ({ moLineId: x.moLineId, sizeId: x.sizeId, qty: Number(pieceQty[pk(x)] || 0) })).filter((x) => x.qty > 0) } : {}),
      })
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
          <div className="space-y-4">
          <Section icon={CalendarClock} title="Due back and rate">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4" data-jwo-edit-terms>
              <label className="block space-y-1">
                <span className="form-label">Due back</span>
                <input type="date" className="form-input" value={expectedBy} onChange={(e) => setExpectedBy(e.target.value)} aria-label="Due back" data-jwo-edit-due />
              </label>
              <div>
                <span className="form-label">Rate now</span>
                <p className="pt-2 text-sm">{data.order.rate == null ? <span className="badge-warning">No rate</span> : (rateText(data.order.rate, data.order.rateBasis) ?? '—')}</p>
              </div>
              {mayChangeRate ? (
                <>
                  <label className="block space-y-1">
                    <span className="form-label">New rate (₹ {BASIS_WORDS[data.order.rateBasis]})</span>
                    <StepInput className={`form-input ${tried && rateWhy && !(Number(rate) > 0) ? 'border-accent' : ''}`} value={rate} step={0.25} onValueChange={setRate} placeholder="Leave blank to keep" aria-label="New rate" data-jwo-edit-rate />
                  </label>
                  <label className="block space-y-1">
                    <span className="form-label">Why it changes</span>
                    <input
                      className={`form-input ${tried && rate !== '' && rateReason.trim().length < 5 ? 'border-accent' : ''}`}
                      value={rateReason}
                      maxLength={300}
                      onChange={(e) => setRateReason(e.target.value)}
                      placeholder={rate === '' ? 'Only with a new rate' : 'New rate agreed for the festive run'}
                      aria-label="Why the rate changes"
                    />
                  </label>
                  {asksFrom && (
                    <label className="block space-y-1">
                      <span className="form-label">New rate from</span>
                      <input type="date" className="form-input" value={rateFrom} max={todayIst()} onChange={(e) => setRateFrom(e.target.value)} aria-label="New rate from" />
                      <span className="text-muted-foreground block text-xs">Pieces passed before this day keep the old rate.</span>
                    </label>
                  )}
                  <p className="text-muted-foreground text-xs md:col-span-4">Only someone who may approve purchases changes a rate, and never on an order they made.</p>
                </>
              ) : (
                <p className="text-muted-foreground self-end pb-2 text-xs md:col-span-2">To change the rate, ask someone who may approve purchases.</p>
              )}
            </div>
          </Section>
          {data.pieces.length > 0 && (
            <Section icon={Shirt} title="What must come back">
              <div className="-mx-4 -mb-3.5 overflow-x-auto">
                <table className="data-table w-full" data-jwo-edit-pieces>
                  <thead>
                    <tr>
                      <th>Colour</th>
                      <th>Size</th>
                      <th style={{ textAlign: 'right' }}>In the MO</th>
                      <th style={{ textAlign: 'right' }}>On other orders</th>
                      <th style={{ textAlign: 'right', width: '10rem' }}>This order</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.pieces.map((x) => {
                      const n = Number(pieceQty[pk(x)] || 0)
                      return (
                        <tr key={pk(x)}>
                          <td className="text-sm">
                            {x.color} <span className="text-muted-foreground font-mono text-[11px]">{x.style}</span>
                          </td>
                          <td className="text-sm">{x.size ?? '—'}</td>
                          <td className={num}>{x.qty.toLocaleString('en-IN')}</td>
                          <td className={num}>{x.others > 0 ? x.others.toLocaleString('en-IN') : <span className="text-muted-foreground">—</span>}</td>
                          <td>
                            <StepInput
                              className={`form-input h-8 text-right text-sm tabular-nums ${n + x.others > x.qty ? 'border-accent' : ''}`}
                              value={pieceQty[pk(x)] ?? ''}
                              placeholder="0"
                              onValueChange={(v) => {
                                setPieceQty((q) => ({ ...q, [pk(x)]: v }))
                                setPiecesTouched(true)
                              }}
                              aria-label={`${x.color} ${x.size ?? ''} pieces`}
                            />
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {data.pieces.some((x) => Number(pieceQty[pk(x)] || 0) + x.others > x.qty) && (
                <p className="warn-text mt-5 text-xs">More than the MO makes across its job work orders. It can still be saved; the save says by how much.</p>
              )}
            </Section>
          )}
          <Section icon={Package} title="Materials on the request">
            <p className="text-muted-foreground mb-3 text-sm">Change what a line asks, or take it off. A line something has gone on cannot ask less than what went.</p>
            <BomMismatchNotice pieces={pieceTotal} rows={offBom.map((r) => ({ key: r.l.key, name: r.l.item.name.trim(), unit: r.l.item.unit, typed: r.n, bom: bomOf(r.l)! }))} onReset={resetToBom} />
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
          </div>
        )}
      </div>
    </FormFrame>
  )
}
