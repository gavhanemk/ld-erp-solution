'use client'

import { useEffect, useMemo, useState } from 'react'
import { Boxes, ClipboardList, Droplets, Loader2, Shuffle } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { allScanned, BundleQtyTable, capturedNow, type BundleRow, type QtyColumn, type QtyValues } from './BundleQtyTable'
import { addedHowFor, useAddedHow } from './BundlePicker'
import { ContractorField, ReasonPick, useLossReasons } from './FloorPicks'
import { ProcessFieldsForm } from './ProcessFieldsForm'
import { newClientKey, pcs, type Flow, type FlowStep, type FlowWashLot } from './types'
import { fieldData, fieldProblem, fieldsAt, type FieldValues } from '@/lib/processFields'

const n = (v: string | undefined) => Number(v) || 0

/**
 * Count a wash lot out (docs/16 R26). The usual way, bundle by bundle under
 * their own stickers (owner, 12 Dec 2026): every piece of each comes out, or
 * is damaged, rejected (a shade-off) or short, each loss with its reason.
 * When the washer mixed the bundles: size by size instead, with why, into new
 * bundles made out of the lot, whose stickers are printed after the save.
 */
export function CloseWashLotDialog({
  flow,
  step,
  lot,
  onClose,
  onSaved,
}: {
  flow: Flow
  step: FlowStep
  lot: FlowWashLot
  onClose: () => void
  onSaved: (message: string, madeIds: string[]) => void
}) {
  const atUnit = !!lot.vendor
  const lossWord = atUnit ? 'Lost at the unit' : 'Short'
  const codes = new Set(lot.bundles.map((b) => b.code))
  // What each of the lot's bundles holds in the wash now.
  const rows: BundleRow[] = useMemo(
    () =>
      flow.bundles
        .filter((b) => codes.has(b.code))
        .map((b) => ({
          id: b.id,
          code: b.code,
          size: b.size?.code ?? null,
          line: b.line ? `${b.line.style}${b.line.color ? ` ${b.line.color}` : ''}` : null,
          colour: b.line?.color ?? null,
          available: b.places.filter((p) => p.stepId === lot.stepId && p.bucket === 'WIP' && (p.vendorId ?? null) === (lot.vendor?.id ?? null)).reduce((s, p) => s + p.qty, 0),
          lineId: b.line?.id ?? '',
          sizeId: b.size?.id ?? '',
          lotNo: b.lotNo?.trim() || null,
        }))
        .filter((r) => r.available > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flow, lot],
  )
  const columns: QtyColumn[] = [
    { key: 'out', label: 'Out' },
    { key: 'damaged', label: 'Damaged', bad: true },
    { key: 'rejected', label: 'Rejected', bad: true },
    { key: 'short', label: lossWord, bad: true },
  ]
  const [mixed, setMixed] = useState(false)
  const [values, setValues] = useState<QtyValues>({})
  const [why, setWhy] = useState<Record<string, { damaged?: string; rejected?: string; short?: string }>>({})
  const [regroupReason, setRegroupReason] = useState('')
  const [reason, setReason] = useState('')
  const [theirChallanNo, setTheirChallanNo] = useState('')
  // At a unit charged by the kg: what came back weighs, for its charge.
  const unitOrder = atUnit ? flow.jobWorkOrders.find((j) => j.step.id === lot.stepId && j.vendor.id === lot.vendor!.id && j.status === 'OPEN') : undefined
  const unitOrderId = unitOrder?.id
  const [byKg, setByKg] = useState(false)
  useEffect(() => {
    if (!unitOrderId) return
    let alive = true
    api
      .get<{ data: { basis: string } }>(`/production/job-work-orders/${unitOrderId}/terms`)
      .then((r) => alive && setByKg(r.data.basis === 'PER_KG'))
      .catch(() => {
        // Read as by the piece; the save says if a weight is needed.
      })
    return () => {
      alive = false
    }
  }, [unitOrderId])
  const [weightKg, setWeightKg] = useState('')
  const [contractorId, setContractorId] = useState('')
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  // How each bundle was added — scanned, picked on the screen, typed — saved with it (24 Dec 2026).
  const added = useAddedHow()
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  const loss = useLossReasons()
  // The process's own fields: with the work on our floor, when goods come back at a unit (R31).
  const fields = fieldsAt(step.captureFields, atUnit ? 'return' : 'work')
  const [fieldValues, setFieldValues] = useState<FieldValues>({})

  // Size by size, when the washer mixed them: every colour line, size and fabric lot in the lot — bundles of
  // different fabric lots are never merged (G6, 24 Dec 2026).
  const lotsOf = useMemo(() => {
    const m = new Map<string, Set<string>>()
    for (const r of rows as Array<BundleRow & { lineId: string; sizeId: string; lotNo: string | null }>) m.set(`${r.lineId}|${r.sizeId}`, (m.get(`${r.lineId}|${r.sizeId}`) ?? new Set()).add((r.lotNo ?? '').toUpperCase()))
    return m
  }, [rows])
  const sizeRows: BundleRow[] = useMemo(() => {
    const by = new Map<string, BundleRow & { biggest: number; lotNo: string | null }>()
    for (const r of rows as Array<BundleRow & { lineId: string; sizeId: string; lotNo: string | null }>) {
      const k = `${r.lineId}|${r.sizeId}|${(r.lotNo ?? '').toUpperCase()}`
      const b = flow.bundles.find((x) => x.id === r.id)!
      const twoLots = (lotsOf.get(`${r.lineId}|${r.sizeId}`)?.size ?? 0) > 1
      const s = by.get(k) ?? { id: k, code: `Size ${r.size ?? '—'}${twoLots ? ` · ${r.lotNo ? `lot ${r.lotNo}` : 'no lot'}` : ''}`, size: r.size, line: r.line, available: 0, biggest: 0, lotNo: r.lotNo }
      s.available += r.available
      s.biggest = Math.max(s.biggest, b.qty)
      by.set(k, s)
    }
    return [...by.values()]
  }, [rows, flow, lotsOf])
  const shown = mixed ? sizeRows : rows
  const total = (id: string) => columns.reduce((s, c) => s + n(values[id]?.[c.key]), 0)
  const lines = shown.map((r) => ({
    id: r.id,
    code: r.code,
    available: r.available,
    out: n(values[r.id]?.out),
    damaged: n(values[r.id]?.damaged),
    rejected: n(values[r.id]?.rejected),
    short: n(values[r.id]?.short),
    damagedReasonId: why[r.id]?.damaged || null,
    rejectedReasonId: why[r.id]?.rejected || null,
    shortReasonId: why[r.id]?.short || null,
  }))
  const unbalanced = lines.find((l) => total(l.id) !== l.available)
  const unexplained = loss.required ? lines.find((l) => (l.damaged && !l.damagedReasonId) || (l.rejected && !l.rejectedReasonId) || (l.short && !l.shortReasonId)) : undefined
  const bad = lines.reduce((s, l) => s + l.damaged + l.rejected + l.short, 0)
  const out = lines.reduce((s, l) => s + l.out, 0)
  // Weighed as they come back: the pieces out and rejected.
  const weighed = out + lines.reduce((s, l) => s + l.rejected, 0)
  const kg = Number(weightKg) || 0
  const blocker = !shown.length
    ? 'Nothing of this lot is left in the wash.'
    : unbalanced
      ? `${unbalanced.code}: ${pcs(unbalanced.available)} in the wash, ${total(unbalanced.id)} accounted for. Every piece comes out, or is damaged, rejected or ${atUnit ? 'lost' : 'short'}.`
      : unexplained
        ? `${unexplained.code}: say why the pieces are ${unexplained.damaged && !unexplained.damagedReasonId ? 'damaged' : unexplained.rejected && !unexplained.rejectedReasonId ? 'rejected' : atUnit ? 'lost' : 'short'}.`
        : bad && !loss.required && reason.trim().length < 3
          ? 'Say what was wrong with the pieces not coming out.'
          : mixed && regroupReason.trim().length < 5
            ? 'Say how the washer mixed the bundles.'
            : byKg && weighed > 0 && !(kg > 0)
              ? `${unitOrder?.orderNumber ?? 'The unit’s order'} is charged by the kg: enter what the ${pcs(weighed)} pieces back weigh.`
              : fieldProblem(fields, fieldValues, out > 0)

  // The new bundles a mixed lot makes, size by size: of the bundle size, by what comes out.
  const preview = mixed
    ? (sizeRows as Array<BundleRow & { biggest: number }>).map((r) => {
        const o = n(values[r.id]?.out)
        const chunks: number[] = []
        for (let left = o; left > 0; left -= Math.max(1, r.biggest)) chunks.push(Math.min(Math.max(1, r.biggest), left))
        return `${r.code}: ${chunks.length ? chunks.join(' + ') : 'one bundle for the losses'}`
      })
    : []

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    const loss = (l: (typeof lines)[number]) => ({
      damaged: l.damaged,
      rejected: l.rejected,
      short: l.short,
      damagedReasonId: l.damaged ? l.damagedReasonId : null,
      rejectedReasonId: l.rejected ? l.rejectedReasonId : null,
      shortReasonId: l.short ? l.shortReasonId : null,
    })
    try {
      const res = await api.post<{ message?: string; data: { madeIds?: string[] } }>(`/production/wash-lots/${lot.id}/close`, {
        ...(mixed
          ? { mixed: { reason: regroupReason.trim(), sizes: lines.map((l) => ({ moLineId: l.id.split('|')[0], sizeId: l.id.split('|')[1], lotNo: (sizeRows.find((r) => r.id === l.id) as { lotNo?: string | null } | undefined)?.lotNo ?? null, out: l.out, ...loss(l) })) } }
          : { lines: lines.map((l) => ({ bundleId: l.id, out: l.out, ...loss(l) })) }),
        data: fieldData(fields, fieldValues),
        reason: reason.trim() || null,
        theirChallanNo: atUnit ? theirChallanNo.trim() || null : null,
        weightKg: byKg && kg > 0 ? kg : null,
        clientKey,
        contractorId: contractorId || undefined,
        scanned: !mixed && allScanned(lines.map((l) => ({ bundleId: l.id })), scanned),
        addedHow: addedHowFor(lines.map((l) => l.id), added.how),
        capturedAt: capturedNow(),
      })
      onSaved(res.message ?? 'Counted out.', res.data.madeIds ?? [])
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not count the lot out.')
    } finally {
      setSaving(false)
    }
  }

  const reasonCell = (r: BundleRow) => {
    const v = values[r.id] ?? {}
    const picks = (['rejected', 'damaged', 'short'] as const).filter((k) => n(v[k]) > 0)
    if (!picks.length) return <span className="text-muted-foreground text-xs">—</span>
    return (
      <div className="space-y-1">
        {picks.map((k) => (
          <ReasonPick
            key={k}
            reasons={loss.reasons}
            value={why[r.id]?.[k] ?? ''}
            onChange={(id) => setWhy((w) => ({ ...w, [r.id]: { ...w[r.id], [k]: id } }))}
            label={`${r.code} ${k === 'short' ? (atUnit ? 'lost' : 'short') : k}: why`}
            missing={loss.required && !why[r.id]?.[k]}
          />
        ))}
      </div>
    )
  }

  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={Droplets}
      title={`Count out ${lot.code}`}
      subtitle={`${flow.mo.moNumber} · ${step.name}${lot.vendor ? ` at ${lot.vendor.name}` : ''} · ${lot.bundles.length} bundles, ${pcs(lot.pieces)} in`}
      width="max-w-5xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void save())} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Droplets size={15} />} Count out{out + bad ? ` · ${pcs(out + bad)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <ProblemNote problem={blocker} tried={saveTry.tried} /> : `${pcs(out)} out${bad ? `, ${bad} not` : ''}.`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Droplets} title="Counted out">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <ContractorField operationId={step.operationId} planned={step.contractor} value={contractorId} onChange={setContractorId} />
          {atUnit && (
            <label className="block">
              <span className="form-label">Their challan no.</span>
              <input className="form-input" value={theirChallanNo} maxLength={60} onChange={(e) => setTheirChallanNo(e.target.value)} />
            </label>
          )}
          {byKg && (
            <label className="block">
              <span className="form-label">Weight (kg)</span>
              <StepInput
                decimals
                className={`form-input text-right tabular-nums ${weighed > 0 && !(kg > 0) ? 'border-destructive/60' : ''}`}
                value={weightKg}
                step={0.5}
                placeholder="0"
                onValueChange={setWeightKg}
                aria-label="Weight in kg"
              />
              <span className="text-muted-foreground mt-1 block text-[11px]">The pieces out and rejected, as they came back.</span>
            </label>
          )}
          <label className="flex items-end gap-2 pb-2 text-sm sm:col-span-2">
            <input type="checkbox" className="accent-primary h-4 w-4" checked={mixed} onChange={(e) => (setMixed(e.target.checked), setValues({}), setWhy({}))} aria-label="The washer mixed the bundles" />
            <span>
              <Shuffle size={13} className="mr-1 inline" />
              The washer mixed the bundles: count out by size, into new bundles
            </span>
          </label>
        </div>
        {mixed && (
          <label className="mt-3 block">
            <span className="form-label">How they were mixed</span>
            <input className="form-input" value={regroupReason} maxLength={500} placeholder="Both nets emptied into one load" onChange={(e) => setRegroupReason(e.target.value)} />
          </label>
        )}
      </Section>
      {fields.length > 0 && (
        <Section icon={ClipboardList} title={`${step.name} records`}>
          <ProcessFieldsForm fields={fields} values={fieldValues} onChange={(k, v) => setFieldValues((x) => ({ ...x, [k]: v }))} requireFilled={out > 0} idPrefix="lot" />
        </Section>
      )}
      <Section icon={Boxes} title={mixed ? 'Size by size' : 'Bundle by bundle, under their own stickers'}>
        <BundleQtyTable
          rows={shown}
          columns={columns}
          values={values}
          onChange={(row, col, v) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: v } }))}
          availableLabel="Pending pcs"
          fill={{ label: 'All out', column: 'out' }}
          empty="Nothing of this lot is left in the wash."
          scan={mixed ? undefined : { moId: flow.mo.id, scanned, onScanned: (id) => setScanned((s) => new Set(s).add(id)), what: 'this lot', column: 'out', onAdded: added.onAdded, onRemoved: (id) => { added.onRemoved(id); setScanned((s) => { const next = new Set(s); next.delete(id); return next }) }, stepName: step.name }}
          extraColumns={loss.reasons.length ? [{ key: 'why', label: 'Why', width: 'w-48', cell: reasonCell }] : []}
        />
        {mixed && preview.length > 0 && (
          <p className="text-muted-foreground mt-2 text-xs" data-regroup-preview>
            New bundles, numbered on from the order&apos;s last: {preview.join(' · ')}. Losses go on the last of each size. Their stickers open to print after the save.
          </p>
        )}
        {bad > 0 && !loss.required && (
          <label className="mt-3 block">
            <span className="form-label">What was wrong</span>
            <input className="form-input" value={reason} maxLength={500} placeholder="Shade-off after the wash" onChange={(e) => setReason(e.target.value)} />
          </label>
        )}
      </Section>
    </FormFrame>
  )
}
