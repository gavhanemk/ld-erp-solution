import type { Prisma } from '@prisma/client'
import { z } from 'zod'

/*
 * Who did a piece of floor work, whether the bundle was scanned, and the
 * phone's clock (docs/16 R23, §7 rule 1). One fragment for every floor
 * schema to spread, and one helper for every postEvent call to spread: two
 * lines in each floor function, nothing else moved.
 */

/**
 * How one bundle was added to a window (24 Dec 2026): scanned, picked on the screen, or typed — or added without
 * scanning (26 Dec 2026, the owner: "Add without scanning" in the sticker window), with why. Kept with the entry.
 */
export const addedOne = z.union([
  z.enum(['SCANNED', 'PICKED', 'TYPED']),
  z.object({ how: z.literal('MANUAL'), why: z.string().trim().min(3, 'Say why it was added without scanning').max(200) }),
])
export type AddedOne = z.infer<typeof addedOne>
/** Added without scanning: the reason given; null when it was scanned, picked or typed. */
export const manualWhy = (v: unknown): string | null =>
  v && typeof v === 'object' && (v as { how?: unknown }).how === 'MANUAL' ? String((v as { why?: unknown }).why ?? '').trim() || 'No reason given' : null

/** Spread into a floor action's schema. */
export const captureFields = {
  /** The contractor who did it: picked by a supervisor (R37); a contractor's own login sets its own. */
  contractorId: z.string().min(1).nullish(),
  /** The bundle was scanned, rather than picked or typed. */
  scanned: z.boolean().optional(),
  /** How each bundle was added, by bundle id (24 Dec 2026): scanned, picked, typed, or added without scanning. */
  addedHow: z.record(addedOne).optional(),
  /** The phone's clock when it was recorded. */
  capturedAt: z.coerce.date().nullish(),
}

/** What to select of a floor event to say who did it (spread into a select). */
export const CONTRACTOR_SELECT = { contractor: { select: { code: true, name: true } }, contractorSource: true } as const

/** Of a transfer card: its send and its receipts, newest first, for the contractor named at each end (28 Dec 2026). */
export const CARD_CONTRACTORS = {
  where: { type: { in: ['DISPATCH', 'RECEIVE'] }, reversedAt: null, contractorId: { not: null } },
  orderBy: { createdAt: 'desc' },
  take: 10,
  select: { type: true, contractor: { select: { id: true, name: true } } },
} satisfies Prisma.ProcessTransfer$wipEventsArgs

/** Contractor sources that somebody confirmed: their own login, a supervisor's pick, a card they signed (docs/16 §22). */
export const CONFIRMED_SOURCES = ['SIGNED_IN', 'PICKED', 'PAPER'] as const

/**
 * Who did a floor event, as reports and screens show it (owner, 12 Dec 2026): the contractor, and
 * whether anybody confirmed it. The step's planned contractor with nobody named reads
 * "planned, not confirmed"; their own login, a supervisor's pick or a paper card they signed is a
 * confirmed name.
 */
export function contractorLabel(e: { contractor?: { code: string; name: string } | null; contractorSource?: string | null }): string | null {
  if (!e.contractor) return null
  const name = `${e.contractor.code} ${e.contractor.name}`
  return (CONFIRMED_SOURCES as readonly string[]).includes(e.contractorSource ?? '') ? name : `${name} (planned, not confirmed)`
}

/** Spread into a postEvent call: what the action's input said about who, how and when. */
export function captureOf(d: { contractorId?: string | null; scanned?: boolean; capturedAt?: Date | null; addedHow?: Record<string, AddedOne> }) {
  return { contractorId: d.contractorId ?? undefined, scanned: d.scanned ?? false, capturedAt: d.capturedAt ?? null, addedHow: d.addedHow }
}
