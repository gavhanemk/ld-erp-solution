/*
 * Receive back's live check: what a line settles of what is still out, worked
 * out exactly as the server does it (apps/api/src/services/jobWork/figures.ts,
 * settleFigures — keep the two the same). The server checks again on save, so
 * this is the clerk's guide, not the rule.
 *
 * Units: the input (what went out) in its own unit — metres of fabric; what
 * came back in its own — cut sets. The same item back (SAME_ITEM) has one unit.
 */

const round3 = (n: number) => Math.round(n * 1000) / 1000

export interface SettleInput {
  mode: 'SAME_ITEM' | 'CONVERTS'
  /** Output per one unit of input (1 for the same item). */
  yieldPerInput: number
  /** Still out on the order line (or the challan picked), in input units. */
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

/** What a receipt line settles, and whether it can be taken. */
export function settleFigures(i: SettleInput): SettleFigures {
  const none = (code: string, message: string): SettleFigures => ({ inputUsed: 0, damagedInput: 0, settled: 0, betterYield: false, problem: { code, message } })
  if ([i.received, i.unworked, i.processLoss, i.damagedNotReturned].some((n) => n < 0)) return none('NEGATIVE', 'A quantity cannot be below nothing.')

  if (i.mode === 'SAME_ITEM') {
    // Back unused (not worked on) is allowed on the same item too (owner, 16 Dec 2026): it
    // comes back usable, with no inspection and no charge, and settles what went out.
    const settled = round3(i.received + i.unworked + i.processLoss + i.damagedNotReturned)
    if (settled > i.pending + 1e-9) {
      return {
        inputUsed: round3(i.received),
        damagedInput: round3(i.damagedNotReturned),
        settled,
        betterYield: false,
        problem: {
          code: 'OVER_RETURN',
          message: `${fmt(settled)} settled (${fmt(i.received)} received${i.unworked > 0 ? ` + ${fmt(i.unworked)} back unused` : ''} + ${fmt(i.processLoss)} process loss + ${fmt(i.damagedNotReturned)} damaged), but only ${fmt(i.pending)} is still out.`,
        },
      }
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
