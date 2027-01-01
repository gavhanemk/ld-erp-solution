'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, ChevronRight, ExternalLink, Info, Layers, Loader2, Lock, RefreshCw, Route, Save } from 'lucide-react'
import { api, ApiError, can, masterResource, type Paginated } from '@/lib/api'
import { RoutingFormDialog } from '@/components/masters/RoutingFormDialog'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import type { Flow } from './floor/types'
import { completeOutsourceCover, MAKE_MODE_LABEL, makeModeOf, planStages, type JobWorkPlan, type MakeMode } from '@ld-erp/shared'
import { fetchEveryPage } from '@/lib/export'

/**
 * The stages an order's pieces go through, set up and looked after in one
 * window.
 *
 * Which stages an order has, and their order, come only from its style's
 * routing in Masters → Routings: here the routing is picked and its stages
 * loaded as they are. To leave a stage out or change the order, the routing
 * is changed there; an order already loaded then takes the routing's new
 * stages from here — the stages the pieces have reached stay as they are.
 * What can still be set for one order is each stage's own settings: done in
 * our factory or outside, the unit, the rate, a quality check, instructions.
 */

interface RoutingStep {
  id: string
  operationId: string
  departmentId: string
  workstationId: string | null
  isQcStep: boolean
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  skip: 'OPTIONAL' | 'WITH_APPROVAL' | 'NEVER'
  ratePerPiece: string | number | null
  instructions: string | null
  operation: { name: string; kind: string; instructions: string | null; jobWorkRate: string | number | null }
}
interface RoutingOption {
  id: string
  code: string
  name: string
  version: number
  applies: 'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY'
  category: string | null
  style: { code: string } | null
  problem: string | null
  steps: RoutingStep[]
}
interface Operation {
  id: string
  name: string
  departmentId: string
  kind: string
  department?: { name: string } | null
}
interface Unit {
  id: string
  name: string
  departmentId: string
  type: 'IN_HOUSE' | 'JOB_WORK'
  /** A job work unit's job worker. */
  supplierId?: string | null
}
interface Row {
  key: string
  /** An existing stage of the order, when it is kept. */
  id: string | null
  /** Pieces have reached it: it stays as it is. */
  fixed: boolean
  name: string
  kind: string
  operationId: string
  departmentId: string
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  workstationId: string
  /** Done outside: the job worker it normally goes to. */
  jobWorkerId: string
  isQcStep: boolean
  skip: 'OPTIONAL' | 'WITH_APPROVAL' | 'NEVER'
  ratePerPiece: string
  instructions: string
  skipped: boolean
}
/** The order's How it's made with its BOM's job work rows (GET /production/orders/:id/job-work-plan). */
type Plan = JobWorkPlan & { jobWorkerName: string | null }

/**
 * A routing's stages under the order's How it's made (job work design Part 2): the same shared rule the server
 * uses when it loads them, so what this window shows is what is saved. An order with no choice keeps the routing's.
 */
const plannedRows = (rows: Row[], plan: Plan | null, unitSupplier: (unitId: string) => string | null | undefined): Row[] => {
  if (!plan?.mode) return rows
  const out = planStages(
    rows.map((r, i) => ({ sequence: i + 1, kind: r.kind, isQcStep: r.isQcStep, name: r.name, operationId: r.operationId, execution: r.execution, jobWorkerId: r.jobWorkerId || null, ratePerPiece: r.ratePerPiece === '' ? null : Number(r.ratePerPiece) })),
    plan,
  )
  return rows.map((r, i) => ({
    ...r,
    execution: out[i].execution,
    jobWorkerId: out[i].jobWorkerId ?? '',
    ratePerPiece: out[i].ratePerPiece == null ? '' : String(out[i].ratePerPiece),
    // The unit kept while it still fits: done where it was, and outside, a unit of the job worker it now goes to.
    workstationId: unitFits(r.workstationId, out[i].execution === r.execution, out[i].execution, out[i].jobWorkerId, unitSupplier) ? r.workstationId : '',
  }))
}
/** A stage's unit against where it is done and by whom: another job worker's unit would send the work astray. */
const unitFits = (unitId: string, sameExecution: boolean, execution: string, jobWorkerId: string | null | undefined, unitSupplier: (unitId: string) => string | null | undefined) => {
  if (!unitId) return true
  if (!sameExecution) return false
  const owner = unitSupplier(unitId)
  return !(execution === 'OUTSOURCED' && jobWorkerId && owner && owner !== jobWorkerId)
}
/** What the order's stages would become if taken afresh from its routing. */
interface FromRouting {
  routing: { code: string; name: string; version: number }
  loadedVersion: number | null
  kept: string[]
  now: string[]
  next: string[]
}

let seq = 0
const num = (v: string | number | null | undefined) => (v == null || v === '' ? '' : String(Number(v)))

/** A routing's steps as rows. */
const rowsOfRouting = (r: RoutingOption): Row[] =>
  r.steps.map((s) => ({
    key: `r${++seq}`,
    id: null,
    fixed: false,
    name: s.operation.name,
    kind: s.operation.kind,
    operationId: s.operationId,
    departmentId: s.departmentId,
    execution: s.execution,
    workstationId: s.workstationId ?? '',
    jobWorkerId: '',
    isQcStep: s.isQcStep || s.operation.kind === 'QC',
    skip: s.operation.kind === 'CUTTING' ? 'NEVER' : s.skip,
    ratePerPiece: num(s.ratePerPiece ?? s.operation.jobWorkRate),
    instructions: s.instructions ?? s.operation.instructions ?? '',
    skipped: false,
  }))

/** The order's own stages as rows, those the pieces have reached locked. */
const rowsOfFlow = (flow: Flow): Row[] => {
  const lastTouched = flow.steps.reduce((at, s, i) => {
    const f = (s as unknown as { figures?: { received: number; inTransit: number; waiting: number; inHand: number; atVendor: number } }).figures
    const busy = !!s.lastActivity || (f && f.received + f.inTransit + f.waiting + f.inHand + f.atVendor > 0) || flow.jobWorkOrders.some((j) => j.step.id === s.id)
    return busy ? i : at
  }, -1)
  return flow.steps.map((s, i) => ({
    key: `r${++seq}`,
    id: s.id,
    fixed: i <= lastTouched,
    name: s.name,
    kind: s.kind,
    operationId: s.operationId,
    departmentId: s.departmentId,
    execution: s.execution,
    workstationId: s.workstationId ?? '',
    jobWorkerId: s.jobWorkerId ?? '',
    isQcStep: s.isQcStep,
    skip: s.skip,
    ratePerPiece: num(s.ratePerPiece),
    instructions: s.instructions ?? '',
    skipped: !!s.skippedAt,
  }))
}

/** What a row would save, to tell whether anything was changed. */
const shape = (rows: Row[]) => JSON.stringify(rows.map((r) => [r.execution, r.workstationId, r.jobWorkerId, r.isQcStep, r.ratePerPiece, r.instructions.trim()]))

/** A routing's stages as they stand, to tell whether it was changed since it was read. */
const stepsKey = (r?: RoutingOption) =>
  r ? JSON.stringify([r.id, r.version, r.steps.map((s) => [s.operationId, s.execution, s.isQcStep, s.workstationId, num(s.ratePerPiece), s.instructions ?? '', s.skip])]) : ''

export function StagesDialog({
  moId,
  moNumber,
  styleIds,
  flow,
  onClose,
  onSaved,
}: {
  moId: string
  moNumber: string
  styleIds: string[]
  /** The order's flow once its stages are loaded; absent, they are set up from a routing. */
  flow?: Flow | null
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const loaded = !!flow?.steps.length
  const [routings, setRoutings] = useState<RoutingOption[] | null>(null)
  const [routingId, setRoutingId] = useState('')
  const [creatingRouting, setCreatingRouting] = useState(false)
  const routingPreset = useMemo(() => ({ styleId: styleIds.length === 1 ? styleIds[0] : undefined }), [styleIds])
  const [rows, setRows] = useState<Row[]>(() => (loaded && flow ? rowsOfFlow(flow) : []))
  const [start, setStart] = useState(() => (loaded && flow ? shape(rowsOfFlow(flow)) : ''))
  const [ops, setOps] = useState<Operation[]>([])
  const [units, setUnits] = useState<Unit[]>([])
  const [workers, setWorkers] = useState<Array<{ id: string; name: string }>>([])
  const [plan, setPlan] = useState<Plan | null>(null)
  const [planFailed, setPlanFailed] = useState(false)
  const [more, setMore] = useState<Record<string, boolean>>({})
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The routing was changed since this order's stages were loaded: what taking its new stages would do.
  // Known when the window opened, or found on coming back from changing it in Masters.
  const flowMoved = loaded && !!flow?.mo.routing && flow.mo.routing.latest !== flow.mo.routing.version
  const [movedLive, setMovedLive] = useState(false)
  const routingMoved = flowMoved || (loaded && movedLive)
  const [fresh, setFresh] = useState<FromRouting | null>(null)
  // What changed when the routing was read again, said once above the stages.
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void Promise.all([
      // Every process, so a stage on a process since switched off still shows its name.
      masterResource<Operation>('operations').list({ limit: 300, sort: 'sortOrder', order: 'asc' }),
      masterResource<Unit>('workstations').list({ limit: 300, active: true }),
      loaded ? Promise.resolve(null) : api.get<{ data: RoutingOption[] }>(`/production/routings/for?styleIds=${encodeURIComponent(styleIds.join(','))}`),
      flowMoved ? api.get<{ data: FromRouting }>(`/production/orders/${moId}/route/from-routing`) : Promise.resolve(null),
      // How the order is made, and the job workers to pick from (job work design Part 2).
      api.get<{ data: Plan }>(`/production/orders/${moId}/job-work-plan`).catch(() => 'failed' as const),
      fetchEveryPage<{ id: string; name: string }>((p) => `/masters/suppliers?active=true&isJobWorker=true&limit=200&page=${p}`).catch(() => ({ rows: [] as Array<{ id: string; name: string }> })),
    ])
      .then(([o, w, r, f, pl, jw]) => {
        if (!alive) return
        setOps((o as Paginated<Operation>).data)
        const unitList = (w as Paginated<Unit>).data
        setUnits(unitList)
        unitsRef.current = unitList
        setWorkers([...jw.rows].sort((a, b) => a.name.localeCompare(b.name)))
        // Not read: the window would show stages other than those the save makes, so it says so and does not save.
        if (pl === 'failed') setPlanFailed(true)
        const thePlan = pl && pl !== 'failed' ? pl.data : null
        setPlan(thePlan)
        planRef.current = thePlan
        if (f) setFresh(f.data)
        if (r) {
          setRoutings(r.data)
          // The style's own routing is the one, as Masters → Routings has it.
          const best = r.data.find((x) => !x.problem)
          if (best) {
            setRoutingId(best.id)
            const fromRouting = plannedRows(rowsOfRouting(best), thePlan, (id) => unitList.find((u) => u.id === id)?.supplierId)
            setRows(fromRouting)
            setStart(shape(fromRouting))
          }
        }
      })
      .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not load the processes.'))
    return () => {
      alive = false
    }
  }, [loaded, styleIds, flowMoved, moId])

  // The order's plan and the units, for a routing picked or read again after they came.
  const planRef = useRef<Plan | null>(null)
  const unitsRef = useRef<Unit[]>([])
  const unitSupplier = (id: string) => unitsRef.current.find((u) => u.id === id)?.supplierId
  // The latest of what the read-again below compares, without re-binding it on every keystroke.
  const live = useRef({ routings, routingId, rows, start })
  live.current = { routings, routingId, rows, start }

  /**
   * The routing read again (19 Dec 2026, the owner: what is changed in Masters
   * → Routings shows here without reopening the window) — on coming back to
   * this tab from Masters, or after a routing was made from here. Not loaded
   * yet: when the routing's stages changed, they are taken as they now are, and
   * so said. Loaded: the "routing changed — take its new stages" box appears.
   */
  const reread = useCallback(
    async (why: 'back' | 'made') => {
      if (loaded) {
        const f = await api.get<{ data: FromRouting }>(`/production/orders/${moId}/route/from-routing`)
        if (f.data.loadedVersion != null && f.data.routing.version !== f.data.loadedVersion) {
          setFresh(f.data)
          setMovedLive(true)
        }
        return
      }
      const before = live.current
      if (!before.routings) return
      const r = await api.get<{ data: RoutingOption[] }>(`/production/routings/for?styleIds=${encodeURIComponent(styleIds.join(','))}`)
      setRoutings(r.data)
      const old = before.routings.find((x) => x.id === before.routingId)
      // A routing of this style's own that was not there before (a copy made for it) is the one now;
      // otherwise the one picked here stays picked.
      const bestBefore = before.routings.find((x) => !x.problem)?.id
      const bestNow = r.data.find((x) => !x.problem)
      const next = bestNow && bestNow.id !== bestBefore ? bestNow : (r.data.find((x) => x.id === before.routingId && !x.problem) ?? bestNow)
      if (!next || stepsKey(next) === stepsKey(old)) return
      const fromRouting = plannedRows(rowsOfRouting(next), planRef.current, (id) => unitsRef.current.find((u) => u.id === id)?.supplierId)
      const reset = !!old && shape(before.rows) !== before.start
      setRoutingId(next.id)
      setRows(fromRouting)
      setStart(shape(fromRouting))
      setMore({})
      setNotice(
        `${next.code} ${why === 'back' ? 'was changed in Masters' : 'is ready'}: the stages below are now its ${next.steps.length}.${
          reset ? ' Settings you had changed here went back to the routing’s.' : ''
        }`,
      )
    },
    [loaded, moId, styleIds],
  )
  useEffect(() => {
    let reading = false
    const back = () => {
      if (document.visibilityState !== 'visible' || reading) return
      reading = true
      void reread('back')
        .catch(() => {})
        .finally(() => {
          reading = false
        })
    }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => {
      document.removeEventListener('visibilitychange', back)
      window.removeEventListener('focus', back)
    }
  }, [reread])

  const opById = useMemo(() => new Map(ops.map((o) => [o.id, o])), [ops])
  const routing = routings?.find((r) => r.id === routingId)
  const changed = shape(rows) !== start
  const routingCode = loaded ? flow?.mo.routing?.code : routing?.code

  const pickRouting = (id: string) => {
    setRoutingId(id)
    const r = routings?.find((x) => x.id === id)
    const fromRouting = r ? plannedRows(rowsOfRouting(r), plan, unitSupplier) : []
    setRows(fromRouting)
    setStart(shape(fromRouting))
    setMore({})
  }

  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  const blocker = planFailed
    ? 'Could not read how this order is made: close this window and open it again.'
    : !rows.length
    ? loaded
      ? 'This order has no stages.'
      : 'Pick the routing first.'
    : loaded && changed && reason.trim().length < 5
      ? 'Say why the settings are changing.'
      : loaded && !changed
        ? 'Nothing changed yet.'
        : null

  const steps = () =>
    rows.map((r) => ({
      id: r.id,
      operationId: r.operationId,
      departmentId: r.departmentId || opById.get(r.operationId)?.departmentId,
      execution: r.execution,
      workstationId: r.workstationId || null,
      jobWorkerId: r.execution === 'OUTSOURCED' ? r.jobWorkerId || null : null,
      isQcStep: r.isQcStep,
      skip: r.skip,
      ratePerPiece: r.ratePerPiece === '' ? null : Number(r.ratePerPiece),
      instructions: r.instructions.trim() || null,
    }))

  const save = async () => {
    if (blocker) return
    setSaving(true)
    setError(null)
    try {
      const res = loaded
        ? await api.patch<{ message?: string }>(`/production/orders/${moId}/route`, { reason: reason.trim(), steps: steps() })
        : await api.post<{ message?: string }>(`/production/orders/${moId}/routing`, { routingId, ...(changed ? { steps: steps() } : {}) })
      onSaved(res.message ?? 'Stages saved.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the stages.')
    } finally {
      setSaving(false)
    }
  }

  // The routing's new stages, ahead of the pieces.
  const takeNew = async () => {
    if (reason.trim().length < 5) return setError('Say why the order takes the routing’s new stages, in a few words.')
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${moId}/route/from-routing`, { reason: reason.trim() })
      onSaved(res.message ?? 'Stages taken from the routing.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not take the routing’s new stages.')
    } finally {
      setSaving(false)
    }
  }

  const fromLine = loaded
    ? flow?.mo.routing
      ? `${flow.mo.routing.code} — ${flow.mo.routing.name} (version ${flow.mo.routing.version})`
      : null
    : null
  /** Whom the picked routing is for, said plainly beside it. */
  const appliesTo = routing
    ? routing.applies === 'STYLE'
      ? `Style ${routing.style?.code ?? ''}`
      : routing.applies === 'ASSIGNED'
        ? 'Chosen for this style'
        : routing.applies === 'CATEGORY'
          ? `Every ${routing.category} style`
          : 'Any style'
    : '—'
  // "Open in Masters": the order's routing opened to change — or, when it is shared with other styles, a copy
  // for this style, so a change made for this order never moves another style's orders (19 Dec 2026).
  const sharedRouting = !loaded && !!routing && routing.applies !== 'STYLE' && styleIds.length === 1
  const routingLinkId = loaded ? (flow?.mo.routing?.id ?? null) : (routing?.id ?? null)
  const back = `&for=${encodeURIComponent(moNumber)}`
  const mastersHref = !routingLinkId
    ? '/masters/routings'
    : sharedRouting
      ? `/masters/routings?customise=${routingLinkId}&style=${styleIds[0]}${back}`
      : `/masters/routings?open=${routingLinkId}${back}`
  const qcCount = rows.filter((r) => r.isQcStep).length
  const outsideCount = rows.filter((r) => r.execution === 'OUTSOURCED').length
  // How it's made once these are saved: the order's choice follows its stages (never taken up to complete by itself).
  const howMade: MakeMode | null = rows.length && plan?.mode ? makeModeOf(rows.map((r, i) => ({ ...r, sequence: i + 1, jobWorkerId: r.jobWorkerId || null })), plan.mode) : null
  const summary = rows.length
    ? `${howMade ? `${MAKE_MODE_LABEL[howMade]} · ` : ''}${rows.length} ${rows.length === 1 ? 'stage' : 'stages'} · ${qcCount} quality ${qcCount === 1 ? 'check' : 'checks'} · ${outsideCount ? `${outsideCount} done outside` : 'all in our factory'}`
    : null
  // A complete outsource on a route with no Final QC: every stage before Packing goes out, and nothing is checked here.
  const noFinalQc = howMade === 'COMPLETE_OUTSOURCE' && !completeOutsourceCover(rows.map((r, i) => ({ ...r, sequence: i + 1 }))).finalQc
  /** Job workers named on its stages, those since switched off included, to show what a stage holds. */
  const namedWorkers = useMemo(() => new Map((flow?.steps ?? []).flatMap((s) => (s.jobWorker ? [[s.jobWorker.id, s.jobWorker.name] as const] : []))), [flow])
  /** The job worker a stage sent out starts with: the BOM's for its process, or the complete outsource's. */
  const workerFor = (operationId: string) => plan?.rows.find((x) => x.operationId === operationId)?.jobWorkerId ?? (plan?.mode === 'COMPLETE_OUTSOURCE' ? plan.jobWorkerId : null) ?? ''

  /** What one stage's row shows, worked out once for the table and the phone cards alike. */
  const view = (r: Row) => {
    const o = opById.get(r.operationId)
    // Where it is done and its check are the routing's for cutting, and fixed once pieces reached it.
    const locked = r.fixed || r.kind === 'CUTTING'
    const unitsHere = units.filter((u) => u.departmentId === (r.departmentId || o?.departmentId) && (r.execution === 'OUTSOURCED' ? u.type === 'JOB_WORK' : u.type === 'IN_HOUSE'))
    const unitName = units.find((u) => u.id === r.workstationId)?.name
    return { o, locked, unitsHere, unitName, department: o?.department?.name ?? '—' }
  }
  const doneAt = (r: Row, locked: boolean) =>
    !locked ? (
      <div className="border-border bg-secondary inline-flex rounded-lg border p-0.5 text-xs" role="group" aria-label={`Where ${r.name} is done`}>
        {(['IN_HOUSE', 'OUTSOURCED'] as const).map((x) => (
          <button
            key={x}
            type="button"
            onClick={() => set(r.key, { execution: x, workstationId: '', jobWorkerId: x === 'OUTSOURCED' ? r.jobWorkerId || workerFor(r.operationId) : '' })}
            className={`whitespace-nowrap rounded-md px-2.5 py-1 ${r.execution === x ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {x === 'IN_HOUSE' ? 'Our factory' : 'Outside'}
          </button>
        ))}
      </div>
    ) : (
      <span className="text-foreground text-sm">{r.execution === 'OUTSOURCED' ? 'Outside' : 'Our factory'}</span>
    )
  const lineBox = (r: Row, v: ReturnType<typeof view>) =>
    r.fixed ? (
      <span className="text-foreground text-sm">{v.unitName ?? (r.execution === 'OUTSOURCED' ? 'Picked when sent' : 'Any line')}</span>
    ) : (
      <SmartSelect
        className="form-input h-9 w-full min-w-[10rem] text-sm"
        value={r.workstationId}
        // An outside unit names its job worker: it becomes the stage's when none is picked yet.
        onChange={(e) => {
          const unitWorker = r.execution === 'OUTSOURCED' && !r.jobWorkerId ? units.find((u) => u.id === e.target.value)?.supplierId : null
          set(r.key, { workstationId: e.target.value, ...(unitWorker && workers.some((w) => w.id === unitWorker) ? { jobWorkerId: unitWorker } : {}) })
        }} aria-label={`${r.execution === 'OUTSOURCED' ? 'Usual outside unit' : 'Line'} for ${r.name}`}>
        <option value="">{r.execution === 'OUTSOURCED' ? 'Picked when sent' : 'Any line'}</option>
        {v.unitsHere.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </SmartSelect>
    )
  // Done outside: its job worker — a default for Job Work Out, still open after work has gone out (a split).
  const workerBox = (r: Row) =>
    r.execution !== 'OUTSOURCED' ? null : (
      <SmartSelect
        className="form-input h-9 w-full min-w-[10rem] text-sm"
        value={r.jobWorkerId}
        // Another job worker's unit goes with the change: the unit is then picked when sent.
        onChange={(e) => set(r.key, { jobWorkerId: e.target.value, ...(unitFits(r.workstationId, true, r.execution, e.target.value, (id) => units.find((u) => u.id === id)?.supplierId) ? {} : { workstationId: '' }) })}
        aria-label={`Job worker for ${r.name}`}
      >
        <option value="">Job worker — picked when sent</option>
        {r.jobWorkerId && !workers.some((w) => w.id === r.jobWorkerId) && (
          <option value={r.jobWorkerId} disabled>
            {namedWorkers.get(r.jobWorkerId) ?? 'A job worker'} — switched off
          </option>
        )}
        {workers.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </SmartSelect>
    )
  const rateBox = (r: Row) =>
    r.fixed ? (
      <span className="text-foreground text-sm tabular-nums">{r.ratePerPiece ? `₹${r.ratePerPiece}` : '—'}</span>
    ) : (
      <StepInput decimals className="form-input h-9 w-24 text-right text-sm tabular-nums" value={r.ratePerPiece} placeholder="—" onValueChange={(x) => set(r.key, { ratePerPiece: x })} aria-label={`Rate per piece for ${r.name}`} />
    )
  const qcBox = (r: Row, locked: boolean) =>
    !locked ? (
      <input type="checkbox" className="accent-primary h-4 w-4" checked={r.isQcStep} onChange={(e) => set(r.key, { isQcStep: e.target.checked })} aria-label={`Quality check at ${r.name}`} />
    ) : r.isQcStep ? (
      <span className="badge-info text-[11px]">Yes</span>
    ) : (
      <span className="text-muted-foreground">—</span>
    )
  const tags = (r: Row) => (
    <>
      {r.kind === 'CUTTING' && !r.fixed && <span className="badge-neutral text-[10px]">First</span>}
      {r.fixed && (
        <span className="badge-neutral inline-flex items-center gap-1 text-[10px]" title="Pieces have reached it, so it stays as it is">
          <Lock size={10} /> Reached
        </span>
      )}
      {r.skipped && <span className="badge-warning text-[10px]">Left out</span>}
    </>
  )
  const notesBox = (r: Row) =>
    r.fixed ? (
      <p className="text-foreground text-sm">{r.instructions || <span className="text-muted-foreground">No instructions.</span>}</p>
    ) : (
      <input className="form-input h-9" value={r.instructions} maxLength={1000} placeholder="e.g. press at 150°C, no steam" onChange={(e) => set(r.key, { instructions: e.target.value })} aria-label={`Instructions for ${r.name}`} />
    )
  const toggle = (r: Row) => setMore((m) => ({ ...m, [r.key]: !m[r.key] }))

  return (
    <FormFrame
      icon={Route}
      title={`${moNumber} · Production stages`}
      subtitle={loaded ? 'The stages each piece goes through, in order, from cutting to packing.' : 'Set up the stages each piece goes through, from cutting to packing.'}
      width="max-w-6xl"
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || !!blocker}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} {loaded ? 'Save settings' : 'Load these stages'}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <span className="text-muted-foreground">{blocker}</span> : summary}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <div className="space-y-4">
        {/* Where the stages come from: the routing, and how it is changed. */}
        <Section
          icon={Route}
          title="Routing"
          actions={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {!loaded && can('masters', 'create') && (
                <button type="button" className="text-primary text-xs font-semibold hover:underline" disabled={saving} onClick={() => setCreatingRouting(true)}>
                  Create from existing routing
                </button>
              )}
              <a
                className="text-primary inline-flex items-center gap-1 text-xs font-semibold hover:underline"
                href={mastersHref}
                target="_blank"
                rel="noopener"
                title={sharedRouting ? `${routingCode} is shared with other styles: this opens a copy for this style to change` : `Opens ${routingCode ?? 'the routing'} to change; come back here and the stages follow`}
              >
                {sharedRouting ? 'Customise in Masters' : 'Open in Masters'} <ExternalLink size={12} />
              </a>
            </div>
          }
        >
          {loaded ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <div className="text-muted-foreground text-xs">Routing</div>
                <div className="text-foreground mt-0.5 text-sm font-semibold">{fromLine ?? '—'}</div>
              </div>
              <div>
                <div className="text-muted-foreground text-xs">Stages</div>
                <div className="text-foreground mt-0.5 text-sm font-semibold">{summary ?? '—'}</div>
              </div>
            </div>
          ) : !routings ? (
            <div className="skeleton h-9 w-full rounded-lg" />
          ) : routings.every((r) => r.problem) ? (
            <p className="warn-text flex items-start gap-1.5 text-sm">
              <AlertCircle size={14} className="mt-0.5 shrink-0" />
              No routing is set for this order&apos;s style yet. Set one in Masters → Routings, then come back.
            </p>
          ) : (
            <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.3fr)] md:items-end">
              <label className="block min-w-0">
                <span className="form-label">Routing</span>
                {/* The field's width, never the name's: a long routing name is cut short with "…" rather than running off a phone. */}
                <SmartSelect className="form-input w-full" value={routingId} onChange={(e) => pickRouting(e.target.value)}>
                  {!routingId && <option value="">Pick a routing…</option>}
                  {routings.map((r) => (
                    <option
                      key={r.id}
                      value={r.id}
                      disabled={!!r.problem}
                      data-sub={r.problem ?? `${r.applies === 'STYLE' ? `For style ${r.style?.code}` : r.applies === 'ASSIGNED' ? 'Chosen for this style' : r.applies === 'CATEGORY' ? `For every ${r.category} style` : 'For any style'} · ${r.steps.length} stages`}
                    >
                      {r.code} — {r.name}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <div className="md:pb-2">
                <div className="text-muted-foreground text-xs">Applies to</div>
                <div className="text-foreground mt-0.5 text-sm font-semibold">{appliesTo}</div>
              </div>
              <div className="md:pb-2">
                <div className="text-muted-foreground text-xs">Stages</div>
                <div className="text-foreground mt-0.5 text-sm font-semibold">{summary ?? '—'}</div>
              </div>
            </div>
          )}
          {/* Which stages and their order: the routing's alone. */}
          <p className="text-muted-foreground mt-3 flex items-start gap-1.5 text-xs">
            <Info size={13} className="mt-px shrink-0" />
            <span>
              Which stages there are, and their order, come from the routing: to leave one out or change the order, change {routingCode ?? 'the routing'} in Masters →
              Routings{loaded ? ', then take its new stages here.' : ' — this window follows when you come back. Here you set each stage’s settings for this order.'}
            </span>
          </p>
          {noFinalQc && (
            <p className="warn-text mt-3 flex items-start gap-1.5 text-sm" role="note" data-no-final-qc>
              <AlertCircle size={14} className="mt-0.5 shrink-0" />
              <span>
                This routing has no Final QC, so with a complete outsource every stage before Packing goes to the job worker and nothing is checked by us before packing. Add a
                Final QC to {routingCode ?? 'the routing'} in Masters → Routings to check the garments when they come back.
              </span>
            </p>
          )}
          {notice && (
            <p className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-foreground" role="status">
              <RefreshCw size={14} className="mt-0.5 shrink-0 text-emerald-600" />
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" className="text-muted-foreground hover:text-foreground shrink-0 text-xs" onClick={() => setNotice(null)}>
                Dismiss
              </button>
            </p>
          )}

          {/* The routing changed after the stages were loaded: the stages ahead of the pieces can follow it. */}
          {routingMoved && (
            <div className="mt-3 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
              <p className="text-foreground font-semibold">
                {flow!.mo.routing!.code} has changed since these stages were loaded (version {flow!.mo.routing!.version} → {flow!.mo.routing!.latest}).
              </p>
              {!fresh ? (
                <div className="skeleton mt-2 h-10 w-full rounded-lg" />
              ) : (
                <div className="mt-1.5 space-y-1 text-xs">
                  <p>
                    <span className="text-muted-foreground">Now: </span>
                    {fresh.now.join(' → ')}
                  </p>
                  <p>
                    <span className="text-muted-foreground">From the routing: </span>
                    <span className="text-foreground font-medium">{fresh.next.join(' → ')}</span>
                  </p>
                  {fresh.kept.length > 0 && (
                    <p className="text-muted-foreground">
                      {fresh.kept.join(', ')} {fresh.kept.length === 1 ? 'stays as it is' : 'stay as they are'}: pieces have been through.
                    </p>
                  )}
                </div>
              )}
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <label className="block min-w-[14rem] flex-1">
                  <span className="form-label">Why</span>
                  <input className="form-input h-9" value={reason} maxLength={500} placeholder="e.g. Buyer added kaj buttons" onChange={(e) => setReason(e.target.value)} />
                </label>
                <button type="button" className="btn-primary h-9 px-3 text-sm" onClick={() => void takeNew()} disabled={saving || !fresh}>
                  {saving ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Take the routing&apos;s new stages
                </button>
              </div>
            </div>
          )}
          {creatingRouting && (
            <RoutingFormDialog
              open
              onClose={() => setCreatingRouting(false)}
              preset={routingPreset}
              onSaved={() => {
                // The routing just made is read in, and its stages taken when it is now this style's one.
                setError(null)
                void reread('made').catch(() => setError('Routing saved. Reopen this window to refresh the routing choices.'))
              }}
            />
          )}
        </Section>

        {/* The stages, top to bottom, as the pieces go: each one's settings in its own column. */}
        {rows.length > 0 && (
          <Section icon={Layers} title="Stages" actions={summary ? <span className="text-muted-foreground text-xs">{summary}</span> : undefined}>
            {/* Flush with the panel's edges, as the item tables on the purchase forms are. */}
            <div className="-mx-4 -mb-3.5 -mt-3 hidden overflow-x-auto rounded-b-xl md:block">
              <table className="w-full text-sm">
                <thead className="bg-secondary text-muted-foreground text-[11px] uppercase tracking-wide">
                  <tr>
                    <th className="w-12 px-4 py-2.5 text-left font-semibold">#</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Stage</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Department</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Done at</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Line / unit</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Rate ₹/pc</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Quality check</th>
                    <th className="w-12 px-3 py-2.5 text-right font-semibold">
                      <span className="sr-only">Instructions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const v = view(r)
                    const open = !!more[r.key]
                    return (
                      <Fragment key={r.key}>
                        <tr className={`border-border border-t ${r.fixed ? 'bg-secondary/30' : ''} ${r.skipped ? 'opacity-60' : ''}`}>
                          <td className="text-muted-foreground px-4 py-2 tabular-nums">{r.fixed ? <Lock size={13} /> : i + 1}</td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className={`text-foreground font-semibold ${r.skipped ? 'line-through' : ''}`}>{r.name || v.o?.name}</span>
                              {tags(r)}
                            </div>
                          </td>
                          <td className="text-muted-foreground px-3 py-2">{v.department}</td>
                          <td className="px-3 py-2">{doneAt(r, v.locked)}</td>
                          <td className="px-3 py-2">
                            <div className="space-y-1.5">
                              {lineBox(r, v)}
                              {workerBox(r)}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right">{rateBox(r)}</td>
                          <td className="px-3 py-2 text-center">{qcBox(r, v.locked)}</td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              className={`relative inline-flex h-8 w-8 items-center justify-center rounded-md hover:bg-secondary ${open ? 'text-primary' : 'text-muted-foreground'}`}
                              onClick={() => toggle(r)}
                              aria-expanded={open}
                              title={r.instructions ? `Instructions: ${r.instructions}` : 'Instructions for the floor'}
                            >
                              {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                              {/* Instructions already given: a dot, so they are not missed while folded. */}
                              {r.instructions && !open && <span className="bg-primary absolute right-1 top-1 h-1.5 w-1.5 rounded-full" />}
                            </button>
                          </td>
                        </tr>
                        {open && (
                          <tr className="bg-secondary/30">
                            <td />
                            <td colSpan={7} className="px-3 pb-3 pt-1">
                              <span className="form-label">Instructions for the floor</span>
                              {notesBox(r)}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* On a phone: one card per stage, its settings stacked. */}
            <ol className="space-y-2 md:hidden">
              {rows.map((r, i) => {
                const v = view(r)
                const open = !!more[r.key]
                return (
                  <li key={r.key} className={`border-border rounded-lg border p-3 ${r.fixed ? 'bg-secondary/30' : 'bg-card'} ${r.skipped ? 'opacity-60' : ''}`}>
                    <div className="flex items-start gap-2.5">
                      <span className="border-border text-muted-foreground flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums">
                        {r.fixed ? <Lock size={11} /> : i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`text-foreground font-semibold ${r.skipped ? 'line-through' : ''}`}>{r.name || v.o?.name}</span>
                          {tags(r)}
                        </div>
                        <div className="text-muted-foreground text-xs">{v.department} department</div>
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      <div className="col-span-2">
                        <div className="text-muted-foreground mb-1 text-xs">Done at</div>
                        {doneAt(r, v.locked)}
                      </div>
                      <div className="col-span-2">
                        <div className="text-muted-foreground mb-1 text-xs">{r.execution === 'OUTSOURCED' ? 'Usual outside unit' : 'Line'}</div>
                        {lineBox(r, v)}
                      </div>
                      {r.execution === 'OUTSOURCED' && (
                        <div className="col-span-2">
                          <div className="text-muted-foreground mb-1 text-xs">Job worker</div>
                          {workerBox(r)}
                        </div>
                      )}
                      <div>
                        <div className="text-muted-foreground mb-1 text-xs">Rate ₹/pc</div>
                        {rateBox(r)}
                      </div>
                      <div>
                        <div className="text-muted-foreground mb-1 text-xs">Quality check</div>
                        {qcBox(r, v.locked)}
                      </div>
                    </div>
                    <button type="button" className="text-primary mt-3 inline-flex items-center gap-1 text-xs font-semibold" onClick={() => toggle(r)} aria-expanded={open}>
                      {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Instructions{r.instructions && !open ? ' (given)' : ''}
                    </button>
                    {open && <div className="mt-2">{notesBox(r)}</div>}
                  </li>
                )
              })}
            </ol>

            {loaded && changed && (
              <label className="border-border mt-4 block border-t pt-4">
                <span className="form-label">Why are the settings changing?</span>
                <input className="form-input" value={reason} maxLength={500} placeholder="e.g. Kaj buttons done outside this time" onChange={(e) => setReason(e.target.value)} />
              </label>
            )}
          </Section>
        )}
      </div>
    </FormFrame>
  )
}
