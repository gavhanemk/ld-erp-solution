import { z } from 'zod'

/*
 * Who did a piece of floor work, whether the bundle was scanned, and the
 * phone's clock (docs/16 R23, §7 rule 1). One fragment for every floor
 * schema to spread, and one helper for every postEvent call to spread: two
 * lines in each floor function, nothing else moved.
 */

/** Spread into a floor action's schema. */
export const captureFields = {
  /** The contractor who did it: picked by a supervisor (R37); a contractor's own login sets its own. */
  contractorId: z.string().min(1).nullish(),
  /** The bundle was scanned, rather than picked or typed. */
  scanned: z.boolean().optional(),
  /** The phone's clock when it was recorded. */
  capturedAt: z.coerce.date().nullish(),
}

/** Spread into a postEvent call: what the action's input said about who, how and when. */
export function captureOf(d: { contractorId?: string | null; scanned?: boolean; capturedAt?: Date | null }) {
  return { contractorId: d.contractorId ?? undefined, scanned: d.scanned ?? false, capturedAt: d.capturedAt ?? null }
}
