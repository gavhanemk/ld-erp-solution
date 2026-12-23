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

// ─── R17: the figures of an order line or a challan line (Phase 6) ───

/** One challan line on the line: what went, and what has since been settled of it. */
export interface FigureChallan {
  qty: number
  challanDate: Date
  /** Its GST return-by date (section 143); see gstReturnByOf when empty. */
  gstReturnBy: Date | null
  /** Moulds, dies, screens and frames: no return-by date (R11). */
  toolOrDie?: boolean
  /** Settled by receipts (used, unworked, process loss, damaged, lost) — in input units. */
  consumed: number
  /** Sent on to another job worker from it. */
  sentOnward: number
  /** A rework challan: pieces sent again to be put right, not the first time. */
  rework?: boolean
}

/** One receipt line on the line, and its inspection when it had one. */
export interface FigureReceipt {
  received: number
  rejectedAtReceipt: number
  processLoss: number
  unworked: number
  damagedNotReturned: number
  lost: number
  /** What this receipt line settled of what was sent, input units (used + unworked + process loss + damaged there + lost). */
  consumed?: number
  /** Output per one unit of input: 1 when the same item came back. */
  yieldPerInput?: number
  /** The same item came back (not something made from it). Unset: the same item. */
  sameItem?: boolean
  /** What their challan says came back, output units; null or unset when not given. */
  theirQty?: number | null
  /** Null: no inspection on the order, so what was received counts as passed. */
  inspection: { passed: number; rework: number; rejected: number; damaged: number; bGrade: number } | null
  /** Waiting for inspection: received, not yet passed. */
  waiting: boolean
}

/**
 * The material balance of a line (owner, 15 Dec 2026), two rows that each add up:
 *
 *   Sent (input units)    = Used + Returned unused + Process loss + Damaged there, not returned
 *                           + Lost + Sent on to another job worker + Still with the job worker
 *   Came back (output)    = Passed + B-grade + Rework + Rejected + Damaged at inspection + To inspect
 *
 * The two damages stay apart: spoiled at the job worker (never came back) and
 * found damaged at our inspection (came back). Short — their challan said more
 * than we counted — is not a bucket of its own: those pieces are still with the
 * job worker, and `short` names how many of them.
 */
export interface LineFigures {
  /** Σ challan lines, fresh and rework, in input units. */
  sent: number
  /** Sent the first time, and sent again for rework (rework challans): together, sent. */
  sentFirst: number
  sentRework: number
  /** Used + unworked returned + process loss + damaged-not-returned + lost + sent onward. */
  settled: number
  pending: number
  /** Input worked on and back — as itself (the same item) or made into what came back. Input units. */
  used: number
  /** Spoiled at the job worker and not returned, in input units (what it took of what was sent). */
  damagedThere: number
  /** Counted in on receipts (good), output units. */
  received: number
  /** Everything that came back: received + rejected at receipt (the older receive form). Output units. */
  cameBack: number
  passed: number
  bGrade: number
  reworkOut: number
  rejected: number
  /** Found damaged at our inspection: it came back. Output units. */
  damagedAtInspection: number
  /** Received, waiting for inspection. */
  toInspect: number
  processLoss: number
  unworked: number
  lost: number
  sentOnward: number
  /** Their challans said more came back than we counted (short) or less (excess), output units. */
  short: number
  excess: number
  /** The two rows add up. False means the line's records disagree: a check, never a figure to hide. */
  sentAddsUp: boolean
  backAddsUp: boolean
  /** What the job worker may bill: the charges (passed, rejected for our fault, B-grade), not waived. */
  billable: number
  billed: number
  /** From the oldest challan still open; null when nothing is out. */
  daysOut: number | null
  /** The earliest GST return-by date of a challan still open. */
  returnBy: Date | null
}

const yearAfter = (d: Date) => {
  const x = new Date(d)
  x.setFullYear(x.getFullYear() + 1)
  return x
}

/**
 * A challan line's section 143 return-by date: none for moulds, dies, screens
 * and frames (R11); else as saved when it was sent; on a line saved before the
 * date was, a year from the challan (three for capital goods).
 */
export function gstReturnByOf(line: { gstReturnBy: Date | null; item?: { isToolOrDie?: boolean | null; type?: string | null } | null }, challanDate: Date): Date | null {
  if (line.item?.isToolOrDie) return null
  if (line.gstReturnBy) return line.gstReturnBy
  const by = yearAfter(challanDate)
  if (line.item?.type === 'FIXED_ASSET') by.setFullYear(by.getFullYear() + 2)
  return by
}

/**
 * R17: an order line's (or a challan line's) figures, from its challan lines,
 * receipts and charges. Every report and screen counts from here, so they agree.
 */
export function lineFigures(i: { challans: FigureChallan[]; receipts: FigureReceipt[]; charges: Array<{ qty: number; billed: number; waived: boolean }>; now: Date }): LineFigures {
  const sum = <T>(xs: T[], f: (x: T) => number) => round3(xs.reduce((t, x) => t + f(x), 0))
  const sent = sum(i.challans, (c) => c.qty)
  const settled = sum(i.challans, (c) => c.consumed + c.sentOnward)
  const open = i.challans.filter((c) => c.qty - c.consumed - c.sentOnward > 0.0005)
  const oldest = open.reduce<Date | null>((m, c) => (!m || c.challanDate < m ? c.challanDate : m), null)
  const returnBy = open.reduce<Date | null>((m, c) => {
    const by = gstReturnByOf({ gstReturnBy: c.gstReturnBy, item: { isToolOrDie: c.toolOrDie } }, c.challanDate)
    return by && (!m || by < m) ? by : m
  }, null)
  const charges = i.charges.filter((c) => !c.waived)
  const pending = round3(Math.max(0, sent - settled))
  const sentOnward = sum(i.challans, (c) => c.sentOnward)
  const processLoss = sum(i.receipts, (r) => r.processLoss)
  const unworked = sum(i.receipts, (r) => r.unworked)
  const lost = sum(i.receipts, (r) => r.lost)
  // Damaged there, in what it took of what was sent: pieces made from metres count back in metres.
  const damagedThereOf = (r: FigureReceipt) => ((r.sameItem ?? true) ? r.damagedNotReturned : r.damagedNotReturned / (r.yieldPerInput || 1))
  const damagedThere = sum(i.receipts, damagedThereOf)
  // Used: the same item back is counted, so it stands on its own; a conversion's is what its receipt settled less the rest.
  const used = sum(i.receipts, (r) =>
    (r.sameItem ?? true)
      ? r.received + r.rejectedAtReceipt
      : r.consumed != null
        ? r.consumed - r.unworked - r.processLoss - round3(damagedThereOf(r)) - r.lost
        : (r.received + r.rejectedAtReceipt) / (r.yieldPerInput || 1),
  )
  const inspected = (r: FigureReceipt) => !!r.inspection || r.waiting
  const parts = (r: FigureReceipt) => (r.inspection ? r.inspection.passed + r.inspection.rework + r.inspection.rejected + r.inspection.damaged + r.inspection.bGrade : 0)
  const cameBack = sum(i.receipts, (r) => r.received + r.rejectedAtReceipt)
  const passed = sum(i.receipts, (r) => (r.inspection ? r.inspection.passed : r.waiting ? 0 : r.received))
  const bGrade = sum(i.receipts, (r) => r.inspection?.bGrade ?? 0)
  const reworkOut = sum(i.receipts, (r) => r.inspection?.rework ?? 0)
  const rejected = sum(i.receipts, (r) => r.rejectedAtReceipt + (r.inspection?.rejected ?? 0))
  const damagedAtInspection = sum(i.receipts, (r) => r.inspection?.damaged ?? 0)
  const toInspect = sum(i.receipts, (r) => (inspected(r) ? Math.max(0, r.received - parts(r)) : 0))
  const their = i.receipts.filter((r) => r.theirQty != null).map((r) => r.theirQty! - (r.received + r.rejectedAtReceipt))
  const near = (a: number, b: number) => Math.abs(round3(a) - round3(b)) < 0.0015
  return {
    sent,
    sentFirst: sum(i.challans, (c) => (c.rework ? 0 : c.qty)),
    sentRework: sum(i.challans, (c) => (c.rework ? c.qty : 0)),
    settled,
    pending,
    used,
    damagedThere,
    received: sum(i.receipts, (r) => r.received),
    cameBack,
    passed,
    bGrade,
    reworkOut,
    rejected,
    damagedAtInspection,
    toInspect,
    processLoss,
    unworked,
    lost,
    sentOnward,
    short: round3(their.reduce((t, d) => t + Math.max(0, d), 0)),
    excess: round3(their.reduce((t, d) => t + Math.max(0, -d), 0)),
    sentAddsUp: near(sent, used + unworked + processLoss + damagedThere + lost + sentOnward + pending),
    backAddsUp: near(cameBack, passed + bGrade + reworkOut + rejected + damagedAtInspection + toInspect),
    billable: sum(charges, (c) => c.qty),
    billed: sum(charges, (c) => Math.min(c.qty, c.billed)),
    daysOut: oldest ? Math.max(0, Math.floor((i.now.getTime() - oldest.getTime()) / 86_400_000)) : null,
    returnBy,
  }
}
