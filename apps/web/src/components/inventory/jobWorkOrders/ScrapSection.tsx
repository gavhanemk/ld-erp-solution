'use client'

import { useCallback, useEffect, useState } from 'react'
import { Ban, Loader2, Recycle, Save } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'

/**
 * Scrap from process loss (docs/15 §18, Phase 7; R51): what became of each
 * receipt line's process loss — back as scrap into a scrap store, sold at the
 * unit by a registered job worker, or sold from the unit on our own invoice
 * (ITC-04 Table 5C).
 */

type Disposal = 'SCRAP_BACK' | 'SOLD_BY_JOB_WORKER' | 'SOLD_BY_US'

interface ScrapEntry {
  id: string
  disposal: Disposal
  qty: number
  scrapItem: string | null
  scrapQty: number | null
  scrapUnit: string
  store: string | null
  invoiceNo: string | null
  invoiceDate: string | null
  value: number | null
  notes: string | null
  cancelled: boolean
  cancelReason: string | null
}

interface LossLine {
  returnLineId: string
  receipt: string
  date: string
  challan: string
  item: string
  unit: string
  customers: boolean
  jobWorker: { name: string; registered: boolean }
  processLoss: number
  left: number
  entries: ScrapEntry[]
}

const WORDS: Record<Disposal, string> = {
  SCRAP_BACK: 'Came back as scrap',
  SOLD_BY_JOB_WORKER: 'Sold at the unit by the job worker',
  SOLD_BY_US: 'Sold from the unit on our invoice',
}

const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function ScrapSection({ orderId }: { orderId: string }) {
  const [lines, setLines] = useState<LossLine[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [recording, setRecording] = useState<LossLine | null>(null)
  const [cancelling, setCancelling] = useState<ScrapEntry | null>(null)
  const mayCreate = can('inventory', 'create')
  const mayEdit = can('inventory', 'edit')

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ data: LossLine[] }>(`/inventory/job-work/orders/${orderId}/scrap`, { fresh: true })
      setLines(r.data)
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load the scrap.'))
    }
  }, [orderId])
  useEffect(() => void load(), [load])

  const cancel = async (e: ScrapEntry, reason: string) => {
    setBusy(e.id)
    setError(null)
    try {
      await api.post(`/inventory/job-work/orders/scrap/${e.id}/cancel`, { reason })
      setCancelling(null)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  if (!lines.length) return null
  return (
    <Section icon={Recycle} title="Scrap from process loss">
      <p className="text-muted-foreground -mt-1 mb-2 text-xs">What became of each receipt&apos;s process loss: back as scrap, or sold at the unit. Sold on our invoice, it is ITC-04 Table 5C.</p>
      {error && <p className="pb-2 text-sm text-red-400">{error}</p>}
      <div className="divide-border -mx-4 -mb-3.5 divide-y">
        {lines.map((l) => (
          <div key={l.returnLineId} className="px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-mono text-xs font-semibold text-teal-400">{l.receipt}</span> <span className="text-muted-foreground text-xs">{formatDate(l.date)} · on {l.challan}</span> · {l.item}: process loss{' '}
                <span className="tabular-nums">
                  {qty(l.processLoss)} {l.unit}
                </span>
                {l.left > 0.0005 && l.left < l.processLoss && <span className="text-muted-foreground text-xs"> · {qty(l.left)} not yet accounted for</span>}
              </span>
              {mayCreate && !l.customers && l.left > 0.0005 && (
                <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setRecording(l)}>
                  <Recycle size={13} /> Record
                </button>
              )}
              {l.customers && <span className="text-muted-foreground text-xs">A customer&apos;s material: settled with them</span>}
            </div>
            {l.entries.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs">
                {l.entries.map((e) => (
                  <li key={e.id} className={`flex flex-wrap items-center justify-between gap-2 ${e.cancelled ? 'opacity-60' : ''}`}>
                    <span>
                      {WORDS[e.disposal]}: {qty(e.qty)} {l.unit}
                      {e.disposal === 'SCRAP_BACK' && e.scrapItem ? ` — ${qty(e.scrapQty ?? 0)} ${e.scrapUnit} of ${e.scrapItem} into ${e.store}` : ''}
                      {e.invoiceNo ? ` — invoice ${e.invoiceNo}${e.invoiceDate ? ` of ${formatDate(e.invoiceDate)}` : ''}` : ''}
                      {e.value != null ? `, ₹${e.value.toLocaleString('en-IN', { minimumFractionDigits: 2 })}` : ''}
                      {e.cancelled ? ` · cancelled${e.cancelReason ? `: ${e.cancelReason}` : ''}` : ''}
                    </span>
                    {mayEdit && !e.cancelled && (
                      <button type="button" className="btn-ghost h-6 px-2 text-xs" disabled={busy === e.id} onClick={() => setCancelling(e)}>
                        {busy === e.id ? <Loader2 size={12} className="animate-spin" /> : <Ban size={12} />} Take back
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
      {cancelling && <CancelScrapDialog entry={cancelling} busy={busy === cancelling.id} error={error} onClose={() => setCancelling(null)} onCancel={(reason) => void cancel(cancelling, reason)} />}
      {recording && (
        <ScrapDialog
          line={recording}
          onClose={() => setRecording(null)}
          onSaved={() => {
            setRecording(null)
            void load()
          }}
        />
      )}
    </Section>
  )
}

type ItemHit = { id: string; code: string; name: string; uom?: { symbol: string } | null }

function ScrapDialog({ line, onClose, onSaved }: { line: LossLine; onClose: () => void; onSaved: () => void }) {
  const [disposal, setDisposal] = useState<Disposal>('SCRAP_BACK')
  const [amount, setAmount] = useState(String(line.left))
  const [term, setTerm] = useState('')
  const [hits, setHits] = useState<ItemHit[]>([])
  const [scrapItem, setScrapItem] = useState<ItemHit | null>(null)
  const [scrapQty, setScrapQty] = useState('')
  const [invoiceNo, setInvoiceNo] = useState('')
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10))
  const [value, setValue] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The scrap item, searched as it is typed (fabric waste, cotton katran…).
  useEffect(() => {
    if (disposal !== 'SCRAP_BACK' || term.trim().length < 2) return setHits([])
    let alive = true
    const t = setTimeout(() => {
      api
        .get<{ data: ItemHit[] }>(`/masters/items?q=${encodeURIComponent(term.trim())}&limit=30&sort=name&order=asc&active=true&stockable=true`)
        .then((r) => alive && setHits(r.data))
        .catch(() => alive && setHits([]))
    }, 250)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [term, disposal])

  const n = Number(amount)
  const blocker = !(n > 0)
    ? 'Enter how much of the process loss.'
    : n > line.left + 0.0005
      ? `Only ${qty(line.left)} ${line.unit} is not yet accounted for.`
      : disposal === 'SCRAP_BACK' && (!scrapItem || !(Number(scrapQty) > 0))
        ? 'Pick the scrap item and how much of it came back.'
        : disposal === 'SOLD_BY_US' && (!invoiceNo.trim() || !invoiceDate || value === '')
          ? 'Our invoice: its number, date and taxable value.'
          : disposal === 'SOLD_BY_JOB_WORKER' && !line.jobWorker.registered
            ? `${line.jobWorker.name} is not registered for GST: it is sold on our own invoice.`
            : null

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      await api.post('/inventory/job-work/orders/scrap', {
        returnLineId: line.returnLineId,
        disposal,
        qty: n,
        ...(disposal === 'SCRAP_BACK' ? { scrapItemId: scrapItem!.id, scrapQty: Number(scrapQty) } : {}),
        ...(disposal !== 'SCRAP_BACK' ? { invoiceNo: invoiceNo.trim() || null, invoiceDate: invoiceDate || null, value: value === '' ? null : Number(value) } : {}),
        notes: notes.trim() || null,
      })
      onSaved()
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not record it.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Recycle}
      title="Scrap from process loss"
      subtitle={`${line.receipt} · ${line.item}: ${qty(line.left)} ${line.unit} not yet accounted for`}
      width="max-w-2xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <span className="warn-text">{blocker}</span> : undefined}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Recycle} title="What became of it">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className="form-label">What happened</span>
            <SmartSelect className="form-input" value={disposal} onChange={(e) => setDisposal(e.target.value as Disposal)}>
              <option value="SCRAP_BACK">{WORDS.SCRAP_BACK}</option>
              <option value="SOLD_BY_JOB_WORKER" disabled={!line.jobWorker.registered} data-sub={line.jobWorker.registered ? undefined : `${line.jobWorker.name} is not registered for GST`}>
                {WORDS.SOLD_BY_JOB_WORKER}
              </option>
              <option value="SOLD_BY_US">{WORDS.SOLD_BY_US}</option>
            </SmartSelect>
          </label>
          <label className="block">
            <span className="form-label">Of the process loss ({line.unit})</span>
            <StepInput decimals className="form-input text-right tabular-nums" value={amount} onValueChange={setAmount} aria-label="Of the process loss" />
          </label>
          {disposal === 'SCRAP_BACK' && (
            <>
              <label className="block sm:col-span-2">
                <span className="form-label">Scrap item</span>
                {scrapItem ? (
                  <div className="form-input flex items-center justify-between">
                    <span>
                      {scrapItem.name} <span className="text-muted-foreground text-xs">{scrapItem.code}</span>
                    </span>
                    <button type="button" className="text-muted-foreground text-xs underline" onClick={() => setScrapItem(null)}>
                      Change
                    </button>
                  </div>
                ) : (
                  <>
                    <input className="form-input" value={term} placeholder="Type to search: fabric waste, katran…" onChange={(e) => setTerm(e.target.value)} />
                    {hits.length > 0 && (
                      <div className="border-border bg-card mt-1 max-h-48 overflow-y-auto rounded-md border">
                        {hits.map((h) => (
                          <button key={h.id} type="button" className="hover:bg-secondary block w-full px-3 py-1.5 text-left text-sm" onClick={() => setScrapItem(h)}>
                            {h.name} <span className="text-muted-foreground text-xs">{h.code}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </label>
              <label className="block">
                <span className="form-label">How much came back{scrapItem?.uom?.symbol ? ` (${scrapItem.uom.symbol})` : ''}</span>
                <StepInput decimals className="form-input text-right tabular-nums" value={scrapQty} onValueChange={setScrapQty} aria-label="Scrap quantity" />
              </label>
              <p className="text-muted-foreground self-end text-xs">Into our scrap store (made now if there is none), at nothing: the loss is already counted.</p>
            </>
          )}
          {disposal !== 'SCRAP_BACK' && (
            <>
              <label className="block">
                <span className="form-label">{disposal === 'SOLD_BY_US' ? 'Our invoice no.' : 'Their invoice no.'}</span>
                <input className="form-input" value={invoiceNo} maxLength={50} onChange={(e) => setInvoiceNo(e.target.value)} />
              </label>
              <label className="block">
                <span className="form-label">Invoice date</span>
                <input type="date" className="form-input" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
              </label>
              <label className="block">
                <span className="form-label">Taxable value (₹)</span>
                <StepInput decimals className="form-input text-right tabular-nums" value={value} onValueChange={setValue} aria-label="Taxable value" />
              </label>
            </>
          )}
          <label className="block sm:col-span-2">
            <span className="form-label">Note</span>
            <input className="form-input" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
      </Section>
    </FormFrame>
  )
}

function CancelScrapDialog({ entry, busy, error, onClose, onCancel }: { entry: ScrapEntry; busy: boolean; error: string | null; onClose: () => void; onCancel: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  const blocker = reason.trim().length < 5 ? 'Say why, in a few words.' : null
  return (
    <FormFrame
      icon={Ban}
      title="Take back a scrap entry"
      subtitle={`${WORDS[entry.disposal]}: ${qty(entry.qty)}${entry.disposal === 'SCRAP_BACK' ? ' — the scrap leaves the scrap store again' : ''}`}
      width="max-w-lg"
      primary={
        <button type="button" className="btn-primary" disabled={busy} onClick={() => !blocker && onCancel(reason.trim())}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Ban size={15} />} Take back
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote={blocker ? <span className="warn-text">{blocker}</span> : undefined}
      error={error}
      onClose={onClose}
      busy={busy}
    >
      <Section icon={Ban} title="Why">
        <label className="block">
          <span className="form-label">Reason</span>
          <input className="form-input" value={reason} maxLength={300} autoFocus onChange={(e) => setReason(e.target.value)} />
        </label>
      </Section>
    </FormFrame>
  )
}
