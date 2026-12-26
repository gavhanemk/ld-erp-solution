import type { ProcessKind } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { isCheck } from '../route.service'

type Step = { id: string; name: string; sequence: number; isQcStep: boolean; kind: ProcessKind; skippedAt: Date | null }

/** The stages that may have caused pieces rejected at a step: the ones before it that do the work, not skipped. */
export const causersBefore = <S extends Step>(steps: S[], at: Step) => steps.filter((s) => s.sequence < at.sequence && !isCheck(s) && !s.skippedAt)

/**
 * The stage that caused pieces rejected at a check (Step 5 of the after-cutting work, audit G15, 24 Dec 2026): an
 * earlier stage of the order's route that does the work — never a check, a later stage or a skipped one — so losses
 * can be charged to the stage that made them. Left out, it is not recorded.
 */
export function causedAtFor(steps: Step[], at: Step, causedAtStepId: string | null | undefined): string | null {
  if (!causedAtStepId) return null
  const before = causersBefore(steps, at)
  const s = before.find((x) => x.id === causedAtStepId)
  if (s) return s.id
  const named = steps.find((x) => x.id === causedAtStepId)
  throw new AppError(
    `Rejected at ${at.name}: the stage that caused it is one before it that does the work${before.length ? ` (${before.map((x) => x.name).join(', ')})` : ''}${named ? `, not ${named.name}` : ''}.`,
    400,
    'BAD_CAUSED_AT',
  )
}
