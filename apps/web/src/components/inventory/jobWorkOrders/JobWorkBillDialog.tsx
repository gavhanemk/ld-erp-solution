'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2, Receipt } from 'lucide-react'
import { api, apiErrorMessage, currentUser } from '@/lib/api'
import { formatDate, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { inr, qtyFmt } from '@/components/dashboard/DashKit'

/*
 * Book a job worker's bill (docs/15 §15, Phase 4; R39, D8): only from their
 * unbilled charges — what passed inspection (or arrived, with no inspection)
 * at the order's rate — never for more than passed. A rate below the charge's
 * is a deduction and says why; above it, the bill waits for someone else who
 * approves purchases. The expense head, SAC, GST, TDS and the due date are
 * worked out on saving.
 */

/** Today as India's day, for a date box. */
const localDateInput = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/** Money to the paisa, for what is charged or billed (the tiles round; these do not). */
const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

interface Unbilled {
  id: string
  chargeDate: string
  orderNumber: string
  process: string | null
  item: { code: string; name: string } | null
  inspection: string | null
  receipt: string | null
  pieces: number
  unit: string
  rate: number | null
  unbilled: number
  rateMissing: boolean
}
interface Row {
  on: boolean
  qty: string
  rate: string
  reason: string
}

export function JobWorkBillDialog({ jobWorkerId, onClose, onSaved }: { jobWorkerId: string | null; onClose: () => void; onSaved: (message: string) => void }) {
  const [workers, setWorkers] = useState<Array<{ jobWorkerId: string; jobWorker: string; amount: number; rateMissing: number }>>([])
  const [worker, setWorker] = useState(jobWorkerId ?? '')
  const [charges, setCharges] = useState<Unbilled[] | null>(null)
  const [rows, setRows] = useState<Record<string, Row>>({})
  const [billNo, setBillNo] = useState('')
  const [billDate, setBillDate] = useState(localDateInput(new Date()))
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [requestId] = useState(() => newRequestId())

  useEffect(() => {
    api
      .get<{ data: { rows: Array<{ jobWorkerId: string; jobWorker: string; amount: number; rateMissing: number }> } }>('/inventory/job-work/orders/bills/not-billed', { fresh: true })
      .then((r) => setWorkers(r.data.rows))
      .catch(() => setWorkers([]))
  }, [])
  useEffect(() => {
    if (!worker) {
      setCharges(null)
      return
    }
    setCharges(null)
    api
      .get<{ data: Unbilled[] }>(`/inventory/job-work/orders/bills/unbilled?jobWorkerId=${worker}`, { fresh: true })
      .then((r) => {
        setCharges(r.data)
        // Nothing ticked to start: the clerk ticks what is on their bill.
        setRows(Object.fromEntries(r.data.map((c) => [c.id, { on: false, qty: String(c.unbilled), rate: c.rate == null ? '' : String(c.rate), reason: '' }])))
      })
      .catch((err) => setError(apiErrorMessage(err, 'Could not load their charges.')))
  }, [worker])

  const ticked = (charges ?? []).filter((c) => rows[c.id]?.on)
  const total = useMemo(() => ticked.reduce((t, c) => t + Number(rows[c.id].qty || 0) * Number(rows[c.id].rate || 0), 0), [ticked, rows])
  const missing = [
    !worker && 'the job worker',
    !billNo.trim() && 'their bill number',
    !billDate && 'the date on their bill',
    !ticked.length && 'at least one charge ticked',
    ...ticked.filter((c) => c.rate != null && Number(rows[c.id].rate) < c.rate && rows[c.id].reason.trim().length < 3).map((c) => `why ${c.orderNumber} is billed below ₹${c.rate}`),
  ].filter(Boolean) as string[]
  const above = ticked.some((c) => c.rate != null && Number(rows[c.id].rate) > c.rate)

  const set = (id: string, patch: Partial<Row>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }))
  const save = async () => {
    if (missing.length) {
      setError(`Still needed: ${missing.join(', ')}.`)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>('/inventory/job-work/orders/bills', {
        jobWorkerId: worker,
        supplierInvoiceNo: billNo.trim(),
        supplierInvoiceDate: billDate,
        notes: notes.trim() || null,
        requestId,
        lines: ticked.map((c) => ({ chargeId: c.id, qty: Number(rows[c.id].qty), rate: Number(rows[c.id].rate), reason: rows[c.id].reason.trim() || null })),
      })
      onSaved(res.message ?? 'Booked.')
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not book it.'))
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Receipt}
      title="Book job worker's bill"
      subtitle="Only from what they were charged for — what passed, at the order's rate. Never more than passed."
      width="max-w-7xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Receipt size={15} />} {above ? 'Send for approval' : 'Book bill'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={ticked.length ? `${ticked.length} ${ticked.length === 1 ? 'charge' : 'charges'} ticked · ${rupees(total)} before GST` : 'Tick the charges on their bill'}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Receipt} title="Their bill">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block min-w-0 sm:col-span-2">
            <span className="form-label">Job worker *</span>
            <SmartSelect className={`form-input ${!worker ? 'border-amber-500/60' : ''}`} value={worker} onChange={(e) => setWorker(e.target.value)} aria-label="Job worker">
              <option value="">{workers.length ? 'Pick the job worker…' : 'Nobody has anything to bill'}</option>
              {workers.map((w) => (
                <option key={w.jobWorkerId} value={w.jobWorkerId} data-sub={`${inr(w.amount)} not billed${w.rateMissing ? ` · ${w.rateMissing} waiting for a rate` : ''}`}>
                  {w.jobWorker}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block min-w-0">
            <span className="form-label">Their bill no. *</span>
            <input className={`form-input ${!billNo.trim() ? 'border-amber-500/60' : ''}`} value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="As printed on their bill" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Date on their bill *</span>
            <input type="date" className="form-input" value={billDate} max={localDateInput(new Date())} onChange={(e) => setBillDate(e.target.value)} />
          </label>
          <div className="block min-w-0">
            <span className="form-label">Booked by</span>
            <span className="form-input block cursor-default truncate bg-muted/30">{currentUser()?.name ?? 'You'}</span>
          </div>
          <label className="block min-w-0 sm:col-span-2 lg:col-span-3">
            <span className="form-label">Note</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything worth remembering about this bill" />
          </label>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">
          The expense head and SAC come from each process (or the Job Work Charges head in Settings), the GST from the SAC, TDS from their section and its limits, and the due date — for a micro or small job worker — from when the pieces passed.
        </p>
      </Section>

      <Section icon={Receipt} title="What they are billing for">
        {!worker ? (
          <p className="text-muted-foreground py-4 text-center text-xs">Pick the job worker to see what they can bill.</p>
        ) : charges == null ? (
          <p className="text-muted-foreground py-4 text-center text-xs">Loading…</p>
        ) : charges.length === 0 ? (
          <p className="text-muted-foreground py-4 text-center text-xs">Nothing to bill: charges are made when pieces pass inspection (or arrive, on an order with no inspection).</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th style={{ width: 34 }}>
                    <input
                      type="checkbox"
                      aria-label="Tick every charge that has a rate"
                      checked={charges.some((c) => !c.rateMissing) && charges.filter((c) => !c.rateMissing).every((c) => rows[c.id]?.on)}
                      onChange={(e) => setRows((r) => Object.fromEntries(Object.entries(r).map(([id, row]) => [id, { ...row, on: e.target.checked && !charges.find((c) => c.id === id)?.rateMissing }])))}
                    />
                  </th>
                  <th>Passed On</th>
                  <th>Order</th>
                  <th>Item</th>
                  <th style={{ textAlign: 'right' }}>Not Billed</th>
                  <th style={{ textAlign: 'right' }}>Order Rate</th>
                  <th style={{ textAlign: 'right', minWidth: 120 }}>Bill Quantity</th>
                  <th style={{ textAlign: 'right', minWidth: 120 }}>Bill Rate (₹)</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th style={{ minWidth: 180 }}>Why a Different Rate</th>
                </tr>
              </thead>
              <tbody>
                {charges.map((c) => {
                  const r = rows[c.id]
                  if (!r) return null
                  const rate = Number(r.rate || 0)
                  const differs = c.rate != null && r.rate !== '' && rate !== c.rate
                  const over = Number(r.qty || 0) > c.unbilled + 0.0005
                  return (
                    <tr key={c.id} className={c.rateMissing ? 'opacity-60' : undefined}>
                      <td>
                        <input type="checkbox" checked={r.on} disabled={c.rateMissing} onChange={(e) => set(c.id, { on: e.target.checked })} aria-label={`Bill ${c.orderNumber}`} />
                      </td>
                      <td className="whitespace-nowrap text-sm">{formatDate(c.chargeDate)}</td>
                      <td className="whitespace-nowrap">
                        <span className="badge-info font-mono">{c.orderNumber}</span>
                        <div className="text-muted-foreground mt-1 text-[11px]">{[c.process, c.inspection ?? c.receipt].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className="max-w-[200px] truncate text-sm" title={c.item?.name}>
                        {c.item?.name ?? '—'}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        {qtyFmt(c.unbilled)} {c.unit}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">{c.rateMissing ? <span className="badge-warning">Rate missing</span> : `₹${c.rate}`}</td>
                      <td>
                        <StepInput decimals className={`form-input text-right ${over ? 'border-red-500/60' : ''}`} value={r.qty} onValueChange={(v) => set(c.id, { qty: v })} disabled={!r.on} max={c.unbilled} aria-label="Bill quantity" />
                        {over && <span className="block text-[11px] text-red-500">Only {qtyFmt(c.unbilled)} unbilled</span>}
                      </td>
                      <td>
                        <StepInput decimals step={0.25} className="form-input text-right" value={r.rate} onValueChange={(v) => set(c.id, { rate: v })} disabled={!r.on} aria-label="Bill rate" />
                        {differs && <span className={`block text-[11px] ${rate > (c.rate ?? 0) ? 'text-amber-600' : 'text-muted-foreground'}`}>{rate > (c.rate ?? 0) ? 'Above the order: needs approval' : 'Below the order: a deduction'}</span>}
                      </td>
                      <td className="whitespace-nowrap text-right font-semibold tabular-nums">{r.on ? rupees(Number(r.qty || 0) * rate) : '—'}</td>
                      <td>
                        {differs && r.on && (
                          <input className={`form-input ${rate < (c.rate ?? 0) && r.reason.trim().length < 3 ? 'border-amber-500/60' : ''}`} value={r.reason} onChange={(e) => set(c.id, { reason: e.target.value })} placeholder={rate < (c.rate ?? 0) ? 'Why the deduction *' : 'Why higher (for the approver)'} />
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {above && <p className="mt-2 text-xs text-amber-600">A line is above the order&apos;s rate: the bill waits for approval by someone else who approves purchases, and is booked then.</p>}
      </Section>
    </FormFrame>
  )
}
