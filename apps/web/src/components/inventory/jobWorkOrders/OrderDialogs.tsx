'use client'

import { useState } from 'react'
import { Ban, Loader2, PencilLine } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { BASIS_WORDS, itemLabel, qty, rateText, type JobWorkOrder } from './orderTypes'

/*
 * What can be done to an order after it is made (docs/15 R3, R7): amend it —
 * quantities up, or down but not below what has gone out, the due date, and
 * the rate, which only someone who may approve purchases changes, with a
 * reason, and never on an order they made — or cancel it while nothing has
 * gone out on it.
 */

const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '')
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

export function AmendOrderDialog({ order, onClose, onSaved }: { order: JobWorkOrder; onClose: () => void; onSaved: (o: JobWorkOrder, message: string) => void }) {
  const [planned, setPlanned] = useState<Record<string, string>>(Object.fromEntries(order.lines.map((l) => [l.id, String(l.plannedQty)])))
  const [expectedBy, setExpectedBy] = useState(day(order.expectedBy))
  const [rate, setRate] = useState('')
  const [rateReason, setRateReason] = useState('')
  const [rateFrom, setRateFrom] = useState(todayIst())
  // Only an order that already had a rate asks from when: one without takes it on everything.
  const asksFrom = rate !== '' && !order.needsRate
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const mayChangeRate = can('purchase', 'approve')

  const save = async () => {
    setError(null)
    const changedLines = order.lines.filter((l) => Number(planned[l.id]) !== l.plannedQty).map((l) => ({ id: l.id, plannedQty: Number(planned[l.id]) }))
    if (changedLines.some((l) => !(l.plannedQty > 0))) return setError('Every line needs a quantity above nothing. To stop a line, cancel the order and make a new one.')
    const body: Record<string, unknown> = {}
    if (changedLines.length) body.lines = changedLines
    if (expectedBy !== day(order.expectedBy)) body.expectedBy = expectedBy || null
    if (rate !== '') {
      if (!(Number(rate) > 0)) return setError('A rate is more than zero.')
      if (rateReason.trim().length < 5) return setError('Say why the rate is changing — one line is enough.')
      if (asksFrom && !rateFrom) return setError('Pick the day the new rate starts.')
      if (asksFrom && rateFrom > todayIst()) return setError('A new rate starts today at the latest.')
      body.rate = Number(rate)
      body.rateReason = rateReason.trim()
      if (asksFrom) body.rateFrom = rateFrom
    }
    if (!Object.keys(body).length) return setError('Nothing has been changed.')
    setSaving(true)
    try {
      const res = await api.post<{ data: JobWorkOrder; message: string }>(`/inventory/job-work/orders/${order.id}/amend`, body)
      onSaved(res.data, res.message)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={PencilLine}
      title={`Amend ${order.orderNumber}`}
      subtitle={`${order.jobWorker.name} · ${order.process?.name ?? ''}`}
      width="max-w-3xl"
      onClose={onClose}
      busy={saving}
      error={error}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : null} Save
        </button>
      }
    >
      <div className="space-y-5">
        <label className="block max-w-xs space-y-1">
          <span className="form-label">Due back</span>
          <input type="date" className="form-input" value={expectedBy} onChange={(e) => setExpectedBy(e.target.value)} />
        </label>
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Item</th>
                <th style={{ textAlign: 'right' }}>Current</th>
                <th style={{ textAlign: 'right' }}>New</th>
              </tr>
            </thead>
            <tbody>
              {order.lines.map((l) => (
                <tr key={l.id}>
                  <td className="text-sm">{itemLabel(l.inputItem)}</td>
                  <td className="whitespace-nowrap text-right text-sm tabular-nums">
                    {qty(l.plannedQty)} {l.inputItem.uom?.symbol}
                  </td>
                  <td className="w-40">
                    <StepInput className="form-input text-right" value={planned[l.id] ?? ''} onValueChange={(v) => setPlanned((p) => ({ ...p, [l.id]: v }))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {mayChangeRate ? (
          <div className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-secondary/40 p-3 md:grid-cols-3">
            <div>
              <span className="form-label">Rate now</span>
              <p className="text-sm">{order.needsRate ? <span className="badge-warning">No rate</span> : (rateText(order.rate, order.rateBasis) ?? '—')}</p>
            </div>
            <label className="space-y-1">
              <span className="form-label">New rate (₹ {BASIS_WORDS[order.rateBasis]})</span>
              <StepInput className="form-input" value={rate} step={0.25} onValueChange={setRate} placeholder="Leave blank to keep" />
            </label>
            <label className="space-y-1">
              <span className="form-label">Why it changes</span>
              <input className="form-input" value={rateReason} maxLength={300} onChange={(e) => setRateReason(e.target.value)} placeholder="New rate agreed for the festive run" />
            </label>
            {asksFrom ? (
              <label className="space-y-1">
                <span className="form-label">New rate from</span>
                <input type="date" className="form-input" value={rateFrom} max={todayIst()} onChange={(e) => setRateFrom(e.target.value)} />
                <span className="text-muted-foreground block text-xs">Pieces passed before this day keep the old rate.</span>
              </label>
            ) : null}
            <p className="text-muted-foreground text-xs md:col-span-3">Only someone who may approve purchases changes a rate, and never on an order they made.</p>
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">To change the rate, ask someone who may approve purchases.</p>
        )}
      </div>
    </FormFrame>
  )
}

export function CancelOrderDialog({ order, onClose, onSaved }: { order: JobWorkOrder; onClose: () => void; onSaved: (o: JobWorkOrder, message: string) => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    if (reason.trim().length < 5) return setError('Say why the order is cancelled — one line is enough.')
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ data: JobWorkOrder; message: string }>(`/inventory/job-work/orders/${order.id}/cancel`, { reason: reason.trim() })
      onSaved(res.data, res.message)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Ban}
      title={`Cancel ${order.orderNumber}`}
      subtitle="Only while nothing has gone out on it. Its number is kept."
      width="max-w-xl"
      onClose={onClose}
      busy={saving}
      error={error}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Keep it
        </button>
      }
      primary={
        <button type="button" className="btn-danger" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : null} Cancel order
        </button>
      }
    >
      <label className="block space-y-1">
        <span className="form-label">Why *</span>
        <textarea className="form-input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Buyer dropped the embroidery" />
      </label>
    </FormFrame>
  )
}
