'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CheckCircle2, Loader2, Scale, Shirt } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { formatDate, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ReasonSelect } from '@/components/inventory/jobWorkOrders/InspectDialog'
import type { LossReason } from '@/components/inventory/jobWorkOrders/orderTypes'

/*
 * Settle an order's job work (job work design Part 5, 31 Dec 2026): one job worker's work on one process of the MO,
 * or its complete outsource. Per material, Sent · Used · Returned · Left to explain:
 *
 *   Used          — the pieces back × the BOM's use per piece with its waste, by size. Booked as used when saved.
 *   Left          — the clerk splits it: returned to a store of ours, consumed beyond the allowance (why), or short at
 *                   the job worker (a reason from the list; the job worker pays → a debit note is proposed).
 *
 * Consumed and short need someone who approves stock and did not send the challan. The bill (on the Service Purchase
 * Order) and the debit notes are on the job work order itself, linked from here.
 *
 * Read from GET /production/orders/:id/job-work/settle/:orderId; saved to POST the same.
 */

interface Material {
  key: string
  itemId: string
  item: { code: string; name: string; uom: string; places: number; kind: string }
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  owner: string | null
  perPiece: number
  wastePct: number
  sent: number
  used: number
  usedBooked: number
  toBook: number
  returned: number
  beyond: number
  lost: number
  stillOut: number
  leftToExplain: number
  rate: number
  leftValue: number
  overUsed: number
  notInBom: boolean
}
interface View {
  order: { id: string; orderNumber: string; process: string; complete: boolean }
  jobWorker: { id: string; name: string }
  mo: { id: string; moNumber: string; status: string }
  orders: Array<{ id: string; orderNumber: string; source: string; status: string }>
  servicePo: { id: string; poNumber: string; status: string } | null
  pieces: { planned: number; back: number; accepted: number; rejected: number; damaged: number; atQc: number; expected: number | null; expectedBy: string | null; stillToCome: number | null }
  slots: Array<{ moLineId: string; sizeId: string | null; style: string; colour: string; size: string | null; planned: number; back: number; accepted: number; rejected: number; damaged: number; atQc: number }>
  materials: Material[]
  challans: Array<{ id: string; number: string; date: string }>
  settlements: Array<{ id: string; number: string; date: string; challan: string; by: string | null; cancelled: boolean; notes: string | null }>
  reasons: LossReason[]
  stores: Array<{ id: string; code: string; name: string }>
  maySettle: boolean
  mayWriteOff: boolean
}
type Split = { returned: string; warehouseId: string; consumed: string; consumedWhy: string; lost: string; lostReasonId: string }
const NONE: Split = { returned: '', warehouseId: '', consumed: '', consumedWhy: '', lost: '', lostReasonId: '' }

const val = (s: string) => (s.trim() === '' ? 0 : Number(s))
const okQty = (s: string) => s.trim() === '' || (Number.isFinite(Number(s)) && Number(s) >= 0)
const round3 = (x: number) => Math.round(x * 1000) / 1000
const fmt = (x: number, places = 3) => x.toLocaleString('en-IN', { maximumFractionDigits: places })
const pcs = (x: number) => x.toLocaleString('en-IN')

export function MoSettleDialog({ moId, orderId, onClose, onSaved }: { moId: string; orderId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [view, setView] = useState<View | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [split, setSplit] = useState<Record<string, Split>>({})
  const [notes, setNotes] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const requestId = useRef(newRequestId())

  useEffect(() => {
    api
      .get<{ data: View }>(`/production/orders/${moId}/job-work/settle/${orderId}`, { fresh: true })
      .then((r) => setView(r.data))
      .catch((err) => setError(apiErrorMessage(err, 'Could not read the job work to settle.')))
  }, [moId, orderId])

  const of = (k: string) => split[k] ?? NONE
  const set = (k: string, patch: Partial<Split>) => setSplit((s) => ({ ...s, [k]: { ...of(k), ...patch } }))

  // What is said for each material, and what is still left after it.
  const rows = useMemo(
    () =>
      (view?.materials ?? []).map((m) => {
        const s = of(m.key)
        const said = round3(val(s.returned) + val(s.consumed) + val(s.lost))
        return { m, s, said, after: round3(m.leftToExplain - said) }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, split],
  )
  const toBook = rows.some((r) => r.m.toBook > 0)
  const said = rows.some((r) => r.said > 0)
  const problem = (() => {
    if (!view) return null
    if (!view.maySettle) return 'Settling needs the right to create stock entries.'
    for (const { m, s, after } of rows) {
      const name = m.item.name
      if (![s.returned, s.consumed, s.lost].every(okQty)) return `${name}: quantities are numbers, nothing below zero.`
      if (after < -0.0005) return `${name}: ${fmt(m.leftToExplain, m.item.places)} ${m.item.uom} is left to explain; that says more.`
      if (val(s.returned) > 0 && !s.warehouseId) return `${name}: say which store it comes back into.`
      if (val(s.consumed) > 0 && !s.consumedWhy.trim()) return `${name}: say why more was consumed than the BOM allows.`
      if (val(s.lost) > 0 && !s.lostReasonId) return `${name}: pick why it is short.`
    }
    if (!toBook && !said) return 'Nothing to settle yet: the pieces back have used what is booked, and nothing else is said.'
    return null
  })()

  async function save() {
    if (!view || problem) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/production/orders/${moId}/job-work/settle/${orderId}`, {
        requestId: requestId.current,
        notes: notes.trim() || null,
        lines: rows
          .filter((r) => r.said > 0)
          .map(({ m, s }) => ({
            key: m.key,
            returnedQty: val(s.returned) || undefined,
            warehouseId: val(s.returned) > 0 ? s.warehouseId : null,
            consumedQty: val(s.consumed) || undefined,
            consumedReason: val(s.consumed) > 0 ? s.consumedWhy.trim() : null,
            lostQty: val(s.lost) || undefined,
            lostReasonId: val(s.lost) > 0 ? s.lostReasonId : null,
          })),
      })
      requestId.current = newRequestId()
      setDone(res.message)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not settle.'))
    } finally {
      setBusy(false)
    }
  }

  const hubLink = view && (
    <Link href={`/inventory/job-work/orders/${view.order.id}`} className="btn-secondary" data-settle-hub>
      Bill and debit notes <ArrowRight size={14} />
    </Link>
  )

  if (done) {
    return (
      <FormFrame
        icon={CheckCircle2}
        title="Settled"
        subtitle={view ? `${view.mo.moNumber} · ${view.jobWorker.name}` : undefined}
        width="max-w-xl"
        primary={
          <button type="button" className="btn-primary" onClick={() => onSaved(done)} data-settle-done>
            Done
          </button>
        }
        footer={hubLink}
        onClose={() => onSaved(done)}
      >
        <p className="text-foreground text-sm" data-settled>
          {done}
        </p>
      </FormFrame>
    )
  }

  const p = view?.pieces
  return (
    <FormFrame
      icon={Scale}
      title={`Settle — ${view ? view.order.process : 'job work'}`}
      subtitle={view ? `${view.mo.moNumber} · ${view.jobWorker.name} · ${view.orders.map((o) => o.orderNumber).join(', ')}${view.servicePo ? ` · ${view.servicePo.poNumber}` : ''}` : 'Reading the job work…'}
      width="max-w-6xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy || !view || !!problem} data-settle-save>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Scale size={15} />} Settle
        </button>
      }
      footer={hubLink}
      footerNote={problem ?? 'Used is booked from the pieces back; what you split here is booked too, against the challans, oldest first.'}
      error={error}
      onClose={onClose}
      busy={busy}
    >
      {!view || !p ? (
        <div className="skeleton h-32 w-full rounded-lg" />
      ) : (
        <div className="space-y-4" data-settle>
          <Section icon={Shirt} title="Pieces back">
            <dl className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6" data-settle-pieces>
              {(
                [
                  ['Ordered', p.planned, 'Pieces this order makes'],
                  ['Back', p.back, 'Back from the job worker (rework that went back to them not counted until it returns)'],
                  ['Accepted', p.accepted, 'Passed (B-grade included)'],
                  ['Rejected · damaged', p.rejected + p.damaged, 'Rejected or damaged when checked'],
                  ['At QC', p.atQc, 'Back, waiting to be checked'],
                  ['Expected', p.expected ?? 0, p.expectedBy ? `What the material sent makes, by the BOM: ${p.expectedBy} sets it` : 'What the material sent makes, by the BOM'],
                ] as const
              ).map(([label, v, hint]) => (
                <div key={label} className="border-border bg-secondary/40 rounded-lg border px-3 py-2" title={hint} data-settle-figure={label}>
                  <dt className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{label}</dt>
                  <dd className="text-foreground mt-0.5 font-semibold tabular-nums">{pcs(v)} pcs</dd>
                </div>
              ))}
            </dl>
            {p.stillToCome != null && p.stillToCome > 0 && (
              <p className="warn-text mt-2 text-xs" data-still-to-come>
                {pcs(p.stillToCome)} pieces are still to come for the material sent. Settle now only if no more are coming.
              </p>
            )}
          </Section>

          <div className="-mx-4 overflow-x-auto">
            <table className="w-full text-sm" data-settle-materials>
              <thead className="bg-secondary text-muted-foreground text-[11px] uppercase tracking-wide">
                <tr>
                  <th className="px-4 py-2 text-left font-semibold">Material</th>
                  <th className="px-3 py-2 text-right font-semibold" title="Went out on the challans">Sent</th>
                  <th className="px-3 py-2 text-right font-semibold" title="Pieces back × the BOM's use per piece, waste included">Used</th>
                  <th className="px-3 py-2 text-right font-semibold" title="Already back, beyond the allowance, or short">Booked</th>
                  <th className="px-3 py-2 text-right font-semibold">Left to explain</th>
                  <th className="min-w-[200px] px-2 py-2 text-left font-semibold">Returned to a store</th>
                  <th className="min-w-[200px] px-2 py-2 text-left font-semibold" title="Used up in production beyond the BOM's waste">Consumed beyond</th>
                  <th className="min-w-[200px] px-2 py-2 text-left font-semibold">Short at the job worker</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ m, s, after }) => {
                  const u = m.item.uom
                  const box = (v: string, on: (v: string) => void, label: string) => (
                    <StepInput className={`form-input h-8 text-right tabular-nums ${!okQty(v) ? 'border-red-500/60' : ''}`} value={v} onValueChange={on} placeholder="0" aria-label={label} />
                  )
                  return (
                    <tr key={m.key} className="border-border border-t align-top" data-settle-material={m.item.code}>
                      <td className="px-4 py-1.5">
                        <div className="text-foreground font-medium">{m.item.name}</div>
                        <div className="text-muted-foreground text-[11px]">
                          {m.item.code}
                          {m.ownership === 'CUSTOMER_OWNED' && ` · ${m.owner ?? 'the customer'}'s`}
                          {m.perPiece > 0 && ` · ${fmt(m.perPiece, m.item.places)} ${u}/pc${m.wastePct ? ` incl. ${m.wastePct}% waste` : ''}`}
                          {m.notInBom && ' · not in the BOM for this work'}
                        </div>
                        {m.overUsed > 0 && (
                          <div className="text-destructive text-[11px]">
                            The pieces back would use {fmt(m.overUsed, m.item.places)} {u} more than was sent: check the BOM or the counts.
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">
                        {fmt(m.sent, m.item.places)} {u}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums" title={m.toBook > 0 ? `${fmt(m.toBook, m.item.places)} ${u} of it is booked when saved` : undefined}>
                        {fmt(m.used, m.item.places)} {u}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{fmt(round3(m.returned + m.beyond + m.lost), m.item.places)}</td>
                      <td className={`px-3 py-1.5 text-right font-semibold tabular-nums ${after > 0.0005 ? 'warn-text' : after < -0.0005 ? 'text-destructive' : 'text-foreground'}`} data-left={m.item.code}>
                        {fmt(Math.max(0, after), m.item.places)} {u}
                      </td>
                      <td className="space-y-1 px-2 py-1.5">
                        {box(s.returned, (v) => set(m.key, { returned: v }), `Returned ${m.item.name}`)}
                        {val(s.returned) > 0 && (
                          <SmartSelect className={`form-input ${!s.warehouseId ? 'border-amber-500/60' : ''}`} value={s.warehouseId} onChange={(e) => set(m.key, { warehouseId: e.target.value })} aria-label={`Store for ${m.item.name}`}>
                            <option value="">Into store…</option>
                            {view.stores.map((w) => (
                              <option key={w.id} value={w.id}>
                                {w.name}
                              </option>
                            ))}
                          </SmartSelect>
                        )}
                      </td>
                      <td className="space-y-1 px-2 py-1.5">
                        {box(s.consumed, (v) => set(m.key, { consumed: v }), `Consumed beyond ${m.item.name}`)}
                        {val(s.consumed) > 0 && (
                          <input className={`form-input ${!s.consumedWhy.trim() ? 'border-amber-500/60' : ''}`} value={s.consumedWhy} onChange={(e) => set(m.key, { consumedWhy: e.target.value })} placeholder="Why, e.g. shrinkage in wash" aria-label={`Why consumed ${m.item.name}`} />
                        )}
                      </td>
                      <td className="space-y-1 px-2 py-1.5">
                        {box(s.lost, (v) => set(m.key, { lost: v }), `Short ${m.item.name}`)}
                        {val(s.lost) > 0 && <ReasonSelect reasons={view.reasons} kind={m.item.kind === 'FABRIC' ? 'FABRIC' : 'PIECES'} value={s.lostReasonId} onChange={(v) => set(m.key, { lostReasonId: v })} label={`Why short ${m.item.name}`} />}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {rows.some((r) => val(r.s.consumed) > 0 || val(r.s.lost) > 0) && !view.mayWriteOff && (
            <p className="warn-text text-xs">Consumed beyond the allowance and short need someone who approves stock, other than the one who sent the challan.</p>
          )}
          <label className="block text-xs">
            <span className="form-label">Notes</span>
            <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Notes" />
          </label>
          {view.settlements.length > 0 && (
            <div className="text-muted-foreground text-xs">
              Settled before:{' '}
              {view.settlements.map((r, i) => (
                <span key={r.id} className={r.cancelled ? 'line-through' : ''}>
                  {i > 0 && ', '}
                  <span className="font-mono">{r.number}</span> ({r.challan}, {formatDate(r.date)})
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </FormFrame>
  )
}
