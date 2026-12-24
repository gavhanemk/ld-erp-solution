/*
 * The arithmetic of a lay with its rolls recorded (docs/16 R9–R13). Pure:
 * no database, so it is unit-tested on its own (tools/check-lay-figures.ts)
 * and the lay entry's preview and its save work it out the same way.
 */

export const r3 = (n: number) => Math.round(n * 1000) / 1000

/** Metres as people write them: two places, three when the third is not nought. */
export function metres(n: number) {
  const v = r3(n)
  return Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? v.toFixed(2) : v.toFixed(3)
}

export interface RollIn {
  code: string
  /** What the cutter held of it when the lay began. */
  received: number
  plies: number
  endBit: number
  damage: number
  short: number
  lotNo?: string | null
  /** The first lay it is on, so "counted in" is the right word for what it held. */
  firstLay?: boolean
}

export interface RollFigures extends RollIn {
  seq: number
  plyFrom: number
  plyTo: number
  used: number
  total: number
  balanced: boolean
  /** "PK-0812: 110.40 used + 7.80 end-bit + 1.20 damaged = 119.40 m ✓" */
  sum: string
}

/**
 * Per roll, in the order laid: its plies across the lay, the metres used
 * (plies × marker length, plus the end allowance on every ply), and whether
 * used + end-bit + damaged + short comes to what the cutter held of it (R10, R11).
 */
export function rollFigures(rolls: RollIn[], marker: number, endAllowanceCm: number, tolerance: number, unit = 'm'): RollFigures[] {
  let ply = 0
  return rolls.map((r, i) => {
    const plyFrom = ply + 1
    ply += r.plies
    const used = r3(r.plies * (marker + endAllowanceCm / 100))
    const total = r3(used + r.endBit + r.damage + r.short)
    const balanced = Math.abs(total - r.received) <= tolerance + 1e-9
    const parts = [`${metres(used)} used`, `${metres(r.endBit)} end-bit`]
    if (r.damage > 0) parts.push(`${metres(r.damage)} damaged`)
    if (r.short > 0) parts.push(`${metres(r.short)} short`)
    const sum = balanced
      ? `${r.code}: ${parts.join(' + ')} = ${metres(total)} ${unit} ✓`
      : `${r.code}: ${parts.join(' + ')} = ${metres(total)} ${unit}, but ${metres(r.received)} ${unit} ${r.firstLay === false ? 'was on it when the lay began' : 'was counted in'}`
    return { ...r, seq: i + 1, plyFrom, plyTo: ply, used, total, balanced, sum }
  })
}

/**
 * Per roll, entered in metres (23 Dec 2026, the owner: "remove confusing terminology like layers; users enter
 * the actual quantity received in metres and pieces"): the metres used as entered, with the same balance as a
 * lay by plies — used + left over + damaged + short comes to what the cutter held of it. No plies, no ply range.
 */
export function rollFiguresByMetres(rolls: Array<RollIn & { used: number }>, tolerance: number, unit = 'm'): RollFigures[] {
  return rolls.map((r, i) => {
    const used = r3(r.used)
    const total = r3(used + r.endBit + r.damage + r.short)
    const balanced = used >= 0 && Math.abs(total - r.received) <= tolerance + 1e-9
    const parts = [`${metres(used)} used`, `${metres(r.endBit)} left over`]
    if (r.damage > 0) parts.push(`${metres(r.damage)} damaged`)
    if (r.short > 0) parts.push(`${metres(r.short)} short`)
    const sum = balanced
      ? `${r.code}: ${parts.join(' + ')} = ${metres(total)} ${unit} ✓`
      : used < 0
        ? `${r.code}: more is left over, damaged and short than the ${metres(r.received)} ${unit} given`
        : `${r.code}: ${parts.join(' + ')} = ${metres(total)} ${unit}, but ${metres(r.received)} ${unit} was given`
    return { ...r, plies: 0, seq: i + 1, plyFrom: 0, plyTo: 0, used, total, balanced, sum }
  })
}

export interface SizeIn {
  sizeId: string | null
  code: string
  /** How many of this size the marker holds: the ratio's count (S1 M2 L2 XL1). */
  perPly: number
  /** Pieces actually cut; plies × the ratio's count when left out. */
  cut?: number | null
  rejected?: number | null
}

export interface SizeFigures extends SizeIn {
  planned: number
  cut: number
  rejected: number
  good: number
}

/**
 * Pieces per size (R12): plies × the ratio's count, what the cutter says was
 * actually cut, and what was rejected. More than the plies can give is
 * refused: it cannot have been cut from this lay.
 */
export function sizeFigures(totalPlies: number, sizes: SizeIn[]): { sizes: SizeFigures[]; errors: string[] } {
  const errors: string[] = []
  const out = sizes.map((z) => {
    const planned = totalPlies * z.perPly
    const cut = z.cut ?? planned
    const rejected = z.rejected ?? 0
    const label = z.code ? `Size ${z.code}` : 'Pieces'
    if (cut > planned) errors.push(`${label}: ${totalPlies} plies × ${z.perPly} = ${planned} pieces at most, not ${cut}.`)
    if (rejected > cut) errors.push(`${label}: ${rejected} rejected is more than the ${cut} cut.`)
    return { ...z, planned, cut, rejected, good: Math.max(0, cut - rejected) }
  })
  return { sizes: out, errors }
}

/** Pieces per size as received, with no plies to check them against: what was cut and what was rejected, as entered. */
export function sizesAsReceived(sizes: SizeIn[]): { sizes: SizeFigures[]; errors: string[] } {
  const errors: string[] = []
  const out = sizes.map((z) => {
    const cut = z.cut ?? 0
    const rejected = z.rejected ?? 0
    if (rejected > cut) errors.push(`${z.code ? `Size ${z.code}` : 'Pieces'}: ${rejected} rejected is more than the ${cut} received.`)
    return { ...z, planned: cut, cut, rejected, good: Math.max(0, cut - rejected) }
  })
  return { sizes: out, errors }
}

export interface PlannedBundle {
  sizeId: string | null
  sizeCode: string
  /** Which of the size's places on the marker it was cut from: 1, 2… */
  part: number
  plyFrom: number
  plyTo: number
  qty: number
  /** The rolls its plies came from, with how many plies each. */
  rolls: Array<{ seq: number; code: string; plies: number }>
}

/**
 * Bundles by ply range (R13). Within each of a size's places on the marker,
 * the plies are tied into bundles of `bundleSize`: with "Bundles keep to one
 * roll" on, never across two rolls, so a bundle is one shade; off, across
 * them, and the bundle is linked to each roll with its plies. Pieces not in
 * the plan (rejected, or fewer cut) come off the size's last bundles.
 */
export function bundlePlan(
  rolls: Array<Pick<RollFigures, 'seq' | 'code' | 'plyFrom' | 'plyTo'>>,
  sizes: Array<Pick<SizeFigures, 'sizeId' | 'code' | 'perPly' | 'good'>>,
  bundleSize: number,
  oneRoll: boolean,
): PlannedBundle[] {
  const totalPlies = rolls.length ? rolls[rolls.length - 1].plyTo : 0
  if (totalPlies <= 0) return []
  const size = bundleSize > 0 ? Math.floor(bundleSize) : totalPlies
  const segments = oneRoll ? rolls.filter((r) => r.plyTo >= r.plyFrom).map((r) => [r.plyFrom, r.plyTo] as const) : [[1, totalPlies] as const]
  const rollsOf = (from: number, to: number) =>
    rolls
      .map((r) => ({ seq: r.seq, code: r.code, plies: Math.max(0, Math.min(to, r.plyTo) - Math.max(from, r.plyFrom) + 1) }))
      .filter((r) => r.plies > 0)
  const out: PlannedBundle[] = []
  for (const z of sizes) {
    const mine: PlannedBundle[] = []
    for (let part = 1; part <= z.perPly; part++) {
      for (const [a, b] of segments) {
        for (let from = a; from <= b; from += size) {
          const to = Math.min(b, from + size - 1)
          mine.push({ sizeId: z.sizeId, sizeCode: z.code, part, plyFrom: from, plyTo: to, qty: to - from + 1, rolls: rollsOf(from, to) })
        }
      }
    }
    let short = Math.max(0, z.perPly * totalPlies - z.good)
    for (let i = mine.length - 1; i >= 0 && short > 0; i--) {
      const d = Math.min(mine[i].qty, short)
      mine[i].qty -= d
      short -= d
    }
    out.push(...mine.filter((b) => b.qty > 0))
  }
  return out
}

/** Supplier lots on one lay (E11): more than one is said before the save. */
export function lotWarning(rolls: Array<Pick<RollIn, 'code' | 'lotNo'>>, oneRoll: boolean) {
  const lots = [...new Set(rolls.map((r) => (r.lotNo ?? '').trim()).filter(Boolean))]
  if (lots.length < 2) return null
  return oneRoll
    ? `This lay has rolls from ${lots.length} supplier lots (${lots.join(', ')}). Bundles keep to one roll, so no bundle mixes them.`
    : `This lay has rolls from ${lots.length} supplier lots (${lots.join(', ')}), and bundles may span rolls: a bundle can mix shades.`
}
