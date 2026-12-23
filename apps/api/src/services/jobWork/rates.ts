import type { RateBasis } from '@prisma/client'

/**
 * Which rate a new job work order takes (docs/15, spec §6.7). Pure: no
 * database, so it is checked on its own (tools/check-job-work-rates.ts).
 *
 * The rate card is optional. Its lines are tried most specific first, and the
 * first active one that matches on the order's date wins:
 *
 *   1. job worker + style        4. style
 *   2. job worker + category     5. category
 *   3. job worker                6. a line naming none of them (any order of the process)
 *                                7. the process's own job-work rate (Masters → Processes)
 *
 * A line matches when every field it names matches the order: a line for
 * Ambika matches only Ambika's orders; a line naming no job worker matches
 * any. A category matches the item's own category or any above it. Two lines
 * at the same level: the one that took effect later wins.
 *
 * With no line and no process rate there is no rate: the order is flagged
 * "Set rate before billing" and cannot be billed until it is set.
 */

export type RateCardLine = {
  id: string
  jobWorkerId: string | null
  styleId: string | null
  itemCategoryId: string | null
  basis: RateBasis
  rate: number
  lossNormPct: number | null
  turnaroundDays: number | null
  effectiveFrom: Date
  effectiveTo: Date | null
  isActive: boolean
  /** For the words saying where the rate came from. */
  jobWorkerName?: string | null
  styleName?: string | null
  categoryName?: string | null
}

export type RateQuery = {
  jobWorkerId: string
  styleId?: string | null
  /** The item's category and every category above it. */
  categoryIds?: string[]
  /** The order's date. */
  on: Date
}

export type ProcessDefaults = {
  name: string
  jobWorkRate: number | null
  defaultRateBasis: RateBasis
}

export type RateLevel = 'JOB_WORKER_STYLE' | 'JOB_WORKER_CATEGORY' | 'JOB_WORKER' | 'STYLE' | 'CATEGORY' | 'ANY' | 'PROCESS' | 'NONE'

export type ResolvedRate = {
  rate: number | null
  basis: RateBasis
  rateCardId: string | null
  level: RateLevel
  lossNormPct: number | null
  turnaroundDays: number | null
  /** Frozen on the order, e.g. "Rate card: Embroidery · Ambika · ₹4.50 a piece". */
  source: string
}

const LEVELS: RateLevel[] = ['JOB_WORKER_STYLE', 'JOB_WORKER_CATEGORY', 'JOB_WORKER', 'STYLE', 'CATEGORY', 'ANY']

export const BASIS_WORDS: Record<RateBasis, string> = {
  PER_PIECE: 'a piece',
  PER_DOZEN: 'a dozen',
  PER_METRE: 'a metre',
  PER_KG: 'a kg',
  LUMP_SUM: 'lump sum',
  PER_1000_STITCHES: '1,000 stitches',
}

/** The day in India, as YYYY-MM-DD, so a rate taking effect "from 1 Dec" is in force all of 1 Dec. */
const dayOf = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/** In force on that day: switched on, started, and not yet ended. */
export function inForce(line: Pick<RateCardLine, 'isActive' | 'effectiveFrom' | 'effectiveTo'>, on: Date) {
  const day = dayOf(on)
  return line.isActive && dayOf(line.effectiveFrom) <= day && (line.effectiveTo == null || dayOf(line.effectiveTo) >= day)
}

/** Which level a line sits at, from the fields it names. A line naming a style is a style line, whatever else it names. */
export function levelOf(line: Pick<RateCardLine, 'jobWorkerId' | 'styleId' | 'itemCategoryId'>): RateLevel {
  if (line.jobWorkerId) return line.styleId ? 'JOB_WORKER_STYLE' : line.itemCategoryId ? 'JOB_WORKER_CATEGORY' : 'JOB_WORKER'
  return line.styleId ? 'STYLE' : line.itemCategoryId ? 'CATEGORY' : 'ANY'
}

/** Every field the line names matches the order. */
function matches(line: RateCardLine, q: RateQuery) {
  if (line.jobWorkerId && line.jobWorkerId !== q.jobWorkerId) return false
  if (line.styleId && line.styleId !== (q.styleId ?? null)) return false
  if (line.itemCategoryId && !(q.categoryIds ?? []).includes(line.itemCategoryId)) return false
  return true
}

const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** "₹4.50 a piece", "₹1,200.00 lump sum". */
export const rateWords = (rate: number, basis: RateBasis) => `${money(rate)} ${BASIS_WORDS[basis]}`

export function resolveRate(lines: RateCardLine[], q: RateQuery, process: ProcessDefaults): ResolvedRate {
  const candidates = lines.filter((l) => inForce(l, q.on) && matches(l, q))
  for (const level of LEVELS) {
    const at = candidates.filter((l) => levelOf(l) === level)
    if (!at.length) continue
    // The one that took effect latest; on the same day, the higher id is the newer row.
    const line = [...at].sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime() || (a.id < b.id ? 1 : -1))[0]
    const who = [process.name, line.jobWorkerName, line.styleName ?? line.categoryName].filter(Boolean).join(' · ')
    return {
      rate: line.rate,
      basis: line.basis,
      rateCardId: line.id,
      level,
      lossNormPct: line.lossNormPct,
      turnaroundDays: line.turnaroundDays,
      source: `Rate card: ${who} · ${rateWords(line.rate, line.basis)}`,
    }
  }
  if (process.jobWorkRate != null && process.jobWorkRate > 0) {
    return {
      rate: process.jobWorkRate,
      basis: process.defaultRateBasis,
      rateCardId: null,
      level: 'PROCESS',
      lossNormPct: null,
      turnaroundDays: null,
      source: `Process rate: ${process.name} · ${rateWords(process.jobWorkRate, process.defaultRateBasis)}`,
    }
  }
  return {
    rate: null,
    basis: process.defaultRateBasis,
    rateCardId: null,
    level: 'NONE',
    lossNormPct: null,
    turnaroundDays: null,
    source: `No rate found for ${process.name}. Set the rate before billing.`,
  }
}
