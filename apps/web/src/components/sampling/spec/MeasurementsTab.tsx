'use client'
import { useMemo, useState } from 'react'
import { ListPlus, Plus, Ruler } from 'lucide-react'
import { SAMPLE_MEASURE_MAX_POINTS, type MeasurementPointOption, type SampleSpecGap } from '@ld-erp/shared'
import { api, apiErrorMessage, can } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import type { Lookups } from '../types'
import {
  clearTargets,
  limitDecimals,
  measureColumns,
  moveRow,
  newPoint,
  plural,
  pointHasData,
  type MeasurePoint,
  type SpecDraft,
} from '../specRules'
import { addAllLabel, howToOf, inMaster, pickInto, pointChoices, pointsToAdd } from '../measurePoints'
import { CELL, RowTools, sameBoxOnLine, TabGaps, TH, useConfirm } from './parts'

type Update = (change: (d: SpecDraft) => SpecDraft) => void

/**
 * Measurements as the tech pack lays them out: one row per point, with its
 * tolerance and unit, and the target for each size the round makes. Every
 * colour is measured alike. Saved as the flat list QC reads, one entry per
 * point and size.
 *
 * A line grid of the ERP: Enter goes down a column (all of one size's
 * targets, point after point), Alt+A adds a point, Alt+Delete removes one.
 *
 * Points are picked from Masters → Measurement Parameters (owner, 15 Dec
 * 2026), the sample's garment points first; a pick fills its tolerance and
 * unit, and its how-to note shows under it. Whoever may make or edit a sample
 * can add a point the master lacks ("+ New point") and add the garment's whole
 * set at once. A name typed before the master existed stays, marked.
 */
export function MeasurementsTab({
  draft,
  update,
  lookups,
  gaps,
  garment,
}: {
  draft: SpecDraft
  update: Update
  lookups: Lookups
  gaps: SampleSpecGap[]
  /** The sample style's garment type: its points come first and "Add all" adds them. */
  garment: string | null
}) {
  const { ask, dialog } = useConfirm()
  const canAdd = can('sampling', 'create') || can('sampling', 'edit')
  // Points added from here this visit, offered until the lists are next read.
  const [added, setAdded] = useState<MeasurementPointOption[]>([])
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const master = useMemo(() => {
    const listed = lookups.measurementPoints ?? []
    return [...listed, ...added.filter((a) => !listed.some((m) => m.id === a.id))]
  }, [lookups.measurementPoints, added])
  const choices = useMemo(() => pointChoices(master, garment), [master, garment])
  const adding = pointsToAdd(draft.points, master, garment)
  // A pick never changes the unit, or a tolerance typed, under figures already on the row.
  const pick = (p: MeasurePoint, name: string) => {
    const point = master.find((m) => m.name === name)
    setPoint(p.key, point ? pickInto(p, point) : { name })
  }
  const newMasterPoint = async (p: MeasurePoint, typed: string) => {
    setNote(null)
    try {
      const res = await api.post<{ data: MeasurementPointOption; isActive: boolean }>('/sampling/measurement-points', {
        name: typed,
        tolerance: p.tolerance.trim() ? Number(p.tolerance) : null,
        unit: p.unit,
        garmentType: garment?.trim() || null,
      })
      const point = res.data
      if (res.isActive === false) {
        // Used here as the master spells it, but not offered on other samples.
        setPoint(p.key, { name: point.name })
        setNote({
          ok: false,
          text: `${point.name} is switched off in Measurement Parameters: it is used here, but not offered on other samples until it is switched on there.`,
        })
        return
      }
      setAdded((list) => [...list, point])
      setPoint(p.key, pickInto(p, point))
      setNote({ ok: true, text: `${point.name} is in Measurement Parameters now, for the next sample too.` })
    } catch (err) {
      setNote({ ok: false, text: apiErrorMessage(err, `${typed} could not be added to Measurement Parameters.`) })
    }
  }
  const addAll = () => {
    // Empty rows give way to the points added.
    const filled = (p: MeasurePoint) => !!p.name.trim() || pointHasData(p)
    const { add, leftOut } = pointsToAdd(draft.points.filter(filled), master, garment)
    update((d) => ({ ...d, points: [...d.points.filter(filled), ...add] }))
    setNote(
      leftOut > 0
        ? { ok: false, text: `${plural(leftOut, 'point')} left out: a round measures up to ${SAMPLE_MEASURE_MAX_POINTS} points.` }
        : { ok: true, text: `${plural(add.length, 'point')} added. Fill in the targets for each size.` }
    )
  }
  const columns = measureColumns(draft)
  const sizeCode = (id: string) => lookups.sizes.find((z) => z.id === id)?.code ?? 'Unknown size'
  const setPoint = (key: string, patch: Partial<MeasurePoint>) =>
    update((d) => ({ ...d, points: d.points.map((p) => (p.key === key ? { ...p, ...patch } : p)) }))
  const setTarget = (p: MeasurePoint, sizeId: string, v: string) =>
    setPoint(p.key, { targets: { ...p.targets, [sizeId]: limitDecimals(v, 2) } })
  const addPoint = () =>
    update((d) => ({ ...d, points: [...d.points, newPoint(d.points.at(-1)?.unit ?? 'cm')] }))
  const removePoint = (p: MeasurePoint, i: number) => {
    const go = () => update((d) => ({ ...d, points: d.points.filter((x) => x.key !== p.key) }))
    if (!pointHasData(p)) return go()
    const targets = Object.values(p.targets).filter((v) => v.trim() !== '').length
    ask({
      title: `Remove ${p.name.trim() || `point ${i + 1}`}?`,
      description: `${p.name.trim() || 'This point'} and its ${plural(targets, 'target')} come off the measurements. QC will not measure it.`,
      confirmLabel: 'Remove the point',
      run: go,
    })
  }
  const clearSize = (sizeId: string) => {
    const n = draft.points.filter((p) => (p.targets[sizeId] ?? '').trim() !== '').length
    ask({
      title: `Clear the targets for size ${sizeCode(sizeId)}?`,
      description: `This round makes no pieces of size ${sizeCode(sizeId)}, so its ${plural(n, 'target')} cannot be measured. Clearing takes them off; add pieces of the size in Style & colours instead to keep them.`,
      confirmLabel: 'Clear the targets',
      run: () => update((d) => clearTargets(d, sizeId)),
    })
  }
  const filledTargets = draft.points.reduce(
    (t, p) => t + Object.values(p.targets).filter((v) => v.trim() !== '').length,
    0
  )

  return (
    <div className="space-y-4">
      <Section
        icon={Ruler}
        title={
          draft.points.length ? `Measurement points (${draft.points.length})` : 'Measurement points'
        }
        actions={
          <>
            {canAdd && adding.add.length > 0 && (
              <button
                type="button"
                className="btn-secondary h-8 px-3 text-xs"
                title={`${adding.add.map((p) => p.name).join(', ')}, from Measurement Parameters`}
                onClick={addAll}
              >
                <ListPlus size={14} /> {addAllLabel(garment)}
              </button>
            )}
            <button
              type="button"
              className="btn-secondary h-8 px-3 text-xs"
              data-grid-add
              aria-keyshortcuts="Alt+A"
              disabled={draft.points.length >= SAMPLE_MEASURE_MAX_POINTS}
              title={
                draft.points.length >= SAMPLE_MEASURE_MAX_POINTS
                  ? `A round measures up to ${SAMPLE_MEASURE_MAX_POINTS} points`
                  : undefined
              }
              onClick={addPoint}
            >
              <Plus size={14} /> Add a point
            </button>
          </>
        }
      >
        {!columns.length && (
          <p className="border-border text-muted-foreground mb-3 rounded-lg border border-dashed p-3 text-xs">
            No sizes yet. Each size with pieces in Style & colours gets a column of targets here.
          </p>
        )}
        <div data-grid className="border-border bg-card overflow-x-auto rounded-lg border">
          <table className="w-full min-w-max text-sm" onKeyDownCapture={sameBoxOnLine}>
            <thead className="bg-secondary/60">
              <tr className="border-border border-b">
                <th className={cn(TH, 'w-10 pl-3')}>#</th>
                <th className={cn(TH, 'w-56')}>Point</th>
                <th className={cn(TH, 'w-28 text-right')}>Tolerance ±</th>
                <th className={cn(TH, 'w-24')}>Unit</th>
                {columns.map((c) => (
                  <th key={c.sizeId} className={cn(TH, 'w-28 text-right')}>
                    {c.made ? (
                      sizeCode(c.sizeId)
                    ) : (
                      <span className="flex flex-col items-end gap-1">
                        <span className="warn-text">{sizeCode(c.sizeId)} · not made</span>
                        <button
                          type="button"
                          className="text-primary font-medium normal-case tracking-normal hover:underline"
                          onClick={() => clearSize(c.sizeId)}
                        >
                          Clear
                        </button>
                      </span>
                    )}
                  </th>
                ))}
                <th className={cn(TH, 'w-24 pr-3')}>
                  <span className="sr-only">Move or remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {draft.points.map((p, i) => {
                const some = Object.values(p.targets).some((v) => v.trim() !== '')
                const named = p.name.trim()
                const listed = named ? inMaster(named, master) : true
                const how = named ? howToOf(named, master) : null
                return (
                  <tr key={p.key} data-grid-row className="border-border/50 border-b">
                    <td className="text-primary py-1.5 pl-3 pr-2 align-middle font-mono text-xs font-semibold">
                      {i + 1}
                    </td>
                    <td className="px-1.5 py-1.5 align-middle">
                      <SmartSelect
                        className={cn(CELL, 'w-full', some && !named && 'border-accent')}
                        value={p.name}
                        onChange={(e) => pick(p, e.target.value)}
                        onCreate={canAdd ? (typed) => void newMasterPoint(p, typed) : undefined}
                        createNoun="point"
                        aria-label={`Point ${i + 1} name`}
                      >
                        {/* The closed box's hint only: hidden, so the list does not offer it as a choice (16 Dec 2026). */}
                        <option value="" hidden>
                          Pick a point…
                        </option>
                        {!master.length && (
                          <option value="-none-" disabled>
                            No points yet: add them in Masters → Measurement Parameters
                          </option>
                        )}
                        {/* A name typed before the master existed, or in other capitals, stays the row's choice. */}
                        {named && !choices.some((m) => m.name === p.name) && <option value={p.name}>{p.name}</option>}
                        {choices.map((m) => (
                          <option
                            key={m.id}
                            value={m.name}
                            data-sub={[m.garmentTypes.length ? m.garmentTypes.join(', ') : 'Any garment', m.howToMeasure]
                              .filter(Boolean)
                              .join(' · ')}
                          >
                            {m.name}
                          </option>
                        ))}
                      </SmartSelect>
                      {!listed ? (
                        <p className="warn-text mt-0.5 text-[11px]">Not in Measurement Parameters</p>
                      ) : how ? (
                        <p className="text-muted-foreground mt-0.5 max-w-[14rem] truncate text-[11px]" title={how}>
                          {how}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-1.5 py-1.5 align-middle">
                      <StepInput
                        decimals
                        step={0.5}
                        max={100}
                        className={cn(CELL, 'w-full text-right tabular-nums')}
                        placeholder="0"
                        value={p.tolerance}
                        onValueChange={(v) => setPoint(p.key, { tolerance: limitDecimals(v, 2) })}
                        aria-label={`Point ${i + 1} tolerance, plus or minus`}
                      />
                    </td>
                    <td className="px-1.5 py-1.5 align-middle">
                      <SmartSelect
                        className={cn(CELL, 'w-full')}
                        value={p.unit}
                        onChange={(e) => setPoint(p.key, { unit: e.target.value as 'cm' | 'in' })}
                        aria-label={`Point ${i + 1} unit`}
                      >
                        <option value="cm">cm</option>
                        <option value="in">inch</option>
                      </SmartSelect>
                    </td>
                    {columns.map((c) => {
                      const v = p.targets[c.sizeId] ?? ''
                      return (
                        <td key={c.sizeId} className="px-1.5 py-1.5 align-middle">
                          <StepInput
                            decimals
                            step={0.5}
                            max={10000}
                            className={cn(
                              CELL,
                              'w-full text-right tabular-nums',
                              c.made && some && !v.trim() && 'border-accent',
                              !c.made && v.trim() && 'warn-text'
                            )}
                            placeholder="—"
                            value={v}
                            title={
                              c.made && some && !v.trim()
                                ? `No target for size ${sizeCode(c.sizeId)} yet`
                                : undefined
                            }
                            onValueChange={(next) => setTarget(p, c.sizeId, next)}
                            aria-label={`${p.name.trim() || `Point ${i + 1}`}, size ${sizeCode(c.sizeId)}: target in ${p.unit === 'in' ? 'inches' : 'cm'}`}
                          />
                        </td>
                      )
                    })}
                    <td className="py-1.5 pl-1 pr-3 align-middle">
                      <RowTools
                        index={i}
                        count={draft.points.length}
                        noun="point"
                        onMove={(dir) =>
                          update((d) => ({ ...d, points: moveRow(d.points, i, dir) }))
                        }
                        onRemove={() => removePoint(p, i)}
                      />
                    </td>
                  </tr>
                )
              })}
              {!draft.points.length && (
                <tr>
                  <td
                    colSpan={columns.length + 5}
                    className="text-muted-foreground px-3 py-4 text-center text-sm"
                  >
                    No measurement points yet. Add the points the tech pack gives, such as chest,
                    length and sleeve.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-muted-foreground mt-2 text-xs">
          {plural(draft.points.length, 'point')} · {plural(filledTargets, 'target')}
          {columns.length ? ` · sizes ${columns.map((c) => sizeCode(c.sizeId)).join(', ')}` : ''}
        </p>
        {note && <p className={cn('mt-1 text-xs', note.ok ? 'text-primary' : 'warn-text')}>{note.text}</p>}
      </Section>
      <TabGaps gaps={gaps} />
      {dialog}
    </div>
  )
}
