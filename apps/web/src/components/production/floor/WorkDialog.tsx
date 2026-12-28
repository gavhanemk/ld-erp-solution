'use client'

import { bundleTail } from '@ld-erp/shared'
import { useEffect, useMemo, useState } from 'react'
import { Boxes, ClipboardList, Hammer, Loader2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SuggestInput } from '@/components/ui/SuggestInput'
import { allScanned, BundleQtyTable, capturedNow, overRows, rowTotal, type QtyColumn, type QtyValues } from './BundleQtyTable'
import { addedHowFor, useAddedHow } from './BundlePicker'
import { ContractorField, ReasonPick, useLossReasons } from './FloorPicks'
import { ProcessFieldsForm } from './ProcessFieldsForm'
import { StageSumCell } from './StageSumCell'
import { MaterialGate, materialRoom, useMaterial } from './StageMaterial'
import { bundleRows } from './useFlow'
import { isCheck, newClientKey, pcs, type Flow } from './types'
import { fieldData, fieldProblem, fieldsAt, type FieldValues } from '@/lib/processFields'

/**
 * Work done at a step on pieces in hand there, bundle by bundle. At a check:
 * passed, failed, sent for rework, damaged, or set aside as B-grade. At any
 * other step: done, damaged, sent for rework, or B-grade. Pieces not there
 * when counted are short at the step. Whatever is not entered stays in hand.
 * Damaged, failed and short pieces need a reason, and then wait for a
 * decision. The process's own fields (washing's recipe, shrinkage) are asked
 * with the work, and each bundle shows its stage sum as it is entered (R31, R32).
 */
export function WorkDialog({ flow, stepId, onClose, onSaved }: { flow: Flow; stepId: string; onClose: () => void; onSaved: (message: string) => void }) {
  const step = flow.steps.find((s) => s.id === stepId)!
  const check = isCheck(step)
  const rows = useMemo(() => bundleRows(flow.bundles, { stepId, bucket: 'WIP' }), [flow, stepId])
  const columns: QtyColumn[] = check
    ? [
        { key: 'done', label: 'Good' },
        { key: 'rework', label: 'Rework' },
        { key: 'rejected', label: 'Rejected', bad: true },
        { key: 'damaged', label: 'Damaged', bad: true },
        { key: 'bGrade', label: 'B-grade' },
        { key: 'short', label: 'Short', bad: true },
      ]
    : [
        { key: 'done', label: 'Done' },
        { key: 'rework', label: 'Rework' },
        { key: 'damaged', label: 'Damaged', bad: true },
        { key: 'bGrade', label: 'B-grade' },
        { key: 'short', label: 'Short', bad: true },
      ]
  // Rework from a check usually goes back to the work before it.
  const earlier = flow.steps.filter((s) => s.sequence <= step.sequence)
  const defaultRework = check ? [...earlier].reverse().find((s) => s.id !== step.id && !isCheck(s) && s.kind !== 'CUTTING') ?? step : step
  const [values, setValues] = useState<QtyValues>({})
  const [reworkStepId, setReworkStepId] = useState(defaultRework.id)
  const [reason, setReason] = useState('')
  // Work starts with the routing's contractor for this step, if it names one; a check is the checker's.
  const [personName, setPersonName] = useState(!check ? step.contractor?.name ?? '' : '')
  // This process's contractors in the Contractors master, to pick from.
  const [listed, setListed] = useState<Array<{ id: string; name: string }>>([])
  useEffect(() => {
    let alive = true
    api
      .get<{ data: Array<{ id: string; name: string }> }>(`/production/contractors?operationId=${encodeURIComponent(step.operationId)}`)
      .then((res) => alive && setListed(res.data))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [step.operationId])
  const people = useMemo(() => {
    const own = step.contractor
    return [
      ...(own ? [{ value: own.name, label: 'on the routing' }] : []),
      ...listed.filter((c) => c.id !== own?.id).map((c) => ({ value: c.name, label: 'Contractors master' })),
    ]
  }, [listed, step.contractor])
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  // Refused for the stage's material (26 Dec 2026): whether this person may allow it, and the reason they give.
  const [materialShort, setMaterialShort] = useState<{ mayAllow: boolean } | null>(null)
  const [materialReason, setMaterialReason] = useState('')
  // The stage's material, said up front (28 Dec 2026, the owner): what can be recorded before anything is typed.
  const material = useMaterial(flow.mo.id)
  const stageMaterial = material?.stages.find((m) => m.stepId === stepId)
  const allowing = (!!materialShort?.mayAllow || can('production', 'approve')) && materialReason.trim().length >= 3
  const [clientKey] = useState(newClientKey)
  // Who did it (R37), the bundles scanned (R20–R23), and why each lot is damaged or failed (§4.4).
  const [contractorId, setContractorId] = useState('')
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  // How each bundle was added — scanned, picked on the screen, typed — saved with it (24 Dec 2026).
  const added = useAddedHow()
  const loss = useLossReasons()
  const [why, setWhy] = useState<Record<string, { damaged?: string; rejected?: string; short?: string }>>({})
  // Rejected at a check: the earlier stage that caused it, picked for each bundle (Step 5, audit G15) — no default.
  const [caused, setCaused] = useState<Record<string, string>>({})
  const causers = flow.steps.filter((s) => s.sequence < step.sequence && !isCheck(s) && !s.skippedAt)
  // The process's own fields, asked with the work (docs/16 R31).
  const workFields = fieldsAt(step.captureFields, 'work')
  const [fieldValues, setFieldValues] = useState<FieldValues>({})
  const stagesOf = useMemo(() => new Map(flow.bundles.map((b) => [b.id, b.stages?.find((x) => x.stepId === stepId)])), [flow, stepId])

  const sum = (k: string) => rows.reduce((s, r) => s + (Number(values[r.id]?.[k]) || 0), 0)
  const lines = rows
    .map((r) => ({
      bundleId: r.id,
      done: Number(values[r.id]?.done) || 0,
      damaged: Number(values[r.id]?.damaged) || 0,
      rejected: Number(values[r.id]?.rejected) || 0,
      rework: Number(values[r.id]?.rework) || 0,
      bGrade: Number(values[r.id]?.bGrade) || 0,
      short: Number(values[r.id]?.short) || 0,
      damagedReasonId: why[r.id]?.damaged || null,
      rejectedReasonId: why[r.id]?.rejected || null,
      shortReasonId: why[r.id]?.short || null,
      rejectedCausedAtStepId: check && (Number(values[r.id]?.rejected) || 0) > 0 ? caused[r.id] || null : null,
    }))
    .filter((l) => rowTotal(values, l.bundleId, columns) > 0)
  const bad = sum('damaged') + sum('rejected') + sum('short')
  const over = overRows(rows, values, columns)
  const codeOf = (id: string) => rows.find((r) => r.id === id)?.code ?? 'A bundle'
  const unexplained = loss.required ? lines.find((l) => (l.damaged && !l.damagedReasonId) || (l.rejected && !l.rejectedReasonId) || (l.short && !l.shortReasonId)) : undefined
  // Asked in full when pieces were worked; a save of losses alone may leave them.
  const fieldsWrong = fieldProblem(workFields, fieldValues, sum('done') > 0)
  const uncaused = check && causers.length ? lines.find((l) => l.rejected > 0 && !l.rejectedCausedAtStepId) : undefined
  const blocker = !lines.length
    ? 'Enter the pieces worked on.'
    : over.length
      ? `Only ${pcs(over[0].available)} pcs available for ${bundleTail(over[0].code)}`
      : unexplained
        ? `${codeOf(unexplained.bundleId)}: say why the ${
            unexplained.damaged && !unexplained.damagedReasonId
              ? `${unexplained.damaged} ${unexplained.damaged === 1 ? 'piece is' : 'pieces are'} damaged`
              : unexplained.rejected && !unexplained.rejectedReasonId
                ? `${unexplained.rejected} ${unexplained.rejected === 1 ? 'piece' : 'pieces'} ${unexplained.rejected === 1 ? 'was rejected' : 'were rejected'}`
                : `${unexplained.short} ${unexplained.short === 1 ? 'piece is' : 'pieces are'} short`
          }.`
        : uncaused
          ? `${codeOf(uncaused.bundleId)}: say which stage caused the ${uncaused.rejected} rejected ${uncaused.rejected === 1 ? 'piece' : 'pieces'}.`
        : bad && !loss.required && reason.trim().length < 3
          ? `Say what was wrong with the ${check ? 'rejected' : 'damaged'} pieces${sum('short') ? ', or why pieces are short' : ''}.`
          : fieldsWrong

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${flow.mo.id}/steps/${stepId}/work`, {
        lines,
        reworkStepId: sum('rework') ? reworkStepId : null,
        data: fieldData(workFields, fieldValues),
        reason: reason.trim() || null,
        personName: personName.trim() || null,
        eventDate: date,
        notes: notes.trim() || null,
        clientKey,
        contractorId: contractorId || undefined,
        scanned: allScanned(lines, scanned),
        addedHow: addedHowFor(lines.map((l) => l.bundleId), added.how),
        capturedAt: capturedNow(),
        materialReason: allowing ? materialReason.trim() : undefined,
      })
      onSaved(res.message ?? 'Recorded.')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MATERIAL_SHORT') setMaterialShort({ mayAllow: !!(err.data as { mayAllow?: boolean } | undefined)?.mayAllow })
      setError(err instanceof ApiError ? err.message : 'Could not record it.')
    } finally {
      setSaving(false)
    }
  }

  const entered = columns.reduce((s, c) => s + sum(c.key), 0)
  const inHand = rows.reduce((s, r) => s + r.available, 0)
  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={check ? ClipboardList : Hammer}
      title={`${check ? 'Check' : 'Work'} at ${step.name}`}
      subtitle={`${flow.mo.moNumber} · ${pcs(inHand)} in hand at ${step.name}${step.instructions ? ` · ${step.instructions}` : ''}`}
      width="max-w-5xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Hammer size={15} />} {allowing ? 'Record with material pending' : `Record${entered ? ` · ${pcs(entered)} pcs` : ''}`}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : `${pcs(inHand - entered)} stay in hand.`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <MaterialGate st={stageMaterial} pieces={entered || inHand} reason={materialReason} onReason={setMaterialReason} />
      {/* Refused for the stage's material: a production manager may allow it, with a reason (26 Dec 2026). */}
      {materialShort?.mayAllow && !(materialRoom(stageMaterial) != null && (entered || inHand) > (materialRoom(stageMaterial) ?? 0)) && (
        <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2" data-material-allow>
          <label className="block">
            <span className="form-label">Allow it anyway — reason</span>
            <input
              className="form-input"
              value={materialReason}
              maxLength={500}
              placeholder="Why the work goes ahead of the material"
              onChange={(e) => setMaterialReason(e.target.value)}
              aria-label="Allow it anyway — reason"
            />
          </label>
          <p className="text-muted-foreground mt-1 text-xs">Saved as Material pending; it clears by itself once the store issues the material.</p>
        </div>
      )}
      {/* Who did it, when, and a note — first, as the sending window has its own. */}
      <Section icon={check ? ClipboardList : Hammer} title={`${check ? 'Checked' : 'Worked'} at ${step.name}`}>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="form-label">Done by</span>
            <SuggestInput className="form-input" value={personName} maxLength={120} placeholder={check ? 'Checker' : 'Line, operator or contractor'} onValueChange={setPersonName} suggestions={people} aria-label="Done by" />
          </label>
          <ContractorField operationId={step.operationId} planned={step.contractor} value={contractorId} onChange={setContractorId} />
          <label className="block">
            <span className="form-label">On</span>
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Note</span>
            <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
      </Section>
      {workFields.length > 0 && (
        <Section icon={ClipboardList} title={`${step.name} records`}>
          <ProcessFieldsForm fields={workFields} values={fieldValues} onChange={(k, v) => setFieldValues((x) => ({ ...x, [k]: v }))} requireFilled={sum('done') > 0} idPrefix="work" />
        </Section>
      )}
      <Section icon={Boxes} title="Bundles in hand">
        <BundleQtyTable
          rows={rows}
          columns={columns}
          values={values}
          onChange={(row, col, v) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: v } }))}
          availableLabel="Available pcs"
          fill={{ label: check ? 'All good' : 'All done', column: 'done' }}
          empty={`Nothing is in hand at ${step.name}. Receive what has been sent here first.`}
          scan={{ moId: flow.mo.id, scanned, onScanned: (id) => setScanned((s) => new Set(s).add(id)), what: 'this entry', onAdded: added.onAdded, onRemoved: (id) => { added.onRemoved(id); setScanned((s) => { const next = new Set(s); next.delete(id); return next }) }, stepName: step.name }}
          extraColumns={[
            // The stage sum, live (docs/16 R32): received = done + damaged + rejected + rework + short + in hand.
            {
              key: 'sum',
              label: 'Stage sum',
              width: 'w-56',
              cell: (r) => {
                const v = values[r.id] ?? {}
                return (
                  <StageSumCell
                    sum={stagesOf.get(r.id)}
                    stepId={stepId}
                    inHand={r.available}
                    check={check}
                    entered={{ done: Number(v.done) || 0, damaged: Number(v.damaged) || 0, rejected: Number(v.rejected) || 0, rework: Number(v.rework) || 0, bGrade: Number(v.bGrade) || 0, short: Number(v.short) || 0 }}
                  />
                )
              },
            },
            ...(check && causers.length && sum('rejected') > 0
              ? [
                  {
                    key: 'caused',
                    label: 'Caused at',
                    width: 'w-40',
                    cell: (r: (typeof rows)[number]) =>
                      (Number(values[r.id]?.rejected) || 0) > 0 ? (
                        <SmartSelect
                          className={`form-input h-8 text-xs ${caused[r.id] ? '' : 'border-destructive/60'}`}
                          value={caused[r.id] ?? ''}
                          onChange={(e) => setCaused((c) => ({ ...c, [r.id]: e.target.value }))}
                          aria-label={`${r.code} rejected: caused at`}
                        >
                          <option value="">Which stage…</option>
                          {causers.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </SmartSelect>
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      ),
                  },
                ]
              : []),
            ...(loss.reasons.length
              ? [
                  {
                    key: 'why',
                    label: check ? 'Why rejected / damaged / short' : 'Why damaged / short',
                    width: 'w-48',
                    cell: (r: (typeof rows)[number]) => {
                      const dmg = Number(values[r.id]?.damaged) || 0
                      const rej = Number(values[r.id]?.rejected) || 0
                      const sht = Number(values[r.id]?.short) || 0
                      if (!dmg && !rej && !sht) return <span className="text-muted-foreground text-xs">—</span>
                      return (
                        <div className="space-y-1">
                          {rej > 0 && (
                            <ReasonPick
                              reasons={loss.reasons}
                              value={why[r.id]?.rejected ?? ''}
                              onChange={(id) => setWhy((w) => ({ ...w, [r.id]: { ...w[r.id], rejected: id } }))}
                              label={`${r.code} rejected: why`}
                              missing={loss.required && !why[r.id]?.rejected}
                            />
                          )}
                          {dmg > 0 && (
                            <ReasonPick
                              reasons={loss.reasons}
                              value={why[r.id]?.damaged ?? ''}
                              onChange={(id) => setWhy((w) => ({ ...w, [r.id]: { ...w[r.id], damaged: id } }))}
                              label={`${r.code} damaged: why`}
                              missing={loss.required && !why[r.id]?.damaged}
                            />
                          )}
                          {sht > 0 && (
                            <ReasonPick
                              reasons={loss.reasons}
                              value={why[r.id]?.short ?? ''}
                              onChange={(id) => setWhy((w) => ({ ...w, [r.id]: { ...w[r.id], short: id } }))}
                              label={`${r.code} short: why`}
                              missing={loss.required && !why[r.id]?.short}
                            />
                          )}
                        </div>
                      )
                    },
                  },
                ]
              : []),
          ]}
        />
        {/* What the rework and damaged pieces just entered need: where they are put right, and what was wrong. */}
        {(sum('rework') > 0 || bad > 0) && (
          <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            {sum('rework') > 0 && (
              <label className="block">
                <span className="form-label">Rework put right by</span>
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
            {bad > 0 && (
              <label className="block sm:col-span-2">
                <span className="form-label">{loss.required ? 'A note on what was wrong (optional)' : `What was wrong${check ? ', and where it went wrong' : ''}`}</span>
                <input className="form-input" value={reason} maxLength={500} placeholder={check ? 'Open side seam — stitching' : 'Needle holes on the collar'} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}
          </div>
        )}
      </Section>
      <p className="text-muted-foreground text-xs">
        {check
          ? 'Good pieces can go on. Rework goes to the step you pick and comes back here to be checked again. Rejected and damaged pieces wait for a decision: rework, B-grade, or written off.'
          : 'Done pieces can go on. Rework is put right and counted done then — not twice. Damaged pieces wait for a decision: rework, B-grade, or written off.'}{' '}
        Short pieces wait to be found or written off.
      </p>
    </FormFrame>
  )
}
