'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Factory, Info, Lock, Route, Split, Truck } from 'lucide-react'
import { completeOutsourceCover, MAKE_MODE_LABEL, planStages, type MakeMode } from '@ld-erp/shared'
import { api, can } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { supplierFormFields } from '@/components/masters/supplierFormFields'
import { CompleteOutsourceSteps, RouteSummary, RouteTable, routeTotals, type RouteRow } from '@/components/production/JobWorkRoute'

/**
 * How it's made, on the MO form (job work design Part 2; the owner, 30–31 Dec 2026): our factory, some processes
 * outside, or a complete outsource — separate from whose material it is. A new order starts from its BOM's costing:
 * the job workers and ₹ per piece of its job work rows are filled in. The route is shown stage by stage — where each
 * is done, by whom, at what rate, for how many pieces and what it costs — so the clerk sees the in-house and the
 * outside work together before saving. Some processes outside are ticked here, stage by stage; a complete outsource
 * reads as one block at the job worker, then our Incoming QC, Final QC and Packing.
 */

export interface OutsideRow {
  operationId: string
  jobWorkerId: string
  rate: string
}

export interface HowMade {
  /** Empty: not chosen (an order made before the choice): its stages say how it is made. */
  mode: MakeMode | null
  jobWorkerId: string
  rate: string
  /** Some processes outside, as ticked here. Null: not touched on this form (a saved order keeps its own). */
  rows: OutsideRow[] | null
}

export const noHowMade: HowMade = { mode: null, jobWorkerId: '', rate: '', rows: null }

/** Job work rates are costs: asked and shown only to those who may see costs (Masters → costing). */
const seesCosts = () => can('masters.costing', 'view')

/**
 * What the save sends: nothing while not chosen, so an older order keeps following its stages. Rates are left out
 * for someone who may not see costs: the order keeps its own, or a new one takes the BOM's.
 */
export const howMadeBody = (h: HowMade) => {
  if (!h.mode) return {}
  const costs = seesCosts()
  return {
    makeMode: h.mode,
    outsourceJobWorkerId: h.mode === 'COMPLETE_OUTSOURCE' ? h.jobWorkerId || null : null,
    ...(costs ? { outsourceRate: h.mode === 'COMPLETE_OUTSOURCE' && h.rate !== '' ? Number(h.rate) : null } : {}),
    ...(h.mode === 'SOME_OUTSIDE' && h.rows
      ? { outsideProcesses: h.rows.map((r) => ({ operationId: r.operationId, jobWorkerId: r.jobWorkerId || null, ...(costs ? { rate: r.rate !== '' ? Number(r.rate) : null } : {}) })) }
      : {}),
  }
}

/** What stops a save: some processes outside with none ticked. */
export const howMadeProblem = (h: HowMade) => (h.mode === 'SOME_OUTSIDE' && h.rows && h.rows.length === 0 ? 'Tick at least one process done outside, or choose Our factory.' : null)

interface PlanRow {
  operationId: string
  process: string
  jobWorkerId: string | null
  jobWorkerName: string | null
  rate: number | null
}
interface Stage {
  sequence: number
  operationId: string
  name: string
  kind: string
  isQcStep: boolean
  department: string | null
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  jobWorkerId: string | null
  jobWorkerName: string | null
  ratePerPiece: number | null
  jobWorkRate: number | null
}
interface Plan {
  mode: MakeMode | null
  jobWorkerId: string | null
  jobWorkerName: string | null
  rate: number | null
  rows: PlanRow[]
  /** The order's own outside processes (a saved order). */
  exact?: boolean
  /** A saved order: what its BOM says. */
  bom?: Omit<Plan, 'bom' | 'route' | 'labour'> | null
  route: { routing: { id: string; code: string; name: string } | null; from: 'ORDER' | 'ROUTING' | 'SUGGESTED' | null; stages: Stage[] }
  labour: number | null
}
interface JobWorker {
  id: string
  name: string
  code?: string | null
  isJobWorker?: boolean
}

const MODES: Array<{ mode: MakeMode; icon: typeof Factory; text: string }> = [
  { mode: 'IN_HOUSE', icon: Factory, text: 'Every stage on our own floor' },
  { mode: 'SOME_OUTSIDE', icon: Split, text: 'Chosen processes at job workers, the rest ours' },
  { mode: 'COMPLETE_OUTSOURCE', icon: Truck, text: 'Production at one job worker; Final QC and Packing ours' },
]

const str = (n: number | null | undefined) => (n == null ? '' : String(n))
/** A stage sent out with no rate of its own takes the process's usual job work rate. */
const withOutsideRate = (s: Stage) => ({ ...s, ratePerPiece: s.execution === 'OUTSOURCED' ? (s.ratePerPiece ?? s.jobWorkRate) : s.ratePerPiece })

/** The processes going out, one per process, as the route and the BOM's rows plan them. */
function plannedRows(stages: Stage[], bomRows: PlanRow[], exact: boolean): OutsideRow[] {
  if (!stages.length) return bomRows.map((r) => ({ operationId: r.operationId, jobWorkerId: r.jobWorkerId ?? '', rate: str(r.rate) }))
  const planned = planStages(stages.map(withOutsideRate), { mode: 'SOME_OUTSIDE', jobWorkerId: null, rate: null, rows: bomRows, exact })
  const out: OutsideRow[] = []
  stages.forEach((s, i) => {
    const p = planned[i]
    if (p.execution !== 'OUTSOURCED' || out.some((r) => r.operationId === s.operationId)) return
    out.push({ operationId: s.operationId, jobWorkerId: p.jobWorkerId ?? '', rate: str(p.ratePerPiece) })
  })
  return out
}

export function HowMadeField({
  value,
  onChange,
  bomId,
  moId,
  pieces,
  preset,
  fixed,
}: {
  value: HowMade
  onChange: (next: HowMade) => void
  /** The BOM of the order's first line, when known: a new order starts from its job work rows. Undefined on a saved order. */
  bomId?: string | null
  /** A saved order: its own plan and route. */
  moId?: string | null
  /** The pieces on the order, for the quantities and costs. */
  pieces: number
  /** Opened from Job Work Out on a sales order: some processes outside unless the BOM says more. */
  preset?: MakeMode | null
  /** Something has gone out to a job worker on the order: why it stays as it is. */
  fixed?: string | null
}) {
  const [workers, setWorkers] = useState<JobWorker[]>([])
  const [plan, setPlan] = useState<Plan | null>(null)
  const [loadingPlan, setLoadingPlan] = useState(false)
  const [adding, setAdding] = useState<{ typed: string; target: string } | null>(null)
  const costs = seesCosts()
  // Picked by hand: the BOM no longer moves it.
  const touched = useRef(false)
  const live = useRef(value)
  live.current = value

  useEffect(() => {
    let alive = true
    fetchEveryPage<JobWorker>((p) => `/masters/suppliers?active=true&isJobWorker=true&limit=200&page=${p}`)
      .then((r) => alive && setWorkers([...r.rows].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  // A saved order: its own plan, its BOM's, and its route.
  useEffect(() => {
    if (!moId) return
    let alive = true
    setLoadingPlan(true)
    api
      .get<{ data: Plan }>(`/production/orders/${moId}/job-work-plan`)
      .then((r) => alive && setPlan(r.data))
      .catch(() => alive && setPlan(null))
      .finally(() => alive && setLoadingPlan(false))
    return () => {
      alive = false
    }
  }, [moId])

  // A new order: the BOM's plan, until the clerk picks.
  useEffect(() => {
    if (bomId === undefined || moId) return
    if (!bomId) {
      setPlan(null)
      // No BOM, or one that says nothing of job work: not chosen, so the stages follow the routing as before.
      if (!touched.current && (live.current.mode ?? null) !== (preset ?? null)) onChange({ mode: preset ?? null, jobWorkerId: '', rate: '', rows: null })
      return
    }
    let alive = true
    setLoadingPlan(true)
    api
      .get<{ data: Plan }>(`/production/orders/job-work-plan?bomId=${encodeURIComponent(bomId)}`)
      .then((r) => {
        if (!alive) return
        setPlan(r.data)
        if (touched.current) return
        const mode = r.data.mode && r.data.mode !== 'IN_HOUSE' ? r.data.mode : (preset ?? null)
        onChange({
          mode,
          jobWorkerId: mode === 'COMPLETE_OUTSOURCE' ? (r.data.jobWorkerId ?? '') : '',
          rate: mode === 'COMPLETE_OUTSOURCE' && r.data.rate != null ? String(r.data.rate) : '',
          rows: mode === 'SOME_OUTSIDE' ? plannedRows(r.data.route.stages, r.data.rows, false) : null,
        })
      })
      .catch(() => alive && setPlan(null))
      .finally(() => alive && setLoadingPlan(false))
    return () => {
      alive = false
    }
    // onChange is the form's setter; the plan is read again only when the BOM changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bomId, preset, moId])

  const stages = useMemo(() => plan?.route.stages ?? [], [plan])
  const bomPlan = plan ? (moId ? (plan.bom ?? null) : plan) : null
  const bomRows = useMemo(() => bomPlan?.rows ?? [], [bomPlan])

  /** The outside processes shown: as ticked here, else the saved order's own, else as the BOM and route plan them. */
  const rows: OutsideRow[] = useMemo(() => {
    if (value.rows) return value.rows
    if (!plan) return []
    if (moId && plan.exact) return plan.rows.map((r) => ({ operationId: r.operationId, jobWorkerId: r.jobWorkerId ?? '', rate: str(r.rate) }))
    if (moId && plan.route.from === 'ORDER') return plannedRows(stages, [], false)
    return plannedRows(stages, bomRows, false)
  }, [value.rows, plan, moId, stages, bomRows])

  const workerName = (id: string | null | undefined) =>
    id ? (workers.find((w) => w.id === id)?.name ?? stages.find((s) => s.jobWorkerId === id)?.jobWorkerName ?? plan?.rows.find((r) => r.jobWorkerId === id)?.jobWorkerName ?? null) : null

  const routeRows: RouteRow[] = useMemo(() => {
    if (!stages.length) return []
    const mode = value.mode
    const planned = planStages(stages.map(withOutsideRate), {
      mode,
      jobWorkerId: value.jobWorkerId || null,
      rate: value.rate === '' ? null : Number(value.rate),
      rows: rows.map((r) => ({ operationId: r.operationId, jobWorkerId: r.jobWorkerId || null, rate: r.rate === '' ? null : Number(r.rate) })),
      exact: true,
    })
    const cover = completeOutsourceCover(stages)
    const inCover = new Set(cover.outside.map((s) => s.sequence))
    return stages.map((s, i): RouteRow => {
      const p = planned[i]
      const complete = mode === 'COMPLETE_OUTSOURCE' && p.execution === 'OUTSOURCED' && inCover.has(s.sequence)
      return {
        key: `${s.sequence}`,
        sequence: s.sequence,
        name: s.name,
        kind: s.kind,
        isQc: s.isQcStep,
        execution: p.execution,
        role: complete ? 'COMPLETE' : cover.finalQc?.sequence === s.sequence ? 'FINAL_QC' : null,
        jobWorkerName: p.execution === 'OUTSOURCED' ? workerName(p.jobWorkerId) : null,
        rate: complete ? null : p.ratePerPiece,
      }
    })
    // workerName reads the lists already in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stages, value.mode, value.jobWorkerId, value.rate, rows, workers])

  const completeRate = value.rate === '' ? null : Number(value.rate)
  const totals = routeTotals(routeRows, value.mode, completeRate)
  const noFinalQc = value.mode === 'COMPLETE_OUTSOURCE' && stages.length > 0 && !completeOutsourceCover(stages).finalQc

  const pick = (next: Partial<HowMade>) => {
    touched.current = true
    onChange({ ...value, ...next })
  }
  const pickMode = (mode: MakeMode) => {
    if (mode === 'SOME_OUTSIDE') {
      // Ticked from the BOM and the route the first time; kept when coming back to it.
      const start = value.rows && value.rows.length ? value.rows : rows.length ? rows : plannedRows(stages, bomRows, false)
      pick({ mode, rows: start })
    } else if (mode === 'COMPLETE_OUTSOURCE') {
      const fromBom = bomPlan?.mode === 'COMPLETE_OUTSOURCE' ? bomPlan : null
      pick({ mode, jobWorkerId: value.jobWorkerId || fromBom?.jobWorkerId || '', rate: value.rate || str(fromBom?.rate) })
    } else pick({ mode })
  }
  const setRow = (operationId: string, patch: Partial<OutsideRow>) => pick({ rows: rows.map((r) => (r.operationId === operationId ? { ...r, ...patch } : r)) })
  const toggleOutside = (s: Stage, out: boolean) => {
    if (!out) return pick({ rows: rows.filter((r) => r.operationId !== s.operationId) })
    if (rows.some((r) => r.operationId === s.operationId)) return
    const b = bomRows.find((r) => r.operationId === s.operationId)
    const rate = b?.rate ?? (s.execution === 'OUTSOURCED' ? s.ratePerPiece : null) ?? s.jobWorkRate
    const next = [...rows, { operationId: s.operationId, jobWorkerId: b?.jobWorkerId ?? (s.execution === 'OUTSOURCED' ? (s.jobWorkerId ?? '') : ''), rate: str(rate) }]
    // In the route's order, so the save and the Job Work tab list them as the floor meets them.
    const at = (id: string) => stages.findIndex((x) => x.operationId === id)
    pick({ rows: next.sort((a, b2) => at(a.operationId) - at(b2.operationId)) })
  }
  const stageOf = (r: RouteRow) => stages.find((s) => `${s.sequence}` === r.key)!
  const stays = (r: RouteRow) => r.kind === 'PACKING' || r.role === 'FINAL_QC'

  const workerSelect = (selected: string, onPick: (id: string) => void, label: string, target: string) => (
    <SmartSelect
      className="form-input h-8 w-full min-w-[11rem] text-sm"
      value={selected}
      onChange={(e) => onPick(e.target.value)}
      aria-label={label}
      createNoun="job worker"
      onCreate={can('masters', 'create') ? (typed) => setAdding({ typed, target }) : undefined}
      disabled={!!fixed}
    >
      <option value="">Job worker — not chosen yet</option>
      {workers.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))}
    </SmartSelect>
  )

  const fromBom =
    bomPlan && bomPlan.mode === 'COMPLETE_OUTSOURCE'
      ? `The BOM sends it out whole${bomPlan.jobWorkerName ? ` to ${bomPlan.jobWorkerName}` : ''}${bomPlan.rate != null ? ` at ₹${bomPlan.rate}/pc` : ''}.`
      : bomPlan && bomPlan.mode === 'SOME_OUTSIDE'
        ? `The BOM sends out ${bomPlan.rows.map((r) => `${r.process}${r.jobWorkerName ? ` (${r.jobWorkerName})` : ''}`).join(', ')}.`
        : bomPlan
          ? 'The BOM has no job work.'
          : null
  const routeFrom = plan?.route.routing
    ? plan.route.from === 'ORDER'
      ? `The order's stages (${plan.route.routing.code})`
      : plan.route.from === 'ROUTING'
        ? `Stages of ${plan.route.routing.code}`
        : `Stages of ${plan.route.routing.code}, the routing Set up stages will offer`
    : null

  return (
    <div className="space-y-3" data-how-made-field>
      {fixed && (
        <div className="border-border bg-secondary/50 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
          <Lock size={14} className="text-muted-foreground mt-0.5 shrink-0" />
          <span>
            <span className="text-foreground font-semibold">{value.mode ? MAKE_MODE_LABEL[value.mode] : 'From its stages'}</span>
            <span className="text-muted-foreground"> · {fixed}</span>
          </span>
        </div>
      )}
      {!fixed && (
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="How it's made">
          {MODES.map(({ mode, icon: Icon, text }) => {
            const on = value.mode === mode
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={MAKE_MODE_LABEL[mode]}
                onClick={() => pickMode(mode)}
                className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${on ? 'border-primary bg-primary/[0.06] ring-primary/30 ring-2' : 'border-border bg-card hover:border-primary/50'}`}
              >
                <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${on ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'}`}>
                  <Icon size={15} />
                </span>
                <span className="min-w-0">
                  <span className="text-foreground block text-sm font-semibold">{MAKE_MODE_LABEL[mode]}</span>
                  <span className="text-muted-foreground block text-xs leading-snug">{text}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {value.mode === 'COMPLETE_OUTSOURCE' && (
        <div className="border-primary/30 bg-primary/[0.03] space-y-3 rounded-lg border p-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-[16rem] flex-1">
              <span className="text-muted-foreground mb-1 block text-xs font-medium">Job worker for the whole garment</span>
              {workerSelect(value.jobWorkerId, (id) => pick({ jobWorkerId: id }), 'Job worker for the complete outsource', 'complete')}
            </label>
            {costs ? (
              <label>
                <span className="text-muted-foreground mb-1 block text-xs font-medium">₹ per piece</span>
                <StepInput
                  decimals
                  className="form-input h-8 w-32 text-right text-sm tabular-nums"
                  value={value.rate}
                  placeholder="₹ / pc"
                  onValueChange={(x) => pick({ rate: x })}
                  aria-label="Rate for one piece, complete outsource"
                  disabled={!!fixed}
                />
              </label>
            ) : (
              <span className="text-muted-foreground pb-1.5 text-xs">The rate is the BOM&apos;s</span>
            )}
            {costs && pieces > 0 && completeRate != null && (
              <span className="text-muted-foreground pb-1.5 text-xs tabular-nums">
                = <span className="text-foreground font-semibold">₹{(completeRate * pieces).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span> for {pieces.toLocaleString('en-IN')} pcs
              </span>
            )}
          </div>
          <CompleteOutsourceSteps workerName={workerName(value.jobWorkerId)} />
        </div>
      )}

      {(fromBom || routeFrom) && (
        <p className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {routeFrom && (
            <span className="inline-flex items-center gap-1">
              <Route size={12} /> {routeFrom}
            </span>
          )}
          {fromBom && (
            <span className="inline-flex items-center gap-1">
              <Info size={12} /> {fromBom}
            </span>
          )}
        </p>
      )}

      {noFinalQc && (
        <p className="warn-text flex items-start gap-1.5 text-xs" role="note">
          <AlertCircle size={13} className="mt-0.5 shrink-0" />
          This routing has no Final QC, so nothing is checked by us between Incoming QC and Packing. Add a Final QC to it in Masters → Routings.
        </p>
      )}

      {stages.length > 0 ? (
        <>
          <RouteSummary totals={totals} pieces={pieces} seesCosts={costs} labour={plan?.labour ?? null} />
          <RouteTable
            rows={routeRows}
            pieces={pieces}
            mode={value.mode}
            seesCosts={costs}
            completeWorkerName={workerName(value.jobWorkerId)}
            completeRate={completeRate}
            cells={
              value.mode === 'SOME_OUTSIDE' && !fixed
                ? {
                    doneAt: (r) => {
                      const out = r.execution === 'OUTSOURCED'
                      return (
                        <div className="border-border bg-secondary inline-flex rounded-md border p-0.5 text-[11px]" role="group" aria-label={`Where ${r.name} is done`} title={stays(r) ? 'Stays with us' : undefined}>
                          {(['ours', 'out'] as const).map((w) => (
                            <button
                              key={w}
                              type="button"
                              disabled={stays(r)}
                              aria-pressed={(w === 'out') === out}
                              onClick={() => toggleOutside(stageOf(r), w === 'out')}
                              className={`rounded px-2 py-0.5 font-semibold disabled:opacity-50 ${(w === 'out') === out ? (out ? 'bg-primary text-primary-foreground' : 'bg-card text-foreground shadow-sm') : 'text-muted-foreground hover:text-foreground'}`}
                            >
                              {w === 'out' ? 'Outside' : 'Our floor'}
                            </button>
                          ))}
                        </div>
                      )
                    },
                    worker: (r) => {
                      const row = rows.find((x) => x.operationId === stageOf(r).operationId)
                      return row ? workerSelect(row.jobWorkerId, (id) => setRow(row.operationId, { jobWorkerId: id }), `Job worker for ${r.name}`, row.operationId) : null
                    },
                    rate: (r) => {
                      const row = rows.find((x) => x.operationId === stageOf(r).operationId)
                      return row ? (
                        <StepInput
                          decimals
                          className="form-input h-8 w-24 text-right text-sm tabular-nums"
                          value={row.rate}
                          placeholder="₹ / pc"
                          onValueChange={(x) => setRow(row.operationId, { rate: x })}
                          aria-label={`Rate for one piece, ${r.name}`}
                        />
                      ) : null
                    },
                  }
                : undefined
            }
          />
          {value.mode === 'SOME_OUTSIDE' && <p className="text-muted-foreground text-xs">Each outside process goes out on a Job Work Out challan and comes back through Incoming QC before the next stage.</p>}
        </>
      ) : loadingPlan ? (
        <div className="skeleton h-24 w-full rounded-lg" />
      ) : value.mode === 'SOME_OUTSIDE' && rows.length ? (
        // No routing for the style yet: the BOM's processes, with their job workers and rates.
        <div className="border-border divide-border divide-y rounded-lg border">
          {rows.map((r) => {
            const b = bomRows.find((x) => x.operationId === r.operationId)
            return (
              <div key={r.operationId} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                <span className="text-foreground min-w-[8rem] font-medium">{b?.process ?? 'Process'}</span>
                <span className="min-w-[14rem] flex-1">{workerSelect(r.jobWorkerId, (id) => setRow(r.operationId, { jobWorkerId: id }), `Job worker for ${b?.process ?? 'the process'}`, r.operationId)}</span>
                {costs && (
                  <StepInput
                    decimals
                    className="form-input h-8 w-24 text-right text-sm tabular-nums"
                    value={r.rate}
                    placeholder="₹ / pc"
                    onValueChange={(x) => setRow(r.operationId, { rate: x })}
                    aria-label={`Rate for one piece, ${b?.process ?? 'the process'}`}
                  />
                )}
              </div>
            )
          })}
          <p className="text-muted-foreground px-3 py-2 text-xs">The style has no routing yet: the rest of its stages are ours. Set up stages picks the routing.</p>
        </div>
      ) : (
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <Info size={12} className="mt-0.5 shrink-0" />
          {!bomId && !moId
            ? 'Pick the style in What to make: its stages, job workers and rates come from its BOM and routing.'
            : value.mode === 'IN_HOUSE'
              ? 'Every stage on our own floor.'
              : 'The style has no routing yet: its stages are picked in Set up stages.'}
        </p>
      )}

      {adding !== null && (
        <MasterFormDialog<JobWorker & Record<string, unknown>>
          open
          stacked
          onClose={() => setAdding(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            if (!row.isJobWorker) return
            setWorkers((list) => [...list.filter((w) => w.id !== row.id), { id: row.id, name: row.name }].sort((a, b) => a.name.localeCompare(b.name)))
            if (adding.target === 'complete') pick({ jobWorkerId: row.id })
            else setRow(adding.target, { jobWorkerId: row.id })
          }}
          resource="suppliers"
          fields={supplierFormFields}
          initialValues={{ ...(adding.typed.trim() ? { name: adding.typed.trim() } : {}), isJobWorker: true, category: 'SERVICE', isActive: true }}
          title="Job worker"
          columns={4}
          wide
        />
      )}
    </div>
  )
}
