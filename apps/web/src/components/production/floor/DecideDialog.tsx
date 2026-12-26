'use client'

import { bundleTail } from '@ld-erp/shared'
import { useMemo, useState } from 'react'
import { Boxes, Gavel, Loader2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { allScanned, BundleQtyTable, capturedNow, overRows, type QtyValues } from './BundleQtyTable'
import { addedHowFor, useAddedHow } from './BundlePicker'
import { ContractorField, ReasonPick, useLossReasons } from './FloorPicks'
import { bundleRows } from './useFlow'
import { isCheck, newClientKey, pcs, type Bucket, type Flow } from './types'

/**
 * A decision on pieces at a step: damaged or failed ones put right, set aside
 * as B-grade, written off, passed as they are, or checked again — or done ones
 * found faulty after all — or pieces short when counted here found, or
 * written off (docs/16 §4.3). Writing off and passing as they are need a
 * production manager. Every decision carries a reason. A transfer's short is
 * settled on the transfer, not here.
 */

type From = 'DAMAGED' | 'REJECTED' | 'DONE' | 'SHORT'
type To = 'REWORK' | 'B_GRADE' | 'SCRAPPED' | 'DONE' | 'WIP' | 'DAMAGED' | 'REJECTED'

const FROM_LABEL: Record<From, string> = { DAMAGED: 'Damaged', REJECTED: 'Rejected at the check', DONE: 'Done, found faulty after all', SHORT: 'Short when received here' }
const FROMS: From[] = ['DAMAGED', 'REJECTED', 'SHORT', 'DONE']

export function DecideDialog({
  flow,
  stepId,
  start,
  repair,
  onClose,
  onSaved,
}: {
  flow: Flow
  stepId: string
  /** The pieces it opens on: the short, from the stage's "short when counted here". */
  start?: From
  /** From the bundle's page (Step 6): its rejected pieces, to repair, by the stage that caused them when one is known. */
  repair?: { bundleId: string; reworkStepId?: string | null }
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const step = flow.steps.find((s) => s.id === stepId)!
  const manager = can('production', 'approve')
  // Short here: what the step holds short, less what is still open on transfers counted in here.
  const onTransfers = useMemo(() => {
    const open = new Map<string, number>()
    for (const t of flow.transfers.filter((x) => x.toStep.id === stepId && x.status !== 'CANCELLED')) {
      for (const l of t.lines) open.set(l.bundle.id, (open.get(l.bundle.id) ?? 0) + Math.max(0, l.shortQty - l.settledQty))
    }
    return open
  }, [flow, stepId])
  const rowsOf = (bucket: Bucket) => {
    const all = bundleRows(flow.bundles, { stepId, bucket })
    return bucket === 'SHORT' ? all.map((r) => ({ ...r, available: r.available - (onTransfers.get(r.id) ?? 0) })).filter((r) => r.available > 0) : all
  }
  const held = (bucket: Bucket) => rowsOf(bucket).reduce((s, r) => s + r.available, 0)
  const fromOptions = FROMS.filter((f) => held(f) > 0)
  const [from, setFrom] = useState<From>(start && fromOptions.includes(start) ? start : (fromOptions[0] ?? 'DAMAGED'))
  const toOptions: Array<{ value: To; label: string; manager?: boolean }> =
    from === 'SHORT'
      ? [
          { value: 'WIP', label: 'Found: back in hand' },
          { value: 'SCRAPPED', label: 'Write them off', manager: true },
        ]
      : from === 'DONE'
      ? [
          { value: 'DAMAGED', label: 'Damaged' },
          ...(isCheck(step) ? [{ value: 'REJECTED' as To, label: 'Rejected at the check' }] : []),
        ]
      : [
          { value: 'REWORK', label: 'Repair (put right)' },
          { value: 'B_GRADE', label: 'Set aside as B-grade' },
          ...(isCheck(step) ? [{ value: 'WIP' as To, label: 'Check them again' }] : []),
          { value: 'DONE', label: 'Pass them as they are', manager: true },
          { value: 'SCRAPPED', label: 'Write them off', manager: true },
        ]
  const [to, setTo] = useState<To>(repair && toOptions.some((o) => o.value === 'REWORK') ? 'REWORK' : toOptions[0].value)
  const earlier = flow.steps.filter((s) => s.sequence <= step.sequence)
  const [reworkStepId, setReworkStepId] = useState(repair?.reworkStepId && earlier.some((s) => s.id === repair.reworkStepId) ? repair.reworkStepId : step.id)
  // Repair from the bundle's page: all its rejected pieces here, to start with.
  const [values, setValues] = useState<QtyValues>(() => {
    const had = repair ? bundleRows(flow.bundles, { stepId, bucket: 'REJECTED' }).find((r) => r.id === repair.bundleId) : undefined
    return had ? { [had.id]: { qty: String(had.available) } } : {}
  })
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // Who did it (R37), the bundles scanned (R20–R23), and why done pieces are faulty after all (§4.4).
  const [contractorId, setContractorId] = useState('')
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  // How each bundle was added — scanned, picked on the screen, typed — saved with it (24 Dec 2026).
  const added = useAddedHow()
  const loss = useLossReasons()
  const [why, setWhy] = useState<Record<string, string>>({})
  const faulted = from === 'DONE'

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => rowsOf(from), [flow, stepId, from, onTransfers])
  const columns = [{ key: 'qty', label: 'Pieces' }]
  const lines = rows
    .map((r) => ({ bundleId: r.id, qty: Number(values[r.id]?.qty) || 0, lossReasonId: faulted ? why[r.id] || null : null }))
    .filter((l) => l.qty > 0)
  const total = lines.reduce((s, l) => s + l.qty, 0)
  const over = overRows(rows, values, columns)
  const needsManager = toOptions.find((o) => o.value === to)?.manager
  const unexplained = faulted && loss.required ? lines.find((l) => !l.lossReasonId) : undefined
  const blocker = !lines.length
    ? 'Enter how many pieces.'
    : over.length
      ? `Only ${pcs(over[0].available)} pcs available for ${bundleTail(over[0].code)}`
      : needsManager && !manager
        ? 'That needs a production manager.'
        : unexplained
          ? `${rows.find((r) => r.id === unexplained.bundleId)?.code ?? 'A bundle'}: say why the ${unexplained.qty} ${unexplained.qty === 1 ? 'piece' : 'pieces'} ${to === 'DAMAGED' ? (unexplained.qty === 1 ? 'is damaged' : 'are damaged') : 'failed'}.`
          : reason.trim().length < 5
            ? 'Say why, in a few words.'
            : null

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${flow.mo.id}/steps/${stepId}/decide`, {
        from,
        to,
        lines,
        reworkStepId: to === 'REWORK' ? reworkStepId : null,
        reason: reason.trim(),
        clientKey,
        contractorId: contractorId || undefined,
        scanned: allScanned(lines, scanned),
        addedHow: addedHowFor(lines.map((l) => l.bundleId), added.how),
        capturedAt: capturedNow(),
      })
      onSaved(res.message ?? 'Decided.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not record the decision.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={Gavel}
      title={`Decide at ${step.name}`}
      subtitle={`${flow.mo.moNumber}: what happens to pieces that are not right`}
      width="max-w-3xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Gavel size={15} />} Decide{total ? ` · ${pcs(total)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : null}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {/* The decision and why — first, as the sending window has its own; the pieces it is for below. */}
      <Section icon={Gavel} title="The decision">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
          <label className="block">
            <span className="form-label">The pieces</span>
            <SmartSelect
              className="form-input"
              value={from}
              onChange={(e) => {
                const f = e.target.value as From
                setFrom(f)
                setValues({})
                setTo(f === 'DONE' ? 'DAMAGED' : f === 'SHORT' ? 'WIP' : 'REWORK')
              }}
            >
              {FROMS.map((f) => (
                <option key={f} value={f} disabled={!held(f)} data-sub={`${pcs(held(f))} here`}>
                  {FROM_LABEL[f]}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block">
            <span className="form-label">Decision</span>
            <SmartSelect className="form-input" value={to} onChange={(e) => setTo(e.target.value as To)}>
              {toOptions.map((o) => (
                <option key={o.value} value={o.value} disabled={o.manager && !manager} data-sub={o.manager ? 'A production manager' : undefined}>
                  {o.label}
                </option>
              ))}
            </SmartSelect>
          </label>
          {to === 'REWORK' && (
            <label className="block">
              <span className="form-label">Put right by</span>
              <SmartSelect className="form-input" value={reworkStepId} onChange={(e) => setReworkStepId(e.target.value)}>
                {earlier.map((s) => (
                  <option key={s.id} value={s.id} data-sub={s.department.name}>
                    {s.name}
                    {s.id === step.id ? ' (here)' : ''}
                  </option>
                ))}
              </SmartSelect>
            </label>
          )}
          <ContractorField operationId={step.operationId} planned={step.contractor} value={contractorId} onChange={setContractorId} />
          <label className="block sm:col-span-2">
            <span className="form-label">Why</span>
            <input className="form-input" value={reason} maxLength={500} placeholder={from === 'SHORT' ? (to === 'WIP' ? 'Found under the table' : 'Not found anywhere') : to === 'SCRAPPED' ? 'Torn beyond repair' : to === 'B_GRADE' ? 'Small stain, sell as seconds' : 'Seam can be re-stitched'} onChange={(e) => setReason(e.target.value)} />
          </label>
        </div>
      </Section>
      <Section icon={Boxes} title={FROM_LABEL[from]}>
        <BundleQtyTable
          rows={rows}
          columns={columns}
          values={values}
          onChange={(row, col, v) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: v } }))}
          availableLabel="Available pcs"
          fill={{ label: 'All of them', column: 'qty' }}
          empty="None here."
          scan={{ moId: flow.mo.id, scanned, onScanned: (id) => setScanned((s) => new Set(s).add(id)), what: 'this decision', onAdded: added.onAdded, onRemoved: (id) => { added.onRemoved(id); setScanned((s) => { const next = new Set(s); next.delete(id); return next }) }, stepName: step.name }}
          extraColumns={
            faulted && loss.reasons.length
              ? [
                  {
                    key: 'why',
                    label: to === 'DAMAGED' ? 'Why damaged' : 'Why rejected',
                    width: 'w-48',
                    cell: (r) =>
                      Number(values[r.id]?.qty) > 0 ? (
                        <ReasonPick
                          reasons={loss.reasons}
                          value={why[r.id] ?? ''}
                          onChange={(id) => setWhy((w) => ({ ...w, [r.id]: id }))}
                          label={`${r.code}: why`}
                          missing={loss.required && !why[r.id]}
                        />
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      ),
                  },
                ]
              : []
          }
        />
      </Section>
    </FormFrame>
  )
}
