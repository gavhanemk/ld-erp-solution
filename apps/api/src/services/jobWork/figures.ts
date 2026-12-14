/**
 * Receiving back, in figures (docs/15 Phase 3, R22–R23): what a receipt line
 * settles of what is out, and how that is spread over the challans it came on.
 * No database here, so every case can be checked on its own (S3, E1, E3).
 *
 * Units: the input (what went out) in its own unit — metres of fabric; what
 * came back in its own — cut sets. The same item back (SAME_ITEM) has one unit.
 */

const round3 = (n: number) => Math.round(n * 1000) / 1000

export interface SettleInput {
  mode: 'SAME_ITEM' | 'CONVERTS'
  /** Output per one unit of input (1 for the same item). */
  yieldPerInput: number
  /** Still out on the order line, in input units. */
  pending: number
  /** Counted here, in output units. */
  received: number
  /** Input back as itself (CONVERTS only), input units. */
  unworked: number
  /** Declared by the unit, input units. */
  processLoss: number
  /** Spoiled there and not returned, output units. */
  damagedNotReturned: number
  /** Input used, typed by the clerk (with a reason) instead of worked out from the yield. */
  actualUse?: number | null
  /** Better yield allowed, % (setting). */
  overReceiptPct: number
}

export interface SettleFigures {
  /** Input used to make what came back. */
  inputUsed: number
  /** Damaged-not-returned in input units. */
  damagedInput: number
  /** Everything this line takes off what is out. */
  settled: number
  /** More came back than the yield allows, within the allowance. */
  betterYield: boolean
  /** Why it cannot be taken; null when it can. */
  problem: { code: string; message: string } | null
}

const fmt = (n: number) => round3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** What a receipt line settles (R22), and whether it can be taken (R23). */
export function settleFigures(i: SettleInput): SettleFigures {
  const none = (code: string, message: string): SettleFigures => ({ inputUsed: 0, damagedInput: 0, settled: 0, betterYield: false, problem: { code, message } })
  if ([i.received, i.unworked, i.processLoss, i.damagedNotReturned].some((n) => n < 0)) return none('NEGATIVE', 'A quantity cannot be below nothing.')

  if (i.mode === 'SAME_ITEM') {
    if (i.unworked > 0) return none('UNWORKED_SAME_ITEM', 'Unworked is for a process that makes something else. The same item back is counted as received.')
    const settled = round3(i.received + i.processLoss + i.damagedNotReturned)
    if (settled > i.pending + 1e-9) {
      return { inputUsed: round3(i.received), damagedInput: round3(i.damagedNotReturned), settled, betterYield: false, problem: { code: 'OVER_RETURN', message: `${fmt(settled)} settled (${fmt(i.received)} received + ${fmt(i.processLoss)} process loss + ${fmt(i.damagedNotReturned)} damaged), but only ${fmt(i.pending)} is still out.` } }
    }
    return { inputUsed: round3(i.received), damagedInput: round3(i.damagedNotReturned), settled, betterYield: false, problem: null }
  }

  const y = i.yieldPerInput
  if (!(y > 0)) return none('NO_YIELD', 'The order has no yield to work out the input used.')
  const damagedInput = round3(i.damagedNotReturned / y)
  let inputUsed: number
  let betterYield = false
  if (i.actualUse != null) {
    inputUsed = round3(i.actualUse)
    const expected = inputUsed * y
    if (i.received > expected * (1 + i.overReceiptPct / 100) + 1e-9) {
      return none('OVER_YIELD', `${fmt(i.received)} came back from ${fmt(inputUsed)} used, but the yield allows ${fmt(expected)} (${fmt(i.overReceiptPct)}% more at most).`)
    }
    betterYield = i.received > expected + 1e-9
  } else {
    const available = round3(i.pending - i.unworked - i.processLoss - damagedInput)
    const byYield = i.received / y
    if (byYield <= available + 1e-9) inputUsed = round3(byYield)
    else {
      const most = Math.max(0, available) * y
      if (i.received > most * (1 + i.overReceiptPct / 100) + 1e-9) {
        return none(
          'OVER_YIELD',
          `${fmt(i.received)} came back, but what is still out (${fmt(Math.max(0, available))} after unworked, loss and damage) makes ${fmt(most)} at the order's yield — ${fmt(i.overReceiptPct)}% more at most.`,
        )
      }
      inputUsed = Math.max(0, available)
      betterYield = true
    }
  }
  const settled = round3(inputUsed + i.unworked + i.processLoss + damagedInput)
  if (settled > i.pending + 1e-9) {
    return {
      inputUsed,
      damagedInput,
      settled,
      betterYield,
      problem: { code: 'OVER_RETURN', message: `${fmt(settled)} settled (${fmt(inputUsed)} used + ${fmt(i.unworked)} unworked + ${fmt(i.processLoss)} process loss + ${fmt(damagedInput)} damaged), but only ${fmt(i.pending)} is still out.` },
    }
  }
  return { inputUsed, damagedInput, settled, betterYield, problem: null }
}

/**
 * Process loss against the allowance (Phase 3 review): the order's allowed loss
 * % (the process's own) of the input this line worked on — used, lost, and
 * spoiled there; input back unworked had no work done to it. Counted in the
 * input's own unit, metres or pieces, and rounded down to the places that unit
 * is counted in (whole pieces for pieces). What is above it is "excess loss",
 * marked for the job worker's bill (Phase 4); ITC-04 still counts all of it
 * as loss, naming the excess (docs/15 §9 F).
 */
export function lossAgainstNorm(i: { processLoss: number; processed: number; normPct: number; places: number }) {
  const scale = 10 ** Math.min(3, Math.max(0, i.places))
  const allowed = Math.floor(round3((Math.max(0, i.normPct) / 100) * Math.max(0, i.processed)) * scale + 1e-9) / scale
  const excess = round3(Math.max(0, i.processLoss - allowed))
  return { allowed, within: round3(i.processLoss - excess), excess }
}

/** A total split by weights, each part whole (or to 3 places), adding up exactly (largest remainder). */
export function splitByWeight(total: number, weights: number[], whole: boolean): number[] {
  const sum = weights.reduce((t, w) => t + w, 0)
  if (!(sum > 0) || !(total > 0)) return weights.map(() => 0)
  const scale = whole ? 1 : 1000
  const units = Math.round(total * scale)
  const raw = weights.map((w) => (units * w) / sum)
  const base = raw.map((r) => Math.floor(r + 1e-9))
  let left = units - base.reduce((t, b) => t + b, 0)
  const order = raw.map((r, k) => ({ k, rem: r - Math.floor(r + 1e-9) })).sort((a, b) => b.rem - a.rem)
  for (const o of order) {
    if (left <= 0) break
    base[o.k] += 1
    left -= 1
  }
  return base.map((b) => b / scale)
}

export interface ChallanRoom {
  /** The challan line, oldest first. */
  id: string
  /** Still out on it, input units. */
  out: number
}

export interface Part {
  id: string
  /** What it takes off this challan line, input units. */
  settled: number
  inputUsed: number
  unworked: number
  processLoss: number
  damagedInput: number
  /** What came back on it, output units. */
  received: number
  damagedNotReturned: number
}

/**
 * Spreads a line over its challans, oldest first (R20): each challan line is
 * filled in turn — input used, then unworked, process loss and damage — up to
 * what is still out on it. What came back (and the damaged pieces) follow the
 * input they were made from, whole pieces when the item is counted whole.
 */
export function spreadOverChallans(
  rooms: ChallanRoom[],
  f: { inputUsed: number; unworked: number; processLoss: number; damagedInput: number; received: number; damagedNotReturned: number },
  wholeOutput: boolean,
): Part[] {
  const left = { inputUsed: f.inputUsed, unworked: f.unworked, processLoss: f.processLoss, damagedInput: f.damagedInput }
  const parts: Part[] = []
  for (const r of rooms) {
    let room = round3(r.out)
    const take = (k: keyof typeof left) => {
      const t = round3(Math.min(left[k], Math.max(0, room)))
      left[k] = round3(left[k] - t)
      room = round3(room - t)
      return t
    }
    const inputUsed = take('inputUsed')
    const unworked = take('unworked')
    const processLoss = take('processLoss')
    const damagedInput = take('damagedInput')
    const settled = round3(inputUsed + unworked + processLoss + damagedInput)
    if (settled > 0) parts.push({ id: r.id, settled, inputUsed, unworked, processLoss, damagedInput, received: 0, damagedNotReturned: 0 })
  }
  const got = splitByWeight(f.received, parts.map((p) => p.inputUsed), wholeOutput)
  const dmg = splitByWeight(f.damagedNotReturned, parts.map((p) => p.damagedInput), wholeOutput)
  parts.forEach((p, k) => {
    p.received = got[k]
    p.damagedNotReturned = dmg[k]
  })
  return parts
}
