/**
 * Which stages of a route a **complete outsource** sends to the job worker (30 Dec 2026, the owner, approving the
 * job work design): every production stage — cutting, stitching, embroidery, washing, finishing, ironing — and the
 * in-process QC stages between them go out. Our Final QC and Packing stay with us: Incoming QC (on receipt) and our
 * Final QC are separate checkpoints before Packing.
 *
 * Final QC is the route's last QC stage after all production stages. Any QC stage after the last production stage is
 * a check on finished garments, so it stays ours too. A route with no QC after production has no Final QC (the BOM
 * window warns). Used by the BOM window now and by the order's job work later, so both read a route the same way.
 */

export interface RouteStage {
  sequence: number
  /** The process's kind (Masters → Processes): CUTTING, STITCHING, FINISHING, QC, PACKING or OTHER. */
  kind?: string | null
  /** The routing step is marked as a QC step. */
  isQcStep?: boolean | null
}

const isPacking = (s: RouteStage) => s.kind === 'PACKING'
const isQc = (s: RouteStage) => s.kind === 'QC' || s.isQcStep === true

export function completeOutsourceCover<T extends RouteStage>(
  steps: T[],
): { outside: T[]; ours: T[]; finalQc: T | null; production: number } {
  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence)
  const production = ordered.filter((s) => !isPacking(s) && !isQc(s))
  const lastProduction = production.length ? production[production.length - 1].sequence : -Infinity
  // Packing, and every check on finished garments (QC after the last production stage), stay with us.
  const stays = (s: T) => isPacking(s) || (isQc(s) && s.sequence > lastProduction)
  const ours = ordered.filter(stays)
  const finalQcs = ours.filter(isQc)
  return {
    outside: production.length ? ordered.filter((s) => !stays(s)) : [],
    ours,
    finalQc: finalQcs.length ? finalQcs[finalQcs.length - 1] : null,
    production: production.length,
  }
}
