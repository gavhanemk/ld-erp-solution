import type { Prisma } from '@prisma/client'
import { AppError } from '../../middleware/errorHandler'
import { readTemplate, snapshotOf, valuesField, type AppliesAt, type Values } from './captureFields'

type Tx = Prisma.TransactionClient

/*
 * A floor save's process fields (docs/16 R31, Phase 4), as Phase 3's
 * floorCapture does who-did-it: one fragment for a floor schema to spread, one
 * helper whose result a postEvent call spreads. The values are checked against
 * the step's process template, and saved with each field's label and unit as
 * they are now.
 */

/** Spread into a floor action's schema: the process's own fields, by key. */
export const processDataField = { data: valuesField }

/**
 * Checks a save's values against its step's process, for the point it is at
 * (work recorded, goods back from a unit, sent on), and returns what postEvent
 * keeps: `{ data }` with the snapshot, or `{}` when nothing was filled.
 * `requireFilled` is false when the save records no work (only losses), so a
 * required field is not asked of it.
 */
export async function processData(tx: Tx, stepId: string, at: AppliesAt, values: Values, opts: { requireFilled: boolean }): Promise<{ data?: Prisma.InputJsonValue }> {
  const step = await tx.mOStep.findUnique({ where: { id: stepId }, select: { name: true, operation: { select: { captureFields: true } } } })
  const fields = readTemplate(step?.operation.captureFields)
  if (!fields.length && !Object.keys(values ?? {}).length) return {}
  const r = snapshotOf(fields, at, values, opts)
  if (!r.ok) throw new AppError(`${step?.name ?? 'This step'}: ${r.message}`, 400, 'BAD_PROCESS_FIELD')
  return r.data ? { data: r.data as unknown as Prisma.InputJsonValue } : {}
}
