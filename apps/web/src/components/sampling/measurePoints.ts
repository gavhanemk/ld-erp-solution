import { SAMPLE_MEASURE_MAX_POINTS, sameGarment, type MeasurementPointOption } from '@ld-erp/shared'
import { newPoint, type MeasurePoint } from './specRules'

/**
 * A sample's Measurements part picking from Masters → Measurement Parameters
 * (owner, 15 Dec 2026). Worked out here without a screen, so the checks can
 * hold it to its word. A round still keeps each point by its name only.
 */

/** A point's name as two spellings are compared: capitals and extra spaces ignored. */
const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** For the garment, or for every garment (none ticked). With no garment, only the latter. */
const forGarment = (p: MeasurementPointOption, garment: string | null) =>
  !p.garmentTypes.length || (!!garment?.trim() && p.garmentTypes.some((g) => sameGarment(g, garment)))

const byOrder = (a: MeasurementPointOption, b: MeasurementPointOption) =>
  a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)

/** The Point list: the sample's garment points (and the all-garment ones) first, then the rest. */
export function pointChoices(master: MeasurementPointOption[], garment: string | null): MeasurementPointOption[] {
  const mine = master.filter((p) => forGarment(p, garment)).sort(byOrder)
  const rest = master.filter((p) => !forGarment(p, garment)).sort(byOrder)
  return [...mine, ...rest]
}

/** What a picked point fills on its row; the tolerance as its box shows it. */
export function fromMaster(p: MeasurementPointOption): Pick<MeasurePoint, 'name' | 'tolerance' | 'unit'> {
  return { name: p.name, tolerance: p.tolerance == null ? '' : String(p.tolerance), unit: p.unit }
}

/**
 * A point picked on a row that may already hold figures (review, 15 Dec
 * 2026): an empty row takes the master's tolerance and unit; a row with a
 * tolerance or targets keeps its unit and the tolerance typed, and only an
 * empty tolerance takes the master's, when it is in the same unit.
 */
export function pickInto(row: MeasurePoint, p: MeasurementPointOption): Partial<MeasurePoint> {
  const targets = Object.values(row.targets).some((v) => v.trim() !== '')
  if (!targets && !row.tolerance.trim()) return fromMaster(p)
  const fill = !row.tolerance.trim() && p.tolerance != null && p.unit === row.unit
  return fill ? { name: p.name, tolerance: String(p.tolerance) } : { name: p.name }
}

/**
 * "Add all": the garment's points (and the all-garment ones) the round does
 * not have yet, in the master's order, as new rows — no more than the round
 * still has room for. `leftOut` is how many did not fit.
 */
export function pointsToAdd(
  points: MeasurePoint[],
  master: MeasurementPointOption[],
  garment: string | null
): { add: MeasurePoint[]; leftOut: number } {
  const have = new Set(points.map((p) => norm(p.name)))
  const wanted = master.filter((p) => forGarment(p, garment) && !have.has(norm(p.name))).sort(byOrder)
  const room = Math.max(0, SAMPLE_MEASURE_MAX_POINTS - points.length)
  const add = wanted.slice(0, room).map((p) => ({ ...newPoint(p.unit), ...fromMaster(p) }))
  return { add, leftOut: wanted.length - add.length }
}

/** How to measure a point, read from the master by its name. */
export function howToOf(name: string, master: MeasurementPointOption[]): string | null {
  return master.find((p) => norm(p.name) === norm(name))?.howToMeasure ?? null
}

/** Whether the master has a point of this name (a round's older typed names may not). */
export function inMaster(name: string, master: MeasurementPointOption[]): boolean {
  return master.some((p) => norm(p.name) === norm(name))
}

export function addAllLabel(garment: string | null): string {
  return garment?.trim() ? `Add all ${garment.trim()} points` : 'Add the points for any garment'
}
