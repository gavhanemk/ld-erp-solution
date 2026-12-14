/**
 * The floor's and the rolls' loss reasons for the demo (docs/16 §16.2a,
 * decided by the owner 12 Dec 2026): why fabric or pieces were
 * damaged, rejected, short or lost on our floor or on a roll, and who pays.
 * One payer a reason: a fault that can happen at an outside unit or on our
 * floor has one reason for each place. Job Work Out's own reasons are in
 * jobWorkLossReasons.ts, changed only by that session; the two lists together are the one list
 * Masters → Loss Reasons shows.
 *
 * Live gets its reasons by hand in Masters → Loss Reasons, never from here.
 * Used by seed-demo.ts.
 */
export const FLOOR_LOSS_REASONS = [
  // The supplier's: faults in what we bought.
  ['Weaving flaw', 'SUPPLIER', 'BOTH'],
  ['Shade variation', 'SUPPLIER', 'BOTH'],
  ['Roll short of its label', 'SUPPLIER', 'FABRIC'],
  // The contractor's: on our floor, in their hands.
  ['Cutting error', 'CONTRACTOR', 'BOTH'],
  ['Stitching damage', 'CONTRACTOR', 'PIECES'],
  ['Burn, hole or stain on our floor', 'CONTRACTOR', 'BOTH'],
  ['Lost on our floor', 'CONTRACTOR', 'BOTH'],
  // The outside unit's: what it damaged that Job Work's own reasons do not name.
  ['Damage at outside unit', 'VENDOR', 'BOTH'],
  // Ours.
  ['Handling', 'US', 'BOTH'],
  ['End-bit waste', 'US', 'FABRIC'],
  ['Counting or recording mistake', 'US', 'BOTH'],
] as const

/**
 * Older demo reasons no longer on the list: switched off by the demo seed, not
 * deleted (rows that name one keep it). "Unit damage" is now "Damage at
 * outside unit"; "Workmanship" is Job Work's "Workmanship fault at outside
 * unit" (renamed from "Stitching or workmanship fault" in jobWorkLossReasons.ts).
 */
export const RETIRED_DEMO_LOSS_REASONS = ['Unit damage', 'Workmanship'] as const
