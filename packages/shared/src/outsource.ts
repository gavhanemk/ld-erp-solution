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
