'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, CheckCircle2, ClipboardCheck, History, Loader2, Lock, Plus, Scale, Shirt, Trash2, XCircle } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { everyItem } from '@/lib/items'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { Section } from '@/components/purchase/Section'
import { JOB_WORK_TYPE_HINTS, JOB_WORK_TYPE_WORDS } from './MustComeBack'
import { itemLabel, qty, type JobWorkType } from './orderTypes'

/*
 * Part F (owner, 2 Jan 2027): the job work orders from before Part A, filled in by hand before the new Receive screen
 * goes live. The Orders tab lists them with a count (the new Receive screen waits for none left); Fill in asks for the
 * type, what must come back, the pieces received before the old way (they lower Still due only), each material's
 * wastage % (purchase approvers only) and — confirmed first — the material those pieces used, taken off the job
 * worker's stock once. An old order really finished can be closed with a reason after seeing what they still hold.
 */

type OldState = 'NOT_FILLED' | 'WASTAGE' | 'RECHECK'
export type OldOrdersData = {
  count: number
  notFilled: number
  wastageToSet: number
  recheck: number
  rows: Array<{
    id: string
    orderNumber: string
    status: string
    state: OldState
    jobWorker: { id: string; name: string }
    mo: { id: string; moNumber: string } | null
    work: string | null
    sentOn: string | null
    challans: string[]
    byUnit: Array<{ unit: string; sent: number; back: number; out: number }>
    piecesBack: number
  }>
}

const STATE_WORDS: Record<OldState, string> = { NOT_FILLED: 'Not filled in', WASTAGE: 'Wastage % to set', RECHECK: 'Check pieces again' }
const STATE_CLASS: Record<OldState, string> = { NOT_FILLED: 'badge-warning', WASTAGE: 'badge-purple', RECHECK: 'badge-danger' }
export const mayConfirmOrders = () => can('inventory', 'edit') || can('inventory', 'approve')

export function useOldOrders() {
  const [data, setData] = useState<OldOrdersData | null>(null)
  const load = useCallback(async () => {
    try {
      setData((await api.get<{ data: OldOrdersData }>('/inventory/job-work/orders/old-orders')).data)
    } catch {
      setData(null)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  return { data, reload: load }
}

/** The list on the Orders tab: every old order still to fill in, and the count left. */
export function OldOrdersPanel({ data, onChanged }: { data: OldOrdersData; onChanged: (message: string) => void }) {
  const [filling, setFilling] = useState<string | null>(null)
  const [closing, setClosing] = useState<string | null>(null)
  const mayConfirm = mayConfirmOrders()
  const stack = (r: OldOrdersData['rows'][number], k: 'sent' | 'back' | 'out') =>
    r.byUnit.length ? (
      <div className="space-y-0.5">
        {r.byUnit.map((u) => (
          <div key={u.unit} className="whitespace-nowrap tabular-nums">
            {qty(u[k])} <span className="text-muted-foreground text-xs">{u.unit}</span>
          </div>
        ))}
      </div>
    ) : (
      <span className="text-muted-foreground">—</span>
    )
  return (
    <section className="glass-card overflow-hidden p-0" data-jwo-old-orders>
      <div className="border-border flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600">
          <History size={16} />
        </span>
        <div className="min-w-0">
          <h2 className="text-foreground text-[15px] font-bold">Old orders to fill in</h2>
          <p className="text-muted-foreground text-xs">Made before What must come back. The new Receive screen goes live only when none are left.</p>
        </div>
        <span className="ml-auto text-sm font-semibold tabular-nums" data-jwo-old-count>
          {data.count} {data.count === 1 ? 'order' : 'orders'} left
        </span>
      </div>
      {data.rows.length === 0 ? (
        <p className="flex items-center gap-2 px-4 py-6 text-sm text-emerald-600">
          <CheckCircle2 size={15} /> None left: every open order says what must come back.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table table-compact w-full">
            <thead>
              <tr>
                <th>Order</th>
                <th>Job worker</th>
                <th>MO · work</th>
                <th>Sent on</th>
                <th style={{ textAlign: 'right' }}>Went out</th>
                <th style={{ textAlign: 'right' }}>Came back</th>
                <th style={{ textAlign: 'right' }}>Still out</th>
                <th>To do</th>
                <th style={{ width: 190 }} />
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} data-jwo-old-row={r.orderNumber}>
                  <td>
                    <Link href={`/inventory/job-work/orders/${r.id}`} className="text-primary font-mono text-sm font-semibold hover:underline">
                      {r.orderNumber}
                    </Link>
                    {r.challans.length > 0 && <div className="text-muted-foreground text-[11px]">{r.challans.join(', ')}</div>}
                  </td>
                  <td className="text-sm">{r.jobWorker.name}</td>
                  <td className="text-sm">
                    {r.mo ? <span className="font-mono">{r.mo.moNumber}</span> : <span className="text-muted-foreground">No MO</span>}
                    {r.work && <div className="text-muted-foreground text-[11px]">{r.work}</div>}
                  </td>
                  <td className="whitespace-nowrap text-sm">{r.sentOn ? formatDate(r.sentOn) : <span className="text-muted-foreground">Nothing sent</span>}</td>
                  <td className="text-right text-sm">{stack(r, 'sent')}</td>
                  <td className="text-right text-sm">
                    {stack(r, 'back')}
                    {r.piecesBack > 0 && <div className="text-muted-foreground whitespace-nowrap text-[11px]">{qty(r.piecesBack)} garments counted</div>}
                  </td>
                  <td className="text-right text-sm">{stack(r, 'out')}</td>
                  <td>
                    <span className={`${STATE_CLASS[r.state]} text-[11px]`} data-jwo-old-state={r.state}>
                      {STATE_WORDS[r.state]}
                    </span>
                  </td>
                  <td>
                    <div className="flex justify-end gap-1.5">
                      <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={() => setFilling(r.id)} data-jwo-old-fill>
                        <ClipboardCheck size={13} /> {r.state === 'NOT_FILLED' ? 'Fill in' : r.state === 'RECHECK' ? 'Check again' : 'Open'}
                      </button>
                      {mayConfirm && r.status !== 'DRAFT' && (
                        <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setClosing(r.id)} title="Really finished: close it with a reason" data-jwo-old-close>
                          <Lock size={13} /> Close
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {filling && <FillInDialog orderId={filling} onClose={() => setFilling(null)} onSaved={(m) => (setFilling(null), onChanged(m))} />}
      {closing && <CloseOldDialog orderId={closing} onClose={() => setClosing(null)} onSaved={(m) => (setClosing(null), onChanged(m))} />}
    </section>
  )
}

// ── The Fill in window ───────────────────────────────────────────────────────

type Slot = { moLineId: string; style: string; color: string; sizeId: string | null; size: string | null; qty: number; mustComeBack: number | null; receivedBefore: number; piecesBackOldWay: number }
type Mat = { lineId: string; item: { id: string; code: string; name: string; uom: string; places: number }; ownership: string; owner: string | null; sent: number; stillOut: number; wastagePct: number | null; bomWaste: boolean }
type View = {
  order: {
    id: string
    orderNumber: string
    status: string
    statusWords: string
    state: OldState
    workType: JobWorkType | null
    work: string | null
    jobWorker: { id: string; name: string }
    mo: { id: string; moNumber: string } | null
    sentOn: string | null
    challans: string[]
    filledInAt: string | null
    filledInBy: string | null
    wastageSetAt: string | null
    wastageSetBy: string | null
    piecesRecheckAt: string | null
  }
  mayConfirm: boolean
  mayWastage: boolean
  slots: Slot[]
  outputs: Array<{ id: string; itemId: string | null; item: { id: string; code: string; name: string; uom?: { symbol: string } | null } | null; color: string | null; sizeId: string | null; size: { id: string; code: string } | null; qty: number; rolls: number | null; receivedBefore: number }>
  materials: Mat[]
  oldBack: Array<{ itemId: string; name: string; uom: string; qty: number }>
  piecesBackOldWay: number
}
type Figure = { lineId: string; item: { name: string; uom: string }; owner: string | null; sent: number; stillOut: number; used: number; alreadyOff: number; toTake: number; over: number; takenBeyond: number; notWorkedOut: boolean }
type ItemRow = { id: string; code: string; name: string; color?: string | null; uom?: { symbol: string } | null; category?: { name: string } | null }
type SizeOption = { id: string; code: string; sizeGroup?: { name: string } | null }
type Row = { key: string; itemId: string; color: string; sizeId: string; due: string; before: string; rolls: string }
const newRow = (): Row => ({ key: Math.random().toString(36).slice(2), itemId: '', color: '', sizeId: '', due: '', before: '', rolls: '' })
const num = (s: string) => (s.trim() === '' ? 0 : Number(s))
/** One row of what must come back as saved: an MO colour and size, or an item. */
type Out = { moLineId?: string; sizeId?: string | null; color?: string | null; itemId?: string | null; qty: number; receivedBefore: number; rolls?: number | null }

export function FillInDialog({ orderId, onClose, onSaved }: { orderId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [view, setView] = useState<View | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [workType, setWorkType] = useState<JobWorkType | ''>('')
  const [slotDue, setSlotDue] = useState<Record<string, string>>({})
  const [slotBefore, setSlotBefore] = useState<Record<string, string>>({})
  const [rows, setRows] = useState<Row[]>([newRow()])
  const [wastage, setWastage] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [items, setItems] = useState<ItemRow[]>([])
  const [sizes, setSizes] = useState<SizeOption[]>([])
  const [figures, setFigures] = useState<Figure[] | null>(null)
  const [working, setWorking] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [gaps, setGaps] = useState<string[]>([])

  useEffect(() => {
    api
      .get<{ data: View }>(`/inventory/job-work/orders/${orderId}/fill-in`)
      .then((r) => {
        const v = r.data
        setView(v)
        setWorkType(v.order.workType ?? '')
        const k = (s: Slot) => `${s.moLineId}|${s.sizeId ?? ''}`
        setSlotDue(Object.fromEntries(v.slots.map((s) => [k(s), s.mustComeBack != null ? String(s.mustComeBack) : ''])))
        setSlotBefore(Object.fromEntries(v.slots.map((s) => [k(s), s.receivedBefore ? String(s.receivedBefore) : ''])))
        if (v.outputs.length) setRows(v.outputs.map((o) => ({ key: o.id, itemId: o.itemId ?? '', color: o.color ?? '', sizeId: o.sizeId ?? '', due: String(o.qty), before: o.receivedBefore ? String(o.receivedBefore) : '', rolls: o.rolls != null ? String(o.rolls) : '' })))
        // Shown only once a purchase approver set it: an old order's 0 was never decided.
        setWastage(Object.fromEntries(v.materials.map((m) => [m.lineId, m.wastagePct != null ? String(m.wastagePct) : ''])))
      })
      .catch((e) => setError(apiErrorMessage(e)))
  }, [orderId])

  const byMo = !!view?.order.mo && view.slots.length > 0 && workType !== 'FABRIC_PROCESS'
  const fabric = workType === 'FABRIC_PROCESS'
  const slotKey = (s: Slot) => `${s.moLineId}|${s.sizeId ?? ''}`
  // Item rows (no MO, or a fabric process): the items and sizes to pick from, read once when first shown.
  const [pickLists, setPickLists] = useState(false)
  useEffect(() => {
    if (!view || byMo || pickLists) return
    setPickLists(true)
    void Promise.all([
      everyItem<ItemRow>({ active: true }).catch(() => [] as ItemRow[]),
      api.get<{ data: SizeOption[] }>('/masters/sizes?limit=500&sort=sequence&order=asc').catch(() => ({ data: [] as SizeOption[] })),
    ]).then(([i, z]) => {
      setItems(i)
      setSizes(z.data)
    })
  }, [view, byMo, pickLists])
  const outputs = useMemo<Out[]>(() => {
    if (!view) return []
    if (byMo)
      return view.slots
        .filter((s) => num(slotDue[slotKey(s)] ?? '') > 0 || num(slotBefore[slotKey(s)] ?? '') > 0)
        .map((s) => ({ moLineId: s.moLineId, sizeId: s.sizeId, color: s.color, qty: num(slotDue[slotKey(s)] ?? ''), receivedBefore: num(slotBefore[slotKey(s)] ?? '') }))
    return rows
      .filter((r) => r.itemId || r.due || r.before)
      .map((r) => ({ itemId: r.itemId || null, color: r.color.trim() || null, sizeId: fabric ? null : r.sizeId || null, qty: num(r.due), receivedBefore: num(r.before), rolls: fabric && num(r.rolls) > 0 ? Math.round(num(r.rolls)) : null }))
  }, [view, byMo, fabric, rows, slotDue, slotBefore])
  const anyBefore = outputs.some((o) => o.receivedBefore > 0)
  // Anything typed makes the material figures out of date: worked out again, and confirmed again.
  const outputsKey = JSON.stringify(outputs)
  useEffect(() => {
    setFigures(null)
    setConfirmed(false)
  }, [outputsKey])
  const toTake = (figures ?? []).filter((f) => f.toTake > 0)

  const workOut = async () => {
    setWorking(true)
    setError(null)
    try {
      const r = await api.post<{ data: Figure[] }>(`/inventory/job-work/orders/${orderId}/fill-in/figures`, { outputs })
      setFigures(r.data)
      return r.data
    } catch (e) {
      setError(apiErrorMessage(e))
      return null
    } finally {
      setWorking(false)
    }
  }

  const check = () => {
    const g: string[] = []
    if (!workType) g.push('the job work type')
    if (!outputs.some((o) => o.qty > 0)) g.push('what must come back')
    outputs.forEach((o, i) => {
      const name = byMo ? `${o.color ?? ''} ${view!.slots.find((s) => s.moLineId === o.moLineId && s.sizeId === (o.sizeId ?? null))?.size ?? ''}`.trim() : `row ${i + 1}`
      if (!byMo && !o.itemId) g.push(`${name}: the item`)
      if (!(o.qty > 0)) g.push(`${name}: how many must come back`)
      if (o.receivedBefore > o.qty) g.push(`${name}: received before is more than must come back`)
    })
    if (view?.mayWastage) {
      const empty = view.materials.filter((m) => (wastage[m.lineId] ?? '').trim() === '')
      if (empty.length) g.push(`the wastage % of ${empty.map((m) => m.item.name).join(', ')}`)
    }
    return g
  }

  const save = async () => {
    if (!view || saving) return
    const g = check()
    setGaps(g)
    if (g.length) return
    let figs = figures
    if (anyBefore && !figs) {
      figs = await workOut()
      if (!figs) return
    }
    const taking = (figs ?? []).filter((f) => f.toTake > 0)
    if (taking.length && !confirmed) {
      setGaps([`tick that ${taking.map((f) => `${f.item.name} ${qty(f.toTake)} ${f.item.uom}`).join(', ')} ${taking.length === 1 ? 'is' : 'are'} taken off ${view.order.jobWorker.name}'s stock`])
      return
    }
    setSaving(true)
    setError(null)
    try {
      const r = await api.post<{ message: string }>(`/inventory/job-work/orders/${orderId}/fill-in`, {
        workType,
        outputs,
        ...(view.mayWastage ? { wastage: view.materials.map((m) => ({ lineId: m.lineId, pct: Number(wastage[m.lineId]) })) } : {}),
        takeOff: taking.map((f) => ({ lineId: f.lineId, qty: f.toTake })),
        note: note.trim() || null,
      })
      onSaved(r.message)
    } catch (e) {
      setError(apiErrorMessage(e))
      // The figures changed since they were worked out: shown again, to confirm again.
      setFigures(null)
      setConfirmed(false)
    } finally {
      setSaving(false)
    }
  }

  const o = view?.order
  const setRow = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  const unitOf = (id: string) => items.find((i) => i.id === id)?.uom?.symbol ?? ''
  const dueTotal = outputs.reduce((t, x) => t + x.qty, 0)
  const beforeTotal = outputs.reduce((t, x) => t + x.receivedBefore, 0)

  return (
    <FormFrame
      icon={ClipboardCheck}
      title={o ? `Fill in ${o.orderNumber}` : 'Fill in the old order'}
      subtitle={o ? [o.jobWorker.name, o.mo?.moNumber, o.work, o.sentOn ? `sent ${formatDate(o.sentOn)}` : 'nothing sent yet'].filter(Boolean).join(' · ') : 'Loading…'}
      onClose={onClose}
      busy={saving}
      error={error}
      width="max-w-6xl"
      footerNote={view && !view.mayConfirm ? 'Only someone who may confirm job work orders fills this in.' : 'Nothing is guessed: what you type here is what is kept.'}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || !view} data-jwo-fill-save>
          {saving || working ? <Loader2 size={15} className="animate-spin" /> : null} {anyBefore && !figures ? 'Work out material and save' : 'Save'}
        </button>
      }
    >
      {!view ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={15} className="animate-spin" /> Loading the order…
        </p>
      ) : (
        <div className="space-y-5" data-jwo-fill-in>
          {o!.state === 'RECHECK' && (
            <p className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 px-3 py-2 text-sm">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-red-500" />
              Something came back the old way on {formatDate(o!.piecesRecheckAt!)} after it was filled in. Count the pieces received before again: only what is new is taken off.
            </p>
          )}
          {o!.filledInAt && (
            <p className="text-muted-foreground text-xs">
              Filled in by {o!.filledInBy} on {formatDate(o!.filledInAt)}
              {o!.wastageSetAt ? ` · wastage % set by ${o!.wastageSetBy} on ${formatDate(o!.wastageSetAt)}` : ' · wastage % not set yet'}.
            </p>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <label className="space-y-1">
              <span className="form-label">Job work type *</span>
              <SmartSelect className="form-input" value={workType} onChange={(e) => setWorkType(e.target.value as JobWorkType | '')} aria-label="Job work type" data-jwo-fill-type>
                <option value="">Pick what kind of job work it is</option>
                {(Object.keys(JOB_WORK_TYPE_WORDS) as JobWorkType[]).map((t) => (
                  <option key={t} value={t} data-sub={JOB_WORK_TYPE_HINTS[t]}>
                    {JOB_WORK_TYPE_WORDS[t]}
                  </option>
                ))}
              </SmartSelect>
            </label>
            <label className="space-y-1 md:col-span-2">
              <span className="form-label">Note</span>
              <input className="form-input" value={note} maxLength={500} placeholder="What you checked: their challan, a count with the job worker…" onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>

          <Section icon={Shirt} title="What must come back *" actions={!byMo ? (
            <button type="button" className="btn-ghost text-sm" onClick={() => setRows((rs) => [...rs, newRow()])}>
              <Plus size={14} /> Add row
            </button>
          ) : undefined}>
            <p className="text-muted-foreground mb-3 text-sm">
              {byMo ? 'The MO’s colours and sizes: type how many this job worker must bring back. ' : ''}
              <b className="text-foreground font-semibold">Received before</b> is what already came back the old way: it lowers Still due only, and adds nothing to stock.
              {view.oldBack.length > 0 && <> The old receipts show {view.oldBack.map((b) => `${b.name} ${qty(b.qty)} ${b.uom}`).join(', ')}.</>}
              {view.piecesBackOldWay > 0 && <> {qty(view.piecesBackOldWay)} garments were counted at our gate.</>}
            </p>
            <div className="overflow-x-auto">
              {byMo ? (
                <table className="data-table w-full" data-jwo-fill-slots>
                  <thead>
                    <tr>
                      <th>Colour · style</th>
                      <th>Size</th>
                      <th style={{ textAlign: 'right' }}>On the MO</th>
                      <th style={{ textAlign: 'right', width: 150 }}>Must come back *</th>
                      <th style={{ textAlign: 'right', width: 150 }}>Received before</th>
                      <th style={{ textAlign: 'right' }}>Still due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.slots.map((s) => {
                      const k = slotKey(s)
                      const due = num(slotDue[k] ?? '')
                      const before = num(slotBefore[k] ?? '')
                      return (
                        <tr key={k} data-jwo-fill-slot={`${s.color}|${s.size ?? ''}`}>
                          <td className="text-sm">
                            <span className="text-foreground font-semibold">{s.color}</span> <span className="text-muted-foreground font-mono text-[11px]">{s.style}</span>
                          </td>
                          <td className="text-sm">{s.size ?? '—'}</td>
                          <td className="text-right text-sm tabular-nums">{qty(s.qty)}</td>
                          <td>
                            <StepInput className="form-input text-right" value={slotDue[k] ?? ''} onValueChange={(v) => setSlotDue((x) => ({ ...x, [k]: v }))} aria-label={`Must come back, ${s.color} ${s.size ?? ''}`} />
                          </td>
                          <td>
                            <StepInput className="form-input text-right" value={slotBefore[k] ?? ''} onValueChange={(v) => setSlotBefore((x) => ({ ...x, [k]: v }))} aria-label={`Received before, ${s.color} ${s.size ?? ''}`} />
                            {s.piecesBackOldWay > 0 && <div className="text-muted-foreground mt-0.5 text-right text-[11px]">{qty(s.piecesBackOldWay)} counted at the gate</div>}
                          </td>
                          <td className={`text-right text-sm font-semibold tabular-nums ${before > due ? 'text-red-500' : ''}`}>{due > 0 ? qty(Math.max(0, due - before)) : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3} className="text-muted-foreground text-right text-sm">In all</td>
                      <td className="text-right text-sm font-semibold tabular-nums">{qty(dueTotal)}</td>
                      <td className="text-right text-sm font-semibold tabular-nums">{qty(beforeTotal)}</td>
                      <td className="text-right text-sm font-semibold tabular-nums" data-jwo-fill-still-due>{qty(Math.max(0, dueTotal - beforeTotal))}</td>
                    </tr>
                  </tfoot>
                </table>
              ) : (
                <table className="data-table w-full" data-jwo-fill-rows>
                  <thead>
                    <tr>
                      <th style={{ width: 28 }}>#</th>
                      <th>{fabric ? 'Processed fabric *' : 'Item *'}</th>
                      <th>Colour</th>
                      {!fabric && <th>Size</th>}
                      <th style={{ textAlign: 'right', width: 140 }}>{fabric ? 'Metres *' : 'Must come back *'}</th>
                      {fabric && <th style={{ textAlign: 'right', width: 90 }}>Rolls</th>}
                      <th style={{ textAlign: 'right', width: 140 }}>Received before</th>
                      <th style={{ textAlign: 'right' }}>Still due</th>
                      <th style={{ width: 36 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={r.key}>
                        <td className="text-muted-foreground text-xs">{i + 1}</td>
                        <td className="min-w-[220px]">
                          <SmartSelect className="form-input" value={r.itemId} onChange={(e) => setRow(r.key, { itemId: e.target.value })} aria-label={`What must come back, row ${i + 1}`}>
                            <option value="">Pick the item</option>
                            {items.map((it) => (
                              <option key={it.id} value={it.id} data-sub={[it.code, it.category?.name].filter(Boolean).join(' · ')}>
                                {itemLabel(it)}
                              </option>
                            ))}
                          </SmartSelect>
                        </td>
                        <td className="min-w-[110px]">
                          <input className="form-input" value={r.color} maxLength={60} placeholder="Optional" onChange={(e) => setRow(r.key, { color: e.target.value })} />
                        </td>
                        {!fabric && (
                          <td className="min-w-[100px]">
                            <SmartSelect className="form-input" value={r.sizeId} onChange={(e) => setRow(r.key, { sizeId: e.target.value })} aria-label={`Size, row ${i + 1}`}>
                              <option value="">No size</option>
                              {sizes.map((z) => (
                                <option key={z.id} value={z.id} data-sub={z.sizeGroup?.name ?? undefined}>
                                  {z.code}
                                </option>
                              ))}
                            </SmartSelect>
                          </td>
                        )}
                        <td>
                          <div className="flex items-center gap-1.5">
                            <StepInput decimals={fabric} className="form-input text-right" value={r.due} onValueChange={(v) => setRow(r.key, { due: v })} aria-label={`Must come back, row ${i + 1}`} />
                            <span className="text-muted-foreground w-8 text-xs">{unitOf(r.itemId)}</span>
                          </div>
                        </td>
                        {fabric && (
                          <td>
                            <StepInput className="form-input text-right" value={r.rolls} onValueChange={(v) => setRow(r.key, { rolls: v })} aria-label={`Rolls, row ${i + 1}`} />
                          </td>
                        )}
                        <td>
                          <StepInput decimals={fabric} className="form-input text-right" value={r.before} onValueChange={(v) => setRow(r.key, { before: v })} aria-label={`Received before, row ${i + 1}`} />
                        </td>
                        <td className={`text-right text-sm font-semibold tabular-nums ${num(r.before) > num(r.due) ? 'text-red-500' : ''}`}>{num(r.due) > 0 ? qty(Math.max(0, num(r.due) - num(r.before))) : '—'}</td>
                        <td>
                          <button type="button" className="btn-ghost p-1" aria-label={`Remove row ${i + 1}`} onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((x) => x.key !== r.key) : [newRow()]))}>
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </Section>

          <Section icon={Scale} title="Wastage % *">
            <p className="text-muted-foreground mb-3 text-sm">
              {view.mayWastage ? 'Type each material’s wastage allowed at settle, % of what the pieces use. Nothing is filled in for you; it is kept in the wastage history.' : 'Set by someone who may approve purchases. The order stays on the list until they do.'}
            </p>
            <div className="overflow-x-auto">
              <table className="data-table w-full" data-jwo-fill-wastage>
                <thead>
                  <tr>
                    <th>Material</th>
                    <th style={{ textAlign: 'right' }}>Sent</th>
                    <th style={{ textAlign: 'right' }}>Still with them</th>
                    <th style={{ textAlign: 'right', width: 150 }}>Wastage %</th>
                  </tr>
                </thead>
                <tbody>
                  {view.materials.map((m) => (
                    <tr key={m.lineId}>
                      <td className="text-sm">
                        <span className="text-foreground font-semibold">{m.item.name}</span> <span className="text-muted-foreground font-mono text-[11px]">{m.item.code}</span>
                        {m.owner && <span className="text-muted-foreground text-xs"> · {m.owner}&apos;s</span>}
                        {m.bomWaste && <div className="text-muted-foreground text-[11px]">The BOM line carries its own waste</div>}
                      </td>
                      <td className="text-right text-sm tabular-nums">
                        {qty(m.sent)} <span className="text-muted-foreground text-xs">{m.item.uom}</span>
                      </td>
                      <td className="text-right text-sm tabular-nums">
                        {qty(m.stillOut)} <span className="text-muted-foreground text-xs">{m.item.uom}</span>
                      </td>
                      <td>
                        {view.mayWastage ? (
                          <StepInput decimals className="form-input text-right" value={wastage[m.lineId] ?? ''} step={0.1} max={100} onValueChange={(v) => setWastage((x) => ({ ...x, [m.lineId]: v }))} aria-label={`Wastage %, ${m.item.name}`} placeholder="Type it" />
                        ) : (
                          <span className="text-muted-foreground block text-right text-sm">{m.wastagePct != null ? `${m.wastagePct}%` : 'Not set'}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          {anyBefore && (
            <Section
              icon={Scale}
              title="Material used for the pieces received before"
              actions={
                <button type="button" className="btn-secondary h-8 text-xs" onClick={() => void workOut()} disabled={working} data-jwo-fill-work-out>
                  {working ? <Loader2 size={13} className="animate-spin" /> : null} {figures ? 'Work out again' : 'Work it out'}
                </button>
              }
            >
              {!figures ? (
                <p className="text-muted-foreground text-sm">Press Work it out: what the {qty(beforeTotal)} pieces used, less what the old receipts already took off.</p>
              ) : (
                <div className="space-y-3">
                  <div className="overflow-x-auto">
                    <table className="data-table w-full" data-jwo-fill-figures>
                      <thead>
                        <tr>
                          <th>Material</th>
                          <th style={{ textAlign: 'right' }}>The pieces used</th>
                          <th style={{ textAlign: 'right' }}>Already taken off</th>
                          <th style={{ textAlign: 'right' }}>To take off now</th>
                          <th style={{ textAlign: 'right' }}>Still with them after</th>
                        </tr>
                      </thead>
                      <tbody>
                        {figures.map((f) => (
                          <tr key={f.lineId} data-jwo-fill-figure={f.item.name}>
                            <td className="text-sm">
                              <span className="text-foreground font-semibold">{f.item.name}</span>
                              {f.owner && <span className="text-muted-foreground text-xs"> · {f.owner}&apos;s</span>}
                              {f.notWorkedOut && <div className="text-muted-foreground text-[11px]">Not worked out: the BOM does not name it for these pieces. Nothing is taken off.</div>}
                              {f.over > 0 && (
                                <div className="warn-text text-[11px]">
                                  The pieces used {qty(f.over)} {f.item.uom} more than is still with them: check the pieces counted, or the BOM.
                                </div>
                              )}
                              {f.takenBeyond > 0 && <div className="text-muted-foreground text-[11px]">Already taken off {qty(f.takenBeyond)} {f.item.uom} more than these pieces use: nothing is put back here; Settle looks at it.</div>}
                            </td>
                            <td className="text-right text-sm tabular-nums">{qty(f.used)} <span className="text-muted-foreground text-xs">{f.item.uom}</span></td>
                            <td className="text-right text-sm tabular-nums">{qty(f.alreadyOff)}</td>
                            <td className="text-right text-sm font-semibold tabular-nums">{qty(f.toTake)}</td>
                            <td className="text-right text-sm tabular-nums">{qty(Math.max(0, f.stillOut - f.toTake))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {toTake.length ? (
                    <label className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm" data-jwo-fill-confirm>
                      <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                      <span>
                        Take {toTake.map((f) => `${f.item.name} ${qty(f.toTake)} ${f.item.uom}`).join(', ')} off {o!.jobWorker.name}&apos;s stock, as used in the pieces received before. Done once: saving again takes nothing more.
                      </span>
                    </label>
                  ) : (
                    <p className="text-muted-foreground flex items-center gap-2 text-sm">
                      <CheckCircle2 size={14} className="text-emerald-600" /> Nothing to take off: it is already taken off, or nothing is still with them.
                    </p>
                  )}
                </div>
              )}
            </Section>
          )}

          {gaps.length > 0 && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/5 px-3 py-2 text-sm text-red-500" data-jwo-fill-gaps>
              Still needed: {gaps.join('; ')}.
            </div>
          )}
        </div>
      )}
    </FormFrame>
  )
}

// ── Close an old order ───────────────────────────────────────────────────────

export function CloseOldDialog({ orderId, onClose, onSaved }: { orderId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [view, setView] = useState<View | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api
      .get<{ data: View }>(`/inventory/job-work/orders/${orderId}/fill-in`)
      .then((r) => setView(r.data))
      .catch((e) => setError(apiErrorMessage(e)))
  }, [orderId])
  const still = (view?.materials ?? []).filter((m) => m.stillOut > 0)
  const close = async (reason: string) => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<{ message: string }>(`/inventory/job-work/orders/${orderId}/close-old`, { reason })
      onSaved(r.message)
    } catch (e) {
      setError(apiErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <ReasonDialog
      title={view ? `Close ${view.order.orderNumber} as finished` : 'Close the old order'}
      description={
        <span className="block space-y-2" data-jwo-close-old>
          {!view ? (
            <span className="text-muted-foreground flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> Reading what is still with the job worker…
            </span>
          ) : still.length ? (
            <>
              <span className="block">Still with {view.order.jobWorker.name}:</span>
              <span className="border-border block overflow-hidden rounded-lg border">
                {still.map((m) => (
                  <span key={m.lineId} className="border-border flex justify-between gap-3 border-b px-3 py-1.5 text-sm last:border-b-0" data-jwo-close-still={m.item.name}>
                    <span>
                      {m.item.name}
                      {m.owner ? ` · ${m.owner}'s` : ''}
                    </span>
                    <span className="font-semibold tabular-nums">
                      {qty(m.stillOut)} {m.item.uom}
                    </span>
                  </span>
                ))}
              </span>
              <span className="warn-text flex items-start gap-2 text-xs">
                <XCircle size={13} className="mt-0.5 shrink-0" /> Closing writes nothing off: it stays in their stock until it is received back or settled. The order is short-closed.
              </span>
            </>
          ) : (
            <span className="block">Nothing is still with {view.order.jobWorker.name} on it.</span>
          )}
          {error && <span className="text-destructive block">{error}</span>}
        </span>
      }
      confirmLabel="Close order"
      busy={busy}
      placeholder="Why it is finished: all pieces back, the job worker settled the rest…"
      onConfirm={(reason) => void close(reason)}
      onCancel={onClose}
    />
  )
}
