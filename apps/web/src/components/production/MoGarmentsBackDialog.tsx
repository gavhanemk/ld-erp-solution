'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ClipboardCheck, Loader2, PackageOpen, Printer, Shirt, Truck } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { formatDate, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ReasonSelect } from '@/components/inventory/jobWorkOrders/InspectDialog'
import type { LossReason } from '@/components/inventory/jobWorkOrders/orderTypes'

/*
 * Garments back from an order's complete outsource (job work design Part 4, 31 Dec 2026).
 *
 *   Receive garments — counted at our gate by colour and size, on one receipt against the order's challan (the
 *                      oldest still out, or the one picked), with their challan or why there is none. Nothing is
 *                      usable yet: the garments wait at Incoming QC.
 *   Incoming QC      — each line passed, B-grade, rework, rejected or damaged (with a reason). What stays with us
 *                      goes onto our floor at Final QC as bundles, whose stickers print from here; rework is still
 *                      due from the job worker. Our Final QC and Packing come after, as for garments made here.
 *
 * Read from GET /production/orders/:id/job-work/garments; saved to POST …/garments and …/garments/inspect.
 */

interface Row {
  moLineId: string
  sizeId: string | null
  style: string
  colour: string
  size: string | null
  planned: number
  received: number
  atQc: number
  passed: number
  bGrade: number
  rework: number
  rejected: number
  due: number
  canTake: number
}
interface QcLine {
  id: string
  style: string
  colour: string
  size: string | null
  received: number
  theirs: number | null
}
interface Receipt {
  id: string
  returnNumber: string
  returnDate: string
  theirChallanNo: string | null
  jobWorker: { id: string; name: string } | null
  challanNumber: string
  lines: QcLine[]
}
interface Plan {
  mo: { id: string; moNumber: string; status: string }
  overPct: number
  landing: { id: string; name: string } | null
  orders: Array<{ id: string; orderNumber: string; open: boolean; jobWorker: { id: string; name: string }; challans: Array<{ id: string; number: string; date: string; open: boolean }> }>
  rows: Row[]
  toInspect: Receipt[]
  reasons: LossReason[]
}
type Qc = { bGrade: string; rework: string; rejected: string; rejectReasonId: string; damaged: string; damagedReasonId: string }
const NO_QC: Qc = { bGrade: '', rework: '', rejected: '', rejectReasonId: '', damaged: '', damagedReasonId: '' }

const n = (x: number) => x.toLocaleString('en-IN')
const int = (s: string) => (s.trim() === '' ? 0 : Number(s))
const ok = (s: string) => s.trim() === '' || (Number.isInteger(Number(s)) && Number(s) >= 0)
const slot = (r: { style: string; colour: string; size: string | null }) => `${r.colour}${r.size ? ` · ${r.size}` : ''}`
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)

export function MoGarmentsBackDialog({ moId, mode, onClose, onSaved }: { moId: string; mode: 'receive' | 'inspect'; onClose: () => void; onSaved: (message: string) => void }) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const requestId = useRef(newRequestId())
  // Receive
  const [orderId, setOrderId] = useState('')
  const [challanId, setChallanId] = useState('')
  const [date, setDate] = useState(today())
  const [theirNo, setTheirNo] = useState('')
  const [theirDate, setTheirDate] = useState('')
  const [noPaper, setNoPaper] = useState(false)
  const [noPaperWhy, setNoPaperWhy] = useState('')
  const [vehicle, setVehicle] = useState('')
  const [lr, setLr] = useState('')
  const [eWay, setEWay] = useState('')
  const [notes, setNotes] = useState('')
  /** Per colour and size: counted, their challan's count, and why short in transit (a loss reason) when theirs says more. */
  const [counted, setCounted] = useState<Record<string, { got: string; theirs: string; why: string }>>({})
  // Incoming QC
  const [qc, setQc] = useState<Record<string, Qc>>({})
  /** Saved: what the server said, the bundles Incoming QC put on the floor, or the receive number to print. */
  const [done, setDone] = useState<{ message: string; bundles: Array<{ id: string; code: string; qty: number }>; receiveNumber?: string } | null>(null)

  useEffect(() => {
    api
      .get<{ data: Plan }>(`/production/orders/${moId}/job-work/garments`, { fresh: true })
      .then((r) => {
        setPlan(r.data)
        const open = r.data.orders.find((o) => o.open)
        setOrderId(open?.id ?? '')
      })
      .catch((err) => setError(apiErrorMessage(err, 'Could not read the garments for this order.')))
  }, [moId])

  const order = plan?.orders.find((o) => o.id === orderId) ?? null
  const key = (r: { moLineId: string; sizeId: string | null }) => `${r.moLineId}|${r.sizeId ?? ''}`
  const qcLines = useMemo(() => (plan?.toInspect ?? []).flatMap((r) => r.lines.map((l) => ({ ...l, receipt: r }))), [plan])

  // Receive: what is typed, and whether it can be saved.
  const typed = (plan?.rows ?? []).map((r) => ({ r, got: counted[key(r)]?.got ?? '', theirs: counted[key(r)]?.theirs ?? '', why: counted[key(r)]?.why ?? '' }))
  const setSlot = (r: Row, patch: Partial<{ got: string; theirs: string; why: string }>) =>
    setCounted((c) => ({ ...c, [key(r)]: { got: c[key(r)]?.got ?? '', theirs: c[key(r)]?.theirs ?? '', why: c[key(r)]?.why ?? '', ...patch } }))
  /** Their challan says more than was counted: short in transit, still due from them. */
  const shortOf = (t: { got: string; theirs: string }) => ok(t.got) && ok(t.theirs) && t.theirs.trim() !== '' && int(t.got) > 0 && int(t.theirs) > int(t.got)
  const badCount = typed.find((t) => !ok(t.got) || !ok(t.theirs) || int(t.got) > t.r.canTake)
  const total = typed.reduce((t, x) => t + (ok(x.got) ? int(x.got) : 0), 0)
  const paperOk = noPaper ? noPaperWhy.trim().length >= 5 : theirNo.trim().length > 0
  const shortNoWhy = typed.find((t) => shortOf(t) && !t.why)
  const receiveProblem = !order
    ? 'This order has no complete outsource job work order open to receive on.'
    : badCount
      ? int(badCount.got) > badCount.r.canTake
        ? `${slot(badCount.r)}: at most ${n(badCount.r.canTake)} more can come in (the order makes ${n(badCount.r.planned)}, ${plan?.overPct ?? 0}% over allowed).`
        : `${slot(badCount.r)}: type whole pieces.`
      : !total
        ? 'Count the garments that came back.'
        : !paperOk
          ? noPaper
            ? 'Say why there is no challan of theirs — one line is enough.'
            : 'Type their challan number, or tick "No challan of theirs".'
          : shortNoWhy
            ? `${slot(shortNoWhy.r)}: their challan says ${n(int(shortNoWhy.theirs))}, ${n(int(shortNoWhy.got))} counted — pick why it is short.`
            : null

  // Incoming QC: passed fills itself with what is left.
  const qcOf = (id: string) => qc[id] ?? NO_QC
  const passedOf = (l: QcLine) => {
    const q = qcOf(l.id)
    return l.received - int(q.bGrade) - int(q.rework) - int(q.rejected) - int(q.damaged)
  }
  const qcProblem = (() => {
    for (const l of qcLines) {
      const q = qcOf(l.id)
      if (![q.bGrade, q.rework, q.rejected, q.damaged].every(ok)) return `${slot(l)}: type whole pieces.`
      if (passedOf(l) < 0) return `${slot(l)} on ${l.receipt.returnNumber}: more is marked than the ${n(l.received)} that came in.`
      if (int(q.rejected) && !q.rejectReasonId) return `${slot(l)}: pick why the pieces are rejected.`
      if (int(q.damaged) && !q.damagedReasonId) return `${slot(l)}: pick why the pieces are damaged.`
    }
    if (!qcLines.length) return 'Nothing waits at Incoming QC on this order.'
    if (!plan?.landing) return 'This order has no stage of ours after the outside work: set up its stages (Final QC and Packing ours) first.'
    return null
  })()

  const receive = async () => {
    if (!plan || !order || receiveProblem) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: { receiveNumber: string } }>(`/production/orders/${moId}/job-work/garments`, {
        orderId: order.id,
        challanId: challanId || null,
        returnDate: date,
        theirChallanNo: noPaper ? null : theirNo.trim(),
        theirChallanDate: noPaper || !theirDate ? null : theirDate,
        noDocumentReason: noPaper ? noPaperWhy.trim() : null,
        vehicleNo: vehicle.trim() || null,
        lrNumber: lr.trim() || null,
        eWayBillNo: eWay.trim() || null,
        notes: notes.trim() || null,
        requestId: requestId.current,
        lines: typed
          .filter((t) => int(t.got) > 0)
          .map((t) => ({ moLineId: t.r.moLineId, sizeId: t.r.sizeId, receivedQty: int(t.got), theirQty: t.theirs.trim() ? int(t.theirs) : null, shortReasonId: shortOf(t) && t.why ? t.why : null })),
      })
      requestId.current = newRequestId()
      // The receipt can be printed now: the same receive note as any job work receipt.
      setDone({ message: res.message, bundles: [], receiveNumber: res.data.receiveNumber })
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save the garments.'))
    } finally {
      setBusy(false)
    }
  }

  const inspect = async () => {
    if (!plan || qcProblem) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: { bundles: Array<{ id: string; code: string; qty: number }> } }>(`/production/orders/${moId}/job-work/garments/inspect`, {
        requestId: requestId.current,
        lines: qcLines.map((l) => {
          const q = qcOf(l.id)
          return {
            id: l.id,
            passedQty: passedOf(l),
            bGradeQty: int(q.bGrade),
            reworkQty: int(q.rework),
            rejectedQty: int(q.rejected),
            rejectReasonId: int(q.rejected) ? q.rejectReasonId : null,
            damagedQty: int(q.damaged),
            damagedReasonId: int(q.damaged) ? q.damagedReasonId : null,
          }
        }),
      })
      requestId.current = newRequestId()
      setDone({ message: res.message, bundles: res.data.bundles })
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save Incoming QC.'))
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <FormFrame
        icon={CheckCircle2}
        title={done.receiveNumber ? 'Garments received' : 'Incoming QC saved'}
        subtitle={plan?.mo.moNumber}
        width="max-w-xl"
        primary={
          done.receiveNumber ? (
            <button type="button" className="btn-primary" onClick={() => window.open(`/print/job-work-receive/${encodeURIComponent(done.receiveNumber!)}`, '_blank', 'noopener')} data-print-garments-receipt>
              <Printer size={15} /> Print receipt
            </button>
          ) : done.bundles.length ? (
            <button type="button" className="btn-primary" onClick={() => window.open(`/print/bundles?mo=${encodeURIComponent(moId)}&ids=${encodeURIComponent(done.bundles.map((b) => b.id).join(','))}`, '_blank', 'noopener')} data-print-garment-bundles>
              <Printer size={15} /> Print bundle stickers
            </button>
          ) : (
            <button type="button" className="btn-primary" onClick={() => onSaved(done.message)}>
              Done
            </button>
          )
        }
        footer={
          done.bundles.length || done.receiveNumber ? (
            <button type="button" className="btn-secondary" onClick={() => onSaved(done.message)} data-garments-done>
              Done
            </button>
          ) : null
        }
        onClose={() => onSaved(done.message)}
      >
        <p className="text-sm text-foreground" {...(done.receiveNumber ? { 'data-garments-received': '' } : { 'data-garments-qc-done': '' })}>
          {done.message}
        </p>
        {done.bundles.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {done.bundles.map((b) => (
              <li key={b.id} className="badge-neutral font-mono text-[11px]">
                {b.code} · {n(b.qty)} pcs
              </li>
            ))}
          </ul>
        )}
      </FormFrame>
    )
  }

  const save = mode === 'receive' ? receive : inspect
  const problem = mode === 'receive' ? receiveProblem : qcProblem
  return (
    <FormFrame
      icon={mode === 'receive' ? PackageOpen : ClipboardCheck}
      title={mode === 'receive' ? 'Receive garments' : 'Incoming QC — garments'}
      subtitle={plan ? `${plan.mo.moNumber}${order ? ` · ${order.jobWorker.name} · ${order.orderNumber}` : ''}` : 'Reading the order…'}
      width="max-w-5xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy || !plan || !!problem} data-garments-save>
          {busy ? <Loader2 size={15} className="animate-spin" /> : mode === 'receive' ? <PackageOpen size={15} /> : <ClipboardCheck size={15} />}
          {mode === 'receive' ? `Receive ${total ? `${n(total)} pcs` : ''}`.trim() : 'Save Incoming QC'}
        </button>
      }
      footerNote={problem ?? (mode === 'receive' ? 'They wait at Incoming QC: nothing goes onto the floor until checked.' : `What stays with us goes onto the floor at ${plan?.landing?.name ?? 'Final QC'} as bundles.`)}
      error={error}
      onClose={onClose}
      busy={busy}
    >
      {!plan ? (
        <div className="skeleton h-32 w-full rounded-lg" />
      ) : mode === 'receive' ? (
        <div className="space-y-4" data-garments-receive>
          <Section icon={Truck} title="Their delivery">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block text-xs">
                <span className="form-label">Job work order</span>
                <SmartSelect className="form-input" value={orderId} onChange={(e) => (setOrderId(e.target.value), setChallanId(''))} aria-label="Job work order">
                  {plan.orders.filter((o) => o.open).map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.orderNumber} · {o.jobWorker.name}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <label className="block text-xs">
                <span className="form-label">Against challan</span>
                <SmartSelect className="form-input" value={challanId} onChange={(e) => setChallanId(e.target.value)} aria-label="Against challan">
                  <option value="">Oldest still out</option>
                  {(order?.challans ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.number} · {formatDate(c.date)}
                      {c.open ? '' : ' · settled'}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <label className="block text-xs">
                <span className="form-label">Came back on</span>
                <input type="date" className="form-input" value={date} max={today()} onChange={(e) => setDate(e.target.value)} aria-label="Came back on" />
              </label>
              <label className="flex items-end gap-2 pb-2 text-xs">
                <input type="checkbox" checked={noPaper} onChange={(e) => setNoPaper(e.target.checked)} />
                <span>No challan of theirs</span>
              </label>
              {noPaper ? (
                <label className="block text-xs sm:col-span-2">
                  <span className="form-label">Why there is none</span>
                  <input className="form-input" value={noPaperWhy} onChange={(e) => setNoPaperWhy(e.target.value)} placeholder="e.g. unregistered unit, no paper" aria-label="Why there is no challan" />
                </label>
              ) : (
                <>
                  <label className="block text-xs">
                    <span className="form-label">Their challan no.</span>
                    <input className="form-input" value={theirNo} onChange={(e) => setTheirNo(e.target.value)} aria-label="Their challan number" data-their-challan />
                  </label>
                  <label className="block text-xs">
                    <span className="form-label">Their challan date</span>
                    <input type="date" className="form-input" value={theirDate} onChange={(e) => setTheirDate(e.target.value)} aria-label="Their challan date" />
                  </label>
                </>
              )}
              <label className="block text-xs">
                <span className="form-label">Vehicle no.</span>
                <input className="form-input" value={vehicle} onChange={(e) => setVehicle(e.target.value.toUpperCase())} aria-label="Vehicle number" />
              </label>
              <label className="block text-xs">
                <span className="form-label">LR no.</span>
                <input className="form-input" value={lr} onChange={(e) => setLr(e.target.value)} aria-label="LR number" />
              </label>
              <label className="block text-xs">
                <span className="form-label">E-way bill</span>
                <input className="form-input" value={eWay} onChange={(e) => setEWay(e.target.value)} aria-label="E-way bill" />
              </label>
              <label className="block text-xs sm:col-span-2 lg:col-span-3">
                <span className="form-label">Notes</span>
                <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Notes" />
              </label>
            </div>
          </Section>
          <Section icon={Shirt} title="Garments counted">
            <div className="-mx-4 -mb-3.5 overflow-x-auto">
              <table className="w-full text-sm" data-garments-count>
                <thead className="bg-secondary text-muted-foreground text-[11px] uppercase tracking-wide">
                  <tr>
                    <th className="px-4 py-2 text-left font-semibold">Style · colour · size</th>
                    <th className="px-3 py-2 text-right font-semibold">Ordered</th>
                    <th className="px-3 py-2 text-right font-semibold">Back so far</th>
                    <th className="px-3 py-2 text-right font-semibold">Still due</th>
                    <th className="w-[120px] px-3 py-2 text-right font-semibold">Counted now</th>
                    <th className="w-[120px] px-3 py-2 text-right font-semibold" title="What their challan says, when it is different">
                      Their count
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {typed.map(({ r, got, theirs, why }) => (
                    <tr key={key(r)} className="border-border border-t">
                      <td className="px-4 py-1.5">
                        <span className="text-foreground font-medium">{r.style}</span> <span className="text-muted-foreground">{slot(r)}</span>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{n(r.planned)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{n(r.received - r.rework)}</td>
                      <td className={`px-3 py-1.5 text-right tabular-nums ${r.due ? 'warn-text font-semibold' : ''}`}>{n(r.due)}</td>
                      <td className="px-3 py-1.5">
                        <StepInput
                          className={`form-input h-8 text-right tabular-nums ${!ok(got) || int(got) > r.canTake ? 'border-red-500/60' : ''}`}
                          value={got}
                          onValueChange={(v) => setSlot(r, { got: v })}
                          placeholder="0"
                          aria-label={`Counted ${slot(r)}`}
                          data-count={`${r.colour}|${r.size ?? ''}`}
                        />
                      </td>
                      <td className="space-y-1 px-3 py-1.5">
                        <StepInput
                          className="form-input h-8 text-right tabular-nums"
                          value={theirs}
                          onValueChange={(v) => setSlot(r, { theirs: v })}
                          placeholder="—"
                          aria-label={`Their count ${slot(r)}`}
                        />
                        {shortOf({ got, theirs }) && (
                          <div title={`${n(int(theirs) - int(got))} short in transit: still due from them`}>
                            <ReasonSelect reasons={plan.reasons} kind="PIECES" value={why} onChange={(v) => setSlot(r, { why: v })} label={`Why short ${slot(r)}`} />
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      ) : (
        <div className="space-y-3" data-garments-qc>
          <p className="text-muted-foreground text-xs">
            Type only what is not good: Passed fills itself with the rest. Rework goes back to the job worker and stays due from them; rejected and damaged go onto the floor held for a decision there,
            each with its reason.
          </p>
          <div className="-mx-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-secondary text-muted-foreground text-[11px] uppercase tracking-wide">
                <tr>
                  <th className="px-4 py-2 text-left font-semibold">Receipt · colour · size</th>
                  <th className="px-3 py-2 text-right font-semibold">Came in</th>
                  <th className="px-3 py-2 text-right font-semibold">Passed</th>
                  <th className="w-[96px] px-2 py-2 text-right font-semibold">B-grade</th>
                  <th className="w-[96px] px-2 py-2 text-right font-semibold">Rework</th>
                  <th className="min-w-[200px] px-2 py-2 text-left font-semibold">Rejected</th>
                  <th className="min-w-[200px] px-2 py-2 text-left font-semibold">Damaged</th>
                </tr>
              </thead>
              <tbody>
                {qcLines.map((l) => {
                  const q = qcOf(l.id)
                  const set = (patch: Partial<Qc>) => setQc((s) => ({ ...s, [l.id]: { ...qcOf(l.id), ...patch } }))
                  const passed = passedOf(l)
                  const box = (v: string, on: (v: string) => void, label: string) => (
                    <StepInput className={`form-input h-8 text-right tabular-nums ${!ok(v) ? 'border-red-500/60' : ''}`} value={v} onValueChange={on} placeholder="0" aria-label={label} />
                  )
                  return (
                    <tr key={l.id} className="border-border border-t align-top" data-qc-line={`${l.colour}|${l.size ?? ''}`}>
                      <td className="px-4 py-1.5">
                        <div className="text-foreground font-medium">
                          {l.style} <span className="text-muted-foreground font-normal">{slot(l)}</span>
                        </div>
                        <div className="text-muted-foreground font-mono text-[11px]">
                          {l.receipt.returnNumber} · {formatDate(l.receipt.returnDate)}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{n(l.received)}</td>
                      <td className={`px-3 py-1.5 text-right font-semibold tabular-nums ${passed < 0 ? 'text-destructive' : 'text-foreground'}`} data-passed>
                        {n(passed)}
                      </td>
                      <td className="px-2 py-1.5">{box(q.bGrade, (v) => set({ bGrade: v }), `B-grade ${slot(l)}`)}</td>
                      <td className="px-2 py-1.5">{box(q.rework, (v) => set({ rework: v }), `Rework ${slot(l)}`)}</td>
                      <td className="space-y-1 px-2 py-1.5">
                        {box(q.rejected, (v) => set({ rejected: v }), `Rejected ${slot(l)}`)}
                        {int(q.rejected) > 0 && <ReasonSelect reasons={plan.reasons} kind="PIECES" value={q.rejectReasonId} onChange={(v) => set({ rejectReasonId: v })} label={`Why rejected ${slot(l)}`} />}
                      </td>
                      <td className="space-y-1 px-2 py-1.5">
                        {box(q.damaged, (v) => set({ damaged: v }), `Damaged ${slot(l)}`)}
                        {int(q.damaged) > 0 && <ReasonSelect reasons={plan.reasons} kind="PIECES" value={q.damagedReasonId} onChange={(v) => set({ damagedReasonId: v })} label={`Why damaged ${slot(l)}`} />}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </FormFrame>
  )
}
