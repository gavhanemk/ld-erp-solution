'use client'

import { useEffect, useRef, useState } from 'react'
import { Ban, ClipboardCheck, FileText, Loader2, RotateCcw, Truck } from 'lucide-react'
import { fetchEveryPage } from '@/lib/export'
import { api, apiErrorMessage, currentUser, masterResource } from '@/lib/api'
import { formatDate, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { PAID_BY, qty, type LossReason, type ReworkHeld, type ToInspect, type ToInspectLine } from './orderTypes'

/*
 * Inspecting what came back from a job worker, and sending pieces back for
 * rework (docs/15 Phase 3, R27–R33).
 *
 * What comes back on an order that is inspected waits in its store as stock
 * grade Q, "To inspect". An inspection takes some or all of a receipt line and
 * puts every piece in exactly one place: passed, rework, rejected (with a
 * reason), damaged or B-grade. Passed starts at what is left, so the inspector
 * types only the bad pieces; every check of the process starts as passed, and
 * only a failure asks on how many, and why. One request per receipt.
 */

interface Store {
  id: string
  name: string
  kind?: string
}

interface Check {
  ok: boolean
  qty: string
  why: string
}

interface InspRow {
  inspected: string
  /** Typed by the inspector; null is what is left after the bad pieces. */
  passed: string | null
  rework: string
  rejected: string
  /** Why rejected: a loss reason's id. */
  reason: string
  note: string
  damaged: string
  /** Why damaged: a loss reason's id. */
  damagedReason: string
  bGrade: string
  /** Where passed goods go: the store they are in, unless another is picked. */
  into: string
  checks: Record<string, Check>
}

const num = (v: string | null | undefined) => Number(v) || 0
const round3 = (n: number) => Math.round(n * 1000) / 1000
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const PASSED: Check = { ok: true, qty: '', why: '' }

/** Our own stores, never a job worker's or a transit store: passed goods come into one of ours (the server checks too). */
async function ourStores(): Promise<Store[]> {
  // Every page: the store the goods came into must not go missing past the first (docs/16 §16.5 #8).
  const res = await fetchEveryPage<Store>((page) => `/masters/warehouses?limit=200&active=true&page=${page}`)
  return res.rows.filter((w) => w.kind !== 'JOB_WORK' && w.kind !== 'TRANSIT')
}

/** What each receipt now holds for rework, one group a receipt (a rework challan is one receipt's). */
async function reworkHeldOn(returnIds: string[], jobWorkerId: string): Promise<ReworkHeld[][]> {
  const res = await api.get<{ data: ToInspect }>(`/inventory/job-work/receipts/to-inspect?jobWorkerId=${jobWorkerId}`, { fresh: true })
  return returnIds.map((rid) => res.data.rework.filter((h) => h.returnId === rid)).filter((g) => g.length > 0)
}

const startOf = (l: ToInspectLine): InspRow => ({
  inspected: l.toInspect > 0 ? String(l.toInspect) : '',
  passed: null,
  rework: '',
  rejected: '',
  reason: '',
  note: '',
  damaged: '',
  damagedReason: '',
  bGrade: '',
  into: l.store.id,
  checks: Object.fromEntries(l.checks.map((c) => [c, { ...PASSED }])),
})

/** Every piece inspected ends in one place: passed + rework + rejected + damaged + B-grade. */
const figuresOf = (r: InspRow) => {
  const inspected = num(r.inspected)
  const bad = round3(num(r.rework) + num(r.rejected) + num(r.damaged) + num(r.bGrade))
  const passed = r.passed == null ? round3(Math.max(0, inspected - bad)) : num(r.passed)
  const ends = round3(passed + bad)
  return { inspected, passed, bad, ends, ok: Math.abs(ends - inspected) < 1e-9 }
}

/** A loss reason for rejected or damaged pieces, from Masters → Loss Reasons, with who pays under each. */
/** `kind` null: every reason, fabric's and pieces' (the server checks each item's kind on save). */
export function ReasonSelect({ reasons, kind, value, onChange, label }: { reasons: LossReason[]; kind: 'FABRIC' | 'PIECES' | null; value: string; onChange: (v: string) => void; label: string }) {
  const fits = reasons.filter((x) => kind == null || x.appliesTo === 'BOTH' || x.appliesTo === kind)
  return (
    <SmartSelect className={`form-input ${!value ? 'border-amber-500/60' : ''}`} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">{fits.length ? 'Pick the reason…' : 'No loss reasons yet: add them in Masters → Loss Reasons'}</option>
      {fits.map((x) => (
        <option key={x.id} value={x.id} data-sub={PAID_BY[x.paidBy]}>
          {x.name}
        </option>
      ))}
    </SmartSelect>
  )
}

/** A labelled number box with its unit inside. */
function QtyBox({
  label,
  value,
  onChange,
  uom,
  disabled = false,
  bad = false,
  children,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  uom: string
  disabled?: boolean
  bad?: boolean
  children?: React.ReactNode
}) {
  return (
    <label className="block min-w-0">
      <span className="form-label">{label}</span>
      <div className="relative">
        <StepInput
          decimals
          className={`form-input pr-10 text-right ${bad ? 'border-red-500/60' : ''}`}
          value={value}
          onValueChange={onChange}
          disabled={disabled}
          placeholder="0"
          aria-label={label}
        />
        {uom && <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{uom}</span>}
      </div>
      {children}
    </label>
  )
}

export function InspectDialog({
  returnIds,
  lines: given,
  jobWorkerId,
  onClose,
  onSaved,
}: {
  /** The receipts to inspect: one, or every receipt a Receive back just made. */
  returnIds: string[]
  /** Their lines, when the caller has them already (the To inspect tab). */
  lines?: ToInspectLine[]
  /** Narrows the read when the lines are fetched here. */
  jobWorkerId?: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [lines, setLines] = useState<ToInspectLine[] | null>(given ? given.filter((l) => returnIds.includes(l.returnId)) : null)
  const [stores, setStores] = useState<Store[]>([])
  // Masters → Loss Reasons, active: why pieces were rejected or damaged, and who pays.
  const [reasons, setReasons] = useState<LossReason[]>([])
  const [rows, setRows] = useState<Record<string, InspRow>>({})
  const [inspectionDate, setInspectionDate] = useState(localDay())
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Saved with rework: offered straight away (R32) — asked first, then one receipt's rework after another.
  const [after, setAfter] = useState<{ queue: ReworkHeld[][]; sending: boolean } | null>(null)
  // One id per receipt until it saves (a retry is the same request), and the receipts already saved.
  const ids = useRef(new Map<string, string>())
  const saved = useRef(new Set<string>())
  const said = useRef<string[]>([])
  const [, setTick] = useState(0)
  const inspector = (currentUser() as { name?: string } | null)?.name ?? 'You'

  useEffect(() => {
    let cancelled = false
    void ourStores()
      .then((s) => {
        if (!cancelled) setStores(s)
      })
      .catch(() => {
        if (!cancelled) setStores([])
      })
    api
      .get<{ data: LossReason[] }>('/inventory/job-work/receipts/loss-reasons', { fresh: true })
      .then((res) => {
        if (!cancelled) setReasons(res.data)
      })
      .catch(() => {
        if (!cancelled) setReasons([])
      })
    if (!given) {
      api
        .get<{ data: ToInspect }>(`/inventory/job-work/receipts/to-inspect${jobWorkerId ? `?jobWorkerId=${jobWorkerId}` : ''}`, { fresh: true })
        .then((res) => {
          if (!cancelled) setLines(res.data.lines.filter((l) => returnIds.includes(l.returnId)))
        })
        .catch((err) => {
          if (!cancelled) {
            setLines([])
            setError(apiErrorMessage(err, 'Could not load what waits for inspection.'))
          }
        })
    }
    return () => {
      cancelled = true
    }
    // Read once, for the receipts it was opened for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Each line starts with all of it inspected and passed; a line already there keeps what was typed.
  useEffect(() => {
    if (lines) setRows((prev) => Object.fromEntries(lines.map((l) => [l.returnLineId, prev[l.returnLineId] ?? startOf(l)])))
  }, [lines])

  const setRow = (id: string, patch: Partial<InspRow>) => setRows((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
  const setCheck = (id: string, check: string, patch: Partial<Check>) =>
    setRows((prev) => ({ ...prev, [id]: { ...prev[id], checks: { ...prev[id].checks, [check]: { ...(prev[id].checks[check] ?? PASSED), ...patch } } } }))

  // Receipts in the order asked, each with its lines.
  const groups = returnIds
    .map((rid) => ({ returnId: rid, lines: (lines ?? []).filter((l) => l.returnId === rid) }))
    .filter((g) => g.lines.length > 0)
  const asked = (lines ?? []).filter((l) => !saved.current.has(l.returnId) && num(rows[l.returnLineId]?.inspected) > 0)

  /** Anything saved already reaches the screen behind, even if the window is closed now. */
  const close = () => (said.current.length ? onSaved(said.current.join(' ')) : onClose())

  const save = async () => {
    setError(null)
    if (!lines) return setError('Still loading what waits for inspection. Try again in a moment.')
    if (!asked.length) return setError('Type how many were inspected on at least one line.')
    for (const l of asked) {
      const r = rows[l.returnLineId]
      const f = figuresOf(r)
      const uom = l.item.uom?.symbol ?? ''
      const name = `${l.item.name} on ${l.returnNumber}`
      if (f.inspected > l.toInspect + 1e-9) return setError(`${name}: only ${qty(l.toInspect)} ${uom} is still to inspect.`)
      if (!f.ok)
        return setError(
          `${name}: ${qty(f.passed)} passed + ${qty(num(r.rework))} rework + ${qty(num(r.rejected))} rejected + ${qty(num(r.damaged))} damaged + ${qty(num(r.bGrade))} B-grade is ${qty(f.ends)}, but ${qty(f.inspected)} was inspected. Every piece ends in one place.`,
        )
      if (num(r.rework) > 0 && !l.reworkAllowed)
        return setError(`${name} has been back for rework ${l.reworkRound} ${l.reworkRound === 1 ? 'time' : 'times'}, the most allowed. Reject these pieces or take them as B-grade.`)
      if (num(r.rejected) > 0 && !r.reason) return setError(`${name}: say why ${qty(num(r.rejected))} were rejected — pick a loss reason.`)
      if (num(r.damaged) > 0 && !r.damagedReason) return setError(`${name}: say why ${qty(num(r.damaged))} were damaged — pick a loss reason.`)
      for (const c of l.checks) {
        const k = r.checks[c] ?? PASSED
        if (!k.ok && (!(num(k.qty) > 0) || k.why.trim().length < 3)) return setError(`${name}: "${c}" failed — say on how many pieces, and why.`)
      }
    }

    setSaving(true)
    try {
      // One request per receipt: each is its own inspection (JWQ).
      for (const returnId of [...new Set(asked.map((l) => l.returnId))]) {
        const mine = asked.filter((l) => l.returnId === returnId)
        const requestId = ids.current.get(returnId) ?? newRequestId()
        ids.current.set(returnId, requestId)
        const res = await api.post<{ message: string }>('/inventory/job-work/receipts/inspections', {
          returnId,
          inspectionDate: inspectionDate || undefined,
          notes: notes.trim() || null,
          requestId,
          lines: mine.map((l) => {
            const r = rows[l.returnLineId]
            const f = figuresOf(r)
            return {
              returnLineId: l.returnLineId,
              inspectedQty: f.inspected,
              passedQty: f.passed,
              reworkQty: num(r.rework),
              rejectedQty: num(r.rejected),
              rejectReasonId: num(r.rejected) > 0 ? r.reason : null,
              rejectNote: num(r.rejected) > 0 ? r.note.trim() || null : null,
              damagedQty: num(r.damaged),
              damagedReasonId: num(r.damaged) > 0 ? r.damagedReason : null,
              bGradeQty: num(r.bGrade),
              // Left out, passed goods stay in the store they came into.
              passedWarehouseId: f.passed > 0 && r.into && r.into !== l.store.id ? r.into : null,
              ...(l.checks.length
                ? {
                    checks: l.checks.map((c) => {
                      const k = r.checks[c] ?? PASSED
                      return k.ok ? { check: c, ok: true } : { check: c, ok: false, qty: num(k.qty), reason: k.why.trim() }
                    }),
                  }
                : {}),
            }
          }),
        })
        saved.current.add(returnId)
        said.current.push(res.message)
      }
      // Pieces for rework: offer to send them back now. If that read fails, they wait on the To inspect tab.
      const reworkOn = [...new Set(asked.filter((l) => num(rows[l.returnLineId]?.rework) > 0).map((l) => l.returnId))]
      const queue = reworkOn.length ? await reworkHeldOn(reworkOn, asked[0].jobWorker.id).catch(() => []) : []
      if (queue.length) return setAfter({ queue, sending: false })
      onSaved(said.current.join(' '))
    } catch (err) {
      setError(`${said.current.length ? `${said.current.join(' ')} ` : ''}${apiErrorMessage(err)}`)
      setTick((n) => n + 1)
    } finally {
      setSaving(false)
    }
  }

  if (after) {
    const later = () => onSaved(said.current.join(' '))
    if (after.sending) {
      const [first, ...rest] = after.queue
      return (
        <ReworkDialog
          key={first[0].returnId}
          lines={first}
          onClose={later}
          onSaved={(m) => {
            said.current.push(m)
            if (rest.length) setAfter({ queue: rest, sending: true })
            else later()
          }}
        />
      )
    }
    const held = after.queue.flat()
    return (
      <FormFrame
        icon={RotateCcw}
        title="Send rework back now?"
        subtitle="Inspection saved"
        width="max-w-xl"
        primary={
          <button type="button" className="btn-primary" onClick={() => setAfter({ ...after, sending: true })}>
            <RotateCcw size={15} /> Send back for rework
          </button>
        }
        footer={
          <button type="button" className="btn-secondary" onClick={later}>
            Later
          </button>
        }
        onClose={later}
      >
        <p className="text-muted-foreground mb-2 text-xs">{said.current.join(' ')}</p>
        <p className="text-sm text-foreground">
          Held for rework: <b>{held.map((h) => `${qty(h.held)} ${h.item.uom?.symbol ?? ''} ${h.item.name}`.replace(/\s+/g, ' ')).join(', ')}</b>. Sent back, it goes to {held[0].jobWorker.name} on a
          rework challan, with no new charge.
        </p>
        <p className="text-muted-foreground mt-1 text-xs">Later keeps {held.length === 1 ? 'it' : 'them'} under Held for rework on the To inspect tab of Job Work Out, to send from there.</p>
      </FormFrame>
    )
  }

  const saveButton = (
    <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
      {saving ? <Loader2 size={15} className="animate-spin" /> : <ClipboardCheck size={15} />} Save inspection
    </button>
  )

  return (
    <FormFrame
      icon={ClipboardCheck}
      title={groups.length === 1 ? `Inspect ${groups[0].lines[0].returnNumber}` : 'Inspect what came back'}
      subtitle="Every piece inspected ends in one place: passed, rework, rejected, damaged or B-grade. Passed is what is left — type only the bad pieces. Rework waits in the hold until it is sent back."
      width="max-w-6xl"
      primary={saveButton}
      footer={
        <button type="button" className="btn-secondary" onClick={close} disabled={saving}>
          {said.current.length ? 'Close' : 'Cancel'}
        </button>
      }
      footerNote={lines ? `${asked.length} of ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} being inspected` : undefined}
      error={error}
      onClose={close}
      busy={saving}
    >
      <Section icon={ClipboardCheck} title="Inspection">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block min-w-0">
            <span className="form-label">Inspected on</span>
            <input type="date" className="form-input" value={inspectionDate} onChange={(e) => setInspectionDate(e.target.value)} />
          </label>
          <div className="block min-w-0">
            <span className="form-label">Inspector</span>
            <span className="form-input block cursor-default truncate bg-muted/30">{inspector}</span>
          </div>
          <label className="block min-w-0 sm:col-span-2">
            <span className="form-label">Note</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything worth remembering about this lot" />
          </label>
        </div>
      </Section>

      {!lines ? (
        <p className="text-muted-foreground px-1 py-6 text-sm">Loading...</p>
      ) : groups.length === 0 ? (
        <p className="text-muted-foreground px-1 py-6 text-sm">Nothing on {returnIds.length === 1 ? 'this receipt' : 'these receipts'} waits for inspection any more.</p>
      ) : (
        groups.map((g) => {
          const head = g.lines[0]
          const done = saved.current.has(g.returnId)
          return (
            <Section
              key={g.returnId}
              icon={FileText}
              title={`${head.returnNumber} · ${head.jobWorker.name}`}
              actions={done ? <span className="badge-success">Saved</span> : undefined}
            >
              <p className="text-muted-foreground mb-3 text-xs">
                Came back {formatDate(head.returnDate)} · their challan {head.theirChallanNo ?? 'none'} · on {head.challanNumber}
                {head.order ? ` · ${head.order.orderNumber}` : ''}
                {head.process ? ` · ${head.process}` : ''}
              </p>
              <div className={`space-y-3 ${done ? 'pointer-events-none opacity-60' : ''}`}>
                {g.lines.map((l) => {
                  const r = rows[l.returnLineId] ?? startOf(l)
                  const f = figuresOf(r)
                  const uom = l.item.uom?.symbol ?? ''
                  const over = f.inspected > l.toInspect + 1e-9
                  const parts = [
                    `${qty(f.passed)} passed`,
                    num(r.rework) > 0 && `${qty(num(r.rework))} rework`,
                    num(r.rejected) > 0 && `${qty(num(r.rejected))} rejected`,
                    num(r.damaged) > 0 && `${qty(num(r.damaged))} damaged`,
                    num(r.bGrade) > 0 && `${qty(num(r.bGrade))} B-grade`,
                  ].filter(Boolean)
                  return (
                    <div key={l.returnLineId} className="rounded-lg border border-border p-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-foreground">
                            {l.item.code} · {l.item.name}
                          </div>
                          <div className="text-muted-foreground text-xs">
                            In {l.store.name}
                            {l.reworkRound > 0 ? ` · back from rework round ${l.reworkRound}` : ''}
                          </div>
                        </div>
                        <div className="text-muted-foreground text-xs tabular-nums">
                          Received {qty(l.received)} · inspected before {qty(l.inspected)} ·{' '}
                          <span className="font-medium text-foreground">
                            to inspect {qty(l.toInspect)} {uom}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
                        <QtyBox label="Inspected" value={r.inspected} onChange={(v) => setRow(l.returnLineId, { inspected: v })} uom={uom} bad={over}>
                          {over && <span className="mt-1 block text-right text-[11px] text-red-500">More than is to inspect</span>}
                        </QtyBox>
                        <QtyBox
                          label="Passed"
                          value={r.passed ?? (f.inspected > 0 ? String(f.passed) : '')}
                          onChange={(v) => setRow(l.returnLineId, { passed: v })}
                          uom={uom}
                          bad={!f.ok}
                        >
                          {r.passed != null ? (
                            <button type="button" className="btn-ghost h-6 w-full justify-end px-0 text-[11px]" onClick={() => setRow(l.returnLineId, { passed: null })}>
                              What is left
                            </button>
                          ) : (
                            <span className="text-muted-foreground mt-1 block text-right text-[11px]">what is left</span>
                          )}
                        </QtyBox>
                        <QtyBox label="Rework" value={r.rework} onChange={(v) => setRow(l.returnLineId, { rework: v })} uom={uom} disabled={!l.reworkAllowed}>
                          {!l.reworkAllowed && (
                            <span className="mt-1 block text-[11px] leading-snug text-amber-600">
                              Back {l.reworkRound} {l.reworkRound === 1 ? 'time' : 'times'} already, the most allowed: reject or B-grade instead
                            </span>
                          )}
                        </QtyBox>
                        <QtyBox label="Rejected" value={r.rejected} onChange={(v) => setRow(l.returnLineId, { rejected: v })} uom={uom} />
                        <QtyBox label="Damaged" value={r.damaged} onChange={(v) => setRow(l.returnLineId, { damaged: v })} uom={uom}>
                          <span className="text-muted-foreground mt-1 block text-right text-[11px]">beyond repair: to the scrap store</span>
                        </QtyBox>
                        <QtyBox label="B-grade" value={r.bGrade} onChange={(v) => setRow(l.returnLineId, { bGrade: v })} uom={uom} />
                      </div>

                      {(num(r.rejected) > 0 || num(r.damaged) > 0 || f.passed > 0) && (
                        <div className="mt-2 grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
                          {num(r.rejected) > 0 && (
                            <>
                              <label className="block min-w-0">
                                <span className="form-label">
                                  Why rejected<span className="ml-0.5 text-red-500">*</span>
                                </span>
                                <ReasonSelect
                                  reasons={reasons}
                                  kind={l.kind}
                                  value={r.reason}
                                  onChange={(v) => setRow(l.returnLineId, { reason: v })}
                                  label={`Why ${l.item.name} was rejected`}
                                />
                              </label>
                              <label className="block min-w-0">
                                <span className="form-label">Rejection note</span>
                                <input className="form-input" value={r.note} onChange={(e) => setRow(l.returnLineId, { note: e.target.value })} placeholder="What was wrong" />
                              </label>
                            </>
                          )}
                          {num(r.damaged) > 0 && (
                            <label className="block min-w-0">
                              <span className="form-label">
                                Why damaged<span className="ml-0.5 text-red-500">*</span>
                              </span>
                              <ReasonSelect
                                reasons={reasons}
                                kind={l.kind}
                                value={r.damagedReason}
                                onChange={(v) => setRow(l.returnLineId, { damagedReason: v })}
                                label={`Why ${l.item.name} was damaged`}
                              />
                            </label>
                          )}
                          {f.passed > 0 && (
                            <label className="block min-w-0">
                              <span className="form-label">Passed into</span>
                              <SmartSelect className="form-input" value={r.into} onChange={(e) => setRow(l.returnLineId, { into: e.target.value })} aria-label={`Store passed ${l.item.name} goes into`}>
                                <option value={l.store.id}>{l.store.name} (where it is)</option>
                                {stores
                                  .filter((s) => s.id !== l.store.id)
                                  .map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.name}
                                    </option>
                                  ))}
                              </SmartSelect>
                            </label>
                          )}
                        </div>
                      )}

                      {l.checks.length > 0 && (
                        <div className="mt-3 rounded-md border border-border bg-muted/30 p-2.5">
                          <div className="mb-1.5 text-xs font-medium text-foreground">Checks{l.process ? ` for ${l.process}` : ''} — mark only what failed</div>
                          <div className="space-y-1.5">
                            {l.checks.map((c) => {
                              const k = r.checks[c] ?? PASSED
                              const seg = (on: boolean) => (on ? 'rounded bg-card px-2.5 py-0.5 font-medium text-foreground shadow-sm' : 'px-2.5 py-0.5 text-muted-foreground hover:text-foreground')
                              return (
                                <div key={c} className="flex flex-wrap items-center gap-2">
                                  <span className="min-w-[160px] text-sm text-foreground">{c}</span>
                                  <div className="flex rounded-md border border-border bg-secondary p-0.5 text-xs" role="group" aria-label={c}>
                                    <button type="button" className={seg(k.ok)} aria-pressed={k.ok} onClick={() => setCheck(l.returnLineId, c, { ok: true })}>
                                      Pass
                                    </button>
                                    <button type="button" className={`${seg(!k.ok)} ${!k.ok ? 'text-red-500' : ''}`} aria-pressed={!k.ok} onClick={() => setCheck(l.returnLineId, c, { ok: false })}>
                                      Fail
                                    </button>
                                  </div>
                                  {!k.ok && (
                                    <>
                                      <StepInput
                                        decimals
                                        className={`form-input h-8 w-32 text-right text-xs ${!(num(k.qty) > 0) ? 'border-amber-500/60' : ''}`}
                                        value={k.qty}
                                        onValueChange={(v) => setCheck(l.returnLineId, c, { qty: v })}
                                        placeholder="On how many"
                                        aria-label={`${c}: failed on how many`}
                                      />
                                      <input
                                        className={`form-input h-8 min-w-[200px] flex-1 text-xs ${k.why.trim().length < 3 ? 'border-amber-500/60' : ''}`}
                                        value={k.why}
                                        onChange={(e) => setCheck(l.returnLineId, c, { why: e.target.value })}
                                        placeholder="Why"
                                        aria-label={`${c}: why it failed`}
                                      />
                                    </>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      {f.inspected > 0 && (
                        <p className={`mt-2 text-xs tabular-nums ${f.ok ? 'text-emerald-600' : 'text-red-500'}`}>
                          {f.ok
                            ? `Inspected ${qty(f.inspected)} = ${parts.join(' + ')} ✓`
                            : `${parts.join(' + ')} = ${qty(f.ends)}, not the ${qty(f.inspected)} inspected — every piece ends in one place.`}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
            </Section>
          )
        })
      )}
    </FormFrame>
  )
}

/**
 * Send back for rework (R32): the rework pieces of one receipt, held in one
 * store, go back to the job worker on a REWORK challan — the same order line,
 * no new charge. When they come back they are received and inspected again.
 */
export function ReworkDialog({ lines, onClose, onSaved }: { lines: ReworkHeld[]; onClose: () => void; onSaved: (message: string) => void }) {
  const head = lines[0]
  const [qtys, setQtys] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.returnLineId, String(l.held)])))
  const [expectedBackOn, setExpectedBackOn] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [transporter, setTransporter] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [lrDate, setLrDate] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [eWayBillDate, setEWayBillDate] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(newRequestId())

  const eWayNo = eWayBillNo.replace(/\s+/g, '')
  const eWayNoBad = eWayNo !== '' && !/^\d{12}$/.test(eWayNo)
  const going = lines.filter((l) => num(qtys[l.returnLineId]) > 0)

  const save = async () => {
    setError(null)
    if (!going.length) return setError('Type how much goes back on at least one line.')
    const over = going.find((l) => num(qtys[l.returnLineId]) > l.held + 1e-9)
    if (over) return setError(`${over.item.name}: only ${qty(over.held)} ${over.item.uom?.symbol ?? ''} from ${over.returnNumber} is held for rework.`)
    if (eWayNoBad) return setError(`${eWayNo} is not an e-way bill number: it is 12 digits.`)
    setSaving(true)
    try {
      const res = await api.post<{ message: string }>(`/inventory/job-work/receipts/${head.returnId}/rework`, {
        lines: going.map((l) => ({ returnLineId: l.returnLineId, qty: num(qtys[l.returnLineId]) })),
        expectedBackOn: expectedBackOn || null,
        vehicleNo: vehicleNo.trim() || null,
        transporter: transporter.trim() || null,
        lrNumber: lrNumber.trim() || null,
        lrDate: lrDate || null,
        eWayBillNo: eWayNo || null,
        eWayBillDate: eWayBillDate || null,
        notes: notes.trim() || null,
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      onSaved(res.message)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={RotateCcw}
      title={`Send back for rework — ${head.returnNumber}`}
      subtitle={`${head.jobWorker.name}${head.order ? ` · ${head.order.orderNumber}` : ''} · from ${head.store.name}. A rework challan on the same order, with no new charge. When it comes back it is received and inspected again.`}
      width="max-w-4xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <RotateCcw size={15} />} Send back
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={`${going.length} of ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} going back`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={RotateCcw} title="What goes back">
        <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
          <table className="data-table w-full [&>tbody>tr>td]:px-3 [&>thead>tr>th]:px-3">
            <thead>
              <tr>
                <th>Item</th>
                <th style={{ textAlign: 'right' }}>Held for rework</th>
                <th style={{ textAlign: 'right' }}>Send back</th>
                <th>Round</th>
              </tr>
            </thead>
            <tbody data-grid>
              {lines.map((l) => {
                const uom = l.item.uom?.symbol ?? ''
                const over = num(qtys[l.returnLineId]) > l.held + 1e-9
                return (
                  <tr key={l.returnLineId} data-grid-row className="align-top">
                    <td className="min-w-[200px] pt-2.5 text-sm">
                      <span className="font-medium text-foreground">{l.item.name}</span>
                      <span className="text-muted-foreground block font-mono text-[11px]">{l.item.code}</span>
                    </td>
                    <td className="whitespace-nowrap pt-2.5 text-right text-sm tabular-nums">
                      {qty(l.held)} {uom}
                    </td>
                    <td className="min-w-[140px]">
                      <div className="relative">
                        <StepInput
                          decimals
                          className={`form-input h-9 pr-10 text-right ${over ? 'border-red-500/60' : ''}`}
                          value={qtys[l.returnLineId] ?? ''}
                          onValueChange={(v) => setQtys((p) => ({ ...p, [l.returnLineId]: v }))}
                          aria-label={`Send back ${l.item.name}`}
                        />
                        {uom && <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{uom}</span>}
                      </div>
                      {over && <p className="mt-1 text-right text-[11px] text-red-500">More than is held</p>}
                    </td>
                    <td className="whitespace-nowrap pt-2.5 text-sm">Rework round {l.nextRound}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Section icon={Truck} title="Dispatch">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block min-w-0">
            <span className="form-label">Expected back</span>
            <input type="date" className="form-input" value={expectedBackOn} onChange={(e) => setExpectedBackOn(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Vehicle number</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} placeholder="e.g. MH04AB1234" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Transporter</span>
            <input className="form-input" value={transporter} onChange={(e) => setTransporter(e.target.value)} placeholder="Who carries it" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR date</span>
            <input type="date" className="form-input" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill no.</span>
            <input className={`form-input ${eWayNoBad ? 'border-red-500/60' : ''}`} value={eWayBillNo} onChange={(e) => setEWayBillNo(e.target.value)} placeholder="12 digits, when needed" />
            {eWayNoBad && <span className="mt-1 block text-[11px] leading-snug text-red-500">12 digits</span>}
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill date</span>
            <input type="date" className="form-input" value={eWayBillDate} onChange={(e) => setEWayBillDate(e.target.value)} />
          </label>
          <label className="block min-w-0 sm:col-span-2 lg:col-span-4">
            <span className="form-label">Note</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What to put right" />
          </label>
        </div>
      </Section>
    </FormFrame>
  )
}

/** Cancel an inspection (R31), with a reason: what it inspected waits to be inspected again. */
export function CancelInspectionDialog({
  inspection,
  onClose,
  onSaved,
}: {
  inspection: { id: string; inspectionNumber: string }
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    if (reason.trim().length < 5) return setError('Say why — one line is enough.')
    setSaving(true)
    setError(null)
    try {
      const res = await api.patch<{ message: string }>(`/inventory/job-work/receipts/inspections/${inspection.id}/cancel`, { reason: reason.trim() })
      onSaved(res.message)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={Ban}
      title={`Cancel ${inspection.inspectionNumber}`}
      subtitle="Only while nothing it passed has moved on and no rework from its receipt has gone back. What it inspected goes back to To inspect."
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
          {saving ? <Loader2 size={15} className="animate-spin" /> : null} Cancel inspection
        </button>
      }
    >
      <label className="block space-y-1">
        <span className="form-label">Why *</span>
        <textarea className="form-input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Counted on the wrong receipt" />
      </label>
    </FormFrame>
  )
}
