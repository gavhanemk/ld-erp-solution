/**
 * Which stages of a route a **complete outsource** sends to the job worker (30 Dec 2026, the owner, approving the
 * job work design): every production stage — cutting, stitching, embroidery, washing, finishing, ironing — and the
 * in-process QC stages between them go out. Our Final QC and Packing stay with us: Incoming QC (on receipt) and our
 * Final QC are separate checkpoints before Packing.
 *
 * Where our part starts (30 Dec 2026, review): Packing and every stage after it are ours. Before Packing, a QC stage
 * named "Final" is our Final QC, and it and every stage after it are ours — Final QC is never sent out, even with an
 * ironing stage after it. With no such name, the QC stages after the last production stage are the checks on finished
 * garments, so they are ours, the last of them the Final QC. A route with neither has no Final QC (the BOM window
 * warns). Used by the BOM window, the routing form and, later, the order's job work, so all read a route the same way.
 */

export interface RouteStage {
  sequence: number
  /** The process's kind (Masters → Processes): CUTTING, STITCHING, FINISHING, QC, PACKING or OTHER. */
  kind?: string | null
  /** The routing step is marked as a QC step. */
  isQcStep?: boolean | null
  /** The process's name: a QC stage named "Final" is the Final QC. */
  name?: string | null
}

const isPacking = (s: RouteStage) => s.kind === 'PACKING'
const isQc = (s: RouteStage) => s.kind === 'QC' || s.isQcStep === true
const isNamedFinal = (s: RouteStage) => isQc(s) && /\bfinal\b/i.test(s.name ?? '')

export function completeOutsourceCover<T extends RouteStage>(
  steps: T[],
): { outside: T[]; ours: T[]; finalQc: T | null; production: number } {
  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence)
  const packingAt = ordered.findIndex(isPacking)
  const beforePacking = packingAt >= 0 ? ordered.slice(0, packingAt) : ordered
  // Where ours starts: at a QC named Final, else after the last production stage before Packing.
  let from = -1
  for (let i = beforePacking.length - 1; i >= 0 && from < 0; i--) if (isNamedFinal(beforePacking[i])) from = i
  if (from < 0) {
    let lastProduction = -1
    beforePacking.forEach((s, i) => {
      if (!isQc(s)) lastProduction = i
    })
    from = lastProduction + 1
  }
  const outside = ordered.slice(0, from)
  const ours = ordered.slice(from)
  const production = outside.filter((s) => !isQc(s)).length
  const finalQcs = ours.slice(0, beforePacking.length - from).filter(isQc)
  return {
    outside: production ? outside : [],
    ours,
    finalQc: finalQcs.length ? finalQcs[finalQcs.length - 1] : null,
    production,
  }
}

/**
 * How an order is made (job work design Part 2, 30 Dec 2026): in our factory, some processes outside, or a complete
 * outsource. Read the same way by the API (when an order's stages are loaded) and the Set up stages window (what it
 * shows before they are), so what the clerk sees is what is saved.
 */
export type MakeMode = 'IN_HOUSE' | 'SOME_OUTSIDE' | 'COMPLETE_OUTSOURCE'

/** An order's choice, with the BOM's job work rows: who does each outside process, at what ₹ per piece. */
export interface JobWorkPlan {
  /** Empty: not chosen (an order made before the choice existed): its stages stay as the routing has them. */
  mode: MakeMode | null
  /** Complete outsource: the one job worker, and the ₹ per piece for the whole garment. */
  jobWorkerId: string | null
  rate: number | null
  /** Some processes outside: the order's own processes (chosen on the MO form), else the BOM's job work rows. */
  rows: Array<{ operationId: string; jobWorkerId: string | null; rate: number | null }>
  /**
   * The rows are the order's own choice (31 Dec 2026): exactly these processes go out, and a stage the routing
   * itself sends out is brought in when it is not among them. Without it (the BOM's rows) the routing's own outside
   * stages stay out.
   */
  exact?: boolean
}

export interface PlannedStage {
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  jobWorkerId: string | null
  ratePerPiece: number | null
}

type PlanStep = RouteStage & {
  operationId: string
  execution: 'IN_HOUSE' | 'OUTSOURCED'
  jobWorkerId?: string | null
  ratePerPiece?: number | null
}

/**
 * Where each stage is done, and by whom, under an order's choice. In the stages' own order.
 * - Not chosen: each stage as given.
 * - Our factory: every stage here.
 * - Complete outsource: the stages `completeOutsourceCover` sends out go to the one job worker; the rest are ours.
 * - Some processes outside: a stage whose process has a row goes out with that row's job worker and rate (its own
 *   rate kept when the row has none). With the BOM's rows, a stage already sent out (the routing's) stays out with
 *   its own job worker; with the order's own (`exact`), only its rows go out. The rest are ours.
 */
export function planStages<T extends PlanStep>(steps: T[], plan: JobWorkPlan): PlannedStage[] {
  const own = (s: T): PlannedStage => ({ execution: s.execution, jobWorkerId: s.execution === 'OUTSOURCED' ? (s.jobWorkerId ?? null) : null, ratePerPiece: s.ratePerPiece ?? null })
  const here = (s: T): PlannedStage => ({ execution: 'IN_HOUSE', jobWorkerId: null, ratePerPiece: s.ratePerPiece ?? null })
  if (!plan.mode) return steps.map(own)
  if (plan.mode === 'IN_HOUSE') return steps.map(here)
  if (plan.mode === 'COMPLETE_OUTSOURCE') {
    const out = new Set(completeOutsourceCover(steps).outside)
    return steps.map((s) => (out.has(s) ? { execution: 'OUTSOURCED', jobWorkerId: plan.jobWorkerId, ratePerPiece: s.ratePerPiece ?? null } : here(s)))
  }
  const rowOf = new Map(plan.rows.map((r) => [r.operationId, r]))
  return steps.map((s) => {
    const row = rowOf.get(s.operationId)
    if (row) return { execution: 'OUTSOURCED', jobWorkerId: row.jobWorkerId ?? s.jobWorkerId ?? null, ratePerPiece: row.rate ?? s.ratePerPiece ?? null }
    return s.execution === 'OUTSOURCED' && !plan.exact ? own(s) : here(s)
  })
}

/**
 * The choice an order's stages now show. Complete outsource stays only while the stages out are exactly the
 * complete outsource's, all with one job worker; it is never taken up by itself. Otherwise some processes outside,
 * or our factory when none is.
 */
export function makeModeOf(steps: Array<RouteStage & { execution: string; jobWorkerId?: string | null }>, current: MakeMode | null): MakeMode {
  const out = steps.filter((s) => s.execution === 'OUTSOURCED')
  if (!out.length) return 'IN_HOUSE'
  if (current === 'COMPLETE_OUTSOURCE') {
    const cover = completeOutsourceCover(steps).outside
    const same = cover.length === out.length && cover.every((s) => s.execution === 'OUTSOURCED')
    const workers = new Set(out.map((s) => s.jobWorkerId ?? null))
    if (same && workers.size === 1) return 'COMPLETE_OUTSOURCE'
  }
  return 'SOME_OUTSIDE'
}

/** How it's made, in the words the screens use. */
export const MAKE_MODE_LABEL: Record<MakeMode, string> = {
  IN_HOUSE: 'Our factory',
  SOME_OUTSIDE: 'Some processes outside',
  COMPLETE_OUTSOURCE: 'Complete outsource',
}
