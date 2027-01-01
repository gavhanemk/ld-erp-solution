import type { StepExecution } from '@prisma/client'

/*
 * A complete outsource's stages on the order's route (job work design Part 4): the job worker's run of outside stages,
 * from the first one done outside, and the stage of ours its garments land at after it. A stage done outside later on
 * our own floor (a wash after Final QC, Part 6) is not the job worker's: the run ends at the first stage of ours.
 */

type RouteStep = { sequence: number; execution: StepExecution; skippedAt: Date | null }

const live = <T extends RouteStep>(steps: T[]) => steps.filter((s) => !s.skippedAt).sort((a, b) => a.sequence - b.sequence)

/** The job worker's stages on a complete outsource: the first run of outside stages, in route order. */
export function madeOutsideStages<T extends RouteStep>(steps: T[]): T[] {
  const route = live(steps)
  const first = route.findIndex((s) => s.execution === 'OUTSOURCED')
  if (first < 0) return []
  const run: T[] = []
  for (const s of route.slice(first)) {
    if (s.execution !== 'OUTSOURCED') break
    run.push(s)
  }
  return run
}

/** The stage garments from outside land at: the first stage of ours after the job worker's run of outside stages. */
export function landingStage<T extends RouteStep>(steps: T[]): T | null {
  const run = madeOutsideStages(steps)
  if (!run.length) return null
  const after = run[run.length - 1].sequence
  return live(steps).find((s) => s.sequence > after && s.execution === 'IN_HOUSE') ?? null
}
