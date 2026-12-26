'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Eye, PencilLine, Search } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { holderOf, isCheck, type FlowStep, type StepFigures } from './types'

/**
 * Production Progress, colour and size wise (19 Dec 2026, the owner: "we need
 * to count colour and size wise"): one stage at a time, a row a colour and a
 * column a size, with totals both ways — the figures each colour's work card
 * sheets show, read for every colour at once. Pick the stage, then what to
 * count there; a row opens that colour's sheet at that stage.
 */

type Measure = 'done' | 'hand' | 'sent' | 'dmg' | 'bal'
type Filter = 'all' | 'way' | 'prog' | 'none' | 'done'
type SizeFig = StepFigures & { planned: number }

interface Line {
  moLineId: string
  color: string
  style: string
  totalQty: number
  jobCard: { id: string; jobCardNumber: string } | null
  sizes: Array<{ id: string; code: string; sequence: number; qty: number }>
  figures: Record<string, SizeFig[]>
}

const n = (v: number) => v.toLocaleString('en-IN')
// Nothing is 0 here, as in the order's figures above (owner's review, 22 Dec 2026), shown faint.
const dash = (v: number) => n(v)
const m3 = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 2 })

/** What the cutting sheet knows of the fabric: each colour's own, and each fabric's issued and used. */
interface CutFabric {
  itemId: string
  code: string
  uom: string | null
  fabric: boolean
  issued: number
  accounted: number
}
interface CutPrep {
  fabrics: CutFabric[]
  lines: Array<{ id: string; ownFabrics: string[] | null; ownFabricCodes: string[] }>
}
const pct = (a: number, b: number) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0)
const sum = (a: number[]) => a.reduce((s, v) => s + v, 0)

/** What each choice counts at a stage, in the words of that stage's sheet. */
function measuresFor(step: FlowStep, steps: FlowStep[]): Array<{ key: Measure; label: string }> {
  const cutting = step.kind === 'CUTTING'
  const outside = step.execution === 'OUTSOURCED'
  const next = step.next ? steps.find((s) => s.id === step.next!.id) : null
  return [
    { key: 'done', label: cutting ? 'Cut' : isCheck(step) ? 'Good' : 'Processed' },
    { key: 'hand', label: cutting ? 'Cut, to send' : outside ? 'With the unit' : 'In hand' },
    { key: 'sent', label: cutting ? `Sent to ${next?.name ?? 'next'}` : step.last ? 'Into finished goods' : 'Sent on' },
    { key: 'dmg', label: isCheck(step) ? 'Rejected / damaged' : 'Damaged' },
    { key: 'bal', label: 'Pending' },
  ]
}

/** One size's count at a stage. */
function valueOf(f: SizeFig | undefined, step: FlowStep, m: Measure) {
  if (!f) return 0
  const cutting = step.kind === 'CUTTING'
  switch (m) {
    case 'done':
      return f.completed
    case 'hand':
      return cutting ? f.waiting : step.execution === 'OUTSOURCED' ? f.atVendor : f.inHand + f.waiting
    case 'sent':
      return step.last ? f.packed : f.sentOn
    case 'dmg':
      // Damaged pieces later written off count once, as damaged; at cutting, its waste pieces.
      return f.damaged + f.rejected + (cutting ? f.scrapped : 0)
    case 'bal':
      return Math.max(0, f.planned - f.completed)
  }
}

export function ColourSizeView({
  moId,
  steps,
  version,
  mayRecord,
  onOpen,
}: {
  moId: string
  steps: FlowStep[]
  version: number
  /** May record on the sheets: a colour with work says Record, else View. */
  mayRecord: boolean
  onOpen: (jobCardId: string, stepId: string) => void
}) {
  const [lines, setLines] = useState<Line[] | null>(null)
  // Each colour's fabric, issued and used (owner's review, 22 Dec 2026): what the cutting sheet knows.
  const [prep, setPrep] = useState<CutPrep | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stageId, setStageId] = useState<string>(() => steps.find((s) => !s.skippedAt)?.id ?? steps[0]?.id ?? '')
  const [measure, setMeasure] = useState<Measure>('done')
  const [showPlan, setShowPlan] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ data: { lines: Line[] } }>(`/production/orders/${moId}/colour-size`)
      setLines(res.data.lines)
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the colour and size figures.')
    }
  }, [moId])
  // Read again whenever a sheet opened from here closes.
  useEffect(() => {
    void load()
    api
      .get<{ data: CutPrep }>(`/production/orders/${moId}/cutting`)
      .then((r) => setPrep(r.data))
      .catch(() => setPrep(null))
  }, [load, version, moId])

  const step = steps.find((s) => s.id === stageId) ?? steps[0]
  const fig = (l: Line, sizeId: string, stepId: string) => l.figures[sizeId]?.find((f) => f.stepId === stepId)
  // Every size of the order, in the size run's order: a colour without one shows it blank.
  const sizes = useMemo(() => {
    const all = new Map<string, { id: string; code: string; sequence: number }>()
    for (const l of lines ?? []) for (const z of l.sizes) if (!all.has(z.id)) all.set(z.id, z)
    return [...all.values()].sort((a, b) => a.sequence - b.sequence)
  }, [lines])

  if (error) {
    return (
      <p className="text-destructive flex items-start gap-1.5 text-sm">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {error}
      </p>
    )
  }
  if (!lines || !step) return <div className="skeleton h-72 w-full rounded-xl" />

  /** A colour's state at a stage: complete, under way or not started (left out, if the stage is). */
  const stateOf = (l: Line, s: FlowStep): Filter | 'skip' => {
    if (s.skippedAt) return 'skip'
    const fs = l.sizes.map((z) => fig(l, z.id, s.id)).filter(Boolean) as SizeFig[]
    if (fs.length && fs.every((f) => f.state === 'DONE' || f.completed >= f.planned)) return 'done'
    // Sent there and none of it received yet: on the way, not in progress.
    if (fs.some((f) => f.state === 'ON_THE_WAY') && fs.every((f) => f.state === 'ON_THE_WAY' || f.state === 'NOT_STARTED')) return 'way'
    if (fs.some((f) => f.state !== 'NOT_STARTED' || f.received + f.completed + f.inTransit > 0)) return 'prog'
    return 'none'
  }
  const stagePlanned = (s: FlowStep) => sum(lines.flatMap((l) => l.sizes.map((z) => fig(l, z.id, s.id)?.planned ?? z.qty)))
  const stageDone = (s: FlowStep) => sum(lines.flatMap((l) => l.sizes.map((z) => fig(l, z.id, s.id)?.completed ?? 0)))
  const allFigs = (pick: (f: SizeFig, s: FlowStep) => number, only?: (s: FlowStep) => boolean) =>
    sum(steps.filter((s) => !s.skippedAt && (!only || only(s))).flatMap((s) => lines.flatMap((l) => l.sizes.map((z) => {
      const f = fig(l, z.id, s.id)
      return f ? pick(f, s) : 0
    }))))

  // The order at a glance: the same figures the grid adds up.
  const cutStep = steps.find((s) => s.kind === 'CUTTING')
  const lastStep = [...steps].reverse().find((s) => !s.skippedAt)
  const orderQty = sum(lines.map((l) => l.totalQty))
  const cut = cutStep ? stageDone(cutStep) : 0
  const packed = lastStep ? allFigs((f) => f.packed, (s) => s.id === lastStep.id) : 0
  const inProduction = allFigs((f) => f.inTransit + f.inHand + f.waiting + f.atVendor + f.inRework, (s) => s.kind !== 'CUTTING')
  const damaged = allFigs((f, s) => valueOf(f, s, 'dmg'))
  const tiles: Array<{ value: number; label: string; note: string; tone?: 'warn' }> = [
    { value: orderQty, label: 'Order qty', note: `${lines.length} ${lines.length === 1 ? 'colour' : 'colours'} · ${sizes.length} ${sizes.length === 1 ? 'size' : 'sizes'}` },
    { value: cut, label: 'Cut', note: `${pct(cut, orderQty)}% of the order` },
    { value: inProduction, label: 'In production', note: 'after cutting, not yet packed' },
    { value: packed, label: 'Packed', note: `${pct(packed, orderQty)}% of the order` },
    { value: damaged, label: 'Damaged', note: 'at every stage', tone: damaged ? 'warn' : undefined },
  ]

  const measures = measuresFor(step, steps)
  const label = measures.find((m) => m.key === measure)?.label ?? ''
  const counts: Record<Filter, number> = { all: lines.length, way: 0, prog: 0, none: 0, done: 0 }
  for (const l of lines) {
    const st = stateOf(l, step)
    if (st !== 'skip') counts[st]++
  }
  const shown = lines.filter((l) => (filter === 'all' || stateOf(l, step) === filter) && `${l.color} ${l.jobCard?.jobCardNumber ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))
  const cellTone = (v: number, f: SizeFig | undefined) =>
    !v ? 'zero' : measure === 'done' && f && v >= f.planned ? 'full' : measure === 'bal' ? 'bal' : measure === 'dmg' ? 'bad' : ''
  const cellCls: Record<string, string> = {
    zero: 'text-muted-foreground',
    full: 'bg-emerald-500/10 text-emerald-700 font-semibold',
    bal: 'warn-text font-semibold',
    bad: 'text-red-500 font-semibold',
    '': 'text-foreground font-medium',
  }
  // The same, as text only: on a phone the size's tile already carries the green.
  const textCls: Record<string, string> = { ...cellCls, full: 'text-emerald-700 font-semibold' }
  const STATE: Record<Filter | 'skip', { label: string; cls: string }> = {
    all: { label: '', cls: '' },
    done: { label: 'Complete', cls: 'badge-success' },
    way: { label: 'On the way', cls: 'badge-purple' },
    prog: { label: 'In progress', cls: 'badge-info' },
    none: { label: 'Not started', cls: 'badge-neutral' },
    skip: { label: 'Left out', cls: 'badge-neutral' },
  }
  const totalBy = sizes.map((z) => sum(shown.map((l) => valueOf(fig(l, z.id, step.id), step, measure))))
  const planBy = sizes.map((z) => sum(shown.map((l) => (l.sizes.some((x) => x.id === z.id) ? fig(l, z.id, step.id)?.planned ?? 0 : 0))))
  const open = (l: Line) => l.jobCard && onOpen(l.jobCard.id, step.id)
  /**
   * A colour's fabric: its own (a colour-wise BOM), issued, used and left; else the order's, the same for every
   * colour, issued for the whole order. Each figure labelled, as parts rather than one run-on line (owner,
   * 22 Dec 2026: "not properly readable").
   */
  const fabricOf = (l: Line): { codes: string; shared: boolean; issued: number; used: number; unit: string } | null => {
    if (!prep) return null
    const pl = prep.lines.find((x) => x.id === l.moLineId)
    const own = pl?.ownFabrics ? prep.fabrics.filter((f) => pl.ownFabrics!.includes(f.itemId)) : null
    const of = (fs: CutPrep['fabrics'], shared: boolean) => ({
      codes: fs.map((f) => f.code).join(', '),
      shared,
      issued: fs.reduce((t, f) => t + f.issued, 0),
      used: fs.reduce((t, f) => t + f.accounted, 0),
      unit: fs[0]?.uom ?? '',
    })
    if (own && own.length) return of(own, false)
    if (pl?.ownFabricCodes.length) return { codes: pl.ownFabricCodes.join(', '), shared: false, issued: 0, used: 0, unit: '' }
    const shared = prep.fabrics.filter((f) => f.fabric)
    return shared.length ? of(shared, true) : null
  }
  const fabricNote = (l: Line) => {
    const f = fabricOf(l)
    if (!f) return <span>{l.style}</span>
    const figure = (label: string, v: number) => (
      <span>
        {label} <b className="text-foreground font-semibold">{m3(v)} {f.unit}</b>
      </span>
    )
    return (
      <>
        <span>
          Fabric <b className="text-foreground font-mono font-semibold">{f.codes}</b>
        </span>
        {f.shared && <span className="bg-secondary rounded px-1.5">Same for all colours</span>}
        {f.issued ? (
          <>
            {figure(f.shared ? 'Issued (whole order)' : 'Issued', f.issued)}
            {figure('Used', f.used)}
            {!f.shared && figure('Left', f.issued - f.used)}
          </>
        ) : (
          <span className="warn-text">Not issued yet</span>
        )}
      </>
    )
  }
  /** Whether a colour has work at this stage: at cutting until it is all cut; elsewhere, pieces there or coming. */
  const hasWork = (l: Line) => {
    if (!mayRecord || step.skippedAt) return false
    const fs = l.sizes.map((z) => fig(l, z.id, step.id)).filter(Boolean) as SizeFig[]
    if (step.kind === 'CUTTING') return stateOf(l, step) !== 'done'
    return fs.some((f) => f.inTransit + f.inHand + f.waiting + f.atVendor + f.inRework + f.damagedNow + f.rejectedNow + f.short > 0)
  }
  const shortCard = (l: Line) => l.jobCard?.jobCardNumber.split('-').pop() ?? '—'

  return (
    <div className="space-y-4">
      {/* The order at a glance: one slim line, not cards (owner's review, 22 Dec 2026): the stage cards are the ones to press. */}
      <dl className="border-border bg-secondary/30 flex flex-wrap items-stretch divide-x divide-border/70 rounded-lg border" aria-label="Order figures">
        {tiles.map((t) => (
          <div key={t.label} className="min-w-[7rem] flex-1 px-3 py-2">
            <dt className="text-muted-foreground text-xs font-medium">{t.label}</dt>
            <dd className="flex items-baseline gap-1.5">
              <span className={cn('text-lg font-bold tabular-nums', t.tone === 'warn' ? 'text-red-500' : 'text-foreground')}>{n(t.value)}</span>
              <span className="text-muted-foreground truncate text-xs">{t.note}</span>
            </dd>
          </div>
        ))}
      </dl>

      {/* The stage to count at, each with how far it has got. */}
      <div>
        <p className="text-muted-foreground mb-1.5 text-xs font-semibold uppercase tracking-wide">Stage · pick one to count</p>
        <div className="flex gap-2 overflow-x-auto pb-1 lg:grid lg:grid-cols-6 lg:overflow-visible" role="group" aria-label="Stage">
          {steps.map((s, i) => {
            const planned = stagePlanned(s)
            const done = stageDone(s)
            const p = pct(done, planned)
            const on = s.id === step.id
            // Pieces there now, or on their way; none and nothing done: it is still waiting for the stage before.
            const there = allFigs((f) => f.inHand + f.waiting + f.atVendor + f.inRework + f.inTransit, (x) => x.id === s.id)
            // On the way there is not there yet: said apart.
            const coming = allFigs((f) => f.inTransit, (x) => x.id === s.id)
            const before = [...steps.slice(0, i)].reverse().find((x) => !x.skippedAt)
            const waiting = !s.skippedAt && s.kind !== 'CUTTING' && done === 0 && there === 0 && before ? before.name : null
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setStageId(s.id)
                  setFilter('all')
                }}
                className={cn(
                  'border-border bg-card flex min-w-[9.5rem] cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 text-left shadow-sm transition-colors lg:min-w-0',
                  on ? 'border-primary ring-primary ring-1 bg-primary/5' : 'hover:border-primary/60 hover:bg-primary/5',
                  s.skippedAt && 'opacity-60',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums',
                      on ? 'bg-primary text-white' : p === 100 ? 'bg-emerald-600 text-white' : 'border-border text-muted-foreground border',
                    )}
                  >
                    {i + 1}
                  </span>
                  <span className={cn('text-foreground truncate text-sm font-semibold', s.skippedAt && 'line-through')}>{s.name}</span>
                </span>
                {holderOf(s).trim().toLowerCase() !== s.name.trim().toLowerCase() && (
                  <span className="text-muted-foreground truncate text-xs" title="Who does this stage's work">
                    {holderOf(s)}
                  </span>
                )}
                {s.skippedAt ? (
                  <span className="text-muted-foreground text-xs">Left out</span>
                ) : waiting ? (
                  <span className="text-muted-foreground text-xs">Waiting for {waiting}</span>
                ) : (
                  <>
                    <span className="text-muted-foreground flex justify-between gap-2 text-xs tabular-nums">
                      <span>
                        {n(done)} of {n(planned)}
                        {there - coming > 0 ? ` · ${n(there - coming)} here` : ''}
                        {coming > 0 ? ` · ${n(coming)} on the way` : ''}
                      </span>
                      <span className="text-foreground font-semibold">{p}%</span>
                    </span>
                    <span className="bg-secondary block h-1.5 overflow-hidden rounded-full">
                      <span className={cn('block h-full rounded-full', p === 100 ? 'bg-emerald-600' : 'bg-primary')} style={{ width: `${p}%` }} />
                    </span>
                  </>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* What to count, and which colours. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">Show</span>
          {/* One line, scrolled sideways on a phone rather than wrapped. */}
          <div className="border-border bg-secondary inline-flex max-w-full overflow-x-auto rounded-lg border p-0.5" role="group" aria-label="Show">
            {measures.map((m) => (
              <button
                key={m.key}
                type="button"
                aria-pressed={measure === m.key}
                onClick={() => setMeasure(m.key)}
                className={cn('whitespace-nowrap rounded-md px-2.5 py-1 text-xs sm:text-[13px]', measure === m.key ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground')}
              >
                {m.label}
              </button>
            ))}
          </div>
          <label className="text-muted-foreground inline-flex cursor-pointer items-center gap-1.5 text-xs">
            <input type="checkbox" checked={showPlan} onChange={(e) => setShowPlan(e.target.checked)} /> Order qty under each figure
          </label>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Colours">
            {(
              [
                ['all', 'All'],
                ['way', 'On the way'],
                ['prog', 'In progress'],
                ['none', 'Not started'],
                ['done', 'Complete'],
              ] as const
            ).map(([key, l]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
                className={cn('rounded-full border px-2.5 py-0.5 text-xs', filter === key ? 'border-primary bg-primary/10 text-primary font-semibold' : 'border-border text-muted-foreground hover:text-foreground')}
              >
                {l} {counts[key]}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-44">
            <Search size={14} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input type="search" className="form-input h-8 w-full pl-8 text-xs" placeholder="Find a colour" aria-label="Find a colour" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
      </div>

      {/* What the grid's colours mean, next to it (owner's review, 22 Dec 2026). */}
      <div className="text-muted-foreground hidden flex-wrap items-center justify-end gap-3 text-xs md:flex" aria-hidden>
        <span className="inline-flex items-center gap-1.5">
          <i className="inline-block h-2.5 w-2.5 rounded-sm border border-emerald-600 bg-emerald-500/15" /> Size complete
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="inline-block h-2.5 w-2.5 rounded-sm border border-amber-500 bg-amber-500/15" /> Balance to do
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="inline-block h-2.5 w-2.5 rounded-sm border border-red-500 bg-red-500/15" /> Damaged
        </span>
      </div>

      {/* A desk: the colour × size grid. */}
      <div className="border-border -mt-2 hidden overflow-x-auto rounded-lg border md:block">
        <table className="w-full border-separate border-spacing-0 text-sm tabular-nums">
          <thead className="bg-secondary text-muted-foreground text-xs uppercase tracking-wide">
            <tr>
              <th rowSpan={2} className="bg-secondary border-border sticky left-0 z-10 border-b px-3 py-2 text-left font-semibold">
                Colour
              </th>
              <th rowSpan={2} className="border-border w-28 whitespace-nowrap border-b px-3 py-2 text-left font-semibold">
                Work card
              </th>
              <th colSpan={sizes.length} className="border-border/60 border-b border-l px-3 py-1.5 text-center font-semibold normal-case tracking-normal">
                {step.name} · {label}, by size
              </th>
              <th rowSpan={2} className="border-border border-b border-l px-3 py-2 text-right font-semibold">
                Total
              </th>
              <th rowSpan={2} className="border-border w-40 border-b px-3 py-2 text-left font-semibold">
                Progress
              </th>
              <th rowSpan={2} className="border-border w-28 border-b px-3 py-2 text-left font-semibold">
                Status
              </th>
              <th rowSpan={2} className="border-border w-24 border-b" aria-label="Record" />
            </tr>
            <tr>
              {sizes.map((z) => (
                <th key={z.id} className="border-border/60 border-b border-l px-3 py-1.5 text-right font-semibold">
                  {z.code}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => {
              const st = stateOf(l, step)
              const done = sum(l.sizes.map((z) => fig(l, z.id, step.id)?.completed ?? 0))
              const planned = sum(l.sizes.map((z) => fig(l, z.id, step.id)?.planned ?? z.qty))
              const total = sum(l.sizes.map((z) => valueOf(fig(l, z.id, step.id), step, measure)))
              return (
                <tr
                  key={l.moLineId}
                  className={cn('group', l.jobCard && 'cursor-pointer')}
                  onClick={() => open(l)}
                  title={l.jobCard ? `Open ${l.color}'s ${step.name.toLowerCase()} sheet` : undefined}
                >
                  <td className="bg-card group-hover:bg-secondary border-border/60 sticky left-0 z-10 border-b px-3 py-2">
                    <span className="text-foreground whitespace-nowrap font-semibold">{l.color}</span>
                    <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">{fabricNote(l)}</div>
                  </td>
                  <td className="group-hover:bg-secondary border-border/60 text-foreground border-b px-3 py-2 font-mono text-sm">{shortCard(l)}</td>
                  {sizes.map((z) => {
                    const has = l.sizes.some((x) => x.id === z.id)
                    const f = fig(l, z.id, step.id)
                    const v = valueOf(f, step, measure)
                    return (
                      <td key={z.id} className={cn('border-border/60 border-b border-l px-3 py-1.5 text-right', has ? cellCls[cellTone(v, f)] : 'bg-secondary/40', 'group-hover:bg-secondary')}>
                        {has ? (
                          <>
                            <div>{dash(v)}</div>
                            {showPlan && <div className="text-muted-foreground text-xs font-normal">of {n(f?.planned ?? 0)}</div>}
                          </>
                        ) : null}
                      </td>
                    )
                  })}
                  <td className="bg-secondary/40 group-hover:bg-secondary border-border border-b border-l px-3 py-1.5 text-right font-semibold">
                    <div className="text-foreground">{dash(total)}</div>
                    {showPlan && <div className="text-muted-foreground text-xs font-normal">of {n(planned)}</div>}
                  </td>
                  <td className="group-hover:bg-secondary border-border/60 border-b px-3 py-2">
                    <span className="flex min-w-[7.5rem] items-center gap-2">
                      <span className="bg-secondary block h-1.5 flex-1 overflow-hidden rounded-full">
                        <span className={cn('block h-full rounded-full', done >= planned && planned ? 'bg-emerald-600' : 'bg-primary')} style={{ width: `${pct(done, planned)}%` }} />
                      </span>
                      <span className="text-foreground w-10 text-right text-sm font-medium">{pct(done, planned)}%</span>
                    </span>
                  </td>
                  <td className="group-hover:bg-secondary border-border/60 border-b px-3 py-2">
                    <span className={cn(STATE[st].cls, 'whitespace-nowrap')}>{STATE[st].label}</span>
                  </td>
                  <td className="group-hover:bg-secondary border-border/60 border-b px-2 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                    {l.jobCard && (
                      <button
                        type="button"
                        className={cn(hasWork(l) ? 'btn-secondary' : 'btn-ghost text-muted-foreground', 'h-8 whitespace-nowrap px-3 text-xs')}
                        onClick={() => open(l)}
                        title={hasWork(l) ? `Record ${l.color}'s work at ${step.name}` : `View ${l.color}'s ${step.name.toLowerCase()} sheet: nothing to record there yet`}
                      >
                        {hasWork(l) ? <PencilLine size={13} /> : <Eye size={13} />} {hasWork(l) ? 'Record' : 'View'}
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
            {!shown.length && (
              <tr>
                <td colSpan={sizes.length + 6} className="text-muted-foreground px-3 py-6 text-center text-sm">
                  No colour matches.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot className="bg-secondary">
            <tr className="font-semibold">
              <td className="bg-secondary border-border sticky left-0 z-10 border-t px-3 py-2">
                Total · {shown.length} {shown.length === 1 ? 'colour' : 'colours'}
              </td>
              <td className="border-border border-t" />
              {totalBy.map((t, i) => (
                <td key={sizes[i].id} className="border-border border-l border-t px-3 py-2 text-right">
                  {dash(t)}
                </td>
              ))}
              <td className="border-border border-l border-t px-3 py-2 text-right">{dash(sum(totalBy))}</td>
              <td colSpan={3} className="border-border border-t" />
            </tr>
            <tr className="text-muted-foreground">
              <td className="bg-secondary sticky left-0 z-10 px-3 py-2">Order qty</td>
              <td />
              {planBy.map((t, i) => (
                <td key={sizes[i].id} className="border-border/60 border-l px-3 py-2 text-right">
                  {n(t)}
                </td>
              ))}
              <td className="border-border border-l px-3 py-2 text-right">{n(sum(planBy))}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
      </div>

      {/* A phone: a card a colour, then the order's size totals. */}
      <ul className="space-y-2 md:hidden">
        {shown.map((l) => {
          const st = stateOf(l, step)
          const done = sum(l.sizes.map((z) => fig(l, z.id, step.id)?.completed ?? 0))
          const planned = sum(l.sizes.map((z) => fig(l, z.id, step.id)?.planned ?? z.qty))
          return (
            <li key={l.moLineId}>
              <button type="button" onClick={() => open(l)} disabled={!l.jobCard} className="border-border bg-card w-full rounded-lg border p-3 text-left">
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="text-foreground font-semibold">{l.color}</span>{' '}
                    <span className="text-muted-foreground font-mono text-xs">{shortCard(l)}</span>
                  </span>
                  <span className={cn(STATE[st].cls, 'shrink-0')}>{STATE[st].label}</span>
                </span>
                <span className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">{fabricNote(l)}</span>
                <span className="mt-2 grid gap-1" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(l.sizes.length, 1), 6)}, minmax(0, 1fr))` }}>
                  {l.sizes.map((z) => {
                    const f = fig(l, z.id, step.id)
                    const v = valueOf(f, step, measure)
                    return (
                      <span key={z.id} className={cn('rounded-md px-1 py-1 text-center tabular-nums', cellTone(v, f) === 'full' ? 'bg-emerald-500/10' : 'bg-secondary')}>
                        <span className="text-muted-foreground block text-xs">{z.code}</span>
                        <span className={cn('block text-sm', textCls[cellTone(v, f)])}>{dash(v)}</span>
                        {showPlan && <span className="text-muted-foreground block text-xs">of {n(f?.planned ?? z.qty)}</span>}
                      </span>
                    )
                  })}
                </span>
                <span className="mt-2 flex items-center gap-2">
                  <span className="bg-secondary block h-1.5 flex-1 overflow-hidden rounded-full">
                    <span className={cn('block h-full rounded-full', done >= planned && planned ? 'bg-emerald-600' : 'bg-primary')} style={{ width: `${pct(done, planned)}%` }} />
                  </span>
                  <span className="text-muted-foreground text-xs tabular-nums">{pct(done, planned)}%</span>
                </span>
              </button>
            </li>
          )
        })}
        <li className="border-border bg-secondary/40 rounded-lg border p-3">
          <span className="flex items-center justify-between gap-2">
            <span className="text-foreground font-semibold">All colours</span>
            <span className="text-muted-foreground text-xs">{label}</span>
          </span>
          <span className="mt-2 grid gap-1" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(sizes.length, 1), 6)}, minmax(0, 1fr))` }}>
            {sizes.map((z, i) => (
              <span key={z.id} className="bg-card rounded-md px-1 py-1 text-center tabular-nums">
                <span className="text-muted-foreground block text-xs">{z.code}</span>
                <span className="text-foreground block text-sm font-semibold">{dash(totalBy[i])}</span>
                {showPlan && <span className="text-muted-foreground block text-xs">of {n(planBy[i])}</span>}
              </span>
            ))}
          </span>
        </li>
      </ul>

    </div>
  )
}
